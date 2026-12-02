import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { Activity, AlertTriangle, ChevronRight, CircleHelp, Clock3, RefreshCw, ShieldAlert } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useModules } from "@/hooks/use-modules";
import { getPersonaRoleKeys, isPersonaPageAllowed, isSystemAdministrator } from "@shared/personas";
import { isDemoViewer } from "@shared/demo-viewer";
import Header from "@/components/layout/header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { PersonaDashboard } from "@/components/dashboard/persona-dashboard";
import { useLanguage } from "@/hooks/use-language";
import { apiRequest } from "@/lib/queryClient";
import type { DashboardActivity, DashboardDomainMetrics, ServiceRequestMetrics } from "@shared/dashboard-metrics";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { incidentLifecycleGroup, isServiceRequestOpen } from "@shared/itsm-lifecycle";
import { formatDateTime } from "@/lib/date-utils";
import { getRoleDisplayName } from "@shared/role-catalog";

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

function safeNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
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
  const canUsers = ((isSystemAdministrator(user) || !!user?.permissions?.includes("user_view")) &&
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
    if (selected.kind === "incidents") return incidentLifecycleGroup(row.status) !== "closed";
    if (selected.kind === "sla-breaches") {
      const due = new Date(rowValue(row, "resolveDueAt", "resolve_due_at")).getTime();
      return incidentLifecycleGroup(row.status) !== "closed" && Number.isFinite(due) && due <= Date.now();
    }
    if (selected.kind === "service-requests" || selected.kind === "overdue-requests") {
      const open = isServiceRequestOpen(row);
      if (!open) return false;
      if (selected.kind === "overdue-requests") {
        const due = new Date(rowValue(row, "fulfillmentDueAt", "fulfillment_due_at")).getTime();
        return Number.isFinite(due) && due <= Date.now();
      }
    }
    return true;
  }).sort((a, b) => selected?.kind === "workforce"
    ? Number(rowValue(a, "status").toLowerCase() === "active") - Number(rowValue(b, "status").toLowerCase() === "active")
    : 0);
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
  const actionLink = (item: ExecutiveDashboard["attentionQueue"][number]) => {
    if (item.type === "overdue_incident" || item.type === "overdue_service_request")
      return `${item.href}?queue=all&overdue=true&search=${encodeURIComponent(item.title.split(" · ")[0])}`;
    if (item.type === "offboarding")
      return `${item.href}?view=disabled&search=${encodeURIComponent(item.title.replace(/^Pending offboarding: /, ""))}`;
    if (item.type === "overdue_maintenance") return `${item.href}?overdue=true`;
    return `${item.href}?search=${encodeURIComponent(item.title.replace(/^(CAB approval|Certification renewal|Overdue invoice|Risk review overdue): /, ""))}`;
  };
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
      <div className="mb-2 flex items-center justify-between gap-2"><h3 className="font-semibold text-foreground">{t(title)}</h3>{href && <span className="inline-flex items-center text-[11px] font-medium text-primary">{t("View")}<ChevronRight className="ms-1 h-3.5 w-3.5 shrink-0 rtl:rotate-180" /></span>}</div>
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
      <Header title="Dashboard" description="" showAddButton={false} showSearch={false} compactTitleActions utilityBar>
        <div className="flex flex-wrap items-center gap-1.5 text-start">
          <span className="me-1 text-xs font-medium text-muted-foreground">{t("Timeframe")}</span>
          {([7, 30, 90] as const).map(days => <Button key={days} type="button" size="sm" variant={timeframe === days ? "default" : "outline"} className="h-9 min-w-10 px-2.5" aria-pressed={timeframe === days} onClick={() => setTimeframe(days)}>{days}d</Button>)}
          <label className="ms-auto flex min-h-9 cursor-pointer items-center gap-2 text-xs font-medium text-foreground lg:ms-1">
            <input type="checkbox" checked={hideZeroRows} onChange={event => setHideZeroRows(event.target.checked)} className="h-4 w-4 accent-primary" />{t("Hide zero rows")}
          </label>
          <Button type="button" size="sm" variant="outline" className="h-9 gap-2" onClick={() => void refetch()} disabled={isFetching} aria-label={t("Refresh dashboard now")}>
            <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />{t("Refresh")}
          </Button>
          <span title={t("Live · refreshes every 15 seconds")} className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] text-muted-foreground"><span className={`h-2 w-2 rounded-full ${isError ? "bg-amber-500" : "bg-emerald-500"}`} />{t("Live · 15s")}{dataUpdatedAt > 0 && <time dateTime={new Date(dataUpdatedAt).toISOString()}>{new Date(dataUpdatedAt).toLocaleTimeString(language === "ar" ? "ar-SA" : "en-US", {hour:"2-digit",minute:"2-digit"})}</time>}</span>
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
              <p className="text-xs font-semibold text-muted-foreground">{t("Users active now")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(safeNumber(data.presence?.activeUsersNow))}</p><p className="mt-1 text-[11px] text-muted-foreground">{t(data.presence?.available === false ? "Session count temporarily unavailable." : "Unique signed-in users with an unexpired session; separate from Active employees.")}</p>
            </button>}
            {canWorkforce && <button type="button" onClick={() => openDrilldown("workforce", "Workforce", "/employees")} className="min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <p className="text-xs font-semibold text-muted-foreground">{t("Workforce")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(safeNumber(domain?.employees.active))}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">{number.format(safeNumber(domain?.employees.active))} {t("active")} · {number.format(Math.max(0, safeNumber(domain?.employees.total) - safeNumber(domain?.employees.active)))} {t("offboarding / disabled")} · {number.format(safeNumber(domain?.employees.total))} {t("total")}</p>
            </button>}
            {canTickets && <div className="min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm">
              <button type="button" onClick={() => openDrilldown("incidents", "Open incidents", "/incidents/tracker?queue=all&open=true")} className="w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <p className="text-xs font-semibold text-muted-foreground">{t("Open incidents")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(Object.values(data.serviceDesk?.openIncidentsByPriority ?? {}).reduce((sum, value) => sum + safeNumber(value), 0))}</p>
                <p className="mt-1 text-[11px] text-muted-foreground">{number.format(safeNumber(data.serviceDesk?.slaBreachedCount))} {t("SLA breached")} · {number.format(safeNumber(data.serviceDesk?.slaDueSoonCount))} {t("due soon")}</p>
              </button>
              {!!safeNumber(data.serviceDesk?.slaBreachedCount) && <button type="button" className="mt-2 text-xs font-semibold text-primary underline underline-offset-2" onClick={() => openDrilldown("sla-breaches", "SLA-breached incidents", "/incidents/tracker?queue=all&overdue=true")}>{t("View breached incidents")}</button>}
            </div>}
            {canTickets && <div className="min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm">
              <button type="button" onClick={() => openDrilldown("service-requests", "Service Requests", "/service-requests/tracker?queue=all&open=true")} className="w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <p className="text-xs font-semibold text-muted-foreground">{t("Open service requests")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(safeNumber(data.serviceRequests?.open))}</p>
                <p className="mt-1 break-words text-[11px] text-muted-foreground">{number.format(safeNumber(data.serviceRequests?.byStatus?.submitted))} {t("submitted")} · {number.format(safeNumber(data.serviceRequests?.byStatus?.approved))} {t("approved")} · {number.format(safeNumber(data.serviceRequests?.inProgress))} {t("in progress")} · {number.format(safeNumber(data.serviceRequests?.overdue))} {t("overdue")}</p>
              </button>
              {!!safeNumber(data.serviceRequests?.overdue) && <button type="button" className="mt-2 text-xs font-semibold text-primary underline underline-offset-2" onClick={() => openDrilldown("overdue-requests", "Overdue service requests", "/service-requests/tracker?queue=all&overdue=true")}>{t("View overdue requests")}</button>}
            </div>}
          </section>
          <section className="grid gap-3 xl:grid-cols-2">
            <div>
              <SectionTitle kicker="Action now" title="Attention queue" aside={<Badge variant="outline">{attentionQueue.length}</Badge>} />
              <Card className="overflow-hidden border-border bg-card shadow-sm">
                {attentionQueue.length === 0 ? <CardContent className="py-7 text-center text-sm text-muted-foreground">{t("No items need attention")}</CardContent> :
                  <div className="max-h-80 divide-y divide-border overflow-y-auto">{attentionQueue.map(item => <button key={`${item.type}:${item.id}`} type="button" onClick={() => setSelected({ kind: "action", title: item.title, href: actionLink(item), action: item })} className="flex w-full items-start gap-3 px-3 py-2.5 text-start transition hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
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
              {canAssets && domain?.assets && domainCell("Assets", "/assets", [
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
                ...(canChanges ? [{ label: "CAB approvals awaiting decision", value: number.format(safeNumber(data.serviceDesk?.pendingCabApprovals)), raw: safeNumber(data.serviceDesk?.pendingCabApprovals) }] : []),
                { label: "Resolved-in-period SLA", value: safeNumber(data.serviceDesk?.resolutionSla?.withinSla) + safeNumber(data.serviceDesk?.resolutionSla?.breached) > 0 ? `${Math.round(safeNumber(data.serviceDesk.resolutionSla.withinSla) / (safeNumber(data.serviceDesk.resolutionSla.withinSla) + safeNumber(data.serviceDesk.resolutionSla.breached)) * 100)}%` : "—", raw: safeNumber(data.serviceDesk?.resolutionSla?.withinSla) + safeNumber(data.serviceDesk?.resolutionSla?.breached), detail: `${number.format(safeNumber(data.serviceDesk?.resolutionSla?.withinSla))} ${t("within")} / ${number.format(safeNumber(data.serviceDesk?.resolutionSla?.breached))} ${t("breached")} · ${timeframe}d` },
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
        <SheetContent closeLabel={t("Close")} side={language === "ar" ? "left" : "right"} className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-xl" data-testid="dashboard-drilldown">
          <SheetHeader className="border-b border-border px-5 py-4 !text-start">
            <SheetTitle>{selected ? t(selected.title) : ""}</SheetTitle>
            <SheetDescription>{selected?.kind === "action" ? t("Record details from the current attention queue.") : t("Live records matching this dashboard metric.")}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {selected?.kind === "action" && selected.action ? <div className="space-y-4" data-testid="attention-record-detail">
              <div><p className="text-sm font-semibold">{translateActionText(selected.action.title, t)}</p><p className="mt-1 text-sm text-muted-foreground">{translateActionText(selected.action.description, t)}</p></div>
              <div className="flex flex-wrap gap-2"><Badge variant="outline">{t(selected.action.priority)}</Badge><Badge variant="secondary">{t(formatType(selected.action.type))}</Badge>{selected.action.createdAt && <span className="text-xs text-muted-foreground">{formatRelative(selected.action.createdAt, t)}</span>}</div>
            </div> : isDrilldownLoading ? <div className="space-y-3">{Array.from({ length: 5 }).map((_, index) => <Skeleton key={index} className="h-16 w-full" />)}</div>
              : isDrilldownError || (drilldownPayload && typeof drilldownPayload === "object" && "available" in drilldownPayload && drilldownPayload.available === false) ? <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">{t("Could not load these records. Use the module link to try again.")}</div>
                : drilledRows.length === 0 ? <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t("No records match this metric right now.")}</div>
                  : <div className="space-y-2" data-testid="dashboard-drilldown-records">{drilledRows.slice(0, 100).map((row, index) => {
                    const name = rowValue(row, "title", "name", "fullName", "employeeName") || [row.firstName, row.lastName].filter(Boolean).join(" ") || rowValue(row, "requestNumber", "incidentNumber", "employeeId", "username") || t("Record");
                    const status = selected?.kind === "users" ? "Active" : rowValue(row, "status", "fulfillmentStage", "fulfillmentStatus", "approvalStatus");
                    const identifier = rowValue(row, "employeeId", "employeeNumber", "incidentNumber", "requestNumber", "assetTag", "id");
                    const roles = Array.isArray(row.roles) ? row.roles.map(role => t(getRoleDisplayName(String(role)))).join(", ") : "";
                    const detail = [identifier, rowValue(row, "email"), rowValue(row, "department"), rowValue(row, "position", "jobTitle"), rowValue(row, "priority"), roles].filter(Boolean).filter(value => value !== name).join(" · ");
                    return <article key={`${row.id ?? identifier}:${index}`} className="rounded-lg border border-border bg-card p-3">
                      <div className="flex flex-wrap items-start justify-between gap-2"><h3 className="min-w-0 break-words text-sm font-semibold">{name}</h3>{status && <Badge variant="outline">{t(status)}</Badge>}</div>
                      {detail && <p className="mt-1 break-words text-xs text-muted-foreground">{detail}</p>}
                      {rowValue(row, "lastLogin", "createdAt", "resolveDueAt", "fulfillmentDueAt", "offboardedDate") && <p className="mt-1 text-[11px] text-muted-foreground">{formatDateTime(rowValue(row, "lastLogin", "createdAt", "resolveDueAt", "fulfillmentDueAt", "offboardedDate"))}</p>}
                    </article>;
                  })}</div>}
          </div>
          {selected && <div className="border-t border-border px-5 py-3">{drilledRows.length > 100 && <p className="mb-2 text-xs text-muted-foreground">{t("Showing the first 100 records. Open the module for the full list.")}</p>}<Link href={selected.href} className="inline-flex h-10 items-center rounded-md border border-border px-4 text-sm font-medium hover:bg-accent">{t(selected.kind === "users" ? "Open Users / Sessions" : "Open module")}<ChevronRight className="ms-2 h-4 w-4 rtl:rotate-180" /></Link></div>}
        </SheetContent>
      </Sheet>
    </div>
  );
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
  const match = /^(Certification renewal|Overdue invoice|Risk review overdue|Pending offboarding|CAB approval|Expired access): (.*)$/.exec(value);
  if (match) return `${t(match[1])}: ${match[2]}`;
  if (value.startsWith("Open · due ")) return `${t("Open")} · ${t("Due")} ${formatDateTime(value.slice(11))}`;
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
