import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LanguageProvider } from "@/hooks/use-language";
import { DeepLinkedRecord } from "./deep-linked-record";

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  localStorage.removeItem("assetflow-language");
  document.documentElement.dir = "ltr";
});

it("resolves the exact authorized record by ID despite duplicate names and preserves filters on close", () => {
  window.history.replaceState({}, "", "/maintenance?recordId=second&search=old-name");
  render(<DeepLinkedRecord
    records={[{ id: "first", name: "Same", notes: "Wrong record" }, { id: "second", name: "Same", notes: "Correct record" }]}
    loading={false} title="Maintenance schedule details"
  >{record => <p>{record.notes}</p>}</DeepLinkedRecord>);
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Correct record")).toBeTruthy();
  expect(within(dialog).queryByText("Wrong record")).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(window.location.search).toBe("?search=old-name");
});

it("handles loading, removed and unauthorized records without exposing another record", () => {
  window.history.replaceState({}, "", "/risks?recordId=not-returned-by-authorized-api");
  const view = render(<DeepLinkedRecord records={[{ id: "other" }]} loading title="Risk review details">
    {record => <p>{record.id}</p>}
  </DeepLinkedRecord>);
  expect(screen.getByRole("status").textContent).toContain("Loading");
  view.rerender(<DeepLinkedRecord records={[{ id: "other" }]} loading={false} title="Risk review details">
    {record => <p>{record.id}</p>}
  </DeepLinkedRecord>);
  expect(screen.getByRole("alert").textContent).toContain("unavailable");
  expect(within(screen.getByRole("dialog")).queryByText("other")).toBeNull();
  act(() => window.history.pushState({}, "", "/risks?recordId=other"));
  expect(within(screen.getByRole("dialog")).getByText("other")).toBeTruthy();
});

it("uses Arabic labels and RTL for an unavailable link", () => {
  window.history.replaceState({}, "", "/risks?recordId=missing");
  localStorage.setItem("assetflow-language", "ar");
  render(<LanguageProvider><DeepLinkedRecord records={[]} loading={false} error title="Risk review details">
    {() => null}
  </DeepLinkedRecord></LanguageProvider>);
  expect(screen.getByRole("dialog", { name: "تفاصيل مراجعة المخاطر" }).getAttribute("dir")).toBe("rtl");
  expect(screen.getByRole("alert").textContent).toContain("هذا السجل غير متاح");
});
