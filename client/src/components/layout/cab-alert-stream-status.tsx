import { AlertTriangle } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";

export default function CabAlertStreamStatus() {
  const { cabAlertsPaused } = useAuth();
  const { t } = useLanguage();

  if (!cabAlertsPaused) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="cab-alert-stream-status"
      className="mx-3 mt-3 flex items-start gap-3 rounded-md border border-amber-500/50 bg-amber-50 px-4 py-3 text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>
        <p className="text-sm font-semibold">{t("CAB alerts are paused")}</p>
        <p className="mt-1 text-sm">
          {t("ITSM is disabled. Updates will resume after it is enabled and the CAB alert stream reconnects.")}
        </p>
      </div>
    </div>
  );
}
