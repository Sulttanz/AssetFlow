// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  upload: vi.fn(),
  download: vi.fn(),
  delete: vi.fn(),
}));
vi.mock("./db", () => ({ db: {} }));
vi.mock("./backup-evidence-storage", () => ({ appStorageBackupEvidenceStore: store }));
import { probeAppStorage } from "./storage-configuration";

beforeEach(() => {
  let contents = Buffer.alloc(0);
  store.upload.mockReset().mockImplementation(async (name, bytes) => {
    contents = bytes;
    return `replit-app-storage://${name}`;
  });
  store.download.mockReset().mockImplementation(async () => contents);
  store.delete.mockReset().mockResolvedValue(undefined);
});

describe("live cloud storage probe", () => {
  it("requires writing, reading exact bytes, and deleting the probe object", async () => {
    expect(await probeAppStorage({ force: true })).toBe(true);
    expect(store.upload).toHaveBeenCalledOnce();
    expect(store.download).toHaveBeenCalledOnce();
    expect(store.delete).toHaveBeenCalledOnce();
  });

  it("does not approve cloud storage when probe deletion fails", async () => {
    store.delete.mockRejectedValue(new Error("Delete permission denied"));
    expect(await probeAppStorage({ force: true })).toBe(false);
  });

  it("does not approve corrupt cloud bytes and still removes the probe", async () => {
    store.download.mockResolvedValue(Buffer.from("incorrect probe contents"));
    expect(await probeAppStorage({ force: true })).toBe(false);
    expect(store.delete).toHaveBeenCalledOnce();
  });
});
