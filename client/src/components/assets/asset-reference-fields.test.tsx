import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import AssetForm from "./asset-form";
import type { Asset } from "@shared/schema";

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  toast: vi.fn(),
  invalidateQueries: vi.fn().mockResolvedValue(undefined),
  runMutationSuccess: false,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: vi.fn(),
  queryClient: { invalidateQueries: mocks.invalidateQueries },
}));
vi.mock("./software-seat-allocations", () => ({ default: () => null }));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useMutation: (options: { onSuccess?: (...args: any[]) => unknown }) => ({
    mutate: (...args: unknown[]) => {
      mocks.mutate(...args);
      if (mocks.runMutationSuccess) void options.onSuccess?.();
    },
    isPending: false,
  }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: ({
      "/api/settings/asset_id_generation_mode": { value: "manual" },
      "/api/dropdowns/options/assetCategory": [
        { id: "eu", value: " end-user computing ", label: "End-User Computing" },
        { id: "dc", value: "Data Center & Compute", label: "Data Center & Compute" },
      ],
      "/api/dropdowns/options/assetType": [
        { id: "laptop", value: "laptop", label: "Laptop", parentValue: "End-User Computing" },
        { id: "server", value: "server", label: "Server", parentValue: "Data Center & Compute" },
        { id: "kiosk", value: "kiosk", label: "Custom kiosk", parentValue: null },
      ],
      "/api/dropdowns/options/status": [{ id: "available", value: "available", label: "Available / In Stock" }],
      "/api/dropdowns/options/assetCondition": [{ id: "good", value: "good", label: "Good" }, { id: "new", value: "new", label: "New" }],
    } as Record<string, unknown>)[queryKey[0]] ?? [],
  }),
}));

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  mocks.mutate.mockReset();
  mocks.toast.mockReset();
  mocks.invalidateQueries.mockReset().mockResolvedValue(undefined);
  mocks.runMutationSuccess = false;
  vi.mocked(HTMLElement.prototype.scrollIntoView).mockClear();
  document.documentElement.dir = "ltr";
});
const open = async (testId: string) => {
  fireEvent.keyDown(screen.getByTestId(testId), { key: "ArrowDown" });
  return screen.findByRole("listbox");
};

describe("managed asset reference fields", () => {
  it("resolves differently cased/spaced parent identities to the preserved category value", async () => {
    const user = userEvent.setup();
    render(<AssetForm onCancel={vi.fn()} onSuccess={vi.fn()} />);
    fireEvent.change(screen.getByTestId("input-name"), { target: { value: "Portable asset" } });
    fireEvent.change(screen.getByTestId("input-asset-id"), { target: { value: "PORTABLE-001" } });
    await user.click(within(await open("select-category")).getByRole("option", { name: "End-User Computing" }));
    const types = await open("select-type");
    expect(within(types).queryByRole("option", { name: "Server" })).toBeNull();
    await user.click(within(types).getByRole("option", { name: "Laptop" }));
    expect(screen.getByTestId("select-category").textContent).toContain("End-User Computing");
    await user.click(screen.getByTestId("button-submit"));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "laptop", category: " end-user computing ",
    })));
  });
  it.each(["ltr", "rtl"])("filters linked types without excluding legacy types and submits selected references in %s", async direction => {
    document.documentElement.dir = direction;
    const user = userEvent.setup();
    render(<AssetForm onCancel={vi.fn()} onSuccess={vi.fn()} />);
    fireEvent.change(screen.getByTestId("input-name"), { target: { value: "Managed asset" } });
    fireEvent.change(screen.getByTestId("input-asset-id"), { target: { value: "MANAGED-001" } });
    const categories = await open("select-category");
    await user.click(within(categories).getByRole("option", { name: "Data Center & Compute" }));
    const types = await open("select-type");
    expect(within(types).queryByRole("option", { name: "Laptop" })).toBeNull();
    expect(within(types).getByRole("option", { name: "Custom kiosk" })).not.toBeNull();
    await user.click(within(types).getByRole("option", { name: "Server" }));
    const conditions = await open("select-condition");
    await user.click(within(conditions).getByRole("option", { name: "New" }));
    await user.click(screen.getByTestId("button-submit"));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "server", category: "Data Center & Compute", assetCondition: "new", condition: "new",
    })));
  });

  it("keeps unknown saved values and does not rewrite a distinct legacy condition on unrelated saves", async () => {
    const asset = { id: "legacy", assetTag: "LEGACY-001", name: "Legacy device", type: "legacy-type", category: "Old category", status: "old-status", condition: "old-condition", assetCondition: "old-assessment" } as Asset;
    render(<AssetForm asset={asset} onCancel={vi.fn()} onSuccess={vi.fn()} />);
    expect(screen.getByTestId("select-category").textContent).toContain("Old category");
    expect(screen.getByTestId("select-type").textContent).toContain("legacy-type");
    expect(screen.getByTestId("select-status").textContent).toContain("old-status");
    expect(screen.getByTestId("select-condition").textContent).toContain("old-assessment");
    fireEvent.click(screen.getByTestId("button-submit"));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      type: "legacy-type", category: "Old category", status: "old-status", condition: "old-condition", assetCondition: "old-assessment",
    })));
  });

  it("saves legacy categories and missing technical/acquisition fields through the update flow", async () => {
    const user = userEvent.setup();
    const asset = {
      id: "legacy",
      assetTag: "LEGACY-001",
      name: "Legacy laptop",
      type: "laptop",
      category: "Legacy value — Infrastructure",
      status: "available",
      manufacturer: "",
      model: "",
      processor: "",
      ram: "",
      storage: "",
      acquisitionDate: null,
      backupStatus: "yes",
    } as Asset;
    mocks.runMutationSuccess = true;
    render(<AssetForm asset={asset} onCancel={vi.fn()} onSuccess={vi.fn()} />);

    expect(screen.getByTestId("select-category").textContent).toContain("Legacy value — Infrastructure");
    expect(screen.getByTestId("select-category").textContent).not.toContain("Legacy value — Legacy value");
    fireEvent.change(screen.getByTestId("input-manufacturer"), { target: { value: "Example Maker" } });
    fireEvent.change(screen.getByTestId("input-model"), { target: { value: "Model X" } });
    fireEvent.change(screen.getByTestId("input-processor"), { target: { value: "CPU 8-core" } });
    fireEvent.change(screen.getByTestId("input-ram"), { target: { value: "32 GB" } });
    fireEvent.change(screen.getByTestId("input-storage"), { target: { value: "1 TB SSD" } });

    await user.click(screen.getByRole("tab", { name: "Financial" }));
    fireEvent.change(screen.getByTestId("input-acquisition-date"), { target: { value: "2024-04-15" } });
    await user.click(screen.getByTestId("button-submit"));

    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      category: "Legacy value — Infrastructure",
      manufacturer: "Example Maker",
      model: "Model X",
      processor: "CPU 8-core",
      ram: "32 GB",
      storage: "1 TB SSD",
      acquisitionDate: "2024-04-15",
    })));
    await waitFor(() => expect(mocks.invalidateQueries).toHaveBeenCalledWith(expect.objectContaining({
      queryKey: ["/api/reports/missing-data"],
      refetchType: "all",
    })));
  });

  it("shows a validation toast and scrolls to the first invalid field", async () => {
    render(<AssetForm onCancel={vi.fn()} onSuccess={vi.fn()} />);
    fireEvent.change(screen.getByTestId("input-asset-id"), { target: { value: "VALID-001" } });
    fireEvent.click(screen.getByTestId("button-submit"));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Please correct the highlighted field",
      variant: "destructive",
    })));
    await waitFor(() => expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled());
    expect(mocks.mutate).not.toHaveBeenCalled();
  });
});
