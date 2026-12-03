import { describe, expect, it } from "vitest";
import {
  insertCmdbApplicationSchema,
  insertConfigurationDocumentSchema,
  insertServerSchema,
  insertServerPortServiceSchema,
} from "@shared/schema";

describe("CMDB register schemas", () => {
  it("accepts application records with owned system-dropdown categories and supported criticality", () => {
    const result = insertCmdbApplicationSchema.safeParse({
      name: "Payroll Platform",
      category: "finance",
      vendor: "Example Vendor",
      businessOwner: null,
      technicalOwner: null,
      hostingType: "saas",
      criticalityRating: "P1",
      status: "active",
    });
    expect(result.success).toBe(true);
  });

  it("rejects unsupported application hosting and criticality values", () => {
    const result = insertCmdbApplicationSchema.safeParse({
      name: "Payroll Platform",
      category: "finance",
      hostingType: "unknown",
      criticalityRating: "P5",
      status: "active",
    });
    expect(result.success).toBe(false);
  });

  it("accepts nullable enterprise application metadata and validates its controlled fields", () => {
    const result = insertCmdbApplicationSchema.safeParse({
      name: "Payroll Platform",
      description: "Payroll processing for regional teams.",
      category: "finance",
      hostingType: "saas",
      applicationUrl: "https://payroll.example.test",
      authenticationMethod: "entra_saml_sso",
      dataClassification: "confidential",
      criticalityRating: "P1",
      criticalityRationale: "Supports payroll close and employee compensation.",
      status: "active",
    });
    expect(result.success).toBe(true);
    expect(insertCmdbApplicationSchema.safeParse({
      name: "Legacy application",
      category: "business",
      hostingType: "on_prem",
      criticalityRating: "P3",
      status: "active",
      applicationUrl: null,
      authenticationMethod: null,
      dataClassification: null,
      description: null,
      criticalityRationale: null,
    }).success).toBe(true);
    expect(insertCmdbApplicationSchema.safeParse({
      name: "Invalid authentication",
      category: "business",
      hostingType: "saas",
      authenticationMethod: "unsupported",
      criticalityRating: "P3",
      status: "active",
    }).success).toBe(false);
    expect(insertCmdbApplicationSchema.safeParse({
      name: "Invalid classification",
      category: "business",
      hostingType: "saas",
      dataClassification: "top_secret",
      criticalityRating: "P3",
      status: "active",
    }).success).toBe(false);
    expect(insertCmdbApplicationSchema.safeParse({
      name: "Overlong description",
      category: "business",
      hostingType: "saas",
      description: "d".repeat(5001),
      criticalityRating: "P3",
      status: "active",
    }).success).toBe(false);
  });

  it("accepts infrastructure records and rejects unsupported environment or status values", () => {
    expect(insertServerSchema.safeParse({
      hostname: "srv-prod-01",
      ipAddress: "10.0.0.10",
      osPlatform: "ubuntu_server",
      environment: "production",
      cpuRamSpecs: "8 vCPU / 32 GB RAM",
      location: "Riyadh DC",
      status: "online",
    }).success).toBe(true);
    expect(insertServerSchema.safeParse({
      hostname: "srv-prod-01",
      osPlatform: "ubuntu_server",
      environment: "test",
      status: "unknown",
    }).success).toBe(false);
  });

  it("accepts nullable infrastructure governance metadata and degraded status", () => {
    expect(insertServerSchema.safeParse({
      hostname: "vm-prod-01",
      osPlatform: "ubuntu_server",
      environment: "production",
      status: "degraded",
      ciType: "virtual_machine",
      parentServerId: "a3a6204c-0e77-4a7d-b7f2-16c662a9e384",
      hypervisorPlatform: "VMware ESXi",
      linkedAssetId: null,
      offlineReasonCategory: "network_storage_issue",
      offlineReasonNotes: "Storage latency is under investigation.",
      backupRequired: false,
      backupRequiredReason: "Temporary test environment",
      backupMethod: "custom-approved-copy-method",
      backupScheduleRpo: "Daily / 24 hours",
      storageLocationTarget: "Veeam NAS",
      backupRetention: "30 days",
      lastBackupNote: "Last run completed.",
      criticalityRating: "critical",
      criticalityRationale: "Supports payment processing.",
      rto: "4 hours",
      rpo: "1 hour",
    }).success).toBe(true);
  });

  it("validates configured port and service details", () => {
    expect(insertServerPortServiceSchema.safeParse({
      port: 443,
      protocol: "tcp",
      direction: "inbound",
      serviceApplication: "Finance API",
      allowedSourceZone: "DMZ",
      notes: "TLS only",
    }).success).toBe(true);
    expect(insertServerPortServiceSchema.safeParse({
      port: 70000,
      protocol: "icmp",
      direction: "sideways",
      serviceApplication: "",
    }).success).toBe(false);
  });

  it("requires a document version and valid document metadata", () => {
    expect(insertConfigurationDocumentSchema.safeParse({
      applicationId: "application-id",
      serverId: null,
      documentType: "runbook",
      version: 1,
      originalName: "operations.docx",
      fileName: "generated.docx",
      fileType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      fileSize: 1024,
      filePath: "server/uploads/generated.docx",
      uploadedBy: null,
    }).success).toBe(true);
    expect(insertConfigurationDocumentSchema.safeParse({
      documentType: "",
      version: 0,
      originalName: "",
      fileName: "",
      filePath: "x",
    }).success).toBe(false);
  });
});
