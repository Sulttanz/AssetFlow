import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_UPLOAD_ROOT,
  canonicalizeStoragePath,
  probeStoragePath,
  resolveDefaultUploadRoot,
} from "./storage-paths";

const temporaryDirectories: string[] = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "assetflow-storage-path-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe("storage path guardrails", () => {
  it("uses the on-prem default and honors a configured absolute UPLOAD_DIR", () => {
    expect(resolveDefaultUploadRoot("")).toBe(DEFAULT_UPLOAD_ROOT);
    expect(resolveDefaultUploadRoot("/mnt/assetflow-storage/")).toBe("/mnt/assetflow-storage");
    expect(resolveDefaultUploadRoot(join(process.cwd(), "server/uploads"))).toBe(DEFAULT_UPLOAD_ROOT);
    expect(resolveDefaultUploadRoot("/opt/assetflow/server/uploads")).toBe(DEFAULT_UPLOAD_ROOT);
    expect(() => resolveDefaultUploadRoot("relative/uploads")).toThrow(/absolute/);
  });

  it("normalizes absolute POSIX paths but rejects relative paths and traversal", () => {
    expect(canonicalizeStoragePath("/mnt//assetflow-storage/")).toBe("/mnt/assetflow-storage");
    expect(() => canonicalizeStoragePath("uploads")).toThrow(/absolute/);
    expect(() => canonicalizeStoragePath("/mnt/share/../etc")).toThrow(/traversal/);
    expect(() => canonicalizeStoragePath(`/mnt/storage${String.fromCharCode(0)}bad`)).toThrow(/null bytes/);
  });

  it.each(["\\\\server\\share", "//server/share"])("gives a mount hint for UNC paths: %s", path => {
    expect(() => canonicalizeStoragePath(path)).toThrow(/mounted on Ubuntu/);
  });

  it.each(["/etc", "/etc/assetflow", "/bin", "/usr/local/assetflow", "/boot", "/proc", "/sys", "/dev", "/root", "/opt/assetflow/.env"])(
    "rejects protected path %s",
    path => expect(() => canonicalizeStoragePath(path)).toThrow(/protected/),
  );

  it("rejects the running application's source and environment directory", () => {
    expect(() => canonicalizeStoragePath(join(process.cwd(), ".env"))).toThrow(/protected/);
  });

  it("probes a writable path by writing, reading, deleting, and reporting free space", async () => {
    const parent = await temporaryDirectory();
    const path = join(parent, "nested", "storage");
    const result = await probeStoragePath(path);
    expect(result.path).toBe(path);
    expect(result.freeBytes).toBeGreaterThan(0);
    expect(result.totalBytes).toBeGreaterThanOrEqual(result.freeBytes);
    expect(await readdir(path)).toEqual([]);
  });

  it("rejects unwritable/non-directory paths and symlinks that resolve into protected locations", async () => {
    const parent = await temporaryDirectory();
    const file = join(parent, "not-a-directory");
    await writeFile(file, "file");
    await expect(probeStoragePath(join(file, "uploads"))).rejects.toThrow();

    const protectedLink = join(parent, "protected-link");
    await symlink("/etc", protectedLink);
    await expect(probeStoragePath(join(protectedLink, "assetflow"))).rejects.toThrow(/protected/);
    expect(await readFile(file, "utf8")).toBe("file");
  });

  it("rejects a directory the current service user cannot write to", async () => {
    if (process.geteuid?.() === 0) return;
    const parent = await temporaryDirectory();
    const readOnly = join(parent, "read-only");
    await mkdir(readOnly, { mode: 0o500 });
    await chmod(readOnly, 0o500);
    await expect(probeStoragePath(readOnly)).rejects.toThrow(/cannot write/);
    await chmod(readOnly, 0o700);
  });
});
