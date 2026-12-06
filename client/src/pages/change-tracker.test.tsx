import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ChangeTracker from "./change-tracker";
import { impactSummary } from "@/test-fixtures/change-impact";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "reviewer", permissions: [] } }),
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("tracker relationship exposure", () => {
  it("shows all linked names in the exposure summary and finds changes by derived service and asset", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["/api/changes"], { changes: [{
      id: "impact-change", changeNumber: "CHG-IMPACT", title: "Targeted maintenance",
      type: "normal", status: "submitted", risk: "low", impactSummary,
    }], total: 1 });
    render(<QueryClientProvider client={client}><ChangeTracker /></QueryClientProvider>);
    expect(await screen.findByText("2 services · 4 assets affected")).toBeTruthy();
    expect(screen.getByTitle(`Services: ${impactSummary.services.join(", ")} · Assets: ${impactSummary.assets.join(", ")}`)).toBeTruthy();
    const search = screen.getByPlaceholderText("Search number, title, owner…");
    for (const name of ["Impact Reporting", "impact-hosting-server", "Impact Switch"]) {
      fireEvent.change(search, { target: { value: name } });
      expect(screen.getByText("Targeted maintenance")).toBeTruthy();
    }
    fireEvent.change(search, { target: { value: "Unrelated service" } });
    expect(screen.queryByText("Targeted maintenance")).toBeNull();
    client.clear();
  });

  it("marks active and inactive owners and filters records with inactive change or stage owners", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const activeOwner = { id: "active-owner", username: "active", firstName: "Alex", lastName: "Active", isActive: true };
    const inactiveOwner = { id: "inactive-owner", username: "inactive", firstName: "Casey", lastName: "Inactive", isActive: false };
    client.setQueryData(["/api/changes"], { changes: [
      {
        id: "inactive-change", changeNumber: "CHG-INACTIVE", title: "Inactive change owner",
        type: "normal", status: "in_progress", risk: "low",
        assignedToId: inactiveOwner.id, assignedTo: inactiveOwner,
      },
      {
        id: "inactive-stage", changeNumber: "CHG-STAGE", title: "Inactive stage owner",
        type: "normal", status: "in_progress", risk: "low",
        assignedToId: activeOwner.id, assignedTo: activeOwner,
        stages: [{ id: "stage-1", environment: "production", status: "pending", assignedTo: inactiveOwner }],
      },
      {
        id: "active-change", changeNumber: "CHG-ACTIVE", title: "Active change owners",
        type: "normal", status: "in_progress", risk: "low",
        assignedToId: activeOwner.id, assignedTo: activeOwner,
        stages: [{ id: "stage-2", environment: "testing", status: "pending", assignedTo: activeOwner }],
      },
    ], total: 3 });
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    HTMLElement.prototype.scrollIntoView = () => {};
    render(<QueryClientProvider client={client}><ChangeTracker /></QueryClientProvider>);

    expect(await screen.findByText("Inactive change owner")).toBeTruthy();
    expect(screen.getByText("Inactive stage owner")).toBeTruthy();
    expect(screen.getByText("Active change owners")).toBeTruthy();
    expect(screen.getAllByText("Inactive account")).toHaveLength(2);

    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Filter by assigned owner" }));
    await user.click(screen.getByRole("option", { name: "Inactive change or stage owner" }));
    expect(screen.getByText("Inactive change owner")).toBeTruthy();
    expect(screen.getByText("Inactive stage owner")).toBeTruthy();
    expect(screen.queryByText("Active change owners")).toBeNull();
    client.clear();
  });
});
