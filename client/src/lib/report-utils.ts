import jsPDF from 'jspdf';
import autoTable, { type UserOptions } from 'jspdf-autotable';
import { formatDateDisplay, formatDateTime } from "./date-utils";
import { formatExportValue } from "@shared/date-format";
import { CHANGE_REPORT_EXPORT_FIELD_KEYS, type ChangeReportExportFieldKey } from "@shared/change-report";
import type { ChangeReportRow } from "@shared/schema";

export const CHANGE_REPORT_EXPORT_FIELDS = [
  { key: "changeNumber", label: "Change #", width: 14 },
  { key: "title", label: "Title", width: 30 },
  { key: "type", label: "Type", width: 12 },
  { key: "status", label: "Status", width: 14 },
  { key: "priority", label: "Priority", width: 12 },
  { key: "risk", label: "Risk", width: 12 },
  { key: "requestedBy", label: "Requested By", width: 20 },
  { key: "assignedTo", label: "Assigned To", width: 20 },
  { key: "affectedServices", label: "Affected Services", width: 32 },
  { key: "affectedAssets", label: "Affected Assets", width: 36 },
  { key: "approvals", label: "Approvals", width: 24 },
  { key: "cabReviewResets", label: "CAB Review Resets", width: 48 },
  { key: "supersededCabDecisions", label: "Replaced CAB Decisions", width: 42 },
  { key: "scheduledStart", label: "Scheduled Start", width: 16 },
  { key: "scheduledEnd", label: "Scheduled End", width: 16 },
  { key: "actualEnd", label: "Actual End", width: 16 },
  { key: "cancelledAt", label: "Cancelled At", width: 16 },
  { key: "createdAt", label: "Created", width: 14 },
] as const satisfies readonly { key: ChangeReportExportFieldKey; label: string; width: number }[];

export { type ChangeReportExportFieldKey };

export interface ChangeReportFilter {
  label: string;
  value: string;
}

export interface ChangeReportFilters {
  search: string;
  status: string;
  type: string;
  risk: string;
  scheduledStartFrom: string;
  scheduledStartTo: string;
}

export const CHANGE_REPORT_EXPORT_PRESETS: Record<string, ChangeReportExportFieldKey[]> = {
  Excel: [
    "changeNumber", "title", "type", "status", "priority", "risk", "requestedBy",
    "assignedTo", "affectedServices", "affectedAssets", "cabReviewResets", "supersededCabDecisions", "scheduledStart", "scheduledEnd", "actualEnd", "cancelledAt", "createdAt",
  ],
  PDF: [
    "changeNumber", "title", "type", "status", "risk", "requestedBy",
    "affectedServices", "affectedAssets", "cabReviewResets", "supersededCabDecisions", "actualEnd", "cancelledAt", "createdAt",
  ],
  Print: [
    "changeNumber", "title", "type", "status", "priority", "risk", "affectedServices",
    "affectedAssets", "approvals", "cabReviewResets", "supersededCabDecisions", "requestedBy", "scheduledStart", "actualEnd", "cancelledAt", "createdAt",
  ],
};

const CHANGE_REPORT_EXPORT_FIELDS_STORAGE_KEY = "change-report-export-fields";

function parseSavedChangeReportExportFieldKeys(savedFields: string | null): ChangeReportExportFieldKey[] {
  if (!savedFields) return [...CHANGE_REPORT_EXPORT_PRESETS.Excel];
  try {
    const parsed: unknown = JSON.parse(savedFields);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [...CHANGE_REPORT_EXPORT_PRESETS.Excel];
    }

    const availableFields = new Set<string>(CHANGE_REPORT_EXPORT_FIELDS.map(field => field.key));
    const seenFields = new Set<string>();
    const fieldKeys: ChangeReportExportFieldKey[] = [];
    for (const fieldKey of parsed) {
      if (typeof fieldKey !== "string" || !availableFields.has(fieldKey) || seenFields.has(fieldKey)) {
        return [...CHANGE_REPORT_EXPORT_PRESETS.Excel];
      }
      seenFields.add(fieldKey);
      fieldKeys.push(fieldKey as ChangeReportExportFieldKey);
    }
    return fieldKeys;
  } catch {
    return [...CHANGE_REPORT_EXPORT_PRESETS.Excel];
  }
}

export function getSavedChangeReportExportFieldKeys(userId?: string): ChangeReportExportFieldKey[] {
  if (!userId || typeof window === "undefined") return [...CHANGE_REPORT_EXPORT_PRESETS.Excel];

  try {
    return parseSavedChangeReportExportFieldKeys(
      window.localStorage.getItem(`${CHANGE_REPORT_EXPORT_FIELDS_STORAGE_KEY}:${userId}`),
    );
  } catch {
    return [...CHANGE_REPORT_EXPORT_PRESETS.Excel];
  }
}

export function subscribeToChangeReportExportFieldKeys(
  userId: string | undefined,
  onChange: (fieldKeys: ChangeReportExportFieldKey[]) => void,
): () => void {
  if (!userId || typeof window === "undefined") return () => {};

  const storageKey = `${CHANGE_REPORT_EXPORT_FIELDS_STORAGE_KEY}:${userId}`;
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== storageKey || event.storageArea !== window.localStorage) return;
    onChange(parseSavedChangeReportExportFieldKeys(event.newValue));
  };

  window.addEventListener("storage", handleStorage);
  return () => window.removeEventListener("storage", handleStorage);
}

export function saveChangeReportExportFieldKeys(
  userId: string | undefined,
  fieldKeys: ChangeReportExportFieldKey[],
) {
  if (!userId || typeof window === "undefined" || fieldKeys.length === 0) return;

  const availableFields = new Set<string>(CHANGE_REPORT_EXPORT_FIELDS.map(field => field.key));
  if (fieldKeys.some(fieldKey => !availableFields.has(fieldKey))
    || new Set(fieldKeys).size !== fieldKeys.length) return;

  try {
    window.localStorage.setItem(
      `${CHANGE_REPORT_EXPORT_FIELDS_STORAGE_KEY}:${userId}`,
      JSON.stringify(fieldKeys),
    );
  } catch {
    // The report remains usable when browser storage is unavailable.
  }
}

const statusFilterLabels: Record<string, string> = {
  draft: "Draft",
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
  in_progress: "In Progress",
  completed: "Completed",
  cancelled: "Cancelled",
};

const typeFilterLabels: Record<string, string> = {
  standard: "Standard",
  normal: "Normal",
  emergency: "Emergency",
};

const riskFilterLabels: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

export function getChangeReportActiveFilters(filters: ChangeReportFilters): ChangeReportFilter[] {
  const activeFilters: ChangeReportFilter[] = [];
  const search = filters.search.trim();
  if (search) activeFilters.push({ label: "Search change #, title...", value: search });
  if (filters.status !== "all") {
    activeFilters.push({ label: "Status", value: statusFilterLabels[filters.status] ?? filters.status });
  }
  if (filters.type !== "all") {
    activeFilters.push({ label: "Type", value: typeFilterLabels[filters.type] ?? filters.type });
  }
  if (filters.risk !== "all") {
    activeFilters.push({ label: "Risk", value: riskFilterLabels[filters.risk] ?? filters.risk });
  }
  if (filters.scheduledStartFrom) {
    activeFilters.push({
      label: "Scheduled start from",
      value: formatDate(filters.scheduledStartFrom),
    });
  }
  if (filters.scheduledStartTo) {
    activeFilters.push({
      label: "Scheduled start through",
      value: formatDate(filters.scheduledStartTo),
    });
  }
  return activeFilters;
}

export function getChangeReportExportField(key: ChangeReportExportFieldKey) {
  return CHANGE_REPORT_EXPORT_FIELDS.find(field => field.key === key)!;
}

export function getChangeReportCabReviewResetValues(
  change: Pick<ChangeReportRow, "cabEscalationHistory">,
): string[] {
  return change.cabEscalationHistory?.map(event =>
    `${formatDateTime(event.escalatedAt)} · Review ${event.reviewVersion} · Risk: ${event.previousRisk ?? "low"} → ${event.resultingRisk ?? "low"} · Type: ${event.previousType} → ${event.resultingType}`,
  ) ?? [];
}

const CHANGE_REPORT_PDF_COLUMN_WIDTHS: Record<ChangeReportExportFieldKey, number> = {
  changeNumber: 25,
  title: 38,
  type: 22,
  status: 25,
  priority: 22,
  risk: 22,
  requestedBy: 34,
  assignedTo: 34,
  affectedServices: 52,
  affectedAssets: 58,
  approvals: 36,
  cabReviewResets: 75,
  supersededCabDecisions: 78,
  scheduledStart: 30,
  scheduledEnd: 30,
  actualEnd: 30,
  cancelledAt: 30,
  createdAt: 27,
};
const CHANGE_REPORT_PDF_PAGE_WIDTHS = {
  portrait: 210,
  landscape: 297,
} as const;
const CHANGE_REPORT_PDF_HORIZONTAL_MARGINS = 28;

export type ChangeReportPdfTableOptions = Pick<
  UserOptions,
  "columnStyles" | "didDrawCell" | "horizontalPageBreak" | "horizontalPageBreakRepeat"
>;

export function getChangeReportPdfLayout(fieldKeys: ChangeReportExportFieldKey[]): {
  fieldKeys: ChangeReportExportFieldKey[];
  orientation: "portrait" | "landscape";
  tableOptions: ChangeReportPdfTableOptions;
} {
  const portraitContentWidth = CHANGE_REPORT_PDF_PAGE_WIDTHS.portrait - CHANGE_REPORT_PDF_HORIZONTAL_MARGINS;
  const landscapeContentWidth = CHANGE_REPORT_PDF_PAGE_WIDTHS.landscape - CHANGE_REPORT_PDF_HORIZONTAL_MARGINS;
  const selectedWidth = fieldKeys.reduce((total, key) => total + CHANGE_REPORT_PDF_COLUMN_WIDTHS[key], 0);
  const needsHorizontalPageBreak = selectedWidth > landscapeContentWidth;
  const pdfFieldKeys: ChangeReportExportFieldKey[] = needsHorizontalPageBreak && !fieldKeys.includes("changeNumber")
    ? ["changeNumber", ...fieldKeys]
    : [...fieldKeys];
  const tableWidth = pdfFieldKeys.reduce((total, key) => total + CHANGE_REPORT_PDF_COLUMN_WIDTHS[key], 0);
  const orientation = tableWidth > portraitContentWidth ? "landscape" : "portrait";
  const horizontalPageBreak = tableWidth > landscapeContentWidth;
  const changeNumberIndex = pdfFieldKeys.indexOf("changeNumber");

  return {
    fieldKeys: pdfFieldKeys,
    orientation,
    tableOptions: {
      columnStyles: Object.fromEntries(pdfFieldKeys.map((key, index) => [
        index,
        { cellWidth: CHANGE_REPORT_PDF_COLUMN_WIDTHS[key] },
      ])),
      horizontalPageBreak,
      ...(horizontalPageBreak && changeNumberIndex >= 0
        ? { horizontalPageBreakRepeat: [changeNumberIndex] }
        : {}),
    },
  };
}

export function getChangeReportExportValue(
  change: ChangeReportRow,
  key: ChangeReportExportFieldKey,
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
    case "cabReviewResets": return getChangeReportCabReviewResetValues(change).join("\n") || "None";
    case "supersededCabDecisions": return change.supersededCabDecisions?.length
      ? change.supersededCabDecisions.map(decision =>
          `Review ${decision.reviewVersion} · ${decision.approverLabel}: ${decision.decision} · ${decision.decidedAt ? formatDateTime(decision.decidedAt) : "Unknown date"}`,
        ).join("\n")
      : "None";
    case "scheduledStart": return change.scheduledStart ? formatDate(change.scheduledStart) : "N/A";
    case "scheduledEnd": return change.scheduledEnd ? formatDate(change.scheduledEnd) : "N/A";
    case "actualEnd": return change.actualEnd ? formatDate(change.actualEnd) : "N/A";
    case "cancelledAt": return change.cancelledAt ? formatDate(change.cancelledAt) : "N/A";
    case "createdAt": return change.createdAt ? formatDate(change.createdAt) : "N/A";
  }
}

// Excel Export Utility
export async function exportToExcel(
  data: any[],
  columns: { header: string; key: string; width?: number }[],
  filename: string,
  filters: ChangeReportFilter[] = [],
) {
  const response = await fetch("/api/report-exports/xlsx", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      data: data.map(item => Object.fromEntries(columns.map(column => [
        column.key,
        formatExportValue(item[column.key]),
      ]))),
      columns,
      filename,
      ...(filters.length ? { filters } : {}),
    }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? "Failed to generate Excel report");
  }
  const blob = await response.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename}.xlsx`;
  a.click();
  window.URL.revokeObjectURL(url);
}

export type ChangeReportExportAction = "Excel" | "PDF" | "Print";

export async function exportLargeChangeReport(
  action: ChangeReportExportAction,
  filters: ChangeReportFilters,
  fieldKeys: ChangeReportExportFieldKey[],
  signal: AbortSignal,
): Promise<number> {
  const printWindow = action === "Print" ? window.open("about:blank", "_blank") : null;
  if (action === "Print" && !printWindow) {
    throw new Error("The browser blocked the print copy. Allow pop-ups and retry.");
  }

  try {
    const response = await fetch("/api/reports/changes/export", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action,
        filters,
        fieldKeys,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      }),
      signal,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error(error?.message ?? `Failed to generate the ${action.toLowerCase()} report.`);
    }

    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    if (action === "Print") {
      printWindow!.location.href = url;
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.download = `changes-report.${action === "Excel" ? "xlsx" : "pdf"}`;
      link.click();
    }
    window.setTimeout(() => window.URL.revokeObjectURL(url), 60_000);

    const exportedCount = Number(response.headers.get("X-Export-Count"));
    return Number.isFinite(exportedCount) && exportedCount >= 0 ? exportedCount : 0;
  } catch (error) {
    printWindow?.close();
    if (!signal.aborted && error instanceof TypeError) {
      const reportName = action === "Print" ? "print copy" : action === "PDF" ? "PDF" : "Excel";
      throw new Error(`Could not download the ${reportName}. Check your connection and retry.`);
    }
    throw error;
  }
}

// PDF document generation
export function buildPdfDocument(
  data: any[][],
  columns: string[],
  title: string,
  orientation: "portrait" | "landscape" = "portrait",
  filters: ChangeReportFilter[] = [],
  tableOptions: ChangeReportPdfTableOptions = {},
) {
  const doc = new jsPDF({ orientation });
  
  // Add title
  doc.setFontSize(16);
  doc.text(title, 14, 15);
  
  // Add date
  doc.setFontSize(10);
  const generatedDate = `Generated: ${formatDateTime(new Date())}`;
  doc.text(generatedDate, 14, 22);

  let tableStartY = 30;
  if (filters.length) {
    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.text("Applied filters", 14, 30);
    doc.setFont("helvetica", "normal");
    const filterLines = doc.splitTextToSize(
      filters.map(filter => `${filter.label}: ${filter.value}`).join(" | "),
      doc.internal.pageSize.getWidth() - 28,
    );
    const pageHeight = doc.internal.pageSize.getHeight();
    const pageBottomMargin = 14;
    const filterLineHeight = 5;
    let filterLineY = 36;

    doc.setFont("helvetica", "normal");
    for (const filterLine of filterLines) {
      if (filterLineY > pageHeight - pageBottomMargin) {
        doc.addPage();
        doc.setFontSize(11);
        doc.setFont("helvetica", "bold");
        doc.text(title, 14, 9);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.text(generatedDate, 14, 15);
        doc.setFontSize(10);
        doc.setFont("helvetica", "bold");
        doc.text("Applied filters (continued)", 14, 23);
        doc.setFont("helvetica", "normal");
        filterLineY = 29;
      }
      doc.text(filterLine, 14, filterLineY);
      filterLineY += filterLineHeight;
    }

    tableStartY = filterLineY + 6;
    if (tableStartY > pageHeight - 35) {
      doc.addPage();
      tableStartY = 30;
    }
  }

  // Add table
  autoTable(doc, {
    head: [columns],
    body: data.map(row => row.map(value => formatExportValue(value))),
    startY: tableStartY,
    theme: 'striped',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    margin: { top: 14, right: 14, bottom: 14, left: 14 },
    headStyles: { fillColor: [55, 65, 81], textColor: [255, 255, 255], fontStyle: 'bold' },
    styles: { fontSize: 8, overflow: 'linebreak', cellPadding: 2, valign: 'top' },
    ...tableOptions,
  });

  return doc;
}

// PDF Export Utility
export function exportToPDF(
  data: any[][],
  columns: string[],
  title: string,
  filename: string,
  orientation: "portrait" | "landscape" = "portrait",
  filters: ChangeReportFilter[] = [],
  tableOptions: ChangeReportPdfTableOptions = {},
) {
  const doc = buildPdfDocument(data, columns, title, orientation, filters, tableOptions);
  doc.save(`${filename}.pdf`);
}

// Format date for display
export function formatDate(date: string | Date): string {
  return formatDateDisplay(date);
}

// Format currency
export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD'
  }).format(amount);
}
