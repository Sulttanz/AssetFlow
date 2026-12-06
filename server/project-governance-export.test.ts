import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { buildProjectGovernanceWorkbook, type ProjectGovernanceExportProject } from "./project-governance-export";

const project: ProjectGovernanceExportProject = {
  title: "Network refresh",
  budget: 700,
  actualSpend: 650,
  startDate: "2026-01-10",
  targetEndDate: "2026-12-15",
  baseline: {
    versionNumber: "v2.0",
    approvedAt: "2026-02-02T00:00:00.000Z",
    baselineBudget: 600,
    baselineStartDate: "2026-01-05",
    baselineTargetEndDate: "2026-12-10",
    budgetVariance: -50,
    budgetChange: 100,
    forecastEndDate: "2026-12-15",
    scheduleVarianceDays: -5,
  },
  baselineComparisons: [{
    versionNumber: "v2.0",
    approvedAt: "2026-02-02T00:00:00.000Z",
    baselineBudget: 600,
    baselineStartDate: "2026-01-05",
    baselineTargetEndDate: "2026-12-10",
    budgetVariance: -50,
    budgetChange: 100,
    scheduleVarianceDays: -5,
  }],
  tasks: { total: 4, completed: 2, byStatus: { "In Progress": 2, Done: 2 } },
  milestones: { total: 2, completed: 1, byStatus: { Completed: 1, Pending: 1 } },
  risks: {
    total: 1,
    inherentHeatmap: Array.from({ length: 5 }, (_, probability) =>
      Array.from({ length: 5 }, (_, impact) => probability === 3 && impact === 4 ? 1 : 0),
    ),
    residualHeatmap: Array.from({ length: 5 }, (_, probability) =>
      Array.from({ length: 5 }, (_, impact) => probability === 1 && impact === 2 ? 1 : 0),
    ),
    details: [{
      title: "Supplier delay",
      category: "Schedule",
      status: "Identified",
      inherentProbability: 4,
      inherentImpact: 5,
      inherentScore: 20,
      residualProbability: 2,
      residualImpact: 3,
      residualScore: 6,
      residualAssessed: true,
    }],
    completedReviews: [{
      riskId: "risk-1",
      riskTitle: "Supplier delay",
      reviewerName: "Jordan Reviewer",
      completedAt: "14-02-2026",
      inherentProbability: 3,
      inherentImpact: 4,
      inherentScore: 12,
      residualProbability: 2,
      residualImpact: 1,
      residualScore: 2,
      residualAssessed: true,
    }],
  },
};

async function reopenedWorkbook(view: "variance" | "throughput" | "risk") {
  const buffer = await buildProjectGovernanceWorkbook([project], view).xlsx.writeBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}

describe("project governance spreadsheets", () => {
  it("exports current and historical baseline comparisons", async () => {
    const workbook = await reopenedWorkbook("variance");
    const current = workbook.getWorksheet("Current baseline")!;
    expect(current.getRow(1).values).toContain("Baseline version");
    expect(current.getRow(2).values).toContain("v2.0");
    expect(current.getRow(2).values).toContain(-5);
    expect(workbook.getWorksheet("Baseline history")!.getRow(2).values).toContain("Network refresh");
  });

  it("exports task and milestone status totals with the baseline version", async () => {
    const workbook = await reopenedWorkbook("throughput");
    const sheet = workbook.getWorksheet("Work status")!;
    expect(sheet.getRow(1).values).toEqual([
      , "Project", "Baseline version", "Tasks total", "Tasks completed",
      "Task: Done", "Task: In Progress", "Milestones total", "Milestones completed",
      "Milestone: Completed", "Milestone: Pending",
    ]);
    expect(sheet.getRow(2).values).toEqual([
      , "Network refresh", "v2.0", 4, 2, 2, 2, 2, 1, 1, 1,
    ]);
    expect(workbook.getWorksheet("Overview")!.getRow(2).values).toEqual([, "Tasks", 2, 4, 0.5]);
    expect(workbook.getWorksheet("Overview")!.getRow(3).values).toEqual([, "Milestones", 1, 2, 0.5]);
  });

  it("exports risk scores and marks unassessed residuals accurately", async () => {
    const workbook = await reopenedWorkbook("risk");
    expect(workbook.getWorksheet("Risk summary")!.getRow(2).values).toEqual([
      , "Network refresh", "v2.0", 1, 20, 6,
    ]);
    expect(workbook.getWorksheet("Inherent exposure")!.getRow(2).values).toEqual([, 5, 0, 0, 0, 0, 0]);
    expect(workbook.getWorksheet("Inherent exposure")!.getRow(3).values).toEqual([, 4, 0, 0, 0, 0, 1]);
    expect(workbook.getWorksheet("Residual exposure")!.getRow(5).values).toEqual([, 2, 0, 0, 1, 0, 0]);
    expect(workbook.getWorksheet("Risk register")!.getRow(2).values).toContain("Supplier delay");
    const reviews = workbook.getWorksheet("Completed risk reviews")!;
    expect(reviews.getRow(1).values).toContain("Completed on");
    expect(reviews.getRow(2).values).toEqual([
      , "Network refresh", "Supplier delay", "Jordan Reviewer", "14-02-2026",
      3, 4, 12, 2, 1, 2, "Yes",
    ]);

    const unassessed = { ...project, risks: { ...project.risks, details: project.risks.details.map(risk => ({
      ...risk, residualProbability: risk.inherentProbability, residualImpact: risk.inherentImpact,
      residualScore: risk.inherentScore, residualAssessed: false,
    })) } };
    const sheet = buildProjectGovernanceWorkbook([unassessed], "risk").getWorksheet("Risk register")!;
    expect(sheet.getRow(2).values).toContain("No — using inherent");
  });
});
