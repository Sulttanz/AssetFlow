import { z } from "zod";

export const KPI_TARGETS_SETTING_KEY = "kpi_target_thresholds";

export const KPI_TARGET_DEFINITIONS = [
  { key: "incidentSlaCompliance", label: "Incident SLA compliance", direction: "higher", unit: "percent", good: 90, warn: 75 },
  { key: "assetUtilization", label: "Asset utilization", direction: "higher", unit: "percent", good: 60, warn: 40 },
  { key: "averageProblemAge", label: "Average unresolved problem age", direction: "lower", unit: "days", good: 7, warn: 14 },
  { key: "offboardingCompletion", label: "Employee offboarding completion", direction: "higher", unit: "percent", good: 100, warn: 90 },
  { key: "serverAvailability", label: "Server availability", direction: "higher", unit: "percent", good: 99.5, warn: 97 },
  { key: "vendorCertificationCurrency", label: "Vendor certification currency", direction: "higher", unit: "percent", good: 95, warn: 85 },
  { key: "budgetUtilization", label: "Current budget utilization", direction: "lower", unit: "percent", good: 90, warn: 100 },
  { key: "maintenanceOnTimeRate", label: "Scheduled maintenance on-time rate", direction: "higher", unit: "percent", good: 90, warn: 80 },
  { key: "projectTaskCompletion", label: "Project task completion", direction: "higher", unit: "percent", good: 80, warn: 65 },
  { key: "projectBudgetUtilization", label: "Project budget utilization", direction: "lower", unit: "percent", good: 90, warn: 100 },
  { key: "riskMitigationCompletion", label: "Risk mitigation completion", direction: "higher", unit: "percent", good: 90, warn: 75 },
  { key: "changeSuccessRate", label: "Change success rate", direction: "higher", unit: "percent", good: 90, warn: 75 },
  { key: "emergencyChangeShare", label: "Emergency change share", direction: "lower", unit: "percent", good: 5, warn: 15 },
] as const;

export type KpiTargetKey = typeof KPI_TARGET_DEFINITIONS[number]["key"];
export type KpiTargetThreshold = { good: number; warn: number };
export type KpiTargetOverrides = Partial<Record<KpiTargetKey, KpiTargetThreshold>>;
export type EffectiveKpiTarget = KpiTargetThreshold & { configured: boolean };
export type EffectiveKpiTargets = Record<KpiTargetKey, EffectiveKpiTarget>;

const targetThresholdSchema = z.object({
  good: z.number().finite(),
  warn: z.number().finite(),
}).strict();

export const kpiTargetOverridesSchema = z.record(z.string(), targetThresholdSchema).superRefine((overrides, context) => {
  for (const [key, thresholds] of Object.entries(overrides)) {
    const definition = KPI_TARGET_DEFINITIONS.find(target => target.key === key);
    if (!definition) {
      context.addIssue({
        code: "custom",
        path: [key],
        message: "Unsupported KPI target",
      });
      continue;
    }

    const maximum = definition.unit === "percent" ? 100 : 3650;
    for (const field of ["good", "warn"] as const) {
      if (thresholds[field] < 0 || thresholds[field] > maximum) {
        context.addIssue({
          code: "custom",
          path: [key, field],
          message: `Threshold must be between 0 and ${maximum}`,
        });
      }
    }

    const orderIsValid = definition.direction === "higher"
      ? thresholds.good >= thresholds.warn
      : thresholds.good <= thresholds.warn;
    if (!orderIsValid) {
      context.addIssue({
        code: "custom",
        path: [key, "warn"],
        message: definition.direction === "higher"
          ? "Warning threshold must not exceed the good threshold"
          : "Warning threshold must not be below the good threshold",
      });
    }
  }
});

export function parseKpiTargetOverrides(value: string | null | undefined): KpiTargetOverrides {
  if (value == null || value === "") return {};
  return normalizeKpiTargetOverrides(kpiTargetOverridesSchema.parse(JSON.parse(value)));
}

export function normalizeKpiTargetOverrides(overrides: Record<string, KpiTargetThreshold>): KpiTargetOverrides {
  return Object.fromEntries(
    KPI_TARGET_DEFINITIONS.flatMap(definition => {
      const value = overrides[definition.key];
      return value ? [[definition.key, { good: value.good, warn: value.warn }]] : [];
    }),
  ) as KpiTargetOverrides;
}

export function resolveKpiTargets(overrides: KpiTargetOverrides = {}): EffectiveKpiTargets {
  return Object.fromEntries(
    KPI_TARGET_DEFINITIONS.map(definition => {
      const override = overrides[definition.key];
      return [definition.key, {
        good: override?.good ?? definition.good,
        warn: override?.warn ?? definition.warn,
        configured: Boolean(override),
      }];
    }),
  ) as EffectiveKpiTargets;
}

export const DEFAULT_KPI_TARGETS = resolveKpiTargets();
