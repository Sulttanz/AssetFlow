import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import Header from "@/components/layout/header";
import { useModules } from "@/hooks/use-modules";
import {
  Ticket, Server, AlertTriangle, GitMerge, BriefcaseBusiness,
  Clock, CheckCircle2, TrendingUp,
  ShieldCheck, RefreshCw, Zap, Calendar,
  AlertCircle, PackageCheck, Wrench, BarChart3, Info,
  Activity, Target,
} from "lucide-react";
import { format } from "date-fns";
import { Link } from "wouter";
import { useState } from "react";
import { useLanguage } from "@/hooks/use-language";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { ServiceRequestMetricsPanel } from "@/components/dashboard/service-request-metrics";
import type { ServiceRequestMetrics } from "@shared/dashboard-metrics";
import type { DashboardDomainMetrics } from "@shared/dashboard-metrics";
import { useAuth } from "@/hooks/use-auth";
import { isDemoViewer } from "@shared/demo-viewer";
import { getPersonaRoleKeys, isSystemAdministrator } from "@shared/personas";
import { PersonaDashboard } from "@/components/dashboard/persona-dashboard";
import { isPersonaPageAllowed } from "@shared/personas";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DEFAULT_KPI_TARGETS,
  KPI_TARGET_DEFINITIONS,
  type EffectiveKpiTarget,
  type EffectiveKpiTargets,
  type KpiTargetKey,
} from "@shared/kpi-targets";

interface KpiData {
  presence: { activeUsersNow: number; available?: boolean };
  serviceRequests: ServiceRequestMetrics | null;
  incidents: {
    open: number;
    overdue: number;
    dueSoon: number;
    avgResolutionHours: number | null;
    slaCompliance: number | null;
    slaEligible: number;
    slaMet: number;
    resolvedInPeriod: number;
    createdInPeriod: number;
    createdPreviousPeriod: number;
    byPriority: { P1: number; P2: number; P3: number; P4: number; Other?: number };
  };
  assets: {
    total: number;
    utilization: number;
    utilizationDenominator: number;
    inMaintenance: number;
    retired: number;
    expiringWarranty30: number;
    expiringWarranty60: number;
    expiringWarranty90: number;
    byStatus: Record<string, number>;
  };
  problems: {
    open: number;
    unresolved: number;
    investigating: number;
    knownErrors: number;
    avgAgeOpenDays: number | null;
    repeatProblems: number;
    resolvedThisMonth: number;
    total: number;
  };
  changes: {
    total: number;
    successRate: number | null;
    emergencyPct: number | null;
    pendingApprovals: number;
    thisMonth: number;
    failed: number;
    byStatus: Record<string, number>;
  };
  domainMetrics?: DashboardDomainMetrics;
  domains?: {
    employees: boolean; vendors: boolean; financial: boolean; operations: boolean;
    assets: boolean; cmdb: boolean; itsm: boolean; projects: boolean; risk: boolean;
  };
  kpiTargets?: EffectiveKpiTargets;
  generatedAt: string;
}

const KPI_DEFINITIONS: Record<string, string> = {
  "Users active now": "Formula: unique active accounts with a valid, unexpired session. Target: informational live count; not employee headcount.",
  "Open incidents": "Formula: incidents not resolved, closed, or cancelled. Target: zero overdue open incidents.",
  "Overdue": "Formula: open incidents whose resolution due time has passed. Target: 0.",
  "Avg. Resolution Time": "Formula: mean elapsed hours from creation to resolution for incidents resolved in the selected period. Target: organization-set; no fixed target configured.",
  "SLA due soon": "Formula: open incidents due within four hours. Target: 0 past-due items.",
  "SLA Compliance": "Formula: resolved within SLA ÷ resolved incidents with an SLA due time in the selected period. Target: ≥90%.",
  "Asset Utilization": "Formula: assigned in-service assets ÷ all in-service assets. Target: ≥60%; retired, disposed, and lost assets excluded.",
  "Total Assets": "Formula: all registered assets, including retired and disposed records. Benchmark: inventory baseline; no fixed target configured.",
  "Utilization Rate": "Formula: assigned in-service assets ÷ all in-service assets. Target: ≥60%.",
  "In Maintenance": "Formula: assets currently in maintenance status. Target: operational baseline; review rising counts.",
  "Warranty Exp. 30d": "Formula: in-service assets with warranty expiry in the next 30 days. Target: 0 unplanned warranty expiries.",
  "Available": "Formula: assets in available or in-store status. Target: set by inventory policy.",
  "Unresolved problems": "Formula: problems not resolved or closed. Target: 0 overdue problems.",
  "Open Problems": "Formula: problems with current status open. Target: 0 overdue problems.",
  "Under Investigation": "Formula: problems with current status investigating. Benchmark: current work queue.",
  "Known Errors": "Formula: known-error flag or status; all dates and statuses. Benchmark: current documented error register.",
  "Avg. Age (Unresolved)": "Formula: mean age in days of unresolved problems. Target: ≤7 days; warn above 14 days.",
  "Multiple linked records": "Formula: problems linked to more than one incident or ticket. Benchmark: review duplicate/repeat patterns.",
  "Resolved This Month": "Formula: problems resolved since the first calendar day of this month. Benchmark: period count.",
  "Change Success Rate": "Formula: completed ÷ (completed + failed), all time. Target: ≥90%; warn below 75%.",
  "Success Rate": "Formula: completed ÷ (completed + failed), all time. Target: ≥90%; warn below 75%.",
  "Emergency Changes": "Formula: emergency changes ÷ all changes, all time. Target: ≤5%; warn above 15%.",
  "Pending CAB votes": "Formula: outstanding votes on non-terminal changes. Target: 0 stale votes.",
  "Failed Changes": "Formula: failed change records, all time. Target: 0.",
  "Total Changes": "Formula: all recorded changes. Benchmark: volume baseline; calendar-month count shown separately.",
  "Warranty Expiring (90d)": "Formula: in-service assets with warranty expiry in the next 90 days. Target: planned renewals for all affected assets.",
  "Active employees": "Formula: employee records with active status. Benchmark: current workforce snapshot.",
  "Offboarding completion": "Formula: disabled/offboarded employees with all three required clearance types ÷ offboarded employees. Target: 100%.",
  "Pending offboarding": "Formula: disabled/offboarded employees missing at least one required clearance. Target: 0.",
  "Server availability": "Formula: online servers ÷ all registered servers. Target: ≥99.5%; no-data state shown as —.",
  "Offline servers": "Formula: servers currently marked offline. Target: 0.",
  "Overdue maintenance": "Formula: active maintenance schedules with next due date in the past. Target: 0.",
  "Critical applications": "Formula: active applications rated P1 or P2. Benchmark: current critical application inventory.",
  "Active vendors": "Formula: vendor status active and legacy active flag not false. Benchmark: current supplier population.",
  "Vendor certification currency": "Formula: unexpired recorded certifications ÷ all recorded certifications. Target: ≥95%; no recorded certifications shown as —.",
  "Vendor reviews due": "Formula: active vendors with a review date within the next 30 days. Target: 0 overdue reviews.",
  "Budget utilization": "Formula: current-fiscal-year budget spent ÷ current-fiscal-year budget amount. Target: ≤100%.",
  "Overdue invoices": "Formula: unpaid, non-void invoices past due date. Target: 0.",
  "Pending purchase orders": "Formula: purchase orders in pending status. Target: clear the queue within procurement policy.",
  "Maintenance on-time rate": "Formula: completed scheduled maintenance on or before scheduled date ÷ completed maintenance with a scheduled date, selected period. Target: ≥90%.",
  "Maintenance completed": "Formula: maintenance records dated in the selected period. Previous equal period is shown for comparison.",
  "Active projects": "Formula: active project records marked active. Benchmark: current portfolio snapshot.",
  "Task completion rate": "Formula: Done tasks ÷ tasks on active projects. Target: ≥80%.",
  "Delayed projects": "Formula: active projects marked delayed or past target date without terminal status. Target: 0.",
  "Overdue project tasks": "Formula: tasks on active projects past due and not Done. Target: 0.",
  "Project budget utilization": "Formula: actual spend ÷ approved budget for active projects. Target: ≤100%; zero budget shown as —.",
  "Open risks": "Formula: risks not closed, retired, or resolved. Benchmark: current risk register.",
  "High exposure risks": "Formula: open risks with inherent score ≥15 on a 1–25 scale. Target: treatment plan required for each.",
  "Overdue risk reviews": "Formula: open risks whose next review date has passed. Target: 0.",
  "Mitigation completion": "Formula: completed mitigation actions ÷ all mitigation actions. Target: ≥90%; no actions shown as —.",
  "Risk reviews in period": "Formula: risk review history events created in the selected period. Compare with the previous equal period.",
};
const numberFormat = new Intl.NumberFormat();

// ── Helpers ────────────────────────────────────────────────────────────────
function trend(current: number, previous: number) {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

function statusColor(value: number | null, { good, warn }: { good: number; warn: number }, higherIsBetter = true) {
  if (value === null) return "text-muted-foreground";
  if (higherIsBetter) {
    if (value >= good) return "text-green-600";
    if (value >= warn) return "text-amber-500";
    return "text-red-500";
  } else {
    if (value <= good) return "text-green-600";
    if (value <= warn) return "text-amber-500";
    return "text-red-500";
  }
}

function ProgressBar({ value, max, color }: { value: number; max: number; color: string }) {
  const pct = max > 0 ? Math.min((value / max) * 100, 100) : 0;
  return (
    <div className="w-full bg-secondary h-1.5 rounded-full overflow-hidden mt-1">
      <div className={`h-full ${color} rounded-full transition-all`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function KpiCard({
  icon: Icon,
  label,
  value,
  sub,
  valueClass = "",
  accent = "bg-blue-50 text-blue-600",
  loading = false,
  formula,
  targetKey,
  target,
}: {
  icon: React.ElementType;
  label: string;
  value: string | number | null;
  sub?: React.ReactNode;
  valueClass?: string;
  accent?: string;
  loading?: boolean;
  formula?: string;
  targetKey?: KpiTargetKey;
  target?: EffectiveKpiTarget;
}) {
  const { t } = useLanguage();
  const targetDefinition = targetKey
    ? KPI_TARGET_DEFINITIONS.find(definition => definition.key === targetKey)
    : undefined;
  const fullDefinition = formula ?? KPI_DEFINITIONS[label] ?? "Formula and benchmark are not configured for this metric.";
  const translatedDefinition = t(fullDefinition);
  const formulaDefinition = targetDefinition
    ? translatedDefinition.replace(/\.\s*(?:Target|Benchmark|الهدف|المعيار):.*$/, ".")
    : translatedDefinition;
  const targetText = targetDefinition && target
    ? `${t(target.configured ? "Configured target" : "Suggested default")}: ${targetDefinition.direction === "higher" ? "≥" : "≤"}${target.good}${targetDefinition.unit === "percent" ? "%" : ` ${t("days")}`}; ${t(targetDefinition.direction === "higher" ? "warning below" : "warning above")} ${target.warn}${targetDefinition.unit === "percent" ? "%" : ` ${t("days")}`}.`
    : null;
  return (
    <div className="kpi-metric-card group flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3 transition-[border-color,box-shadow] duration-150 hover:border-primary/35 hover:shadow-sm focus-within:border-primary/50">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`domain-icon-badge flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${accent}`}>
            <Icon className="h-4 w-4" aria-hidden="true" />
          </span>
          <p className="text-xs font-medium text-muted-foreground">{t(label)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <TooltipProvider delayDuration={100}>
            <Tooltip><TooltipTrigger asChild>
              <button type="button" aria-label={`${t("Metric formula and target")}: ${t(label)}`}
                className="rounded p-1 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <Info className="h-4 w-4" aria-hidden="true" />
              </button>
            </TooltipTrigger><TooltipContent className="max-w-80 text-start">
              {formulaDefinition}
              {targetText && <span className="block">{targetText}</span>}
            </TooltipContent></Tooltip>
          </TooltipProvider>
        </div>
      </div>
      {loading ? (
        <Skeleton className="h-8 w-20" />
      ) : (
        <p className={`font-display tabular-nums text-2xl font-bold leading-none ${valueClass || "text-foreground"}`}>
          {value === null ? "—" : value}
        </p>
      )}
      {!loading && sub && <div className="text-xs text-muted-foreground">{typeof sub === "string" ? t(sub) : sub}</div>}
    </div>
  );
}

function SectionHeader({ icon: Icon, title, color, href }: {
  icon: React.ElementType; title: string; color: string; href: string;
}) {
  const { t } = useLanguage();
  const { user } = useAuth();
  const canOpen = isPersonaPageAllowed(user?.roles?.map(role => role.name) ?? [],
    user?.permissions ?? [], href, user?.employeeId, user?.assignedProjectIds ?? []);
  return (
    <div className={`kpi-section-heading flex items-center justify-between gap-3 px-4 py-3 rounded-t-xl ${color}`}>
      <div className="flex min-w-0 items-center gap-2">
        <Icon className="w-4 h-4" />
        <span className="font-semibold text-sm">{t(title)}</span>
      </div>
      {canOpen && <Link href={href} className="shrink-0 text-xs underline underline-offset-2 opacity-75 hover:opacity-100">
        {t("View")} <span aria-hidden="true" className="inline-block rtl:rotate-180">→</span>
      </Link>}
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────
export default function KpiDashboard() {
  const { t } = useLanguage();
  const { isModuleEnabled } = useModules();
  const itsmEnabled = isModuleEnabled("itsm");
  const assetEnabled = isModuleEnabled("asset_management");
  const cmdbEnabled = isModuleEnabled("cmdb");
  const projectsEnabled = isModuleEnabled("project_management");
  const riskEnabled = isModuleEnabled("risk_management");
  const { user, isLoading: isAuthLoading } = useAuth();
  const roles = user?.roles?.map(role => role.name) ?? [];
  const roleKeys = getPersonaRoleKeys(roles);
  const canViewKpis = isSystemAdministrator(user) || isDemoViewer(roles) ||
    roleKeys.includes("it_manager") || roleKeys.includes("cab_member");
  const [timeframe, setTimeframe] = useState<7 | 30 | 90>(30);
  const [hideZeroRows, setHideZeroRows] = useState(false);
  const [domainScope, setDomainScope] = useState("all");

  const { data: kpi, isLoading, isError, dataUpdatedAt, refetch, isFetching } = useQuery<KpiData>({
    queryKey: ["/api/kpis", { days: timeframe }],
    queryFn: () => apiRequest("GET", `/api/kpis?days=${timeframe}`).then(response => response.json()),
    refetchInterval: 60000,
    enabled: canViewKpis && !isAuthLoading,
  });

  const periodTrend = kpi ? trend(kpi.incidents.createdInPeriod, kpi.incidents.createdPreviousPeriod) : null;
  const showDomain = (domain: string) => domainScope === "all" || domainScope === domain;
  const targetFor = (key: KpiTargetKey) => kpi?.kpiTargets?.[key] ?? DEFAULT_KPI_TARGETS[key];
  const changeSuccessTarget = targetFor("changeSuccessRate");
  const domainOptions = [
    ["assets", "Assets", assetEnabled], ["employees", "Employees", assetEnabled],
    ["cmdb", "CMDB & Infrastructure", cmdbEnabled], ["vendors", "Vendors", assetEnabled],
    ["financial", "Financial", assetEnabled], ["itsm", "ITSM", itsmEnabled],
    ["operations", "Operations", assetEnabled], ["projects", "Project Management", projectsEnabled],
    ["risk", "Risk Management & Compliance", riskEnabled],
  ] as const;

  if (isAuthLoading) return <main className="p-4 sm:p-6"><Skeleton className="h-24 w-full" /></main>;
  if (!canViewKpis && user) return <PersonaDashboard user={user} />;

  return (
    <div className="kpi-dashboard flex-1 overflow-y-auto bg-background">
      <Header title={t("KPI Dashboard")} showAddButton={false} compactTitleActions>
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-start" data-testid="kpi-filter-bar">
          <span className="text-xs font-medium text-muted-foreground">{t("Timeframe")}</span>
          {([7, 30, 90] as const).map(days => <Button key={days} type="button" size="sm"
            className="h-9 px-3" variant={days === timeframe ? "default" : "outline"} aria-pressed={days === timeframe}
            onClick={() => setTimeframe(days)}>{days}d</Button>)}
          <label className="flex min-h-9 items-center gap-2 rounded-md px-2 text-xs transition-colors hover:bg-accent">
            <input type="checkbox" checked={hideZeroRows} onChange={event => setHideZeroRows(event.target.checked)} />
            {t("Hide zero rows")}
          </label>
          <label className="flex min-h-9 items-center gap-2 text-xs text-muted-foreground">
            {t("Domain scope")}
            <select aria-label={t("Domain scope")} value={domainScope} onChange={event => setDomainScope(event.target.value)}
              className="min-h-9 max-w-[240px] rounded-md border border-input bg-background px-2 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <option value="all">{t("All enabled domains")}</option>
              {domainOptions.filter(([, , enabled]) => enabled).map(([key, label]) =>
                <option key={key} value={key}>{t(label)}</option>)}
            </select>
          </label>
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            className="flex min-h-9 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            {dataUpdatedAt ? `${t("Updated")} ${format(new Date(dataUpdatedAt), "h:mm a")}` : t("Refresh")}
          </button>
        </div>
      </Header>

      <main className="p-3 space-y-4 sm:p-6 sm:space-y-6 text-start">
        <details className="group rounded-lg border bg-card/70 px-3 py-2 text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer rounded-sm font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t("How to read these KPIs")}
          </summary>
          <div className="grid gap-1.5 pt-3 leading-relaxed sm:grid-cols-2">
            <p>{t("KPI snapshot refreshes automatically every 60 seconds; use Refresh for an immediate update.")}</p>
            <p>{t("Unchanged KPI targets are suggested benchmarks; configured thresholds reflect organizational policy. Snapshot metrics do not imply historical availability.")}</p>
            <p>{t("Timeframe applies to incident/request resolutions, maintenance completion, and risk review events; inventory, financial, and open-queue KPIs are current snapshots.")}</p>
            <p>{t("Hide zero rows affects breakdowns only, not totals or percentages.")}</p>
            <p>{t("For percentage metrics, the detail line shows the measured numerator and denominator when available; — means no eligible sample.")}</p>
          </div>
        </details>
        {isError && <p role="status" className="rounded-lg border border-amber-500/30 p-3 text-sm">{t(kpi
          ? "Showing the last loaded snapshot. Refresh failed; retrying automatically."
          : "We could not retrieve the current operational snapshot. Try again in a moment.")}</p>}

        {/* ── Tickets section ────────────────────────────────────────────── */}
        {itsmEnabled && showDomain("itsm") && (
          <div role="region" aria-label={t("Incident KPIs")} data-domain="itsm" className="kpi-region rounded-xl border overflow-hidden">
             <SectionHeader icon={Ticket} title="Incident KPIs" color="bg-blue-50 text-blue-800 border-b" href="/incidents/tracker" />
            <div className="p-4 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <KpiCard
                icon={Activity}
                 label="Open incidents"
                 value={kpi?.incidents.open ?? null}
                accent="bg-blue-50 text-blue-600"
                loading={isLoading}
              />
              <KpiCard
                icon={AlertCircle}
                label="Overdue"
                 value={kpi?.incidents.overdue ?? null}
                accent="bg-red-50 text-red-600"
                 valueClass={kpi?.incidents.overdue ? "text-red-500" : "text-green-600"}
                loading={isLoading}
                 sub="Open incidents past resolution due time"
              />
              <KpiCard
                icon={Clock}
                label="Avg. Resolution Time"
                value={
                   kpi?.incidents.avgResolutionHours === null || kpi?.incidents.avgResolutionHours === undefined
                    ? null
                     : kpi.incidents.avgResolutionHours < 24
                     ? `${kpi.incidents.avgResolutionHours.toFixed(1)}h`
                     : `${(kpi.incidents.avgResolutionHours / 24).toFixed(1)}d`
                }
                accent="bg-indigo-50 text-indigo-600"
                loading={isLoading}
                 sub={<span>{t("Resolved in period")}: {kpi?.incidents.resolvedInPeriod ?? 0}</span>}
              />
              <KpiCard
                icon={CheckCircle2}
                 label="SLA due soon"
                 value={kpi?.incidents.dueSoon ?? null}
                accent="bg-teal-50 text-teal-600"
                loading={isLoading}
                 sub="Open incidents due in the next 4 hours"
              />
              <KpiCard
                icon={ShieldCheck}
                label="SLA Compliance"
                 value={kpi?.incidents.slaCompliance !== null && kpi?.incidents.slaCompliance !== undefined ? `${kpi.incidents.slaCompliance}%` : null}
                accent="bg-green-50 text-green-600"
                valueClass={statusColor(kpi?.incidents.slaCompliance ?? null, targetFor("incidentSlaCompliance"))}
                loading={isLoading}
                targetKey="incidentSlaCompliance"
                target={targetFor("incidentSlaCompliance")}
                 sub={<span>{t("Resolved within SLA target")}: {kpi?.incidents.slaMet ?? 0} / {kpi?.incidents.slaEligible ?? 0}</span>}
              />
              <div className="rounded-lg border bg-card p-3 flex flex-col gap-2">
                 <p className="text-xs font-medium text-muted-foreground">{t("Open incidents by priority")}</p>
                {isLoading ? <Skeleton className="h-20 w-full" /> : (
                  <div className="space-y-1.5 mt-1">
                    {[
                       { label: "P1", key: "P1", color: "bg-red-500" },
                       { label: "P2", key: "P2", color: "bg-orange-400" },
                       { label: "P3", key: "P3", color: "bg-yellow-400" },
                       { label: "P4", key: "P4", color: "bg-gray-300" },
                       { label: "Other", key: "Other", color: "bg-slate-400" },
                    ].map(({ label, key, color }) => {
                       const count = kpi?.incidents.byPriority[key as keyof KpiData["incidents"]["byPriority"]] ?? 0;
                       const total = kpi?.incidents.open ?? 0;
                       if (hideZeroRows && count === 0) return null;
                      return (
                        <div key={key}>
                          <div className="flex justify-between text-xs">
                             <span className="text-muted-foreground">{t(label)}</span>
                            <span className="font-semibold">{count}</span>
                          </div>
                          <ProgressBar value={count} max={total} color={color} />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
        {itsmEnabled && showDomain("itsm") && <p className="text-xs text-muted-foreground">
          {t("Incidents created in period")}: {kpi?.incidents.createdInPeriod ?? "—"}
          {" · "}{t("Previous equal period")}: {kpi?.incidents.createdPreviousPeriod ?? "—"}
          {" · "}{periodTrend == null ? "—" : `${periodTrend > 0 ? "+" : ""}${periodTrend}%`}
        </p>}
        {itsmEnabled && showDomain("itsm") && <>
          <ServiceRequestMetricsPanel metrics={kpi?.serviceRequests ?? undefined} hideZeroRows={hideZeroRows}
            href="/service-requests/tracker" loading={isLoading || !kpi} />
          <p className="text-xs text-muted-foreground">
            {t("Service requests created in period")}: {kpi?.serviceRequests?.createdInPeriod ?? "—"}
            {" · "}{t("Previous equal period")}: {kpi?.serviceRequests?.createdPreviousPeriod ?? "—"}
            {" · "}{t("Completed in period")}: {kpi?.serviceRequests?.completedInPeriod ?? "—"}
          </p>
        </>}

        {/* ── Assets section ─────────────────────────────────────────────── */}
        {assetEnabled && showDomain("assets") && <div role="region" aria-label={t("Asset KPIs")} data-domain="assets" className="kpi-region rounded-xl border overflow-hidden">
          <SectionHeader icon={Server} title="Asset KPIs" color="bg-green-50 text-green-800 border-b" href="/assets" />
          <div className="p-3 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <KpiCard
              icon={Target}
              label="Total Assets"
              value={kpi?.assets.total ?? null}
              accent="bg-green-50 text-green-600"
              loading={isLoading}
            />
            <KpiCard
              icon={TrendingUp}
              label="Utilization Rate"
              value={kpi ? `${kpi.assets.utilization}%` : null}
              accent="bg-emerald-50 text-emerald-600"
              valueClass={statusColor(kpi?.assets.utilization ?? null, targetFor("assetUtilization"))}
              loading={isLoading}
              targetKey="assetUtilization"
              target={targetFor("assetUtilization")}
              sub={
                <div>
                  <p>{kpi?.assets.byStatus.assigned ?? 0} / {kpi?.assets.utilizationDenominator ?? 0} · {t("In-service assets assigned")}</p>
                  <ProgressBar
                    value={kpi?.assets.utilization ?? 0}
                    max={100}
                    color={
                      (kpi?.assets.utilization ?? 0) >= 60
                        ? "bg-green-500"
                        : (kpi?.assets.utilization ?? 0) >= 40
                        ? "bg-amber-400"
                        : "bg-red-500"
                    }
                  />
                </div>
              }
            />
            <KpiCard
              icon={Wrench}
              label="In Maintenance"
              value={kpi?.assets.inMaintenance ?? null}
              accent="bg-amber-50 text-amber-600"
              valueClass={kpi?.assets.inMaintenance ? "text-amber-500" : "text-green-600"}
              loading={isLoading}
            />
            <KpiCard
              icon={AlertCircle}
              label="Warranty Exp. 30d"
              value={kpi?.assets.expiringWarranty30 ?? null}
              accent="bg-red-50 text-red-600"
              valueClass={kpi?.assets.expiringWarranty30 ? "text-red-500" : "text-green-600"}
              loading={isLoading}
              sub={<span>{t("Cumulative warranty expiries")}: {kpi?.assets.expiringWarranty60 ?? "—"} / 60d · {kpi?.assets.expiringWarranty90 ?? "—"} / 90d</span>}
            />
            <KpiCard
              icon={PackageCheck}
              label="Available"
              value={kpi?.assets.byStatus.available ?? null}
              accent="bg-sky-50 text-sky-600"
              loading={isLoading}
              sub="Ready for assignment"
            />
            <div className="rounded-xl border bg-card p-4 flex flex-col gap-2">
               <p className="text-xs font-medium text-muted-foreground">{t("By Status")}</p>
              {isLoading ? <Skeleton className="h-20 w-full" /> : (
                <div className="space-y-1.5 mt-1">
                  {[
                    { label: "Assigned", key: "assigned", color: "bg-blue-500" },
                    { label: "Available", key: "available", color: "bg-green-500" },
                    { label: "Maintenance", key: "maintenance", color: "bg-amber-400" },
                    { label: "Retired", key: "retired", color: "bg-gray-400" },
                     { label: "Disposed", key: "disposed", color: "bg-gray-400" },
                     { label: "Lost", key: "lost", color: "bg-gray-400" },
                     { label: "Other", key: "other", color: "bg-gray-400" },
                  ].map(({ label, key, color }) => {
                    const count = kpi?.assets.byStatus[key as keyof typeof kpi.assets.byStatus] ?? 0;
                    const total = kpi?.assets.total || 1;
                    if (hideZeroRows && count === 0) return null;
                    return (
                      <div key={key}>
                        <div className="flex justify-between text-xs">
                           <span className="text-muted-foreground">{t(label)}</span>
                          <span className="font-semibold">{count}</span>
                        </div>
                        <ProgressBar value={count} max={total} color={color} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>}
        {/* ── Problems section ────────────────────────────────────────────── */}
        {itsmEnabled && showDomain("itsm") && (
          <div role="region" aria-label={t("Problem KPIs")} data-domain="itsm" className="kpi-region rounded-xl border overflow-hidden">
            <SectionHeader icon={AlertTriangle} title="Problem KPIs" color="bg-orange-50 text-orange-800 border-b" href="/problems" />
            <div className="p-3 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <KpiCard
                icon={AlertTriangle}
                label="Open Problems"
                value={kpi?.problems.open ?? null}
                accent="bg-orange-50 text-orange-600"
                valueClass={kpi?.problems.open ? (kpi.problems.open > 3 ? "text-red-500" : "text-amber-500") : "text-green-600"}
                loading={isLoading}
                sub="Current status: open"
              />
              <KpiCard
                icon={Zap}
                label="Under Investigation"
                value={kpi?.problems.investigating ?? null}
                accent="bg-purple-50 text-purple-600"
                loading={isLoading}
              />
              <KpiCard
                icon={AlertCircle}
                label="Known Errors"
                value={kpi?.problems.knownErrors ?? null}
                accent="bg-red-50 text-red-600"
                valueClass={kpi?.problems.knownErrors ? "text-red-500" : "text-green-600"}
                loading={isLoading}
                 sub="Documented known errors · all statuses"
              />
              <KpiCard
                icon={Clock}
                label="Avg. Age (Unresolved)"
                value={kpi?.problems.avgAgeOpenDays !== null && kpi?.problems.avgAgeOpenDays !== undefined ? `${kpi.problems.avgAgeOpenDays}d` : null}
                accent="bg-amber-50 text-amber-600"
                valueClass={statusColor(kpi?.problems.avgAgeOpenDays ?? null, targetFor("averageProblemAge"), false)}
                loading={isLoading}
                targetKey="averageProblemAge"
                target={targetFor("averageProblemAge")}
                sub="Days since creation"
              />
              <KpiCard
                icon={Activity}
                 label="Multiple linked records"
                value={kpi?.problems.repeatProblems ?? null}
                accent="bg-rose-50 text-rose-600"
                valueClass={kpi?.problems.repeatProblems ? "text-rose-500" : "text-green-600"}
                loading={isLoading}
                 sub="Problems linked to multiple incidents or tickets"
              />
              <KpiCard
                icon={CheckCircle2}
                label="Resolved This Month"
                value={kpi?.problems.resolvedThisMonth ?? null}
                accent="bg-green-50 text-green-600"
                valueClass="text-green-600"
                loading={isLoading}
                 sub="Calendar month · by resolution date"
              />
            </div>
          </div>
        )}

        {assetEnabled && showDomain("employees") && <section role="region" aria-label={t("Employee KPIs")} data-domain="people" className="kpi-region rounded-xl border overflow-hidden">
          <SectionHeader icon={Activity} title="Employee KPIs" color="bg-cyan-50 text-cyan-900 border-b" href="/employees" />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3">
            <KpiCard icon={Activity} label="Active employees" value={kpi?.domainMetrics?.employees.active ?? null}
              loading={isLoading} sub={`${kpi?.domainMetrics?.employees.total ?? 0} ${t("employee records · current")}`} />
            <KpiCard icon={CheckCircle2} label="Offboarding completion"
              value={kpi?.domainMetrics?.employees.offboardingCompletionRate == null ? null : `${kpi.domainMetrics.employees.offboardingCompletionRate}%`}
              valueClass={statusColor(kpi?.domainMetrics?.employees.offboardingCompletionRate ?? null, targetFor("offboardingCompletion"))}
              loading={isLoading} targetKey="offboardingCompletion" target={targetFor("offboardingCompletion")}
              sub={`${kpi?.domainMetrics?.employees.completedOffboarding ?? 0} / ${kpi?.domainMetrics?.employees.offboardingEligible ?? 0} ${t("completed")}`} />
            <KpiCard icon={AlertCircle} label="Pending offboarding" value={kpi?.domainMetrics?.employees.pendingOffboarding ?? null}
              valueClass={kpi?.domainMetrics?.employees.pendingOffboarding ? "text-amber-600" : "text-green-600"}
              loading={isLoading} sub="Required clearance types still missing" />
          </div>
        </section>}

        {cmdbEnabled && showDomain("cmdb") && <section role="region" aria-label={t("CMDB & Infrastructure KPIs")} data-domain="people" className="kpi-region rounded-xl border overflow-hidden">
          <SectionHeader icon={Server} title="CMDB & Infrastructure KPIs" color="bg-indigo-50 text-indigo-900 border-b" href="/servers" />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3">
            <KpiCard icon={Activity} label="Server availability"
              value={kpi?.domainMetrics?.cmdb.availabilityRate == null ? null : `${kpi.domainMetrics.cmdb.availabilityRate}%`}
              valueClass={statusColor(kpi?.domainMetrics?.cmdb.availabilityRate ?? null, targetFor("serverAvailability"))}
              loading={isLoading} targetKey="serverAvailability" target={targetFor("serverAvailability")}
              sub={`${kpi?.domainMetrics?.cmdb.onlineServers ?? 0} / ${kpi?.domainMetrics?.cmdb.servers ?? 0} ${t("online")}`} />
            <KpiCard icon={Server} label="Offline servers" value={kpi?.domainMetrics?.cmdb.offlineServers ?? null}
              valueClass={kpi?.domainMetrics?.cmdb.offlineServers ? "text-red-600" : "text-green-600"} loading={isLoading} />
            <KpiCard icon={AlertTriangle} label="Critical applications"
              value={kpi?.domainMetrics?.cmdb.criticalApplications ?? null} loading={isLoading}
              sub={`${kpi?.domainMetrics?.cmdb.activeApplications ?? 0} ${t("active applications")}`} />
          </div>
        </section>}

        {assetEnabled && showDomain("vendors") && <section role="region" aria-label={t("Vendor KPIs")} data-domain="vendors" className="kpi-region rounded-xl border overflow-hidden">
          <SectionHeader icon={BriefcaseBusiness} title="Vendor KPIs" color="bg-amber-50 text-amber-900 border-b" href="/vendors" />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3">
            <KpiCard icon={BriefcaseBusiness} label="Active vendors" value={kpi?.domainMetrics?.vendors.active ?? null}
              loading={isLoading} sub={`${kpi?.domainMetrics?.vendors.total ?? 0} ${t("vendors · current")}`} />
            <KpiCard icon={ShieldCheck} label="Vendor certification currency"
              value={kpi?.domainMetrics?.vendors.certificationCurrencyRate == null ? null : `${kpi.domainMetrics.vendors.certificationCurrencyRate}%`}
              valueClass={statusColor(kpi?.domainMetrics?.vendors.certificationCurrencyRate ?? null, targetFor("vendorCertificationCurrency"))}
              loading={isLoading} targetKey="vendorCertificationCurrency" target={targetFor("vendorCertificationCurrency")}
              sub={`${kpi?.domainMetrics?.vendors.currentCertifications ?? 0} / ${kpi?.domainMetrics?.vendors.certifications ?? 0} ${t("current")}`} />
            <KpiCard icon={Clock} label="Vendor reviews due" value={kpi?.domainMetrics?.vendors.reviewsDue ?? null}
              valueClass={kpi?.domainMetrics?.vendors.reviewsDue ? "text-amber-600" : "text-green-600"} loading={isLoading} sub="Active vendor reviews due within 30 days" />
          </div>
        </section>}

        {assetEnabled && showDomain("financial") && <section role="region" aria-label={t("Financial KPIs")} data-domain="financial" className="kpi-region rounded-xl border overflow-hidden">
          <SectionHeader icon={Target} title="Financial KPIs" color="bg-emerald-50 text-emerald-900 border-b" href="/finance/budgets" />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3">
            <KpiCard icon={Target} label="Budget utilization"
              value={kpi?.domainMetrics?.financial.budgetUtilizationRate == null ? null : `${kpi.domainMetrics.financial.budgetUtilizationRate}%`}
              valueClass={statusColor(kpi?.domainMetrics?.financial.budgetUtilizationRate ?? null, targetFor("budgetUtilization"), false)}
              loading={isLoading} targetKey="budgetUtilization" target={targetFor("budgetUtilization")}
              sub={`${t("Current fiscal year")} · ${numberFormat.format(kpi?.domainMetrics?.financial.spend ?? 0)} / ${numberFormat.format(kpi?.domainMetrics?.financial.budget ?? 0)}`} />
            <KpiCard icon={AlertTriangle} label="Overdue invoices" value={kpi?.domainMetrics?.financial.overdueInvoices ?? null}
              valueClass={kpi?.domainMetrics?.financial.overdueInvoices ? "text-red-600" : "text-green-600"} loading={isLoading} sub="Unpaid invoices past due date" />
            <KpiCard icon={Clock} label="Pending purchase orders" value={kpi?.domainMetrics?.financial.pendingPurchaseOrders ?? null}
              loading={isLoading} sub="Current orders in pending status" />
          </div>
        </section>}

        {assetEnabled && showDomain("operations") && <section role="region" aria-label={t("Operations KPIs")} data-domain="operations" className="kpi-region rounded-xl border overflow-hidden">
          <SectionHeader icon={Wrench} title="Operations KPIs" color="bg-orange-50 text-orange-900 border-b" href="/maintenance" />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3">
            <KpiCard icon={Wrench} label="Maintenance on-time rate"
              value={kpi?.domainMetrics?.operations.onTimeRate == null ? null : `${kpi.domainMetrics.operations.onTimeRate}%`}
              valueClass={statusColor(kpi?.domainMetrics?.operations.onTimeRate ?? null, targetFor("maintenanceOnTimeRate"))}
              loading={isLoading} targetKey="maintenanceOnTimeRate" target={targetFor("maintenanceOnTimeRate")}
              sub={`${kpi?.domainMetrics?.operations.onTimeInPeriod ?? 0} / ${kpi?.domainMetrics?.operations.scheduledCompletedInPeriod ?? 0} ${t("completed on time")}`} />
            <KpiCard icon={CheckCircle2} label="Maintenance completed" value={kpi?.domainMetrics?.operations.completedInPeriod ?? null}
              loading={isLoading} sub={`${t("Previous equal period")}: ${kpi?.domainMetrics?.operations.completedPreviousPeriod ?? 0}`} />
            <KpiCard icon={AlertCircle} label="Overdue maintenance" value={kpi?.domainMetrics?.operations.overdueMaintenance ?? null}
              valueClass={kpi?.domainMetrics?.operations.overdueMaintenance ? "text-red-600" : "text-green-600"}
              loading={isLoading} sub={`${kpi?.domainMetrics?.operations.dueMaintenance ?? 0} ${t("scheduled within 30 days")}`} />
          </div>
        </section>}

        {projectsEnabled && showDomain("projects") && <section role="region" aria-label={t("Project Management KPIs")} data-domain="projects" className="kpi-region rounded-xl border overflow-hidden">
          <SectionHeader icon={PackageCheck} title="Project Management KPIs" color="bg-violet-50 text-violet-900 border-b" href="/projects" />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4">
            <KpiCard icon={Activity} label="Active projects" value={kpi?.domainMetrics?.projects.active ?? null}
              loading={isLoading} sub={`${kpi?.domainMetrics?.projects.total ?? 0} ${t("total projects")}`} />
            <KpiCard icon={CheckCircle2} label="Task completion rate"
              value={kpi?.domainMetrics?.projects.taskCompletionRate == null ? null : `${kpi.domainMetrics.projects.taskCompletionRate}%`}
              valueClass={statusColor(kpi?.domainMetrics?.projects.taskCompletionRate ?? null, targetFor("projectTaskCompletion"))}
              loading={isLoading} targetKey="projectTaskCompletion" target={targetFor("projectTaskCompletion")}
              sub={`${kpi?.domainMetrics?.projects.completedTasks ?? 0} / ${kpi?.domainMetrics?.projects.tasks ?? 0} ${t("tasks done")}`} />
            <KpiCard icon={AlertTriangle} label="Delayed projects" value={kpi?.domainMetrics?.projects.delayed ?? null}
              valueClass={kpi?.domainMetrics?.projects.delayed ? "text-amber-600" : "text-green-600"} loading={isLoading} />
            <KpiCard icon={Clock} label="Overdue project tasks" value={kpi?.domainMetrics?.projects.overdueTasks ?? null}
              valueClass={kpi?.domainMetrics?.projects.overdueTasks ? "text-red-600" : "text-green-600"} loading={isLoading} />
            <KpiCard icon={Target} label="Project budget utilization"
              value={kpi?.domainMetrics?.projects.budgetUtilizationRate == null ? null : `${kpi.domainMetrics.projects.budgetUtilizationRate}%`}
              valueClass={statusColor(kpi?.domainMetrics?.projects.budgetUtilizationRate ?? null, targetFor("projectBudgetUtilization"), false)}
              loading={isLoading} targetKey="projectBudgetUtilization" target={targetFor("projectBudgetUtilization")}
              sub={`${numberFormat.format(kpi?.domainMetrics?.projects.spend ?? 0)} / ${numberFormat.format(kpi?.domainMetrics?.projects.budget ?? 0)}`} />
          </div>
        </section>}

        {riskEnabled && showDomain("risk") && <section role="region" aria-label={t("Risk Management & Compliance KPIs")} data-domain="risk" className="kpi-region rounded-xl border overflow-hidden">
          <SectionHeader icon={ShieldCheck} title="Risk Management & Compliance KPIs" color="bg-rose-50 text-rose-900 border-b" href="/risks" />
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4">
            <KpiCard icon={Activity} label="Open risks" value={kpi?.domainMetrics?.risk.open ?? null}
              loading={isLoading} sub={`${kpi?.domainMetrics?.risk.total ?? 0} ${t("total risk records")}`} />
            <KpiCard icon={AlertTriangle} label="High exposure risks" value={kpi?.domainMetrics?.risk.highExposure ?? null}
              valueClass={kpi?.domainMetrics?.risk.highExposure ? "text-red-600" : "text-green-600"} loading={isLoading} />
            <KpiCard icon={Clock} label="Overdue risk reviews" value={kpi?.domainMetrics?.risk.overdueReviews ?? null}
              valueClass={kpi?.domainMetrics?.risk.overdueReviews ? "text-amber-600" : "text-green-600"} loading={isLoading} />
            <KpiCard icon={ShieldCheck} label="Mitigation completion"
              value={kpi?.domainMetrics?.risk.mitigationCompletionRate == null ? null : `${kpi.domainMetrics.risk.mitigationCompletionRate}%`}
              valueClass={statusColor(kpi?.domainMetrics?.risk.mitigationCompletionRate ?? null, targetFor("riskMitigationCompletion"))}
              loading={isLoading} targetKey="riskMitigationCompletion" target={targetFor("riskMitigationCompletion")}
              sub={`${kpi?.domainMetrics?.risk.completedMitigations ?? 0} / ${kpi?.domainMetrics?.risk.mitigationActions ?? 0} ${t("actions completed")}`} />
            <KpiCard icon={Calendar} label="Risk reviews in period" value={kpi?.domainMetrics?.risk.reviewsInPeriod ?? null}
              loading={isLoading} sub={`${t("Previous equal period")}: ${kpi?.domainMetrics?.risk.reviewsPreviousPeriod ?? 0}`} />
          </div>
        </section>}

        {/* ── Changes section ─────────────────────────────────────────────── */}
        {itsmEnabled && showDomain("itsm") && (
          <div role="region" aria-label={t("Change KPIs")} data-domain="itsm" className="kpi-region rounded-xl border overflow-hidden">
            <SectionHeader icon={GitMerge} title="Change KPIs" color="bg-purple-50 text-purple-800 border-b" href="/changes" />
            <div className="p-4 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <KpiCard
                icon={BarChart3}
                label="Total Changes"
                value={kpi?.changes.total ?? null}
                accent="bg-purple-50 text-purple-600"
                loading={isLoading}
                 sub={<span>{t("Created this calendar month")}: {kpi?.changes.thisMonth ?? 0}</span>}
              />
              <KpiCard
                icon={CheckCircle2}
                label="Success Rate"
                value={kpi?.changes.successRate !== null && kpi?.changes.successRate !== undefined ? `${kpi.changes.successRate}%` : null}
                accent="bg-green-50 text-green-600"
                valueClass={statusColor(kpi?.changes.successRate ?? null, changeSuccessTarget)}
                loading={isLoading}
                targetKey="changeSuccessRate"
                target={changeSuccessTarget}
                sub={
                  kpi ? (
                    <div>
                      <ProgressBar
                        value={kpi.changes.successRate ?? 0}
                        max={100}
                        color={(kpi.changes.successRate ?? 0) >= changeSuccessTarget.good ? "bg-green-500" : (kpi.changes.successRate ?? 0) >= changeSuccessTarget.warn ? "bg-amber-400" : "bg-red-500"}
                      />
                        <p className="mt-1">{t("Completed")} {kpi.changes.byStatus.completed ?? 0} / {(kpi.changes.byStatus.completed ?? 0) + (kpi.changes.byStatus.failed ?? 0)} · {t("All time")}</p>
                    </div>
                  ) : undefined
                }
              />
              <KpiCard
                icon={AlertCircle}
                label="Emergency Changes"
                value={kpi?.changes.emergencyPct !== null && kpi?.changes.emergencyPct !== undefined ? `${kpi.changes.emergencyPct}%` : null}
                accent="bg-red-50 text-red-600"
                valueClass={statusColor(kpi?.changes.emergencyPct ?? null, targetFor("emergencyChangeShare"), false)}
                loading={isLoading}
                targetKey="emergencyChangeShare"
                target={targetFor("emergencyChangeShare")}
                sub="Of total changes"
              />
              <KpiCard
                icon={Clock}
                label="Pending CAB votes"
                value={kpi?.changes.pendingApprovals ?? null}
                accent="bg-amber-50 text-amber-600"
                valueClass={kpi?.changes.pendingApprovals ? "text-amber-500" : "text-green-600"}
                loading={isLoading}
                sub="Active votes on non-terminal changes"
              />
              <KpiCard
                icon={AlertTriangle}
                label="Failed Changes"
                value={kpi?.changes.failed ?? null}
                accent="bg-rose-50 text-rose-600"
                valueClass={kpi?.changes.failed ? "text-red-500" : "text-green-600"}
                loading={isLoading}
              />
              <div className="rounded-xl border bg-card p-4 flex flex-col gap-2">
                 <p className="text-xs font-medium text-muted-foreground">{t("By Status")}</p>
                {isLoading ? <Skeleton className="h-20 w-full" /> : (
                  <div className="space-y-1.5 mt-1">
                    {[
                       { label: "Draft", key: "draft", color: "bg-gray-400" },
                       { label: "Submitted", key: "submitted", color: "bg-blue-400" },
                       { label: "Rejected", key: "rejected", color: "bg-rose-400" },
                      { label: "Requested", key: "requested", color: "bg-blue-400" },
                      { label: "Approved", key: "approved", color: "bg-teal-500" },
                      { label: "In Progress", key: "in_progress", color: "bg-purple-500" },
                      { label: "Completed", key: "completed", color: "bg-green-500" },
                       { label: "Failed", key: "failed", color: "bg-rose-500" },
                       { label: "Cancelled", key: "cancelled", color: "bg-gray-400" },
                    ].map(({ label, key, color }) => {
                      const count = kpi?.changes.byStatus[key as keyof typeof kpi.changes.byStatus] ?? 0;
                      const total = kpi?.changes.total || 1;
                       if (hideZeroRows && count === 0) return null;
                      return (
                        <div key={key}>
                          <div className="flex justify-between text-xs">
                             <span className="text-muted-foreground">{t(label)}</span>
                            <span className="font-semibold">{count}</span>
                          </div>
                          <ProgressBar value={count} max={total} color={color} />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

      </main>
    </div>
  );
}
