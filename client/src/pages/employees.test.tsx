import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Employees from "./employees";
import { applyMobileTableLayout } from "@/lib/mobile-table-layout";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  employees: [] as Record<string, unknown>[],
  mutations: [] as ReturnType<typeof vi.fn>[],
}));

vi.mock("wouter", () => ({ useLocation: () => ["/employees", mocks.navigate] }));
vi.mock("@tanstack/react-query", async importOriginal => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: () => ({ data: mocks.employees, isLoading: false }),
    useMutation: () => {
      const mutate = vi.fn();
      mocks.mutations.push(mutate);
      return { mutate, isPending: false };
    },
  };
});
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { permissions: ["employee_update", "employee_delete"] } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/layout/header", () => ({
  default: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <header><h1>{title}</h1>{children}</header>
  ),
}));
vi.mock("@/components/employees/employee-form", () => ({ default: () => null }));
vi.mock("@/components/employees/employee-offboarding-dialog", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  mocks.navigate.mockReset();
  mocks.employees = [];
  mocks.mutations = [];
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
  document.documentElement.dir = "ltr";
  document.documentElement.lang = "en";
  delete document.documentElement.dataset.theme;
});

describe("Employees page import action", () => {
  it("opens the employee-only validated import flow", () => {
    render(<Employees />);
    fireEvent.click(screen.getByRole("button", { name: "Import Employees" }));
    expect(mocks.navigate).toHaveBeenCalledWith("/import?module=employees");
  });

  it.each(
    [375, 768, 1024].flatMap(width =>
      ["ltr", "rtl"].flatMap(direction =>
        ["daylight", "hybrid-navy", "midnight"].map(theme => ({ width, direction, theme })),
      ),
    ),
  )("keeps employee rows readable and tappable at $width px in $direction with $theme", ({ width, direction, theme }) => {
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    document.documentElement.dir = direction;
    document.documentElement.dataset.theme = theme;
    const longEmployeeId = "SAMPLE-COMPREHENSIVE-EMPLOYEE-0000000001";
    const longFirstName = "AveryAlexandriaInternational";
    const longLastName = "MorganFamilyNameForMobileWrapping";
    mocks.employees = [{
      id: "employee-1",
      employeeId: longEmployeeId,
      firstName: longFirstName,
      lastName: longLastName,
      email: null,
      mobile: "+1 555 0101",
      phone: null,
      department: "Operations",
      departmentDetails: { name: "Operations" },
      position: "Service Analyst",
      locationDetails: { name: "Main Office" },
      startDate: "2025-02-15",
      status: "active",
      offboardedDate: null,
      offboardedReason: null,
    }];

    render(<Employees />);
    const row = screen.getByTestId("employee-row-employee-1");
    const table = row.closest("table");
    expect(table).not.toBeNull();
    applyMobileTableLayout(table!);
    expect(table?.dataset.mobileCards).toBe("true");
    expect(screen.getByTestId("employee-id-employee-1").getAttribute("data-mobile-label")).toBe("Employee ID");
    expect(screen.getByTestId("employee-id-employee-1").textContent).toContain(longEmployeeId);
    expect(screen.getByTestId("employee-id-employee-1").className).toContain("break-all");
    expect(screen.getByTestId("employee-name-employee-1").textContent).toContain(`${longFirstName} ${longLastName}`);
    expect(screen.getByTestId("employee-name-employee-1").className).toContain("break-words");
    expect(row.textContent).toContain("Service Analyst");
    expect(row.className).not.toMatch(/(?:^|\s)(?:[a-z]+:)?h-(?:8|9|10|11|12)(?:\s|$)/);

    fireEvent.click(screen.getByTestId("employee-id-employee-1"));
    expect(screen.getByTestId("employee-details-dialog")).not.toBeNull();
    expect(screen.getByRole("heading", { name: `${longFirstName} ${longLastName}` })).not.toBeNull();
    expect(screen.getByTestId("employee-details-dialog").textContent).toContain("Service Analyst");

    Object.defineProperty(window, "innerWidth", { configurable: true, value: previousWidth });
  });

  it("keeps employee action taps separate from opening the row details", () => {
    mocks.employees = [{
      id: "employee-action",
      employeeId: "EMP-ACTION",
      firstName: "Avery",
      lastName: "Morgan",
      email: null,
      department: "Operations",
      position: "Service Analyst",
      status: "active",
    }];

    render(<Employees />);
    fireEvent.click(screen.getByTestId("edit-employee-employee-action"));
    expect(screen.queryByTestId("employee-details-dialog")).toBeNull();
  });

  it.each(["Enter", " "])("opens employee details when the focused row receives %s", key => {
    mocks.employees = [{
      id: "employee-keyboard",
      employeeId: "EMP-KEYBOARD",
      firstName: "Avery",
      lastName: "Morgan",
      email: null,
      department: "Operations",
      position: "Service Analyst",
      status: "active",
    }];

    render(<Employees />);
    const row = screen.getByTestId("employee-row-employee-keyboard");
    expect(row.getAttribute("tabindex")).toBe("0");
    expect(row.getAttribute("aria-label")).toBe("View details for Avery Morgan");
    fireEvent.keyDown(row, { key });

    expect(screen.getByTestId("employee-details-dialog")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Avery Morgan" })).not.toBeNull();
  });

  it("requires a written justification before bulk force-archive", () => {
    mocks.employees = [
      { id: "employee-1", employeeId: "EMP-1", firstName: "Avery", lastName: "Morgan", email: null, department: "IT", position: "Analyst", status: "active" },
      { id: "employee-2", employeeId: "EMP-2", firstName: "Sam", lastName: "Lee", email: null, department: "IT", position: "Engineer", status: "active" },
    ];

    render(<Employees />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all filtered employees" }));
    expect(screen.getByText("2 employees selected")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Force Archive Selected" }));
    expect(screen.getByRole("heading", { name: "Force archive selected employees?" })).not.toBeNull();
    expect(screen.getByText(/Employee records, accounts, custody, tickets, and audit links remain intact/)).not.toBeNull();
    fireEvent.change(screen.getByLabelText("Force-archive justification"), { target: { value: "Approved by HR for the test." } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm Force Archive" }));
    expect(mocks.mutations.some(mutation =>
      mutation.mock.calls.some(([ids]) => JSON.stringify(ids) === JSON.stringify(["employee-1", "employee-2"])),
    )).toBe(true);
  });

  it("keeps legacy inactive, archived, and offboarded employees out of Active and in history", async () => {
    mocks.employees = [
      { id: "active", employeeId: "EMP-A", firstName: "Active", lastName: "Person", position: "Analyst", status: "active", offboardedDate: null },
      { id: "disabled", employeeId: "EMP-D", firstName: "Disabled", lastName: "Person", position: "Analyst", status: "disabled", offboardedDate: "2026-05-01", offboardedReason: "Left company" },
      { id: "archived", employeeId: "EMP-X", firstName: "Archived", lastName: "Person", position: "Analyst", status: "archived", offboardedDate: "2026-05-02" },
      { id: "legacy", employeeId: "EMP-I", firstName: "Legacy", lastName: "Inactive", position: "Analyst", status: "inactive" },
      { id: "dated", employeeId: "EMP-O", firstName: "Date", lastName: "Only", position: "Analyst", status: "active", offboardedDate: "2026-05-03" },
      { id: "offboarding", employeeId: "EMP-OB", firstName: "Current", lastName: "Offboarding", position: "Analyst", status: "offboarding" },
    ];

    render(<Employees />);
    expect(screen.getByTestId("employee-row-active")).not.toBeNull();
    expect(screen.getByTestId("employee-name-active").textContent).toContain("Active Person");
    expect(screen.queryByTestId("employee-row-disabled")).toBeNull();
    const activeTab = screen.getByRole("tab", { name: /Active Employees/ });
    activeTab.focus();
    fireEvent.keyDown(activeTab, { key: "ArrowRight", code: "ArrowRight" });
    await waitFor(() => expect(screen.getByRole("tab", { name: /Disabled \/ Offboarding History/ }).getAttribute("data-state")).toBe("active"));
    expect(screen.getByTestId("employee-row-disabled")).not.toBeNull();
    expect(screen.getByTestId("employee-row-archived")).not.toBeNull();
    expect(screen.getByTestId("employee-row-legacy")).not.toBeNull();
    expect(screen.getByTestId("employee-row-dated")).not.toBeNull();
    expect(screen.getByTestId("employee-name-disabled").textContent).toContain("Disabled Person");
    expect(screen.getByTestId("employee-row-offboarding").textContent).toContain("Current Offboarding");
    expect(screen.getByTestId("employee-row-offboarding").textContent).toContain("Offboarding");
    expect(screen.getByTestId("employee-row-disabled").textContent).toContain("Offboarded");
    expect(screen.getByText("Archived")).not.toBeNull();
    expect(screen.getByText("Since 03-05-2026")).not.toBeNull();
  });

  it("keeps restored employees active and exposes checklist resume for archived employees", async () => {
    mocks.employees = [
      {
        id: "restored",
        employeeId: "EMP-RESTORED",
        firstName: "Restored",
        lastName: "Employee",
        position: "Analyst",
        status: "active",
        offboardedDate: "2026-05-02",
        offboardedReason: "Previous departure",
        reactivatedAt: "2026-06-01T00:00:00.000Z",
      },
      {
        id: "archived",
        employeeId: "EMP-ARCHIVED",
        firstName: "Archived",
        lastName: "Employee",
        position: "Analyst",
        status: "archived",
        offboardedDate: "2026-05-03",
      },
    ];
    render(<Employees />);
    expect(screen.getByTestId("employee-row-restored")).not.toBeNull();
    expect(screen.queryByTestId("employee-row-archived")).toBeNull();
    const activeTab = screen.getByRole("tab", { name: /Active Employees/ });
    activeTab.focus();
    fireEvent.keyDown(activeTab, { key: "ArrowRight", code: "ArrowRight" });
    await waitFor(() => expect(screen.getByTestId("employee-row-archived")).not.toBeNull());
    const resumeButton = screen.getByTestId("offboard-employee-archived");
    expect(resumeButton.getAttribute("title")).toBe("Start / Resume Offboarding Checklist");
    fireEvent.click(resumeButton);
  });
});
