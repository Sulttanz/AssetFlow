import express from "express";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPersonaApiAllowed, isPersonaPageAllowed } from "@shared/personas";
import {
  registerProfileRoutes,
  type SelfProfileView,
} from "./profile-routes";
import { TABLE_PAGE_SIZE_PREFERENCE_FIELDS, type TablePageSizePreferenceField } from "@shared/schema";

const baseProfile: SelfProfileView = {
  id: "user-1",
  username: "alex",
  email: "alex@example.test",
  pendingEmail: null,
  firstName: "Alex",
  lastName: "Morgan",
  phone: null,
  jobTitle: null,
  department: "Operations",
  status: "Active",
  roleLabels: ["End User"],
  themePreference: null,
  changeReportPageSize: null,
  maintenanceSchedulePageSize: null,
  maintenanceRecordPageSize: null,
  vendorPageSize: null,
  applicationPageSize: null,
  consumablePageSize: null,
  accessGovernancePageSize: null,
  serverPageSize: null,
};

describe("self profile routes", () => {
  let server: Server | undefined;
  let originalPublicAppUrl: string | undefined;
  let failVerificationDelivery = false;

  afterEach(async () => {
    if (originalPublicAppUrl === undefined) delete process.env.PUBLIC_APP_URL;
    else process.env.PUBLIC_APP_URL = originalPublicAppUrl;
    originalPublicAppUrl = undefined;
    failVerificationDelivery = false;
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve());
      });
      server = undefined;
    }
  });

  async function startApi(options: { otherEmails?: string[] } = {}) {
    let profile = { ...baseProfile };
    let pendingTokenHash: string | null = null;
    let pendingExpiresAt: Date | null = null;
    const otherEmails = new Set((options.otherEmails ?? []).map(email => email.toLowerCase()));
    const sentVerificationUrls: string[] = [];
    const changedPasswords: string[] = [];
    let passwordCleanupFailed = false;
    const auditProfileUpdate = vi.fn();
    const auditPasswordChange = vi.fn();
    const auditThemePreference = vi.fn();
    const auditChangeReportPageSize = vi.fn();
    const app = express();
    app.use(express.json());
    const requireAuth: express.RequestHandler = (req, res, next) => {
      const userId = req.header("x-user-id");
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      (req as any).user = { id: userId };
      next();
    };
    registerProfileRoutes(app, requireAuth, {
      getProfile: async (userId) => userId === profile.id ? profile : null,
      updateProfile: async (userId, fields) => {
        if (userId !== profile.id) return null;
        profile = { ...profile, ...fields };
        return profile;
      },
      setPendingEmailVerification: async (userId, email, tokenHash, expiresAt) => {
        if (userId !== profile.id) return false;
        profile = { ...profile, pendingEmail: email };
        pendingTokenHash = tokenHash;
        pendingExpiresAt = expiresAt;
        return true;
      },
      cancelPendingEmailVerification: async (userId) => {
        if (userId !== profile.id) return false;
        profile = { ...profile, pendingEmail: null };
        pendingTokenHash = null;
        pendingExpiresAt = null;
        return true;
      },
      clearPendingEmailVerification: async (userId, tokenHash) => {
        if (userId !== profile.id || tokenHash !== pendingTokenHash) return;
        profile = { ...profile, pendingEmail: null };
        pendingTokenHash = null;
        pendingExpiresAt = null;
      },
      confirmPendingEmailVerification: async (tokenHash, now) => {
        if (tokenHash !== pendingTokenHash || !profile.pendingEmail || !pendingExpiresAt) return "invalid";
        if (pendingExpiresAt <= now) {
          profile = { ...profile, pendingEmail: null };
          pendingTokenHash = null;
          pendingExpiresAt = null;
          return "expired";
        }
        if (otherEmails.has(profile.pendingEmail.toLowerCase())) return "email_taken";
        profile = { ...profile, email: profile.pendingEmail, pendingEmail: null };
        pendingTokenHash = null;
        pendingExpiresAt = null;
        return "verified";
      },
      getProfileEmailDeliveryBaseUrl: async () => process.env.PUBLIC_APP_URL ?? null,
      sendProfileEmailVerification: async (_email, url) => {
        if (failVerificationDelivery) throw new Error("provider unavailable");
        sentVerificationUrls.push(url);
      },
      updateThemePreference: async (userId, themePreference) => {
        if (userId !== profile.id) return null;
        profile = { ...profile, themePreference };
        return profile;
      },
      updateChangeReportPageSize: async (userId, changeReportPageSize) => {
        if (userId !== profile.id) return null;
        profile = { ...profile, changeReportPageSize };
        return profile;
      },
      updateTablePageSizePreference: async (userId, field: TablePageSizePreferenceField, pageSize) => {
        if (userId !== profile.id) return null;
        profile = { ...profile, [field]: pageSize };
        return profile;
      },
      changePassword: async (userId, currentPassword, newPassword) => {
        if (userId !== profile.id) return "not_found";
        if (currentPassword !== "current-password") return "invalid_current_password";
        changedPasswords.push(newPassword);
        return passwordCleanupFailed ? "changed_session_cleanup_failed" : "changed";
      },
      auditProfileUpdate,
      auditPasswordChange,
      auditThemePreference,
      auditChangeReportPageSize,
    });
    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind to a TCP port");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const request = (path: string, init: RequestInit = {}) => fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
    return {
      request,
      auditProfileUpdate,
      auditPasswordChange,
      auditThemePreference,
      auditChangeReportPageSize,
      changedPasswords,
      sentVerificationUrls,
      setPasswordCleanupFailed: (failed: boolean) => { passwordCleanupFailed = failed; },
      expirePendingToken: () => {
        if (pendingExpiresAt) pendingExpiresAt = new Date(0);
      },
      setVerificationDeliveryFailure: (failed: boolean) => { failVerificationDelivery = failed; },
      getPendingTokenHash: () => pendingTokenHash,
    };
  }

  it("requires authentication and serves only the current account profile", async () => {
    const { request } = await startApi();
    expect((await request("/api/profile")).status).toBe(401);

    const own = await request("/api/profile", { headers: { "x-user-id": "user-1" } });
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ id: "user-1", username: "alex", roleLabels: ["End User"] });
    const other = await request("/api/profile", { headers: { "x-user-id": "user-2" } });
    expect(other.status).toBe(404);
  });

  it("validates editable fields, rejects role changes, and writes only self profile data", async () => {
    const { request, auditProfileUpdate } = await startApi();
    const response = await request("/api/profile", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({
        firstName: "  Alex  ",
        lastName: "Morgan",
        phone: " 555-0190 ",
        jobTitle: "Service Owner",
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      firstName: "Alex",
      email: "alex@example.test",
      phone: "555-0190",
      jobTitle: "Service Owner",
      roleLabels: ["End User"],
    });
    expect(auditProfileUpdate).toHaveBeenCalledTimes(1);

    const forbiddenField = await request("/api/profile", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({
        firstName: "Alex",
        lastName: "Morgan",
        roleLabels: ["System Administrator"],
      }),
    });
    expect(forbiddenField.status).toBe(400);

    const emailCannotBeChangedWithoutVerification = await request("/api/profile", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({
        firstName: "Alex",
        lastName: "Morgan",
        email: "new@example.test",
      }),
    });
    expect(emailCannotBeChangedWithoutVerification.status).toBe(400);
    expect(auditProfileUpdate).toHaveBeenCalledTimes(1);
  });

  it("keeps the active address until a one-time email verification succeeds", async () => {
    originalPublicAppUrl = process.env.PUBLIC_APP_URL;
    process.env.PUBLIC_APP_URL = "https://workspace.example.test";
    const { request, sentVerificationUrls } = await startApi();
    const requested = await request("/api/profile/email-verification", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ email: "  NEW@EXAMPLE.TEST " }),
    });
    expect(requested.status).toBe(200);
    expect(await requested.json()).toEqual({ pendingEmail: "new@example.test", status: "sent" });
    expect(sentVerificationUrls).toHaveLength(1);
    expect(new URL(sentVerificationUrls[0]).origin).toBe("https://workspace.example.test");

    const resent = await request("/api/profile/email-verification", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ email: "new@example.test" }),
    });
    expect(resent.status).toBe(200);
    expect(sentVerificationUrls).toHaveLength(2);

    const stillActive = await request("/api/profile", { headers: { "x-user-id": "user-1" } });
    expect(await stillActive.json()).toMatchObject({
      email: "alex@example.test",
      pendingEmail: "new@example.test",
      username: "alex",
    });
    const oldToken = new URL(sentVerificationUrls[0]).searchParams.get("emailVerificationToken");
    const token = new URL(sentVerificationUrls[1]).searchParams.get("emailVerificationToken");
    expect(token).toBeTruthy();
    expect(token).not.toBe(oldToken);

    const confirmed = await request("/api/profile/email-verification/confirm", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual({ success: true, status: "verified" });

    const replayed = await request("/api/profile/email-verification/confirm", {
      method: "POST",
      body: JSON.stringify({ token: oldToken }),
    });
    expect(replayed.status).toBe(400);
  });

  it("cancels a pending change and invalidates its verification token", async () => {
    originalPublicAppUrl = process.env.PUBLIC_APP_URL;
    process.env.PUBLIC_APP_URL = "https://workspace.example.test";
    const { request, sentVerificationUrls } = await startApi();
    await request("/api/profile/email-verification", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ email: "new@example.test" }),
    });
    const token = new URL(sentVerificationUrls[0]).searchParams.get("emailVerificationToken");
    const cancelled = await request("/api/profile/email-verification/cancel", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({}),
    });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual({ pendingEmail: null, status: "cancelled" });
    const replayed = await request("/api/profile/email-verification/confirm", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    expect(replayed.status).toBe(400);
    expect(await (await request("/api/profile", { headers: { "x-user-id": "user-1" } })).json())
      .toMatchObject({ email: "alex@example.test", pendingEmail: null });
  });

  it("does not create a pending address when email delivery is not configured", async () => {
    originalPublicAppUrl = process.env.PUBLIC_APP_URL;
    delete process.env.PUBLIC_APP_URL;
    const { request } = await startApi();
    const response = await request("/api/profile/email-verification", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ email: "new@example.test" }),
    });
    expect(response.status).toBe(503);
    expect((await response.json()).message).toMatch(/delivery is not configured/i);
    expect(await (await request("/api/profile", { headers: { "x-user-id": "user-1" } })).json())
      .toMatchObject({ email: "alex@example.test", pendingEmail: null });
  });

  it("keeps the active email and clears the unsent pending token when delivery fails", async () => {
    originalPublicAppUrl = process.env.PUBLIC_APP_URL;
    process.env.PUBLIC_APP_URL = "https://workspace.example.test";
    const api = await startApi();
    api.setVerificationDeliveryFailure(true);
    const response = await api.request("/api/profile/email-verification", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ email: "new@example.test" }),
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "email_delivery_failed" });
    expect(await (await api.request("/api/profile", { headers: { "x-user-id": "user-1" } })).json())
      .toMatchObject({ email: "alex@example.test", pendingEmail: null });
    expect(api.getPendingTokenHash()).toBeNull();
  });

  it("rejects expired verification links and attempts to claim another account's email", async () => {
    originalPublicAppUrl = process.env.PUBLIC_APP_URL;
    process.env.PUBLIC_APP_URL = "https://workspace.example.test";
    const expiredApi = await startApi();
    const expiredRequest = await expiredApi.request("/api/profile/email-verification", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ email: "expired@example.test" }),
    });
    expect(expiredRequest.status).toBe(200);
    expiredApi.expirePendingToken();
    const expiredToken = new URL(expiredApi.sentVerificationUrls[0]).searchParams.get("emailVerificationToken");
    const expired = await expiredApi.request("/api/profile/email-verification/confirm", {
      method: "POST",
      body: JSON.stringify({ token: expiredToken }),
    });
    expect(expired.status).toBe(410);
    expect(await (await expiredApi.request("/api/profile", { headers: { "x-user-id": "user-1" } })).json())
      .toMatchObject({ email: "alex@example.test", pendingEmail: null });

    await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
    server = undefined;

    const conflictApi = await startApi({ otherEmails: ["owned@example.test"] });
    const conflictRequest = await conflictApi.request("/api/profile/email-verification", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ email: "owned@example.test" }),
    });
    expect(conflictRequest.status).toBe(200);
    const conflictToken = new URL(conflictApi.sentVerificationUrls[0]).searchParams.get("emailVerificationToken");
    const conflict = await conflictApi.request("/api/profile/email-verification/confirm", {
      method: "POST",
      body: JSON.stringify({ token: conflictToken }),
    });
    expect(conflict.status).toBe(409);
    expect(await (await conflictApi.request("/api/profile", { headers: { "x-user-id": "user-1" } })).json())
      .toMatchObject({ email: "alex@example.test", pendingEmail: "owned@example.test" });
  });

  it("requires the current password and enforces the strong password policy", async () => {
    const { request, changedPasswords, auditPasswordChange } = await startApi();
    const invalidCurrent = await request("/api/profile/password", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ currentPassword: "wrong", newPassword: "New-strong-password-123" }),
    });
    expect(invalidCurrent.status).toBe(400);

    const weak = await request("/api/profile/password", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ currentPassword: "current-password", newPassword: "short" }),
    });
    expect(weak.status).toBe(400);
    expect(changedPasswords).toHaveLength(0);

    const changed = await request("/api/profile/password", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ currentPassword: "current-password", newPassword: "New-strong-password-123" }),
    });
    expect(changed.status).toBe(200);
    expect(changedPasswords).toEqual(["New-strong-password-123"]);
    expect(auditPasswordChange).toHaveBeenCalledTimes(1);
  });

  it("reports a completed password change when old-session cleanup fails", async () => {
    const { request, setPasswordCleanupFailed, auditPasswordChange, changedPasswords } = await startApi();
    setPasswordCleanupFailed(true);

    const response = await request("/api/profile/password", {
      method: "POST",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({
        currentPassword: "current-password",
        newPassword: "New-strong-password-123",
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      sessionCleanupFailed: true,
      message: "Your password was changed. Older sessions are blocked, but their saved records could not be removed.",
    });
    expect(changedPasswords).toEqual(["New-strong-password-123"]);
    expect(auditPasswordChange).toHaveBeenCalledTimes(1);
  });

  it("stores only a valid per-user theme preference and audits the change", async () => {
    const { request, auditThemePreference, auditChangeReportPageSize } = await startApi();
    expect((await request("/api/profile/preferences")).status).toBe(401);
    const response = await request("/api/profile/preferences", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ themePreference: "hybrid-navy" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ themePreference: "hybrid-navy", changeReportPageSize: null });
    expect(auditThemePreference).toHaveBeenCalledWith(expect.anything(), null, "hybrid-navy");

    const invalid = await request("/api/profile/preferences", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ themePreference: "os-default" }),
    });
    expect(invalid.status).toBe(400);

    const savedPageSize = await request("/api/profile/preferences", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ changeReportPageSize: 25 }),
    });
    expect(savedPageSize.status).toBe(200);
    expect(await savedPageSize.json()).toEqual({
      themePreference: "hybrid-navy",
      changeReportPageSize: 25,
      maintenanceSchedulePageSize: null,
      maintenanceRecordPageSize: null,
      vendorPageSize: null,
      applicationPageSize: null,
      consumablePageSize: null,
      accessGovernancePageSize: null,
      serverPageSize: null,
    });
    expect(auditChangeReportPageSize).toHaveBeenCalledWith(expect.anything(), null, 25);
    expect(await (await request("/api/profile/preferences", {
      headers: { "x-user-id": "user-1" },
    })).json()).toEqual({
      themePreference: "hybrid-navy",
      changeReportPageSize: 25,
      maintenanceSchedulePageSize: null,
      maintenanceRecordPageSize: null,
      vendorPageSize: null,
      applicationPageSize: null,
      consumablePageSize: null,
      accessGovernancePageSize: null,
      serverPageSize: null,
    });

    for (const unsupported of [10, 75, 101, "25"]) {
      const invalidPageSize = await request("/api/profile/preferences", {
        method: "PATCH",
        headers: { "x-user-id": "user-1" },
        body: JSON.stringify({ changeReportPageSize: unsupported }),
      });
      expect(invalidPageSize.status).toBe(400);
    }
    const conflictingPreferences = await request("/api/profile/preferences", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ themePreference: "daylight", changeReportPageSize: 100 }),
    });
    expect(conflictingPreferences.status).toBe(400);
  });

  it("stores supported table page sizes per profile field and rejects unsupported values", async () => {
    const { request } = await startApi();
    for (const field of TABLE_PAGE_SIZE_PREFERENCE_FIELDS) {
      const response = await request("/api/profile/preferences", {
        method: "PATCH",
        headers: { "x-user-id": "user-1" },
        body: JSON.stringify({ tablePageSize: { key: field, value: 50 } }),
      });
      expect(response.status).toBe(200);
      expect((await response.json())[field]).toBe(50);
    }

    const savedPreferences = await (await request("/api/profile/preferences", {
      headers: { "x-user-id": "user-1" },
    })).json();
    expect(savedPreferences).toMatchObject({
      maintenanceSchedulePageSize: 50,
      maintenanceRecordPageSize: 50,
      vendorPageSize: 50,
      applicationPageSize: 50,
      consumablePageSize: 50,
      accessGovernancePageSize: 50,
      serverPageSize: 50,
    });

    for (const value of [10, 25, 75, "50"]) {
      const invalid = await request("/api/profile/preferences", {
        method: "PATCH",
        headers: { "x-user-id": "user-1" },
        body: JSON.stringify({ tablePageSize: { key: "vendorPageSize", value } }),
      });
      expect(invalid.status).toBe(400);
    }
    const invalidKey = await request("/api/profile/preferences", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({ tablePageSize: { key: "unknownPageSize", value: 50 } }),
    });
    expect(invalidKey.status).toBe(400);
    const multipleFields = await request("/api/profile/preferences", {
      method: "PATCH",
      headers: { "x-user-id": "user-1" },
      body: JSON.stringify({
        changeReportPageSize: 50,
        tablePageSize: { key: "vendorPageSize", value: 50 },
      }),
    });
    expect(multipleFields.status).toBe(400);
  });

  it("allows authenticated personas to use only the signed-in profile endpoints", () => {
    for (const role of ["end_user", "it_agent", "it_manager", "cab_member", "auditor"]) {
      expect(isPersonaPageAllowed([role], [], "/profile")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/profile", "GET")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/profile", "PATCH")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/profile/email-verification", "POST")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/profile/email-verification/confirm", "POST")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/profile/password", "POST")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/profile/preferences", "PATCH")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/users", "POST")).toBe(false);
    }
  });
});
