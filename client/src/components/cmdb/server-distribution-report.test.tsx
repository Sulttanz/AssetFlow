import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import { ServerDistributionReport } from "./server-distribution-report";
const state = vi.hoisted(() => ({
  data: {
    total: 3, environments: ["production", "staging"], statuses: ["online", "offline"],
    purposes: [
      { value: "database", label: "Database", total: 2, environments: { production: 2 }, statuses: { online: 1, offline: 1 } },
      { value: "", label: "Unspecified", total: 1, environments: { staging: 1 }, statuses: { online: 1 } },
      { value: "backup", label: "Backup", total: 0, environments: {}, statuses: {} },
    ],
  },
  isError: false,
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: state.data, isLoading: false, isError: state.isError }) }));
afterEach(() => {
  cleanup(); state.isError = false; localStorage.removeItem("assetflow-language"); document.documentElement.dir = "ltr";
});

it("shows a report of purpose totals with environment and status breakdowns including empty categories", () => {
  render(<LanguageProvider><ServerDistributionReport /></LanguageProvider>);
  fireEvent.click(screen.getByText("Infrastructure distribution by purpose"));
  const table = screen.getByRole("table");
  const database = within(table).getByRole("row", { name: /Database/ });
  expect(within(database).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["2", "2", "0", "1", "1"]);
  expect(within(table).getByRole("row", { name: /Backup/ }).textContent).toBe("Backup00000");
  expect(within(table).getByRole("row", { name: /Unspecified/ })).toBeTruthy();
});

it("localizes the report in Arabic RTL", () => {
  localStorage.setItem("assetflow-language", "ar");
  render(<LanguageProvider><ServerDistributionReport /></LanguageProvider>);
  fireEvent.click(screen.getByText("توزيع البنية التحتية حسب غرض الخادم"));
  expect(screen.getByRole("table", { name: "توزيع البنية التحتية حسب غرض الخادم" })).toBeTruthy();
  expect(document.documentElement.dir).toBe("rtl");
});

it("reports a failed query instead of presenting misleading zero counts", () => {
  state.isError = true;
  render(<LanguageProvider><ServerDistributionReport /></LanguageProvider>);
  fireEvent.click(screen.getByText("Infrastructure distribution by purpose"));
  expect(screen.getByRole("alert").textContent).toBe("Unable to load infrastructure distribution.");
  expect(screen.queryByRole("table")).toBeNull();
});
