// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ clients: 0 }));
vi.mock("@replit/object-storage", () => ({
  Client: class {
    private readonly ready = ++state.clients > 1;
    async uploadFromBytes() {
      if (!this.ready) throw new Error("Bucket was offline at startup");
      return { ok: true, value: null };
    }
    async downloadAsBytes() {
      return { ok: true, value: [Buffer.from("online")] };
    }
    async delete() { return { ok: true, value: null }; }
  },
}));

import { appStorageBackupEvidenceStore } from "./backup-evidence-storage";

describe("App Storage availability recovery", () => {
  it("recreates a failed SDK client when the bucket becomes available", async () => {
    await expect(appStorageBackupEvidenceStore.upload("backup-evidence/first.txt", Buffer.from("offline")))
      .rejects.toThrow(/offline/);
    const reference = await appStorageBackupEvidenceStore.upload("backup-evidence/second.txt", Buffer.from("online"));
    expect(reference).toBe("replit-app-storage://backup-evidence/second.txt");
    expect(state.clients).toBe(2);
    expect(await appStorageBackupEvidenceStore.download(reference)).toEqual(Buffer.from("online"));
    await appStorageBackupEvidenceStore.delete(reference);
    expect(state.clients).toBe(2);
  });
});
