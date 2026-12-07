import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Download, FileCheck2, FileSpreadsheet, ShieldAlert, ShieldCheck } from "lucide-react";
import Header from "@/components/layout/header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { createReportExportLink, exportToExcel, exportToPDF } from "@/lib/report-utils";
import { formatDateTime } from "@/lib/date-utils";

type OperationalRecord = { type: "incident" | "service_request"; label: string; href: string };
type Evidence = {
  articleId: string;
  title: string;
  version: string;
  status: string;
  href: string;
  operationalRecords: OperationalRecord[];
};
type Control = {
  framework: string;
  controlId: string;
  controlTitle: string;
  mappingCount: number;
  completedEvidenceCount: number;
  openReviewCount: number;
  evidenceCompleteness: number;
  status: "covered" | "open_review" | "evidence_gap";
  evidence: Evidence[];
};
type Framework = {
  framework: string;
  totalControls: number;
  coveredControls: number;
  openReviews: number;
  evidenceGaps: number;
  coveragePercent: number;
  mappedEvidenceCount: number;
  completeEvidenceCount: number;
  evidenceCompletenessPercent: number;
  statusCounts: Record<Control["status"], number>;
};
type ReportResponse = {
  frameworks: Framework[];
  controls: Control[];
  summary: {
    totalControls: number;
    coveredControls: number;
    openReviews: number;
    evidenceGaps: number;
    coveragePercent: number;
    mappedEvidenceCount: number;
    completeEvidenceCount: number;
    evidenceCompletenessPercent: number;
  };
};

const statusLabel: Record<Control["status"], string> = {
  covered: "Covered",
  open_review: "Open review",
  evidence_gap: "Evidence gap",
};

function StatusBadge({ status }: { status: Control["status"] }) {
  const variant = status === "covered" ? "default" : status === "open_review" ? "secondary" : "destructive";
  return <Badge variant={variant}>{statusLabel[status]}</Badge>;
}

export default function ComplianceControlCoverageReport() {
  const [framework, setFramework] = useState("all");
  const [status, setStatus] = useState("all");
  const [exportError, setExportError] = useState("");
  const { data, isLoading, isError } = useQuery<ReportResponse>({
    queryKey: ["/api/reports/compliance-control-coverage"],
    queryFn: async () => {
      const response = await fetch("/api/reports/compliance-control-coverage", { credentials: "include" });
      if (!response.ok) throw new Error("Unable to load compliance control coverage");
      return response.json();
    },
  });
  const frameworks = data?.frameworks ?? [];
  const controls = data?.controls ?? [];
  const filteredControls = useMemo(() => controls.filter(control =>
    (framework === "all" || control.framework === framework) &&
    (status === "all" || control.status === status),
  ), [controls, framework, status]);
  const coverageSummary = useMemo(() => {
    const coveredControls = filteredControls.filter(control => control.status === "covered").length;
    const openReviewControls = filteredControls.filter(control => control.status === "open_review").length;
    const evidenceGapControls = filteredControls.filter(control => control.status === "evidence_gap").length;
    const mappedEvidenceCount = filteredControls.reduce((total, control) => total + control.mappingCount, 0);
    const completeEvidenceCount = filteredControls.reduce((total, control) => total + control.completedEvidenceCount, 0);

    return {
      coveredControls,
      openReviewControls,
      evidenceGapControls,
      coveragePercent: filteredControls.length ? Math.round(coveredControls / filteredControls.length * 100) : 0,
      mappedEvidenceCount,
      completeEvidenceCount,
      evidenceCompletenessPercent: mappedEvidenceCount
        ? Math.round(completeEvidenceCount / mappedEvidenceCount * 100)
        : 0,
    };
  }, [filteredControls]);

  const exportRows = useMemo(() => filteredControls.flatMap(control => {
    const operationalRecords = control.evidence.flatMap(item => item.operationalRecords);
    const rowCount = Math.max(control.evidence.length, operationalRecords.length, 1);
    return Array.from({ length: rowCount }, (_, index) => {
      const evidence = control.evidence[index];
      const record = operationalRecords[index];
      return {
        framework: control.framework,
        controlId: control.controlId,
        controlTitle: control.controlTitle,
        status: statusLabel[control.status],
        mappingCount: control.mappingCount,
        completedEvidenceCount: control.completedEvidenceCount,
        openReviewCount: control.openReviewCount,
        evidenceCompleteness: `${control.evidenceCompleteness}%`,
        evidenceReferences: evidence
          ? createReportExportLink(
            `${evidence.articleId} · ${evidence.title} · v${evidence.version} · ${evidence.status.replaceAll("_", " ")}`,
            evidence.href,
          )
          : control.evidence.length === 0 ? "None mapped" : "",
        linkedOperationalRecords: record
          ? createReportExportLink(
            `${record.type === "incident" ? "Incident" : "Service request"}: ${record.label}`,
            record.href,
          )
          : operationalRecords.length === 0 ? "None linked" : "",
      };
    });
  }), [filteredControls]);

  const exportFilters = useMemo(() => [
    { label: "Framework", value: framework === "all" ? "All frameworks" : framework },
    { label: "Control status", value: status === "all" ? "All statuses" : statusLabel[status as Control["status"]] ?? status },
    { label: "Generated", value: formatDateTime(new Date()) },
    { label: "Controls in selection", value: String(filteredControls.length) },
    { label: "Covered controls", value: String(coverageSummary.coveredControls) },
    { label: "Open review controls", value: String(coverageSummary.openReviewControls) },
    { label: "Evidence gap controls", value: String(coverageSummary.evidenceGapControls) },
    { label: "Coverage", value: `${coverageSummary.coveragePercent}%` },
    {
      label: "Evidence completeness",
      value: `${coverageSummary.evidenceCompletenessPercent}% (${coverageSummary.completeEvidenceCount}/${coverageSummary.mappedEvidenceCount})`,
    },
  ], [coverageSummary, filteredControls.length, framework, status]);

  const handleExportExcel = async () => {
    setExportError("");
    try {
      await exportToExcel(exportRows, [
        { header: "Framework", key: "framework", width: 22 },
        { header: "Control ID", key: "controlId", width: 16 },
        { header: "Control", key: "controlTitle", width: 32 },
        { header: "Status", key: "status", width: 16 },
        { header: "Mapped evidence", key: "mappingCount", width: 16 },
        { header: "Current published evidence", key: "completedEvidenceCount", width: 24 },
        { header: "Open reviews", key: "openReviewCount", width: 14 },
        { header: "Evidence completeness", key: "evidenceCompleteness", width: 22 },
        { header: "Evidence references", key: "evidenceReferences", width: 54 },
        { header: "Linked operational records", key: "linkedOperationalRecords", width: 38 },
      ], "compliance-control-coverage", exportFilters);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "Unable to export control coverage.");
    }
  };

  const handleExportPDF = () => {
    setExportError("");
    try {
      exportToPDF(
        exportRows.map(row => [
          row.framework, row.controlId, row.controlTitle, row.status,
          row.mappingCount, row.completedEvidenceCount, row.openReviewCount,
          row.evidenceCompleteness, row.evidenceReferences, row.linkedOperationalRecords,
        ]),
        [
          "Framework", "Control ID", "Control", "Status", "Mapped evidence",
          "Current published evidence", "Open reviews", "Evidence completeness",
          "Evidence references", "Linked operational records",
        ],
        "Audit Evidence Coverage by Control",
        "compliance-control-coverage",
        "landscape",
        exportFilters,
      );
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "Unable to export control coverage.");
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      <Header title="Audit Evidence Coverage by Control" description="Framework coverage, mapped evidence, and open control reviews" showSearch={false} showAddButton={false} />
      <main className="flex-1 space-y-6 p-4 md:p-6">
        <section aria-label="Control coverage summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><ShieldCheck className="h-4 w-4 text-emerald-600" />Control coverage</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : `${data?.summary.coveragePercent ?? 0}%`}</p><p className="text-xs text-muted-foreground">{data?.summary.coveredControls ?? 0} covered of {data?.summary.totalControls ?? 0} framework controls</p></CardContent></Card>
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><FileCheck2 className="h-4 w-4 text-blue-600" />Evidence completeness</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : `${data?.summary.evidenceCompletenessPercent ?? 0}%`}</p><p className="text-xs text-muted-foreground">{data?.summary.completeEvidenceCount ?? 0} current published of {data?.summary.mappedEvidenceCount ?? 0} mapped evidence records</p></CardContent></Card>
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><FileCheck2 className="h-4 w-4 text-blue-600" />Framework controls</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : data?.summary.totalControls ?? 0}</p><p className="text-xs text-muted-foreground">Across {frameworks.length} frameworks</p></CardContent></Card>
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><ShieldAlert className="h-4 w-4 text-amber-600" />Open reviews</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : data?.summary.openReviews ?? 0}</p><p className="text-xs text-muted-foreground">Mapped evidence awaiting review</p></CardContent></Card>
          <Card><CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-sm"><ShieldAlert className="h-4 w-4 text-rose-600" />Evidence gaps</CardTitle></CardHeader><CardContent><p className="text-2xl font-semibold">{isLoading ? "—" : data?.summary.evidenceGaps ?? 0}</p><p className="text-xs text-muted-foreground">Controls without current published evidence</p></CardContent></Card>
        </section>

        {isError ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">Compliance control coverage could not be loaded. Try again.</p> : null}

        {frameworks.length > 0 && <section aria-label="Coverage by framework" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {frameworks.map(item => <Card key={item.framework}>
            <CardHeader className="pb-2"><CardTitle className="text-base">{item.framework}</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Coverage</span><span className="font-medium">{item.coveragePercent}% ({item.coveredControls}/{item.totalControls})</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Evidence completeness</span><span className="font-medium">{item.evidenceCompletenessPercent}% ({item.completeEvidenceCount}/{item.mappedEvidenceCount})</span></div>
              <div className="flex flex-wrap gap-2"><Badge variant="outline">{item.statusCounts.covered} covered</Badge><Badge variant="secondary">{item.statusCounts.open_review} open review</Badge><Badge variant="destructive">{item.evidenceGaps} gaps</Badge></div>
            </CardContent>
          </Card>)}
        </section>}

        <section aria-label="Control filters" className="flex flex-wrap items-end gap-3 rounded-xl border bg-white p-4">
          <label className="grid gap-1 text-sm font-medium">Framework
            <select aria-label="Framework" className="h-10 min-w-48 rounded-md border bg-background px-3 text-sm" value={framework} onChange={event => setFramework(event.target.value)}>
              <option value="all">All frameworks</option>
              {frameworks.map(item => <option key={item.framework} value={item.framework}>{item.framework}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm font-medium">Control status
            <select aria-label="Control status" className="h-10 min-w-44 rounded-md border bg-background px-3 text-sm" value={status} onChange={event => setStatus(event.target.value)}>
              <option value="all">All statuses</option>
              {Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <Badge variant="outline" className="ml-auto">{filteredControls.length} controls</Badge>
          <Button variant="outline" onClick={() => void handleExportExcel()} disabled={isLoading || !filteredControls.length} aria-label="Export filtered control coverage to Excel">
            <FileSpreadsheet className="mr-2 h-4 w-4" />Excel
          </Button>
          <Button variant="outline" onClick={handleExportPDF} disabled={isLoading || !filteredControls.length} aria-label="Export filtered control coverage to PDF">
            <Download className="mr-2 h-4 w-4" />PDF
          </Button>
        </section>
        {exportError ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{exportError}</p> : null}

        <Card>
          <CardContent className="overflow-x-auto p-0">
            {isLoading ? <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">Loading control coverage…</div>
              : !filteredControls.length ? <div className="flex h-40 flex-col items-center justify-center gap-1 px-4 text-center text-sm text-muted-foreground">
                <p>No framework controls are available for this selection.</p>
                <p>Control totals include active catalog controls, including those without evidence mappings.</p>
              </div>
                : <Table>
                  <TableHeader><TableRow><TableHead>Framework / control</TableHead><TableHead>Status</TableHead><TableHead>Evidence completeness</TableHead><TableHead>Mapped evidence</TableHead><TableHead>Linked operational records</TableHead></TableRow></TableHeader>
                  <TableBody>{filteredControls.map(control => <TableRow key={`${control.framework}-${control.controlId}`}>
                    <TableCell className="min-w-52"><p className="font-medium">{control.framework} · {control.controlId}</p><p className="text-sm text-muted-foreground">{control.controlTitle}</p></TableCell>
                    <TableCell><StatusBadge status={control.status} />{control.openReviewCount > 0 && <p className="mt-1 text-xs text-muted-foreground">{control.openReviewCount} awaiting review</p>}</TableCell>
                    <TableCell>{control.evidenceCompleteness}%<p className="text-xs text-muted-foreground">{control.completedEvidenceCount} current published of {control.mappingCount} mappings</p></TableCell>
                    <TableCell className="min-w-56">{control.mappingCount === 0 ? <span className="text-sm font-medium text-rose-700">No evidence mapped</span> : control.evidence.length ? <ul className="space-y-1">{control.evidence.map((item, index) => <li key={`${item.articleId}-${item.version}-${index}`}>
                      <Link href={item.href} className="font-medium text-blue-700 underline-offset-4 hover:underline">{item.title}</Link>
                      <span className="ml-1 text-xs text-muted-foreground">v{item.version} · {item.status.replaceAll("_", " ")}</span>
                    </li>)}</ul> : <span className="text-sm text-muted-foreground">No readable evidence is published.</span>}</TableCell>
                    <TableCell className="min-w-48">{control.evidence.flatMap(item => item.operationalRecords.map(record => ({ ...record, articleId: item.articleId }))).length
                      ? <ul className="space-y-1">{control.evidence.flatMap(item => item.operationalRecords.map(record => ({ ...record, articleId: item.articleId }))).map((record, index) => <li key={`${record.articleId}-${record.type}-${record.label}-${index}`}>
                        <Link href={record.href} className="text-blue-700 underline-offset-4 hover:underline">{record.label}</Link><span className="ml-1 text-xs text-muted-foreground">{record.type === "incident" ? "Incident" : "Service request"}</span>
                      </li>)}</ul> : <span className="text-sm text-muted-foreground">None linked</span>}</TableCell>
                  </TableRow>)}</TableBody>
                </Table>}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
