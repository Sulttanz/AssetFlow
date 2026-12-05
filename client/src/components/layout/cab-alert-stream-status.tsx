import { AlertTriangle } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";

export default function CabAlertStreamStatus() {
  const { cabAlertStatus } = useAuth();
  const { t } = useLanguage();

  if (cabAlertStatus === "none") return null;

  const message = {
    paused: {
      title: "CAB alerts are paused",
      description: "ITSM is disabled. Updates will resume after it is enabled and the CAB alert stream reconnects.",
    },
    reconnecting: {
      title: "CAB alerts are reconnecting",
      description: "The CAB alert stream has not reconnected yet. Alerts are not live until it reconnects.",
    },
    "access-check-unavailable": {
      title: "CAB alert access could not be verified",
      description: "We cannot confirm ITSM access right now. CAB alerts may be out of date while access checks retry.",
    },
  }[cabAlertStatus];

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="cab-alert-stream-status"
      className="mx-3 mt-3 flex items-start gap-3 rounded-md border border-amber-500/50 bg-amber-50 px-4 py-3 text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>
        <p className="text-sm font-semibold">{t(message.title)}</p>
        <p className="mt-1 text-sm">
          {t(message.description)}
        </p>
      </div>
    </div>
  );
}
