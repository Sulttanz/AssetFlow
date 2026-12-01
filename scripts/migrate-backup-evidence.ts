import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { and, eq } from "drizzle-orm";
import { backupEvidenceAttachments } from "@shared/schema";
import { db, pool } from "../server/db";
import { matchesEvidenceDigest } from "../server/backup-evidence-integrity";
import { resolveBackupEvidenceSourcePath } from "../server/backup-evidence-migration";
import { DEFAULT_UPLOAD_ROOT } from "../server/storage-paths";
import {
  appStorageBackupEvidenceStore,
  getBackupEvidenceObjectName,
  makeBackupEvidenceObjectName,
  migrateBackupEvidenceReference,
} from "../server/backup-evidence-storage";

const apply = process.argv.includes("--apply");
const evidenceRoots = [
  ...(process.env.BACKUP_EVIDENCE_UPLOAD_DIR ? [resolve(process.env.BACKUP_EVIDENCE_UPLOAD_DIR)] : []),
  resolve(process.env.UPLOAD_DIR || DEFAULT_UPLOAD_ROOT, "backup-evidence"),
  resolve("server/uploads/backup-evidence"),
  resolve("/opt/assetflow/server/uploads/backup-evidence"),
];

async function main() {
  const rows = await db.select({
    id: backupEvidenceAttachments.id,
    fileName: backupEvidenceAttachments.fileName,
    filePath: backupEvidenceAttachments.filePath,
    sha256Digest: backupEvidenceAttachments.sha256Digest,
  }).from(backupEvidenceAttachments).orderBy(backupEvidenceAttachments.uploadedAt);

  let migrated = 0;
  let ready = 0;
  let blocked = 0;
  let alreadyShared = 0;

  for (const row of rows) {
    if (getBackupEvidenceObjectName(row.filePath)) {
      alreadyShared += 1;
      continue;
    }
    try {
      if (!row.sha256Digest) throw new Error("No trusted SHA-256 digest; re-upload or independently verify this file first");
      const localPath = await resolveBackupEvidenceSourcePath(row.filePath, evidenceRoots);
      const contents = await readFile(localPath);
      if (!matchesEvidenceDigest(contents, row.sha256Digest)) {
        throw new Error("Local file does not match its recorded SHA-256 digest");
      }
      ready += 1;
      if (!apply) continue;

      await migrateBackupEvidenceReference({
        originalReference: row.filePath,
        objectName: makeBackupEvidenceObjectName(row.id, row.fileName),
        expectedDigest: row.sha256Digest,
        readLocalFile: async () => contents,
        store: appStorageBackupEvidenceStore,
        updateReference: async nextReference => {
          const updated = await db.update(backupEvidenceAttachments)
            .set({ filePath: nextReference })
            .where(and(
              eq(backupEvidenceAttachments.id, row.id),
              eq(backupEvidenceAttachments.filePath, row.filePath),
            ))
            .returning({ id: backupEvidenceAttachments.id });
          return updated.length === 1;
        },
      });
      migrated += 1;
      console.log(`Migrated evidence attachment ${row.id}`);
    } catch (error) {
      blocked += 1;
      console.error(`Could not migrate evidence attachment ${row.id}: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }

  console.log(`${apply ? "Migration" : "Dry run"} summary: ${migrated} migrated, ${ready} ready, ${blocked} blocked, ${alreadyShared} already in App Storage.`);
  if (blocked) process.exitCode = 1;
}

try {
  await main();
} finally {
  await pool.end();
}
