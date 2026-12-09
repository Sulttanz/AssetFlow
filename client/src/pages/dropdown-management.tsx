import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { AlertTriangle, Edit2, Plus, Search, ShieldCheck, Trash2 } from "lucide-react";
import type { DropdownOption } from "@shared/schema";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { SearchableCombobox } from "@/components/ui/searchable-combobox";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/hooks/use-language";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { canToggleBuiltinDropdownAvailability } from "@shared/builtin-dropdowns";

const categories = [
  { value: "assetCategory", label: "Asset Categories", group: "Asset governance" },
  { value: "assetType", label: "Asset Types", group: "Asset governance" },
  { value: "status", label: "Asset Status", group: "Asset governance" },
  { value: "assetCondition", label: "Asset Condition", group: "Asset governance" },
  { value: "handover_type", label: "Asset Handover Type", group: "Asset governance" },
  { value: "asset_condition", label: "Custody Receipt Condition", group: "Asset governance" },
  { value: "consumable_category", label: "Consumable Category", group: "Asset governance" },
  { value: "access_privilege_level", label: "Access Privilege Level", group: "Access" },
  { value: "access_application", label: "Applications", group: "Access" },
  { value: "access_network_vpn", label: "Network / VPN", group: "Access" },
  { value: "access_server_remote_access", label: "Servers / Remote Access", group: "Access" },
  { value: "access_cloud_tenant", label: "Cloud Tenants", group: "Access" },
  { value: "application_category", label: "Application Category", group: "Service & configuration" },
  { value: "kb_category", label: "Knowledge Base Category", group: "Service & configuration" },
  { value: "service_category", label: "Service Catalog Category", group: "Service & configuration" },
  { value: "os_platform", label: "Operating System Platform", group: "Service & configuration" },
  { value: "server_purpose", label: "Server Purpose / Role", group: "Service & configuration" },
  { value: "infrastructure_ci_type", label: "Infrastructure CI Type", group: "Service & configuration" },
  { value: "network_device_type", label: "Network Device Type", group: "Network governance" },
  { value: "network_rule_type", label: "Security Rule Type", group: "Network governance" },
  { value: "network_zone_security_level", label: "Network Zone Security Level", group: "Network governance" },
  { value: "offline_reason_category", label: "Server Offline Reason", group: "Service & configuration" },
  { value: "server_backup_method", label: "Server Backup Method", group: "Service & configuration" },
  { value: "configuration_document_type", label: "Configuration Document Type", group: "Service & configuration" },
  { value: "ticketCategory", label: "Ticket Category", group: "Service & configuration" },
  { value: "criticality", label: "Criticality", group: "Risk & compliance" },
  { value: "complianceStatus", label: "Compliance Status", group: "Risk & compliance" },
  { value: "lifecycleStatus", label: "Lifecycle Status", group: "Risk & compliance" },
  { value: "informationClassification", label: "Information Classification", group: "Risk & compliance" },
  { value: "dataSensitivityLevel", label: "Data Sensitivity Level", group: "Risk & compliance" },
  { value: "securityLevel", label: "Security Level", group: "Risk & compliance" },
  { value: "riskAssessmentScore", label: "Risk Assessment Score", group: "Risk & compliance" },
  { value: "accessControlMethod", label: "Access Control Method", group: "Risk & compliance" },
  { value: "physicalSecurityLevel", label: "Physical Security Level", group: "Risk & compliance" },
  { value: "maintenanceType", label: "Maintenance Type", group: "Maintenance" },
  { value: "maintenanceFrequency", label: "Maintenance Frequency", group: "Maintenance" },
  { value: "maintenancePriority", label: "Maintenance Priority", group: "Maintenance" },
  { value: "budgetCategory", label: "Budget Category", group: "Finance & procurement" },
  { value: "purchaseOrderStatus", label: "Purchase Order Status", group: "Finance & procurement" },
  { value: "paymentTerms", label: "Payment Terms", group: "Finance & procurement" },
  { value: "vendor_category", label: "Vendor Category", group: "Finance & procurement" },
  { value: "contract_type", label: "Contract Type", group: "Finance & procurement" },
];

const formSchema = z.object({
  category: z.string().min(1),
  value: z.string().min(1, "A stable value is required."),
  label: z.string().min(1, "A display label is required."),
  description: z.string().nullable().optional(),
  parentValue: z.string().nullable().optional(),
  displayOrder: z.number().int().min(0),
  isActive: z.boolean(),
});
type FormData = z.infer<typeof formSchema>;
type ManagedDropdownOption = DropdownOption & { isSystem?: boolean; description?: string | null; parentValue?: string | null };

export default function DropdownManagement() {
  const { toast } = useToast();
  const { t } = useLanguage();
  const [selectedCategory, setSelectedCategory] = useState("assetCategory");
  const [groupSearch, setGroupSearch] = useState("");
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ManagedDropdownOption | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedDropdownOption | null>(null);
  const [migrating, setMigrating] = useState(false);
  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: { category: selectedCategory, value: "", label: "", description: "", parentValue: "", displayOrder: 0, isActive: true },
  });

  const { data: options = [], isLoading, isError, refetch } = useQuery<ManagedDropdownOption[]>({
    queryKey: ["/api/dropdowns/options", selectedCategory, "all"],
    queryFn: async () => {
      const response = await apiRequest("GET", `/api/dropdowns/options/${selectedCategory}?all=true`);
      return response.json();
    },
  });
  const { data: assetCategories = [] } = useQuery<ManagedDropdownOption[]>({
    queryKey: ["/api/dropdowns/options/assetCategory"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/dropdowns/options/assetCategory");
      return response.json();
    },
  });

  const filteredGroups = useMemo(() => {
    const term = groupSearch.trim().toLocaleLowerCase();
    return categories.filter(category => `${category.label} ${category.group}`.toLocaleLowerCase().includes(term));
  }, [groupSearch]);
  const filteredOptions = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return options.filter(option => !term || [option.value, option.label, option.description ?? "", option.parentValue ?? ""].some(value => value.toLocaleLowerCase().includes(term)));
  }, [options, search]);
  const duplicateValues = useMemo(() => {
    const counts = new Map<string, number>();
    options.forEach(option => counts.set(option.value.toLocaleLowerCase(), (counts.get(option.value.toLocaleLowerCase()) ?? 0) + 1));
    const duplicates = new Set<string>();
    counts.forEach((count, value) => { if (count > 1) duplicates.add(value); });
    return duplicates;
  }, [options]);
  const currentGroup = categories.find(category => category.value === selectedCategory);
  const categoryLabels = new Map(assetCategories.map(category => [category.value, category.label]));
  const canToggleSystemOptions = canToggleBuiltinDropdownAvailability(selectedCategory);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/dropdowns/options"] });
    categories.forEach(category => queryClient.invalidateQueries({ queryKey: [`/api/dropdowns/options/${category.value}`] }));
  };
  const createMutation = useMutation({
    mutationFn: async (data: FormData) => {
      const response = await apiRequest("POST", "/api/dropdowns/options", {
        ...data, description: data.description || null, parentValue: selectedCategory === "assetType" ? data.parentValue || null : null,
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || "Could not create option.");
      return response.json();
    },
    onSuccess: () => { invalidateAll(); toast({ title: "Option created", description: "The governed list is up to date." }); setDialogOpen(false); },
    onError: (error: Error) => toast({ title: "Could not create option", description: error.message, variant: "destructive" }),
  });
  const updateMutation = useMutation({
    mutationFn: async (data: FormData) => {
      if (!editing) throw new Error("Choose an option to edit.");
      const response = await apiRequest("PUT", `/api/dropdowns/options/${editing.id}`, {
        ...data, description: data.description || null, parentValue: selectedCategory === "assetType" ? data.parentValue || null : null,
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || "Could not update option.");
      return response.json();
    },
    onSuccess: () => { invalidateAll(); toast({ title: "Option updated" }); setDialogOpen(false); setEditing(null); },
    onError: (error: Error) => toast({ title: "Could not update option", description: error.message, variant: "destructive" }),
  });
  const deleteMutation = useMutation({
    mutationFn: async (option: DropdownOption) => {
      const response = await apiRequest("DELETE", `/api/dropdowns/options/${option.id}`);
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || "This option cannot be deleted.");
    },
    onSuccess: () => { invalidateAll(); toast({ title: "Option deleted" }); setDeleteTarget(null); },
    onError: (error: Error) => { setDeleteTarget(null); toast({ title: "Could not delete option", description: error.message, variant: "destructive" }); },
  });
  const cleanupMutation = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", "/api/dropdowns/cleanup-duplicates", { category: selectedCategory });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || "Cleanup failed.");
      return response.json() as Promise<{ deleted: number }>;
    },
    onSuccess: data => { invalidateAll(); toast({ title: "Duplicate cleanup complete", description: `${data.deleted} duplicate ${data.deleted === 1 ? "entry was" : "entries were"} removed. Built-in and in-use values remain protected.` }); },
    onError: (error: Error) => toast({ title: "Cleanup could not complete", description: error.message, variant: "destructive" }),
  });

  const migrate = async () => {
    setMigrating(true);
    try {
      const response = await apiRequest("POST", "/api/dropdowns/migrate-from-assets");
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || "Migration failed.");
      const result = await response.json();
      invalidateAll();
      toast({ title: "Migration complete", description: `${result.migrated} values migrated; ${result.skipped} skipped. Existing governed entries are retained.` });
    } catch (error) {
      toast({ title: "Migration failed", description: error instanceof Error ? error.message : "Could not migrate asset values.", variant: "destructive" });
    } finally { setMigrating(false); }
  };
  const openNew = () => {
    setEditing(null);
    form.reset({ category: selectedCategory, value: "", label: "", description: "", parentValue: "", displayOrder: options.length, isActive: true });
    setDialogOpen(true);
  };
  const openEdit = (option: ManagedDropdownOption) => {
    setEditing(option);
    form.reset({
      category: option.category, value: option.value, label: option.label, description: option.description ?? "",
      parentValue: option.parentValue ?? "", displayOrder: option.displayOrder ?? 0, isActive: !!option.isActive,
    });
    setDialogOpen(true);
  };
  const submit = (data: FormData) => {
    if (!editing && selectedCategory === "assetType" && !data.parentValue) {
      form.setError("parentValue", { message: "Select a parent asset category for the new type." });
      return;
    }
    if (editing) updateMutation.mutate(data);
    else createMutation.mutate(data);
  };
  const busy = createMutation.isPending || updateMutation.isPending;

  return (
    <main className="flex-1 overflow-auto">
      <div className="mx-auto max-w-7xl space-y-6 p-4 sm:p-8">
        <header className="flex flex-col gap-4 border-b pb-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">Governed reference data</p>
            <h1 className="text-3xl font-semibold tracking-tight text-foreground" data-testid="page-title">Dropdown Management</h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Maintain the controlled values used across asset, service, and compliance workflows.</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant="outline" onClick={migrate} disabled={migrating} data-testid="button-migrate">{migrating ? "Migrating…" : "Migrate from Assets"}</Button>
          </div>
        </header>

        <section className="grid gap-5 lg:grid-cols-[minmax(16rem,0.8fr)_minmax(0,2.2fr)]">
          <Card className="h-fit">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Reference groups</CardTitle>
              <p className="text-sm text-muted-foreground">Search and select one list to manage.</p>
              <div className="relative pt-2">
                <Search className="absolute start-3 top-[1.35rem] h-4 w-4 text-muted-foreground" />
                <Input value={groupSearch} onChange={event => setGroupSearch(event.target.value)} placeholder="Find a group…" className="ps-9" aria-label="Search reference groups" />
              </div>
            </CardHeader>
            <CardContent className="max-h-[28rem] space-y-1 overflow-y-auto pt-0">
              {filteredGroups.map((category, index) => (
                <div key={category.value}>
                  {(index === 0 || filteredGroups[index - 1].group !== category.group) && <p className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t(category.group)}</p>}
                  <button
                    type="button"
                    onClick={() => { setSelectedCategory(category.value); setSearch(""); }}
                    aria-current={selectedCategory === category.value ? "page" : undefined}
                    data-testid={`group-${category.value}`}
                    className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-start text-sm transition-colors ${selectedCategory === category.value ? "bg-primary/10 font-medium text-primary" : "text-foreground hover:bg-muted"}`}
                  >
                    <span>{t(category.label)}</span>
                    {selectedCategory === category.value && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                  </button>
                </div>
              ))}
              {filteredGroups.length === 0 && <p className="px-3 py-8 text-center text-sm text-muted-foreground">No groups match that search.</p>}
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader className="gap-4 border-b sm:flex-row sm:items-start sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-lg">{currentGroup ? t(currentGroup.label) : ""}</CardTitle>
                  <Badge variant="outline" className="font-mono text-[11px]">{selectedCategory}</Badge>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{options.length} configured {options.length === 1 ? "value" : "values"} · includes inactive entries</p>
                {selectedCategory === "assetType" && <p className="mt-2 text-xs text-muted-foreground">Types can be assigned to a parent asset category. Unlinked legacy values remain available.</p>}
              </div>
              <Button onClick={openNew} className="shrink-0" data-testid="button-add-option"><Plus className="me-2 h-4 w-4" />{t("Add to")} {currentGroup ? t(currentGroup.label) : ""}</Button>
            </CardHeader>
            <CardContent className="space-y-4 pt-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative w-full sm:max-w-sm">
                  <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search value, label, description…" className="ps-9" aria-label="Search dropdown options" />
                </div>
                {duplicateValues.size > 0 && (
                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>{duplicateValues.size} repeated value{duplicateValues.size === 1 ? "" : "s"}. Cleanup keeps built-ins first, then active/oldest records, and archives redundant copies without changing their referenced values.</span>
                    <Button variant="outline" size="sm" className="h-7" onClick={() => cleanupMutation.mutate()} disabled={cleanupMutation.isPending}>{cleanupMutation.isPending ? "Cleaning…" : "Clean duplicates"}</Button>
                  </div>
                )}
              </div>
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader className="bg-muted/50">
                    <TableRow><TableHead>Reference value</TableHead><TableHead>Label &amp; scope</TableHead>{selectedCategory === "assetType" && <TableHead>Parent category</TableHead>}<TableHead className="w-20 text-center">Order</TableHead><TableHead className="w-24">State</TableHead><TableHead className="w-24 text-end">Actions</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {isLoading ? Array.from({ length: 4 }, (_, index) => <TableRow key={index}><TableCell colSpan={selectedCategory === "assetType" ? 6 : 5}><div className="h-5 animate-pulse rounded bg-muted" /></TableCell></TableRow>) : isError ? (
                      <TableRow><TableCell colSpan={selectedCategory === "assetType" ? 6 : 5} className="py-12 text-center"><p className="mb-3 text-sm text-muted-foreground">This reference list could not be loaded.</p><Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button></TableCell></TableRow>
                    ) : filteredOptions.length === 0 ? (
                      <TableRow><TableCell colSpan={selectedCategory === "assetType" ? 6 : 5} className="py-12 text-center">
                        <p className="font-medium">{search ? "No matching reference values" : "No values in this group yet"}</p>
                        <p className="mt-1 text-sm text-muted-foreground">{search ? "Try another value, label, or scope note." : "Add the first value to this governed list."}</p>
                      </TableCell></TableRow>
                    ) : filteredOptions.map(option => {
                      const duplicate = duplicateValues.has(option.value.toLocaleLowerCase());
                      return <TableRow key={option.id} data-testid={`row-option-${option.value}`} className={duplicate ? "bg-amber-50/70 dark:bg-amber-950/20" : ""}>
                        <TableCell className="font-mono text-xs">{option.value}{duplicate && <AlertTriangle className="ms-2 inline h-3.5 w-3.5 text-amber-700" />}</TableCell>
                        <TableCell className="min-w-48">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium">{option.label}</span>
                            {option.isSystem && <Badge variant="secondary" className="gap-1 text-[10px]"><ShieldCheck className="h-3 w-3" />Built-in</Badge>}
                          </div>
                          {option.description && <p className="mt-1 max-w-lg text-xs leading-relaxed text-muted-foreground">{option.description}</p>}
                        </TableCell>
                        {selectedCategory === "assetType" && <TableCell className="text-sm text-muted-foreground">{option.parentValue ? categoryLabels.get(option.parentValue) ?? option.parentValue : <span className="italic">Unlinked legacy</span>}</TableCell>}
                        <TableCell className="text-center text-sm tabular-nums">{option.displayOrder ?? 0}</TableCell>
                        <TableCell><Badge variant={option.isActive ? "outline" : "secondary"} className={option.isActive ? "border-emerald-300 text-emerald-800 dark:text-emerald-300" : ""}>{option.isActive ? "Active" : "Inactive"}</Badge></TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            <Button variant="ghost" size="icon" onClick={() => openEdit(option)} aria-label={`Edit ${option.label}`} title="Edit option"><Edit2 className="h-4 w-4" /></Button>
                            <Button variant="ghost" size="icon" onClick={() => setDeleteTarget(option)} aria-label={`Delete ${option.label}`} title="Delete option" disabled={option.isSystem}><Trash2 className="h-4 w-4" /></Button>
                          </div>
                        </TableCell>
                      </TableRow>;
                    })}
                  </TableBody>
                </Table>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">{t(canToggleSystemOptions
                ? "Built-in identities cannot be renamed or deleted. Unused infrastructure options can be disabled; options referenced by records or history remain protected."
                : "Built-in and in-use values are protected from deletion and deactivation. Their label, description, and display order can still be maintained.")}</p>
            </CardContent>
          </Card>
        </section>
      </div>

      <Dialog open={dialogOpen} onOpenChange={open => { setDialogOpen(open); if (!open) setEditing(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" aria-describedby="option-dialog-description" data-testid="dialog-add-option">
          <DialogHeader>
            <DialogTitle>{editing ? t("Edit reference value") : `${t("Add to")} ${currentGroup ? t(currentGroup.label) : ""}`}</DialogTitle>
            <DialogDescription id="option-dialog-description">{t("Maintain the stable value and the label administrators see in this workspace.")}</DialogDescription>
          </DialogHeader>
          {editing?.isSystem && <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{t(canToggleBuiltinDropdownAvailability(editing.category)
            ? "The built-in value and category cannot be renamed or deleted. You can disable it only when no linked operational record or history uses it."
            : "Built-in protection is managed by the system. This entry cannot be deactivated, deleted, or moved to another value or parent.")}</div>}
          <Form {...form}>
            <form onSubmit={form.handleSubmit(submit)} className="space-y-4">
              <FormField control={form.control} name="value" render={({ field }) => <FormItem><FormLabel>{t("Value")}</FormLabel><FormControl><Input {...field} disabled={!!editing?.isSystem} placeholder={t("Stable code, e.g. laptop")} data-testid="input-value" /></FormControl><FormMessage /></FormItem>} />
              <FormField control={form.control} name="label" render={({ field }) => <FormItem><FormLabel>{t("Display label")}</FormLabel><FormControl><Input {...field} placeholder={t("Name shown in forms")} data-testid="input-label" /></FormControl><FormMessage /></FormItem>} />
              {selectedCategory === "assetType" && <FormField control={form.control} name="parentValue" render={({ field }) => <FormItem><FormLabel>{t("Parent asset category")}</FormLabel><FormControl><SearchableCombobox
                options={assetCategories.map(category => ({ value: category.value, label: category.label, description: category.description ?? undefined }))}
                 value={field.value ?? ""} onChange={field.onChange} placeholder={t("Unlinked legacy type")} searchPlaceholder={t("Search asset categories…")} ariaLabel={t("Parent asset category")}
                disabled={!!editing?.isSystem}
               /></FormControl><p className="text-xs text-muted-foreground">{t("New types require a parent category. Existing unlinked legacy types remain supported.")}</p><FormMessage /></FormItem>} />}
              <FormField control={form.control} name="description" render={({ field }) => <FormItem><FormLabel>{t("Description / scope note")} <span className="font-normal text-muted-foreground">({t("optional")})</span></FormLabel><FormControl><Textarea {...field} value={field.value ?? ""} rows={3} placeholder={t("Clarify when this value should be used.")} /></FormControl><FormMessage /></FormItem>} />
              <div className="grid grid-cols-[1fr_auto] items-center gap-4">
                <FormField control={form.control} name="displayOrder" render={({ field }) => <FormItem><FormLabel>{t("Display order")}</FormLabel><FormControl><Input type="number" min="0" step="1" value={field.value} onChange={event => field.onChange(Number(event.target.value))} /></FormControl><FormMessage /></FormItem>} />
                <FormField control={form.control} name="isActive" render={({ field }) => <FormItem className="flex items-center gap-3 pt-7"><FormControl><Switch checked={field.value} onCheckedChange={field.onChange} disabled={!!editing?.isSystem && !!editing.isActive && !canToggleBuiltinDropdownAvailability(editing.category)} /></FormControl><FormLabel className="!mt-0">{t("Active")}</FormLabel></FormItem>} />
              </div>
              <DialogFooter className="pt-2">
                <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>{t("Cancel")}</Button>
                <Button type="submit" disabled={busy}>{busy ? t("Saving…") : editing ? t("Save changes") : t("Add value")}</Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteTarget} onOpenChange={open => { if (!open) setDeleteTarget(null); }}>
        <DialogContent aria-describedby="delete-description" className="sm:max-w-md">
          <DialogHeader><DialogTitle>Delete this reference value?</DialogTitle><DialogDescription id="delete-description">This removes “{deleteTarget?.label}” from the {currentGroup?.label} list. Built-in or in-use values are protected by the server and cannot be deleted.</DialogDescription></DialogHeader>
          {deleteTarget?.isSystem && <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">This value is built-in and cannot be deleted.</p>}
          <DialogFooter><Button variant="outline" onClick={() => setDeleteTarget(null)}>Keep value</Button><Button variant="destructive" disabled={!deleteTarget || deleteTarget.isSystem || deleteMutation.isPending} onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget)}>{deleteMutation.isPending ? "Deleting…" : "Delete value"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
