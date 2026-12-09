export type ServerBackupPolicy = {
  environment?: string | null;
  criticalityRating?: string | null;
  backupRequired?: boolean | null;
  backupMethod?: string | null;
  backupRequiredReason?: string | null;
};

const criticalRatings = new Set(["critical", "p1"]);

export function requiresServerBackupPolicy(environment?: string | null, criticalityRating?: string | null): boolean {
  return environment?.trim().toLowerCase() === "production" ||
    criticalRatings.has(criticalityRating?.trim().toLowerCase() ?? "");
}

function backupPolicyChanged(previous: ServerBackupPolicy, next: ServerBackupPolicy): boolean {
  const normalized = (value?: string | null) => value?.trim().toLowerCase() || null;
  return normalized(previous.environment) !== normalized(next.environment) ||
    normalized(previous.criticalityRating) !== normalized(next.criticalityRating) ||
    previous.backupRequired !== next.backupRequired ||
    normalized(previous.backupMethod) !== normalized(next.backupMethod) ||
    normalized(previous.backupRequiredReason) !== normalized(next.backupRequiredReason);
}

export function getServerBackupPolicyIssue(
  record: ServerBackupPolicy,
  previous?: ServerBackupPolicy,
): string | null {
  if (previous && !backupPolicyChanged(previous, record)) return null;

  if (record.backupRequired === false && !record.backupRequiredReason?.trim()) {
    return "Enter a reason when backups are not required";
  }
  if (!requiresServerBackupPolicy(record.environment, record.criticalityRating)) return null;
  if (record.backupRequired == null) {
    return "Record whether backups are required for production or critical servers";
  }
  if (record.backupRequired && !record.backupMethod?.trim()) {
    return "Select a backup method for production or critical servers";
  }
  return null;
}

export function formatLinkedPhysicalHostSpecs(
  ciType: string | null | undefined,
  asset: { processor?: string | null; ram?: string | null } | null | undefined,
): string | null {
  if (ciType?.trim().toLowerCase() !== "physical_host" || !asset) return null;
  const parts = [
    asset.processor?.trim() ? `CPU: ${asset.processor.trim()}` : "",
    asset.ram?.trim() ? `RAM: ${asset.ram.trim()}` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}
