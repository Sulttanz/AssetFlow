import { formatDateTime as appFormatDateTime } from "@/lib/date-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import Changes from "./changes";
import { queryClient } from "@/lib/queryClient";
import { impactAnalysis, impactOptions } from "@/test-fixtures/change-impact";

// jsdom cannot measure scroll areas; retain the real selector inputs.
vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const auth = vi.hoisted(() => ({ userId: "alice" as string | null, isAdmin: false, isChangeManager: false }));
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: auth.userId ? {
    id: auth.userId,
    permissions: auth.isAdmin ? ["system_admin"] : auth.isChangeManager ? ["change_manage"] : [],
  } : null }),
  useHasPermission: (permission: string) =>
    (permission === "system_admin" && auth.isAdmin) ||
    (permission === "change_manage" && auth.isChangeManager),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));

const assignedAt = "2026-06-01T10:15:00.000Z";
const decidedAt = "2026-06-02T14:30:00.000Z";
type StageTimelineFixture = {
  id: string;
  environment: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  attempts?: { status: "completed" | "failed"; startedAt: string | null; completedAt: string | null }[];
  assignedToId?: string | null;
  assignedTo?: { id: string; username: string; firstName: string | null; lastName: string | null };
};
type UserSummaryFixture = {
  id: string;
  username: string;
  firstName: string | null;
  lastName: string | null;
  isActive?: boolean | null;
};

function approval(id: string, decision: string | null, approverId: string | null = id, comments: string | null = null) {
  return {
    id, changeId: "change-1", approverId: approverId as string | null, originalApproverId: approverId, approverLabel: `${id} Reviewer`, decision, comments,
    createdAt: assignedAt, decidedAt: decision === "approved" || decision === "rejected" ? decidedAt : null,
    approver: { id: approverId, username: approverId, firstName: id, lastName: "Reviewer", isActive: true } as { id: string; username: string; firstName: string; lastName: string; isActive?: boolean | null } | undefined,
  };
}

function change(approvals: ReturnType<typeof approval>[], removedApproverIds: string[] = [], removedApprovals: ReturnType<typeof approval>[] = [], stages: StageTimelineFixture[] = [], cabReviewVersion = 1) {
  return {
    id: "change-1", changeNumber: "CHG-1", title: "CAB review fixture",
    type: "normal", status: "submitted", priority: "medium", risk: "low",
    cabRequired: true, cabReviewVersion, approvals, removedApproverIds, removedApprovals, stages, createdAt: assignedAt, updatedAt: assignedAt,
  };
}

async function openApprovals(
  approvals: ReturnType<typeof approval>[],
  removedApproverIds: string[] = [],
  removedApprovals: ReturnType<typeof approval>[] = [],
  stages: StageTimelineFixture[] = [],
  users: UserSummaryFixture[] = ["alice", "bob", "carol", "dave"].map(id => ({
    id, username: id, firstName: id, lastName: null, isActive: true,
  })),
  cabReviewVersion = 1,
  changeOverrides: Record<string, unknown> = {},
) {
  queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [{ ...change(approvals, removedApproverIds, removedApprovals, stages, cabReviewVersion), ...changeOverrides }], total: 1 });
  queryClient.setQueryData(["/api/users"], users);
  queryClient.setQueryData(["/api/departments"], []);
  const user = userEvent.setup();
  const view = render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);
  await user.click(await screen.findByText("CAB review fixture"));
  await user.click(screen.getByRole("tab", { name: /Approvals \(/ }));
  return { user, panel: screen.getByRole("tabpanel", { name: /Approvals \(/ }), rerender: view.rerender };
}

beforeEach(() => {
  auth.userId = "alice";
  auth.isAdmin = false;
  auth.isChangeManager = false;
  toastSpy.mockClear();
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
  // The page explicitly refetches changes on mount; keep that request local to this fixture.
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "PUT") return { ok: true, json: async () => ({}) };
    if (url === "/api/changes/change-1/cancel" && options?.method === "POST") {
      const payload = JSON.parse(String(options.body ?? "{}")) as { reason: string };
      const page = queryClient.getQueryData<{ changes: ReturnType<typeof change>[]; total: number }>(["/api/changes", 1, "", "all", "all"]);
      const current = page?.changes.find(row => row.id === "change-1");
      const updated = {
        ...current,
        status: "cancelled",
        cancellationReason: payload.reason,
        cancelledAt: "2026-12-06T12:34:00.000Z",
      };
      if (page) {
        queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], {
          ...page,
          changes: page.changes.map(row => row.id === "change-1" ? updated : row),
        });
      }
      queryClient.setQueryData(["/api/changes", "change-1"], updated);
      return { ok: true, json: async () => updated };
    }
    if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
    if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
    if (url === "/api/changes/change-1") return { ok: true, json: async () => (queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"]))?.changes[0] };
    if (url === "/api/users") return { ok: true, json: async () => queryClient.getQueryData(["/api/users"]) ?? [] };
    return { ok: true, json: async () => [] };
  }));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("change list pages", () => {
  it("links managers to approvals for pending deleted CAB assignments only", async () => {
    auth.isChangeManager = true;
    const deletedPending = {
      ...approval("deleted-pending", "pending", null),
      originalApproverId: "deleted-user",
      approverLabel: "Former reviewer",
    };
    const rows = [
      change([deletedPending]),
      {
        ...change([{
          ...approval("deleted-removed", "pending", null),
          originalApproverId: "removed-user",
          removedAt: "2026-06-03T10:00:00.000Z",
      } as ReturnType<typeof approval> & { removedAt: string }]),
        id: "removed-change", changeNumber: "CHG-2",
      },
      {
        ...change([{
          ...approval("deleted-decided", "approved", null),
          originalApproverId: "decided-user",
        }]),
        id: "decided-change", changeNumber: "CHG-3",
      },
      {
        ...change([{
          ...approval("deleted-started", "pending", null),
          originalApproverId: "started-user",
        }]),
        id: "started-change", changeNumber: "CHG-4", status: "in_progress",
      },
    ];
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: rows, total: rows.length });
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    const blockerLink = await screen.findByRole("link", { name: "Review deleted CAB blocker for CHG-1: Former reviewer" });
    expect(blockerLink.getAttribute("href")).toBe("/changes?approval=change-1");
    expect(screen.getByText("Deleted CAB blocker: Former reviewer")).toBeTruthy();

    await user.click(blockerLink);
    expect(await screen.findByRole("tabpanel", { name: /Approvals \(/ })).toBeTruthy();
  });

  it("lists all deleted CAB reviewers beside the manager blocker link", async () => {
    auth.isChangeManager = true;
    const firstDeletedPending = {
      ...approval("first-deleted-pending", "pending", null),
      originalApproverId: "former-user-1",
      approverLabel: "Former reviewer",
    };
    const secondDeletedPending = {
      ...approval("second-deleted-pending", null, null),
      originalApproverId: "former-user-2",
      approverLabel: "Previous owner",
    };
    const row = change([firstDeletedPending, secondDeletedPending]);
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [row], total: 1 });
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    const blockerLink = await screen.findByRole("link", {
      name: "Review deleted CAB blockers for CHG-1: Former reviewer, Previous owner",
    });
    expect(blockerLink.getAttribute("href")).toBe("/changes?approval=change-1");
    expect(screen.getByText("Deleted CAB blocker: Former reviewer, Previous owner")).toBeTruthy();
  });

  it("marks late CAB decisions and opens the change on its approvals tab", async () => {
    const row = {
      ...change([approval("late-vote", "approved")]),
      hasLateCabDecision: true,
    };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [row], total: 1 });
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    const lateDecisionLink = await screen.findByRole("link", { name: "Review late CAB decision for CHG-1" });
    expect(lateDecisionLink.getAttribute("href")).toBe("/changes?approval=change-1");
    expect(within(lateDecisionLink).getByText("Late CAB decision")).toBeTruthy();

    await user.click(lateDecisionLink);
    expect(await screen.findByRole("tabpanel", { name: /Approvals \(/ })).toBeTruthy();
  });

  it("does not show a late CAB decision marker when the list response has none", async () => {
    const row = { ...change([approval("on-time-vote", "approved")]), hasLateCabDecision: false };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [row], total: 1 });
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    await screen.findByText("CHG-1");
    expect(screen.queryByText("Late CAB decision")).toBeNull();
  });

  it("lets change managers save a follow-up for a late CAB decision and shows it in history", async () => {
    auth.isChangeManager = true;
    const approvalRow = {
      ...approval("late-vote", "approved"),
      recordedAfterStart: true,
    };
    const row = {
      ...change([approvalRow]),
      status: "in_progress",
      actualStart: "2026-06-01T10:15:00.000Z",
      lateCabFollowUps: [],
    };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [row], total: 1 });
    const savedNote = {
      id: "follow-up-1",
      approvalId: "late-vote",
      approverLabel: "late-vote Reviewer",
      decision: "approved",
      decidedAt: "2026-06-02T14:30:00.000Z",
      managerLabel: "Alice Manager",
      note: "Reviewed the late approval and recorded the business reason.",
      recordedAt: "2026-06-03T14:30:00.000Z",
    } as const;
    const baseFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (url === "/api/changes/change-1/approvals/late-vote/follow-ups" && options?.method === "POST") {
        return { ok: true, json: async () => savedNote } as Response;
      }
      return baseFetch(url, options);
    });

    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);
    await user.click(await screen.findByText("CAB review fixture"));
    await user.click(screen.getByRole("tab", { name: /Approvals \(/ }));

    const noteField = screen.getByRole("textbox", { name: "Manager follow-up for late CAB decision by late-vote Reviewer" });
    await user.type(noteField, savedNote.note);
    await user.click(screen.getByRole("button", { name: "Record follow-up" }));

    expect(await screen.findByText(savedNote.note)).toBeTruthy();
    expect(screen.getByText(/Alice Manager/)).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Timeline" }));
    expect(await screen.findByText("Manager follow-up on late CAB approved for late-vote Reviewer")).toBeTruthy();
    expect(screen.getByText(/Alice Manager: Reviewed the late approval/)).toBeTruthy();
  });

  it("does not show deleted CAB blocker details to non-managers", async () => {
    const row = change([{
      ...approval("deleted-pending", "pending", null),
      originalApproverId: "deleted-user",
    }]);
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [row], total: 1 });
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    await screen.findByText("CHG-1");
    expect(screen.queryByText("Deleted CAB blocker")).toBeNull();
    expect(screen.queryByText(/Deleted CAB blocker:/)).toBeNull();
  });

  it("clears the deleted CAB blocker after manager removal and the refreshed list", async () => {
    auth.isChangeManager = true;
    const deletedPending = {
      ...approval("deleted-pending", "pending", null),
      originalApproverId: "deleted-user",
      approverLabel: "Casey Reviewer",
      approver: undefined,
    };
    const row = change([deletedPending]);
    const listKey = ["/api/changes", 1, "", "all", "all"];
    queryClient.setQueryData(listKey, { changes: [row], total: 1 });
    queryClient.setQueryData(["/api/users"], []);
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (options?.method === "DELETE") {
        expect(url).toBe("/api/changes/change-1/approvals/deleted-pending");
        const page = queryClient.getQueryData<{ changes: ReturnType<typeof change>[]; total: number }>(listKey);
        const current = page?.changes.find(candidate => candidate.id === "change-1");
        expect(current).toBeDefined();
        const updatedChange = {
          ...current!,
          approvals: [],
          removedApprovals: [{
            ...deletedPending,
            removedAt: "2026-06-03T10:00:00.000Z",
            removedByLabel: "Manager",
          }],
        };
        queryClient.setQueryData(listKey, {
          ...page!,
          changes: page!.changes.map(candidate => candidate.id === "change-1" ? updatedChange : candidate),
        });
        queryClient.setQueryData(["/api/changes", "change-1"], updatedChange);
        return { ok: true, json: async () => ({ success: true }) } as Response;
      }
      return normalFetch(url, options);
    });
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    const blockerLink = await screen.findByRole("link", {
      name: "Review deleted CAB blocker for CHG-1: Casey Reviewer",
    });
    await user.click(blockerLink);
    const panel = within(await screen.findByRole("tabpanel", { name: /Approvals \(/ }));
    expect(panel.getByText("Casey Reviewer (deleted account)")).toBeTruthy();

    await user.click(panel.getByRole("button", { name: "Remove — as CAB approver" }));
    await user.click(screen.getByRole("button", { name: "Remove Approver" }));
    await waitFor(() => {
      expect(panel.getByText("Removed assignments")).toBeTruthy();
    });
    expect(panel.queryByText("Casey Reviewer (deleted account)")).toBeNull();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("link", { name: /Review deleted CAB blocker/ })).toBeNull();
    });
    expect(queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(listKey)?.changes[0]?.approvals).toEqual([]);
  });

  it("shows direct and relationship-derived targets to a reviewer without edit access", async () => {
    const { user } = await openApprovals([], [], [], [], undefined, 1, { impactAnalysis });
    await user.click(screen.getByRole("tab", { name: "Impact & Blast Radius" }));
    const panel = within(screen.getByRole("tabpanel", { name: "Impact & Blast Radius" }));
    for (const name of ["Impact Payroll", "Impact Reporting", "impact-direct-server", "impact-hosting-server", "Impact Router", "Impact Switch"]) {
      expect(panel.getByText(name)).toBeTruthy();
    }
    for (const path of ["Hosted on target server impact-direct-server", "Hosts target application Impact Payroll", "connected-to relationship with Impact Router"]) {
      expect(panel.getByText(path)).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("reloads only direct targets into the editor and saves application, server and asset selections", async () => {
    auth.isAdmin = true;
    queryClient.setQueryData(["/api/cmdb/change-options"], impactOptions);
    const { user } = await openApprovals([], [], [], [], undefined, 1, { impactAnalysis });
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = within(screen.getByRole("dialog", { name: "Edit Change" }));
    const selected = [
      editor.getByRole("checkbox", { name: /Impact Payroll/ }),
      editor.getByRole("checkbox", { name: /impact-direct-server/ }),
      editor.getByRole("checkbox", { name: /Impact Router/ }),
    ];
    const related = [
      editor.getByRole("checkbox", { name: /Impact Reporting/ }),
      editor.getByRole("checkbox", { name: /impact-hosting-server/ }),
      editor.getByRole("checkbox", { name: /Impact Switch/ }),
    ];
    selected.forEach(input => expect((input as HTMLInputElement).checked).toBe(true));
    related.forEach(input => expect((input as HTMLInputElement).checked).toBe(false));
    for (const input of selected) await user.click(input);
    for (const input of related) await user.click(input);
    await user.click(editor.getByRole("button", { name: "Save Changes" }));
    await waitFor(() => {
      const save = vi.mocked(fetch).mock.calls.find(([url, init]) => url === "/api/changes/change-1" && init?.method === "PUT");
      expect(save).toBeTruthy();
      expect(JSON.parse(save![1]!.body as string)).toMatchObject({
        targetApplicationIds: ["app-2"], targetServerIds: ["server-2"], targetAssetIds: ["asset-2"],
      });
    });
  });

  it("navigates between pages and searches and filters the full history", async () => {
    const history = Array.from({ length: 27 }, (_, index) => ({
      ...change([]), id: `change-${index}`, changeNumber: `CHG-${index}`,
      title: index === 26 ? "Older deployment" : `Change ${index}`,
      type: index === 26 ? "emergency" : "normal",
    }));
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url.startsWith("/api/changes?")) {
        requests.push(url);
        const params = new URL(url, "http://example.test").searchParams;
        const filtered = history.filter(c =>
          (!params.get("search") || `${c.title} ${c.changeNumber}`.toLowerCase().includes(params.get("search")!.toLowerCase())) &&
          (!params.get("type") || c.type === params.get("type")) &&
          (!params.get("status") || c.status === params.get("status")));
        const offset = (Number(params.get("page")) - 1) * Number(params.get("pageSize"));
        return { ok: true, json: async () => ({ changes: filtered.slice(offset, offset + 25), total: filtered.length }) };
      }
      return { ok: true, json: async () => [] };
    }));
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);
    expect(await screen.findByText("Page 1 of 2 · 27 matching changes")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Older deployment")).toBeTruthy();
    expect(screen.getByText("Page 2 of 2 · 27 matching changes")).toBeTruthy();
    await user.type(screen.getByPlaceholderText("Search changes…"), "Older");
    expect(await screen.findByText("Page 1 of 1 · 1 matching changes")).toBeTruthy();
    expect(screen.getByText("Older deployment")).toBeTruthy();
    expect(requests.some(url => url.includes("page=2"))).toBe(true);
    expect(requests.some(url => url.includes("search=Older"))).toBe(true);
    await user.click(screen.getAllByRole("combobox")[0]);
    await user.click(screen.getByRole("option", { name: "Normal" }));
    expect(await screen.findByText("No changes found.")).toBeTruthy();
    expect(requests.some(url => url.includes("type=normal") && url.includes("search=Older"))).toBe(true);
  });
});

describe("CAB alert change links", () => {
  it.each([
    { viewerId: "alice", canVote: false },
    { viewerId: "bob", canVote: true },
  ])("opens a change outside the current page for $viewerId and only offers its assigned vote", async ({ viewerId, canVote }) => {
    const changeId = "change-outside-page";
    const listRecord = { ...change([]), id: "visible-page-record", title: "Visible page record" };
    const pendingVote = {
      ...approval("bob-pending-vote", "pending", "bob"),
      changeId,
      approverLabel: "Bob Reviewer",
      approver: { id: "bob", username: "bob", firstName: "Bob", lastName: "Reviewer" },
    };
    const removedVote = {
      ...approval("former-vote", "approved", "former-account"),
      changeId,
      approverId: null,
      approver: undefined,
      approverLabel: "Former Reviewer",
      originalApproverId: "former-account",
      removedAt: "2026-06-03T12:15:00.000Z",
      removedById: null,
      removedByLabel: "CAB Manager",
    };
    const detailResponse = {
      ...change([pendingVote], ["former-account"], [removedVote]),
      id: changeId,
      changeNumber: "CHG-OUTSIDE",
      title: "Outside-page CAB change",
    };
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("/api/changes?")) {
        return { ok: true, json: async () => ({ changes: [listRecord], total: 26 }) };
      }
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === `/api/changes/${changeId}`) return { ok: true, json: async () => detailResponse };
      if (url === "/api/users") return { ok: true, json: async () => [
        { id: "bob", username: "bob", firstName: "Bob", lastName: "Reviewer" },
      ] };
      if (url === "/api/departments") return { ok: true, json: async () => [] };
      return { ok: true, json: async () => [] };
    });
    auth.userId = viewerId;
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState(null, "", `/changes?approval=${changeId}`);

    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    expect(await screen.findByText("Visible page record")).toBeTruthy();
    expect(await screen.findByText("Outside-page CAB change")).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/api/changes/${changeId}`, { credentials: "include" }));

    const approvalsTab = screen.getByRole("tab", { name: "Approvals (1)" });
    await waitFor(() => expect(approvalsTab.getAttribute("aria-selected")).toBe("true"));
    const panel = screen.getByRole("tabpanel", { name: "Approvals (1)" });
    expect(within(panel).getByText("Bob Reviewer")).toBeTruthy();
    expect(within(panel).getByRole("region", { name: "Removed CAB assignments" })).toBeTruthy();
    expect(within(panel).getByText("Former Reviewer")).toBeTruthy();
    expect(within(panel).getByText(/Removed .* by CAB Manager/)).toBeTruthy();

    if (canVote) {
      expect(within(panel).getByRole("button", { name: "Approve" })).toBeTruthy();
      expect(within(panel).getByRole("button", { name: "Reject" })).toBeTruthy();
    } else {
      expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
      expect(within(panel).queryByRole("button", { name: "Reject" })).toBeNull();
    }
  });

  it.each([
    { status: 404, responseMessage: "Change not found or no longer available" },
    { status: 403, responseMessage: "Forbidden" },
  ])("explains an unavailable CAB alert target after a $status detail response without showing stale approval data", async ({ status, responseMessage }) => {
    const changeId = "unavailable-change";
    queryClient.setQueryData(["/api/changes", changeId], {
      ...change([approval("stale-vote", "pending", "stale-approver")]),
      id: changeId,
      title: "Stale approval details",
    });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => ({ changes: [], total: 0 }) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === `/api/changes/${changeId}`) {
        return { ok: false, status, text: async () => JSON.stringify({ message: responseMessage }) };
      }
      return { ok: true, json: async () => [] };
    });
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState(null, "", `/changes?approval=${changeId}`);

    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "This CAB alert points to a change that is no longer available. It may have been deleted or you may no longer have access.",
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/api/changes/${changeId}`, expect.objectContaining({
      method: "GET",
      credentials: "include",
    })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.queryByText("unavailable-change")).toBeNull();
    expect(screen.queryByText("Stale approval details")).toBeNull();
    expect(screen.queryByText("stale-vote Reviewer")).toBeNull();
  });
});

describe("change detail CAB approvals", () => {
  it("renders CAB history from the independent detail response, not the list snapshot", async () => {
    auth.isAdmin = true;
    const listChange = change([]);
    const active = {
      ...approval("Active", "pending", "active-account"),
      approverLabel: "Alex Active",
      approver: { id: "active-account", username: "active", firstName: "Alex", lastName: "Active" },
    };
    const deletedVote = {
      ...approval("Deleted", "approved", "deleted-account", "Approved before account deletion"),
      approverId: null,
      approver: undefined,
      approverLabel: "Casey Deleted",
      originalApproverId: "deleted-account",
    };
    const removed = {
      ...approval("Former", "pending", "removed-account"),
      approverId: null,
      approver: undefined,
      approverLabel: "Morgan Former",
      originalApproverId: "removed-account",
      removedAt: "2026-06-03T12:15:00.000Z",
      removedById: null,
      removedByLabel: "Taylor Manager",
    };
    const detailResponse = {
      ...change([active, deletedVote], ["removed-account"], [removed]),
      title: "Detail-only CAB history",
    };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [listChange], total: 1 });
    const users = [
      { id: "active-account", username: "active", firstName: "Alex", lastName: "Active", isActive: true },
      { id: "deleted-account", username: "deleted", firstName: "Casey", lastName: "Deleted", isActive: true },
      { id: "removed-account", username: "former", firstName: "Morgan", lastName: "Former", isActive: true },
      { id: "available-account", username: "available", firstName: "Available", lastName: "User", isActive: true },
    ];
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("/api/changes?")) {
        return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      }
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => detailResponse };
      if (url === "/api/users") return { ok: true, json: async () => users };
      if (url === "/api/departments") return { ok: true, json: async () => [] };
      return { ok: true, json: async () => [] };
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);
    await user.click(await screen.findByText("CAB review fixture"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/changes/change-1", { credentials: "include" }));
    expect(await screen.findByText("Detail-only CAB history")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Approvals (2)" }));
    const panel = screen.getByRole("tabpanel", { name: "Approvals (2)" });
    expect(within(panel).getByText("Alex Active")).toBeTruthy();
    expect(within(panel).getByText("Casey Deleted (deleted account)")).toBeTruthy();
    expect(within(panel).getByText("Approved before account deletion")).toBeTruthy();
    const removedHistory = within(panel).getByRole("region", { name: "Removed CAB assignments" });
    expect(within(removedHistory).getByText("Morgan Former")).toBeTruthy();
    expect(within(removedHistory).getByText(/Removed .* by Taylor Manager/)).toBeTruthy();

    await user.click(within(panel).getByRole("combobox"));
    expect(screen.queryByRole("option", { name: "Alex Active" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Casey Deleted" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Morgan Former" })).toBeNull();
    expect(screen.getByRole("option", { name: "Available User" })).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("tab", { name: "Timeline" }));
    const timeline = screen.getByRole("tabpanel", { name: "Timeline" });
    expect(within(timeline).getByText("CAB approved: Casey Deleted")).toBeTruthy();
    expect(within(timeline).getByText("CAB approver removed: Morgan Former by Taylor Manager")).toBeTruthy();
  });

  it("requires a cancellation reason, submits it, and shows it in the record timeline", async () => {
    auth.isChangeManager = true;
    const cancelledAt = "2026-12-06T12:34:00.000Z";
    const activeChange = { ...change([]), status: "in_progress", cabRequired: false };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], {
      changes: [activeChange],
      total: 1,
    });
    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);

    await user.click(await screen.findByText("CAB review fixture"));
    await user.click(screen.getByRole("button", { name: /^Cancel$/ }));
    const reasonField = await screen.findByRole("textbox", { name: "Cancellation reason *" });
    const confirmButton = screen.getByRole("button", { name: "Cancel Change" });
    expect(confirmButton.hasAttribute("disabled")).toBe(true);

    await user.type(reasonField, "  The approved maintenance window changed.  ");
    await user.click(confirmButton);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        "/api/changes/change-1/cancel",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ reason: "The approved maintenance window changed." }),
        }),
      );
    });
    expect(await screen.findByText("The approved maintenance window changed.")).toBeTruthy();
    expect(screen.getByText("Cancelled At")).toBeTruthy();
    expect(screen.getByText(appFormatDateTime(cancelledAt))).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Timeline" }));
    const timeline = screen.getByRole("tabpanel", { name: "Timeline" });
    expect(within(timeline).getByText("Cancelled")).toBeTruthy();
    expect(within(timeline).getByText("Reason: The approved maintenance window changed.")).toBeTruthy();
    expect(within(timeline).getByText((_, element) =>
      element?.tagName === "P" && element.textContent?.includes(appFormatDateTime(cancelledAt)) === true,
    )).toBeTruthy();
  });

  it("shows deployment stage starts and completions or failures in chronological order as read-only events", async () => {
    const stages = [
      {
        id: "stage-1", environment: "development", status: "completed",
        startedAt: "2026-06-02T10:00:00.000Z", completedAt: "2026-06-02T10:30:00.000Z",
      },
      {
        id: "stage-2", environment: "testing", status: "failed",
        startedAt: "2026-06-02T10:20:00.000Z", completedAt: "2026-06-02T10:45:00.000Z",
      },
      {
        id: "stage-3", environment: "staging", status: "completed",
        startedAt: null, completedAt: "2026-06-02T10:55:00.000Z",
      },
      {
        id: "stage-4", environment: "production", status: "in_progress",
        startedAt: "2026-06-02T11:00:00.000Z", completedAt: null,
      },
    ];
    const { user } = await openApprovals([], [], [], stages);
    await user.click(screen.getByRole("tab", { name: "Timeline" }));

    const panel = screen.getByRole("tabpanel", { name: "Timeline" });
    const labels = within(panel).getAllByText(/^(Development|Testing|Staging|Production) (started|completed|failed)$/).map(el => el.textContent);
    expect(labels).toEqual([
      "Development started",
      "Testing started",
      "Development completed",
      "Testing failed",
      "Staging completed",
      "Production started",
    ]);
    expect(within(panel).queryByRole("button")).toBeNull();
  });

  it("renders deployment-stage history from the independent detail response when the list has none", async () => {
    const listChange = change([]);
    const stages: StageTimelineFixture[] = [
      {
        id: "completed-stage", environment: "development", status: "in_progress",
        startedAt: "2026-06-02T11:00:00.000Z", completedAt: null,
        attempts: [{
          status: "completed",
          startedAt: "2026-06-02T09:00:00.000Z",
          completedAt: "2026-06-02T09:30:00.000Z",
        }],
      },
      {
        id: "failed-stage", environment: "testing", status: "in_progress",
        startedAt: "2026-06-02T12:00:00.000Z", completedAt: null,
        attempts: [{
          status: "failed",
          startedAt: "2026-06-02T10:00:00.000Z",
          completedAt: "2026-06-02T10:30:00.000Z",
        }],
      },
    ];
    const detailResponse = {
      ...change([], [], [], stages),
      title: "Detail-only deployment history",
    };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [listChange], total: 1 });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("/api/changes?")) {
        return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      }
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => detailResponse };
      if (url === "/api/users") return { ok: true, json: async () => [] };
      if (url === "/api/departments") return { ok: true, json: async () => [] };
      return { ok: true, json: async () => [] };
    });
    vi.stubGlobal("fetch", fetchMock);

    const user = userEvent.setup();
    render(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);
    await user.click(await screen.findByText("CAB review fixture"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/changes/change-1", { credentials: "include" }));
    expect(await screen.findByText("Detail-only deployment history")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Timeline" }));
    const timeline = screen.getByRole("tabpanel", { name: "Timeline" });
    expect(within(timeline).getByText("Development attempt 1 started")).toBeTruthy();
    expect(within(timeline).getByText("Development attempt 1 completed")).toBeTruthy();
    expect(within(timeline).getByText("Development attempt 2 started")).toBeTruthy();
    expect(within(timeline).getByText("Testing attempt 1 started")).toBeTruthy();
    expect(within(timeline).getByText("Testing attempt 1 failed")).toBeTruthy();
    expect(within(timeline).getByText("Testing attempt 2 started")).toBeTruthy();
    for (const stage of stages) {
      const previous = stage.attempts![0];
      expect(timeline.textContent).toContain(appFormatDateTime(previous.startedAt!));
      expect(timeline.textContent).toContain(appFormatDateTime(previous.completedAt!));
      expect(timeline.textContent).toContain(appFormatDateTime(stage.startedAt!));
    }
  });

  it("keeps completed and failed prior attempts separate from the current retry", async () => {
    const stages = [
      {
        id: "stage-1", environment: "development", status: "in_progress",
        startedAt: "2026-06-02T11:00:00.000Z", completedAt: null,
        attempts: [{
          status: "completed" as const,
          startedAt: "2026-06-02T09:00:00.000Z",
          completedAt: "2026-06-02T09:30:00.000Z",
        }],
      },
      {
        id: "stage-2", environment: "testing", status: "in_progress",
        startedAt: "2026-06-02T12:00:00.000Z", completedAt: null,
        attempts: [{
          status: "failed" as const,
          startedAt: "2026-06-02T10:00:00.000Z",
          completedAt: "2026-06-02T10:30:00.000Z",
        }],
      },
    ];
    const { user } = await openApprovals([], [], [], stages);
    await user.click(screen.getByRole("tab", { name: "Timeline" }));

    const panel = screen.getByRole("tabpanel", { name: "Timeline" });
    const labels = within(panel).getAllByText(/^(Development|Testing) attempt \d+ (started|completed|failed)$/).map(el => el.textContent);
    expect(labels).toEqual([
      "Development attempt 1 started",
      "Development attempt 1 completed",
      "Testing attempt 1 started",
      "Testing attempt 1 failed",
      "Development attempt 2 started",
      "Testing attempt 2 started",
    ]);
  });

  it("uses captured CAB labels in assignment and removal history while keeping active membership current", async () => {
    const removed = {
      ...approval("Former", "pending", "carol"),
      approverId: null, approver: undefined, approverLabel: "Former CAB Snapshot",
      removedAt: decidedAt, removedById: "manager", removedByLabel: "Manager Snapshot",
      removedBy: { id: "manager", username: "manager", firstName: "Updated", lastName: "Manager Profile" },
    };
    const active = {
      ...approval("Current", "pending", "bob"),
      approverLabel: "Current CAB Snapshot",
      approver: { id: "bob", username: "bob", firstName: "Updated", lastName: "Active Profile" },
      createdAt: "2026-06-03T09:00:00.000Z",
    };
    const { user } = await openApprovals([active], ["carol"], [removed]);
    const approvalsPanel = screen.getByRole("tabpanel", { name: "Approvals (1)" });
    expect(within(approvalsPanel).getByText("Updated Active Profile")).toBeTruthy();
    expect(within(approvalsPanel).getByRole("region", { name: "Removed CAB assignments" }).textContent).toContain("Former CAB Snapshot");

    await user.click(screen.getByRole("tab", { name: "Timeline" }));
    const panel = screen.getByRole("tabpanel", { name: "Timeline" });
    const labels = within(panel).getAllByText(/^(Created|CAB approver assigned:|CAB approver removed:)/).map(el => el.textContent);
    expect(labels).toEqual([
      "Created",
      "CAB approver assigned: Former CAB Snapshot",
      "CAB approver removed: Former CAB Snapshot by Manager Snapshot",
      "CAB approver assigned: Current CAB Snapshot",
    ]);
    expect(within(panel).queryByText("Updated Active Profile")).toBeNull();
    expect(within(panel).queryByText("Updated Manager Profile")).toBeNull();
    const removal = within(panel).getByText("CAB approver removed: Former CAB Snapshot by Manager Snapshot").parentElement!;
    expect(within(removal).getByText(new RegExp(appFormatDateTime(decidedAt)))).toBeTruthy();
    expect(within(panel).queryByRole("button")).toBeNull();
    expect(screen.getByRole("tab", { name: "Approvals (1)" })).toBeTruthy();
  });

  it("shows every CAB review reset in the timeline without adding approval records", async () => {
    const firstEscalation = {
      escalatedAt: "2026-06-02T14:30:00.000Z",
      actorId: "manager-1",
      actorLabel: "Morgan Manager",
      previousRisk: "low",
      resultingRisk: "high",
      previousType: "standard",
      resultingType: "normal",
      previousReviewVersion: 1,
      reviewVersion: 2,
    };
    const secondEscalation = {
      escalatedAt: "2026-06-03T14:30:00.000Z",
      previousRisk: "high",
      resultingRisk: "critical",
      previousType: "normal",
      resultingType: "emergency",
      previousReviewVersion: 2,
      reviewVersion: 3,
    };
    const { user } = await openApprovals([], [], [], [], undefined, 3, {
      cabEscalationHistory: [firstEscalation, secondEscalation],
    });
    await user.click(screen.getByRole("tab", { name: "Timeline" }));

    const timeline = screen.getByRole("tabpanel", { name: "Timeline" });
    const resetEvents = within(timeline).getAllByText(/^CAB review reset:/);
    expect(resetEvents.map(event => event.textContent)).toEqual([
      "CAB review reset: Review 2 by Morgan Manager",
      "CAB review reset: Review 3 by actor not recorded",
    ]);
    expect(within(timeline).getByText(/Risk: low → high · Type: standard → normal · Review 1 → 2/)).toBeTruthy();
    expect(within(timeline).getByText(/Risk: high → critical · Type: normal → emergency · Review 2 → 3/)).toBeTruthy();
    expect(within(timeline).getByText(new RegExp(appFormatDateTime(firstEscalation.escalatedAt)))).toBeTruthy();
    expect(within(timeline).getByText(new RegExp(appFormatDateTime(secondEscalation.escalatedAt)))).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Approvals (0)" })).toBeTruthy();
  });

  it("shows CAB approval and rejection decisions in chronological order with saved labels, times, and comments", async () => {
    const approved = {
      ...approval("Current", "approved", "dave", "Reviewed and approved"),
      decidedAt: "2026-06-02T14:30:00.000Z",
    };
    const rejected = {
      ...approval("Former", "rejected", "former", "Needs rollback"),
      approverId: null,
      approver: undefined,
      decidedAt: "2026-06-03T14:30:00.000Z",
      removedAt: "2026-06-04T14:30:00.000Z",
      removedByLabel: "Morgan Manager",
    };
    const pending = {
      ...approval("Pending", "pending", "bob"),
      createdAt: "2026-06-05T09:00:00.000Z",
    };
    const { user } = await openApprovals([approved, pending], ["former"], [rejected]);
    await user.click(screen.getByRole("tab", { name: "Timeline" }));

    const panel = screen.getByRole("tabpanel", { name: "Timeline" });
    const labels = within(panel).getAllByText(/^CAB (approved|rejected):/).map(el => el.textContent);
    expect(labels).toEqual([
      "CAB approved: Current Reviewer",
      "CAB rejected: Former Reviewer",
    ]);

    const approvalEvent = within(panel).getByText("CAB approved: Current Reviewer").parentElement!;
    expect(within(approvalEvent).getByText("Reviewed and approved")).toBeTruthy();
    expect(within(approvalEvent).getByText(new RegExp(appFormatDateTime(approved.decidedAt)))).toBeTruthy();

    const rejectionEvent = within(panel).getByText("CAB rejected: Former Reviewer").parentElement!;
    expect(within(rejectionEvent).getByText("Needs rollback")).toBeTruthy();
    expect(within(rejectionEvent).getByText(new RegExp(appFormatDateTime(rejected.decidedAt)))).toBeTruthy();
    expect(within(panel).queryByRole("button")).toBeNull();
  });

  it("explains that prior CAB decisions do not count after risk or type escalation", async () => {
    const pending = {
      ...approval("Current", "pending", "alice"),
      decisionHistory: [{
        decision: "approved",
        comments: "Approved before escalation",
        decidedAt: decidedAt,
        supersededAt: "2026-06-03T09:00:00.000Z",
        reviewVersion: 1,
        reason: "Risk increased from low to high.",
      }],
    };
    const { panel } = await openApprovals([pending], [], [], [], undefined, 2);

    expect(within(panel).getByText("Fresh CAB review required")).toBeTruthy();
    expect(within(panel).getByText(/Earlier CAB decisions remain in history but do not count/)).toBeTruthy();
    expect(within(panel).getByText("Previous decisions (history only)")).toBeTruthy();
    expect(within(panel).getByLabelText("Superseded CAB decisions").textContent).toContain("Approved in review 1");
    expect(within(panel).getByLabelText("Superseded CAB decisions").textContent).toContain("Approved before escalation");
    expect(within(panel).getByText("Pending")).toBeTruthy();
  });

  it("flags CAB decisions recorded after implementation started with review context", async () => {
    auth.isChangeManager = true;
    const lateVote = {
      ...approval("Late", "approved", "bob", "Proceed with monitoring"),
      recordedAfterStart: true,
      decidedAt: "2026-06-02T14:30:00.000Z",
    };
    const earlierVote = {
      ...approval("Early", "rejected", "carol", "Needs more testing"),
      recordedAfterStart: false,
      decidedAt: "2026-06-02T10:00:00.000Z",
    };
    const { user, panel } = await openApprovals([lateVote, earlierVote], [], [], [], undefined, 1, {
      status: "in_progress",
      actualStart: "2026-06-02T12:00:00.000Z",
    });

    const lateStatus = within(panel).getByRole("status");
    expect(lateStatus.textContent).toContain("Decision recorded after implementation started");
    expect(lateStatus.textContent).toContain(`Work started ${appFormatDateTime("2026-06-02T12:00:00.000Z")}`);
    expect(lateStatus.textContent).toContain("This approved vote did not change the recorded change status");
    expect(within(panel).getByText("Proceed with monitoring")).toBeTruthy();
    expect(within(panel).queryByText("Decision recorded after implementation started", { selector: "p" })).toBeTruthy();
    expect(within(panel).getAllByRole("status")).toHaveLength(1);

    await user.click(screen.getByRole("tab", { name: "Timeline" }));
    const timeline = screen.getByRole("tabpanel", { name: "Timeline" });
    const lateTimelineEvent = within(timeline).getByText("CAB approved: Late Reviewer").parentElement!;
    expect(within(lateTimelineEvent).getByText("Recorded after implementation started")).toBeTruthy();
    expect(lateTimelineEvent.textContent).toContain("The vote does not change the recorded change status.");
    const earlierTimelineEvent = within(timeline).getByText("CAB rejected: Early Reviewer").parentElement!;
    expect(within(earlierTimelineEvent).queryByText("Recorded after implementation started")).toBeNull();
  });

  it("shows removed assignments as read-only history after both accounts are deleted, without affecting active counts or CAB gates", async () => {
    auth.isAdmin = true;
    const removed = {
      ...approval("Former", "pending", "carol"),
      approverId: null, approver: undefined,
      removedAt: decidedAt, removedById: null, removedByLabel: "Morgan Manager",
    };
    const { user, panel } = await openApprovals([], ["carol"], [removed]);
    const history = within(panel).getByRole("region", { name: "Removed CAB assignments" });
    expect(within(history).getByText("Former Reviewer")).toBeTruthy();
    expect(within(history).getByText(`Assigned ${appFormatDateTime(assignedAt)}`)).toBeTruthy();
    expect(within(history).getByText(`Removed ${appFormatDateTime(decidedAt)} by Morgan Manager`)).toBeTruthy();
    expect(within(history).queryByRole("button")).toBeNull();
    expect(screen.getByRole("tab", { name: "Approvals (0)" })).toBeTruthy();
    expect(within(panel).getByText("No approvers added yet.")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Details" }));
    expect(screen.getByText(/No CAB approvers have been added yet/)).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Approvals (0)" }));
    await user.click(within(panel).getByRole("combobox"));
    expect(screen.queryByRole("option", { name: "carol" })).toBeNull();
  });

  it("does not offer removed or active CAB members for assignment", async () => {
    auth.isAdmin = true;
    const { user, panel } = await openApprovals([approval("Bob", "pending", "bob")], ["carol"]);
    await user.click(within(panel).getByRole("combobox"));
    expect(screen.queryByRole("option", { name: "bob" })).toBeNull();
    expect(screen.queryByRole("option", { name: "carol" })).toBeNull();
    expect(screen.getByRole("option", { name: "alice" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "dave" })).toBeTruthy();
  });

  it("offers only explicitly active accounts for CAB assignment", async () => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "active-user", username: "active-user", firstName: "Active", lastName: "Reviewer", isActive: true },
      { id: "inactive-user", username: "inactive-user", firstName: "Inactive", lastName: "Reviewer", isActive: false },
      { id: "null-status-user", username: "null-status-user", firstName: "Null Status", lastName: "Reviewer", isActive: null },
      { id: "missing-status-user", username: "missing-status-user", firstName: "Missing Status", lastName: "Reviewer" },
    ];
    const { user, panel } = await openApprovals([], [], [], [], users);

    await user.click(within(panel).getByRole("combobox"));

    expect(screen.getByRole("option", { name: "Active Reviewer" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Inactive Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Null Status Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Missing Status Reviewer" })).toBeNull();
  });

  it("offers only active change and stage assignees while keeping saved inactive assignments visible", async () => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "active-user", username: "active", firstName: "Active", lastName: "Person", isActive: true },
      { id: "inactive-user", username: "inactive", firstName: "Inactive", lastName: "Person", isActive: false },
      { id: "null-status-user", username: "null-status", firstName: "Null Status", lastName: "Person", isActive: null },
      { id: "missing-status-user", username: "missing-status", firstName: "Missing Status", lastName: "Person" },
    ];
    const inactiveAssignee = { id: "inactive-user", username: "inactive", firstName: "Inactive", lastName: "Person", isActive: false };
    const stages: StageTimelineFixture[] = [{
      id: "stage-1", environment: "development", status: "pending", startedAt: null, completedAt: null,
      assignedToId: inactiveAssignee.id, assignedTo: inactiveAssignee,
    }];
    const { user } = await openApprovals([], [], [], stages, users, 1, {
      assignedToId: inactiveAssignee.id,
      assignedTo: inactiveAssignee,
    });

    await user.click(screen.getByRole("tab", { name: "Details" }));
    expect(screen.getAllByText("Inactive Person").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Inactive account")).toHaveLength(2);
    await user.click(screen.getByRole("tab", { name: /Environment/ }));
    expect(screen.getAllByText("Inactive Person").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Inactive account")).toHaveLength(2);

    const reassignButtons = screen.getAllByRole("button", { name: "Reassign" });
    await user.click(reassignButtons[reassignButtons.length - 1]);
    const stageDialog = screen.getAllByRole("dialog").at(-1)!;
    await user.click(within(stageDialog).getByRole("combobox"));
    expect(screen.getByRole("option", { name: "Active Person" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Inactive Person" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Null Status Person" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Missing Status Person" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(within(stageDialog).getByRole("button", { name: "Cancel" }));

    await user.click(screen.getAllByRole("button", { name: "Reassign" })[0]);
    const changeAssignDialog = screen.getAllByRole("dialog").at(-1)!;
    await user.click(within(changeAssignDialog).getAllByRole("combobox")[0]);
    expect(screen.getByRole("option", { name: "Active Person" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Inactive Person" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Null Status Person" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Missing Status Person" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(within(changeAssignDialog).getByRole("button", { name: "Cancel" }));

    queryClient.setQueryData(["/api/cmdb/change-options"], { applications: [], servers: [], assets: [] });
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editDialog = screen.getByRole("dialog", { name: "Edit Change" });
    await user.click(within(editDialog).getAllByRole("combobox")[4]);
    expect(screen.getByRole("option", { name: "Active Person" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Inactive Person" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Null Status Person" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Missing Status Person" })).toBeNull();
  });

  it("refreshes stage assignees when the picker opens after an account becomes inactive", async () => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const stages: StageTimelineFixture[] = [{
      id: "stage-1", environment: "development", status: "pending", startedAt: null, completedAt: null,
    }];
    const { user } = await openApprovals([], [], [], stages, users);
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));

    let resolveRefresh!: (response: { ok: boolean; json: () => Promise<UserSummaryFixture[]> }) => void;
    const refreshResponse = new Promise<{ ok: boolean; json: () => Promise<UserSummaryFixture[]> }>(resolve => {
      resolveRefresh = resolve;
    });
    const userListRequests = vi.fn(() => refreshResponse);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return userListRequests();
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(screen.getByRole("tab", { name: /Environment/ }));
    await user.click(screen.getAllByRole("button", { name: "Assign" }).at(-1)!);
    const stageDialog = screen.getByRole("dialog", { name: "Assign: Development" });
    expect(await within(stageDialog).findByText("Refreshing account eligibility…")).toBeTruthy();
    expect(userListRequests).toHaveBeenCalledTimes(1);
    expect(within(stageDialog).getByRole("combobox").hasAttribute("data-disabled")).toBe(true);

    await act(async () => {
      resolveRefresh({
        ok: true,
        json: async () => [users[0], { ...users[1], isActive: false }],
      });
    });

    const assigneePicker = within(stageDialog).getByRole("combobox");
    await waitFor(() => expect(assigneePicker.hasAttribute("data-disabled")).toBe(false));
    await user.click(assigneePicker);
    expect(screen.getByRole("option", { name: "Alice" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
  });

  it("does not offer cached stage assignees when the eligibility refresh fails", async () => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const stages: StageTimelineFixture[] = [{
      id: "stage-1", environment: "development", status: "pending", startedAt: null, completedAt: null,
    }];
    const { user } = await openApprovals([], [], [], stages, users);
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));
    const userListRequests = vi.fn(async () => ({ ok: false, status: 503, text: async () => "Temporary user-list failure" }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return userListRequests();
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(screen.getByRole("tab", { name: /Environment/ }));
    await user.click(screen.getAllByRole("button", { name: "Assign" }).at(-1)!);
    const stageDialog = screen.getByRole("dialog", { name: "Assign: Development" });
    expect(await within(stageDialog).findByRole("alert")).toBeTruthy();
    expect(userListRequests).toHaveBeenCalledTimes(1);
    expect(within(stageDialog).getByRole("combobox").hasAttribute("data-disabled")).toBe(true);
    expect(within(stageDialog).getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
  });

  it("refreshes change assignees after page load before assignment and edit choices appear", async () => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { user } = await openApprovals([], [], [], [], users);
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));

    const latestUsers = [
      users[0],
      { ...users[1], isActive: false },
    ];
    const userListRequests = vi.fn(async () => ({ ok: true, json: async () => latestUsers }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return userListRequests();
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(within(screen.getByRole("dialog", { name: "CAB review fixture" })).getByRole("button", { name: "Assign" }));
    const assignmentDialog = screen.getByRole("dialog", { name: "Assign Change" });
    await user.click(within(assignmentDialog).getAllByRole("combobox")[0]);
    await waitFor(() => expect(userListRequests).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("option", { name: "Alice" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(within(assignmentDialog).getByRole("button", { name: "Cancel" }));

    queryClient.setQueryData(["/api/cmdb/change-options"], impactOptions);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editDialog = screen.getByRole("dialog", { name: "Edit Change" });
    expect(userListRequests).toHaveBeenCalledTimes(2);
    await user.click(within(editDialog).getAllByRole("combobox")[4]);
    expect(screen.getByRole("option", { name: "Alice" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
  });

  it("does not show cached change assignees when a refresh fails", async () => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { user } = await openApprovals([], [], [], [], users);
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));

    const userListRequests = vi.fn(async () => ({ ok: false, status: 503, text: async () => "Temporary user-list failure" }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return userListRequests();
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(within(screen.getByRole("dialog", { name: "CAB review fixture" })).getByRole("button", { name: "Assign" }));
    let assignmentDialog = screen.getByRole("dialog", { name: "Assign Change" });
    expect(await within(assignmentDialog).findByRole("alert")).toBeTruthy();
    await user.click(within(assignmentDialog).getAllByRole("combobox")[0]);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(within(assignmentDialog).getByRole("button", { name: "Cancel" }));

    queryClient.setQueryData(["/api/cmdb/change-options"], impactOptions);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editDialog = screen.getByRole("dialog", { name: "Edit Change" });
    expect(await within(editDialog).findByRole("alert")).toBeTruthy();
    expect(userListRequests).toHaveBeenCalledTimes(2);
    await user.click(within(editDialog).getAllByRole("combobox")[4]);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
  });

  async function verifyAssigneeRecoveryFor(path: "assignment" | "edit") {
    auth.isAdmin = true;
    const cachedUsers = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const freshUsers = [
      cachedUsers[0],
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: false },
      { id: "fresh-reviewer", username: "fresh", firstName: "Fresh", lastName: "Reviewer", isActive: true },
      { id: "disabled-reviewer", username: "disabled", firstName: "Disabled", lastName: "Reviewer", isActive: false },
    ];
    const { user } = await openApprovals([], [], [], [], cachedUsers, 1, { impactAnalysis });
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));

    let requestCount = 0;
    const userListRequests = vi.fn(async () => {
      requestCount += 1;
      return requestCount === 1
        ? { ok: false, status: 503, text: async () => "Temporary user-list failure" }
        : { ok: true, json: async () => freshUsers };
    });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return userListRequests();
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    const detailDialog = screen.getByRole("dialog", { name: "CAB review fixture" });
    if (path === "assignment") {
      await user.click(within(detailDialog).getByRole("button", { name: "Assign" }));
    } else {
      queryClient.setQueryData(["/api/cmdb/change-options"], impactOptions);
      await user.click(within(detailDialog).getByRole("button", { name: "Edit" }));
    }
    const assigneeDialog = screen.getByRole("dialog", {
      name: path === "assignment" ? "Assign Change" : "Edit Change",
    });
    expect(await within(assigneeDialog).findByRole("alert")).toBeTruthy();
    expect(userListRequests).toHaveBeenCalledTimes(1);

    const assigneePicker = path === "assignment"
      ? within(assigneeDialog).getAllByRole("combobox")[0]
      : within(assigneeDialog).getAllByRole("combobox")[4];
    await user.click(assigneePicker);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Fresh Reviewer" })).toBeNull();
    await user.keyboard("{Escape}");

    await user.click(within(assigneeDialog).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(assigneeDialog).queryByRole("alert")).toBeNull());
    expect(userListRequests).toHaveBeenCalledTimes(2);
    await user.click(assigneePicker);
    expect(await screen.findByRole("option", { name: "Fresh Reviewer" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Alice" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Disabled Reviewer" })).toBeNull();
  }

  it.each(["assignment", "edit"] as const)(
    "restores only currently active assignee choices after retrying a failed %s refresh",
    verifyAssigneeRecoveryFor,
  );

  it("keeps the newest assignee result when assignment and edit refreshes finish out of order", async () => {
    auth.isAdmin = true;
    const cachedUsers = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Cached", lastName: "Reviewer", isActive: true },
    ];
    const olderUsers = [
      cachedUsers[0],
      { id: "older-reviewer", username: "older", firstName: "Older", lastName: "Result", isActive: true },
    ];
    const newerUsers = [
      cachedUsers[0],
      { id: "newer-reviewer", username: "newer", firstName: "Newer", lastName: "Result", isActive: true },
      { id: "disabled-reviewer", username: "disabled", firstName: "Disabled", lastName: "Result", isActive: false },
    ];
    const { user } = await openApprovals([], [], [], [], cachedUsers, 1, { impactAnalysis });
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));

    type UserResponse = { ok: boolean; json: () => Promise<UserSummaryFixture[]> };
    const pendingUserResponses: Array<(response: UserResponse) => void> = [];
    const userListRequests = vi.fn(() => new Promise<UserResponse>(resolve => {
      pendingUserResponses.push(resolve);
    }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return userListRequests();
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    const detailDialog = screen.getByRole("dialog", { name: "CAB review fixture" });
    await user.click(within(detailDialog).getByRole("button", { name: "Assign" }));
    const assignmentDialog = screen.getByRole("dialog", { name: "Assign Change" });
    expect(await within(assignmentDialog).findByText("Refreshing account eligibility…")).toBeTruthy();
    expect(userListRequests).toHaveBeenCalledTimes(1);

    await user.click(within(assignmentDialog).getByRole("button", { name: "Cancel" }));
    queryClient.setQueryData(["/api/cmdb/change-options"], impactOptions);
    await user.click(within(screen.getByRole("dialog", { name: "CAB review fixture" })).getByRole("button", { name: "Edit" }));
    expect(userListRequests).toHaveBeenCalledTimes(2);
    expect(pendingUserResponses).toHaveLength(2);

    await act(async () => {
      pendingUserResponses[1]({ ok: true, json: async () => newerUsers });
    });
    const editDialog = await screen.findByRole("dialog", { name: "Edit Change" });
    const editAssigneePicker = within(editDialog).getAllByRole("combobox")[4];
    await user.click(editAssigneePicker);
    expect(await screen.findByRole("option", { name: "Newer Result" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Older Result" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Disabled Result" })).toBeNull();
    await user.keyboard("{Escape}");

    await act(async () => {
      pendingUserResponses[0]({ ok: true, json: async () => olderUsers });
    });
    await waitFor(() => expect(queryClient.getQueryData<UserSummaryFixture[]>(["/api/users"])).toEqual(newerUsers));
    await user.click(editAssigneePicker);
    expect(screen.getByRole("option", { name: "Newer Result" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Older Result" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Disabled Result" })).toBeNull();
  });

  it("refreshes account eligibility each time the CAB approver picker opens", async () => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { user, panel } = await openApprovals([], [], [], [], users);
    let latestUsers = users;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return { ok: true, json: async () => latestUsers };
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(within(panel).getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Riley Reviewer" })).toBeTruthy();
    await user.keyboard("{Escape}");
    latestUsers = users.map(account => account.id === "reviewer" ? { ...account, isActive: false } : account);

    await user.click(within(panel).getByRole("combobox"));

    await waitFor(() => expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull());
    expect(screen.getByRole("option", { name: "Alice" })).toBeTruthy();
  });

  it.each([
    ["successful", true],
    ["failed", false],
  ] as const)("keeps the CAB picker closed after a dismissed %s refresh", async (_outcome, succeeds) => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { user, panel } = await openApprovals([], [], [], [], users);
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));

    let resolveUserList!: (response: {
      ok: boolean;
      status: number;
      json: () => Promise<UserSummaryFixture[]>;
      text: () => Promise<string>;
    }) => void;
    const pendingResponse = new Promise<{
      ok: boolean;
      status: number;
      json: () => Promise<UserSummaryFixture[]>;
      text: () => Promise<string>;
    }>(resolve => { resolveUserList = resolve; });
    const userListRequests = vi.fn(() => pendingResponse);
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url === "/api/users") return userListRequests();
      return Promise.resolve({ ok: true, json: async () => [] });
    }));

    const picker = within(panel).getByRole("combobox");
    await user.click(picker);
    await waitFor(() => expect(userListRequests).toHaveBeenCalledTimes(1));
    expect(picker.getAttribute("aria-expanded")).toBe("true");

    await user.keyboard("{Escape}");
    expect(picker.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      resolveUserList({
        ok: succeeds,
        status: succeeds ? 200 : 503,
        json: async () => users,
        text: async () => "Temporary user-list failure",
      });
      await pendingResponse;
    });
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));

    expect(picker.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("resets the CAB picker when opening another change during a pending retry", async () => {
    auth.isAdmin = true;
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { user, panel } = await openApprovals([], [], [], [], users);
    const firstChange = change([]);
    const secondChange = {
      ...change([]),
      id: "change-2",
      changeNumber: "CHG-2",
      title: "Second CAB review fixture",
    };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], {
      changes: [firstChange, secondChange],
      total: 2,
    });

    let resolveRetry!: (response: {
      ok: boolean;
      status: number;
      json: () => Promise<UserSummaryFixture[]>;
      text: () => Promise<string>;
    }) => void;
    const pendingRetry = new Promise<{
      ok: boolean;
      status: number;
      json: () => Promise<UserSummaryFixture[]>;
      text: () => Promise<string>;
    }>(resolve => { resolveRetry = resolve; });
    let userListRequestCount = 0;
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url === "/api/users") {
        userListRequestCount += 1;
        if (userListRequestCount === 1) {
          return Promise.resolve({
            ok: false,
            status: 503,
            json: async () => [],
            text: async () => "Temporary user-list failure",
          });
        }
        return pendingRetry;
      }
      if (url === "/api/changes/change-1") return Promise.resolve({ ok: true, json: async () => firstChange });
      if (url === "/api/changes/change-2") return Promise.resolve({ ok: true, json: async () => secondChange });
      if (url.startsWith("/api/changes?")) {
        return Promise.resolve({ ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) });
      }
      if (url === "/api/changes/pending-votes") return Promise.resolve({ ok: true, json: async () => [] });
      return Promise.resolve({ ok: true, json: async () => [] });
    }));

    await user.click(within(panel).getByRole("combobox"));
    expect(await within(panel).findByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(userListRequestCount).toBe(2));

    const firstDialog = screen.getByRole("dialog", { name: "CAB review fixture" });
    await user.click(within(firstDialog).getAllByRole("button", { name: "Close" })[0]);
    await user.click(await screen.findByText("Second CAB review fixture"));
    await user.click(screen.getByRole("tab", { name: /Approvals \(/ }));

    const secondPanel = within(screen.getByRole("tabpanel", { name: /Approvals \(/ }));
    const secondPicker = secondPanel.getByRole("combobox");
    const secondAddButton = secondPanel.getByRole("button", { name: "Add Approver" }) as HTMLButtonElement;
    expect(secondPicker.getAttribute("aria-expanded")).toBe("false");
    expect(secondPicker.textContent).toContain("Select a user…");
    expect(secondAddButton.disabled).toBe(true);

    await act(async () => {
      resolveRetry({
        ok: true,
        status: 200,
        json: async () => users,
        text: async () => "",
      });
      await pendingRetry;
    });
    await waitFor(() => expect(queryClient.getQueryState(["/api/users"])?.fetchStatus).toBe("idle"));

    expect(secondPicker.getAttribute("aria-expanded")).toBe("false");
    expect(secondPicker.textContent).toContain("Select a user…");
    expect(secondAddButton.disabled).toBe(true);
  });

  it("refreshes CAB account eligibility while the Approvals tab is visible", async () => {
    auth.isAdmin = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    await openApprovals([], [], [], [], users);
    const userListRequests = vi.fn(async () => ({ ok: true, json: async () => users }));
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url === "/api/users") return userListRequests();
      return Promise.resolve({ ok: true, json: async () => [] });
    }));

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });

    expect(userListRequests).toHaveBeenCalledTimes(1);
  });

  it("pauses CAB account refresh while hidden and resumes when visible", async () => {
    auth.isAdmin = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    await openApprovals([], [], [], [], users);
    const userListRequests = vi.fn(async () => ({ ok: true, json: async () => users }));
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url === "/api/users") return userListRequests();
      return Promise.resolve({ ok: true, json: async () => [] });
    }));

    try {
      await act(async () => { focusManager.setFocused(false); });
      await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
      expect(userListRequests).not.toHaveBeenCalled();

      await act(async () => { focusManager.setFocused(true); });
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      await waitFor(() => expect(userListRequests).toHaveBeenCalled());
    } finally {
      await act(async () => { focusManager.setFocused(true); });
    }
  });

  it("stops CAB account polling after change-management permission is revoked", async () => {
    auth.isChangeManager = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { rerender, panel } = await openApprovals([], [], [], [], users);
    const userListRequests = vi.fn(async () => ({ ok: true, json: async () => users }));
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url === "/api/users") return userListRequests();
      return Promise.resolve({ ok: true, json: async () => [] });
    }));

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(userListRequests).toHaveBeenCalledTimes(1);
    expect(within(panel).getByRole("button", { name: "Add Approver" })).toBeTruthy();

    auth.isChangeManager = false;
    rerender(<QueryClientProvider client={queryClient}><Changes /></QueryClientProvider>);
    expect(within(panel).queryByRole("button", { name: "Add Approver" })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });

    expect(userListRequests).toHaveBeenCalledTimes(1);
  });

  it("fails closed after a scheduled CAB user refresh fails and recovers from a later poll", async () => {
    auth.isAdmin = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const cachedUsers = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const currentUsers = [
      cachedUsers[0],
      { id: "fresh-reviewer", username: "fresh", firstName: "Fresh", lastName: "Reviewer", isActive: true },
      { id: "disabled-reviewer", username: "disabled", firstName: "Disabled", lastName: "Reviewer", isActive: false },
    ];
    const { user } = await openApprovals([], [], [], [], cachedUsers);
    let userListRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") {
        userListRequests++;
        if (userListRequests === 2) {
          return { ok: false, status: 503, text: async () => "Temporary user-list failure" };
        }
        return { ok: true, json: async () => userListRequests === 1 ? cachedUsers : currentUsers };
      }
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    const panel = within(screen.getByRole("tabpanel", { name: /Approvals \(/ }));
    await user.click(panel.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Riley Reviewer" }));
    const addButton = panel.getByRole("button", { name: "Add Approver" }) as HTMLButtonElement;
    expect(addButton.disabled).toBe(false);
    expect(userListRequests).toBe(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(await panel.findByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeTruthy();
    expect(userListRequests).toBe(2);
    expect(addButton.disabled).toBe(true);
    expect(panel.getByText("Select a user…")).toBeTruthy();
    expect(queryClient.getQueryData<UserSummaryFixture[]>(["/api/users"])?.some(account => account.id === "reviewer" && account.isActive)).toBe(true);

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    await waitFor(() => {
      expect(userListRequests).toBe(3);
      expect(queryClient.getQueryData<UserSummaryFixture[]>(["/api/users"])).toEqual(currentUsers);
      expect(panel.queryByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeNull();
    });

    await user.click(panel.getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Fresh Reviewer" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Disabled Reviewer" })).toBeNull();
    expect(addButton.disabled).toBe(true);
  });

  it("stops CAB account polling after leaving Approvals or closing change details", async () => {
    auth.isAdmin = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { user } = await openApprovals([], [], [], [], users);
    const userListRequests = vi.fn(async () => ({ ok: true, json: async () => users }));
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url === "/api/users") return userListRequests();
      return Promise.resolve({ ok: true, json: async () => [] });
    }));

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(userListRequests).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("tab", { name: "Details" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(userListRequests).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("tab", { name: /Approvals \(/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(userListRequests).toHaveBeenCalledTimes(2);

    await user.click(screen.getByLabelText("Close"));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(userListRequests).toHaveBeenCalledTimes(2);
  });

  it("keeps CAB candidates unavailable after a malformed user response until retry succeeds", async () => {
    auth.isAdmin = true;
    const cachedUsers = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const freshUsers = [
      cachedUsers[0],
      { id: "fresh-reviewer", username: "fresh", firstName: "Fresh", lastName: "Reviewer", isActive: true },
      { id: "disabled-reviewer", username: "disabled", firstName: "Disabled", lastName: "Reviewer", isActive: false },
    ];
    const { user, panel } = await openApprovals([], [], [], [], cachedUsers);
    let userListRequests = 0;
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url === "/api/users") {
        userListRequests += 1;
        if (userListRequests === 1) {
          return Promise.resolve({ ok: true, json: async () => ({ users: freshUsers }) });
        }
        if (userListRequests === 2) {
          return Promise.resolve({ ok: true, json: async () => [{ id: "incomplete-account" }] });
        }
        return Promise.resolve({ ok: true, json: async () => freshUsers });
      }
      if (url.startsWith("/api/changes?")) return Promise.resolve({ ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) });
      if (url === "/api/changes/pending-votes") return Promise.resolve({ ok: true, json: async () => [] });
      if (url === "/api/changes/change-1") return Promise.resolve({ ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] });
      return Promise.resolve({ ok: true, json: async () => [] });
    }));

    await user.click(within(panel).getByRole("combobox"));
    expect(await within(panel).findByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeTruthy();
    const addButton = within(panel).getByRole("button", { name: "Add Approver" }) as HTMLButtonElement;
    expect(addButton.disabled).toBe(true);
    expect((within(panel).getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Fresh Reviewer" })).toBeNull();
    expect(userListRequests).toBe(1);

    fireEvent.click(within(panel).getByRole("button", { name: "Retry" }));
    expect(await within(panel).findByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeTruthy();
    expect(addButton.disabled).toBe(true);
    expect((within(panel).getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Fresh Reviewer" })).toBeNull();
    expect(userListRequests).toBe(2);

    fireEvent.click(within(panel).getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("option", { name: "Fresh Reviewer" })).toBeTruthy();
    expect(within(panel).queryByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeNull();
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Disabled Reviewer" })).toBeNull();
    expect(userListRequests).toBe(3);

    fireEvent.click(screen.getByRole("option", { name: "Fresh Reviewer" }));
    expect(addButton.disabled).toBe(false);
  });

  async function verifyCabCandidateRecoveryForRole(role: "administrator" | "change manager") {
    auth.isAdmin = role === "administrator";
    auth.isChangeManager = role === "change manager";
    const cachedUsers = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const freshUsers = [
      cachedUsers[0],
      { id: "fresh-reviewer", username: "fresh", firstName: "Fresh", lastName: "Reviewer", isActive: true },
      { id: "disabled-reviewer", username: "disabled", firstName: "Disabled", lastName: "Reviewer", isActive: false },
    ];
    // Freeze background polling, not React Query's notification timeouts.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { user, panel } = await openApprovals([], [], [], [], cachedUsers);
    let userListRequests = 0;
    let rejectInitialUserListRequest!: (error: Error) => void;
    let rejectFirstRetry!: (error: Error) => void;
    let resolveSecondRetry!: (response: unknown) => void;
    const initialRequest = new Promise((_, reject) => { rejectInitialUserListRequest = reject; });
    const firstRetryRequest = new Promise((_, reject) => { rejectFirstRetry = reject; });
    const secondRetryRequest = new Promise(resolve => { resolveSecondRetry = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") {
        userListRequests++;
        if (userListRequests === 1) return initialRequest;
        if (userListRequests === 2) return firstRetryRequest;
        return secondRetryRequest;
      }
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(within(panel).getByRole("combobox"));

    expect(await within(panel).findByText("Refreshing account eligibility…")).toBeTruthy();
    expect(userListRequests).toBe(1);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    await act(async () => { rejectInitialUserListRequest(new Error("Temporary user-list failure")); });
    expect(await within(panel).findByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeTruthy();
    expect(userListRequests).toBe(1); // No automatic retry/backoff.
    expect(queryClient.getQueryData<UserSummaryFixture[]>(["/api/users"])?.some(account => account.id === "reviewer" && account.isActive)).toBe(true);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect((within(panel).getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(false);
    const addButton = within(panel).getByText("Add Approver").closest("button") as HTMLButtonElement;
    expect(addButton.disabled).toBe(true);

    fireEvent.click(within(panel).getByText("Retry").closest("button")!);
    expect(await within(panel).findByText("Refreshing account eligibility…")).toBeTruthy();
    expect(userListRequests).toBe(2);
    expect(addButton.disabled).toBe(true);
    await act(async () => { rejectFirstRetry(new Error("Temporary user-list failure")); });
    expect(await within(panel).findByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeTruthy();
    expect(userListRequests).toBe(2);
    expect(queryClient.getQueryData<UserSummaryFixture[]>(["/api/users"])?.some(account => account.id === "reviewer" && account.isActive)).toBe(true);
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Fresh Reviewer" })).toBeNull();
    expect((within(panel).getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(false);
    expect(addButton.disabled).toBe(true);

    fireEvent.click(within(panel).getByText("Retry").closest("button")!);
    expect(await within(panel).findByText("Refreshing account eligibility…")).toBeTruthy();
    expect(userListRequests).toBe(3);
    expect(addButton.disabled).toBe(true);
    expect(screen.queryByRole("option", { name: "Fresh Reviewer" })).toBeNull();
    await act(async () => { resolveSecondRetry({ ok: true, json: async () => freshUsers }); });

    expect(await screen.findByRole("option", { name: "Fresh Reviewer" })).toBeTruthy();
    expect(within(panel).queryByText("Could not refresh account eligibility. No users are available until a refresh succeeds.")).toBeNull();
    expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Disabled Reviewer" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Fresh Reviewer" }));
    expect(addButton.disabled).toBe(false);
    expect(userListRequests).toBe(3);
  }

  it.each(["administrator", "change manager"] as const)(
    "hides cached CAB candidates after refresh failures and restores them only after retry succeeds for a %s",
    verifyCabCandidateRecoveryForRole,
  );

  it("removes a disabled account from an open picker and disables its selected assignment", async () => {
    auth.isAdmin = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { user, panel } = await openApprovals([], [], [], [], users);
    let latestUsers = users;
    const userRequests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") {
        userRequests.push(url);
        return { ok: true, json: async () => latestUsers };
      }
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(within(panel).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Riley Reviewer" }));
    const addButton = within(panel).getByRole("button", { name: "Add Approver" }) as HTMLButtonElement;
    expect(addButton.disabled).toBe(false);

    latestUsers = users.map(account => account.id === "reviewer" ? { ...account, isActive: false } : account);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });

    expect(userRequests.length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(queryClient.getQueryData<UserSummaryFixture[]>(["/api/users"])?.find(account => account.id === "reviewer")?.isActive).toBe(false);
      expect(screen.queryByRole("option", { name: "Riley Reviewer" })).toBeNull();
      expect(addButton.disabled).toBe(true);
    });
    expect(within(panel).getByText("This account was disabled and can’t be added. Select another active account.")).toBeTruthy();

    await user.click(within(panel).getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Alice" })).toBeTruthy();
    await user.click(screen.getByRole("option", { name: "Alice" }));

    expect(within(panel).queryByText("This account was disabled and can’t be added. Select another active account.")).toBeNull();
    expect(addButton.disabled).toBe(false);
  });

  it("explains when a selected account was deleted from the refreshed user list", async () => {
    auth.isAdmin = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
    ];
    const { user, panel } = await openApprovals([], [], [], [], users);
    let latestUsers = users;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return { ok: true, json: async () => latestUsers };
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(within(panel).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Riley Reviewer" }));
    const addButton = within(panel).getByRole("button", { name: "Add Approver" }) as HTMLButtonElement;
    expect(addButton.disabled).toBe(false);

    latestUsers = users.filter(account => account.id !== "reviewer");
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });

    await waitFor(() => {
      expect(queryClient.getQueryData<UserSummaryFixture[]>(["/api/users"])?.some(account => account.id === "reviewer")).toBe(false);
      expect(addButton.disabled).toBe(true);
    });
    expect(within(panel).getByText("This account no longer exists. Select another active account.")).toBeTruthy();
    expect(within(panel).queryByText("This account was disabled and can’t be added. Select another active account.")).toBeNull();

    await user.click(within(panel).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Alice" }));
    expect(within(panel).queryByText("This account no longer exists. Select another active account.")).toBeNull();
    expect(addButton.disabled).toBe(false);
  });

  it("explains when refreshed change details show the selected account was assigned", async () => {
    auth.isAdmin = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const users = [
      { id: "alice", username: "alice", firstName: "Alice", lastName: null, isActive: true },
      { id: "reviewer", username: "reviewer", firstName: "Riley", lastName: "Reviewer", isActive: true },
      { id: "replacement", username: "replacement", firstName: "Morgan", lastName: "Reviewer", isActive: true },
    ];
    const { user, panel } = await openApprovals([], [], [], [], users);
    let latestChange = change([]);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/users") return { ok: true, json: async () => users };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => latestChange };
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      return { ok: true, json: async () => [] };
    }));

    await user.click(within(panel).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Riley Reviewer" }));
    const addButton = within(panel).getByRole("button", { name: "Add Approver" }) as HTMLButtonElement;
    expect(addButton.disabled).toBe(false);

    // A different manager adds Riley after the first manager selected them.
    latestChange = change([approval("Riley", "pending", "reviewer")]);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    await waitFor(() => {
      expect(addButton.disabled).toBe(true);
      expect(within(panel).getByText("This account is already assigned as a CAB approver. Select another active account.")).toBeTruthy();
    });

    await user.click(within(panel).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "Morgan Reviewer" }));
    expect(within(panel).queryByText("This account is already assigned as a CAB approver. Select another active account.")).toBeNull();
    expect(addButton.disabled).toBe(false);
  });

  it("hides self-assignment for a previously removed member", async () => {
    const { panel } = await openApprovals([], ["alice"]);
    expect(within(panel).queryByRole("button", { name: "Add myself as approver" })).toBeNull();
    expect(within(panel).getByText("No approvers added yet.")).toBeTruthy();
  });

  it("renders approver, badge, comment and decision or assignment timestamp for every state", async () => {
    const { panel } = await openApprovals([
      approval("Pending", "pending", "bob"),
      approval("Legacy", null, "carol"),
      approval("Approved", "approved", "dave", "Looks safe"),
      approval("Rejected", "rejected", "erin", "Needs rollback"),
    ]);
    for (const [name, badge, comment, timestamp] of [
      ["Pending", "Pending", "No comment yet.", `Assigned ${appFormatDateTime(assignedAt)}`],
      ["Legacy", "Pending", "No comment yet.", `Assigned ${appFormatDateTime(assignedAt)}`],
      ["Approved", "Approved", "Looks safe", `Decided ${appFormatDateTime(decidedAt)}`],
      ["Rejected", "Rejected", "Needs rollback", `Decided ${appFormatDateTime(decidedAt)}`],
    ]) {
      const row = within(panel).getByText(`${name} Reviewer`).closest(".rounded-md")!;
      expect(within(row as HTMLElement).getByText(badge)).toBeTruthy();
      expect(within(row as HTMLElement).getByText(comment)).toBeTruthy();
      expect(within(row as HTMLElement).getByText(timestamp)).toBeTruthy();
    }
  });

  it("shows deleted account decisions and explains how to resolve an orphaned pending vote", async () => {
    auth.isAdmin = true;
    const decided = { ...approval("Former", "approved", "former", "Signed off"), approverId: null, approver: undefined };
    const pending = { ...approval("Departed", "pending", "departed"), approverId: null, approver: undefined };
    const { panel } = await openApprovals([decided, pending]);
    expect(within(panel).getByText("Former Reviewer (deleted account)")).toBeTruthy();
    expect(within(panel).getByText("Signed off")).toBeTruthy();
    expect(within(panel).getByText("Departed Reviewer (deleted account)")).toBeTruthy();
    expect(within(panel).getByText(/change manager must remove this pending assignment/)).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("warns managers about disabled pending approvers and keeps manager removal available", async () => {
    auth.isAdmin = true;
    auth.userId = "bob";
    const disabled = {
      ...approval("Bob", "pending", "bob"),
      approver: { id: "bob", username: "bob", firstName: "Bob", lastName: "Reviewer", isActive: false },
    };
    const { panel } = await openApprovals([disabled]);

    expect(within(panel).getByText(/This account is disabled, so this pending vote cannot be cast and is blocking CAB approval/)).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Remove Bob Reviewer as CAB approver" })).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Reject" })).toBeNull();
    expect(within(panel).getByText("Pending")).toBeTruthy();
  });

  it("shows the retry message when a CAB removal fails because audit storage is unavailable", async () => {
    auth.isAdmin = true;
    auth.userId = "alice";
    const { user, panel } = await openApprovals([approval("Bob", "pending", "bob")]);
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (options?.method === "DELETE") {
        return {
          ok: false,
          status: 503,
          text: async () => JSON.stringify({
            message: "CAB approver was not removed because the audit record could not be saved. Please try again later.",
            code: "CAB_AUDIT_UNAVAILABLE",
          }),
        } as Response;
      }
      return normalFetch(url, options);
    });

    await user.click(within(panel).getByRole("button", { name: "Remove Bob Reviewer as CAB approver" }));
    await user.click(screen.getByRole("button", { name: "Remove Approver" }));

    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({
      title: "Unable to remove approver",
      description: "CAB approver was not removed because the audit record could not be saved. Please try again later.",
      variant: "destructive",
    })));
    expect(toastSpy).not.toHaveBeenCalledWith(expect.objectContaining({ title: "CAB approver removed" }));
    expect(within(panel).getByText("Bob Reviewer")).toBeTruthy();
    expect(within(panel).getByText("Pending")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Remove Bob Reviewer as CAB approver" })).toBeTruthy();
  });

  it("refreshes the CAB roster after a committed removal response is lost", async () => {
    auth.isAdmin = true;
    auth.userId = "alice";
    const pending = approval("Bob", "pending", "bob");
    const { user, panel } = await openApprovals([pending]);
    const removed = {
      ...pending,
      approverId: null,
      approver: undefined,
      removedAt: decidedAt,
      removedById: "alice",
      removedByLabel: "Alice Manager",
    };
    let serverChange = change([pending]);
    let removalCommitted = false;
    let detailRefreshesAfterCommit = 0;
    const normalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      const requestUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (options?.method === "DELETE") {
        // The server commits the removal, but the client never receives its response.
        serverChange = change([], ["bob"], [removed]);
        removalCommitted = true;
        throw new TypeError("Network request failed after commit");
      }
      if (requestUrl === "/api/changes/change-1") {
        if (removalCommitted) detailRefreshesAfterCommit += 1;
        return { ok: true, json: async () => serverChange } as Response;
      }
      if (requestUrl.startsWith("/api/changes?")) {
        return { ok: true, json: async () => ({ changes: [serverChange], total: 1 }) } as Response;
      }
      return normalFetch(url, options);
    });

    await user.click(within(panel).getByRole("button", { name: "Remove Bob Reviewer as CAB approver" }));
    await user.click(screen.getByRole("button", { name: "Remove Approver" }));

    await waitFor(() => {
      expect(within(panel).getByRole("region", { name: "Removed CAB assignments" }).textContent).toContain("Bob Reviewer");
      expect(within(panel).queryByRole("button", { name: "Remove Bob Reviewer as CAB approver" })).toBeNull();
      expect(detailRefreshesAfterCommit).toBeGreaterThan(0);
    });
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({
      title: "Unable to remove approver",
      description: "Network request failed after commit",
      variant: "destructive",
    }));
    expect(toastSpy).not.toHaveBeenCalledWith(expect.objectContaining({ title: "CAB approver removed" }));
  });

  it.each([
    ["pending", "Approve", "approved"],
    [null, "Reject", "rejected"],
  ])("allows only the assigned user to cast %s approval decisions", async (decision, action, expectedDecision) => {
    const { user, panel } = await openApprovals([approval("Alice", decision, "alice")]);
    expect(within(panel).getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Reject" })).toBeTruthy();
    await user.type(within(panel).getByPlaceholderText("Optional comment for your decision…"), "Reviewed");
    await user.click(within(panel).getByRole("button", { name: action }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(
      "/api/changes/change-1/approvals/Alice",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ decision: expectedDecision, comments: "Reviewed", acknowledgedBlackoutConflicts: [] }),
      }),
    ));
  });

  it("explains that a failed vote remains pending and can be retried", async () => {
    const { user, panel } = await openApprovals([approval("Alice", "pending", "alice")]);
    let failFirstVote = true;
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === "PUT") {
        if (failFirstVote) {
          failFirstVote = false;
          return {
            ok: false,
            status: 503,
            text: async () => JSON.stringify({
              code: "CAB_VOTE_NOT_SAVED",
              message: "Your CAB vote was not recorded. The approval remains pending. Please try again.",
            }),
          } as Response;
        }
        return { ok: true, json: async () => ({ decision: "approved" }) } as Response;
      }
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) } as Response;
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] } as Response;
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] } as Response;
      if (url === "/api/users") return { ok: true, json: async () => queryClient.getQueryData(["/api/users"]) ?? [] } as Response;
      return { ok: true, json: async () => [] } as Response;
    }));

    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({
      title: "Vote not recorded",
      description: "Your CAB vote was not recorded. The approval remains pending. Please try again.",
      variant: "destructive",
    }));
    expect(within(panel).getByRole("button", { name: "Approve" })).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: "Decision recorded" }));
  });

  it.each([
    [
      "CAB_REVIEW_SUPERSEDED",
      "This vote belongs to an earlier CAB review. Review the current escalation and cast a fresh vote.",
      "Fresh CAB vote required",
      "This vote belongs to an earlier CAB review. Review the current escalation and cast a fresh vote.",
    ],
    [
      "BLACKOUT_ACKNOWLEDGEMENT_REQUIRED",
      "Review and acknowledge the current blackout conflicts before approving this change.",
      "Blackout details changed",
      "Review the current blackout period and acknowledge it before approving.",
    ],
  ])("keeps %s vote conflicts distinct from save failures", async (code, message, title, description) => {
    const { user, panel } = await openApprovals([approval("Alice", "pending", "alice")]);
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === "PUT") {
        return {
          ok: false,
          status: 409,
          text: async () => JSON.stringify({ code, message }),
        } as Response;
      }
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) } as Response;
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] } as Response;
      if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] } as Response;
      if (url === "/api/users") return { ok: true, json: async () => queryClient.getQueryData(["/api/users"]) ?? [] } as Response;
      return { ok: true, json: async () => [] } as Response;
    }));

    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({
      title,
      description,
      variant: "destructive",
    }));
  });

  it.each(["completed", "cancelled"] as const)(
    "tells the approver their late vote was recorded while the change remains %s",
    async status => {
      const { user, panel } = await openApprovals(
        [approval("Alice", "pending", "alice")],
        [],
        [],
        [],
        undefined,
        1,
        { status },
      );
      vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
        if (options?.method === "PUT") {
          return {
            ok: true,
            json: async () => ({ lateVote: true, changeStatus: status }),
          };
        }
        if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
        if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
        if (url === "/api/changes/change-1") return { ok: true, json: async () => queryClient.getQueryData<{ changes: ReturnType<typeof change>[] }>(["/api/changes", 1, "", "all", "all"])?.changes[0] };
        if (url === "/api/users") return { ok: true, json: async () => queryClient.getQueryData(["/api/users"]) ?? [] };
        return { ok: true, json: async () => [] };
      }));

      await user.click(within(panel).getByRole("button", { name: "Reject" }));

      await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({
        title: "Vote recorded after closure",
        description: `The change remains ${status}. Your vote did not reopen it.`,
      }));
    },
  );

  it("requires acknowledgement of the specific blackout dates before an assigned approver can approve", async () => {
    const blackoutConflicts = [{
      id: "freeze-1",
      title: "Quarter-end freeze",
      reason: "Financial close",
      startDate: "2026-11-12",
      endDate: "2026-11-14",
      overlapStartDate: "2026-11-13",
      overlapEndDate: "2026-11-13",
    }];
    const { user, panel } = await openApprovals(
      [approval("Alice", "pending", "alice")],
      [],
      [],
      [],
      undefined,
      1,
      { blackoutConflicts },
    );
    expect(within(panel).getByText("Quarter-end freeze")).toBeTruthy();
    expect(within(panel).getByText(/Conflict:/)).toBeTruthy();
    const approveButton = within(panel).getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(approveButton.disabled).toBe(true);

    await user.click(within(panel).getByRole("checkbox"));
    expect(approveButton.disabled).toBe(false);
    await user.click(approveButton);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(
      "/api/changes/change-1/approvals/Alice",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          decision: "approved",
          comments: "",
          acknowledgedBlackoutConflicts: [{
            id: "freeze-1",
            overlapStartDate: "2026-11-13",
            overlapEndDate: "2026-11-13",
          }],
        }),
      }),
    ));
  });

  it("refreshes the edit-form blackout warning when either scheduled date changes", async () => {
    auth.isChangeManager = true;
    queryClient.setQueryData(["/api/cmdb/change-options"], { applications: [], servers: [], assets: [] });
    const requestedRanges: string[] = [];
    let blackoutIsActive = true;
    const blackoutConflict = {
      id: "freeze-1",
      title: "Quarter-end freeze",
      reason: "Financial close",
      startDate: "2026-11-12",
      endDate: "2026-11-14",
      overlapStartDate: "2026-11-13",
      overlapEndDate: "2026-11-14",
    };
    const editChange = {
      ...change([], [], [], [], 1),
      status: "draft",
      cabRequired: false,
      scheduledStart: "2026-11-13T00:00:00.000Z",
      scheduledEnd: "2026-11-14T00:00:00.000Z",
      impactAnalysis: { selectedApplicationIds: [], selectedServerIds: [], selectedAssetIds: [], applications: [], servers: [], assets: [], affectedOwners: [] },
    };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [editChange], total: 1 });
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      if (url.startsWith("/api/changes/blackout-conflicts?")) {
        requestedRanges.push(url);
        const params = new URL(url, "http://assetflow.test").searchParams;
        const overlaps = params.get("scheduledStart")! <= blackoutConflict.endDate
          && params.get("scheduledEnd")! >= blackoutConflict.startDate;
        return { ok: true, json: async () => ({
          blackoutConflicts: overlaps && blackoutIsActive ? [blackoutConflict] : [],
        }) };
      }
      if (options?.method === "PUT") return { ok: true, json: async () => ({}) };
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) };
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] };
      if (url === "/api/changes/change-1") return { ok: true, json: async () => editChange };
      if (url === "/api/users") return { ok: true, json: async () => [] };
      if (url === "/api/cmdb/change-options") return { ok: true, json: async () => ({ applications: [], servers: [], assets: [] }) };
      return { ok: true, json: async () => [] };
    }));

    const { user } = await openApprovals([], [], [], [], undefined, 1, editChange);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = within(screen.getByRole("dialog", { name: "Edit Change" }));
    expect(await editor.findByText("Quarter-end freeze")).toBeTruthy();

    blackoutIsActive = false;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(editor.queryByText("Quarter-end freeze")).toBeNull());

    blackoutIsActive = true;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await editor.findByText("Quarter-end freeze")).toBeTruthy();

    const [startField, endField] = editor.getAllByPlaceholderText("DD-MM-YYYY");
    fireEvent.change(endField, { target: { value: "16-11-2026" } });
    await waitFor(() => expect(requestedRanges).toContain(
      "/api/changes/blackout-conflicts?scheduledStart=2026-11-13&scheduledEnd=2026-11-16",
    ));
    await waitFor(() => expect(editor.getByText("Quarter-end freeze")).toBeTruthy());

    fireEvent.change(startField, { target: { value: "15-11-2026" } });
    await waitFor(() => expect(requestedRanges).toContain(
      "/api/changes/blackout-conflicts?scheduledStart=2026-11-15&scheduledEnd=2026-11-16",
    ));
    await waitFor(() => expect(editor.queryByText("Quarter-end freeze")).toBeNull());
  });

  it("requires acknowledgement of save-time blackout conflicts before updating", async () => {
    auth.isChangeManager = true;
    queryClient.setQueryData(["/api/cmdb/change-options"], { applications: [], servers: [], assets: [] });
    const blackoutConflict = {
      id: "freeze-1",
      title: "Quarter-end freeze",
      reason: "Financial close",
      startDate: "2026-11-12",
      endDate: "2026-11-14",
      overlapStartDate: "2026-11-13",
      overlapEndDate: "2026-11-14",
    };
    const editChange = {
      ...change([], [], [], [], 1),
      status: "draft",
      cabRequired: false,
      scheduledStart: "2026-11-13T00:00:00.000Z",
      scheduledEnd: "2026-11-14T00:00:00.000Z",
      impactAnalysis: { selectedApplicationIds: [], selectedServerIds: [], selectedAssetIds: [], applications: [], servers: [], assets: [], affectedOwners: [] },
    };
    queryClient.setQueryData(["/api/changes", 1, "", "all", "all"], { changes: [editChange], total: 1 });
    const updateBodies: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      if (url === "/api/changes/change-1" && options?.method === "PUT") {
        updateBodies.push(JSON.parse(String(options.body)));
        if (updateBodies.length === 1) {
          return {
            ok: false,
            status: 409,
            text: async () => JSON.stringify({
              code: "BLACKOUT_ACKNOWLEDGEMENT_REQUIRED",
              blackoutConflicts: [blackoutConflict],
            }),
          } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      }
      if (url.startsWith("/api/changes/blackout-conflicts?")) {
        return { ok: true, json: async () => ({ blackoutConflicts: [] }) } as Response;
      }
      if (url.startsWith("/api/changes?")) return { ok: true, json: async () => queryClient.getQueryData(["/api/changes", 1, "", "all", "all"]) } as Response;
      if (url === "/api/changes/pending-votes") return { ok: true, json: async () => [] } as Response;
      if (url === "/api/changes/change-1") return { ok: true, json: async () => editChange } as Response;
      if (url === "/api/users") return { ok: true, json: async () => [] } as Response;
      if (url === "/api/cmdb/change-options") return { ok: true, json: async () => ({ applications: [], servers: [], assets: [] }) } as Response;
      return { ok: true, json: async () => [] } as Response;
    }));

    const { user } = await openApprovals([], [], [], [], undefined, 1, editChange);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = within(screen.getByRole("dialog", { name: "Edit Change" }));
    await user.click(editor.getByRole("button", { name: "Save Changes" }));
    const checkbox = await editor.findByRole("checkbox", { name: /I reviewed the current blackout periods/ });
    expect(editor.getByText("Quarter-end freeze")).toBeTruthy();
    const saveButton = editor.getByRole("button", { name: "Save Changes" }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);

    await user.click(checkbox);
    expect(saveButton.disabled).toBe(false);
    await user.click(saveButton);
    await waitFor(() => expect(updateBodies).toHaveLength(2));
    expect(updateBodies[1]).toMatchObject({
      acknowledgedBlackoutConflicts: [{
        id: "freeze-1",
        overlapStartDate: "2026-11-13",
        overlapEndDate: "2026-11-14",
      }],
    });
  });

  it("does not expose voting to another user or a signed-out visitor", async () => {
    auth.userId = "bob";
    let view = await openApprovals([approval("Alice", "pending", "alice")]);
    expect(within(view.panel).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(view.panel).queryByRole("button", { name: "Reject" })).toBeNull();
    cleanup();
    queryClient.clear();
    auth.userId = null;
    view = await openApprovals([approval("Alice", null, "alice")]);
    expect(within(view.panel).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(view.panel).queryByRole("button", { name: "Reject" })).toBeNull();
  });

  it.each(["approved", "rejected"])("never permits another vote after %s", async decision => {
    const { panel } = await openApprovals([approval("Alice", decision, "alice")]);
    expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Reject" })).toBeNull();
    expect(within(panel).queryByPlaceholderText("Optional comment for your decision…")).toBeNull();
  });
});