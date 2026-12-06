// @vitest-environment node
import express from "express";
import type { Server } from "node:http";
import session from "express-session";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const authTestState = vi.hoisted(() => ({
  users: new Map<string, any>(),
  sessions: new Map<string, any>(),
  sessionDeleteError: null as Error | null,
  userUpdateError: null as Error | null,
  sessionSaveError: null as Error | null,
  notificationInsertError: null as Error | null,
  auditLogInsertError: null as Error | null,
  adminRecipients: ["admin"] as string[],
  notifications: [] as Array<Record<string, unknown>>,
  moduleSettings: new Map<string, boolean>(),
  notificationSelectCalls: 0,
  accountSecuritySelectIndex: 0,
  auditLogs: [] as Array<Record<string, unknown>>,
  lookupGate: null as null | { username: string; entered: () => void; wait: Promise<void> },
  sessionSaveGate: null as null | { entered: () => void; wait: Promise<void>; saved: () => void },
  lockAcquireError: null as Error | null,
  lockReleaseError: null as Error | null,
  lockWaitEntered: null as null | (() => void),
  clients: [] as Array<{ query: any; release: any }>,
  advisoryLocks: new Map<string, { locked: boolean; waiters: Array<() => void> }>(),
  query: vi.fn(async (sql: string, values: unknown[] = []) => {
    if (!sql.includes('DELETE FROM "sessions"')) throw new Error("Unexpected database query");
    if (authTestState.sessionDeleteError) throw authTestState.sessionDeleteError;
    const userId = values[0];
    const excludedSessionId = values[1];
    let rowCount = 0;
    for (const [id, savedSession] of authTestState.sessions) {
      if (savedSession.passport?.user === userId && (!excludedSessionId || id !== excludedSessionId)) {
        authTestState.sessions.delete(id);
        rowCount++;
      }
    }
    return { rows: [], rowCount };
  }),
  acquireAdvisoryLock: async (key: string) => {
    let lock = authTestState.advisoryLocks.get(key);
    if (!lock) {
      lock = { locked: false, waiters: [] };
      authTestState.advisoryLocks.set(key, lock);
    }
    if (lock.locked) {
      await new Promise<void>(resolve => {
        lock!.waiters.push(resolve);
        authTestState.lockWaitEntered?.();
      });
    }
    lock.locked = true;
  },
  releaseAdvisoryLock: (key: string) => {
    const lock = authTestState.advisoryLocks.get(key);
    if (!lock) throw new Error(`No advisory lock held for ${key}`);
    const next = lock.waiters.shift();
    if (next) next();
    else {
      lock.locked = false;
      authTestState.advisoryLocks.delete(key);
    }
  },
}));

vi.mock("./storage", () => ({
  storage: {
    getUser: vi.fn(async (id: string) => authTestState.users.get(id)),
    getModuleSetting: vi.fn(async (moduleKey: string) => {
      const enabled = authTestState.moduleSettings.get(moduleKey);
      return enabled === undefined ? undefined : { moduleKey, enabled };
    }),
    getUserByUsername: vi.fn(async (username: string) => {
      const user = Array.from(authTestState.users.values()).find(user => user.username === username);
      const gate = authTestState.lookupGate;
      if (gate?.username === username) {
        gate.entered();
        await gate.wait;
      }
      return user;
    }),
    getUserRoles: vi.fn(async () => []),
    getUserPermissions: vi.fn(async (userId: string) => userId === "admin"
      ? ["system_admin", "user_update", "user_view"]
      : ["user_update", "user_view"]),
    getAssets: vi.fn(async () => []),
    getMaintenanceSchedules: vi.fn(async () => []),
    getBudgets: vi.fn(async () => []),
    getTickets: vi.fn(async () => []),
    getPendingCabAlertChanges: vi.fn(async () => []),
    getDisabledCabAlertChanges: vi.fn(async () => []),
    getChange: vi.fn(),
    getChangeApprovals: vi.fn(),
    updateChangeApproval: vi.fn(),
    getPermissions: vi.fn(async () => []),
    getRolesWithDetails: vi.fn(async () => []),
    createAuditLog: vi.fn(async (log: Record<string, unknown>) => {
      if (authTestState.auditLogInsertError) throw authTestState.auditLogInsertError;
      authTestState.auditLogs.push(log);
      return log;
    }),
    updateUser: vi.fn(async (id: string, update: Record<string, unknown>) => {
      if (authTestState.userUpdateError) throw authTestState.userUpdateError;
      const user = authTestState.users.get(id);
      if (!user) return undefined;
      const updatedUser = { ...user, ...update };
      authTestState.users.set(id, updatedUser);
      return updatedUser;
    }),
  },
}));

vi.mock("./db", () => ({
  db: {
    select: vi.fn(() => {
      const selectIndex = authTestState.notificationSelectCalls++;
      const query: any = {};
      query.from = vi.fn(() => query);
      query.where = vi.fn(() => query);
      query.orderBy = vi.fn(() => query);
      query.limit = vi.fn(async () => selectIndex === authTestState.accountSecuritySelectIndex
        ? authTestState.notifications.filter(notification =>
          notification.userId === "admin" &&
          notification.type === "account_security" &&
          notification.isRead !== true)
        : []);
      return query;
    }),
    selectDistinct: vi.fn(() => {
      const query: any = {
        innerJoin: vi.fn(),
        where: vi.fn(async () => authTestState.adminRecipients.map(userId => ({ userId }))),
      };
      query.innerJoin.mockReturnValue(query);
      return { from: vi.fn(() => query) };
    }),
    insert: vi.fn(() => ({
      values: vi.fn((rows: Array<Record<string, unknown>>) => ({
        onConflictDoNothing: vi.fn(async () => {
          if (authTestState.notificationInsertError) throw authTestState.notificationInsertError;
          authTestState.notifications.push(...rows);
        }),
      })),
    })),
  },
  pool: {
    query: authTestState.query,
    connect: vi.fn(async () => {
      const heldLocks = new Set<string>();
      const client = {
        query: vi.fn(async (sql: string, values: unknown[] = []) => {
          const key = String(values[0]);
          if (sql.includes("pg_advisory_lock(")) {
            if (authTestState.lockAcquireError) throw authTestState.lockAcquireError;
            await authTestState.acquireAdvisoryLock(key);
            heldLocks.add(key);
            return { rows: [{ pg_advisory_lock: true }] };
          }
          if (sql.includes("pg_advisory_unlock(")) {
            if (!heldLocks.has(key)) throw new Error(`Connection does not hold lock ${key}`);
            if (authTestState.lockReleaseError) throw authTestState.lockReleaseError;
            heldLocks.delete(key);
            authTestState.releaseAdvisoryLock(key);
            return { rows: [{ pg_advisory_unlock: true }] };
          }
          throw new Error(`Unexpected client query: ${sql}`);
        }),
        release: vi.fn((error?: Error) => {
          if (!error) return;
          for (const key of heldLocks) authTestState.releaseAdvisoryLock(key);
          heldLocks.clear();
        }),
      };
      authTestState.clients.push(client);
      return client;
    }),
  },
}));

vi.mock("connect-pg-simple", () => ({
  default: (expressSession: typeof session) =>
    class TestSessionStore extends expressSession.Store {
      get(id: string, callback: (error: Error | null, savedSession?: any) => void) {
        callback(null, authTestState.sessions.get(id));
      }

      set(id: string, savedSession: any, callback?: (error?: Error | null) => void) {
        if (authTestState.sessionSaveError) {
          callback?.(authTestState.sessionSaveError);
          return;
        }
        const gate = authTestState.sessionSaveGate;
        if (gate) {
          gate.entered();
          void gate.wait.then(() => {
            authTestState.sessions.set(id, savedSession);
            gate.saved();
            callback?.(null);
          });
          return;
        }
        authTestState.sessions.set(id, savedSession);
        callback?.(null);
      }

      touch(id: string, savedSession: any, callback?: (error?: Error | null) => void) {
        // Match connect-pg-simple: touching a deleted row must not recreate it.
        if (authTestState.sessions.has(id)) authTestState.sessions.set(id, savedSession);
        callback?.(null);
      }

      destroy(id: string, callback?: (error?: Error | null) => void) {
        authTestState.sessions.delete(id);
        callback?.(null);
      }
    },
}));

import { comparePasswords, hashPassword, withUserSessionLock } from "./auth";
import { registerRoutes } from "./routes";
import { storage } from "./storage";

describe("user deactivation session revocation", () => {
  let server: Server;
  let baseUrl: string;
  let passwordHash: string;
  let loginAddressCounter = 1;

  beforeAll(async () => {
    process.env.SESSION_SECRET ||= "deactivation-test-session-secret";
    passwordHash = await hashPassword("correct horse battery staple");

    const app = express();
    app.use(express.json());
    server = await registerRoutes(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(() => {
    authTestState.sessions.clear();
    authTestState.users.clear();
    authTestState.sessionDeleteError = null;
    authTestState.userUpdateError = null;
    authTestState.sessionSaveError = null;
    authTestState.notificationInsertError = null;
    authTestState.auditLogInsertError = null;
    authTestState.adminRecipients = ["admin"];
    authTestState.notifications.length = 0;
    authTestState.moduleSettings.clear();
    authTestState.notificationSelectCalls = 0;
    authTestState.accountSecuritySelectIndex = 0;
    authTestState.auditLogs.length = 0;
    authTestState.advisoryLocks.clear();
    authTestState.lockAcquireError = null;
    authTestState.lockReleaseError = null;
    authTestState.lookupGate = null;
    authTestState.sessionSaveGate = null;
    authTestState.lockWaitEntered = null;
    authTestState.clients.length = 0;
    authTestState.query.mockClear();
    for (const [id, username] of [["admin", "admin"], ["target", "target"], ["other", "other"]]) {
      authTestState.users.set(id, {
        id,
        username,
        email: `${username}@example.test`,
        password: passwordHash,
        firstName: username,
        lastName: "Test",
        isActive: true,
      });
    }
  });

  afterAll(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve()),
      );
    }
  });

  async function signIn(username: string, password = "correct horse battery staple"): Promise<string> {
    const response = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `198.51.100.${loginAddressCounter++}`,
      },
      body: JSON.stringify({ username, password }),
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeTruthy();
    return cookie!;
  }

  function addSecondSession(cookie: string): string {
    const signedCookie = decodeURIComponent(cookie.slice("connect.sid=".length));
    const currentSessionId = signedCookie.slice(2, signedCookie.lastIndexOf("."));
    const currentSession = authTestState.sessions.get(currentSessionId);
    if (!currentSession) throw new Error("Expected the signed-in session to be stored");
    const secondSessionId = `additional-${currentSessionId}`;
    authTestState.sessions.set(secondSessionId, structuredClone(currentSession));
    const signature = createHmac("sha256", process.env.SESSION_SECRET!)
      .update(secondSessionId)
      .digest("base64")
      .replace(/=+$/, "");
    return `connect.sid=${encodeURIComponent(`s:${secondSessionId}.${signature}`)}`;
  }

  async function setAccountActive(cookie: string, isActive: boolean) {
    return fetch(`${baseUrl}/api/users/target`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ isActive }),
    });
  }

  it("revokes every old session permanently across deactivation and reactivation", async () => {
    const firstOldSession = await signIn("target");
    const secondOldSession = await signIn("target");
    const otherEmployeeSession = await signIn("other");
    const adminSession = await signIn("admin");

    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: firstOldSession } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: secondOldSession } })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: otherEmployeeSession } })).status).toBe(200);

    const deactivation = await setAccountActive(adminSession, false);
    expect(deactivation.status).toBe(200);
    expect(authTestState.query).toHaveBeenCalledWith(
      `DELETE FROM "sessions" WHERE sess::jsonb->'passport'->>'user' = $1`,
      ["target"],
    );
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(false);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: firstOldSession } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: secondOldSession } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: otherEmployeeSession } })).status).toBe(200);

    const reactivation = await setAccountActive(adminSession, true);
    expect(reactivation.status).toBe(200);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: firstOldSession } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: secondOldSession } })).status).toBe(401);

    const freshSession = await signIn("target");
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: freshSession } })).status).toBe(200);
  });

  it("ends only the other sessions for the signed-in user after a password change", async () => {
    const currentSession = await signIn("target");
    const otherTargetSession = addSecondSession(currentSession);
    const otherUserSession = await signIn("other");
    for (const cookie of [currentSession, otherTargetSession, otherUserSession]) {
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie } })).status).toBe(200);
    }

    const changed = await fetch(`${baseUrl}/api/profile/password`, {
      method: "POST",
      headers: { cookie: currentSession, "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "correct horse battery staple",
        newPassword: "New-correct-horse-battery-123!",
      }),
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ success: true });

    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: currentSession } })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: otherTargetSession } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: otherUserSession } })).status).toBe(200);

    const targetSessions = Array.from(authTestState.sessions.entries())
      .filter(([, saved]) => saved.passport?.user === "target");
    expect(targetSessions).toHaveLength(1);
    expect(targetSessions[0][1].loginStamp).toBeTruthy();
    const currentSessionId = decodeURIComponent(currentSession.slice("connect.sid=".length))
      .slice(2)
      .split(".")[0];
    expect(targetSessions[0][0]).toBe(currentSessionId);
    expect(authTestState.query).toHaveBeenCalledWith(
      expect.stringContaining('AND sid <> $2'),
      ["target", currentSessionId],
    );
    const passwordChangeClient = authTestState.clients
      .filter(client => client.query.mock.calls.some(([sql, values]) =>
        sql.includes("pg_advisory_lock(") && values[0] === "user-session:target"))
      .at(-1)!;
    expect(passwordChangeClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_lock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(passwordChangeClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(passwordChangeClient.release).toHaveBeenCalledTimes(1);
  });

  it("keeps the current password-change session usable if old-session cleanup fails", async () => {
    const currentSession = await signIn("target");
    const oldSession = addSecondSession(currentSession);
    const unrelatedSession = await signIn("other");
    const newPassword = "New-correct-horse-battery-123!";
    authTestState.sessionDeleteError = new Error("Session store unavailable: private-session-content");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const changed = await fetch(`${baseUrl}/api/profile/password`, {
        method: "POST",
        headers: { cookie: currentSession, "content-type": "application/json" },
        body: JSON.stringify({
          currentPassword: "correct horse battery staple",
          newPassword,
        }),
      });

      expect(changed.status).toBe(200);
      expect(await changed.json()).toMatchObject({
        success: true,
        sessionCleanupFailed: true,
        message: expect.stringMatching(/password was changed.*older sessions are blocked/i),
      });
      expect(await comparePasswords(newPassword, authTestState.users.get("target")!.password)).toBe(true);
      expect(Array.from(authTestState.sessions.values())
        .filter(saved => saved.passport?.user === "target")).toHaveLength(2);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: currentSession } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: oldSession } })).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: unrelatedSession } })).status).toBe(200);
      expect(errorLog).toHaveBeenCalledWith("Password changed but old session cleanup failed", {
        operation: "self_service_password_change",
        userId: "target",
        errorType: "Error",
      });
    } finally {
      errorLog.mockRestore();
    }
  });

  it("revokes the reset user's sessions while keeping the administrator and unrelated users signed in", async () => {
    const targetSession = await signIn("target");
    const secondTargetSession = addSecondSession(targetSession);
    const unrelatedSession = await signIn("other");
    const administratorSession = await signIn("admin");
    const newPassword = "Admin-reset-password-2026!";

    const reset = await fetch(`${baseUrl}/api/users/target`, {
      method: "PUT",
      headers: { cookie: administratorSession, "content-type": "application/json" },
      body: JSON.stringify({ password: newPassword }),
    });
    expect(reset.status).toBe(200);

    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: targetSession } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: secondTargetSession } })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: administratorSession } })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: unrelatedSession } })).status).toBe(200);
    expect(Array.from(authTestState.sessions.values())
      .filter(saved => saved.passport?.user === "target")).toHaveLength(0);
    expect(authTestState.query).toHaveBeenCalledWith(
      `DELETE FROM "sessions" WHERE sess::jsonb->'passport'->>'user' = $1`,
      ["target"],
    );

    const oldPasswordLogin = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "target", password: "correct horse battery staple" }),
    });
    expect(oldPasswordLogin.status).toBe(401);
    expect(await signIn("target", newPassword)).toBeTruthy();
  });

  it("reports a completed administrator reset when saved session cleanup fails", async () => {
    const targetSession = await signIn("target");
    const secondTargetSession = addSecondSession(targetSession);
    const unrelatedSession = await signIn("other");
    const administratorSession = await signIn("admin");
    const newPassword = "Admin-reset-password-2026!";
    authTestState.sessionDeleteError = new Error("Session store unavailable: private-session-content");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const reset = await fetch(`${baseUrl}/api/users/target`, {
        method: "PUT",
        headers: { cookie: administratorSession, "content-type": "application/json" },
        body: JSON.stringify({ password: newPassword }),
      });

      expect(reset.status).toBe(200);
      expect(await reset.json()).toMatchObject({
        sessionCleanupFailed: true,
        message: expect.stringMatching(/password changed.*older sessions are blocked/i),
      });
      expect(await comparePasswords(newPassword, authTestState.users.get("target")!.password)).toBe(true);
      expect(Array.from(authTestState.sessions.values())
        .filter(saved => saved.passport?.user === "target")).toHaveLength(2);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: targetSession } })).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: secondTargetSession } })).status).toBe(401);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: administratorSession } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: unrelatedSession } })).status).toBe(200);
      expect(errorLog).toHaveBeenCalledWith("Password changed but old session cleanup failed", {
        operation: "administrator_password_reset",
        actorUserId: "admin",
        targetUserId: "target",
        errorType: "Error",
      });
    } finally {
      errorLog.mockRestore();
    }
  });

  it("rejects a login verified with the old password before the password change", async () => {
    const currentSession = await signIn("target");
    let lookupStarted!: () => void;
    const lookupReached = new Promise<void>(resolve => { lookupStarted = resolve; });
    let resumeLookup!: () => void;
    const lookupGate = new Promise<void>(resolve => { resumeLookup = resolve; });
    authTestState.lookupGate = {
      username: "target",
      entered: lookupStarted,
      wait: lookupGate,
    };

    const pendingLogin = fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "target", password: "correct horse battery staple" }),
    });
    await lookupReached;

    const changed = await fetch(`${baseUrl}/api/profile/password`, {
      method: "POST",
      headers: { cookie: currentSession, "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "correct horse battery staple",
        newPassword: "New-correct-horse-battery-123!",
      }),
    });
    expect(changed.status).toBe(200);

    authTestState.lookupGate = null;
    resumeLookup();
    expect((await pendingLogin).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: currentSession } })).status).toBe(200);
    expect(Array.from(authTestState.sessions.values())
      .filter(saved => saved.passport?.user === "target")).toHaveLength(1);
  });

  it("keeps unrelated employees signed in when stored target sessions cannot be revoked", async () => {
    const targetSession = await signIn("target");
    const otherEmployeeSession = await signIn("other");
    const adminSession = await signIn("admin");
    authTestState.sessionDeleteError = new Error("Session store unavailable: private-session-content");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: otherEmployeeSession } })).status).toBe(200);
      const deactivation = await setAccountActive(adminSession, false);

      expect(deactivation.status).toBe(500);
      expect(await deactivation.json()).toEqual({
        message: "Failed to update user", code: "INTERNAL_SERVER_ERROR", requestId: expect.any(String),
      });
      expect(authTestState.query).toHaveBeenCalledWith(
        `DELETE FROM "sessions" WHERE sess::jsonb->'passport'->>'user' = $1`,
        ["target"],
      );
      expect(authTestState.users.get("target")?.isActive).toBe(true);
      expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(true);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: targetSession } })).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: otherEmployeeSession } })).status).toBe(200);
      expect(errorLog).toHaveBeenCalledWith("Account deactivation session revocation failed", {
        operation: "deactivate_account",
        actorUserId: "admin",
        targetUserId: "target",
        errorType: "Error",
      });
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain("private-session-content");
      expect(authTestState.notifications).toHaveLength(1);
      expect(authTestState.notifications[0]).toMatchObject({
        userId: "admin",
        type: "account_security",
        severity: "high",
        title: "Account deactivation blocked",
        message: expect.stringContaining("target by admin"),
        link: "/users",
        relatedType: "user_account",
        relatedId: "target",
      });
      expect(JSON.stringify(authTestState.notifications)).not.toContain("private-session-content");
      expect(authTestState.auditLogs).toHaveLength(1);
      expect(authTestState.auditLogs[0]).toMatchObject({
        userId: "admin",
        action: "UPDATE",
        tableName: "users",
        recordId: "target",
        recordName: "target",
        oldValues: null,
        newValues: JSON.stringify({
          operation: "deactivate_account",
          outcome: "blocked",
          reason: "session_revocation_failed",
        }),
      });
      expect(JSON.stringify(authTestState.auditLogs)).not.toContain("private-session-content");
    } finally {
      errorLog.mockRestore();
    }
  });

  it("keeps a pending CAB review usable through the original session after revocation blocks deactivation", async () => {
    const targetSession = await signIn("target");
    const adminSession = await signIn("admin");
    const approval = {
      id: "pending-review", changeId: "pending-change", approverId: "target",
      originalApproverId: "target", approverLabel: "Target Approver",
      decision: "pending", comments: null, decidedAt: null, removedAt: null,
      reviewVersion: 1, decisionHistory: [],
    };
    const before = structuredClone(approval);
    const permissions = vi.spyOn(storage, "getUserPermissions").mockImplementation(async id =>
      id === "admin" ? ["system_admin", "user_update", "user_view"] : ["change_approve"],
    );
    const getChange = vi.spyOn(storage, "getChange").mockResolvedValue({
      id: "pending-change", status: "submitted", cabReviewVersion: 1,
    } as any);
    const getApprovals = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async () => [approval] as any);
    const recordVote = vi.spyOn(storage, "updateChangeApproval").mockImplementation(async (_changeId, _id, decision, comments) => {
      Object.assign(approval, { decision, comments, decidedAt: new Date() });
      return approval as any;
    });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    authTestState.sessionDeleteError = new Error("Session revocation unavailable");
    try {
      expect((await setAccountActive(adminSession, false)).status).toBe(500);
      expect(authTestState.users.get("target").isActive).toBe(true);
      expect(approval).toEqual(before);
      expect(recordVote).not.toHaveBeenCalled();
      expect(authTestState.auditLogs.filter(log => log.tableName === "change_approvals")).toEqual([]);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: targetSession } })).status).toBe(200);

      const voted = await fetch(`${baseUrl}/api/changes/pending-change/approvals/pending-review`, {
        method: "PUT",
        headers: { cookie: targetSession, "content-type": "application/json" },
        body: JSON.stringify({ decision: "approved", comments: "Reviewed after blocked deactivation" }),
      });
      expect(voted.status).toBe(200);
      expect(await voted.json()).toMatchObject({
        id: approval.id, approverId: "target", decision: "approved",
        comments: "Reviewed after blocked deactivation",
      });
      expect(recordVote).toHaveBeenCalledWith(
        "pending-change", "pending-review", "approved", "Reviewed after blocked deactivation", 1,
      );
      expect(authTestState.auditLogs.filter(log => log.tableName === "change_approvals")).toHaveLength(1);
    } finally {
      permissions.mockRestore();
      getChange.mockRestore();
      getApprovals.mockRestore();
      recordVote.mockRestore();
      errorLog.mockRestore();
    }
  });

  it.each(["asset_management", "itsm"] as const)(
    "returns account-security alerts to the active system administrator when %s is disabled",
    async disabledModule => {
      await signIn("target");
      const adminSession = await signIn("admin");
      authTestState.sessionDeleteError = new Error("Session store unavailable");
      authTestState.moduleSettings.set("asset_management", disabledModule !== "asset_management");
      authTestState.moduleSettings.set("itsm", disabledModule !== "itsm");
      authTestState.moduleSettings.set("project_management", false);
      // The one enabled optional module may issue its own notification query
      // before the always-available account-security query.
      authTestState.accountSecuritySelectIndex = 1;
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

      try {
        const deactivation = await setAccountActive(adminSession, false);
        expect(deactivation.status).toBe(500);
        expect(authTestState.users.get("admin")?.isActive).toBe(true);
        expect(authTestState.notifications).toContainEqual(expect.objectContaining({
          userId: "admin",
          type: "account_security",
          title: "Account deactivation blocked",
        }));

        const alertsResponse = await fetch(`${baseUrl}/api/alerts`, {
          headers: { cookie: adminSession },
        });
        expect(alertsResponse.status).toBe(200);
        const alerts = await alertsResponse.json();
        expect(alerts).toContainEqual(expect.objectContaining({
          type: "account_security",
          severity: "high",
          title: "Account deactivation blocked",
          link: "/users",
        }));
      } finally {
        errorLog.mockRestore();
      }
    },
  );

  it("keeps deactivation blocked and the response generic when failure auditing cannot be saved", async () => {
    const targetSession = await signIn("target");
    const adminSession = await signIn("admin");
    authTestState.sessionDeleteError = new Error("Session store unavailable: private-session-content");
    authTestState.auditLogInsertError = new Error("Audit store unavailable: private-audit-content");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const deactivation = await setAccountActive(adminSession, false);

      expect(deactivation.status).toBe(500);
      expect(await deactivation.json()).toEqual({
        message: "Failed to update user", code: "INTERNAL_SERVER_ERROR", requestId: expect.any(String),
      });
      expect(authTestState.users.get("target")?.isActive).toBe(true);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: targetSession } })).status).toBe(200);
      expect(authTestState.auditLogs).toHaveLength(0);
      expect(authTestState.notifications).toHaveLength(1);
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain("private-audit-content");
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain("private-session-content");
    } finally {
      errorLog.mockRestore();
    }
  });

  it("keeps the generic fail-closed response when the admin notification cannot be saved", async () => {
    const targetSession = await signIn("target");
    const adminSession = await signIn("admin");
    authTestState.sessionDeleteError = new Error("Session store unavailable: private-session-content");
    authTestState.notificationInsertError = new Error("Notification store unavailable: private-notification-content");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const deactivation = await setAccountActive(adminSession, false);

      expect(deactivation.status).toBe(500);
      expect(await deactivation.json()).toEqual({
        message: "Failed to update user", code: "INTERNAL_SERVER_ERROR", requestId: expect.any(String),
      });
      expect(authTestState.users.get("target")?.isActive).toBe(true);
      expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: targetSession } })).status).toBe(200);
      const retry = await setAccountActive(adminSession, false);
      expect(retry.status).toBe(500);
      expect(await retry.json()).toEqual({
        message: "Failed to update user", code: "INTERNAL_SERVER_ERROR", requestId: expect.any(String),
      });
      expect(authTestState.users.get("target")?.isActive).toBe(true);
      expect(authTestState.notifications).toHaveLength(0);
      const deliveryFailureLogs = errorLog.mock.calls.filter(
        ([message]) => message === "Account deactivation security notification failed",
      );
      expect(deliveryFailureLogs).toHaveLength(2);
      for (const [, details] of deliveryFailureLogs) {
        expect(details).toMatchObject({
          event: "account_security_notification_delivery_failed",
          operation: "deactivate_account",
          processFailureCount: expect.any(Number),
        });
        expect(Object.keys(details).sort()).toEqual([
          "event",
          "operation",
          "processFailureCount",
        ]);
      }
      const firstFailureCount = (deliveryFailureLogs[0][1] as { processFailureCount: number }).processFailureCount;
      const secondFailureCount = (deliveryFailureLogs[1][1] as { processFailureCount: number }).processFailureCount;
      expect(firstFailureCount).toBeGreaterThan(0);
      expect(secondFailureCount).toBe(firstFailureCount + 1);
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain("private-notification-content");
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain("private-session-content");
    } finally {
      errorLog.mockRestore();
    }
  });

  it("releases the account lock after the user update fails following session revocation", async () => {
    const targetSession = await signIn("target");
    const otherEmployeeSession = await signIn("other");
    const adminSession = await signIn("admin");
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: otherEmployeeSession } })).status).toBe(200);
    authTestState.userUpdateError = new Error("User storage unavailable");

    const deactivation = await setAccountActive(adminSession, false);

    expect(deactivation.status).toBe(500);
    expect(await deactivation.json()).toEqual({
      message: "Failed to update user", code: "INTERNAL_SERVER_ERROR", requestId: expect.any(String),
    });
    expect(authTestState.query).toHaveBeenCalledWith(
      `DELETE FROM "sessions" WHERE sess::jsonb->'passport'->>'user' = $1`,
      ["target"],
    );
    expect(authTestState.users.get("target")?.isActive).toBe(true);
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(false);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: targetSession } })).status).toBe(401);
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "other")).toBe(true);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: otherEmployeeSession } })).status).toBe(200);

    const deactivationClient = authTestState.clients
      .filter(client => client.query.mock.calls.some(([sql, values]) =>
        sql.includes("pg_advisory_lock(") && values[0] === "user-session:target"))
      .at(-1)!;
    expect(deactivationClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_lock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(deactivationClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(deactivationClient.release).toHaveBeenCalledTimes(1);
    expect(authTestState.advisoryLocks.has("user-session:target")).toBe(false);

    authTestState.userUpdateError = null;
    const retry = await setAccountActive(adminSession, false);
    expect(retry.status).toBe(200);
    expect(authTestState.users.get("target")?.isActive).toBe(false);
  });

  it("releases the account lock and database client when session saving fails", async () => {
    const adminSession = await signIn("admin");
    const error = new Error("Session store unavailable");
    authTestState.sessionSaveError = error;

    const login = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `198.51.100.${loginAddressCounter++}`,
      },
      body: JSON.stringify({ username: "target", password: "correct horse battery staple" }),
    });

    expect(login.status).toBe(500);
    expect(await login.json()).toEqual({
      message: "Login failed during session creation", code: "INTERNAL_SERVER_ERROR", requestId: expect.any(String),
    });
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(false);

    const loginClient = authTestState.clients.at(-1)!;
    expect(loginClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_lock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(loginClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(loginClient.release).toHaveBeenCalledTimes(1);
    expect(authTestState.advisoryLocks.has("user-session:target")).toBe(false);

    authTestState.sessionSaveError = null;
    const deactivation = await setAccountActive(adminSession, false);
    expect(deactivation.status).toBe(200);
    expect(authTestState.users.get("target")?.isActive).toBe(false);
  });

  it("returns the database client and skips deactivation when account-lock acquisition fails", async () => {
    const targetSession = await signIn("target");
    const adminSession = await signIn("admin");
    authTestState.query.mockClear();
    authTestState.lockAcquireError = new Error("Advisory lock unavailable");

    const blocked = await setAccountActive(adminSession, false);
    expect(blocked.status).toBe(500);
    expect(await blocked.json()).toEqual({
      message: "Failed to update user", code: "INTERNAL_SERVER_ERROR", requestId: expect.any(String),
    });
    expect(authTestState.query).not.toHaveBeenCalled();
    expect(authTestState.users.get("target")?.isActive).toBe(true);
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(true);
    expect(authTestState.advisoryLocks.has("user-session:target")).toBe(false);

    const failedLockClient = authTestState.clients
      .filter(client => client.query.mock.calls.some(([sql, values]) =>
        sql.includes("pg_advisory_lock(") && values[0] === "user-session:target"))
      .at(-1)!;
    expect(failedLockClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_lock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(failedLockClient.query).not.toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(failedLockClient.release).toHaveBeenCalledTimes(1);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: targetSession } })).status).toBe(200);

    authTestState.lockAcquireError = null;
    const retry = await setAccountActive(adminSession, false);
    expect(retry.status).toBe(200);
    expect(authTestState.users.get("target")?.isActive).toBe(false);
    expect(authTestState.advisoryLocks.has("user-session:target")).toBe(false);
    expect(authTestState.query).toHaveBeenCalledWith(
      `DELETE FROM "sessions" WHERE sess::jsonb->'passport'->>'user' = $1`,
      ["target"],
    );

    const successfulLockClient = authTestState.clients.at(-1)!;
    expect(successfulLockClient).not.toBe(failedLockClient);
    expect(successfulLockClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_lock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(successfulLockClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(successfulLockClient.release).toHaveBeenCalledTimes(1);
  });

  it("discards an unlock-failed client and allows a later same-account operation", async () => {
    const unlockError = new Error("Advisory unlock unavailable");
    const firstOperation = vi.fn(async () => "completed before unlock");
    authTestState.lockReleaseError = unlockError;

    await expect(withUserSessionLock("target", firstOperation)).rejects.toBe(unlockError);
    expect(firstOperation).toHaveBeenCalledTimes(1);
    const discardedClient = authTestState.clients.at(-1)!;
    expect(discardedClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(discardedClient.release).toHaveBeenCalledTimes(1);
    expect(discardedClient.release).toHaveBeenCalledWith(unlockError);
    expect(authTestState.advisoryLocks.has("user-session:target")).toBe(false);

    authTestState.lockReleaseError = null;
    const retryOperation = vi.fn(async () => "retry succeeded");
    await expect(withUserSessionLock("target", retryOperation)).resolves.toBe("retry succeeded");
    expect(retryOperation).toHaveBeenCalledTimes(1);
    const retryClient = authTestState.clients.at(-1)!;
    expect(retryClient).not.toBe(discardedClient);
    expect(retryClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_lock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(retryClient.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
      ["user-session:target"],
    );
    expect(retryClient.release).toHaveBeenCalledTimes(1);
    expect(authTestState.advisoryLocks.has("user-session:target")).toBe(false);
  });

  it("does not persist a sign-in that looked up the account before deactivation", async () => {
    const adminSession = await signIn("admin");
    let lookupStarted!: () => void;
    const lookupReached = new Promise<void>(resolve => { lookupStarted = resolve; });
    let resumeLookup!: () => void;
    const lookupGate = new Promise<void>(resolve => { resumeLookup = resolve; });
    authTestState.lookupGate = {
      username: "target",
      entered: lookupStarted,
      wait: lookupGate,
    };

    const pendingLogin = fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "target", password: "correct horse battery staple" }),
    });
    await lookupReached;

    const deactivation = await setAccountActive(adminSession, false);
    expect(deactivation.status).toBe(200);
    authTestState.lookupGate = null;
    resumeLookup();

    const loginResponse = await pendingLogin;
    expect(loginResponse.status).toBe(401);
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(false);

    const reactivation = await setAccountActive(adminSession, true);
    expect(reactivation.status).toBe(200);
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(false);
  });

  it("revokes a session saved by a sign-in already holding the account lock", async () => {
    const adminSession = await signIn("admin");
    let saveStarted!: () => void;
    const saveReached = new Promise<void>(resolve => { saveStarted = resolve; });
    let resumeSave!: () => void;
    const saveGate = new Promise<void>(resolve => { resumeSave = resolve; });
    let sessionSaved!: () => void;
    const savedSession = new Promise<void>(resolve => { sessionSaved = resolve; });
    authTestState.sessionSaveGate = {
      entered: saveStarted,
      wait: saveGate,
      saved: sessionSaved,
    };

    const pendingLogin = fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "target", password: "correct horse battery staple" }),
    });
    await saveReached;

    let deactivationCompleted = false;
    let lockWaitStarted!: () => void;
    const lockWaitReached = new Promise<void>(resolve => { lockWaitStarted = resolve; });
    authTestState.lockWaitEntered = lockWaitStarted;
    const deactivation = setAccountActive(adminSession, false).then(response => {
      deactivationCompleted = true;
      return response;
    });
    await lockWaitReached;

    expect(deactivationCompleted).toBe(false);
    expect(authTestState.users.get("target")?.isActive).toBe(true);
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(false);

    authTestState.sessionSaveGate = null;
    resumeSave();
    await savedSession;
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(true);
    expect(deactivationCompleted).toBe(false);

    const loginResponse = await pendingLogin;
    expect(loginResponse.status).toBe(200);
    const oldCookie = loginResponse.headers.get("set-cookie")?.split(";")[0];
    expect(oldCookie).toBeTruthy();

    const deactivationResponse = await deactivation;
    expect(deactivationResponse.status).toBe(200);
    expect(Array.from(authTestState.sessions.values()).some(saved => saved.passport?.user === "target")).toBe(false);

    const reactivation = await setAccountActive(adminSession, true);
    expect(reactivation.status).toBe(200);
    expect((await fetch(`${baseUrl}/api/user`, { headers: { cookie: oldCookie! } })).status).toBe(401);
  });
});
