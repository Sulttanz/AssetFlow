import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import Dashboard from "./dashboard";
import { LanguageProvider } from "@/hooks/use-language";

const state = vi.hoisted(() => ({
  data: undefined as any, detail: undefined as any, options: undefined as any,
  detailOptions: undefined as any, disabled: new Set<string>(),
  isLoading: false, isError: false, isFetching: false,
  permissions: ["system_admin"] as string[], role: "system_admin",
  refetch: vi.fn(), request: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({
  user: { id: "dashboard-manager", roles: [{ name: state.role }], permissions: state.permissions }, isLoading: false,
}) }));
vi.mock("@/hooks/use-modules", () => ({ useModules: () => ({
  isModuleEnabled: (key: string) => !state.disabled.has(key), isLoading: false,
}) }));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: any) => {
  if (options.queryKey[0] === "/api/dashboard/executive/drilldown") {
    state.detailOptions = options;
    return { data: state.detail, isLoading: false, isError: false };
  }
  state.options = options;
  return { data: state.data, isLoading: state.isLoading, isError: state.isError,
    isFetching: state.isFetching, dataUpdatedAt: 0, refetch: state.refetch };
} }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => state.request(...args) }));
vi.mock("@/components/layout/header", () => ({
  default: ({ title, children, compactTitleActions }: any) => (
    <header data-testid="dashboard-header" data-compact={String(!!compactTitleActions)}><h1>{title}</h1>{children}</header>
  ),
}));
const fixture = () => ({
  presence: { activeUsersNow: 6 },
  projects: { totalProjects: 17 },
  identity: { activeEmployees: 8, pendingOffboardingClearances: 2, expiringAccessGrants: 0, expiredAccessGrants: 0 },
  infrastructure: { totalServers: 2, serversOnline: 1, serversMaintenance: 0, serversOffline: 1, activeApplications: 3, configurationFiles: 2 },
  serviceDesk: { openIncidentsByPriority: { P1: 2, P2: 0, P3: 0, P4: 0 }, pendingCabApprovals: 0, slaDueSoonCount: 2, slaBreachedCount: 1, resolutionSla: { withinSla: 4, breached: 0 } },
  serviceRequests: { open: 8, pending: 5, inProgress: 3, overdue: 1, completedTotal: 15,
    completedInPeriod: 7, slaEligible: 5, slaWithin: 4, slaCompliance: 80,
    byStatus: { submitted: 5, approved: 0, inProcurement: 3, completed: 15 } },
  itam: { hardwareAssetValuation: 1000, softwareSeatUtilization: 50, contractsExpiring30Days: 0 },
  accessExpiry: { valid: 1, expiring: 0, expired: 0 }, applicationCriticality: { P1: 1, P2: 0, P3: 0, P4: 0 },
  attentionQueue: [{ id: "overdue_incident:inc-1", type: "overdue_incident", title: "INC-1 · Printer", description: "Open · overdue", href: "/incidents/tracker", priority: "high", createdAt: null }],
  domainMetrics: {
    assets: { total: 10, inService: 8, assigned: 4, available: 3, inMaintenance: 1, utilizationRate: 50 },
    employees: { total: 12, active: 8, pendingOffboarding: 2, completedOffboarding: 3, offboardingEligible: 5, offboardingCompletionRate: 60 },
    cmdb: { servers: 2, onlineServers: 1, offlineServers: 1, availabilityRate: 50, activeApplications: 3, criticalApplications: 1 },
    vendors: { total: 4, active: 3, reviewsDue: 1, certifications: 2, currentCertifications: 1, certificationCurrencyRate: 50 },
    financial: { budget: 10000, spend: 12000, budgetUtilizationRate: 120, currencyCode: "SAR", overdueInvoices: 1, pendingPurchaseOrders: 2 },
    operations: { scheduledMaintenance: 3, dueMaintenance: 1, overdueMaintenance: 1, completedInPeriod: 2, scheduledCompletedInPeriod: 2, completedPreviousPeriod: 1, onTimeInPeriod: 1, onTimeRate: 50 },
    projects: { total: 5, active: 2, delayed: 1, tasks: 4, completedTasks: 1, overdueTasks: 1, taskCompletionRate: 25, budget: 20000, spend: 10000, budgetUtilizationRate: 50 },
    risk: { total: 3, open: 2, highExposure: 1, overdueReviews: 1, mitigationActions: 4, completedMitigations: 2, mitigationCompletionRate: 50, reviewsInPeriod: 2, reviewsPreviousPeriod: 1 },
  },
  recentActivity: [{ id: "activity-1", recordId: "asset-1", action: "UPDATE", tableName: "assets", recordName: "Laptop A-1", groupCount: 4,
    actorName: "Test Admin", timestamp: "2026-12-02T12:00:00.000Z", href: "/assets" }],
});
beforeEach(() => {
  localStorage.removeItem("assetflow-language");
  state.data = fixture(); state.detail = []; state.disabled.clear();
  state.permissions = ["system_admin"]; state.role = "system_admin";
  state.isLoading = false; state.isError = false; state.isFetching = false;
  state.refetch.mockReset(); state.request.mockReset().mockResolvedValue({ json: async () => state.data });
});
afterEach(() => {
  cleanup(); window.history.replaceState({}, "", "/");
  localStorage.removeItem("assetflow-language"); document.documentElement.dir = "ltr";
});

describe("dashboard operational command view", () => {
  it("renders one live pulse and nine non-duplicated domain summaries with honest denominators", () => {
    render(<Dashboard />);
    expect(screen.getByTestId("dashboard-header").dataset.compact).toBe("true");
    const pulse = screen.getByRole("region", { name: "Operational snapshot" });
    expect(within(pulse).getAllByText("Users active now")).toHaveLength(1);
    expect(within(pulse).getAllByText("Workforce")).toHaveLength(1);
    expect(within(pulse).getAllByText("Open incidents")).toHaveLength(1);
    expect(within(pulse).getAllByText("Open service requests")).toHaveLength(1);
    for (const title of ["Assets", "Employees", "CMDB & Infrastructure", "Vendors", "Financial", "ITSM", "Operations", "Project Management", "Risk Management & Compliance"]) {
      expect(screen.getAllByRole("heading", { name: title })).toHaveLength(1);
    }
    expect(screen.getByText("4 / 8 in-service assets")).toBeTruthy();
    expect(screen.getByText("Updated 4x")).toBeTruthy();
    expect(screen.queryByText("Identity exposure")).toBeNull();
    expect(screen.queryByText("Active employees")).toBeNull();
    expect(screen.getByText(/SAR/)).toBeTruthy();
  });
  it("keeps 7/30/90-day queries separate and background polling read-only", async () => {
    render(<Dashboard />);
    expect(state.options.refetchInterval).toBe(15_000);
    fireEvent.click(screen.getByRole("button", { name: "7d" }));
    expect(state.options.queryKey).toEqual(["/api/dashboard/executive", { days: 7 }]);
    await state.options.queryFn();
    expect(state.request).toHaveBeenLastCalledWith("GET", "/api/dashboard/executive?days=7");
    fireEvent.click(screen.getByRole("button", { name: "90d" }));
    await state.options.queryFn();
    expect(state.request).toHaveBeenLastCalledWith("GET", "/api/dashboard/executive?days=90");
  });
  it("opens actual signed-in user details and a full module link in an accessible drawer", async () => {
    state.detail = { users: [{ id: "u1", name: "Signed In Admin", username: "admin", roles: ["System Administrator"], department: "IT", lastLogin: "2026-12-02T12:00:00Z" }], available: true };
    render(<Dashboard />);
    fireEvent.click(screen.getByRole("button", { name: /Users active now/ }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Signed In Admin")).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "Open Users / Sessions" }).getAttribute("href")).toBe("/users");
    expect(within(dialog).getByText("Active")).toBeTruthy();
    expect(within(dialog).getByText(/System Administrator/)).toBeTruthy();
    await state.detailOptions.queryFn();
    expect(state.request).toHaveBeenLastCalledWith("GET", "/api/dashboard/executive/active-users");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  });
  it("filters breached incident records without including closed or not-yet-due rows", () => {
    state.detail = [
      { id: "i1", incidentNumber: "INC-1", title: "Overdue record", status: "Open", resolveDueAt: "2020-01-01" },
      { id: "i2", title: "Resolved record", status: "Resolved", resolveDueAt: "2020-01-01" },
      { id: "i3", title: "Not due", status: "Open", resolveDueAt: "2099-01-01" },
    ];
    render(<Dashboard />);
    fireEvent.click(screen.getByRole("button", { name: "View breached incidents" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Overdue record")).toBeTruthy();
    expect(within(dialog).queryByText("Resolved record")).toBeNull();
    expect(within(dialog).queryByText("Not due")).toBeNull();
  });
  it("shows real attention record details, rather than duplicating a count", () => {
    render(<Dashboard />);
    fireEvent.click(screen.getByRole("button", { name: /INC-1 · Printer/ }));
    expect(within(screen.getByRole("dialog")).getByTestId("attention-record-detail").textContent).toContain("Open · overdue");
  });
  it("hides zero summary rows without changing pulse totals or rates", () => {
    state.data.domainMetrics.assets.available = 0;
    render(<Dashboard />);
    expect(screen.getByText("Available")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide zero rows" }));
    expect(screen.queryByText("Available")).toBeNull();
    expect(screen.getByText("4 / 8 in-service assets")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Users active now 6/ })).toBeTruthy();
  });
  it("hides disabled and unauthorized domains and sensitive user drilldowns", () => {
    state.role = "it_manager"; state.permissions = ["ticket_view_all"];
    state.disabled.add("project_management");
    render(<Dashboard />);
    expect(screen.queryByRole("button", { name: /Users active now/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Financial" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Project Management" })).toBeNull();
  });
  it("keeps the last snapshot during transient refresh errors and clears the notice after recovery", () => {
    state.isError = true;
    const view = render(<Dashboard />);
    expect(screen.getByTestId("dashboard-stale-indicator")).toBeTruthy();
    expect(screen.getByTestId("executive-dashboard")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(state.refetch).toHaveBeenCalledOnce();
    state.data.presence.activeUsersNow = 9; state.isError = false; view.rerender(<Dashboard />);
    expect(screen.queryByTestId("dashboard-stale-indicator")).toBeNull();
    expect(screen.getByRole("button", { name: /Users active now 9/ })).toBeTruthy();
  });
  it("shows a blocking retry only before initial data exists", () => {
    state.data = undefined; state.isError = true; render(<Dashboard />);
    expect(screen.getByText("Executive data is unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
  it("replaces grouped activity on refresh instead of appending old rows", () => {
    const view = render(<Dashboard />);
    expect(screen.getByText("Laptop A-1")).toBeTruthy();
    state.data.recentActivity = [{ ...state.data.recentActivity[0], id: "a2", recordName: "Monitor B-2", groupCount: 1 }];
    view.rerender(<Dashboard />);
    expect(screen.queryByText("Laptop A-1")).toBeNull();
    expect(screen.getAllByText("Monitor B-2")).toHaveLength(1);
  });
  it("renders the operational domains and drawer in Arabic RTL", () => {
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><Dashboard /></LanguageProvider>);
    expect(screen.getByRole("heading", { name: "تسعة مجالات تشغيلية" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "إدارة المشاريع" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "عرض الحوادث المتجاوزة للمهلة" }));
    expect(screen.getByRole("dialog").className).toContain("left-0");
    expect(document.documentElement.dir).toBe("rtl");
  });
});
