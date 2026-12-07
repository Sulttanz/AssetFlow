import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Boxes, ChevronLeft, ChevronRight, Eye, FileText, Pencil, Search } from "lucide-react";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useTablePageSizePreference } from "@/hooks/use-table-page-size-preference";
import { useModules } from "@/hooks/use-modules";
import { formatDateDisplay } from "@/lib/date-utils";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useLanguage } from "@/hooks/use-language";
import { STANDARD_SERVER_PURPOSES, normalizeServerPurpose } from "@shared/server-purpose";

type ApplicationRecord = {
  id: string;
  name: string;
  description: string | null;
  category: string;
  vendor: string | null;
  businessOwner: string | null;
  businessOwnerName: string | null;
  technicalOwner: string | null;
  technicalOwnerName: string | null;
  additionalTechnicalOwnerIds: string[];
  additionalTechnicalOwnerNames: string[];
  technicalOwnerNames: string[];
  backupReviewerEmployeeIds: string[];
  accessReviewCadence: "quarterly" | "semi_annual" | "annual" | "manual";
  hostingType: "saas" | "on_prem" | "hybrid";
  applicationUrl: string | null;
  authenticationMethod: "ad_ldap" | "entra_saml_sso" | "local_auth" | "other" | null;
  dataClassification: "public" | "internal" | "confidential" | "restricted" | null;
  criticalityRating: "P1" | "P2" | "P3" | "P4";
  criticalityRationale: string | null;
  rto: string | null;
  rpo: string | null;
  status: "active" | "inactive" | "retired";
  createdAt: string;
  updatedAt: string;
};

type ListResponse = { data: ApplicationRecord[]; total: number; page: number; pageSize: number };
type Option = { id: string; value: string; label: string; isActive: boolean };
type EmployeeOption = { id: string; firstName: string; lastName: string; employeeId?: string; status?: string };
type HostedServer = {
  id: string;
  hostname: string;
  ipAddress: string | null;
  purpose: string | null;
  environment: string;
  status: string;
  osPlatform: string;
  location: string | null;
  criticalityRating: string | null;
  criticalityRationale: string | null;
  rto: string | null;
  rpo: string | null;
  statusHistory: Array<{
    id: string;
    previousStatus: string | null;
    newStatus: string;
    reasonCategory: string | null;
    reasonNotes: string;
    actorSnapshot: string;
    occurredAt: string;
  }>;
};
type ApplicationFormData = Omit<ApplicationRecord, "id" | "businessOwnerName" | "technicalOwnerName" | "additionalTechnicalOwnerNames" | "technicalOwnerNames" | "createdAt" | "updatedAt">;

const emptyForm: ApplicationFormData = {
  name: "",
  description: "",
  category: "",
  vendor: "",
  businessOwner: null,
  technicalOwner: null,
  additionalTechnicalOwnerIds: [],
  backupReviewerEmployeeIds: [],
  accessReviewCadence: "quarterly",
  hostingType: "saas",
  applicationUrl: "",
  authenticationMethod: null,
  dataClassification: null,
  criticalityRating: "P3",
  criticalityRationale: "",
  rto: "",
  rpo: "",
  status: "active",
};

const labelize = (value: string) => value.replaceAll("_", " ").replace(/\b\w/g, character => character.toUpperCase());

export default function Applications() {
  const { toast } = useToast();
  const { t, language } = useLanguage();
  const { user } = useAuth();
  const canManageCmdb = !!user?.permissions?.includes("asset_update");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");
  const [hostingType, setHostingType] = useState("all");
  const [status, setStatus] = useState("all");
  const [criticalOnly, setCriticalOnly] = useState(false);
  const [pageSize, setPageSize] = useTablePageSizePreference({
    userId: user?.id,
    field: "applicationPageSize",
  });
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ApplicationRecord | null>(null);
  const [documentsFor, setDocumentsFor] = useState<ApplicationRecord | null>(null);
  const [detailsFor, setDetailsFor] = useState<ApplicationRecord | null>(null);
  const [form, setForm] = useState<ApplicationFormData>(emptyForm);
  const [ownerSearch, setOwnerSearch] = useState("");

  const listUrl = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (search.trim()) params.set("search", search.trim());
    if (category !== "all") params.set("category", category);
    if (hostingType !== "all") params.set("hostingType", hostingType);
    if (status !== "all") params.set("status", status);
    if (criticalOnly) params.set("criticalOnly", "true");
    return `/api/applications?${params.toString()}`;
  }, [page, pageSize, search, category, hostingType, status, criticalOnly]);

  const { data, isLoading } = useQuery<ListResponse>({
    queryKey: ["/api/applications", listUrl],
    queryFn: async () => {
      const response = await fetch(listUrl);
      if (!response.ok) throw new Error("Failed to load application catalog");
      return response.json();
    },
  });
  const { data: applicationDetails } = useQuery<ApplicationRecord>({
    queryKey: ["/api/applications", detailsFor?.id, "detail"],
    enabled: Boolean(detailsFor),
    queryFn: async () => {
      const response = await fetch(`/api/applications/${detailsFor!.id}`, { credentials: "include" });
      if (!response.ok) throw new Error("Failed to load application details");
      return response.json();
    },
  });
  const { data: categoryOptions = [] } = useQuery<Option[]>({ queryKey: ["/api/dropdowns/options/application_category"] });
  const { data: serverPurposeOptions = [] } = useQuery<Option[]>({ queryKey: ["/api/dropdowns/options/server_purpose"] });
  const { isModuleEnabled } = useModules();
  const { data: employees = [] } = useQuery<EmployeeOption[]>({ queryKey: ["/api/employees"], enabled: canManageCmdb && isModuleEnabled("asset_management") });
  const { data: hostedServers = [], isLoading: hostedServersLoading } = useQuery<HostedServer[]>({
    queryKey: ["/api/applications", detailsFor?.id, "servers"],
    enabled: Boolean(detailsFor),
    queryFn: async () => {
      const response = await fetch(`/api/applications/${detailsFor!.id}/servers`);
      if (!response.ok) throw new Error("Failed to load hosted infrastructure");
      return response.json();
    },
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        ...form,
        description: form.description?.trim() || null,
        vendor: form.vendor?.trim() || null,
        applicationUrl: form.applicationUrl?.trim() || null,
        criticalityRationale: form.criticalityRationale?.trim() || null,
        rto: form.rto?.trim() || null,
        rpo: form.rpo?.trim() || null,
        businessOwner: form.businessOwner || null,
        technicalOwner: form.technicalOwner || null,
        additionalTechnicalOwnerIds: form.additionalTechnicalOwnerIds,
        backupReviewerEmployeeIds: form.backupReviewerEmployeeIds,
      };
      if (editing) return apiRequest("PUT", `/api/applications/${editing.id}`, payload);
      return apiRequest("POST", "/api/applications", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/applications"] });
      queryClient.invalidateQueries({ queryKey: ["/api/cmdb/change-options"] });
      queryClient.invalidateQueries({ queryKey: ["/api/access-governance/catalog"] });
      setFormOpen(false);
      setEditing(null);
      toast({ title: editing ? "Application updated" : "Application created" });
    },
    onError: (error: Error) => toast({ title: "Could not save application", description: error.message, variant: "destructive" }),
  });

  const startCreate = () => {
    setEditing(null);
    setOwnerSearch("");
    setForm({ ...emptyForm, category: categoryOptions[0]?.value ?? "" });
    setFormOpen(true);
  };

  const startEdit = (record: ApplicationRecord) => {
    setEditing(record);
    setOwnerSearch("");
    setForm({
      name: record.name,
      description: record.description ?? "",
      category: record.category,
      vendor: record.vendor ?? "",
      businessOwner: record.businessOwner,
      technicalOwner: record.technicalOwner,
      additionalTechnicalOwnerIds: record.additionalTechnicalOwnerIds ?? [],
      backupReviewerEmployeeIds: record.backupReviewerEmployeeIds ?? [],
      accessReviewCadence: record.accessReviewCadence ?? "quarterly",
      hostingType: record.hostingType,
      applicationUrl: record.applicationUrl ?? "",
      authenticationMethod: record.authenticationMethod,
      dataClassification: record.dataClassification,
      criticalityRating: record.criticalityRating,
      criticalityRationale: record.criticalityRationale ?? "",
      rto: record.rto ?? "",
      rpo: record.rpo ?? "",
      status: record.status,
    });
    setFormOpen(true);
  };

  const maxPage = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const rangeStart = data?.total ? (page - 1) * pageSize + 1 : 0;
  const rangeEnd = Math.min(page * pageSize, data?.total ?? 0);
  const detailRecord = applicationDetails ?? detailsFor;
  const unavailableHostedServers = hostedServers.filter(server => ["offline", "maintenance", "degraded"].includes(server.status));
  const criticalApplicationHasUnavailableHost = detailRecord?.criticalityRating === "P1" && unavailableHostedServers.length > 0;
  const visibleTechnicalOwners = employees.filter(employee => employee.status !== "disabled" &&
    `${employee.firstName} ${employee.lastName} ${employee.employeeId ?? ""}`.toLocaleLowerCase().includes(ownerSearch.trim().toLocaleLowerCase()));
  const selectedTechnicalOwners = Array.from(new Set([
    ...(form.technicalOwner ? [form.technicalOwner] : []),
    ...form.additionalTechnicalOwnerIds,
  ]));
  const visibleBackupReviewers = employees.filter(employee => employee.status !== "disabled" &&
    `${employee.firstName} ${employee.lastName} ${employee.employeeId ?? ""}`.toLocaleLowerCase().includes(ownerSearch.trim().toLocaleLowerCase()));
  const employeeName = (id: string) => {
    const employee = employees.find(option => option.id === id);
    return employee ? `${employee.firstName} ${employee.lastName}` : id;
  };

  return (
    <div className="space-y-6 p-4 text-start md:p-6" dir={language === "ar" ? "rtl" : "ltr"}>
      <Header title={t("Applications Catalog")} description={t("Manage enterprise applications, ownership, hosting, and criticality.")} showAddButton={canManageCmdb} onAddClick={startCreate} addButtonText={t("Add Application")} showSearch={false} />

      <FilterBar className="flex-col lg:flex-row lg:items-center" aria-label={t("Application search and filters")}>
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder={t("Search name, description, endpoint, vendor, category, or owner…")} className="ps-9" aria-label={t("Search applications")} />
        </div>
        <Select value={category} onValueChange={value => { setCategory(value); setPage(1); }}>
          <SelectTrigger className="w-full lg:w-48" aria-label={t("Category")}><SelectValue placeholder={t("Category")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All categories")}</SelectItem>{categoryOptions.map(option => <SelectItem key={option.id} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={hostingType} onValueChange={value => { setHostingType(value); setPage(1); }}>
          <SelectTrigger className="w-full lg:w-40" aria-label={t("Hosting")}><SelectValue placeholder={t("Hosting")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All hosting")}</SelectItem><SelectItem value="saas">SaaS</SelectItem><SelectItem value="on_prem">{t("On-Prem")}</SelectItem><SelectItem value="hybrid">{t("Hybrid")}</SelectItem></SelectContent>
        </Select>
        <Select value={status} onValueChange={value => { setStatus(value); setPage(1); }}>
          <SelectTrigger className="w-full lg:w-40" aria-label={t("Status")}><SelectValue placeholder={t("Status")} /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All statuses")}</SelectItem><SelectItem value="active">{t("Active")}</SelectItem><SelectItem value="inactive">{t("Inactive")}</SelectItem><SelectItem value="retired">{t("Retired")}</SelectItem></SelectContent>
        </Select>
        <Button type="button" variant={criticalOnly ? "default" : "outline"} aria-pressed={criticalOnly} onClick={() => { setCriticalOnly(value => !value); setPage(1); }}>{t("Critical Applications · P1")}</Button>
      </FilterBar>

      <div className="overflow-x-auto rounded-xl border bg-card">
        <Table>
          <TableHeader><TableRow>
            <TableHead>{t("Application")}</TableHead><TableHead>{t("Category")}</TableHead><TableHead>{t("Vendor")}</TableHead>
            <TableHead>{t("Business Owner")}</TableHead><TableHead>{t("Technical Owner")}</TableHead><TableHead>{t("Hosting")}</TableHead>
            <TableHead>{t("Criticality")}</TableHead><TableHead>{t("RTO / RPO")}</TableHead><TableHead>{t("Status")}</TableHead><TableHead>{t("Updated")}</TableHead><TableHead className="text-end">{t("Actions")}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {isLoading ? <TableRow><TableCell colSpan={11} className="py-12 text-center text-muted-foreground">{t("Loading applications…")}</TableCell></TableRow>
              : (data?.data ?? []).length === 0 ? <TableRow><TableCell colSpan={11} className="py-12 text-center text-muted-foreground"><Boxes className="mx-auto mb-2 h-5 w-5" />{t("No applications match these filters.")}</TableCell></TableRow>
                : data!.data.map(record => (
                  <TableRow key={record.id}>
                    <TableCell className="font-medium"><div>{record.name}</div>{record.description && <p className="mt-1 max-w-xs truncate text-xs font-normal text-muted-foreground" title={record.description}>{record.description}</p>}</TableCell>
                    <TableCell>{categoryOptions.find(option => option.value === record.category)?.label ?? record.category}</TableCell>
                    <TableCell>{record.vendor || "—"}</TableCell>
                    <TableCell>{record.businessOwnerName || "—"}</TableCell>
                     <TableCell>{record.technicalOwnerNames?.join(", ") || record.technicalOwnerName || "—"}</TableCell>
                    <TableCell>{t(labelize(record.hostingType))}</TableCell>
                    <TableCell><Badge variant={record.criticalityRating === "P1" ? "destructive" : "outline"}>{record.criticalityRating}</Badge></TableCell>
                    <TableCell className="min-w-32 whitespace-nowrap text-xs"><span>{t("RTO")}: {record.rto || "—"}</span><br /><span>{t("RPO")}: {record.rpo || "—"}</span></TableCell>
                    <TableCell><Badge variant={record.status === "active" ? "default" : "secondary"}>{t(labelize(record.status))}</Badge></TableCell>
                    <TableCell className="whitespace-nowrap">{formatDateDisplay(record.updatedAt)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => setDetailsFor(record)} aria-label={`${t("View details for")} ${record.name}`}><Eye className="me-1 h-4 w-4" />{t("Details")}</Button>
                        {canManageCmdb && <Button variant="ghost" size="sm" onClick={() => setDocumentsFor(record)} aria-label={`${t("Documents for")} ${record.name}`}><FileText className="me-1 h-4 w-4" />{t("Documents")}</Button>}
                        {canManageCmdb && <Button variant="ghost" size="icon" onClick={() => startEdit(record)} aria-label={`Edit ${record.name}`}><Pencil className="h-4 w-4" /></Button>}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
          </TableBody>
        </Table>
        <div className="flex flex-col gap-3 border-t px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <span className="text-muted-foreground">{t("Showing")} {rangeStart}–{rangeEnd} {t("of")} {data?.total ?? 0} {t("applications")}</span>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">{t("Rows")}</span>
            <Select value={String(pageSize)} onValueChange={value => { setPageSize(Number(value)); setPage(1); }}>
              <SelectTrigger className="h-8 w-[76px]"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="20">20</SelectItem><SelectItem value="50">50</SelectItem></SelectContent>
            </Select>
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(value => value - 1)}><ChevronLeft className="me-1 h-4 w-4" />{t("Previous")}</Button>
            <span className="whitespace-nowrap text-muted-foreground">{t("Page")} {page} / {maxPage}</span>
            <Button variant="outline" size="sm" disabled={page >= maxPage} onClick={() => setPage(value => value + 1)}>{t("Next")}<ChevronRight className="ms-1 h-4 w-4" /></Button>
          </div>
        </div>
      </div>

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent dir={language === "ar" ? "rtl" : "ltr"} className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{editing ? t("Edit Application") : t("Add Application")}</DialogTitle><DialogDescription>{t("Application categories are managed in System Dropdowns.")}</DialogDescription></DialogHeader>
          <form className="space-y-4" onSubmit={event => { event.preventDefault(); saveMutation.mutate(); }}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="app-name">{t("Name")}</Label><Input id="app-name" required maxLength={200} value={form.name} onChange={event => setForm(current => ({ ...current, name: event.target.value }))} /></div>
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="app-description">{t("Description")}</Label><textarea id="app-description" maxLength={5000} rows={3} value={form.description ?? ""} onChange={event => setForm(current => ({ ...current, description: event.target.value }))} className="flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" /></div>
              <div className="space-y-2"><Label>{t("Category")}</Label><Select value={form.category} onValueChange={value => setForm(current => ({ ...current, category: value }))}><SelectTrigger><SelectValue placeholder={t("Select category")} /></SelectTrigger><SelectContent>{categoryOptions.map(option => <SelectItem key={option.id} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-2"><Label htmlFor="app-vendor">{t("Vendor")}</Label><Input id="app-vendor" maxLength={200} value={form.vendor ?? ""} onChange={event => setForm(current => ({ ...current, vendor: event.target.value }))} /></div>
              <div className="space-y-2"><Label>{t("Business Owner")}</Label><Select value={form.businessOwner || "unassigned"} onValueChange={value => setForm(current => ({ ...current, businessOwner: value === "unassigned" ? null : value }))}><SelectTrigger><SelectValue placeholder={t("Select owner")} /></SelectTrigger><SelectContent><SelectItem value="unassigned">{t("Unassigned")}</SelectItem>{employees.filter(employee => employee.status !== "disabled").map(employee => <SelectItem key={employee.id} value={employee.id}>{employee.firstName} {employee.lastName}{employee.employeeId ? ` · ${employee.employeeId}` : ""}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-2"><Label>{t("Technical Owner")}</Label><Select value={form.technicalOwner || "unassigned"} onValueChange={value => setForm(current => ({ ...current, technicalOwner: value === "unassigned" ? null : value }))}><SelectTrigger><SelectValue placeholder={t("Select owner")} /></SelectTrigger><SelectContent><SelectItem value="unassigned">{t("Unassigned")}</SelectItem>{employees.filter(employee => employee.status !== "disabled").map(employee => <SelectItem key={employee.id} value={employee.id}>{employee.firstName} {employee.lastName}{employee.employeeId ? ` · ${employee.employeeId}` : ""}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-2 sm:col-span-2">
                <Label>{t("Additional Technical Owners")}</Label>
                <Input aria-label={t("Search technical owners")} value={ownerSearch} onChange={event => setOwnerSearch(event.target.value)} placeholder={t("Search employees…")} />
                {selectedTechnicalOwners.length > 0 && <div className="flex flex-wrap gap-1" aria-label={t("Selected technical owners")}>
                  {selectedTechnicalOwners.map(id => <Badge key={id} variant="secondary">{employeeName(id)}</Badge>)}
                </div>}
                <div className="max-h-36 overflow-y-auto rounded-md border p-2">
                  {visibleTechnicalOwners.map(employee => {
                    const selected = form.additionalTechnicalOwnerIds.includes(employee.id);
                    return <label key={employee.id} className="flex min-h-9 items-center gap-2 px-1 text-sm">
                      <input type="checkbox" checked={selected} onChange={event => setForm(current => ({
                        ...current,
                        additionalTechnicalOwnerIds: event.target.checked
                          ? Array.from(new Set([...current.additionalTechnicalOwnerIds, employee.id]))
                          : current.additionalTechnicalOwnerIds.filter(id => id !== employee.id),
                      }))} />
                      <span>{employee.firstName} {employee.lastName}{employee.employeeId ? ` · ${employee.employeeId}` : ""}</span>
                    </label>;
                  })}
                  {visibleTechnicalOwners.length === 0 && <p className="p-2 text-sm text-muted-foreground">{t("No employees match your search.")}</p>}
                </div>
                <p className="text-xs text-muted-foreground">{t("The primary technical owner and additional technical owners share system hygiene and least-privilege reviews.")}</p>
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label>{t("Backup / Delegated Reviewers")}</Label>
                <Input aria-label={t("Search backup reviewers")} value={ownerSearch} onChange={event => setOwnerSearch(event.target.value)} placeholder={t("Search employees…")} />
                {form.backupReviewerEmployeeIds.length > 0 && <div className="flex flex-wrap gap-1" aria-label={t("Selected backup reviewers")}>
                  {form.backupReviewerEmployeeIds.map(id => <Badge key={id} variant="secondary">{employeeName(id)}</Badge>)}
                </div>}
                <div className="max-h-36 overflow-y-auto rounded-md border p-2">
                  {visibleBackupReviewers.map(employee => {
                    const selected = form.backupReviewerEmployeeIds.includes(employee.id);
                    return <label key={employee.id} className="flex min-h-9 items-center gap-2 px-1 text-sm">
                      <input type="checkbox" checked={selected} onChange={event => setForm(current => ({
                        ...current,
                        backupReviewerEmployeeIds: event.target.checked
                          ? Array.from(new Set([...current.backupReviewerEmployeeIds, employee.id]))
                          : current.backupReviewerEmployeeIds.filter(id => id !== employee.id),
                      }))} />
                      <span>{employee.firstName} {employee.lastName}{employee.employeeId ? ` · ${employee.employeeId}` : ""}</span>
                    </label>;
                  })}
                  {visibleBackupReviewers.length === 0 && <p className="p-2 text-sm text-muted-foreground">{t("No employees match your search.")}</p>}
                </div>
                <p className="text-xs text-muted-foreground">{t("Backup reviewers can certify access when primary owners are unavailable.")}</p>
              </div>
              <div className="space-y-2">
                <Label>{t("Access Review Cadence")}</Label>
                <Select value={form.accessReviewCadence} onValueChange={value => setForm(current => ({ ...current, accessReviewCadence: value as ApplicationFormData["accessReviewCadence"] }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger><SelectContent>
                    <SelectItem value="quarterly">{t("Quarterly")}</SelectItem><SelectItem value="semi_annual">{t("Semi-Annual")}</SelectItem>
                    <SelectItem value="annual">{t("Annual")}</SelectItem><SelectItem value="manual">{t("Manual / On-Demand")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2"><Label>{t("Hosting Type")}</Label><Select value={form.hostingType} onValueChange={value => setForm(current => ({ ...current, hostingType: value as ApplicationFormData["hostingType"] }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="saas">SaaS</SelectItem><SelectItem value="on_prem">{t("On-Prem")}</SelectItem><SelectItem value="hybrid">{t("Hybrid")}</SelectItem></SelectContent></Select></div>
              <div className="space-y-2"><Label>{t("Criticality Rating")}</Label><Select value={form.criticalityRating} onValueChange={value => setForm(current => ({ ...current, criticalityRating: value as ApplicationFormData["criticalityRating"] }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{(["P1", "P2", "P3", "P4"] as const).map((value, index) => <SelectItem key={value} value={value}>{t(["P1 / Critical", "P2 / High", "P3 / Medium", "P4 / Low"][index])}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-2"><Label htmlFor="app-rto">{t("RTO")}</Label><Input id="app-rto" maxLength={120} placeholder={t("Example: 4 hours")} value={form.rto ?? ""} onChange={event => setForm(current => ({ ...current, rto: event.target.value }))} /></div>
              <div className="space-y-2"><Label htmlFor="app-rpo">{t("RPO")}</Label><Input id="app-rpo" maxLength={120} placeholder={t("Example: 1 hour")} value={form.rpo ?? ""} onChange={event => setForm(current => ({ ...current, rpo: event.target.value }))} /></div>
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="app-url">{t("Application URL / Endpoint")}</Label><Input id="app-url" maxLength={2048} value={form.applicationUrl ?? ""} onChange={event => setForm(current => ({ ...current, applicationUrl: event.target.value }))} placeholder="https://example.com" dir="ltr" /></div>
              <div className="space-y-2"><Label>{t("Authentication / SSO Method")}</Label><Select value={form.authenticationMethod ?? "not_set"} onValueChange={value => setForm(current => ({ ...current, authenticationMethod: value === "not_set" ? null : value as ApplicationFormData["authenticationMethod"] }))}><SelectTrigger><SelectValue placeholder={t("Not specified")} /></SelectTrigger><SelectContent><SelectItem value="not_set">{t("Not specified")}</SelectItem><SelectItem value="ad_ldap">{t("AD / LDAP")}</SelectItem><SelectItem value="entra_saml_sso">{t("Entra ID / SAML / SSO")}</SelectItem><SelectItem value="local_auth">{t("Local Auth")}</SelectItem><SelectItem value="other">{t("Other")}</SelectItem></SelectContent></Select></div>
              <div className="space-y-2"><Label>{t("Data Classification")}</Label><Select value={form.dataClassification ?? "not_set"} onValueChange={value => setForm(current => ({ ...current, dataClassification: value === "not_set" ? null : value as ApplicationFormData["dataClassification"] }))}><SelectTrigger><SelectValue placeholder={t("Not specified")} /></SelectTrigger><SelectContent><SelectItem value="not_set">{t("Not specified")}</SelectItem>{(["public", "internal", "confidential", "restricted"] as const).map(value => <SelectItem key={value} value={value}>{t(labelize(value))}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-2 sm:col-span-2"><Label htmlFor="app-criticality-rationale">{t("Criticality Rationale / Business Impact")}</Label><textarea id="app-criticality-rationale" maxLength={4000} rows={3} value={form.criticalityRationale ?? ""} onChange={event => setForm(current => ({ ...current, criticalityRationale: event.target.value }))} className="flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" /></div>
              <div className="space-y-2"><Label>{t("Status")}</Label><Select value={form.status} onValueChange={value => setForm(current => ({ ...current, status: value as ApplicationFormData["status"] }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="active">{t("Active")}</SelectItem><SelectItem value="inactive">{t("Inactive")}</SelectItem><SelectItem value="retired">{t("Retired")}</SelectItem></SelectContent></Select></div>
            </div>
            <div className="flex justify-end gap-2 border-t pt-4"><Button type="button" variant="outline" onClick={() => setFormOpen(false)}>{t("Cancel")}</Button><Button type="submit" disabled={saveMutation.isPending || !form.category}>{saveMutation.isPending ? t("Saving…") : editing ? t("Save Changes") : t("Create Application")}</Button></div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(detailsFor)} onOpenChange={open => { if (!open) setDetailsFor(null); }}>
        <DialogContent dir={language === "ar" ? "rtl" : "ltr"} className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{detailRecord?.name}</DialogTitle>
            <DialogDescription>{t("Application profile and its mapped hosted infrastructure.")}</DialogDescription>
          </DialogHeader>
          {detailRecord && (
            <>
            {criticalApplicationHasUnavailableHost && <div role="alert" className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm dark:bg-amber-950/30">
              <p className="font-semibold">{t("Critical application may be impacted by unavailable infrastructure.")}</p>
              <p className="mt-1">{t("Unavailable or degraded hosts:")} {unavailableHostedServers.map(server => `${server.hostname} (${t(labelize(server.status))})`).join(", ")}</p>
            </div>}
            <Tabs key={detailRecord.id} defaultValue="overview">
              <TabsList><TabsTrigger value="overview">{t("Overview")}</TabsTrigger><TabsTrigger value="infrastructure">{t("Hosted Infrastructure")} ({hostedServers.length})</TabsTrigger></TabsList>
              <TabsContent value="overview" className="grid gap-4 pt-4 sm:grid-cols-2">
                <div className="sm:col-span-2"><p className="text-xs font-medium uppercase text-muted-foreground">{t("Description")}</p><p className="mt-1 whitespace-pre-wrap">{detailRecord.description || "—"}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Category")}</p><p className="mt-1">{categoryOptions.find(option => option.value === detailRecord.category)?.label ?? detailRecord.category}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Vendor")}</p><p className="mt-1">{detailRecord.vendor || "—"}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Business Owner")}</p><p className="mt-1">{detailRecord.businessOwnerName || t("Unassigned")}</p></div>
                 <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Technical Owner")}</p><p className="mt-1">{detailRecord.technicalOwnerNames?.join(", ") || detailRecord.technicalOwnerName || t("Unassigned")}</p></div>
                 <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Access Review Cadence")}</p><p className="mt-1">{t(({ quarterly: "Quarterly", semi_annual: "Semi-Annual", annual: "Annual", manual: "Manual / On-Demand" } as const)[detailRecord.accessReviewCadence] ?? "Quarterly")}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Hosting Type")}</p><p className="mt-1">{t(labelize(detailRecord.hostingType))}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Criticality / Status")}</p><p className="mt-1">{t(["P1 / Critical", "P2 / High", "P3 / Medium", "P4 / Low"][Number(detailRecord.criticalityRating.slice(1)) - 1] ?? detailRecord.criticalityRating)} · {t(labelize(detailRecord.status))}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("RTO / RPO")}</p><p className="mt-1">{t("RTO")}: {detailRecord.rto || "—"} · {t("RPO")}: {detailRecord.rpo || "—"}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Application URL / Endpoint")}</p><p className="mt-1 break-all" dir="ltr">{detailRecord.applicationUrl || "—"}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Authentication / SSO Method")}</p><p className="mt-1">{detailRecord.authenticationMethod ? t(({ ad_ldap: "AD / LDAP", entra_saml_sso: "Entra ID / SAML / SSO", local_auth: "Local Auth", other: "Other" } as const)[detailRecord.authenticationMethod]) : "—"}</p></div>
                <div><p className="text-xs font-medium uppercase text-muted-foreground">{t("Data Classification")}</p><p className="mt-1">{detailRecord.dataClassification ? t(labelize(detailRecord.dataClassification)) : "—"}</p></div>
                <div className="sm:col-span-2"><p className="text-xs font-medium uppercase text-muted-foreground">{t("Criticality Rationale / Business Impact")}</p><p className="mt-1 whitespace-pre-wrap">{detailRecord.criticalityRationale || "—"}</p></div>
              </TabsContent>
              <TabsContent value="infrastructure" className="pt-4">
                <div className="overflow-x-auto rounded-lg border">
                  <Table>
                    <TableHeader><TableRow><TableHead>{t("Server")}</TableHead><TableHead>{t("Server Purpose")}</TableHead><TableHead>{t("IP Address")}</TableHead><TableHead>{t("Environment")}</TableHead><TableHead>{t("Platform")}</TableHead><TableHead>{t("Criticality")}</TableHead><TableHead>{t("RTO / RPO")}</TableHead><TableHead>{t("Status")}</TableHead><TableHead>{t("Status and outage history")}</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {hostedServersLoading ? <TableRow><TableCell colSpan={9} className="py-8 text-center text-muted-foreground">{t("Loading hosted infrastructure…")}</TableCell></TableRow>
                        : hostedServers.length === 0 ? <TableRow><TableCell colSpan={9} className="py-8 text-center text-muted-foreground">{t("No servers are linked to this application.")}</TableCell></TableRow>
                          : hostedServers.map(server => <TableRow key={server.id}>
                            <TableCell className="font-medium">{server.hostname}</TableCell>
                            <TableCell>{server.purpose
                              ? (t(STANDARD_SERVER_PURPOSES.find(option => option.value === normalizeServerPurpose(server.purpose!))?.label
                                ?? serverPurposeOptions.find(option => normalizeServerPurpose(option.value) === normalizeServerPurpose(server.purpose!))?.label
                                ?? server.purpose))
                              : <span className="text-muted-foreground">{t("Unspecified")}</span>}</TableCell>
                            <TableCell className="font-mono text-xs">{server.ipAddress || "—"}</TableCell>
                            <TableCell>{labelize(server.environment)}</TableCell>
                            <TableCell>{t(server.osPlatform)}</TableCell>
                            <TableCell><span>{server.criticalityRating ? t(labelize(server.criticalityRating)) : t("Not assessed")}</span>{server.criticalityRationale && <p className="mt-1 max-w-48 whitespace-pre-wrap text-xs text-muted-foreground">{server.criticalityRationale}</p>}</TableCell>
                            <TableCell className="min-w-32 whitespace-nowrap text-xs">{t("RTO")}: {server.rto || "—"}<br />{t("RPO")}: {server.rpo || "—"}</TableCell>
                            <TableCell><Badge variant={server.status === "online" ? "default" : "secondary"}>{t(labelize(server.status))}</Badge></TableCell>
                            <TableCell className="min-w-64 text-xs">{server.statusHistory.length ? <ol className="space-y-2">{server.statusHistory.map(event => <li key={event.id} className="border-s-2 ps-2"><p className="font-medium">{event.previousStatus ? `${t(labelize(event.previousStatus))} → ` : ""}{t(labelize(event.newStatus))} · {formatDateDisplay(event.occurredAt)}</p><p>{event.reasonCategory ? `${t(labelize(event.reasonCategory))}: ` : ""}{event.reasonNotes}</p><p className="text-muted-foreground">{event.actorSnapshot}</p></li>)}</ol> : <span className="text-muted-foreground">{t("No status transitions have been recorded.")}</span>}</TableCell>
                          </TableRow>)}
                    </TableBody>
                  </Table>
                </div>
              </TabsContent>
            </Tabs>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(documentsFor)} onOpenChange={open => { if (!open) setDocumentsFor(null); }}>
        <DialogContent dir={language === "ar" ? "rtl" : "ltr"} className="max-h-[90vh] max-w-5xl overflow-y-auto">
          <DialogHeader><DialogTitle>{t("Documents")} · {documentsFor?.name}</DialogTitle><DialogDescription>{t("Application configuration and governance files.")}</DialogDescription></DialogHeader>
          {documentsFor && <ConfigurationDocuments parentType="application" parentId={documentsFor.id} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
