const TERMINAL_TICKET_STATUSES = new Set(["resolved", "closed", "cancelled", "rejected", "completed"]);

export type IncidentLifecycleGroup = "active" | "pending" | "closed";

export function incidentLifecycleGroup(status: unknown): IncidentLifecycleGroup {
  const normalized = String(status ?? "").trim().toLowerCase().replaceAll("_", " ");
  if (TERMINAL_TICKET_STATUSES.has(normalized)) return "closed";
  return normalized === "pending" ? "pending" : "active";
}

export interface ServiceRequestLifecycleInput {
  fulfillmentStatus?: unknown;
  fulfillmentStage?: unknown;
  approvalStatus?: unknown;
  completedAt?: unknown;
}

export function serviceRequestStage(row: ServiceRequestLifecycleInput): string {
  const fulfillmentStatus = String(row.fulfillmentStatus ?? "").trim().toLowerCase();
  if (TERMINAL_TICKET_STATUSES.has(fulfillmentStatus)) return fulfillmentStatus;
  if (row.completedAt) return "completed";
  return String(row.fulfillmentStage || row.fulfillmentStatus || "submitted")
    .trim().toLowerCase().replaceAll("_", " ");
}

export function isServiceRequestOpen(row: ServiceRequestLifecycleInput): boolean {
  return !TERMINAL_TICKET_STATUSES.has(serviceRequestStage(row));
}

export function isServiceRequestApprovalPending(row: ServiceRequestLifecycleInput): boolean {
  return String(row.approvalStatus ?? "").trim().toLowerCase() === "pending";
}
