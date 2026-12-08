import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import KpiDashboard from "./kpis";
import { LanguageProvider } from "@/hooks/use-language";

const state = vi.hoisted(() => ({
  data: undefined as any, options: {} as any, disabled: new Set<string>(),
  request: vi.fn(), refetch: vi.fn(), error: false,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({
  user: { id: "kpi-admin", roles: [{ name: "system_admin" }], permissions: ["system_admin"] },
  isLoading: false,
}) }));
vi.mock("@/hooks/use-modules", () => ({ useModules: () => ({
  isModuleEnabled: (name: string) => !state.disabled.has(name),
}) }));
vi.mock("@/components/layout/header", () => ({
  default: ({ title, children }: any) => <header><h1>{title}</h1>{children}</header>,
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: (options: unknown) => {
  state.options = options;
  return { data: state.data, isLoading: false, isError: state.error, isFetching: false, refetch: state.refetch };
} }));
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...args: unknown[]) => state.request(...args) }));

beforeEach(() => {
  state.disabled.clear();
  state.error = false;
  localStorage.removeItem("assetflow-language");
  state.data = {
    presence: { activeUsersNow: 3 },
    incidents: {
      open: 4, overdue: 1, dueSoon: 2, avgResolutionHours: 3, slaCompliance: 75,
      slaEligible: 4, slaMet: 3, resolvedInPeriod: 6, createdInPeriod: 10,
      createdPreviousPeriod: 5, byPriority: { P1: 1, P2: 3, P3: 0, P4: 0 },
    },
    serviceRequests: {
      open: 8, pending: 5, inProgress: 3, overdue: 2, completedTotal: 15,
      completedInPeriod: 7, slaEligible: 5, slaWithin: 4, slaBreached: 1,
      slaCompliance: 80, byStatus: { submitted: 5, approved: 0, inProcurement: 3, completed: 15 },
    },
    assets: { total: 6, utilization: 50, utilizationDenominator: 4, inMaintenance: 0,
      retired: 2, expiringWarranty30: 1, expiringWarranty60: 1, expiringWarranty90: 2,
      byStatus: { assigned: 2, available: 2, maintenance: 0, retired: 2 } },
    problems: { open: 1, unresolved: 2, investigating: 1, knownErrors: 1, avgAgeOpenDays: 2,
      repeatProblems: 0, resolvedThisMonth: 1, total: 3 },
    changes: { total: 4, successRate: 50, emergencyPct: 25, pendingApprovals: 1,
      thisMonth: 1, failed: 1, byStatus: { draft: 0, submitted: 1, approved: 0,
        rejected: 0, requested: 0, in_progress: 0, completed: 1, failed: 1, cancelled: 1 } },
    domainMetrics: {
      employees: { total: 12, active: 10, offboarding: 1, archived: 3, pendingOffboarding: 1, completedOffboarding: 3, offboardingEligible: 4, offboardingCompletionRate: 75 },
      cmdb: { servers: 10, onlineServers: 9, offlineServers: 1, availabilityRate: 90, activeApplications: 5, criticalApplications: 2 },
      vendors: { total: 8, active: 7, reviewsDue: 2, certifications: 10, currentCertifications: 7, certificationCurrencyRate: 70 },
      financial: { budget: 1000, spend: 730, budgetUtilizationRate: 73, overdueInvoices: 1, pendingPurchaseOrders: 2 },
      operations: { scheduledMaintenance: 8, dueMaintenance: 2, overdueMaintenance: 1, completedInPeriod: 5, completedPreviousPeriod: 4, onTimeInPeriod: 4, onTimeRate: 80, scheduledCompletedInPeriod: 5 },
      projects: { total: 5, active: 4, delayed: 1, tasks: 10, completedTasks: 7, overdueTasks: 1, taskCompletionRate: 70, budget: 2000, spend: 1500, budgetUtilizationRate: 75 },
      risk: { total: 6, open: 4, highExposure: 1, overdueReviews: 2, mitigationActions: 10, completedMitigations: 9, mitigationCompletionRate: 90, reviewsInPeriod: 3, reviewsPreviousPeriod: 2 },
    },
  };
  state.request.mockReset().mockResolvedValue({ json: async () => state.data });
});
afterEach(() => { cleanup(); localStorage.removeItem("assetflow-language"); window.history.replaceState({}, "", "/"); });

describe("KPI Dashboard metric scope and controls", () => {
  it("shows real service-request metrics independently from incidents with valid tracker links", () => {
    render(<KpiDashboard />);
    expect(screen.getByText("Incident KPIs")).toBeTruthy();
    const incidentRegion = screen.getByRole("region", { name: "Incident KPIs" });
    expect(incidentRegion.getAttribute("data-domain")).toBe("itsm");
    expect(incidentRegion.querySelector(".kpi-metric-card")).toBeTruthy();
    const requests = screen.getByRole("region", { name: "Service Request KPIs" });
    expect(within(requests).getByText("8")).toBeTruthy();
    expect(within(requests).getByText("7")).toBeTruthy();
    expect(within(requests).getByText("80%")).toBeTruthy();
    expect(within(requests).getByRole("link", { name: "Request Tracker" }).getAttribute("href")).toBe("/service-requests/tracker");
    expect(screen.getAllByRole("link").some(link => link.getAttribute("href") === "/incidents/tracker")).toBe(true);
    expect(screen.queryByText("Open Tickets")).toBeNull();
    expect(screen.queryByText(/outside SLA timeframe/)).toBeNull();
    expect(screen.queryByText("FCR Rate")).toBeNull();
    expect(screen.getByText("2 / 4 · In-service assets assigned")).toBeTruthy();
  });
  it.each([7, 30, 90])("uses a distinct cache and backend window for %i days", async days => {
    render(<KpiDashboard />);
    fireEvent.click(screen.getByRole("button", { name: `${days}d` }));
    expect(state.options.queryKey).toEqual(["/api/kpis", { days }]);
    await state.options.queryFn();
    expect(state.request).toHaveBeenLastCalledWith("GET", `/api/kpis?days=${days}`);
    expect(screen.getByRole("button", { name: `${days}d` }).getAttribute("aria-pressed")).toBe("true");
  });
  it("hides zero breakdown rows without changing totals or SLA denominators", () => {
    render(<KpiDashboard />);
    expect(screen.getByTestId("service-request-status-approved")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide zero rows" }));
    expect(screen.queryByTestId("service-request-status-approved")).toBeNull();
    expect(screen.getByTestId("service-request-status-completed").textContent).toContain("15");
    const requests = screen.getByRole("region", { name: "Service Request KPIs" });
    expect(within(requests).getByText("80%")).toBeTruthy();
    expect(within(requests).getByText(/SLA sample.*4.*5/)).toBeTruthy();
    expect(within(requests).getByText("8")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hide zero rows" }));
    expect(screen.getByTestId("service-request-status-approved")).toBeTruthy();
  });
  it("keeps live raw counters out of the KPI report headline", () => {
    state.data.presence = { activeUsersNow: 0, available: false };
    render(<KpiDashboard />);
    expect(screen.queryByText("Users active now")).toBeNull();
    expect(screen.queryByText("Session count temporarily unavailable.")).toBeNull();
    expect(screen.getByRole("region", { name: "Incident KPIs" })).toBeTruthy();
  });
  it("keeps filters compact and places snapshot guidance in an accessible disclosure", () => {
    render(<KpiDashboard />);
    expect(screen.getByTestId("kpi-filter-bar")).toBeTruthy();
    expect(screen.getByRole("button", { name: "30d" })).toBeTruthy();
    const guidance = screen.getByText("How to read these KPIs").closest("details");
    expect(guidance?.hasAttribute("open")).toBe(false);
    fireEvent.click(screen.getByText("How to read these KPIs"));
    expect(guidance?.hasAttribute("open")).toBe(true);
    expect(screen.getByText("KPI snapshot refreshes automatically every 60 seconds; use Refresh for an immediate update.")).toBeTruthy();
    expect(screen.getByText("For percentage metrics, the detail line shows the measured numerator and denominator when available; — means no eligible sample.")).toBeTruthy();
  });
  it("renders no-SLA data as unavailable rather than false 0% compliance", () => {
    state.data.serviceRequests.slaCompliance = null;
    state.data.serviceRequests.slaEligible = 0;
    render(<KpiDashboard />);
    const requests = screen.getByRole("region", { name: "Service Request KPIs" });
    expect(within(requests).queryByText("0%")).toBeNull();
    expect(within(requests).getByText("—")).toBeTruthy();
  });
  it("respects module visibility and translates the request metrics in Arabic RTL", () => {
    state.disabled.add("asset_management");
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><KpiDashboard /></LanguageProvider>);
    expect(screen.queryByText("Asset KPIs")).toBeNull();
    expect(screen.getByRole("region", { name: "مؤشرات طلبات الخدمة" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "إخفاء الصفوف ذات القيمة صفر" })).toBeTruthy();
    expect(document.documentElement.dir).toBe("rtl");
  });
  it("keeps a loaded snapshot visible if a background refresh fails", () => {
    state.error = true;
    render(<KpiDashboard />);
    expect(screen.getByText("Showing the last loaded snapshot. Refresh failed; retrying automatically.")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Service Request KPIs" })).toBeTruthy();
  });
  it("covers the nine domains with separate scope controls and metric definitions", () => {
    render(<KpiDashboard />);
    for (const label of [
      "Asset KPIs", "Employee KPIs", "CMDB & Infrastructure KPIs", "Vendor KPIs",
      "Financial KPIs", "Incident KPIs", "Operations KPIs", "Project Management KPIs",
      "Risk Management & Compliance KPIs",
    ]) expect(screen.getByRole("region", { name: label })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Domain scope" })).toBeTruthy();
    expect(screen.getAllByLabelText(/Metric formula and target/).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole("combobox", { name: "Domain scope" }), { target: { value: "risk" } });
    expect(screen.queryByRole("region", { name: "Asset KPIs" })).toBeNull();
    expect(screen.getByRole("region", { name: "Risk Management & Compliance KPIs" })).toBeTruthy();
  });
  it("renders each domain's independent aggregate instead of cloning a neighboring metric", () => {
    render(<KpiDashboard />);
    const expectedByDomain = new Map([
      ["Employee KPIs", "75%"],
      ["CMDB & Infrastructure KPIs", "90%"],
      ["Vendor KPIs", "70%"],
      ["Financial KPIs", "73%"],
      ["Operations KPIs", "80%"],
      ["Project Management KPIs", "70%"],
      ["Risk Management & Compliance KPIs", "90%"],
    ]);
    for (const [label, expected] of Array.from(expectedByDomain.entries())) {
      expect(within(screen.getByRole("region", { name: label })).getByText(expected)).toBeTruthy();
    }
  });
  it("shows translated all-domain scope and metric guidance in Arabic RTL", async () => {
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><KpiDashboard /></LanguageProvider>);
    expect(screen.getByRole("combobox", { name: "نطاق المجالات" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "مؤشرات إدارة المخاطر والامتثال" })).toBeTruthy();
    expect(document.documentElement.dir).toBe("rtl");
    fireEvent.focus(screen.getByRole("button", { name: "معادلة المؤشر والهدف: اكتمال إجراءات المعالجة" }));
    expect((await screen.findByRole("tooltip")).textContent).toContain("المعادلة: إجراءات المعالجة المكتملة");
  });

  it("shows suggested KPI thresholds and uses their default status colors in English", async () => {
    render(<KpiDashboard />);
    const incidents = screen.getByRole("region", { name: "Incident KPIs" });
    expect(within(incidents).getByText("75%").className).toContain("text-amber-500");
    fireEvent.focus(screen.getByRole("button", { name: "Metric formula and target: SLA Compliance" }));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("Suggested default: ≥90%; warning below 75%.");
  });

  it("uses saved KPI thresholds for status colors and target tooltips in English", async () => {
    state.data.kpiTargets = {
      incidentSlaCompliance: { good: 70, warn: 60, configured: true },
    };
    render(<KpiDashboard />);
    const incidents = screen.getByRole("region", { name: "Incident KPIs" });
    expect(within(incidents).getByText("75%").className).toContain("text-green-600");
    fireEvent.focus(screen.getByRole("button", { name: "Metric formula and target: SLA Compliance" }));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("Configured target: ≥70%; warning below 60%.");
  });

  it("shows suggested KPI thresholds in Arabic RTL", async () => {
    localStorage.setItem("assetflow-language", "ar");
    render(<LanguageProvider><KpiDashboard /></LanguageProvider>);
    fireEvent.focus(screen.getByRole("button", { name: "معادلة المؤشر والهدف: الالتزام بمستوى الخدمة" }));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("افتراضي مقترح");
    expect(tooltip.textContent).toContain("90%");
    expect(tooltip.textContent).toContain("75%");
    expect(document.documentElement.dir).toBe("rtl");
  });

  it("shows saved KPI thresholds in Arabic RTL", async () => {
    localStorage.setItem("assetflow-language", "ar");
    state.data.kpiTargets = {
      incidentSlaCompliance: { good: 70, warn: 60, configured: true },
    };
    render(<LanguageProvider><KpiDashboard /></LanguageProvider>);
    fireEvent.focus(screen.getByRole("button", { name: "معادلة المؤشر والهدف: الالتزام بمستوى الخدمة" }));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("الهدف المُعدّ");
    expect(tooltip.textContent).toContain("70%");
    expect(tooltip.textContent).toContain("60%");
    expect(document.documentElement.dir).toBe("rtl");
  });
});
