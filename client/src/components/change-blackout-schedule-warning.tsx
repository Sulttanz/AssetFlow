import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { formatDateDisplay } from "@/lib/date-utils";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";

export interface ChangeBlackoutConflict {
  id: string;
  title: string;
  reason: string | null;
  startDate: string;
  endDate: string;
  overlapStartDate: string;
  overlapEndDate: string;
}

interface Props {
  scheduledStart: string;
  scheduledEnd: string;
  enabled: boolean;
}

interface AcknowledgementProps {
  conflicts: ChangeBlackoutConflict[];
  acknowledged: boolean;
  onAcknowledgedChange: (acknowledged: boolean) => void;
}

const calendarDatePattern = /^\d{4}-\d{2}-\d{2}$/;

function ConflictDetails({ conflicts }: { conflicts: ChangeBlackoutConflict[] }) {
  return (
    <ul className="mt-2 space-y-2">
      {conflicts.map(conflict => (
        <li key={`${conflict.id}:${conflict.overlapStartDate}:${conflict.overlapEndDate}`}>
          <p className="font-medium">{conflict.title}</p>
          <p className="text-xs">
            Conflict: {formatDateDisplay(conflict.overlapStartDate)}–{formatDateDisplay(conflict.overlapEndDate)}
            {" · "}Blackout: {formatDateDisplay(conflict.startDate)}–{formatDateDisplay(conflict.endDate)}
          </p>
          {conflict.reason && <p className="text-xs">{conflict.reason}</p>}
        </li>
      ))}
    </ul>
  );
}

export function ChangeBlackoutAcknowledgement({
  conflicts,
  acknowledged,
  onAcknowledgedChange,
}: AcknowledgementProps) {
  if (conflicts.length === 0) return null;
  return (
    <div role="alert" aria-live="polite" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0">
          <p className="font-semibold">Current schedule conflicts with blackout periods</p>
          <p className="mt-1 text-xs">Review these current conflicts before saving. They may have changed since the form was opened.</p>
          <ConflictDetails conflicts={conflicts} />
          <label className="mt-3 flex cursor-pointer items-start gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={event => onAcknowledgedChange(event.target.checked)}
              className="mt-0.5"
            />
            <span>I reviewed the current blackout periods and want to save this change.</span>
          </label>
        </div>
      </div>
    </div>
  );
}

export function ChangeBlackoutScheduleWarning({ scheduledStart, scheduledEnd, enabled }: Props) {
  const validSchedule = enabled
    && calendarDatePattern.test(scheduledStart)
    && calendarDatePattern.test(scheduledEnd)
    && scheduledStart <= scheduledEnd;
  const query = useQuery<ChangeBlackoutConflict[]>({
    queryKey: ["/api/changes/blackout-conflicts", scheduledStart, scheduledEnd],
    enabled: validSchedule,
    staleTime: 0,
    refetchInterval: validSchedule ? 30_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async () => {
      const params = new URLSearchParams({ scheduledStart, scheduledEnd });
      const response = await apiRequest("GET", `/api/changes/blackout-conflicts?${params}`);
      const result = await response.json() as { blackoutConflicts: ChangeBlackoutConflict[] };
      return result.blackoutConflicts;
    },
  });

  if (!validSchedule) return null;
  if (query.isPending) {
    return <p role="status" className="text-xs text-muted-foreground">Checking configured blackout periods…</p>;
  }
  if (query.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <span>Blackout periods could not be checked.</span>
        <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => void query.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const conflicts = query.data ?? [];
  if (conflicts.length === 0) return null;

  return (
    <div role="alert" aria-live="polite" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="min-w-0">
          <p className="font-semibold">Scheduled window overlaps configured blackout periods</p>
          <ConflictDetails conflicts={conflicts} />
        </div>
      </div>
    </div>
  );
}
