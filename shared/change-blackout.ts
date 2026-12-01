type DateValue = string | Date;

function calendarDate(value: DateValue | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null;
  }
  const date = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

export function getBlackoutOverlapDates(
  scheduledStart: DateValue | null | undefined,
  scheduledEnd: DateValue | null | undefined,
  blackout: { startDate: string; endDate: string },
): { overlapStartDate: string; overlapEndDate: string } | null {
  const start = calendarDate(scheduledStart);
  const end = calendarDate(scheduledEnd);
  if (!start || !end || end < start) return null;
  const overlapStartDate = start > blackout.startDate ? start : blackout.startDate;
  const overlapEndDate = end < blackout.endDate ? end : blackout.endDate;
  return overlapStartDate <= overlapEndDate ? { overlapStartDate, overlapEndDate } : null;
}
