import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import Dashboard from "./dashboard";
import { LanguageProvider } from "@/hooks/use-language";

const state = vi.hoisted(() => ({
  data: undefined as any,
  options: undefined as any,
  disabled: new Set<string>(),
  isLoading: false,
  isError: false,
  isFetching: false,
  dataUpdatedAt: 0,
  refetch: vi.fn(),
  request: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({
  user: { id: "dashboard-manager", roles: [{ name: "system_admin" }], permissions: ["system_admin"] },
  isLoading: false,
}) }));
vi.mock("@/hooks/use-modules", () => ({ useModules: () => ({
  isModuleEnabled: (key: string) => !state.disabled.has(key), isLoading: false,
}) }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: unknown) => {
  state.options = options;
  return {
    data: state.data,
    isLoading: state.isLoading,
    isError: state.isError,
    isFetching: state.isFetching,
    dataUpdatedAt: state.dataUpdatedAt,
    refetch: state.refetch,
  };
} }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => state.request(...args) }));
vi.mock("@/components/layout/header", () => ({
  default: ({ title, description, children, compactTitleActions }: any) => (
    <header data-testid="dashboard-header" data-compact={compactTitleActions ? "true" : "false"}>
      <h1>{title}</h1><p>{description}</p>{children}
    </header>
  ),
}));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: any) => children,
  BarChart: ({ children, data }: any) => <div data-testid="priority-chart" data-values={JSON.stringify(data)}>{children}</div>,
  PieChart: ({ children }: any) => children,
  Pie: ({ children, data }: any) => <div data-testid="access-chart" data-values={JSON.stringify(data)}>{children}</div>,
  Bar: () => null, CartesianGrid: () => null, Cell: () => null,
  Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}));
const fixture = () => ({
  presence: { activeUsersNow: 6 },
  projects: { totalProjects: 17 },
  identity: { activeEmployees: 8, pendingOffboardingClearances: 0, expiringAccessGrants: 0, expiredAccessGrants: 0 },
  infrastructure: { totalServers: 1, serversOnline: 1, serversMaintenance: 0, serversOffline: 0, activeApplications: 1, configurationFiles: 2 },
  serviceDesk: { openIncidentsByPriority: { P1: 2, P2: 0, P3: 0, P4: 0 }, pendingCabApprovals: 0, slaDueSoonCount: 2, slaBreachedCount: 1, resolutionSla: { withinSla: 4, breached: 0 } },
  serviceRequests: { open: 8, pending: 5, inProgress: 3, overdue: 1, completedTotal: 15,
    completedInPeriod: 7, slaEligible: 5, slaWithin: 4, slaCompliance: 80,
    byStatus: { submitted: 5, approved: 0, inProcurement: 3, completed: 15 } },
  itam: { hardwareAssetValuation: 1000, softwareSeatUtilization: 50, contractsExpiring30Days: 0 },
  accessExpiry: { valid: 1, expiring: 0, expired: 0 },
  applicationCriticality: { P1: 1, P2: 0, P3: 0, P4: 0 },
  attentionQueue: [],
  domainMetrics: {
    employees: { total: 12, active: 8, pendingOffboarding: 2, completedOffboarding: 3, offboardingEligible: 5, offboardingCompletionRate: 60 },
    cmdb: { servers: 2, onlineServers: 1, offlineServers: 1, availabilityRate: 50, activeApplications: 3, criticalApplications: 1 },
    vendors: { total: 4, active: 3, reviewsDue: 1, certifications: 2, currentCertifications: 1, certificationCurrencyRate: 50 },
    financial: { budget: 10000, spend: 12000, budgetUtilizationRate: 120, overdueInvoices: 1, pendingPurchaseOrders: 2 },
    operations: { scheduledMaintenance: 3, dueMaintenance: 1, overdueMaintenance: 1, completedInPeriod: 2, completedPreviousPeriod: 1, onTimeInPeriod: 1, onTimeRate: 50 },
    projects: { total: 5, active: 2, delayed: 1, tasks: 4, completedTasks: 1, overdueTasks: 1, taskCompletionRate: 25, budget: 20000, spend: 10000, budgetUtilizationRate: 50 },
    risk: { total: 3, open: 2, highExposure: 1, overdueReviews: 1, mitigationActions: 4, completedMitigations: 2, mitigationCompletionRate: 50, reviewsInPeriod: 2, reviewsPreviousPeriod: 1 },
  },
  recentActivity: [{
    id: "activity-1", action: "CREATE", tableName: "assets", recordName: "Laptop A-1",
    actorName: "Test Admin", timestamp: "2026-12-02T12:00:00.000Z", href: "/assets",
  }],
});
beforeEach(() => {
  localStorage.removeItem("assetflow-language");
  state.data = fixture();
  state.disabled.clear();
  state.isLoading = false;
  state.isError = false;
  state.isFetching = false;
  state.refetch.mockReset();
  state.request.mockReset().mockResolvedValue({ json: async () => state.data });
});
afterEach(() => {
  cleanup(); window.history.replaceState({}, "", "/");
  localStorage.removeItem("assetflow-language");
  document.documentElement.dir = "ltr";
});

describe("compact executive dashboard controls", () => {
  it("preserves every existing analytical section and adds a linked Total Projects card", () => {
    render(<Dashboard />);
    expect(screen.getByTestId("dashboard-header").getAttribute("data-compact")).toBe("true");
    expect(screen.getByText("Live queues, alerts, exceptions and recent activity across enabled workspaces.")).toBeTruthy();
    expect(screen.getByText("Live · refreshes every 15 seconds")).toBeTruthy();
    expect(screen.getByText("Timeframe applies to incident/request resolutions, maintenance completion, and risk review events; live queues are current.")).toBeTruthy();
    for (const title of ["Identity exposure", "Infrastructure health", "Service desk pressure",
      "Access expiry posture", "Criticality mix", "Spend and commitments", "Attention queue"]) {
      expect(screen.getByRole("heading", { name: title })).toBeTruthy();
    }
    const requests = screen.getByRole("region", { name: "Service Request KPIs" });
    expect(within(requests).getByText("80%")).toBeTruthy();
    expect(within(requests).getByText("7")).toBeTruthy();
    expect(within(requests).getByText("8")).toBeTruthy();
    expect(screen.getByText("Open incidents due in the next 4 hours")).toBeTruthy();
    expect(screen.getByText("Open incidents past resolution due time")).toBeTruthy();
    const snapshot = screen.getByRole("region", { name: "Operational snapshot" });
    expect(within(snapshot).getByText("Users active now")).toBeTruthy();
    expect(within(snapshot).getByText("Unique signed-in users with an unexpired session; separate from Active employees.")).toBeTruthy();
    expect(within(snapshot).getByText("Active employees")).toBeTruthy();
    expect(within(snapshot).getByText("Open incidents")).toBeTruthy();
    expect(within(snapshot).getByRole("link", { name: "Users active now 6" }).getAttribute("href")).toBe("/users");
    expect(within(snapshot).getAllByText("Current total · all dates")).toHaveLength(3);
    expect(snapshot.className).toContain("grid-cols-2");
    expect(snapshot.className).toContain("lg:grid-cols-4");
    const project = within(snapshot).getByRole("link", { name: "Total Projects 17" });
    expect(project.getAttribute("href")).toBe("/projects");
    expect(screen.getByRole("link", { name: /Hardware valuation/ }).getAttribute("href")).toBe("/assets");
    expect(screen.getByRole("link", { name: /Software seats/ }).getAttribute("href")).toBe("/assets");
    for (const title of ["Employee governance", "Vendor posture", "Financial controls", "Maintenance operations",
      "Project delivery", "Risk and review posture", "Recent activity"]) {
      expect(screen.getByRole("heading", { name: title })).toBeTruthy();
    }
    expect(screen.getByText("Laptop A-1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh dashboard now" })).toBeTruthy();
  });
  it("uses a separate query cache and a real API parameter for each timeframe", async () => {
    render(<Dashboard />);
    expect(state.options.queryKey).toEqual(["/api/dashboard/executive", { days: 30 }]);
    expect(state.options.refetchOnMount).toBe("always");
    expect(state.options.refetchOnWindowFocus).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "7d" }));
    expect(state.options.queryKey).toEqual(["/api/dashboard/executive", { days: 7 }]);
    expect(screen.getByRole("button", { name: "7d" }).getAttribute("aria-pressed")).toBe("true");
    await state.options.queryFn();
    expect(state.request).toHaveBeenLastCalledWith("GET", "/api/dashboard/executive?days=7");
    fireEvent.click(screen.getByRole("button", { name: "90d" }));
    await state.options.queryFn();
    expect(state.request).toHaveBeenLastCalledWith("GET", "/api/dashboard/executive?days=90");
    expect(screen.getByText("Timeframe applies to incident/request resolutions, maintenance completion, and risk review events; live queues are current.")).toBeTruthy();
  });
  it("hides zero breakdown rows and restores them without hiding KPI cards", () => {
    render(<Dashboard />);
    expect(JSON.parse(screen.getByTestId("priority-chart").dataset.values!)).toHaveLength(5);
    expect(screen.getByText("Expired")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide zero rows" }));
    expect(JSON.parse(screen.getByTestId("priority-chart").dataset.values!)).toHaveLength(1);
    expect(JSON.parse(screen.getByTestId("access-chart").dataset.values!)).toHaveLength(1);
    expect(screen.queryByText("Expired")).toBeNull();
    expect(screen.queryByText("P2 · high")).toBeNull();
    expect(screen.getByText("Expired grants")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide zero rows" }));
    expect(screen.getByText("Expired")).toBeTruthy();
  });
  it("keeps a safe project zero fallback and hides the card for disabled Project Management", () => {
    delete state.data.projects;
    const view = render(<Dashboard />);
    expect(screen.getByRole("link", { name: "Total Projects 0" })).toBeTruthy();
    state.disabled.add("project_management");
    view.rerender(<Dashboard />);
    expect(screen.queryByText("Total Projects")).toBeNull();
  });
  it("renders safe zero values when live database counts are missing or invalid", () => {
    state.data.presence.activeUsersNow = undefined;
    state.data.identity.activeEmployees = undefined;
    state.data.serviceDesk.openIncidentsByPriority.P1 = Number.NaN;
    state.data.projects.totalProjects = Number.POSITIVE_INFINITY;
    render(<Dashboard />);
    const snapshot = screen.getByRole("region", { name: "Operational snapshot" });
    expect(within(snapshot).getByRole("link", { name: "Active employees 0" })).toBeTruthy();
    expect(within(snapshot).getByRole("link", { name: "Users active now 0" })).toBeTruthy();
    expect(within(snapshot).getByRole("link", { name: "Open incidents 0" })).toBeTruthy();
    expect(within(snapshot).getByRole("link", { name: "Total Projects 0" })).toBeTruthy();
  });
  it("keeps the previous snapshot visible during a failed background poll and clears the stale notice after recovery", () => {
    state.isError = true;
    const view = render(<Dashboard />);
    expect(screen.getByTestId("executive-dashboard")).toBeTruthy();
    expect(screen.getByTestId("dashboard-stale-indicator").textContent).toContain(
      "Showing the last loaded snapshot. Refresh failed; retrying automatically.",
    );
    expect(state.options.refetchInterval).toBe(15_000);
    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(state.refetch).toHaveBeenCalledOnce();

    state.data.presence.activeUsersNow = 9;
    state.isError = false;
    view.rerender(<Dashboard />);
    expect(screen.queryByTestId("dashboard-stale-indicator")).toBeNull();
    expect(screen.getByRole("link", { name: "Users active now 9" })).toBeTruthy();
  });
  it("uses the unavailable-and-retry card only when no snapshot data has loaded", () => {
    state.data = undefined;
    state.isError = true;
    render(<Dashboard />);
    expect(screen.getByText("Executive data is unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByTestId("dashboard-stale-indicator")).toBeNull();
  });
  it("shows explicit empty breakdown messages rather than removing sections", () => {
    state.data.serviceDesk.openIncidentsByPriority = { P1: 0, P2: 0, P3: 0, P4: 0 };
    state.data.serviceDesk.resolutionSla = { withinSla: 0, breached: 0 };
    state.data.accessExpiry = { valid: 0, expiring: 0, expired: 0 };
    state.data.applicationCriticality = { P1: 0, P2: 0, P3: 0, P4: 0 };
    render(<Dashboard />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide zero rows" }));
    for (const message of ["No non-zero priority rows to show.", "No non-zero access rows to show.",
      "No non-zero criticality rows to show.", "No resolutions in the selected timeframe."]) {
      expect(screen.getByText(message)).toBeTruthy();
    }
    expect(screen.getByRole("heading", { name: "Attention queue" })).toBeTruthy();
  });
  it("renders the operational domain headings in Arabic RTL", () => {
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><Dashboard /></LanguageProvider>);
    for (const heading of ["حوكمة الموظفين", "حالة الموردين", "الضوابط المالية", "عمليات الصيانة", "تسليم المشاريع", "حالة المخاطر والمراجعات"]) {
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "تحديث لوحة المعلومات الآن" })).toBeTruthy();
    expect(document.documentElement.dir).toBe("rtl");
  });
  it("provides filtered operational drilldowns without changing data denominators", () => {
    render(<Dashboard />);
    expect(screen.getByRole("link", { name: /Active vendors 3/ }).getAttribute("href")).toBe("/vendors?status=active");
    expect(screen.getByRole("link", { name: /Overdue maintenance 1/ }).getAttribute("href")).toBe("/maintenance?overdue=true");
    expect(screen.getByRole("link", { name: /Active projects 2/ }).getAttribute("href")).toBe("/projects?status=Active");
  });
  it("replaces activity rows on refresh instead of appending the prior snapshot", () => {
    const view = render(<Dashboard />);
    expect(screen.getByText("Laptop A-1")).toBeTruthy();
    state.data = {
      ...fixture(),
      recentActivity: [{
        id: "activity-2", action: "UPDATE", tableName: "assets", recordName: "Monitor B-2",
        actorName: "Test Admin", timestamp: "2026-12-02T12:01:00.000Z", href: "/assets",
      }],
    };
    view.rerender(<Dashboard />);
    expect(screen.queryByText("Laptop A-1")).toBeNull();
    expect(screen.getByText("Monitor B-2")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /Monitor B-2/ })).toHaveLength(1);
  });
});
