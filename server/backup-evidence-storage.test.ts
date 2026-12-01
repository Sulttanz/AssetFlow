import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createReplitBackupEvidenceStore,
  getBackupEvidenceObjectName,
  makeBackupEvidenceObjectName,
  makeBackupEvidenceObjectReference,
  migrateBackupEvidenceReference,
  type BackupEvidenceStore,
} from "./backup-evidence-storage";

const digestOf = (contents: Buffer) => createHash("sha256").update(contents).digest("hex");

describe("shared backup evidence storage", () => {
  it("stores, retrieves, and removes private App Storage objects by their path references", async () => {
    const objects = new Map<string, Buffer>();
    const client = {
      uploadFromBytes: vi.fn(async (name: string, contents: Buffer) => {
        objects.set(name, Buffer.from(contents));
        return { ok: true as const, value: null };
      }),
      downloadAsBytes: vi.fn(async (name: string) => ({
        ok: true as const,
        value: [Buffer.from(objects.get(name)!) ] as [Buffer],
      })),
      delete: vi.fn(async (name: string) => {
        objects.delete(name);
        return { ok: true as const, value: null };
      }),
    };
    const store = createReplitBackupEvidenceStore(client);
    const objectName = makeBackupEvidenceObjectName("attachment-id", "backup.pdf");
    const reference = await store.upload(objectName, Buffer.from("%PDF-1.7"));

    expect(reference).toBe(`replit-app-storage://${objectName}`);
    expect(getBackupEvidenceObjectName(reference)).toBe(objectName);
    expect(await store.download(reference)).toEqual(Buffer.from("%PDF-1.7"));
    await store.delete(reference);
    expect(objects.size).toBe(0);
  });

  it("copies and verifies the remote bytes before switching the database reference", async () => {
    const contents = Buffer.from("%PDF-1.7 legacy file");
    const objects = new Map<string, Buffer>();
    const events: string[] = [];
    const store: BackupEvidenceStore = {
      async upload(objectName, bytes) {
        events.push("upload");
        objects.set(objectName, Buffer.from(bytes));
        return makeBackupEvidenceObjectReference(objectName);
      },
      async download(reference) {
        events.push("download");
        return Buffer.from(objects.get(getBackupEvidenceObjectName(reference)!)!);
      },
      async delete() {
        events.push("delete");
      },
    };
    const result = await migrateBackupEvidenceReference({
      originalReference: "/legacy/backup.pdf",
      objectName: "backup-evidence/attachment-id.pdf",
      expectedDigest: digestOf(contents),
      readLocalFile: async () => contents,
      store,
      updateReference: async reference => {
        events.push("update");
        expect(reference).toBe("replit-app-storage://backup-evidence/attachment-id.pdf");
        return true;
      },
    });

    expect(result).toBe("migrated");
    expect(events).toEqual(["upload", "download", "update"]);
    expect(contents.toString()).toBe("%PDF-1.7 legacy file");
  });

  it("leaves the legacy reference unchanged when the trusted digest is missing or mismatched", async () => {
    const contents = Buffer.from("legacy file");
    const upload = vi.fn();
    const updateReference = vi.fn(async () => true);
    const store: BackupEvidenceStore = {
      upload,
      download: vi.fn(),
      delete: vi.fn(),
    };
    const options = {
      originalReference: "/legacy/backup.pdf",
      objectName: "backup-evidence/attachment-id.pdf",
      readLocalFile: async () => contents,
      store,
      updateReference,
    };

    await expect(migrateBackupEvidenceReference({ ...options, expectedDigest: null }))
      .rejects.toThrow(/trusted SHA-256 digest/);
    await expect(migrateBackupEvidenceReference({ ...options, expectedDigest: digestOf(Buffer.from("other bytes")) }))
      .rejects.toThrow(/does not match/);
    expect(upload).not.toHaveBeenCalled();
    expect(updateReference).not.toHaveBeenCalled();
  });

  it("does not switch references when the remote copy fails digest verification", async () => {
    const updateReference = vi.fn(async () => true);
    const store: BackupEvidenceStore = {
      upload: async objectName => makeBackupEvidenceObjectReference(objectName),
      download: async () => Buffer.from("corrupt remote bytes"),
      delete: vi.fn(),
    };

    await expect(migrateBackupEvidenceReference({
      originalReference: "/legacy/backup.pdf",
      objectName: "backup-evidence/attachment-id.pdf",
      expectedDigest: digestOf(Buffer.from("trusted original")),
      readLocalFile: async () => Buffer.from("trusted original"),
      store,
      updateReference,
    })).rejects.toThrow(/failed SHA-256 verification/);
    expect(updateReference).not.toHaveBeenCalled();
  });

  it("rejects malformed App Storage references and never migrates an already-shared object", async () => {
    expect(() => makeBackupEvidenceObjectReference("backup-evidence/../outside")).toThrow(/Invalid/);
    expect(() => getBackupEvidenceObjectName("replit-app-storage://other-bucket/object")).toThrow(/Invalid/);
    const updateReference = vi.fn();
    const result = await migrateBackupEvidenceReference({
      originalReference: "replit-app-storage://backup-evidence/existing.pdf",
      objectName: "backup-evidence/existing.pdf",
      expectedDigest: null,
      readLocalFile: vi.fn(),
      store: {
        upload: vi.fn(),
        download: vi.fn(),
        delete: vi.fn(),
      },
      updateReference,
    });
    expect(result).toBe("already-shared");
    expect(updateReference).not.toHaveBeenCalled();
  });
});
