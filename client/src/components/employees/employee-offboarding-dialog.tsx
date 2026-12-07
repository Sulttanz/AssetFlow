import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { formatDateDisplay } from "@/lib/date-utils";
import { useToast } from "@/hooks/use-toast";
import { useLanguage } from "@/hooks/use-language";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { CalendarDateField } from "@/components/ui/calendar-date-field";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle, CheckCircle2, ExternalLink, RefreshCw } from "lucide-react";
import type { EmployeeWithDetails } from "@shared/schema";

type AssetCondition = "New" | "Excellent" | "Fair" | "Needs Repair";
type OffboardingReview = {
  employeeId: string;
  status: string;
  canComplete: boolean;
  offboardingCase: { id: string } | null;
  conditions: Array<{ value: AssetCondition; label: string }>;
  checklist: Array<{
    itemKey: string;
    status: "pending" | "verified";
    note: string | null;
    resourceCount: number | null;
  }>;
  hardwareAssets: Array<{ assignmentId: string; assetId: string; assetName: string; assetTag: string; assignedDate: string; includedAccessories: string[] }>;
  softwareSeats: Array<{ allocationId: string; assetId: string; assetName: string; assetTag: string }>;
  accessRights: Array<{ id: string; applicationName: string; privilegeLevel: string; accountUsername: string | null }>;
  linkedAccounts: Array<{ id: string; username: string; email: string; isActive: boolean | null }>;
  blockers: { hardwareAssets: number; softwareSeats: number; accessRights: number; activeAccounts: number };
  canOffboard: boolean;
};

function todayInputDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export default function EmployeeOffboardingDialog({
  employee,
  open,
  onOpenChange,
  onManageAccess,
  canForceArchive,
  onForceArchive,
  onComplete,
}: {
  employee: EmployeeWithDetails | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onManageAccess: () => void;
  canForceArchive: boolean;
  onForceArchive: () => void;
  onComplete: () => void;
}) {
  const { toast } = useToast();
  const { t } = useLanguage();
  const { user } = useAuth();
  const canRevokeAccess = !!user?.permissions?.includes("access_request_revoke") || !!user?.permissions?.includes("system_admin");
  const canReturnHardware = !!user?.permissions?.some(permission => ["assignment_return", "offboarding_approve", "system_admin"].includes(permission));
  const [offboardedDate, setOffboardedDate] = useState(todayInputDate());
  const [offboardedReason, setOffboardedReason] = useState("");
  const [checklistNotes, setChecklistNotes] = useState<Record<string, string>>({});
  const [accessRevocationReasons, setAccessRevocationReasons] = useState<Record<string, string>>({});
  const [returnConditions, setReturnConditions] = useState<Record<string, AssetCondition>>({});
  const [returnAccessories, setReturnAccessories] = useState<Record<string, string[]>>({});
  const reviewUrl = employee ? `/api/employees/${employee.id}/offboarding-review` : "";
  const { data: review, isLoading, isFetching, refetch } = useQuery<OffboardingReview>({
    queryKey: [reviewUrl],
    enabled: open && !!employee,
  });

  const refreshReview = async () => {
    if (employee) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/employees"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/dashboard/executive"] }),
        refetch(),
      ]);
    }
  };

  const startOffboarding = useMutation({
    mutationFn: (employeeId: string) => apiRequest("POST", `/api/employees/${employeeId}/offboarding/start`),
    onSuccess: async response => {
      const data = await response.json() as OffboardingReview;
      queryClient.setQueryData([reviewUrl], data);
      await queryClient.invalidateQueries({ queryKey: ["/api/employees"] });
    },
    onError: (error: Error) => toast({ title: t("Could not start offboarding"), description: error.message, variant: "destructive" }),
  });

  useEffect(() => {
    if (open && employee) {
      setOffboardedDate(todayInputDate());
      setOffboardedReason("");
      setChecklistNotes({});
      setAccessRevocationReasons({});
      setReturnConditions({});
      setReturnAccessories({});
      startOffboarding.mutate(employee.id);
    }
  // The endpoint is idempotent: reopening the dialog resumes the same pending case.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employee?.id]);

  const returnAsset = useMutation({
    mutationFn: ({ assetId, condition, accessories }: { assetId: string; condition: AssetCondition; accessories: string[] }) =>
      apiRequest("POST", "/api/asset-handovers", {
        type: "Return / Offboarding",
        employeeId: employee!.id,
        assetId,
        handoverDate: todayInputDate(),
        condition,
        includedAccessories: accessories,
        offboardingCaseId: review?.offboardingCase?.id,
        notes: t("Recorded from the employee offboarding clearance checklist."),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/asset-handovers"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/assignments"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/assets"] });
      await refreshReview();
    },
    onError: (error: Error) => toast({ title: t("Could not return asset"), description: error.message, variant: "destructive" }),
  });

  const releaseSeat = useMutation({
    mutationFn: ({ assetId, allocationId }: { assetId: string; allocationId: string }) =>
      apiRequest("POST", `/api/assets/${assetId}/license-allocations/${allocationId}/release`),
    onSuccess: refreshReview,
    onError: (error: Error) => toast({ title: t("Could not release software seat"), description: error.message, variant: "destructive" }),
  });

  const revokeAccess = useMutation({
    mutationFn: ({ rightId, reason }: { rightId: string; reason: string }) =>
      apiRequest("POST", `/api/employees/${employee!.id}/access-rights/${rightId}/revoke`, { reason }),
    onSuccess: refreshReview,
    onError: (error: Error) => toast({ title: t("Could not revoke access"), description: error.message, variant: "destructive" }),
  });

  const updateChecklistItem = useMutation({
    mutationFn: ({ itemKey, note }: { itemKey: string; note: string }) =>
      apiRequest("PUT", `/api/employees/${employee!.id}/offboarding/checklist/${itemKey}`, { status: "verified", note }),
    onSuccess: refreshReview,
    onError: (error: Error) => toast({ title: t("Could not save checklist item"), description: error.message, variant: "destructive" }),
  });

  const completeOffboarding = useMutation({
    mutationFn: () => apiRequest("POST", `/api/employees/${employee!.id}/offboarding/complete`, {
      offboardedDate,
      reason: offboardedReason,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/employees"] });
      queryClient.invalidateQueries({ queryKey: ["/api/managers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/dashboard/executive"] });
      toast({ title: t("Offboarding completed"), description: t("The employee was archived with the full clearance history.") });
      onComplete();
    },
    onError: (error: Error) => {
      queryClient.invalidateQueries({ queryKey: [reviewUrl] });
      toast({ title: t("Offboarding was not completed"), description: error.message, variant: "destructive" });
    },
  });

  const busy = returnAsset.isPending || releaseSeat.isPending || revokeAccess.isPending || updateChecklistItem.isPending;
  const checklistLabels: Record<string, string> = {
    physical_asset_return: t("Physical asset return"),
    credential_vpn_revocation: t("Access and account revocation"),
    license_reallocation: t("Software license return"),
    directory_account_disabled: t("Directory and application accounts disabled"),
    email_data_backup_verified: t("Email and work data backup verified"),
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="max-h-[90dvh] w-[calc(100vw-2rem)] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("Offboarding checklist")}: {employee ? `${employee.firstName} ${employee.lastName}` : t("Employee")}</DialogTitle>
        </DialogHeader>
        {employee && (
          <div className="space-y-5">
            <p className="text-sm text-muted-foreground">
              {t("Resolve employee assets, access, accounts and licenses, then record the standard account and data checks.")}
            </p>
            {startOffboarding.isError && (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {t("Could not start or resume the checklist.")} {startOffboarding.error.message}
              </div>
            )}
            {isLoading || startOffboarding.isPending ? (
              <div className="py-8 text-center text-sm text-muted-foreground">{t("Starting or resuming checklist…")}</div>
            ) : review ? (
              <>
                <div className={`flex items-start gap-3 rounded-lg border p-3 ${review.canComplete ? "border-green-200 bg-green-50 text-green-900" : "border-amber-300 bg-amber-50 text-amber-950"}`}>
                  {review.canComplete ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{review.canComplete ? t("All clearance items are complete") : t("Clear the outstanding items before normal archive")}</p>
                    <p className="mt-1 text-sm">
                      {t("Hardware")}: {review.blockers.hardwareAssets} · {t("Software seats")}: {review.blockers.softwareSeats} · {t("Application access")}: {review.blockers.accessRights} · {t("Active accounts")}: {review.blockers.activeAccounts}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" onClick={refreshReview} disabled={isFetching} aria-label={t("Refresh offboarding review")}>
                    <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
                  </Button>
                </div>

                {review.hardwareAssets.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="text-sm font-semibold">{t("Assigned hardware")}</h3>
                    <div className="divide-y rounded-md border">
                      {review.hardwareAssets.map(item => {
                        const selectedAccessories = returnAccessories[item.assignmentId] ?? item.includedAccessories;
                        const condition = returnConditions[item.assignmentId] ?? "";
                        return (
                          <div key={item.assignmentId} className="space-y-3 p-3">
                            <div>
                              <p className="font-medium">{item.assetName} <span className="text-muted-foreground">· {item.assetTag}</span></p>
                              <p className="text-xs text-muted-foreground">{t("Assigned")} {formatDateDisplay(item.assignedDate)}</p>
                            </div>
                            <div className="space-y-2">
                              <p className="text-xs font-medium text-muted-foreground">{t("Included accessories")}</p>
                              {item.includedAccessories.length > 0 ? (
                                <div className="flex flex-wrap gap-x-4 gap-y-2">
                                  {item.includedAccessories.map(accessory => (
                                    <label key={accessory} className="flex items-center gap-2 text-sm">
                                      <Checkbox
                                        checked={selectedAccessories.includes(accessory)}
                                        onCheckedChange={checked => setReturnAccessories(current => ({
                                          ...current,
                                          [item.assignmentId]: checked
                                            ? Array.from(new Set([...selectedAccessories, accessory]))
                                            : selectedAccessories.filter(value => value !== accessory),
                                        }))}
                                        aria-label={`${t("Accessory returned")} ${accessory}`}
                                        disabled={busy}
                                      />
                                      {accessory}
                                    </label>
                                  ))}
                                </div>
                              ) : (
                                <p className="text-sm text-muted-foreground">{t("No accessories were recorded on the latest custody receipt.")}</p>
                              )}
                            </div>
                            <div className="flex flex-wrap items-end gap-3">
                              <div className="min-w-[190px] flex-1 space-y-1.5">
                                <Label htmlFor={`offboarding-return-condition-${item.assignmentId}`}>{t("Condition on return")}</Label>
                                <Select value={condition} onValueChange={value => setReturnConditions(current => ({
                                  ...current,
                                  [item.assignmentId]: value as AssetCondition,
                                }))}>
                                  <SelectTrigger id={`offboarding-return-condition-${item.assignmentId}`} aria-label={`${t("Condition on return")} ${item.assetName}`}>
                                    <SelectValue placeholder={t("Select return condition")} />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {review.conditions.map(option => (
                                      <SelectItem key={option.value} value={option.value}>{t(option.label)}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => returnAsset.mutate({
                                  assetId: item.assetId,
                                  condition: condition as AssetCondition,
                                  accessories: selectedAccessories,
                                })}
                                disabled={busy || !canReturnHardware || !condition || !review.offboardingCase?.id}
                              >
                                {returnAsset.isPending ? t("Recording return…") : t("Mark returned")}
                              </Button>
                            </div>
                            {!canReturnHardware && <p className="text-xs text-muted-foreground">{t("A user with asset-return or offboarding-approval permission must record this return.")}</p>}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {review.softwareSeats.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="text-sm font-semibold">{t("Active software seats")}</h3>
                    <div className="divide-y rounded-md border">
                      {review.softwareSeats.map(item => (
                        <div key={item.allocationId} className="flex flex-wrap items-center justify-between gap-3 p-3">
                          <p className="font-medium">{item.assetName} <span className="text-muted-foreground">· {item.assetTag}</span></p>
                          <Button size="sm" variant="outline" onClick={() => releaseSeat.mutate({ assetId: item.assetId, allocationId: item.allocationId })} disabled={busy}>
                            {t("Release seat")}
                          </Button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {review.accessRights.length > 0 && (
                  <section className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold">{t("Access grants requiring revocation")}</h3>
                      <Button size="sm" variant="outline" onClick={onManageAccess}>{t("Manage Access Entitlements")}</Button>
                    </div>
                    <div className="divide-y rounded-md border">
                      {review.accessRights.map(right => (
                        <div key={right.id} className="space-y-2 p-3 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium">{right.applicationName}</span>
                            <span className="text-muted-foreground">{right.privilegeLevel}{right.accountUsername ? ` · ${right.accountUsername}` : ""}</span>
                          </div>
                          {canRevokeAccess ? (
                            <div className="flex flex-wrap gap-2">
                              <Textarea
                                value={accessRevocationReasons[right.id] ?? ""}
                                onChange={event => setAccessRevocationReasons(current => ({ ...current, [right.id]: event.target.value }))}
                                rows={2}
                                maxLength={2000}
                                placeholder={t("Reason for revoking this grant")}
                                aria-label={`${t("Reason for revoking")} ${right.applicationName}`}
                              />
                              <Button
                                size="sm"
                                variant="destructive"
                                onClick={() => revokeAccess.mutate({ rightId: right.id, reason: accessRevocationReasons[right.id] ?? "" })}
                                disabled={busy || (accessRevocationReasons[right.id] ?? "").trim().length < 3}
                              >{t("Revoke access")}</Button>
                            </div>
                          ) : <p className="text-sm text-muted-foreground">{t("A user with access-revocation permission must revoke this grant.")}</p>}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {review.linkedAccounts.length > 0 && (
                  <section className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold">{t("Linked application accounts")}</h3>
                      <Button asChild size="sm" variant="outline">
                        <a href="/users">{t("Manage Accounts")} <ExternalLink className="ms-2 h-3.5 w-3.5" /></a>
                      </Button>
                    </div>
                    <div className="divide-y rounded-md border">
                      {review.linkedAccounts.map(account => (
                        <div key={account.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                          <span>{account.username} <span className="text-muted-foreground">· {account.email}</span></span>
                          <Badge variant={account.isActive ? "destructive" : "secondary"}>{account.isActive ? t("Active account — disable first") : t("Disabled")}</Badge>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                <section className="space-y-3 border-t pt-4">
                  <div>
                    <h3 className="font-semibold">{t("Clearance checklist")}</h3>
                    <p className="text-sm text-muted-foreground">{t("Resource checks clear automatically when no linked items remain. Account disable and data backup require a verification note.")}</p>
                  </div>
                  {review.checklist.map(item => {
                    const isManual = item.resourceCount === null;
                    const note = checklistNotes[item.itemKey] ?? item.note ?? "";
                    return (
                      <div key={item.itemKey} className="space-y-2 rounded-lg border p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-medium">{checklistLabels[item.itemKey] ?? item.itemKey}</p>
                          <Badge variant={item.status === "verified" ? "secondary" : "outline"}>
                            {item.status === "verified" ? t("Verified") : isManual ? t("Needs verification") : `${item.resourceCount} ${t("outstanding")}`}
                          </Badge>
                        </div>
                        {isManual && item.status !== "verified" && (
                          <div className="flex flex-wrap gap-2">
                            <Textarea
                              value={note}
                              onChange={event => setChecklistNotes(current => ({ ...current, [item.itemKey]: event.target.value }))}
                              rows={2}
                              maxLength={2000}
                              placeholder={t("Enter what was checked and when.")}
                              aria-label={`${t("Verification note")} ${checklistLabels[item.itemKey]}`}
                            />
                            <Button
                              size="sm"
                              onClick={() => updateChecklistItem.mutate({ itemKey: item.itemKey, note })}
                              disabled={busy || note.trim().length < 3}
                            >{t("Verify and save")}</Button>
                          </div>
                        )}
                        {isManual && item.status === "verified" && item.note && (
                          <p className="text-sm text-muted-foreground">{item.note}</p>
                        )}
                      </div>
                    );
                  })}
                </section>

                <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="offboarded-date">{t("Offboarding date")}</Label>
                    <CalendarDateField id="offboarded-date" value={offboardedDate} onChange={event => setOffboardedDate(event.target.value)} required />
                  </div>
                  <div className="space-y-2 sm:col-span-2">
                    <Label htmlFor="offboarded-reason">{t("Offboarding reason")}</Label>
                    <Textarea id="offboarded-reason" value={offboardedReason} onChange={event => setOffboardedReason(event.target.value)} maxLength={2000} rows={3} placeholder={t("Record the reason for offboarding")} required />
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {t("Could not load the checklist. Refresh the review before continuing.")}
              </div>
            )}

            <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:flex-wrap">
              {canForceArchive && <Button type="button" variant="destructive" className="sm:mr-auto" onClick={onForceArchive}>
                {t("Force Archive Without Checklist")}
              </Button>}
              <Button variant="outline" onClick={() => onOpenChange(false)}>{t("Close")}</Button>
              <Button
                variant="default"
                onClick={() => completeOffboarding.mutate()}
                disabled={!review?.canComplete || !offboardedDate || offboardedReason.trim().length < 3 || completeOffboarding.isPending || startOffboarding.isPending}
              >
                {completeOffboarding.isPending ? t("Archiving…") : t("Complete checklist and archive")}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
