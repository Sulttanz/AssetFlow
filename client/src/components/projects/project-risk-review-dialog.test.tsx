import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectRiskReviewDialog } from "./project-risk-review-dialog";
import type { ProjectRiskRecord } from "@/types/project-management";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const risk: ProjectRiskRecord = {
  id: "risk-1", projectId: "project-1", title: "Capacity shortfall", category: "Technical",
  probability: 4, impact: 5, riskScore: 20, status: "Identified",
  residualProbability: 2, residualImpact: 3, mitigationStrategy: "Monitor capacity",
  reviewDate: "2031-02-01", createdAt: "", updatedAt: "",
};
const review = {
  id: "review-1", reviewerName: "Original reviewer", completedAt: "2031-01-02T12:30:00.000Z",
  probability: 5, impact: 5, residualProbability: 3, residualImpact: 4,
  status: "Mitigated", mitigationStrategy: "Original response", contingencyPlan: "Original fallback",
  nextReviewDate: "2031-02-01",
};
const endpoint = "/api/projects/project-1/risks/risk-1/reviews";
const json = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 403, json: async () => data, text: async () => JSON.stringify(data) }) as Response;

function mount(complete = false) {
  const onSaved = vi.fn(async () => {});
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={queryClient}><ProjectRiskReviewDialog
    projectId="project-1" risk={risk} complete={complete} onClose={vi.fn()} onSaved={onSaved}
  /></QueryClientProvider>);
  return { onSaved };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("completed project risk reviews", () => {
  it("shows the captured exposure, reviewer and completion date rather than current risk values", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json([review])));
    mount();
    expect(await screen.findByText(/Completed 02-01-2031.*Original reviewer/)).toBeTruthy();
    expect(screen.getByText("Inherent exposure: 5 × 5 = 25")).toBeTruthy();
    expect(screen.getByText("Residual exposure: 3 × 4 = 12")).toBeTruthy();
    expect(screen.getByText("Next review: 01-02-2031")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Complete review" })).toBeNull();
  });

  it("does not infer completion from a scheduled review date", async () => {
    const fetch = vi.fn(async (_url: unknown) => json([]));
    vi.stubGlobal("fetch", fetch);
    mount();
    expect(await screen.findByText(/No completed reviews recorded/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(endpoint);
  });

  it("posts an explicit completion, then refreshes history and the review queue", async () => {
    let completed = false;
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") { completed = true; return json(review); }
      return json(completed ? [review] : []);
    });
    vi.stubGlobal("fetch", fetch);
    const { onSaved } = mount(true);
    await screen.findByText(/No completed reviews recorded/);
    fireEvent.change(screen.getByLabelText("Mitigation strategy"), { target: { value: "Reviewed response" } });
    fireEvent.click(screen.getByRole("button", { name: "Complete review" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const post = fetch.mock.calls.find(call => call[1]?.method === "POST");
    expect(post?.[0]).toBe(endpoint);
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      status: "Identified", reviewDate: "2031-02-01", residualProbability: 2, residualImpact: 3,
      mitigationStrategy: "Reviewed response", contingencyPlan: "",
    });
    expect(await screen.findByText(/Completed 02-01-2031.*Original reviewer/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Complete review" })).toBeNull();
  });

  it("reports a history failure instead of presenting an empty history", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ message: "Project access is required." }, false)));
    mount();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/No completed reviews recorded/)).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
