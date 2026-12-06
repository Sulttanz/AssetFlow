import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BriefcaseBusiness, CalendarClock, ChartNoAxesCombined, Download, ShieldAlert } from "lucide-react";
import { useLocation } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { projectApi } from "@/lib/project-management-api";
import { exportProjectGovernanceReport, type ProjectGovernanceView } from "@/lib/project-governance-export";
import { formatDateDisplay } from "@shared/date-format";

interface ProjectReport {
  projectId: string;
  title: string;
  budget: number;
  actualSpend: number;
  startDate: string;
  targetEndDate: string;
  baseline: null | {
    versionNumber: string;
    approvedAt: string;
    baselineBudget: number;
    baselineStartDate: string;
    baselineTargetEndDate: string;
    budgetVariance: number;
    budgetChange: number;
    forecastEndDate: string;
    scheduleVarianceDays: number;
  };
  baselineComparisons: Array<{
    versionNumber: string;
    approvedAt: string;
    baselineBudget: number;
    baselineStartDate: string;
    baselineTargetEndDate: string;
    budgetVariance: number;
    budgetChange: number;
    scheduleVarianceDays: number;
  }>;
  tasks: { total: number; completed: number; byStatus: Record<string, number> };
  milestones: { total: number; completed: number; byStatus: Record<string, number> };
  risks: {
    total: number;
    inherentHeatmap: number[][];
    residualHeatmap: number[][];
    details: Array<{
      title: string;
      category: string;
      status: string;
      inherentProbability: number;
      inherentImpact: number;
      inherentScore: number;
      residualProbability: number;
      residualImpact: number;
      residualScore: number;
      residualAssessed: boolean;
    }>;
    completedReviews: Array<{
      riskId: string;
      riskTitle: string;
      reviewerName: string;
      completedAt: string;
      inherentProbability: number;
      inherentImpact: number;
      inherentScore: number;
      residualProbability: number | null;
      residualImpact: number | null;
      residualScore: number | null;
      residualAssessed: boolean;
    }>;
  };
}

const reportViews: Record<string, { title: string; description: string; icon: typeof CalendarClock }> = {
  "/reports/project-variance": {
    title: "Schedule & Budget Variance",
    description: "Compare recorded spend and forecast dates with each project’s approved baseline versions.",
    icon: CalendarClock,
  },
  "/reports/project-velocity": {
    title: "Task & Milestone Velocity",
    description: "Review completed work and current status totals for project tasks and milestones.",
    icon: ChartNoAxesCombined,
  },
  "/reports/risk-heatmap": {
    title: "PMI RMP Risk Heatmap",
    description: "Compare inherent exposure with residual exposure after mitigation.",
    icon: ShieldAlert,
  },
};

function money(value: number) {
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);
}

function signedMoney(value: number) {
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${money(Math.abs(value))}`;
}

function formatDate(value: string) {
  return formatDateDisplay(value);
}

function ReportHeader({ title, description, icon: Icon }: { title: string; description: string; icon: typeof CalendarClock }) {
  return (
    <header>
      <div className="mb-2 flex items-center gap-2 text-blue-700"><BriefcaseBusiness className="h-5 w-5" /><span className="text-sm font-medium">Project delivery reporting</span></div>
      <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-semibold tracking-tight text-[#0F172A] md:text-3xl">{title}</h1><Icon className="h-5 w-5 text-blue-700" /></div>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{description}</p>
    </header>
  );
}

function ProjectPicker({ projects, selectedId, onChange }: {
  projects: Array<{ projectId: string; title: string }>;
  selectedId: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="w-full max-w-md space-y-1.5">
      <Label htmlFor="governance-project">Project</Label>
      <select
        id="governance-project"
        className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        value={selectedId}
        onChange={event => onChange(event.target.value)}
      >
        <option value="">All accessible projects</option>
        {projects.map(project => <option key={project.projectId} value={project.projectId}>{project.title}</option>)}
      </select>
    </div>
  );
}

function VarianceReport({ projects }: { projects: ProjectReport[] }) {
  return (
    <>
      <Card className="border-slate-200 bg-white shadow-sm">
        <CardHeader className="pb-3"><CardTitle className="text-base">Latest approved baseline</CardTitle><CardDescription>Positive schedule variance means the forecast is earlier than the approved date. Positive budget remaining means spend is under the approved budget.</CardDescription></CardHeader>
        <CardContent>
          <div className="hidden overflow-x-auto md:block">
            <Table>
              <TableHeader><TableRow><TableHead>Project</TableHead><TableHead>Baseline</TableHead><TableHead className="text-right">Approved budget</TableHead><TableHead className="text-right">Current budget</TableHead><TableHead className="text-right">Actual spend</TableHead><TableHead className="text-right">Budget remaining</TableHead><TableHead>Baseline schedule</TableHead><TableHead>Current forecast</TableHead><TableHead className="text-right">Schedule variance</TableHead></TableRow></TableHeader>
              <TableBody>{projects.map(project => (
                <TableRow key={project.projectId}>
                  <TableCell className="font-medium">{project.title}</TableCell>
                  {project.baseline ? <>
                    <TableCell><Badge variant="outline">{project.baseline.versionNumber}</Badge></TableCell>
                    <TableCell className="text-right tabular-nums">{money(project.baseline.baselineBudget)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(project.budget)} <span className="block text-xs text-muted-foreground">{signedMoney(project.baseline.budgetChange)} vs baseline</span></TableCell>
                    <TableCell className="text-right tabular-nums">{money(project.actualSpend)}</TableCell>
                    <TableCell className={`text-right tabular-nums ${project.baseline.budgetVariance < 0 ? "text-rose-700" : "text-emerald-700"}`}>{signedMoney(project.baseline.budgetVariance)}</TableCell>
                    <TableCell>{formatDate(project.baseline.baselineStartDate)} – {formatDate(project.baseline.baselineTargetEndDate)}</TableCell>
                    <TableCell>{formatDate(project.startDate)} – {formatDate(project.baseline.forecastEndDate)}</TableCell>
                    <TableCell className={`text-right tabular-nums ${project.baseline.scheduleVarianceDays < 0 ? "text-rose-700" : "text-emerald-700"}`}>{project.baseline.scheduleVarianceDays > 0 ? "+" : ""}{project.baseline.scheduleVarianceDays} days</TableCell>
                  </> : <TableCell colSpan={8} className="text-muted-foreground">No approved baseline is available for comparison.</TableCell>}
                </TableRow>
              ))}
              {!projects.length && <TableRow><TableCell colSpan={9} className="py-10 text-center text-muted-foreground">No accessible projects are available for this report.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
          <div className="space-y-3 md:hidden">{projects.map(project => (
            <article key={project.projectId} className="space-y-2 rounded-lg border border-slate-200 p-3">
              <div className="flex items-center justify-between gap-2"><h3 className="font-medium">{project.title}</h3>{project.baseline && <Badge variant="outline">{project.baseline.versionNumber}</Badge>}</div>
              {project.baseline ? <div className="grid grid-cols-2 gap-2 text-sm">
                <span className="text-muted-foreground">Approved budget</span><span className="text-right">{money(project.baseline.baselineBudget)}</span>
                <span className="text-muted-foreground">Current budget</span><span className="text-right">{money(project.budget)} ({signedMoney(project.baseline.budgetChange)} vs baseline)</span>
                <span className="text-muted-foreground">Actual spend</span><span className="text-right">{money(project.actualSpend)}</span>
                <span className="text-muted-foreground">Budget remaining</span><span className="text-right">{signedMoney(project.baseline.budgetVariance)}</span>
                <span className="text-muted-foreground">Baseline schedule</span><span className="text-right">{formatDate(project.baseline.baselineStartDate)} – {formatDate(project.baseline.baselineTargetEndDate)}</span>
                <span className="text-muted-foreground">Current schedule</span><span className="text-right">{formatDate(project.startDate)} – {formatDate(project.baseline.forecastEndDate)}</span>
                <span className="text-muted-foreground">Schedule variance</span><span className="text-right">{project.baseline.scheduleVarianceDays > 0 ? "+" : ""}{project.baseline.scheduleVarianceDays} days</span>
              </div> : <p className="text-sm text-muted-foreground">No approved baseline is available for comparison.</p>}
            </article>
          ))}{!projects.length && <p className="py-8 text-center text-sm text-muted-foreground">No accessible projects are available for this report.</p>}</div>
        </CardContent>
      </Card>
      <Card className="border-slate-200 bg-white shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Delivery against approved baseline history</CardTitle>
          <CardDescription>Each row compares current actual spend and forecast with the approved version shown. Positive budget remaining means spend is under that version’s budget; positive schedule variance means the forecast is earlier than its target date.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="hidden overflow-x-auto md:block">
            <Table>
              <TableHeader><TableRow><TableHead>Project</TableHead><TableHead>Approved version</TableHead><TableHead>Approved on</TableHead><TableHead className="text-right">Approved budget</TableHead><TableHead className="text-right">Budget remaining</TableHead><TableHead className="text-right">Current budget change</TableHead><TableHead>Approved schedule</TableHead><TableHead className="text-right">Schedule variance</TableHead></TableRow></TableHeader>
              <TableBody>{projects.flatMap(project => project.baselineComparisons.map(comparison => (
                <TableRow key={`${project.projectId}-${comparison.versionNumber}`}>
                  <TableCell className="font-medium">{project.title}</TableCell>
                  <TableCell><Badge variant="outline">{comparison.versionNumber}</Badge></TableCell>
                  <TableCell>{formatDate(comparison.approvedAt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(comparison.baselineBudget)}</TableCell>
                  <TableCell className={`text-right tabular-nums ${comparison.budgetVariance < 0 ? "text-rose-700" : "text-emerald-700"}`}>{signedMoney(comparison.budgetVariance)}</TableCell>
                  <TableCell className="text-right tabular-nums">{signedMoney(comparison.budgetChange)}</TableCell>
                  <TableCell>{formatDate(comparison.baselineStartDate)} – {formatDate(comparison.baselineTargetEndDate)}</TableCell>
                  <TableCell className={`text-right tabular-nums ${comparison.scheduleVarianceDays < 0 ? "text-rose-700" : "text-emerald-700"}`}>{comparison.scheduleVarianceDays > 0 ? "+" : ""}{comparison.scheduleVarianceDays} days</TableCell>
                </TableRow>
              )))}
              {!projects.some(project => project.baselineComparisons.length > 0) && <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">No approved baseline versions are available for comparison.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
          <div className="space-y-3 md:hidden">{projects.map(project => (
            <article key={project.projectId} className="space-y-3 rounded-lg border border-slate-200 p-3">
              <h3 className="font-medium">{project.title}</h3>
              {project.baselineComparisons.map(comparison => (
                <div key={comparison.versionNumber} className="space-y-2 border-t border-slate-100 pt-3 text-sm">
                  <div className="flex items-center justify-between gap-2"><span className="text-muted-foreground">Approved version</span><Badge variant="outline">{comparison.versionNumber}</Badge></div>
                  <div className="grid grid-cols-2 gap-2">
                    <span className="text-muted-foreground">Approved on</span><span className="text-right">{formatDate(comparison.approvedAt)}</span>
                    <span className="text-muted-foreground">Approved budget</span><span className="text-right">{money(comparison.baselineBudget)}</span>
                    <span className="text-muted-foreground">Budget remaining</span><span className="text-right">{signedMoney(comparison.budgetVariance)}</span>
                    <span className="text-muted-foreground">Current budget change</span><span className="text-right">{signedMoney(comparison.budgetChange)}</span>
                    <span className="text-muted-foreground">Approved schedule</span><span className="text-right">{formatDate(comparison.baselineStartDate)} – {formatDate(comparison.baselineTargetEndDate)}</span>
                    <span className="text-muted-foreground">Schedule variance</span><span className="text-right">{comparison.scheduleVarianceDays > 0 ? "+" : ""}{comparison.scheduleVarianceDays} days</span>
                  </div>
                </div>
              ))}
              {!project.baselineComparisons.length && <p className="text-sm text-muted-foreground">No approved baseline versions are available for comparison.</p>}
            </article>
          ))}{!projects.length && <p className="py-8 text-center text-sm text-muted-foreground">No accessible projects are available for this report.</p>}</div>
        </CardContent>
      </Card>
    </>
  );
}

function ThroughputReport({ projects }: { projects: ProjectReport[] }) {
  const totalTasks = projects.reduce((total, project) => total + project.tasks.total, 0);
  const completedTasks = projects.reduce((total, project) => total + project.tasks.completed, 0);
  const totalMilestones = projects.reduce((total, project) => total + project.milestones.total, 0);
  const completedMilestones = projects.reduce((total, project) => total + project.milestones.completed, 0);
  return (
    <>
      <Card className="border-slate-200 bg-white shadow-sm"><CardContent className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
        <div><p className="text-xs text-muted-foreground">Tasks completed</p><p className="text-xl font-semibold">{completedTasks} / {totalTasks}</p></div>
        <div><p className="text-xs text-muted-foreground">Task completion</p><p className="text-xl font-semibold">{totalTasks ? Math.round(completedTasks / totalTasks * 100) : 0}%</p></div>
        <div><p className="text-xs text-muted-foreground">Milestones completed</p><p className="text-xl font-semibold">{completedMilestones} / {totalMilestones}</p></div>
        <div><p className="text-xs text-muted-foreground">Milestone completion</p><p className="text-xl font-semibold">{totalMilestones ? Math.round(completedMilestones / totalMilestones * 100) : 0}%</p></div>
      </CardContent></Card>
      <Card className="border-slate-200 bg-white shadow-sm">
        <CardHeader className="pb-3"><CardTitle className="text-base">Work status by project</CardTitle></CardHeader>
        <CardContent><div className="overflow-x-auto"><Table>
          <TableHeader><TableRow><TableHead>Project</TableHead><TableHead>Task status</TableHead><TableHead className="text-right">Tasks complete</TableHead><TableHead>Milestone status</TableHead><TableHead className="text-right">Milestones complete</TableHead></TableRow></TableHeader>
          <TableBody>{projects.map(project => (
            <TableRow key={project.projectId}>
              <TableCell className="font-medium">{project.title}</TableCell>
              <TableCell>{statusSummary(project.tasks.byStatus)}</TableCell>
              <TableCell className="text-right tabular-nums">{project.tasks.completed} / {project.tasks.total}</TableCell>
              <TableCell>{statusSummary(project.milestones.byStatus)}</TableCell>
              <TableCell className="text-right tabular-nums">{project.milestones.completed} / {project.milestones.total}</TableCell>
            </TableRow>
          ))}
          {!projects.length && <TableRow><TableCell colSpan={5} className="py-10 text-center text-muted-foreground">No accessible projects are available for this report.</TableCell></TableRow>}
          </TableBody>
        </Table></div></CardContent>
      </Card>
    </>
  );
}

function statusSummary(statuses: Record<string, number>) {
  const entries = Object.entries(statuses);
  return entries.length ? entries.map(([status, count]) => `${status}: ${count}`).join(" · ") : <span className="text-muted-foreground">No work recorded</span>;
}

function Heatmap({ title, cells }: { title: string; cells: number[][] }) {
  const max = Math.max(1, ...cells.flat());
  return (
    <div className="min-w-0">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <div className="grid grid-cols-[auto_repeat(5,minmax(2rem,1fr))] gap-1 text-center text-xs">
        <span className="flex items-center justify-center text-muted-foreground">P × I</span>
        {[1, 2, 3, 4, 5].map(impact => <span key={impact} className="pb-1 text-muted-foreground">{impact}</span>)}
        {[5, 4, 3, 2, 1].map(probability => <div key={probability} className="contents">
          <span className="flex items-center justify-center pr-1 text-muted-foreground">{probability}</span>
          {[1, 2, 3, 4, 5].map(impact => {
            const value = cells[probability - 1]?.[impact - 1] ?? 0;
            const intensity = value / max;
            return <span key={`${probability}-${impact}`} title={`Probability ${probability}, impact ${impact}: ${value} risks`}
              className="flex aspect-square min-h-8 items-center justify-center rounded border text-xs tabular-nums"
              style={{
                backgroundColor: value ? `rgba(220, 38, 38, ${0.12 + intensity * 0.58})` : "#f8fafc",
                borderColor: value ? "rgba(185, 28, 28, 0.35)" : "#e2e8f0",
                color: intensity > 0.55 ? "white" : "#334155",
              }}>{value}</span>;
          })}
        </div>)}
      </div>
      <p className="mt-2 text-center text-xs text-muted-foreground">Impact (1–5) → · Probability (1–5) ↑</p>
    </div>
  );
}

function RiskReport({ projects }: { projects: ProjectReport[] }) {
  const totalRisks = projects.reduce((total, project) => total + project.risks.total, 0);
  const completedReviews = projects.flatMap(project => project.risks.completedReviews.map(review => ({
    ...review,
    projectTitle: project.title,
  })));
  const cells = useMemo(() => projects.reduce(({ inherent, residual }, project) => {
    for (let probability = 0; probability < 5; probability += 1) {
      for (let impact = 0; impact < 5; impact += 1) {
        inherent[probability][impact] += project.risks.inherentHeatmap[probability]?.[impact] ?? 0;
        residual[probability][impact] += project.risks.residualHeatmap[probability]?.[impact] ?? 0;
      }
    }
    return { inherent, residual };
  }, {
    inherent: Array.from({ length: 5 }, () => Array<number>(5).fill(0)),
    residual: Array.from({ length: 5 }, () => Array<number>(5).fill(0)),
  }), [projects]);
  const details = projects.flatMap(project => project.risks.details.map(risk => ({ ...risk, projectTitle: project.title })));
  return (
    <>
      <Card className="border-slate-200 bg-white shadow-sm">
        <CardHeader className="pb-3"><CardTitle className="text-base">Exposure comparison</CardTitle><CardDescription>{totalRisks} risks across {projects.length} {projects.length === 1 ? "project" : "projects"}. Risks without residual ratings are counted at their inherent exposure in the residual matrix.</CardDescription></CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          <Heatmap title="Inherent exposure" cells={cells.inherent} />
          <Heatmap title="Residual exposure" cells={cells.residual} />
        </CardContent>
      </Card>
      <Card className="border-slate-200 bg-white shadow-sm">
        <CardHeader className="pb-3"><CardTitle className="text-base">Risk register comparison</CardTitle></CardHeader>
        <CardContent><div className="overflow-x-auto"><Table>
          <TableHeader><TableRow><TableHead>Project / risk</TableHead><TableHead>Category</TableHead><TableHead>Inherent</TableHead><TableHead>Residual</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
          <TableBody>{details.map((risk, index) => <TableRow key={`${risk.projectTitle}-${risk.title}-${index}`}>
            <TableCell><span className="font-medium">{risk.title}</span><span className="block text-xs text-muted-foreground">{risk.projectTitle}</span></TableCell>
            <TableCell>{risk.category}</TableCell><TableCell>{risk.inherentProbability} × {risk.inherentImpact} = {risk.inherentScore}</TableCell>
            <TableCell>{risk.residualProbability} × {risk.residualImpact} = {risk.residualScore}{!risk.residualAssessed && <span className="block text-xs text-muted-foreground">Not assessed · using inherent</span>}</TableCell>
            <TableCell>{risk.status}</TableCell>
          </TableRow>)}
          {!details.length && <TableRow><TableCell colSpan={5} className="py-10 text-center text-muted-foreground">No project risks are recorded.</TableCell></TableRow>}
          </TableBody>
        </Table></div></CardContent>
      </Card>
      <Card className="border-slate-200 bg-white shadow-sm">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Completed risk reviews</CardTitle>
          <CardDescription>{completedReviews.length} completed review snapshots across {projects.length} {projects.length === 1 ? "project" : "projects"}. Exposure values are the values captured when each review was completed.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="hidden overflow-x-auto md:block">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Project / risk</TableHead><TableHead>Reviewer</TableHead><TableHead>Completed</TableHead>
                <TableHead>Inherent exposure</TableHead><TableHead className="text-right">Score</TableHead>
                <TableHead>Residual exposure</TableHead><TableHead className="text-right">Score</TableHead>
              </TableRow></TableHeader>
              <TableBody>{completedReviews.map((review, index) => <TableRow key={`${review.riskId}-${review.completedAt}-${index}`}>
                <TableCell><span className="font-medium">{review.riskTitle}</span><span className="block text-xs text-muted-foreground">{review.projectTitle}</span></TableCell>
                <TableCell>{review.reviewerName}</TableCell>
                <TableCell>{review.completedAt}</TableCell>
                <TableCell>{review.inherentProbability} × {review.inherentImpact}</TableCell>
                <TableCell className="text-right tabular-nums">{review.inherentScore}</TableCell>
                <TableCell>
                  {review.residualProbability ?? "—"} × {review.residualImpact ?? "—"}
                  {!review.residualAssessed && <span className="block text-xs text-muted-foreground">Not assessed</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums">{review.residualScore ?? "—"}</TableCell>
              </TableRow>)}
              {!completedReviews.length && <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No completed risk reviews are recorded.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
          <div className="space-y-3 md:hidden">{completedReviews.map((review, index) => (
            <article key={`${review.riskId}-${review.completedAt}-${index}`} className="space-y-2 rounded-lg border border-slate-200 p-3">
              <div><h3 className="font-medium">{review.riskTitle}</h3><p className="text-xs text-muted-foreground">{review.projectTitle}</p></div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <span className="text-muted-foreground">Reviewer</span><span className="text-right">{review.reviewerName}</span>
                <span className="text-muted-foreground">Completed</span><span className="text-right">{review.completedAt}</span>
                <span className="text-muted-foreground">Inherent</span><span className="text-right">{review.inherentProbability} × {review.inherentImpact} = {review.inherentScore}</span>
                <span className="text-muted-foreground">Residual</span><span className="text-right">
                  {review.residualProbability ?? "—"} × {review.residualImpact ?? "—"} = {review.residualScore ?? "—"}
                  {!review.residualAssessed && <span className="block text-xs text-muted-foreground">Not assessed</span>}
                </span>
              </div>
            </article>
          ))}{!completedReviews.length && <p className="py-8 text-center text-sm text-muted-foreground">No completed risk reviews are recorded.</p>}</div>
        </CardContent>
      </Card>
    </>
  );
}

export default function ProjectGovernanceReport() {
  const [location] = useLocation();
  const view = reportViews[location] ?? reportViews["/reports/project-variance"];
  const viewKey: ProjectGovernanceView = location === "/reports/project-velocity"
    ? "throughput"
    : location === "/reports/risk-heatmap" ? "risk" : "variance";
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const queryUrl = useMemo(() => `/api/reports/project-governance${selectedProjectId ? `?projectId=${encodeURIComponent(selectedProjectId)}` : ""}`, [selectedProjectId]);
  const query = useQuery<{ projects: ProjectReport[]; availableProjects: Array<{ projectId: string; title: string }>; generatedAt: string }>({
    queryKey: ["/api/reports/project-governance", queryUrl],
    queryFn: () => projectApi(queryUrl),
  });
  const projects = query.data?.projects ?? [];
  const Icon = view.icon;
  const exportReport = async () => {
    setIsExporting(true);
    setExportError("");
    try {
      await exportProjectGovernanceReport(viewKey, selectedProjectId);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "Failed to export project governance report.");
    } finally {
      setIsExporting(false);
    }
  };
  return (
    <main className="min-h-full space-y-5 bg-[#F8FAFC] p-4 md:p-6">
      <ReportHeader title={view.title} description={view.description} icon={Icon} />
      <div className="flex flex-wrap items-end gap-3">
        <ProjectPicker projects={query.data?.availableProjects ?? []} selectedId={selectedProjectId} onChange={setSelectedProjectId} />
        <Button type="button" variant="outline" disabled={query.isLoading || query.isError || isExporting} onClick={exportReport}>
          <Download className="mr-2 h-4 w-4" />{isExporting ? "Preparing spreadsheet…" : "Export Excel"}
        </Button>
      </div>
      {exportError && <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{exportError}</p>}
      {query.isLoading ? <div className="space-y-3">{[1, 2, 3].map(item => <Skeleton key={item} className="h-24 w-full" />)}</div>
        : query.isError ? <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{query.error.message}</p>
          : location === "/reports/project-velocity" ? <ThroughputReport projects={projects} />
            : location === "/reports/risk-heatmap" ? <RiskReport projects={projects} />
              : <VarianceReport projects={projects} />}
    </main>
  );
}
