import { useEffect, useState, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Download, FileSpreadsheet, Printer, GitMerge, Search, CheckCircle2, AlertTriangle, Clock, XCircle,
  ChevronDown, ChevronUp, Columns3, Save, Trash2,
} from "lucide-react";
import {
  CHANGE_REPORT_EXPORT_FIELDS,
  CHANGE_REPORT_EXPORT_PRESETS,
  getChangeReportActiveFilters,
  getChangeReportExportField,
  getChangeReportPdfLayout,
  getChangeReportExportValue,
  getChangeReportCabReviewResetValues,
  getSavedChangeReportExportFieldKeys,
  subscribeToChangeReportExportFieldKeys,
  saveChangeReportExportFieldKeys,
  exportToExcel,
  exportToPDF,
  exportLargeChangeReport,
  formatDate,
  type ChangeReportExportAction,
  type ChangeReportExportFieldKey,
  type ChangeReportFilters,
} from "@/lib/report-utils";
import { useReactToPrint } from "react-to-print";
import Header from "@/components/layout/header";
import type { ChangeReportLayoutListItem, ChangeReportRow } from "@shared/schema";
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD } from "@shared/change-report";
import { useToast } from "@/hooks/use-toast";

const PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 50;
const PAGE_SIZE_STORAGE_KEY = "change-report-page-size";
const CHANGE_REPORT_LAYOUTS_UPDATED_STORAGE_KEY = "change-report-layouts-updated";
const CHANGE_REPORT_FILTER_QUERY_KEYS: Record<keyof ChangeReportFilters, string> = {
  search: "search",
  status: "status",
  type: "type",
  risk: "risk",
  scheduledStartFrom: "scheduledStartFrom",
  scheduledStartTo: "scheduledStartTo",
};
const CHANGE_REPORT_FILTER_DEFAULTS: Partial<Record<keyof ChangeReportFilters, string>> = {
  status: "all",
  type: "all",
  risk: "all",
};
const CHANGE_REPORT_PRINT_STYLES = `
  @page { size: landscape; margin: 10mm; }
  @media print {
    .change-report-print-table-wrapper,
    .change-report-print-table-wrapper > div {
      width: 100% !important;
      max-height: none !important;
      overflow: visible !important;
    }
    .change-report-print-table-wrapper > div { border: 0 !important; }
    .change-report-print-table { width: 100% !important; table-layout: auto; }
    .change-report-print-table thead { display: table-header-group; }
    .change-report-print-table tr {
      break-inside: auto !important;
      page-break-inside: auto !important;
    }
    .change-report-print-table th,
    .change-report-print-table td {
      height: auto !important;
      overflow: visible !important;
      text-overflow: clip !important;
      white-space: normal !important;
      overflow-wrap: anywhere !important;
      vertical-align: top !important;
    }
    .change-report-cab-reset-event {
      display: block;
      margin-block-end: 3pt;
      overflow-wrap: anywhere;
      break-inside: avoid-page;
      page-break-inside: avoid;
    }
  }
`;

function normalizePageSize(value: unknown): number | null {
  const pageSize = Number(value);
  return PAGE_SIZE_OPTIONS.includes(pageSize as typeof PAGE_SIZE_OPTIONS[number])
    ? pageSize
    : null;
}

function getChangeReportLayoutsUpdatedStorageKey(userId: string) {
  return `${CHANGE_REPORT_LAYOUTS_UPDATED_STORAGE_KEY}:${userId}`;
}

function notifyOtherTabsOfLayoutChange(userId: string | undefined) {
  if (!userId || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      getChangeReportLayoutsUpdatedStorageKey(userId),
      `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
  } catch {
    // A local storage failure should not block a successfully saved layout.
  }
}

function getChangeReportFilterParams(filters: ChangeReportFilters): URLSearchParams {
  const params = new URLSearchParams();
  const filterKeys = Object.keys(CHANGE_REPORT_FILTER_QUERY_KEYS) as Array<keyof ChangeReportFilters>;
  for (const key of filterKeys) {
    const value = filters[key];
    if (!value || CHANGE_REPORT_FILTER_DEFAULTS[key] === value) continue;
    params.set(CHANGE_REPORT_FILTER_QUERY_KEYS[key], value);
  }
  return params;
}

function getLayoutSelectionValue(layout: ChangeReportLayoutListItem): string {
  return `${layout.scope}:${layout.id}`;
}

function getLegacySavedPageSize(userId?: string): number {
  if (!userId || typeof window === "undefined") return DEFAULT_PAGE_SIZE;
  try {
    return normalizePageSize(window.localStorage.getItem(`${PAGE_SIZE_STORAGE_KEY}:${userId}`))
      ?? DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

interface ChangeReportSummary {
  total: number;
  draft: number;
  submitted: number;
  approved: number;
  rejected: number;
  inProgress: number;
  completed: number;
  emergency: number;
}

interface ChangeReportPage {
  changes: ChangeReportRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: ChangeReportSummary;
}

type ExportAction = ChangeReportExportAction;

interface ExportRequest {
  action: ExportAction;
  filters: ChangeReportFilters;
  matchingTotal: number;
  fieldKeys: ChangeReportExportFieldKey[];
}

interface ExportStatus {
  action: ExportAction;
  loaded: number;
  total: number;
  batch: number;
  phase: "loading" | "generating" | "printing" | "ready" | "error";
  error?: string;
  serverGenerated?: boolean;
}

const statusColors: Record<string, string> = {
  draft: "bg-gray-100 text-gray-800",
  submitted: "bg-blue-100 text-blue-800",
  approved: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
  in_progress: "bg-purple-100 text-purple-800",
  completed: "bg-teal-100 text-teal-800",
  cancelled: "bg-gray-100 text-gray-500",
};

const typeColors: Record<string, string> = {
  standard: "bg-gray-100 text-gray-800",
  normal: "bg-blue-100 text-blue-800",
  emergency: "bg-red-100 text-red-800",
};

const riskColors: Record<string, string> = {
  low: "bg-green-100 text-green-800",
  medium: "bg-yellow-100 text-yellow-800",
  high: "bg-orange-100 text-orange-800",
  critical: "bg-red-100 text-red-800",
};

export default function ChangesReport() {
  const { user } = useAuth();
  const canManageSharedLayouts = Boolean(user?.permissions?.includes("system_admin"));
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [riskFilter, setRiskFilter] = useState("all");
  const [scheduledStartFrom, setScheduledStartFrom] = useState("");
  const [scheduledStartTo, setScheduledStartTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => getLegacySavedPageSize(user?.id));
  const [pageSizeSaveErrorUserId, setPageSizeSaveErrorUserId] = useState<string | null>(null);
  const pageSizeSaveQueue = useRef(Promise.resolve());
  const activePageSizeUserId = useRef(user?.id);
  activePageSizeUserId.current = user?.id;
  const latestPageSizePreference = useRef({ userId: user?.id, pageSize });
  latestPageSizePreference.current = { userId: user?.id, pageSize };
  const migratedLegacyPreferenceUser = useRef<string | null>(null);
  const [exportFieldPreference, setExportFieldPreference] = useState(() => ({
    userId: user?.id,
    fieldKeys: getSavedChangeReportExportFieldKeys(user?.id),
  }));
  const exportFieldKeys = exportFieldPreference.userId === user?.id
    ? exportFieldPreference.fieldKeys
    : [...CHANGE_REPORT_EXPORT_PRESETS.Excel];
  const [printChanges, setPrintChanges] = useState<ChangeReportRow[] | null>(null);
  const [printFilters, setPrintFilters] = useState<ReturnType<typeof getChangeReportActiveFilters>>([]);
  const [printFieldKeys, setPrintFieldKeys] = useState<ChangeReportExportFieldKey[]>([
    ...CHANGE_REPORT_EXPORT_PRESETS.Excel,
  ]);
  const [exportStatus, setExportStatus] = useState<ExportStatus | null>(null);
  const [selectedLayoutId, setSelectedLayoutId] = useState("none");
  const [layoutName, setLayoutName] = useState("");
  const [layoutError, setLayoutError] = useState("");
  const exportInProgress = useRef(false);
  const exportController = useRef<AbortController | null>(null);
  const exportCancelable = useRef(false);
  const retryRequest = useRef<ExportRequest | null>(null);
  const printRef = useRef<HTMLDivElement>(null);
  const layoutQueryKey = ["/api/reports/changes/layouts", user?.id];
  const pageSizePreferenceKey = ["/api/profile/preferences", user?.id];
  const pageSizePreferenceQuery = useQuery<{ changeReportPageSize?: unknown }>({
    queryKey: pageSizePreferenceKey,
    enabled: Boolean(user?.id),
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/profile/preferences");
      return response.json();
    },
  });
  const {
    data: savedLayouts = [],
    isLoading: layoutsLoading,
    isError: layoutsError,
  } = useQuery<ChangeReportLayoutListItem[]>({
    queryKey: layoutQueryKey,
    enabled: Boolean(user?.id),
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/reports/changes/layouts");
      return response.json();
    },
  });
  const selectedLayout = savedLayouts.find(layout =>
    getLayoutSelectionValue(layout) === selectedLayoutId,
  );
  const selectedLayoutIsShared = selectedLayout?.scope === "shared";
  const canEditSelectedLayout = Boolean(
    selectedLayout && (!selectedLayoutIsShared || canManageSharedLayouts),
  );
  const refreshLayouts = () => queryClient.invalidateQueries({ queryKey: layoutQueryKey });

  useEffect(() => {
    const userId = user?.id;
    if (!userId) return;

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== getChangeReportLayoutsUpdatedStorageKey(userId)
        || event.storageArea !== window.localStorage) return;
      void queryClient.invalidateQueries({
        queryKey: ["/api/reports/changes/layouts", userId],
      });
    };

    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [queryClient, user?.id]);

  const savePageSizePreference = useMutation({
    mutationFn: ({ userId, pageSize: nextPageSize }: { userId: string; pageSize: number }) => {
      const pending = pageSizeSaveQueue.current.then(async () => {
        if (activePageSizeUserId.current !== userId) {
          return { changeReportPageSize: nextPageSize, skipped: true };
        }
        const response = await apiRequest("PATCH", "/api/profile/preferences", {
          changeReportPageSize: nextPageSize,
        });
        const preferences = await response.json() as { changeReportPageSize: number };
        return { ...preferences, skipped: false };
      });
      pageSizeSaveQueue.current = pending.then(() => undefined, () => undefined);
      return pending;
    },
    onSuccess: (result, variables) => {
      if (result.skipped || activePageSizeUserId.current !== variables.userId) return;
      const userPreferenceKey = ["/api/profile/preferences", variables.userId];
      queryClient.setQueryData(userPreferenceKey, (current: { changeReportPageSize?: unknown } | undefined) => {
        if (normalizePageSize(current?.changeReportPageSize) !== null
          && current?.changeReportPageSize !== result.changeReportPageSize) return current;
        return { ...current, changeReportPageSize: result.changeReportPageSize };
      });
      if (latestPageSizePreference.current.userId === variables.userId
        && latestPageSizePreference.current.pageSize === variables.pageSize) {
        setPageSizeSaveErrorUserId(current => current === variables.userId ? null : current);
      }
    },
    onError: (_error, variables) => {
      if (activePageSizeUserId.current !== variables.userId) return;
      setPageSizeSaveErrorUserId(variables.userId);
    },
  });
  const createLayout = useMutation({
    mutationFn: async (name: string) => {
      const response = await apiRequest("POST", "/api/reports/changes/layouts", {
        name,
        fieldKeys: exportFieldKeys,
      });
      return response.json() as Promise<ChangeReportLayoutListItem>;
    },
    onSuccess: async layout => {
      setSelectedLayoutId(getLayoutSelectionValue(layout));
      setLayoutName(layout.name);
      setLayoutError("");
      notifyOtherTabsOfLayoutChange(user?.id);
      await refreshLayouts();
    },
    onError: error => setLayoutError(error.message || "Unable to save this layout."),
  });
  const updateLayout = useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      const response = await apiRequest("PUT", `/api/reports/changes/layouts/${encodeURIComponent(id)}`, {
        name,
        fieldKeys: exportFieldKeys,
      });
      return response.json() as Promise<ChangeReportLayoutListItem>;
    },
    onSuccess: async layout => {
      setSelectedLayoutId(getLayoutSelectionValue(layout));
      setLayoutName(layout.name);
      setLayoutError("");
      notifyOtherTabsOfLayoutChange(user?.id);
      await refreshLayouts();
    },
    onError: error => setLayoutError(error.message || "Unable to update this layout."),
  });
  const deleteLayout = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/reports/changes/layouts/${encodeURIComponent(id)}`);
    },
    onSuccess: async () => {
      setSelectedLayoutId("none");
      setLayoutName("");
      setLayoutError("");
      notifyOtherTabsOfLayoutChange(user?.id);
      await refreshLayouts();
    },
    onError: error => setLayoutError(error.message || "Unable to delete this layout."),
  });
  const createSharedLayout = useMutation({
    mutationFn: async (name: string) => {
      const response = await apiRequest("POST", "/api/reports/changes/layouts/shared", {
        name,
        fieldKeys: exportFieldKeys,
      });
      return response.json() as Promise<ChangeReportLayoutListItem>;
    },
    onSuccess: async layout => {
      setSelectedLayoutId(getLayoutSelectionValue(layout));
      setLayoutName(layout.name);
      setLayoutError("");
      notifyOtherTabsOfLayoutChange(user?.id);
      await refreshLayouts();
    },
    onError: error => setLayoutError(error.message || "Unable to publish this shared layout."),
  });
  const updateSharedLayout = useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      const response = await apiRequest(
        "PUT",
        `/api/reports/changes/layouts/shared/${encodeURIComponent(id)}`,
        { name, fieldKeys: exportFieldKeys },
      );
      return response.json() as Promise<ChangeReportLayoutListItem>;
    },
    onSuccess: async layout => {
      setSelectedLayoutId(getLayoutSelectionValue(layout));
      setLayoutName(layout.name);
      setLayoutError("");
      notifyOtherTabsOfLayoutChange(user?.id);
      await refreshLayouts();
    },
    onError: error => setLayoutError(error.message || "Unable to update this shared layout."),
  });
  const retireSharedLayout = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/reports/changes/layouts/shared/${encodeURIComponent(id)}`);
    },
    onSuccess: async () => {
      setSelectedLayoutId("none");
      setLayoutName("");
      setLayoutError("");
      notifyOtherTabsOfLayoutChange(user?.id);
      await refreshLayouts();
    },
    onError: error => setLayoutError(error.message || "Unable to retire this shared layout."),
  });

  useEffect(() => {
    if (!user?.id) {
      setPageSize(DEFAULT_PAGE_SIZE);
      setPage(1);
      setPageSizeSaveErrorUserId(null);
      return;
    }
    if (!pageSizePreferenceQuery.isFetched) return;

    setPage(1);
    const savedPageSize = normalizePageSize(pageSizePreferenceQuery.data?.changeReportPageSize);
    if (savedPageSize !== null) {
      setPageSize(savedPageSize);
      migratedLegacyPreferenceUser.current = user.id;
      return;
    }
    if (pageSizePreferenceQuery.isError) {
      setPageSize(DEFAULT_PAGE_SIZE);
      return;
    }

    const legacyPageSize = getLegacySavedPageSize(user.id);
    setPageSize(legacyPageSize);
    if (legacyPageSize !== DEFAULT_PAGE_SIZE && migratedLegacyPreferenceUser.current !== user.id) {
      migratedLegacyPreferenceUser.current = user.id;
      latestPageSizePreference.current = { userId: user.id, pageSize: legacyPageSize };
      savePageSizePreference.mutate({ userId: user.id, pageSize: legacyPageSize });
    }
  }, [pageSizePreferenceQuery.data, pageSizePreferenceQuery.isError, pageSizePreferenceQuery.isFetched, user?.id]);

  useEffect(() => {
    setPageSizeSaveErrorUserId(null);
    setSelectedLayoutId("none");
    setLayoutName("");
    setLayoutError("");
  }, [user?.id]);

  useEffect(() => {
    setExportFieldPreference(current => current.userId === user?.id
      ? current
      : { userId: user?.id, fieldKeys: getSavedChangeReportExportFieldKeys(user?.id) });
  }, [user?.id]);

  useEffect(() => {
    const userId = user?.id;
    return subscribeToChangeReportExportFieldKeys(userId, fieldKeys => {
      setExportFieldPreference(current => userId && current.userId === userId
        ? { userId, fieldKeys }
        : current);
    });
  }, [user?.id]);

  useEffect(() => {
    if (user?.id && exportFieldPreference.userId === user.id) {
      saveChangeReportExportFieldKeys(user.id, exportFieldPreference.fieldKeys);
    }
  }, [exportFieldPreference, user?.id]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const nextSearch = search.trim();
      if (nextSearch !== debouncedSearch) {
        setDebouncedSearch(nextSearch);
        setPage(1);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [search, debouncedSearch]);

  const pageSizeSaveFailed = Boolean(user?.id && pageSizeSaveErrorUserId === user.id);
  const activePageSize = pageSizeSaveFailed || pageSizePreferenceQuery.isError
    ? pageSize
    : normalizePageSize(pageSizePreferenceQuery.data?.changeReportPageSize) ?? pageSize;
  const retryPageSizeSave = () => {
    const latest = latestPageSizePreference.current;
    if (!user?.id || latest.userId !== user.id) return;
    savePageSizePreference.mutate({ userId: user.id, pageSize: latest.pageSize });
  };
  const { data: report, isLoading, isFetching, isError } = useQuery<ChangeReportPage>({
    queryKey: ["/api/reports/changes", page, activePageSize, debouncedSearch, statusFilter, typeFilter, riskFilter, scheduledStartFrom, scheduledStartTo],
    enabled: !user?.id || pageSizePreferenceQuery.isFetched,
    queryFn: async () => {
      const params = getChangeReportFilterParams({
        search: debouncedSearch,
        status: statusFilter,
        type: typeFilter,
        risk: riskFilter,
        scheduledStartFrom,
        scheduledStartTo,
      });
      params.set("page", String(page));
      params.set("pageSize", String(activePageSize));
      const response = await apiRequest("GET", `/api/reports/changes?${params}`);
      return response.json();
    },
  });

  const handlePrint = useReactToPrint({
    contentRef: printRef,
    pageStyle: CHANGE_REPORT_PRINT_STYLES,
    onPrintError: (_location, error) => {
      exportInProgress.current = false;
      exportController.current = null;
      exportCancelable.current = false;
      setPrintChanges(null);
      setPrintFilters([]);
      setExportStatus((current) => current ? {
        ...current,
        phase: "error",
        error: error.message || "Unable to print the change report.",
      } : null);
    },
    onAfterPrint: () => {
      setPrintChanges(null);
      setPrintFilters([]);
      setExportStatus(null);
      exportInProgress.current = false;
      exportCancelable.current = false;
    },
  });
  const records = report?.changes ?? [];
  const filtered = records;
  const exportPreview = records[0]
    ? exportFieldKeys.map(key => ({
      ...getChangeReportExportField(key),
      value: getChangeReportExportValue(records[0], key),
    }))
    : [];
  const total = report?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / activePageSize));
  const summary = report?.summary ?? {
    total: 0, draft: 0, submitted: 0, approved: 0, rejected: 0,
    inProgress: 0, completed: 0, emergency: 0,
  };

  useEffect(() => {
    if (report && page > totalPages) setPage(totalPages);
  }, [report, page, totalPages]);
  useEffect(() => {
    if (printChanges && exportStatus?.phase === "printing") {
      try {
        handlePrint();
      } catch (error) {
        exportInProgress.current = false;
        setPrintChanges(null);
        setPrintFilters([]);
        setExportStatus((current) => current ? {
          ...current,
          phase: "error",
          error: error instanceof Error ? error.message : "Unable to open the print dialog.",
        } : null);
      }
    }
  }, [printChanges, exportStatus?.phase, handlePrint]);
  const displayedChanges = printChanges ?? filtered;

  const loadAllMatchingChanges = async (
    filters: ChangeReportFilters,
    onProgress: (loaded: number, total: number, batch: number) => void,
    signal: AbortSignal,
  ): Promise<ChangeReportRow[] | null> => {
    const exportPageSize = 100;
    const snapshotParams = getChangeReportFilterParams(filters);
    snapshotParams.set("pageSize", String(exportPageSize));
    snapshotParams.set("cursorPaging", "true");
    snapshotParams.set("exportSnapshot", "true");

    const allChanges: ChangeReportRow[] = [];
    signal.throwIfAborted();
    const snapshotResponse = await apiRequest(
      "GET",
      `/api/reports/changes?${snapshotParams}`,
      undefined,
      { signal },
    );
    const { changeIds, total: matchingTotal } = await snapshotResponse.json() as {
      changeIds: string[];
      total: number;
    };
    if (matchingTotal > CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD) return null;
    onProgress(0, matchingTotal, 0);

    for (let offset = 0; offset < changeIds.length; offset += exportPageSize) {
      signal.throwIfAborted();
      const exportPage = Math.floor(offset / exportPageSize) + 1;
      const batchIds = changeIds.slice(offset, offset + exportPageSize);
      const params = new URLSearchParams({
        page: String(exportPage),
        pageSize: String(exportPageSize),
        cursorPaging: "true",
        exportChangeIds: batchIds.join(","),
      });
      const response = await apiRequest("GET", `/api/reports/changes?${params}`, undefined, { signal });
      const result = await response.json() as ChangeReportPage;
      signal.throwIfAborted();
      allChanges.push(...result.changes);
      onProgress(allChanges.length, matchingTotal, exportPage);
    }
    const snapshotPosition = new Map(changeIds.map((id, index) => [id, index]));
    return allChanges.sort((left, right) =>
      (snapshotPosition.get(left.id) ?? Number.MAX_SAFE_INTEGER)
      - (snapshotPosition.get(right.id) ?? Number.MAX_SAFE_INTEGER),
    );
  };

  const startExport = async (request: ExportRequest) => {
    if (exportInProgress.current) return;
    exportInProgress.current = true;
    exportCancelable.current = true;
    const controller = new AbortController();
    exportController.current = controller;
    retryRequest.current = request;
    setExportStatus({
      action: request.action,
      loaded: 0,
      total: request.matchingTotal,
      batch: 0,
      phase: "loading",
    });

    try {
      const activeFilters = getChangeReportActiveFilters(request.filters);
      const exportChanges = request.matchingTotal > CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD
        ? null
        : await loadAllMatchingChanges(request.filters, (loaded, matchingTotal, batch) => {
          setExportStatus({
            action: request.action,
            loaded,
            total: matchingTotal,
            batch,
            phase: "loading",
          });
        }, controller.signal);

      if (exportChanges === null) {
        if (controller.signal.aborted || exportController.current !== controller) return;
        exportCancelable.current = false;
        setExportStatus({
          action: request.action,
          loaded: 0,
          total: request.matchingTotal,
          batch: 0,
          phase: "generating",
          serverGenerated: true,
        });
        const exportedCount = await exportLargeChangeReport(
          request.action,
          request.filters,
          request.fieldKeys,
          controller.signal,
        );
        if (controller.signal.aborted || exportController.current !== controller) return;
        setExportStatus({
          action: request.action,
          loaded: exportedCount,
          total: exportedCount,
          batch: 0,
          phase: "ready",
          serverGenerated: true,
        });
        exportController.current = null;
        exportInProgress.current = false;
        return;
      }

      if (request.action === "Print") {
        if (controller.signal.aborted || exportController.current !== controller) return;
        exportCancelable.current = false;
        exportController.current = null;
        setExportStatus((current) => current ? { ...current, phase: "printing" } : null);
        setPrintFieldKeys(request.fieldKeys);
        setPrintFilters(activeFilters);
        setPrintChanges(exportChanges);
        return;
      }

      if (controller.signal.aborted || exportController.current !== controller) return;
      exportCancelable.current = false;
      setExportStatus({
        action: request.action,
        loaded: exportChanges.length,
        total: exportChanges.length,
        batch: Math.ceil(exportChanges.length / 100),
        phase: "generating",
      });
      await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      if (controller.signal.aborted || exportController.current !== controller) return;

      if (request.action === "Excel") {
        const columns = request.fieldKeys.map(key => {
          const field = getChangeReportExportField(key);
          return { header: field.label, key: field.key, width: field.width };
        });
        await exportToExcel(
          exportChanges.map(change => Object.fromEntries(
            request.fieldKeys.map(key => [key, getChangeReportExportValue(change, key)]),
          )),
          columns,
          "changes-report",
          activeFilters,
        );
      } else {
        const pdfLayout = getChangeReportPdfLayout(request.fieldKeys);
        exportToPDF(
          exportChanges.map(change => pdfLayout.fieldKeys.map(key => getChangeReportExportValue(change, key))),
          pdfLayout.fieldKeys.map(key => getChangeReportExportField(key).label),
          "Change Management Report",
          "changes-report",
          pdfLayout.orientation,
          activeFilters,
          pdfLayout.tableOptions,
        );
      }
      if (controller.signal.aborted || exportController.current !== controller) return;
      setExportStatus({
        action: request.action,
        loaded: exportChanges.length,
        total: exportChanges.length,
        batch: Math.ceil(exportChanges.length / 100),
        phase: "ready",
      });
      exportController.current = null;
      exportInProgress.current = false;
      exportCancelable.current = false;
    } catch (error) {
      if (controller.signal.aborted) {
        if (exportController.current === controller) {
          exportController.current = null;
          setExportStatus(null);
          setPrintChanges(null);
          setPrintFilters([]);
          exportInProgress.current = false;
          exportCancelable.current = false;
        }
        return;
      }
      if (exportController.current !== controller) return;
      setExportStatus((current) => current ? {
        ...current,
        phase: "error",
        error: error instanceof Error ? error.message : "An unexpected error occurred.",
      } : null);
      exportController.current = null;
      exportInProgress.current = false;
      exportCancelable.current = false;
    }
  };

  const cancelExport = () => {
    const controller = exportController.current;
    if (!controller || !exportCancelable.current) return;
    exportCancelable.current = false;
    exportController.current = null;
    controller.abort();
    setExportStatus(null);
    setPrintChanges(null);
    setPrintFilters([]);
    exportInProgress.current = false;
  };

  const startCurrentExport = (action: ExportAction) => {
    if (!total) return;
    void startExport({
      action,
      filters: {
        search: debouncedSearch,
        status: statusFilter,
        type: typeFilter,
        risk: riskFilter,
        scheduledStartFrom,
        scheduledStartTo,
      },
      matchingTotal: total,
      fieldKeys: [...exportFieldKeys],
    });
  };

  const updateExportFieldKeys = (
    update: (current: ChangeReportExportFieldKey[]) => ChangeReportExportFieldKey[],
  ) => {
    setExportFieldPreference(currentPreference => {
      const current = currentPreference.userId === user?.id
        ? currentPreference.fieldKeys
        : getSavedChangeReportExportFieldKeys(user?.id);
      return { userId: user?.id, fieldKeys: update(current) };
    });
  };

  const toggleExportField = (key: ChangeReportExportFieldKey, checked: boolean) => {
    updateExportFieldKeys(current => {
      if (checked) return current.includes(key) ? current : [...current, key];
      if (current.length <= 1) return current;
      return current.filter(fieldKey => fieldKey !== key);
    });
  };

  const moveExportField = (key: ChangeReportExportFieldKey, direction: -1 | 1) => {
    updateExportFieldKeys(current => {
      const index = current.indexOf(key);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
  };

  const handleExportExcel = () => startCurrentExport("Excel");
  const handleExportPDF = () => startCurrentExport("PDF");
  const handlePrintAll = () => startCurrentExport("Print");
  const exportIsActive = exportStatus?.phase === "loading"
    || exportStatus?.phase === "generating"
    || exportStatus?.phase === "printing";

  return (
    <div className="flex flex-col min-h-screen">
      <Header title="Change Report" description="Change management analytics and approval tracking" />
      <main className="flex-1 p-6 space-y-6">
        <div ref={printRef}>
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-purple-100">
                <GitMerge className="h-6 w-6 text-purple-600" />
              </div>
              <div>
                <h1 className="text-2xl font-bold">Change Report</h1>
                <p className="text-sm text-muted-foreground">Change management analytics and approval tracking</p>
              </div>
            </div>
            <div className="flex gap-2 print:hidden">
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" disabled={exportIsActive} aria-label={`Choose export fields, ${exportFieldKeys.length} selected`}>
                    <Columns3 className="mr-2 h-4 w-4" />Fields ({exportFieldKeys.length})
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-[360px] p-3">
                  <div className="mb-3">
                    <p className="text-sm font-medium">Fields in exports</p>
                    <p className="text-xs text-muted-foreground">Select fields and use the arrows to set their order.</p>
                  </div>
                  <div className="mb-3 space-y-2 rounded-md border p-2">
                    <p className="text-xs font-medium">Saved layouts</p>
                    <Select
                      value={selectedLayoutId}
                      onValueChange={id => {
                        setSelectedLayoutId(id);
                        setLayoutError("");
                        if (id === "none") {
                          setLayoutName("");
                          return;
                        }
                        const layout = savedLayouts.find(item => getLayoutSelectionValue(item) === id);
                        if (!layout) return;
                        setLayoutName(layout.name);
                        updateExportFieldKeys(() => [...layout.fieldKeys] as ChangeReportExportFieldKey[]);
                      }}
                      disabled={layoutsLoading || savedLayouts.length === 0}
                    >
                      <SelectTrigger aria-label="Saved export layouts" className="h-9">
                        <SelectValue placeholder={layoutsLoading ? "Loading layouts…" : "Choose a saved layout"} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Current field selection</SelectItem>
                        {savedLayouts.map(layout => (
                          <SelectItem key={getLayoutSelectionValue(layout)} value={getLayoutSelectionValue(layout)}>
                            {layout.scope === "shared" ? `Shared · ${layout.name}` : layout.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      aria-label="Layout name"
                      value={layoutName}
                      maxLength={80}
                      placeholder="Name this layout"
                      onChange={event => {
                        setLayoutName(event.target.value);
                        setLayoutError("");
                      }}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!layoutName.trim() || createLayout.isPending || !user?.id}
                        onClick={() => createLayout.mutate(layoutName.trim())}
                      >
                        <Save className="mr-1 h-3.5 w-3.5" />Save new
                      </Button>
                      {canManageSharedLayouts && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!layoutName.trim() || createSharedLayout.isPending}
                          onClick={() => createSharedLayout.mutate(layoutName.trim())}
                        >
                          <Save className="mr-1 h-3.5 w-3.5" />Publish to team
                        </Button>
                      )}
                      {canEditSelectedLayout && selectedLayout && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!layoutName.trim() || updateLayout.isPending || updateSharedLayout.isPending}
                          onClick={() => {
                            const input = { id: selectedLayout.id, name: layoutName.trim() };
                            if (selectedLayout.scope === "shared") updateSharedLayout.mutate(input);
                            else updateLayout.mutate(input);
                          }}
                        >
                          {selectedLayoutIsShared ? "Update shared" : "Update"}
                        </Button>
                      )}
                      {canEditSelectedLayout && selectedLayout && (
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={deleteLayout.isPending || retireSharedLayout.isPending}
                            >
                              <Trash2 className="mr-1 h-3.5 w-3.5" />
                              {selectedLayoutIsShared ? "Retire shared" : "Delete"}
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>
                                {selectedLayoutIsShared ? "Retire shared layout?" : "Delete saved layout?"}
                              </AlertDialogTitle>
                              <AlertDialogDescription>
                                {selectedLayoutIsShared
                                  ? `Teammates will no longer be able to select “${layoutName}”. Their personal layouts are not affected.`
                                  : `This permanently removes “${layoutName}” from your account.`}
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Keep layout</AlertDialogCancel>
                              <AlertDialogAction
                                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                onClick={() => selectedLayoutIsShared
                                  ? retireSharedLayout.mutate(selectedLayout.id)
                                  : deleteLayout.mutate(selectedLayout.id)}
                              >
                                {selectedLayoutIsShared ? "Retire layout" : "Delete layout"}
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      )}
                    </div>
                    {selectedLayoutIsShared && (
                      <p className="text-xs text-muted-foreground" role="status">
                        {canManageSharedLayouts
                          ? "This layout is shared with the team. Updates apply to everyone; retiring it removes it from team selections."
                          : "This layout is shared with the team. Only administrators can update or retire it."}
                      </p>
                    )}
                    {layoutsError && <p className="text-xs text-destructive" role="alert">Unable to load saved layouts.</p>}
                    {layoutError && <p className="text-xs text-destructive" role="alert">{layoutError}</p>}
                    <p className="text-xs text-muted-foreground">
                      Personal layouts are private to your account. Shared layouts are visible to teammates.
                    </p>
                  </div>
                  <div className="mb-3 flex flex-wrap gap-2">
                    {(["Excel", "PDF", "Print"] as const).map(preset => (
                      <Button
                        key={preset}
                        variant="outline"
                        size="sm"
                        onClick={() => updateExportFieldKeys(() => [...CHANGE_REPORT_EXPORT_PRESETS[preset]])}
                      >
                        {preset} defaults
                      </Button>
                    ))}
                  </div>
                  <div className="max-h-72 space-y-1 overflow-y-auto">
                    {[
                      ...exportFieldKeys,
                      ...CHANGE_REPORT_EXPORT_FIELDS
                        .map(field => field.key)
                        .filter(key => !exportFieldKeys.includes(key)),
                    ].map(key => {
                      const field = getChangeReportExportField(key);
                      const selectedIndex = exportFieldKeys.indexOf(key);
                      const selected = selectedIndex !== -1;
                      return (
                        <div key={key} className="flex min-h-9 items-center gap-2 rounded px-1 hover:bg-muted/50">
                          <Checkbox
                            id={`export-field-${key}`}
                            checked={selected}
                            disabled={selected && exportFieldKeys.length === 1}
                            onCheckedChange={checked => toggleExportField(key, checked === true)}
                          />
                          <label htmlFor={`export-field-${key}`} className="flex-1 cursor-pointer text-sm">
                            {field.label}
                          </label>
                          {selected && (
                            <div className="flex">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                aria-label={`Move ${field.label} up`}
                                disabled={selectedIndex === 0}
                                onClick={() => moveExportField(key, -1)}
                              >
                                <ChevronUp className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                aria-label={`Move ${field.label} down`}
                                disabled={selectedIndex === exportFieldKeys.length - 1}
                                onClick={() => moveExportField(key, 1)}
                              >
                                <ChevronDown className="h-4 w-4" />
                              </Button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <section
                    aria-label="Selected export fields preview"
                    className="mt-3 rounded-md border p-2"
                  >
                    <div className="mb-2">
                      <p className="text-xs font-medium">Preview selected columns</p>
                      <p className="text-xs text-muted-foreground">Sample from the first matching change.</p>
                    </div>
                    <div className="overflow-x-auto">
                      <Table className="w-max min-w-full text-xs">
                        <TableHeader>
                          <TableRow>
                            {exportPreview.map(field => (
                              <TableHead key={field.key} className="h-8 whitespace-nowrap px-2">
                                {field.label}
                              </TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {exportPreview.length ? (
                            <TableRow>
                              {exportPreview.map(field => (
                                <TableCell
                                  key={field.key}
                                  className="max-w-[150px] truncate px-2 py-2"
                                  title={field.value}
                                  aria-label={`${field.label}: ${field.value}`}
                                >
                                  {field.value || "—"}
                                </TableCell>
                              ))}
                            </TableRow>
                          ) : (
                            <TableRow>
                              <TableCell colSpan={1} className="px-2 py-2 text-muted-foreground">
                                No matching changes are available for preview.
                              </TableCell>
                            </TableRow>
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  </section>
                </PopoverContent>
              </Popover>
              <Button variant="outline" size="sm" onClick={handleExportExcel} disabled={!total || exportIsActive}>
                <FileSpreadsheet className="mr-2 h-4 w-4" />Excel
              </Button>
              <Button variant="outline" size="sm" onClick={handleExportPDF} disabled={!total || exportIsActive}>
                <Download className="mr-2 h-4 w-4" />PDF
              </Button>
              <Button variant="outline" size="sm" onClick={handlePrintAll} disabled={!total || exportIsActive}>
                <Printer className="mr-2 h-4 w-4" />Print
              </Button>
            </div>
          </div>

          {exportStatus && (
            <div
              className={`mb-4 rounded-md border p-3 text-sm ${
                exportStatus.phase === "error"
                  ? "border-destructive/40 text-destructive"
                  : exportStatus.phase === "ready"
                    ? "border-green-600/30 bg-green-50 text-green-800 dark:bg-green-950/30 dark:text-green-300"
                    : "border-border text-muted-foreground"
              }`}
              role={exportStatus.phase === "error" ? "alert" : "status"}
              aria-live={exportStatus.phase === "error" ? "assertive" : "polite"}
              aria-busy={exportIsActive}
            >
              {exportStatus.phase === "error" ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p>{exportStatus.action} report failed: {exportStatus.error || "Unable to load all matching changes."}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (retryRequest.current) void startExport(retryRequest.current);
                    }}
                  >
                    Retry {exportStatus.action}
                  </Button>
                </div>
              ) : exportStatus.phase === "ready" ? (
                <p>{exportStatus.serverGenerated && exportStatus.action === "Print"
                  ? "Print copy opened in a new tab."
                  : `${exportStatus.action} report is ready.`}</p>
              ) : (
                <>
                  <p>
                    {exportStatus.serverGenerated
                      ? `${exportStatus.action} report: generating a file on the server for ${exportStatus.total.toLocaleString()} matching changes.`
                      : exportStatus.phase === "generating"
                      ? `${exportStatus.action} report: creating the file; cancellation is unavailable during this step.`
                      : exportStatus.phase === "printing"
                      ? `Print report loaded ${exportStatus.loaded} of ${exportStatus.total} matching changes. Opening print dialog…`
                      : `${exportStatus.action} report: loaded ${exportStatus.loaded} of ${exportStatus.total} matching changes (batch ${exportStatus.batch} of ${Math.max(1, Math.ceil(exportStatus.total / 100))}).`}
                  </p>
                  {exportStatus.phase !== "generating" && (
                    <progress
                      className="mt-2 block h-2 w-full"
                      value={exportStatus.serverGenerated ? undefined : exportStatus.loaded}
                      max={Math.max(exportStatus.total, 1)}
                      aria-label={`${exportStatus.action} report loading progress`}
                    />
                  )}
                  {exportStatus.phase === "loading" && (
                    <Button className="mt-3" variant="outline" size="sm" onClick={cancelExport}>
                      Cancel export
                    </Button>
                  )}
                </>
              )}
            </div>
          )}

          {/* Summary cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-4 mb-6">
            {[
              { label: "Total", value: summary.total, icon: GitMerge, color: "text-foreground" },
              { label: "Draft", value: summary.draft, icon: Clock, color: "text-gray-600" },
              { label: "Submitted", value: summary.submitted, icon: Clock, color: "text-blue-600" },
              { label: "Approved", value: summary.approved, icon: CheckCircle2, color: "text-green-600" },
              { label: "In Progress", value: summary.inProgress, icon: Clock, color: "text-purple-600" },
              { label: "Completed", value: summary.completed, icon: CheckCircle2, color: "text-teal-600" },
              { label: "Rejected", value: summary.rejected, icon: XCircle, color: "text-red-600" },
              { label: "Emergency", value: summary.emergency, icon: AlertTriangle, color: "text-red-600" },
            ].map(({ label, value, icon: Icon, color }) => (
              <Card key={label}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1">
                    <Icon className="h-3 w-3" /> {label}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className={`text-2xl font-bold ${color}`}>{isLoading ? "—" : value}</div>
                </CardContent>
              </Card>
            ))}
          </div>

          {/* Filters */}
          <div className="flex flex-wrap gap-3 mb-4 print:hidden">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search change #, title..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={statusFilter} onValueChange={(value) => { setStatusFilter(value); setPage(1); }}>
              <SelectTrigger className="w-[150px]"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="submitted">Submitted</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="rejected">Rejected</SelectItem>
                <SelectItem value="in_progress">In Progress</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
            <Select value={typeFilter} onValueChange={(value) => { setTypeFilter(value); setPage(1); }}>
              <SelectTrigger className="w-[140px]"><SelectValue placeholder="Type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="standard">Standard</SelectItem>
                <SelectItem value="normal">Normal</SelectItem>
                <SelectItem value="emergency">Emergency</SelectItem>
              </SelectContent>
            </Select>
            <Select value={riskFilter} onValueChange={(value) => { setRiskFilter(value); setPage(1); }}>
              <SelectTrigger className="w-[130px]"><SelectValue placeholder="Risk" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Risks</SelectItem>
                <SelectItem value="low">Low</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
              </SelectContent>
            </Select>
            <label htmlFor="scheduled-start-from" className="flex flex-col gap-1 text-xs text-muted-foreground">
              Scheduled start from
              <Input
                id="scheduled-start-from"
                type="date"
                value={scheduledStartFrom}
                onChange={(event) => { setScheduledStartFrom(event.target.value); setPage(1); }}
                className="w-[165px]"
              />
            </label>
            <label htmlFor="scheduled-start-through" className="flex flex-col gap-1 text-xs text-muted-foreground">
              Scheduled start through
              <Input
                id="scheduled-start-through"
                type="date"
                value={scheduledStartTo}
                onChange={(event) => { setScheduledStartTo(event.target.value); setPage(1); }}
                className="w-[165px]"
              />
            </label>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground whitespace-nowrap">Rows per page</span>
              <Select value={String(activePageSize)} onValueChange={(value) => {
                const nextPageSize = Number(value);
                if (!PAGE_SIZE_OPTIONS.includes(nextPageSize as typeof PAGE_SIZE_OPTIONS[number])) return;
                setPageSize(nextPageSize);
                if (user?.id) {
                  latestPageSizePreference.current = { userId: user.id, pageSize: nextPageSize };
                  queryClient.setQueryData(pageSizePreferenceKey, (current: { changeReportPageSize?: unknown } | undefined) => ({
                    ...current,
                    changeReportPageSize: nextPageSize,
                  }));
                  savePageSizePreference.mutate({ userId: user.id, pageSize: nextPageSize });
                }
                setPage(1);
              }}>
                <SelectTrigger className="w-[100px]" aria-label="Rows per page"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <SelectItem key={size} value={String(size)}>{size}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {pageSizeSaveFailed && (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive" role="alert" aria-live="assertive">
                <span>Your selected page size is still in use, but could not be saved to your account.</span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={savePageSizePreference.isPending}
                  onClick={retryPageSizeSave}
                >
                  {savePageSizePreference.isPending ? "Saving…" : "Retry save"}
                </Button>
              </div>
            )}
            {(search || statusFilter !== "all" || typeFilter !== "all" || riskFilter !== "all" || scheduledStartFrom || scheduledStartTo) && (
              <Button variant="ghost" size="sm" onClick={() => { setSearch(""); setDebouncedSearch(""); setStatusFilter("all"); setTypeFilter("all"); setRiskFilter("all"); setScheduledStartFrom(""); setScheduledStartTo(""); setPage(1); }}>
                Clear filters
              </Button>
            )}
          </div>

          <p className="text-sm text-muted-foreground mb-3">
            Showing <span className="font-medium">{printChanges
              ? `${printChanges.length}`
              : total === 0 ? "0" : `${(page - 1) * activePageSize + 1}–${Math.min(page * activePageSize, total)}`}</span> of{" "}
            <span className="font-medium">{total}</span> matching changes
          </p>
          {printChanges && printFilters.length > 0 && (
            <div className="mb-4 text-sm">
              <p className="font-medium">Applied filters</p>
              <ul className="list-disc pl-5">
                {printFilters.map(filter => (
                  <li key={filter.label}>{filter.label}: {filter.value}</li>
                ))}
              </ul>
            </div>
          )}

          <Card>
            <CardContent className="p-0">
              {isLoading || isFetching ? (
                <div className="flex items-center justify-center h-48 text-muted-foreground">Loading change report...</div>
              ) : isError ? (
                <div className="flex items-center justify-center h-48 text-destructive">Unable to load change report. Please try again.</div>
              ) : filtered.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-48 text-muted-foreground gap-2">
                  <GitMerge className="h-10 w-10 opacity-30" />
                  <p className="text-sm">No changes match your filters.</p>
                </div>
              ) : (
                <div className={printChanges ? "change-report-print-table-wrapper" : undefined}>
                <Table className={printChanges ? "change-report-print-table" : undefined}>
                  <TableHeader>
                    <TableRow>
                      {printChanges
                        ? printFieldKeys.map(key => (
                          <TableHead key={key}>{getChangeReportExportField(key).label}</TableHead>
                        ))
                        : <>
                          <TableHead>Change #</TableHead>
                          <TableHead>Title</TableHead>
                          <TableHead>Type</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Priority</TableHead>
                          <TableHead>Risk</TableHead>
                          <TableHead>Affected Services</TableHead>
                          <TableHead>Affected Assets</TableHead>
                          <TableHead>Approvals</TableHead>
                          <TableHead>Requested By</TableHead>
                          <TableHead>Scheduled Start</TableHead>
                          <TableHead>Actual End</TableHead>
                          <TableHead>Cancelled At</TableHead>
                          <TableHead>Created</TableHead>
                        </>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {displayedChanges.map((c) => {
                      return (
                        <TableRow key={c.id}>
                          {printChanges
                            ? printFieldKeys.map(key => (
                              <TableCell
                                key={key}
                                className={key === "cabReviewResets" || key === "supersededCabDecisions" ? "whitespace-pre-line" : undefined}
                              >
                                {key === "cabReviewResets" && c.cabEscalationHistory?.length
                                  ? getChangeReportCabReviewResetValues(c).map((event, index) => (
                                    <div
                                      key={`${c.id}-cab-reset-${index}`}
                                      className="change-report-cab-reset-event"
                                      data-testid="cab-reset-print-event"
                                    >
                                      {event}
                                    </div>
                                  ))
                                  : getChangeReportExportValue(c, key)}
                              </TableCell>
                            ))
                            : <>
                              <TableCell className="font-mono text-sm">{c.changeNumber}</TableCell>
                              <TableCell className="font-medium max-w-[220px] truncate">{c.title}</TableCell>
                              <TableCell>
                                <Badge className={typeColors[c.type]}>{c.type}</Badge>
                              </TableCell>
                              <TableCell>
                                <Badge className={statusColors[c.status]}>{c.status.replace("_", " ")}</Badge>
                              </TableCell>
                              <TableCell className="capitalize">{c.priority}</TableCell>
                              <TableCell>
                                <Badge className={riskColors[c.risk || "low"]}>{c.risk || "low"}</Badge>
                              </TableCell>
                              <TableCell className="max-w-[220px] text-xs" title={c.impactSummary?.services.join(", ") || ""}>
                                {c.impactSummary?.services.join(", ") || <span className="text-muted-foreground">—</span>}
                              </TableCell>
                              <TableCell className="max-w-[240px] text-xs" title={c.impactSummary?.assets.join(", ") || ""}>
                                {c.impactSummary?.assets.join(", ") || <span className="text-muted-foreground">—</span>}
                              </TableCell>
                              <TableCell>
                                {c.activeApprovalCount > 0 ? (
                                  <span className="text-sm">
                                    <span className="text-green-600 font-medium">{c.approvedCount}✓</span>
                                    {c.pendingCount > 0 && <span className="text-amber-600 font-medium ml-1">{c.pendingCount} pending</span>}
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground text-sm">—</span>
                                )}
                              </TableCell>
                              <TableCell>{c.requestedByLabel ?? <span className="text-muted-foreground">—</span>}</TableCell>
                              <TableCell className="text-sm">{c.scheduledStart ? formatDate(c.scheduledStart as any) : <span className="text-muted-foreground">—</span>}</TableCell>
                              <TableCell className="text-sm">{c.actualEnd ? formatDate(c.actualEnd as any) : <span className="text-muted-foreground">—</span>}</TableCell>
                              <TableCell className="text-sm">{c.cancelledAt ? formatDate(c.cancelledAt as any) : <span className="text-muted-foreground">—</span>}</TableCell>
                              <TableCell className="text-sm">{c.createdAt ? formatDate(c.createdAt as any) : "—"}</TableCell>
                            </>}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                </div>
              )}
            </CardContent>
          </Card>
          <div className="flex items-center justify-between pt-3 print:hidden">
            <p className="text-sm text-muted-foreground">Page {page} of {totalPages}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1 || isFetching} onClick={() => setPage(value => value - 1)}>Previous</Button>
              <Button variant="outline" size="sm" disabled={page >= totalPages || isFetching} onClick={() => setPage(value => value + 1)}>Next</Button>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
