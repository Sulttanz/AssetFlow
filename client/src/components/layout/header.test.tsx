import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Header from "./header";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  navigate: vi.fn(),
  moduleEnabled: vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: mocks.query }));
vi.mock("wouter", () => ({ useLocation: () => ["/dashboard", mocks.navigate] }));
vi.mock("@/hooks/use-modules", () => ({ useModules: () => ({ isModuleEnabled: mocks.moduleEnabled }) }));
vi.mock("@/hooks/use-language", () => ({ useLanguage: () => ({ t: (text: string) => text }) }));

beforeEach(() => {
  mocks.query.mockReturnValue({ data: [] });
  mocks.moduleEnabled.mockReturnValue(false);
  mocks.navigate.mockReset();
});
afterEach(cleanup);

describe("project risk reminders", () => {
  const reminder = {
    type: "project_risk_review", severity: "high",
    message: "Infrastructure — Cutover: your risk review is overdue (01-12-2026).",
    link: "/projects/project-123?tab=risks",
  };

  it("polls and opens the matching risk register when only projects are enabled", () => {
    mocks.moduleEnabled.mockImplementation(key => key === "project_management");
    mocks.query.mockReturnValue({ data: [reminder, { type: "ticket", message: "Hidden ticket" }] });
    render(<Header title="Dashboard" description="Overview" />);
    expect(mocks.query).toHaveBeenCalledWith(expect.objectContaining({
      enabled: true, refetchInterval: 60_000,
    }));
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 alerts" }));
    expect(screen.getByText("Project Risk Reviews")).toBeTruthy();
    expect(screen.queryByText("Hidden ticket")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: reminder.message }));
    expect(mocks.navigate).toHaveBeenCalledWith(reminder.link);
  });

  it("hides cached risk reminders while the project module is disabled", () => {
    mocks.moduleEnabled.mockImplementation(key => key === "asset_management");
    mocks.query.mockReturnValue({ data: [reminder] });
    render(<Header title="Assets" description="Inventory" />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(screen.queryByText(reminder.message)).toBeNull();
    expect(screen.getByText("No alerts at this time")).toBeTruthy();
  });
});

describe("change blackout alerts", () => {
  it("shows the affected change and opens its record from the ITSM notification group", () => {
    const alert = {
      type: "change_blackout",
      severity: "high",
      message: "CHG-2026-014 — Database release is affected by \"Quarter-end freeze\" (20-12-2026–20-12-2026).",
      link: "/changes?approval=change-14",
    };
    mocks.moduleEnabled.mockImplementation(key => key === "itsm");
    mocks.query.mockReturnValue({ data: [alert] });

    render(<Header title="Change Tracker" />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 alerts" }));

    expect(screen.getByText("Change Blackout Alerts")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: alert.message }));
    expect(mocks.navigate).toHaveBeenCalledWith(alert.link);
  });
});

describe("compact dashboard header", () => {
  it("places title, subtitle, timeframe controls and notification in one compact responsive panel", () => {
    render(
      <Header
        title="Executive dashboard"
        description="Operational posture across your enabled workspaces."
        showAddButton={false}
        showSearch={false}
        compactTitleActions
      >
        <div data-testid="dashboard-controls">7d 30d 90d Hide zero rows</div>
      </Header>,
    );

    const panel = screen.getByTestId("executive-dashboard-header-panel");
    expect(panel.className).toContain("rounded-xl");
    expect(panel.className).toContain("px-4");
    expect(panel.className).toContain("py-3");
    expect(panel.className).toContain("flex-col");
    expect(panel.className).toContain("lg:flex-row");
    expect(panel.contains(screen.getByTestId("page-title"))).toBe(true);
    expect(panel.contains(screen.getByTestId("page-description"))).toBe(true);
    expect(panel.contains(screen.getByTestId("dashboard-controls"))).toBe(true);
    expect(panel.contains(screen.getByTestId("notifications-button"))).toBe(true);
    expect(screen.queryByTestId("search-input")).toBeNull();
  });
});
