import { useQuery } from "@tanstack/react-query";
import type { ServerDistribution } from "@shared/server-distribution";
import { useLanguage } from "@/hooks/use-language";

export function ServerDistributionReport() {
  const { t } = useLanguage();
  const { data, isLoading, isError } = useQuery<ServerDistribution>({ queryKey: ["/api/servers/distribution"] });
  const label = (value: string) => t(value === "unspecified" ? "Unspecified" : value.charAt(0).toUpperCase() + value.slice(1));
  return <details className="rounded-xl border bg-card p-4" data-testid="server-distribution-report">
    <summary className="cursor-pointer font-semibold">{t("Infrastructure distribution by purpose")}</summary>
    <p className="my-3 text-sm text-muted-foreground">{t("All registered servers, independent of list filters. Each server is counted once.")}</p>
    {isError ? <p role="alert">{t("Unable to load infrastructure distribution.")}</p>
      : isLoading || !data ? <p role="status">{t("Loading…")}</p> : <>
        <p className="mb-3 text-sm">{t("Total servers")}: <strong>{data.total}</strong></p>
        {data.total === 0 && <p className="mb-3 text-sm text-muted-foreground">{t("No registered servers. Active purpose categories are shown with zero counts.")}</p>}
        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm" aria-label={t("Infrastructure distribution by purpose")}>
            <thead><tr className="border-b">
              <th className="p-2 text-start" scope="col">{t("Server Purpose")}</th>
              <th className="p-2 text-end" scope="col">{t("Total")}</th>
              {data.environments.map(value => <th key={`env-${value}`} className="p-2 text-end" scope="col">{t("Environment")} · {label(value)}</th>)}
              {data.statuses.map(value => <th key={`status-${value}`} className="p-2 text-end" scope="col">{t("Status")} · {label(value)}</th>)}
            </tr></thead>
            <tbody>{data.purposes.map(purpose => <tr key={purpose.value} className="border-b last:border-0">
              <th className="p-2 text-start font-medium" scope="row">{t(purpose.label)}</th>
              <td className="p-2 text-end tabular-nums">{purpose.total}</td>
              {data.environments.map(value => <td key={`env-${value}`} className="p-2 text-end tabular-nums">{purpose.environments[value] ?? 0}</td>)}
              {data.statuses.map(value => <td key={`status-${value}`} className="p-2 text-end tabular-nums">{purpose.statuses[value] ?? 0}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </>}
  </details>;
}
