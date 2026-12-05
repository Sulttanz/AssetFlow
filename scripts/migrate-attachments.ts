import { and, asc, eq } from "drizzle-orm";
import {
  assetAttachments,
  configurationDocuments,
  kbArticleAttachments,
  projectDocuments,
  ticketAttachments,
} from "@shared/schema";
import { db, pool } from "../server/db";
import {
  deleteStoredFile,
  isManagedStoredFileReference,
  persistUploadedFile,
  readStoredFile,
  type FileStorageCategory,
  type StoredUpload,
} from "../server/file-storage";
import { migrateLegacyAttachmentReference } from "../server/file-storage-migration";

const args = new Set(process.argv.slice(2));
if ([...args].some(arg => !["--apply", "--dry-run"].includes(arg)) || (args.has("--apply") && args.has("--dry-run"))) {
  console.error("Usage: npm run migrate:attachments [-- --dry-run | --apply]");
  process.exitCode = 2;
}
const apply = args.has("--apply") && process.exitCode !== 2;

type AttachmentRow = {
  id: string;
  originalName: string;
  filePath: string;
  fileName?: string;
  fileSize?: number | null;
};

type Candidate = AttachmentRow & {
  tableName: string;
  category: FileStorageCategory;
  updateRecord: (copy: StoredUpload) => Promise<boolean>;
};

const candidates: Candidate[] = [];

function addCandidates<Row extends AttachmentRow>(
  rows: Row[],
  tableName: string,
  category: FileStorageCategory,
  updateRecord: (row: Row, copy: StoredUpload) => Promise<boolean>,
) {
  for (const row of rows) {
    candidates.push({
      ...row,
      tableName,
      category,
      updateRecord: copy => updateRecord(row, copy),
    });
  }
}

async function collectCandidates() {
  const projectRows = await db.select({
    id: projectDocuments.id,
    originalName: projectDocuments.originalName,
    filePath: projectDocuments.filePath,
    fileSize: projectDocuments.fileSize,
  }).from(projectDocuments).orderBy(asc(projectDocuments.id));
  addCandidates(projectRows, "project_documents", "project-documents", async (row, copy) => {
    const updated = await db.update(projectDocuments).set({ filePath: copy.filePath })
      .where(and(eq(projectDocuments.id, row.id), eq(projectDocuments.filePath, row.filePath)))
      .returning({ id: projectDocuments.id });
    return updated.length === 1;
  });

  const assetRows = await db.select({
    id: assetAttachments.id,
    originalName: assetAttachments.originalName,
    fileName: assetAttachments.fileName,
    filePath: assetAttachments.filePath,
    fileSize: assetAttachments.fileSize,
  }).from(assetAttachments).orderBy(asc(assetAttachments.id));
  addCandidates(assetRows, "asset_attachments", "attachments", async (row, copy) => {
    const updated = await db.update(assetAttachments).set({ filePath: copy.filePath })
      .where(and(
        eq(assetAttachments.id, row.id),
        eq(assetAttachments.filePath, row.filePath),
      )).returning({ id: assetAttachments.id });
    return updated.length === 1;
  });

  const configurationRows = await db.select({
    id: configurationDocuments.id,
    originalName: configurationDocuments.originalName,
    fileName: configurationDocuments.fileName,
    filePath: configurationDocuments.filePath,
    fileSize: configurationDocuments.fileSize,
  }).from(configurationDocuments).orderBy(asc(configurationDocuments.id));
  addCandidates(configurationRows, "configuration_documents", "project-documents", async (row, copy) => {
    const updated = await db.update(configurationDocuments).set({ filePath: copy.filePath })
      .where(and(
        eq(configurationDocuments.id, row.id),
        eq(configurationDocuments.filePath, row.filePath),
      )).returning({ id: configurationDocuments.id });
    return updated.length === 1;
  });

  const serviceRows = await db.select({
    id: ticketAttachments.id,
    originalName: ticketAttachments.originalName,
    fileName: ticketAttachments.fileName,
    filePath: ticketAttachments.filePath,
    fileSize: ticketAttachments.fileSize,
  }).from(ticketAttachments).orderBy(asc(ticketAttachments.id));
  addCandidates(serviceRows, "ticket_attachments (tickets, incidents, service requests)", "attachments", async (row, copy) => {
    const updated = await db.update(ticketAttachments).set({ filePath: copy.filePath })
      .where(and(
        eq(ticketAttachments.id, row.id),
        eq(ticketAttachments.filePath, row.filePath),
      )).returning({ id: ticketAttachments.id });
    return updated.length === 1;
  });

  const knowledgeRows = await db.select({
    id: kbArticleAttachments.id,
    originalName: kbArticleAttachments.originalName,
    fileName: kbArticleAttachments.fileName,
    filePath: kbArticleAttachments.filePath,
    fileSize: kbArticleAttachments.fileSize,
  }).from(kbArticleAttachments).orderBy(asc(kbArticleAttachments.id));
  addCandidates(knowledgeRows, "kb_article_attachments", "knowledge", async (row, copy) => {
    const updated = await db.update(kbArticleAttachments).set({ filePath: copy.filePath })
      .where(and(
        eq(kbArticleAttachments.id, row.id),
        eq(kbArticleAttachments.filePath, row.filePath),
      )).returning({ id: kbArticleAttachments.id });
    return updated.length === 1;
  });
}

async function main() {
  await collectCandidates();
  let migrated = 0;
  let ready = 0;
  let blocked = 0;
  let alreadyManaged = 0;

  for (const row of candidates) {
    try {
      if (isManagedStoredFileReference(row.filePath)) {
        alreadyManaged += 1;
        console.log(`ALREADY-MANAGED table=${row.tableName} id=${row.id} name=${JSON.stringify(row.originalName)}`);
        continue;
      }

      if (!apply) {
        const source = await readStoredFile(row.filePath);
        if (!source.length) throw new Error("The legacy attachment source is empty.");
        if (row.fileSize != null && source.length !== row.fileSize) {
          throw new Error("The legacy attachment size does not match its recorded size.");
        }
        ready += 1;
        console.log(`READY table=${row.tableName} id=${row.id} bytes=${source.length} name=${JSON.stringify(row.originalName)} source=${JSON.stringify(row.filePath)}`);
        continue;
      }

      await migrateLegacyAttachmentReference({
        originalReference: row.filePath,
        expectedSize: row.fileSize,
        readSource: readStoredFile,
        uploadCopy: contents => persistUploadedFile(contents, row.originalName, row.category),
        readCopy: readStoredFile,
        deleteCopy: deleteStoredFile,
        updateRecord: row.updateRecord,
      });
      migrated += 1;
      console.log(`MIGRATED table=${row.tableName} id=${row.id} name=${JSON.stringify(row.originalName)}`);
    } catch (error) {
      blocked += 1;
      console.error(`BLOCKED table=${row.tableName} id=${row.id} name=${JSON.stringify(row.originalName)} reason=${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }

  console.log(
    `${apply ? "Apply" : "Dry run"} summary: ${migrated} migrated, ${ready} ready, ${blocked} blocked, ${alreadyManaged} already managed, ${candidates.length} total.`,
  );
  if (blocked) process.exitCode = 1;
}

try {
  if (process.exitCode !== 2) await main();
} finally {
  await pool.end();
}
