import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import nodemailer from "nodemailer";
import { and, eq, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import {
  auditLogs,
  departments,
  employees,
  outboundEmailDeliveries,
  outboundEmailSettings,
  permissions,
  rolePermissions,
  roles,
  userRoles,
  users,
  type OutboundEmailAlertCategories,
  type OutboundEmailOffboardingGroup,
  type OutboundEmailOffboardingRecipients,
  DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS,
  OUTBOUND_EMAIL_OFFBOARDING_GROUP_KEYS,
} from "@shared/schema";
import { db } from "./db";

export type OutboundEmailCategory = keyof OutboundEmailAlertCategories;
export type SmtpSecurityMode = "starttls" | "ssl" | "none";

export type OutboundEmailSettingsInput = {
  enabled: boolean;
  host: string;
  port: number;
  securityMode: SmtpSecurityMode;
  username: string;
  fromName: string;
  fromEmail: string;
  replyToEmail: string;
  applicationBaseUrl: string;
  alertCategories: OutboundEmailAlertCategories;
  offboardingRecipients: OutboundEmailOffboardingRecipients;
};

type EffectiveSettings = OutboundEmailSettingsInput & {
  password: string;
  hasPasswordStored: boolean;
  lastTestAt: Date | null;
  lastTestStatus: "never" | "success" | "failed";
  lastTestMessage: string | null;
};

const defaultAlertCategories: OutboundEmailAlertCategories = {
  incidentSla: false,
  serviceRequests: false,
  criticalOverdue: false,
  offboarding: false,
};

const genericTestFailure = "The test email could not be sent. Check the SMTP host, port, security mode, and credentials.";

export class OutboundEmailError extends Error {
  constructor(
    readonly code: "disabled" | "not_configured" | "secret_unavailable" | "invalid_base_url" | "delivery_failed",
    message: string,
  ) {
    super(message);
    this.name = "OutboundEmailError";
  }
}

function encryptionKey(secret = process.env.SESSION_SECRET): Buffer {
  if (!secret || secret.trim().length < 32) {
    throw new OutboundEmailError("secret_unavailable", "Email encryption is unavailable.");
  }
  return createHmac("sha256", secret).update("assetflow:outbound-email:v1").digest();
}

export function encryptSmtpPassword(password: string, secret?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

export function decryptSmtpPassword(ciphertext: string, secret?: string): string {
  const [version, ivText, tagText, encryptedText, extra] = ciphertext.split(":");
  if (version !== "v1" || !ivText || !tagText || !encryptedText || extra !== undefined) {
    throw new OutboundEmailError("secret_unavailable", "The saved SMTP password cannot be read. Replace it in email settings.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(secret), Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedText, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new OutboundEmailError("secret_unavailable", "The saved SMTP password cannot be read. Replace it in email settings.");
  }
}

function parseSecurityMode(value: unknown): SmtpSecurityMode {
  return value === "ssl" || value === "none" ? value : "starttls";
}

function parseCategories(value: unknown): OutboundEmailAlertCategories {
  const categories = value && typeof value === "object" ? value as Partial<OutboundEmailAlertCategories> : {};
  return {
    incidentSla: categories.incidentSla === true,
    serviceRequests: categories.serviceRequests === true,
    criticalOverdue: categories.criticalOverdue === true,
    offboarding: categories.offboarding === true,
  };
}

function isValidRecipientEmail(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 254 || /[\s,;]/.test(value)) return false;
  const at = value.lastIndexOf("@");
  return at > 0 && at < value.length - 3 && value.slice(at + 1).includes(".") &&
    !value.slice(at + 1).startsWith(".") && !value.endsWith(".");
}

export function normalizeOffboardingRecipients(value: unknown): OutboundEmailOffboardingRecipients {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const normalizeGroup = (group: OutboundEmailOffboardingGroup) => {
    const configured = source[group] && typeof source[group] === "object"
      ? source[group] as Record<string, unknown>
      : {};
    const emails = Array.isArray(configured.emails)
      ? Array.from(new Set(configured.emails
          .filter(isValidRecipientEmail)
          .map(email => normalizedEmail(email))))
      : DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS[group].emails;
    return {
      enabled: typeof configured.enabled === "boolean"
        ? configured.enabled
        : DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS[group].enabled,
      emails: group === "hr" ? emails : [],
    };
  };
  const configuredGroups = {
    employee: normalizeGroup("employee"),
    hr: normalizeGroup("hr"),
    manager: normalizeGroup("manager"),
    itManagement: normalizeGroup("itManagement"),
    department: normalizeGroup("department"),
  };
  const configuredCcEmails = Array.isArray(source.ccEmails)
    ? source.ccEmails.filter(isValidRecipientEmail).map(normalizedEmail)
    : [];
  const legacyCustomEmails = OUTBOUND_EMAIL_OFFBOARDING_GROUP_KEYS
    .filter(group => group !== "hr")
    .flatMap(group => {
      const configured = source[group] && typeof source[group] === "object"
        ? source[group] as Record<string, unknown>
        : {};
      return Array.isArray(configured.emails)
        ? configured.emails.filter(isValidRecipientEmail).map(normalizedEmail)
        : [];
    });
  const ccEmails = Array.from(new Set([...configuredCcEmails, ...legacyCustomEmails]));
  return { ...configuredGroups, ccEmails };
}

function environmentSettings(): EffectiveSettings {
  const configuredPort = Number(process.env.SMTP_PORT);
  const securityMode = parseSecurityMode(process.env.SMTP_SECURITY_MODE);
  return {
    enabled: process.env.SMTP_ENABLED === "true",
    host: process.env.SMTP_HOST?.trim() ?? "",
    port: Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : securityMode === "ssl" ? 465 : 587,
    securityMode,
    username: process.env.SMTP_USERNAME?.trim() ?? "",
    password: process.env.SMTP_PASSWORD ?? "",
    hasPasswordStored: Boolean(process.env.SMTP_PASSWORD),
    fromName: process.env.SMTP_FROM_NAME?.trim() ?? "",
    fromEmail: process.env.SMTP_FROM_EMAIL?.trim() ?? "",
    replyToEmail: process.env.SMTP_REPLY_TO_EMAIL?.trim() ?? "",
    applicationBaseUrl: process.env.APP_BASE_URL?.trim() || process.env.PUBLIC_APP_URL?.trim() || "",
    alertCategories: defaultAlertCategories,
    offboardingRecipients: DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS,
    lastTestAt: null,
    lastTestStatus: "never",
    lastTestMessage: null,
  };
}

async function getEffectiveSettings(): Promise<EffectiveSettings> {
  const [saved] = await db.select().from(outboundEmailSettings).where(eq(outboundEmailSettings.id, "primary")).limit(1);
  if (!saved) return environmentSettings();
  let password = "";
  if (saved.passwordCiphertext) {
    try {
      password = decryptSmtpPassword(saved.passwordCiphertext);
    } catch {
      // Keep the settings page available so an administrator can replace an unreadable credential.
    }
  }
  return {
    enabled: saved.enabled,
    host: saved.host,
    port: saved.port,
    securityMode: parseSecurityMode(saved.securityMode),
    username: saved.username,
    password,
    hasPasswordStored: Boolean(saved.passwordCiphertext),
    fromName: saved.fromName,
    fromEmail: saved.fromEmail,
    replyToEmail: saved.replyToEmail,
    applicationBaseUrl: saved.applicationBaseUrl || process.env.APP_BASE_URL?.trim() || process.env.PUBLIC_APP_URL?.trim() || "",
    alertCategories: parseCategories(saved.alertCategories),
    offboardingRecipients: normalizeOffboardingRecipients(saved.offboardingRecipients),
    lastTestAt: saved.lastTestAt,
    lastTestStatus: saved.lastTestStatus === "success" || saved.lastTestStatus === "failed" ? saved.lastTestStatus : "never",
    lastTestMessage: saved.lastTestMessage,
  };
}

function normalizedEmail(value: string): string {
  return value.trim().toLowerCase();
}

function validateBaseUrl(value: string): URL | null {
  if (!value.trim()) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

function hasSmtpConfiguration(settings: EffectiveSettings): boolean {
  return Boolean(
    settings.host.trim() &&
    Number.isInteger(settings.port) &&
    settings.port > 0 &&
    normalizedEmail(settings.fromEmail) &&
    (!settings.username.trim() || settings.password),
  );
}

export async function getApplicationBaseUrl(): Promise<string | null> {
  const settings = await getEffectiveSettings();
  const url = validateBaseUrl(settings.applicationBaseUrl);
  return url?.toString().replace(/\/$/, "") ?? null;
}

export async function getProfileEmailDeliveryBaseUrl(): Promise<string | null> {
  const url = validateBaseUrl(process.env.PUBLIC_APP_URL?.trim() ?? "");
  if (!process.env.RESEND_API_KEY?.trim() || !process.env.RESEND_FROM_EMAIL?.trim() || !url) return null;
  return url.toString().replace(/\/$/, "");
}

export async function getPublicOutboundEmailSettings() {
  const settings = await getEffectiveSettings();
  const configured = hasSmtpConfiguration(settings);
  const status = settings.lastTestStatus === "failed"
    ? "last_test_failed"
    : configured ? "configured" : "not_configured";
  return {
    enabled: settings.enabled,
    host: settings.host,
    port: settings.port,
    securityMode: settings.securityMode,
    username: settings.username,
    fromName: settings.fromName,
    fromEmail: settings.fromEmail,
    replyToEmail: settings.replyToEmail,
    applicationBaseUrl: settings.applicationBaseUrl,
    hasPassword: settings.hasPasswordStored,
    status,
    lastTestAt: settings.lastTestAt?.toISOString() ?? null,
    lastTestStatus: settings.lastTestStatus,
    lastTestMessage: settings.lastTestMessage,
    alertCategories: settings.alertCategories,
    offboardingRecipients: settings.offboardingRecipients,
    source: (await hasSavedSettings()) ? "database" : "environment",
  };
}

async function hasSavedSettings(): Promise<boolean> {
  const [saved] = await db.select({ id: outboundEmailSettings.id })
    .from(outboundEmailSettings).where(eq(outboundEmailSettings.id, "primary")).limit(1);
  return Boolean(saved);
}

export async function saveOutboundEmailSettings(
  input: Omit<OutboundEmailSettingsInput, "offboardingRecipients"> & {
    offboardingRecipients?: OutboundEmailOffboardingRecipients;
    password?: string;
    clearPassword?: boolean;
  },
  actor: { id: string; ipAddress?: string | null; userAgent?: string | null },
) {
  const existingRows = await db.select().from(outboundEmailSettings)
    .where(eq(outboundEmailSettings.id, "primary")).limit(1);
  const existing = existingRows[0];
  const fallback = existing ? null : environmentSettings();
  const existingRecipients = existing
    ? normalizeOffboardingRecipients(existing.offboardingRecipients)
    : DEFAULT_OUTBOUND_EMAIL_OFFBOARDING_RECIPIENTS;
  const offboardingRecipients = input.offboardingRecipients
    ? normalizeOffboardingRecipients({
        ...input.offboardingRecipients,
        ...(input.offboardingRecipients.ccEmails === undefined
          ? { ccEmails: existingRecipients.ccEmails }
          : {}),
      })
    : existingRecipients;
  const passwordCiphertext = input.clearPassword
    ? null
    : input.password
      ? encryptSmtpPassword(input.password)
      : existing?.passwordCiphertext ?? (fallback?.password ? encryptSmtpPassword(fallback.password) : null);
  const baseUrl = input.applicationBaseUrl.trim() ||
    process.env.APP_BASE_URL?.trim() ||
    process.env.PUBLIC_APP_URL?.trim() ||
    "";
  if (input.enabled) {
    const validationSettings: EffectiveSettings = {
      ...input,
      offboardingRecipients,
      password: passwordCiphertext ? decryptSmtpPassword(passwordCiphertext) : "",
      hasPasswordStored: Boolean(passwordCiphertext),
      applicationBaseUrl: baseUrl,
      lastTestAt: null,
      lastTestStatus: "never",
      lastTestMessage: null,
    };
    if (!hasSmtpConfiguration(validationSettings)) {
      throw Object.assign(new Error("Complete the SMTP host, port, sender address, and authentication settings before enabling email."), { status: 400 });
    }
    if (!validateBaseUrl(baseUrl)) {
      throw Object.assign(new Error("Enter a valid HTTPS application base URL (or localhost for local testing)."), { status: 400 });
    }
  }

  const timestamp = new Date();
  const data = {
    enabled: input.enabled,
    host: input.host.trim(),
    port: input.port,
    securityMode: input.securityMode,
    username: input.username.trim(),
    passwordCiphertext,
    fromName: input.fromName.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim(),
    fromEmail: normalizedEmail(input.fromEmail),
    replyToEmail: input.replyToEmail.trim() ? normalizedEmail(input.replyToEmail) : "",
    applicationBaseUrl: baseUrl.replace(/\/$/, ""),
    alertCategories: parseCategories(input.alertCategories),
    offboardingRecipients,
    updatedAt: timestamp,
    updatedByUserId: actor.id,
  };
  await db.insert(outboundEmailSettings).values({ id: "primary", ...data })
    .onConflictDoUpdate({
      target: outboundEmailSettings.id,
      set: data,
    });
  await db.insert(auditLogs).values({
    userId: actor.id,
    action: "UPDATE",
    tableName: "outbound_email_settings",
    recordId: "primary",
    recordName: "Outbound email configuration",
    oldValues: JSON.stringify(existing ? {
      enabled: existing.enabled,
      host: existing.host,
      port: existing.port,
      securityMode: existing.securityMode,
      username: existing.username,
      fromName: existing.fromName,
      fromEmail: existing.fromEmail,
      replyToEmail: existing.replyToEmail,
      applicationBaseUrl: existing.applicationBaseUrl,
      alertCategories: existing.alertCategories,
      offboardingRecipients: normalizeOffboardingRecipients(existing.offboardingRecipients),
      hasPassword: Boolean(existing.passwordCiphertext),
    } : null),
    newValues: JSON.stringify({
      enabled: data.enabled,
      host: data.host,
      port: data.port,
      securityMode: data.securityMode,
      username: data.username,
      fromName: data.fromName,
      fromEmail: data.fromEmail,
      replyToEmail: data.replyToEmail,
      applicationBaseUrl: data.applicationBaseUrl,
      alertCategories: data.alertCategories,
      offboardingRecipients: data.offboardingRecipients,
      hasPassword: Boolean(data.passwordCiphertext),
      passwordChanged: Boolean(input.password || input.clearPassword),
    }),
    timestamp,
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
  });
  return getPublicOutboundEmailSettings();
}

function buildTransport(settings: EffectiveSettings, allowDisabled = false) {
  if (!allowDisabled && !settings.enabled) {
    throw new OutboundEmailError("disabled", "Email delivery is disabled in system settings.");
  }
  if (!hasSmtpConfiguration(settings)) {
    throw new OutboundEmailError("not_configured", "SMTP delivery is not configured.");
  }
  return nodemailer.createTransport({
    host: settings.host.trim(),
    port: settings.port,
    secure: settings.securityMode === "ssl",
    requireTLS: settings.securityMode === "starttls",
    ignoreTLS: settings.securityMode === "none",
    ...(settings.username.trim() ? { auth: { user: settings.username.trim(), pass: settings.password } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    tls: { minVersion: "TLSv1.2" },
  });
}

async function sendSmtpMessage(
  settings: EffectiveSettings,
  message: { to: string; subject: string; text: string; html: string },
  allowDisabled = false,
) {
  const transport = buildTransport(settings, allowDisabled);
  try {
    await transport.sendMail({
      from: { name: settings.fromName || "AssetFlow", address: normalizedEmail(settings.fromEmail) },
      ...(settings.replyToEmail ? { replyTo: normalizedEmail(settings.replyToEmail) } : {}),
      ...message,
    });
  } catch {
    throw new OutboundEmailError("delivery_failed", genericTestFailure);
  } finally {
    transport.close();
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

function safeAbsoluteLink(path: string | null | undefined, baseUrl: string): string | null {
  if (!path || !path.startsWith("/") || path.startsWith("//")) return null;
  try {
    return new URL(path, baseUrl).toString();
  } catch {
    return null;
  }
}

function bilingualMessage(input: {
  title: string;
  message: string;
  titleAr?: string;
  messageAr?: string;
  link?: string | null;
  baseUrl: string;
  actionLabel?: string;
}) {
  const link = safeAbsoluteLink(input.link, input.baseUrl);
  const subjectTitle = input.title.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180) || "Operational alert";
  const escapedTitle = escapeHtml(input.title);
  const escapedMessage = escapeHtml(input.message);
  const escapedTitleAr = escapeHtml(input.titleAr ?? input.title);
  const escapedMessageAr = escapeHtml(input.messageAr ?? input.message);
  const urlText = link ? `\n\nOpen in AssetFlow: ${link}\nافتح في AssetFlow: ${link}` : "";
  const action = link
    ? `<p style="margin-top:20px"><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 16px;border-radius:8px;background:#1d4ed8;color:#fff;text-decoration:none">${escapeHtml(input.actionLabel ?? "Open record")} · فتح السجل</a></p>`
    : "";
  return {
    subject: `${subjectTitle} · تنبيه من AssetFlow`,
    text: `${input.title}\n\n${input.message}${urlText}\n\n---\nتنبيه من AssetFlow\n${input.titleAr ?? input.title}\n${input.messageAr ?? input.message}`,
    html: `<main style="font-family:Arial,sans-serif;color:#172033;line-height:1.65"><section lang="en" dir="ltr"><h2>${escapedTitle}</h2><p>${escapedMessage}</p>${action}</section><hr style="border:0;border-top:1px solid #dbe3ef;margin:24px 0"><section lang="ar" dir="rtl" style="text-align:right"><h2>تنبيه من AssetFlow</h2><p>${escapedTitleAr}</p><p>${escapedMessageAr}</p>${action}</section></main>`,
  };
}

export async function sendProfileEmailVerification(email: string, confirmationUrl: string) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  const baseUrl = validateBaseUrl(process.env.PUBLIC_APP_URL?.trim() ?? "");
  if (!apiKey || !from) throw new OutboundEmailError("not_configured", "Resend email delivery is not configured.");
  if (!baseUrl) throw new OutboundEmailError("invalid_base_url", "The application base URL is not configured.");
  const safeUrl = new URL(confirmationUrl);
  if (safeUrl.origin !== baseUrl.origin || safeUrl.pathname !== "/profile/email-verification") {
    throw new OutboundEmailError("invalid_base_url", "The verification URL is invalid.");
  }
  const url = escapeHtml(safeUrl.toString());
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: email,
      subject: "Verify your email address · تحقق من بريدك الإلكتروني",
      text: `Confirm this address for your profile:\n${safeUrl}\n\nقم بتأكيد هذا البريد الإلكتروني لملفك الشخصي:\n${safeUrl}`,
      html: `<main style="font-family:Arial,sans-serif;color:#172033;line-height:1.65"><section lang="en" dir="ltr"><h2>Verify your email address</h2><p>Use this link to confirm the new email address for your profile. Your current email remains active until verification is complete.</p><p><a href="${url}">Verify email address</a></p></section><hr style="border:0;border-top:1px solid #dbe3ef;margin:24px 0"><section lang="ar" dir="rtl" style="text-align:right"><h2>تحقق من بريدك الإلكتروني</h2><p>استخدم هذا الرابط لتأكيد عنوان البريد الإلكتروني الجديد لملفك الشخصي. سيظل بريدك الحالي نشطاً حتى اكتمال التحقق.</p><p><a href="${url}">تأكيد البريد الإلكتروني</a></p></section></main>`,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new OutboundEmailError("delivery_failed", "Resend could not accept the verification message.");
}

export async function testOutboundEmail(recipient: string) {
  const settings = await getEffectiveSettings();
  const testedAt = new Date();
  try {
    await sendSmtpMessage(settings, {
      to: recipient,
      subject: "AssetFlow SMTP test · اختبار البريد الإلكتروني",
      text: "This is a test message confirming that outbound email is configured.\nهذه رسالة اختبار للتأكد من إعداد البريد الصادر.",
      html: `<main style="font-family:Arial,sans-serif;color:#172033"><h2>Outbound email is working</h2><p>This is a test message confirming that outbound email is configured.</p><hr><div dir="rtl" lang="ar" style="text-align:right"><h2>البريد الإلكتروني الصادر يعمل</h2><p>هذه رسالة اختبار للتأكد من إعداد البريد الصادر.</p></div></main>`,
    }, true);
    await persistTestResult(settings, {
      lastTestAt: testedAt,
      lastTestStatus: "success",
      lastTestMessage: "Test email sent successfully.",
    });
    return { success: true, message: "Test email sent successfully.", testedAt: testedAt.toISOString() };
  } catch (error) {
    const safeMessage = error instanceof OutboundEmailError && error.code === "secret_unavailable"
      ? error.message
      : genericTestFailure;
    await persistTestResult(settings, {
      lastTestAt: testedAt,
      lastTestStatus: "failed",
      lastTestMessage: safeMessage,
    });
    return { success: false, message: safeMessage, testedAt: testedAt.toISOString() };
  }
}

async function persistTestResult(
  settings: EffectiveSettings,
  result: {
    lastTestAt: Date;
    lastTestStatus: "success" | "failed";
    lastTestMessage: string;
  },
) {
  if (!await hasSavedSettings()) {
    await db.insert(outboundEmailSettings).values({
      id: "primary",
      enabled: settings.enabled,
      host: settings.host,
      port: settings.port,
      securityMode: settings.securityMode,
      username: settings.username,
      passwordCiphertext: settings.password ? encryptSmtpPassword(settings.password) : null,
      fromName: settings.fromName,
      fromEmail: settings.fromEmail,
      replyToEmail: settings.replyToEmail,
      applicationBaseUrl: settings.applicationBaseUrl,
      alertCategories: settings.alertCategories,
      ...result,
      updatedAt: result.lastTestAt,
      updatedByUserId: null,
    }).onConflictDoNothing();
  }
  await db.update(outboundEmailSettings).set({
    ...result,
    updatedAt: result.lastTestAt,
  }).where(eq(outboundEmailSettings.id, "primary"));
}

export async function sendOperationalAlertEmail(input: {
  category: OutboundEmailCategory;
  recipientUserId?: string | null;
  recipientEmail: string;
  recipientGroup?: string | null;
  dedupeKey: string;
  title: string;
  message: string;
  titleAr?: string;
  messageAr?: string;
  link?: string | null;
}) {
  const settings = await getEffectiveSettings();
  if (!settings.enabled || !settings.alertCategories[input.category]) return "disabled" as const;
  const baseUrl = validateBaseUrl(settings.applicationBaseUrl);
  if (!baseUrl) return "not_configured" as const;

  const inserted = await db.insert(outboundEmailDeliveries).values({
    dedupeKey: input.dedupeKey,
    category: input.category,
    recipientUserId: input.recipientUserId ?? null,
    recipientEmail: input.recipientGroup ? normalizedEmail(input.recipientEmail) : null,
    recipientGroup: input.recipientGroup ?? null,
    status: "sending",
    attemptCount: 1,
  }).onConflictDoNothing().returning({ id: outboundEmailDeliveries.id });
  let deliveryId = inserted[0]?.id;
  if (!deliveryId) {
    const [previous] = await db.select({
      id: outboundEmailDeliveries.id,
      status: outboundEmailDeliveries.status,
      attemptCount: outboundEmailDeliveries.attemptCount,
      updatedAt: outboundEmailDeliveries.updatedAt,
    }).from(outboundEmailDeliveries).where(eq(outboundEmailDeliveries.dedupeKey, input.dedupeKey)).limit(1);
    if (!previous || previous.status === "sent" || previous.attemptCount >= 5) return "duplicate" as const;
    const staleBefore = new Date(Date.now() - 15 * 60 * 1000);
    if (previous.status === "sending" && previous.updatedAt > staleBefore) return "duplicate" as const;
    const [claimed] = await db.update(outboundEmailDeliveries).set({
      status: "sending",
      attemptCount: sql`${outboundEmailDeliveries.attemptCount} + 1`,
      lastError: null,
      updatedAt: new Date(),
    }).where(and(
      eq(outboundEmailDeliveries.id, previous.id),
      eq(outboundEmailDeliveries.status, previous.status),
      lt(outboundEmailDeliveries.attemptCount, 5),
      ...(previous.status === "sending" ? [lte(outboundEmailDeliveries.updatedAt, staleBefore)] : []),
    )).returning({ id: outboundEmailDeliveries.id });
    deliveryId = claimed?.id;
    if (!deliveryId) return "duplicate" as const;
  }

  try {
    const message = bilingualMessage({
      title: input.title,
      message: input.message,
      titleAr: input.titleAr,
      messageAr: input.messageAr,
      link: input.link,
      baseUrl: baseUrl.toString(),
    });
    await sendSmtpMessage(settings, { to: input.recipientEmail, ...message });
    await db.update(outboundEmailDeliveries).set({
      status: "sent",
      sentAt: new Date(),
      lastError: null,
      updatedAt: new Date(),
    }).where(eq(outboundEmailDeliveries.id, deliveryId));
    return "sent" as const;
  } catch (error) {
    const safeMessage = error instanceof OutboundEmailError ? error.message : genericTestFailure;
    await db.update(outboundEmailDeliveries).set({
      status: "failed",
      lastError: safeMessage,
      updatedAt: new Date(),
    }).where(eq(outboundEmailDeliveries.id, deliveryId));
    return "failed" as const;
  }
}

export async function sendOffboardingClearanceAlert(input: {
  employeeId: string;
  employeeName: string;
  offboardingDate: string;
  clearances: Array<{ clearanceType: string; status: string }>;
  actorId?: string | null;
}) {
  const settings = await getEffectiveSettings();
  const [employee] = await db.select({
    email: employees.email,
    managerId: employees.managerId,
    departmentId: employees.departmentId,
    legacyDepartment: employees.department,
  }).from(employees).where(eq(employees.id, input.employeeId)).limit(1);
  const [department] = employee?.departmentId
    ? await db.select({ name: departments.name, managerId: departments.managerId })
      .from(departments).where(eq(departments.id, employee.departmentId)).limit(1)
    : employee?.legacyDepartment
      ? await db.select({ name: departments.name, managerId: departments.managerId })
        .from(departments).where(eq(departments.name, employee.legacyDepartment)).limit(1)
      : [];
  const managerIds = Array.from(new Set([
    employee?.managerId,
    department?.managerId,
  ].filter((id): id is string => Boolean(id))));
  const managerRows = managerIds.length
    ? await db.select({ id: employees.id, email: employees.email })
      .from(employees).where(inArray(employees.id, managerIds))
    : [];
  const managementUsers = settings.offboardingRecipients.itManagement.enabled
    ? await db.selectDistinct({ id: users.id, email: users.email })
      .from(users)
      .leftJoin(userRoles, eq(userRoles.userId, users.id))
      .leftJoin(roles, eq(roles.id, userRoles.roleId))
      .leftJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
      .leftJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .where(and(
        eq(users.isActive, true),
        isNotNull(users.email),
        or(eq(roles.name, "it_manager"), eq(permissions.name, "system_admin")),
      ))
    : [];
  const managerEmailById = new Map(managerRows.map(row => [row.id, row.email]));
  const labels: Record<string, [string, string]> = {
    physical_asset_return: ["Asset return", "إعادة الأصول"],
    credential_vpn_revocation: ["Account and VPN access", "حسابات المستخدمين والوصول عبر VPN"],
    license_reallocation: ["Software licenses", "تراخيص البرامج"],
  };
  const summary = input.clearances.map(item => {
    const [english] = labels[item.clearanceType] ?? [item.clearanceType, item.clearanceType];
    return `${english}: ${item.status}`;
  }).join("; ");
  const summaryAr = input.clearances.map(item => {
    const [, arabic] = labels[item.clearanceType] ?? [item.clearanceType, item.clearanceType];
    return `${arabic}: ${item.status === "waived" ? "تم الإعفاء" : "تم التحقق"}`;
  }).join("؛ ");
  const waivedCount = input.clearances.filter(item => item.status === "waived").length;
  const title = waivedCount
    ? `Offboarding recorded with ${waivedCount} waived clearance${waivedCount === 1 ? "" : "s"}`
    : `Offboarding clearance completed: ${input.employeeName}`;
  const titleAr = waivedCount
    ? `تم إنهاء الخدمة مع ${waivedCount} إعفاء من إجراءات الإخلاء`
    : `اكتملت إجراءات إنهاء الخدمة: ${input.employeeName}`;
  const departmentName = department?.name ?? employee?.legacyDepartment ?? null;
  const message = `${input.employeeName} was offboarded on ${input.offboardingDate}.${departmentName ? ` Department: ${departmentName}.` : ""} ${summary || "No clearance details were recorded."}`;
  const messageAr = `تم إنهاء خدمة ${input.employeeName} بتاريخ ${input.offboardingDate}.${departmentName ? ` القسم: ${departmentName}.` : ""} ${summaryAr || "لم تُسجل تفاصيل إجراءات الإخلاء."}`;
  const configured = settings.offboardingRecipients;
  type DeliveryGroup = OutboundEmailOffboardingGroup | "cc";
  type Recipient = { email: string; userId: string | null; groups: Set<DeliveryGroup> };
  const recipients = new Map<string, Recipient>();
  const addRecipient = (group: DeliveryGroup, email: string | null | undefined, userId: string | null = null) => {
    if (!email || !isValidRecipientEmail(email)) return;
    const normalized = normalizedEmail(email);
    let recipient = recipients.get(normalized);
    if (!recipient) {
      recipient = { email: normalized, userId, groups: new Set() };
      recipients.set(normalized, recipient);
    } else if (!recipient.userId && userId) {
      recipient.userId = userId;
    }
    recipient.groups.add(group);
  };
  const groupDynamicRecipients: Record<OutboundEmailOffboardingGroup, Array<{ email: string | null; userId?: string | null }>> = {
    employee: [{ email: employee?.email ?? null }],
    hr: [],
    manager: [{ email: employee?.managerId ? managerEmailById.get(employee.managerId) ?? null : null }],
    itManagement: managementUsers.map(user => ({ email: user.email, userId: user.id })),
    department: [{ email: department?.managerId ? managerEmailById.get(department.managerId) ?? null : null }],
  };
  const auditRows: Array<typeof auditLogs.$inferInsert> = [];
  for (const group of OUTBOUND_EMAIL_OFFBOARDING_GROUP_KEYS) {
    const groupConfig = configured[group];
    if (!groupConfig.enabled) {
      auditRows.push({
        userId: input.actorId ?? null,
        action: "EMAIL_SKIPPED",
        tableName: "employee_offboarding_email_deliveries",
        recordId: input.employeeId,
        recordName: `${input.employeeName} · offboarding ${group} recipients`,
        newValues: JSON.stringify({ outcome: "group_disabled", group, offboardingDate: input.offboardingDate }),
        timestamp: new Date(),
      });
      continue;
    }
    const beforeCount = recipients.size;
    for (const row of groupDynamicRecipients[group]) addRecipient(group, row.email, row.userId ?? null);
    for (const email of groupConfig.emails) addRecipient(group, email);
    if (recipients.size === beforeCount && !Array.from(recipients.values()).some(row => row.groups.has(group))) {
      auditRows.push({
        userId: input.actorId ?? null,
        action: "EMAIL_SKIPPED",
        tableName: "employee_offboarding_email_deliveries",
        recordId: input.employeeId,
        recordName: `${input.employeeName} · offboarding ${group} recipients`,
        newValues: JSON.stringify({ outcome: "no_recipients", group, offboardingDate: input.offboardingDate }),
        timestamp: new Date(),
      });
    }
  }

  for (const email of configured.ccEmails ?? []) addRecipient("cc", email);

  const results = await Promise.all(Array.from(recipients.values()).map(async recipient => {
    const groups = Array.from(recipient.groups).sort();
    const recipientGroup = groups.join(",");
    const emailHash = createHash("sha256").update(recipient.email).digest("hex");
    const outcome = await sendOperationalAlertEmail({
      category: "offboarding",
      recipientUserId: recipient.userId,
      recipientEmail: recipient.email,
      recipientGroup,
      dedupeKey: `offboarding:${input.employeeId}:${input.offboardingDate}:${emailHash}`,
      title,
      titleAr,
      message,
      messageAr,
      link: "/employees",
    });
    return { recipientGroup, outcome };
  }));
  auditRows.push(...results.map(({ recipientGroup, outcome }) => ({
    userId: input.actorId ?? null,
    action: outcome === "sent" ? "EMAIL_SENT" : outcome === "failed" ? "EMAIL_FAILED" : "EMAIL_SKIPPED",
    tableName: "employee_offboarding_email_deliveries",
    recordId: input.employeeId,
    recordName: `${input.employeeName} · offboarding ${recipientGroup}`,
    newValues: JSON.stringify({
      outcome,
      groups: recipientGroup.split(","),
      offboardingDate: input.offboardingDate,
      department: departmentName,
    }),
    timestamp: new Date(),
  })));
  if (auditRows.length) await db.insert(auditLogs).values(auditRows);
}

export function outboundEmailTestMessage() {
  return genericTestFailure;
}
