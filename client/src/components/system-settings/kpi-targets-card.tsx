import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/hooks/use-language";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  KPI_TARGET_DEFINITIONS,
  kpiTargetOverridesSchema,
  normalizeKpiTargetOverrides,
  type KpiTargetKey,
  type KpiTargetOverrides,
  type KpiTargetThreshold,
} from "@shared/kpi-targets";
import { RotateCcw, Save } from "lucide-react";

type KpiTargetFormDraft = Partial<Record<KpiTargetKey, { good: string; warn: string }>>;

interface KpiTargetSettingsResponse {
  overrides: KpiTargetOverrides;
  targets: Record<KpiTargetKey, KpiTargetThreshold & { configured: boolean }>;
}

function toFormDraft(overrides: KpiTargetOverrides): KpiTargetFormDraft {
  return Object.fromEntries(
    Object.entries(overrides).map(([key, value]) => [
      key,
      { good: String(value.good), warn: String(value.warn) },
    ]),
  ) as KpiTargetFormDraft;
}

export function KpiTargetsSettingsCard() {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const { data, isLoading, isError } = useQuery<KpiTargetSettingsResponse>({
    queryKey: ["/api/system-settings/kpi-targets"],
    queryFn: async () => (await apiRequest("GET", "/api/system-settings/kpi-targets")).json(),
  });
  const [draft, setDraft] = useState<KpiTargetFormDraft>({});
  const [draftInitialized, setDraftInitialized] = useState(false);
  const [validationError, setValidationError] = useState(false);

  useEffect(() => {
    if (data) {
      setDraft(toFormDraft(data.overrides));
      setDraftInitialized(true);
    }
  }, [data]);

  const saveMutation = useMutation({
    mutationFn: async (overrides: KpiTargetOverrides) => {
      const response = await apiRequest("PUT", "/api/system-settings/kpi-targets", { overrides });
      return response.json() as Promise<KpiTargetSettingsResponse>;
    },
    onSuccess: async result => {
      setDraft(toFormDraft(result.overrides));
      setValidationError(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/system-settings/kpi-targets"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/kpis"] }),
      ]);
      toast({ title: t("KPI targets saved"), description: t("The dashboard will now use these organizational thresholds.") });
    },
    onError: () => {
      toast({
        title: t("KPI targets could not be saved"),
        description: t("Check the threshold values and try again."),
        variant: "destructive",
      });
    },
  });

  const updateThreshold = (key: KpiTargetKey, field: "good" | "warn", value: string) => {
    const definition = KPI_TARGET_DEFINITIONS.find(target => target.key === key)!;
    setDraft(current => {
      const currentValues = current[key] ?? {
        good: String(definition.good),
        warn: String(definition.warn),
      };
      return { ...current, [key]: { ...currentValues, [field]: value } };
    });
    setValidationError(false);
  };

  const submit = () => {
    const hasEmptyThreshold = Object.values(draft).some(values =>
      values?.good.trim() === "" || values?.warn.trim() === "",
    );
    if (hasEmptyThreshold) {
      setValidationError(true);
      return;
    }
    const overrides = Object.fromEntries(
      Object.entries(draft).map(([key, value]) => [
        key,
        { good: Number(value?.good), warn: Number(value?.warn) },
      ]),
    );
    const parsed = kpiTargetOverridesSchema.safeParse(overrides);
    if (!parsed.success) {
      setValidationError(true);
      return;
    }
    saveMutation.mutate(normalizeKpiTargetOverrides(parsed.data));
  };

  const restoredDefaults = Object.keys(draft).length === 0;
  const formMatchesSaved = data && JSON.stringify(draft) === JSON.stringify(toFormDraft(data.overrides));

  return (
    <Card data-testid="card-kpi-target-settings" dir={language === "ar" ? "rtl" : "ltr"}>
      <CardHeader>
        <CardTitle>{t("KPI Targets")}</CardTitle>
        <CardDescription>
          {t("Set organization-specific KPI thresholds. Unchanged values remain suggested defaults; saved values are labeled as configured on the KPI dashboard.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <p role="status" className="text-sm text-muted-foreground">{t("Loading KPI targets…")}</p>
        ) : isError || !data ? (
          <p role="status" className="text-sm text-destructive">{t("KPI target settings could not be loaded.")}</p>
        ) : (
          <>
            <div className="space-y-3">
              {KPI_TARGET_DEFINITIONS.map(definition => {
                const savedValues = data.overrides[definition.key];
                const configured = savedValues !== undefined;
                const values = draft[definition.key] ?? {
                  good: String(savedValues?.good ?? definition.good),
                  warn: String(savedValues?.warn ?? definition.warn),
                };
                const unit = definition.unit === "percent" ? "%" : ` ${t("days")}`;
                const min = 0;
                const max = definition.unit === "percent" ? 100 : 3650;
                return (
                  <div key={definition.key} className="grid gap-3 rounded-md border p-3 sm:grid-cols-[minmax(12rem,1fr)_minmax(8rem,0.7fr)_minmax(8rem,0.7fr)] sm:items-center">
                    <div className="space-y-1">
                      <p className="text-sm font-medium">{t(definition.label)}</p>
                      <p className="text-xs text-muted-foreground">
                        {t(configured ? "Configured" : "Suggested default")}
                        {" · "}
                        {`${values.good}${unit} / ${values.warn}${unit}`}
                      </p>
                    </div>
                    <label className="space-y-1 text-xs text-muted-foreground">
                      <span>{t("Good threshold")} ({definition.direction === "higher" ? "≥" : "≤"})</span>
                      <Input
                        type="number"
                        min={min}
                        max={max}
                        step={definition.unit === "percent" ? 0.1 : 1}
                        required
                        value={values.good}
                        aria-label={`${t("Good threshold")} · ${t(definition.label)}`}
                        data-testid={`input-kpi-target-${definition.key}-good`}
                        onChange={event => updateThreshold(definition.key, "good", event.target.value)}
                      />
                    </label>
                    <label className="space-y-1 text-xs text-muted-foreground">
                      <span>{t("Warning threshold")} ({definition.direction === "higher" ? "<" : ">"})</span>
                      <Input
                        type="number"
                        min={min}
                        max={max}
                        step={definition.unit === "percent" ? 0.1 : 1}
                        required
                        value={values.warn}
                        aria-label={`${t("Warning threshold")} · ${t(definition.label)}`}
                        data-testid={`input-kpi-target-${definition.key}-warn`}
                        onChange={event => updateThreshold(definition.key, "warn", event.target.value)}
                      />
                    </label>
                  </div>
                );
              })}
            </div>
            {validationError && (
              <p role="alert" className="text-sm text-destructive">
                {t("Thresholds must be within the allowed range and follow the good/warning direction.")}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={saveMutation.isPending || !draftInitialized || restoredDefaults}
                onClick={() => {
                  setDraft({});
                  setValidationError(false);
                }}
              >
                <RotateCcw className="me-2 h-4 w-4" />
                {t("Restore suggested defaults")}
              </Button>
              <Button
                type="button"
                disabled={saveMutation.isPending || !draftInitialized || Boolean(formMatchesSaved)}
                onClick={submit}
                data-testid="button-save-kpi-targets"
              >
                <Save className="me-2 h-4 w-4" />
                {saveMutation.isPending ? t("Saving…") : t("Save KPI targets")}
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
