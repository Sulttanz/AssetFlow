// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertChangeSchema } from "@shared/schema";
import { MemStorage } from "./storage";

vi.mock("./db", () => ({ db: {} }));

describe("MemStorage change lifecycle", () => {
  let storage: MemStorage;

  beforeEach(() => {
    storage = new MemStorage();
  });

  it("stores created changes for list and detail reads", async () => {
    const input = insertChangeSchema.parse({ title: "Upgrade database" });
    const created = await storage.createChange(input);

    expect(await storage.getChange(created.id)).toMatchObject({
      ...created,
      approvals: [],
      removedApprovals: [],
      removedApproverIds: [],
      stages: [],
    });
    expect(await storage.getChanges()).toHaveLength(1);
    expect((await storage.getChanges())[0].id).toBe(created.id);
  });

  it("assigns unique sequential numbers and does not reuse deleted numbers", async () => {
    const first = await storage.createChange({ title: "First change" });
    const second = await storage.createChange({ title: "Second change" });
    expect([first.changeNumber, second.changeNumber]).toEqual(["CHG-000001", "CHG-000002"]);

    await storage.deleteChange(first.id);
    const third = await storage.createChange({ title: "Third change" });
    expect(third.changeNumber).toBe("CHG-000003");
    expect((await storage.getChanges()).map(change => change.id)).toEqual(expect.arrayContaining([second.id, third.id]));
  });

  it("assigns distinct sequential numbers to concurrent creates and keeps each record readable", async () => {
    const createCount = 8;
    const created = await Promise.all(
      Array.from({ length: createCount }, (_, index) =>
        storage.createChange({ title: `Concurrent change ${index + 1}` }),
      ),
    );
    const numbers = created.map(change => change.changeNumber);

    expect(new Set(numbers).size).toBe(createCount);
    expect([...numbers].sort()).toEqual(
      Array.from({ length: createCount }, (_, index) => `CHG-${String(index + 1).padStart(6, "0")}`),
    );
    for (const change of created) {
      expect(await storage.getChange(change.id)).toMatchObject({
        id: change.id,
        changeNumber: change.changeNumber,
        title: change.title,
      });
    }
  });

  it("updates an existing change while preserving its identity and creation time", async () => {
    vi.useFakeTimers();
    const createdAt = new Date("2026-11-15T12:00:00.000Z");
    vi.setSystemTime(createdAt);
    try {
      const created = await storage.createChange({ title: "Original title" });
      vi.setSystemTime(new Date(createdAt.getTime() + 60_000));

      const updated = await storage.updateChange(created.id, {
        title: "Revised title",
        description: "Updated scope",
      });

      expect(updated).toMatchObject({
        id: created.id,
        changeNumber: created.changeNumber,
        title: "Revised title",
        description: "Updated scope",
        createdAt,
        updatedAt: new Date(createdAt.getTime() + 60_000),
      });
      expect(await storage.getChange(created.id)).toMatchObject(updated!);
      expect(await storage.updateChange("missing", { title: "No change" })).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("deletes changes and reports missing records", async () => {
    const created = await storage.createChange({ title: "Temporary change" });

    expect(await storage.deleteChange(created.id)).toBe(true);
    expect(await storage.deleteChange(created.id)).toBe(false);
    expect(await storage.getChange(created.id)).toBeUndefined();
    expect(await storage.getChanges()).toEqual([]);
  });
});
