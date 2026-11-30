import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RESET_OPTIONS } from "@shared/system-data-reset";
import { SystemResetOptions } from "./system-reset-options";

const language = vi.hoisted(() => ({ value: "en" }));
vi.mock("@/hooks/use-language", () => ({ useLanguage: () => ({ language: language.value }) }));
function Harness({ disabled = false }: { disabled?: boolean }) {
  const [value, setValue] = useState({ ...DEFAULT_RESET_OPTIONS });
  return <><SystemResetOptions value={value} onChange={setValue} disabled={disabled} />
    <div data-testid="options">{JSON.stringify(value)}</div></>;
}
afterEach(() => { cleanup(); language.value = "en"; });
describe("Clear data options", () => {
  it("keeps users by default and explains full-reset employee and asset deletion", () => {
    render(<Harness />);
    expect((screen.getByLabelText("User accounts") as HTMLSelectElement).value).toBe("true");
    expect(screen.getByRole("status").textContent).toContain("All accounts and their roles are kept");
    expect(screen.getByRole("status").textContent).toContain("Employees are removed");
    expect(screen.getByRole("status").textContent).toContain("Operational records, projects, assets");
  });
  it("changes each flag independently and explains the retained administrator and limited inventory reset", () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("User accounts"), { target: { value: "false" } });
    fireEvent.change(screen.getByLabelText("Employees"), { target: { value: "true" } });
    fireEvent.change(screen.getByLabelText("Reset scope"), { target: { value: "true" } });
    expect(JSON.parse(screen.getByTestId("options").textContent!)).toEqual({ keepUsers: false, keepEmployees: true, keepAssets: true });
    expect(screen.getByRole("status").textContent).toContain("your signed-in account is kept");
    expect(screen.getByRole("status").textContent).toContain("Inventory and other workspaces stay intact");
    expect(screen.getByRole("status").textContent).toContain("Employee directory records are kept");
    expect(screen.getByRole("status").textContent).toContain("protected dropdowns");
  });
  it("disables all choices while a reset is running", () => {
    render(<Harness disabled />);
    for (const select of screen.getAllByRole("combobox")) expect((select as HTMLSelectElement).disabled).toBe(true);
  });
  it("renders translated, direction-aware controls in Arabic", () => {
    language.value = "ar";
    render(<Harness />);
    expect(screen.getByLabelText("حسابات المستخدمين").closest("[dir]")?.getAttribute("dir")).toBe("rtl");
    expect(screen.getByRole("status").textContent).toContain("تُحفظ جميع الحسابات");
    fireEvent.change(screen.getByLabelText("نطاق إعادة التعيين"), { target: { value: "true" } });
    expect(screen.getByRole("status").textContent).toContain("تصبح الأصول متاحة");
  });
});
