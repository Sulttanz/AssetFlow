import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileSpreadsheet, PackageCheck, ShieldCheck, Timer } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Header from "@/components/layout/header";
import { exportToExcel, exportToPDF } from "@/lib/report-utils";

interface FulfillmentGroup {
  catalogItemId: string | null;
  catalogItemName: string;
  status: string;
  approvalOutcome: string;
  requestCount: number;
  completedCount: number;
  averageFulfillmentHours: number | null;
  eligibleSlaCount: number;
  metSlaCount: number;
  breachedSlaCount: number;
  slaComplianceRate: number | null;
}

interface CatalogOption {
  id: string;
  name: string;
}

interface ReportResponse {
  groups: FulfillmentGroup[];
  catalogOptions: CatalogOption[];
}

const statusOptions = [
  "Submitted", "Pending Approval", "Approved", "Fulfilling", "In Procurement",
  "Ready for Delivery", "Completed", "Rejected", "Cancelled",
];

function displayHours(hours: number | null) {
  if (hours == null) return "—";
  if (hours >= 24) return `${(hours / 24).toFixed(1)} days`;
  return `${hours.toFixed(1)} hours`;
}

function displayRate(rate: number | null) {
  return rate == null ? "—" : `${rate.toFixed(1)}%`;
}

export default function ServiceCatalogFulfillmentReport() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [catalogItemId, setCatalogItemId] = useState("all");
  const [status, setStatus] = useState("all");
  const [approvalOutcome, setApprovalOutcome] = useState("all");
  const params = useMemo(() => {
    const query = new URLSearchParams();
    if (from) query.set("from", from);
    if (to) query.set("to", to);
    if (catalogItemId !== "all") query.set("catalogItemId", catalogItemId);
    if (status !== "all") query.set("status", status);
    if (approvalOutcome !== "all") query.set("approvalOutcome", approvalOutcome);
    return query.toString();
  }, [from, to, catalogItemId, status, approvalOutcome]);

  const { data, isLoading, isError } = useQuery<ReportResponse>({
    queryKey: ["/api/reports/service-catalog-fulfillment", params],
    queryFn: async () => {
      const response = await fetch(`/api/reports/service-catalog-fulfillment${params ? `?${params}` : ""}`, {
        credentials: "include",
      });
      if (!response.ok) throw new Error("Unable to load the service catalog report");
      return response.json();
    },
  });

  const groups = data?.groups ?? [];
  const summary = useMemo(() => {
    const requestCount = groups.reduce((total, row) => total + row.requestCount, 0);
    const completedCount = groups.reduce((total, row) => total + row.completedCount, 0);
    const completedHours = groups.reduce((total, row) =>
      total + (row.averageFulfillmentHours == null ? 0 : row.averageFulfillmentHours * row.completedCount), 0);
    const eligibleSlaCount = groups.reduce((total, row) => total + row.eligibleSlaCount, 0);
    const metSlaCount = groups.reduce((total, row) => total + row.metSlaCount, 0);
    const breachedSlaCount = groups.reduce((total, row) => total + row.breachedSlaCount, 0);
    return {
      requestCount,
      completedCount,
      averageFulfillmentHours: completedCount ? completedHours / completedCount : null,
      slaComplianceRate: eligibleSlaCount ? metSlaCount / eligibleSlaCount * 100 : null,
      breachedSlaCount,
    };
  }, [groups]);

  const clearFilters = () => {
    setFrom("");
    setTo("");
    setCatalogItemId("all");
    setStatus("all");
    setApprovalOutcome("all");
  };

  const exportExcel = async () => {
    if (!groups.length) return;
    await exportToExcel(groups.map(row => ({
      catalogItem: row.catalogItemName,
      status: row.status,
      approvalOutcome: row.approvalOutcome,
      requestCount: row.requestCount,
      completedCount: row.completedCount,
      averageFulfillment: displayHours(row.averageFulfillmentHours),
      slaCompliance: displayRate(row.slaComplianceRate),
      slaMet: row.metSlaCount,
      slaEligible: row.eligibleSlaCount,
      breached: row.breachedSlaCount,
    })), [
      { header: "Catalog Item", key: "catalogItem", width: 28 },
      { header: "Fulfillment Status", key: "status", width: 20 },
      { header: "Approval Outcome", key: "approvalOutcome", width: 20 },
      { header: "Requests", key: "requestCount", width: 12 },
      { header: "Completed", key: "completedCount", width: 12 },
      { header: "Average Fulfillment", key: "averageFulfillment", width: 20 },
      { header: "SLA Compliance", key: "slaCompliance", width: 16 },
      { header: "SLA Met", key: "slaMet", width: 12 },
      { header: "SLA Eligible", key: "slaEligible", width: 14 },
      { header: "SLA Breaches", key: "breached", width: 14 },
    ], "service-catalog-fulfillment-report");
  };

  const exportPdf = () => {
    if (!groups.length) return;
    exportToPDF(groups.map(row => [
      row.catalogItemName,
      row.status,
      row.approvalOutcome,
      String(row.requestCount),
      String(row.completedCount),
      displayHours(row.averageFulfillmentHours),
      displayRate(row.slaComplianceRate),
      `${row.metSlaCount}/${row.eligibleSlaCount}`,
      String(row.breachedSlaCount),
    ]), [
      "Catalog Item", "Fulfillment Status", "Approval Outcome", "Requests",
      "Completed", "Avg. Fulfillment", "SLA Compliance", "SLA Met / Eligible", "SLA Breaches",
    ], "Service Catalog Fulfillment & SLA Report", "service-catalog-fulfillment-report", "landscape");
  };

  return (
    <div className="flex min-h-screen flex-col">
      <Header title="Service Catalog Fulfillment & SLA" description="Request volumes, approval outcomes, fulfillment time, and SLA compliance" />
      <main className="flex-1 space-y-6 p-4 md:p-6">
        <section aria-label="Report filters" className="flex flex-wrap items-end gap-3 rounded-xl border bg-white p-4">
          <label className="grid gap-1 text-sm font-medium">Created from
            <Input aria-label="Created from" type="date" value={from} onChange={event => setFrom(event.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">Created through
            <Input aria-label="Created through" type="date" value={to} onChange={event => setTo(event.target.value)} />
          </label>
          <label className="grid gap-1 text-sm font-medium">Catalog item
            <select aria-label="Catalog item" className="h-10 min-w-48 rounded-md border bg-background px-3 text-sm"
              value={catalogItemId} onChange={event => setCatalogItemId(event.target.value)}>
              <option value="all">All catalog items</option>
              {(data?.catalogOptions ?? []).map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">Fulfillment status
            <select aria-label="Fulfillment status" className="h-10 min-w-44 rounded-md border bg-background px-3 text-sm"
              value={status} onChange={event => setStatus(event.target.value)}>
              <option value="all">All statuses</option>
              {statusOptions.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">Approval outcome
            <select aria-label="Approval outcome" className="h-10 min-w-40 rounded-md border bg-background px-3 text-sm"
              value={approvalOutcome} onChange={event => setApprovalOutcome(event.target.value)}>
              <option value="all">All outcomes</option>
              {["Pending", "Approved", "Rejected", "Not Required"].map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <Button variant="ghost" onClick={clearFilters} disabled={!from && !to && catalogItemId === "all" && status === "all" && approvalOutcome === "all"}>
            Clear filters
          </Button>
          <div className="ml-auto flex gap-2">
            <Button variant="outline" onClick={exportExcel} disabled={!groups.length || isLoading}>
              <FileSpreadsheet className="mr-2 h-4 w-4" />Excel
            </Button>
            <Button variant="outline" onClick={exportPdf} disabled={!groups.length || isLoading}>
              <Download className="mr-2 h-4 w-4" />PDF
            </Button>
          </div>
        </section>

        {isError ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">The service catalog report could not be loaded. Try again.</p> : null}

        <section aria-label="Filtered report summary" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><PackageCheck className="h-4 w-4 text-blue-600" />Requests</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : summary.requestCount}</p><p className="text-xs text-muted-foreground">{summary.completedCount} completed</p></CardContent></Card>
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><Timer className="h-4 w-4 text-purple-600" />Average fulfillment</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : displayHours(summary.averageFulfillmentHours)}</p><p className="text-xs text-muted-foreground">Based on persisted completion times</p></CardContent></Card>
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><ShieldCheck className="h-4 w-4 text-green-600" />SLA compliance</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : displayRate(summary.slaComplianceRate)}</p><p className="text-xs text-muted-foreground">Completed on time / eligible requests</p></CardContent></Card>
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><Timer className="h-4 w-4 text-red-600" />SLA breaches</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : summary.breachedSlaCount}</p><p className="text-xs text-muted-foreground">Late completions and overdue open requests</p></CardContent></Card>
        </section>

        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <p>Counts are grouped by catalog item, fulfillment status, and approval outcome. Date filters use request creation date.</p>
          <Badge variant="outline">{groups.length} groups</Badge>
        </div>
        <Card>
          <CardContent className="overflow-x-auto p-0">
            {isLoading ? <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">Loading service catalog report…</div>
              : groups.length === 0 ? <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">No service requests match these filters.</div>
                : <Table>
                  <TableHeader><TableRow>
                    <TableHead>Catalog item</TableHead><TableHead>Fulfillment status</TableHead><TableHead>Approval outcome</TableHead>
                    <TableHead className="text-right">Requests</TableHead><TableHead className="text-right">Completed</TableHead>
                    <TableHead>Avg. fulfillment</TableHead><TableHead>SLA compliance</TableHead><TableHead className="text-right">Breaches</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>{groups.map(row => <TableRow key={`${row.catalogItemId ?? "none"}-${row.status}-${row.approvalOutcome}`}>
                    <TableCell className="font-medium">{row.catalogItemName}</TableCell><TableCell>{row.status}</TableCell>
                    <TableCell>{row.approvalOutcome}</TableCell><TableCell className="text-right">{row.requestCount}</TableCell>
                    <TableCell className="text-right">{row.completedCount}</TableCell><TableCell>{displayHours(row.averageFulfillmentHours)}</TableCell>
                    <TableCell>{displayRate(row.slaComplianceRate)} <span className="text-xs text-muted-foreground">({row.metSlaCount}/{row.eligibleSlaCount})</span></TableCell>
                    <TableCell className="text-right">{row.breachedSlaCount}</TableCell>
                  </TableRow>)}</TableBody>
                </Table>}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
