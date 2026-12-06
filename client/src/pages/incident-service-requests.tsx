import { SearchableSelect } from "@/components/ui/searchable-select";
import { incidentLifecycleGroup, isServiceRequestOpen, serviceRequestStage } from "@shared/itsm-lifecycle";
import { formatDateDisplay as appFormatDate, formatDateTime as appFormatDateTime } from "@/lib/date-utils";
import { useState, type KeyboardEvent, type MouseEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type Asset, type Incident, type ServiceRequest } from "@shared/schema";
import Header from "@/components/layout/header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { apiRequest, getQueryFn } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { canAccessItsmWorkbench } from "@/lib/itsm-access";
import { TicketKnowledgeLinks } from "@/components/knowledge-base/ticket-knowledge-links";
import { canManageKnowledge } from "@shared/kb-governance";
import { AlertTriangle, CheckCircle2, Ticket, UserX } from "lucide-react";
import { checkedResponse } from "@/components/service-catalog/types";
import { Link } from "wouter";
import { serviceApprovalRoles } from "@shared/service-catalog";
import { useLanguage } from "@/hooks/use-language";
import type { CatalogField } from "@shared/service-catalog";

type CatalogApprovalDetail = {
  id: string;
  ticketId: string;
  approverRole: string;
  status: string;
  comments: string;
  decidedAt: string | null;
  approverName: string | null;
  customFieldValues: Record<string, unknown> | null;
  catalogSchemaSnapshot: CatalogField[] | null;
} | null;

type QueueScope = "mine" | "assigned" | "all";
type LifecycleFilter = "all" | "active" | "pending" | "closed";

function isNestedInteractiveTarget(event: MouseEvent<HTMLTableRowElement>): boolean {
  if (event.target === event.currentTarget || !(event.target instanceof Element)) return false;
  const control = event.target.closest(
    "a, button, input, select, textarea, [role='button'], [role='link'], [role='menuitem'], [tabindex]:not([tabindex='-1'])",
  );
  return Boolean(control && control !== event.currentTarget);
}

function openRowFromKeyboard(event: KeyboardEvent<HTMLTableRowElement>, openRow: () => void) {
  if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  openRow();
}

function initialQueueScope(): QueueScope {
  return new URLSearchParams(window.location.search).get("queue") === "all" ? "all" : "mine";
}

const lifecycleOptions: { value: LifecycleFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "active", label: "Open / In Progress" },
  { value: "pending", label: "Pending Approval" },
  { value: "closed", label: "Completed / Closed" },
];

function QueuePills<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: { value: T; label: string; count?: number }[];
  onChange: (value: T) => void;
}) {
  const { t } = useLanguage();
  return <div role="group" aria-label={t(label)} className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border bg-muted/60 p-1">
    {options.map(option => <Button key={option.value} type="button" size="sm" variant="ghost" className={`h-8 rounded-md px-2.5 text-xs sm:px-3 ${value === option.value ? "bg-background text-foreground shadow-sm hover:bg-background" : "text-muted-foreground"}`} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
      <span>{t(option.label)}</span>{option.count !== undefined && <span className={`ms-1.5 rounded-full px-1.5 py-0.5 text-[10px] leading-none ${value === option.value ? "bg-primary/10 text-primary" : "bg-background/80 text-muted-foreground"}`}>{option.count}</span>}
    </Button>)}
  </div>;
}

function formatRequestDate(value: string | Date | null | undefined, dateOnly = false): string {
  return appFormatDate(value);
}

function formatRequestTimestamp(value: string | Date | null | undefined): string {
  return appFormatDateTime(value);
}

function matchesSmartSearch(query: string, values: unknown[]): boolean {
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const searchable = values.filter(value => value !== null && value !== undefined).join(" ").toLocaleLowerCase();
  const compact = searchable.replace(/[^a-z0-9]/gi, "");
  return tokens.every(token => {
    const normalizedToken = token.replace(/[^a-z0-9]/gi, "");
    return searchable.includes(token) || (normalizedToken.length > 0 && compact.includes(normalizedToken));
  });
}

export function IncidentsPage() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [queueScope, setQueueScope] = useState<QueueScope>(initialQueueScope);
  const [dashboardFilter, setDashboardFilter] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    return query.get("overdue") === "true" ? "overdue" : query.get("open") === "true" ? "open" : "";
  });
  const [lifecycleFilter, setLifecycleFilter] = useState<LifecycleFilter>("all");
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get("search") ?? "");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [resolutionCategory, setResolutionCategory] = useState("");
  const [resolutionCode, setResolutionCode] = useState("");
  const [resolutionNotes, setResolutionNotes] = useState("");
  const [incidentAssignmentGroup, setIncidentAssignmentGroup] = useState("");
  const [incidentAssigneeId, setIncidentAssigneeId] = useState("");
  const [triagePriority, setTriagePriority] = useState("P3");
  const [triageUrgency, setTriageUrgency] = useState("medium");
  const [triageImpact, setTriageImpact] = useState("medium");
  const [triageSlaPolicyId, setTriageSlaPolicyId] = useState("");
  const { user } = useAuth();
  const { toast } = useToast();
  const canManageIncidents = !!user?.permissions?.some(permission => permission === "ticket_manage" || permission === "system_admin");
  const { data: incidents = [], isLoading } = useQuery<Incident[]>({ queryKey: ["/api/incidents"], queryFn: getQueryFn({ on401: "throw" }) });
  const canViewAll = canAccessItsmWorkbench(user);
  const visibleIncidents = incidents.filter(incident => {
    const row = incident as Incident & {
      creatorId?: string | null; requesterId?: string | null; assignmentGroup?: string | null;
      assigneeId?: string | null; assignedToId?: string | null; creatorName?: string | null;
      requesterName?: string | null; creatorEmail?: string | null; requesterEmail?: string | null;
      creatorPhone?: string | null; creatorMobile?: string | null; requesterPhone?: string | null;
      requesterMobile?: string | null; projectName?: string | null;
    };
    const matchesQueue = queueScope === "mine"
      ? row.creatorId === user?.id || row.requesterId === user?.id
      : queueScope === "assigned"
        ? row.assigneeId === user?.id || row.assignedToId === user?.id
        : canViewAll;
    const status = incidentLifecycleGroup(row.status);
    const matchesLifecycle = lifecycleFilter === "all" ||
      lifecycleFilter === status;
    const matchesAssignee = !assigneeFilter || (row.assigneeId ?? row.assignedToId) === assigneeFilter;
    const matchesDashboard = !dashboardFilter || (incidentLifecycleGroup(row.status) !== "closed" &&
      (dashboardFilter !== "overdue" || Boolean(row.resolveDueAt && new Date(row.resolveDueAt).getTime() <= Date.now())));
    return matchesQueue && matchesLifecycle && matchesAssignee && matchesDashboard && matchesSmartSearch(search, [
      row.incidentNumber, row.title, row.creatorName, row.requesterName,
      row.creatorEmail, row.requesterEmail, row.creatorPhone, row.creatorMobile,
      row.requesterPhone, row.requesterMobile,
      row.projectName, row.projectId,
    ]);
  });
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
   const openIncidents = incidents.filter(row => incidentLifecycleGroup(row.status) !== "closed");
  const incidentMetrics = [
    { label: "Total Open Tickets", count: openIncidents.length, icon: Ticket, color: "#2563eb" },
    { label: "Unassigned Queue", count: openIncidents.filter(row => !(row as any).assigneeId && !(row as any).assignedToId).length, icon: UserX, color: "#d97706" },
    { label: "SLA Overdue / Breached", count: openIncidents.filter(row => Boolean(row.resolveDueAt && new Date(row.resolveDueAt).getTime() < Date.now())).length, icon: AlertTriangle, color: "#dc2626" },
    { label: "Resolved Today", count: incidents.filter(row => {
      const resolved = (row as any).resolvedAt ?? (row as any).closedAt;
      return resolved && new Date(resolved).getTime() >= todayStart.getTime();
    }).length, icon: CheckCircle2, color: "#16a34a" },
  ];
  const { data: options } = useQuery<{
    projects: { id: string; name: string }[];
    users: { id: string; name: string }[];
    assignmentGroups: string[];
    managedAssignmentGroups?: { id: number; name: string }[];
    slaPolicies: { id: string; name: string; priority: string }[];
  }>({ queryKey: ["/api/incidents/options"], queryFn: getQueryFn({ on401: "throw" }) });
  const selectedIncidentGroup = options?.managedAssignmentGroups?.find(group => group.name === incidentAssignmentGroup);
  const incidentGroupMembers = useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/assignment-groups", selectedIncidentGroup?.id, "members"],
    queryFn: async () => (await apiRequest("GET", `/api/assignment-groups/${selectedIncidentGroup!.id}/members`)).json(),
    enabled: canManageIncidents && Boolean(selectedIncidentGroup?.id),
  });
  const incidentAssigneeOptions = selectedIncidentGroup
    ? incidentGroupMembers.data ?? []
    : options?.users ?? [];
  const incidentQueueCounts = {
    mine: incidents.filter(row => (row as any).creatorId === user?.id || row.requesterId === user?.id).length,
    assigned: incidents.filter(row => (row as any).assigneeId === user?.id || (row as any).assignedToId === user?.id).length,
    all: incidents.length,
  };
  const incidentStatusCounts = {
    all: incidents.length,
    active: incidents.filter(row => incidentLifecycleGroup(row.status) === "active").length,
    pending: incidents.filter(row => incidentLifecycleGroup(row.status) === "pending").length,
    closed: incidents.filter(row => incidentLifecycleGroup(row.status) === "closed").length,
  };
  const selected = incidents.find(incident => incident.id === selectedId);
  const { data: activity = [] } = useQuery<{ id: string; action: string; details: string | null; createdAt: string; actorName: string | null }[]>({
    queryKey: ["/api/incidents", selectedId, "activity"], queryFn: getQueryFn({ on401: "throw" }), enabled: Boolean(selectedId),
  });
  const { data: incidentAttachments = [], isLoading: incidentAttachmentsLoading } = useQuery<{ id: string; originalName: string; fileSize: number | null; fileType: string | null }[]>({
    queryKey: ["/api/incidents", selectedId, "attachments"],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: Boolean(selectedId),
  });
  const updateAssignment = useMutation({
    mutationFn: async (payload: { id: string; assignmentGroup: string; assigneeId: string }) =>
      (await apiRequest("PATCH", `/api/incidents/${payload.id}/assignment`, { assignmentGroup: payload.assignmentGroup || null, assigneeId: payload.assigneeId || null })).json(),
    onSuccess: async (_result, payload) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/incidents"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/incidents", payload.id, "activity"] }),
      ]);
      toast({ title: "Assignment updated", description: "The change was added to incident activity." });
    },
    onError: (error: Error) => toast({ title: "Assignment failed", description: error.message, variant: "destructive" }),
  });
  const updateStatus = useMutation({
    mutationFn: async (payload: { id: string; status: string }) =>
      (await apiRequest("PATCH", `/api/incidents/${payload.id}/status`, { status: payload.status, category: resolutionCategory || null, resolutionCode: resolutionCode || null, resolutionNotes: resolutionNotes || null })).json(),
    onSuccess: async (_result, payload) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/incidents"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/incidents", payload.id, "activity"] }),
      ]);
      toast({ title: "Incident status updated" });
    },
    onError: (error: Error) => toast({ title: "Status update failed", description: error.message, variant: "destructive" }),
  });
  const updateDetails = useMutation({
    mutationFn: async (payload: { id: string; category: string; resolutionCode: string; resolutionNotes: string; priority: string; urgency: string; impact: string; slaPolicyId: string }) =>
      (await apiRequest("PATCH", `/api/incidents/${payload.id}`, {
        category: payload.category.trim() || null,
        resolutionCode: payload.resolutionCode.trim() || null,
        resolutionNotes: payload.resolutionNotes.trim() || null,
        priority: payload.priority,
        urgency: payload.urgency,
        impact: payload.impact,
        slaPolicyId: payload.slaPolicyId || null,
      })).json(),
    onSuccess: async (_result, payload) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/incidents"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/incidents", payload.id, "activity"] }),
      ]);
      toast({ title: "Incident details saved" });
    },
    onError: (error: Error) => toast({ title: "Could not save incident details", description: error.message, variant: "destructive" }),
  });
  const createChange = useMutation({
    mutationFn: async (id: string) => (await apiRequest("POST", `/api/incidents/${id}/to-change`, {})).json(),
    onSuccess: async (_result, incidentId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/incidents"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/incidents", incidentId, "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/changes"] }),
      ]);
      toast({ title: "Linked change request created" });
    },
    onError: (error: Error) => toast({ title: "Could not create change request", description: error.message, variant: "destructive" }),
  });
  const incidentMutationPending = updateAssignment.isPending || updateStatus.isPending || updateDetails.isPending || createChange.isPending;

  return <div className="space-y-5 p-6">
    <div className="flex flex-wrap items-center justify-between gap-3"><Header title="Incident Tracker" description="Triage, assign, and resolve incidents across support queues." showAddButton={false} showSearch={false} /></div>
    {dashboardFilter && <Button variant="outline" size="sm" onClick={() => setDashboardFilter("")}>{t(dashboardFilter === "overdue" ? "Overdue only" : "Open only")} · {t("Clear filter")}</Button>}
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{incidentMetrics.map(({ label, count, icon: Icon, color }) => <Card key={label} className="overflow-hidden border-l-4" style={{ borderLeftColor: color }}><CardContent className="flex items-center justify-between gap-3 p-4"><div><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 text-2xl font-semibold">{count}</p></div><Icon aria-hidden="true" className="h-5 w-5 shrink-0" style={{ color }} /></CardContent></Card>)}</div>
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input className="min-w-0 flex-1" value={search} onChange={event => setSearch(event.target.value)} aria-label="Search incidents" placeholder="Search reference, requester, email, phone, project, or title…" />
        <label className="grid shrink-0 gap-1 text-xs font-medium text-muted-foreground sm:w-56"><span>Filter by Assignee</span><SearchableSelect className="h-10 w-full rounded-md border bg-background px-3 text-sm font-normal text-foreground" value={assigneeFilter} onChange={event => setAssigneeFilter(event.target.value)}><option value="">All Assignees</option>{options?.users.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</SearchableSelect></label>
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-2.5">
        <QueuePills label="Incident queue" value={queueScope} onChange={setQueueScope} options={[
          { value: "mine", label: "My Incidents", count: incidentQueueCounts.mine },
          { value: "assigned", label: "Assigned to Me", count: incidentQueueCounts.assigned },
          ...(canViewAll ? [{ value: "all" as const, label: "All Incidents", count: incidentQueueCounts.all }] : []),
        ]} />
        <QueuePills label="Incident status" value={lifecycleFilter} onChange={setLifecycleFilter} options={lifecycleOptions.map(option => ({ ...option, label: option.value === "pending" ? "Pending" : option.label, count: incidentStatusCounts[option.value] }))} />
      </div>
    </div>
    <Card className="overflow-hidden">{isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading incidents…</p> : visibleIncidents.length === 0 ? <div className="p-12 text-center"><h2 className="font-semibold">No incidents in this view</h2><p className="mt-1 text-sm text-muted-foreground">Try another queue or status filter.</p></div> :
      <Table><TableHeader><TableRow><TableHead>Incident</TableHead><TableHead>Priority</TableHead><TableHead>Status</TableHead><TableHead>Project</TableHead><TableHead>Assignment Group</TableHead><TableHead>Assignee</TableHead><TableHead>SLA Due</TableHead><TableHead>Created By</TableHead></TableRow></TableHeader>
        <TableBody>{visibleIncidents.map(incident => {
          const row = incident as Incident & { projectName?: string; creatorName?: string; assigneeName?: string; assignmentGroup?: string | null; assigneeId?: string | null; assignedToId?: string | null };
          const due = row.resolveDueAt ? new Date(row.resolveDueAt) : null;
          const overdue = Boolean(due && due.getTime() < Date.now() && !["Resolved", "Closed"].includes(row.status));
          const openIncident = () => {
            setSelectedId(row.id);
            setResolutionCategory(row.category ?? "");
            setResolutionCode(row.resolutionCode ?? "");
            setResolutionNotes((row as any).resolutionNotes ?? "");
            setIncidentAssignmentGroup(row.assignmentGroup ?? "");
            setIncidentAssigneeId(row.assigneeId ?? row.assignedToId ?? "");
            setTriagePriority(row.priority);
            setTriageUrgency(row.urgency ?? "medium");
            setTriageImpact(row.impact ?? "medium");
            setTriageSlaPolicyId(row.slaPolicyId ?? "");
          };
          return <TableRow
            key={row.id}
            tabIndex={0}
            aria-label={`${t("Open incident")} ${row.incidentNumber}: ${row.title}`}
            className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={event => { if (!isNestedInteractiveTarget(event)) openIncident(); }}
            onKeyDown={event => openRowFromKeyboard(event, openIncident)}
          >
            <TableCell><div className="font-mono text-xs text-muted-foreground">{row.incidentNumber}</div><div className="mt-1 font-medium">{row.title}</div></TableCell>
            <TableCell><Badge className={row.priority === "P1" ? "border-red-200 bg-red-100 text-red-800" : row.priority === "P2" ? "border-orange-200 bg-orange-100 text-orange-800" : row.priority === "P3" ? "border-amber-200 bg-amber-100 text-amber-800" : "border-blue-200 bg-blue-100 text-blue-800"}>{row.priority}</Badge></TableCell>
            <TableCell><Badge variant="outline">{row.status}</Badge></TableCell><TableCell>{row.projectName ?? "—"}</TableCell><TableCell>{row.assignmentGroup ?? "Unassigned"}</TableCell><TableCell>{row.assigneeName ?? "Unassigned"}</TableCell>
            <TableCell><span className={overdue ? "font-medium text-destructive" : ""}>{due ? `${overdue ? "Overdue · " : ""}${appFormatDateTime(due)}` : "—"}</span></TableCell><TableCell>{row.creatorName ?? "—"}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>}
    </Card>
    <Sheet open={Boolean(selected)} onOpenChange={open => { if (!open) setSelectedId(null); }}><SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
      {selected && <><SheetHeader><p className="font-mono text-xs text-muted-foreground">{selected.incidentNumber}</p><SheetTitle>{selected.title}</SheetTitle><SheetDescription>{selected.priority} priority · Opened {selected.createdAt ? appFormatDateTime(selected.createdAt) : "date unavailable"}</SheetDescription></SheetHeader>
        <div className="mt-6 grid gap-6"><section className="rounded-lg border bg-muted/20 p-4"><h3 className="text-sm font-semibold">Description</h3><p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{selected.description}</p><p className="mt-3 text-sm text-muted-foreground">Resolution due: {selected.resolveDueAt ? appFormatDateTime(selected.resolveDueAt) : "—"}</p></section>
           {canManageIncidents && <>
            <section className="grid gap-3"><h3 className="font-semibold">Assignment</h3><label className="grid gap-1 text-sm">Assignment group<SearchableSelect className="h-10 rounded-md border bg-background px-3 text-sm" value={incidentAssignmentGroup} onChange={event => { setIncidentAssignmentGroup(event.target.value); setIncidentAssigneeId(""); }}><option value="">Unassigned</option>{Array.from(new Set([...(options?.managedAssignmentGroups?.map(group => group.name) ?? []), ...(options?.assignmentGroups ?? []), selected.assignmentGroup ?? ""])).filter(Boolean).map(group => <option key={group} value={group}>{group}</option>)}</SearchableSelect></label>
              <label className="grid gap-1 text-sm">Assigned engineer<SearchableSelect className="h-10 rounded-md border bg-background px-3 text-sm" value={incidentAssigneeId} onChange={event => setIncidentAssigneeId(event.target.value)} disabled={incidentGroupMembers.isLoading && Boolean(selectedIncidentGroup)}><option value="">{incidentGroupMembers.isLoading ? "Loading group members…" : "Unassigned"}</option>{incidentAssigneeOptions.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</SearchableSelect></label>
                <Button className="w-full" variant="outline" onClick={() => updateAssignment.mutate({ id: selected.id, assignmentGroup: incidentAssignmentGroup, assigneeId: incidentAssigneeId })} disabled={incidentMutationPending}>{updateAssignment.isPending ? "Saving assignment…" : "Save assignment"}</Button>
            </section>
               <section className="grid gap-3"><h3 className="font-semibold">Triage & SLA</h3><div className="grid gap-3 sm:grid-cols-2">
                 <label className="grid gap-1 text-sm">Priority<select className="h-10 rounded-md border bg-background px-3 text-sm" value={triagePriority} onChange={event => setTriagePriority(event.target.value)}>{["P1", "P2", "P3", "P4"].map(value => <option key={value}>{value}</option>)}</select></label>
                 <label className="grid gap-1 text-sm">Urgency<select className="h-10 rounded-md border bg-background px-3 text-sm" value={triageUrgency} onChange={event => setTriageUrgency(event.target.value)}>{["high", "medium", "low"].map(value => <option key={value}>{value}</option>)}</select></label>
                 <label className="grid gap-1 text-sm">Impact<select className="h-10 rounded-md border bg-background px-3 text-sm" value={triageImpact} onChange={event => setTriageImpact(event.target.value)}>{["high", "medium", "low"].map(value => <option key={value}>{value}</option>)}</select></label>
                 <label className="grid gap-1 text-sm">SLA policy<SearchableSelect className="h-10 rounded-md border bg-background px-3 text-sm" value={triageSlaPolicyId} onChange={event => setTriageSlaPolicyId(event.target.value)}><option value="">Standard baseline</option>{(options?.slaPolicies ?? []).map(policy => <option key={policy.id} value={policy.id}>{policy.name} · {policy.priority}</option>)}</SearchableSelect></label>
               </div>
               <label className="grid gap-1 text-sm">Incident / resolution category<Input value={resolutionCategory} onChange={e => setResolutionCategory(e.target.value)} placeholder="e.g. Hardware, Network, Access" /></label><label className="grid gap-1 text-sm">Resolution code<select className="h-10 rounded-md border bg-background px-3 text-sm" value={resolutionCode} onChange={e => setResolutionCode(e.target.value)}><option value="">Select resolution code</option>{["Solved (Permanent Fix)", "Workaround Applied", "Cancelled", "False Alarm", "Vendor Escalation", "No Fault Found", "Duplicate", "Other"].map(code => <option key={code}>{code}</option>)}</select></label>
               <label className="grid gap-1 text-sm">Resolution / closure note<Textarea value={resolutionNotes} onChange={e => setResolutionNotes(e.target.value)} placeholder="Record the outcome and reason for resolving or closing this incident." /></label>
                  <Button className="w-full" variant="outline" onClick={() => updateDetails.mutate({ id: selected.id, category: resolutionCategory, resolutionCode, resolutionNotes, priority: triagePriority, urgency: triageUrgency, impact: triageImpact, slaPolicyId: triageSlaPolicyId })} disabled={incidentMutationPending}>{updateDetails.isPending ? "Saving details…" : "Save triage & workflow details"}</Button>
                {(() => {
                  const state = selected.status.toLowerCase().replaceAll("_", " ");
                  const normalized = state === "open" ? "New" : state === "in progress" ? "In Progress" : state === "new" ? "New" : state === "pending" ? "Pending" : state === "resolved" ? "Resolved" : state === "closed" ? "Closed" : "";
                  const next = ({
                    New: ["In Progress"],
                    "In Progress": ["Pending", "Resolved"],
                    Pending: ["In Progress", "Resolved"],
                    Resolved: ["In Progress", "Closed"],
                    Closed: [],
                  } as Record<string, string[]>)[normalized] ?? [];
                    return <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">{next.map(status => <Button className="w-full sm:w-auto" key={status} size="sm" variant="outline" onClick={() => updateStatus.mutate({ id: selected.id, status })} disabled={incidentMutationPending || (["Resolved", "Closed"].includes(status) && (!resolutionCategory.trim() || !resolutionCode || !resolutionNotes.trim()))}>{updateStatus.isPending && updateStatus.variables?.status === status ? "Updating…" : status === "Closed" ? "Closed (False Alarm / Cancelled)" : status}</Button>)}</div>;
                })()}
                 <p className="text-xs text-muted-foreground">Save category and notes independently, or select a valid lifecycle transition. Resolving or closing requires a category, resolution code, and notes; SLA target results are added to activity.</p><Button variant="outline" onClick={() => createChange.mutate(selected.id)} disabled={incidentMutationPending || Boolean(selected.changeRequestId)}>{createChange.isPending ? "Creating change…" : "Create linked change"}</Button>
            </section>
          </>}
          {canManageKnowledge(user) && <TicketKnowledgeLinks ticketType="incidents" ticketId={selected.id} />}
           <section><h3 className="font-semibold">Attachments</h3>{incidentAttachmentsLoading ? <p className="mt-2 text-sm text-muted-foreground">Loading attachments…</p> : incidentAttachments.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No files attached.</p> : <ul className="mt-2 space-y-2">{incidentAttachments.map(file => <li key={file.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2 text-sm"><span className="min-w-0 break-all md:truncate md:break-normal" title={file.originalName}>{file.originalName}</span><a className="shrink-0 text-primary underline" href={`/api/incidents/${selected.id}/attachments/${file.id}`}>Download</a></li>)}</ul>}</section>
          <section><h3 className="font-semibold">Activity</h3><div className="mt-3 space-y-3 border-l pl-4">{activity.length === 0 ? <p className="text-sm text-muted-foreground">No activity recorded yet.</p> : activity.map(entry => <div key={entry.id} className="relative"><span className="absolute -left-[21px] top-1 h-2 w-2 rounded-full bg-primary" /><p className="text-sm font-medium">{entry.action}</p><p className="text-sm text-muted-foreground">{entry.details}</p><p className="text-xs text-muted-foreground">{entry.actorName ?? "System"} · {appFormatDateTime(entry.createdAt)}</p></div>)}</div></section>
        </div>
      </>}
    </SheetContent></Sheet>
  </div>;
}

export function ServiceRequestsPage() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [queueScope, setQueueScope] = useState<QueueScope>(initialQueueScope);
  const [dashboardFilter, setDashboardFilter] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    return query.get("overdue") === "true" ? "overdue" : query.get("open") === "true" ? "open" : "";
  });
  const [lifecycleFilter, setLifecycleFilter] = useState<LifecycleFilter>("all");
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get("search") ?? "");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [assignmentGroup, setAssignmentGroup] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [selectedAssetId, setSelectedAssetId] = useState("");
  const [fulfillmentLocationId, setFulfillmentLocationId] = useState("");
  const [closureNote, setClosureNote] = useState("");
  const { toast } = useToast();
  const { user } = useAuth();
  const { data: requests = [], isLoading } = useQuery<ServiceRequest[]>({ queryKey: ["/api/service-requests"], queryFn: getQueryFn({ on401: "throw" }) });
  const canViewAll = canAccessItsmWorkbench(user);
  const visibleRequests = requests.filter(request => {
    const row = request as ServiceRequest & {
      assignmentGroup?: string | null; assigneeId?: string | null; assignedToId?: string | null;
      requesterName?: string | null; requesterEmail?: string | null; requesterPhone?: string | null;
      requesterMobile?: string | null; projectName?: string | null;
    };
    const matchesQueue = queueScope === "mine"
      ? row.requesterId === user?.id
      : queueScope === "assigned"
        ? row.assigneeId === user?.id || row.assignedToId === user?.id || (canViewAll && Boolean(row.assignmentGroup))
        : canViewAll;
    const stage = serviceRequestStage(row);
    const matchesLifecycle = lifecycleFilter === "all" ||
      (lifecycleFilter === "active" && isServiceRequestOpen(row) && !["submitted", "pending approval", "approved"].includes(stage)) ||
      (lifecycleFilter === "pending" && isServiceRequestOpen(row) && ["submitted", "pending approval", "approved"].includes(stage)) ||
      (lifecycleFilter === "closed" && !isServiceRequestOpen(row));
    const matchesAssignee = !assigneeFilter || (row.assigneeId ?? row.assignedToId) === assigneeFilter;
    const matchesDashboard = !dashboardFilter || (isServiceRequestOpen(row) &&
      (dashboardFilter !== "overdue" || Boolean(row.fulfillmentDueAt && new Date(row.fulfillmentDueAt).getTime() <= Date.now())));
    return matchesQueue && matchesLifecycle && matchesAssignee && matchesDashboard && matchesSmartSearch(search, [
      row.requestNumber, row.title, row.requesterName, row.requesterEmail,
      row.requesterPhone, row.requesterMobile,
      row.projectName, row.projectId,
    ]);
  });
  const { data: assets = [] } = useQuery<Asset[]>({ queryKey: ["/api/assets"], queryFn: getQueryFn({ on401: "throw" }) });
  const { data: consumableStockOptions = { stock: [], requestedQuantity: 1 } } = useQuery<{
    stock: { id: string; name: string; modelPartNumber: string | null; quantityInStock: number; warehouseLocationId: string; warehouseName: string; warehouseCode: string; storageRoom: string | null }[];
    requestedQuantity: number;
    dispatch?: { quantity: number; dispatchedAt: string; warehouseName: string; consumableName: string; requesterName: string; agentName: string } | null;
  }>({
    queryKey: ["/api/service-requests", selectedId, "consumable-options"],
    queryFn: getQueryFn({ on401: "throw" }),
    enabled: Boolean(selectedId),
  });
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const openRequests = requests.filter(isServiceRequestOpen);
  const requestMetrics = [
    { label: "Total Open Requests", count: openRequests.length, icon: Ticket, color: "#2563eb" },
    { label: "Unassigned Queue", count: openRequests.filter(row => !(row as any).assigneeId && !(row as any).assignedToId).length, icon: UserX, color: "#d97706" },
    { label: "SLA Overdue / Breached", count: openRequests.filter(row => {
      const due = row.fulfillmentDueAt ?? row.targetFulfillmentDate;
      return Boolean(due && new Date(due).getTime() < Date.now());
    }).length, icon: AlertTriangle, color: "#dc2626" },
    { label: "Completed Today", count: requests.filter(row => row.completedAt && new Date(row.completedAt).getTime() >= todayStart.getTime()).length, icon: CheckCircle2, color: "#16a34a" },
  ];
  const { data: options } = useQuery<{ projects: { id: string; name: string }[]; users: { id: string; name: string }[]; assignmentGroups: string[] }>({ queryKey: ["/api/incidents/options"], queryFn: getQueryFn({ on401: "throw" }) });
  const requestQueueCounts = {
    mine: requests.filter(row => row.requesterId === user?.id).length,
    assigned: requests.filter(row => (row as any).assigneeId === user?.id || (row as any).assignedToId === user?.id || (canViewAll && Boolean((row as any).assignmentGroup))).length,
    all: requests.length,
  };
  const requestStatusCounts = {
    all: requests.length,
    active: requests.filter(row => isServiceRequestOpen(row) && !["submitted", "pending approval", "approved"].includes(serviceRequestStage(row))).length,
    pending: requests.filter(row => isServiceRequestOpen(row) && ["submitted", "pending approval", "approved"].includes(serviceRequestStage(row))).length,
    closed: requests.filter(row => !isServiceRequestOpen(row)).length,
  };
  const selected = requests.find(request => request.id === selectedId);
  const selectedRequesterId = selected?.requesterId;
  const canReadSelectedDetail = Boolean(selected && (canViewAll || selectedRequesterId === user?.id));
  const { data: catalogApproval, isLoading: catalogApprovalLoading, isError: catalogApprovalError, refetch: retryCatalogApproval } = useQuery<CatalogApprovalDetail>({
    queryKey: ["/api/service-requests", selectedId, "catalog-approval", user?.id],
    queryFn: async () => checkedResponse<CatalogApprovalDetail>(await apiRequest("GET", `/api/service-requests/${selectedId}/catalog-approval`)),
    enabled: Boolean(selectedId && canReadSelectedDetail),
  });
  const { data: activity = [] } = useQuery<{ id: string; action: string; details: string | null; createdAt: string; actorName: string | null }[]>({
    queryKey: ["/api/service-requests", selectedId, "activity"], queryFn: getQueryFn({ on401: "throw" }), enabled: Boolean(selectedId),
  });
  const { data: attachments = [], isLoading: attachmentsLoading } = useQuery<{ id: string; originalName: string; fileSize: number | null; fileType: string | null }[]>({
    queryKey: ["/api/service-requests", selectedId, "attachments"], queryFn: getQueryFn({ on401: "throw" }), enabled: Boolean(selectedId),
  });
  const reviewRequest = useMutation({
    mutationFn: async ({ id, decision }: { id: string; decision: "approved" | "rejected" }) =>
      (await apiRequest("PATCH", `/api/service-requests/${id}/approval`, { decision })).json(),
    onSuccess: (_data, { decision }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/service-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/service-requests", selectedId, "activity"] });
      toast({ title: decision === "approved" ? "Request approved" : "Request rejected" });
    },
    onError: (error: Error) => toast({ title: "Could not review request", description: error.message, variant: "destructive" }),
  });
  const updateAssignment = useMutation({
    mutationFn: async ({ id }: { id: string }) =>
      (await apiRequest("PATCH", `/api/service-requests/${id}/assignment`, { assignmentGroup: assignmentGroup || null, assigneeId: assigneeId || null })).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/service-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/service-requests", selectedId, "activity"] });
      toast({ title: "Assignment updated" });
    },
    onError: (error: Error) => toast({ title: "Could not update assignment", description: error.message, variant: "destructive" }),
  });
  const updateStage = useMutation({
    mutationFn: async ({ id, stage, assetId }: { id: string; stage: string; assetId?: string }) =>
      (await apiRequest("PATCH", `/api/service-requests/${id}/stage`, { stage, ...(stage === "Completed" ? { fulfilledAssetId: assetId || null } : {}) })).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/service-requests"] });
      queryClient.invalidateQueries({ queryKey: ["/api/service-requests", selectedId, "activity"] });
      queryClient.invalidateQueries({ queryKey: ["/api/assets"] });
      toast({ title: "Fulfillment stage updated" });
    },
    onError: (error: Error) => toast({ title: "Could not update fulfillment", description: error.message, variant: "destructive" }),
  });
  const fulfillConsumable = useMutation({
    mutationFn: async ({ id, warehouseLocationId }: { id: string; warehouseLocationId: string }) =>
      (await apiRequest("POST", `/api/service-requests/${id}/fulfill-consumable`, { warehouseLocationId })).json(),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/service-requests"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/service-requests", selectedId, "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/service-requests", selectedId, "consumable-options"] }),
      ]);
      toast({ title: "Request fulfilled", description: "Stock was deducted and the dispatch was recorded." });
    },
    onError: (error: Error) => toast({ title: "Could not fulfill request", description: error.message, variant: "destructive" }),
  });
  const closeRequest = useMutation({
    mutationFn: async ({ id }: { id: string }) => (await apiRequest("PATCH", `/api/service-requests/${id}/close`, { closureNote })).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/service-requests"] }); queryClient.invalidateQueries({ queryKey: ["/api/service-requests", selectedId, "activity"] }); toast({ title: "Request cancelled" }); },
    onError: (error: Error) => toast({ title: "Could not close request", description: error.message, variant: "destructive" }),
  });
  const manager = user?.permissions?.includes("ticket_manage");
  const canApproveCatalog = serviceApprovalRoles(user).length > 0;
  return <div className="space-y-5 p-6">
    <div className="flex flex-wrap items-center justify-between gap-3"><Header title="Request Tracker" description="Track request stages, approvals, and asset fulfillment." showAddButton={false} showSearch={false} /></div>
    {dashboardFilter && <Button variant="outline" size="sm" onClick={() => setDashboardFilter("")}>{t(dashboardFilter === "overdue" ? "Overdue only" : "Open only")} · {t("Clear filter")}</Button>}
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{requestMetrics.map(({ label, count, icon: Icon, color }) => <Card key={label} className="overflow-hidden border-l-4" style={{ borderLeftColor: color }}><CardContent className="flex items-center justify-between gap-3 p-4"><div><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 text-2xl font-semibold">{count}</p></div><Icon aria-hidden="true" className="h-5 w-5 shrink-0" style={{ color }} /></CardContent></Card>)}</div>
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input className="min-w-0 flex-1" value={search} onChange={event => setSearch(event.target.value)} aria-label="Search service requests" placeholder="Search reference, requester, email, phone, project, or title…" />
        <label className="grid shrink-0 gap-1 text-xs font-medium text-muted-foreground sm:w-56"><span>Filter by Assignee</span><SearchableSelect className="h-10 w-full rounded-md border bg-background px-3 text-sm font-normal text-foreground" value={assigneeFilter} onChange={event => setAssigneeFilter(event.target.value)}><option value="">All Assignees</option>{options?.users.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</SearchableSelect></label>
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-2.5">
        <QueuePills label="Service request queue" value={queueScope} onChange={setQueueScope} options={[
          { value: "mine", label: "My Requests", count: requestQueueCounts.mine },
          { value: "assigned", label: "Assigned to Me", count: requestQueueCounts.assigned },
          ...(canViewAll ? [{ value: "all" as const, label: "All Requests", count: requestQueueCounts.all }] : []),
        ]} />
        <QueuePills label="Service request status" value={lifecycleFilter} onChange={setLifecycleFilter} options={lifecycleOptions.map(option => ({ ...option, label: option.value === "pending" ? "Submitted / Awaiting Fulfillment" : option.label, count: requestStatusCounts[option.value] }))} />
      </div>
    </div>
    <Card className="overflow-hidden">{isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading service requests…</p> : visibleRequests.length === 0 ? <div className="p-12 text-center"><h2 className="font-semibold">No service requests in this view</h2><p className="mt-1 text-sm text-muted-foreground">Try another queue or status filter.</p></div> :
      <Table><TableHeader><TableRow><TableHead>Request</TableHead><TableHead>Request Date</TableHead><TableHead>Target Completion</TableHead><TableHead>Completed</TableHead><TableHead>Catalog Item</TableHead><TableHead>Stage</TableHead><TableHead>Approval</TableHead><TableHead>Project</TableHead><TableHead>Assignment Group</TableHead><TableHead>Assignee</TableHead><TableHead>Cost</TableHead><TableHead>Requester</TableHead></TableRow></TableHeader>
        <TableBody>{visibleRequests.map(request => {
          const row = request as ServiceRequest & { projectName?: string; catalogItemName?: string; requesterName?: string; assigneeName?: string };
          const stage = serviceRequestStage(row).replace(/\b\w/g, character => character.toUpperCase());
          const openRequest = () => {
            setSelectedId(row.id);
            setAssignmentGroup(row.assignmentGroup ?? "");
            setAssigneeId(row.assigneeId ?? row.assignedToId ?? "");
            setSelectedAssetId("");
            setFulfillmentLocationId("");
            setClosureNote((row as any).closureNote ?? "");
          };
          return <TableRow
            key={row.id}
            tabIndex={0}
            aria-label={`${t("Open service request")} ${row.requestNumber}: ${row.title}`}
            className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={event => { if (!isNestedInteractiveTarget(event)) openRequest(); }}
            onKeyDown={event => openRowFromKeyboard(event, openRequest)}
          >
            <TableCell><div className="font-mono text-xs text-muted-foreground">{row.requestNumber}</div><div className="mt-1 font-medium">{row.title}</div></TableCell>
            <TableCell>{formatRequestTimestamp(row.createdAt)}</TableCell>
            <TableCell>{formatRequestDate(row.targetFulfillmentDate, true)}</TableCell>
            <TableCell>{formatRequestTimestamp(row.completedAt)}</TableCell>
            <TableCell>{row.catalogItemName ?? "General request"}</TableCell><TableCell><Badge variant="outline">{stage}</Badge></TableCell><TableCell><Badge className={row.approvalStatus === "approved" ? "border-green-200 bg-green-100 text-green-800" : row.approvalStatus === "rejected" ? "border-red-200 bg-red-100 text-red-800" : "border-amber-200 bg-amber-100 text-amber-800"}>{row.approvalStatus}</Badge></TableCell>
            <TableCell>{row.projectName ?? "—"}</TableCell><TableCell>{row.assignmentGroup ?? "Unassigned"}</TableCell><TableCell>{row.assigneeName ?? "Unassigned"}</TableCell><TableCell>{Number(row.cost).toFixed(2)}</TableCell><TableCell>{row.requesterName ?? "—"}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>}
    </Card>
    <Sheet open={Boolean(selected)} onOpenChange={open => { if (!open) setSelectedId(null); }}><SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
      {selected && <><SheetHeader><p className="font-mono text-xs text-muted-foreground">{selected.requestNumber}</p><SheetTitle>{selected.title}</SheetTitle><SheetDescription>{(selected as any).catalogItemName ?? "General request"} · Requested by {(selected as any).requesterName ?? "Unknown"}</SheetDescription></SheetHeader>
        <div className="mt-6 grid gap-6">
          <section className="rounded-lg border bg-muted/20 p-4"><h3 className="text-sm font-semibold">Request details</h3><p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{selected.description}</p><div className="mt-3 grid gap-2 text-sm sm:grid-cols-2"><p><span className="text-muted-foreground">Request date:</span> {formatRequestTimestamp(selected.createdAt)}</p><p><span className="text-muted-foreground">Target completion:</span> {formatRequestDate(selected.targetFulfillmentDate, true)}</p><p><span className="text-muted-foreground">Completed:</span> {formatRequestTimestamp(selected.completedAt)}</p><p><span className="text-muted-foreground">Project:</span> {(selected as any).projectName ?? "—"}</p><p><span className="text-muted-foreground">Cost:</span> {Number(selected.cost).toFixed(2)}</p><p><span className="text-muted-foreground">Requested by:</span> {(selected as any).requesterName ?? "—"}</p><p><span className="text-muted-foreground">Asset:</span> {selected.fulfilledAssetId ? assets.find(asset => asset.id === selected.fulfilledAssetId)?.name ?? "Assigned asset" : "—"}</p></div></section>
          {canReadSelectedDetail && <section className="rounded-lg border p-4">
            <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold">Submitted service details</h3><p className="mt-1 text-sm text-muted-foreground">Structured answers included with this request.</p></div>
              {catalogApproval && <Badge variant="outline">{catalogApproval.status}</Badge>}
            </div>
            {catalogApprovalLoading ? <div className="mt-4 h-14 animate-pulse rounded-lg bg-muted/40" />
              : catalogApprovalError ? <p className="mt-3 text-sm text-muted-foreground">Request details could not be loaded. <button className="font-medium text-primary underline" onClick={() => void retryCatalogApproval()}>Try again</button></p>
                : Object.keys(selected.customFieldValues ?? {}).length > 0 ? <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2">{Object.entries(selected.customFieldValues).map(([key, value]) => {
                  const field = selected.catalogSchemaSnapshot?.find(candidate => candidate.key === key);
                  const displayValue = field?.type === "date" && typeof value === "string" ? appFormatDate(value) : typeof value === "boolean" ? value ? "Yes" : "No" : String(value ?? "—");
                  return <div key={key} className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">{field?.label ?? key}</dt><dd className="mt-1 break-words text-sm">{displayValue}</dd></div>;
                })}</dl>
                  : <p className="mt-3 text-sm text-muted-foreground">{catalogApproval ? "No structured answers were submitted." : "This request has no catalog approval requirement."}</p>}
            {catalogApproval && <div className="mt-4 border-t pt-3"><h4 className="text-sm font-semibold">Approval history</h4><div className="mt-2 grid gap-1 text-sm sm:grid-cols-2"><p><span className="text-muted-foreground">Approver role:</span> {catalogApproval.approverRole}</p><p><span className="text-muted-foreground">Decision:</span> {catalogApproval.status}</p><p><span className="text-muted-foreground">Reviewed by:</span> {catalogApproval.approverName ?? "Not recorded"}</p><p><span className="text-muted-foreground">Decision date:</span> {catalogApproval.decidedAt ? formatRequestTimestamp(catalogApproval.decidedAt) : "Awaiting decision"}</p></div>{catalogApproval.comments && <blockquote className="mt-3 rounded-md bg-muted/30 p-3 text-sm leading-5">“{catalogApproval.comments}”</blockquote>}</div>}
          </section>}
           {consumableStockOptions.dispatch && <section className="rounded-lg border border-green-200 bg-green-50 p-4 text-sm dark:border-green-900 dark:bg-green-950/30">
             <h3 className="font-semibold text-green-900 dark:text-green-100">Consumable dispatch record</h3>
             <p className="mt-2">{consumableStockOptions.dispatch.quantity} × {consumableStockOptions.dispatch.consumableName} · {consumableStockOptions.dispatch.warehouseName}</p>
             <p className="mt-1 text-xs text-green-800 dark:text-green-200">Requested for {consumableStockOptions.dispatch.requesterName} · delivered by {consumableStockOptions.dispatch.agentName} · {appFormatDateTime(consumableStockOptions.dispatch.dispatchedAt)}</p>
           </section>}
          <section><h3 className="font-semibold">Supporting files</h3>{attachmentsLoading ? <p className="mt-2 text-sm text-muted-foreground">Loading attachments…</p> : attachments.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No files attached.</p> : <ul className="mt-2 space-y-2">{attachments.map(file => <li key={file.id}><a className="text-sm font-medium text-primary underline-offset-4 hover:underline" href={`/api/service-requests/${selected.id}/attachments/${file.id}`} target="_blank" rel="noreferrer">{file.originalName}</a><span className="ml-2 text-xs text-muted-foreground">{file.fileSize ? `${(file.fileSize / 1024).toFixed(0)} KB` : file.fileType ?? ""}</span></li>)}</ul>}</section>
          {manager && <>
            <section className="grid gap-3"><h3 className="font-semibold">Assignment</h3><label className="grid gap-1 text-sm">Assignment group<SearchableSelect className="h-10 rounded-md border bg-background px-3 text-sm" value={assignmentGroup} onChange={e => setAssignmentGroup(e.target.value)}><option value="">Unassigned</option>{Array.from(new Set([...(options?.assignmentGroups ?? []), selected.assignmentGroup ?? ""])).filter(Boolean).map(group => <option key={group} value={group}>{group}</option>)}</SearchableSelect></label>
              <label className="grid gap-1 text-sm">Assignee<SearchableSelect className="h-10 rounded-md border bg-background px-3 text-sm" value={assigneeId} onChange={e => setAssigneeId(e.target.value)}><option value="">Unassigned</option>{options?.users.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</SearchableSelect></label>
              <Button variant="outline" onClick={() => updateAssignment.mutate({ id: selected.id })} disabled={updateAssignment.isPending}>Save assignment</Button>
            </section>
             {!["Completed", "Rejected", "Cancelled"].includes(selected.fulfillmentStage ?? selected.fulfillmentStatus) && <section className="grid gap-3"><h3 className="font-semibold">Close request</h3><label className="grid gap-1 text-sm">Closure note (required)<Textarea value={closureNote} onChange={event => setClosureNote(event.target.value)} placeholder="Explain why this request is cancelled." /></label><Button variant="destructive" onClick={() => closeRequest.mutate({ id: selected.id })} disabled={!closureNote.trim() || closeRequest.isPending}>Close as cancelled</Button></section>}
            {selected.approvalStatus === "pending" && selected.serviceCatalogItemId && <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/20"><div><h3 className="font-semibold">Approval required</h3><p className="mt-1 text-sm text-muted-foreground">Fulfillment remains on hold until an authorized approver records a decision.</p></div>{canApproveCatalog ? <Button asChild><Link href="/service-catalog?tab=approvals">Review approval</Link></Button> : <Badge variant="outline">Pending approval</Badge>}</section>}
             {selected.approvalStatus === "pending" && !selected.serviceCatalogItemId && <section className="flex flex-col gap-2 sm:flex-row"><Button className="w-full sm:w-auto" onClick={() => reviewRequest.mutate({ id: selected.id, decision: "approved" })} disabled={reviewRequest.isPending}>Approve</Button><Button className="w-full sm:w-auto" variant="destructive" onClick={() => reviewRequest.mutate({ id: selected.id, decision: "rejected" })} disabled={reviewRequest.isPending}>Reject</Button></section>}
            {selected.approvalStatus === "approved" && <section className="grid gap-3"><h3 className="font-semibold">Fulfillment</h3>
              {(selected.fulfillmentStage === "Approved" || selected.fulfillmentStage === "Submitted") && <Button variant="outline" onClick={() => updateStage.mutate({ id: selected.id, stage: "In Procurement" })} disabled={updateStage.isPending}>Start procurement</Button>}
              {selected.fulfillmentStage === "In Procurement" && <Button variant="outline" onClick={() => updateStage.mutate({ id: selected.id, stage: "Ready for Delivery" })} disabled={updateStage.isPending}>Mark ready for delivery</Button>}
              {selected.fulfillmentStage === "Ready for Delivery" && (selected as any).consumableId ? (() => {
                const options = consumableStockOptions.stock;
                const quantity = Number(consumableStockOptions.requestedQuantity || 1);
                const selectedStock = options.find(item => item.warehouseLocationId === fulfillmentLocationId);
                return <div className="grid gap-3"><p className="text-sm text-muted-foreground">Stock item: {options[0]?.name ?? "Loading item"} · quantity requested: {quantity}</p>
                  <label className="grid gap-1 text-sm">Source warehouse<SearchableSelect className="h-10 rounded-md border bg-background px-3 text-sm" value={fulfillmentLocationId} onChange={event => setFulfillmentLocationId(event.target.value)}><option value="">Select warehouse</option>{options.map(item =>
                    <option key={item.id} value={item.warehouseLocationId}>{item.warehouseName} ({item.warehouseCode}){item.storageRoom ? ` · ${item.storageRoom}` : ""} · {item.quantityInStock} in stock</option>
                  )}</SearchableSelect></label>
                  {selectedStock && selectedStock.quantityInStock < quantity && <p role="alert" className="text-sm text-destructive">Insufficient stock at this warehouse ({selectedStock.quantityInStock} available).</p>}
                  <Button onClick={() => fulfillConsumable.mutate({ id: selected.id, warehouseLocationId: fulfillmentLocationId })} disabled={!selectedStock || selectedStock.quantityInStock < quantity || fulfillConsumable.isPending}>{fulfillConsumable.isPending ? "Delivering…" : "Fulfill / Deliver"}</Button>
                </div>;
              })() : <><label className="grid gap-1 text-sm">Inventory asset<SearchableSelect className="h-10 rounded-md border bg-background px-3 text-sm" value={selectedAssetId} onChange={e => setSelectedAssetId(e.target.value)}><option value="">Complete without an asset</option>{assets.filter(asset => asset.status === "In Store").map(asset => <option key={asset.id} value={asset.id}>{asset.assetTag || asset.name}</option>)}</SearchableSelect></label><Button onClick={() => updateStage.mutate({ id: selected.id, stage: "Completed", assetId: selectedAssetId })} disabled={updateStage.isPending}>Complete request</Button></>}
            </section>}
          </>}
          {canManageKnowledge(user) && <TicketKnowledgeLinks ticketType="service-requests" ticketId={selected.id} />}
          <section><h3 className="font-semibold">Activity</h3><div className="mt-3 space-y-3 border-l pl-4">{activity.length === 0 ? <p className="text-sm text-muted-foreground">No activity recorded yet.</p> : activity.map(entry => <div key={entry.id} className="relative"><span className="absolute -left-[21px] top-1 h-2 w-2 rounded-full bg-primary" /><p className="text-sm font-medium">{entry.action}</p><p className="text-sm text-muted-foreground">{entry.details}</p><p className="text-xs text-muted-foreground">{entry.actorName ?? "System"} · {appFormatDateTime(entry.createdAt)}</p></div>)}</div></section>
        </div>
      </>}
    </SheetContent></Sheet>
  </div>;
}
