import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { Activity, AlertTriangle, Boxes, BriefcaseBusiness, Check, ChevronRight, CircleHelp, Clock3, CloudCog, FileCode2, LockKeyhole, RefreshCw, Server, ShieldAlert, ShieldCheck, TicketCheck, Wallet, Wrench } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useModules } from "@/hooks/use-modules";
import { getPersonaRoleKeys, isPersonaPageAllowed, isSystemAdministrator } from "@shared/personas";
import { isDemoViewer } from "@shared/demo-viewer";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import Header from "@/components/layout/header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PersonaDashboard } from "@/components/dashboard/persona-dashboard";
import { useLanguage } from "@/hooks/use-language";
import { apiRequest } from "@/lib/queryClient";
import { ServiceRequestMetricsPanel } from "@/components/dashboard/service-request-metrics";
import type { DashboardActivity, DashboardDomainMetrics, ServiceRequestMetrics } from "@shared/dashboard-metrics";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

type PriorityCounts = { P1: number; P2: number; P3: number; P4: number; Other?: number };

interface ExecutiveDashboard {
  presence?: { activeUsersNow: number; available?: boolean };
  serviceRequests?: ServiceRequestMetrics;
  projects?: { totalProjects: number };
  reportingWindow?: { days: 7 | 30 | 90 | null; from: string | null; through: string | null };
  identity: {
    activeEmployees: number;
    pendingOffboardingClearances: number;
    expiringAccessGrants: number;
    expiredAccessGrants: number;
  };
  infrastructure: {
    totalServers: number;
    serversOnline: number;
    serversMaintenance: number;
    serversOffline: number;
    activeApplications: number;
    configurationFiles: number;
  };
  serviceDesk: {
    openIncidentsByPriority: PriorityCounts;
    pendingCabApprovals: number;
    slaDueSoonCount: number;
    slaBreachedCount: number;
    resolutionSla: { withinSla: number; breached: number };
  };
  itam: {
    hardwareAssetValuation: number;
    softwareSeatUtilization: number | null;
    usedSeats?: number;
    totalSeats?: number;
    contractsExpiring30Days: number;
  };
  accessExpiry: { valid: number; expiring: number; expired: number };
  applicationCriticality: PriorityCounts;
  attentionQueue: Array<{
    id: string;
    type: string;
    title: string;
    description: string;
    href: string;
    priority: string;
    createdAt: string | null;
  }>;
  domainMetrics?: DashboardDomainMetrics;
  recentActivity?: DashboardActivity[];
}

const PRIORITY_COLORS: Record<keyof PriorityCounts, string> = {
  Other: "#64748b",
  P1: "#e11d48",
  P2: "#d97706",
  P3: "#2563eb",
  P4: "#64748b",
};

const numberFormat = new Intl.NumberFormat("en-US");
const currencyFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

function safeNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function Metric({
  label,
  value,
  detail,
  icon: Icon,
  tone = "blue",
}: {
  label: string;
  value: string | number;
  detail?: string;
  icon: ComponentType<{ className?: string }>;
  tone?: "blue" | "amber" | "red" | "slate";
}) {
  const { t } = useLanguage();
  const tones = {
    blue: "bg-blue-50 text-blue-700",
    amber: "bg-amber-50 text-amber-700",
    red: "bg-rose-50 text-rose-700",
    slate: "bg-slate-100 text-slate-600",
  };
  const content = (
    <div className="metric-card min-w-0 rounded-xl border border-border bg-card p-2.5 shadow-sm transition-colors duration-200 hover:border-primary/40">
      <div className="flex items-start justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-[0.13em] text-muted-foreground">{t(label)}</p>
        <span data-dashboard-tone={tone} className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tones[tone]}`}><Icon className="h-4 w-4" /></span>
      </div>
      <p className="mt-2 font-mono text-[26px] font-semibold leading-none tracking-tight text-foreground">{value}</p>
      {detail && <p className="mt-1.5 text-xs text-muted-foreground">{t(detail)}</p>}
    </div>
  );
  return content;
}

function SectionTitle({ kicker, title, aside }: { kicker: string; title: string; aside?: ReactNode }) {
  const { t } = useLanguage();
  return (
    <div className="mb-2.5 flex items-end justify-between gap-3">
      <div>
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary">{t(kicker)}</p>
        <h2 className="mt-1 text-lg font-bold tracking-tight text-foreground">{t(title)}</h2>
      </div>
      {aside}
    </div>
  );
}

function LoadingDashboard() {
  return (
    <div className="space-y-6 p-4 md:p-6">
      <Skeleton className="h-28 rounded-2xl" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
      <div className="grid gap-4 xl:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-64 rounded-xl" />)}</div>
    </div>
  );
}

function BreakdownBar({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const { t } = useLanguage();
  const safeValue = safeNumber(value);
  const safeTotal = safeNumber(total);
  const percent = safeTotal > 0 ? (safeValue / safeTotal) * 100 : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{t(label)}</span>
        <span className="font-mono font-semibold text-foreground">{numberFormat.format(safeValue)} <span className="font-sans font-normal text-muted-foreground">· {percent.toFixed(0)}%</span></span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(percent, 100)}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}

function EmptyChart({ children }: { children: ReactNode }) {
  return <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-border bg-muted/40 text-center text-sm text-muted-foreground">{children}</div>;
}

function DashboardLink({ href, className, children }: { href?: string; className: string; children: ReactNode }) {
  return href
    ? <Link href={href} className={className}>{children}</Link>
    : <div className={className}>{children}</div>;
}

export function DashboardLegacy() {
  const { t } = useLanguage();
  const [timeframe, setTimeframe] = useState<7 | 30 | 90>(30);
  const [hideZeroRows, setHideZeroRows] = useState(false);
  const { user, isLoading: isAuthLoading } = useAuth();
  const { isModuleEnabled, isLoading: isModulesLoading } = useModules();
  const assetEnabled = isModuleEnabled("asset_management");
  const cmdbEnabled = isModuleEnabled("cmdb");
  const itsmEnabled = isModuleEnabled("itsm");
  const roleNames = user?.roles?.map(role => role.name) ?? [];
  const personaRoles = getPersonaRoleKeys(roleNames);
  const isExecutiveViewer = isSystemAdministrator(user) || isDemoViewer(roleNames) ||
    personaRoles.includes("it_manager");
  const { data, isLoading, isError, refetch, isFetching, dataUpdatedAt } = useQuery<ExecutiveDashboard>({
    queryKey: ["/api/dashboard/executive", { days: timeframe }],
    queryFn: () => apiRequest("GET", `/api/dashboard/executive?days=${timeframe}`).then((response) => response.json()),
    enabled: isExecutiveViewer && !isAuthLoading && !isModulesLoading,
    refetchInterval: 15_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const canNavigate = (href: string, moduleKey: string, permission?: string | string[]) =>
    isModuleEnabled(moduleKey) &&
    (!permission || isSystemAdministrator(user) || (Array.isArray(permission)
      ? permission.some((item) => user?.permissions?.includes(item))
      : !!user?.permissions?.includes(permission))) &&
    isPersonaPageAllowed(roleNames, user?.permissions ?? [], href, user?.employeeId, user?.assignedProjectIds ?? []);
  const userManagementHref = (isSystemAdministrator(user) || !!user?.permissions?.includes("user_view")) &&
    isPersonaPageAllowed(roleNames, user?.permissions ?? [], "/users", user?.employeeId, user?.assignedProjectIds ?? [])
      ? "/users"
      : undefined;
  const metricLink = (label: string) => {
    const routes: Record<string, [string, string, string | string[] | undefined]> = {
      "Active employees": ["/employees", "asset_management", ["employee_update", "offboarding_approve", "system_admin"]],
      "Offboarding clearance": ["/employees", "asset_management", ["employee_update", "offboarding_approve", "system_admin"]],
      "Grants expiring": ["/access-governance", "asset_management", ["employee_update", "access_governance_view", "system_admin"]],
      "Expired grants": ["/access-governance", "asset_management", ["employee_update", "access_governance_view", "system_admin"]],
      "Server estate": ["/servers", "cmdb", ["asset_update", "cmdb_view", "system_admin"]],
      "In maintenance": ["/servers", "cmdb", ["asset_update", "cmdb_view", "system_admin"]],
      "Offline servers": ["/servers", "cmdb", ["asset_update", "cmdb_view", "system_admin"]],
      "Active applications": ["/applications", "cmdb", ["asset_update", "cmdb_view", "system_admin"]],
      "Total Projects": ["/projects", "project_management", undefined],
      "Open incidents": ["/incidents/tracker", "itsm", undefined],
      "CAB approvals": ["/changes", "itsm", undefined],
       "SLA due soon": ["/incidents/tracker", "itsm", undefined],
       "SLA breached": ["/incidents/tracker", "itsm", undefined],
      "Hardware valuation": ["/assets", "asset_management", undefined],
      "Software seats": ["/assets", "asset_management", undefined],
      "Renewals due": ["/finance/contracts", "asset_management", undefined],
      "Vendor reviews due": ["/vendors", "asset_management", "vendor_view"],
      "Active vendors": ["/vendors", "asset_management", "vendor_view"],
      "Overdue invoices": ["/finance/purchase-invoices", "asset_management", ["finance_view", "purchase_order_update", "system_admin"]],
      "Pending purchase orders": ["/finance/purchase-orders", "asset_management", ["finance_view", "purchase_order_update", "system_admin"]],
      "Budget utilization": ["/finance/budgets", "asset_management", ["finance_view", "budget_view", "system_admin"]],
      "Overdue maintenance": ["/maintenance", "asset_management", undefined],
      "Maintenance due soon": ["/maintenance", "asset_management", undefined],
      "Maintenance on-time rate": ["/maintenance", "asset_management", undefined],
      "Delayed projects": ["/projects", "project_management", ["project_view", "project_manage", "system_admin"]],
      "Active projects": ["/projects", "project_management", ["project_view", "project_manage", "system_admin"]],
      "Overdue project tasks": ["/projects", "project_management", ["project_view", "project_manage", "system_admin"]],
      "Overdue risk reviews": ["/risks", "risk_management", ["risk_manage", "change_manage", "compliance_view", "audit_view", "system_admin"]],
      "High exposure risks": ["/risks", "risk_management", ["risk_manage", "change_manage", "compliance_view", "audit_view", "system_admin"]],
      "Open risks": ["/risks", "risk_management", ["risk_manage", "change_manage", "compliance_view", "audit_view", "system_admin"]],
      "Mitigation completion": ["/risks", "risk_management", ["risk_manage", "change_manage", "compliance_view", "audit_view", "system_admin"]],
      "Vendor certifications": ["/vendors", "asset_management", "vendor_view"],
    };
    const route = routes[label];
    const filters: Record<string, string> = {
      "Offboarding clearance": "?view=disabled",
      "Active vendors": "?status=active",
      "Active projects": "?status=Active",
      "Delayed projects": "?healthStatus=Delayed",
      "Overdue maintenance": "?overdue=true",
    };
    return route && canNavigate(route[0], route[1], route[2]) ? route[0] + (filters[label] ?? "") : undefined;
  };
  const renderMetric = (props: Parameters<typeof Metric>[0]) => {
    const metric = <Metric {...props} />;
    const href = metricLink(props.label);
    return href ? <Link key={props.label} href={href} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{metric}</Link> : <div key={props.label}>{metric}</div>;
  };
  const snapshotCard = (label: string, value: number, href?: string, detail = "Current total · all dates") => {
    const safeValue = safeNumber(value);
    const content = <><p className="text-xs font-semibold text-muted-foreground">{t(label)}</p><p className="mt-1 font-mono text-2xl font-semibold text-foreground">{numberFormat.format(safeValue)}</p><p title={t(detail)} className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{t(detail)}</p></>;
    return href
      ? <Link key={label} href={href} aria-label={`${t(label)} ${numberFormat.format(safeValue)}`} className="min-w-0 rounded-xl border border-border bg-card px-3 py-2 shadow-sm transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{content}</Link>
      : <div key={label} className="min-w-0 rounded-xl border border-border bg-card px-3 py-2 shadow-sm">{content}</div>;
  };
  const filteredPriorityData = data ? priorityData(data.serviceDesk?.openIncidentsByPriority).filter((item) => !hideZeroRows || item.value > 0) : [];
  const filteredAccessData = data ? accessData(data.accessExpiry, t).filter((item) => !hideZeroRows || item.value > 0) : [];
  const attentionQueue = Array.isArray(data?.attentionQueue) ? data.attentionQueue : [];
  const visibleCriticalities = data ? (["P1", "P2", "P3", "P4", "Other"] as const).filter((priority) => !hideZeroRows || safeNumber(data.applicationCriticality?.[priority]) > 0) : [];
  const domain = data?.domainMetrics;
  const hrefModule: Record<string, [string, string | string[] | undefined]> = {
    "/assets": ["asset_management", undefined],
    "/assignments": ["asset_management", undefined],
    "/finance/budgets": ["asset_management", ["finance_view", "budget_view", "system_admin"]],
    "/problems": ["itsm", ["problem_view", "system_admin"]],
    "/employees": ["asset_management", ["employee_update", "offboarding_approve", "system_admin"]],
    "/vendors": ["asset_management", ["vendor_view", "vendor_update", "finance_view", "system_admin"]],
    "/finance/purchase-invoices": ["asset_management", ["finance_view", "purchase_order_update", "system_admin"]],
    "/finance/purchase-orders": ["asset_management", ["finance_view", "purchase_order_update", "system_admin"]],
    "/maintenance": ["asset_management", undefined],
    "/projects": ["project_management", ["project_view", "project_manage", "system_admin"]],
    "/risks": ["risk_management", ["risk_manage", "change_manage", "compliance_view", "audit_view", "system_admin"]],
    "/servers": ["cmdb", ["cmdb_view", "asset_update", "system_admin"]],
    "/applications": ["cmdb", ["cmdb_view", "asset_update", "system_admin"]],
    "/changes": ["itsm", ["change_view_all", "change_view_own", "system_admin"]],
    "/incidents/tracker": ["itsm", ["ticket_view_all", "ticket_view_own", "system_admin"]],
    "/service-requests/tracker": ["itsm", ["ticket_view_all", "ticket_view_own", "system_admin"]],
  };
  const canOpenHref = (href: string) => {
    const [moduleKey, permissions] = hrefModule[href] ?? ["", undefined];
    return !!moduleKey && canNavigate(href, moduleKey, permissions);
  };
  const visibleAttentionQueue = attentionQueue.filter(item => canOpenHref(item.href));
  const visibleActivity = (data?.recentActivity ?? []).filter(item => canOpenHref(item.href));
  const attentionHref = (item: ExecutiveDashboard["attentionQueue"][number]) => {
    if (item.type === "overdue_maintenance") return `${item.href}?overdue=true`;
    if (item.type === "offline_server") return `${item.href}?search=${encodeURIComponent(item.title)}`;
    if (item.type === "overdue_risk_review") return `${item.href}?search=${encodeURIComponent(item.title.replace(/^Risk review overdue: /, ""))}`;
    if (item.type === "overdue_project_task") return `${item.href}?search=${encodeURIComponent(item.description)}`;
    if (item.type === "vendor_certification") return `${item.href}?search=${encodeURIComponent(item.description)}`;
    return item.href;
  };

  if (isAuthLoading || isModulesLoading) return <LoadingDashboard />;
  if (!isExecutiveViewer && user) return <PersonaDashboard user={user} />;

  return (
    <div className="executive-dashboard min-h-[100dvh] flex-1 overflow-y-auto bg-background">
      <Header
        title="Executive dashboard"
        description="Live queues, alerts, exceptions and recent activity across enabled workspaces."
        showAddButton={false}
        showSearch={false}
        compactTitleActions
      >
        <div className="flex min-w-0 flex-col gap-1.5 text-start lg:items-end">
          <div className="flex flex-wrap items-center gap-2 lg:justify-end">
            <span className="me-1 text-xs font-semibold text-muted-foreground">{t("Timeframe")}</span>
            {([7, 30, 90] as const).map((days) => <Button key={days} type="button" size="sm" variant={timeframe === days ? "default" : "outline"} className="h-11 min-w-11 px-3" aria-pressed={timeframe === days} onClick={() => setTimeframe(days)}>{days}d</Button>)}
            <label className="ms-auto flex min-h-11 cursor-pointer items-center gap-2 text-xs font-medium text-foreground lg:ms-1">
              <input type="checkbox" checked={hideZeroRows} onChange={(event) => setHideZeroRows(event.target.checked)} className="h-4 w-4 accent-primary" />
              {t("Hide zero rows")}
            </label>
            <Button type="button" size="sm" variant="outline" className="min-h-11 gap-2" onClick={() => void refetch()} disabled={isFetching} aria-label={t("Refresh dashboard now")}>
              <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
              {t("Refresh")}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground lg:justify-end">
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />{t("Live · refreshes every 15 seconds")}</span>
            {dataUpdatedAt > 0 && <span>{t("Last updated")}: {new Date(dataUpdatedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>}
          </div>
          <p className="text-start text-[11px] text-muted-foreground lg:text-end">{t("Timeframe applies to incident/request resolutions, maintenance completion, and risk review events; live queues are current.")}</p>
          <p className="text-start text-[11px] text-muted-foreground lg:text-end">{t("Hide zero rows affects breakdowns only, not totals or percentages.")}</p>
        </div>
      </Header>

      {isLoading && !data ? <LoadingDashboard /> : !data ? (
        <main className="p-4 md:p-6">
          <Card className="mx-auto max-w-2xl border-rose-200 bg-rose-50">
            <CardContent className="flex flex-col items-center px-6 py-12 text-center">
              <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-rose-700"><AlertTriangle className="h-6 w-6" /></span>
              <h2 className="text-lg font-semibold text-rose-950">{t("Executive data is unavailable")}</h2>
              <p className="mt-2 max-w-md text-sm text-rose-800/80">{t("We could not retrieve the current operational snapshot. Try again in a moment.")}</p>
              <Button onClick={() => refetch()} variant="outline" className="mt-5 border-rose-200 text-rose-700 hover:bg-rose-100">
                <RefreshCw className={`me-2 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} /> {t("Retry")}
              </Button>
            </CardContent>
          </Card>
        </main>
      ) : (
        <main className="space-y-2.5 p-3 pb-5 sm:p-4 lg:space-y-3 lg:p-4" data-testid="executive-dashboard">
          {isError && (
            <div
              role="status"
              aria-live="polite"
              data-testid="dashboard-stale-indicator"
              className="flex flex-col justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-foreground sm:flex-row sm:items-center"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
                <span>{t("Showing the last loaded snapshot. Refresh failed; retrying automatically.")}</span>
              </div>
              <Button type="button" size="sm" variant="outline" className="min-h-11 w-full gap-2 sm:w-auto" onClick={() => void refetch()}>
                <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
                {t("Retry now")}
              </Button>
            </div>
          )}
          <section className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" aria-label={t("Operational snapshot")}>
            {snapshotCard(
              "Users active now",
              safeNumber(data.presence?.activeUsersNow),
              userManagementHref,
              data.presence?.available === false ? "Session count temporarily unavailable."
                : "Unique signed-in users with an unexpired session; separate from Active employees.",
            )}
            {assetEnabled && snapshotCard("Active employees", safeNumber(data.identity?.activeEmployees), metricLink("Active employees"))}
            {itsmEnabled && snapshotCard("Open incidents", Object.values(data.serviceDesk?.openIncidentsByPriority ?? {}).reduce((sum, n) => sum + safeNumber(n), 0), metricLink("Open incidents"))}
            {isModuleEnabled("project_management") && snapshotCard("Total Projects", safeNumber(data.projects?.totalProjects), metricLink("Total Projects"))}
          </section>

          {assetEnabled && <section>
            <SectionTitle kicker="01 / People & access" title="Identity exposure" />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {renderMetric({ label: "Active employees", value: numberFormat.format(safeNumber(data.identity?.activeEmployees)), detail: "Current workforce", icon: BriefcaseBusiness, tone: "slate" })}
              {renderMetric({ label: "Offboarding clearance", value: numberFormat.format(safeNumber(data.identity?.pendingOffboardingClearances)), detail: "Pending removal checks", icon: ShieldCheck, tone: data.identity?.pendingOffboardingClearances ? "amber" : "blue" })}
              {renderMetric({ label: "Grants expiring", value: numberFormat.format(safeNumber(data.identity?.expiringAccessGrants)), detail: "Access due to expire", icon: Clock3, tone: data.identity?.expiringAccessGrants ? "amber" : "blue" })}
              {renderMetric({ label: "Expired grants", value: numberFormat.format(safeNumber(data.identity?.expiredAccessGrants)), detail: "Require review", icon: LockKeyhole, tone: data.identity?.expiredAccessGrants ? "red" : "blue" })}
            </div>
          </section>}

          {assetEnabled && domain && <section>
            <SectionTitle kicker="People" title="Employee governance" />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {renderMetric({ label: "Active employees", value: numberFormat.format(domain.employees.active), detail: `${numberFormat.format(domain.employees.total)} ${t("employee records · current")}`, icon: BriefcaseBusiness, tone: "slate" })}
              {renderMetric({ label: "Offboarding clearance", value: numberFormat.format(domain.employees.pendingOffboarding), detail: domain.employees.offboardingCompletionRate == null ? "No completed offboarding records to rate." : `${domain.employees.offboardingCompletionRate}% ${t("complete")} · ${domain.employees.completedOffboarding}/${domain.employees.offboardingEligible}`, icon: ShieldCheck, tone: domain.employees.pendingOffboarding ? "amber" : "blue" })}
            </div>
          </section>}

          {cmdbEnabled && <section>
            <SectionTitle kicker="02 / Technology estate" title="Infrastructure health" />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {renderMetric({ label: "Server estate", value: numberFormat.format(safeNumber(data.infrastructure?.totalServers)), detail: `${numberFormat.format(safeNumber(data.infrastructure?.serversOnline))} ${t("online")}`, icon: Server, tone: "slate" })}
              {renderMetric({ label: "In maintenance", value: numberFormat.format(safeNumber(data.infrastructure?.serversMaintenance)), detail: "Servers under maintenance", icon: Wrench, tone: "amber" })}
              {renderMetric({ label: "Offline servers", value: numberFormat.format(safeNumber(data.infrastructure?.serversOffline)), detail: "Outside expected state", icon: CloudCog, tone: data.infrastructure?.serversOffline ? "red" : "blue" })}
              {renderMetric({ label: "Active applications", value: numberFormat.format(safeNumber(data.infrastructure?.activeApplications)), detail: `${numberFormat.format(safeNumber(data.infrastructure?.configurationFiles))} ${t("configuration files")}`, icon: Boxes, tone: "blue" })}
            </div>
          </section>}

          {(itsmEnabled || assetEnabled) && <div className={`grid min-w-0 gap-3.5 xl:gap-4 ${itsmEnabled && assetEnabled ? "xl:grid-cols-[1.05fr_0.95fr]" : ""}`}>
            {itsmEnabled && <Card className="border-border bg-card shadow-sm">
              <CardContent className="p-3 md:p-4">
              <SectionTitle kicker="03 / Service management" title="Service desk pressure" aside={<TicketCheck className="h-4 w-4 text-primary" />} />
                <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
                  <div>
                    <p className="mb-3 text-xs font-semibold text-muted-foreground">{t("Open incidents by priority")}</p>
                    <div className="h-32 w-full min-w-0 sm:h-36">
                      {filteredPriorityData.some((n) => n.value > 0) ? (
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={filteredPriorityData} margin={{ top: 4, right: 4, bottom: 0, left: -22 }}>
                            <CartesianGrid stroke="#e2e8f0" vertical={false} />
                            <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: "#64748b", fontSize: 11 }} />
                            <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={{ fill: "#94a3b8", fontSize: 10 }} />
                            <Tooltip cursor={{ fill: "#eff6ff" }} contentStyle={{ border: "1px solid #e2e8f0", borderRadius: 10, fontSize: 12 }} />
                            <Bar dataKey="value" name={t("Incidents")} radius={[4, 4, 0, 0]} maxBarSize={34}>
                              {filteredPriorityData.map((item) => <Cell key={item.name} fill={item.fill} />)}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      ) : <EmptyChart>{t("No open incidents reported.")}</EmptyChart>}
                    </div>
                    {hideZeroRows && filteredPriorityData.length === 0 && <p className="mt-1 text-center text-xs text-muted-foreground">{t("No non-zero priority rows to show.")}</p>}
                  </div>
                    <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2">
                      <DashboardLink href={metricLink("CAB approvals")} className="dashboard-tint-blue block rounded-lg bg-blue-50 p-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-blue-700">{t("CAB approvals")}</p>
                        <p className="mt-1 font-mono text-2xl font-semibold text-slate-900">{numberFormat.format(safeNumber(data.serviceDesk.pendingCabApprovals))}</p>
                        <p className="text-[11px] text-slate-500">{t("awaiting decision")}</p>
                      </DashboardLink>
                       <DashboardLink href={metricLink("SLA due soon")} className="dashboard-tint-amber block rounded-lg bg-amber-50 p-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                         <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-amber-700">{t("SLA due soon")}</p>
                         <p className="mt-1 font-mono text-2xl font-semibold text-amber-800">{numberFormat.format(safeNumber(data.serviceDesk.slaDueSoonCount))}</p>
                         <p className="text-[11px] text-amber-700/70">{t("Open incidents due in the next 4 hours")}</p>
                      </DashboardLink>
                       <DashboardLink href={metricLink("SLA breached")} className="dashboard-tint-amber block rounded-lg bg-amber-50 p-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                         <p className="text-[10px] font-semibold uppercase tracking-[0.12em]">{t("SLA breached")}</p>
                         <p className="mt-1 font-mono text-2xl font-semibold">{numberFormat.format(safeNumber(data.serviceDesk.slaBreachedCount))}</p>
                         <p className="text-[11px]">{t("Open incidents past resolution due time")}</p>
                       </DashboardLink>
                    </div>
                    <div className="rounded-lg border border-border p-2.5">
                      <div className="mb-2 flex items-center justify-between">
                         <p className="text-xs font-semibold text-muted-foreground">{t("Resolution SLA")}</p>
                         <span className="font-mono text-sm font-semibold text-foreground">{safeNumber(data.serviceDesk.resolutionSla?.withinSla) + safeNumber(data.serviceDesk.resolutionSla?.breached) > 0 ? `${percent(safeNumber(data.serviceDesk.resolutionSla?.withinSla), safeNumber(data.serviceDesk.resolutionSla?.withinSla) + safeNumber(data.serviceDesk.resolutionSla?.breached))}% ${t("within SLA")}` : "—"}</span>
                      </div>
                      <div className="flex h-2 overflow-hidden rounded-full bg-rose-100">
                        <div className="bg-emerald-600 transition-[width] duration-500" style={{ width: `${percent(safeNumber(data.serviceDesk.resolutionSla?.withinSla), safeNumber(data.serviceDesk.resolutionSla?.withinSla) + safeNumber(data.serviceDesk.resolutionSla?.breached))}%` }} />
                      </div>
                      <div className="mt-2 flex justify-between text-[11px]">
                        {(!hideZeroRows || safeNumber(data.serviceDesk.resolutionSla?.withinSla) > 0) && <span className="flex items-center gap-1.5 text-emerald-700"><span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />{numberFormat.format(safeNumber(data.serviceDesk.resolutionSla?.withinSla))} {t("within")}</span>}
                        {(!hideZeroRows || safeNumber(data.serviceDesk.resolutionSla?.breached) > 0) && <span className="flex items-center gap-1.5 text-rose-700"><span className="h-1.5 w-1.5 rounded-full bg-rose-600" />{numberFormat.format(safeNumber(data.serviceDesk.resolutionSla?.breached))} {t("breached")}</span>}
                        {hideZeroRows && safeNumber(data.serviceDesk.resolutionSla?.withinSla) + safeNumber(data.serviceDesk.resolutionSla?.breached) === 0 && <span className="text-muted-foreground">{t("No resolutions in the selected timeframe.")}</span>}
                      </div>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>}

            {assetEnabled && <Card className="min-w-0 border-border bg-card shadow-sm">
              <CardContent className="p-3 md:p-4">
                <SectionTitle kicker="04 / Access governance" title="Access expiry posture" aside={<LockKeyhole className="h-4 w-4 text-primary" />} />
                <div className="grid min-w-0 items-center gap-3 sm:grid-cols-[minmax(112px,140px)_minmax(0,1fr)]">
                  <div className="flex flex-col items-center gap-1.5">
                    <div className="relative mx-auto h-28 w-28 sm:h-32 sm:w-32">
                      {safeNumber(data.accessExpiry?.valid) + safeNumber(data.accessExpiry?.expiring) + safeNumber(data.accessExpiry?.expired) > 0 && (!hideZeroRows || filteredAccessData.some((entry) => entry.value > 0)) ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie data={filteredAccessData} dataKey="value" nameKey="name" innerRadius={38} outerRadius={54} stroke="none" paddingAngle={3}>
                            {filteredAccessData.map((entry) => <Cell key={entry.name} fill={entry.fill} />)}
                          </Pie>
                          <Tooltip contentStyle={{ border: "1px solid #e2e8f0", borderRadius: 10, fontSize: 12 }} />
                        </PieChart>
                      </ResponsiveContainer>
                      ) : <div className="absolute inset-2 rounded-full border-[12px] border-secondary" aria-label={t("No access grants reported.")} />}
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                        <span className="font-mono text-xl font-semibold text-foreground">{numberFormat.format(safeNumber(data.accessExpiry?.valid) + safeNumber(data.accessExpiry?.expiring) + safeNumber(data.accessExpiry?.expired))}</span>
                        <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">{t("grants")}</span>
                      </div>
                    </div>
                    {safeNumber(data.accessExpiry?.valid) + safeNumber(data.accessExpiry?.expiring) + safeNumber(data.accessExpiry?.expired) === 0 && (
                      <p className="text-center text-[11px] font-medium text-muted-foreground">{t("No access grants reported.")}</p>
                    )}
                  </div>
                  <div className="space-y-3">
                    {(!hideZeroRows || safeNumber(data.accessExpiry?.valid) > 0) && <BreakdownBar label="Valid" value={safeNumber(data.accessExpiry?.valid)} total={safeNumber(data.accessExpiry?.valid) + safeNumber(data.accessExpiry?.expiring) + safeNumber(data.accessExpiry?.expired)} color="#059669" />}
                    {(!hideZeroRows || safeNumber(data.accessExpiry?.expiring) > 0) && <BreakdownBar label="Expiring" value={safeNumber(data.accessExpiry?.expiring)} total={safeNumber(data.accessExpiry?.valid) + safeNumber(data.accessExpiry?.expiring) + safeNumber(data.accessExpiry?.expired)} color="#d97706" />}
                    {(!hideZeroRows || safeNumber(data.accessExpiry?.expired) > 0) && <BreakdownBar label="Expired" value={safeNumber(data.accessExpiry?.expired)} total={safeNumber(data.accessExpiry?.valid) + safeNumber(data.accessExpiry?.expiring) + safeNumber(data.accessExpiry?.expired)} color="#e11d48" />}
                    {hideZeroRows && filteredAccessData.length === 0 && <p className="text-xs text-muted-foreground">{t("No non-zero access rows to show.")}</p>}
                  </div>
                </div>
              </CardContent>
            </Card>}
          </div>}

          {itsmEnabled && <ServiceRequestMetricsPanel metrics={data.serviceRequests} hideZeroRows={hideZeroRows}
            href={canNavigate("/service-requests/tracker", "itsm") ? "/service-requests/tracker" : undefined} />}

          {assetEnabled && domain && <section>
            <SectionTitle kicker="Vendors" title="Vendor posture" />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {renderMetric({ label: "Active vendors", value: numberFormat.format(domain.vendors.active), detail: `${numberFormat.format(domain.vendors.total)} ${t("total · current")}`, icon: BriefcaseBusiness, tone: "slate" })}
              {renderMetric({ label: "Vendor reviews due", value: numberFormat.format(domain.vendors.reviewsDue), detail: "Active vendor reviews due within 30 days", icon: Clock3, tone: domain.vendors.reviewsDue ? "amber" : "blue" })}
              {renderMetric({ label: "Vendor certifications", value: domain.vendors.certificationCurrencyRate == null ? "—" : `${domain.vendors.certificationCurrencyRate}%`, detail: `${domain.vendors.currentCertifications}/${domain.vendors.certifications} ${t("registered certifications current")}`, icon: ShieldCheck, tone: domain.vendors.certificationCurrencyRate != null && domain.vendors.certificationCurrencyRate < 100 ? "amber" : "blue" })}
            </div>
          </section>}

          {assetEnabled && domain && <section>
            <SectionTitle kicker="Financial" title="Financial controls" />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {renderMetric({ label: "Budget utilization", value: domain.financial.budgetUtilizationRate == null ? "—" : `${domain.financial.budgetUtilizationRate}%`, detail: `${numberFormat.format(domain.financial.spend)} / ${numberFormat.format(domain.financial.budget)} · ${t("Current fiscal year")}`, icon: Wallet, tone: domain.financial.budgetUtilizationRate != null && domain.financial.budgetUtilizationRate > 100 ? "red" : "blue" })}
              {renderMetric({ label: "Overdue invoices", value: numberFormat.format(domain.financial.overdueInvoices), detail: "Unpaid invoices past due date", icon: AlertTriangle, tone: domain.financial.overdueInvoices ? "red" : "blue" })}
              {renderMetric({ label: "Pending purchase orders", value: numberFormat.format(domain.financial.pendingPurchaseOrders), detail: "Purchase orders currently pending", icon: Clock3, tone: domain.financial.pendingPurchaseOrders ? "amber" : "blue" })}
            </div>
          </section>}

          {assetEnabled && domain && <section>
            <SectionTitle kicker="Operations" title="Maintenance operations" />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {renderMetric({ label: "Maintenance due soon", value: numberFormat.format(domain.operations.dueMaintenance), detail: "Active schedules due within 30 days", icon: Wrench, tone: domain.operations.dueMaintenance ? "amber" : "blue" })}
              {renderMetric({ label: "Overdue maintenance", value: numberFormat.format(domain.operations.overdueMaintenance), detail: "Active schedules past due date", icon: AlertTriangle, tone: domain.operations.overdueMaintenance ? "red" : "blue" })}
              {renderMetric({ label: "Maintenance on-time rate", value: domain.operations.onTimeRate == null ? "—" : `${domain.operations.onTimeRate}%`, detail: `${domain.operations.onTimeInPeriod}/${domain.operations.scheduledCompletedInPeriod} · ${t("Scheduled completions in period")}`, icon: Check, tone: domain.operations.onTimeRate != null && domain.operations.onTimeRate >= 90 ? "blue" : "amber" })}
            </div>
          </section>}

          {isModuleEnabled("project_management") && domain && <section>
            <SectionTitle kicker="Project Management" title="Project delivery" />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {renderMetric({ label: "Active projects", value: numberFormat.format(domain.projects.active), detail: `${numberFormat.format(domain.projects.total)} ${t("project records · current")}`, icon: BriefcaseBusiness, tone: "slate" })}
              {renderMetric({ label: "Delayed projects", value: numberFormat.format(domain.projects.delayed), detail: "Delayed health or active target date passed", icon: AlertTriangle, tone: domain.projects.delayed ? "amber" : "blue" })}
              {renderMetric({ label: "Overdue project tasks", value: numberFormat.format(domain.projects.overdueTasks), detail: "Open tasks past due date", icon: Clock3, tone: domain.projects.overdueTasks ? "red" : "blue" })}
            </div>
          </section>}

          {isModuleEnabled("risk_management") && domain && <section>
            <SectionTitle kicker="Risk Management & Compliance" title="Risk and review posture" />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
              {renderMetric({ label: "Open risks", value: numberFormat.format(domain.risk.open), detail: `${numberFormat.format(domain.risk.total)} ${t("risk records · current")}`, icon: ShieldAlert, tone: "slate" })}
              {renderMetric({ label: "High exposure risks", value: numberFormat.format(domain.risk.highExposure), detail: "Open risks with inherent score 15 or higher", icon: AlertTriangle, tone: domain.risk.highExposure ? "red" : "blue" })}
              {renderMetric({ label: "Overdue risk reviews", value: numberFormat.format(domain.risk.overdueReviews), detail: "Open risks past next review date", icon: Clock3, tone: domain.risk.overdueReviews ? "amber" : "blue" })}
              {renderMetric({ label: "Mitigation completion", value: domain.risk.mitigationCompletionRate == null ? "—" : `${domain.risk.mitigationCompletionRate}%`, detail: `${domain.risk.completedMitigations}/${domain.risk.mitigationActions} ${t("actions completed · all time")}`, icon: ShieldCheck, tone: domain.risk.mitigationCompletionRate != null && domain.risk.mitigationCompletionRate >= 90 ? "blue" : "amber" })}
            </div>
          </section>}

          {(cmdbEnabled || assetEnabled) && <section className={`grid gap-3 xl:gap-3.5 ${cmdbEnabled && assetEnabled ? "xl:grid-cols-[0.9fr_1.1fr]" : ""}`}>
            {cmdbEnabled && <Card className="border-border bg-card shadow-sm">
              <CardContent className="p-3 md:p-4">
                <SectionTitle kicker="05 / Application portfolio" title="Criticality mix" aside={<FileCode2 className="h-4 w-4 text-primary" />} />
                <div className="space-y-3">
                  {visibleCriticalities.map((priority) => (
                    <BreakdownBar key={priority} label={`${priority} · ${priorityLabel(priority)}`} value={safeNumber(data.applicationCriticality?.[priority])} total={Object.values(data.applicationCriticality ?? {}).reduce((sum, count) => sum + safeNumber(count), 0)} color={PRIORITY_COLORS[priority]} />
                  ))}
                  {hideZeroRows && visibleCriticalities.length === 0 && <p className="text-xs text-muted-foreground">{t("No non-zero criticality rows to show.")}</p>}
                </div>
                <div className="mt-3 border-t border-border pt-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">{t("Tracked applications")}</span>
                    <span className="font-mono font-semibold text-foreground">{numberFormat.format(Object.values(data.applicationCriticality ?? {}).reduce((sum, count) => sum + safeNumber(count), 0))}</span>
                  </div>
                </div>
              </CardContent>
            </Card>}

            {assetEnabled && <Card className="border-border bg-card shadow-sm">
              <CardContent className="p-3 md:p-4">
                <SectionTitle kicker="06 / Asset & commercial management" title="Spend and commitments" aside={<Wallet className="h-4 w-4 text-primary" />} />
                <div className="grid gap-2 sm:grid-cols-3">
                  <DashboardLink href={metricLink("Hardware valuation")} className="dashboard-tint-blue block rounded-xl bg-blue-50 p-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.08em]">{t("Hardware valuation")}</p>
                    <p className="mt-1.5 font-mono text-xl font-semibold tracking-tight text-slate-900">{currencyFormat.format(safeNumber(data.itam.hardwareAssetValuation))}</p>
                    <p className="mt-1 text-xs opacity-75">{t("In-service hardware · recorded book/purchase value")}</p>
                  </DashboardLink>
                  <DashboardLink href={metricLink("Software seats")} className="dashboard-tint-neutral block rounded-xl bg-slate-100 p-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.08em]">{t("Software seats")}</p>
                    <p className="mt-1.5 font-mono text-xl font-semibold tracking-tight text-slate-900">{data.itam.softwareSeatUtilization == null ? "—" : `${safeNumber(data.itam.softwareSeatUtilization)}%`}</p>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200">
                      <div className="h-full rounded-full bg-blue-600" style={{ width: `${Math.max(0, Math.min(safeNumber(data.itam.softwareSeatUtilization), 100))}%` }} />
                    </div>
                    <p className="mt-1 text-xs opacity-75">{data.itam.softwareSeatUtilization == null
                      ? t("No licensed seats configured")
                      : `${safeNumber(data.itam.usedSeats)} / ${safeNumber(data.itam.totalSeats)} · ${t("licensed seats in service")}`}</p>
                  </DashboardLink>
                  <DashboardLink href={metricLink("Renewals due")} className="dashboard-tint-amber block rounded-xl bg-amber-50 p-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.08em]">{t("Renewals due")}</p>
                    <p className="mt-1.5 font-mono text-xl font-semibold tracking-tight">{numberFormat.format(safeNumber(data.itam.contractsExpiring30Days))}</p>
                    <p className="mt-1 text-xs opacity-75">{t("contracts in 30 days")}</p>
                  </DashboardLink>
                </div>
              </CardContent>
            </Card>}
          </section>}

          {(assetEnabled || itsmEnabled || cmdbEnabled || isModuleEnabled("project_management") || isModuleEnabled("risk_management")) && <section>
            <SectionTitle
              kicker="07 / Prioritized action"
              title="Attention queue"
              aside={<Badge variant="outline" className="border-border bg-card text-muted-foreground">{visibleAttentionQueue.length} {t(visibleAttentionQueue.length === 1 ? "item" : "items")}</Badge>}
            />
            <Card className="overflow-hidden border-border bg-card shadow-sm">
              {visibleAttentionQueue.length === 0 ? (
                <CardContent className="flex flex-col items-center px-6 py-10 text-center">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-50 text-emerald-700"><Check className="h-5 w-5" /></span>
                  <p className="mt-3 text-sm font-semibold text-emerald-900">{t("No items need attention")}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{t("The queue is clear based on the latest operational data.")}</p>
                </CardContent>
              ) : (
                <div className="divide-y divide-border">
                  {visibleAttentionQueue.map((item) => (
                    <Link key={`${item.type}:${item.id}`} href={attentionHref(item)} className="group flex items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-accent/60 md:px-5">
                      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${priorityTone(item.priority)}`}>
                        {isHighPriority(item.priority) ? <ShieldAlert className="h-4 w-4" /> : <CircleHelp className="h-4 w-4" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="break-words text-sm font-semibold text-foreground group-hover:text-primary md:truncate">{translateActionText(item.title, t)}</p>
                          <Badge variant="outline" className={`h-5 border px-1.5 text-[9px] font-bold uppercase tracking-[0.1em] ${priorityBadge(item.priority)}`}>{item.priority}</Badge>
                          <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{t(formatType(item.type))}</span>
                        </div>
                        <p className="mt-1 break-words text-xs text-muted-foreground md:line-clamp-1">{translateActionText(item.description, t)}</p>
                      </div>
                      <div className="hidden shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground sm:flex">
                         {item.createdAt && <><Clock3 className="h-3 w-3" />{formatRelative(item.createdAt, t)}</>}
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-primary rtl:rotate-180" />
                    </Link>
                  ))}
                </div>
              )}
            </Card>
          </section>}

          <section aria-label={t("Recent activity")}>
            <SectionTitle kicker="Activity" title="Recent activity" aside={<Activity className="h-4 w-4 text-primary" />} />
            <Card className="overflow-hidden border-border bg-card shadow-sm">
              {visibleActivity.length === 0 ? (
                <CardContent className="py-7 text-center text-sm text-muted-foreground">{t("No recent activity is available for your enabled workspaces.")}</CardContent>
              ) : <div className="divide-y divide-border">
                {visibleActivity.map(item => (
                  <Link key={`${item.tableName}:${item.id}`} href={item.href} className="flex min-h-12 items-center gap-3 px-4 py-2.5 hover:bg-accent/60">
                    <span className="rounded-md bg-primary/10 px-2 py-1 text-[10px] font-bold uppercase text-primary">{t(item.action)}</span>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.recordName}</span>
                    <span className="hidden text-xs text-muted-foreground sm:inline">{t(item.tableName.replaceAll("_", " "))}</span>
                    {item.actorName && <span className="hidden max-w-32 truncate text-xs text-muted-foreground md:inline">{item.actorName}</span>}
                     <time className="shrink-0 text-[11px] text-muted-foreground" dateTime={item.timestamp}>{formatRelative(item.timestamp, t)}</time>
                  </Link>
                ))}
              </div>}
            </Card>
          </section>
        </main>
      )}
    </div>
  );
}

type DashboardDrilldown = {
  kind: "users" | "workforce" | "incidents" | "sla-breaches" | "service-requests" | "overdue-requests" | "action";
  title: string;
  href: string;
  action?: ExecutiveDashboard["attentionQueue"][number];
};

type DashboardRow = Record<string, unknown>;

function payloadRows(value: unknown): DashboardRow[] {
  if (Array.isArray(value)) return value as DashboardRow[];
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["users", "employees", "rows", "data"]) {
      if (Array.isArray(record[key])) return record[key] as DashboardRow[];
    }
  }
  return [];
}

function rowValue(row: DashboardRow, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

export default function Dashboard() {
  const { t, language } = useLanguage();
  const number = new Intl.NumberFormat(language === "ar" ? "ar-SA" : "en-US");
  const [timeframe, setTimeframe] = useState<7 | 30 | 90>(30);
  const [hideZeroRows, setHideZeroRows] = useState(false);
  const [selected, setSelected] = useState<DashboardDrilldown | null>(null);
  const { user, isLoading: isAuthLoading } = useAuth();
  const { isModuleEnabled, isLoading: isModulesLoading } = useModules();
  const assetEnabled = isModuleEnabled("asset_management");
  const cmdbEnabled = isModuleEnabled("cmdb");
  const itsmEnabled = isModuleEnabled("itsm");
  const projectsEnabled = isModuleEnabled("project_management");
  const riskEnabled = isModuleEnabled("risk_management");
  const roleNames = user?.roles?.map(role => role.name) ?? [];
  const personaRoles = getPersonaRoleKeys(roleNames);
  const isExecutiveViewer = isSystemAdministrator(user) || isDemoViewer(roleNames) || personaRoles.includes("it_manager");
  const { data, isLoading, isError, refetch, isFetching, dataUpdatedAt } = useQuery<ExecutiveDashboard>({
    queryKey: ["/api/dashboard/executive", { days: timeframe }],
    queryFn: () => apiRequest("GET", `/api/dashboard/executive?days=${timeframe}`).then(response => response.json()),
    enabled: isExecutiveViewer && !isAuthLoading && !isModulesLoading,
    refetchInterval: 15_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const canNavigate = (href: string, moduleKey: string, permission?: string | string[]) =>
    isModuleEnabled(moduleKey) &&
    (!permission || isSystemAdministrator(user) || (Array.isArray(permission)
      ? permission.some(item => user?.permissions?.includes(item))
      : !!user?.permissions?.includes(permission))) &&
    isPersonaPageAllowed(roleNames, user?.permissions ?? [], href, user?.employeeId, user?.assignedProjectIds ?? []);
  const canUsers = canNavigate("/users", "user_management", "user_view") ||
    ((isSystemAdministrator(user) || !!user?.permissions?.includes("user_view")) &&
      isPersonaPageAllowed(roleNames, user?.permissions ?? [], "/users", user?.employeeId, user?.assignedProjectIds ?? []));
  const canWorkforce = canNavigate("/employees", "asset_management", ["employee_update", "offboarding_approve", "system_admin"]);
  const canAssets = canNavigate("/assets", "asset_management", ["asset_view", "asset_update", "system_admin"]);
  const canVendors = canNavigate("/vendors", "asset_management", ["vendor_view", "vendor_update", "system_admin"]);
  const canFinance = canNavigate("/finance/budgets", "asset_management", ["finance_view", "budget_view", "purchase_order_update", "system_admin"]);
  const canCmdb = canNavigate("/servers", "cmdb", ["cmdb_view", "asset_update", "system_admin"]);
  const canTickets = itsmEnabled && (isSystemAdministrator(user) || isDemoViewer(roleNames) || !!user?.permissions?.includes("ticket_view_all"));
  const canChanges = canNavigate("/changes", "itsm", ["change_view_all", "change_view_own", "system_admin"]);
  const canProjects = canNavigate("/projects", "project_management", ["project_view", "project_manage", "system_admin"]);
  const canRisk = canNavigate("/risks", "risk_management", ["risk_manage", "change_manage", "compliance_view", "audit_view", "system_admin"]);
  const { data: drilldownPayload, isLoading: isDrilldownLoading, isError: isDrilldownError } = useQuery<unknown>({
    queryKey: ["/api/dashboard/executive/drilldown", selected?.kind],
    enabled: Boolean(selected && selected.kind !== "action"),
    queryFn: async () => {
      const routes: Record<Exclude<DashboardDrilldown["kind"], "action">, string> = {
        users: "/api/dashboard/executive/active-users",
        workforce: "/api/employees",
        incidents: "/api/incidents",
        "sla-breaches": "/api/incidents",
        "service-requests": "/api/service-requests",
        "overdue-requests": "/api/service-requests",
      };
      const response = await apiRequest("GET", routes[selected!.kind as Exclude<DashboardDrilldown["kind"], "action">]);
      return response.json();
    },
    staleTime: 10_000,
  });
  const drilledRows = payloadRows(drilldownPayload).filter(row => {
    if (!selected) return false;
    if (selected.kind === "incidents") return !["resolved", "closed", "cancelled"].includes(rowValue(row, "status").toLowerCase());
    if (selected.kind === "sla-breaches") {
      const due = new Date(rowValue(row, "resolveDueAt", "resolve_due_at")).getTime();
      return !["resolved", "closed", "cancelled"].includes(rowValue(row, "status").toLowerCase()) && Number.isFinite(due) && due <= Date.now();
    }
    if (selected.kind === "service-requests" || selected.kind === "overdue-requests") {
      const stage = rowValue(row, "fulfillmentStage", "fulfillmentStatus", "fulfillment_stage", "fulfillment_status").toLowerCase();
      const open = !["completed", "cancelled", "rejected", "closed"].includes(stage);
      if (!open) return false;
      if (selected.kind === "overdue-requests") {
        const due = new Date(rowValue(row, "fulfillmentDueAt", "fulfillment_due_at")).getTime();
        return Number.isFinite(due) && due <= Date.now();
      }
    }
    return true;
  });
  const domain = data?.domainMetrics;
  const attentionQueue = (data?.attentionQueue ?? []).filter(item => {
    const pathPermissions: Record<string, [string, string | string[] | undefined]> = {
      "/employees": ["asset_management", ["employee_update", "offboarding_approve", "system_admin"]],
      "/servers": ["cmdb", ["cmdb_view", "asset_update", "system_admin"]],
      "/applications": ["cmdb", ["cmdb_view", "asset_update", "system_admin"]],
      "/vendors": ["asset_management", "vendor_view"],
      "/finance/purchase-invoices": ["asset_management", ["finance_view", "purchase_order_update", "system_admin"]],
      "/maintenance": ["asset_management", ["asset_view", "asset_update", "system_admin"]],
      "/projects": ["project_management", ["project_view", "project_manage", "system_admin"]],
      "/risks": ["risk_management", ["risk_manage", "change_manage", "compliance_view", "audit_view", "system_admin"]],
      "/changes": ["itsm", ["change_view_all", "change_view_own", "system_admin"]],
      "/access-governance": ["asset_management", ["access_governance_view", "system_admin"]],
      "/incidents/tracker": ["itsm", ["ticket_view_all", "system_admin"]],
      "/service-requests/tracker": ["itsm", ["ticket_view_all", "system_admin"]],
    };
    const rule = pathPermissions[item.href];
    return rule ? canNavigate(item.href, rule[0], rule[1]) : false;
  });
  const activityHrefPermission: Record<string, [string, string | string[] | undefined]> = {
    "/assets": ["asset_management", ["asset_view", "asset_update", "system_admin"]],
    "/employees": ["asset_management", ["employee_update", "offboarding_approve", "system_admin"]],
    "/vendors": ["asset_management", ["vendor_view", "system_admin"]],
    "/finance/budgets": ["asset_management", ["finance_view", "budget_view", "system_admin"]],
    "/servers": ["cmdb", ["cmdb_view", "asset_update", "system_admin"]],
    "/applications": ["cmdb", ["cmdb_view", "asset_update", "system_admin"]],
    "/incidents/tracker": ["itsm", ["ticket_view_all", "system_admin"]],
    "/service-requests/tracker": ["itsm", ["ticket_view_all", "system_admin"]],
    "/projects": ["project_management", ["project_view", "project_manage", "system_admin"]],
    "/risks": ["risk_management", ["risk_manage", "compliance_view", "audit_view", "system_admin"]],
    "/changes": ["itsm", ["change_view_all", "change_view_own", "system_admin"]],
  };
  const visibleActivity = (data?.recentActivity ?? []).filter(item => {
    const rule = activityHrefPermission[item.href];
    return rule ? canNavigate(item.href, rule[0], rule[1]) : false;
  });
  const openDrilldown = (kind: DashboardDrilldown["kind"], title: string, href: string) =>
    setSelected({ kind, title, href });
  const currency = domain?.financial.currencyCode || "SAR";
  const money = (value: number) => {
    try { return new Intl.NumberFormat(language === "ar" ? "ar-SA" : "en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(value); }
    catch { return new Intl.NumberFormat(language === "ar" ? "ar-SA" : "en-US", { maximumFractionDigits: 0 }).format(value); }
  };
  const CardLink = ({ href, children, className = "" }: { href?: string; children: ReactNode; className?: string }) =>
    href ? <Link href={href} className={`block rounded-xl border border-border bg-card p-3 text-start shadow-sm transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}>{children}</Link>
      : <div className={`rounded-xl border border-border bg-card p-3 text-start shadow-sm ${className}`}>{children}</div>;
  const domainCell = (title: string, href: string | undefined, lines: Array<{ label: string; value: string; raw: number | null; detail?: string }>, className = "") => {
    const visible = lines.filter(line => !hideZeroRows || line.raw === null || line.raw !== 0);
    return <CardLink key={title} href={href} className={className}>
      <div className="mb-2 flex items-center justify-between gap-2"><h3 className="font-semibold text-foreground">{t(title)}</h3>{href && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground rtl:rotate-180" />}</div>
      {visible.length ? <dl className="space-y-2">{visible.map(line => <div key={line.label} className="flex items-start justify-between gap-3 border-t border-border/70 pt-2 first:border-0 first:pt-0">
        <div className="min-w-0"><dt className="text-xs text-muted-foreground">{t(line.label)}</dt>{line.detail && <dd className="mt-0.5 break-words text-[11px] text-muted-foreground">{line.detail}</dd>}</div>
        <dd className="shrink-0 font-mono text-sm font-semibold text-foreground">{line.value}</dd>
      </div>)}</dl> : <p className="text-xs text-muted-foreground">{t("No non-zero rows to show.")}</p>}
    </CardLink>;
  };

  if (isAuthLoading || isModulesLoading) return <LoadingDashboard />;
  if (!isExecutiveViewer && user) return <PersonaDashboard user={user} />;

  return (
    <div className="executive-dashboard min-h-[100dvh] flex-1 overflow-y-auto bg-background">
      <Header title="Executive dashboard" description="" showAddButton={false} showSearch={false} compactTitleActions>
        <div className="flex flex-wrap items-center gap-1.5 text-start">
          <span className="me-1 text-xs font-medium text-muted-foreground">{t("Timeframe")}</span>
          {([7, 30, 90] as const).map(days => <Button key={days} type="button" size="sm" variant={timeframe === days ? "default" : "outline"} className="h-9 min-w-10 px-2.5" aria-pressed={timeframe === days} onClick={() => setTimeframe(days)}>{days}d</Button>)}
          <label className="ms-auto flex min-h-9 cursor-pointer items-center gap-2 text-xs font-medium text-foreground lg:ms-1">
            <input type="checkbox" checked={hideZeroRows} onChange={event => setHideZeroRows(event.target.checked)} className="h-4 w-4 accent-primary" />{t("Hide zero rows")}
          </label>
          <Button type="button" size="sm" variant="outline" className="h-9 gap-2" onClick={() => void refetch()} disabled={isFetching} aria-label={t("Refresh dashboard now")}>
            <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />{t("Refresh")}
          </Button>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] text-muted-foreground"><span className="h-2 w-2 rounded-full bg-emerald-500" />{t("Live · 15s")}</span>
        </div>
      </Header>
      {isLoading && !data ? <LoadingDashboard /> : !data ? (
        <main className="p-4 md:p-6">
          <Card className="mx-auto max-w-2xl border-rose-200 bg-rose-50"><CardContent className="flex flex-col items-center px-6 py-12 text-center">
            <AlertTriangle className="mb-4 h-7 w-7 text-rose-700" /><h2 className="text-lg font-semibold text-rose-950">{t("Executive data is unavailable")}</h2>
            <p className="mt-2 max-w-md text-sm text-rose-800/80">{t("We could not retrieve the current operational snapshot. Try again in a moment.")}</p>
            <Button onClick={() => void refetch()} variant="outline" className="mt-5"><RefreshCw className={`me-2 h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />{t("Retry")}</Button>
          </CardContent></Card>
        </main>
      ) : (
        <main className="space-y-3 p-3 pb-6 sm:p-4 lg:space-y-4" data-testid="executive-dashboard">
          {isError && <div role="status" aria-live="polite" data-testid="dashboard-stale-indicator" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
            <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600" />{t("Showing the last loaded snapshot. Refresh failed; retrying automatically.")}</span>
            <Button type="button" size="sm" variant="outline" className="h-9" onClick={() => void refetch()}>{t("Retry now")}</Button>
          </div>}
          <section className="grid grid-cols-2 gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-label={t("Operational snapshot")} data-testid="dashboard-live-pulse">
            {canUsers && <button type="button" onClick={() => openDrilldown("users", "Users active now", "/users")} className="min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <p className="text-xs font-semibold text-muted-foreground">{t("Users active now")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(safeNumber(data.presence?.activeUsersNow))}</p><p className="mt-1 text-[11px] text-muted-foreground">{t("Unique signed-in sessions · not employee headcount")}</p>
            </button>}
            {canWorkforce && <button type="button" onClick={() => openDrilldown("workforce", "Workforce", "/employees")} className="min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <p className="text-xs font-semibold text-muted-foreground">{t("Workforce")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(safeNumber(domain?.employees.active))}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">{number.format(safeNumber(domain?.employees.active))} {t("active")} · {number.format(safeNumber(domain?.employees.offboardingEligible))} {t("offboarding")}</p>
            </button>}
            {canTickets && <div className="min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm">
              <button type="button" onClick={() => openDrilldown("incidents", "Open incidents", "/incidents/tracker")} className="w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <p className="text-xs font-semibold text-muted-foreground">{t("Open incidents")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(Object.values(data.serviceDesk?.openIncidentsByPriority ?? {}).reduce((sum, value) => sum + safeNumber(value), 0))}</p>
                <p className="mt-1 text-[11px] text-muted-foreground">{number.format(safeNumber(data.serviceDesk?.slaBreachedCount))} {t("SLA breached")} · {number.format(safeNumber(data.serviceDesk?.slaDueSoonCount))} {t("due soon")}</p>
              </button>
              {!!safeNumber(data.serviceDesk?.slaBreachedCount) && <button type="button" className="mt-2 text-xs font-semibold text-primary underline underline-offset-2" onClick={() => openDrilldown("sla-breaches", "SLA-breached incidents", "/incidents/tracker")}>{t("View breached incidents")}</button>}
            </div>}
            {canTickets && <div className="min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm">
              <button type="button" onClick={() => openDrilldown("service-requests", "Service Requests", "/service-requests/tracker")} className="w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <p className="text-xs font-semibold text-muted-foreground">{t("Open service requests")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(safeNumber(data.serviceRequests?.open))}</p>
                <p className="mt-1 break-words text-[11px] text-muted-foreground">{number.format(safeNumber(data.serviceRequests?.byStatus?.submitted))} {t("submitted")} · {number.format(safeNumber(data.serviceRequests?.byStatus?.pendingApproval))} {t("pending approval")} · {number.format(safeNumber(data.serviceRequests?.byStatus?.inProgress))} {t("in progress")} · {number.format(safeNumber(data.serviceRequests?.overdue))} {t("overdue")}</p>
              </button>
              {!!safeNumber(data.serviceRequests?.overdue) && <button type="button" className="mt-2 text-xs font-semibold text-primary underline underline-offset-2" onClick={() => openDrilldown("overdue-requests", "Overdue service requests", "/service-requests/tracker")}>{t("View overdue requests")}</button>}
            </div>}
          </section>
          <section className="grid gap-3 xl:grid-cols-2">
            <div>
              <SectionTitle kicker="Action now" title="Attention queue" aside={<Badge variant="outline">{attentionQueue.length}</Badge>} />
              <Card className="overflow-hidden border-border bg-card shadow-sm">
                {attentionQueue.length === 0 ? <CardContent className="py-7 text-center text-sm text-muted-foreground">{t("No items need attention")}</CardContent> :
                  <div className="divide-y divide-border">{attentionQueue.slice(0, 6).map(item => <button key={`${item.type}:${item.id}`} type="button" onClick={() => setSelected({ kind: "action", title: item.title, href: item.href, action: item })} className="flex w-full items-start gap-3 px-3 py-2.5 text-start transition hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${priorityTone(item.priority)}`}>{isHighPriority(item.priority) ? <ShieldAlert className="h-4 w-4" /> : <CircleHelp className="h-4 w-4" />}</span>
                    <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-1.5"><span className="break-words text-sm font-semibold">{translateActionText(item.title, t)}</span><Badge variant="outline" className={`h-5 px-1.5 text-[9px] uppercase ${priorityBadge(item.priority)}`}>{t(item.priority)}</Badge></span>
                      <span className="mt-0.5 block break-words text-xs text-muted-foreground">{translateActionText(item.description, t)}</span></span>
                    <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground rtl:rotate-180" />
                  </button>)}</div>}
              </Card>
            </div>
            <div>
              <SectionTitle kicker="Activity" title="Recent activity" aside={<Activity className="h-4 w-4 text-primary" />} />
              <Card className="overflow-hidden border-border bg-card shadow-sm">
                {visibleActivity.length === 0 ? <CardContent className="py-7 text-center text-sm text-muted-foreground">{t("No recent activity is available for your enabled workspaces.")}</CardContent> :
                  <div className="divide-y divide-border">{visibleActivity.slice(0, 8).map(item => <Link key={`${item.tableName}:${item.recordId}:${item.id}`} href={item.href} className="flex min-h-12 items-center gap-2 px-3 py-2 hover:bg-accent/60">
                    <span className="shrink-0 rounded-md bg-primary/10 px-2 py-1 text-[10px] font-bold uppercase text-primary">{t(item.action)}</span>
                    <span className="min-w-0 flex-1"><span className="block break-words text-sm font-medium">{item.recordName || item.recordId || item.tableName}</span><span className="text-[11px] text-muted-foreground">{item.actorName || t("System")} · {t(item.tableName.replaceAll("_", " "))}</span></span>
                    {(item.groupCount ?? 1) > 1 && <Badge variant="secondary" className="shrink-0 text-[10px]">{t("Updated")} {item.groupCount}x</Badge>}
                    <time className="shrink-0 text-[10px] text-muted-foreground" dateTime={item.timestamp}>{formatRelative(item.timestamp, t)}</time>
                  </Link>)}</div>}
              </Card>
            </div>
          </section>
          <section>
            <SectionTitle kicker="Workspace summary" title="Nine operational domains" aside={<span className="text-[11px] text-muted-foreground">{t("Current queues · selected period for completion rates")}</span>} />
            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {canAssets && domain && domainCell("Assets", "/assets", [
                { label: "Total assets", value: number.format(domain.assets.total), raw: domain.assets.total },
                { label: "Utilization", value: domain.assets.utilizationRate == null ? "—" : `${domain.assets.utilizationRate}%`, raw: domain.assets.utilizationRate, detail: `${number.format(domain.assets.assigned)} / ${number.format(domain.assets.inService)} ${t("in-service assets")}` },
                { label: "Available", value: number.format(domain.assets.available), raw: domain.assets.available },
                { label: "In maintenance", value: number.format(domain.assets.inMaintenance), raw: domain.assets.inMaintenance },
              ])}
              {canWorkforce && domain && domainCell("Employees", "/employees", [
                { label: "Pending offboarding clearances", value: number.format(domain.employees.pendingOffboarding), raw: domain.employees.pendingOffboarding },
                { label: "Offboarding completion", value: domain.employees.offboardingCompletionRate == null ? "—" : `${domain.employees.offboardingCompletionRate}%`, raw: domain.employees.offboardingCompletionRate, detail: `${number.format(domain.employees.completedOffboarding)} / ${number.format(domain.employees.offboardingEligible)} ${t("eligible records")}` },
              ])}
              {canCmdb && domain && domainCell("CMDB & Infrastructure", "/servers", [
                { label: "Servers online", value: `${number.format(safeNumber(data.infrastructure?.serversOnline))} / ${number.format(safeNumber(data.infrastructure?.totalServers))}`, raw: safeNumber(data.infrastructure?.totalServers) },
                { label: "Offline servers", value: number.format(domain.cmdb.offlineServers), raw: domain.cmdb.offlineServers },
                { label: "Critical applications", value: number.format(safeNumber(data.applicationCriticality?.P1) + safeNumber(data.applicationCriticality?.P2)), raw: safeNumber(data.applicationCriticality?.P1) + safeNumber(data.applicationCriticality?.P2) },
              ])}
              {canVendors && domain && domainCell("Vendors", "/vendors", [
                { label: "Active vendors", value: `${number.format(domain.vendors.active)} / ${number.format(domain.vendors.total)}`, raw: domain.vendors.active },
                { label: "Reviews due", value: number.format(domain.vendors.reviewsDue), raw: domain.vendors.reviewsDue },
                { label: "Certifications current", value: domain.vendors.certificationCurrencyRate == null ? "—" : `${domain.vendors.certificationCurrencyRate}%`, raw: domain.vendors.certificationCurrencyRate, detail: `${number.format(domain.vendors.currentCertifications)} / ${number.format(domain.vendors.certifications)}` },
              ])}
              {canFinance && domain && domainCell("Financial", "/finance/budgets", [
                { label: "Budget utilization", value: domain.financial.budgetUtilizationRate == null ? "—" : `${domain.financial.budgetUtilizationRate}%`, raw: domain.financial.budgetUtilizationRate, detail: `${money(domain.financial.spend)} / ${money(domain.financial.budget)} · ${t("current fiscal year")}` },
                { label: "Overdue invoices", value: number.format(domain.financial.overdueInvoices), raw: domain.financial.overdueInvoices },
                { label: "Pending purchase orders", value: number.format(domain.financial.pendingPurchaseOrders), raw: domain.financial.pendingPurchaseOrders },
              ])}
              {canTickets && data && domainCell("ITSM", "/incidents/tracker", [
                { label: "CAB approvals awaiting decision", value: number.format(safeNumber(data.serviceDesk?.pendingCabApprovals)), raw: canChanges ? safeNumber(data.serviceDesk?.pendingCabApprovals) : null },
                { label: "Resolved-in-period SLA", value: safeNumber(data.serviceDesk?.resolutionSla?.withinSla) + safeNumber(data.serviceDesk?.resolutionSla?.breached) > 0 ? `${Math.round(safeNumber(data.serviceDesk.resolutionSla.withinSla) / (safeNumber(data.serviceDesk.resolutionSla.withinSla) + safeNumber(data.serviceDesk.resolutionSla.breached)) * 100)}%` : "—", raw: safeNumber(data.serviceDesk?.resolutionSla?.withinSla) + safeNumber(data.serviceDesk?.resolutionSla?.breached), detail: `${number.format(safeNumber(data.serviceDesk?.resolutionSla?.withinSla))} ${t("within")} / ${number.format(safeNumber(data.serviceDesk?.resolutionSla?.breached))} ${t("breached")} · ${timeframe}d` },
                ...(data.serviceRequests ? [{ label: "Requests by stage", value: `${number.format(safeNumber(data.serviceRequests.byStatus.submitted))} ${t("submitted")} · ${number.format(safeNumber(data.serviceRequests.byStatus.inProgress))} ${t("in progress")}`, raw: safeNumber(data.serviceRequests.open) }] : []),
              ])}
              {canAssets && domain && domainCell("Operations", "/maintenance", [
                { label: "Overdue maintenance", value: number.format(domain.operations.overdueMaintenance), raw: domain.operations.overdueMaintenance },
                { label: "Maintenance due soon", value: number.format(domain.operations.dueMaintenance), raw: domain.operations.dueMaintenance },
                { label: "On-time completion", value: domain.operations.onTimeRate == null ? "—" : `${domain.operations.onTimeRate}%`, raw: domain.operations.onTimeRate, detail: `${number.format(domain.operations.onTimeInPeriod)} / ${number.format(domain.operations.scheduledCompletedInPeriod)} ${t("completed in period")}` },
              ])}
              {canProjects && domain && domainCell("Project Management", "/projects", [
                { label: "Active projects", value: `${number.format(domain.projects.active)} / ${number.format(domain.projects.total)}`, raw: domain.projects.active },
                { label: "Delayed projects", value: number.format(domain.projects.delayed), raw: domain.projects.delayed },
                { label: "Overdue tasks", value: number.format(domain.projects.overdueTasks), raw: domain.projects.overdueTasks },
              ])}
              {canRisk && domain && domainCell("Risk Management & Compliance", "/risks", [
                { label: "Open risks", value: `${number.format(domain.risk.open)} / ${number.format(domain.risk.total)}`, raw: domain.risk.open },
                { label: "High exposure", value: number.format(domain.risk.highExposure), raw: domain.risk.highExposure },
                { label: "Overdue reviews", value: number.format(domain.risk.overdueReviews), raw: domain.risk.overdueReviews },
                { label: "Mitigation completion", value: domain.risk.mitigationCompletionRate == null ? "—" : `${domain.risk.mitigationCompletionRate}%`, raw: domain.risk.mitigationCompletionRate, detail: `${number.format(domain.risk.completedMitigations)} / ${number.format(domain.risk.mitigationActions)}` },
              ])}
            </div>
          </section>
          <p className="text-[11px] text-muted-foreground">{t("Live queues show current records. The timeframe applies only to completion and review metrics.")}</p>
        </main>
      )}

      <Sheet open={!!selected} onOpenChange={open => { if (!open) setSelected(null); }}>
        <SheetContent side={language === "ar" ? "left" : "right"} className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-xl" data-testid="dashboard-drilldown">
          <SheetHeader className="border-b border-border px-5 py-4 text-start">
            <SheetTitle>{selected ? t(selected.title) : ""}</SheetTitle>
            <SheetDescription>{selected?.kind === "action" ? t("Record details from the current attention queue.") : t("Live records matching this dashboard metric.")}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {selected?.kind === "action" && selected.action ? <div className="space-y-4" data-testid="attention-record-detail">
              <div><p className="text-sm font-semibold">{translateActionText(selected.action.title, t)}</p><p className="mt-1 text-sm text-muted-foreground">{translateActionText(selected.action.description, t)}</p></div>
              <div className="flex flex-wrap gap-2"><Badge variant="outline">{t(selected.action.priority)}</Badge><Badge variant="secondary">{t(formatType(selected.action.type))}</Badge>{selected.action.createdAt && <span className="text-xs text-muted-foreground">{formatRelative(selected.action.createdAt, t)}</span>}</div>
              <Link href={selected.action.href} className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">{t("Open module")}<ChevronRight className="ms-2 h-4 w-4 rtl:rotate-180" /></Link>
            </div> : isDrilldownLoading ? <div className="space-y-3">{Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-16 w-full" />)}</div>
              : isDrilldownError ? <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">{t("Could not load these records. Use the module link to try again.")}</div>
                : drilledRows.length === 0 ? <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t("No records match this metric right now.")}</div>
                  : <div className="space-y-2" data-testid="dashboard-drilldown-records">{drilledRows.slice(0, 100).map((row, index) => {
                    const name = rowValue(row, "title", "name", "fullName", "employeeName", "requestNumber", "request_number", "incidentNumber", "incident_number", "employeeId", "employee_id", "username") || t("Record");
                    const status = rowValue(row, "status", "fulfillmentStage", "fulfillmentStatus", "approvalStatus");
                    const identifier = rowValue(row, "employeeId", "employeeNumber", "incidentNumber", "requestNumber", "assetTag", "id");
                    const detail = [identifier, rowValue(row, "email"), rowValue(row, "department"), rowValue(row, "position", "jobTitle"), rowValue(row, "priority")].filter(Boolean).filter(value => value !== name).join(" · ");
                    return <article key={`${row.id ?? identifier}:${index}`} className="rounded-lg border border-border bg-card p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2"><h3 className="min-w-0 break-words text-sm font-semibold">{name}</h3>{status && <Badge variant="outline">{t(status)}</Badge>}</div>
                      {detail && <p className="mt-1 break-words text-xs text-muted-foreground">{detail}</p>}
                      {rowValue(row, "lastLogin", "createdAt", "resolveDueAt", "fulfillmentDueAt", "offboardedDate") && <p className="mt-1 text-[11px] text-muted-foreground">{rowValue(row, "lastLogin", "createdAt", "resolveDueAt", "fulfillmentDueAt", "offboardedDate")}</p>}
                    </article>;
                  })}</div>}
          </div>
          {selected && <div className="border-t border-border px-5 py-3"><Link href={selected.href} className="inline-flex h-10 items-center rounded-md border border-border px-4 text-sm font-medium hover:bg-accent">{t("Open module")}<ChevronRight className="ms-2 h-4 w-4 rtl:rotate-180" /></Link></div>}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function priorityData(counts?: Partial<PriorityCounts> | null) {
  return (["P1", "P2", "P3", "P4", "Other"] as const).map((name) => ({ name, value: safeNumber(counts?.[name]), fill: PRIORITY_COLORS[name] }));
}

function accessData(counts: Partial<ExecutiveDashboard["accessExpiry"]> | null | undefined, t: (text: string) => string) {
  return [
    { name: t("Valid"), value: safeNumber(counts?.valid), fill: "#059669" },
    { name: t("Expiring"), value: safeNumber(counts?.expiring), fill: "#d97706" },
    { name: t("Expired"), value: safeNumber(counts?.expired), fill: "#e11d48" },
  ];
}

function percent(numerator: number, denominator: number) {
  return denominator > 0 ? Math.round((numerator / denominator) * 100) : 0;
}

function priorityLabel(priority: keyof PriorityCounts) {
  return { P1: "mission critical", P2: "high", P3: "moderate", P4: "low", Other: "Other" }[priority];
}

function priorityTone(priority: string) {
  if (priority.toUpperCase() === "P1" || priority.toLowerCase() === "critical") return "bg-rose-50 text-rose-700";
  if (priority.toUpperCase() === "P2" || priority.toLowerCase() === "high") return "bg-amber-50 text-amber-700";
  return "bg-blue-50 text-blue-700";
}

function priorityBadge(priority: string) {
  if (priority.toUpperCase() === "P1" || priority.toLowerCase() === "critical") return "border-rose-200 bg-rose-50 text-rose-700";
  if (priority.toUpperCase() === "P2" || priority.toLowerCase() === "high") return "border-amber-200 bg-amber-50 text-amber-800";
  return "border-blue-200 bg-blue-50 text-blue-700";
}

function isHighPriority(priority: string) {
  return ["p1", "critical", "urgent"].includes(priority.toLowerCase());
}

function formatType(type: string) {
  return type.replace(/[_-]+/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

function translateActionText(value: string, t: (text: string) => string) {
  const match = /^(Certification renewal|Overdue invoice|Risk review overdue): (.*)$/.exec(value);
  if (match) return `${t(match[1])}: ${match[2]}`;
  if (value.startsWith("Due ")) return `${t("Due")} ${value.slice(4)}`;
  return t(value);
}

function formatRelative(value: string, t: (text: string) => string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const elapsed = Math.max(0, Date.now() - date.getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes} ${t("m ago")}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${t("h ago")}`;
  return `${Math.floor(hours / 24)} ${t("d ago")}`;
}
