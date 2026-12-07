export interface ServiceRequestMetrics {
  approvalPending?: number;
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

export interface DashboardDomainMetrics {
  assets: {
    total: number; inService: number; assigned: number; available: number;
    inMaintenance: number; utilizationRate: number | null;
  };
  employees: {
    total: number; active: number; offboarding: number; archived: number; pendingOffboarding: number;
    completedOffboarding: number; offboardingEligible: number; offboardingCompletionRate: number | null;
  };
  cmdb: {
    servers: number; onlineServers: number; offlineServers: number; availabilityRate: number | null;
    activeApplications: number; criticalApplications: number;
  };
  vendors: {
    total: number; active: number; reviewsDue: number; certifications: number;
    currentCertifications: number; certificationCurrencyRate: number | null;
  };
  financial: {
    budget: number; spend: number; budgetUtilizationRate: number | null; currencyCode: string;
    overdueInvoices: number; pendingPurchaseOrders: number;
  };
  operations: {
    scheduledMaintenance: number; dueMaintenance: number; overdueMaintenance: number;
    completedInPeriod: number; completedPreviousPeriod: number; onTimeInPeriod: number;
    onTimeRate: number | null; scheduledCompletedInPeriod: number;
  };
  projects: {
    total: number; active: number; delayed: number; tasks: number;
    completedTasks: number; overdueTasks: number; taskCompletionRate: number | null;
    budget: number; spend: number; budgetUtilizationRate: number | null;
  };
  risk: {
    total: number; open: number; highExposure: number; overdueReviews: number;
    mitigationActions: number; completedMitigations: number; mitigationCompletionRate: number | null;
    reviewsInPeriod: number; reviewsPreviousPeriod: number;
  };
}

export interface DashboardAction {
  id: string;
  type: string;
  title: string;
  description: string;
  href: string;
  priority: string;
  createdAt: string | null;
  recordType?: string | null;
  referenceNumber?: string | null;
  requestedBy?: string | null;
  assignedTo?: string | null;
}

export interface DashboardActivity {
  id: string;
  recordId: string;
  action: string;
  tableName: string;
  recordName: string;
  actorName: string | null;
  timestamp: string;
  href: string;
  groupCount?: number;
}
