import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SystemSettings from "./system-settings";

const mocks = vi.hoisted(() => ({ request: vi.fn(), toast: vi.fn(), invalidate: vi.fn() }));
const settings = {
  assetIdPrefix: "AST",
  assetIdStartingNumber: 1000,
  dateFormat: "DD-MM-YYYY",
  requireAccessApproval: true,
  allowSelfApproval: false,
  allowSelfFulfillment: false,
  riskReviewReminderLeadDays: 30,
};
vi.mock("@/lib/queryClient", () => ({
  apiRequest: (...args: unknown[]) => mocks.request(...args),
  queryClient: { invalidateQueries: (...args: unknown[]) => mocks.invalidate(...args) },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/use-auth", () => ({ useHasPermission: () => true }));
vi.mock("@tanstack/react-query", async importOriginal => ({
  ...await importOriginal<typeof import("@tanstack/react-query")>(),
  useQuery: (options: { queryKey?: unknown[] }) => ({
    data: options.queryKey?.[0] === "/api/system-settings" ? settings : undefined,
    isLoading: false,
  }),
}));
const path = (value: string) => window.history.replaceState({}, "", value);
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  path("/system-settings/general");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); path("/"); });
function openDialog() {
  path("/system-settings/data-operations");
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><SystemSettings /></QueryClientProvider>);
  fireEvent.click(screen.getByTestId("button-clear-data"));
}
describe("System Settings reset API wiring", () => {
  it("defaults project risk reminders to 30 days and validates the configured lead time", async () => {
    path("/system-settings/project-risk-reminders");
    mocks.request.mockResolvedValue({ json: async () => ({}) });
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><SystemSettings /></QueryClientProvider>);

    const leadDays = screen.getByTestId("input-risk-review-reminder-lead-days") as HTMLInputElement;
    expect(leadDays.value).toBe("30");
    fireEvent.change(leadDays, { target: { value: "0" } });
    fireEvent.click(screen.getByTestId("button-save-settings"));
    expect(mocks.request).not.toHaveBeenCalled();

    fireEvent.change(leadDays, { target: { value: "14" } });
    fireEvent.click(screen.getByTestId("button-save-settings"));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith(
      "PUT",
      "/api/system-settings",
      expect.objectContaining({ riskReviewReminderLeadDays: 14 }),
    ));
  });

  it("shows strict access governance defaults and saves administrator policies", async () => {
    path("/system-settings/security");
    mocks.request.mockResolvedValue({ json: async () => ({}) });
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><SystemSettings /></QueryClientProvider>);

    const requireApproval = screen.getByRole("switch", { name: "Require approval for access requests" });
    const allowSelfApproval = screen.getByRole("switch", { name: "Allow requester to approve their own access requests" });
    const allowSelfFulfillment = screen.getByRole("switch", { name: "Allow requester or approver to record technical fulfillment" });
    expect(requireApproval.getAttribute("data-state")).toBe("checked");
    expect(allowSelfApproval.getAttribute("data-state")).toBe("unchecked");
    expect(allowSelfFulfillment.getAttribute("data-state")).toBe("unchecked");
    expect(screen.getByTestId("card-access-governance-settings")).toBeTruthy();

    fireEvent.click(requireApproval);
    fireEvent.click(allowSelfApproval);
    fireEvent.click(allowSelfFulfillment);
    fireEvent.click(screen.getByTestId("button-save-settings"));

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("PUT", "/api/system-settings", expect.objectContaining({
      requireAccessApproval: false,
      allowSelfApproval: true,
      allowSelfFulfillment: true,
      assetIdPrefix: "AST",
      assetIdStartingNumber: 1000,
    })));
  });

  it("keeps General & Organization controls on their dedicated page", () => {
    render(<QueryClientProvider client={new QueryClient()}><SystemSettings /></QueryClientProvider>);
    expect(screen.getByTestId("card-asset-settings")).toBeTruthy();
    expect(screen.getByTestId("select-date-format")).toBeTruthy();
    expect(screen.queryByTestId("card-access-governance-settings")).toBeNull();
    expect(screen.queryByTestId("card-project-risk-reminders")).toBeNull();
  });

  it("keeps the base route useful as a linked settings overview", () => {
    path("/system-settings");
    render(<QueryClientProvider client={new QueryClient()}><SystemSettings /></QueryClientProvider>);
    const overview = screen.getByTestId("system-settings-overview");
    expect(overview.querySelectorAll("a")).toHaveLength(8);
    expect(overview.querySelector('a[href="/system-settings/data-operations"]')).toBeTruthy();
    expect(screen.queryByTestId("card-dangerous-operations")).toBeNull();
  });

  it.each([
    ["/system-settings/kpi-targets", "card-kpi-target-settings"],
    ["/system-settings/outbound-email-alerts", "card-outbound-email"],
    ["/system-settings/storage-backup-evidence", "card-document-storage"],
    ["/system-settings/updates-maintenance", "card-system-update"],
  ])("shows the dedicated settings panel for %s", (route, testId) => {
    path(route);
    render(<QueryClientProvider client={new QueryClient()}><SystemSettings /></QueryClientProvider>);
    expect(screen.getByTestId(testId)).toBeTruthy();
    expect(screen.queryByTestId("card-asset-settings")).toBeNull();
    expect(screen.queryByTestId("card-access-governance-settings")).toBeNull();
    expect(screen.queryByTestId("card-project-risk-reminders")).toBeNull();
    expect(screen.queryByTestId("card-dangerous-operations")).toBeNull();
  });

  it("sends the safe default flags with password confirmation and displays the server summary", async () => {
    mocks.request.mockResolvedValue({ json: async () => ({ message: "Selected records cleared; all accounts kept." }) });
    openDialog();
    expect((screen.getByTestId("button-confirm-clear") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("input-confirm-password"), { target: { value: "test-only-password" } });
    fireEvent.click(screen.getByTestId("button-confirm-clear"));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("POST", "/api/system/clear-data", {
      confirmPassword: "test-only-password", options: { keepUsers: true, keepEmployees: false, keepAssets: false },
    }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Selected records cleared; all accounts kept." })));
  });
  it("sends chosen options and keeps the dialog open when the transaction fails", async () => {
    mocks.request.mockRejectedValue(new Error("No changes were committed"));
    openDialog();
    fireEvent.change(screen.getByLabelText("User accounts"), { target: { value: "false" } });
    fireEvent.change(screen.getByLabelText("Employees"), { target: { value: "true" } });
    fireEvent.change(screen.getByLabelText("Reset scope"), { target: { value: "true" } });
    fireEvent.change(screen.getByTestId("input-confirm-password"), { target: { value: "test-only-password" } });
    fireEvent.click(screen.getByTestId("button-confirm-clear"));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("POST", "/api/system/clear-data", {
      confirmPassword: "test-only-password", options: { keepUsers: false, keepEmployees: true, keepAssets: true },
    }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "No changes were committed" })));
    expect(screen.getByTestId("dialog-clear-data")).toBeTruthy();
    expect((screen.getByLabelText("Reset scope") as HTMLSelectElement).value).toBe("true");
  });
});
