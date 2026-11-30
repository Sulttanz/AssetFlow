import { Link } from "wouter";
import { useLanguage } from "@/hooks/use-language";
import type { ServiceRequestMetrics } from "@shared/dashboard-metrics";

export function ServiceRequestMetricsPanel({ metrics, hideZeroRows, href, loading = false }: {
  metrics?: ServiceRequestMetrics | null;
  hideZeroRows: boolean;
  href?: string;
  loading?: boolean;
}) {
  const { t } = useLanguage();
  const value = (count: number | undefined) => loading ? "—" : (count ?? 0).toLocaleString();
  const rows: [string, string][] = [
    ["submitted", "Submitted"], ["pendingApproval", "Pending approval"], ["approved", "Approved"],
    ["inProcurement", "In progress / procurement"], ["readyForDelivery", "Ready for delivery"],
    ["completed", "Completed"], ["rejected", "Rejected"], ["cancelled", "Cancelled"], ["other", "Other"],
  ];
  const visibleRows = rows.filter(([key]) => !hideZeroRows || (metrics?.byStatus?.[key] ?? 0) > 0);
  const cards = [
    ["Open service requests", value(metrics?.open), "Current backlog · all creation dates"],
    ["Pending / approved", value(metrics?.pending), "Awaiting fulfillment or approval"],
    ["In progress", value(metrics?.inProgress), "Procurement and delivery in progress"],
    ["Overdue requests", value(metrics?.overdue), "Open requests past fulfillment due time"],
    ["Completed in period", value(metrics?.completedInPeriod), "By completion date · selected timeframe"],
    ["Fulfillment SLA", loading || metrics?.slaCompliance == null ? "—" : `${metrics.slaCompliance}%`, "Completed on time / completed with SLA"],
  ];
  return <section aria-label={t("Service Request KPIs")} className="min-w-0 rounded-xl border border-border bg-card p-3 text-start shadow-sm md:p-4">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold text-foreground">{t("Service Request KPIs")}</h2>
      {href && <Link href={href} className="text-xs text-primary underline underline-offset-2">{t("Request Tracker")}</Link>}
    </div>
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-6">
      {cards.map(([label, count, caption]) => <div key={label} className="min-w-0 rounded-lg border border-border bg-background p-2.5">
        <p className="text-xs font-medium text-muted-foreground">{t(label)}</p>
        <p className="mt-1 font-mono text-2xl font-semibold text-foreground">{count}</p>
        <p className="mt-1 text-[11px] text-muted-foreground">{t(caption)}</p>
      </div>)}
    </div>
    <p className="mt-2 text-xs text-muted-foreground">
      {t("SLA sample")}: {value(metrics?.slaWithin)} / {value(metrics?.slaEligible)}
      {" · "}{t("Completed, all time")}: {value(metrics?.completedTotal)}
    </p>
    <p className="mb-1 mt-3 text-xs font-semibold text-muted-foreground">{t("Current status breakdown · all requests")}</p>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
      {visibleRows.map(([key, label]) => <div key={key} className="flex min-w-0 justify-between gap-2 text-xs" data-testid={`service-request-status-${key}`}>
        <dt className="text-muted-foreground">{t(label)}</dt><dd className="font-mono text-foreground">{value(metrics?.byStatus?.[key])}</dd>
      </div>)}
    </dl>
    {!loading && visibleRows.length === 0 && <p className="text-xs text-muted-foreground">{t("No non-zero status rows to show.")}</p>}
  </section>;
}
