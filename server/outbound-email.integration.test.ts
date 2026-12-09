// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like } from "drizzle-orm";
import * as s from "@shared/schema";
import { requirePermission } from "./auth";
import { db, pool } from "./db";
import { registerOutboundEmailRoutes } from "./outbound-email-routes";
import { sendOffboardingClearanceAlert, sendOperationalAlertEmail } from "./outbound-email";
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
  const offboardingEmployeeId = randomUUID();
  const managerEmployeeId = randomUUID();
  const departmentManagerEmployeeId = randomUUID();
  const departmentId = randomUUID();
  const offboardingEmployeeEmail = `offboarding-${offboardingEmployeeId}@example.test`;
  const managerEmployeeEmail = `manager-${managerEmployeeId}@example.test`;
  const departmentManagerEmail = `department-manager-${departmentManagerEmployeeId}@example.test`;
  const employeeExtraEmail = "employee-extra@example.test";
  const hrFirstEmail = "hr-first@example.test";
  const hrFailureEmail = "hr-failure@example.test";
  const itExtraEmail = "it-extra@example.test";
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
  const offboardingRecipients = (enabled = true) => ({
    employee: { enabled, emails: [employeeExtraEmail] },
    hr: { enabled, emails: [hrFirstEmail, hrFailureEmail] },
    manager: { enabled, emails: [] },
    itManagement: { enabled, emails: [itExtraEmail] },
    department: { enabled, emails: [] },
  });
  const normalizedRecipients = (recipients: ReturnType<typeof offboardingRecipients>) => ({
    employee: { enabled: recipients.employee.enabled, emails: [] },
    hr: recipients.hr,
    manager: { enabled: recipients.manager.enabled, emails: [] },
    itManagement: { enabled: recipients.itManagement.enabled, emails: [] },
    department: { enabled: recipients.department.enabled, emails: [] },
    ccEmails: Array.from(new Set([
      ...recipients.employee.emails,
      ...recipients.manager.emails,
      ...recipients.itManagement.emails,
      ...recipients.department.emails,
    ].map(email => email.toLowerCase()))),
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
    await db.insert(s.departments).values({
      id: departmentId,
      name: `SMTP offboarding ${departmentId}`,
      managerId: departmentManagerEmployeeId,
    });
    await db.insert(s.employees).values([
      {
        id: offboardingEmployeeId,
        firstName: "Offboarding",
        lastName: "Employee",
        email: offboardingEmployeeEmail,
        position: "Test Engineer",
        departmentId,
        department: `SMTP offboarding ${departmentId}`,
        managerId: managerEmployeeId,
        salary: "999999.99",
        offboardedReason: "private reason not for notification",
      },
      {
        id: managerEmployeeId,
        firstName: "Employee",
        lastName: "Manager",
        email: managerEmployeeEmail,
        position: "Test Manager",
      },
      {
        id: departmentManagerEmployeeId,
        firstName: "Department",
        lastName: "Manager",
        email: departmentManagerEmail,
        position: "Department Manager",
      },
    ]);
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
      await db.delete(s.outboundEmailDeliveries).where(like(
        s.outboundEmailDeliveries.dedupeKey,
        `offboarding:${offboardingEmployeeId}:%`,
      ));
      await db.delete(s.employees).where(inArray(s.employees.id, [
        offboardingEmployeeId,
        managerEmployeeId,
        departmentManagerEmployeeId,
      ]));
      await db.delete(s.departments).where(eq(s.departments.id, departmentId));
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

  it("validates multiple offboarding addresses and preserves groups for legacy updates", async () => {
    const configured = offboardingRecipients(false);
    const saved = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      offboardingRecipients: configured,
    }));
    expect(saved.status).toBe(200);

    const invalid = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      password: "",
      offboardingRecipients: {
        ...configured,
        hr: { enabled: true, emails: [hrFirstEmail, "not-an-email"] },
      },
    }));
    expect(invalid.status).toBe(400);

    // Older clients submit the group fields but do not know about CC.
    const oldClientUpdate = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      password: "",
      offboardingRecipients: {
        employee: { enabled: false, emails: [] },
        hr: configured.hr,
        manager: { enabled: false, emails: [] },
        itManagement: { enabled: false, emails: [] },
        department: { enabled: false, emails: [] },
      },
    }));
    expect(oldClientUpdate.status).toBe(200);

    // Payloads from older clients omit this field and must not erase it.
    const legacyUpdate = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      password: "",
    }));
    expect(legacyUpdate.status).toBe(200);
    const visible = await request("/api/system-settings/email");
    expect((await visible.json()).offboardingRecipients).toEqual(normalizedRecipients(configured));
  });

  it("routes offboarding notices to enabled groups and audits sent and failed outcomes", async () => {
    const configured = {
      ...offboardingRecipients(true),
      ccEmails: [employeeExtraEmail, "cc-only@example.test"],
    };
    const saved = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      alertCategories: { incidentSla: false, serviceRequests: false, criticalOverdue: false, offboarding: true },
      offboardingRecipients: configured,
    }));
    expect(saved.status).toBe(200);
    mailer.sendMail.mockImplementation(async (message: { to: string }) => {
      if (message.to === hrFailureEmail) throw new Error("provider rejected message");
      return { messageId: "offboarding-test-message" };
    });

    await sendOffboardingClearanceAlert({
      employeeId: offboardingEmployeeId,
      employeeName: "Offboarding Employee",
      offboardingDate: "2027-01-21",
      actorId: administratorId,
      clearances: [{ clearanceType: "physical_asset_return", status: "verified" }],
    });

    const messages = mailer.sendMail.mock.calls.map(([message]) => message);
    const recipients = messages.map(message => message.to);
    expect(recipients.length).toBeGreaterThanOrEqual(8);
    expect(new Set(recipients).size).toBe(recipients.length);
    expect(recipients).toEqual(expect.arrayContaining([
      offboardingEmployeeEmail,
      employeeExtraEmail,
      hrFirstEmail,
      hrFailureEmail,
      managerEmployeeEmail,
      `${administratorId}@example.test`,
      itExtraEmail,
      departmentManagerEmail,
      "cc-only@example.test",
    ]));
    expect(messages.every(message => message.text.includes("Department: SMTP offboarding"))).toBe(true);
    expect(messages.every(message => !message.text.includes("private reason") && !message.text.includes("999999.99"))).toBe(true);

    const deliveries = await db.select().from(s.outboundEmailDeliveries).where(like(
      s.outboundEmailDeliveries.dedupeKey,
      `offboarding:${offboardingEmployeeId}:%`,
    ));
    expect(deliveries).toHaveLength(recipients.length);
    expect(deliveries.find(row => row.recipientEmail === hrFailureEmail)).toMatchObject({
      status: "failed",
      recipientGroup: "hr",
      recipientUserId: null,
    });
    expect(deliveries.find(row => row.recipientEmail === employeeExtraEmail)).toMatchObject({
      status: "sent",
      recipientGroup: "cc",
      recipientUserId: null,
    });
    expect(deliveries.find(row => row.recipientEmail === "cc-only@example.test")).toMatchObject({
      status: "sent",
      recipientGroup: "cc",
      recipientUserId: null,
    });
    expect(deliveries.filter(row => row.status === "sent")).toHaveLength(deliveries.length - 1);

    const auditEntries = await db.select().from(s.auditLogs).where(and(
      eq(s.auditLogs.userId, administratorId),
      eq(s.auditLogs.tableName, "employee_offboarding_email_deliveries"),
      eq(s.auditLogs.recordId, offboardingEmployeeId),
    ));
    expect(auditEntries.map(entry => JSON.parse(entry.newValues ?? "{}").outcome)).toContain("failed");
    expect(auditEntries.map(entry => JSON.parse(entry.newValues ?? "{}").outcome)).toContain("sent");
    expect(auditEntries.every(entry => !entry.newValues?.includes(hrFailureEmail))).toBe(true);
  });

  it("sends CC recipients while disabled groups remain skipped", async () => {
    const configured = {
      ...offboardingRecipients(false),
      employee: { enabled: false, emails: [] },
      itManagement: { enabled: false, emails: [] },
      ccEmails: ["cc-only@example.test"],
    };
    const saved = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      alertCategories: { incidentSla: false, serviceRequests: false, criticalOverdue: false, offboarding: true },
      offboardingRecipients: configured,
    }));
    expect(saved.status).toBe(200);
    await sendOffboardingClearanceAlert({
      employeeId: offboardingEmployeeId,
      employeeName: "Offboarding Employee",
      offboardingDate: "2027-01-22",
      actorId: administratorId,
      clearances: [],
    });
    expect(mailer.sendMail).toHaveBeenCalledOnce();
    expect(mailer.sendMail.mock.calls[0][0].to).toBe("cc-only@example.test");
    const skipped = await db.select().from(s.auditLogs).where(and(
      eq(s.auditLogs.userId, administratorId),
      eq(s.auditLogs.tableName, "employee_offboarding_email_deliveries"),
      eq(s.auditLogs.recordId, offboardingEmployeeId),
      like(s.auditLogs.newValues, '%"offboardingDate":"2027-01-22"%'),
    ));
    expect(skipped).toHaveLength(6);
    expect(skipped.filter(entry => JSON.parse(entry.newValues ?? "{}").outcome === "group_disabled")).toHaveLength(5);
    expect(skipped.filter(entry => JSON.parse(entry.newValues ?? "{}").outcome === "sent")).toHaveLength(1);
  });

  it("sends deduplicated reminders for overdue service requests and approvals", async () => {
    const enabledCategories = await request("/api/system-settings/email", administratorId, "PUT", settingsPayload({
      password: "",
      alertCategories: { incidentSla: false, serviceRequests: true, criticalOverdue: false, offboarding: false },
    }));
    expect(enabledCategories.status).toBe(200);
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
