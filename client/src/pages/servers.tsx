import { useEffect, useMemo, useState } from "react";
import { useUrlFilter } from "@/hooks/use-url-filter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft, ChevronRight, DatabaseBackup, Eye, ExternalLink, FileText, Pencil, Plus, Search, Server as ServerIcon, Trash2 } from "lucide-react";
import Header from "@/components/layout/header";
import { FilterBar } from "@/components/ui/filter-bar";
import { ConfigurationDocuments } from "@/components/cmdb/configuration-documents";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useTablePageSizePreference } from "@/hooks/use-table-page-size-preference";
import { formatDateDisplay } from "@/lib/date-utils";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { SearchableCombobox } from "@/components/ui/searchable-combobox";
import { useLanguage } from "@/hooks/use-language";
import { normalizeServerPurpose } from "@shared/server-purpose";
import { buildServerPurposeOptions } from "@/lib/server-purpose-options";
import { ServerDistributionReport } from "@/components/cmdb/server-distribution-report";
import { formatLinkedPhysicalHostSpecs, getServerBackupPolicyIssue } from "@shared/server-compliance";

type ServerRecord = {
  id: string;
  hostname: string;
  ipAddress: string | null;
  osPlatform: string;
  environment: "production" | "staging" | "development";
  purpose: string | null;
  cpuRamSpecs: string | null;
  location: string | null;
  ciType: string | null;
  parentServerId: string | null;
  hypervisorPlatform: string | null;
  linkedAssetId: string | null;
  offlineReasonCategory: string | null;
  offlineReasonNotes: string | null;
  backupRequired: boolean | null;
  backupRequiredReason: string | null;
  backupMethod: string | null;
  backupScheduleRpo: string | null;
  storageLocationTarget: string | null;
  backupRetention: string | null;
  lastBackupNote: string | null;
  criticalityRating: string | null;
  criticalityRationale: string | null;
  rto: string | null;
  rpo: string | null;
  additionalTechnicalOwnerIds: string[];
  additionalTechnicalOwnerNames: string[];
  backupReviewerEmployeeIds: string[];
  accessReviewCadence: "quarterly" | "semi_annual" | "annual" | "manual";
  status: "online" | "maintenance" | "offline" | "degraded";
  hostedApplications?: { id: string; name: string }[];
  createdAt: string;
  updatedAt: string;
};

type PortServiceForm = {
  id?: string;
  port: number;
  protocol: "tcp" | "udp";
  direction: "inbound" | "outbound";
  serviceApplication: string;
  allowedSourceZone: string | null;
  notes: string | null;
};
type ServerFormData = Omit<ServerRecord, "id" | "createdAt" | "updatedAt" | "hostedApplications" | "additionalTechnicalOwnerNames"> & {
  portServices: PortServiceForm[];
  statusChangeReason: string;
};
type ListResponse = { data: ServerRecord[]; total: number; page: number; pageSize: number };
type Option = { id: string; value: string; label: string; isActive: boolean };
type ApplicationOption = { id: string; name: string; status: string };
type EmployeeOption = { id: string; firstName: string; lastName: string; employeeId?: string; status?: string };
type HostedApplication = { id: string; name: string; category: string; status: string };
type RelatedOptions = {
  physicalHosts: { id: string; hostname: string; ciType: string | null }[];
  assets: {
    id: string; name: string; assetTag: string | null; serialNumber: string | null;
    warrantyExpiry: string | null; status: string; processor: string | null; ram: string | null;
  }[];
};
type ServerBackupSchedule = {
  id: string;
  serverId: string | null;
  name: string;
  isActive: boolean;
  latestJob: { status: string; startedAt: string } | null;
  latestRestoreTest: { outcome: string; testedAt: string } | null;
};
type ServerTopology = {
  server: ServerRecord;
  parent: { id: string; hostname: string; ciType: string | null; status: string } | null;
  linkedAsset: {
    id: string; name: string; assetTag: string | null; serialNumber: string | null; warrantyExpiry: string | null;
    status: string; lifecycleStatus: string | null;
    currentCustody: { employeeName: string; assignedDate: string } | null;
    latestReceipt: { type: string; acknowledged: boolean; createdAt: string } | null;
  } | null;
  hostedVirtualMachines: { id: string; hostname: string; ciType: string | null; status: string; hostedApplications: { id: string; name: string; criticalityRating: string; status: string }[] }[];
  hostedApplications: { id: string; name: string; criticalityRating: string; status: string }[];
  criticalApplications: { id: string; name: string; criticalityRating: string; serverId: string }[];
  portServices: (PortServiceForm & { id: string })[];
  statusHistory: { id: string; previousStatus: string | null; newStatus: string; reasonCategory: string | null; reasonNotes: string; actorSnapshot: string; occurredAt: string }[];
};

const emptyForm: ServerFormData = {
  hostname: "",
  ipAddress: "",
  osPlatform: "",
  environment: "production",
  purpose: "",
  ciType: "physical_host",
  parentServerId: null,
  hypervisorPlatform: "",
  linkedAssetId: null,
  cpuRamSpecs: "",
  location: "",
  status: "online",
  offlineReasonCategory: null,
  offlineReasonNotes: null,
  backupRequired: null,
  backupRequiredReason: "",
  backupMethod: null,
  backupScheduleRpo: "",
  storageLocationTarget: "",
  backupRetention: "",
  lastBackupNote: "",
  criticalityRating: null,
  criticalityRationale: "",
  rto: "",
  rpo: "",
  additionalTechnicalOwnerIds: [],
  backupReviewerEmployeeIds: [],
  accessReviewCadence: "quarterly",
  portServices: [],
  statusChangeReason: "",
};

const labelize = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, character => character.toUpperCase());

export default function Servers() {
  const { toast } = useToast();
  const { t } = useLanguage();
  const { user } = useAuth();
  const canManageCmdb = !!user?.permissions?.some(permission => ["asset_update", "system_admin"].includes(permission));
  const [search, setSearch] = useUrlFilter<string>("search", "");
  const [osPlatform, setOsPlatform] = useUrlFilter<string>("osPlatform", "all");
  const [ciType, setCiType] = useUrlFilter<string>("ciType", "all");
  const [environment, setEnvironment] = useUrlFilter<string>("environment", "all", ["all", "production", "staging", "development"]);
  const [criticalValue, setCriticalValue] = useUrlFilter<string>("criticalOnly", "false", ["true", "false"]);
  const criticalOnly = criticalValue === "true";
  const setCriticalOnly = (value: boolean) => setCriticalValue(String(value));
  const [status, setStatus] = useUrlFilter<string>("status", "all", ["all", "online", "maintenance", "offline", "degraded"]);
  const [pageSize, setPageSize] = useTablePageSizePreference({
    userId: user?.id,
    field: "serverPageSize",
  });
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ServerRecord | null>(null);
  const [detailsFor, setDetailsFor] = useState<ServerRecord | null>(null);
  const [documentsFor, setDocumentsFor] = useState<ServerRecord | null>(null);
  const [form, setForm] = useState<ServerFormData>(emptyForm);
  const [assetAutofilledSpecs, setAssetAutofilledSpecs] = useState<string | null>(null);
  const [ownerSearch, setOwnerSearch] = useState("");
  const [selectedApplicationIds, setSelectedApplicationIds] = useState<string[]>([]);
  const [impactAcknowledged, setImpactAcknowledged] = useState(false);

  useEffect(() => setPage(1), [search, osPlatform, ciType, environment, status, criticalOnly]);

  const listUrl = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (search.trim()) params.set("search", search.trim());
    if (osPlatform !== "all") params.set("osPlatform", osPlatform);
    if (ciType !== "all") params.set("ciType", ciType);
    if (environment !== "all") params.set("environment", environment);
    if (status !== "all") params.set("status", status);
    if (criticalOnly) params.set("criticalOnly", "true");
    return `/api/servers?${params.toString()}`;
  }, [page, pageSize, search, osPlatform, ciType, environment, status, criticalOnly]);

  const { data, isLoading } = useQuery<ListResponse>({
    queryKey: ["/api/servers", listUrl],
    queryFn: async () => {
      const response = await fetch(listUrl);
      if (!response.ok) throw new Error("Failed to load servers");
      return response.json();
    },
  });
  const { data: platforms = [] } = useQuery<Option[]>({ queryKey: ["/api/dropdowns/options/os_platform"] });
  const {
    data: configuredPurposeOptions = [],
    isLoading: purposeOptionsLoading,
    isError: purposeOptionsError,
  } = useQuery<Option[]>({
    queryKey: ["/api/dropdowns/options/server_purpose", "all"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/dropdowns/options/server_purpose?all=true");
      return response.json();
    },
  });
  const { data: ciTypeOptions = [] } = useQuery<Option[]>({ queryKey: ["/api/dropdowns/options/infrastructure_ci_type"] });
  const { data: offlineReasonOptions = [] } = useQuery<Option[]>({ queryKey: ["/api/dropdowns/options/offline_reason_category"] });
  const { data: backupMethodOptions = [] } = useQuery<Option[]>({ queryKey: ["/api/dropdowns/options/server_backup_method"] });
  const { data: criticalityOptions = [] } = useQuery<Option[]>({ queryKey: ["/api/dropdowns/options/criticality"] });
  const { data: relatedOptions } = useQuery<RelatedOptions>({
    queryKey: ["/api/servers/related-options"],
    enabled: canManageCmdb,
  });
  const { data: applicationOptions = [] } = useQuery<ApplicationOption[]>({ queryKey: ["/api/cmdb/application-options"], enabled: canManageCmdb });
  const { data: employees = [] } = useQuery<EmployeeOption[]>({
    queryKey: ["/api/employees"],
    enabled: canManageCmdb,
  });
  const topologyTargetId = formOpen ? editing?.id : detailsFor?.id;
  const { data: topology, isFetching: topologyLoading, isError: topologyError } = useQuery<ServerTopology>({
    queryKey: ["/api/servers", topologyTargetId, "topology"],
    enabled: Boolean(topologyTargetId),
    queryFn: async () => {
      const response = await fetch(`/api/servers/${topologyTargetId}/topology`);
      if (!response.ok) throw new Error("Failed to load infrastructure topology");
      return response.json();
    },
  });
  const { data: hostedApplications, isFetching: hostedApplicationsLoading, isError: hostedApplicationsError } = useQuery<HostedApplication[]>({
    queryKey: ["/api/servers", editing?.id, "applications"],
    enabled: Boolean(formOpen && editing),
    queryFn: async () => {
      const response = await fetch(`/api/servers/${editing!.id}/applications`);
      if (!response.ok) throw new Error("Failed to load hosted applications");
      return response.json();
    },
  });
  const { data: serverBackupSchedules = [], isFetching: backupSchedulesLoading, isError: backupSchedulesError } = useQuery<ServerBackupSchedule[]>({
    queryKey: ["/api/backup-schedules", detailsFor?.id, "server-summary"],
    enabled: Boolean(detailsFor),
    queryFn: async () => {
      const response = await apiRequest("GET", `/api/backup-schedules?serverId=${encodeURIComponent(detailsFor!.id)}`);
      if (!response.ok) throw new Error("Failed to load server backup schedules");
      return response.json();
    },
  });

  useEffect(() => {
    if (formOpen && editing && hostedApplications) setSelectedApplicationIds(hostedApplications.map(application => application.id));
  }, [formOpen, editing?.id, hostedApplications]);
  useEffect(() => {
    if (formOpen && editing && topology?.server?.id === editing.id) {
      setForm(current => ({ ...current, portServices: topology.portServices.map(item => ({ ...item })) }));
    }
  }, [formOpen, editing?.id, topology?.server?.id, topology?.portServices]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (editing && (hostedApplicationsLoading || hostedApplicationsError || !hostedApplications)) {
        throw new Error("Wait for the existing application links to load before saving.");
      }
      if (editing && (topologyLoading || topologyError || !topology?.server || topology.server.id !== editing.id)) {
        throw new Error("Wait for the server configuration and status history to load before saving.");
      }
      const payload = {
        ...form,
        applicationIds: selectedApplicationIds,
        acknowledgeDependencyImpact: impactAcknowledged,
        ipAddress: form.ipAddress?.trim() || null,
        purpose: form.purpose?.trim() || null,
        ciType: form.ciType || null,
        parentServerId: form.ciType === "virtual_machine" ? form.parentServerId : null,
        hypervisorPlatform: form.hypervisorPlatform?.trim() || null,
        linkedAssetId: form.linkedAssetId || null,
        cpuRamSpecs: form.cpuRamSpecs?.trim() || null,
        location: form.location?.trim() || null,
        offlineReasonCategory: form.status === "online" ? null : form.offlineReasonCategory || null,
        offlineReasonNotes: form.status === "online" ? null : form.offlineReasonNotes?.trim() || null,
        statusChangeReason: form.statusChangeReason.trim() || null,
        backupRequiredReason: form.backupRequiredReason?.trim() || null,
        backupScheduleRpo: form.backupScheduleRpo?.trim() || null,
        storageLocationTarget: form.storageLocationTarget?.trim() || null,
        backupRetention: form.backupRetention?.trim() || null,
        lastBackupNote: form.lastBackupNote?.trim() || null,
        criticalityRationale: form.criticalityRationale?.trim() || null,
        rto: form.rto?.trim() || null,
        rpo: form.rpo?.trim() || null,
        portServices: form.portServices.map(item => ({
          ...item,
          serviceApplication: item.serviceApplication.trim(),
          allowedSourceZone: item.allowedSourceZone?.trim() || null,
          notes: item.notes?.trim() || null,
        })),
      };
      return editing
        ? apiRequest("PUT", `/api/servers/${editing.id}`, payload)
        : apiRequest("POST", "/api/servers", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/servers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/servers/distribution"] });
      queryClient.invalidateQueries({ queryKey: ["/api/servers/by-asset"] });
      if (editing) queryClient.invalidateQueries({ queryKey: ["/api/servers", editing.id, "topology"] });
      queryClient.invalidateQueries({ queryKey: ["/api/applications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/cmdb/change-options"] });
      queryClient.invalidateQueries({ queryKey: ["/api/access-governance/catalog"] });
      setFormOpen(false);
      setEditing(null);
      toast({ title: editing ? "Server updated" : "Server created" });
    },
    onError: (error: Error) => toast({ title: "Could not save server", description: error.message, variant: "destructive" }),
  });

  const startCreate = () => {
    setEditing(null);
    setAssetAutofilledSpecs(null);
    setSelectedApplicationIds([]);
    setOwnerSearch("");
    setForm({ ...emptyForm, osPlatform: platforms[0]?.value ?? "" });
    setImpactAcknowledged(false);
    setFormOpen(true);
  };

  const startEdit = (record: ServerRecord) => {
    setEditing(record);
    setAssetAutofilledSpecs(null);
    setSelectedApplicationIds([]);
    setOwnerSearch("");
    setForm({
      hostname: record.hostname,
      ipAddress: record.ipAddress ?? "",
      osPlatform: record.osPlatform,
      environment: record.environment,
      purpose: record.purpose ?? "",
      ciType: record.ciType,
      parentServerId: record.parentServerId,
      hypervisorPlatform: record.hypervisorPlatform ?? "",
      linkedAssetId: record.linkedAssetId,
      cpuRamSpecs: record.cpuRamSpecs ?? "",
      location: record.location ?? "",
      status: record.status,
      offlineReasonCategory: record.offlineReasonCategory,
      offlineReasonNotes: record.offlineReasonNotes,
      backupRequired: record.backupRequired,
      backupRequiredReason: record.backupRequiredReason ?? "",
      backupMethod: record.backupMethod,
      backupScheduleRpo: record.backupScheduleRpo ?? "",
      storageLocationTarget: record.storageLocationTarget ?? "",
      backupRetention: record.backupRetention ?? "",
      lastBackupNote: record.lastBackupNote ?? "",
      criticalityRating: record.criticalityRating,
      criticalityRationale: record.criticalityRationale ?? "",
      rto: record.rto ?? "",
      rpo: record.rpo ?? "",
      additionalTechnicalOwnerIds: record.additionalTechnicalOwnerIds ?? [],
      backupReviewerEmployeeIds: record.backupReviewerEmployeeIds ?? [],
      accessReviewCadence: record.accessReviewCadence ?? "quarterly",
      portServices: [],
      statusChangeReason: "",
    });
    setImpactAcknowledged(false);
    setFormOpen(true);
  };

  const maxPage = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const rangeStart = data?.total ? (page - 1) * pageSize + 1 : 0;
  const rangeEnd = Math.min(page * pageSize, data?.total ?? 0);
  const purposeOptions = useMemo(
    () => buildServerPurposeOptions(configuredPurposeOptions, editing?.purpose, t),
    [configuredPurposeOptions, editing?.purpose, t],
  );
  const visibleTechnicalOwners = employees.filter(employee => employee.status !== "disabled" &&
    `${employee.firstName} ${employee.lastName} ${employee.employeeId ?? ""}`.toLocaleLowerCase().includes(ownerSearch.trim().toLocaleLowerCase()));
  const visibleBackupReviewers = visibleTechnicalOwners;
  const employeeName = (id: string) => {
    const employee = employees.find(option => option.id === id);
    return employee ? `${employee.firstName} ${employee.lastName}` : id;
  };
  const currentCiType = editing?.ciType && !ciTypeOptions.some(option => option.value === editing.ciType)
    ? [...ciTypeOptions, { id: editing.ciType, value: editing.ciType, label: editing.ciType, isActive: false }]
    : ciTypeOptions;
  const currentOfflineReasonOptions = form.offlineReasonCategory && !offlineReasonOptions.some(option => option.value === form.offlineReasonCategory)
    ? [...offlineReasonOptions, { id: form.offlineReasonCategory, value: form.offlineReasonCategory, label: form.offlineReasonCategory, isActive: false }]
    : offlineReasonOptions;
  const currentBackupMethodOptions = form.backupMethod && !backupMethodOptions.some(option => option.value === form.backupMethod)
    ? [...backupMethodOptions, { id: form.backupMethod, value: form.backupMethod, label: form.backupMethod, isActive: false }]
    : backupMethodOptions;
  const currentCriticalityOptions = form.criticalityRating && !criticalityOptions.some(option => option.value === form.criticalityRating)
    ? [...criticalityOptions, { id: form.criticalityRating, value: form.criticalityRating, label: form.criticalityRating, isActive: false }]
    : criticalityOptions;
  const blastRadius = topologyTargetId && topology?.server?.id === topologyTargetId
    ? { virtualMachines: topology.hostedVirtualMachines, criticalApplications: topology.criticalApplications }
    : { virtualMachines: [], criticalApplications: [] };
  const requiresOfflineReason = form.status !== "online" && (!editing || editing.status !== form.status);
  const backupPolicyIssue = getServerBackupPolicyIssue(form, editing ?? undefined);
  const takingPhysicalHostOffline = Boolean(editing && form.status === "offline" && editing.status !== "offline" && form.ciType === "physical_host");
  const impactLoading = takingPhysicalHostOffline && (topologyLoading || topologyError || !topology?.server || topology.server.id !== editing?.id);
  const hasOfflineDependents = blastRadius.virtualMachines.length > 0 || blastRadius.criticalApplications.length > 0;
  const changeCiType = (value: string) => {
    const ciType = value === "not_set" ? null : value;
    const linkedAsset = relatedOptions?.assets.find(asset => asset.id === form.linkedAssetId);
    const assetSpecs = formatLinkedPhysicalHostSpecs(ciType, linkedAsset);
    setForm(current => ({
      ...current,
      ciType,
      parentServerId: value === "virtual_machine" ? current.parentServerId : null,
      cpuRamSpecs: assetSpecs ?? (
        ciType !== "physical_host" && assetAutofilledSpecs && current.cpuRamSpecs === assetAutofilledSpecs
          ? ""
          : current.cpuRamSpecs
      ),
    }));
    setAssetAutofilledSpecs(assetSpecs);
  };
  const changeLinkedAsset = (value: string) => {
    const linkedAssetId = value === "none" ? null : value;
    const linkedAsset = relatedOptions?.assets.find(asset => asset.id === linkedAssetId);
    const assetSpecs = formatLinkedPhysicalHostSpecs(form.ciType, linkedAsset);
    setForm(current => ({
      ...current,
      linkedAssetId,
      cpuRamSpecs: assetSpecs ?? (
        assetAutofilledSpecs && current.cpuRamSpecs === assetAutofilledSpecs
          ? ""
          : current.cpuRamSpecs
      ),
    }));
    setAssetAutofilledSpecs(assetSpecs);
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <Header title={t("Servers & Infrastructure")} description={t("Track configuration, lifecycle, recovery policy, and infrastructure dependencies.")} showAddButton={canManageCmdb} onAddClick={startCreate} addButtonText={t("Add Server")} showSearch={false} />

      <ServerDistributionReport />

      <FilterBar className="flex-col lg:flex-row lg:items-center" aria-label={t("Server search and filters")}>
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder={t("Search hostname, purpose, IP, OS, environment, apps, specs, or location…")} className="pl-9" aria-label={t("Search servers")} />
        </div>
        <Select value={osPlatform} onValueChange={value => { setOsPlatform(value); setPage(1); }}>
          <SelectTrigger className="w-full lg:w-48"><SelectValue placeholder={t("OS Platform")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All OS platforms")}</SelectItem>{platforms.map(option => <SelectItem key={option.id} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={ciType} onValueChange={value => { setCiType(value); setPage(1); }}>
          <SelectTrigger className="w-full lg:w-48"><SelectValue placeholder={t("Infrastructure type")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All infrastructure types")}</SelectItem>{ciTypeOptions.map(option => <SelectItem key={option.id} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={environment} onValueChange={value => { setEnvironment(value); setPage(1); }}>
          <SelectTrigger className="w-full lg:w-44"><SelectValue placeholder={t("Environment")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All environments")}</SelectItem><SelectItem value="production">{t("Production")}</SelectItem><SelectItem value="staging">{t("Staging")}</SelectItem><SelectItem value="development">{t("Development")}</SelectItem></SelectContent>
        </Select>
        <Select value={status} onValueChange={value => { setStatus(value); setPage(1); }}>
          <SelectTrigger className="w-full lg:w-40"><SelectValue placeholder={t("Status")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All statuses")}</SelectItem><SelectItem value="online">{t("Online")}</SelectItem><SelectItem value="maintenance">{t("Maintenance")}</SelectItem><SelectItem value="offline">{t("Offline")}</SelectItem><SelectItem value="degraded">{t("Degraded")}</SelectItem></SelectContent>
        </Select>
        <Select value={criticalOnly ? "critical" : "all"} onValueChange={value => { setCriticalOnly(value === "critical"); setPage(1); }}>
          <SelectTrigger className="w-full lg:w-44"><SelectValue placeholder={t("Criticality")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All servers")}</SelectItem><SelectItem value="critical">{t("Critical Servers")}</SelectItem></SelectContent>
        </Select>
      </FilterBar>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <Table>
          <TableHeader><TableRow>
            <TableHead>{t("Hostname")}</TableHead><TableHead>{t("Infrastructure type")}</TableHead><TableHead>{t("Server Purpose")}</TableHead><TableHead>{t("IP Address")}</TableHead><TableHead>{t("OS Platform")}</TableHead>
            <TableHead>{t("Environment")}</TableHead><TableHead>{t("Hosted Applications")}</TableHead><TableHead>CPU / RAM</TableHead><TableHead>{t("Location")}</TableHead>
            <TableHead>{t("Criticality")}</TableHead><TableHead>{t("Status")}</TableHead><TableHead>{t("Updated")}</TableHead><TableHead className="text-right">{t("Actions")}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {isLoading ? <TableRow><TableCell colSpan={13} className="py-12 text-center text-muted-foreground">{t("Loading servers…")}</TableCell></TableRow>
              : (data?.data ?? []).length === 0 ? <TableRow><TableCell colSpan={13} className="py-12 text-center text-muted-foreground"><ServerIcon className="mx-auto mb-2 h-5 w-5" />{t("No servers match these filters.")}</TableCell></TableRow>
                : data!.data.map(record => (
                  <TableRow key={record.id}>
                    <TableCell className="font-medium">{record.hostname}</TableCell>
                    <TableCell>{record.ciType ? t(ciTypeOptions.find(option => option.value === record.ciType)?.label ?? labelize(record.ciType)) : t("Unspecified")}</TableCell>
                    <TableCell>{record.purpose
                      ? (purposeOptions.find(option => normalizeServerPurpose(option.value) === normalizeServerPurpose(record.purpose!))?.label ?? record.purpose)
                      : <span className="text-muted-foreground">{t("Unspecified")}</span>}</TableCell>
                    <TableCell className="font-mono text-xs">{record.ipAddress || "—"}</TableCell>
                    <TableCell>{platforms.find(option => option.value === record.osPlatform)?.label ?? record.osPlatform}</TableCell>
                    <TableCell>{labelize(record.environment)}</TableCell>
                    <TableCell className="max-w-[240px]">
                      {record.hostedApplications?.length
                        ? <span className="break-words">{record.hostedApplications.map(application => application.name).join(", ")}</span>
                        : <span className="text-muted-foreground">{t("No hosted applications")}</span>}
                    </TableCell>
                    <TableCell className="max-w-[200px] truncate" title={record.cpuRamSpecs ?? ""}>{record.cpuRamSpecs || "—"}</TableCell>
                    <TableCell>{record.location || "—"}</TableCell>
                    <TableCell>{record.criticalityRating ? <Badge variant={record.criticalityRating === "critical" ? "destructive" : "secondary"}>{t(labelize(record.criticalityRating))}</Badge> : "—"}</TableCell>
                    <TableCell><Badge variant={record.status === "online" ? "default" : record.status === "offline" ? "destructive" : "secondary"}>{t(labelize(record.status))}</Badge></TableCell>
                    <TableCell className="whitespace-nowrap">{formatDateDisplay(record.updatedAt)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="icon" onClick={() => setDetailsFor(record)} aria-label={`${t("View topology for")} ${record.hostname}`}><Eye className="h-4 w-4" /></Button>
                        {canManageCmdb && <Button variant="ghost" size="sm" onClick={() => setDocumentsFor(record)} aria-label={`${t("Documents for")} ${record.hostname}`}><FileText className="mr-1 h-4 w-4" />{t("Documents")}</Button>}
                        {canManageCmdb && <Button variant="ghost" size="icon" onClick={() => startEdit(record)} aria-label={`Edit ${record.hostname}`}><Pencil className="h-4 w-4" /></Button>}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
          </TableBody>
        </Table>
        <div className="flex flex-col gap-3 border-t px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <span className="text-muted-foreground">Showing {rangeStart}–{rangeEnd} of {data?.total ?? 0} servers</span>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Rows</span>
            <Select value={String(pageSize)} onValueChange={value => { setPageSize(Number(value)); setPage(1); }}>
              <SelectTrigger className="h-8 w-[76px]"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="20">20</SelectItem><SelectItem value="50">50</SelectItem></SelectContent>
            </Select>
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(value => value - 1)}><ChevronLeft className="mr-1 h-4 w-4" />Previous</Button>
            <span className="whitespace-nowrap text-muted-foreground">{page} / {maxPage}</span>
            <Button variant="outline" size="sm" disabled={page >= maxPage} onClick={() => setPage(value => value + 1)}>Next<ChevronRight className="ml-1 h-4 w-4" /></Button>
          </div>
        </div>
      </div>

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader><DialogTitle>{t(editing ? "Edit Server" : "Add Server")}</DialogTitle><DialogDescription>{t("Operating system and custom purpose choices can be maintained in System Dropdowns.")}</DialogDescription></DialogHeader>
          <form className="space-y-6" onSubmit={event => { event.preventDefault(); saveMutation.mutate(); }}>
            <section className="space-y-3">
              <h3 className="border-b pb-2 text-sm font-semibold">{t("Server identity and status")}</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2"><Label htmlFor="server-hostname">{t("Hostname")}</Label><Input id="server-hostname" required maxLength={255} value={form.hostname} onChange={event => setForm(current => ({ ...current, hostname: event.target.value }))} /></div>
                <div className="space-y-2"><Label htmlFor="server-ip">{t("IP Address")}</Label><Input id="server-ip" maxLength={100} value={form.ipAddress ?? ""} onChange={event => setForm(current => ({ ...current, ipAddress: event.target.value }))} /></div>
                <div className="space-y-2"><Label>{t("Infrastructure type")}</Label><Select value={form.ciType ?? "not_set"} onValueChange={changeCiType}><SelectTrigger aria-label={t("Infrastructure type")}><SelectValue placeholder={t("Select infrastructure type")} /></SelectTrigger><SelectContent><SelectItem value="not_set">{t("Not specified")}</SelectItem>{currentCiType.filter(option => option.isActive || option.value === editing?.ciType).map(option => <SelectItem key={option.id} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-2"><Label>{t("OS Platform")}</Label><Select value={form.osPlatform} onValueChange={value => setForm(current => ({ ...current, osPlatform: value }))}><SelectTrigger><SelectValue placeholder={t("Select platform")} /></SelectTrigger><SelectContent>{platforms.map(option => <SelectItem key={option.id} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-2"><Label>{t("Environment")}</Label><Select value={form.environment} onValueChange={value => setForm(current => ({ ...current, environment: value as ServerFormData["environment"] }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="production">{t("Production")}</SelectItem><SelectItem value="staging">{t("Staging")}</SelectItem><SelectItem value="development">{t("Development")}</SelectItem></SelectContent></Select></div>
                <div className="space-y-2"><Label>{t("Server Purpose")}</Label><SearchableCombobox
                  ariaLabel={t("Server Purpose")}
                  value={form.purpose ?? ""}
                  onChange={value => setForm(current => ({ ...current, purpose: value }))}
                  placeholder={t("Unspecified")}
                  searchPlaceholder={t("Search purpose…")}
                  emptyMessage={t("No matching server purposes.")}
                  disabled={purposeOptionsLoading || purposeOptionsError}
                  options={[{ value: "", label: t("Unspecified") }, ...purposeOptions]}
                />{purposeOptionsLoading && <p className="text-xs text-muted-foreground">{t("Loading server purposes…")}</p>}{purposeOptionsError && <p role="alert" className="text-xs text-destructive">{t("Server purposes could not be loaded. Try again before changing this value.")}</p>}</div>
                <div className="space-y-2"><Label htmlFor="server-specs">{t("CPU / RAM Specs")}</Label><Input id="server-specs" maxLength={1000} value={form.cpuRamSpecs ?? ""} onChange={event => { setAssetAutofilledSpecs(null); setForm(current => ({ ...current, cpuRamSpecs: event.target.value })); }} /></div>
                <div className="space-y-2"><Label htmlFor="server-location">{t("Location")}</Label><Input id="server-location" maxLength={255} value={form.location ?? ""} onChange={event => setForm(current => ({ ...current, location: event.target.value }))} /></div>
                <div className="space-y-2"><Label>{t("Status")}</Label><Select value={form.status} onValueChange={value => { setImpactAcknowledged(false); setForm(current => ({ ...current, status: value as ServerFormData["status"] })); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="online">{t("Online")}</SelectItem><SelectItem value="maintenance">{t("Maintenance")}</SelectItem><SelectItem value="offline">{t("Offline")}</SelectItem><SelectItem value="degraded">{t("Degraded")}</SelectItem></SelectContent></Select></div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label>{t("Additional Technical Owners")}</Label>
                  <Input aria-label={t("Search technical owners")} value={ownerSearch} onChange={event => setOwnerSearch(event.target.value)} placeholder={t("Search employees…")} />
                  {form.additionalTechnicalOwnerIds.length > 0 && <div className="flex flex-wrap gap-1">
                    {form.additionalTechnicalOwnerIds.map(id => <Badge key={id} variant="secondary">{employeeName(id)}</Badge>)}
                  </div>}
                  <div className="max-h-36 overflow-y-auto rounded-md border p-2">
                    {visibleTechnicalOwners.map(employee => <label key={employee.id} className="flex min-h-9 items-center gap-2 px-1 text-sm">
                      <input type="checkbox" checked={form.additionalTechnicalOwnerIds.includes(employee.id)} onChange={event => setForm(current => ({
                        ...current,
                        additionalTechnicalOwnerIds: event.target.checked
                          ? Array.from(new Set([...current.additionalTechnicalOwnerIds, employee.id]))
                          : current.additionalTechnicalOwnerIds.filter(id => id !== employee.id),
                      }))} />
                      <span>{employee.firstName} {employee.lastName}{employee.employeeId ? ` · ${employee.employeeId}` : ""}</span>
                    </label>)}
                    {visibleTechnicalOwners.length === 0 && <p className="p-2 text-sm text-muted-foreground">{t("No employees match your search.")}</p>}
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>{t("Access Review Cadence")}</Label>
                  <Select value={form.accessReviewCadence} onValueChange={value => setForm(current => ({ ...current, accessReviewCadence: value as ServerFormData["accessReviewCadence"] }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger><SelectContent>
                      <SelectItem value="quarterly">{t("Quarterly")}</SelectItem><SelectItem value="semi_annual">{t("Semi-Annual")}</SelectItem>
                      <SelectItem value="annual">{t("Annual")}</SelectItem><SelectItem value="manual">{t("Manual / On-Demand")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label>{t("Backup / Delegated Reviewers")}</Label>
                  <Input aria-label={t("Search backup reviewers")} value={ownerSearch} onChange={event => setOwnerSearch(event.target.value)} placeholder={t("Search employees…")} />
                  {form.backupReviewerEmployeeIds.length > 0 && <div className="flex flex-wrap gap-1">
                    {form.backupReviewerEmployeeIds.map(id => <Badge key={id} variant="secondary">{employeeName(id)}</Badge>)}
                  </div>}
                  <div className="max-h-36 overflow-y-auto rounded-md border p-2">
                    {visibleBackupReviewers.map(employee => <label key={employee.id} className="flex min-h-9 items-center gap-2 px-1 text-sm">
                      <input type="checkbox" checked={form.backupReviewerEmployeeIds.includes(employee.id)} onChange={event => setForm(current => ({
                        ...current,
                        backupReviewerEmployeeIds: event.target.checked
                          ? Array.from(new Set([...current.backupReviewerEmployeeIds, employee.id]))
                          : current.backupReviewerEmployeeIds.filter(id => id !== employee.id),
                      }))} />
                      <span>{employee.firstName} {employee.lastName}{employee.employeeId ? ` · ${employee.employeeId}` : ""}</span>
                    </label>)}
                    {visibleBackupReviewers.length === 0 && <p className="p-2 text-sm text-muted-foreground">{t("No employees match your search.")}</p>}
                  </div>
                  <p className="text-xs text-muted-foreground">{t("Backup reviewers can certify access when primary owners are unavailable.")}</p>
                </div>
              </div>
              {form.status !== "online" && <div className="grid gap-4 rounded-md border border-amber-300 bg-amber-50/60 p-4 dark:bg-amber-950/20 sm:grid-cols-2">
                <div className="space-y-2"><Label>{t("Offline reason category")}</Label><Select value={form.offlineReasonCategory ?? "not_set"} onValueChange={value => setForm(current => ({ ...current, offlineReasonCategory: value === "not_set" ? null : value }))}><SelectTrigger><SelectValue placeholder={t("Choose a reason")} /></SelectTrigger><SelectContent><SelectItem value="not_set">{t("Choose a reason")}</SelectItem>{currentOfflineReasonOptions.filter(option => option.isActive || option.value === form.offlineReasonCategory).map(option => <SelectItem key={option.id} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-2 sm:col-span-2"><Label htmlFor="server-offline-notes">{t("Detailed reason notes")}</Label><textarea id="server-offline-notes" required={requiresOfflineReason} maxLength={4000} rows={3} className="flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={form.offlineReasonNotes ?? ""} onChange={event => setForm(current => ({ ...current, offlineReasonNotes: event.target.value }))} /></div>
              </div>}
              {form.status === "online" && editing && editing.status !== "online" && <div className="space-y-2"><Label htmlFor="server-status-change-reason">{t("Return-to-online note")}</Label><Input id="server-status-change-reason" maxLength={4000} value={form.statusChangeReason} onChange={event => setForm(current => ({ ...current, statusChangeReason: event.target.value }))} placeholder={t("Optional note for the status history")} /></div>}
              {takingPhysicalHostOffline && <div className="space-y-3 rounded-md border border-amber-400 bg-amber-50 p-4 text-sm dark:bg-amber-950/30">
                <div className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" /><div><p className="font-semibold">{t("Physical host impact review")}</p><p>{t("Review hosted virtual machines and critical applications before taking this host offline.")}</p></div></div>
                {impactLoading ? <p>{t("Loading dependency impact…")}</p> : <>
                  {blastRadius.virtualMachines.length > 0 && <p><strong>{t("Hosted virtual machines")}:</strong> {blastRadius.virtualMachines.map(item => item.hostname).join(", ")}</p>}
                  {blastRadius.criticalApplications.length > 0 && <p><strong>{t("Critical applications")}:</strong> {blastRadius.criticalApplications.map(item => item.name).join(", ")}</p>}
                  {hasOfflineDependents && <label className="flex items-start gap-2"><input type="checkbox" checked={impactAcknowledged} onChange={event => setImpactAcknowledged(event.target.checked)} /><span>{t("I reviewed these dependencies and want to continue.")}</span></label>}
                  {!hasOfflineDependents && <p>{t("No dependent virtual machines or critical applications were found.")}</p>}
                </>}
              </div>}
            </section>

            <section className="space-y-3">
              <h3 className="border-b pb-2 text-sm font-semibold">{t("Host, guest, and hardware links")}</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                {form.ciType === "virtual_machine" && <div className="space-y-2"><Label>{t("Parent Physical Host")}</Label><Select value={form.parentServerId ?? "none"} onValueChange={value => setForm(current => ({ ...current, parentServerId: value === "none" ? null : value }))}><SelectTrigger><SelectValue placeholder={t("Select a physical host")} /></SelectTrigger><SelectContent><SelectItem value="none">{t("No parent host")}</SelectItem>{(relatedOptions?.physicalHosts ?? []).filter(host => host.id !== editing?.id).map(host => <SelectItem key={host.id} value={host.id}>{host.hostname}</SelectItem>)}</SelectContent></Select></div>}
                {(form.ciType === "virtual_machine" || form.ciType === "cloud_instance") && <div className="space-y-2"><Label htmlFor="server-hypervisor">{t("Hypervisor platform")}</Label><Input id="server-hypervisor" maxLength={120} placeholder={t("Hyper-V or VMware ESXi")} value={form.hypervisorPlatform ?? ""} onChange={event => setForm(current => ({ ...current, hypervisorPlatform: event.target.value }))} /></div>}
                <div className="space-y-2 sm:col-span-2"><Label>{t("Linked hardware asset")}</Label><Select value={form.linkedAssetId ?? "none"} onValueChange={changeLinkedAsset}><SelectTrigger aria-label={t("Linked hardware asset")}><SelectValue placeholder={t("Optional asset link")} /></SelectTrigger><SelectContent><SelectItem value="none">{t("No linked asset")}</SelectItem>{(relatedOptions?.assets ?? []).map(asset => <SelectItem key={asset.id} value={asset.id}>{asset.assetTag || asset.name} · {asset.serialNumber || t("No serial number")}</SelectItem>)}</SelectContent></Select></div>
              </div>
              {form.linkedAssetId && relatedOptions?.assets.find(asset => asset.id === form.linkedAssetId) && (() => {
                const asset = relatedOptions.assets.find(item => item.id === form.linkedAssetId)!;
                return <div className="rounded-md border bg-muted/30 p-3 text-sm">
                  <strong>{asset.assetTag || asset.name}</strong><span className="ms-2">{asset.serialNumber || t("No serial number")}</span>
                  <p className="mt-1 text-muted-foreground">{t("Warranty expiry")}: {asset.warrantyExpiry ? formatDateDisplay(asset.warrantyExpiry) : "—"} · {t("Asset status")}: {t(labelize(asset.status))}</p>
                </div>;
              })()}
            </section>

            <section className="space-y-3">
              <h3 className="border-b pb-2 text-sm font-semibold">{t("Configuration and backup policy")}</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2"><Label>{t("Backup required")}</Label><Select value={form.backupRequired === null ? "not_recorded" : form.backupRequired ? "yes" : "no"} onValueChange={value => setForm(current => ({ ...current, backupRequired: value === "not_recorded" ? null : value === "yes" }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="not_recorded">{t("Not recorded")}</SelectItem><SelectItem value="yes">{t("Yes")}</SelectItem><SelectItem value="no">{t("No")}</SelectItem></SelectContent></Select></div>
                {form.backupRequired === false && <div className="space-y-2"><Label htmlFor="server-backup-reason">{t("Reason backups are not required")}</Label><Input id="server-backup-reason" required maxLength={2000} value={form.backupRequiredReason ?? ""} onChange={event => setForm(current => ({ ...current, backupRequiredReason: event.target.value }))} /></div>}
                <div className="space-y-2"><Label>{t("Backup method")}</Label><Select value={form.backupMethod ?? "not_recorded"} onValueChange={value => setForm(current => ({ ...current, backupMethod: value === "not_recorded" ? null : value }))}><SelectTrigger><SelectValue placeholder={t("Select backup method")} /></SelectTrigger><SelectContent><SelectItem value="not_recorded">{t("Not recorded")}</SelectItem>{currentBackupMethodOptions.filter(option => option.isActive || option.value === form.backupMethod).map(option => <SelectItem key={option.id} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-2"><Label htmlFor="server-backup-schedule">{t("Backup schedule / Recovery Point Objective (RPO)")}</Label><Input id="server-backup-schedule" maxLength={500} value={form.backupScheduleRpo ?? ""} onChange={event => setForm(current => ({ ...current, backupScheduleRpo: event.target.value }))} /></div>
                <div className="space-y-2"><Label htmlFor="server-storage-target">{t("Storage location / target")}</Label><Input id="server-storage-target" maxLength={500} placeholder={t("Veeam NAS, cloud/off-site, local")} value={form.storageLocationTarget ?? ""} onChange={event => setForm(current => ({ ...current, storageLocationTarget: event.target.value }))} /></div>
                <div className="space-y-2"><Label htmlFor="server-retention">{t("Retention")}</Label><Input id="server-retention" maxLength={500} value={form.backupRetention ?? ""} onChange={event => setForm(current => ({ ...current, backupRetention: event.target.value }))} /></div>
                <div className="space-y-2 sm:col-span-2"><Label htmlFor="server-last-backup">{t("Last backup note")}</Label><textarea id="server-last-backup" maxLength={2000} rows={2} className="flex min-h-16 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={form.lastBackupNote ?? ""} onChange={event => setForm(current => ({ ...current, lastBackupNote: event.target.value }))} /></div>
              </div>
              <p className="text-xs text-muted-foreground">{t("Production or critical servers need an explicit backup decision and a method when backups are required.")}</p>
              {backupPolicyIssue && <p role="alert" className="text-xs text-destructive">{t(backupPolicyIssue)}</p>}
            </section>

            <section className="space-y-3">
              <div className="flex items-center justify-between border-b pb-2"><h3 className="text-sm font-semibold">{t("Open ports and services")}</h3><Button type="button" variant="outline" size="sm" onClick={() => setForm(current => ({ ...current, portServices: [...current.portServices, { port: 443, protocol: "tcp", direction: "inbound", serviceApplication: "", allowedSourceZone: "", notes: "" }] }))}><Plus className="me-1 h-4 w-4" />{t("Add port")}</Button></div>
              {form.portServices.length === 0 && <p className="text-sm text-muted-foreground">{t("No port or service entries have been recorded.")}</p>}
              {form.portServices.map((service, index) => <div key={index} className="grid gap-3 rounded-md border p-3 sm:grid-cols-6">
                <div className="space-y-1"><Label>{t("Port")}</Label><Input type="number" min={1} max={65535} required value={service.port} onChange={event => setForm(current => ({ ...current, portServices: current.portServices.map((item, itemIndex) => itemIndex === index ? { ...item, port: Number(event.target.value) } : item) }))} /></div>
                <div className="space-y-1"><Label>{t("Protocol")}</Label><Select value={service.protocol} onValueChange={value => setForm(current => ({ ...current, portServices: current.portServices.map((item, itemIndex) => itemIndex === index ? { ...item, protocol: value as PortServiceForm["protocol"] } : item) }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="tcp">TCP</SelectItem><SelectItem value="udp">UDP</SelectItem></SelectContent></Select></div>
                <div className="space-y-1"><Label>{t("Direction")}</Label><Select value={service.direction} onValueChange={value => setForm(current => ({ ...current, portServices: current.portServices.map((item, itemIndex) => itemIndex === index ? { ...item, direction: value as PortServiceForm["direction"] } : item) }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="inbound">{t("Inbound")}</SelectItem><SelectItem value="outbound">{t("Outbound")}</SelectItem></SelectContent></Select></div>
                <div className="space-y-1 sm:col-span-2"><Label>{t("Service / application")}</Label><Input required maxLength={255} value={service.serviceApplication} onChange={event => setForm(current => ({ ...current, portServices: current.portServices.map((item, itemIndex) => itemIndex === index ? { ...item, serviceApplication: event.target.value } : item) }))} /></div>
                <div className="flex items-end justify-end"><Button type="button" variant="ghost" size="icon" aria-label={`${t("Remove port entry")} ${index + 1}`} onClick={() => setForm(current => ({ ...current, portServices: current.portServices.filter((_, itemIndex) => itemIndex !== index) }))}><Trash2 className="h-4 w-4" /></Button></div>
                <div className="space-y-1 sm:col-span-3"><Label>{t("Allowed source / zone")}</Label><Input maxLength={255} placeholder={t("LAN, VLAN, VPN, DMZ")} value={service.allowedSourceZone ?? ""} onChange={event => setForm(current => ({ ...current, portServices: current.portServices.map((item, itemIndex) => itemIndex === index ? { ...item, allowedSourceZone: event.target.value } : item) }))} /></div>
                <div className="space-y-1 sm:col-span-3"><Label>{t("Notes")}</Label><Input maxLength={2000} value={service.notes ?? ""} onChange={event => setForm(current => ({ ...current, portServices: current.portServices.map((item, itemIndex) => itemIndex === index ? { ...item, notes: event.target.value } : item) }))} /></div>
              </div>)}
            </section>

            <section className="space-y-3">
              <h3 className="border-b pb-2 text-sm font-semibold">{t("Criticality and recovery objectives")}</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2"><Label>{t("Criticality")}</Label><Select value={form.criticalityRating ?? "not_set"} onValueChange={value => setForm(current => ({ ...current, criticalityRating: value === "not_set" ? null : value }))}><SelectTrigger><SelectValue placeholder={t("Not assessed")} /></SelectTrigger><SelectContent><SelectItem value="not_set">{t("Not assessed")}</SelectItem>{currentCriticalityOptions.filter(option => option.isActive || option.value === form.criticalityRating).map(option => <SelectItem key={option.id} value={option.value}>{t(option.label)}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-2"><Label htmlFor="server-rto">{t("Recovery Time Objective (RTO)")}</Label><p className="text-xs text-muted-foreground">{t("Maximum acceptable time to restore the server after an outage.")}</p><Input id="server-rto" maxLength={120} placeholder={t("Example: 4 hours")} value={form.rto ?? ""} onChange={event => setForm(current => ({ ...current, rto: event.target.value }))} /></div>
                <div className="space-y-2"><Label htmlFor="server-rpo">{t("Recovery Point Objective (RPO)")}</Label><p className="text-xs text-muted-foreground">{t("Maximum acceptable data loss measured in time after an outage.")}</p><Input id="server-rpo" maxLength={120} placeholder={t("Example: 1 hour")} value={form.rpo ?? ""} onChange={event => setForm(current => ({ ...current, rpo: event.target.value }))} /></div>
                <p className="text-xs text-muted-foreground sm:col-span-2">{t("Recovery objectives are optional; record them when they are formally defined.")}</p>
                <div className="space-y-2 sm:col-span-2"><Label htmlFor="server-criticality-rationale">{t("Criticality rationale")}</Label><textarea id="server-criticality-rationale" maxLength={4000} rows={3} className="flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" value={form.criticalityRationale ?? ""} onChange={event => setForm(current => ({ ...current, criticalityRationale: event.target.value }))} /></div>
              </div>
            </section>

            <section className="space-y-3">
              <h3 className="border-b pb-2 text-sm font-semibold">{t("Application dependencies")}</h3>
              <p className="text-xs text-muted-foreground">{t("Select the business applications this server supports.")}</p>
              {editing && hostedApplicationsLoading && <p className="text-xs text-muted-foreground">{t("Loading existing application links…")}</p>}
              {editing && hostedApplicationsError && <p role="alert" className="text-xs text-destructive">{t("Existing application links could not be loaded. Saving is blocked to preserve them.")}</p>}
              <ScrollArea className="h-36 rounded-md border">
                <div className="space-y-1 p-2">
                  {applicationOptions.length === 0 ? <p className="p-2 text-sm text-muted-foreground">{t("No applications are registered.")}</p>
                    : applicationOptions.map(application => (
                      <label key={application.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/60">
                        <input
                          type="checkbox"
                          className="accent-primary"
                          disabled={Boolean(editing && (hostedApplicationsLoading || hostedApplicationsError))}
                          checked={selectedApplicationIds.includes(application.id)}
                          onChange={() => setSelectedApplicationIds(current => current.includes(application.id)
                            ? current.filter(id => id !== application.id)
                            : [...current, application.id])}
                        />
                        <span className="flex-1">{application.name}</span>
                        <Badge variant={application.status === "active" ? "default" : "secondary"}>{t(labelize(application.status))}</Badge>
                      </label>
                    ))}
                </div>
              </ScrollArea>
            </section>
            <div className="flex justify-end gap-2 border-t pt-4"><Button type="button" variant="outline" onClick={() => setFormOpen(false)}>{t("Cancel")}</Button><Button type="submit" disabled={saveMutation.isPending || !form.hostname.trim() || !form.osPlatform || (requiresOfflineReason && (!form.offlineReasonCategory || !form.offlineReasonNotes?.trim())) || Boolean(backupPolicyIssue) || Boolean(editing && (hostedApplicationsLoading || hostedApplicationsError || !hostedApplications || topologyLoading || topologyError || !topology)) || (takingPhysicalHostOffline && (impactLoading || (hasOfflineDependents && !impactAcknowledged)))}>{saveMutation.isPending ? t("Saving…") : editing ? t("Save Changes") : t("Create Server")}</Button></div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(detailsFor)} onOpenChange={open => { if (!open) setDetailsFor(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader><DialogTitle>{t("Infrastructure topology")} · {detailsFor?.hostname}</DialogTitle><DialogDescription>{t("Host-to-VM relationships, applications, linked asset, configuration, and status history.")}</DialogDescription></DialogHeader>
          {topologyLoading && <p className="py-6 text-sm text-muted-foreground">{t("Loading infrastructure topology…")}</p>}
          {topologyError && <p role="alert" className="py-6 text-sm text-destructive">{t("Infrastructure topology could not be loaded.")}</p>}
          {topology?.server && detailsFor && topology.server.id === detailsFor.id && <div className="space-y-5">
            <section className="rounded-md border p-4">
              <h3 className="mb-2 font-semibold">{t("Dependency view")}</h3>
              {topology.parent && <p className="mb-2">{t("Hosted on")}: <strong>{topology.parent.hostname}</strong> · {t(labelize(topology.parent.status))}</p>}
              {!topology.parent && <p className="mb-2">{t("No parent physical host")}</p>}
              <p className="font-medium">{t("Hosted virtual machines")}</p>
              {topology.hostedVirtualMachines.length ? <ul className="list-disc ps-5 text-sm">{topology.hostedVirtualMachines.map(vm => <li key={vm.id}><strong>{vm.hostname}</strong>{vm.hostedApplications.length > 0 ? ` · ${vm.hostedApplications.map(application => `${application.name}${["p1", "critical"].includes(application.criticalityRating.toLowerCase()) ? ` (${t("Critical")})` : ""}`).join(", ")}` : ` · ${t("No hosted applications")}`}</li>)}</ul> : <p className="text-sm text-muted-foreground">{t("No hosted virtual machines")}</p>}
              <p className="mt-3 font-medium">{t("Hosted applications")}</p>
              {topology.hostedApplications.length ? <ul className="list-disc ps-5 text-sm">{topology.hostedApplications.map(app => <li key={app.id}>{app.name} · {t(labelize(app.criticalityRating))}</li>)}</ul> : <p className="text-sm text-muted-foreground">{t("No hosted applications")}</p>}
              {topology.criticalApplications.length > 0 && <p className="mt-3 rounded bg-amber-50 p-2 text-sm dark:bg-amber-950/30"><strong>{t("Critical applications in blast radius")}:</strong> {topology.criticalApplications.map(application => application.name).join(", ")}</p>}
            </section>
            <section className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-md border p-4"><h3 className="mb-2 font-semibold">{t("Linked hardware asset")}</h3>{topology.linkedAsset ? <>
                <p><strong>{topology.linkedAsset.assetTag || topology.linkedAsset.name}</strong></p>
                <p className="text-sm text-muted-foreground">{t("Serial number")}: {topology.linkedAsset.serialNumber || "—"} · {t("Warranty expiry")}: {topology.linkedAsset.warrantyExpiry ? formatDateDisplay(topology.linkedAsset.warrantyExpiry) : "—"}</p>
                <p className="text-sm text-muted-foreground">{t("Asset status")}: {t(labelize(topology.linkedAsset.status))} · {t("Current custodian")}: {topology.linkedAsset.currentCustody?.employeeName || t("Unassigned")}</p>
                {topology.linkedAsset.latestReceipt && <p className="text-sm text-muted-foreground">{t("Latest custody receipt")}: {t(topology.linkedAsset.latestReceipt.type)} · {topology.linkedAsset.latestReceipt.acknowledged ? t("Acknowledged") : t("Awaiting")} · {formatDateDisplay(topology.linkedAsset.latestReceipt.createdAt)}</p>}
              </> : <p className="text-sm text-muted-foreground">{t("No linked asset")}</p>}</div>
              <div className="rounded-md border p-4"><h3 className="mb-2 font-semibold">{t("Open ports and services")}</h3>{topology.portServices.length ? <ul className="space-y-2 text-sm">{topology.portServices.map(service => <li key={service.id}><p>{service.port}/{service.protocol.toUpperCase()} · {t(labelize(service.direction))} · {service.serviceApplication} · {service.allowedSourceZone || t("Source not specified")}</p>{service.notes && <p className="text-muted-foreground">{service.notes}</p>}</li>)}</ul> : <p className="text-sm text-muted-foreground">{t("No port or service entries have been recorded.")}</p>}</div>
            </section>
            <section className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-md border p-4"><h3 className="mb-2 font-semibold">{t("Backup policy and storage")}</h3>
                <p>{t("Backup required")}: {topology.server.backupRequired === null ? t("Not recorded") : topology.server.backupRequired ? t("Yes") : t("No")}</p>
                {topology.server.backupRequired === false && <p className="text-sm text-muted-foreground">{topology.server.backupRequiredReason}</p>}
                <p className="mt-1 text-sm">{t("Backup method")}: {topology.server.backupMethod ? t(labelize(topology.server.backupMethod)) : "—"}</p>
                <p className="text-sm">{t("Backup schedule / Recovery Point Objective (RPO)")}: {topology.server.backupScheduleRpo || "—"}</p>
                <p className="text-sm">{t("Storage location / target")}: {topology.server.storageLocationTarget || "—"}</p>
                <p className="text-sm">{t("Retention")}: {topology.server.backupRetention || "—"}</p>
                <p className="text-sm">{t("Last backup note")}: {topology.server.lastBackupNote || "—"}</p>
                <div className="mt-4 border-t pt-3">
                  <h4 className="font-medium">{t("Live backup and recovery status")}</h4>
                  {backupSchedulesLoading && <p className="mt-1 text-sm text-muted-foreground">{t("Loading backup schedules…")}</p>}
                  {backupSchedulesError && <p role="alert" className="mt-1 text-sm text-destructive">{t("Backup schedule status could not be loaded.")}</p>}
                  {!backupSchedulesLoading && !backupSchedulesError && serverBackupSchedules.length === 0 && <p className="mt-1 text-sm text-muted-foreground">{t("No backup schedules are linked to this server.")}</p>}
                  {!backupSchedulesLoading && !backupSchedulesError && serverBackupSchedules.length > 0 && <ul className="mt-2 space-y-2 text-sm">
                    {serverBackupSchedules.map(schedule => <li key={schedule.id} className="rounded-md bg-muted/40 p-2">
                      <p className="font-medium">{schedule.name} · {schedule.isActive ? t("Active") : t("Disabled")}</p>
                      <p className="text-muted-foreground">{t("Latest backup")}: {schedule.latestJob
                        ? `${t(labelize(schedule.latestJob.status))} · ${formatDateDisplay(schedule.latestJob.startedAt)}`
                        : t("No job recorded")}</p>
                      <p className="text-muted-foreground">{t("Latest restore test")}: {schedule.latestRestoreTest
                        ? `${t(labelize(schedule.latestRestoreTest.outcome))} · ${formatDateDisplay(schedule.latestRestoreTest.testedAt)}`
                        : t("Not tested")}</p>
                    </li>)}
                  </ul>}
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <Button asChild variant="outline" size="sm">
                      <a href={`/backup-schedules?${new URLSearchParams({ serverId: topology.server.id, tab: "schedules" })}`}>
                        <DatabaseBackup className="me-2 h-4 w-4" />{t("Manage schedules and history")}
                      </a>
                    </Button>
                    <a className="inline-flex items-center text-sm text-primary underline-offset-4 hover:underline" href={`/backup-schedules?${new URLSearchParams({ serverId: topology.server.id, tab: "jobs" })}`}>
                      {t("View backup and restore history")}<ExternalLink className="ms-1 h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              </div>
              <div className="rounded-md border p-4"><h3 className="mb-2 font-semibold">{t("Criticality and recovery objectives")}</h3>
                <p>{t("Criticality")}: {topology.server.criticalityRating ? t(labelize(topology.server.criticalityRating)) : t("Not assessed")}</p>
                <p className="mt-2 text-sm font-medium">{t("Recovery Time Objective (RTO)")}: {topology.server.rto || "—"}</p>
                <p className="text-xs text-muted-foreground">{t("Maximum acceptable time to restore the server after an outage.")}</p>
                <p className="mt-2 text-sm font-medium">{t("Recovery Point Objective (RPO)")}: {topology.server.rpo || "—"}</p>
                <p className="text-xs text-muted-foreground">{t("Maximum acceptable data loss measured in time after an outage.")}</p>
                <p className="mt-2 text-xs text-muted-foreground">{t("Recovery objectives are optional; record them when they are formally defined.")}</p>
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{topology.server.criticalityRationale || "—"}</p>
              </div>
            </section>
            <section className="rounded-md border p-4"><h3 className="mb-2 font-semibold">{t("Status and outage history")}</h3>{topology.statusHistory.length ? <ol className="space-y-3">{topology.statusHistory.map(entry => <li key={entry.id} className="border-s-2 ps-3 text-sm"><p className="font-medium">{entry.previousStatus ? `${t(labelize(entry.previousStatus))} → ` : ""}{t(labelize(entry.newStatus))} · {formatDateDisplay(entry.occurredAt)}</p><p>{entry.reasonCategory ? `${t(labelize(entry.reasonCategory))}: ` : ""}{entry.reasonNotes}</p><p className="text-muted-foreground">{entry.actorSnapshot}</p></li>)}</ol> : <p className="text-sm text-muted-foreground">{t("No status transitions have been recorded.")}</p>}</section>
          </div>}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(documentsFor)} onOpenChange={open => { if (!open) setDocumentsFor(null); }}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
          <DialogHeader><DialogTitle>Documents · {documentsFor?.hostname}</DialogTitle><DialogDescription>Server configuration and operational files.</DialogDescription></DialogHeader>
          {documentsFor && <ConfigurationDocuments parentType="server" parentId={documentsFor.id} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
