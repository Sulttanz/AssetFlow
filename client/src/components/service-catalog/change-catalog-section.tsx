import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, Plus, ShieldAlert } from "lucide-react";
import type { ChangeCatalogItem } from "@shared/schema";
import { CHANGE_TYPE_LABELS } from "@shared/change-catalog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { checkedResponse } from "./types";

type ChangeCatalogResult = { items: ChangeCatalogItem[]; canManage: boolean };
type Draft = {
  title: string;
  category: string;
  changeType: ChangeCatalogItem["changeType"];
  priority: ChangeCatalogItem["priority"];
  risk: ChangeCatalogItem["risk"];
  allowClassificationOverride: boolean;
  impactSummary: string;
  description: string;
  defaultImplementationPlan: string;
  defaultRollbackPlan: string;
  defaultTestPlan: string;
  isActive: boolean;
};

const emptyDraft = (): Draft => ({
  title: "", category: "Infrastructure", changeType: "normal", priority: "medium", risk: "medium",
  allowClassificationOverride: false,
  impactSummary: "", description: "", defaultImplementationPlan: "",
  defaultRollbackPlan: "", defaultTestPlan: "", isActive: true,
});

export function ChangeCatalogSection({ canManage, standalone = false }: { canManage: boolean; standalone?: boolean }) {
  const { toast } = useToast();
  const [editing, setEditing] = useState<ChangeCatalogItem | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const itemsQuery = useQuery<ChangeCatalogResult>({
    queryKey: ["/api/change-catalog/items", canManage],
    queryFn: async () => checkedResponse<ChangeCatalogResult>(await apiRequest(
      "GET",
      `/api/change-catalog/items${canManage ? "?includeInactive=true" : ""}`,
    )),
  });
  const saveItem = useMutation({
    mutationFn: async () => {
      const payload = {
        ...draft,
        defaultImplementationPlan: draft.defaultImplementationPlan || null,
        defaultRollbackPlan: draft.defaultRollbackPlan || null,
        defaultTestPlan: draft.defaultTestPlan || null,
      };
      return checkedResponse<ChangeCatalogItem>(await apiRequest(
        editing ? "PUT" : "POST",
        editing ? `/api/change-catalog/items/${editing.id}` : "/api/change-catalog/items",
        payload,
      ));
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/change-catalog/items"] });
      toast({ title: editing ? "Change catalog item updated" : "Change catalog item created" });
      setDialogOpen(false);
      setEditing(null);
    },
    onError: (error: Error) => toast({
      title: "Could not save change catalog item",
      description: error.message,
      variant: "destructive",
    }),
  });

  useEffect(() => {
    if (!dialogOpen) return;
    setDraft(editing ? {
      title: editing.title,
      category: editing.category,
      changeType: editing.changeType,
      priority: editing.priority,
      risk: editing.risk,
      allowClassificationOverride: editing.allowClassificationOverride,
      impactSummary: editing.impactSummary,
      description: editing.description,
      defaultImplementationPlan: editing.defaultImplementationPlan ?? "",
      defaultRollbackPlan: editing.defaultRollbackPlan ?? "",
      defaultTestPlan: editing.defaultTestPlan ?? "",
      isActive: editing.isActive,
    } : emptyDraft());
  }, [dialogOpen, editing]);

  const items = itemsQuery.data?.items ?? [];
  const field = (key: keyof Draft, value: string | boolean) =>
    setDraft(current => ({ ...current, [key]: value }));
  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };
  const openEdit = (item: ChangeCatalogItem) => {
    setEditing(item);
    setDialogOpen(true);
  };

  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
      <div>
        {standalone
          ? <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Changes Catalog</h1>
          : <h2 className="text-lg font-semibold">Changes Catalog</h2>}
        <p className="mt-1 text-sm text-muted-foreground">Choose a change template to start a request with reviewed defaults.</p>
      </div>
      {canManage && <Button onClick={openCreate}><Plus className="mr-2 h-4 w-4" />Add change item</Button>}
    </div>

    {itemsQuery.isLoading
      ? <div className="grid gap-3 md:grid-cols-2">{[1, 2, 3, 4].map(index => <div key={index} className="h-44 animate-pulse rounded-xl border bg-card" />)}</div>
      : itemsQuery.isError
        ? <Card><CardContent className="p-8 text-center"><p className="font-semibold">Change catalog unavailable</p><p className="mt-1 text-sm text-muted-foreground">The catalog could not be loaded.</p><Button className="mt-4" variant="outline" onClick={() => void itemsQuery.refetch()}>Retry</Button></CardContent></Card>
        : items.length === 0
          ? <div className="rounded-xl border border-dashed bg-card px-5 py-14 text-center"><h3 className="font-semibold">No change items are available</h3><p className="mt-1 text-sm text-muted-foreground">Ask an IT Service Management administrator to review the catalog.</p></div>
          : <div className="grid gap-3 md:grid-cols-2">{items.map(item => <Card key={item.id} data-testid={`change-catalog-item-${item.code}`} className={!item.isActive ? "border-dashed opacity-70" : ""}>
            <CardContent className="flex h-full flex-col gap-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0"><p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{item.category}</p><h3 className="mt-1 text-base font-semibold">{item.title}</h3></div>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="outline">{CHANGE_TYPE_LABELS[item.changeType as keyof typeof CHANGE_TYPE_LABELS] ?? item.changeType}</Badge>
                  <Badge variant="outline">{item.priority} priority</Badge>
                  <Badge variant={item.risk === "high" || item.risk === "critical" ? "destructive" : "secondary"}>{item.risk} risk</Badge>
                  <Badge variant={item.allowClassificationOverride ? "secondary" : "outline"}>{item.allowClassificationOverride ? "Requester editable" : "Classification locked"}</Badge>
                  {!item.isActive && <Badge variant="outline">Inactive</Badge>}
                </div>
              </div>
              <p className="text-sm leading-5 text-muted-foreground">{item.description}</p>
              <div className="flex gap-2 rounded-lg bg-muted/40 p-3 text-sm">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <p><span className="font-medium text-foreground">Impact:</span> {item.impactSummary}</p>
              </div>
              <div className="mt-auto flex flex-wrap justify-end gap-2 pt-1">
                {canManage && <Button variant="outline" onClick={() => openEdit(item)}>Edit item</Button>}
                {item.isActive && <Button asChild>
                  <Link href={`/changes/new?catalogItem=${encodeURIComponent(item.id)}`}>Request this change<ArrowRight className="ml-2 h-4 w-4" /></Link>
                </Button>}
              </div>
            </CardContent>
          </Card>)}</div>}

    <Dialog open={dialogOpen} onOpenChange={open => { setDialogOpen(open); if (!open) setEditing(null); }}>
      <DialogContent className="max-h-[92dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit change catalog item" : "Add change catalog item"}</DialogTitle>
          <DialogDescription>These defaults help requesters prepare a change. Existing requests keep their submitted details.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1.5 text-sm font-medium">Title<Input required maxLength={200} value={draft.title} onChange={event => field("title", event.target.value)} /></label>
          <label className="grid gap-1.5 text-sm font-medium">Category<Input required maxLength={100} value={draft.category} onChange={event => field("category", event.target.value)} /></label>
          <label className="grid gap-1.5 text-sm font-medium">Change type<select className="h-10 rounded-md border bg-background px-3" value={draft.changeType} onChange={event => field("changeType", event.target.value as Draft["changeType"])}><option value="standard">Standard</option><option value="normal">Normal</option><option value="emergency">Emergency</option></select></label>
          <label className="grid gap-1.5 text-sm font-medium">Priority<select className="h-10 rounded-md border bg-background px-3" value={draft.priority} onChange={event => field("priority", event.target.value as Draft["priority"])}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></label>
          <label className="grid gap-1.5 text-sm font-medium">Risk<select className="h-10 rounded-md border bg-background px-3" value={draft.risk} onChange={event => field("risk", event.target.value as Draft["risk"])}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="critical">Critical</option></select></label>
          <label className="flex items-start gap-2 text-sm font-medium sm:col-span-2">
            <input type="checkbox" checked={draft.allowClassificationOverride} onChange={event => field("allowClassificationOverride", event.target.checked)} />
            <span>Allow requester to edit Change type, Priority, and Risk</span>
          </label>
          <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">Risk / impact summary<Input required maxLength={1000} value={draft.impactSummary} onChange={event => field("impactSummary", event.target.value)} /></label>
          <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">Description<Textarea required rows={3} maxLength={4000} value={draft.description} onChange={event => field("description", event.target.value)} /></label>
          <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">Default implementation plan<Textarea rows={3} maxLength={10000} value={draft.defaultImplementationPlan} onChange={event => field("defaultImplementationPlan", event.target.value)} /></label>
          <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">Default rollback plan<Textarea rows={3} maxLength={10000} value={draft.defaultRollbackPlan} onChange={event => field("defaultRollbackPlan", event.target.value)} /></label>
          <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">Default test plan<Textarea rows={3} maxLength={10000} value={draft.defaultTestPlan} onChange={event => field("defaultTestPlan", event.target.value)} /></label>
          {editing && <label className="flex items-center gap-2 text-sm font-medium sm:col-span-2"><input type="checkbox" checked={draft.isActive} onChange={event => field("isActive", event.target.checked)} />Available for new requests</label>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
          <Button type="button" onClick={() => saveItem.mutate()} disabled={saveItem.isPending || !draft.title.trim() || !draft.category.trim() || !draft.impactSummary.trim() || !draft.description.trim()}>
            {saveItem.isPending ? "Saving…" : editing ? "Save changes" : "Create change item"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}
