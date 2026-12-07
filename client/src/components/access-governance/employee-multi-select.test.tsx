import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmployeeMultiSelect, type EmployeeChoice } from "./employee-multi-select";

const employees: EmployeeChoice[] = Array.from({ length: 120 }, (_, index) => ({
  id: `employee-${index + 1}`,
  employeeId: `EMP-${String(index + 1).padStart(4, "0")}`,
  firstName: index === 99 ? "Maha" : `Employee${index + 1}`,
  lastName: "Test",
  email: index === 99 ? "maha@example.test" : `employee${index + 1}@example.test`,
  department: index === 99 ? "Finance" : "IT",
}));

const t = (key: string) => key;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("EmployeeMultiSelect", () => {
  it("searches by employee code, email, and department and keeps selected chips removable", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <EmployeeMultiSelect
        employees={employees}
        selectedIds={[]}
        onChange={onChange}
        direction="ltr"
        t={t}
      />,
    );

    const search = screen.getByRole("textbox", { name: "Search employees" });
    await user.type(search, "maha@example.test");
    const mahaCheckbox = screen.getByRole("checkbox", { name: /Maha Test/ }) as HTMLInputElement;
    expect(screen.queryByRole("checkbox", { name: /Employee1 Test/ })).toBeNull();
    await user.click(mahaCheckbox);
    expect(onChange).toHaveBeenCalledWith(["employee-100"]);

    rerender(
      <EmployeeMultiSelect
        employees={employees}
        selectedIds={["employee-100"]}
        onChange={onChange}
        direction="rtl"
        t={t}
      />,
    );
    const chipList = screen.getByRole("list", { name: "Selected employees" });
    expect(within(chipList).getByText("Maha Test")).toBeTruthy();
    fireEvent.click(within(chipList).getByRole("button", { name: "Remove employee Maha Test" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("renders no more than 50 matches and prevents selections beyond 25", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const selectedIds = employees.slice(0, 25).map(employee => employee.id).filter((id): id is string => typeof id === "string");
    render(
      <EmployeeMultiSelect
        employees={employees}
        selectedIds={selectedIds}
        onChange={onChange}
        t={t}
      />,
    );

    expect(screen.getByText("25/25")).toBeTruthy();
    expect(screen.getAllByRole("checkbox")).toHaveLength(50);
    expect(screen.getByText("Showing the first 50 matches. Keep typing to narrow the list.")).toBeTruthy();

    await user.type(screen.getByRole("textbox", { name: "Search employees" }), "EMP-0026");
    expect((screen.getByRole("checkbox", { name: /Employee26 Test/ }) as HTMLInputElement).disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: /Employee26 Test/ }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
