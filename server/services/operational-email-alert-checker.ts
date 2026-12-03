import { and, eq, isNotNull, lte, sql } from "drizzle-orm";
import {
  incidents,
  permissions,
  projectTasks,
  projects,
  rolePermissions,
  roles,
  serviceRequests,
  serviceRequestsApprovals,
  userRoles,
  users,
} from "@shared/schema";
import { db } from "../db";
import { registerShutdownTask } from "../graceful-shutdown";
import { sendOperationalAlertEmail } from "../outbound-email";
import { isFeatureEnabled } from "../module-access";

const INITIAL_DELAY_MS = 45_000;
const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const APPROVAL_OVERDUE_MS = 24 * 60 * 60 * 1000;

type Recipient = { id: string; email: string };

async function systemAdminRecipients(): Promise<Recipient[]> {
  return db.selectDistinct({ id: users.id, email: users.email })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(and(
      eq(permissions.name, "system_admin"),
      eq(users.isActive, true),
      isNotNull(users.email),
    ))
    .then(rows => rows.filter((row): row is Recipient => Boolean(row.email)));
}

function utcDayKey(now: Date) {
  return now.toISOString().slice(0, 10);
}

export async function runOperationalEmailAlertCheck(now = new Date()) {
  const dailyKey = utcDayKey(now);
  const [itsmEnabled, projectManagementEnabled] = await Promise.all([
    isFeatureEnabled("itsm"),
    isFeatureEnabled("project_management"),
  ]);
  const admins = await systemAdminRecipients();
  const overdueIncidents = itsmEnabled ? await db.select({
    id: incidents.id,
    incidentNumber: incidents.incidentNumber,
    title: incidents.title,
    dueAt: incidents.resolveDueAt,
    recipientId: users.id,
    recipientEmail: users.email,
  }).from(incidents)
    .leftJoin(users, sql`${users.id} = coalesce(${incidents.assigneeId}, ${incidents.assignedToId}) AND ${users.isActive} = true`)
    .where(and(
      lte(incidents.resolveDueAt, now),
      sql`lower(btrim(${incidents.status})) NOT IN ('resolved', 'closed', 'cancelled')`,
    ))
    .limit(250) : [];
  let sent = 0;
  for (const incident of overdueIncidents) {
    const recipients = incident.recipientId && incident.recipientEmail
      ? [{ id: incident.recipientId, email: incident.recipientEmail }]
      : admins;
    for (const recipient of recipients) {
      const result = await sendOperationalAlertEmail({
        category: "incidentSla",
        recipientUserId: recipient.id,
        recipientEmail: recipient.email,
        dedupeKey: `overdue-incident-sla:${incident.id}:${incident.dueAt?.toISOString() ?? "no-deadline"}:${dailyKey}:${recipient.id}`,
        title: `Incident resolution SLA overdue: ${incident.incidentNumber}`,
        titleAr: `تجاوزت الحادثة مهلة الحل: ${incident.incidentNumber}`,
        message: `${incident.title} has passed its resolution deadline. Review ownership and next steps.`,
        messageAr: `تجاوزت الحادثة ${incident.title} الموعد النهائي للحل. يرجى مراجعة المسؤول والخطوات التالية.`,
        link: "/incidents/tracker",
      });
      if (result === "sent") sent += 1;
    }
  }

  const requestRows = itsmEnabled ? await db.select({
    id: serviceRequests.id,
    requestNumber: serviceRequests.requestNumber,
    title: serviceRequests.title,
    dueAt: serviceRequests.fulfillmentDueAt,
    recipientId: users.id,
    recipientEmail: users.email,
  }).from(serviceRequests)
    .innerJoin(users, sql`${users.id} = coalesce(${serviceRequests.assigneeId}, ${serviceRequests.assignedToId}, ${serviceRequests.requesterId})`)
    .where(and(
      lte(serviceRequests.fulfillmentDueAt, now),
      eq(users.isActive, true),
      isNotNull(users.email),
      sql`lower(coalesce(nullif(btrim(${serviceRequests.fulfillmentStage}), ''), ${serviceRequests.fulfillmentStatus})) NOT IN ('completed', 'cancelled', 'rejected', 'closed', 'fulfilled')`,
    ))
    .limit(250) : [];

  for (const request of requestRows) {
    if (!request.recipientEmail || !request.dueAt) continue;
    const result = await sendOperationalAlertEmail({
      category: "serviceRequests",
      recipientUserId: request.recipientId,
      recipientEmail: request.recipientEmail,
      dedupeKey: `overdue-service-request:${request.id}:${request.dueAt.toISOString()}:${dailyKey}:${request.recipientId}`,
      title: `Service request overdue: ${request.requestNumber}`,
      titleAr: `طلب خدمة متأخر: ${request.requestNumber}`,
      message: `${request.title} is past its fulfillment deadline. Review the request and update its status.`,
      messageAr: `تجاوز ${request.title} الموعد النهائي للتنفيذ. يرجى مراجعة الطلب وتحديث حالته.`,
      link: `/service-requests/tracker`,
    });
    if (result === "sent") sent += 1;
  }

  const pendingApprovals = itsmEnabled ? await db.select({
    id: serviceRequestsApprovals.id,
    approverId: serviceRequestsApprovals.approverId,
    approverRole: serviceRequestsApprovals.approverRole,
    createdAt: serviceRequestsApprovals.createdAt,
    requestId: serviceRequests.id,
    requestNumber: serviceRequests.requestNumber,
    title: serviceRequests.title,
  }).from(serviceRequestsApprovals)
    .innerJoin(serviceRequests, eq(serviceRequests.id, serviceRequestsApprovals.ticketId))
    .where(and(
      eq(serviceRequestsApprovals.status, "Pending"),
      lte(serviceRequestsApprovals.createdAt, new Date(now.getTime() - APPROVAL_OVERDUE_MS)),
      eq(serviceRequests.fulfillmentStage, "Pending Approval"),
    ))
    .limit(250) : [];

  for (const approval of pendingApprovals) {
    let recipients: Recipient[] = [];
    if (approval.approverId) {
      recipients = await db.select({ id: users.id, email: users.email }).from(users)
        .where(and(eq(users.id, approval.approverId), eq(users.isActive, true), isNotNull(users.email)))
        .then(rows => rows.filter((row): row is Recipient => Boolean(row.email)));
    } else {
      const matchingRoleRecipients = await db.selectDistinct({ id: users.id, email: users.email })
        .from(users)
        .innerJoin(userRoles, eq(userRoles.userId, users.id))
        .innerJoin(roles, eq(roles.id, userRoles.roleId))
        .where(and(
          eq(users.isActive, true),
          isNotNull(users.email),
          eq(roles.name, approval.approverRole),
        ))
        .then(rows => rows.filter((row): row is Recipient => Boolean(row.email)));
      recipients = Array.from(new Map([...matchingRoleRecipients, ...admins].map(row => [row.id, row])).values());
    }
    for (const recipient of recipients) {
      const result = await sendOperationalAlertEmail({
        category: "serviceRequests",
        recipientUserId: recipient.id,
        recipientEmail: recipient.email,
        dedupeKey: `overdue-service-approval:${approval.id}:${dailyKey}:${recipient.id}`,
        title: `Approval overdue: ${approval.requestNumber}`,
        titleAr: `اعتماد متأخر: ${approval.requestNumber}`,
        message: `${approval.title} has been waiting for ${approval.approverRole} approval for more than 24 hours.`,
        messageAr: `ينتظر ${approval.title} اعتماد ${approval.approverRole} منذ أكثر من 24 ساعة.`,
        link: `/service-catalog/approvals`,
      });
      if (result === "sent") sent += 1;
    }
  }

  const [criticalIncidents, criticalTasks] = await Promise.all([
    itsmEnabled ? db.select({
      id: incidents.id,
      incidentNumber: incidents.incidentNumber,
      title: incidents.title,
    }).from(incidents).where(and(
      lte(incidents.resolveDueAt, now),
      sql`upper(btrim(${incidents.priority})) IN ('P1', 'CRITICAL', 'URGENT')`,
      sql`lower(btrim(${incidents.status})) NOT IN ('resolved', 'closed', 'cancelled')`,
    )).limit(10) : Promise.resolve([]),
    projectManagementEnabled ? db.select({
      id: projectTasks.id,
      title: projectTasks.title,
      projectTitle: projects.title,
    }).from(projectTasks)
      .innerJoin(projects, eq(projects.id, projectTasks.projectId))
      .where(and(
        eq(projects.isActive, true),
        lte(projectTasks.dueDate, now),
        sql`lower(btrim(${projectTasks.priority})) = 'critical'`,
        sql`lower(btrim(${projectTasks.status})) <> 'done'`,
      ))
      .limit(10) : Promise.resolve([]),
  ]);

  if (criticalIncidents.length || criticalTasks.length) {
    const allAdmins = admins.length ? admins : await systemAdminRecipients();
    const incidentSummary = criticalIncidents.map(item => `${item.incidentNumber}: ${item.title}`).join("; ");
    const taskSummary = criticalTasks.map(item => `${item.title} (${item.projectTitle})`).join("; ");
    const summary = [
      incidentSummary ? `Critical overdue incidents: ${incidentSummary}` : "",
      taskSummary ? `Critical overdue project tasks: ${taskSummary}` : "",
    ].filter(Boolean).join(". ");
    const summaryAr = [
      incidentSummary ? `حوادث حرجة متأخرة: ${incidentSummary}` : "",
      taskSummary ? `مهام مشاريع حرجة متأخرة: ${taskSummary}` : "",
    ].filter(Boolean).join(". ");
    for (const admin of allAdmins) {
      const result = await sendOperationalAlertEmail({
        category: "criticalOverdue",
        recipientUserId: admin.id,
        recipientEmail: admin.email,
        dedupeKey: `critical-overdue-digest:${dailyKey}:${admin.id}`,
        title: "Critical overdue items need attention",
        titleAr: "توجد عناصر حرجة متأخرة تتطلب الانتباه",
        message: summary,
        messageAr: summaryAr,
        link: "/dashboard",
      });
      if (result === "sent") sent += 1;
    }
  }
  return {
    sent,
    overdueIncidents: overdueIncidents.length,
    overdueRequests: requestRows.length,
    overdueApprovals: pendingApprovals.length,
  };
}

let initialTimeout: ReturnType<typeof setTimeout> | undefined;
let checkerInterval: ReturnType<typeof setInterval> | undefined;

export function startOperationalEmailAlertChecker() {
  if (initialTimeout || checkerInterval) return;
  registerShutdownTask(() => {
    if (initialTimeout) clearTimeout(initialTimeout);
    if (checkerInterval) clearInterval(checkerInterval);
    initialTimeout = undefined;
    checkerInterval = undefined;
  });
  const configuredInterval = Number(process.env.OPERATIONAL_EMAIL_ALERT_INTERVAL_MS);
  const intervalMs = Number.isSafeInteger(configuredInterval) && configuredInterval >= 60_000
    ? configuredInterval
    : DEFAULT_INTERVAL_MS;
  const run = async () => {
    try {
      const result = await runOperationalEmailAlertCheck();
      if (result.sent) console.log(`Operational email alerts sent: ${result.sent}.`);
    } catch {
      console.error("Operational email alert check failed.");
    }
  };
  initialTimeout = setTimeout(() => {
    initialTimeout = undefined;
    void run();
    checkerInterval = setInterval(() => void run(), intervalMs);
    checkerInterval.unref?.();
  }, INITIAL_DELAY_MS);
  initialTimeout.unref?.();
}
