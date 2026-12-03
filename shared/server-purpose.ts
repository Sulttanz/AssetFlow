/** Stable CMDB server-role keys persisted on server records. */
export const STANDARD_SERVER_PURPOSES = [
  { value: "database", label: "Database" },
  { value: "application", label: "Application" },
  { value: "file", label: "File" },
  { value: "proxy", label: "Proxy" },
  { value: "monitoring", label: "Monitoring" },
  { value: "backup", label: "Backup" },
  { value: "other", label: "Other" },
  { value: "soc", label: "SOC" },
] as const;

export type StandardServerPurpose = typeof STANDARD_SERVER_PURPOSES[number]["value"];

export function normalizeServerPurpose(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

export function canonicalServerPurpose(value: string): string {
  const normalized = normalizeServerPurpose(value);
  return STANDARD_SERVER_PURPOSES.find(option => option.value === normalized)?.value ?? value.trim();
}
