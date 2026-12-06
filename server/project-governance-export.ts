import ExcelJS from "exceljs";

export type ProjectGovernanceView = "variance" | "throughput" | "risk";

export interface ProjectGovernanceExportProject {
  title: string;
  budget: number;
  actualSpend: number;
  startDate: string;
  targetEndDate: string;
  baseline: null | {
    versionNumber: string;
    approvedAt: string | Date;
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
    approvedAt: string | Date;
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

function prepareWorksheet(sheet: ExcelJS.Worksheet, headers: string[], widths: number[]) {
  sheet.addRow(headers);
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1D4ED8" } };
  sheet.columns = headers.map((header, index) => ({
    header,
    key: `column${index + 1}`,
    width: widths[index] ?? 18,
  }));
  sheet.views = [{ state: "frozen", ySplit: 1 }];
}

function finishWorksheet(sheet: ExcelJS.Worksheet) {
  if (sheet.columnCount > 0) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: sheet.columnCount },
    };
  }
}

export function buildProjectGovernanceWorkbook(
  projects: ProjectGovernanceExportProject[],
  view: ProjectGovernanceView,
) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Project governance reports";
  workbook.created = new Date();

  if (view === "variance") {
    const current = workbook.addWorksheet("Current baseline");
    const currentHeaders = [
      "Project", "Baseline version", "Approved budget", "Current budget", "Actual spend",
      "Budget remaining", "Baseline start", "Baseline target end", "Current start",
      "Current forecast end", "Schedule variance (days)",
    ];
    prepareWorksheet(current, currentHeaders, [30, 18, 18, 18, 18, 18, 16, 18, 16, 20, 24]);
    for (const project of projects) {
      const baseline = project.baseline;
      current.addRow([
        project.title, baseline?.versionNumber ?? "No approved baseline",
        baseline?.baselineBudget ?? null, baseline ? project.budget : null,
        baseline ? project.actualSpend : null, baseline?.budgetVariance ?? null,
        baseline?.baselineStartDate ?? null, baseline?.baselineTargetEndDate ?? null,
        baseline ? project.startDate : null, baseline?.forecastEndDate ?? null,
        baseline?.scheduleVarianceDays ?? null,
      ]);
    }
    finishWorksheet(current);

    const history = workbook.addWorksheet("Baseline history");
    const historyHeaders = [
      "Project", "Baseline version", "Approved on", "Approved budget", "Budget remaining",
      "Current budget change", "Approved start", "Approved target end", "Schedule variance (days)",
    ];
    prepareWorksheet(history, historyHeaders, [30, 18, 22, 18, 18, 22, 16, 20, 24]);
    for (const project of projects) {
      for (const comparison of project.baselineComparisons) {
        history.addRow([
          project.title, comparison.versionNumber, comparison.approvedAt, comparison.baselineBudget,
          comparison.budgetVariance, comparison.budgetChange, comparison.baselineStartDate,
          comparison.baselineTargetEndDate, comparison.scheduleVarianceDays,
        ]);
      }
    }
    finishWorksheet(history);
  } else if (view === "throughput") {
    const taskStatuses = Array.from(new Set(projects.flatMap(project => Object.keys(project.tasks.byStatus)))).sort();
    const milestoneStatuses = Array.from(new Set(projects.flatMap(project => Object.keys(project.milestones.byStatus)))).sort();
    const overview = workbook.addWorksheet("Overview");
    prepareWorksheet(overview, ["Work type", "Completed", "Total", "Completion"], [24, 18, 18, 18]);
    const taskTotal = projects.reduce((total, project) => total + project.tasks.total, 0);
    const tasksCompleted = projects.reduce((total, project) => total + project.tasks.completed, 0);
    const milestoneTotal = projects.reduce((total, project) => total + project.milestones.total, 0);
    const milestonesCompleted = projects.reduce((total, project) => total + project.milestones.completed, 0);
    overview.addRow(["Tasks", tasksCompleted, taskTotal, taskTotal ? tasksCompleted / taskTotal : 0]);
    overview.addRow(["Milestones", milestonesCompleted, milestoneTotal, milestoneTotal ? milestonesCompleted / milestoneTotal : 0]);
    overview.getColumn(4).numFmt = "0%";
    finishWorksheet(overview);

    const headers = [
      "Project", "Baseline version", "Tasks total", "Tasks completed",
      ...taskStatuses.map(status => `Task: ${status}`),
      "Milestones total", "Milestones completed",
      ...milestoneStatuses.map(status => `Milestone: ${status}`),
    ];
    const sheet = workbook.addWorksheet("Work status");
    prepareWorksheet(sheet, headers, headers.map(header => header.length < 18 ? 18 : Math.min(header.length + 4, 36)));
    for (const project of projects) {
      sheet.addRow([
        project.title, project.baseline?.versionNumber ?? "No approved baseline",
        project.tasks.total, project.tasks.completed,
        ...taskStatuses.map(status => project.tasks.byStatus[status] ?? 0),
        project.milestones.total, project.milestones.completed,
        ...milestoneStatuses.map(status => project.milestones.byStatus[status] ?? 0),
      ]);
    }
    finishWorksheet(sheet);
  } else {
    const summary = workbook.addWorksheet("Risk summary");
    prepareWorksheet(summary, [
      "Project", "Baseline version", "Risk count", "Inherent score total", "Residual score total",
    ], [30, 18, 16, 22, 22]);
    for (const project of projects) {
      summary.addRow([
        project.title, project.baseline?.versionNumber ?? "No approved baseline",
        project.risks.total,
        project.risks.details.reduce((total, risk) => total + risk.inherentScore, 0),
        project.risks.details.reduce((total, risk) => total + risk.residualScore, 0),
      ]);
    }
    finishWorksheet(summary);

    for (const [sheetName, heatmapKey] of [
      ["Inherent exposure", "inherentHeatmap"],
      ["Residual exposure", "residualHeatmap"],
    ] as const) {
      const heatmap = workbook.addWorksheet(sheetName);
      prepareWorksheet(heatmap, ["Probability / Impact", "1", "2", "3", "4", "5"], [24, 12, 12, 12, 12, 12]);
      for (let probability = 5; probability >= 1; probability -= 1) {
        const row = Array.from({ length: 5 }, (_, impact) =>
          projects.reduce((total, project) => total + (project.risks[heatmapKey][probability - 1]?.[impact] ?? 0), 0),
        );
        heatmap.addRow([probability, ...row]);
      }
      finishWorksheet(heatmap);
    }

    const register = workbook.addWorksheet("Risk register");
    prepareWorksheet(register, [
      "Project", "Baseline version", "Risk", "Category",
      "Inherent probability", "Inherent impact", "Inherent score",
      "Residual probability", "Residual impact", "Residual score",
      "Residual assessed", "Status",
    ], [30, 18, 36, 20, 22, 18, 16, 22, 18, 16, 18, 18]);
    for (const project of projects) {
      for (const risk of project.risks.details) {
        register.addRow([
          project.title, project.baseline?.versionNumber ?? "No approved baseline", risk.title, risk.category,
          risk.inherentProbability, risk.inherentImpact, risk.inherentScore,
          risk.residualProbability, risk.residualImpact, risk.residualScore,
          risk.residualAssessed ? "Yes" : "No — using inherent", risk.status,
        ]);
      }
    }
    finishWorksheet(register);

    const reviews = workbook.addWorksheet("Completed risk reviews");
    prepareWorksheet(reviews, [
      "Project", "Risk", "Reviewer", "Completed on",
      "Inherent probability", "Inherent impact", "Inherent score",
      "Residual probability", "Residual impact", "Residual score", "Residual assessed",
    ], [30, 36, 26, 18, 22, 18, 16, 22, 18, 16, 18]);
    for (const project of projects) {
      for (const review of project.risks.completedReviews) {
        reviews.addRow([
          project.title,
          review.riskTitle,
          review.reviewerName,
          review.completedAt,
          review.inherentProbability,
          review.inherentImpact,
          review.inherentScore,
          review.residualProbability,
          review.residualImpact,
          review.residualScore,
          review.residualAssessed ? "Yes" : "No",
        ]);
      }
    }
    finishWorksheet(reviews);
  }

  return workbook;
}
