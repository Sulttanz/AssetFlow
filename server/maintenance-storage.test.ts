// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { MemStorage } from "./storage";
import { maintenanceRecordSubmissionSchema } from "@shared/schema";

vi.mock("./db", () => ({ db: {} }));

describe("maintenance record submission and recurrence", () => {
  it("keeps legacy performer compatibility and accepts linked technician/vendor IDs", () => {
    const valid = {
      assetId: "asset-1", maintenanceDate: "2026-03-01", maintenanceType: "preventive",
      performedBy: "Field Technician", technicianEmployeeId: "employee-1", vendorId: "vendor-1",
      cost: "120.50", estimatedCost: "100.00",
    };
    expect(maintenanceRecordSubmissionSchema.safeParse(valid).success).toBe(true);
    expect(maintenanceRecordSubmissionSchema.safeParse({ ...valid, performedBy: "   " }).success).toBe(false);
    expect(maintenanceRecordSubmissionSchema.safeParse({ ...valid, cost: "-1" }).success).toBe(false);
    expect(maintenanceRecordSubmissionSchema.safeParse({ ...valid, estimatedCost: "" }).success).toBe(false);
  });

  it("preserves an edited estimate, snapshots schedule due date, advances, and rejects stale submissions", async () => {
    const storage = new MemStorage();
    const createdSchedule = await storage.createMaintenanceSchedule({
      assetId: "asset-1", maintenanceType: "preventive", frequency: "monthly",
      nextDue: "2026-01-31", estimatedCost: "90.00", priority: "high",
      description: "Filter change", isActive: "true",
    });
    const submission = {
      assetId: "asset-1", scheduleId: createdSchedule.id, scheduledDate: "2026-01-31",
      maintenanceDate: "2026-03-03", maintenanceType: "preventive",
      performedBy: "Field Technician", cost: "105.00", estimatedCost: "999.00",
    };
    const result = await storage.createMaintenanceRecordWithScheduleAdvance(submission, true);
    expect(result.record).toMatchObject({
      scheduledDate: "2026-01-31", estimatedCost: "999.00", cost: "105.00",
    });
    expect(result.schedule?.nextDue).toBe("2026-03-28");
    await expect(storage.createMaintenanceRecordWithScheduleAdvance(submission, true))
      .rejects.toThrow(/schedule has advanced/i);
    expect(await storage.getMaintenanceRecords()).toHaveLength(1);
  });

  it("completes a one-time schedule only when schedule advancement is selected", async () => {
    const storage = new MemStorage();
    const schedule = await storage.createMaintenanceSchedule({
      assetId: "asset-2", maintenanceType: "inspection", frequency: "one-time",
      nextDue: "2026-04-01", estimatedCost: "25.00", priority: "medium",
      description: null, isActive: "true",
    });
    const record = {
      assetId: "asset-2", scheduleId: schedule.id, scheduledDate: schedule.nextDue,
      maintenanceDate: "2026-04-01", maintenanceType: "inspection",
      performedBy: "Safety Vendor", cost: "25.00", estimatedCost: "25.00",
    };
    const logged = await storage.createMaintenanceRecordWithScheduleAdvance(record, true);
    expect(logged.schedule?.isActive).toBe("false");
  });

  it("updates asset condition and maintenance history without changing status or assignment", async () => {
    const storage = new MemStorage();
    const asset = await storage.createAsset({
      name: "Test laptop",
      type: "laptop",
      status: "assigned",
      assetOwner: "Example Employee",
      assetCondition: "good",
      maintenanceHistory: "Original service entry",
    } as any);
    const record = await storage.createMaintenanceRecordWithScheduleAdvance({
      assetId: asset.id,
      maintenanceDate: "2026-04-12",
      maintenanceType: "repair",
      performedBy: "Technician · Example Vendor",
      technicianEmployeeId: "employee-id",
      vendorId: "vendor-id",
      estimatedCost: "175.50",
      cost: "180.25",
      condition: "fair",
      workPerformed: "Replaced the cooling fan",
      partsReplaced: "Cooling fan",
      nextMaintenanceDate: "2026-10-12",
    }, false, "admin-id");

    expect(record.record).toMatchObject({
      technicianEmployeeId: "employee-id",
      vendorId: "vendor-id",
      estimatedCost: "175.50",
      cost: "180.25",
      nextMaintenanceDate: "2026-10-12",
    });
    const updatedAsset = await storage.getAsset(asset.id);
    expect(updatedAsset).toMatchObject({
      status: "assigned",
      assetOwner: "Example Employee",
      assetCondition: "fair",
      updatedBy: "admin-id",
    });
    expect(updatedAsset?.maintenanceHistory).toContain("Original service entry");
    expect(updatedAsset?.maintenanceHistory).toContain("Replaced the cooling fan");
  });
});
