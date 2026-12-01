import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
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
afterEach(() => { cleanup(); vi.clearAllMocks(); });
function openDialog() {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><SystemSettings /></QueryClientProvider>);
  fireEvent.click(screen.getByTestId("button-clear-data"));
}
describe("System Settings reset API wiring", () => {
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
