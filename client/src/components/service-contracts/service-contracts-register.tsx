import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { AlertCircle, CalendarDays, ClipboardCheck, Download, FilePlus2, Pencil, Search, ShieldCheck } from "lucide-react";
import type { ServiceContract } from "@shared/schema";
import { insertServiceContractSchema, updateServiceContractSchema } from "@shared/schema";
import { apiRequest, getQueryFn, queryClient } from "@/lib/queryClient";
import { toDateInputValue } from "@/lib/date-utils";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { useLanguage } from "@/hooks/use-language";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { buildServiceContractCsv, contractStatusLabel, contractStatusTone, deriveContractStatus, displayDate, getDaysRemaining, serviceContractStatuses, type ProjectOption, type SlaPolicy } from "./service-contract-utils";

type ContractDraft = {
  contractNumber: string;
  contractName: string;
  projectId: string;
  slaPolicyId: string;
  contractType: string;
  vendorName: string;
  seatQuantity: string;
  annualValue: string;
  applicationId: string;
  startDate: string;
  endDate: string;
  renewalNoticeDays: string;
  clientId: string;
  notes: string;
};

const blankDraft = (): ContractDraft => ({
  contractNumber: "", contractName: "", projectId: "", slaPolicyId: "",
  contractType: "", vendorName: "", seatQuantity: "", annualValue: "", applicationId: "",
  startDate: toDateInputValue(new Date()), endDate: "", renewalNoticeDays: "60", clientId: "", notes: "",
});

type ApplicationOption = { id: string; name: string; status: string };
type VendorOption = { id: string; name: string };

async function loadData<T>(path: string): Promise<T> {
  const response = await apiRequest("GET", path);
  return response.json() as Promise<T>;
}

function AddEditContractDialog({ open, onOpenChange, initialContract, projects, policies, applications, vendors }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialContract: ServiceContract | null;
  projects: ProjectOption[];
  policies: SlaPolicy[];
  applications: ApplicationOption[];
  vendors: VendorOption[];
}) {
  const { toast } = useToast();
  const { t, language } = useLanguage();
  const [draft, setDraft] = useState<ContractDraft>(blankDraft);
  const [formError, setFormError] = useState("");
  const saveContract = useMutation({
    mutationFn: async ({ contractId, payload }: {
      contractId?: number;
      payload: z.infer<typeof updateServiceContractSchema>;
    }) => {
      const response = await apiRequest(contractId ? "PUT" : "POST", contractId ? `/api/contracts/${contractId}` : "/api/contracts", payload);
      return response.json() as Promise<ServiceContract>;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/contracts", "service"] });
      setFormError("");
      onOpenChange(false);
      toast({
        title: initialContract ? t("Service contract updated") : t("Service contract added"),
        description: initialContract ? t("The contract details were saved.") : t("The contract is now in the register."),
      });
    },
    onError: error => setFormError(error.message || t("The contract could not be saved.")),
  });
  const setField = (field: keyof ContractDraft, value: string) => setDraft(current => ({ ...current, [field]: value }));
  useEffect(() => {
    if (!open) return;
    setDraft(initialContract ? {
      contractNumber: initialContract.contractNumber,
      contractName: initialContract.contractName,
      projectId: initialContract.projectId ?? "",
      slaPolicyId: initialContract.slaPolicyId ?? "",
      contractType: initialContract.contractType ?? "",
      vendorName: initialContract.vendorName ?? "",
      seatQuantity: initialContract.seatQuantity == null ? "" : String(initialContract.seatQuantity),
      annualValue: initialContract.annualValue ?? "",
      applicationId: initialContract.applicationId ?? "",
      startDate: initialContract.startDate,
      endDate: initialContract.endDate,
      renewalNoticeDays: String(initialContract.renewalNoticeDays),
      clientId: initialContract.clientId ?? "",
      notes: initialContract.notes ?? "",
    } : blankDraft());
    setFormError("");
  }, [open, initialContract]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    const input = {
      contractNumber: draft.contractNumber,
      contractName: draft.contractName,
      projectId: draft.projectId || null,
      clientId: draft.clientId.trim() || null,
      slaPolicyId: draft.slaPolicyId || null,
      contractType: draft.contractType.trim() || null,
      vendorName: draft.vendorName.trim() || null,
      seatQuantity: draft.seatQuantity.trim() ? Number(draft.seatQuantity) : null,
      annualValue: draft.annualValue.trim() || null,
      applicationId: draft.applicationId || null,
      startDate: draft.startDate,
      endDate: draft.endDate,
      renewalNoticeDays: Number(draft.renewalNoticeDays),
      notes: draft.notes.trim() || null,
    };
    if (initialContract) {
      const parsed = updateServiceContractSchema.safeParse(input);
      if (!parsed.success) {
        setFormError(parsed.error.issues[0]?.message ?? t("Check the contract details and try again."));
        return;
      }
      saveContract.mutate({ contractId: initialContract.id, payload: parsed.data });
      return;
    }
    const parsed = insertServiceContractSchema.safeParse({
      ...input,
      status: deriveContractStatus(draft.endDate, Number(draft.renewalNoticeDays), draft.startDate),
    });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? t("Check the contract details and try again."));
      return;
    }
    saveContract.mutate({ payload: parsed.data });
  };

  return (
    <Dialog open={open} onOpenChange={value => { if (!saveContract.isPending) onOpenChange(value); }}>
      <DialogContent dir={language === "ar" ? "rtl" : "ltr"} className="w-[calc(100vw-1rem)] max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-800"><FilePlus2 className="h-5 w-5" /></div>
          <DialogTitle>{t(initialContract ? "Edit service contract" : "Add service contract")}</DialogTitle>
          <DialogDescription>{t("Record project coverage, license details, its SLA policy and renewal window.")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="sc-number">{t("Contract number")}</Label><Input id="sc-number" required maxLength={100} value={draft.contractNumber} onChange={event => setField("contractNumber", event.target.value)} placeholder="SC-2025-014" /></div>
            <div className="space-y-1.5"><Label htmlFor="sc-name">{t("Contract name")}</Label><Input id="sc-name" required maxLength={255} value={draft.contractName} onChange={event => setField("contractName", event.target.value)} placeholder={t("Platform support coverage")} /></div>
            <div className="space-y-1.5"><Label htmlFor="sc-project">{t("Linked project")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label>
              <Select value={draft.projectId || "none"} onValueChange={value => setField("projectId", value === "none" ? "" : value)}>
                <SelectTrigger id="sc-project" className="min-h-11"><SelectValue placeholder={t("No project")} /></SelectTrigger>
                <SelectContent><SelectItem value="none">{t("No project")}</SelectItem>{projects.map(project => <SelectItem key={project.id} value={project.id}>{project.title || project.name || project.id}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="sc-policy">{t("SLA policy")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label>
              <Select value={draft.slaPolicyId || "none"} onValueChange={value => setField("slaPolicyId", value === "none" ? "" : value)}>
                <SelectTrigger id="sc-policy" className="min-h-11"><SelectValue placeholder={t("No policy")} /></SelectTrigger>
                <SelectContent><SelectItem value="none">{t("No SLA policy")}</SelectItem>{policies.map(policy => <SelectItem key={policy.id} value={policy.id}>{policy.name} · {policy.priority}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="sc-type">{t("Contract type")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label><Input id="sc-type" maxLength={120} value={draft.contractType} onChange={event => setField("contractType", event.target.value)} placeholder={t("Software license")} /></div>
            <div className="space-y-1.5"><Label htmlFor="sc-vendor">{t("Vendor / supplier")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label><Input id="sc-vendor" list="service-contract-vendor-options" maxLength={255} value={draft.vendorName} onChange={event => setField("vendorName", event.target.value)} placeholder={t("Enter or choose a supplier")} /><datalist id="service-contract-vendor-options">{vendors.map(vendor => <option key={vendor.id} value={vendor.name} />)}</datalist></div>
            <div className="space-y-1.5"><Label htmlFor="sc-seats">{t("Seat quantity")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label><Input id="sc-seats" type="number" min="1" max="100000000" step="1" inputMode="numeric" value={draft.seatQuantity} onChange={event => setField("seatQuantity", event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="sc-annual-value">{t("Annual value")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label><Input id="sc-annual-value" type="text" inputMode="decimal" maxLength={16} value={draft.annualValue} onChange={event => setField("annualValue", event.target.value)} placeholder="0.00" dir="ltr" /></div>
            <div className="space-y-1.5"><Label htmlFor="sc-application">{t("Linked application")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label>
              <Select value={draft.applicationId || "none"} onValueChange={value => setField("applicationId", value === "none" ? "" : value)}>
                <SelectTrigger id="sc-application" className="min-h-11"><SelectValue placeholder={t("No application")} /></SelectTrigger>
                <SelectContent><SelectItem value="none">{t("No application")}</SelectItem>
                  {draft.applicationId && !applications.some(application => application.id === draft.applicationId) && <SelectItem value={draft.applicationId}>{t("Application unavailable")} · {draft.applicationId}</SelectItem>}
                  {applications.map(application => <SelectItem key={application.id} value={application.id}>{application.name}{application.status !== "active" ? ` · ${t(application.status)}` : ""}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="sc-start">{t("Coverage starts")}</Label><Input id="sc-start" type="date" required value={draft.startDate} onChange={event => setField("startDate", event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="sc-end">{t("Coverage ends")}</Label><Input id="sc-end" type="date" min={draft.startDate || undefined} required value={draft.endDate} onChange={event => setField("endDate", event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="sc-notice">{t("Renewal notice (days)")}</Label><Input id="sc-notice" type="text" inputMode="numeric" value={draft.renewalNoticeDays} onChange={event => setField("renewalNoticeDays", event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="sc-client">{t("Client ID")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label><Input id="sc-client" value={draft.clientId} onChange={event => setField("clientId", event.target.value)} /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="sc-notes">{t("Notes")} <span className="font-normal text-muted-foreground">· {t("optional")}</span></Label><Textarea id="sc-notes" rows={3} value={draft.notes} onChange={event => setField("notes", event.target.value)} placeholder={t("Coverage scope or renewal context")} /></div>
          </div>
          {formError && <p role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{formError}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={saveContract.isPending} onClick={() => onOpenChange(false)}>{t("Cancel")}</Button>
            <Button type="submit" className="min-h-11" disabled={saveContract.isPending}>{saveContract.isPending ? t("Saving…") : t("Save contract")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ServiceContractsRegister() {
  const { user } = useAuth();
  const { t, language } = useLanguage();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [vendorFilter, setVendorFilter] = useState("all");
  const [applicationFilter, setApplicationFilter] = useState("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingContract, setEditingContract] = useState<ServiceContract | null>(null);
  const contractsQuery = useQuery<ServiceContract[]>({ queryKey: ["/api/contracts", "service"], queryFn: () => loadData("/api/contracts?kind=service") });
  const projectsQuery = useQuery<ProjectOption[]>({ queryKey: ["/api/projects"], queryFn: getQueryFn({ on401: "throw" }) });
  const policiesQuery = useQuery<SlaPolicy[]>({ queryKey: ["/api/sla-policies"], queryFn: getQueryFn({ on401: "throw" }) });
  const applicationsQuery = useQuery<ApplicationOption[]>({ queryKey: ["/api/cmdb/application-options"], queryFn: () => loadData("/api/cmdb/application-options") });
  const vendorsQuery = useQuery<VendorOption[]>({ queryKey: ["/api/vendors"], queryFn: getQueryFn({ on401: "throw" }) });
  const contracts = contractsQuery.data ?? [];
  const projects = projectsQuery.data ?? [];
  const policies = policiesQuery.data ?? [];
  const applications = applicationsQuery.data ?? [];
  const vendors = vendorsQuery.data ?? [];
  const canManage = !!user && (user.permissions?.includes("asset_update") || user.permissions?.includes("system_admin"));
  const projectById = useMemo(() => new Map(projects.map(project => [project.id, project.title || project.name || "Untitled project"])), [projects]);
  const policyById = useMemo(() => new Map(policies.map(policy => [policy.id, policy])), [policies]);
  const applicationById = useMemo(() => new Map(applications.map(application => [application.id, application.name])), [applications]);
  const typeOptions = useMemo(() => Array.from(new Set(contracts.flatMap(contract => contract.contractType ? [contract.contractType] : []))).sort((a, b) => a.localeCompare(b)), [contracts]);
  const vendorOptions = useMemo(() => Array.from(new Set(contracts.flatMap(contract => contract.vendorName ? [contract.vendorName] : []))).sort((a, b) => a.localeCompare(b)), [contracts]);
  const applicationOptions = useMemo(() => {
    const byId = new Map(applications.map(application => [application.id, application]));
    for (const contract of contracts) {
      if (contract.applicationId && !byId.has(contract.applicationId)) {
        byId.set(contract.applicationId, { id: contract.applicationId, name: contract.applicationId, status: "unavailable" });
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [applications, contracts]);
  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return contracts.filter(contract => {
      const projectName = contract.projectId ? projectById.get(contract.projectId) ?? "" : "";
      const policyName = contract.slaPolicyId ? policyById.get(contract.slaPolicyId)?.name ?? "" : "";
      const applicationName = contract.applicationId ? applicationById.get(contract.applicationId) ?? contract.applicationId : "";
      const matchesSearch = !query || [
        contract.contractNumber, contract.contractName, contract.contractType, contract.vendorName,
        contract.seatQuantity, contract.annualValue, applicationName, projectName, policyName,
      ].some(value => String(value ?? "").toLocaleLowerCase().includes(query));
      return matchesSearch &&
        (statusFilter === "all" || contract.status === statusFilter) &&
        (projectFilter === "all" || contract.projectId === projectFilter) &&
        (typeFilter === "all" || contract.contractType === typeFilter) &&
        (vendorFilter === "all" || contract.vendorName === vendorFilter) &&
        (applicationFilter === "all" || contract.applicationId === applicationFilter);
    }).sort((a, b) => a.endDate.localeCompare(b.endDate));
  }, [contracts, projectById, policyById, applicationById, search, statusFilter, projectFilter, typeFilter, vendorFilter, applicationFilter]);
  const nearCount = contracts.filter(contract => contract.status === "near_expiration").length;
  const beginAdd = () => {
    setEditingContract(null);
    setDialogOpen(true);
  };
  const exportCsv = () => {
    const csv = buildServiceContractCsv(filtered, {
      contractNumber: t("Contract number"),
      contractName: t("Contract name"),
      contractType: t("Contract type"),
      vendor: t("Vendor / supplier"),
      seatQuantity: t("Seat quantity"),
      annualValue: t("Annual value"),
      application: t("Linked application"),
      project: t("Linked project"),
      slaPolicy: t("SLA policy"),
      startDate: t("Coverage starts"),
      endDate: t("Coverage ends"),
      renewalNoticeDays: t("Renewal notice (days)"),
      status: t("Status"),
      clientId: t("Client ID"),
      notes: t("Notes"),
    }, { projectById, policyById: new Map(policies.map(policy => [policy.id, policy.name])), applicationById }, status => t(contractStatusLabel(status)));
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `service-contracts-${toDateInputValue(new Date())}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };
  const formatNumber = (value: number) => new Intl.NumberFormat(language === "ar" ? "ar-SA" : "en-US").format(value);
  const formatAnnualValue = (value: string | null) => {
    if (!value || !Number.isFinite(Number(value))) return "—";
    return new Intl.NumberFormat(language === "ar" ? "ar-SA" : "en-US", { maximumFractionDigits: 2 }).format(Number(value));
  };

  return (
    <main dir={language === "ar" ? "rtl" : "ltr"} className="min-h-full space-y-5 bg-[#f5f8fb] p-4 text-start md:p-6">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sky-800"><ShieldCheck className="h-5 w-5" /><span className="text-sm font-semibold tracking-wide">{t("SERVICE ASSURANCE")}</span></div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 md:text-3xl">{t("Service contracts")}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">{t("Project-linked support coverage, license renewals and SLA policy dates in one register.")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={exportCsv} disabled={!filtered.length} className="min-h-11 shrink-0"><Download className="me-2 h-4 w-4" />{t("Export CSV")}</Button>
          {canManage && <Button onClick={beginAdd} className="min-h-11 shrink-0"><FilePlus2 className="me-2 h-4 w-4" />{t("Add contract")}</Button>}
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3">
        <Card className="rounded-xl border-slate-200 bg-white shadow-sm"><CardContent className="flex items-center gap-3 p-4"><span className="grid h-10 w-10 place-items-center rounded-lg bg-sky-50 text-sky-800"><ClipboardCheck className="h-5 w-5" /></span><div><p className="text-xs text-slate-500">{t("Contracts shown")}</p><p className="text-xl font-semibold tabular-nums text-slate-900">{formatNumber(contracts.length)}</p></div></CardContent></Card>
        <Card className="rounded-xl border-slate-200 bg-white shadow-sm"><CardContent className="flex items-center gap-3 p-4"><span className="grid h-10 w-10 place-items-center rounded-lg bg-amber-50 text-amber-800"><CalendarDays className="h-5 w-5" /></span><div><p className="text-xs text-slate-500">{t("Near expiration")}</p><p className="text-xl font-semibold tabular-nums text-slate-900">{formatNumber(nearCount)}</p></div></CardContent></Card>
      </div>

      <Card className="rounded-xl border-slate-200 bg-white shadow-sm">
        <CardContent className="p-4">
          <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1.5"><Label htmlFor="contract-search">{t("Search register")}</Label><div className="relative"><Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><Input id="contract-search" className="min-h-11 ps-9" placeholder={t("Search number, name, type, vendor, seats, value, application…")} value={search} onChange={event => setSearch(event.target.value)} /></div></div>
            <div className="space-y-1.5"><Label htmlFor="contract-status">{t("Lifecycle status")}</Label><Select value={statusFilter} onValueChange={setStatusFilter}><SelectTrigger id="contract-status" className="min-h-11"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">{t("All statuses")}</SelectItem>{serviceContractStatuses.map(status => <SelectItem key={status} value={status}>{t(contractStatusLabel(status))}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1.5"><Label htmlFor="contract-project-filter">{t("Project")}</Label><Select value={projectFilter} onValueChange={setProjectFilter}><SelectTrigger id="contract-project-filter" className="min-h-11"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">{t("All projects")}</SelectItem>{projects.map(project => <SelectItem key={project.id} value={project.id}>{project.title || project.name || project.id}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1.5"><Label htmlFor="contract-type-filter">{t("Contract type")}</Label><Select value={typeFilter} onValueChange={setTypeFilter}><SelectTrigger id="contract-type-filter" className="min-h-11"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">{t("All contract types")}</SelectItem>{typeOptions.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1.5"><Label htmlFor="contract-vendor-filter">{t("Vendor / supplier")}</Label><Select value={vendorFilter} onValueChange={setVendorFilter}><SelectTrigger id="contract-vendor-filter" className="min-h-11"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">{t("All vendors / suppliers")}</SelectItem>{vendorOptions.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1.5"><Label htmlFor="contract-application-filter">{t("Linked application")}</Label><Select value={applicationFilter} onValueChange={setApplicationFilter}><SelectTrigger id="contract-application-filter" className="min-h-11"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">{t("All applications")}</SelectItem>{applicationOptions.map(application => <SelectItem key={application.id} value={application.id}>{application.name}</SelectItem>)}</SelectContent></Select></div>
          </div>
        </CardContent>
      </Card>

      {contractsQuery.isLoading ? <div className="space-y-2" aria-label={t("Loading service contracts")}>{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-16 w-full rounded-lg" />)}</div>
        : contractsQuery.isError ? <Card className="border-rose-200 bg-white"><CardContent className="space-y-3 p-6"><h2 className="font-semibold text-slate-900">{t("Contracts could not be loaded")}</h2><p className="text-sm text-slate-600">{contractsQuery.error.message}</p><Button variant="outline" className="min-h-11" onClick={() => void contractsQuery.refetch()}>{t("Try again")}</Button></CardContent></Card>
        : <Card className="overflow-hidden rounded-xl border-slate-200 bg-white shadow-sm">
          <CardHeader className="pb-3"><CardTitle className="text-base">{t("Coverage register")} <span className="ms-2 text-sm font-normal text-slate-500">{formatNumber(filtered.length)} {t("records")}</span></CardTitle></CardHeader>
          {filtered.length === 0 ? <CardContent className="pb-10 pt-4"><div className="mx-auto flex max-w-md flex-col items-center text-center"><span className="mb-3 grid h-12 w-12 place-items-center rounded-xl bg-sky-50 text-sky-800"><ShieldCheck className="h-6 w-6" /></span><h2 className="font-semibold text-slate-900">{t(contracts.length ? "No matching coverage" : "No service contracts yet")}</h2><p className="mt-1 text-sm text-slate-500">{t(contracts.length ? "Change the search or filters to see other records." : "Add a contract to start tracking coverage dates and policy alignment.")}</p>{!contracts.length && canManage && <Button className="mt-4 min-h-11" onClick={beginAdd}>{t("Add first contract")}</Button>}</div></CardContent>
            : <CardContent className="p-0">
              <div className="hidden overflow-x-auto md:block"><Table><TableHeader><TableRow className="bg-slate-50/80"><TableHead>{t("Contract #")}</TableHead><TableHead>{t("Name")}</TableHead><TableHead>{t("Contract type")}</TableHead><TableHead>{t("Vendor / supplier")}</TableHead><TableHead>{t("Seats")}</TableHead><TableHead>{t("Annual value")}</TableHead><TableHead>{t("Application")}</TableHead><TableHead>{t("Linked project")}</TableHead><TableHead>{t("SLA tier")}</TableHead><TableHead>{t("Start date")}</TableHead><TableHead>{t("End date")}</TableHead><TableHead>{t("Days remaining")}</TableHead><TableHead>{t("Status")}</TableHead>{canManage && <TableHead>{t("Actions")}</TableHead>}</TableRow></TableHeader><TableBody>
                {filtered.map(contract => {
                  const remaining = getDaysRemaining(contract.endDate);
                  const policy = contract.slaPolicyId ? policyById.get(contract.slaPolicyId) : undefined;
                  return <TableRow key={contract.id} className="hover:bg-slate-50/70">
                    <TableCell className="font-medium tabular-nums">{contract.contractNumber}</TableCell>
                    <TableCell className="min-w-[180px] font-semibold text-slate-900">{contract.contractName}</TableCell>
                    <TableCell>{contract.contractType || "—"}</TableCell>
                    <TableCell>{contract.vendorName || "—"}</TableCell>
                    <TableCell className="tabular-nums">{contract.seatQuantity == null ? "—" : formatNumber(contract.seatQuantity)}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{formatAnnualValue(contract.annualValue)}</TableCell>
                    <TableCell>{contract.applicationId ? applicationById.get(contract.applicationId) ?? contract.applicationId : <span className="text-slate-400">{t("Unlinked")}</span>}</TableCell>
                    <TableCell className="min-w-[170px]">{contract.projectId ? projectById.get(contract.projectId) ?? t("Project unavailable") : <span className="text-slate-400">{t("Unlinked")}</span>}</TableCell>
                    <TableCell className="min-w-[170px]">{policy ? <><p className="font-medium">{policy.name}</p><p className="text-xs text-slate-500">{policy.priority} · {policy.responseHours}h {t("response")}</p></> : <span className="text-slate-400">{t("No policy")}</span>}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm tabular-nums">{displayDate(contract.startDate)}</TableCell>
                    <TableCell className="whitespace-nowrap text-sm tabular-nums">{displayDate(contract.endDate)}</TableCell>
                    <TableCell><span className={remaining < 0 ? "font-medium text-rose-700" : remaining <= contract.renewalNoticeDays ? "font-medium text-amber-800" : "text-slate-700"}>{remaining < 0 ? `${formatNumber(Math.abs(remaining))} ${t("days past")}` : `${formatNumber(remaining)} ${t("days")}`}</span></TableCell>
                    <TableCell><Badge variant="outline" className={contractStatusTone(contract.status)}>{t(contractStatusLabel(contract.status))}</Badge></TableCell>
                    {canManage && <TableCell><Button type="button" variant="ghost" size="sm" aria-label={`${t("Edit")} ${contract.contractName}`} onClick={() => { setEditingContract(contract); setDialogOpen(true); }}><Pencil className="me-2 h-4 w-4" />{t("Edit")}</Button></TableCell>}
                  </TableRow>;
                })}
              </TableBody></Table></div>
              <div className="space-y-3 p-3 md:hidden">{filtered.map(contract => {
                const remaining = getDaysRemaining(contract.endDate);
                const policy = contract.slaPolicyId ? policyById.get(contract.slaPolicyId) : undefined;
                return <article key={contract.id} className="space-y-3 rounded-xl border border-slate-200 p-4">
                  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-mono text-xs text-slate-500">{contract.contractNumber}</p><p className="font-semibold text-slate-900">{contract.contractName}</p></div><Badge variant="outline" className={`shrink-0 ${contractStatusTone(contract.status)}`}>{t(contractStatusLabel(contract.status))}</Badge></div>
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                    <div><dt className="text-xs text-slate-500">{t("Contract type")}</dt><dd className="mt-0.5">{contract.contractType || "—"}</dd></div>
                    <div><dt className="text-xs text-slate-500">{t("Vendor / supplier")}</dt><dd className="mt-0.5">{contract.vendorName || "—"}</dd></div>
                    <div><dt className="text-xs text-slate-500">{t("Seat quantity")}</dt><dd className="mt-0.5">{contract.seatQuantity == null ? "—" : formatNumber(contract.seatQuantity)}</dd></div>
                    <div><dt className="text-xs text-slate-500">{t("Annual value")}</dt><dd className="mt-0.5">{formatAnnualValue(contract.annualValue)}</dd></div>
                    <div><dt className="text-xs text-slate-500">{t("Application")}</dt><dd className="mt-0.5">{contract.applicationId ? applicationById.get(contract.applicationId) ?? contract.applicationId : t("Unlinked")}</dd></div>
                    <div><dt className="text-xs text-slate-500">{t("Project")}</dt><dd className="mt-0.5">{contract.projectId ? projectById.get(contract.projectId) ?? t("Project unavailable") : t("Unlinked")}</dd></div>
                    <div><dt className="text-xs text-slate-500">{t("SLA tier")}</dt><dd className="mt-0.5">{policy ? `${policy.name} · ${policy.priority}` : t("No policy")}</dd></div>
                    <div><dt className="text-xs text-slate-500">{t("Start date")}</dt><dd className="mt-0.5">{displayDate(contract.startDate)}</dd></div>
                    <div><dt className="text-xs text-slate-500">{t("End date")}</dt><dd className="mt-0.5">{displayDate(contract.endDate)}</dd></div>
                  </dl>
                  <p className={`border-t pt-2 text-sm ${remaining < 0 ? "text-rose-700" : remaining <= contract.renewalNoticeDays ? "text-amber-800" : "text-slate-600"}`}>{remaining < 0 ? `${formatNumber(Math.abs(remaining))} ${t("days past end date")}` : `${formatNumber(remaining)} ${t("days remaining")}`} <span className="text-slate-400">· {t("renewal notice")} {formatNumber(contract.renewalNoticeDays)} {t("days")}</span></p>
                  {canManage && <Button type="button" variant="outline" className="min-h-10" onClick={() => { setEditingContract(contract); setDialogOpen(true); }}><Pencil className="me-2 h-4 w-4" />{t("Edit")}</Button>}
                </article>;
              })}</div>
            </CardContent>}
        </Card>}

      {projectsQuery.isError && <p className="text-xs text-amber-800">{t("Project names could not be loaded; project IDs remain available in contract records.")}</p>}
      {policiesQuery.isError && <p className="text-xs text-amber-800">{t("SLA policy names could not be loaded; contracts remain visible without policy details.")}</p>}
      {applicationsQuery.isError && contracts.some(contract => contract.applicationId) && <p className="text-xs text-amber-800">{t("Application names could not be loaded; linked application IDs remain visible.")}</p>}
      {vendorsQuery.isError && canManage && <p className="text-xs text-amber-800">{t("Supplier suggestions could not be loaded; you can still enter a name.")}</p>}
      {canManage && <AddEditContractDialog open={dialogOpen} onOpenChange={setDialogOpen} initialContract={editingContract} projects={projects} policies={policies.filter(policy => policy.isActive)} applications={applications} vendors={vendors} />}
    </main>
  );
}

export default ServiceContractsRegister;
