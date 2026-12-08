import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import Dashboard from "./dashboard";
import { LanguageProvider } from "@/hooks/use-language";

const state = vi.hoisted(() => ({
  data: undefined as any, options: undefined as any, disabled: new Set<string>(),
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
  attentionQueue: [{ id: "overdue_incident:inc-1", type: "overdue_incident", recordType: "Incident", referenceNumber: "INC-1", title: "INC-1 · Printer", description: "Open · overdue", href: "/incidents/tracker", priority: "high", requestedBy: "Maya Hassan", assignedTo: "Omar Ali", createdAt: null }],
  domainMetrics: {
    assets: { total: 10, inService: 8, assigned: 4, available: 3, inMaintenance: 1, utilizationRate: 50 },
    employees: { total: 12, active: 8, offboarding: 1, archived: 3, pendingOffboarding: 2, completedOffboarding: 3, offboardingEligible: 5, offboardingCompletionRate: 60 },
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
  state.data = fixture(); state.disabled.clear();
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
    expect(screen.getByText("Live · 15s").closest("[data-status]")?.getAttribute("data-status")).toBe("info");
    const pulse = screen.getByRole("region", { name: "Operational snapshot" });
    expect(within(pulse).getAllByText("Users active now")).toHaveLength(1);
    expect(within(pulse).queryByText("Workforce")).toBeNull();
    expect(within(pulse).getAllByText("Open incidents")).toHaveLength(1);
    expect(within(pulse).getAllByText("Open service requests")).toHaveLength(1);
    expect(screen.queryByText("Recent activity")).toBeNull();
    expect(screen.queryByText("Laptop A-1")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const title of ["Assets", "Employees", "CMDB & Infrastructure", "Vendors", "Financial", "ITSM", "Operations", "Project Management", "Risk Management & Compliance"]) {
      expect(screen.getAllByRole("heading", { name: title })).toHaveLength(1);
    }
    expect(screen.getByRole("link", { name: /Assets/ }).className).toContain("dashboard-domain-card");
    expect(screen.getByText("4 / 8 in-service assets")).toBeTruthy();
    expect(screen.queryByText("Updated 4x")).toBeNull();
    expect(screen.queryByText("Identity exposure")).toBeNull();
    const employees = screen.getByRole("link", { name: /Employees/ });
    expect(within(employees).getByText("Total employees")).toBeTruthy();
    expect(within(employees).getByText("Active employees")).toBeTruthy();
    expect(within(employees).getByText("Offboarding employees")).toBeTruthy();
    expect(within(employees).getByText("Archived / Disabled")).toBeTruthy();
    expect(within(employees).getByText("12")).toBeTruthy();
    expect(within(employees).getByText("8")).toBeTruthy();
    expect(within(employees).getByText("1")).toBeTruthy();
    expect(within(employees).getByText("3")).toBeTruthy();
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
  it("navigates live metrics and domain cards directly to their module pages", () => {
    render(<Dashboard />);
    expect(screen.getByRole("link", { name: /Users active now/ }).getAttribute("href")).toBe("/users?activeNow=true");
    expect(screen.getByRole("link", { name: /Open incidents/ }).getAttribute("href")).toBe("/incidents/tracker?queue=all&open=true");
    expect(screen.getByRole("link", { name: "View breached incidents" }).getAttribute("href")).toBe("/incidents/tracker?queue=all&overdue=true");
    expect(screen.getByRole("link", { name: /Open service requests/ }).getAttribute("href")).toBe("/service-requests/tracker?queue=all&open=true");
    expect(screen.getByRole("link", { name: "View overdue requests" }).getAttribute("href")).toBe("/service-requests/tracker?queue=all&overdue=true");
    expect(screen.getByRole("link", { name: /Assets/ }).getAttribute("href")).toBe("/assets");
  });
  it("links every attention item directly with its supported destination filters", () => {
    state.data.attentionQueue = [
      { id: "overdue_incident:inc-1", type: "overdue_incident", title: "INC-1 · Printer", description: "Open · overdue", href: "/incidents/tracker", priority: "high", createdAt: null },
      { id: "overdue_service_request:req-1", type: "overdue_service_request", title: "REQ-1 · Account setup", description: "Open · due 2026-01-01", href: "/service-requests/tracker", priority: "high", createdAt: null },
      { id: "offboarding:emp-1", type: "offboarding", title: "Pending offboarding: Alex Rivera", description: "Clearance incomplete", href: "/employees", priority: "high", createdAt: null },
      { id: "offline_server:srv-1", type: "offline_server", title: "SERVER-1", description: "Offline", href: "/servers", priority: "critical", createdAt: null },
      { id: "overdue_maintenance:maint-1", type: "overdue_maintenance", title: "Overdue maintenance", description: "Quarterly server patching", href: "/maintenance", priority: "high", createdAt: null },
      { id: "vendor_certification:cert-1", type: "vendor_certification", title: "Certification renewal: ISO 27001", description: "Northwind Systems", href: "/vendors", priority: "high", createdAt: null },
      { id: "overdue_invoice:inv-1", type: "overdue_invoice", title: "Overdue invoice: INV-1", description: "Due 2026-01-01", href: "/finance/purchase-invoices", priority: "high", createdAt: null },
      { id: "overdue_project_task:task-1", type: "overdue_project_task", title: "Patch production hosts", description: "ERP Upgrade", href: "/projects", priority: "high", createdAt: null },
      { id: "overdue_risk_review:risk-1", type: "overdue_risk_review", title: "Risk review overdue: R-3", description: "Review is overdue", href: "/risks", priority: "high", createdAt: null },
      { id: "change_approval:change-1", type: "change_approval", title: "CAB approval: CHG-1", description: "Review needed", href: "/changes", priority: "medium", createdAt: null },
      { id: "expired_access:access-1", type: "expired_access", title: "Expired access: Finance ERP", description: "Alex Rivera · expiry", href: "/access-governance", priority: "critical", createdAt: null },
    ];
    render(<Dashboard />);
    const attention = screen.getByText("Attention queue").closest("section")!;
    const hrefByText = (pattern: RegExp) => within(attention).getByRole("link", { name: pattern }).getAttribute("href");
    const criticalServer = within(within(attention).getByRole("link", { name: /SERVER-1/ }));
    expect(criticalServer.getByText("critical").closest("[data-status]")?.getAttribute("data-status")).toBe("critical");
    expect(hrefByText(/INC-1 · Printer/)).toBe("/incidents/tracker?queue=all&overdue=true&search=INC-1");
    expect(hrefByText(/REQ-1 · Account setup/)).toBe("/service-requests/tracker?queue=all&overdue=true&search=REQ-1");
    expect(hrefByText(/Pending offboarding: Alex Rivera/)).toBe("/employees?view=disabled&search=Alex+Rivera");
    expect(hrefByText(/SERVER-1/)).toBe("/servers?status=offline&search=SERVER-1");
    expect(hrefByText(/Overdue maintenance/)).toBe("/maintenance?recordId=maint-1");
    expect(hrefByText(/Certification renewal: ISO 27001/)).toBe("/vendors?search=Northwind+Systems");
    expect(hrefByText(/Overdue invoice: INV-1/)).toBe("/finance/purchase-invoices?recordId=inv-1");
    expect(hrefByText(/Patch production hosts/)).toBe("/projects?status=Active&search=ERP+Upgrade");
    expect(hrefByText(/Risk review overdue: R-3/)).toBe("/risks?recordId=risk-1");
    expect(hrefByText(/CAB approval: CHG-1/)).toBe("/changes?approval=change-1");
    expect(hrefByText(/Expired access: Finance ERP/)).toBe("/access-governance?status=expiry_review&search=Finance+ERP");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("places the full attention queue after the domain summary and shows actionable ticket ownership", () => {
    render(<Dashboard />);
    const summary = screen.getByRole("heading", { name: "Nine operational domains" }).closest("section")!;
    const attention = screen.getByTestId("dashboard-attention-section");
    expect(summary.compareDocumentPosition(attention) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const item = screen.getByTestId("attention-queue-item");
    expect(within(item).getByText("Incident")).toBeTruthy();
    expect(within(item).getByText("INC-1")).toBeTruthy();
    expect(within(item).getByText(/Requested by:/)).toBeTruthy();
    expect(within(item).getByText("Maya Hassan")).toBeTruthy();
    expect(within(item).getByText(/Assigned to:/)).toBeTruthy();
    expect(within(item).getByText("Omar Ali")).toBeTruthy();
    expect(attention.querySelector(".overflow-y-auto")).toBeNull();
  });
  it("hides zero summary rows without changing pulse totals or rates", () => {
    state.data.domainMetrics.assets.available = 0;
    render(<Dashboard />);
    expect(screen.getByText("Available")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide zero rows" }));
    expect(screen.queryByText("Available")).toBeNull();
    expect(screen.getByText("4 / 8 in-service assets")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Users active now 6/ })).toBeTruthy();
  });
  it("hides disabled and unauthorized domains and sensitive user drilldowns", () => {
    state.role = "it_manager"; state.permissions = ["ticket_view_all"];
    state.disabled.add("project_management");
    render(<Dashboard />);
    expect(screen.queryByRole("link", { name: /Users active now/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Employees" })).toBeNull();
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
    expect(screen.getByRole("link", { name: /Users active now 9/ })).toBeTruthy();
  });
  it("shows a blocking retry only before initial data exists", () => {
    state.data = undefined; state.isError = true; render(<Dashboard />);
    expect(screen.getByText("Executive data is unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
  it("renders the operational domains and direct navigation in Arabic RTL", () => {
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><Dashboard /></LanguageProvider>);
    expect(screen.getByRole("heading", { name: "تسعة مجالات تشغيلية" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "إدارة المشاريع" })).toBeTruthy();
    const employees = screen.getByRole("link", { name: /الموظفون/ });
    expect(within(employees).getByText("إجمالي الموظفين")).toBeTruthy();
    expect(within(employees).getByText("الموظفون النشطون")).toBeTruthy();
    expect(within(employees).getByText("موظفون قيد إنهاء الخدمة")).toBeTruthy();
    expect(within(employees).getByText("مؤرشف / معطّل")).toBeTruthy();
    expect(screen.getByRole("link", { name: "عرض الحوادث المتجاوزة للمهلة" }).getAttribute("href")).toBe("/incidents/tracker?queue=all&overdue=true");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.documentElement.dir).toBe("rtl");
  });
  it("localizes attention type and ownership labels in Arabic RTL", () => {
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><Dashboard /></LanguageProvider>);
    const item = screen.getByTestId("attention-queue-item");
    expect(within(item).getByText("حادث")).toBeTruthy();
    expect(within(item).getByText(/المرجع:/)).toBeTruthy();
    expect(within(item).getByText(/مقدم الطلب:/)).toBeTruthy();
    expect(within(item).getByText(/مسند إلى:/)).toBeTruthy();
    expect(document.documentElement.dir).toBe("rtl");
  });
});
