import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, statfs, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";

export const DEFAULT_UPLOAD_ROOT = "/var/lib/assetflow/uploads";
export const LEGACY_UPLOAD_ROOT = resolve(process.cwd(), "server/uploads");
const FORBIDDEN_ROOTS = [
  "/etc", "/bin", "/sbin", "/usr", "/boot", "/proc", "/sys", "/dev", "/root", "/opt/assetflow",
];

export class StoragePathError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function resolveDefaultUploadRoot(envPath = process.env.UPLOAD_DIR): string {
  const configured = envPath?.trim();
  if (!configured || isLegacyUploadPath(configured)) return DEFAULT_UPLOAD_ROOT;
  return canonicalizeStoragePath(configured);
}

function pathContains(root: string, candidate: string): boolean {
  const normalizedRoot = normalize(root);
  const normalizedCandidate = normalize(candidate);
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}${sep}`);
}

export function isLegacyUploadPath(value: string): boolean {
  const absolutePath = resolve(value);
  return [
    LEGACY_UPLOAD_ROOT,
    resolve("/opt/assetflow/server/uploads"),
  ].some(root => pathContains(root, absolutePath));
}

function rejectProtectedPath(candidate: string): void {
  const protectedRoots = [
    ...FORBIDDEN_ROOTS,
    process.cwd(),
    ...(process.env.APP_DIR ? [resolve(process.env.APP_DIR)] : []),
  ];
  if (protectedRoots.some(root => pathContains(root, candidate))) {
    throw new StoragePathError("Choose a storage directory outside protected system and application paths.");
  }
  if (candidate === sep) {
    throw new StoragePathError("The filesystem root cannot be used as an upload directory.");
  }
}

export function canonicalizeStoragePath(value: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new StoragePathError("Enter an absolute Ubuntu directory path.");
  }
  const input = value.trim();
  if (input.startsWith("\\\\") || input.startsWith("//")) {
    throw new StoragePathError("Windows and NAS shares must first be mounted on Ubuntu, for example /mnt/assetflow-storage.");
  }
  if (input.includes("\0")) {
    throw new StoragePathError("Storage paths cannot contain null bytes.");
  }
  if (input.includes("\\")) {
    throw new StoragePathError("Use an absolute POSIX path with forward slashes.");
  }
  if (!isAbsolute(input)) {
    throw new StoragePathError("Enter an absolute path beginning with /.");
  }
  if (input.split("/").includes("..")) {
    throw new StoragePathError("Storage paths cannot contain '..' traversal segments.");
  }

  const normalized = normalize(input);
  const canonical = normalized === sep ? normalized : normalized.replace(/\/+$/, "");
  rejectProtectedPath(canonical);
  return canonical;
}

async function resolveWithoutFollowingIntoProtectedPath(canonicalPath: string): Promise<string> {
  let ancestor = canonicalPath;
  const suffix: string[] = [];
  while (true) {
    try {
      const actualAncestor = await realpath(ancestor);
      const actualPath = resolve(actualAncestor, ...suffix);
      rejectProtectedPath(actualPath);
      return actualPath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw error;
      suffix.unshift(basename(ancestor));
      ancestor = parent;
    }
  }
}

function storagePathFailure(error: unknown): StoragePathError {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
    return new StoragePathError("The AssetFlow service account cannot write to this path. Check mount permissions and ownership.");
  }
  if (code === "ENOTDIR") {
    return new StoragePathError("A path component is not a directory. Choose a mounted directory path.");
  }
  if (error instanceof StoragePathError) return error;
  return new StoragePathError("The path could not be created or verified. Check the mount and directory permissions.");
}

export type StoragePathProbe = {
  path: string;
  freeBytes: number;
  totalBytes: number;
};

export async function probeStoragePath(value: string): Promise<StoragePathProbe> {
  const canonicalPath = canonicalizeStoragePath(value);
  let actualPath: string;
  try {
    actualPath = await resolveWithoutFollowingIntoProtectedPath(canonicalPath);
    await mkdir(actualPath, { recursive: true, mode: 0o750 });
    actualPath = await realpath(actualPath);
    rejectProtectedPath(actualPath);

    const probePath = join(actualPath, `.assetflow-storage-probe-${randomUUID()}`);
    const contents = Buffer.from(randomUUID(), "utf8");
    try {
      const handle = await open(probePath, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      try {
        await handle.writeFile(contents);
        const readBack = Buffer.alloc(contents.length);
        const result = await handle.read(readBack, 0, readBack.length, 0);
        if (result.bytesRead !== contents.length || !readBack.equals(contents)) {
          throw new StoragePathError("The storage path probe could not read back the exact bytes it wrote.");
        }
      } finally {
        await handle.close();
      }
    } finally {
      await unlink(probePath).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      });
    }

    const stats = await statfs(actualPath);
    return {
      path: actualPath,
      freeBytes: Number(stats.bavail) * Number(stats.bsize),
      totalBytes: Number(stats.blocks) * Number(stats.bsize),
    };
  } catch (error) {
    throw storagePathFailure(error);
  }
}
