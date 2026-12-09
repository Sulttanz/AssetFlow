import { useCallback, useEffect, useMemo, useState } from "react";
import { useUrlFilter } from "@/hooks/use-url-filter";
import { useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, History, Loader2, Printer, Search, ShieldOff } from "lucide-react";
import { ACCESS_TYPE_LABELS, ACCESS_TYPES, type AccessType } from "@shared/access-governance";
import {
  ACCESS_ENTITLEMENT_TIER_LABELS,
  ACCESS_ENTITLEMENT_TIERS,
  type AccessEntitlementTier,
  ACCESS_AUTO_APPROVAL_NOTE,
  ACCESS_SELF_APPROVAL_FLAG,
  ACCESS_SELF_FULFILLMENT_FLAG,
  type AccessSodRuleScope,
  type AccessReviewCadence,
} from "@shared/access-governance-workflow";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { formatDateDisplay } from "@/lib/date-utils";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useTablePageSizePreference } from "@/hooks/use-table-page-size-preference";
import { useLanguage } from "@/hooks/use-language";
import Header from "@/components/layout/header";
import { SearchablePicker, type PickerOption } from "@/components/access-governance/searchable-picker";
import { AccessRequestWizard, type AccessCatalogItem } from "@/components/access-governance/request-wizard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { CalendarDateField } from "@/components/ui/calendar-date-field";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

type Employee = {
  id: string;
  employeeId: string | null;
  firstName: string;
  lastName: string;
  email: string | null;
  department: string | null;
  departmentDetails?: { name: string } | null;
  status: string;
};

type AccessStatus = "pending_approval" | "pending_provisioning" | "active" | "rejected" | "revoked" | "expired";
type AccessRecord = {
  id: string;
  employeeId: string;
  applicationName: string;
  accessType: AccessType;
  catalogSource: "application" | "server" | "asset" | "dropdown" | "legacy";
  catalogItemId: string | null;
  privilegeLevel: string;
  accountUsername: string | null;
  businessJustification: string;
  grantDate: string;
  expiresAt: string | null;
  status: AccessStatus;
  grantType: "permanent" | "time_bound";
  expiryState: "active" | "expiring" | "expired" | "revoked";
  criticalSystem: boolean;
  systemOwner: string | null;
  systemOwnerEmployeeIds: string[];
  reviewCadence: AccessReviewCadence;
  reviewDue: boolean;
  reviewDueReason: string | null;
  certificationCount: number;
  certificationTrail: Array<{
    certifierName: string;
    certifierUserId: string | null;
    certifierRole: string | null;
    certifiedAt: string;
    reason: string;
    nextReviewAt: string | null;
  }>;
  nextReviewAt: string | null;
  lastCertifiedAt: string | null;
  ticketReference: string | null;
  sodOverrideReason: string | null;
  approvalPolicyFlag: "auto_approved" | "self_approved" | null;
  selfFulfilledByPolicy: boolean;
  sodConflicts: Array<{
    existingAccessRightId: string;
    existingSystemName: string;
    existingTier: string;
    requestedTier: string;
    ruleScope?: AccessSodRuleScope;
    ruleDescription: string;
  }>;
  requestedAt: string | null;
  requestedByUserId: string | null;
  requestedBy: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  approvalReason: string | null;
  rejectedAt: string | null;
  rejectedBy: string | null;
  rejectionReason: string | null;
  provisionedAt: string | null;
  provisionedBy: string | null;
  provisioningEvidence: string | null;
  lastCertifiedBy: string | null;
  lastCertifiedRole: string | null;
  lastCertificationReason: string | null;
  revocationReason: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  employee: Employee;
};

type AccessResponse = {
  records: AccessRecord[];
  total: number;
  page: number;
  pageSize: number;
  expirySummary: {
    expiring: number;
    expired: number;
    pendingApproval: number;
    pendingProvisioning: number;
    reviewDue: number;
  };
  approvalPolicy?: {
    requireAccessApproval: boolean;
    allowSelfApproval: boolean;
    allowSelfFulfillment: boolean;
  };
};

type AccessEvent = {
  id: string;
  eventType: string;
  actorSnapshot: string;
  reason: string;
  payload: Record<string, unknown>;
  occurredAt: string;
};

type SodRule = {
  id: string;
  tierA: AccessEntitlementTier;
  tierB: AccessEntitlementTier;
  description: string;
  scope: AccessSodRuleScope;
  isActive: boolean;
};

type RevocationChecklistItem = {
  employeeId: string;
  employeeName: string;
  department: string | null;
  trigger: "asset_return" | "offboarding";
  triggerDate: string | null;
  handoverNumber: string | null;
  assetName: string | null;
  openAccessRights: Array<{ id: string; applicationName: string; status: string }>;
};

type StatusFilter =
  | "all"
  | "pending_approval"
  | "pending_provisioning"
  | "active"
  | "expiring_soon"
  | "expired_overdue"
  | "expiry_review"
  | "review_due"
  | "revoked"
  | "rejected";
type ActionMode = "approve" | "reject" | "provision" | "revoke" | "certify" | "renew";
type ActionState = { record: AccessRecord; mode: ActionMode } | null;
type PageSize = 20 | 50;
type BulkActionResult = {
  action: string;
  completed: string[];
  skipped: Array<{ id: string; reason: string; label: string }>;
};

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message ?? "Could not load access governance data");
  }
  return response.json();
}

function csvCell(value: unknown) {
  const raw = value == null ? "" : String(value);
  const text = /^[\s]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${text.replace(/"/g, '""')}"`;
}

function translateApprovalReason(reason: string, t: (key: string) => string) {
  if (reason === ACCESS_AUTO_APPROVAL_NOTE) return t(ACCESS_AUTO_APPROVAL_NOTE);
  const selfApprovalPrefix = `${ACCESS_SELF_APPROVAL_FLAG}: `;
  if (reason.startsWith(selfApprovalPrefix)) {
    return `${t(ACCESS_SELF_APPROVAL_FLAG)}: ${reason.slice(selfApprovalPrefix.length)}`;
  }
  const selfFulfillmentPrefix = `${ACCESS_SELF_FULFILLMENT_FLAG}: `;
  if (reason.startsWith(selfFulfillmentPrefix)) {
    return `${t(ACCESS_SELF_FULFILLMENT_FLAG)}: ${reason.slice(selfFulfillmentPrefix.length)}`;
  }
  return reason;
}

function eventTimestamp(value: string, language: "en" | "ar") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const time = date.toLocaleTimeString(language === "ar" ? "ar-SA" : "en-GB", { hour: "2-digit", minute: "2-digit" });
  return `${formatDateDisplay(value)} ${time}`;
}

export default function AccessGovernance() {
  const { toast } = useToast();
  const { user } = useAuth();
  const { t, language } = useLanguage();
  const [, navigate] = useLocation();
  const permissions = user?.permissions ?? [];
  const canRequest = permissions.includes("access_request_create") || permissions.includes("system_admin");
  const canApprove = permissions.includes("access_request_approve") || permissions.includes("system_admin");
  const canProvision = permissions.includes("access_request_provision") || permissions.includes("system_admin");
  const canRevoke = permissions.includes("access_request_revoke") || permissions.includes("system_admin");
  const canCertify = permissions.includes("access_review_certify") || permissions.includes("system_admin");
  const userEmployeeId = (user as any)?.employeeId as string | undefined;
  const canManageRules = permissions.includes("access_sod_rule_manage") || permissions.includes("system_admin");

  const [employeeFilter, setEmployeeFilter] = useUrlFilter<string>("employeeId", "all");
  const [systemFilter, setSystemFilter] = useUrlFilter<string>("target", "all");
  const [departmentFilter, setDepartmentFilter] = useUrlFilter<string>("department", "all");
  const [privilegeFilter, setPrivilegeFilter] = useUrlFilter<"all" | AccessEntitlementTier>("privilegeTier", "all", ["all", ...ACCESS_ENTITLEMENT_TIERS]);
  const [grantTypeFilter, setGrantTypeFilter] = useUrlFilter<"all" | "permanent" | "time_bound">("grantType", "all", ["all", "permanent", "time_bound"]);
  const [criticalFilter, setCriticalFilter] = useUrlFilter<"all" | "critical" | "noncritical">("criticalSystem", "all", ["all", "critical", "noncritical"]);
  const [statusFilter, setStatusFilter] = useUrlFilter<StatusFilter>("status", "all", [
    "all", "pending_approval", "pending_provisioning", "active", "expiring_soon",
    "expired_overdue", "expiry_review", "review_due", "revoked", "rejected",
  ]);
  const [expiryAfter, setExpiryAfter] = useUrlFilter<string>("expiryAfter", "");
  const [expiryBefore, setExpiryBefore] = useUrlFilter<string>("expiryBefore", "");
  const [search, setSearch] = useUrlFilter<string>("search", "");
  const [view, setView] = useUrlFilter<"matrix" | "reviews">("view", "matrix", ["matrix", "reviews"]);
  const [pageSize, setPageSize] = useTablePageSizePreference({
    userId: user?.id,
    field: "accessGovernancePageSize",
  });
  const [page, setPage] = useState(1);
  const [reviewDueOnly, setReviewDueOnly] = useState(false);
  const [selectedGrantIds, setSelectedGrantIds] = useState<string[]>([]);
  const [bulkDialogMode, setBulkDialogMode] = useState<"certify" | "revoke" | null>(null);
  const [bulkReason, setBulkReason] = useState("");
  const [bulkActionResult, setBulkActionResult] = useState<BulkActionResult | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [actionState, setActionState] = useState<ActionState>(null);
  const [actionReason, setActionReason] = useState("");
  const [historyRecord, setHistoryRecord] = useState<AccessRecord | null>(null);
  const [sodRuleDialogOpen, setSodRuleDialogOpen] = useState(false);
  const [newRule, setNewRule] = useState<{ tierA: AccessEntitlementTier; tierB: AccessEntitlementTier; scope: AccessSodRuleScope; description: string }>({
    tierA: "read_only",
    tierB: "admin_privileged",
    scope: "global",
    description: "",
  });
  const resetFilters = useCallback(() => {
    setPage(1);
    setReviewDueOnly(false);
    const url = new URL(window.location.href);
    for (const key of [
      "employeeId", "target", "department", "privilegeTier", "grantType", "criticalSystem",
      "status", "expiryAfter", "expiryBefore", "search",
    ]) url.searchParams.delete(key);
    navigate(`${url.pathname}${url.search}${url.hash}`);
  }, [navigate]);
  const hasActiveFilters = reviewDueOnly || employeeFilter !== "all" || systemFilter !== "all" ||
    departmentFilter !== "all" || privilegeFilter !== "all" || grantTypeFilter !== "all" ||
    criticalFilter !== "all" || statusFilter !== "all" || Boolean(expiryAfter || expiryBefore || search.trim());
  useEffect(() => {
    const handleReset = () => resetFilters();
    window.addEventListener("assetflow:reset-access-governance-filters", handleReset);
    return () => window.removeEventListener("assetflow:reset-access-governance-filters", handleReset);
  }, [resetFilters]);
  useEffect(() => setPage(1), [view]);

  const { data: employees = [], isLoading: employeesLoading } = useQuery<Employee[]>({ queryKey: ["/api/employees"] });
  const { data: catalog = [], isLoading: catalogLoading } = useQuery<AccessCatalogItem[]>({
    queryKey: ["/api/access-governance/catalog"],
  });
  const { data: rules = [] } = useQuery<SodRule[]>({ queryKey: ["/api/access-governance/sod-rules"] });
  const { data: revocationChecklist = [] } = useQuery<RevocationChecklistItem[]>({
    queryKey: ["/api/access-governance/revocation-checklist"],
  });

  const catalogOptions = useMemo<PickerOption[]>(() => [
    { value: "all", label: t("All targets and historical grants") },
    ...catalog.map(item => ({
      value: item.key,
      label: item.label,
      description: item.criticalSystem ? t("Critical system") : item.source === "server" ? t("Infrastructure server") : t("CMDB application"),
    })),
  ], [catalog, t]);
  const employeeOptions = useMemo<PickerOption[]>(() => [
    { value: "all", label: t("All employees") },
    ...employees.map(employee => ({
      value: employee.id,
      label: `${employee.firstName} ${employee.lastName}`,
      description: [employee.employeeId, employee.departmentDetails?.name ?? employee.department, employee.status === "disabled" ? t("Disabled") : ""].filter(Boolean).join(" · "),
    })),
  ], [employees, t]);
  const departmentOptions = useMemo(() => Array.from(new Set(employees.map(employee => (employee.departmentDetails?.name ?? employee.department)?.trim()).filter((value): value is string => Boolean(value)))).sort(), [employees]);
  const selectedCatalog = catalog.find(item => item.key === systemFilter);

  const queryUrl = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), status: statusFilter });
    if (view === "reviews") {
      params.set("reviewView", "true");
      if (reviewDueOnly) params.set("reviewDueOnly", "true");
    }
    if (search.trim()) params.set("search", search.trim());
    if (employeeFilter !== "all") params.set("employeeId", employeeFilter);
    if (selectedCatalog) {
      params.set("catalogSource", selectedCatalog.source);
      params.set("catalogItemId", selectedCatalog.id);
    }
    if (departmentFilter !== "all") params.set("department", departmentFilter);
    if (privilegeFilter !== "all") params.set("privilegeTier", privilegeFilter);
    if (grantTypeFilter !== "all") params.set("grantType", grantTypeFilter);
    if (criticalFilter !== "all") params.set("criticalSystem", criticalFilter);
    if (expiryAfter) params.set("expiryAfter", expiryAfter);
    if (expiryBefore) params.set("expiryBefore", expiryBefore);
    return `/api/access-governance?${params.toString()}`;
  }, [criticalFilter, departmentFilter, employeeFilter, expiryAfter, expiryBefore, grantTypeFilter, page, pageSize, privilegeFilter, reviewDueOnly, search, selectedCatalog, statusFilter, view]);

  const { data, isLoading, isError, error } = useQuery<AccessResponse>({
    queryKey: ["/api/access-governance", queryUrl],
    queryFn: () => fetchJson<AccessResponse>(queryUrl),
  });
  const { data: events = [] } = useQuery<AccessEvent[]>({
    queryKey: ["/api/access-governance/events", historyRecord?.id],
    queryFn: () => fetchJson<AccessEvent[]>(`/api/access-governance/${historyRecord!.id}/events`),
    enabled: Boolean(historyRecord),
  });
  const chronologicalEvents = useMemo(
    () => [...events].sort((left, right) => new Date(left.occurredAt).getTime() - new Date(right.occurredAt).getTime()),
    [events],
  );
  const visibleReviewRecords = view === "reviews" ? (data?.records ?? []) : [];
  const allVisibleSelected = visibleReviewRecords.length > 0 &&
    visibleReviewRecords.every(record => selectedGrantIds.includes(record.id));
  const canCertifySelected = canCertify || Boolean(userEmployeeId && visibleReviewRecords.some(record =>
    selectedGrantIds.includes(record.id) && record.systemOwnerEmployeeIds?.includes(userEmployeeId),
  ));

  useEffect(() => setPage(1), [
    employeeFilter, systemFilter, departmentFilter, privilegeFilter, grantTypeFilter,
    criticalFilter, statusFilter, expiryAfter, expiryBefore, search, pageSize,
  ]);
  useEffect(() => setSelectedGrantIds([]), [queryUrl]);

  const invalidateGovernance = async (employeeId?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/access-governance"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/access-governance/revocation-checklist"] }),
      ...(employeeId ? [
        queryClient.invalidateQueries({ queryKey: [`/api/employees/${employeeId}/access-rights`] }),
        queryClient.invalidateQueries({ queryKey: [`/api/employees/${employeeId}/offboarding-review`] }),
      ] : []),
    ]);
  };

  const actionMutation = useMutation({
    mutationFn: async ({ record, mode, reason }: { record: AccessRecord; mode: ActionMode; reason: string }) => {
      const endpoint = mode === "revoke" || mode === "renew"
        ? `/api/employees/${record.employeeId}/access-rights/${record.id}/${mode === "renew" ? "extend" : "revoke"}`
        : `/api/access-governance/${record.id}/${mode}`;
      const body = mode === "provision" ? { evidence: reason } :
        mode === "renew" ? { days: 90, businessJustification: reason } : { reason };
      const response = await apiRequest("POST", endpoint, body);
      return response.json();
    },
    onSuccess: async () => {
      const employeeId = actionState?.record.employeeId;
      await invalidateGovernance(employeeId);
      const finishedAction = actionState?.mode;
      setActionState(null);
      setActionReason("");
      toast({ title: finishedAction ? t(`${finishedAction[0].toUpperCase()}${finishedAction.slice(1)} recorded`) : t("Access action recorded") });
    },
    onError: (mutationError: Error) => toast({
      title: t("Could not update access grant"),
      description: t(mutationError.message),
      variant: "destructive",
    }),
  });

  const bulkActionMutation = useMutation({
    mutationFn: async () => {
      if (!bulkDialogMode) throw new Error("Select an access action.");
      const response = await apiRequest("POST", `/api/access-grants/bulk-${bulkDialogMode}`, {
        accessRightIds: selectedGrantIds,
        reason: bulkReason.trim(),
      });
      return response.json() as Promise<{ action: string; completed: string[]; skipped: Array<{ id: string; reason: string }> }>;
    },
    onSuccess: async result => {
      const skipped = result.skipped.map(item => {
        const record = visibleReviewRecords.find(candidate => candidate.id === item.id);
        return {
          ...item,
          label: record
            ? `${record.employee.firstName} ${record.employee.lastName} · ${record.applicationName}`
            : item.id,
        };
      });
      setBulkActionResult({ action: result.action, completed: result.completed, skipped });
      await invalidateGovernance();
      setSelectedGrantIds([]);
      setBulkDialogMode(null);
      setBulkReason("");
      toast({
        title: t(result.action === "certify" ? "Bulk certification finished" : "Bulk revocation finished"),
        description: `${t("Completed")}: ${result.completed.length} · ${t("Skipped")}: ${result.skipped.length}`,
      });
    },
    onError: (mutationError: Error) => toast({
      title: t("Could not update selected grants"),
      description: mutationError.message,
      variant: "destructive",
    }),
  });

  const ruleCreateMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/access-governance/sod-rules", newRule);
      return response.json();
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/access-governance/sod-rules"] });
      setNewRule({ tierA: "read_only", tierB: "admin_privileged", scope: "global", description: "" });
      setSodRuleDialogOpen(false);
      toast({ title: t("SoD rule added") });
    },
    onError: (mutationError: Error) => toast({ title: t("Could not add SoD rule"), description: mutationError.message, variant: "destructive" }),
  });
  const ruleUpdateMutation = useMutation({
    mutationFn: async ({ rule, isActive }: { rule: SodRule; isActive: boolean }) => {
      const response = await apiRequest("PATCH", `/api/access-governance/sod-rules/${rule.id}`, { isActive });
      return response.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/access-governance/sod-rules"] }),
    onError: (mutationError: Error) => toast({ title: t("Could not update SoD rule"), description: mutationError.message, variant: "destructive" }),
  });

  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  const statusLabel = (record: AccessRecord) => {
    if (record.status === "pending_approval") return t("Pending Approval");
    if (record.status === "pending_provisioning") return t("Pending Provisioning");
    if (record.status === "rejected") return t("Rejected");
    if (record.status === "revoked") return t("Revoked");
    if (record.status === "expired" || record.expiryState === "expired") return t("Expired / Overdue");
    if (record.expiryState === "expiring") return t("Expiring Soon");
    return t("Active");
  };
  const statusVariant = (record: AccessRecord) => {
    if (record.status === "rejected" || record.status === "expired" || record.expiryState === "expired") return "destructive" as const;
    if (record.status === "pending_approval" || record.status === "pending_provisioning" || record.expiryState === "expiring" || record.reviewDue) return "outline" as const;
    if (record.status === "active") return "default" as const;
    return "secondary" as const;
  };
  const openAction = (record: AccessRecord, mode: ActionMode) => {
    setActionState({ record, mode });
    setActionReason("");
  };

  const exportCsv = async () => {
    try {
      const filterParams = new URLSearchParams(queryUrl.split("?")[1] ?? "");
      filterParams.set("page", "1");
      filterParams.set("pageSize", "50");
      const firstPage = await fetchJson<AccessResponse>(`/api/access-governance?${new URLSearchParams(filterParams).toString()}`);
      const allRecords = [...firstPage.records];
      for (let nextPage = 2; nextPage <= Math.ceil(firstPage.total / 50); nextPage += 1) {
        filterParams.set("page", String(nextPage));
        const response = await fetchJson<AccessResponse>(`/api/access-governance?${filterParams.toString()}`);
        allRecords.push(...response.records);
      }
      const columns = [
        t("Employee"), t("Department"), t("Target"), t("Access type"), t("Account username"),
        t("Entitlement tier"), t("Grant type"), t("Start date"), t("Expiry date"), t("Status"),
        t("Critical system"), t("System owner"), t("Requested by"), t("Requested at"),
        t("Ticket or change reference"), t("Business justification"), t("SoD conflict details"),
        t("SoD override justification"), t("Approved by"), t("Approved at"), t("Approval reason"),
        t("Approval policy flag"),
        t("Fulfillment policy flag"),
        t("Rejected by"), t("Rejected at"), t("Rejection reason"), t("Provisioned by"),
        t("Provisioned at"), t("Provisioning evidence"), t("Review cadence"), t("Next review date"),
        t("Last certified by"), t("Last certified at"), t("Revoked by"), t("Revoked at"),
        t("Revocation reason"), t("Last certifier role"), t("Last certification reason"),
        t("Certification count"), t("Certification trail"),
      ];
      const rows = allRecords.map(record => [
        `${record.employee.firstName} ${record.employee.lastName}`,
        record.employee.department ?? record.employee.departmentDetails?.name ?? "",
        record.applicationName,
        t(ACCESS_TYPE_LABELS[record.accessType] ?? record.accessType),
        record.accountUsername ?? "",
        ACCESS_ENTITLEMENT_TIER_LABELS[record.privilegeLevel as AccessEntitlementTier] ?? record.privilegeLevel,
        record.grantType === "time_bound" ? t("Time-Bound") : t("Permanent"),
        formatDateDisplay(record.grantDate),
        record.expiresAt ? formatDateDisplay(record.expiresAt) : t("No expiry"),
        statusLabel(record),
        record.criticalSystem ? t("Yes") : t("No"),
        record.systemOwner ?? "",
        record.requestedBy ?? "",
        record.requestedAt ? eventTimestamp(record.requestedAt, language) : "",
        record.ticketReference ?? "",
        record.businessJustification,
        (record.sodConflicts ?? []).map(conflict =>
          `${conflict.existingSystemName} (${conflict.existingTier}) conflicts with ${conflict.requestedTier} [${conflict.ruleScope === "same_target" ? t("Same CMDB Target") : t("Any Target / Global")}]: ${conflict.ruleDescription} [${conflict.existingAccessRightId}]`,
        ).join(" | "),
        record.sodOverrideReason ?? "",
        record.approvedBy ?? "",
        record.approvedAt ? eventTimestamp(record.approvedAt, language) : "",
        record.approvalReason ?? "",
        record.approvalPolicyFlag === "auto_approved"
          ? t(ACCESS_AUTO_APPROVAL_NOTE)
          : record.approvalPolicyFlag === "self_approved" ? t(ACCESS_SELF_APPROVAL_FLAG) : "",
        record.selfFulfilledByPolicy ? t(ACCESS_SELF_FULFILLMENT_FLAG) : "",
        record.rejectedBy ?? "",
        record.rejectedAt ? eventTimestamp(record.rejectedAt, language) : "",
        record.rejectionReason ?? "",
        record.provisionedBy ?? "",
        record.provisionedAt ? eventTimestamp(record.provisionedAt, language) : "",
        record.provisioningEvidence ?? "",
        t(({ quarterly: "Quarterly", semi_annual: "Semi-Annual", annual: "Annual", manual: "Manual / On-Demand" } as const)[record.reviewCadence] ?? "Quarterly"),
        record.nextReviewAt ? formatDateDisplay(record.nextReviewAt) : "",
        record.lastCertifiedBy ?? "",
        record.lastCertifiedAt ? eventTimestamp(record.lastCertifiedAt, language) : "",
        record.revokedBy ?? "",
        record.revokedAt ? eventTimestamp(record.revokedAt, language) : "",
        record.revocationReason ?? "",
        record.lastCertifiedRole ?? "",
        record.lastCertificationReason ?? "",
        record.certificationCount ?? 0,
        (record.certificationTrail ?? []).map(certification =>
          `${certification.certifierName} (${certification.certifierRole ?? ""}) · ${eventTimestamp(certification.certifiedAt, language)} · ${certification.reason} · ${t("Next review")}: ${certification.nextReviewAt ? formatDateDisplay(certification.nextReviewAt) : ""}`,
        ).join(" | "),
      ]);
      const csv = "\uFEFF" + [columns, ...rows].map(row => row.map(csvCell).join(",")).join("\r\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `access-governance-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (exportError) {
      toast({
        title: t("Could not export access records"),
        description: exportError instanceof Error ? exportError.message : t("Try again."),
        variant: "destructive",
      });
    }
  };

  const exportHistoryCsv = () => {
    if (!historyRecord) return;
    const certifications = chronologicalEvents.filter(event => event.eventType === "Certified");
    const columns = [t("Event"), t("Target"), t("Employee"), t("Actor"), t("Actor role"), t("Timestamp"), t("Reason"), t("Fulfillment policy flag")];
    columns.push(t("Certification count"), t("Certification trail"));
    const rows = chronologicalEvents.map(event => [
      t(event.eventType),
      historyRecord.applicationName,
      `${historyRecord.employee.firstName} ${historyRecord.employee.lastName}`,
      event.actorSnapshot,
      typeof event.payload?.certifierRole === "string" ? event.payload.certifierRole : "",
      eventTimestamp(event.occurredAt, language),
      event.reason,
      event.payload?.fulfillmentPolicyFlag === "self_fulfilled_by_policy"
        ? t(ACCESS_SELF_FULFILLMENT_FLAG)
        : "",
    ]);
    rows.unshift([
      t("Certification summary"),
      historyRecord.applicationName,
      `${historyRecord.employee.firstName} ${historyRecord.employee.lastName}`,
      "",
      "",
      "",
      "",
      "",
      String(certifications.length),
      certifications.map(event =>
        `${event.actorSnapshot} (${typeof event.payload?.certifierRole === "string" ? event.payload.certifierRole : ""}) · ${eventTimestamp(event.occurredAt, language)} · ${event.reason} · ${t("Next review")}: ${typeof event.payload?.nextReviewAt === "string" ? formatDateDisplay(event.payload.nextReviewAt) : ""}`,
      ).join(" | "),
    ]);
    const csv = "\uFEFF" + [columns, ...rows].map(row => row.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `access-history-${historyRecord.id}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const actionTitle = actionState ? t({
    approve: "Approve access request",
    reject: "Reject access request",
    provision: "Record provisioning",
    revoke: "Revoke access",
    certify: "Certify access review",
    renew: "Renew access grant",
  }[actionState.mode]) : "";
  const actionFieldLabel = actionState?.mode === "provision" ? t("Provisioning evidence") :
    actionState?.mode === "certify" ? t("Certification reason") :
      actionState?.mode === "renew" ? t("Renewal reason") :
      actionState?.mode === "approve" ? t("Approval reason") :
        actionState?.mode === "reject" ? t("Rejection reason") : t("Revocation reason");

  return (
    <div data-testid="access-governance-page" dir={language === "ar" ? "rtl" : "ltr"}>
      <Header
        title={view === "reviews" ? t("Access Review") : t("Access Governance")}
        description={view === "reviews"
          ? t("Review current access, cadence, due dates, and certification evidence.")
          : t("Govern CMDB and infrastructure access from request through periodic review and revocation.")}
        showAddButton={false}
        showSearch={false}
      />
      <main className="space-y-5 p-4 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{view === "reviews" ? t("Current access review") : t("Access matrix and active grants")}</h2>
            <p className="text-sm text-muted-foreground">{view === "reviews"
              ? t("Review each active user's entitlement, target cadence, next review date, and certification evidence.")
              : t("Requests stay inactive until they are approved and technical fulfillment is recorded.")}</p>
          </div>
          <div className="flex flex-wrap gap-2 print:hidden">
            {view === "matrix" && canRequest && <Button onClick={() => setWizardOpen(true)}>{t("Request access")}</Button>}
            {view === "matrix" && canManageRules && <Button variant="outline" onClick={() => setSodRuleDialogOpen(true)}>{t("Manage SoD rules")}</Button>}
            {view === "matrix" && <Button variant="outline" onClick={() => setView("reviews")}>{t("Access Review")}</Button>}
            {view === "reviews" && <Button variant="outline" onClick={() => setView("matrix")}>{t("Access matrix")}</Button>}
            {view === "reviews" && <Button variant={reviewDueOnly ? "default" : "outline"} aria-pressed={reviewDueOnly} onClick={() => setReviewDueOnly(value => !value)}>{t("Due / Overdue only")}</Button>}
            {hasActiveFilters && <Button variant="outline" onClick={resetFilters}>{t("Reset filters")}</Button>}
            <Button variant="outline" onClick={exportCsv} disabled={isLoading || total === 0}><Download className="me-2 h-4 w-4" />{t("Export CSV")}</Button>
            <Button variant="outline" onClick={() => window.print()}><Printer className="me-2 h-4 w-4" />{t("Print")}</Button>
          </div>
        </div>

        {view === "matrix" && <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {([
            ["pending_approval", t("Pending Approval"), data?.expirySummary?.pendingApproval ?? 0, "border-indigo-200 bg-indigo-50 text-indigo-950"],
            ["pending_provisioning", t("Pending Provisioning"), data?.expirySummary?.pendingProvisioning ?? 0, "border-sky-200 bg-sky-50 text-sky-950"],
            ["expiring_soon", t("Expiring Soon"), data?.expirySummary?.expiring ?? 0, "border-amber-300 bg-amber-50 text-amber-950"],
            ["expired_overdue", t("Expired / Overdue"), data?.expirySummary?.expired ?? 0, "border-red-300 bg-red-50 text-red-950"],
            ["review_due", t("Reviews Due"), data?.expirySummary?.reviewDue ?? 0, "border-violet-200 bg-violet-50 text-violet-950"],
          ] as const).map(([status, label, count, className]) => (
            <button
              key={status}
              type="button"
              aria-pressed={statusFilter === status}
              onClick={() => statusFilter === status ? resetFilters() : setStatusFilter(status)}
              className={`rounded-xl border p-4 text-start transition hover:brightness-[0.98] ${className} ${statusFilter === status ? "ring-2 ring-primary" : ""}`}
            >
              <span className="flex items-center justify-between gap-2 text-sm font-medium">
                {label}<Badge variant="outline">{count}</Badge>
              </span>
            </button>
          ))}
        </section>}

        <Card>
          <CardContent className="space-y-4 p-4">
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <div className="relative">
                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  placeholder={t("Search employee, department, target, or ticket…")}
                  className="ps-9"
                  aria-label={t("Search access records")}
                />
              </div>
              <SearchablePicker
                id="access-filter-employee"
                ariaLabel={t("Filter by employee")}
                value={employeeFilter}
                onChange={setEmployeeFilter}
                options={employeeOptions}
                placeholder={employeesLoading ? t("Loading employees…") : t("All employees")}
                searchPlaceholder={t("Search employees…")}
                disabled={employeesLoading}
              />
              <SearchablePicker
                id="access-filter-target"
                ariaLabel={t("Filter by CMDB target")}
                value={systemFilter}
                onChange={setSystemFilter}
                options={catalogOptions}
                placeholder={catalogLoading ? t("Loading targets…") : t("All targets and historical grants")}
                searchPlaceholder={t("Search applications and servers…")}
                disabled={catalogLoading}
              />
              <Select value={departmentFilter} onValueChange={setDepartmentFilter}>
                <SelectTrigger aria-label={t("Filter by department")}><SelectValue placeholder={t("All departments")} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("All departments")}</SelectItem>
                  {departmentOptions.map(department => <SelectItem key={department} value={department}>{department}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={privilegeFilter} onValueChange={value => setPrivilegeFilter(value as "all" | AccessEntitlementTier)}>
                <SelectTrigger aria-label={t("Filter by entitlement tier")}><SelectValue placeholder={t("All tiers")} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("All tiers")}</SelectItem>
                  {ACCESS_ENTITLEMENT_TIERS.map(tier => <SelectItem key={tier} value={tier}>{t(ACCESS_ENTITLEMENT_TIER_LABELS[tier])}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={grantTypeFilter} onValueChange={value => setGrantTypeFilter(value as "all" | "permanent" | "time_bound")}>
                <SelectTrigger aria-label={t("Filter by grant type")}><SelectValue placeholder={t("All grant types")} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("All grant types")}</SelectItem>
                  <SelectItem value="permanent">{t("Permanent")}</SelectItem>
                  <SelectItem value="time_bound">{t("Time-Bound")}</SelectItem>
                </SelectContent>
              </Select>
              <Select value={criticalFilter} onValueChange={value => setCriticalFilter(value as "all" | "critical" | "noncritical")}>
                <SelectTrigger aria-label={t("Filter by criticality")}><SelectValue placeholder={t("All systems")} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("All systems")}</SelectItem>
                  <SelectItem value="critical">{t("Critical systems only")}</SelectItem>
                  <SelectItem value="noncritical">{t("Non-critical systems")}</SelectItem>
                </SelectContent>
              </Select>
              <Select value={view === "reviews" ? "active" : statusFilter} onValueChange={value => setStatusFilter(value as StatusFilter)} disabled={view === "reviews"}>
                <SelectTrigger aria-label={t("Filter by status")}><SelectValue placeholder={t("All statuses")} /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("All statuses")}</SelectItem>
                  <SelectItem value="pending_approval">{t("Pending Approval")}</SelectItem>
                  <SelectItem value="pending_provisioning">{t("Pending Provisioning")}</SelectItem>
                  <SelectItem value="active">{t("Active")}</SelectItem>
                  <SelectItem value="expiring_soon">{t("Expiring Soon")}</SelectItem>
                  <SelectItem value="expired_overdue">{t("Expired / Overdue")}</SelectItem>
                   {statusFilter === "expiry_review" && <SelectItem value="expiry_review">{t("Expired / Overdue")}</SelectItem>}
                  <SelectItem value="review_due">{t("Reviews Due")}</SelectItem>
                  <SelectItem value="revoked">{t("Revoked")}</SelectItem>
                  <SelectItem value="rejected">{t("Rejected")}</SelectItem>
                </SelectContent>
              </Select>
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label htmlFor="access-expiry-after" className="text-xs">{t("Expiry from")}</Label>
                  <CalendarDateField id="access-expiry-after" value={expiryAfter} onChange={event => setExpiryAfter(event.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="access-expiry-before" className="text-xs">{t("Expiry to")}</Label>
                  <CalendarDateField id="access-expiry-before" value={expiryBefore} onChange={event => setExpiryBefore(event.target.value)} />
                </div>
              </div>
            </div>

            {isError && (
              <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                {error instanceof Error ? error.message : t("Could not load access governance records.")}
              </div>
            )}

            {view === "reviews" && (
              <>
              {selectedGrantIds.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 p-3">
                  <span className="text-sm font-medium">{selectedGrantIds.length} {t("selected grants")}</span>
                  <div className="flex flex-wrap gap-2">
                    {canCertifySelected && <Button size="sm" onClick={() => { setBulkDialogMode("certify"); setBulkReason(""); }}>{t("Certify Selected")} ({selectedGrantIds.length})</Button>}
                    {canRevoke && <Button size="sm" variant="destructive" onClick={() => { setBulkDialogMode("revoke"); setBulkReason(""); }}>{t("Revoke Selected")} ({selectedGrantIds.length})</Button>}
                    <Button size="sm" variant="outline" onClick={() => setSelectedGrantIds([])}>{t("Clear selection")}</Button>
                  </div>
                </div>
              )}
              <div className="overflow-x-auto rounded-md border">
                <Table className="min-w-[1650px]">
                  <TableHeader><TableRow>
                    <TableHead className="w-12">
                      <Checkbox
                        aria-label={t("Select all visible")}
                        checked={allVisibleSelected}
                        onCheckedChange={checked => setSelectedGrantIds(current => checked
                          ? Array.from(new Set([...current, ...visibleReviewRecords.map(record => record.id)]))
                          : current.filter(id => !visibleReviewRecords.some(record => record.id === id)))}
                      />
                    </TableHead>
                    <TableHead>{t("Employee")}</TableHead>
                    <TableHead>{t("Entitlement tier")}</TableHead>
                    <TableHead>{t("CMDB / Infrastructure target")}</TableHead>
                    <TableHead>{t("Account username")}</TableHead>
                    <TableHead>{t("Access type")}</TableHead>
                    <TableHead>{t("Grant type")}</TableHead>
                    <TableHead>{t("System owner")}</TableHead>
                    <TableHead>{t("Review cadence")}</TableHead>
                    <TableHead>{t("Next review")}</TableHead>
                    <TableHead>{t("Last certified by")}</TableHead>
                    <TableHead>{t("Last certifier role")}</TableHead>
                    <TableHead>{t("Last certification reason")}</TableHead>
                    <TableHead className="print:hidden">{t("Actions")}</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {isLoading ? (
                      <TableRow><TableCell colSpan={14} className="py-10 text-center text-muted-foreground"><Loader2 className="me-2 inline h-4 w-4 animate-spin" />{t("Loading access records…")}</TableCell></TableRow>
                    ) : data?.records.length ? data.records.map(record => (
                      <TableRow key={record.id}>
                        <TableCell>
                          <Checkbox
                            aria-label={`${t("Select grant for")} ${record.employee.firstName} ${record.employee.lastName} · ${record.applicationName}`}
                            checked={selectedGrantIds.includes(record.id)}
                            onCheckedChange={checked => setSelectedGrantIds(current => checked
                              ? Array.from(new Set([...current, record.id]))
                              : current.filter(id => id !== record.id))}
                          />
                        </TableCell>
                        <TableCell>
                          <div className="font-medium">{record.employee.firstName} {record.employee.lastName}</div>
                          <div className="text-xs text-muted-foreground">{record.employee.employeeId || record.employee.email || "—"}</div>
                        </TableCell>
                        <TableCell>{t(ACCESS_ENTITLEMENT_TIER_LABELS[record.privilegeLevel as AccessEntitlementTier] ?? record.privilegeLevel)}</TableCell>
                        <TableCell>
                          <div className="font-medium">{record.applicationName}</div>
                          <div className="text-xs text-muted-foreground">{t(ACCESS_TYPE_LABELS[record.accessType] ?? record.accessType)}</div>
                        </TableCell>
                        <TableCell>{record.accountUsername || "—"}</TableCell>
                        <TableCell>{t(ACCESS_TYPE_LABELS[record.accessType] ?? record.accessType)}</TableCell>
                        <TableCell>{record.grantType === "time_bound" ? t("Time-Bound") : t("Permanent")}</TableCell>
                        <TableCell>{record.systemOwner || "—"}</TableCell>
                        <TableCell>{t(({ quarterly: "Quarterly", semi_annual: "Semi-Annual", annual: "Annual", manual: "Manual / On-Demand" } as const)[record.reviewCadence] ?? "Quarterly")}</TableCell>
                        <TableCell className="whitespace-nowrap">
                          {record.nextReviewAt ? formatDateDisplay(record.nextReviewAt) : t("Not scheduled")}
                          {record.reviewDue && <Badge variant="outline" className="ms-1 border-violet-400 text-violet-700">{t("Overdue")}</Badge>}
                          {record.reviewDueReason && <Badge variant="outline" className="ms-1 border-amber-400 text-amber-800">{t("Role or department changed")}</Badge>}
                        </TableCell>
                        <TableCell>{record.lastCertifiedBy || "—"}</TableCell>
                        <TableCell>{record.lastCertifiedRole || "—"}</TableCell>
                        <TableCell className="max-w-xs whitespace-normal">{record.lastCertificationReason || "—"}</TableCell>
                        <TableCell className="print:hidden">
                          <div className="flex flex-wrap gap-1.5">
                            {(canCertify || Boolean(userEmployeeId && record.systemOwnerEmployeeIds?.includes(userEmployeeId))) &&
                              <Button size="sm" variant="outline" onClick={() => openAction(record, "certify")}>{record.reviewDue ? t("Certify review") : t("Certify")}</Button>}
                            {canRevoke && <Button size="sm" variant="outline" onClick={() => openAction(record, "revoke")}><ShieldOff className="me-1 h-3.5 w-3.5" />{t("Revoke")}</Button>}
                            <Button size="sm" variant="ghost" onClick={() => setHistoryRecord(record)} aria-label={t("View lifecycle audit history")}><History className="me-1 h-3.5 w-3.5" />{t("History")}</Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )) : (
                      <TableRow><TableCell colSpan={14} className="py-12 text-center text-muted-foreground">{t("No active access grants need review.")}</TableCell></TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
              </>
            )}
            {view === "matrix" && <div className="overflow-x-auto rounded-md border">
              <Table className="min-w-[1580px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Employee")}</TableHead>
                    <TableHead>{t("Department")}</TableHead>
                    <TableHead>{t("CMDB / Infrastructure target")}</TableHead>
                    <TableHead>{t("Entitlement tier")}</TableHead>
                    <TableHead>{t("Grant type")}</TableHead>
                    <TableHead>{t("System owner")}</TableHead>
                    <TableHead>{t("Start date")}</TableHead>
                    <TableHead>{t("Expiry date")}</TableHead>
                    <TableHead>{t("Next review")}</TableHead>
                    <TableHead>{t("Status")}</TableHead>
                    <TableHead>{t("Ticket reference")}</TableHead>
                    <TableHead className="print:hidden">{t("Actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isLoading ? (
                    <TableRow><TableCell colSpan={12} className="py-10 text-center text-muted-foreground"><Loader2 className="me-2 inline h-4 w-4 animate-spin" />{t("Loading access records…")}</TableCell></TableRow>
                  ) : data?.records.length ? data.records.map(record => (
                    <TableRow key={record.id}>
                      <TableCell>
                        <div className="font-medium">{record.employee.firstName} {record.employee.lastName}</div>
                        <div className="text-xs text-muted-foreground">{record.employee.employeeId || record.employee.email || "—"}</div>
                      </TableCell>
                      <TableCell>{record.employee.department || record.employee.departmentDetails?.name || "—"}</TableCell>
                      <TableCell>
                        <div className="font-medium">{record.applicationName}</div>
                        <div className="flex flex-wrap gap-1 pt-1">
                          <Badge variant="outline">{t(ACCESS_TYPE_LABELS[record.accessType] ?? record.accessType)}</Badge>
                          {record.criticalSystem && <Badge variant="destructive">{t("Critical")}</Badge>}
                        </div>
                      </TableCell>
                      <TableCell>{t(ACCESS_ENTITLEMENT_TIER_LABELS[record.privilegeLevel as AccessEntitlementTier] ?? record.privilegeLevel)}</TableCell>
                      <TableCell>{record.grantType === "time_bound" ? t("Time-Bound") : t("Permanent")}</TableCell>
                      <TableCell>{record.systemOwner || "—"}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDateDisplay(record.grantDate)}</TableCell>
                      <TableCell className="whitespace-nowrap">{record.expiresAt ? formatDateDisplay(record.expiresAt) : t("No expiry")}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {record.nextReviewAt ? formatDateDisplay(record.nextReviewAt) : "—"}
                        {record.reviewDue && <Badge variant="outline" className="ms-1 border-violet-400 text-violet-700">{t("Due")}</Badge>}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col items-start gap-1">
                          <Badge variant={statusVariant(record)}>{statusLabel(record)}</Badge>
                          {record.approvalPolicyFlag === "auto_approved" && (
                            <Badge variant="outline">{t(ACCESS_AUTO_APPROVAL_NOTE)}</Badge>
                          )}
                          {record.approvalPolicyFlag === "self_approved" && (
                            <Badge variant="outline">{t(ACCESS_SELF_APPROVAL_FLAG)}</Badge>
                          )}
                          {record.selfFulfilledByPolicy && (
                            <Badge variant="outline">{t(ACCESS_SELF_FULFILLMENT_FLAG)}</Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>{record.ticketReference || "—"}</TableCell>
                      <TableCell className="print:hidden">
                        <div className="flex flex-wrap gap-1.5">
                          {canApprove && record.status === "pending_approval" && (
                            <>
                              {record.requestedByUserId === (user as any)?.id && !data?.approvalPolicy?.allowSelfApproval ? (
                                <TooltipProvider>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <span
                                        tabIndex={0}
                                        aria-label={t("Another approver must approve requests you submitted.")}
                                        className="inline-flex"
                                      >
                                        <Button size="sm" variant="outline" disabled>
                                          {t("Approve")}
                                        </Button>
                                      </span>
                                    </TooltipTrigger>
                                    <TooltipContent>{t("Another approver must approve requests you submitted.")}</TooltipContent>
                                  </Tooltip>
                                </TooltipProvider>
                              ) : (
                                <Button size="sm" variant="outline" onClick={() => openAction(record, "approve")}>{t("Approve")}</Button>
                              )}
                              <Button size="sm" variant="outline" onClick={() => openAction(record, "reject")}>{t("Reject")}</Button>
                            </>
                          )}
                          {canProvision && record.status === "pending_provisioning" && !record.provisionedAt &&
                            <Button size="sm" variant="outline" onClick={() => openAction(record, "provision")}>{t("Record fulfillment")}</Button>}
                          {(canCertify || Boolean(userEmployeeId && record.systemOwnerEmployeeIds?.includes(userEmployeeId))) && record.status === "active" &&
                            <Button size="sm" variant="outline" onClick={() => openAction(record, "certify")}>{record.reviewDue ? t("Certify review") : t("Certify")}</Button>}
                          {canRevoke && ["active", "pending_approval", "pending_provisioning", "expired"].includes(record.status) &&
                            <Button size="sm" variant="outline" onClick={() => openAction(record, "revoke")}><ShieldOff className="me-1 h-3.5 w-3.5" />{t("Revoke")}</Button>}
                          {canApprove && (record.expiryState === "expiring" || record.status === "expired") &&
                            <Button size="sm" variant="outline" onClick={() => openAction(record, "renew")}>{t("Renew 90 days")}</Button>}
                          <Button size="sm" variant="ghost" onClick={() => setHistoryRecord(record)} aria-label={t("View lifecycle audit history")}>
                            <History className="me-1 h-3.5 w-3.5" />{t("History")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )) : (
                    <TableRow><TableCell colSpan={12} className="py-12 text-center text-muted-foreground">{t("No access grants match these filters.")}</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>}

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-sm text-muted-foreground">{t("Showing")} {first}–{last} {t("of")} {total} {t("access records")}</div>
              <div className="flex items-center gap-3">
                <Select value={String(pageSize)} onValueChange={value => setPageSize(Number(value) as PageSize)}>
                  <SelectTrigger className="h-9 w-[110px]" aria-label={t("Rows per page")}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="20">20 {t("rows")}</SelectItem>
                    <SelectItem value="50">50 {t("rows")}</SelectItem>
                  </SelectContent>
                </Select>
                <span className="whitespace-nowrap text-sm text-muted-foreground">{t("Page")} {page} {t("of")} {pages}</span>
                <Button variant="outline" size="sm" onClick={() => setPage(current => Math.max(1, current - 1))} disabled={page <= 1 || isLoading}>{t("Previous")}</Button>
                <Button variant="outline" size="sm" onClick={() => setPage(current => Math.min(pages, current + 1))} disabled={page >= pages || isLoading}>{t("Next")}</Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-3 p-4">
            <div>
              <h2 className="font-semibold">{t("Offboarding and asset-return revocation checklist")}</h2>
              <p className="text-sm text-muted-foreground">{t("Review open grants after a return receipt or employee offboarding.")}</p>
            </div>
            {revocationChecklist.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("No open access grants are waiting on an offboarding or asset-return review.")}</p>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>{t("Employee")}</TableHead>
                    <TableHead>{t("Trigger")}</TableHead>
                    <TableHead>{t("Date")}</TableHead>
                    <TableHead>{t("Returned asset")}</TableHead>
                    <TableHead>{t("Open grants")}</TableHead>
                    <TableHead className="print:hidden">{t("Actions")}</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {revocationChecklist.map(item => (
                      <TableRow key={item.employeeId}>
                        <TableCell>
                          <div className="font-medium">{item.employeeName}</div>
                          <div className="text-xs text-muted-foreground">{item.department || "—"}</div>
                        </TableCell>
                        <TableCell>{item.trigger === "asset_return" ? t("Asset returned") : t("Offboarded")}</TableCell>
                        <TableCell>{item.triggerDate ? formatDateDisplay(item.triggerDate) : "—"}</TableCell>
                        <TableCell>{item.assetName ? `${item.assetName}${item.handoverNumber ? ` · ${item.handoverNumber}` : ""}` : "—"}</TableCell>
                        <TableCell>
                          <div className="space-y-1">
                            <Badge variant="outline">{item.openAccessRights.length} {t("grants")}</Badge>
                            <div className="text-xs text-muted-foreground">{item.openAccessRights.map(right => right.applicationName).join(", ")}</div>
                          </div>
                        </TableCell>
                        <TableCell className="print:hidden">
                          <Button size="sm" variant="outline" onClick={() => {
                            setEmployeeFilter(item.employeeId);
                            setStatusFilter("all");
                          }}>{t("Review grants")}</Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold">{t("Segregation-of-duties guardrails")}</h2>
                <p className="text-sm text-muted-foreground">{t("Conflicting entitlement tiers are flagged before submission and require a recorded override.")}</p>
              </div>
              {canManageRules && <Button variant="outline" size="sm" onClick={() => setSodRuleDialogOpen(true)}>{t("Add conflict rule")}</Button>}
            </div>
            {rules.length === 0 ? <p className="text-sm text-muted-foreground">{t("No SoD conflict rules are configured.")}</p> : (
              <div className="flex flex-wrap gap-2">
                {rules.map(rule => (
                  <div key={rule.id} className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${rule.isActive ? "" : "opacity-60"}`}>
                    <span>{t(ACCESS_ENTITLEMENT_TIER_LABELS[rule.tierA])} ↔ {t(ACCESS_ENTITLEMENT_TIER_LABELS[rule.tierB])}</span>
                    <Badge variant="outline">{t(rule.scope === "same_target" ? "Same CMDB Target" : "Any Target / Global")}</Badge>
                    <span className="text-muted-foreground">{rule.description}</span>
                    {canManageRules && <Button size="sm" variant="ghost" onClick={() => ruleUpdateMutation.mutate({ rule, isActive: !rule.isActive })}>
                      {rule.isActive ? t("Deactivate") : t("Reactivate")}
                    </Button>}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </main>

      <AccessRequestWizard open={wizardOpen} onOpenChange={setWizardOpen} initialEmployeeId={employeeFilter === "all" ? undefined : employeeFilter} />

      <Dialog open={Boolean(actionState)} onOpenChange={open => { if (!open) { setActionState(null); setActionReason(""); } }}>
        <DialogContent dir={language === "ar" ? "rtl" : "ltr"}>
          <DialogHeader>
            <DialogTitle>{actionTitle}</DialogTitle>
            <DialogDescription>
              {actionState && `${actionState.record.applicationName} · ${actionState.record.employee.firstName} ${actionState.record.employee.lastName}`}
            </DialogDescription>
          </DialogHeader>
          {actionState?.mode === "certify" && (
            <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
              {t("Assigned system owners and authorized reviewers can certify access. A Global Administrator can certify when no owner is assigned.")}
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor="access-action-reason">{actionFieldLabel}</Label>
            <Textarea
              id="access-action-reason"
              value={actionReason}
              onChange={event => setActionReason(event.target.value)}
              maxLength={4000}
              rows={4}
              placeholder={actionState?.mode === "provision" ? t("Record the change, evidence, or fulfillment reference.") : t("Document the reason for this lifecycle action.")}
              required
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActionState(null)}>{t("Cancel")}</Button>
            <Button
              variant={actionState?.mode === "reject" || actionState?.mode === "revoke" ? "destructive" : "default"}
              onClick={() => actionState && actionReason.trim().length >= 3 && actionMutation.mutate({
                record: actionState.record,
                mode: actionState.mode,
                reason: actionReason.trim(),
              })}
              disabled={!actionState || actionReason.trim().length < 3 || actionMutation.isPending}
            >
              {actionMutation.isPending ? t("Saving…") : t("Confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(bulkDialogMode)} onOpenChange={open => { if (!open) { setBulkDialogMode(null); setBulkReason(""); } }}>
        <DialogContent dir={language === "ar" ? "rtl" : "ltr"}>
          <DialogHeader>
            <DialogTitle>{t(bulkDialogMode === "certify" ? "Certify selected access grants" : "Revoke selected access grants")}</DialogTitle>
            <DialogDescription>{selectedGrantIds.length} {t("selected grants")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="bulk-access-reason">{t(bulkDialogMode === "certify" ? "Certification reason" : "Revocation reason")}</Label>
            <Textarea id="bulk-access-reason" value={bulkReason} onChange={event => setBulkReason(event.target.value)} maxLength={4000} rows={4} required />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDialogMode(null)}>{t("Cancel")}</Button>
            <Button
              variant={bulkDialogMode === "revoke" ? "destructive" : "default"}
              disabled={!bulkDialogMode || selectedGrantIds.length === 0 || bulkReason.trim().length < 3 || bulkActionMutation.isPending}
              onClick={() => bulkActionMutation.mutate()}
            >
              {bulkActionMutation.isPending ? t("Saving…") : t(bulkDialogMode === "certify" ? "Certify Selected" : "Revoke Selected")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(bulkActionResult)} onOpenChange={open => { if (!open) setBulkActionResult(null); }}>
        <DialogContent dir={language === "ar" ? "rtl" : "ltr"}>
          <DialogHeader>
            <DialogTitle>{t("Bulk action results")}</DialogTitle>
            <DialogDescription>
              {t("Completed")}: {bulkActionResult?.completed.length ?? 0} · {t("Skipped")}: {bulkActionResult?.skipped.length ?? 0}
            </DialogDescription>
          </DialogHeader>
          {bulkActionResult?.skipped.length ? (
            <div className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-3" aria-label={t("Skipped grants")}>
              {bulkActionResult.skipped.map(item => (
                <div key={item.id} className="text-sm">
                  <span className="font-medium">{item.label}</span>
                  <span className="block text-muted-foreground">{t(item.reason)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("All selected grants were processed.")}</p>
          )}
          <DialogFooter>
            <Button onClick={() => setBulkActionResult(null)}>{t("Close")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(historyRecord)} onOpenChange={open => { if (!open) setHistoryRecord(null); }}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto" dir={language === "ar" ? "rtl" : "ltr"}>
          <DialogHeader>
            <DialogTitle>{t("Immutable access lifecycle history")}</DialogTitle>
            <DialogDescription>{historyRecord?.applicationName} · {historyRecord?.employee.firstName} {historyRecord?.employee.lastName}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {chronologicalEvents.filter(event => event.eventType === "Certified").length > 0 && (
              <Badge variant="outline">
                {t("Certifications recorded")}: {chronologicalEvents.filter(event => event.eventType === "Certified").length}
              </Badge>
            )}
            {chronologicalEvents.length === 0 ? <p className="text-sm text-muted-foreground">{t("No lifecycle events are recorded for this grant.")}</p> : chronologicalEvents.map(event => (
              <div key={event.id} className="rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge variant="outline">{t(event.eventType)}</Badge>
                  {event.payload?.fulfillmentPolicyFlag === "self_fulfilled_by_policy" && (
                    <Badge variant="outline">{t(ACCESS_SELF_FULFILLMENT_FLAG)}</Badge>
                  )}
                  <span className="text-xs text-muted-foreground">{eventTimestamp(event.occurredAt, language)}</span>
                </div>
                <div className="mt-2 text-sm font-medium">{event.actorSnapshot}</div>
                {typeof event.payload?.certifierRole === "string" &&
                  <p className="mt-1 text-xs text-muted-foreground">{t("Certifier role")}: {event.payload.certifierRole}</p>}
                {event.eventType === "Certified" && typeof event.payload?.nextReviewAt === "string" &&
                  <p className="mt-1 text-xs text-muted-foreground">{t("Next review")}: {formatDateDisplay(event.payload.nextReviewAt)}</p>}
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{translateApprovalReason(event.reason, t)}</p>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => window.print()} disabled={events.length === 0}><Printer className="me-2 h-4 w-4" />{t("Print")}</Button>
            <Button variant="outline" onClick={exportHistoryCsv} disabled={events.length === 0}><Download className="me-2 h-4 w-4" />{t("Export history CSV")}</Button>
            <Button variant="outline" onClick={() => setHistoryRecord(null)}>{t("Close")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={sodRuleDialogOpen} onOpenChange={setSodRuleDialogOpen}>
        <DialogContent dir={language === "ar" ? "rtl" : "ltr"}>
          <DialogHeader>
            <DialogTitle>{t("Add segregation-of-duties rule")}</DialogTitle>
            <DialogDescription>{t("Requests combining these entitlement tiers will require a documented override.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t("First entitlement tier")}</Label>
                <Select value={newRule.tierA} onValueChange={tierA => setNewRule(current => ({ ...current, tierA: tierA as AccessEntitlementTier }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{ACCESS_ENTITLEMENT_TIERS.map(tier => <SelectItem key={tier} value={tier}>{t(ACCESS_ENTITLEMENT_TIER_LABELS[tier])}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{t("Conflicting tier")}</Label>
                <Select value={newRule.tierB} onValueChange={tierB => setNewRule(current => ({ ...current, tierB: tierB as AccessEntitlementTier }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{ACCESS_ENTITLEMENT_TIERS.map(tier => <SelectItem key={tier} value={tier}>{t(ACCESS_ENTITLEMENT_TIER_LABELS[tier])}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>{t("Rule scope")}</Label>
              <Select
                value={newRule.scope}
                onValueChange={scope => setNewRule(current => ({ ...current, scope: scope as AccessSodRuleScope }))}
              >
                <SelectTrigger aria-label={t("Rule scope")}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="same_target">{t("Same CMDB Target")}</SelectItem>
                  <SelectItem value="global">{t("Any Target / Global")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div role="status" className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-100">
              <span>{t("If one employee has grants in both")}</span>{" "}
              <strong>{t(ACCESS_ENTITLEMENT_TIER_LABELS[newRule.tierA])}</strong>{" "}
              <span>{t("and")}</span>{" "}
              <strong>{t(ACCESS_ENTITLEMENT_TIER_LABELS[newRule.tierB])}</strong>{" "}
              <span>{newRule.scope === "same_target" ? t("on the same registered CMDB target") : t("on any registered CMDB target")}</span>
              {", "}{t("the request triggers an SoD conflict and requires a documented override justification.")}
            </div>
            <div className="space-y-2">
              <Label htmlFor="sod-rule-description">{t("Rule description")}</Label>
              <Textarea id="sod-rule-description" value={newRule.description} onChange={event => setNewRule(current => ({ ...current, description: event.target.value }))} maxLength={1000} rows={3} required />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSodRuleDialogOpen(false)}>{t("Cancel")}</Button>
            <Button
              onClick={() => ruleCreateMutation.mutate()}
              disabled={newRule.tierA === newRule.tierB || newRule.description.trim().length < 3 || ruleCreateMutation.isPending}
            >{ruleCreateMutation.isPending ? t("Saving…") : t("Save rule")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
