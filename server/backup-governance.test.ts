import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { __backupGovernanceTestUtils } from "./backup-governance";
import { assertAdditiveMigration } from "./startup-migrations";

describe("backup schedule due-date advancement", () => {
  const advance = __backupGovernanceTestUtils.advanceDueDate;

  it("advances fixed intervals from the logged completion time", () => {
    const start = new Date("2026-03-15T08:30:00.000Z");
    expect(advance(start, "hourly")?.toISOString()).toBe("2026-03-15T09:30:00.000Z");
    expect(advance(start, "daily")?.toISOString()).toBe("2026-03-16T08:30:00.000Z");
    expect(advance(start, "weekly")?.toISOString()).toBe("2026-03-22T08:30:00.000Z");
    expect(advance(start, "monthly")?.toISOString()).toBe("2026-04-15T08:30:00.000Z");
  });

  it("clamps month-end dates and leaves custom schedules for manual review", () => {
    expect(advance(new Date("2026-01-31T10:00:00.000Z"), "monthly")?.toISOString())
      .toBe("2026-02-28T10:00:00.000Z");
    expect(advance(new Date("2026-03-15T10:00:00.000Z"), "custom")).toBeNull();
  });
});

describe("backup evidence file validation", () => {
  const validate = __backupGovernanceTestUtils.validateEvidenceFile;

  it("accepts approved files only when their contents match their declared type", () => {
    expect(() => validate({
      originalname: "backup.pdf", mimetype: "application/pdf", size: 9,
      buffer: Buffer.from("%PDF-1.7"),
    })).not.toThrow();
    expect(() => validate({
      originalname: "backup.pdf", mimetype: "application/pdf", size: 9,
      buffer: Buffer.from("not a PDF"),
    })).toThrow(/contents do not match/);
    expect(() => validate({
      originalname: "restore-notes.docx",
      mimetype: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      size: 4, buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    })).not.toThrow();
    expect(() => validate({
      originalname: "backup.exe", mimetype: "application/octet-stream", size: 8,
      buffer: Buffer.from("anything"),
    })).toThrow(/approved evidence file type/);
  });

  it("rejects mismatched MIME types and files over the server size limit", () => {
    expect(() => validate({
      originalname: "backup.png", mimetype: "text/plain", size: 8,
      buffer: Buffer.from("not image"),
    })).toThrow(/approved evidence file type/);
    expect(() => validate({
      originalname: "backup.txt", mimetype: "text/plain",
      size: __backupGovernanceTestUtils.evidenceUploadLimit + 1,
      buffer: Buffer.from("evidence"),
    })).toThrow(/between 1 byte and 10 MB/);
  });

  it("matches only the recorded SHA-256 digest", () => {
    const contents = Buffer.from("backup evidence");
    const digest = __backupGovernanceTestUtils.sha256Digest(contents);
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(__backupGovernanceTestUtils.matchesEvidenceDigest(contents, digest)).toBe(true);
    expect(__backupGovernanceTestUtils.matchesEvidenceDigest(Buffer.from("changed evidence"), digest)).toBe(false);
    expect(__backupGovernanceTestUtils.matchesEvidenceDigest(contents, null)).toBe(false);
    expect(__backupGovernanceTestUtils.matchesEvidenceDigest(contents, "invalid")).toBe(false);
  });

  it("records a legacy digest only when an attested trusted original exactly matches", () => {
    const contents = Buffer.from("%PDF-1.7 trusted");
    const attachment = { originalName: "legacy.pdf", fileSize: contents.length };
    const trustedOriginal = {
      originalname: "legacy.pdf",
      mimetype: "application/pdf",
      size: contents.length,
      buffer: contents,
    };
    const expectedDigest = __backupGovernanceTestUtils.sha256Digest(contents);

    expect(__backupGovernanceTestUtils.digestAfterTrustedOriginalMatch(
      contents,
      attachment,
      trustedOriginal,
      "true",
      "Signed backup catalog record BK-42",
    )).toBe(expectedDigest);
    expect(() => __backupGovernanceTestUtils.digestAfterTrustedOriginalMatch(
      contents,
      attachment,
      trustedOriginal,
      undefined,
      "Signed backup catalog record BK-42",
    )).toThrow(/Confirm that the uploaded file is an independently trusted original/);
    expect(() => __backupGovernanceTestUtils.digestAfterTrustedOriginalMatch(
      contents,
      attachment,
      trustedOriginal,
      "true",
      " ",
    )).toThrow(/Provide the trusted original source or reference/);
    expect(() => __backupGovernanceTestUtils.digestAfterTrustedOriginalMatch(
      contents,
      attachment,
      { ...trustedOriginal, originalname: "other.pdf" },
      "true",
      "Signed backup catalog record BK-42",
    )).toThrow(/same file name/);
    expect(() => __backupGovernanceTestUtils.digestAfterTrustedOriginalMatch(
      contents,
      attachment,
      { ...trustedOriginal, buffer: Buffer.from("%PDF-1.7 changed"), size: contents.length },
      "true",
      "Signed backup catalog record BK-42",
    )).toThrow(/does not match/);
  });

  it("adds digest storage through a safe on-prem migration", async () => {
    const migration = await readFile("migrations/onprem/20261225_backup_evidence_sha256.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20261225_backup_evidence_sha256.sql")).not.toThrow();
  });

  it("adds trusted-original verification metadata without rewriting legacy evidence", async () => {
    const migration = await readFile("migrations/onprem/20270111_backup_evidence_trusted_verification.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20270111_backup_evidence_trusted_verification.sql")).not.toThrow();
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS integrity_verified_at");
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS integrity_verified_by");
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS integrity_verification_source");
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS integrity_verification_method");
    expect(migration).not.toMatch(/^\s*(?:UPDATE|DELETE|DROP|TRUNCATE)\b/im);
  });
});
