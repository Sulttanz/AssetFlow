import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import AccessGovernance from "./access-governance";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { permissions: [] } }) }));
vi.mock("@/components/layout/header", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState({}, "", "/");
});

it("exports every matching row exactly once when started from the second display page", async () => {
  const records = Array.from({ length: 61 }, (_, index) => ({
    id: `grant-${index + 1}`, employeeId: "employee-1", applicationName: `Target ${index + 1}`,
    accessType: "application", privilegeLevel: "standard_user", grantType: "permanent",
    businessJustification: "Business access", grantDate: "2026-01-01", expiresAt: null,
    status: "active", expiryState: "active",
    employee: { id: "employee-1", firstName: "Amina", lastName: "Admin", status: "active" },
  }));
  const exportPages: number[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const params = new URL(String(input), "http://localhost").searchParams;
    const page = Number(params.get("page") || 1);
    const pageSize = Number(params.get("pageSize") || 20);
    if (pageSize === 50) exportPages.push(page);
    return new Response(JSON.stringify({
      records: records.slice((page - 1) * pageSize, page * pageSize),
      total: records.length, page, pageSize,
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  let exported: Blob | undefined;
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => {
    exported = blob;
    return "blob:governance-export";
  }) });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0, queryFn: async () => [] } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  await screen.findByText("Target 1");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("Target 21");
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
  await waitFor(() => expect(exported).toBeTruthy());
  expect(exportPages).toEqual([1, 2]);
  const csv = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(exported!);
  });
  expect(csv.trim().split("\r\n")).toHaveLength(62);
  for (let index = 1; index <= 61; index += 1) {
    expect(csv.split(`"Target ${index}"`).length - 1).toBe(1);
  }
  client.clear();
});

it("keeps elapsed active grants visible when navigating from an expired-access dashboard exception", async () => {
  window.history.replaceState({}, "", "/access-governance?status=expiry_review&search=Finance+ERP");
  const requests: string[] = [];
  const grant = {
    id: "elapsed-grant", employeeId: "employee-1", applicationName: "Finance ERP",
    accessType: "application", privilegeLevel: "read", accountUsername: "amina",
    businessJustification: "Finance duties", grantDate: "2020-01-01",
    expiresAt: "2020-02-01", status: "active", expiryState: "expired",
    employee: { id: "employee-1", firstName: "Amina", lastName: "Admin", employeeId: "EMP-1", status: "active" },
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const params = new URL(url, "http://localhost").searchParams;
    // The existing API's expiry_review includes elapsed active grants; persisted-status
    // filtering with status=expired does not. Exercise the destination's actual queryFn.
    const records = params.get("status") === "expiry_review" && params.get("search") === grant.applicationName ? [grant] : [];
    return new Response(JSON.stringify({ records, total: records.length, page: 1, pageSize: 20 }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  }));
  const client = new QueryClient({ defaultOptions: { queries: {
    retry: false, gcTime: 0, queryFn: async () => [],
  } } });
  render(<QueryClientProvider client={client}><AccessGovernance /></QueryClientProvider>);
  expect(await screen.findByText("Finance ERP")).toBeTruthy();
  expect(screen.getByText("Amina Admin")).toBeTruthy();
  expect(requests.some(url => url.includes("status=expiry_review") && url.includes("search=Finance+ERP"))).toBe(true);
  client.clear();
});
