import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import Maintenance from "./maintenance";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "maintenance-viewer" } }) }));
vi.mock("@/hooks/use-table-page-size-preference", () => ({
  useTablePageSizePreference: () => [20, vi.fn()],
}));

class TestResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const originalScrollIntoView = Element.prototype.scrollIntoView;
beforeAll(() => {
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  Element.prototype.scrollIntoView = vi.fn();
});
afterAll(() => {
  vi.unstubAllGlobals();
  if (originalScrollIntoView) Element.prototype.scrollIntoView = originalScrollIntoView;
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});
afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

const testAsset = {
  id: "asset-1",
  name: "Facilities Generator",
  assetTag: "GEN-001",
  type: "equipment",
  status: "assigned",
  assetOwner: "Operations",
  vendor: "Power Co",
};

const schedule = {
  id: "schedule-1",
  assetId: testAsset.id,
  maintenanceType: "preventive",
  frequency: "monthly",
  nextDue: "2026-12-20",
  estimatedCost: "90.00",
  priority: "high",
  description: "Quarterly service",
  isActive: "true",
  asset: testAsset,
};

function renderMaintenance() {
  const data: Record<string, unknown> = {
    "/api/maintenance-schedules": [schedule],
    "/api/maintenance-records": [],
    "/api/assets": [testAsset],
    "/api/maintenance-records/options": {
      technicians: [{
        id: "employee-1", employeeNumber: "EMP-001", firstName: "Alex", lastName: "Morgan",
        email: "alex@example.test", department: "Operations", position: "Technician",
      }],
      vendors: [{ id: "vendor-1", name: "Power Co", code: "PWR" }],
    },
  };
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: ({ queryKey }) => Promise.resolve(data[String(queryKey[0])] ?? []),
      },
    },
  });
  return render(<QueryClientProvider client={client}><Maintenance /></QueryClientProvider>);
}

describe("maintenance record form", () => {
  it("opens the exact linked schedule without changing it", async () => {
    window.history.replaceState({}, "", "/maintenance?recordId=schedule-1&search=obsolete-description");
    renderMaintenance();
    const dialog = await screen.findByRole("dialog", { name: "Maintenance schedule details" });
    expect(await within(dialog).findByText("Quarterly service")).toBeTruthy();
    expect(within(dialog).getByText(/Record ID: schedule-1/)).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /save/i })).toBeNull();
  });

  it("opens from a schedule with editable estimate and separate optional technician/vendor selectors", async () => {
    renderMaintenance();

    const user = userEvent.setup();
    const logButton = await screen.findByTestId("button-log-schedule-schedule-1");
    await user.click(logButton);

    expect(await screen.findByRole("heading", { name: "Create Maintenance Record" })).toBeTruthy();
    const estimate = screen.getByTestId("input-estimated-cost-record") as HTMLInputElement;
    expect(estimate.value).toBe("90.00");
    expect(estimate.readOnly).toBe(false);
    fireEvent.change(estimate, { target: { value: "112.75" } });
    expect(estimate.value).toBe("112.75");

    expect(screen.getByRole("combobox", { name: "Assigned Technician" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Maintenance Vendor" })).toBeTruthy();
    expect(screen.getByTestId("checkbox-advance-maintenance")).toHaveProperty("checked", true);
    expect(screen.getByText(/status and current assignment are left unchanged/i)).toBeTruthy();

    await user.click(screen.getByRole("combobox", { name: "Assigned Technician" }));
    await user.click(await screen.findByText("Alex Morgan"));
    expect(screen.getByRole("combobox", { name: "Assigned Technician" }).textContent).toContain("Alex Morgan");
    await user.click(screen.getByRole("combobox", { name: "Maintenance Vendor" }));
    await user.click(await screen.findByText("Power Co"));
    expect(screen.getByRole("combobox", { name: "Maintenance Vendor" }).textContent).toContain("Power Co");
    await user.click(screen.getByRole("combobox", { name: "Maintenance Vendor" }));
    await user.click(await screen.findByText("No vendor"));
    expect(screen.getByRole("combobox", { name: "Maintenance Vendor" }).textContent).toContain("No vendor selected");
    await user.click(screen.getByRole("combobox", { name: "Assigned Technician" }));
    await user.click(await screen.findByText("No technician"));

    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "record-1" }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const actualCost = screen.getByTestId("input-record-cost");
    await user.type(actualCost, "180.25");
    await user.click(screen.getByTestId("button-submit-create-record"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const payload = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(payload).toMatchObject({
      performedBy: "Unassigned",
      technicianEmployeeId: null,
      vendorId: null,
      estimatedCost: "112.75",
      cost: "180.25",
      advanceSchedule: true,
    });
  });
});
