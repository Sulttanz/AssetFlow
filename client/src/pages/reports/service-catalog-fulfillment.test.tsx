import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { exportToExcel, exportToPDF } from "@/lib/report-utils";
import { AuthProvider } from "@/hooks/use-auth";
import ServiceCatalogFulfillmentReport from "./service-catalog-fulfillment";

vi.mock("@/lib/report-utils", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/report-utils")>();
  return { ...actual, exportToExcel: vi.fn(), exportToPDF: vi.fn() };
});

const reportGroup = {
  catalogItemId: "catalog-1",
  catalogItemName: "Laptop",
  status: "Completed",
  approvalOutcome: "Approved",
  requestCount: 4,
  completedCount: 3,
  averageFulfillmentHours: 12,
  eligibleSlaCount: 3,
  metSlaCount: 2,
  breachedSlaCount: 1,
  slaComplianceRate: 200 / 3,
};

describe("service catalog fulfillment report page", () => {
  let queryClient: QueryClient;
  let responses: Array<{ status: number; body: unknown }>;
  let requests: string[];

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    responses = [{ status: 200, body: { groups: [reportGroup], catalogOptions: [{ id: "catalog-1", name: "Laptop" }] } }];
    requests = [];
    vi.mocked(exportToExcel).mockClear();
    vi.mocked(exportToPDF).mockClear();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input));
      const response = responses[Math.min(requests.length - 1, responses.length - 1)];
      return {
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        json: async () => response.body,
      };
    }));
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  function renderReport() {
    return render(<QueryClientProvider client={queryClient}><AuthProvider><ServiceCatalogFulfillmentReport /></AuthProvider></QueryClientProvider>);
  }

  it("shows request, fulfillment, approval, and SLA results and exports the filtered groups", async () => {
    const user = userEvent.setup();
    renderReport();

    expect(await screen.findByRole("table")).toBeTruthy();
    const table = within(screen.getByRole("table"));
    expect(table.getByText("Laptop")).toBeTruthy();
    expect(table.getByText("Approved")).toBeTruthy();
    const summary = within(screen.getByLabelText("Filtered report summary"));
    expect(summary.getByText("66.7%")).toBeTruthy();
    expect(summary.getByText("12.0 hours")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Created from"), { target: { value: "01-01-2026" } });
    fireEvent.change(screen.getByLabelText("Created through"), { target: { value: "31-01-2026" } });
    await waitFor(() => expect(requests.some(url =>
      url.includes("from=2026-01-01") && url.includes("to=2026-01-31"),
    )).toBe(true));

    await user.click(screen.getByRole("button", { name: /Excel/ }));
    expect(exportToExcel).toHaveBeenCalledOnce();
    expect(vi.mocked(exportToExcel).mock.calls[0][0][0]).toMatchObject({
      catalogItem: "Laptop",
      status: "Completed",
      approvalOutcome: "Approved",
      requestCount: 4,
    });
    await user.click(screen.getByRole("button", { name: /PDF/ }));
    expect(exportToPDF).toHaveBeenCalledOnce();
  });

  it("shows a clear empty state and disables exports when no groups match", async () => {
    responses = [{ status: 200, body: { groups: [], catalogOptions: [] } }];
    renderReport();

    expect(await screen.findByText("No service requests match these filters.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Excel/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /PDF/ }).hasAttribute("disabled")).toBe(true);
  });

  it("shows a disabled-module response without rendering ITSM data", async () => {
    responses = [{ status: 403, body: { code: "FEATURE_NOT_ENABLED", moduleKey: "itsm" } }];
    renderReport();

    expect((await screen.findByRole("alert")).textContent).toContain("could not be loaded");
    expect(screen.queryByText("Laptop")).toBeNull();
  });
});
