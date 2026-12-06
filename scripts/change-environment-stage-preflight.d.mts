export const DUPLICATE_CHANGE_ENVIRONMENT_STAGES: string;

export function assertNoDuplicateChangeEnvironmentStages(client: {
  query: (
    query: string,
    values?: unknown[],
  ) => Promise<{
    rows?: Array<{
      change_id: string;
      change_number: string | null;
      environment: string;
      stage_ids: string[];
    }>;
  }>;
}): Promise<void>;
