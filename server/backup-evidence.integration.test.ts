// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "@shared/schema";
import { db, pool } from "./db";
import { registerBackupGovernanceRoutes } from "./backup-governance";
import { getBackupEvidenceObjectName, type BackupEvidenceStore } from "./backup-evidence-storage";

const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" && Boolean(url &&
    ["127.0.0.1", "localhost"].includes(url.hostname) &&
    /search_path=test_full_[a-z0-9_]+/.test(url.searchParams.get("options") ?? ""));

describe.runIf(enabled)("Backup evidence attachments over HTTP", () => {
  const managerId = randomUUID();
  const auditorId = randomUUID();
  const applicationId = randomUUID();
  const serverId = randomUUID();
  const scheduleId = randomUUID();
  const serverScheduleId = randomUUID();
  const runId = randomUUID();
  const serverRunId = randomUUID();
  const restoreTestId = randomUUID();
  const serverRestoreTestId = randomUUID();
  const createdRoleIds: string[] = [];
  const storedObjects = new Map<string, Buffer>();
  const evidenceStore: BackupEvidenceStore = {
    async upload(objectName, contents) {
      storedObjects.set(objectName, Buffer.from(contents));
      return `replit-app-storage://${objectName}`;
    },
    async download(reference) {
      const objectName = getBackupEvidenceObjectName(reference);
      const contents = objectName ? storedObjects.get(objectName) : undefined;
      if (!contents) throw new Error("Evidence object is unavailable");
      return Buffer.from(contents);
    },
    async delete(reference) {
      const objectName = getBackupEvidenceObjectName(reference);
      if (objectName) storedObjects.delete(objectName);
    },
  };
  let server: Server | undefined;
  let base = "";

  const request = (path: string, userId = managerId) =>
    fetch(`${base}${path}`, { headers: { "x-test-user": userId } });
  const upload = (path: string, userId: string, name: string, content: string, mimeType: string, fields: Record<string, string> = {}) => {
    const body = new FormData();
    body.append("file", new Blob([content], { type: mimeType }), name);
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    return fetch(`${base}${path}`, { method: "POST", headers: { "x-test-user": userId }, body });
  };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    const auth: RequestHandler = (req, res, next) => {
      const id = req.get("x-test-user");
      if (!id) return void res.status(401).json({ message: "Authentication required" });
      (req as any).user = { id };
      next();
    };
    const enabledModule: RequestHandler = (_req, _res, next) => next();
    registerBackupGovernanceRoutes(app, auth, enabledModule, evidenceStore);
    server = await new Promise<Server>(resolve => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    await db.insert(s.users).values([
      { id: managerId, username: `backup-manager-${managerId}`, email: `${managerId}@example.test`, password: "test", firstName: "Backup", lastName: "Manager" },
      { id: auditorId, username: `backup-auditor-${auditorId}`, email: `${auditorId}@example.test`, password: "test", firstName: "Backup", lastName: "Auditor" },
    ]);
    for (const name of ["it_manager", "auditor"]) {
      const [existing] = await db.select({ id: s.roles.id }).from(s.roles).where(eq(s.roles.name, name)).limit(1);
      if (!existing) {
        const [created] = await db.insert(s.roles).values({ name }).returning({ id: s.roles.id });
        createdRoleIds.push(created.id);
      }
    }
    const roleRows = await db.select({ id: s.roles.id, name: s.roles.name }).from(s.roles)
      .where(inArray(s.roles.name, ["it_manager", "auditor"]));
    await db.insert(s.userRoles).values([
      { userId: managerId, roleId: roleRows.find(role => role.name === "it_manager")!.id },
      { userId: auditorId, roleId: roleRows.find(role => role.name === "auditor")!.id },
    ]);
    await db.insert(s.cmdbApplications).values({
      id: applicationId, name: `Backup evidence app ${applicationId}`, category: "Business", hostingType: "saas",
    });
    await db.insert(s.servers).values({
      id: serverId, hostname: `Backup evidence server ${serverId}`, osPlatform: "linux",
      environment: "production", status: "online",
    });
    await db.insert(s.backupSchedules).values([
      {
        id: scheduleId, name: `Backup evidence schedule ${scheduleId}`, applicationId,
        backupType: "full", frequency: "daily", retentionDays: 30, destination: "Test vault",
      },
      {
        id: serverScheduleId, name: `Server backup schedule ${serverScheduleId}`, serverId,
        backupType: "incremental", frequency: "daily", retentionDays: 30, destination: "Server vault",
      },
    ]);
    await db.insert(s.backupJobRuns).values([
      { id: runId, scheduleId, status: "success", startedAt: new Date(), notes: "Integration backup evidence" },
      { id: serverRunId, scheduleId: serverScheduleId, status: "partial", startedAt: new Date(), notes: "Server backup status" },
    ]);
    await db.insert(s.backupRestoreTests).values([
      { id: restoreTestId, scheduleId, outcome: "passed", notes: "Integration restore evidence" },
      { id: serverRestoreTestId, scheduleId: serverScheduleId, outcome: "failed", notes: "Server restore status" },
    ]);
  }, 60000);

  afterAll(async () => {
    try {
      storedObjects.clear();
      await db.delete(s.auditLogs).where(inArray(s.auditLogs.userId, [managerId, auditorId]));
      await db.delete(s.backupEvidenceAttachments).where(inArray(
        s.backupEvidenceAttachments.jobRunId, [runId],
      ));
      await db.delete(s.backupEvidenceAttachments).where(eq(s.backupEvidenceAttachments.restoreTestId, restoreTestId));
      await db.delete(s.backupJobRuns).where(inArray(s.backupJobRuns.id, [runId, serverRunId]));
      await db.delete(s.backupRestoreTests).where(inArray(s.backupRestoreTests.id, [restoreTestId, serverRestoreTestId]));
      await db.delete(s.backupSchedules).where(inArray(s.backupSchedules.id, [scheduleId, serverScheduleId]));
      await db.delete(s.servers).where(eq(s.servers.id, serverId));
      await db.delete(s.cmdbApplications).where(eq(s.cmdbApplications.id, applicationId));
      await db.delete(s.userRoles).where(inArray(s.userRoles.userId, [managerId, auditorId]));
      await db.delete(s.users).where(inArray(s.users.id, [managerId, auditorId]));
      if (createdRoleIds.length) await db.delete(s.roles).where(inArray(s.roles.id, createdRoleIds));
    } finally {
      if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()));
      await pool.end();
    }
  });

  it("returns current server backup and restore status for a server-specific link", async () => {
    const response = await request(`/api/backup-schedules?serverId=${serverId}`);
    expect(response.status).toBe(200);
    const schedules = await response.json();
    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toMatchObject({
      id: serverScheduleId,
      serverId,
      targetName: `Backup evidence server ${serverId}`,
      latestJob: { id: serverRunId, status: "partial" },
      latestRestoreTest: { id: serverRestoreTestId, outcome: "failed" },
    });
    expect((await request("/api/backup-schedules?serverId=invalid")).status).toBe(400);
  });

  it("keeps prior file versions and permits auditors to read but not upload", async () => {
    const path = `/api/backup-schedules/runs/${runId}/evidence`;
    const first = await upload(path, managerId, "backup.pdf", "%PDF-1.7 first", "application/pdf");
    const firstBody = await first.text();
    expect(first.status, firstBody).toBe(201);
    const firstFile = JSON.parse(firstBody);
    const expectedDigest = createHash("sha256").update("%PDF-1.7 first").digest("hex");
    expect(firstFile.sha256Digest).toBe(expectedDigest);
    const second = await upload(path, managerId, "backup.pdf", "%PDF-1.7 second", "application/pdf");
    expect(second.status).toBe(201);
    const secondFile = await second.json();
    expect(secondFile.version).toBe(2);

    const listResponse = await request(path, auditorId);
    expect(listResponse.status).toBe(200);
    const listed = await listResponse.json();
    expect(listed).toHaveLength(2);
    expect(listed.map((file: { version: number }) => file.version).sort()).toEqual([1, 2]);
    expect(listed.find((file: { id: string }) => file.id === firstFile.id).sha256Digest).toBe(expectedDigest);
    expect(listed[0].uploadedByName).toBe("Backup Manager");
    expect(listed[0].filePath).toBeUndefined();
    const secondDownload = await request(`${path}/${secondFile.id}`, auditorId);
    expect(secondDownload.status).toBe(200);
    expect(await secondDownload.text()).toBe("%PDF-1.7 second");

    const [audit] = await db.select({ newValues: s.auditLogs.newValues }).from(s.auditLogs)
      .where(eq(s.auditLogs.recordId, firstFile.id)).limit(1);
    expect(JSON.parse(audit.newValues).sha256Digest).toBe(expectedDigest);
    const [storedFile] = await db.select({ filePath: s.backupEvidenceAttachments.filePath })
      .from(s.backupEvidenceAttachments).where(eq(s.backupEvidenceAttachments.id, firstFile.id)).limit(1);
    expect(storedFile.filePath).toBe(`replit-app-storage://backup-evidence/${firstFile.id}.pdf`);

    const download = await request(`${path}/${firstFile.id}`, auditorId);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("%PDF-1.7 first");
    const successfulDownloadEvents = await db.select({ id: s.auditLogs.id }).from(s.auditLogs).where(and(
      eq(s.auditLogs.recordId, firstFile.id),
      eq(s.auditLogs.action, "INTEGRITY_FAILURE"),
    ));
    expect(successfulDownloadEvents).toHaveLength(0);
    const objectName = getBackupEvidenceObjectName(storedFile.filePath)!;
    storedObjects.set(objectName, Buffer.from("%PDF-1.7 changed"));
    const tamperedDownload = await request(`${path}/${firstFile.id}`, auditorId);
    expect(tamperedDownload.status).toBe(500);
    expect(await tamperedDownload.json()).toMatchObject({
      message: "Evidence file integrity verification failed; download blocked.",
    });
    const [integrityEvent] = await db.select({
      userId: s.auditLogs.userId,
      action: s.auditLogs.action,
      tableName: s.auditLogs.tableName,
      recordId: s.auditLogs.recordId,
      recordName: s.auditLogs.recordName,
      newValues: s.auditLogs.newValues,
      timestamp: s.auditLogs.timestamp,
    }).from(s.auditLogs).where(and(
      eq(s.auditLogs.recordId, firstFile.id),
      eq(s.auditLogs.action, "INTEGRITY_FAILURE"),
    )).limit(1);
    expect(integrityEvent).toMatchObject({
      userId: auditorId,
      action: "INTEGRITY_FAILURE",
      tableName: "backup_evidence_attachments",
      recordId: firstFile.id,
      recordName: `Backup evidence attachment ${firstFile.id}`,
    });
    expect(integrityEvent.timestamp).toBeInstanceOf(Date);
    expect(JSON.parse(integrityEvent.newValues!)).toEqual({
      eventType: "evidence_digest_mismatch",
      expectedDigest,
    });
    expect(integrityEvent.newValues).not.toContain("%PDF-1.7");
    expect(integrityEvent.newValues).not.toContain("replit-app-storage");

    const missingAttachmentId = randomUUID();
    const missingContents = Buffer.from("%PDF-1.7 missing");
    await db.insert(s.backupEvidenceAttachments).values({
      id: missingAttachmentId,
      jobRunId: runId,
      version: 1,
      originalName: "missing.pdf",
      fileName: `${missingAttachmentId}.pdf`,
      fileType: "application/pdf",
      fileSize: missingContents.length,
      filePath: `replit-app-storage://backup-evidence/${missingAttachmentId}.pdf`,
      sha256Digest: createHash("sha256").update(missingContents).digest("hex"),
      uploadedBy: managerId,
    });
    expect((await request(`${path}/${missingAttachmentId}`, auditorId)).status).toBe(503);
    expect(await db.select({ id: s.auditLogs.id }).from(s.auditLogs).where(and(
      eq(s.auditLogs.recordId, missingAttachmentId),
      eq(s.auditLogs.action, "INTEGRITY_FAILURE"),
    ))).toHaveLength(0);
    expect((await upload(path, auditorId, "blocked.pdf", "%PDF-1.7", "application/pdf")).status).toBe(403);
    expect((await upload(path, managerId, "blocked.exe", "invalid", "application/octet-stream")).status).toBe(400);
  });

  it("attaches restore-test evidence to that exact test record", async () => {
    const path = `/api/backup-schedules/restore-tests/${restoreTestId}/evidence`;
    const result = await upload(path, managerId, "restore.log", "restore succeeded", "text/plain");
    const body = await result.text();
    expect(result.status, body).toBe(201);
    const metadata = JSON.parse(body);
    expect(metadata.restoreTestId).toBe(restoreTestId);
    expect(metadata.jobRunId).toBeNull();
    expect(metadata.sha256Digest).toBe(createHash("sha256").update("restore succeeded").digest("hex"));
    expect((await (await request(path, auditorId)).json()).map((file: { id: string }) => file.id)).toContain(metadata.id);
  });

  it("keeps legacy evidence blocked until a manager matches an attested trusted original", async () => {
    const attachmentId = randomUUID();
    const originalName = "legacy-backup.pdf";
    const legacyContents = Buffer.from("%PDF-1.7 trusted");
    const filePath = `replit-app-storage://backup-evidence/${attachmentId}.pdf`;
    const objectName = getBackupEvidenceObjectName(filePath)!;
    storedObjects.set(objectName, Buffer.from(legacyContents));
    await db.insert(s.backupEvidenceAttachments).values({
      id: attachmentId,
      jobRunId: runId,
      version: 1,
      originalName,
      fileName: `${attachmentId}.pdf`,
      fileType: "application/pdf",
      fileSize: legacyContents.length,
      filePath,
      sha256Digest: null,
      uploadedBy: managerId,
    });

    const evidencePath = `/api/backup-schedules/runs/${runId}/evidence/${attachmentId}`;
    const verifyPath = `${evidencePath}/verify`;
    expect((await request(evidencePath, auditorId)).status).toBe(409);
    expect((await upload(verifyPath, auditorId, originalName, legacyContents.toString(), "application/pdf", {
      trustedOriginalConfirmed: "true",
      trustedOriginalSource: "Signed backup catalog record BK-42",
    })).status).toBe(403);
    expect((await upload(verifyPath, managerId, originalName, legacyContents.toString(), "application/pdf")).status).toBe(400);

    const mismatch = await upload(verifyPath, managerId, originalName, "%PDF-1.7 notfake", "application/pdf", {
      trustedOriginalConfirmed: "true",
      trustedOriginalSource: "Signed backup catalog record BK-42",
    });
    expect(mismatch.status).toBe(409);
    expect((await db.select({ digest: s.backupEvidenceAttachments.sha256Digest })
      .from(s.backupEvidenceAttachments).where(eq(s.backupEvidenceAttachments.id, attachmentId)).limit(1))[0].digest).toBeNull();
    expect(await db.select({ id: s.auditLogs.id }).from(s.auditLogs)
      .where(eq(s.auditLogs.recordId, attachmentId))).toHaveLength(0);

    const verifiedResponse = await upload(verifyPath, managerId, originalName, legacyContents.toString(), "application/pdf", {
      trustedOriginalConfirmed: "true",
      trustedOriginalSource: "Signed backup catalog record BK-42",
    });
    const verifiedBody = await verifiedResponse.text();
    expect(verifiedResponse.status, verifiedBody).toBe(200);
    const verified = JSON.parse(verifiedBody);
    expect(verified).toMatchObject({
      id: attachmentId,
      sha256Digest: createHash("sha256").update(legacyContents).digest("hex"),
      integrityVerificationMethod: "trusted_original",
      integrityVerificationSource: "Signed backup catalog record BK-42",
      integrityVerifiedBy: managerId,
    });
    expect(verified.integrityVerifiedAt).toBeTruthy();
    expect((await (await request(evidencePath, auditorId)).text())).toBe(legacyContents.toString());
    const [verificationAudit] = await db.select({
      userId: s.auditLogs.userId,
      action: s.auditLogs.action,
      newValues: s.auditLogs.newValues,
    }).from(s.auditLogs).where(eq(s.auditLogs.recordId, attachmentId)).limit(1);
    expect(verificationAudit.userId).toBe(managerId);
    expect(verificationAudit.action).toBe("VERIFY");
    expect(JSON.parse(verificationAudit.newValues!)).toMatchObject({
      sha256Digest: verified.sha256Digest,
      integrityVerificationMethod: "trusted_original",
      integrityVerificationSource: "Signed backup catalog record BK-42",
    });

    const runs = await (await request("/api/backup-schedules/runs", auditorId)).json();
    const listedEvidence = runs.find((run: { id: string }) => run.id === runId).evidence
      .find((file: { id: string }) => file.id === attachmentId);
    expect(listedEvidence).toMatchObject({
      sha256Digest: verified.sha256Digest,
      integrityVerificationMethod: "trusted_original",
      integrityVerificationSource: "Signed backup catalog record BK-42",
      integrityVerifiedByName: "Backup Manager",
    });
    expect(listedEvidence.integrityVerifiedAt).toBeTruthy();

    const replacement = await upload(
      `/api/backup-schedules/runs/${runId}/evidence`,
      managerId,
      originalName,
      "%PDF-1.7 replacement",
      "application/pdf",
    );
    const replacementBody = await replacement.text();
    expect(replacement.status, replacementBody).toBe(201);
    expect(JSON.parse(replacementBody)).toMatchObject({
      version: 2,
      sha256Digest: createHash("sha256").update("%PDF-1.7 replacement").digest("hex"),
      integrityVerificationMethod: null,
      integrityVerificationSource: null,
    });
  });
});
