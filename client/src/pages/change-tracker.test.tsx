import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
});
