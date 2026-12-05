import { describe, expect, it, vi } from "vitest";
import { migrateLegacyAttachmentReference } from "./file-storage-migration";

const managedCopy = {
  fileName: "2f1d1c56-2047-4c22-aef5-67dc8f57b3da.pdf",
  filePath: "replit-app-storage://assetflow-uploads/attachments/2f1d1c56-2047-4c22-aef5-67dc8f57b3da.pdf",
};

describe("legacy attachment migration", () => {
  it("skips references already managed by the shared storage backend", async () => {
    const readSource = vi.fn();
    await expect(migrateLegacyAttachmentReference({
      originalReference: managedCopy.filePath,
      readSource,
      uploadCopy: vi.fn(),
      readCopy: vi.fn(),
      deleteCopy: vi.fn(),
      updateRecord: vi.fn(),
    })).resolves.toBe("already-managed");
    expect(readSource).not.toHaveBeenCalled();
  });

  it("verifies exact copied bytes before switching the record and leaves source untouched", async () => {
    const source = Buffer.from("original attachment");
    const originalBefore = Buffer.from(source);
    const order: string[] = [];
    const result = await migrateLegacyAttachmentReference({
      originalReference: "/var/lib/assetflow/uploads/legacy/source.pdf",
      expectedSize: source.length,
      readSource: async () => {
        order.push("read-source");
        return source;
      },
      uploadCopy: async contents => {
        order.push("upload-copy");
        expect(contents).toEqual(source);
        return managedCopy;
      },
      readCopy: async () => {
        order.push("read-copy");
        return Buffer.from(source);
      },
      deleteCopy: vi.fn(),
      updateRecord: async copy => {
        order.push("update-record");
        expect(copy).toEqual(managedCopy);
        return true;
      },
    });

    expect(result).toBe("migrated");
    expect(order).toEqual(["read-source", "upload-copy", "read-copy", "update-record"]);
    expect(source).toEqual(originalBefore);
  });

  it("does not update the record when the copied file differs and removes that copy", async () => {
    const deleteCopy = vi.fn();
    const updateRecord = vi.fn();
    await expect(migrateLegacyAttachmentReference({
      originalReference: "/legacy/source.pdf",
      readSource: async () => Buffer.from("trusted original"),
      uploadCopy: async () => managedCopy,
      readCopy: async () => Buffer.from("different bytes"),
      deleteCopy,
      updateRecord,
    })).rejects.toThrow(/did not match/);
    expect(updateRecord).not.toHaveBeenCalled();
    expect(deleteCopy).toHaveBeenCalledWith(managedCopy.filePath);
  });

  it("rejects a source-size mismatch before creating a copy", async () => {
    const uploadCopy = vi.fn();
    await expect(migrateLegacyAttachmentReference({
      originalReference: "/legacy/source.pdf",
      expectedSize: 200,
      readSource: async () => Buffer.from("short"),
      uploadCopy,
      readCopy: vi.fn(),
      deleteCopy: vi.fn(),
      updateRecord: vi.fn(),
    })).rejects.toThrow(/recorded size/);
    expect(uploadCopy).not.toHaveBeenCalled();
  });

  it("cleans an unreferenced copy if a concurrent record change wins", async () => {
    const deleteCopy = vi.fn();
    await expect(migrateLegacyAttachmentReference({
      originalReference: "/legacy/source.pdf",
      readSource: async () => Buffer.from("same bytes"),
      uploadCopy: async () => managedCopy,
      readCopy: async () => Buffer.from("same bytes"),
      deleteCopy,
      updateRecord: async () => false,
    })).rejects.toThrow(/record changed/);
    expect(deleteCopy).toHaveBeenCalledWith(managedCopy.filePath);
  });

  it("keeps a verified copy when the database update outcome is uncertain", async () => {
    const deleteCopy = vi.fn();
    await expect(migrateLegacyAttachmentReference({
      originalReference: "/legacy/source.pdf",
      readSource: async () => Buffer.from("same bytes"),
      uploadCopy: async () => managedCopy,
      readCopy: async () => Buffer.from("same bytes"),
      deleteCopy,
      updateRecord: async () => { throw new Error("connection lost"); },
    })).rejects.toThrow("connection lost");
    expect(deleteCopy).not.toHaveBeenCalled();
  });
});
