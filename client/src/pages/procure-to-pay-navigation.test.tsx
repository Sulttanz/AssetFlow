import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import ProcureToPay from "./procure-to-pay";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: vi.fn(() => { throw new Error("Navigation must not modify records"); }),
  queryClient: { invalidateQueries: vi.fn() },
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey[0] === "/api/purchase-invoices" ? [
      { id: "i1", invoiceNumber: "OVERDUE-1", status: "approved", paymentStatus: "pending", grandTotal: "100", currency: "SAR", dueDate: "2020-01-01", outstandingAmount: "100", payments: [] },
      { id: "i2", invoiceNumber: "FUTURE-2", status: "approved", paymentStatus: "pending", grandTotal: "100", currency: "SAR", dueDate: "2099-01-01", outstandingAmount: "100", payments: [] },
    ] : queryKey[0] === "/api/vendor-quotations" ? [
      { id: "q1", quoteNumber: "QUOTE-1", status: "accepted", totalAmount: "100", currency: "SAR", issueDate: "2026-01-01", items: [] },
      { id: "q2", quoteNumber: "QUOTE-2", status: "submitted", totalAmount: "100", currency: "SAR", issueDate: "2026-01-01", items: [] },
    ] : queryKey[0] === "/api/purchase-returns" ? [
      { id: "r1", returnNumber: "RETURN-1", status: "approved", reasonCode: "defective", totalCredit: "100", currency: "SAR", returnDate: "2026-01-01" },
      { id: "r2", returnNumber: "RETURN-2", status: "draft", reasonCode: "defective", totalCredit: "100", currency: "SAR", returnDate: "2026-01-01" },
    ] : queryKey[0] === "/api/finance/tax-settings" ? undefined : [],
    isLoading: false, isError: false,
  }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  localStorage.removeItem("assetflow-language");
  document.documentElement.dir = "ltr";
});

it("clears the invoice overdue filter in the URL and restores results on Back/Forward", async () => {
  window.history.replaceState({}, "", "/finance/purchase-invoices?overdue=true");
  render(<LanguageProvider><ProcureToPay section="invoices" /></LanguageProvider>);
  const table = screen.getByRole("table");
  expect(within(table).getByText("OVERDUE-1")).toBeTruthy();
  expect(within(table).queryByText("FUTURE-2")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Clear filter/ }));
  expect(new URLSearchParams(window.location.search).has("overdue")).toBe(false);
  expect(within(table).getByText("FUTURE-2")).toBeTruthy();
  act(() => window.history.back());
  await waitFor(() => expect(within(table).queryByText("FUTURE-2")).toBeNull());
  expect(screen.getByRole("button", { name: /Clear filter/ })).toBeTruthy();
  act(() => window.history.forward());
  await waitFor(() => expect(within(table).getByText("FUTURE-2")).toBeTruthy());
});

it("opens an invoice by its stable ID independently of name filters", () => {
  window.history.replaceState({}, "", "/finance/purchase-invoices?recordId=i2&search=old-invoice-number");
  render(<LanguageProvider><ProcureToPay section="invoices" /></LanguageProvider>);
  expect(within(screen.getByRole("dialog", { name: "Invoice details" })).getByText("FUTURE-2")).toBeTruthy();
  expect(within(screen.getByRole("dialog")).queryByText("OVERDUE-1")).toBeNull();
});

it.each([
  ["quotations", "/finance/quotations", "Search supplier quotations", "accepted", "QUOTE-1", "QUOTE-2"],
  ["invoices", "/finance/purchase-invoices", "Search purchase invoices", "approved", "OVERDUE-1", "FUTURE-2"],
  ["returns", "/finance/purchase-returns", "Search purchase returns", "approved", "RETURN-1", "RETURN-2"],
] as const)("restores %s search and status filters without writes", async (section, path, label, status, first, second) => {
  window.history.replaceState({}, "", `${path}?status=${status}&search=${first}`);
  render(<LanguageProvider><ProcureToPay section={section} /></LanguageProvider>);
  const input = screen.getByRole("textbox", { name: label }) as HTMLInputElement;
  expect(input.value).toBe(first);
  expect(screen.getByText(first)).toBeTruthy();
  expect(screen.queryByText(second)).toBeNull();
  fireEvent.change(input, { target: { value: "no-match" } });
  expect(new URLSearchParams(window.location.search).get("search")).toBe("no-match");
  expect(screen.queryByText(first)).toBeNull();
  act(() => window.history.back());
  await waitFor(() => expect(screen.getByText(first)).toBeTruthy());
  expect(input.value).toBe(first);
  act(() => window.history.forward());
  await waitFor(() => expect(input.value).toBe("no-match"));
  expect(screen.queryByText(first)).toBeNull();
  expect(new URLSearchParams(window.location.search).get("status")).toBe(status);
});
