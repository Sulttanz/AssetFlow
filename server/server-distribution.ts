import { eq, sql } from "drizzle-orm";
import { dropdownOptions, servers } from "@shared/schema";
import type { ServerDistribution } from "@shared/server-distribution";
import { db } from "./db";

type Group = { purpose: string | null; environment: string | null; status: string | null; count: number };
type PurposeOption = { value: string; label: string; isActive: boolean | null };
const key = (value: string | null) => value?.trim().toLowerCase() ?? "";
const purposeKey = (value: string | null) => key(value) === "unspecified" ? "" : key(value);

export function buildServerDistribution(groups: Group[], options: PurposeOption[]): ServerDistribution {
  const environments = new Set(["production", "staging", "development"]);
  const statuses = new Set(["online", "maintenance", "offline", "degraded"]);
  const purposes = new Map<string, ServerDistribution["purposes"][number]>();
  const labels = new Map(options.map(option => [purposeKey(option.value), option.label]));
  const ensurePurpose = (value: string | null) => {
    const normalized = purposeKey(value);
    if (!purposes.has(normalized)) purposes.set(normalized, {
      value: normalized, label: normalized ? labels.get(normalized) ?? value!.trim() : "Unspecified",
      total: 0, environments: {}, statuses: {},
    });
    return purposes.get(normalized)!;
  };
  // Keep empty active categories visible without inventing built-in purposes.
  ensurePurpose("");
  options.filter(option => option.isActive).forEach(option => ensurePurpose(option.value));
  for (const group of groups) {
    const purpose = ensurePurpose(group.purpose);
    const environment = key(group.environment) || "unspecified";
    const status = key(group.status) || "unspecified";
    const count = Number(group.count);
    environments.add(environment);
    statuses.add(status);
    purpose.total += count;
    purpose.environments[environment] = (purpose.environments[environment] ?? 0) + count;
    purpose.statuses[status] = (purpose.statuses[status] ?? 0) + count;
  }
  const rows = Array.from(purposes.values()).sort((a, b) => a.label.localeCompare(b.label));
  return { total: rows.reduce((sum, row) => sum + row.total, 0), environments: Array.from(environments), statuses: Array.from(statuses), purposes: rows };
}

export async function getServerDistribution(): Promise<ServerDistribution> {
  // Aggregate the server table alone: application/port relationships must not
  // multiply a server's contribution to these counts.
  const [groups, options] = await Promise.all([
    db.select({
      purpose: servers.purpose, environment: servers.environment, status: servers.status,
      count: sql<number>`count(distinct ${servers.id})::int`,
    }).from(servers).groupBy(servers.purpose, servers.environment, servers.status),
    db.select({ value: dropdownOptions.value, label: dropdownOptions.label, isActive: dropdownOptions.isActive })
      .from(dropdownOptions).where(eq(dropdownOptions.category, "server_purpose")),
  ]);
  return buildServerDistribution(groups, options);
}
