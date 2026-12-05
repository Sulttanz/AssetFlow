import { cleanup, renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TABLE_PAGE_SIZE_PREFERENCE_FIELDS, type TablePageSizePreferenceField } from "@shared/schema";
import { useTablePageSizePreference } from "./use-table-page-size-preference";

describe("useTablePageSizePreference", () => {
  let activeUserId = "viewer-1";
  let savedPreferences: Record<string, Record<string, unknown>>;

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function setupFetch() {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url !== "/api/profile/preferences") {
        return new Response("Not found", { status: 404 });
      }
      if (method === "GET") {
        return new Response(JSON.stringify(savedPreferences[activeUserId] ?? {}), { status: 200 });
      }
      const body = JSON.parse(String(init?.body)) as {
        tablePageSize: { key: TablePageSizePreferenceField; value: number };
      };
      savedPreferences[activeUserId] = {
        ...savedPreferences[activeUserId],
        [body.tablePageSize.key]: body.tablePageSize.value,
      };
      return new Response(JSON.stringify(savedPreferences[activeUserId]), { status: 200 });
    }));
  }

  function createWrapper() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    return ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }

  beforeEach(() => {
    activeUserId = "viewer-1";
    savedPreferences = {
      "viewer-1": { vendorPageSize: 50, serverPageSize: 75 },
      "viewer-2": { vendorPageSize: 20 },
    };
    setupFetch();
  });

  it("loads and saves the page size using the selected profile field", async () => {
    const { result } = renderHook(
      () => useTablePageSizePreference({ userId: activeUserId, field: "vendorPageSize" }),
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current[0]).toBe(50));
    act(() => result.current[1](20));

    await waitFor(() => expect(savedPreferences["viewer-1"].vendorPageSize).toBe(20));
    const patchBodies = vi.mocked(fetch).mock.calls
      .filter(([, init]) => init?.method === "PATCH")
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(patchBodies).toContainEqual({
      tablePageSize: { key: "vendorPageSize", value: 20 },
    });
  });

  it("uses the default for unsupported saved values and does not leak a previous viewer's size", async () => {
    const { result, rerender } = renderHook(
      ({ userId, field }: { userId: string; field: TablePageSizePreferenceField }) =>
        useTablePageSizePreference({ userId, field }),
      {
        initialProps: { userId: "viewer-1", field: "serverPageSize" },
        wrapper: createWrapper(),
      },
    );

    await waitFor(() => expect(result.current[0]).toBe(20));
    rerender({ userId: "viewer-1", field: "vendorPageSize" });
    await waitFor(() => expect(result.current[0]).toBe(50));
    activeUserId = "viewer-2";
    rerender({ userId: "viewer-2", field: "vendorPageSize" });
    await waitFor(() => expect(result.current[0]).toBe(20));

    expect(savedPreferences["viewer-1"].serverPageSize).toBe(75);
    expect(TABLE_PAGE_SIZE_PREFERENCE_FIELDS).toContain("vendorPageSize");
  });
});
