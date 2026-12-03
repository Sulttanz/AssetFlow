// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import * as s from "@shared/schema";
import { requirePermission } from "./auth";
import { db, pool } from "./db";
import { registerOutboundEmailRoutes } from "./outbound-email-routes";
import { sendOperationalAlertEmail } from "./outbound-email";
import { runOperationalEmailAlertCheck } from "./services/operational-email-alert-checker";

const mailer = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(),
  close: vi.fn(),
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: (options: unknown) => {
      mailer.createTransport(options);
      return { sendMail: mailer.sendMail, close: mailer.close };
    },
  },
}));

const databaseUrl = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" && Boolean(databaseUrl &&
    ["127.0.0.1", "localhost"].includes(databaseUrl.hostname) &&
    /search_path=test_full_[a-z0-9_]+/.test(databaseUrl.searchParams.get("options") ?? ""));

describe.runIf(enabled)("Outbound email configuration and delivery", () => {
  const administratorId = randomUUID();
  const ordinaryUserId = randomUUID();
  const roleId = randomUUID();
  const roleName = `smtp_admin_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const dedupeKey = `smtp-integration-${randomUUID()}`;
  const overdueRequestId = randomUUID();
  const overdueApprovalId = randomUUID();
  let permissionId: string | undefined;
  let createdPermission = false;
  let server: Server | undefined;
  let base = "";
  let originalSessionSecret: string | undefined;
  let createdSettings = false;

  const request = (path: string, userId = administratorId, method = "GET", body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { "x-test-user": userId, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  const settingsPayload = (overrides: Record<string, unknown> = {}) => ({
    enabled: true,
    host: "smtp.example.test",
    port: 587,
    securityMode: "starttls",
    username: "relay-user",
    password: "smtp-password-value",
    fromName: "AssetFlow",
    fromEmail: "alerts@example.test",
    replyToEmail: "",
    applicationBaseUrl: "https://workspace.example.test",
    alertCategories: {
      incidentSla: false,
      serviceRequests: false,
      criticalOverdue: false,
      offboarding: false,
    },
    ...overrides,
  });

  beforeAll(async () => {
    originalSessionSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = "test-session-secret-with-at-least-32-characters";
    const app = express();
    app.use(express.json());
    const auth: RequestHandler = (req, res, next) => {
      const id = req.get("x-test-user");
      if (!id) return void res.status(401).json({ message: "Authentication required" });
      (req as any).isAuthenticated = () => true;
      (req as any).user = { id };
      next();
    };
    registerOutboundEmailRoutes(app, auth, requirePermission("system_admin"));
    server = await new Promise<Server>(resolve => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    await db.insert(s.users).values([
      { id: administratorId, username: `smtp-admin-${administratorId}`, email: `${administratorId}@example.test`, password: "test", firstName: "SMTP", lastName: "Administrator" },
      { id: ordinaryUserId, username: `smtp-user-${ordinaryUserId}`, email: `${ordinaryUserId}@example.test`, password: "test", firstName: "SMTP", lastName: "User" },
    ]);
    const [existingPermission] = await db.select({ id: s.permissions.id }).from(s.permissions)
      .where(eq(s.permissions.name, "system_admin")).limit(1);
    if (existingPermission) permissionId = existingPermission.id;
    else {
      const [created] = await db.insert(s.permissions).values({ name: "system_admin" }).returning({ id: s.permissions.id });
      permissionId = created.id;
      createdPermission = true;
    }
    await db.insert(s.roles).values({ id: roleId, name: roleName });
    await db.insert(s.rolePermissions).values({ roleId, permissionId });
    await db.insert(s.userRoles).values({ userId: administratorId, roleId });
  }, 60_000);

  beforeEach(() => {
    mailer.createTransport.mockClear();
    mailer.sendMail.mockReset().mockResolvedValue({ messageId: "test-message" });
    mailer.close.mockClear();
  });

  afterAll(async () => {
    try {
      await db.delete(s.serviceRequestsApprovals).where(eq(s.serviceRequestsApprovals.id, overdueApprovalId));
      await db.delete(s.serviceRequests).where(eq(s.serviceRequests.id, overdueRequestId));
      await db.delete(s.outboundEmailDeliveries).where(eq(s.outboundEmailDeliveries.dedupeKey, dedupeKey));
      await db.delete(s.outboundEmailDeliveries).where(eq(s.outboundEmailDeliveries.recipientUserId, administratorId));
      if (createdSettings) await db.delete(s.outboundEmailSettings).where(eq(s.outboundEmailSettings.id, "primary"));
      await db.delete(s.auditLogs).where(eq(s.auditLogs.userId, administratorId));
      await db.delete(s.userRoles).where(inArray(s.userRoles.userId, [administratorId, ordinaryUserId]));
      await db.delete(s.rolePermissions).where(eq(s.rolePermissions.roleId, roleId));
      await db.delete(s.roles).where(eq(s.roles.id, roleId));
      await db.delete(s.users).where(inArray(s.users.id, [administratorId, ordinaryUserId]));
      if (createdPermission && permissionId) await db.delete(s.permissions).where(eq(s.permissions.id, permissionId));
    } finally {
      if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = originalSessionSecret;
      if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()));
      await pool.end();
    }
  });

  it("blocks non-administrators and returns SMTP status without credentials", async () => {
    expect((await request("/api/system-settings/email", ordinaryUserId)).status).toBe(403);
    expect((await request("/api/system-settings/email", ordinaryUserId, "PUT", settingsPayload())).status).toBe(403);
    expect((await request("/api/system-settings/email/test", ordinaryUserId, "POST", { recipient: "target@example.test" })).status).toBe(403);

    const saved = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload());
    expect(saved.status).toBe(200);
    createdSettings = true;
    const visible = await request("/api/system-settings/email");
    expect(visible.status).toBe(200);
    const body = await visible.json();
    expect(body).toMatchObject({
      enabled: true,
      host: "smtp.example.test",
      hasPassword: true,
      alertCategories: { serviceRequests: false },
    });
    expect(body).not.toHaveProperty("password");
    expect(JSON.stringify(body)).not.toContain("smtp-password-value");
    const [stored] = await db.select().from(s.outboundEmailSettings)
      .where(eq(s.outboundEmailSettings.id, "primary"));
    expect(stored.passwordCiphertext).not.toBe("smtp-password-value");
    expect(stored.passwordCiphertext).toMatch(/^v1:/);
    const [audit] = await db.select().from(s.auditLogs).where(and(
      eq(s.auditLogs.userId, administratorId),
      eq(s.auditLogs.tableName, "outbound_email_settings"),
    ));
    expect(audit?.newValues).not.toContain("smtp-password-value");
  });

  it("sends an administrator-triggered test email and stores only a safe test result", async () => {
    const tested = await request("/api/system-settings/email/test", administratorId, "POST", {
      recipient: "test-recipient@example.test",
    });
    expect(tested.status).toBe(200);
    expect(await tested.json()).toMatchObject({ success: true });
    expect(mailer.sendMail).toHaveBeenCalledOnce();
    expect(mailer.sendMail.mock.calls[0][0]).toMatchObject({
      to: "test-recipient@example.test",
      from: { address: "alerts@example.test" },
    });
    expect(mailer.createTransport.mock.calls[0][0]).toMatchObject({
      host: "smtp.example.test",
      port: 587,
      requireTLS: true,
    });

    mailer.sendMail.mockReset().mockRejectedValueOnce(new Error("authentication failed: smtp-password-value"));
    const failed = await request("/api/system-settings/email/test", administratorId, "POST", {
      recipient: "test-recipient@example.test",
    });
    const failure = await failed.json();
    expect(failure.success).toBe(false);
    expect(failure.message).not.toContain("smtp-password-value");
    expect((await (await request("/api/system-settings/email")).json()).lastTestStatus).toBe("failed");
  });

  it("dispatches enabled operational categories once and skips disabled categories", async () => {
    const enabledCategories = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      password: "",
      alertCategories: { incidentSla: false, serviceRequests: true, criticalOverdue: false, offboarding: false },
    }));
    expect(enabledCategories.status).toBe(200);
    const disabled = await sendOperationalAlertEmail({
      category: "incidentSla",
      recipientUserId: administratorId,
      recipientEmail: `${administratorId}@example.test`,
      dedupeKey: `${dedupeKey}:disabled`,
      title: "Test incident alert",
      message: "This is test content.",
    });
    expect(disabled).toBe("disabled");
    expect(mailer.sendMail).not.toHaveBeenCalled();

    const sent = await sendOperationalAlertEmail({
      category: "serviceRequests",
      recipientUserId: administratorId,
      recipientEmail: `${administratorId}@example.test`,
      dedupeKey,
      title: "Test service alert\r\nBcc: attacker@example.test",
      titleAr: "تنبيه خدمة تجريبي",
      message: "A service request is overdue.",
      messageAr: "طلب الخدمة متأخر.",
      link: "/service-requests/tracker",
    });
    const duplicate = await sendOperationalAlertEmail({
      category: "serviceRequests",
      recipientUserId: administratorId,
      recipientEmail: `${administratorId}@example.test`,
      dedupeKey,
      title: "Test service alert",
      message: "A service request is overdue.",
      link: "/service-requests/tracker",
    });
    expect(sent).toBe("sent");
    expect(duplicate).toBe("duplicate");
    expect(mailer.sendMail).toHaveBeenCalledOnce();
    expect(mailer.sendMail.mock.calls[0][0].html).toContain("dir=\"rtl\"");
    expect(mailer.sendMail.mock.calls[0][0].subject).not.toMatch(/[\r\n]/);
  });

  it("sends deduplicated reminders for overdue service requests and approvals", async () => {
    const requestId = overdueRequestId;
    const now = new Date();
    const dueAt = new Date(now.getTime() - 3 * 60 * 60 * 1000);
    await db.insert(s.serviceRequests).values({
      id: requestId,
      requestNumber: `SR-${requestId.slice(0, 8)}`,
      title: "Provision finance access",
      description: "Test overdue service request",
      requesterId: administratorId,
      creatorId: administratorId,
      fulfillmentStatus: "Pending Approval",
      fulfillmentStage: "Pending Approval",
      approvalStatus: "pending",
      fulfillmentDueAt: dueAt,
    });
    await db.insert(s.serviceRequestsApprovals).values({
      id: overdueApprovalId,
      ticketId: requestId,
      approverId: administratorId,
      approverRole: "Manager",
      status: "Pending",
      createdAt: new Date(now.getTime() - 26 * 60 * 60 * 1000),
    });

    const result = await runOperationalEmailAlertCheck(now);
    expect(result.sent).toBeGreaterThanOrEqual(2);
    expect(mailer.sendMail.mock.calls.map(([message]) => message.to)).toContain(`${administratorId}@example.test`);
    expect(mailer.sendMail.mock.calls.map(([message]) => message.subject)).toEqual(expect.arrayContaining([
      expect.stringContaining("Service request overdue"),
      expect.stringContaining("Approval overdue"),
    ]));
  });

  it("clears the saved SMTP password without ever returning it", async () => {
    const cleared = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      enabled: false,
      password: "",
      clearPassword: true,
    }));
    expect(cleared.status).toBe(200);
    const result = await cleared.json();
    expect(result).toMatchObject({ enabled: false, hasPassword: false });
    expect(result).not.toHaveProperty("password");
    const [stored] = await db.select().from(s.outboundEmailSettings)
      .where(eq(s.outboundEmailSettings.id, "primary"));
    expect(stored.passwordCiphertext).toBeNull();
  });
});
