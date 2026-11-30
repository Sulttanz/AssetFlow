import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectGovernanceReport from "./project-governance";

const mockState = vi.hoisted(() => ({
  location: "/reports/project-variance",
  projects: [] as Array<Record<string, any>>,
  availableProjects: [] as Array<{ projectId: string; title: string }>,
}));

vi.mock("wouter", () => ({ useLocation: () => [mockState.location] }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: { projects: mockState.projects, availableProjects: mockState.availableProjects },
    isLoading: false,
    isError: false,
  }),
}));

const project = (overrides: Record<string, unknown> = {}) => ({
  projectId: "project-1",
  title: "Network refresh",
  budget: 1200,
  actualSpend: 450,
  startDate: "2026-01-01",
  targetEndDate: "2026-10-01",
  baseline: null,
  tasks: { total: 0, completed: 0, byStatus: {} },
  milestones: { total: 0, completed: 0, byStatus: {} },
  risks: {
    total: 0,
    inherentHeatmap: Array.from({ length: 5 }, () => Array(5).fill(0)),
    residualHeatmap: Array.from({ length: 5 }, () => Array(5).fill(0)),
    details: [],
  },
  ...overrides,
});

describe("Project governance reports", () => {
  beforeEach(() => {
    mockState.location = "/reports/project-variance";
    mockState.projects = [];
    mockState.availableProjects = [];
  });
  afterEach(() => cleanup());

  it("explains when no approved baseline exists and supports empty project results", () => {
    mockState.projects = [project()];
    mockState.availableProjects = [{ projectId: "project-1", title: "Network refresh" }];
    render(<ProjectGovernanceReport />);
    expect(screen.getAllByText("No approved baseline is available for comparison.")).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "project-1" } });
    expect(screen.getByRole("heading", { name: "Schedule & Budget Variance" })).toBeTruthy();

    cleanup();
    mockState.projects = [];
    mockState.availableProjects = [];
    render(<ProjectGovernanceReport />);
    expect(screen.getAllByText("No accessible projects are available for this report.")).toHaveLength(2);
  });

  it("summarizes task and milestone completion", () => {
    mockState.location = "/reports/project-velocity";
    mockState.projects = [project({
      tasks: { total: 4, completed: 2, byStatus: { "In Progress": 2, Done: 2 } },
      milestones: { total: 2, completed: 1, byStatus: { Completed: 1, Pending: 1 } },
    })];
    render(<ProjectGovernanceReport />);
    expect(screen.getAllByText("2 / 4")).toHaveLength(2);
    expect(screen.getAllByText("1 / 2")).toHaveLength(2);
    expect(screen.getByText("In Progress: 2 · Done: 2")).toBeTruthy();
  });

  it("compares inherent and residual risk exposure and labels unassessed residual ratings", () => {
    mockState.location = "/reports/risk-heatmap";
    const inherent = Array.from({ length: 5 }, () => Array(5).fill(0));
    const residual = Array.from({ length: 5 }, () => Array(5).fill(0));
    inherent[3][4] = 1;
    residual[3][4] = 1;
    mockState.projects = [project({
      risks: {
        total: 1,
        inherentHeatmap: inherent,
        residualHeatmap: residual,
        details: [{
          title: "Supplier delay", category: "Schedule", status: "Identified",
          inherentProbability: 4, inherentImpact: 5, inherentScore: 20,
          residualProbability: 4, residualImpact: 5, residualScore: 20, residualAssessed: false,
        }],
      },
    })];
    render(<ProjectGovernanceReport />);
    expect(screen.getByRole("heading", { name: "Inherent exposure" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Residual exposure" })).toBeTruthy();
    expect(screen.getByText("Not assessed · using inherent")).toBeTruthy();
    expect(screen.getAllByText("4 × 5 = 20")).toHaveLength(2);
  });
});
