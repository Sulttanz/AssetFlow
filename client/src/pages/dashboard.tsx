import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { AlertTriangle, ChevronRight, CircleHelp, RefreshCw, ShieldAlert, Boxes, Users, Server, Building2, DollarSign, Ticket, Wrench, FolderKanban, Shield, ClipboardList } from "lucide-react";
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
import type { DashboardDomainMetrics, ServiceRequestMetrics } from "@shared/dashboard-metrics";
import { formatDateTime } from "@/lib/date-utils";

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
    recordType?: string | null;
    referenceNumber?: string | null;
    requestedBy?: string | null;
    assignedTo?: string | null;
  }>;
  domainMetrics?: DashboardDomainMetrics;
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

export default function Dashboard() {
  const { t, language } = useLanguage();
  const number = new Intl.NumberFormat(language === "ar" ? "ar-SA" : "en-US");
  const [timeframe, setTimeframe] = useState<7 | 30 | 90>(30);
  const [hideZeroRows, setHideZeroRows] = useState(false);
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
      "/access-governance": ["asset_management", ["access_governance_view", "access_request_create", "access_request_approve", "access_request_provision", "access_request_revoke", "access_review_certify", "access_sod_rule_manage", "system_admin"]],
      "/incidents/tracker": ["itsm", ["ticket_view_all", "system_admin"]],
      "/service-requests/tracker": ["itsm", ["ticket_view_all", "system_admin"]],
    };
    const rule = pathPermissions[item.href];
    return rule ? canNavigate(item.href, rule[0], rule[1]) : false;
  });
  const actionLink = (item: ExecutiveDashboard["attentionQueue"][number]) => {
    const params = new URLSearchParams();
    if (["overdue_invoice", "overdue_maintenance", "overdue_risk_review"].includes(item.type)) {
      const prefix = `${item.type}:`;
      const recordId = item.id.startsWith(prefix) ? item.id.slice(prefix.length) : "";
      if (recordId) return `${item.href}?${new URLSearchParams({ recordId })}`;
    }
    const search = (value: string) => { if (value.trim()) params.set("search", value.trim()); };
    if (item.type === "overdue_incident" || item.type === "overdue_service_request") {
      params.set("queue", "all");
      params.set("overdue", "true");
      search(item.referenceNumber || item.title.split(" · ")[0]);
    } else if (item.type === "offboarding") {
      params.set("view", "disabled");
      search(item.title.replace(/^Pending offboarding: /, ""));
    } else if (item.type === "overdue_maintenance") {
      params.set("overdue", "true");
      search(item.description);
    } else if (item.type === "change_approval") {
      params.set("approval", item.id.replace(/^change_approval:/, ""));
    } else if (item.type === "expired_access") {
      params.set("status", "expiry_review");
      search(item.title.replace(/^Expired access: /, ""));
    } else if (item.type === "offline_server") {
      params.set("status", "offline");
      search(item.title);
    } else if (item.type === "vendor_certification") {
      search(item.description);
    } else if (item.type === "overdue_invoice") {
      params.set("overdue", "true");
      search(item.title.replace(/^Overdue invoice: /, ""));
    } else if (item.type === "overdue_project_task") {
      params.set("status", "Active");
      search(item.description);
    } else if (item.type === "overdue_risk_review") {
      search(item.title.replace(/^Risk review overdue: /, ""));
    }
    const query = params.toString();
    return `${item.href}${query ? `?${query}` : ""}`;
  };
  const currency = domain?.financial.currencyCode || "SAR";
  const money = (value: number) => {
    try { return new Intl.NumberFormat(language === "ar" ? "ar-SA" : "en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(value); }
    catch { return new Intl.NumberFormat(language === "ar" ? "ar-SA" : "en-US", { maximumFractionDigits: 0 }).format(value); }
  };
  const CardLink = ({ href, children, className = "", domain }: { href?: string; children: ReactNode; className?: string; domain?: string }) =>
    href ? <Link href={href} data-domain={domain} className={`dashboard-domain-card block rounded-xl border border-border bg-card p-3 text-start shadow-sm transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}>{children}</Link>
      : <div data-domain={domain} className={`dashboard-domain-card rounded-xl border border-border bg-card p-3 text-start shadow-sm ${className}`}>{children}</div>;
  const domainCell = (title: string, href: string | undefined, lines: Array<{ label: string; value: string; raw: number | null; detail?: string }>, className = "") => {
    const visible = lines.filter(line => !hideZeroRows || line.raw === null || line.raw !== 0);
    const cardDomain = title === "Assets" ? "assets"
      : title === "Employees" ? "people"
      : title === "CMDB & Infrastructure" ? "infrastructure"
      : title === "ITSM" ? "itsm"
      : title === "Project Management" ? "projects"
      : title === "Risk Management & Compliance" ? "risk"
      : title.toLowerCase().replaceAll(" ", "-");
    const DomainIcon = title === "Assets" ? Boxes
      : title === "Employees" ? Users
      : title === "CMDB & Infrastructure" ? Server
      : title === "Vendors" ? Building2
      : title === "Financial" ? DollarSign
      : title === "ITSM" ? Ticket
      : title === "Operations" ? Wrench
      : title === "Project Management" ? FolderKanban
      : Shield;
    return <CardLink key={title} href={href} domain={cardDomain} className={className}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 font-semibold text-foreground">
          <span className="domain-icon-badge inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"><DomainIcon className="h-4 w-4" aria-hidden="true" /></span>
          {t(title)}
        </h3>{href && <span className="inline-flex items-center text-[11px] font-medium text-primary">{t("View")}<ChevronRight className="ms-1 h-3.5 w-3.5 shrink-0 rtl:rotate-180" /></span>}
      </div>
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
          <span role="status" aria-live="polite" title={t("Live · refreshes every 15 seconds")} data-status={isError ? "warning" : "info"} className="assetflow-status whitespace-nowrap">
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${isError ? "bg-amber-600" : "bg-indigo-600"}`} />
            {t(isError ? "Refresh issue" : "Live · 15s")}
            {dataUpdatedAt > 0 && <time dateTime={new Date(dataUpdatedAt).toISOString()}>{new Date(dataUpdatedAt).toLocaleTimeString(language === "ar" ? "ar-SA" : "en-US", {hour:"2-digit",minute:"2-digit"})}</time>}
          </span>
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
          <section className="grid grid-cols-2 gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label={t("Operational snapshot")} data-testid="dashboard-live-pulse">
            {canUsers && <Link href="/users?activeNow=true" data-domain="people" className="dashboard-domain-card min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm transition hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <p className="flex items-center gap-2 text-xs font-semibold text-muted-foreground"><span className="domain-icon-badge inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"><Users className="h-4 w-4" aria-hidden="true" /></span>{t("Users active now")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(safeNumber(data.presence?.activeUsersNow))}</p><p className="mt-1 text-[11px] text-muted-foreground">{t(data.presence?.available === false ? "Session count temporarily unavailable." : "Unique signed-in users with an unexpired session; separate from Active employees.")}</p>
            </Link>}
            {canTickets && <div data-domain="itsm" className="dashboard-domain-card min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm">
              <Link href="/incidents/tracker?queue=all&open=true" className="block w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <p className="flex items-center gap-2 text-xs font-semibold text-muted-foreground"><span className="domain-icon-badge inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"><Ticket className="h-4 w-4" aria-hidden="true" /></span>{t("Open incidents")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(Object.values(data.serviceDesk?.openIncidentsByPriority ?? {}).reduce((sum, value) => sum + safeNumber(value), 0))}</p>
                <p className="mt-1 text-[11px] text-muted-foreground">{number.format(safeNumber(data.serviceDesk?.slaBreachedCount))} {t("SLA breached")} · {number.format(safeNumber(data.serviceDesk?.slaDueSoonCount))} {t("due soon")}</p>
              </Link>
              {!!safeNumber(data.serviceDesk?.slaBreachedCount) && <Link href="/incidents/tracker?queue=all&overdue=true" className="mt-2 inline-block text-xs font-semibold text-primary underline underline-offset-2">{t("View breached incidents")}</Link>}
            </div>}
            {canTickets && <div data-domain="itsm" className="dashboard-domain-card min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm">
              <Link href="/service-requests/tracker?queue=all&open=true" className="block w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <p className="flex items-center gap-2 text-xs font-semibold text-muted-foreground"><span className="domain-icon-badge inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"><ClipboardList className="h-4 w-4" aria-hidden="true" /></span>{t("Open service requests")}</p><p className="mt-1 font-mono text-2xl font-semibold">{number.format(safeNumber(data.serviceRequests?.open))}</p>
                <p className="mt-1 break-words text-[11px] text-muted-foreground">{number.format(safeNumber(data.serviceRequests?.byStatus?.submitted))} {t("submitted")} · {number.format(safeNumber(data.serviceRequests?.byStatus?.approved))} {t("approved")} · {number.format(safeNumber(data.serviceRequests?.inProgress))} {t("in progress")} · {number.format(safeNumber(data.serviceRequests?.overdue))} {t("overdue")}</p>
              </Link>
              {!!safeNumber(data.serviceRequests?.overdue) && <Link href="/service-requests/tracker?queue=all&overdue=true" className="mt-2 inline-block text-xs font-semibold text-primary underline underline-offset-2">{t("View overdue requests")}</Link>}
            </div>}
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
                { label: "Total employees", value: number.format(domain.employees.total), raw: domain.employees.total },
                { label: "Active employees", value: number.format(domain.employees.active), raw: domain.employees.active },
                { label: "Offboarding employees", value: number.format(domain.employees.offboarding), raw: domain.employees.offboarding },
                { label: "Archived / Disabled", value: number.format(domain.employees.archived), raw: domain.employees.archived },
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
          <section data-testid="dashboard-attention-section">
            <SectionTitle kicker="Action now" title="Attention queue" aside={<Badge variant="outline">{attentionQueue.length}</Badge>} />
            <Card className="overflow-hidden border-border bg-card shadow-sm">
              {attentionQueue.length === 0 ? <CardContent className="py-7 text-center text-sm text-muted-foreground">{t("No items need attention")}</CardContent> :
                <CardContent className="space-y-2 p-3 sm:p-4">{attentionQueue.map(item => {
                  const reference = item.referenceNumber || item.id.split(":").slice(1).join(":");
                  const recordType = item.recordType || attentionRecordType(item.type);
                  return <Link
                    key={`${item.type}:${item.id}`}
                    href={actionLink(item)}
                    data-testid="attention-queue-item"
                    className="grid min-w-0 gap-3 rounded-lg border border-border bg-background/50 p-3 text-start transition hover:border-primary/40 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_minmax(15rem,0.85fr)_auto] sm:items-center sm:p-4"
                  >
                    <span className="flex min-w-0 items-start gap-3">
                      <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${priorityTone(item.priority)}`}>{isHighPriority(item.priority) ? <ShieldAlert className="h-4 w-4" aria-hidden="true" /> : <CircleHelp className="h-4 w-4" aria-hidden="true" />}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary" className="h-5">{t(recordType)}</Badge>
                          <span className="break-words text-sm font-semibold">{translateActionText(attentionDisplayTitle(item), t)}</span>
                          <Badge variant="outline" data-status={priorityStatus(item.priority)} className={`assetflow-status h-5 px-1.5 text-[9px] uppercase ${priorityBadge(item.priority)}`}>{t(item.priority)}</Badge>
                        </span>
                        <span className="mt-1 block break-words text-xs text-muted-foreground">{translateActionText(item.description, t)}</span>
                      </span>
                    </span>
                    <span className="grid min-w-0 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                      <span className="min-w-0"><span className="text-muted-foreground">{t("Reference")}:</span> <span className="break-all font-mono font-semibold" dir="auto">{reference || "—"}</span></span>
                      {(item.requestedBy || item.type === "overdue_incident" || item.type === "overdue_service_request" || item.type === "change_approval") &&
                        <span className="min-w-0 break-words"><span className="text-muted-foreground">{t("Requested by")}:</span> <span className="font-medium">{item.requestedBy || t("Not provided")}</span></span>}
                      {item.assignedTo && <span className="min-w-0 break-words"><span className="text-muted-foreground">{t("Assigned to")}:</span> <span className="font-medium">{item.assignedTo}</span></span>}
                      {(item.type === "overdue_incident" || item.type === "overdue_service_request" || item.type === "change_approval") &&
                        !item.assignedTo && <span className="min-w-0"><span className="text-muted-foreground">{t("Assigned to")}:</span> <span>{t("Unassigned")}</span></span>}
                    </span>
                    <ChevronRight className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block rtl:rotate-180" aria-hidden="true" />
                  </Link>;
                })}</CardContent>}
            </Card>
          </section>
          <p className="text-[11px] text-muted-foreground">{t("Live queues show current records. The timeframe applies only to completion and review metrics.")}</p>
        </main>
      )}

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

function priorityStatus(priority: string): "critical" | "warning" | "info" {
  if (priority.toUpperCase() === "P1" || priority.toLowerCase() === "critical") return "critical";
  if (priority.toUpperCase() === "P2" || priority.toLowerCase() === "high") return "warning";
  return "info";
}

function isHighPriority(priority: string) {
  return ["p1", "critical", "urgent"].includes(priority.toLowerCase());
}

function translateActionText(value: string, t: (text: string) => string) {
  const match = /^(Certification renewal|Overdue invoice|Risk review overdue|Pending offboarding|CAB approval|Expired access): (.*)$/.exec(value);
  if (match) return `${t(match[1])}: ${match[2]}`;
  if (value.startsWith("Open · due ")) return `${t("Open")} · ${t("Due")} ${formatDateTime(value.slice(11))}`;
  if (value.startsWith("Due ")) return `${t("Due")} ${value.slice(4)}`;
  return t(value);
}

function attentionRecordType(type: string) {
  const labels: Record<string, string> = {
    overdue_incident: "Incident",
    overdue_service_request: "Service Request",
    change_approval: "Change",
    offboarding: "Employee offboarding",
    offline_server: "Server",
    vendor_certification: "Vendor certification",
    overdue_invoice: "Invoice",
    overdue_maintenance: "Maintenance",
    overdue_project_task: "Project task",
    overdue_risk_review: "Risk review",
    expired_access: "Access grant",
  };
  return labels[type] ?? "Operational item";
}

function attentionDisplayTitle(item: ExecutiveDashboard["attentionQueue"][number]) {
  const prefix = item.referenceNumber ? `${item.referenceNumber} · ` : "";
  return prefix && item.title.startsWith(prefix) ? item.title.slice(prefix.length) : item.title;
}
