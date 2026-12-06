// Larger exports are generated on the server; this is only the in-browser threshold.
export const CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD = 5000;

export const CHANGE_REPORT_EXPORT_FIELD_KEYS = [
  "changeNumber",
  "title",
  "type",
  "status",
  "priority",
  "risk",
  "requestedBy",
  "assignedTo",
  "affectedServices",
  "affectedAssets",
  "approvals",
  "cabReviewResets",
  "supersededCabDecisions",
  "scheduledStart",
  "scheduledEnd",
  "actualEnd",
  "cancelledAt",
  "createdAt",
] as const;

export type ChangeReportExportFieldKey = typeof CHANGE_REPORT_EXPORT_FIELD_KEYS[number];
