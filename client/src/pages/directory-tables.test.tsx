import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import Departments from "./departments";
import Locations from "./locations";
import { applyMobileTableLayout } from "@/lib/mobile-table-layout";
import { LanguageProvider } from "@/hooks/use-language";

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), toast: vi.fn(), mutationOptions: [] as any[] }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@tanstack/react-query", async original => ({
  ...await original<typeof import("@tanstack/react-query")>(),
  useMutation: (options: any) => {
    mocks.mutationOptions.push(options);
    return { mutate: mocks.mutate, isPending: false };
  },
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    isLoading: false,
    data: queryKey[0] === "/api/departments"
      ? [{ id: "dept-1", name: "IT Operations", code: "IT-OPS", description: "Data center engineering", costCenter: "CC-IT", managerId: "emp-1", locationId: "loc-1", employeeCount: 3, assetCount: 5 }]
      : queryKey[0] === "/api/locations"
         ? Array.from({ length: 40 }, (_, index) => ({
           id: `loc-${index + 1}`, name: index ? `Office ${index + 1}` : "Riyadh HQ", code: `LOC-${index + 1}`, city: "Riyadh",
           address: index === 0 ? "King Fahd Road" : undefined, notes: index === 1 ? "فرع جدة" : undefined,
           managerId: index === 0 ? "emp-1" : undefined, departmentCount: 2, assetCount: 4,
         }))
        : [{ id: "emp-1", firstName: "Avery", lastName: "Morgan", employeeId: "EMP-001", position: "Manager" }],
  }),
}));

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup(); mocks.mutate.mockReset(); mocks.toast.mockReset(); mocks.mutationOptions.length = 0; document.documentElement.dir = "ltr";
  document.documentElement.lang = "en"; delete document.documentElement.dataset.theme;
  localStorage.removeItem("assetflow-language");
});

describe("directory row views", () => {
  it.each(["ltr", "rtl"])("keeps Departments as semantic scrollable rows and searches locations in %s", async direction => {
    document.documentElement.dir = direction;
    render(<Departments />);
    const table = screen.getByRole("table", { name: "Departments" }) as HTMLTableElement;
    applyMobileTableLayout(table);
    expect(table.dataset.mobileCards).toBe("false");
    expect(table.parentElement?.className).toContain("overflow-x-auto");
    expect(within(table).getByText("IT Operations")).not.toBeNull();
    expect(within(table).getByText("Riyadh HQ")).not.toBeNull();
    expect(within(table).getByRole("button", { name: /edit/i })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add Department" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Select department location" }));
    fireEvent.change(await screen.findByPlaceholderText("Search locations..."), { target: { value: "LOC-35" } });
    fireEvent.click(await screen.findByRole("option", { name: /Office 35/ }));
    expect(screen.getByRole("combobox", { name: "Select department location" }).textContent).toContain("Office 35");
    fireEvent.change(screen.getByLabelText("Department Name"), { target: { value: "New department" } });
    fireEvent.click(screen.getByRole("button", { name: "Create Department" }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ name: "New department", locationId: "loc-35" })));
  });

  it("renders Locations as rows with accessible actions and the manager combobox", () => {
    render(<Locations />);
    const table = screen.getByRole("table", { name: "Locations" }) as HTMLTableElement;
    applyMobileTableLayout(table);
    expect(table.dataset.mobileCards).toBe("false");
    expect(within(table).getByText("Riyadh HQ")).not.toBeNull();
    const firstRow = screen.getByTestId("row-location-loc-1");
    fireEvent.click(within(firstRow).getByRole("button", { name: /edit/i }));
    expect(screen.getByRole("heading", { name: "Edit Location" })).not.toBeNull();
    expect(screen.getByRole("combobox", { name: "Select location manager" })).not.toBeNull();
  });
  it.each([
    {
      Component: Locations,
      name: "locations",
      id: "loc-1",
      row: "row-location-loc-1",
      dependencyMessage: "This location is still linked to assets. Reassign or remove those links before deleting it.",
      forbiddenMessage: "You do not have permission to delete this location.",
    },
    {
      Component: Departments,
      name: "departments",
      id: "dept-1",
      row: "row-department-dept-1",
      dependencyMessage: "This department is still linked to assets, purchase orders, budgets, or other records. Reassign or remove those links before deleting it.",
      forbiddenMessage: "You do not have permission to delete this department.",
    },
  ])("$name shows a useful message when a linked record prevents deletion", ({ Component, id, row, dependencyMessage }) => {
    render(<Component />);
    fireEvent.click(within(screen.getByTestId(row)).getByRole("button", { name: /delete/i }));
    expect(mocks.mutate).toHaveBeenCalledWith(id);
    mocks.mutationOptions.at(-1)?.onError?.(new Error(`409: ${JSON.stringify({ message: dependencyMessage })}`));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Error",
      description: dependencyMessage,
      variant: "destructive",
    }));
  });
  it.each([
    {
      Component: Locations,
      name: "locations",
      row: "row-location-loc-1",
      forbiddenMessage: "You do not have permission to delete this location.",
    },
    {
      Component: Departments,
      name: "departments",
      row: "row-department-dept-1",
      forbiddenMessage: "You do not have permission to delete this department.",
    },
  ])("$name explains when the user is not allowed to delete", ({ Component, row, forbiddenMessage }) => {
    render(<Component />);
    fireEvent.click(within(screen.getByTestId(row)).getByRole("button", { name: /delete/i }));
    mocks.mutationOptions.at(-1)?.onError?.(new Error("403: Forbidden"));
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
      description: forbiddenMessage,
      variant: "destructive",
    }));
  });
  it.each([
    ["  RIYADH   hq ", "loc-1"], ["LOC-35", "loc-35"], ["king fahd", "loc-1"],
    ["فرع جدة", "loc-2"], ["AVERY MORGAN", "loc-1"], ["EMP-001", "loc-1"],
  ])("searches location fields and resolved managers for %s across all pages", (query, id) => {
    render(<Locations />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search locations" }), { target: { value: query } });
    expect(screen.getByTestId(`row-location-${id}`)).not.toBeNull();
    expect(screen.getByRole("status").textContent).toBe("1 of 40 records");
  });
  it.each(["IT-OPS", "engineering", "CC-IT", "Riyadh HQ", "LOC-1", "MORGAN", "EMP-001"])(
    "searches departments and real related labels for %s", query => {
      render(<Departments />);
      fireEvent.change(screen.getByRole("searchbox", { name: "Search departments" }), { target: { value: query } });
      const row = screen.getByTestId("row-department-dept-1");
      expect(within(row).getByText("Riyadh HQ")).not.toBeNull();
      expect(within(row).getByText("Avery Morgan")).not.toBeNull();
      expect(screen.getByRole("status").textContent).toBe("1 of 1 records");
    });
  it.each([
    { Component: Locations, name: "locations", id: "loc-1", row: "row-location-loc-1", add: "Add Location" },
    { Component: Departments, name: "departments", id: "dept-1", row: "row-department-dept-1", add: "Add Department" },
  ])("clears unmatched $name searches without losing row actions or showing a create-first prompt", ({ Component, name, id, row, add }) => {
    render(<Component />);
    const input = screen.getByRole("searchbox", { name: `Search ${name}` });
    fireEvent.change(input, { target: { value: "no-such-record" } });
    expect(screen.queryByTestId(row)).toBeNull();
    expect(screen.getByText(`No ${name} match your search.`)).not.toBeNull();
    expect(screen.getByRole("button", { name: add })).not.toBeNull();
    expect(screen.queryByTestId(`button-add-first-${name === "locations" ? "location" : "department"}`)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect((input as HTMLInputElement).value).toBe("");
    const restored = screen.getByTestId(row);
    fireEvent.click(within(restored).getByRole("button", { name: /delete/i }));
    expect(mocks.mutate).toHaveBeenCalledWith(id);
    fireEvent.click(within(restored).getByRole("button", { name: /edit/i }));
    expect(screen.getByRole("heading", { name: `Edit ${name === "locations" ? "Location" : "Department"}` })).not.toBeNull();
  });
  it("returns to the first location page when searching and clearing from a later page", () => {
    render(<Locations />);
    fireEvent.click(screen.getByText("4", { selector: "a" }));
    expect(screen.getByTestId("row-location-loc-31")).not.toBeNull();
    const input = screen.getByRole("searchbox", { name: "Search locations" });
    fireEvent.change(input, { target: { value: "Riyadh HQ" } });
    expect(screen.getByTestId("row-location-loc-1")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByTestId("row-location-loc-1")).not.toBeNull();
    expect(screen.queryByTestId("row-location-loc-31")).toBeNull();
  });
  it.each(["daylight", "hybrid-navy", "midnight"])("localizes Arabic search and retains scroll-table markup under %s tokens", theme => {
    localStorage.setItem("assetflow-language", "ar");
    document.documentElement.dataset.theme = theme;
    render(<LanguageProvider><Locations /></LanguageProvider>);
    expect(document.documentElement.dir).toBe("rtl");
    const input = screen.getByRole("searchbox", { name: "البحث في المواقع" });
    expect(input.className).toContain("ps-9");
    expect(input.className).toContain("text-start");
    fireEvent.change(input, { target: { value: "not found" } });
    expect(screen.getByText("لا توجد مواقع تطابق بحثك.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "مسح البحث" }));
    const table = screen.getByRole("table", { name: "Locations" }) as HTMLTableElement;
    applyMobileTableLayout(table);
    expect(table.dataset.mobileCards).toBe("false");
    expect(table.parentElement?.className).toContain("overflow-x-auto");
    expect(screen.getByTestId("row-location-loc-1")).not.toBeNull();
  });
  it("localizes department search and no-match guidance in Arabic", () => {
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><Departments /></LanguageProvider>);
    const input = screen.getByRole("searchbox", { name: "البحث في الأقسام" });
    fireEvent.change(input, { target: { value: "غير موجود" } });
    expect(screen.getByText("لا توجد أقسام تطابق بحثك.")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "مسح البحث" }));
    expect(screen.getByTestId("row-department-dept-1")).not.toBeNull();
  });
});
