// @vitest-environment node
import express from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cookieSecureMode,
  DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  MAX_SESSION_IDLE_TIMEOUT_MS,
  MIN_SESSION_IDLE_TIMEOUT_MS,
  sessionIdleTimeoutMs,
  trustProxySetting,
} from "./auth-transport";
import { setupAuth, hashPassword, cabStreamHasActiveAccount } from "./auth";
import { pool } from "./db";
import { storage } from "./storage";
import { stopBackgroundTasks } from "./graceful-shutdown";
import { apiSecurityMiddleware, securityHeaders } from "./security-middleware";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("session transport configuration", () => {
  it("defaults to automatic cookie security and one proxy hop", () => {
    expect(cookieSecureMode("")).toBe("auto");
    expect(trustProxySetting("")).toBe(1);
    expect(cookieSecureMode("TRUE")).toBe(true);
    expect(cookieSecureMode("false")).toBe(false);
    expect(() => cookieSecureMode("yes")).toThrow(/COOKIE_SECURE/);
    expect(sessionIdleTimeoutMs("")).toBe(8 * 60 * 60 * 1000);
    expect(sessionIdleTimeoutMs("7200000")).toBe(7_200_000);
    expect(() => sessionIdleTimeoutMs("forever")).toThrow(/SESSION_IDLE_TIMEOUT_MS/);
    expect(() => sessionIdleTimeoutMs(String(MIN_SESSION_IDLE_TIMEOUT_MS - 1))).toThrow(/between/);
    expect(() => sessionIdleTimeoutMs(String(MAX_SESSION_IDLE_TIMEOUT_MS + 1))).toThrow(/between/);
  });
  it("supports disabling trust, fixed hops, and specific proxy networks", () => {
    expect(trustProxySetting("false")).toBe(false);
    expect(trustProxySetting("0")).toBe(0);
    expect(trustProxySetting("2")).toBe(2);
    expect(trustProxySetting("true")).toBe(true);
    expect(trustProxySetting("loopback, 10.20.0.0/24")).toEqual(["loopback", "10.20.0.0/24"]);
    expect(() => trustProxySetting("999999999999")).toThrow(/hop count/);
    expect(() => express().set("trust proxy", trustProxySetting("untrusted-garbage"))).toThrow();
  });
});

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "1")("PostgreSQL-backed HTTP/HTTPS login sessions", () => {
  const username = `transport_${randomUUID().slice(0, 12)}`;
  const password = randomUUID();
  let userId: string | undefined;
  let otherUserId: string | undefined;
  let server: Server | undefined;

  beforeAll(async () => {
    const url = new URL(process.env.VITEST_TEST_DATABASE_URL!);
    if (!["127.0.0.1", "localhost"].includes(url.hostname) ||
        !url.searchParams.get("options")?.includes("test_") ||
        process.env.VITEST_NATIVE_PG !== "1") {
      throw new Error("Session integration tests require the disposable local Vitest PostgreSQL cluster.");
    }
    const user = await storage.createUser({
      username, password: await hashPassword(password), email: null,
      firstName: "Transport", lastName: "Test",
    });
    userId = user.id;
    const other = await storage.createUser({
      username: `${username}_other`, password: await hashPassword(password), email: null,
      firstName: "Other", lastName: "Session",
    });
    otherUserId = other.id;
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) =>
      server!.close(error => error ? reject(error) : resolve()));
    server = undefined;
    await stopBackgroundTasks();
  });
  afterAll(async () => {
    for (const id of [userId, otherUserId].filter(Boolean)) {
      // The session store follows this connection's isolated test search_path.
      await pool.query(`DELETE FROM sessions WHERE sess::jsonb->'passport'->>'user' = $1`, [id]);
      await pool.query("DELETE FROM users WHERE id = $1", [id]);
    }
  });

  it.each([
    { name: "auto on plain HTTP", mode: "auto", trust: "loopback", forwarded: "", secure: false, cookie: true },
    { name: "auto behind trusted HTTPS proxy", mode: "auto", trust: "loopback", forwarded: "https", secure: true, cookie: true },
    { name: "ignores spoofed HTTPS when proxy trust is disabled", mode: "auto", trust: "false", forwarded: "https", secure: false, cookie: true },
    { name: "explicit HTTP compatibility", mode: "false", trust: "loopback", forwarded: "", secure: false, cookie: true },
    { name: "strict HTTPS behind proxy", mode: "true", trust: "1", forwarded: "https", secure: true, cookie: true },
    { name: "strict HTTPS refuses insecure transport cookies", mode: "true", trust: "loopback", forwarded: "", secure: true, cookie: false },
  ])("$name", async ({ mode, trust, forwarded, secure, cookie }) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COOKIE_SECURE", mode);
    vi.stubEnv("TRUST_PROXY", trust);
    vi.stubEnv("SESSION_IDLE_TIMEOUT_MS", "");
    const app = express();
    app.use(express.json());
    app.use(securityHeaders);
    app.use("/api", apiSecurityMiddleware());
    setupAuth(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (forwarded) headers["x-forwarded-proto"] = forwarded;
    const login = await fetch(`${baseUrl}/api/login`, {
      method: "POST", headers, body: JSON.stringify({ username, password }),
    });
    expect(login.status, await login.clone().text()).toBe(200);
    const setCookie = login.headers.get("set-cookie");
    if (!cookie) {
      expect(setCookie).toBeNull();
      expect((await fetch(`${baseUrl}/api/user`, { headers })).status).toBe(401);
      return;
    }
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toMatch(/;\s*Domain=/i);
    expect(setCookie).toContain("SameSite=Strict");
    const expires = /Expires=([^;]+)/i.exec(setCookie!)?.[1];
    expect(expires).toBeTruthy();
    expect(Math.abs(new Date(expires!).getTime() - Date.now() - DEFAULT_SESSION_IDLE_TIMEOUT_MS)).toBeLessThan(10_000);
    expect(/;\s*Secure\b/i.test(setCookie!)).toBe(secure);
    headers.cookie = setCookie!.split(";")[0];
    const currentUser = await fetch(`${baseUrl}/api/user`, { headers });
    expect(currentUser.status).toBe(200);
    const body = await currentUser.json();
    expect(currentUser.headers.get("set-cookie")).toContain("connect.sid=");
    const renewedExpires = /Expires=([^;]+)/i.exec(currentUser.headers.get("set-cookie")!)?.[1];
    expect(renewedExpires).toBeTruthy();
    expect(new Date(renewedExpires!).getTime()).toBeGreaterThanOrEqual(new Date(expires!).getTime());
    expect(body.id).toBe(userId);
    expect(body.username).toBe(username);
    expect(body).not.toHaveProperty("password");
    expect(body.sessionIdleTimeoutMs).toBe(DEFAULT_SESSION_IDLE_TIMEOUT_MS);
    const logout = await fetch(`${baseUrl}/api/logout`, { method: "POST", headers });
    expect(logout.status).toBe(200);
    expect(logout.headers.get("set-cookie")).toContain("Expires=Thu, 01 Jan 1970");
    expect((await fetch(`${baseUrl}/api/user`, { headers })).status).toBe(401);
  });

  it("revokes the previous browser session when the same user signs in again", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COOKIE_SECURE", "false");
    vi.stubEnv("TRUST_PROXY", "false");
    vi.stubEnv("SESSION_IDLE_TIMEOUT_MS", "");
    const app = express();
    app.use(express.json());
    setupAuth(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind");
    const url = `http://127.0.0.1:${address.port}`;
    const login = () => fetch(`${url}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const otherLogin = await fetch(`${url}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: `${username}_other`, password }),
    });
    expect(otherLogin.status).toBe(200);
    const otherCookie = otherLogin.headers.get("set-cookie")!.split(";")[0];
    const firstLogin = await login();
    const firstCookie = firstLogin.headers.get("set-cookie")!.split(";")[0];
    const oldRow = (await pool.query(
      `SELECT sid, sess, expire FROM sessions WHERE sess::jsonb->'passport'->>'user' = $1`, [userId],
    )).rows[0];
    const secondLogin = await login();
    const secondCookie = secondLogin.headers.get("set-cookie")!.split(";")[0];
    expect(firstLogin.status).toBe(200);
    expect(secondLogin.status).toBe(200);
    expect(secondCookie).not.toBe(firstCookie);
    expect((await fetch(`${url}/api/user`, { headers: { cookie: firstCookie } })).status).toBe(401);
    expect((await fetch(`${url}/api/user`, { headers: { cookie: secondCookie } })).status).toBe(200);
    expect((await fetch(`${url}/api/user`, { headers: { cookie: otherCookie } })).status).toBe(200);
    // Simulate an in-flight older request saving its session after revocation.
    await pool.query("INSERT INTO sessions(sid, sess, expire) VALUES($1, $2, $3)", [
      oldRow.sid, typeof oldRow.sess === "string" ? oldRow.sess : JSON.stringify(oldRow.sess), oldRow.expire,
    ]);
    expect((await fetch(`${url}/api/user`, { headers: { cookie: firstCookie } })).status).toBe(401);
    expect((await fetch(`${url}/api/user`, { headers: { cookie: secondCookie } })).status).toBe(200);
  });

  it("retains exactly one valid session when logins race", async () => {
    vi.stubEnv("COOKIE_SECURE", "false");
    vi.stubEnv("TRUST_PROXY", "loopback");
    const app = express();
    app.use(express.json());
    setupAuth(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind");
    const url = `http://127.0.0.1:${address.port}`;
    const login = () => fetch(`${url}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.29" },
      body: JSON.stringify({ username, password }),
    });
    const logins = await Promise.all([login(), login()]);
    expect(logins.map(result => result.status)).toEqual([200, 200]);
    const statuses = await Promise.all(logins.map(result => fetch(`${url}/api/user`, {
      headers: { cookie: result.headers.get("set-cookie")!.split(";")[0] },
    }).then(response => response.status)));
    expect([...statuses].sort()).toEqual([200, 401]);
    const remaining = await pool.query(
      `SELECT count(*)::int AS count FROM sessions WHERE sess::jsonb->'passport'->>'user' = $1`, [userId],
    );
    expect(remaining.rows[0].count).toBe(1);
    const invalidLogin = await fetch(`${url}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.29" },
      body: JSON.stringify({ username, password: `${password}-wrong` }),
    });
    expect(invalidLogin.status).toBe(401);
    const winnerCookie = logins[statuses.indexOf(200)].headers.get("set-cookie")!.split(";")[0];
    expect((await fetch(`${url}/api/user`, { headers: { cookie: winnerCookie } })).status).toBe(200);
  });

  it("uses an operator-configured idle window and renews it on an authenticated request", async () => {
    const configuredTimeoutMs = 2 * 60_000;
    // Fake only the clock, not HTTP/network timers or PostgreSQL callbacks.
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAt = Date.now();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COOKIE_SECURE", "false");
    vi.stubEnv("TRUST_PROXY", "false");
    vi.stubEnv("SESSION_IDLE_TIMEOUT_MS", String(configuredTimeoutMs));
    const app = express();
    app.use(express.json());
    setupAuth(app);
    app.get("/api/test-session-active", async (req, res, next) => {
      try {
        res.json({ active: await cabStreamHasActiveAccount(req, userId!) });
      } catch (error) { next(error); }
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind");
    const url = `http://127.0.0.1:${address.port}`;
    const login = await fetch(`${url}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const loginExpires = new Date(/Expires=([^;]+)/i.exec(login.headers.get("set-cookie")!)![1]).getTime();
    expect(Math.abs(loginExpires - Date.now() - configuredTimeoutMs)).toBeLessThan(10_000);
    vi.setSystemTime(startedAt + 60_000);
    const activeRequest = await fetch(`${url}/api/user`, { headers: { cookie } });
    const activeBody = await activeRequest.json();
    const renewedExpires = new Date(/Expires=([^;]+)/i.exec(activeRequest.headers.get("set-cookie")!)![1]).getTime();
    expect(activeBody.sessionIdleTimeoutMs).toBe(configuredTimeoutMs);
    expect(renewedExpires).toBeGreaterThan(loginExpires);
    // This is beyond the original cookie's expiration, but within the renewed
    // window. Store touch and the cookie must agree, and reload keeps the SID.
    vi.setSystemTime(startedAt + configuredTimeoutMs + 30_000);
    const reload = await fetch(`${url}/api/user`, { headers: { cookie } });
    expect(reload.status).toBe(200);
    expect(reload.headers.get("set-cookie")!.split(";")[0]).toBe(cookie);
    const streamCheck = await fetch(`${url}/api/test-session-active`, { headers: { cookie } });
    expect(await streamCheck.json()).toEqual({ active: true });
  });
});
