import { afterEach, describe, expect, it, vi } from "vitest";

const { pdfDocument, createPdf, autoTable } = vi.hoisted(() => {
  const document = {
    internal: { pageSize: { getWidth: vi.fn(() => 600), getHeight: vi.fn(() => 297) } },
    setFontSize: vi.fn(),
    setFont: vi.fn(),
    text: vi.fn(),
    splitTextToSize: vi.fn((text: string) => [text]),
    addPage: vi.fn(),
    save: vi.fn(),
  };
  return {
    pdfDocument: document,
    createPdf: vi.fn(function () { return document; }),
    autoTable: vi.fn(),
  };
});

vi.mock("jspdf", () => ({ default: createPdf }));
vi.mock("jspdf-autotable", () => ({ default: autoTable }));
const reportUtils = import("./report-utils");

describe("change report file generation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    createPdf.mockClear();
    autoTable.mockClear();
    pdfDocument.setFontSize.mockClear();
    pdfDocument.setFont.mockClear();
    pdfDocument.text.mockClear();
    pdfDocument.internal.pageSize.getWidth.mockReturnValue(600);
    pdfDocument.internal.pageSize.getHeight.mockReturnValue(297);
    pdfDocument.splitTextToSize.mockClear();
    pdfDocument.splitTextToSize.mockImplementation((text: string) => [text]);
    pdfDocument.addPage.mockClear();
    pdfDocument.save.mockClear();
  });

  it("sends the expected Excel filename, columns, and change values without a browser download", async () => {
    const { exportToExcel } = await reportUtils;
    const columns = [
      { header: "Change #", key: "changeNumber", width: 14 },
      { header: "Title", key: "title", width: 30 },
      { header: "Status", key: "status", width: 14 },
    ];
    const changes = [{
      changeNumber: "CHG-2026-042",
      title: "Database failover",
      status: "In Progress",
    }];
    const filters = [{ label: "Status", value: "In Progress" }];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      blob: async () => new Blob(["workbook"]),
    });
    vi.stubGlobal("fetch", fetchMock);

    const originalCreateObjectURL = Object.getOwnPropertyDescriptor(window.URL, "createObjectURL");
    const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(window.URL, "revokeObjectURL");
    const createObjectURL = vi.fn(() => "blob:change-report");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(window.URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(window.URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    let downloadedFilename: string | undefined;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloadedFilename = this.download;
    });

    try {
      await exportToExcel(changes, columns, "changes-report", filters);

      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0][0]).toBe("/api/report-exports/xlsx");
      const request = fetchMock.mock.calls[0][1] as RequestInit;
      expect(request.method).toBe("POST");
      expect(request.credentials).toBe("include");
      expect(JSON.parse(request.body as string)).toEqual({
        data: [{
          changeNumber: "CHG-2026-042",
          title: "Database failover",
          status: "In Progress",
        }],
        columns,
        filename: "changes-report",
        filters,
      });
      expect(createObjectURL).toHaveBeenCalledOnce();
      expect(downloadedFilename).toBe("changes-report.xlsx");
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:change-report");
    } finally {
      clickSpy.mockRestore();
      if (originalCreateObjectURL) {
        Object.defineProperty(window.URL, "createObjectURL", originalCreateObjectURL);
      } else {
        Reflect.deleteProperty(window.URL, "createObjectURL");
      }
      if (originalRevokeObjectURL) {
        Object.defineProperty(window.URL, "revokeObjectURL", originalRevokeObjectURL);
      } else {
        Reflect.deleteProperty(window.URL, "revokeObjectURL");
      }
    }
  });

  it.each([
    ["malformed JSON", "{not-json"],
    ["unsupported field keys", JSON.stringify(["changeNumber", "unknownField"])],
    ["duplicate field keys", JSON.stringify(["title", "title"])],
    ["empty field list", JSON.stringify([])],
    ["non-list JSON", JSON.stringify(null)],
  ])("uses the Excel field preset for %s saved data", async (_label, savedValue) => {
    const { CHANGE_REPORT_EXPORT_PRESETS, getSavedChangeReportExportFieldKeys } = await reportUtils;
    window.localStorage.setItem("change-report-export-fields:viewer-1", savedValue);

    expect(getSavedChangeReportExportFieldKeys("viewer-1")).toEqual(CHANGE_REPORT_EXPORT_PRESETS.Excel);
  });

  it("creates a PDF with the expected filename, headings, filters, and change values", async () => {
    const { exportToPDF } = await reportUtils;

    exportToPDF(
      [["CHG-2026-042", "Database failover", "In Progress", "Impact Payroll, Impact Reporting", "impact-hosting-server, IMP-01 — Impact Router, IMP-02 — Impact Switch"]],
      ["Change #", "Title", "Status", "Affected Services", "Affected Assets"],
      "Change Management Report",
      "changes-report",
      "landscape",
      [{ label: "Status", value: "In Progress" }],
    );

    expect(createPdf).toHaveBeenCalledWith({ orientation: "landscape" });
    expect(pdfDocument.text).toHaveBeenCalledWith("Change Management Report", 14, 15);
    expect(pdfDocument.text).toHaveBeenCalledWith("Applied filters", 14, 30);
    expect(pdfDocument.text).toHaveBeenCalledWith("Status: In Progress", 14, 36);
    expect(autoTable).toHaveBeenCalledWith(pdfDocument, expect.objectContaining({
      head: [["Change #", "Title", "Status", "Affected Services", "Affected Assets"]],
      body: [["CHG-2026-042", "Database failover", "In Progress", "Impact Payroll, Impact Reporting", "impact-hosting-server, IMP-01 — Impact Router, IMP-02 — Impact Switch"]],
      startY: 47,
    }));
    expect(pdfDocument.save).toHaveBeenCalledWith("changes-report.pdf");
  });

  it("uses a readable landscape layout and repeats Change # when every export field is selected", async () => {
    const {
      CHANGE_REPORT_EXPORT_FIELDS,
      getChangeReportPdfLayout,
      exportToPDF,
    } = await reportUtils;
    const fieldKeys = CHANGE_REPORT_EXPORT_FIELDS.map(field => field.key);
    const columns = CHANGE_REPORT_EXPORT_FIELDS.map(field => field.label);
    const row = fieldKeys.map(key => `Example ${key}`);
    const layout = getChangeReportPdfLayout(fieldKeys);

    exportToPDF(
      [row],
      columns,
      "Change Management Report",
      "changes-report",
      layout.orientation,
      [],
      layout.tableOptions,
    );

    expect(layout.orientation).toBe("landscape");
    expect(layout.tableOptions.horizontalPageBreak).toBe(true);
    expect(layout.tableOptions.horizontalPageBreakRepeat).toEqual([0]);
    const tableOptions = autoTable.mock.calls[0][1] as {
      head: string[][];
      body: string[][];
      horizontalPageBreak: boolean;
      horizontalPageBreakRepeat: number[];
      columnStyles: Record<string, { cellWidth: number }>;
    };
    expect(tableOptions.head).toEqual([columns]);
    expect(tableOptions.body).toEqual([row]);
    expect(tableOptions.horizontalPageBreak).toBe(true);
    expect(tableOptions.horizontalPageBreakRepeat).toEqual([0]);
    expect(tableOptions.columnStyles[0].cellWidth).toBeGreaterThan(0);
    expect(tableOptions.columnStyles[columns.length - 1].cellWidth).toBeGreaterThan(0);
    expect(createPdf).toHaveBeenCalledWith({ orientation: "landscape" });
  });

  it("keeps Change # on every horizontally split PDF even when it was not selected", async () => {
    const { getChangeReportPdfLayout } = await reportUtils;
    const layout = getChangeReportPdfLayout([
      "title",
      "requestedBy",
      "assignedTo",
      "affectedServices",
      "affectedAssets",
      "cabReviewResets",
      "scheduledEnd",
    ]);

    expect(layout.fieldKeys[0]).toBe("changeNumber");
    expect(layout.orientation).toBe("landscape");
    expect(layout.tableOptions.horizontalPageBreak).toBe(true);
    expect(layout.tableOptions.horizontalPageBreakRepeat).toEqual([0]);
  });

  it("repeats clear headings and keeps change values readable across table pages", async () => {
    const { exportToPDF } = await reportUtils;
    const rows = Array.from({ length: 80 }, (_, index) => [
      `CHG-2026-${String(index + 1).padStart(3, "0")}`,
      `Database maintenance change ${index + 1}`,
      "In Progress",
      "Payroll, Reporting, Identity services",
      "Primary database cluster, reporting replica, identity gateway",
    ]);
    const columns = ["Change #", "Title", "Status", "Affected Services", "Affected Assets"];

    exportToPDF(rows, columns, "Change Management Report", "changes-report", "landscape");

    const tableOptions = autoTable.mock.calls[0][1] as {
      head: string[][];
      body: string[][];
      showHead: string;
      rowPageBreak: string;
      margin: { top: number; right: number; bottom: number; left: number };
      headStyles: { fillColor: number[]; textColor: number[]; fontStyle: string };
      styles: { fontSize: number; overflow: string; cellPadding: number; valign: string };
    };
    expect(tableOptions.head).toEqual([columns]);
    expect(tableOptions.body).toEqual(rows);
    expect(tableOptions.showHead).toBe("everyPage");
    expect(tableOptions.rowPageBreak).toBe("avoid");
    expect(tableOptions.margin).toEqual({ top: 14, right: 14, bottom: 14, left: 14 });
    expect(tableOptions.headStyles).toEqual({
      fillColor: [55, 65, 81],
      textColor: [255, 255, 255],
      fontStyle: "bold",
    });
    expect(tableOptions.styles).toEqual({
      fontSize: 8,
      overflow: "linebreak",
      cellPadding: 2,
      valign: "top",
    });
    expect(pdfDocument.save).toHaveBeenCalledWith("changes-report.pdf");
  });

  it.each([
    ["portrait", 210, 297, 2],
    ["landscape", 297, 210, 3],
  ] as const)("paginates long filter summaries within %s page bounds and starts the table after them", async (
    orientation,
    pageWidth,
    pageHeight,
    continuationPages,
  ) => {
    const { exportToPDF } = await reportUtils;
    const wrappedLines = Array.from({ length: 120 }, (_, index) => `Search text line ${index + 1}`);
    pdfDocument.internal.pageSize.getWidth.mockReturnValue(pageWidth);
    pdfDocument.internal.pageSize.getHeight.mockReturnValue(pageHeight);
    pdfDocument.splitTextToSize.mockReturnValue(wrappedLines);

    exportToPDF(
      [["CHG-2026-042", "Database failover"]],
      ["Change #", "Title"],
      "Change Management Report",
      "changes-report",
      orientation,
      [{ label: "Search change #, title...", value: "a very long active search" }],
    );

    expect(createPdf).toHaveBeenCalledWith({ orientation });
    expect(pdfDocument.splitTextToSize).toHaveBeenCalledWith(expect.any(String), pageWidth - 28);
    expect(pdfDocument.addPage).toHaveBeenCalledTimes(continuationPages);
    const titleCalls = pdfDocument.text.mock.calls.filter(([text]) => text === "Change Management Report");
    expect(titleCalls).toHaveLength(continuationPages + 1);
    expect(titleCalls[0]).toEqual(["Change Management Report", 14, 15]);
    expect(titleCalls.slice(1)).toEqual(Array.from(
      { length: continuationPages },
      () => ["Change Management Report", 14, 9],
    ));
    const generatedDateCalls = pdfDocument.text.mock.calls.filter(([text]) =>
      typeof text === "string" && text.startsWith("Generated:"),
    );
    expect(generatedDateCalls).toHaveLength(continuationPages + 1);
    expect(generatedDateCalls[0].slice(1)).toEqual([14, 22]);
    expect(generatedDateCalls.slice(1)).toEqual(Array.from(
      { length: continuationPages },
      () => [generatedDateCalls[0][0], 14, 15],
    ));
    expect(pdfDocument.text.mock.calls.filter(([text]) => text === "Applied filters (continued)"))
      .toEqual(Array.from(
        { length: continuationPages },
        () => ["Applied filters (continued)", 14, 23],
      ));
    for (const line of wrappedLines) {
      const lineCall = pdfDocument.text.mock.calls.find(([text]) => text === line);
      expect(lineCall).toBeTruthy();
      expect(lineCall?.[1]).toBe(14);
      expect(lineCall?.[2]).toBeGreaterThanOrEqual(29);
      expect(lineCall?.[2]).toBeLessThanOrEqual(pageHeight - 14);
    }
    const lastFilterLineCall = pdfDocument.text.mock.calls.find(([text]) => text === wrappedLines.at(-1));
    const tableOptions = autoTable.mock.calls[0][1] as { startY: number; body: string[][] };
    expect(tableOptions.startY).toBeGreaterThan(lastFilterLineCall?.[2] as number);
    expect(tableOptions.startY).toBeLessThan(pageHeight - 35);
    expect(tableOptions.body).toEqual([["CHG-2026-042", "Database failover"]]);
  });

  it("keeps the compact table position when there are no active filters", async () => {
    const { exportToPDF } = await reportUtils;

    exportToPDF(
      [["CHG-2026-042", "Database failover"]],
      ["Change #", "Title"],
      "Change Management Report",
      "changes-report",
    );

    expect(pdfDocument.addPage).not.toHaveBeenCalled();
    expect(pdfDocument.text).toHaveBeenCalledWith("Change Management Report", 14, 15);
    expect(pdfDocument.text.mock.calls.find(([text]) =>
      typeof text === "string" && text.startsWith("Generated:"),
    )?.slice(1)).toEqual([14, 22]);
    expect(autoTable).toHaveBeenCalledWith(pdfDocument, expect.objectContaining({ startY: 30 }));
    expect(pdfDocument.text).not.toHaveBeenCalledWith("Applied filters", 14, 30);
  });

  it("shows the server error for a failed large download", async () => {
    const { exportLargeChangeReport } = await reportUtils;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ message: "Too many large report exports. Please try again in a minute." }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(exportLargeChangeReport(
      "Excel",
      { search: "", status: "all", type: "all", risk: "all", scheduledStartFrom: "", scheduledStartTo: "" },
      ["changeNumber"],
      new AbortController().signal,
    )).rejects.toThrow("Too many large report exports. Please try again in a minute.");
  });

  it("turns a failed large-file transfer into a clear retry message", async () => {
    const { exportLargeChangeReport } = await reportUtils;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(exportLargeChangeReport(
      "PDF",
      { search: "", status: "all", type: "all", risk: "all", scheduledStartFrom: "", scheduledStartTo: "" },
      ["changeNumber"],
      new AbortController().signal,
    )).rejects.toThrow("Could not download the PDF. Check your connection and retry.");
  });

  it("reports a blocked print copy before starting a server request", async () => {
    const { exportLargeChangeReport } = await reportUtils;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);

    try {
      await expect(exportLargeChangeReport(
        "Print",
        { search: "", status: "all", type: "all", risk: "all", scheduledStartFrom: "", scheduledStartTo: "" },
        ["changeNumber"],
        new AbortController().signal,
      )).rejects.toThrow("The browser blocked the print copy. Allow pop-ups and retry.");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
    }
  });
});
