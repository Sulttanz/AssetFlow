export type ServerDistribution = {
  total: number;
  environments: string[];
  statuses: string[];
  purposes: Array<{
    value: string;
    label: string;
    total: number;
    environments: Record<string, number>;
    statuses: Record<string, number>;
  }>;
};
