export interface ServiceRequestMetrics {
  open: number;
  pending: number;
  inProgress: number;
  overdue: number;
  completedTotal: number;
  completedInPeriod: number;
  createdInPeriod: number;
  createdPreviousPeriod: number;
  slaEligible: number;
  slaWithin: number;
  slaBreached: number;
  slaCompliance: number | null;
  byStatus: Record<string, number>;
}
