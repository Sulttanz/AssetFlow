import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SystemSettings from "./system-settings";

const mocks = vi.hoisted(() => ({ request: vi.fn(), toast: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: (...args: unknown[]) => mocks.request(...args),
  queryClient: { invalidateQueries: (...args: unknown[]) => mocks.invalidate(...args) },
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/use-auth", () => ({ useHasPermission: () => true }));
vi.mock("@tanstack/react-query", async importOriginal => ({
  ...await importOriginal<typeof import("@tanstack/react-query")>(),
  useQuery: () => ({ data: undefined, isLoading: false }),
}));
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
function openDialog() {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><SystemSettings /></QueryClientProvider>);
  fireEvent.click(screen.getByTestId("button-clear-data"));
}
describe("System Settings reset API wiring", () => {
  it("defaults project risk reminders to 30 days and validates the configured lead time", async () => {
    mocks.request.mockResolvedValue({ json: async () => ({}) });
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><SystemSettings /></QueryClientProvider>);

    const leadDays = screen.getByTestId("input-risk-review-reminder-lead-days") as HTMLInputElement;
    expect(leadDays.value).toBe("30");
    fireEvent.change(screen.getByTestId("input-asset-prefix"), { target: { value: "AST" } });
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

    fireEvent.change(screen.getByTestId("input-asset-prefix"), { target: { value: "AST" } });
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
