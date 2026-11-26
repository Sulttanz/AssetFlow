// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";
import type { SessionData } from "express-session";

const store = vi.hoisted(() => ({ getUser: vi.fn(), getModuleSetting: vi.fn() }));
vi.mock("./storage", () => ({ storage: store }));
vi.mock("./db", () => ({ pool: {} }));

import { cabStreamHasAccess, cabStreamHasActiveAccount } from "./auth";

describe("CAB stream access", () => {
  let saved: SessionData | null;
  let storeExpiresAt: number;
  let req: Request;

  beforeEach(() => {
    saved = { passport: { user: "alice" }, cookie: { expires: new Date(Date.now() + 60_000) } } as unknown as SessionData;
    storeExpiresAt = Date.now() + 60_000;
    req = {
      sessionID: "session-1",
      sessionStore: {
        get: (_id: string, callback: (error: Error | null, session?: SessionData | null) => void) =>
          callback(null, storeExpiresAt > Date.now() ? saved : null),
      },
    } as unknown as Request;
    store.getUser.mockReset().mockResolvedValue({ id: "alice", isActive: true });
    store.getModuleSetting.mockReset().mockResolvedValue(undefined);
  });

  it("keeps a valid session connected", async () => {
    expect(await cabStreamHasAccess(req, "alice")).toBe(true);
  });

  it("rejects deleted, replaced, and expired sessions", async () => {
    saved = null;
    expect(await cabStreamHasAccess(req, "alice")).toBe(false);
    saved = { passport: { user: "bob" } } as unknown as SessionData;
    expect(await cabStreamHasAccess(req, "alice")).toBe(false);
    saved = { passport: { user: "alice" }, cookie: { expires: new Date(Date.now() - 1) } } as unknown as SessionData;
    storeExpiresAt = Date.now() - 1;
    expect(await cabStreamHasAccess(req, "alice")).toBe(false);
  });

  it("keeps a touched session connected when only its serialized cookie expiry is stale", async () => {
    saved!.cookie.expires = new Date(Date.now() - 60_000);
    expect(await cabStreamHasAccess(req, "alice")).toBe(true);
  });

  it("rejects a restored session from an older login", async () => {
    saved!.loginStamp = "2026-01-01T00:00:00.000Z";
    store.getUser.mockResolvedValueOnce({
      id: "alice", isActive: true, lastLogin: new Date("2026-01-01T00:00:01.000Z"),
    });
    expect(await cabStreamHasActiveAccount(req, "alice")).toBe(false);
  });
  it("rejects deactivated accounts and disabled ITSM access", async () => {
    store.getUser.mockResolvedValueOnce({ id: "alice", isActive: false });
    expect(await cabStreamHasAccess(req, "alice")).toBe(false);
    store.getModuleSetting.mockResolvedValueOnce({ enabled: false });
    expect(await cabStreamHasAccess(req, "alice")).toBe(false);
  });

  it("keeps a signed-in active account eligible for access-restoration signals while ITSM is disabled", async () => {
    store.getModuleSetting.mockResolvedValueOnce({ enabled: false });
    expect(await cabStreamHasActiveAccount(req, "alice")).toBe(true);
    expect(store.getModuleSetting).not.toHaveBeenCalled();
  });

  it("fails closed when session storage is unavailable", async () => {
    req.sessionStore.get = (_id, callback) => callback(new Error("store unavailable"));
    await expect(cabStreamHasAccess(req, "alice")).rejects.toThrow("store unavailable");
  });
});