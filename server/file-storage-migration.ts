import { isManagedStoredFileReference, type StoredUpload } from "./file-storage";

export type LegacyAttachmentMigrationOptions = {
  originalReference: string;
  expectedSize?: number | null;
  readSource: (reference: string) => Promise<Buffer>;
  uploadCopy: (contents: Buffer) => Promise<StoredUpload>;
  readCopy: (reference: string) => Promise<Buffer>;
  deleteCopy: (reference: string) => Promise<void>;
  updateRecord: (copy: StoredUpload) => Promise<boolean>;
};

async function removeUnreferencedCopy(
  reference: string,
  originalReference: string,
  deleteCopy: (reference: string) => Promise<void>,
) {
  if (reference === originalReference) return;
  try {
    await deleteCopy(reference);
  } catch {
    // Cleanup is best-effort; the original reference remains untouched.
  }
}

/**
 * Copy one legacy attachment, compare exact bytes, then switch its DB reference.
 * The source is never changed or removed. If the DB update outcome is unknown,
 * the verified copy is retained so a committed reference cannot become broken.
 */
export async function migrateLegacyAttachmentReference(
  options: LegacyAttachmentMigrationOptions,
): Promise<"migrated" | "already-managed"> {
  if (isManagedStoredFileReference(options.originalReference)) return "already-managed";

  const source = await options.readSource(options.originalReference);
  if (!Buffer.isBuffer(source) || source.length === 0) {
    throw new Error("The legacy attachment source is empty or unavailable.");
  }
  if (options.expectedSize != null && source.length !== options.expectedSize) {
    throw new Error("The legacy attachment size does not match its recorded size.");
  }

  const copy = await options.uploadCopy(source);
  if (!copy.filePath || copy.filePath === options.originalReference) {
    throw new Error("The destination did not create a separate attachment copy.");
  }

  let copied: Buffer;
  try {
    copied = await options.readCopy(copy.filePath);
    if (!Buffer.isBuffer(copied) || copied.length !== source.length || !copied.equals(source)) {
      throw new Error("The destination copy did not match the original attachment bytes.");
    }
  } catch (error) {
    await removeUnreferencedCopy(copy.filePath, options.originalReference, options.deleteCopy);
    throw error;
  }

  let updated: boolean;
  try {
    updated = await options.updateRecord(copy);
  } catch (error) {
    // A lost database connection can make commit status ambiguous. Keep the
    // verified copy rather than risk deleting a file the row now references.
    throw error;
  }
  if (!updated) {
    await removeUnreferencedCopy(copy.filePath, options.originalReference, options.deleteCopy);
    throw new Error("The attachment record changed before its storage reference could be updated.");
  }

  return "migrated";
}
