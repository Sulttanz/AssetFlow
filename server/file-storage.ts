import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, unlink, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep, join } from "node:path";
import type { Response } from "express";
import {
  appStorageBackupEvidenceStore,
  getAppStorageObjectName,
  makeAppStorageObjectReference,
  type BackupEvidenceStore,
} from "./backup-evidence-storage";
import {
  getLocalStoragePathCandidates,
  getStorageConfigurationForFiles,
  probeAppStorage,
  type StorageConfiguration,
} from "./storage-configuration";
import { canonicalizeStoragePath, LEGACY_UPLOAD_ROOT, probeStoragePath } from "./storage-paths";

const localReferencePrefix = "assetflow-local://";
const localReferenceVersion = "v1/";
const notFoundCode = "ENOENT";

export type FileStorageCategory = "backup-evidence" | "attachments" | "project-documents" | "knowledge";
export type StoredUpload = { fileName: string; filePath: string };

export class StoredFileError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function localReference(absolutePath: string): string {
  const encoded = Buffer.from(absolutePath, "utf8").toString("base64url");
  return `${localReferencePrefix}${localReferenceVersion}${encoded}`;
}

function localPathFromReference(reference: string): string {
  if (!reference.startsWith(`${localReferencePrefix}${localReferenceVersion}`)) {
    throw new StoredFileError("The stored file location is invalid.", 404);
  }
  const encoded = reference.slice(`${localReferencePrefix}${localReferenceVersion}`.length);
  const decoded = Buffer.from(encoded, "base64url").toString("utf8");
  if (!decoded || !isAbsolute(decoded) || resolve(decoded) !== decoded) {
    throw new StoredFileError("The stored file location is invalid.", 404);
  }
  try {
    return canonicalizeStoragePath(decoded);
  } catch {
    throw new StoredFileError("The stored file location is not permitted.", 404);
  }
}

export function isManagedStoredFileReference(reference: string): boolean {
  if (reference.startsWith(localReferencePrefix)) {
    localPathFromReference(reference);
    return true;
  }
  return getAppStorageObjectName(reference) !== null;
}

function allowedLegacyRoots(): string[] {
  const roots = [
    LEGACY_UPLOAD_ROOT,
    resolve("/opt/assetflow/server/uploads"),
    "/var/lib/assetflow/uploads",
  ];
  for (const environmentVariable of ["UPLOAD_DIR", "BACKUP_EVIDENCE_UPLOAD_DIR", "PROJECT_DOCUMENT_UPLOAD_DIR"]) {
    const configured = process.env[environmentVariable];
    if (!configured) continue;
    try {
      roots.push(canonicalizeStoragePath(resolve(configured)));
    } catch {
      // An invalid environment value is never trusted as a legacy read root.
    }
  }
  return Array.from(new Set(roots.map(root => resolve(root))));
}

function isUnder(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function resolveLegacyLocation(reference: string): string {
  const absolute = isAbsolute(reference) ? resolve(reference) : resolve(process.cwd(), reference);
  if (!allowedLegacyRoots().some(root => isUnder(root, absolute))) {
    throw new StoredFileError("The stored file location is not a recognized legacy upload.", 404);
  }
  return absolute;
}

async function verifiedLocalLocation(reference: string): Promise<string> {
  const modern = reference.startsWith(localReferencePrefix);
  const location = modern ? localPathFromReference(reference) : resolveLegacyLocation(reference);
  const actual = await realpath(location);
  if (modern) {
    // An administrator-selected mount may disappear or be replaced by a symlink.
    // Only read the exact canonical file location recorded at upload time.
    if (actual !== location) throw new StoredFileError("The stored file location has changed.", 404);
    canonicalizeStoragePath(actual);
  } else {
    // Legacy directories remain readable, but must not serve symlinks into
    // sensitive files outside the approved historical upload roots.
    resolveLegacyLocation(actual);
    const root = allowedLegacyRoots().find(candidate => isUnder(candidate, location));
    if (!root || !isUnder(await realpath(root), actual)) {
      throw new StoredFileError("The stored file resolves outside its upload directory.", 404);
    }
  }
  return actual;
}

function safeExtension(originalName: string): string {
  const extension = extname(originalName).toLowerCase();
  return /^\.[a-z0-9]{1,12}$/.test(extension) ? extension : "";
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error(timeoutMessage)), timeoutMs);
    promise.then(
      result => {
        clearTimeout(timer);
        resolvePromise(result);
      },
      error => {
        clearTimeout(timer);
        rejectPromise(error);
      },
    );
  });
}

async function uploadCloudFile(
  store: BackupEvidenceStore,
  objectName: string,
  contents: Buffer,
  timeoutMs: number,
): Promise<string> {
  const pending = store.upload(objectName, contents);
  try {
    return await withTimeout(pending, timeoutMs, "Cloud Storage did not respond in time.");
  } catch (error) {
    // If a slow upload eventually finishes after Auto has fallen back to disk,
    // remove that unreferenced object rather than leaving it behind.
    void pending.then(reference => store.delete(reference).catch(() => {}), () => {});
    throw error;
  }
}

async function persistToLocal(
  configuration: StorageConfiguration,
  category: FileStorageCategory,
  fileName: string,
  contents: Buffer,
): Promise<string> {
  let lastError: unknown;
  for (const candidate of await getLocalStoragePathCandidates(configuration)) {
    try {
      const probe = await probeStoragePath(candidate);
      const root = probe.path;
      const categoryDirectory = join(root, category);
      await mkdir(categoryDirectory, { recursive: true, mode: 0o750 });
      const actualDirectory = await realpath(categoryDirectory);
      const relativeDirectory = relative(root, actualDirectory);
      if (relativeDirectory === ".." || relativeDirectory.startsWith(`..${sep}`) || isAbsolute(relativeDirectory)) {
        throw new StoredFileError("The selected storage directory resolves outside its configured root.", 400);
      }
      canonicalizeStoragePath(actualDirectory);
      const filePath = join(actualDirectory, fileName);
      await writeFile(filePath, contents, { flag: "wx", mode: 0o640 });
      return filePath;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw new StoredFileError("No writable local storage path is available.", 503);
}

export async function persistUploadedFile(
  contents: Buffer,
  originalName: string,
  category: FileStorageCategory,
  options: {
    configuration?: StorageConfiguration;
    store?: BackupEvidenceStore;
    cloudProbe?: () => Promise<boolean>;
    fileName?: string;
  } = {},
): Promise<StoredUpload> {
  if (!Buffer.isBuffer(contents) || contents.length === 0) {
    throw new StoredFileError("The uploaded file is empty or invalid.", 400);
  }
  const configuration = options.configuration ?? await getStorageConfigurationForFiles();
  const store = options.store ?? appStorageBackupEvidenceStore;
  const injectedStore = options.store !== undefined;
  const fileName = options.fileName ?? `${randomUUID()}${safeExtension(originalName)}`;
  if (!/^[a-f0-9-]{36}(?:\.[a-z0-9]{1,12})?$/i.test(fileName)) {
    throw new StoredFileError("The generated storage filename is invalid.", 400);
  }
  const objectName = category === "backup-evidence"
    ? `backup-evidence/${fileName}`
    : `assetflow-uploads/${category}/${fileName}`;

  if (configuration.mode !== "local") {
    const cloudReady = configuration.mode === "cloud"
      ? true
      : options.cloudProbe
        ? await options.cloudProbe()
        : injectedStore || await probeAppStorage({ timeoutMs: 1200 });
    if (cloudReady) {
      try {
        const filePath = await uploadCloudFile(store, objectName, contents, configuration.mode === "cloud" ? 5000 : 1800);
        return { fileName, filePath };
      } catch (error) {
        if (configuration.mode === "cloud") {
          throw new StoredFileError(
            error instanceof Error ? error.message : "Cloud Storage upload failed.",
            503,
          );
        }
      }
    } else if (configuration.mode === "cloud") {
      throw new StoredFileError("Cloud Storage is unavailable. Check the configured App Storage bucket.", 503);
    }
  }

  const absolutePath = await persistToLocal(configuration, category, fileName, contents);
  return { fileName, filePath: localReference(absolutePath) };
}

export async function readStoredFile(filePath: string, store: BackupEvidenceStore = appStorageBackupEvidenceStore): Promise<Buffer> {
  try {
    if (filePath.startsWith(localReferencePrefix)) {
      return await readLocalFile(filePath);
    }
    const objectName = getAppStorageObjectName(filePath);
    if (objectName) {
      return await store.download(makeAppStorageObjectReference(objectName));
    }
    return await readLocalFile(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === notFoundCode) {
      throw new StoredFileError("The requested attachment is no longer available.", 404);
    }
    if (error instanceof StoredFileError) throw error;
    throw new StoredFileError("The attachment could not be read from its storage location.", 503);
  }
}

async function readLocalFile(reference: string): Promise<Buffer> {
  const location = await verifiedLocalLocation(reference);
  const handle = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!(await handle.stat()).isFile()) throw new StoredFileError("The stored attachment is not a regular file.", 404);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export async function deleteStoredFile(
  filePath: string,
  store: BackupEvidenceStore = appStorageBackupEvidenceStore,
): Promise<void> {
  try {
    if (filePath.startsWith(localReferencePrefix)) {
      await unlink(await verifiedLocalLocation(filePath));
      return;
    }
    const objectName = getAppStorageObjectName(filePath);
    if (objectName) {
      await store.delete(makeAppStorageObjectReference(objectName));
      return;
    }
    await unlink(await verifiedLocalLocation(filePath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === notFoundCode) return;
    if (error instanceof StoredFileError) throw error;
    throw new StoredFileError("The attachment could not be deleted from its storage location.", 503);
  }
}

export async function sendStoredFile(
  res: Response,
  filePath: string,
  downloadName: string,
  store: BackupEvidenceStore = appStorageBackupEvidenceStore,
) {
  const contents = await readStoredFile(filePath, store);
  return res.attachment(downloadName).send(contents);
}
