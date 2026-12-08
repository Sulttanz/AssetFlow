const STORAGE_PREFIX = "assetflow-alert-dismissals:v1:";
const DISMISSAL_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_DISMISSED_ALERTS = 500;

export interface AlertDismissalIdentity {
  type: string;
  title?: string;
  message?: string;
  link?: string;
  notificationId?: string;
  riskId?: string;
  assetId?: number;
  scheduleId?: number;
  budgetId?: number;
  ticketId?: string;
  changeId?: string;
  incidentId?: string;
  contractId?: number;
  projectId?: string;
}

export type DismissedAlertMap = Record<string, number>;

function storageKey(userId: string) {
  return `${STORAGE_PREFIX}${encodeURIComponent(userId)}`;
}

export function getAlertDismissalKey(alert: AlertDismissalIdentity): string {
  if (alert.notificationId) {
    return JSON.stringify([alert.type, "notification", alert.notificationId]);
  }

  const targetId =
    alert.riskId ??
    alert.assetId ??
    alert.scheduleId ??
    alert.budgetId ??
    alert.ticketId ??
    alert.changeId ??
    alert.incidentId ??
    alert.contractId ??
    alert.projectId;

  if (targetId !== undefined) {
    const alertCategory = alert.title?.split(":", 1)[0] ?? alert.title ?? "";
    return JSON.stringify([alert.type, "target", String(targetId), alertCategory]);
  }

  return JSON.stringify([alert.type, alert.title ?? "", alert.link ?? ""]);
}

export function readDismissedAlerts(userId: string, now = Date.now()): DismissedAlertMap {
  try {
    const stored = window.localStorage.getItem(storageKey(userId));
    if (!stored) return {};

    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};

    const validEntries = Object.entries(parsed as Record<string, unknown>)
      .filter((entry): entry is [string, number] => {
        const timestamp = entry[1];
        return typeof timestamp === "number" &&
          Number.isFinite(timestamp) &&
          timestamp >= now - DISMISSAL_RETENTION_MS &&
          timestamp <= now + 60_000;
      })
      .sort((left, right) => right[1] - left[1])
      .slice(0, MAX_DISMISSED_ALERTS);

    return Object.fromEntries(validEntries);
  } catch {
    return {};
  }
}

export function saveDismissedAlerts(userId: string, dismissed: DismissedAlertMap): void {
  try {
    const entries = Object.entries(dismissed)
      .filter((entry): entry is [string, number] =>
        typeof entry[1] === "number" && Number.isFinite(entry[1]),
      )
      .sort((left, right) => right[1] - left[1])
      .slice(0, MAX_DISMISSED_ALERTS);
    window.localStorage.setItem(storageKey(userId), JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Dismissal still applies in memory if browser storage is unavailable.
  }
}

export function addDismissedAlerts(
  current: DismissedAlertMap,
  alertKeys: string[],
  dismissedAt = Date.now(),
): DismissedAlertMap {
  const next = { ...current };
  for (const key of alertKeys) next[key] = dismissedAt;

  return Object.fromEntries(
    Object.entries(next)
      .sort((left, right) => right[1] - left[1])
      .slice(0, MAX_DISMISSED_ALERTS),
  );
}
