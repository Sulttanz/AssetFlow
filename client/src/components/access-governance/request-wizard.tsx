import { Component, useEffect, useMemo, useState, type ErrorInfo, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ACCESS_ENTITLEMENT_TIER_LABELS, ACCESS_ENTITLEMENT_TIERS, type AccessEntitlementTier } from "@shared/access-governance-workflow";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/hooks/use-language";
import { toDateInputValue } from "@/lib/date-utils";
import { SearchablePicker, type PickerOption } from "@/components/access-governance/searchable-picker";
import { EmployeeMultiSelect } from "@/components/access-governance/employee-multi-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { CalendarDateField } from "@/components/ui/calendar-date-field";
import { Badge } from "@/components/ui/badge";

type Employee = {
  id: string;
  employeeId: string | null;
  firstName: string;
  lastName: string;
  email?: string | null;
  department?: string | null;
  status?: string | null;
};

export type AccessCatalogItem = {
  key: string;
  id: string;
  name: string;
  label: string;
  accessType: string;
  source: "application" | "server";
  criticalSystem: boolean;
};

type SodConflict = {
  employeeId: string;
  employeeName: string;
  existingSystemName: string;
  existingTier: string;
  requestedTier: string;
  ruleScope: "global" | "same_target";
  ruleDescription: string;
};

export class RequestWizardErrorBoundary extends Component<
  { children: ReactNode; onClose: () => void; t: (key: string) => string },
  { error: Error | null; componentStack: string }
> {
  state = { error: null as Error | null, componentStack: "" };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ error, componentStack: info.componentStack ?? "" });
  }

  render() {
    if (this.state.error) {
      return (
        <section role="alert" className="space-y-3 rounded-md border border-destructive/50 bg-destructive/5 p-4 text-sm">
          <h2 className="font-semibold text-destructive">{this.props.t("The access request form encountered an error.")}</h2>
          <p className="break-words">{this.state.error.message}</p>
          {this.state.componentStack && (
            <details>
              <summary className="cursor-pointer">{this.props.t("Component details")}</summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap text-xs">{this.state.componentStack}</pre>
            </details>
          )}
          <Button type="button" variant="outline" onClick={this.props.onClose}>{this.props.t("Close")}</Button>
        </section>
      );
    }
    return this.props.children;
  }
}

function isValidDateInput(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function AccessRequestWizard({
  open,
  onOpenChange,
  initialEmployeeId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialEmployeeId?: string;
}) {
  const { t, language } = useLanguage();
  const { toast } = useToast();
  const [employeeIds, setEmployeeIds] = useState<string[]>([]);
  const [catalogKey, setCatalogKey] = useState("");
  const [privilegeTier, setPrivilegeTier] = useState<AccessEntitlementTier>("standard_user");
  const [grantType, setGrantType] = useState<"permanent" | "time_bound">("permanent");
  const [startDate, setStartDate] = useState(toDateInputValue(new Date()));
  const [endDate, setEndDate] = useState("");
  const [businessJustification, setBusinessJustification] = useState("");
  const [ticketReference, setTicketReference] = useState("");
  const [sodOverrideReason, setSodOverrideReason] = useState("");

  const { data: employees = [], isLoading: employeesLoading } = useQuery<Employee[]>({
    queryKey: ["/api/employees"],
    enabled: open,
  });
  const { data: catalog = [], isLoading: catalogLoading } = useQuery<AccessCatalogItem[]>({
    queryKey: ["/api/access-governance/catalog"],
    enabled: open,
  });
  const { data: approvalPolicy } = useQuery<{
    requireAccessApproval: boolean;
    allowSelfApproval: boolean;
    allowSelfFulfillment: boolean;
  }>({
    queryKey: ["/api/access-governance/approval-policy"],
    enabled: open,
  });
  const activeEmployees = useMemo(() => (Array.isArray(employees) ? employees : []).filter(employee =>
    Boolean(employee && String(employee.status ?? "").trim().toLowerCase() === "active"),
  ), [employees]);
  const normalizedEmployeeIds = Array.from(new Set(
    (Array.isArray(employeeIds) ? employeeIds : [])
      .map(employeeId => String(employeeId ?? "").trim())
      .filter(Boolean),
  ));
  const safeCatalog = Array.isArray(catalog) ? catalog.filter(item =>
    item && typeof item.key === "string" && typeof item.id === "string" &&
    typeof item.label === "string" && (item.source === "application" || item.source === "server"),
  ) : [];
  const selectedCatalog = safeCatalog.find(item => item.key === catalogKey);
  const pickerOptions = useMemo<PickerOption[]>(() => safeCatalog.map(item => ({
    value: item.key,
    label: item.label,
    description: item.criticalSystem ? t("Critical system") : item.source === "server" ? t("Infrastructure server") : t("CMDB application"),
  })), [safeCatalog, t]);

  useEffect(() => {
    if (!open) return;
    setEmployeeIds(initialEmployeeId ? [initialEmployeeId] : []);
    setCatalogKey("");
    setPrivilegeTier("standard_user");
    setGrantType("permanent");
    setStartDate(toDateInputValue(new Date()));
    setEndDate("");
    setBusinessJustification("");
    setTicketReference("");
    setSodOverrideReason("");
  }, [initialEmployeeId, open]);

  const sodCheck = useQuery<{ conflicts: SodConflict[] }>({
    queryKey: ["/api/access-governance/sod-check", [...normalizedEmployeeIds].sort().join(","), privilegeTier, catalogKey],
    queryFn: async () => {
      const response = await apiRequest("POST", "/api/access-governance/sod-check", {
        employeeIds: normalizedEmployeeIds,
        privilegeTier,
        ...(selectedCatalog ? {
          catalogSource: selectedCatalog.source,
          catalogItemId: selectedCatalog.id,
        } : {}),
      });
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object" || !Array.isArray((payload as { conflicts?: unknown }).conflicts)) {
        throw new Error(t("The access conflict check returned an invalid response."));
      }
      const safeConflicts = (payload as { conflicts: unknown[] }).conflicts
        .filter((conflict): conflict is Record<string, unknown> => Boolean(conflict && typeof conflict === "object"))
        .map(conflict => ({
          employeeId: String(conflict.employeeId ?? ""),
          employeeName: String(conflict.employeeName ?? t("Unknown employee")),
          existingSystemName: String(conflict.existingSystemName ?? t("Unknown system")),
          existingTier: String(conflict.existingTier ?? ""),
          requestedTier: String(conflict.requestedTier ?? privilegeTier),
          ruleScope: conflict.ruleScope === "same_target" ? "same_target" as const : "global" as const,
          ruleDescription: String(conflict.ruleDescription ?? ""),
        }))
        .filter(conflict => conflict.employeeId.length > 0);
      return { conflicts: safeConflicts };
    },
    enabled: open && normalizedEmployeeIds.length > 0,
    retry: false,
  });
  const conflicts = sodCheck.data?.conflicts ?? [];

  const requestMutation = useMutation({
    mutationFn: async () => {
      if (!selectedCatalog) throw new Error(t("Select a CMDB application or infrastructure server."));
      const response = await apiRequest("POST", "/api/access-governance/requests", {
        employeeIds: normalizedEmployeeIds,
        catalogSource: selectedCatalog.source,
        catalogItemId: selectedCatalog.id,
        privilegeTier,
        grantType,
        startDate,
        endDate: grantType === "time_bound" ? endDate : null,
        businessJustification: businessJustification.trim(),
        ticketReference: ticketReference.trim() || null,
        sodOverrideReason: sodOverrideReason.trim() || null,
      });
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== "object" || !Array.isArray((payload as { records?: unknown }).records)) {
        throw new Error(t("The access request returned an invalid response."));
      }
      return payload as { records: unknown[]; approvalRequired?: boolean };
    },
    onSuccess: async (result: { records: unknown[]; approvalRequired?: boolean }) => {
      await queryClient.invalidateQueries({ queryKey: ["/api/access-governance"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/employees"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/access-governance/approval-policy"] });
      toast({
        title: t("Access request submitted"),
        description: result.approvalRequired === false
          ? t("Policy automatically approved the request. IT fulfillment evidence is still required before access becomes active.")
          : t("The request is waiting for approval before provisioning."),
      });
      onOpenChange(false);
      return result;
    },
    onError: (error: Error) => toast({
      title: t("Could not submit access request"),
      description: t(error.message),
      variant: "destructive",
    }),
  });

  const validDates = isValidDateInput(startDate) &&
    (grantType === "permanent" || (isValidDateInput(endDate) && endDate >= startDate));
  const needsOverride = conflicts.length > 0;
  const canSubmit = normalizedEmployeeIds.length > 0 &&
    !!selectedCatalog &&
    businessJustification.trim().length >= 5 &&
    validDates &&
    (!needsOverride || sodOverrideReason.trim().length >= 5) &&
    !sodCheck.isFetching &&
    !sodCheck.isError &&
    (normalizedEmployeeIds.length === 0 || Boolean(sodCheck.data)) &&
    !requestMutation.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto" dir={language === "ar" ? "rtl" : "ltr"}>
        <RequestWizardErrorBoundary
          key={open ? "request-open" : "request-closed"}
          t={t}
          onClose={() => onOpenChange(false)}
        >
        <DialogHeader>
          <DialogTitle>{t("Request employee access")}</DialogTitle>
          <DialogDescription>{t("Submit access requests. IT fulfillment evidence is required before a grant becomes active.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <section className="space-y-2">
            <Label>{t("Employee or employees")}</Label>
            {employeesLoading ? <p className="text-sm text-muted-foreground">{t("Loading employees…")}</p> :
              activeEmployees.length ? (
                <EmployeeMultiSelect
                  key={open ? "request-open" : "request-closed"}
                  employees={activeEmployees}
                  selectedIds={normalizedEmployeeIds}
                  onChange={setEmployeeIds}
                  direction={language === "ar" ? "rtl" : "ltr"}
                  t={t}
                />
              ) : <p className="text-sm text-muted-foreground">{t("No active employees are available.")}</p>}
            <p className="text-xs text-muted-foreground">{t("Select up to 25 active employees.")}</p>
          </section>

          <section className="space-y-2">
            <Label htmlFor="access-governance-target">{t("CMDB or infrastructure target")}</Label>
            <SearchablePicker
              id="access-governance-target"
              ariaLabel={t("Select a CMDB application or infrastructure server")}
              value={catalogKey}
              onChange={setCatalogKey}
              options={pickerOptions}
              placeholder={catalogLoading ? t("Loading approved targets…") : t("Select an application or server")}
              searchPlaceholder={t("Search CMDB applications and servers…")}
              disabled={catalogLoading || safeCatalog.length === 0}
            />
            {selectedCatalog?.criticalSystem && <Badge variant="destructive">{t("Critical system")}</Badge>}
            {!catalogLoading && safeCatalog.length === 0 &&
              <p className="text-sm text-muted-foreground">{t("No active CMDB applications or infrastructure servers are available.")}</p>}
          </section>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>{t("Entitlement tier")}</Label>
              <Select value={privilegeTier} onValueChange={value => setPrivilegeTier(value as AccessEntitlementTier)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ACCESS_ENTITLEMENT_TIERS.map(tier => (
                    <SelectItem key={tier} value={tier}>{t(ACCESS_ENTITLEMENT_TIER_LABELS[tier])}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>{t("Grant type")}</Label>
              <Select value={grantType} onValueChange={value => setGrantType(value as "permanent" | "time_bound")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="permanent">{t("Permanent")}</SelectItem>
                  <SelectItem value="time_bound">{t("Time-Bound")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="access-request-start">{t("Start date")}</Label>
              <CalendarDateField id="access-request-start" value={startDate} onChange={event => setStartDate(event.target.value)} required />
            </div>
            {grantType === "time_bound" && (
              <div className="space-y-2">
                <Label htmlFor="access-request-end">{t("End date")}</Label>
                <CalendarDateField id="access-request-end" value={endDate} onChange={event => setEndDate(event.target.value)} required />
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="access-request-justification">{t("Business justification")}</Label>
            <Textarea
              id="access-request-justification"
              value={businessJustification}
              onChange={event => setBusinessJustification(event.target.value)}
              maxLength={4000}
              rows={3}
              placeholder={t("Explain the business need for this access.")}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="access-request-ticket">{t("Ticket or change reference")}</Label>
            <Input id="access-request-ticket" value={ticketReference} onChange={event => setTicketReference(event.target.value)} maxLength={200} />
          </div>

          {sodCheck.isError && (
            <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              {t("Unable to check access conflicts. Try again before submitting.")}
            </p>
          )}
          {conflicts.length > 0 && (
            <section className="space-y-3 rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
              <div className="font-semibold">{t("Segregation-of-duties conflict")}</div>
              <ul className="list-inside list-disc space-y-1">
                {conflicts.map((conflict, index) => (
                  <li key={`${conflict.employeeId}-${conflict.existingSystemName}-${index}`}>
                    {conflict.employeeName}: {t(ACCESS_ENTITLEMENT_TIER_LABELS[conflict.existingTier as AccessEntitlementTier] ?? conflict.existingTier)}
                    {" · "}{conflict.existingSystemName} — {conflict.ruleScope === "same_target" ? t("Same CMDB Target") : t("Any Target / Global")} — {conflict.ruleDescription}
                  </li>
                ))}
              </ul>
              <div className="space-y-2">
                <Label htmlFor="access-sod-override">{t("Override justification required")}</Label>
                <Textarea
                  id="access-sod-override"
                  value={sodOverrideReason}
                  onChange={event => setSodOverrideReason(event.target.value)}
                  maxLength={2000}
                  rows={2}
                  placeholder={t("Document why the conflict should be accepted.")}
                  required
                />
              </div>
            </section>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("Cancel")}</Button>
          <Button type="button" onClick={() => requestMutation.mutate()} disabled={!canSubmit}>
            {requestMutation.isPending
              ? t("Submitting…")
              : approvalPolicy?.requireAccessApproval === false ? t("Submit request") : t("Submit for approval")}
          </Button>
        </DialogFooter>
        </RequestWizardErrorBoundary>
      </DialogContent>
    </Dialog>
  );
}
