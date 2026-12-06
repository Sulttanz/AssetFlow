import type { Writable } from "node:stream";
import ExcelJS from "exceljs";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { z } from "zod";
import { formatDateDisplay } from "@shared/date-format";
import {
  CHANGE_REPORT_EXPORT_FIELD_KEYS,
  type ChangeReportExportFieldKey,
} from "@shared/change-report";
import type { ChangeReportRow } from "@shared/schema";

export const changeReportExportRequestSchema = z.object({
  action: z.enum(["Excel", "PDF", "Print"]),
  timeZone: z.string().trim().min(1).max(80).refine(value => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Invalid time zone"),
  fieldKeys: z.array(z.enum(CHANGE_REPORT_EXPORT_FIELD_KEYS)).min(1).max(CHANGE_REPORT_EXPORT_FIELD_KEYS.length)
    .refine(keys => new Set(keys).size === keys.length, "Export fields must be unique"),
  filters: z.object({
    search: z.string().trim().max(500),
    status: z.enum(["all", "draft", "submitted", "approved", "rejected", "requested", "in_progress", "completed", "failed", "cancelled"]),
    type: z.enum(["all", "standard", "normal", "emergency"]),
    risk: z.enum(["all", "low", "medium", "high", "critical"]),
    scheduledStartFrom: z.string().max(10),
    scheduledStartTo: z.string().max(10),
  }).strict(),
}).strict();

export type ChangeReportExportRequest = z.infer<typeof changeReportExportRequestSchema>;
export type ChangeReportExportFilters = { label: string; value: string }[];

const fields: Record<ChangeReportExportFieldKey, { label: string; width: number }> = {
  changeNumber: { label: "Change #", width: 14 },
  title: { label: "Title", width: 30 },
  type: { label: "Type", width: 12 },
  status: { label: "Status", width: 14 },
  priority: { label: "Priority", width: 12 },
  risk: { label: "Risk", width: 12 },
  requestedBy: { label: "Requested By", width: 20 },
  assignedTo: { label: "Assigned To", width: 20 },
  affectedServices: { label: "Affected Services", width: 32 },
  affectedAssets: { label: "Affected Assets", width: 36 },
  approvals: { label: "Approvals", width: 24 },
  cabReviewResets: { label: "CAB Review Resets", width: 48 },
  supersededCabDecisions: { label: "Replaced CAB Decisions", width: 42 },
  scheduledStart: { label: "Scheduled Start", width: 16 },
  scheduledEnd: { label: "Scheduled End", width: 16 },
  actualEnd: { label: "Actual End", width: 16 },
  cancelledAt: { label: "Cancelled At", width: 16 },
  createdAt: { label: "Created", width: 14 },
};

const MAX_DATA_ROWS_PER_WORKSHEET = 1_048_575;

const statusLabels: Record<string, string> = {
  draft: "Draft",
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
  requested: "Requested",
  in_progress: "In Progress",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

const typeLabels: Record<string, string> = {
  standard: "Standard",
  normal: "Normal",
  emergency: "Emergency",
};

const riskLabels: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

function formatDateInTimeZone(value: Date | string | null | undefined, timeZone: string): string {
  if (!value) return "—";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return formatDateDisplay(value);
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("day")}-${part("month")}-${part("year")}`;
}

function formatDateTimeInTimeZone(value: Date | string, timeZone: string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("day")}-${part("month")}-${part("year")} ${part("hour")}:${part("minute")}:${part("second")}`;
}

export function getChangeReportExportFilters(filters: ChangeReportExportRequest["filters"]): ChangeReportExportFilters {
  const result: ChangeReportExportFilters = [];
  if (filters.search.trim()) {
    result.push({ label: "Search change #, title...", value: filters.search.trim() });
  }
  if (filters.status !== "all") result.push({ label: "Status", value: statusLabels[filters.status] });
  if (filters.type !== "all") result.push({ label: "Type", value: typeLabels[filters.type] });
  if (filters.risk !== "all") result.push({ label: "Risk", value: riskLabels[filters.risk] });
  if (filters.scheduledStartFrom) {
    result.push({ label: "Scheduled start from", value: formatDateDisplay(filters.scheduledStartFrom) });
  }
  if (filters.scheduledStartTo) {
    result.push({ label: "Scheduled start through", value: formatDateDisplay(filters.scheduledStartTo) });
  }
  return result;
}

export function getChangeReportExportField(key: ChangeReportExportFieldKey) {
  return fields[key];
}

export function getChangeReportExportValue(
  change: ChangeReportRow,
  key: ChangeReportExportFieldKey,
  timeZone = "UTC",
): string {
  switch (key) {
    case "changeNumber": return change.changeNumber;
    case "title": return change.title;
    case "type": return change.type;
    case "status": return change.status.replace("_", " ");
    case "priority": return change.priority;
    case "risk": return change.risk || "low";
    case "requestedBy": return change.requestedByLabel ?? "N/A";
    case "assignedTo": return change.assignedToLabel ?? "Unassigned";
    case "affectedServices": return change.impactSummary?.services.join(", ") || "None";
    case "affectedAssets": return change.impactSummary?.assets.join(", ") || "None";
    case "approvals": return change.activeApprovalCount > 0
      ? `${change.approvedCount} approved, ${change.pendingCount} pending`
      : "None";
    case "cabReviewResets": return change.cabEscalationHistory?.length
      ? change.cabEscalationHistory.map(event =>
          `${formatDateTimeInTimeZone(event.escalatedAt, timeZone)} · Review ${event.reviewVersion} · Risk: ${event.previousRisk ?? "low"} → ${event.resultingRisk ?? "low"} · Type: ${event.previousType} → ${event.resultingType}`,
        ).join("\n")
      : "None";
    case "supersededCabDecisions": return change.supersededCabDecisions?.length
      ? change.supersededCabDecisions.map(decision =>
          `Review ${decision.reviewVersion} · ${decision.approverLabel}: ${decision.decision} · ${decision.decidedAt ? formatDateTimeInTimeZone(decision.decidedAt, timeZone) : "Unknown date"}`,
        ).join("\n")
      : "None";
    case "scheduledStart": return change.scheduledStart ? formatDateInTimeZone(change.scheduledStart, timeZone) : "N/A";
    case "scheduledEnd": return change.scheduledEnd ? formatDateInTimeZone(change.scheduledEnd, timeZone) : "N/A";
    case "actualEnd": return change.actualEnd ? formatDateInTimeZone(change.actualEnd, timeZone) : "N/A";
    case "cancelledAt": return change.cancelledAt ? formatDateInTimeZone(change.cancelledAt, timeZone) : "N/A";
    case "createdAt": return change.createdAt ? formatDateInTimeZone(change.createdAt, timeZone) : "N/A";
  }
}

function applyWorkbookHeaderStyle(row: ExcelJS.Row) {
  row.font = { color: { argb: "FFFFFFFF" }, bold: true };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4A5568" } };
}

export async function writeChangeReportWorkbook(
  output: Writable,
  fieldKeys: ChangeReportExportFieldKey[],
  filters: ChangeReportExportFilters,
  pages: AsyncIterable<ChangeReportRow[]>,
  timeZone = "UTC",
): Promise<void> {
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: output,
    useStyles: true,
    useSharedStrings: false,
  });
  let worksheet = workbook.addWorksheet("Report");
  const configureWorksheet = (target: typeof worksheet) => {
    target.columns = fieldKeys.map(key => ({
      header: fields[key].label,
      key,
      width: fields[key].width,
    }));
    applyWorkbookHeaderStyle(target.getRow(1));
    target.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: fieldKeys.length },
    };
  };
  configureWorksheet(worksheet);
  let worksheetNumber = 1;
  let worksheetDataRows = 0;

  for await (const page of pages) {
    for (const change of page) {
      if (worksheetDataRows === MAX_DATA_ROWS_PER_WORKSHEET) {
        worksheet.commit();
        worksheetNumber += 1;
        worksheet = workbook.addWorksheet(`Report ${worksheetNumber}`);
        configureWorksheet(worksheet);
        worksheetDataRows = 0;
      }
      worksheet.addRow(Object.fromEntries(fieldKeys.map(key => [key, getChangeReportExportValue(change, key, timeZone)]))).commit();
      worksheetDataRows += 1;
    }
  }
  worksheet.commit();

  if (filters.length) {
    const filtersSheet = workbook.addWorksheet("Applied filters");
    filtersSheet.columns = [
      { header: "Filter", key: "label", width: 28 },
      { header: "Applied value", key: "value", width: 40 },
    ];
    applyWorkbookHeaderStyle(filtersSheet.getRow(1));
    for (const filter of filters) filtersSheet.addRow(filter).commit();
    filtersSheet.commit();
  }

  await workbook.commit();
}

export async function buildChangeReportPdf(
  fieldKeys: ChangeReportExportFieldKey[],
  filters: ChangeReportExportFilters,
  pages: AsyncIterable<ChangeReportRow[]>,
  timeZone = "UTC",
): Promise<Buffer> {
  const doc = new jsPDF({ orientation: fieldKeys.length > 8 ? "landscape" : "portrait" });
  doc.setFontSize(16);
  doc.text("Change Management Report", 14, 15);
  doc.setFontSize(10);
  doc.text(`Generated: ${formatDateTimeInTimeZone(new Date(), timeZone)}`, 14, 22);

  let tableStartY = 30;
  if (filters.length) {
    doc.setFont("helvetica", "bold");
    doc.text("Applied filters", 14, 30);
    doc.setFont("helvetica", "normal");
    const filterLines = doc.splitTextToSize(
      filters.map(filter => `${filter.label}: ${filter.value}`).join(" | "),
      doc.internal.pageSize.getWidth() - 28,
    );
    let y = 36;
    for (const line of filterLines) {
      if (y > doc.internal.pageSize.getHeight() - 14) {
        doc.addPage();
        y = 20;
      }
      doc.text(line, 14, y);
      y += 5;
    }
    tableStartY = y + 6;
    if (tableStartY > doc.internal.pageSize.getHeight() - 35) {
      doc.addPage();
      tableStartY = 30;
    }
  }

  const headers = fieldKeys.map(key => fields[key].label);
  for await (const page of pages) {
    if (!page.length) continue;
    const previousTableEnd = (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY;
    autoTable(doc, {
      head: [headers],
      body: page.map(change => fieldKeys.map(key => getChangeReportExportValue(change, key, timeZone))),
      startY: previousTableEnd ?? tableStartY,
      theme: "striped",
      showHead: "everyPage",
      rowPageBreak: "avoid",
      margin: { top: 14, right: 14, bottom: 14, left: 14 },
      headStyles: { fillColor: [55, 65, 81], textColor: [255, 255, 255], fontStyle: "bold" },
      styles: { fontSize: 7, overflow: "linebreak", cellPadding: 1.5, valign: "top" },
    });
  }

  return Buffer.from(doc.output("arraybuffer"));
}
