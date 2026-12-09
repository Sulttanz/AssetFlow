export type TicketCompletionSource = {
  resolvedAt?: string | null;
  completedAt?: string | null;
  closedAt?: string | null;
};

export function ticketCompletionDates(row: TicketCompletionSource) {
  return {
    resolvedOrCompletedAt: row.resolvedAt ?? row.completedAt ?? null,
    closedAt: row.closedAt ?? null,
  };
}
