import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import AccessGovernance from "./access-governance";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { permissions: [] } }) }));
vi.mock("@/components/layout/header", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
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
