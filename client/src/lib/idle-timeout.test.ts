import { afterEach, describe, expect, it, vi } from "vitest";
import { installIdleLogout } from "./idle-timeout";
import { apiRequest } from "./queryClient";
import { DEFAULT_SESSION_IDLE_TIMEOUT_MS } from "@shared/session-policy";

describe("configurable idle logout", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("defaults to an eight-hour idle window", () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const cleanup = installIdleLogout(onIdle);
    vi.advanceTimersByTime(DEFAULT_SESSION_IDLE_TIMEOUT_MS - 1);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("resets its timeout on interaction and API activity and fires only once", () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const timeoutMs = 2 * 60_000;
    const cleanup = installIdleLogout(onIdle, timeoutMs);
    vi.advanceTimersByTime(timeoutMs - 60_000);
    window.dispatchEvent(new Event("keydown"));
    vi.advanceTimersByTime(timeoutMs - 60_000);
    window.dispatchEvent(new Event("assetflow:api-activity"));
    vi.advanceTimersByTime(timeoutMs);
    expect(onIdle).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("mousemove"));
    vi.advanceTimersByTime(timeoutMs);
    expect(onIdle).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("keeps timing out despite repeated executive dashboard GET polling", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
    }));
    const onIdle = vi.fn();
    const timeoutMs = 5 * 60_000;
    const cleanup = installIdleLogout(onIdle, timeoutMs);
    for (let minute = 0; minute < 4; minute++) {
      vi.advanceTimersByTime(60_000);
      await apiRequest("GET", "/api/dashboard/executive?days=30");
    }
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("does not sign out an account that is active in another tab", () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const key = "assetflow_activity_test-account";
    const timeoutMs = 2 * 60_000;
    const cleanup = installIdleLogout(onIdle, timeoutMs, undefined, key);
    vi.advanceTimersByTime(timeoutMs - 60_000);
    const timestamp = String(Date.now());
    localStorage.setItem(key, timestamp);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: timestamp }));
    vi.advanceTimersByTime(timeoutMs - 60_000);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(onIdle).toHaveBeenCalledTimes(1);
    cleanup();
  });
});
