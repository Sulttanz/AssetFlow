import type { Client } from "@replit/object-storage";
import { extname } from "node:path";
import { matchesEvidenceDigest } from "./backup-evidence-integrity";

const objectReferencePrefix = "replit-app-storage://";
const objectNamePrefix = "backup-evidence/";
const uploadedObjectNamePrefix = "assetflow-uploads/";

export interface BackupEvidenceStore {
  upload(objectName: string, contents: Buffer): Promise<string>;
  download(reference: string): Promise<Buffer>;
  delete(reference: string): Promise<void>;
}

type ObjectStorageClient = Pick<Client, "uploadFromBytes" | "downloadAsBytes" | "delete">;

export function makeBackupEvidenceObjectName(id: string, originalName: string): string {
  const extension = extname(originalName).toLowerCase();
  return `${objectNamePrefix}${id}${extension}`;
}

export function makeAppStorageObjectReference(objectName: string): string {
  if (!isSupportedObjectName(objectName)) {
    throw new Error("Invalid App Storage object name");
  }
  return `${objectReferencePrefix}${objectName}`;
}

export function makeBackupEvidenceObjectReference(objectName: string): string {
  if (!objectName.startsWith(objectNamePrefix)) {
    throw new Error("Invalid backup evidence object name");
  }
  return makeAppStorageObjectReference(objectName);
}

function isSupportedObjectName(objectName: string): boolean {
  return (objectName.startsWith(objectNamePrefix) || objectName.startsWith(uploadedObjectNamePrefix)) &&
    !objectName.includes("..") && !objectName.includes("\\") && !objectName.includes("\0");
}

export function getAppStorageObjectName(reference: string): string | null {
  if (!reference.startsWith(objectReferencePrefix)) return null;
  const objectName = reference.slice(objectReferencePrefix.length);
  if (!isSupportedObjectName(objectName)) {
    throw new Error("Invalid App Storage reference");
  }
  return objectName;
}

export function getBackupEvidenceObjectName(reference: string): string | null {
  const objectName = getAppStorageObjectName(reference);
  if (!objectName) return null;
  if (!objectName.startsWith(objectNamePrefix)) {
    throw new Error("Invalid backup evidence storage reference");
  }
  return objectName;
}

function assertStorageResult(result: { ok: boolean; error?: unknown }, action: string): void {
  if (!result.ok) {
    const message = result.error instanceof Error ? result.error.message : String(result.error ?? "Unknown error");
    throw new Error(`Could not ${action} data in App Storage: ${message}`);
  }
}

export function createReplitBackupEvidenceStore(client: ObjectStorageClient): BackupEvidenceStore {
  return {
    async upload(objectName, contents) {
      const reference = makeAppStorageObjectReference(objectName);
      const result = await client.uploadFromBytes(objectName, contents);
      assertStorageResult(result, "store");
      return reference;
    },
    async download(reference) {
      const objectName = getAppStorageObjectName(reference);
      if (!objectName) throw new Error("Not an App Storage backup evidence reference");
      const result = await client.downloadAsBytes(objectName);
      assertStorageResult(result, "download");
      if (!result.ok) throw new Error("Could not download backup evidence from App Storage");
      return result.value[0];
    },
    async delete(reference) {
      const objectName = getAppStorageObjectName(reference);
      if (!objectName) throw new Error("Not an App Storage backup evidence reference");
      const result = await client.delete(objectName);
      assertStorageResult(result, "remove");
    },
  };
}

let appStorageStorePromise: Promise<BackupEvidenceStore> | undefined;

function getAppStorageStore(): Promise<BackupEvidenceStore> {
  if (!appStorageStorePromise) {
    appStorageStorePromise = import("@replit/object-storage")
      .then(({ Client }) => createReplitBackupEvidenceStore(new Client()));
  }
  return appStorageStorePromise;
}

async function withAppStorageStore<T>(operation: (store: BackupEvidenceStore) => Promise<T>): Promise<T> {
  const pending = getAppStorageStore();
  try {
    return await operation(await pending);
  } catch (error) {
    // The SDK caches initialization failures. Discard that client so an Auto
    // deployment which starts offline can recover after its bucket comes online.
    if (appStorageStorePromise === pending) appStorageStorePromise = undefined;
    throw error;
  }
}

export const appStorageBackupEvidenceStore: BackupEvidenceStore = {
  async upload(objectName, contents) {
    return withAppStorageStore(store => store.upload(objectName, contents));
  },
  async download(reference) {
    return withAppStorageStore(store => store.download(reference));
  },
  async delete(reference) {
    return withAppStorageStore(store => store.delete(reference));
  },
};

export async function migrateBackupEvidenceReference(options: {
  originalReference: string;
  objectName: string;
  expectedDigest: string | null;
  readLocalFile: (path: string) => Promise<Buffer>;
  store: BackupEvidenceStore;
  updateReference: (nextReference: string) => Promise<boolean>;
}): Promise<"migrated" | "already-shared"> {
  if (getBackupEvidenceObjectName(options.originalReference)) return "already-shared";
  if (!options.expectedDigest) {
    throw new Error("A trusted SHA-256 digest is required before migrating this legacy file");
  }

  const originalContents = await options.readLocalFile(options.originalReference);
  if (!matchesEvidenceDigest(originalContents, options.expectedDigest)) {
    throw new Error("The legacy file does not match its recorded SHA-256 digest");
  }

  const nextReference = await options.store.upload(options.objectName, originalContents);
  const storedContents = await options.store.download(nextReference);
  if (!matchesEvidenceDigest(storedContents, options.expectedDigest)) {
    throw new Error("The App Storage copy failed SHA-256 verification");
  }

  if (!await options.updateReference(nextReference)) {
    throw new Error("The evidence record changed before its storage reference could be updated");
  }
  return "migrated";
}
