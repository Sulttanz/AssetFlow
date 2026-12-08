import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Header from "./header";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  apiRequest: vi.fn(),
  invalidateAlerts: vi.fn(),
  navigate: vi.fn(),
  moduleEnabled: vi.fn(),
  userId: "user-1" as string | null,
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: mocks.query }));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: mocks.apiRequest,
  queryClient: { invalidateQueries: mocks.invalidateAlerts },
}));
vi.mock("wouter", () => ({ useLocation: () => ["/dashboard", mocks.navigate] }));
vi.mock("@/hooks/use-modules", () => ({ useModules: () => ({ isModuleEnabled: mocks.moduleEnabled }) }));
vi.mock("@/hooks/use-language", () => ({ useLanguage: () => ({ t: (text: string) => text }) }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.userId ? { id: mocks.userId } : null }) }));

beforeEach(() => {
  localStorage.clear();
  mocks.query.mockReturnValue({ data: [] });
  mocks.apiRequest.mockReset().mockResolvedValue({});
  mocks.invalidateAlerts.mockReset();
  mocks.moduleEnabled.mockReturnValue(false);
  mocks.navigate.mockReset();
  mocks.userId = "user-1";
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("alert dismissal", () => {
  const alerts = [
    { type: "warranty", severity: "high", assetId: 1, title: "Warranty Expired: Laptop", message: "Laptop warranty expired" },
    { type: "maintenance", severity: "medium", scheduleId: 2, title: "Maintenance Overdue", message: "Backup maintenance overdue" },
  ];

  it("dismisses one alert, persists it for its user, and provides a clear-all empty state", () => {
    mocks.moduleEnabled.mockImplementation(key => key === "asset_management");
    mocks.query.mockReturnValue({ data: alerts });
    const renderHeader = () => render(<Header title="Dashboard" />);

    const firstRender = renderHeader();
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 2 alerts" }));
    expect(screen.getAllByRole("button", { name: "Dismiss alert" })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Dismiss alert" })[0]);
    expect(screen.queryByText("Laptop warranty expired")).toBeNull();
    expect(screen.getByText("Backup maintenance overdue")).toBeTruthy();
    firstRender.unmount();

    renderHeader();
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 alerts" }));
    expect(screen.queryByText("Laptop warranty expired")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear all alerts" }));
    expect(screen.getByText("No alerts at this time")).toBeTruthy();
  });

  it("does not carry a user's dismissed alerts into another account", () => {
    mocks.moduleEnabled.mockImplementation(key => key === "asset_management");
    mocks.query.mockReturnValue({ data: [alerts[0]] });
    const firstRender = render(<Header title="Dashboard" />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 alerts" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss alert" }));
    firstRender.unmount();

    mocks.userId = "user-2";
    render(<Header title="Dashboard" />);
    expect(screen.getByRole("button", { name: "Notifications, 1 alerts" })).toBeTruthy();
  });
});

describe("project risk reminders", () => {
  const reminder = {
    type: "project_risk_review", severity: "high",
    message: "Infrastructure — Cutover: your risk review is overdue (01-12-2026).",
    link: "/projects/project-123?tab=risks",
  };
  const unassignedReminder = {
    type: "project_risk_review_unassigned", severity: "medium",
    message: "Infrastructure — Cutover: review is due soon (11-12-2026), and no active owner is assigned.",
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
    mocks.query.mockReturnValue({ data: [reminder, unassignedReminder] });
    render(<Header title="Assets" description="Inventory" />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    expect(screen.queryByText(reminder.message)).toBeNull();
    expect(screen.queryByText(unassignedReminder.message)).toBeNull();
    expect(screen.getByText("No alerts at this time")).toBeTruthy();
  });

  it("groups manager alerts with risk reviews and opens the linked risk register", () => {
    mocks.moduleEnabled.mockImplementation(key => key === "project_management");
    mocks.query.mockReturnValue({ data: [unassignedReminder] });
    render(<Header title="Projects" />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 alerts" }));

    expect(screen.getByText("Project Risk Reviews")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: unassignedReminder.message }));
    expect(mocks.navigate).toHaveBeenCalledWith(unassignedReminder.link);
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

  it("lets a manager mark a blackout alert as read without opening its change", async () => {
    const alert = {
      type: "change_blackout",
      severity: "high",
      notificationId: "notification-1",
      message: "CHG-2026-014 — Database release is affected by a blackout.",
      link: "/changes?approval=change-14",
    };
    mocks.moduleEnabled.mockImplementation(key => key === "itsm");
    mocks.query.mockReturnValue({ data: [alert] });

    render(<Header title="Change Tracker" />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 alerts" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));

    await waitFor(() => {
      expect(mocks.apiRequest).toHaveBeenCalledWith("PATCH", "/api/notifications/notification-1/read");
      expect(mocks.invalidateAlerts).toHaveBeenCalledWith({ queryKey: ["/api/alerts"] });
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});

describe("CAB approval alerts", () => {
  it("shows the assignment-time approver label supplied by the alert response", () => {
    const assignmentTimeLabel = "Casey Reviewer";
    const alert = {
      type: "cab",
      severity: "high",
      title: "Blocked CAB: CHG-000001",
      message: `CHG-000001 — Upgrade network is blocked by a pending assignment for disabled CAB approver ${assignmentTimeLabel}. Remove the assignment and add an active approver.`,
      changeId: "change-1",
      link: "/changes?approval=change-1",
    };
    mocks.moduleEnabled.mockImplementation(key => key === "itsm");
    mocks.query.mockReturnValue({ data: [alert] });

    render(<Header title="Change Management" />);
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 alerts" }));

    expect(screen.getByText("CAB Votes")).toBeTruthy();
    expect(screen.getByRole("button", { name: alert.message })).toBeTruthy();
    expect(screen.queryByText("Updated Profile")).toBeNull();
  });
});

describe("account security alerts", () => {
  const alert = {
    type: "account_security",
    severity: "high",
    title: "Account deactivation blocked",
    message: "Deactivation of an account was blocked because its sessions could not be revoked.",
    link: "/users",
  };

  it.each([
    { name: "all optional modules are disabled", enabled: [] as string[] },
    { name: "Asset Management is disabled", enabled: ["itsm"] },
  ])("shows account-security notices when $name", ({ enabled }) => {
    mocks.moduleEnabled.mockImplementation(key => enabled.includes(key));
    mocks.query.mockReturnValue({ data: [alert] });

    render(<Header title="Dashboard" />);

    expect(mocks.query).toHaveBeenCalledWith(expect.objectContaining({
      queryKey: ["/api/alerts"],
      enabled: true,
    }));
    fireEvent.click(screen.getByRole("button", { name: "Notifications, 1 alerts" }));
    expect(screen.getByText("Account Security Alerts")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: alert.message }));
    expect(mocks.navigate).toHaveBeenCalledWith("/users");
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
