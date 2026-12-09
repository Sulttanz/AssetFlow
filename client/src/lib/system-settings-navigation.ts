export const SYSTEM_SETTINGS_SECTIONS = [
  {
    key: "general",
    title: "General & Organization",
    href: "/system-settings/general",
    description: "Asset ID rules and organization-wide date formatting.",
  },
  {
    key: "security",
    title: "Security & Access Governance",
    href: "/system-settings/security",
    description: "Access request approval, self-approval, and self-fulfillment policies.",
  },
  {
    key: "risk-reminders",
    title: "Project Risk Reminders",
    href: "/system-settings/project-risk-reminders",
    description: "Choose when upcoming project risk reviews appear in reminders.",
  },
  {
    key: "kpi-targets",
    title: "KPI Targets",
    href: "/system-settings/kpi-targets",
    description: "Set organization-specific performance thresholds.",
  },
  {
    key: "outbound-email",
    title: "Outbound Email & Alerts",
    href: "/system-settings/outbound-email-alerts",
    description: "Configure SMTP, test delivery, alert categories, and offboarding recipients.",
  },
  {
    key: "storage",
    title: "Storage & Backup Evidence",
    href: "/system-settings/storage-backup-evidence",
    description: "Manage storage mode, local paths, path tests, and current status.",
  },
  {
    key: "updates",
    title: "System Updates & Maintenance",
    href: "/system-settings/updates-maintenance",
    description: "Review version details, release history, and update actions.",
  },
  {
    key: "data-operations",
    title: "Data Operations",
    href: "/system-settings/data-operations",
    description: "Review reset warnings and manage guarded data-clearing operations.",
  },
] as const;

export type SystemSettingsSectionKey = typeof SYSTEM_SETTINGS_SECTIONS[number]["key"];

export function getSystemSettingsSection(pathname: string) {
  return SYSTEM_SETTINGS_SECTIONS.find(section => section.href === pathname) ?? null;
}
