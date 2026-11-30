import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import Header from "@/components/layout/header";
import { useModules } from "@/hooks/use-modules";
import {
  Ticket, Server, AlertTriangle, GitMerge,
  Clock, CheckCircle2, TrendingUp, TrendingDown,
  Minus, ShieldCheck, RefreshCw, Zap, Calendar,
  AlertCircle, PackageCheck, Wrench, BarChart3,
  Activity, Target, ArrowUp, ArrowDown,
} from "lucide-react";
import { format } from "date-fns";
import { Link } from "wouter";
import { useState } from "react";
import { useLanguage } from "@/hooks/use-language";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { ServiceRequestMetricsPanel } from "@/components/dashboard/service-request-metrics";
import type { ServiceRequestMetrics } from "@shared/dashboard-metrics";

interface KpiData {
  presence: { activeUsersNow: number; available?: boolean };
  serviceRequests: ServiceRequestMetrics;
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
  generatedAt: string;
}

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
}: {
  icon: React.ElementType;
  label: string;
  value: string | number | null;
  sub?: React.ReactNode;
  valueClass?: string;
  accent?: string;
  loading?: boolean;
}) {
  const { t } = useLanguage();
  return (
    <div className="rounded-xl border bg-card p-4 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-muted-foreground">{t(label)}</p>
        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${accent}`}>
          <Icon className="w-4 h-4" />
        </div>
      </div>
      {loading ? (
        <Skeleton className="h-8 w-20" />
      ) : (
        <p className={`text-2xl font-bold leading-none ${valueClass || "text-foreground"}`}>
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
  return (
    <div className={`flex items-center justify-between px-4 py-3 rounded-t-xl ${color}`}>
      <div className="flex items-center gap-2">
        <Icon className="w-4 h-4" />
        <span className="font-semibold text-sm">{t(title)}</span>
      </div>
      <Link href={href} className="text-xs underline underline-offset-2 opacity-75 hover:opacity-100">
        {t("View")} <span aria-hidden="true" className="inline-block rtl:rotate-180">→</span>
      </Link>
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────
export default function KpiDashboard() {
  const { t } = useLanguage();
  const { isModuleEnabled } = useModules();
  const itsmEnabled = isModuleEnabled("itsm");
  const assetEnabled = isModuleEnabled("asset_management");
  const [timeframe, setTimeframe] = useState<7 | 30 | 90>(30);
  const [hideZeroRows, setHideZeroRows] = useState(false);

  const { data: kpi, isLoading, isError, dataUpdatedAt, refetch, isFetching } = useQuery<KpiData>({
    queryKey: ["/api/kpis", { days: timeframe }],
    queryFn: () => apiRequest("GET", `/api/kpis?days=${timeframe}`).then(response => response.json()),
    refetchInterval: 60000,
    enabled: itsmEnabled,
  });

  const periodTrend = kpi ? trend(kpi.incidents.createdInPeriod, kpi.incidents.createdPreviousPeriod) : null;

  return (
    <div className="flex-1 overflow-y-auto bg-background">
      <Header
        title={t("KPI Dashboard")}
        description={t("Operational performance at a glance")}
        showAddButton={false}
      >
        <div className="flex min-w-0 flex-col gap-2 text-start">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">{t("Timeframe")}</span>
          {([7, 30, 90] as const).map(days => <Button key={days} type="button" size="sm"
            variant={days === timeframe ? "default" : "outline"} aria-pressed={days === timeframe}
            onClick={() => setTimeframe(days)}>{days}d</Button>)}
          <label className="flex min-h-11 items-center gap-2 text-xs">
            <input type="checkbox" checked={hideZeroRows} onChange={event => setHideZeroRows(event.target.checked)} />
            {t("Hide zero rows")}
          </label>
        <button
          onClick={() => refetch()}
          disabled={isFetching}
          className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`} />
          {dataUpdatedAt ? `${t("Updated")} ${format(new Date(dataUpdatedAt), "h:mm a")}` : t("Refresh")}
        </button>
        </div>
        <p className="text-xs text-muted-foreground">{t("Timeframe applies to incident resolutions and request completions; live totals and open queues are current.")}</p>
        <p className="text-xs text-muted-foreground">{t("Hide zero rows affects breakdowns only, not totals or percentages.")}</p>
        </div>
      </Header>

      <main className="p-3 space-y-4 sm:p-6 sm:space-y-6 text-start">
        {isError && <p role="status" className="rounded-lg border border-amber-500/30 p-3 text-sm">{t(kpi
          ? "Showing the last loaded snapshot. Refresh failed; retrying automatically."
          : "We could not retrieve the current operational snapshot. Try again in a moment.")}</p>}

        {/* ── Headline row ───────────────────────────────────────────────── */}
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
          <KpiCard
            icon={Ticket}
             label="Open incidents"
             value={kpi?.incidents.open ?? null}
            accent="bg-blue-50 text-blue-600"
            loading={isLoading}
             sub="Current backlog · all creation dates"
          />
           <KpiCard icon={Activity} label="Users active now" value={kpi?.presence?.activeUsersNow ?? null}
             loading={isLoading} sub={kpi?.presence?.available === false ? "Session count temporarily unavailable."
               : "Unique signed-in users with an unexpired session; separate from Active employees."} />
           {assetEnabled && <KpiCard
            icon={Server}
            label="Asset Utilization"
            value={kpi ? `${kpi.assets.utilization}%` : null}
            accent="bg-green-50 text-green-600"
            loading={isLoading}
            valueClass={statusColor(kpi?.assets.utilization ?? null, { good: 60, warn: 40 })}
             sub={kpi ? `${kpi.assets.byStatus.assigned} / ${kpi.assets.utilizationDenominator} · ${t("In-service assets assigned")}` : undefined}
           />}
          {itsmEnabled && (
            <KpiCard
              icon={AlertTriangle}
              label="Unresolved problems"
              value={kpi?.problems.unresolved ?? null}
              accent="bg-orange-50 text-orange-600"
              loading={isLoading}
              valueClass={kpi?.problems.unresolved ? (kpi.problems.unresolved > 3 ? "text-red-500" : "text-amber-500") : "text-green-600"}
               sub="Current total · all dates"
            />
          )}
          {itsmEnabled && (
            <KpiCard
              icon={GitMerge}
              label="Change Success Rate"
              value={kpi?.changes.successRate !== null && kpi?.changes.successRate !== undefined ? `${kpi.changes.successRate}%` : null}
              accent="bg-purple-50 text-purple-600"
              loading={isLoading}
              valueClass={statusColor(kpi?.changes.successRate ?? null, { good: 90, warn: 75 })}
               sub="Completed / completed plus failed · all time"
            />
          )}
           {!itsmEnabled && assetEnabled && (
            <KpiCard
              icon={Wrench}
              label="In Maintenance"
              value={kpi?.assets.inMaintenance ?? null}
              accent="bg-amber-50 text-amber-600"
              loading={isLoading}
              sub="Assets currently in maintenance"
            />
          )}
           {!itsmEnabled && assetEnabled && (
            <KpiCard
              icon={AlertCircle}
              label="Warranty Expiring (90d)"
              value={kpi?.assets.expiringWarranty90 ?? null}
              accent="bg-red-50 text-red-600"
              loading={isLoading}
              valueClass={kpi?.assets.expiringWarranty90 ? "text-red-500" : "text-green-600"}
              sub={kpi?.assets.expiringWarranty30 ? `${kpi.assets.expiringWarranty30} expiring in 30 days` : "None in 30 days"}
            />
          )}
        </div>

        {/* ── Tickets section ────────────────────────────────────────────── */}
        {itsmEnabled && (
          <div className="rounded-xl border overflow-hidden">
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
                 valueClass={statusColor(kpi?.incidents.slaCompliance ?? null, { good: 90, warn: 75 })}
                loading={isLoading}
                 sub={<span>{t("Resolved within SLA target")}: {kpi?.incidents.slaMet ?? 0} / {kpi?.incidents.slaEligible ?? 0}</span>}
              />
              <div className="rounded-xl border bg-card p-4 flex flex-col gap-2">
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
        {itsmEnabled && <p className="text-xs text-muted-foreground">
          {t("Incidents created in period")}: {kpi?.incidents.createdInPeriod ?? "—"}
          {" · "}{t("Previous equal period")}: {kpi?.incidents.createdPreviousPeriod ?? "—"}
          {" · "}{periodTrend == null ? "—" : `${periodTrend > 0 ? "+" : ""}${periodTrend}%`}
        </p>}
        {itsmEnabled && <ServiceRequestMetricsPanel metrics={kpi?.serviceRequests} hideZeroRows={hideZeroRows}
          href="/service-requests/tracker" loading={isLoading || !kpi} />}

        {/* ── Assets section ─────────────────────────────────────────────── */}
         {assetEnabled && <div className="rounded-xl border overflow-hidden">
          <SectionHeader icon={Server} title="Asset KPIs" color="bg-green-50 text-green-800 border-b" href="/assets" />
          <div className="p-4 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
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
              valueClass={statusColor(kpi?.assets.utilization ?? null, { good: 60, warn: 40 })}
              loading={isLoading}
              sub={
                <div>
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
        {itsmEnabled && (
          <div className="rounded-xl border overflow-hidden">
            <SectionHeader icon={AlertTriangle} title="Problem KPIs" color="bg-orange-50 text-orange-800 border-b" href="/problems" />
            <div className="p-4 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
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
                valueClass={statusColor(kpi?.problems.avgAgeOpenDays ?? null, { good: 7, warn: 14 }, false)}
                loading={isLoading}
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

        {/* ── Changes section ─────────────────────────────────────────────── */}
        {itsmEnabled && (
          <div className="rounded-xl border overflow-hidden">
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
                valueClass={statusColor(kpi?.changes.successRate ?? null, { good: 90, warn: 75 })}
                loading={isLoading}
                sub={
                  kpi ? (
                    <div>
                      <ProgressBar
                        value={kpi.changes.successRate ?? 0}
                        max={100}
                        color={(kpi.changes.successRate ?? 0) >= 90 ? "bg-green-500" : (kpi.changes.successRate ?? 0) >= 75 ? "bg-amber-400" : "bg-red-500"}
                      />
                       <p className="mt-1">{t("Completed / completed plus failed · all time")}</p>
                    </div>
                  ) : undefined
                }
              />
              <KpiCard
                icon={AlertCircle}
                label="Emergency Changes"
                value={kpi?.changes.emergencyPct !== null && kpi?.changes.emergencyPct !== undefined ? `${kpi.changes.emergencyPct}%` : null}
                accent="bg-red-50 text-red-600"
                valueClass={statusColor(kpi?.changes.emergencyPct ?? null, { good: 5, warn: 15 }, false)}
                loading={isLoading}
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
