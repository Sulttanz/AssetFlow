import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  CHANGE_REPORT_EXPORT_FIELDS,
  exportLargeChangeReport,
  exportToExcel,
  exportToPDF,
  formatDate,
  getChangeReportCabReviewResetValues,
} from "@/lib/report-utils";
import { CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD } from "@shared/change-report";
import ChangesReport from "./changes";

const { printMock, printConfig, authState } = vi.hoisted(() => ({
  printMock: vi.fn(),
  printConfig: {
    options: null as null | {
      pageStyle?: string;
      onAfterPrint?: (location?: string, error?: Error) => void;
      onPrintError?: (location: string, error: Error) => void;
    },
  },
  authState: { userId: "viewer-1" as string | null, permissions: [] as string[] },
}));

vi.mock("react-to-print", () => ({
  useReactToPrint: (options: typeof printConfig.options) => {
    printConfig.options = options;
    return printMock;
  },
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: authState.userId ? { id: authState.userId, permissions: authState.permissions } : null,
  }),
}));

vi.mock("@/lib/report-utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/report-utils")>();
  return {
    ...actual,
    exportToExcel: vi.fn(),
    exportToPDF: vi.fn(),
    exportLargeChangeReport: vi.fn(),
  };
});

function makeApproval(id: string, decision: string | null, removedAt: string | null = null) {
  return {
    id,
    changeId: "report-change-1",
    decision,
    removedAt,
    comments: null,
    approver: undefined,
  };
}

const globalSummary = {
  total: 51,
  draft: 1,
  submitted: 1,
  approved: 1,
  rejected: 1,
  inProgress: 1,
  completed: 1,
  emergency: 1,
};

const history = Array.from({ length: 51 }, (_, index) => ({
  id: `report-change-${index + 1}`,
  changeNumber: `CHG-${index + 1}`,
  title: index === 0 ? "Mixed CAB decisions" : `Report change ${index + 1}`,
  type: index === 0 || index === 50 ? "emergency" : "normal",
  status: index === 50 ? "completed" : index === 0 ? "draft" : "requested",
  priority: "medium",
  risk: "low",
  impactSummary: { services: [] as string[], assets: [] as string[] },
  createdAt: "2026-10-01T00:00:00.000Z",
  scheduledStart: `2026-10-${String((index % 5) + 1).padStart(2, "0")}T00:00:00.000Z`,
  approvals: index === 0
    ? [
      makeApproval("active-approved", "approved"),
      makeApproval("active-pending", "pending"),
      makeApproval("active-null", null),
    ]
    : index === 50 ? [makeApproval("last-page-null", null)] : [],
  removedApprovals: index === 0 ? [makeApproval("removed-pending", "pending", "2026-10-02T00:00:00.000Z")] : [],
  cabEscalationHistory: index === 0 ? [{
    escalatedAt: "2026-10-02T12:30:00.000Z",
    actorId: "manager-1",
    actorLabel: "CAB Manager",
    previousRisk: "low",
    resultingRisk: "high",
    previousType: "normal",
    resultingType: "emergency",
    previousReviewVersion: 1,
    reviewVersion: 2,
  }] : [],
  supersededCabDecisions: index === 0 ? [{
    approverLabel: "CAB Approver",
    decision: "approved",
    decidedAt: "2026-10-02T12:30:00.000Z",
    reviewVersion: 1,
  }] : [],
}));

function summaryValue(label: string) {
  const card = screen.getAllByText(label)
    .map(labelNode => labelNode.closest<HTMLElement>('[data-slot="card"]'))
    .find((candidate): candidate is HTMLElement => candidate !== null);
  if (!card) throw new Error(`Could not find summary card for ${label}`);
  return within(card).getByText(/^\d+$/).textContent;
}

describe("change report page", () => {
  let queryClient: QueryClient;
  let requests: string[];
  let reportRows: Array<Omit<typeof history[number], "scheduledStart" | "impactSummary" | "cabEscalationHistory" | "supersededCabDecisions"> & {
    scheduledStart?: string | null;
    impactSummary?: { services: string[]; assets: string[] };
    cabEscalationHistory?: typeof history[number]["cabEscalationHistory"];
    supersededCabDecisions?: typeof history[number]["supersededCabDecisions"];
  }>;
  let reportSummary: typeof globalSummary;
  let failExportPage: number | null;
  let exportPageTwoGate: Promise<void> | null;
  let onExportPageTwoRequest: (() => void) | null;
  let savedLayouts: Array<{
    id: string;
    name: string;
    fieldKeys: string[];
    createdAt: string;
    updatedAt: string;
    scope?: "personal" | "shared";
  }>;
  let sharedLayouts: Array<{
    id: string;
    name: string;
    fieldKeys: string[];
    createdAt: string;
    updatedAt: string;
    scope: "shared";
  }>;
  let savedPageSizes: Map<string, unknown>;
  let pageSizePatchGate: Promise<void> | null;
  let onPageSizePatchStarted: (() => void) | null;
  let failPageSizePatchCount: number;

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    authState.userId = "viewer-1";
    authState.permissions = [];
    window.localStorage.clear();
    requests = [];
    reportRows = history;
    reportSummary = globalSummary;
    failExportPage = null;
    exportPageTwoGate = null;
    onExportPageTwoRequest = null;
    savedLayouts = [];
    sharedLayouts = [];
    savedPageSizes = new Map();
    pageSizePatchGate = null;
    onPageSizePatchStarted = null;
    failPageSizePatchCount = 0;
    vi.mocked(exportToExcel).mockClear();
    vi.mocked(exportToPDF).mockClear();
    vi.mocked(exportLargeChangeReport).mockReset().mockResolvedValue(0);
    printMock.mockClear();
    printConfig.options = null;
    HTMLElement.prototype.hasPointerCapture = () => false;
    HTMLElement.prototype.setPointerCapture = () => {};
    HTMLElement.prototype.releasePointerCapture = () => {};
    HTMLElement.prototype.scrollIntoView = () => {};
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push(url);
      const method = init?.method ?? "GET";
      if (url === "/api/profile/preferences") {
        const userId = authState.userId ?? "";
        if (method === "GET") {
          return {
            ok: true,
            json: async () => ({
              themePreference: null,
              changeReportPageSize: savedPageSizes.get(userId) ?? null,
            }),
          };
        }
        if (method === "PATCH") {
          if (pageSizePatchGate) {
            onPageSizePatchStarted?.();
            await pageSizePatchGate;
          }
          if (failPageSizePatchCount > 0) {
            failPageSizePatchCount -= 1;
            return {
              ok: false,
              status: 503,
              json: async () => ({ message: "Preferences are temporarily unavailable." }),
              text: async (): Promise<string> => "Preferences are temporarily unavailable.",
            };
          }
          const inputPreference = JSON.parse(String(init?.body));
          savedPageSizes.set(userId, inputPreference.changeReportPageSize);
          return {
            ok: true,
            json: async () => ({
              themePreference: null,
              changeReportPageSize: inputPreference.changeReportPageSize,
            }),
          };
        }
      }
      const layoutPath = "/api/reports/changes/layouts";
      if (url === layoutPath && method === "GET") {
        return {
          ok: true,
          json: async () => [
            ...savedLayouts.map(layout => ({ ...layout, scope: layout.scope ?? "personal" })),
            ...sharedLayouts,
          ],
        };
      }
      if (url === layoutPath && method === "POST") {
        const inputLayout = JSON.parse(String(init?.body));
        const now = new Date().toISOString();
        const layout = {
          id: `saved-layout-${savedLayouts.length + 1}`,
          name: inputLayout.name,
          fieldKeys: inputLayout.fieldKeys,
          createdAt: now,
          updatedAt: now,
          scope: "personal" as const,
        };
        savedLayouts = [...savedLayouts, layout];
        return { ok: true, status: 201, json: async () => layout };
      }
      const layoutMatch = url.match(/^\/api\/reports\/changes\/layouts\/([^/]+)$/);
      if (layoutMatch && method === "PUT") {
        const inputLayout = JSON.parse(String(init?.body));
        const layout = savedLayouts.find(item => item.id === layoutMatch[1]);
        if (!layout) return { ok: false, status: 404, text: async (): Promise<string> => "Not found" };
        Object.assign(layout, inputLayout);
        return { ok: true, json: async () => layout };
      }
      if (layoutMatch && method === "DELETE") {
        savedLayouts = savedLayouts.filter(item => item.id !== layoutMatch[1]);
        return { ok: true, status: 204 };
      }
      const sharedLayoutPath = "/api/reports/changes/layouts/shared";
      if (url === sharedLayoutPath && method === "POST") {
        const inputLayout = JSON.parse(String(init?.body));
        const now = new Date().toISOString();
        const layout = {
          id: `shared-layout-${sharedLayouts.length + 1}`,
          name: inputLayout.name,
          fieldKeys: inputLayout.fieldKeys,
          createdAt: now,
          updatedAt: now,
          scope: "shared" as const,
        };
        sharedLayouts = [...sharedLayouts, layout];
        return { ok: true, status: 201, json: async () => layout };
      }
      const sharedLayoutMatch = url.match(/^\/api\/reports\/changes\/layouts\/shared\/([^/]+)$/);
      if (sharedLayoutMatch && method === "PUT") {
        const inputLayout = JSON.parse(String(init?.body));
        const layout = sharedLayouts.find(item => item.id === sharedLayoutMatch[1]);
        if (!layout) return { ok: false, status: 404, text: async (): Promise<string> => "Not found" };
        Object.assign(layout, inputLayout);
        return { ok: true, json: async () => layout };
      }
      if (sharedLayoutMatch && method === "DELETE") {
        sharedLayouts = sharedLayouts.filter(item => item.id !== sharedLayoutMatch[1]);
        return { ok: true, status: 204 };
      }
      const params = new URL(url, "http://report.test").searchParams;
      const status = params.get("status");
      const type = params.get("type");
      const risk = params.get("risk");
      const scheduledStartFrom = params.get("scheduledStartFrom");
      const scheduledStartTo = params.get("scheduledStartTo");
      const search = params.get("search")?.toLowerCase();
      const page = Number(params.get("page") || 1);
      const pageSize = Number(params.get("pageSize") || 50);
      if (pageSize === 100 && page === 2) {
        onExportPageTwoRequest?.();
        if (exportPageTwoGate) {
          const signal = init?.signal;
          const gate = exportPageTwoGate;
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              signal?.removeEventListener("abort", onAbort);
              reject(new DOMException("The operation was aborted.", "AbortError"));
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener("abort", onAbort, { once: true });
            gate.then(() => {
              signal?.removeEventListener("abort", onAbort);
              resolve();
            });
          });
        }
      }
      if (pageSize === 100 && page === failExportPage) {
        return {
          ok: false,
          status: 500,
          statusText: "Internal Server Error",
          text: async () => "Batch 2 could not be loaded",
        };
      }
      const matching = reportRows.filter(change =>
        (!status || status === "all" || change.status === status)
        && (!type || type === "all" || change.type === type)
        && (!risk || risk === "all" || change.risk === risk)
        && (!scheduledStartFrom || (!!change.scheduledStart && change.scheduledStart.slice(0, 10) >= scheduledStartFrom))
        && (!scheduledStartTo || (!!change.scheduledStart && change.scheduledStart.slice(0, 10) <= scheduledStartTo))
        && (!search || change.changeNumber.toLowerCase().includes(search) || change.title.toLowerCase().includes(search)),
      );
      if (params.get("exportSnapshot") === "true") {
        const changeIds = [...matching]
          .sort((left, right) => right.changeNumber.localeCompare(left.changeNumber))
          .slice(0, CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD)
          .map(change => change.id);
        return {
          ok: true,
          json: async () => ({ changeIds, total: matching.length }),
        };
      }
      const exportChangeIds = params.get("exportChangeIds");
      const cursorPaging = params.get("cursorPaging") === "true";
      let pageChanges = matching;
      if (exportChangeIds) {
        pageChanges = exportChangeIds.split(",")
          .map(id => reportRows.find(change => change.id === id))
          .filter((change): change is (typeof reportRows)[number] => !!change)
          .sort((left, right) => right.changeNumber.localeCompare(left.changeNumber));
      } else if (cursorPaging) {
        pageChanges = matching.sort((left, right) =>
          right.changeNumber.localeCompare(left.changeNumber),
        );
        const cursorChangeNumber = params.get("cursorChangeNumber");
        if (cursorChangeNumber) {
          pageChanges = pageChanges.filter(change => change.changeNumber.localeCompare(cursorChangeNumber) < 0);
        }
      } else {
        const offset = (page - 1) * pageSize;
        pageChanges = matching.slice(offset, offset + pageSize);
      }
      return {
        ok: true,
        json: async () => ({
          changes: pageChanges.slice(0, pageSize).map(({ approvals, removedApprovals, ...change }) => {
            const activeApprovals = approvals.filter(approval => !approval.removedAt);
            return {
              ...change,
              scheduledStart: change.scheduledStart ?? null,
              scheduledEnd: null,
              requestedByLabel: null,
              assignedToLabel: null,
              activeApprovalCount: activeApprovals.length,
              approvedCount: activeApprovals.filter(approval => approval.decision === "approved").length,
              pendingCount: activeApprovals.filter(approval =>
                !approval.decision || approval.decision === "pending",
              ).length,
            };
          }),
          total: matching.length,
          page,
          pageSize,
          summary: reportSummary,
        }),
      };
    }));
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  it("keeps summary cards global across pages and filters and displays null decisions as pending", async () => {
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Actual End" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Cancelled At" })).toBeTruthy();
    expect(summaryValue("Total")).toBe("51");
    expect(summaryValue("Draft")).toBe("1");
    expect(screen.getByText("1✓")).toBeTruthy();
    expect(screen.getByText("2 pending")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Report change 51")).toBeTruthy();
    expect(summaryValue("Total")).toBe("51");
    expect(screen.getByText("1 pending")).toBeTruthy();
    expect(requests.some(url => new URL(url, "http://report.test").searchParams.get("page") === "2")).toBe(true);

    await user.click(screen.getAllByRole("combobox").filter(element => element.getAttribute("aria-label") !== "Appearance")[0]);
    await user.click(screen.getByRole("option", { name: "Completed" }));
    expect(await screen.findByText("Report change 51")).toBeTruthy();
    expect(await screen.findByText((_, element) =>
      element?.tagName === "P" && element.textContent?.includes("1 matching changes") === true,
    )).toBeTruthy();
    expect(summaryValue("Total")).toBe("51");
    expect(summaryValue("Completed")).toBe("1");
    expect(requests.some(url => new URL(url, "http://report.test").searchParams.get("status") === "completed")).toBe(true);
  });

  it("returns to the last valid page when matching changes are removed", async () => {
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Report change 51")).toBeTruthy();
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();

    reportRows = history.slice(0, 42);
    reportSummary = { ...globalSummary, total: 42, completed: 0, emergency: 0 };
    await queryClient.invalidateQueries({ queryKey: ["/api/reports/changes"] });

    expect(await screen.findByText("Report change 42")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText("Page 1 of 1")).toBeTruthy();
      expect(screen.getByText((_, element) =>
        element?.tagName === "P" && element.textContent?.includes("Showing 1–42 of 42 matching changes") === true,
      )).toBeTruthy();
    });
    expect(screen.queryByText("Report change 51")).toBeNull();
    expect(summaryValue("Total")).toBe("42");
    expect(summaryValue("Completed")).toBe("0");
    expect(summaryValue("Emergency")).toBe("0");
    expect(requests.some(url => new URL(url, "http://report.test").searchParams.get("page") === "1")).toBe(true);
  });

  it("offers supported page sizes, updates ranges, and resets to page one when the size changes", async () => {
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    const pageSizeSelect = screen.getByRole("combobox", { name: "Rows per page" });
    await user.click(pageSizeSelect);
    for (const size of ["25", "50", "100"]) {
      expect(screen.getByRole("option", { name: size })).toBeTruthy();
    }
    await user.click(screen.getByRole("option", { name: "25" }));

    expect(await screen.findByText("Page 1 of 3")).toBeTruthy();
    expect(screen.getByText((_, element) =>
      element?.tagName === "P" && element.textContent?.includes("Showing 1–25 of 51 matching changes") === true,
    )).toBeTruthy();
    expect(requests.some(url => {
      const params = new URL(url, "http://report.test").searchParams;
      return params.get("page") === "1" && params.get("pageSize") === "25";
    })).toBe(true);
    expect(summaryValue("Total")).toBe("51");

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Report change 26")).toBeTruthy();
    expect(screen.getByText((_, element) =>
      element?.tagName === "P" && element.textContent?.includes("Showing 26–50 of 51 matching changes") === true,
    )).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Report change 51")).toBeTruthy();
    expect(screen.getByText("Page 3 of 3")).toBeTruthy();

    await user.click(pageSizeSelect);
    await user.click(screen.getByRole("option", { name: "100" }));
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    expect(screen.getByText("Page 1 of 1")).toBeTruthy();
    expect(screen.getByText((_, element) =>
      element?.tagName === "P" && element.textContent?.includes("Showing 1–51 of 51 matching changes") === true,
    )).toBeTruthy();
    expect(summaryValue("Total")).toBe("51");
    expect(requests.some(url => {
      const params = new URL(url, "http://report.test").searchParams;
      return params.get("page") === "1" && params.get("pageSize") === "100";
    })).toBe(true);
    await waitFor(() => expect(savedPageSizes.get("viewer-1")).toBe(100));
  });

  it("restores the saved page size from the account on a fresh report visit", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "Rows per page" }));
    await user.click(screen.getByRole("option", { name: "25" }));
    expect(await screen.findByText("Page 1 of 3")).toBeTruthy();
    await waitFor(() => expect(savedPageSizes.get("viewer-1")).toBe(25));

    window.localStorage.clear();
    unmount();
    queryClient.clear();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Page 1 of 3")).toBeTruthy();
    expect(requests.some(url => new URL(url, "http://report.test").searchParams.get("pageSize") === "25")).toBe(true);
  });

  it("keeps the report usable and retries the latest selected page size after a save failure", async () => {
    const user = userEvent.setup();
    failPageSizePatchCount = 2;
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    const pageSizeSelect = screen.getByRole("combobox", { name: "Rows per page" });
    await user.click(pageSizeSelect);
    await user.click(screen.getByRole("option", { name: "25" }));
    expect(await screen.findByRole("alert")).toBeTruthy();

    await user.click(pageSizeSelect);
    await user.click(screen.getByRole("option", { name: "100" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(pageSizeSelect.textContent).toContain("100");
    expect(await screen.findByText("Page 1 of 1")).toBeTruthy();
    expect(screen.getByText("Mixed CAB decisions")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry save" }));
    await waitFor(() => expect(savedPageSizes.get("viewer-1")).toBe(100));
    expect(screen.queryByRole("alert")).toBeNull();
    const savedPageSizeRequests = vi.mocked(fetch).mock.calls
      .filter(([, init]) => init?.method === "PATCH")
      .map(([, init]) => JSON.parse(String(init?.body)).changeReportPageSize);
    expect(savedPageSizeRequests).toEqual([25, 100, 100]);
  });

  it.each([10, 75, "invalid"])("uses the default page size for an unsupported account value: %s", async (savedValue) => {
    savedPageSizes.set("viewer-1", savedValue);
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    expect(requests.some(url => new URL(url, "http://report.test").searchParams.get("pageSize") === "50")).toBe(true);
  });

  it("keeps saved page sizes separate for different viewers", async () => {
    savedPageSizes.set("viewer-1", 25);
    savedPageSizes.set("viewer-2", 100);
    const { rerender } = render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Page 1 of 3")).toBeTruthy();
    authState.userId = "viewer-2";
    rerender(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Page 1 of 1")).toBeTruthy();
    expect(requests.some(url => new URL(url, "http://report.test").searchParams.get("pageSize") === "100")).toBe(true);
  });

  it("loads the signed-in account's choice when switching viewers", async () => {
    savedPageSizes.set("viewer-2", 100);
    const { rerender } = render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Page 1 of 2")).toBeTruthy();
    authState.userId = "viewer-2";
    rerender(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Page 1 of 1")).toBeTruthy();
    expect(screen.getByText("Page 1 of 1")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Rows per page" }).textContent).toContain("100");
    expect(requests.some(url => new URL(url, "http://report.test").searchParams.get("pageSize") === "100")).toBe(true);
  });

  it("does not send a queued page-size save under a different signed-in account", async () => {
    const user = userEvent.setup();
    savedPageSizes.set("viewer-2", 100);
    let releaseFirstSave!: () => void;
    pageSizePatchGate = new Promise<void>(resolve => { releaseFirstSave = resolve; });
    const firstSaveStarted = new Promise<void>(resolve => { onPageSizePatchStarted = resolve; });
    const { rerender } = render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    const pageSizeSelect = screen.getByRole("combobox", { name: "Rows per page" });
    await user.click(pageSizeSelect);
    await user.click(screen.getByRole("option", { name: "25" }));
    await firstSaveStarted;
    await user.click(pageSizeSelect);
    await user.click(screen.getByRole("option", { name: "50" }));

    authState.userId = "viewer-2";
    rerender(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Page 1 of 1")).toBeTruthy();
    releaseFirstSave();

    await waitFor(() => expect(savedPageSizes.get("viewer-1")).toBe(25));
    expect(savedPageSizes.get("viewer-2")).toBe(100);
  });

  it("filters scheduled start dates inclusively before pagination and can clear an empty result", async () => {
    const user = userEvent.setup();
    reportRows = [
      { ...history[0], id: "before", changeNumber: "DATE-0", title: "Before range", scheduledStart: "2026-10-01T23:59:59.999Z" },
      { ...history[1], id: "from-boundary", changeNumber: "DATE-1", title: "Start boundary", scheduledStart: "2026-10-02T00:00:00.000Z" },
      { ...history[2], id: "through-boundary", changeNumber: "DATE-2", title: "End boundary", scheduledStart: "2026-10-03T23:59:59.999Z" },
      { ...history[3], id: "after", changeNumber: "DATE-3", title: "After range", scheduledStart: "2026-10-04T00:00:00.000Z" },
    ];
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText("Before range")).toBeTruthy();
    await user.type(screen.getByLabelText("Scheduled start from"), "02-10-2026");
    await user.type(screen.getByLabelText("Scheduled start through"), "03-10-2026");

    expect(await screen.findByText("Start boundary")).toBeTruthy();
    expect(screen.queryByText("Before range")).toBeNull();
    expect(screen.queryByText("After range")).toBeNull();
    expect(screen.getByText("Page 1 of 1")).toBeTruthy();
    expect(screen.getByText((_, element) =>
      element?.tagName === "P" && element.textContent?.includes("Showing 1–2 of 2 matching changes") === true,
    )).toBeTruthy();
    expect(requests.some(url => {
      const params = new URL(url, "http://report.test").searchParams;
      return params.get("scheduledStartFrom") === "2026-10-02"
        && params.get("scheduledStartTo") === "2026-10-03";
    })).toBe(true);

    await user.clear(screen.getByLabelText("Scheduled start through"));
    await user.clear(screen.getByLabelText("Scheduled start from"));
    await user.type(screen.getByLabelText("Scheduled start from"), "05-10-2026");
    await waitFor(() => expect(screen.getByText("No changes match your filters.")).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("Before range")).toBeTruthy();
    expect((screen.getByLabelText("Scheduled start from") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Scheduled start through") as HTMLInputElement).value).toBe("");
  });

  it.each(["Excel", "PDF", "Print"])("loads every matching page with active filters for %s export", async (exportType) => {
    const user = userEvent.setup();
    reportRows = Array.from({ length: 251 }, (_, index) => ({
      id: `export-change-${index + 1}`,
      changeNumber: `EXP-${index + 1}`,
      title: `Export batch ${index + 1}`,
      type: "emergency",
      status: "completed",
      priority: "medium",
      risk: "high",
      createdAt: "2026-10-01T00:00:00.000Z",
      scheduledStart: "2026-10-02T12:00:00.000Z",
      approvals: [],
      removedApprovals: [],
    }));
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    // Await the initial query before changing filters. These are export tests;
    // date masking and individual keystrokes are covered by the input tests.
    expect(await screen.findByText("Export batch 1")).toBeTruthy();
    const searchInput = screen.getByPlaceholderText("Search change #, title...");
    fireEvent.change(searchInput, { target: { value: "Export batch" } });
    const activeFilters = ["Completed", "Emergency", "High"];
    const filterControls = screen.getAllByRole("combobox").filter(element => element.getAttribute("aria-label") !== "Appearance");
    for (let index = 0; index < activeFilters.length; index += 1) {
      await user.click(filterControls[index]);
      await user.click(screen.getByRole("option", { name: activeFilters[index] }));
    }
    fireEvent.change(screen.getByLabelText("Scheduled start from"), { target: { value: "01-10-2026" } });
    fireEvent.change(screen.getByLabelText("Scheduled start through"), { target: { value: "03-10-2026" } });
    const expectedFilterParams = {
      search: "Export batch",
      status: "completed",
      type: "emergency",
      risk: "high",
      scheduledStartFrom: "2026-10-01",
      scheduledStartTo: "2026-10-03",
    };
    const filterControlParams = new Set([
      "page", "pageSize", "cursorPaging", "exportSnapshot", "exportChangeIds", "cursorChangeNumber",
    ]);
    const filterEntries = (params: URLSearchParams): [string, string][] => {
      const entries: [string, string][] = [];
      params.forEach((value, key) => entries.push([key, value]));
      return entries
        .filter(([key]) => !filterControlParams.has(key))
        .sort(([left], [right]) => left.localeCompare(right));
    };
    let regularReportRequest: string | undefined;
    await waitFor(() => {
      regularReportRequest = requests.find(url => {
        const parsedUrl = new URL(url, "http://report.test");
        const params = parsedUrl.searchParams;
        return parsedUrl.pathname === "/api/reports/changes"
          && Object.entries(expectedFilterParams).every(([key, value]) => params.get(key) === value)
          && !params.has("exportSnapshot")
          && !params.has("exportChangeIds");
      });
      expect(regularReportRequest).toBeTruthy();
      expect(filterEntries(new URL(regularReportRequest!, "http://report.test").searchParams))
        .toEqual(Object.entries(expectedFilterParams).sort(([left], [right]) => left.localeCompare(right)));
    });
    // A recorded fetch is not proof that React Query committed its response.
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
      expect(screen.getByText("Export batch 1")).toBeTruthy();
    });
    requests = [];

    fireEvent.click(screen.getByText(exportType, { selector: "button" }));

    await waitFor(() => {
      if (exportType === "Excel") expect(exportToExcel).toHaveBeenCalled();
      if (exportType === "PDF") expect(exportToPDF).toHaveBeenCalled();
      if (exportType === "Print") {
        expect(printMock).toHaveBeenCalled();
        expect(screen.getByText((_, element) =>
          element?.tagName === "P" && element.textContent?.includes("Showing 251 of 251 matching changes") === true,
        )).toBeTruthy();
      } else {
        expect(screen.getByRole("status").textContent).toContain(`${exportType} report is ready.`);
      }
    });
    const exportRequests = requests.filter(url =>
      new URL(url, "http://report.test").searchParams.has("exportChangeIds"),
    );
    expect(exportRequests.map(url =>
      new URL(url, "http://report.test").searchParams.get("page"),
    )).toEqual(["1", "2", "3"]);
    for (const url of exportRequests) {
      const params = new URL(url, "http://report.test").searchParams;
      expect(params.get("cursorPaging")).toBe("true");
      expect(params.has("search")).toBe(false);
      expect(params.has("status")).toBe(false);
      expect(params.has("type")).toBe(false);
      expect(params.has("risk")).toBe(false);
      expect(params.has("scheduledStartFrom")).toBe(false);
      expect(params.has("scheduledStartTo")).toBe(false);
    }
    const snapshotRequest = requests.find(url =>
      new URL(url, "http://report.test").searchParams.get("exportSnapshot") === "true",
    );
    expect(snapshotRequest).toBeTruthy();
    const snapshotParams = new URL(snapshotRequest!, "http://report.test").searchParams;
    expect(filterEntries(snapshotParams))
      .toEqual(Object.entries(expectedFilterParams).sort(([left], [right]) => left.localeCompare(right)));

    if (exportType === "Excel") {
      expect(vi.mocked(exportToExcel).mock.calls[0][0]).toHaveLength(251);
      expect(vi.mocked(exportToExcel).mock.calls[0][2]).toBe("changes-report");
    }
    if (exportType === "Excel") {
      expect(vi.mocked(exportToExcel).mock.calls[0][3]).toEqual([
        { label: "Search change #, title...", value: "Export batch" },
        { label: "Status", value: "Completed" },
        { label: "Type", value: "Emergency" },
        { label: "Risk", value: "High" },
        { label: "Scheduled start from", value: "01-10-2026" },
        { label: "Scheduled start through", value: "03-10-2026" },
      ]);
    }
    if (exportType === "PDF") {
      expect(vi.mocked(exportToPDF).mock.calls[0][0]).toHaveLength(251);
      expect(vi.mocked(exportToPDF).mock.calls[0][2]).toBe("Change Management Report");
      expect(vi.mocked(exportToPDF).mock.calls[0][3]).toBe("changes-report");
      expect(vi.mocked(exportToPDF).mock.calls[0][5]).toEqual([
        { label: "Search change #, title...", value: "Export batch" },
        { label: "Status", value: "Completed" },
        { label: "Type", value: "Emergency" },
        { label: "Risk", value: "High" },
        { label: "Scheduled start from", value: "01-10-2026" },
        { label: "Scheduled start through", value: "03-10-2026" },
      ]);
    }
    if (exportType === "Print") {
      expect(screen.getByText("Applied filters")).toBeTruthy();
      expect(screen.getByText("Search change #, title...: Export batch")).toBeTruthy();
      expect(screen.getByText("Scheduled start through: 03-10-2026")).toBeTruthy();
    }
  });

  it.each(["Excel", "PDF", "Print"])("includes dated CAB reset details in %s exports", async exportType => {
    const user = userEvent.setup();
    reportRows = [history[0]];
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: exportType }));

    const expected = "02-10-2026 12:30:00 · Review 2 · Risk: low → high · Type: normal → emergency";
    const expectedDecision = "Review 1 · CAB Approver: approved · 02-10-2026 12:30:00";
    if (exportType === "Excel") {
      await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
      expect(vi.mocked(exportToExcel).mock.calls[0][0][0].cabReviewResets).toBe(expected);
      expect(vi.mocked(exportToExcel).mock.calls[0][0][0].supersededCabDecisions).toBe(expectedDecision);
    } else if (exportType === "PDF") {
      await waitFor(() => expect(exportToPDF).toHaveBeenCalledOnce());
      const [rows, headers] = vi.mocked(exportToPDF).mock.calls[0];
      expect(rows[0][headers.indexOf("CAB Review Resets")]).toBe(expected);
      expect(rows[0][headers.indexOf("Replaced CAB Decisions")]).toBe(expectedDecision);
    } else {
      await waitFor(() => expect(printMock).toHaveBeenCalledOnce());
      expect(screen.getByRole("columnheader", { name: "CAB Review Resets" })).toBeTruthy();
      expect(screen.getByText(expected)).toBeTruthy();
      expect(screen.getByRole("columnheader", { name: "Replaced CAB Decisions" })).toBeTruthy();
      expect(screen.getByText(expectedDecision)).toBeTruthy();
    }
  });

  it("prints every long CAB reset event in order and allows history to paginate", async () => {
    const user = userEvent.setup();
    const resetHistory = Array.from({ length: 18 }, (_, index) => ({
      escalatedAt: new Date(Date.UTC(2026, 9, 2, 12, index)).toISOString(),
      actorId: `manager-${index + 1}`,
      actorLabel: `Change Manager ${index + 1} with a long department title`,
      previousRisk: index === 0 ? "low" : "high",
      resultingRisk: index === 17 ? "critical" : "high",
      previousType: "normal",
      resultingType: index === 17 ? "emergency" : "normal",
      previousReviewVersion: index + 1,
      reviewVersion: index + 2,
    }));
    reportRows = [{ ...history[0], cabEscalationHistory: resetHistory }];
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printMock).toHaveBeenCalledOnce());

    const expectedLines = getChangeReportCabReviewResetValues({ cabEscalationHistory: resetHistory });
    const printedLines = screen.getAllByTestId("cab-reset-print-event").map(element => element.textContent);
    expect(printedLines).toEqual(expectedLines);
    expect(printedLines).toHaveLength(18);
    expect(printedLines[0]).toContain("Review 2");
    expect(printedLines[17]).toContain("Review 19");

    const pageStyle = printConfig.options?.pageStyle ?? "";
    expect(pageStyle).toContain("overflow: visible !important");
    expect(pageStyle).toContain("break-inside: auto !important");
    expect(pageStyle).toContain("break-inside: avoid-page");
    expect(pageStyle).toContain("display: table-header-group");
  });

  it("passes a long active search through to the PDF filter summary", async () => {
    const longSearch = "Database maintenance window ".repeat(20).trim();
    reportRows = [{ ...history[0], title: longSearch }];
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);

    expect(await screen.findByText(longSearch)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Search change #, title..."), {
      target: { value: longSearch },
    });
    await waitFor(() => {
      expect(requests.some(url =>
        new URL(url, "http://report.test").searchParams.get("search") === longSearch,
      )).toBe(true);
      expect(queryClient.isFetching()).toBe(0);
      expect(screen.getByText(longSearch)).toBeTruthy();
    });

    fireEvent.click(screen.getByText("PDF", { selector: "button" }));

    await waitFor(() => expect(exportToPDF).toHaveBeenCalledOnce());
    expect(vi.mocked(exportToPDF).mock.calls[0][5]).toEqual([
      { label: "Search change #, title...", value: longSearch },
    ]);
  });

  it.each(["Excel", "PDF", "Print"])("retains linked services and assets in the table and %s export", async exportType => {
    const services = "Impact Payroll, Impact Reporting";
    const assets = "impact-hosting-server, IMP-01 — Impact Router, IMP-02 — Impact Switch";
    reportRows = [{
      ...history[0],
      impactSummary: { services: services.split(", "), assets: assets.split(", ") },
    }];
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText(services)).toBeTruthy();
    expect(screen.getByText(assets)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: exportType }));
    if (exportType === "Excel") {
      await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
      expect(vi.mocked(exportToExcel).mock.calls[0][0]).toEqual([
        expect.objectContaining({ affectedServices: services, affectedAssets: assets }),
      ]);
    } else if (exportType === "PDF") {
      await waitFor(() => expect(exportToPDF).toHaveBeenCalledOnce());
      const [rows, headers] = vi.mocked(exportToPDF).mock.calls[0];
      expect(rows[0][headers.indexOf("Affected Services")]).toBe(services);
      expect(rows[0][headers.indexOf("Affected Assets")]).toBe(assets);
    } else {
      await waitFor(() => expect(printMock).toHaveBeenCalledOnce());
      const table = within(screen.getByRole("table"));
      expect(table.getByText(services)).toBeTruthy();
      expect(table.getByText(assets)).toBeTruthy();
    }
  });

  it.each(["Excel", "PDF", "Print"])("uses current linked names and tags for a later %s export", async exportType => {
    const oldServices = "Impact Payroll, Impact Reporting";
    const oldAssets = "impact-hosting-server, IMP-01 — Impact Router, IMP-02 — Impact Switch";
    const currentServices = "Renamed Impact Payroll, Renamed Impact Reporting";
    const currentAssets = "renamed-impact-hosting-server, NEW-IMP-01 — Renamed Impact Router, NEW-IMP-02 — Renamed Impact Switch";
    reportRows = [{
      ...history[0],
      impactSummary: { services: oldServices.split(", "), assets: oldAssets.split(", ") },
    }];
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText(oldServices)).toBeTruthy();
    expect(screen.getByText(oldAssets)).toBeTruthy();

    // Simulate a fresh export request after the linked records have been renamed.
    reportRows = [{
      ...reportRows[0],
      impactSummary: { services: currentServices.split(", "), assets: currentAssets.split(", ") },
    }];
    await userEvent.setup().click(screen.getByRole("button", { name: exportType }));

    if (exportType === "Excel") {
      await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
      const exported = vi.mocked(exportToExcel).mock.calls[0][0][0];
      expect(exported.affectedServices).toBe(currentServices);
      expect(exported.affectedAssets).toBe(currentAssets);
      expect(JSON.stringify(exported)).not.toContain(oldServices);
      expect(JSON.stringify(exported)).not.toContain(oldAssets);
    } else if (exportType === "PDF") {
      await waitFor(() => expect(exportToPDF).toHaveBeenCalledOnce());
      const [rows, headers] = vi.mocked(exportToPDF).mock.calls[0];
      const services = rows[0][headers.indexOf("Affected Services")];
      const assets = rows[0][headers.indexOf("Affected Assets")];
      expect(services).toBe(currentServices);
      expect(assets).toBe(currentAssets);
      expect(`${services} ${assets}`).not.toContain("Impact Payroll, Impact Reporting");
      expect(`${services} ${assets}`).not.toContain("IMP-01 — Impact Router");
    } else {
      await waitFor(() => expect(printMock).toHaveBeenCalledOnce());
      const printTable = within(screen.getByRole("table"));
      expect(printTable.getByText(currentServices)).toBeTruthy();
      expect(printTable.getByText(currentAssets)).toBeTruthy();
      expect(printTable.queryByText(oldServices)).toBeNull();
      expect(printTable.queryByText(oldAssets)).toBeNull();
    }
  });

  it.each(["Excel", "PDF", "Print"])("uses the chosen fields and order for %s", async (exportType) => {
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Choose export fields/ }));
    await user.click(screen.getByRole("button", { name: "PDF defaults" }));
    await user.click(screen.getByRole("button", { name: "Move Title down" }));
    await user.click(screen.getByRole("checkbox", { name: "Approvals" }));

    const expectedKeys = [
      "changeNumber", "type", "title", "status", "risk", "requestedBy",
      "affectedServices", "affectedAssets", "cabReviewResets", "supersededCabDecisions",
      "actualEnd", "cancelledAt", "createdAt", "approvals",
    ];
    const expectedLabels = [
      "Change #", "Type", "Title", "Status", "Risk", "Requested By",
      "Affected Services", "Affected Assets", "CAB Review Resets", "Replaced CAB Decisions",
      "Actual End", "Cancelled At", "Created", "Approvals",
    ];
    await user.click(screen.getByRole("button", { name: exportType }));

    if (exportType === "Excel") {
      await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
      expect(vi.mocked(exportToExcel).mock.calls[0][3]).toEqual([]);
      expect(vi.mocked(exportToExcel).mock.calls[0][1].map(column => column.key)).toEqual(expectedKeys);
      expect(vi.mocked(exportToExcel).mock.calls[0][1].map(column => column.header)).toEqual(expectedLabels);
      expect(vi.mocked(exportToExcel).mock.calls[0][2]).toBe("changes-report");
      expect(vi.mocked(exportToExcel).mock.calls[0][0][0]).toEqual({
        changeNumber: "CHG-9",
        type: "normal",
        title: "Report change 9",
        status: "requested",
        risk: "low",
        requestedBy: "N/A",
        affectedServices: "None",
        affectedAssets: "None",
        actualEnd: "N/A",
        cancelledAt: "N/A",
        createdAt: formatDate(history[8].createdAt),
        approvals: "None",
        cabReviewResets: "None",
        supersededCabDecisions: "None",
      });
    } else if (exportType === "PDF") {
      await waitFor(() => expect(exportToPDF).toHaveBeenCalledOnce());
      expect(vi.mocked(exportToPDF).mock.calls[0][5]).toEqual([]);
      expect(vi.mocked(exportToPDF).mock.calls[0][2]).toBe("Change Management Report");
      expect(vi.mocked(exportToPDF).mock.calls[0][3]).toBe("changes-report");
      expect(vi.mocked(exportToPDF).mock.calls[0][1]).toEqual(expectedLabels);
      expect(vi.mocked(exportToPDF).mock.calls[0][0][0]).toEqual([
        "CHG-9", "normal", "Report change 9", "requested", "low", "N/A",
        "None", "None", "None", "None", "N/A", "N/A", formatDate(history[8].createdAt), "None",
      ]);
    } else {
      await waitFor(() => expect(printMock).toHaveBeenCalledOnce());
      expect(screen.queryByText("Applied filters")).toBeNull();
      const table = screen.getByRole("table");
      expect(within(table).getAllByRole("columnheader").map(header => header.textContent)).toEqual(expectedLabels);
      expect(within(table).getAllByRole("cell").slice(0, expectedLabels.length).map(cell => cell.textContent)).toEqual([
        "CHG-9", "normal", "Report change 9", "requested", "low", "N/A",
        "None", "None", "None", "None", "N/A", "N/A", formatDate(history[8].createdAt), "None",
      ]);
    }
  });

  it("uses a landscape PDF with a repeated change identifier when all fields are selected", async () => {
    const user = userEvent.setup();
    const allFieldKeys = CHANGE_REPORT_EXPORT_FIELDS.map(field => field.key);
    window.localStorage.setItem(
      "change-report-export-fields:viewer-1",
      JSON.stringify(allFieldKeys),
    );
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(exportToPDF).toHaveBeenCalledOnce());

    const [rows, headers, , , orientation, , tableOptions] = vi.mocked(exportToPDF).mock.calls[0];
    expect(headers).toEqual(CHANGE_REPORT_EXPORT_FIELDS.map(field => field.label));
    expect(rows[0]).toHaveLength(CHANGE_REPORT_EXPORT_FIELDS.length);
    expect(orientation).toBe("landscape");
    expect(tableOptions).toMatchObject({
      horizontalPageBreak: true,
      horizontalPageBreakRepeat: [0],
    });
  });

  it("previews the selected columns and order without exporting or changing the saved selection", async () => {
    const user = userEvent.setup();
    const initialFieldKeys = ["title", "changeNumber"];
    window.localStorage.setItem(
      "change-report-export-fields:viewer-1",
      JSON.stringify(initialFieldKeys),
    );
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    const savedBeforePreview = window.localStorage.getItem("change-report-export-fields:viewer-1");

    await user.click(screen.getByRole("button", { name: /Choose export fields/ }));
    const preview = screen.getByRole("region", { name: "Selected export fields preview" });
    const getPreviewTable = () => within(preview).getByRole("table");
    const getHeaders = () => within(getPreviewTable()).getAllByRole("columnheader")
      .map(header => header.textContent);
    const getValues = () => within(getPreviewTable()).getAllByRole("cell")
      .map(cell => cell.textContent);

    expect(getHeaders()).toEqual(["Title", "Change #"]);
    expect(getValues()).toEqual(["Mixed CAB decisions", "CHG-1"]);
    expect(window.localStorage.getItem("change-report-export-fields:viewer-1")).toBe(savedBeforePreview);
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(exportToPDF).not.toHaveBeenCalled();
    expect(exportLargeChangeReport).not.toHaveBeenCalled();
    expect(printMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Move Change # up" }));
    expect(getHeaders()).toEqual(["Change #", "Title"]);
    await user.click(screen.getByRole("checkbox", { name: "Approvals" }));
    expect(getHeaders()).toEqual(["Change #", "Title", "Approvals"]);
    expect(getValues()).toEqual(["CHG-1", "Mixed CAB decisions", "1 approved, 2 pending"]);
    await user.click(screen.getByRole("checkbox", { name: "Title" }));
    expect(getHeaders()).toEqual(["Change #", "Approvals"]);
    expect(getValues()).toEqual(["CHG-1", "1 approved, 2 pending"]);
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(exportToPDF).not.toHaveBeenCalled();
    expect(exportLargeChangeReport).not.toHaveBeenCalled();
    expect(printMock).not.toHaveBeenCalled();
  });

  it("restores export fields for each viewer without sharing their choices", async () => {
    const user = userEvent.setup();
    const renderReport = () => render(
      <QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>,
    );
    const openFields = async () => {
      await user.click(screen.getByRole("button", { name: /Choose export fields/ }));
    };

    const firstViewer = renderReport();
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await openFields();
    await user.click(screen.getByRole("button", { name: "PDF defaults" }));
    await user.click(screen.getByRole("button", { name: "Move Title down" }));
    await user.click(screen.getByRole("checkbox", { name: "Approvals" }));
    await waitFor(() => expect(window.localStorage.getItem("change-report-export-fields:viewer-1")).toBe(
      JSON.stringify([
        "changeNumber", "type", "title", "status", "risk", "requestedBy",
        "affectedServices", "affectedAssets", "cabReviewResets", "supersededCabDecisions",
        "actualEnd", "cancelledAt", "createdAt", "approvals",
      ]),
    ));
    firstViewer.unmount();

    queryClient.clear();
    authState.userId = "viewer-2";
    const secondViewer = renderReport();
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await openFields();
    expect((screen.getByRole("checkbox", { name: "Assigned To" }) as HTMLButtonElement).getAttribute("data-state")).toBe("checked");
    expect((screen.getByRole("checkbox", { name: "Approvals" }) as HTMLButtonElement).getAttribute("data-state")).toBe("unchecked");
    await user.click(screen.getByRole("button", { name: "Print defaults" }));
    await waitFor(() => expect(window.localStorage.getItem("change-report-export-fields:viewer-2")).not.toBeNull());
    secondViewer.unmount();

    queryClient.clear();
    authState.userId = "viewer-1";
    const returningViewer = renderReport();
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await openFields();
    expect((screen.getByRole("checkbox", { name: "Approvals" }) as HTMLButtonElement).getAttribute("data-state")).toBe("checked");
    await user.click(screen.getByRole("button", { name: "Excel" }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
    expect(vi.mocked(exportToExcel).mock.calls[0][1].map(column => column.key)).toEqual([
      "changeNumber", "type", "title", "status", "risk", "requestedBy",
      "affectedServices", "affectedAssets", "cabReviewResets", "supersededCabDecisions",
      "actualEnd", "cancelledAt", "createdAt", "approvals",
    ]);
    returningViewer.unmount();
  });

  it("adopts export field changes from the same viewer and ignores other viewers", async () => {
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: /Choose export fields/ }));

    const savedForViewerOne = JSON.stringify(["title", "changeNumber"]);
    window.localStorage.setItem("change-report-export-fields:viewer-1", savedForViewerOne);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "change-report-export-fields:viewer-1",
        newValue: savedForViewerOne,
        storageArea: window.localStorage,
      }));
    });

    await waitFor(() => {
      expect((screen.getByRole("checkbox", { name: "Title" }) as HTMLButtonElement).getAttribute("data-state")).toBe("checked");
      expect((screen.getByRole("checkbox", { name: "Assigned To" }) as HTMLButtonElement).getAttribute("data-state")).toBe("unchecked");
    });

    const savedForViewerTwo = JSON.stringify(["status"]);
    window.localStorage.setItem("change-report-export-fields:viewer-2", savedForViewerTwo);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "change-report-export-fields:viewer-2",
        newValue: savedForViewerTwo,
        storageArea: window.localStorage,
      }));
    });

    expect((screen.getByRole("checkbox", { name: "Title" }) as HTMLButtonElement).getAttribute("data-state")).toBe("checked");
    expect((screen.getByRole("checkbox", { name: "Status" }) as HTMLButtonElement).getAttribute("data-state")).toBe("unchecked");
    expect(window.localStorage.getItem("change-report-export-fields:viewer-1")).toBe(savedForViewerOne);
    expect(window.localStorage.getItem("change-report-export-fields:viewer-2")).toBe(savedForViewerTwo);
  });

  it("saves a named field order and reuses it for Excel, PDF, and print", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      "change-report-export-fields:viewer-1",
      JSON.stringify(["changeNumber", "title"]),
    );
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Choose export fields/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Layout name" }), {
      target: { value: "CAB summary" },
    });
    await user.click(screen.getByRole("button", { name: "Move Title up" }));
    await user.click(screen.getByRole("button", { name: "Save new" }));
    await waitFor(() => expect(savedLayouts).toHaveLength(1));
    const layoutsUpdatedKey = "change-report-layouts-updated:viewer-1";
    const createdLayoutSignal = window.localStorage.getItem(layoutsUpdatedKey);
    expect(createdLayoutSignal).not.toBeNull();
    expect(savedLayouts[0].fieldKeys).toEqual(["title", "changeNumber"]);

    await user.click(screen.getByRole("combobox", { name: "Saved export layouts" }));
    await user.click(screen.getByRole("option", { name: "Current field selection" }));
    await user.click(screen.getByRole("button", { name: "PDF defaults" }));
    await user.click(screen.getByRole("combobox", { name: "Saved export layouts" }));
    await user.click(screen.getByRole("option", { name: "CAB summary" }));
    expect((screen.getByLabelText("Title") as HTMLButtonElement).getAttribute("data-state")).toBe("checked");
    expect((screen.getByLabelText("Change #") as HTMLButtonElement).getAttribute("data-state")).toBe("checked");

    await user.click(screen.getByRole("button", { name: /Choose export fields/ }));
    await user.click(screen.getByRole("button", { name: "Excel" }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
    expect(vi.mocked(exportToExcel).mock.calls[0][1].map(column => column.header)).toEqual(["Title", "Change #"]);

    await user.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(exportToPDF).toHaveBeenCalledOnce());
    expect(vi.mocked(exportToPDF).mock.calls[0][1]).toEqual(["Title", "Change #"]);

    await user.click(screen.getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printMock).toHaveBeenCalledOnce());
    expect(screen.getByRole("columnheader", { name: "Title" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Change #" })).toBeTruthy();
    await act(async () => printConfig.options?.onAfterPrint?.("", new Error("Printed")));

    await user.click(screen.getByRole("button", { name: /Choose export fields/ }));
    await user.clear(screen.getByRole("textbox", { name: "Layout name" }));
    await user.type(screen.getByRole("textbox", { name: "Layout name" }), "CAB review");
    await user.click(screen.getByRole("button", { name: "Update" }));
    await waitFor(() => expect(savedLayouts[0].name).toBe("CAB review"));
    const renamedLayoutSignal = window.localStorage.getItem(layoutsUpdatedKey);
    expect(renamedLayoutSignal).not.toBe(createdLayoutSignal);
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete layout" }));
    await waitFor(() => expect(savedLayouts).toHaveLength(0));
    expect(window.localStorage.getItem(layoutsUpdatedKey)).not.toBe(renamedLayoutSignal);
  }, 15_000);

  it("refreshes layouts after same-viewer tab signals and ignores other viewers", async () => {
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    const getLayoutsRequestCount = () => requests.filter(url =>
      url === "/api/reports/changes/layouts",
    ).length;
    await waitFor(() => expect(getLayoutsRequestCount()).toBe(1));

    savedLayouts = [{
      id: "saved-layout-cross-tab",
      name: "Updated from another tab",
      fieldKeys: ["changeNumber", "title"],
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-02T00:00:00.000Z",
    }];

    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "change-report-layouts-updated:viewer-2",
        newValue: "other-viewer-change",
        storageArea: window.localStorage,
      }));
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(getLayoutsRequestCount()).toBe(1);

    act(() => {
      window.dispatchEvent(new StorageEvent("storage", {
        key: "change-report-layouts-updated:viewer-1",
        newValue: "same-viewer-change",
        storageArea: window.localStorage,
      }));
    });
    await waitFor(() => expect(getLayoutsRequestCount()).toBe(2));

    await userEvent.setup().click(screen.getByRole("button", { name: /Choose export fields/ }));
    await userEvent.setup().click(screen.getByRole("combobox", { name: "Saved export layouts" }));
    expect(await screen.findByRole("option", { name: "Updated from another tab" })).toBeTruthy();
  });

  it("lets teammates choose shared layouts while limiting shared editing controls to administrators", async () => {
    const user = userEvent.setup();
    sharedLayouts = [{
      id: "shared-layout-cab",
      name: "Team CAB",
      fieldKeys: ["changeNumber", "title"],
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
      scope: "shared",
    }];

    const teammate = render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Choose export fields/ }));
    await user.click(screen.getByRole("combobox", { name: "Saved export layouts" }));
    await user.click(screen.getByRole("option", { name: "Shared · Team CAB" }));

    expect((screen.getByRole("checkbox", { name: "Change #" }) as HTMLButtonElement).getAttribute("data-state"))
      .toBe("checked");
    expect(screen.getByText("This layout is shared with the team. Only administrators can update or retire it."))
      .toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish to team" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Update shared" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retire shared" })).toBeNull();
    teammate.unmount();

    queryClient.clear();
    authState.permissions = ["system_admin"];
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Choose export fields/ }));
    await user.click(screen.getByRole("combobox", { name: "Saved export layouts" }));
    await user.click(screen.getByRole("option", { name: "Shared · Team CAB" }));

    expect(screen.getByRole("button", { name: "Publish to team" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Update shared" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retire shared" })).toBeTruthy();
    expect(screen.getByText(/Updates apply to everyone/)).toBeTruthy();
  });

  it.each(["Excel", "PDF", "Print"])(
    "keeps %s rows in snapshot order when matching and non-matching filters change between batches",
    async exportType => {
      const user = userEvent.setup();
      const initialRows = Array.from({ length: 250 }, (_, index) => ({
        id: `moving-change-${index + 1}`,
        changeNumber: `MOV-${String(index + 1).padStart(3, "0")}`,
        title: `Include change ${index + 1}`,
        type: "normal",
        status: "completed",
        priority: "medium",
        risk: "low",
        createdAt: new Date(Date.UTC(2026, 9, 1) - index * 60_000).toISOString(),
        approvals: [],
        removedApprovals: [],
      }));
      const initiallyNonMatching = {
        ...initialRows[0],
        id: "moving-change-outside",
        changeNumber: "MOV-OUTSIDE",
        title: "Outside search",
        type: "emergency",
        status: "draft",
        risk: "high",
      };
      reportRows = [...initialRows, initiallyNonMatching];

      let releasePageTwo!: () => void;
      exportPageTwoGate = new Promise<void>((resolve) => {
        releasePageTwo = resolve;
      });
      let pageTwoRequested!: () => void;
      const pageTwoRequest = new Promise<void>((resolve) => {
        pageTwoRequested = resolve;
      });
      onExportPageTwoRequest = pageTwoRequested;

      render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
      expect(await screen.findByText("Include change 1")).toBeTruthy();
      const searchInput = screen.getByPlaceholderText("Search change #, title...");
      fireEvent.change(searchInput, { target: { value: "Include change" } });
      await user.click(screen.getAllByRole("combobox").filter(element => element.getAttribute("aria-label") !== "Appearance")[0]);
      await user.click(screen.getByRole("option", { name: "Completed" }));
      await user.click(screen.getAllByRole("combobox").filter(element => element.getAttribute("aria-label") !== "Appearance")[1]);
      await user.click(screen.getByRole("option", { name: "Normal" }));
      await user.click(screen.getAllByRole("combobox").filter(element => element.getAttribute("aria-label") !== "Appearance")[2]);
      await user.click(screen.getByRole("option", { name: "Low" }));
      // The status, type and risk filters alone already produce 250 matches, so
      // the count can appear before the 300 ms search debounce fires. Wait until
      // the request carrying every filter has settled; otherwise the debounced
      // refetch can briefly disable export and swallow the click below.
      await waitFor(() => {
        expect(requests.some(url => {
          const params = new URL(url, "http://report.test").searchParams;
          return !params.has("exportSnapshot")
            && params.get("search") === "Include change"
            && params.get("status") === "completed"
            && params.get("type") === "normal"
            && params.get("risk") === "low";
        })).toBe(true);
        expect(screen.getByText((_, element) =>
          element?.tagName === "P" && element.textContent?.includes("250 matching changes") === true,
        )).toBeTruthy();
        expect(queryClient.isFetching()).toBe(0);
      });
      const exportButton = screen.getByRole("button", { name: exportType });
      expect(exportButton.hasAttribute("disabled")).toBe(false);
      await user.click(exportButton);
      await pageTwoRequest;

      reportRows = reportRows.map(change => {
        if (change.id === initialRows[0].id) return { ...change, status: "draft" };
        if (change.id === initialRows[100].id) return { ...change, changeNumber: "MOV-000" };
        if (change.id === initiallyNonMatching.id) {
          return { ...change, title: "Include change now matching", type: "normal", status: "completed", risk: "low" };
        }
        return change;
      });
      releasePageTwo();

      await waitFor(() => {
        if (exportType === "Excel") expect(exportToExcel).toHaveBeenCalledOnce();
        if (exportType === "PDF") expect(exportToPDF).toHaveBeenCalledOnce();
        if (exportType === "Print") expect(printMock).toHaveBeenCalledOnce();
      });

      const snapshotRows = [...initialRows].reverse();
      const expectedNumbers = snapshotRows.map(change =>
        change.id === initialRows[100].id ? "MOV-000" : change.changeNumber,
      );
      let exportedNumbers: string[];
      let exportedTitles: string[];
      if (exportType === "Excel") {
        const rows = vi.mocked(exportToExcel).mock.calls[0][0];
        exportedNumbers = rows.map(change => change.changeNumber);
        exportedTitles = rows.map(change => change.title);
      } else if (exportType === "PDF") {
        const [rows, headers] = vi.mocked(exportToPDF).mock.calls[0];
        const numberIndex = headers.indexOf("Change #");
        const titleIndex = headers.indexOf("Title");
        expect(numberIndex).toBeGreaterThanOrEqual(0);
        expect(titleIndex).toBeGreaterThanOrEqual(0);
        exportedNumbers = rows.map(row => row[numberIndex]);
        exportedTitles = rows.map(row => row[titleIndex]);
      } else {
        const table = within(screen.getByRole("table"));
        const headers = table.getAllByRole("columnheader").map(header => header.textContent?.trim());
        const numberIndex = headers.indexOf("Change #");
        const titleIndex = headers.indexOf("Title");
        expect(numberIndex).toBeGreaterThanOrEqual(0);
        expect(titleIndex).toBeGreaterThanOrEqual(0);
        const rows = table.getAllByRole("row").slice(1);
        exportedNumbers = rows.map(row => within(row).getAllByRole("cell")[numberIndex].textContent?.trim() ?? "");
        exportedTitles = rows.map(row => within(row).getAllByRole("cell")[titleIndex].textContent?.trim() ?? "");
      }

      expect(exportedNumbers).toHaveLength(initialRows.length);
      expect(new Set(exportedNumbers).size).toBe(initialRows.length);
      expect(new Set(exportedNumbers)).toEqual(new Set(expectedNumbers));
      expect(exportedNumbers).not.toContain(initiallyNonMatching.changeNumber);
      expect(exportedTitles).toEqual(snapshotRows.map(change => change.title));
      expect(exportedNumbers[initialRows.length - 1 - 100]).toBe("MOV-000");
      if (exportType === "Excel") {
        expect(vi.mocked(exportToExcel).mock.calls[0][0].find(change =>
          change.changeNumber === initialRows[0].changeNumber,
        )?.status).toBe("draft");
      }
  }, 15_000);

  it.each(["Excel", "PDF", "Print"])("keeps the captured filters and matching rows when controls change during %s export", async exportType => {
    const user = userEvent.setup();
    const capturedRows = Array.from({ length: 250 }, (_, index) => ({
      id: `captured-filter-change-${index + 1}`,
      changeNumber: `CAP-${String(index + 1).padStart(3, "0")}`,
      title: `Captured export row ${index + 1}`,
      type: "normal",
      status: "completed",
      priority: "medium",
      risk: "low",
      createdAt: "2026-10-01T00:00:00.000Z",
      approvals: [],
      removedApprovals: [],
    }));
    const newlyMatchingRow = {
      ...capturedRows[0],
      id: "edited-filter-change",
      changeNumber: "EDIT-001",
      title: "Edited export row",
      status: "draft",
    };
    reportRows = [...capturedRows, newlyMatchingRow];

    let releasePageTwo!: () => void;
    exportPageTwoGate = new Promise<void>(resolve => {
      releasePageTwo = resolve;
    });
    let pageTwoRequested!: () => void;
    const pageTwoRequest = new Promise<void>(resolve => {
      pageTwoRequested = resolve;
    });
    onExportPageTwoRequest = pageTwoRequested;

    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Captured export row 1")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("Search change #, title..."), {
      target: { value: "Captured export" },
    });
    const statusControl = screen.getAllByRole("combobox")
      .filter(element => element.getAttribute("aria-label") !== "Appearance")[0];
    await user.click(statusControl);
    await user.click(screen.getByRole("option", { name: "Completed" }));
    await waitFor(() => {
      expect(requests.some(url => {
        const params = new URL(url, "http://report.test").searchParams;
        return params.get("search") === "Captured export" && params.get("status") === "completed";
      })).toBe(true);
      expect(screen.getByText((_, element) =>
        element?.tagName === "P" && element.textContent?.includes("250 matching changes") === true,
      )).toBeTruthy();
      expect(queryClient.isFetching()).toBe(0);
    });

    await user.click(screen.getByRole("button", { name: exportType }));
    await pageTwoRequest;

    fireEvent.change(screen.getByPlaceholderText("Search change #, title..."), {
      target: { value: "Edited export" },
    });
    await user.click(statusControl);
    await user.click(screen.getByRole("option", { name: "Draft" }));
    expect(await screen.findByText("Edited export row")).toBeTruthy();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    releasePageTwo();
    await waitFor(() => {
      if (exportType === "Excel") expect(exportToExcel).toHaveBeenCalledOnce();
      if (exportType === "PDF") expect(exportToPDF).toHaveBeenCalledOnce();
      if (exportType === "Print") expect(printMock).toHaveBeenCalledOnce();
    });

    const expectedFilters = [
      { label: "Search change #, title...", value: "Captured export" },
      { label: "Status", value: "Completed" },
    ];
    const expectedTitles = capturedRows.map(change => change.title);
    if (exportType === "Excel") {
      const [rows, , , filters] = vi.mocked(exportToExcel).mock.calls[0];
      expect(filters).toEqual(expectedFilters);
      expect(rows.map(row => row.title)).toEqual(expectedTitles.slice().reverse());
    } else if (exportType === "PDF") {
      const [rows, headers, , , , filters] = vi.mocked(exportToPDF).mock.calls[0];
      expect(filters).toEqual(expectedFilters);
      const titleIndex = headers.indexOf("Title");
      expect(titleIndex).toBeGreaterThanOrEqual(0);
      expect(rows.map(row => row[titleIndex])).toEqual(expectedTitles.slice().reverse());
    } else {
      expect(screen.getByText("Applied filters")).toBeTruthy();
      expect(screen.getByText("Search change #, title...: Captured export")).toBeTruthy();
      expect(screen.getByText("Status: Completed")).toBeTruthy();
      expect(screen.queryByText("Search change #, title...: Edited export")).toBeNull();
      expect(screen.queryByText("Status: Draft")).toBeNull();
      expect(screen.getAllByText(/Captured export row \d+/)).toHaveLength(capturedRows.length);
      expect(screen.queryByText("Edited export row")).toBeNull();
    }
  }, 10_000);

  it("continues exporting without gaps when the last loaded change is deleted", async () => {
    const user = userEvent.setup();
    const initialRows = Array.from({ length: 201 }, (_, index) => ({
      id: `cursor-delete-change-${index + 1}`,
      changeNumber: `CUR-${String(index + 1).padStart(3, "0")}`,
      title: `Cursor delete change ${index + 1}`,
      type: "normal",
      status: "completed",
      priority: "medium",
      risk: "low",
      createdAt: new Date(Date.UTC(2026, 9, 1) - index * 60_000).toISOString(),
      approvals: [],
      removedApprovals: [],
    }));
    reportRows = [...initialRows];
    let deletedCursorNumber: string | undefined;
    onExportPageTwoRequest = () => {
      deletedCursorNumber = reportRows.find(change => change.changeNumber === "CUR-102")?.changeNumber;
      reportRows = reportRows.filter(change => change.changeNumber !== "CUR-102");
    };

    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Cursor delete change 1")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Excel" }));

    await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
    expect(deletedCursorNumber).toBe("CUR-102");
    const exportedNumbers = vi.mocked(exportToExcel).mock.calls[0][0].map(change => change.changeNumber);
    expect(new Set(exportedNumbers).size).toBe(exportedNumbers.length);

    const remainingNumbers = reportRows.map(change => change.changeNumber);
    expect(exportedNumbers).toEqual(expect.arrayContaining(remainingNumbers));
    for (const changeNumber of remainingNumbers) {
      expect(exportedNumbers.filter(number => number === changeNumber)).toHaveLength(1);
    }
  });

  it("shows batch progress and blocks other export actions until loading finishes", async () => {
    const user = userEvent.setup();
    reportRows = Array.from({ length: 251 }, (_, index) => ({
      id: `progress-change-${index + 1}`,
      changeNumber: `PROG-${index + 1}`,
      title: `Progress change ${index + 1}`,
      type: "normal",
      status: "completed",
      priority: "medium",
      risk: "low",
      createdAt: "2026-10-01T00:00:00.000Z",
      approvals: [],
      removedApprovals: [],
    }));

    let releasePageTwo!: () => void;
    exportPageTwoGate = new Promise<void>((resolve) => {
      releasePageTwo = resolve;
    });
    let pageTwoRequested!: () => void;
    const pageTwoRequest = new Promise<void>((resolve) => {
      pageTwoRequested = resolve;
    });
    onExportPageTwoRequest = pageTwoRequested;

    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Progress change 1")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Excel" }));
    await pageTwoRequest;
    expect(screen.getByText(/Excel report: loaded 100 of 251 matching changes \(batch 1 of 3\)/)).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Excel report loading progress" }).getAttribute("value")).toBe("100");
    expect(screen.getByRole("button", { name: "Excel" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "PDF" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Print" }).hasAttribute("disabled")).toBe(true);

    releasePageTwo();
    await waitFor(() => expect(exportToExcel).toHaveBeenCalled());
    expect(await screen.findByText("Excel report is ready.")).toBeTruthy();

    let releaseNextPage!: () => void;
    exportPageTwoGate = new Promise<void>((resolve) => {
      releaseNextPage = resolve;
    });
    let nextPageRequested!: () => void;
    const nextPageRequest = new Promise<void>((resolve) => {
      nextPageRequested = resolve;
    });
    onExportPageTwoRequest = nextPageRequested;
    await user.click(screen.getByRole("button", { name: "PDF" }));
    await nextPageRequest;
    expect(screen.getByRole("status").textContent).toContain("PDF report: loaded 100 of 251 matching changes");
    expect(screen.queryByText("Excel report is ready.")).toBeNull();

    releaseNextPage();
    await waitFor(() => expect(exportToPDF).toHaveBeenCalled());
    expect(await screen.findByText("PDF report is ready.")).toBeTruthy();
  });

  it.each(["Excel", "PDF", "Print"])("cancels a loading %s export and allows a later export", async (exportType) => {
    const user = userEvent.setup();
    reportRows = Array.from({ length: 251 }, (_, index) => ({
      id: `cancel-change-${index + 1}`,
      changeNumber: `CANCEL-${index + 1}`,
      title: `Cancel change ${index + 1}`,
      type: "normal",
      status: "completed",
      priority: "medium",
      risk: "low",
      createdAt: "2026-10-01T00:00:00.000Z",
      approvals: [],
      removedApprovals: [],
    }));

    let pageTwoRequested!: () => void;
    const pageTwoRequest = new Promise<void>((resolve) => {
      pageTwoRequested = resolve;
    });
    let releasePageTwo!: () => void;
    exportPageTwoGate = new Promise<void>(resolve => {
      releasePageTwo = resolve;
    });
    onExportPageTwoRequest = pageTwoRequested;

    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Cancel change 1")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: exportType }));
    await pageTwoRequest;

    expect(screen.getByRole("button", { name: "Cancel export" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel export" }));

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel export" })).toBeNull();
    await act(async () => {
      releasePageTwo();
      await Promise.resolve();
    });
    expect(screen.queryByText(`${exportType} report is ready.`)).toBeNull();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(exportToPDF).not.toHaveBeenCalled();
    expect(printMock).not.toHaveBeenCalled();
    expect(requests.filter(url =>
      new URL(url, "http://report.test").searchParams.has("exportChangeIds"),
    ).map(url => new URL(url, "http://report.test").searchParams.get("page"))).toEqual(["1", "2"]);

    exportPageTwoGate = null;
    await user.click(screen.getByRole("button", { name: exportType }));
    await waitFor(() => {
      if (exportType === "Excel") expect(exportToExcel).toHaveBeenCalledOnce();
      if (exportType === "PDF") expect(exportToPDF).toHaveBeenCalledOnce();
      if (exportType === "Print") expect(printMock).toHaveBeenCalledOnce();
    });
  });

  it.each(["Excel", "PDF"])("does not offer cancellation while the %s file is being created", async exportType => {
    const user = userEvent.setup();
    let finishExcelGeneration!: () => void;
    if (exportType === "Excel") {
      vi.mocked(exportToExcel).mockImplementationOnce(() => new Promise<void>(resolve => {
        finishExcelGeneration = resolve;
      }));
    } else {
      vi.mocked(exportToPDF).mockImplementationOnce(() => {
        expect(screen.queryByRole("button", { name: "Cancel export" })).toBeNull();
        expect(screen.getByRole("status").textContent).toContain("cancellation is unavailable");
      });
    }

    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: exportType }));

    if (exportType === "Excel") {
      expect(await screen.findByText(/Excel report: creating the file/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Cancel export" })).toBeNull();
      expect(screen.getByRole("button", { name: "Excel" }).hasAttribute("disabled")).toBe(true);
      expect(exportToExcel).toHaveBeenCalledOnce();
      finishExcelGeneration();
    }

    expect(await screen.findByText(`${exportType} report is ready.`)).toBeTruthy();
    if (exportType === "PDF") expect(exportToPDF).toHaveBeenCalledOnce();
  });

  it.each(["Excel", "PDF", "Print"])("retries %s with the original filters after controls change", async (exportType) => {
    const user = userEvent.setup();
    const capturedRows = Array.from({ length: 251 }, (_, index) => ({
      id: `retry-change-${index + 1}`,
      changeNumber: `RETRY-${index + 1}`,
      title: `Retry cohort row ${index + 1}`,
      type: "emergency",
      status: "completed",
      priority: "medium",
      risk: "high",
      createdAt: "2026-10-02T00:00:00.000Z",
      scheduledStart: "2026-10-02T00:00:00.000Z",
      approvals: [],
      removedApprovals: [],
    }));
    const editedControlsOnlyRow = {
      ...capturedRows[0],
      id: "edited-controls-only",
      changeNumber: "EDIT-001",
      title: "Edited controls only row",
      type: "normal",
      status: "draft",
      risk: "low",
      scheduledStart: "2026-12-01T00:00:00.000Z",
    };
    reportRows = [...capturedRows, editedControlsOnlyRow];
    failExportPage = 2;

    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Retry cohort row 1")).toBeTruthy();
    const searchInput = screen.getByPlaceholderText("Search change #, title...");
    fireEvent.change(searchInput, { target: { value: "Retry cohort" } });
    const filterSelects = () => screen.getAllByRole("combobox").filter(element =>
      element.getAttribute("aria-label") !== "Appearance"
      && element.getAttribute("aria-label") !== "Rows per page",
    );
    const chooseFilter = async (index: number, option: string) => {
      await user.click(filterSelects()[index]);
      await user.click(screen.getByRole("option", { name: option }));
    };
    await chooseFilter(0, "Completed");
    await chooseFilter(1, "Emergency");
    await chooseFilter(2, "High");
    fireEvent.change(screen.getByLabelText("Scheduled start from"), { target: { value: "2026-10-01" } });
    fireEvent.change(screen.getByLabelText("Scheduled start through"), { target: { value: "2026-10-03" } });
    const capturedQueryMatches = (url: string) => {
      const params = new URL(url, "http://report.test").searchParams;
      return params.get("search") === "Retry cohort"
        && params.get("status") === "completed"
        && params.get("type") === "emergency"
        && params.get("risk") === "high"
        && params.get("scheduledStartFrom") === "2026-10-01"
        && params.get("scheduledStartTo") === "2026-10-03";
    };
    await waitFor(() => {
      expect(requests.some(capturedQueryMatches)).toBe(true);
      expect(screen.getByText((_, element) =>
        element?.tagName === "P" && element.textContent?.includes("251 matching changes") === true,
      )).toBeTruthy();
      expect(queryClient.isFetching()).toBe(0);
    });
    requests = [];

    await user.click(screen.getByRole("button", { name: exportType }));
    const errorNotice = await screen.findByRole("alert");
    expect(errorNotice.textContent).toContain(`${exportType} report failed: 500: Batch 2 could not be loaded`);
    expect(within(errorNotice).getByRole("button", { name: `Retry ${exportType}` })).toBeTruthy();
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(exportToPDF).not.toHaveBeenCalled();
    expect(printMock).not.toHaveBeenCalled();
    for (const url of requests) {
      const params = new URL(url, "http://report.test").searchParams;
      if (params.get("exportSnapshot") === "true") {
        expect(capturedQueryMatches(url)).toBe(true);
      }
      if (params.has("exportChangeIds")) {
        expect(params.get("pageSize")).toBe("100");
        expect(params.has("search")).toBe(false);
      }
    }

    fireEvent.change(searchInput, { target: { value: "Edited controls only" } });
    await chooseFilter(0, "Draft");
    await chooseFilter(1, "Normal");
    await chooseFilter(2, "Low");
    fireEvent.change(screen.getByLabelText("Scheduled start from"), { target: { value: "2026-11-20" } });
    fireEvent.change(screen.getByLabelText("Scheduled start through"), { target: { value: "2026-12-31" } });
    expect(await screen.findByText("Edited controls only row")).toBeTruthy();
    await waitFor(() => {
      expect(requests.some(url => {
        const params = new URL(url, "http://report.test").searchParams;
        return params.get("search") === "Edited controls only"
          && params.get("status") === "draft"
          && params.get("type") === "normal"
          && params.get("risk") === "low"
          && params.get("scheduledStartFrom") === "2026-11-20"
          && params.get("scheduledStartTo") === "2026-12-31";
      })).toBe(true);
      expect(queryClient.isFetching()).toBe(0);
    });

    const retryStartIndex = requests.length;
    failExportPage = null;
    await user.click(screen.getByRole("button", { name: `Retry ${exportType}` }));
    await waitFor(() => {
      if (exportType === "Excel") expect(exportToExcel).toHaveBeenCalled();
      if (exportType === "PDF") expect(exportToPDF).toHaveBeenCalled();
      if (exportType === "Print") expect(printMock).toHaveBeenCalled();
    });
    expect(screen.queryByRole("alert")).toBeNull();
    const retrySnapshot = requests.slice(retryStartIndex).find(url =>
      new URL(url, "http://report.test").searchParams.get("exportSnapshot") === "true",
    );
    expect(retrySnapshot).toBeTruthy();
    expect(capturedQueryMatches(retrySnapshot!)).toBe(true);
    const retryRequests = requests.filter(url =>
      new URL(url, "http://report.test").searchParams.has("exportChangeIds"),
    );
    expect(retryRequests.map(url =>
      new URL(url, "http://report.test").searchParams.get("page"),
    )).toEqual(["1", "2", "1", "2", "3"]);
    for (const url of retryRequests.slice(2)) {
      expect(new URL(url, "http://report.test").searchParams.has("search")).toBe(false);
    }

    const retriedIds = retryRequests.slice(2).flatMap(url =>
      new URL(url, "http://report.test").searchParams.get("exportChangeIds")?.split(",") ?? [],
    );
    expect(new Set(retriedIds)).toEqual(new Set(capturedRows.map(change => change.id)));
    expect(retriedIds).not.toContain(editedControlsOnlyRow.id);
    const expectedFilters = [
      { label: "Search change #, title...", value: "Retry cohort" },
      { label: "Status", value: "Completed" },
      { label: "Type", value: "Emergency" },
      { label: "Risk", value: "High" },
      { label: "Scheduled start from", value: formatDate("2026-10-01") },
      { label: "Scheduled start through", value: formatDate("2026-10-03") },
    ];
    const expectedTitles = capturedRows.map(change => change.title);
    if (exportType === "Excel") {
      const [rows, , , filters] = vi.mocked(exportToExcel).mock.calls[0];
      expect(filters).toEqual(expectedFilters);
      expect(new Set(rows.map(row => row.title))).toEqual(new Set(expectedTitles));
    } else if (exportType === "PDF") {
      const [rows, headers, , , , filters] = vi.mocked(exportToPDF).mock.calls[0];
      expect(filters).toEqual(expectedFilters);
      const titleIndex = headers.indexOf("Title");
      expect(titleIndex).toBeGreaterThanOrEqual(0);
      expect(new Set(rows.map(row => row[titleIndex]))).toEqual(new Set(expectedTitles));
    } else {
      expect(screen.getByText("Applied filters")).toBeTruthy();
      expect(screen.getByText("Search change #, title...: Retry cohort")).toBeTruthy();
      expect(screen.getByText("Status: Completed")).toBeTruthy();
      expect(screen.getByText("Type: Emergency")).toBeTruthy();
      expect(screen.getByText("Risk: High")).toBeTruthy();
      expect(screen.getByText(`Scheduled start from: ${formatDate("2026-10-01")}`)).toBeTruthy();
      expect(screen.getByText(`Scheduled start through: ${formatDate("2026-10-03")}`)).toBeTruthy();
      expect(screen.getAllByText(/Retry cohort row \d+/)).toHaveLength(capturedRows.length);
      expect(screen.queryByText("Edited controls only row")).toBeNull();
    }
  });

  it.each(["Excel", "PDF"])("shows a retry when %s generation fails after all rows load", async exportType => {
    const user = userEvent.setup();
    const generationError = new Error(`${exportType} generation failed.`);
    if (exportType === "Excel") {
      vi.mocked(exportToExcel).mockRejectedValueOnce(generationError);
    } else {
      vi.mocked(exportToPDF).mockImplementationOnce(() => {
        throw generationError;
      });
    }

    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: exportType }));

    const errorNotice = await screen.findByRole("alert");
    expect(errorNotice.textContent).toContain(`${exportType} report failed: ${generationError.message}`);
    expect(within(errorNotice).getByRole("button", { name: `Retry ${exportType}` })).toBeTruthy();
    expect(screen.queryByText(`${exportType} report is ready.`)).toBeNull();
    expect(requests.some(url =>
      new URL(url, "http://report.test").searchParams.has("exportChangeIds"),
    )).toBe(true);

    await user.click(within(errorNotice).getByRole("button", { name: `Retry ${exportType}` }));
    await waitFor(() => {
      if (exportType === "Excel") expect(exportToExcel).toHaveBeenCalledTimes(2);
      if (exportType === "PDF") expect(exportToPDF).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(`${exportType} report is ready.`)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["Excel", "PDF", "Print"])("uses server generation for oversized %s exports", async exportType => {
    reportRows = Array.from({ length: CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD + 1 }, (_, index) => ({
      id: `large-change-${index + 1}`,
      changeNumber: `LARGE-${String(index + 1).padStart(5, "0")}`,
      title: `Large report change ${index + 1}`,
      type: "normal",
      status: "completed",
      priority: "medium",
      risk: "low",
      createdAt: "2026-10-01T00:00:00.000Z",
      approvals: [],
      removedApprovals: [],
    }));
    let finishServerGeneration!: (count: number) => void;
    vi.mocked(exportLargeChangeReport).mockImplementationOnce(() => new Promise<number>(resolve => {
      finishServerGeneration = resolve;
    }));
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Large report change 1")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: exportType }));

    await waitFor(() => expect(exportLargeChangeReport).toHaveBeenCalledOnce());
    expect(screen.getByRole("status").textContent).toContain("generating a file on the server");
    expect(screen.queryByRole("button", { name: "Cancel export" })).toBeNull();
    expect(screen.queryByText(exportType === "Print"
      ? "Print copy opened in a new tab."
      : `${exportType} report is ready.`)).toBeNull();
    expect(vi.mocked(exportLargeChangeReport).mock.calls[0][0]).toBe(exportType);
    finishServerGeneration(CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD + 1);
    expect(await screen.findByText(exportType === "Print"
      ? "Print copy opened in a new tab."
      : `${exportType} report is ready.`)).toBeTruthy();
    expect(vi.mocked(exportLargeChangeReport).mock.calls[0][1]).toEqual({
      search: "",
      status: "all",
      type: "all",
      risk: "all",
      scheduledStartFrom: "",
      scheduledStartTo: "",
    });
    expect(requests.some(url =>
      new URL(url, "http://report.test").searchParams.has("exportSnapshot"),
    )).toBe(false);
    expect(exportToExcel).not.toHaveBeenCalled();
    expect(exportToPDF).not.toHaveBeenCalled();
    expect(printMock).not.toHaveBeenCalled();
  });

  it.each(["Excel", "PDF", "Print"])("allows retry after a server-generated %s export fails", async exportType => {
    reportRows = Array.from({ length: CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD + 1 }, (_, index) => ({
      id: `server-retry-change-${index + 1}`,
      changeNumber: `SRV-${String(index + 1).padStart(5, "0")}`,
      title: `Server retry change ${index + 1}`,
      type: "normal",
      status: "completed",
      priority: "medium",
      risk: "low",
      createdAt: "2026-10-01T00:00:00.000Z",
      approvals: [],
      removedApprovals: [],
    }));
    vi.mocked(exportLargeChangeReport)
      .mockRejectedValueOnce(new Error("The server could not finish this export."))
      .mockResolvedValueOnce(CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD + 1);
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Server retry change 1")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: exportType }));
    const errorNotice = await screen.findByRole("alert");
    expect(errorNotice.textContent).toContain("The server could not finish this export.");
    await user.click(within(errorNotice).getByRole("button", { name: `Retry ${exportType}` }));

    await waitFor(() => expect(exportLargeChangeReport).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(await screen.findByText(exportType === "Print"
      ? "Print copy opened in a new tab."
      : `${exportType} report is ready.`)).toBeTruthy();
  });

  it("shows a clear error when the print dialog fails", async () => {
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><ChangesReport /></QueryClientProvider>);
    expect(await screen.findByText("Mixed CAB decisions")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printMock).toHaveBeenCalledOnce());

    printConfig.options?.onPrintError?.("print", new Error("The browser blocked printing."));

    const errorNotice = await screen.findByRole("alert");
    expect(errorNotice.textContent).toContain("Print report failed: The browser blocked printing.");
    await user.click(within(errorNotice).getByRole("button", { name: "Retry Print" }));

    await waitFor(() => expect(printMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Opening print dialog");

    await act(async () => {
      printConfig.options?.onAfterPrint?.("print", new Error("Printed"));
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
