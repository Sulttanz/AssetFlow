// @vitest-environment node
import express from "express";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReplitBackupEvidenceStore, type BackupEvidenceStore } from "./backup-evidence-storage";
import { deleteStoredFile, persistUploadedFile, readStoredFile, sendStoredFile } from "./file-storage";
import { LEGACY_UPLOAD_ROOT } from "./storage-paths";

const temporaryDirectories: string[] = [];
const servers: Server[] = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "assetflow-file-storage-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe("shared file storage", () => {
  it("keeps uploads at their recorded local path after the active path changes", async () => {
    const parent = await temporaryDirectory();
    const firstRoot = join(parent, "first");
    const secondRoot = join(parent, "second");
    const original = Buffer.from("evidence uploaded before the path change");
    const replacement = Buffer.from("evidence uploaded after the path change");
    const firstConfig = { mode: "local" as const, localPath: firstRoot, localPathSource: "saved" as const };
    const secondConfig = { mode: "local" as const, localPath: secondRoot, localPathSource: "saved" as const };
    const first = await persistUploadedFile(original, "before.pdf", "backup-evidence", { configuration: firstConfig });
    const second = await persistUploadedFile(replacement, "after.pdf", "backup-evidence", { configuration: secondConfig });

    expect(first.filePath).not.toBe(second.filePath);
    expect(await readStoredFile(first.filePath)).toEqual(original);
    expect(await readStoredFile(second.filePath)).toEqual(replacement);

    const references = new Map([["before", first.filePath], ["after", second.filePath]]);
    const app = express();
    app.get("/download/:key", async (req, res) => {
      const reference = references.get(req.params.key);
      if (!reference) return void res.status(404).end();
      try {
        await sendStoredFile(res, reference, `${req.params.key}.pdf`);
      } catch (error) {
        res.status((error as { status?: number }).status ?? 500).end();
      }
    });
    const server = await new Promise<Server>(resolve => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    const firstDownload = await fetch(`${base}/download/before`);
    const secondDownload = await fetch(`${base}/download/after`);
    expect(firstDownload.status).toBe(200);
    expect(Buffer.from(await firstDownload.arrayBuffer())).toEqual(original);
    expect(secondDownload.status).toBe(200);
    expect(Buffer.from(await secondDownload.arrayBuffer())).toEqual(replacement);

    await deleteStoredFile(first.filePath);
    await deleteStoredFile(second.filePath);
  });

  it("continues to read legacy server/uploads records", async () => {
    const legacyName = `storage-legacy-${randomUUID()}.txt`;
    const legacyPath = join(LEGACY_UPLOAD_ROOT, legacyName);
    const bytes = Buffer.from("legacy upload");
    await mkdir(LEGACY_UPLOAD_ROOT, { recursive: true });
    await writeFile(legacyPath, bytes);
    try {
      expect(await readStoredFile(`server/uploads/${legacyName}`)).toEqual(bytes);
    } finally {
      await rm(legacyPath, { force: true });
    }
  });

  it("does not read a legacy symlink into protected system files", async () => {
    const legacyPath = join(LEGACY_UPLOAD_ROOT, `symlink-${randomUUID()}.txt`);
    await mkdir(LEGACY_UPLOAD_ROOT, { recursive: true });
    await symlink("/etc/passwd", legacyPath);
    try {
      await expect(readStoredFile(legacyPath)).rejects.toThrow(/recognized legacy upload/);
    } finally {
      await rm(legacyPath, { force: true });
    }
  });

  it("blocks a recorded local file replaced with a symlink", async () => {
    const root = await temporaryDirectory();
    const stored = await persistUploadedFile(Buffer.from("private attachment"), "file.txt", "attachments", {
      configuration: { mode: "local", localPath: root, localPathSource: "saved" },
    });
    const path = Buffer.from(stored.filePath.split("/v1/")[1], "base64url").toString();
    await rm(path);
    await symlink("/etc/passwd", path);
    await expect(readStoredFile(stored.filePath)).rejects.toThrow(/location has changed/);
  });

  it("uses cloud in Auto when it is live and falls back to local storage when it is unavailable", async () => {
    const parent = await temporaryDirectory();
    const cloudObjects = new Map<string, Buffer>();
    const store: BackupEvidenceStore = {
      upload: vi.fn(async (objectName, contents) => {
        cloudObjects.set(objectName, Buffer.from(contents));
        return `replit-app-storage://${objectName}`;
      }),
      download: async reference => {
        const objectName = reference.replace("replit-app-storage://", "");
        const object = cloudObjects.get(objectName);
        if (!object) throw new Error("not found");
        return Buffer.from(object);
      },
      delete: vi.fn(async reference => {
        cloudObjects.delete(reference.replace("replit-app-storage://", ""));
      }),
    };
    const configuration = {
      mode: "auto" as const,
      localPath: join(parent, "auto-local"),
      localPathSource: "saved" as const,
    };

    const cloudBytes = Buffer.from("cloud evidence");
    const cloudFile = await persistUploadedFile(cloudBytes, "cloud.txt", "backup-evidence", {
      configuration,
      store,
      cloudProbe: async () => true,
    });
    expect(cloudFile.filePath).toMatch(/^replit-app-storage:\/\//);
    expect(await readStoredFile(cloudFile.filePath, store)).toEqual(cloudBytes);

    const offlineBytes = Buffer.from("offline evidence");
    const offlineFile = await persistUploadedFile(offlineBytes, "offline.txt", "backup-evidence", {
      configuration,
      store,
      cloudProbe: async () => false,
    });
    expect(offlineFile.filePath).toMatch(/^assetflow-local:\/\//);
    expect(await readStoredFile(offlineFile.filePath)).toEqual(offlineBytes);
    expect(store.upload).toHaveBeenCalledTimes(1);
  });

  it("falls back locally when an Auto cloud upload fails after the availability probe", async () => {
    const parent = await temporaryDirectory();
    const store: BackupEvidenceStore = {
      upload: vi.fn(async () => { throw new Error("temporary cloud write failure"); }),
      download: vi.fn(async () => { throw new Error("not found"); }),
      delete: vi.fn(async () => undefined),
    };
    const contents = Buffer.from("locally preserved during a cloud write failure");
    const stored = await persistUploadedFile(contents, "fallback.txt", "attachments", {
      configuration: {
        mode: "auto",
        localPath: join(parent, "auto-fallback"),
        localPathSource: "saved",
      },
      store,
      cloudProbe: async () => true,
    });

    expect(stored.filePath).toMatch(/^assetflow-local:\/\//);
    expect(await readStoredFile(stored.filePath)).toEqual(contents);
    expect(store.upload).toHaveBeenCalledOnce();
  });

  it("does not silently save Cloud-mode uploads to a server-local directory", async () => {
    const parent = await temporaryDirectory();
    const localPath = join(parent, "cloud-only");
    const store: BackupEvidenceStore = {
      upload: vi.fn(async () => { throw new Error("cloud write denied"); }),
      download: vi.fn(async () => { throw new Error("not found"); }),
      delete: vi.fn(async () => undefined),
    };

    await expect(persistUploadedFile(Buffer.from("cloud-only file"), "cloud.txt", "attachments", {
      configuration: { mode: "cloud", localPath, localPathSource: "saved" },
      store,
    })).rejects.toMatchObject({ status: 503, message: "cloud write denied" });
    expect(store.upload).toHaveBeenCalledOnce();
    expect(await readdir(parent)).toEqual([]);
  });

  it("downloads a cloud upload through a fresh storage client after a server replacement", async () => {
    const cloudObjects = new Map<string, Buffer>();
    const createClient = () => ({
      uploadFromBytes: vi.fn(async (name: string, contents: Buffer) => {
        cloudObjects.set(name, Buffer.from(contents));
        return { ok: true as const, value: null };
      }),
      downloadAsBytes: vi.fn(async (name: string) => {
        const contents = cloudObjects.get(name);
        return contents
          ? { ok: true as const, value: [Buffer.from(contents)] as [Buffer] }
          : { ok: false as const, error: new Error("Object not found") };
      }),
      delete: vi.fn(async (name: string) => {
        cloudObjects.delete(name);
        return { ok: true as const, value: null };
      }),
    });
    const firstClient = createClient();
    const replacementClient = createClient();
    const firstServerStore = createReplitBackupEvidenceStore(firstClient);
    const replacementServerStore = createReplitBackupEvidenceStore(replacementClient);
    const contents = Buffer.from("attachment shared between application servers");
    const uploaded = await persistUploadedFile(contents, "handover.pdf", "attachments", {
      configuration: {
        mode: "cloud",
        localPath: "/var/lib/assetflow/uploads",
        localPathSource: "saved",
      },
      store: firstServerStore,
    });

    expect(uploaded.filePath).toMatch(/^replit-app-storage:\/\/assetflow-uploads\/attachments\//);
    expect(await readStoredFile(uploaded.filePath, replacementServerStore)).toEqual(contents);
    expect(replacementClient.downloadAsBytes).toHaveBeenCalledOnce();
  });
});
