import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useUrlFilter } from "./use-url-filter";

function Filters() {
  const [search, setSearch] = useUrlFilter<string>("search", "");
  const [status, setStatus] = useUrlFilter<string>("status", "all", ["all", "active"]);
  return <>
    <input aria-label="Search" value={search} onChange={event => setSearch(event.target.value)} />
    <output aria-label="Status">{status}</output>
    <button onClick={() => { setSearch("مالية & IT"); setStatus("active"); }}>Set both</button>
    <button onClick={() => { setSearch(""); setStatus("all"); }}>Clear</button>
  </>;
}

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

it("preserves unrelated parameters and hashes, clears defaults, and restores Back/Forward", async () => {
  window.history.replaceState({}, "", "/access-governance?employeeId=e1&search=initial#records");
  render(<Filters />);
  expect((screen.getByLabelText("Search") as HTMLInputElement).value).toBe("initial");
  fireEvent.click(screen.getByText("Set both"));
  const params = new URLSearchParams(window.location.search);
  expect(params.get("employeeId")).toBe("e1");
  expect(params.get("search")).toBe("مالية & IT");
  expect(params.get("status")).toBe("active");
  expect(window.location.hash).toBe("#records");

  fireEvent.click(screen.getByText("Clear"));
  expect(window.location.search).toBe("?employeeId=e1");
  act(() => window.history.back());
  await waitFor(() => expect(screen.getByLabelText("Status").textContent).toBe("active"));
  // Each filter edit is independently reversible.
  act(() => window.history.back());
  await waitFor(() => expect((screen.getByLabelText("Search") as HTMLInputElement).value).toBe("مالية & IT"));
  act(() => window.history.forward());
  await waitFor(() => expect((screen.getByLabelText("Search") as HTMLInputElement).value).toBe(""));
});

it("ignores invalid enum filters and responds to same-page navigation", () => {
  window.history.replaceState({}, "", "/servers?status=invalid");
  render(<Filters />);
  expect(screen.getByLabelText("Status").textContent).toBe("all");
  act(() => window.history.pushState({}, "", "/servers?status=active&search=hostname"));
  expect(screen.getByLabelText("Status").textContent).toBe("active");
  expect((screen.getByLabelText("Search") as HTMLInputElement).value).toBe("hostname");
  const length = window.history.length;
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: "hostname" } });
  expect(window.history.length).toBe(length);
});
