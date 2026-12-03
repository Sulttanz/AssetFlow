import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import DropdownManagement from "./dropdown-management";

const mocks = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useMutation: () => ({ mutate: mocks.mutate, isPending: false }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => {
    const group = queryKey[1] ?? queryKey[0].split("/").at(-1);
    return { data: group === "assetCategory"
      ? [{ id: "eu", value: "End-User Computing", category: "assetCategory", label: "End-User Computing", isSystem: true, isActive: true }]
      : group === "assetType"
        ? [
          { id: "laptop", value: "laptop", label: "Laptop", category: "assetType", parentValue: "End-User Computing", isSystem: true, isActive: true, description: "Portable employee computers" },
          { id: "kiosk", value: "kiosk", label: "Custom kiosk", category: "assetType", parentValue: null, isSystem: false, isActive: true, description: "Reception terminals" },
        ]
        : group === "server_purpose"
          ? [{ id: "database-purpose", value: "database", label: "Database", category: "server_purpose", isSystem: true, isActive: true }]
        : [] };
  },
}));
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); mocks.mutate.mockReset(); document.documentElement.dir = "ltr"; });

describe("governed Dropdown Management", () => {
  it.each(["ltr", "rtl"])("filters groups/options, exposes parent scope, and protects built-ins in %s", direction => {
    document.documentElement.dir = direction;
    render(<DropdownManagement />);
    fireEvent.change(screen.getByRole("textbox", { name: "Search reference groups" }), { target: { value: "Asset Types" } });
    expect(screen.queryByTestId("group-paymentTerms")).toBeNull();
    fireEvent.click(screen.getByTestId("group-assetType"));
    expect(screen.getByText("Portable employee computers")).not.toBeNull();
    expect((screen.getByRole("button", { name: "Delete Laptop" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("End-User Computing")).not.toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Search dropdown options" }), { target: { value: "Reception" } });
    expect(screen.queryByText("Portable employee computers")).toBeNull();
    expect(screen.getByText("Custom kiosk")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete Custom kiosk" }));
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete value" }));
    expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ id: "kiosk" }));
  });

  it("adds a type in the selected group with its searched parent category", async () => {
    const user = userEvent.setup();
    render(<DropdownManagement />);
    await user.click(screen.getByTestId("group-assetType"));
    await user.click(screen.getByTestId("button-add-option"));
    fireEvent.change(screen.getByTestId("input-value"), { target: { value: "terminal" } });
    fireEvent.change(screen.getByTestId("input-label"), { target: { value: "Terminal" } });
    await user.click(screen.getByRole("button", { name: "Add value" }));
    expect(await screen.findByText("Select a parent asset category for the new type.")).not.toBeNull();
    expect(mocks.mutate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("combobox", { name: "Parent asset category" }));
    await user.type(await screen.findByPlaceholderText("Search asset categories…"), "End-User");
    await user.click(await screen.findByRole("option", { name: "End-User Computing" }));
    await user.click(screen.getByRole("button", { name: "Add value" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      category: "assetType", value: "terminal", parentValue: "End-User Computing",
    })));
  });

  it("allows label/description edits but locks built-in identity and parent", () => {
    render(<DropdownManagement />);
    fireEvent.click(screen.getByTestId("group-assetType"));
    fireEvent.click(screen.getByRole("button", { name: "Edit Laptop" }));
    expect((screen.getByTestId("input-value") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("input-label") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByRole("combobox", { name: "Parent asset category" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows seeded server purposes and allows safe availability management", () => {
    render(<DropdownManagement />);
    fireEvent.click(screen.getByTestId("group-server_purpose"));
    expect(screen.getByText("Database")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Database" }));
    expect((screen.getByRole("switch", { name: "Active" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
