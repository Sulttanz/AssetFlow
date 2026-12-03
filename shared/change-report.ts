export const CHANGE_REPORT_EXPORT_MAX_ROWS = 5000;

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
  "scheduledStart",
  "scheduledEnd",
  "createdAt",
] as const;

export type ChangeReportExportFieldKey = typeof CHANGE_REPORT_EXPORT_FIELD_KEYS[number];
