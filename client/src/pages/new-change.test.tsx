import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import NewChangePage from "./new-change";

const auth = vi.hoisted(() => ({ canManage: true, role: "system_admin" }));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { roles: [{ name: auth.role }] } }),
  useHasPermission: (permission: string) => auth.canManage && ["change_manage", "system_admin"].includes(permission),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const blackoutConflict = {
  id: "freeze-1",
  title: "Quarter-end freeze",
  reason: "Financial close",
  startDate: "2026-11-12",
  endDate: "2026-11-14",
  overlapStartDate: "2026-11-13",
  overlapEndDate: "2026-11-14",
};

describe("new change blackout warnings", () => {
  const requestedRanges: string[] = [];
  let currentConflicts = [blackoutConflict];
  let submittedChange: Record<string, unknown> | null = null;
  let changeTargetOptions = { applications: [] as unknown[], servers: [] as unknown[], assets: [] as unknown[] };

  beforeEach(() => {
    queryClient.clear();
    requestedRanges.length = 0;
    currentConflicts = [blackoutConflict];
    submittedChange = null;
    changeTargetOptions = { applications: [], servers: [], assets: [] };
    window.history.replaceState({}, "", "/changes/new");
    auth.canManage = true;
    auth.role = "system_admin";
    HTMLElement.prototype.scrollIntoView = () => {};
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/change-catalog/items") return {
        ok: true,
        json: async () => ({
          canManage: true,
          items: [
            {
              id: "change-template-1",
              title: "Server OS Patching & Reboot",
              category: "Infrastructure",
              priority: "high",
              allowClassificationOverride: false,
              isActive: true,
            },
            {
              id: "change-custom-1",
              title: "Custom network maintenance",
              category: "Network",
              priority: "low",
              allowClassificationOverride: true,
              isActive: true,
            },
            {
              id: "change-other",
              title: "Other",
              category: "General",
              priority: "medium",
              allowClassificationOverride: true,
              isActive: true,
            },
          ],
        }),
      };
      if (url === "/api/change-catalog/items/change-template-1") return {
        ok: true,
        json: async () => ({
          id: "change-template-1",
          title: "Server OS Patching & Reboot",
          description: "Apply approved operating-system patches.",
          changeType: "standard",
          priority: "high",
          risk: "medium",
          allowClassificationOverride: false,
          impactSummary: "A planned restart may interrupt services.",
          defaultImplementationPlan: "Apply patches, then verify health.",
          defaultRollbackPlan: "Restore the prior image.",
          defaultTestPlan: "Check application health.",
          isActive: true,
        }),
      };
      if (url === "/api/change-catalog/items/change-other") return {
        ok: true,
        json: async () => ({
          id: "change-other",
          title: "Other",
          description: "Use this item for an unlisted change.",
          changeType: "normal",
          priority: "medium",
          risk: "medium",
          allowClassificationOverride: true,
          impactSummary: "Assess and describe the expected impact.",
          defaultImplementationPlan: null,
          defaultRollbackPlan: null,
          defaultTestPlan: null,
          isActive: true,
        }),
      };
      if (url === "/api/change-catalog/items/change-custom-1") return {
        ok: true,
        json: async () => ({
          id: "change-custom-1",
          title: "Custom network maintenance",
          description: "Update the distribution switch configuration.",
          changeType: "normal",
          priority: "low",
          risk: "high",
          allowClassificationOverride: true,
          impactSummary: "Network users may briefly lose connectivity.",
          defaultImplementationPlan: "Apply the approved switch configuration.",
          defaultRollbackPlan: "Restore the saved configuration.",
          defaultTestPlan: "Verify link state and user connectivity.",
          isActive: true,
        }),
      };
      if (url === "/api/incidents/options") return { ok: true, json: async () => ({ projects: [] }) };
      if (url === "/api/module-settings") return { ok: true, json: async () => [] };
      if (url === "/api/changes" && init?.method === "POST") {
        submittedChange = JSON.parse(String(init.body));
        return { ok: true, json: async () => ({ id: "created-change" }) };
      }
      if (url === "/api/cmdb/change-options") {
        return { ok: true, json: async () => changeTargetOptions };
      }
      if (url.startsWith("/api/changes/blackout-conflicts?")) {
        requestedRanges.push(url);
        const params = new URL(url, "http://assetflow.test").searchParams;
        const overlaps = params.get("scheduledStart")! <= blackoutConflict.endDate
          && params.get("scheduledEnd")! >= blackoutConflict.startDate;
        return { ok: true, json: async () => ({
          blackoutConflicts: overlaps ? currentConflicts : [],
        }) };
      }
      return { ok: true, json: async () => ({}) };
    }));
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  it("updates blackout warnings as managers change either scheduled date", async () => {
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);
    expect((screen.getByLabelText("Change type") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("Priority") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("Risk") as HTMLSelectElement).disabled).toBe(true);
    const [startField, endField] = screen.getAllByPlaceholderText("DD-MM-YYYY");

    fireEvent.change(startField, { target: { value: "13-11-2026" } });
    fireEvent.change(endField, { target: { value: "14-11-2026" } });
    expect(await screen.findByText("Quarter-end freeze")).toBeTruthy();
    expect(screen.getByText(/Conflict: 13-11-2026–14-11-2026/)).toBeTruthy();

    fireEvent.change(endField, { target: { value: "16-11-2026" } });
    await waitFor(() => expect(requestedRanges).toContain(
      "/api/changes/blackout-conflicts?scheduledStart=2026-11-13&scheduledEnd=2026-11-16",
    ));
    expect(await screen.findByText("Quarter-end freeze")).toBeTruthy();

    fireEvent.change(startField, { target: { value: "15-11-2026" } });
    await waitFor(() => expect(requestedRanges).toContain(
      "/api/changes/blackout-conflicts?scheduledStart=2026-11-15&scheduledEnd=2026-11-16",
    ));
    await waitFor(() => expect(screen.queryByText("Quarter-end freeze")).toBeNull());
    expect((screen.getByRole("button", { name: "Create change draft" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a newly added blackout when an open form is refreshed", async () => {
    currentConflicts = [];
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);
    const [startField, endField] = screen.getAllByPlaceholderText("DD-MM-YYYY");
    fireEvent.change(startField, { target: { value: "13-11-2026" } });
    fireEvent.change(endField, { target: { value: "14-11-2026" } });
    await waitFor(() => expect(requestedRanges.length).toBeGreaterThan(0));
    expect(screen.queryByText("Quarter-end freeze")).toBeNull();
    const conflictQuery = queryClient.getQueryCache().getAll().find(query =>
      query.queryKey[0] === "/api/changes/blackout-conflicts"
      && query.queryKey[1] === "2026-11-13"
      && query.queryKey[2] === "2026-11-14",
    );
    expect((conflictQuery?.options as { refetchInterval?: number }).refetchInterval).toBe(30_000);

    currentConflicts = [blackoutConflict];
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText("Quarter-end freeze")).toBeTruthy();
  });

  it("clears a removed blackout when an open form is refreshed", async () => {
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);
    const [startField, endField] = screen.getAllByPlaceholderText("DD-MM-YYYY");
    fireEvent.change(startField, { target: { value: "13-11-2026" } });
    fireEvent.change(endField, { target: { value: "14-11-2026" } });
    expect(await screen.findByText("Quarter-end freeze")).toBeTruthy();

    currentConflicts = [];
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    await waitFor(() => expect(screen.queryByText("Quarter-end freeze")).toBeNull());
  });

  it("shows save-time blackout conflicts and requires acknowledgement before retrying", async () => {
    currentConflicts = [];
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);
    const [startField, endField] = screen.getAllByPlaceholderText("DD-MM-YYYY");
    fireEvent.change(screen.getByLabelText("Change title"), { target: { value: "Quarter-end maintenance" } });
    fireEvent.change(screen.getByLabelText(/Description/), { target: { value: "Planned maintenance" } });
    fireEvent.change(screen.getByLabelText(/Impact analysis/), { target: { value: "Brief service interruption" } });
    fireEvent.change(screen.getByLabelText(/Implementation plan/), { target: { value: "Apply the update" } });
    fireEvent.change(screen.getByLabelText(/Rollback plan/), { target: { value: "Restore the previous version" } });
    fireEvent.change(screen.getByLabelText(/Test and validation plan/), { target: { value: "Confirm service health" } });
    fireEvent.change(startField, { target: { value: "13-11-2026" } });
    fireEvent.change(endField, { target: { value: "14-11-2026" } });
    await waitFor(() => expect(requestedRanges.length).toBeGreaterThan(0));

    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    const postBodies: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = String(input);
      if (url === "/api/changes" && options?.method === "POST") {
        postBodies.push(JSON.parse(String(options.body)));
        if (postBodies.length === 1) {
          return {
            ok: false,
            status: 409,
            text: async () => JSON.stringify({
              code: "BLACKOUT_ACKNOWLEDGEMENT_REQUIRED",
              blackoutConflicts: [blackoutConflict],
            }),
          } as Response;
        }
        return { ok: true, json: async () => ({ id: "change-1" }) } as Response;
      }
      return originalFetch(url, options);
    });

    expect(screen.getByRole("button", { name: "Create change draft" }).closest("form")!.checkValidity()).toBe(true);
    fireEvent.submit(screen.getByRole("button", { name: "Create change draft" }).closest("form")!);
    await waitFor(() => expect(postBodies).toHaveLength(1));
    const checkbox = await screen.findByRole("checkbox", { name: /I reviewed the current blackout periods/ });
    expect(screen.getByText("Quarter-end freeze")).toBeTruthy();
    const submitButton = screen.getByRole("button", { name: "Create change draft" }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(true);

    fireEvent.click(checkbox);
    expect(submitButton.disabled).toBe(false);
    fireEvent.click(submitButton);
    await waitFor(() => expect(postBodies).toHaveLength(2));
    expect(postBodies[1]).toMatchObject({
      acknowledgedBlackoutConflicts: [{
        id: "freeze-1",
        overlapStartDate: "2026-11-13",
        overlapEndDate: "2026-11-14",
      }],
    });
  });

  it("does not request blackout data for a project end-user request", async () => {
    auth.role = "end_user";
    auth.canManage = false;
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);
    const [startField, endField] = screen.getAllByPlaceholderText("DD-MM-YYYY");

    fireEvent.change(startField, { target: { value: "13-11-2026" } });
    fireEvent.change(endField, { target: { value: "14-11-2026" } });

    await waitFor(() => expect(screen.queryByText("Quarter-end freeze")).toBeNull());
    expect(requestedRanges).toHaveLength(0);
  });

  it("prefills and retains the selected change catalog template on the request form", async () => {
    window.history.replaceState({}, "", "/changes/new?catalogItem=change-template-1");
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);

    expect(await screen.findByText("Server OS Patching & Reboot")).toBeTruthy();
    expect((screen.getByLabelText("Change title") as HTMLInputElement).value).toBe("Server OS Patching & Reboot");
    expect((screen.getByLabelText("Change type") as HTMLSelectElement).value).toBe("standard");
    expect((screen.getByLabelText("Change type") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("Priority") as HTMLSelectElement).value).toBe("high");
    expect((screen.getByLabelText("Priority") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("Risk") as HTMLSelectElement).value).toBe("medium");
    expect((screen.getByLabelText("Risk") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText(/Impact analysis/) as HTMLTextAreaElement).value).toBe("A planned restart may interrupt services.");
    expect((screen.getByLabelText(/Implementation plan/) as HTMLTextAreaElement).value).toBe("Apply patches, then verify health.");

    fireEvent.change(screen.getByLabelText("Scheduled start"), { target: { value: "01-02-2028" } });
    fireEvent.change(screen.getByLabelText("Scheduled end"), { target: { value: "01-02-2028" } });
    fireEvent.click(screen.getByRole("button", { name: "Create change draft" }));
    await waitFor(() => expect(submittedChange).not.toBeNull());
    expect(submittedChange?.changeCatalogItemId).toBe("change-template-1");
    expect(submittedChange?.implementationPlan).toBe("Apply patches, then verify health.");
  });

  it("selects an active catalog item on the form and keeps manual edits", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);

    await user.click(await screen.findByRole("combobox", { name: "Change catalog item" }));
    const customItemLabel = (await screen.findAllByText("Custom network maintenance · Network"))
      .find(element => element.tagName === "SPAN");
    expect(customItemLabel).toBeTruthy();
    await user.click(customItemLabel!);

    await waitFor(() => expect((screen.getByLabelText("Change title") as HTMLInputElement).value).toBe("Custom network maintenance"));
    expect((screen.getByLabelText(/Description/) as HTMLTextAreaElement).value).toBe("Update the distribution switch configuration.");
    expect((screen.getByLabelText("Change type") as HTMLSelectElement).value).toBe("normal");
    expect((screen.getByLabelText("Change type") as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByLabelText("Priority") as HTMLSelectElement).value).toBe("low");
    expect((screen.getByLabelText("Priority") as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByLabelText("Risk") as HTMLSelectElement).value).toBe("high");
    expect((screen.getByLabelText("Risk") as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByLabelText(/Impact analysis/) as HTMLTextAreaElement).value).toBe("Network users may briefly lose connectivity.");
    expect((screen.getByLabelText(/Implementation plan/) as HTMLTextAreaElement).value).toBe("Apply the approved switch configuration.");
    expect((screen.getByLabelText(/Rollback plan/) as HTMLTextAreaElement).value).toBe("Restore the saved configuration.");
    expect((screen.getByLabelText(/Test and validation plan/) as HTMLTextAreaElement).value).toBe("Verify link state and user connectivity.");

    fireEvent.change(screen.getByLabelText("Change title"), { target: { value: "Edited proposal title" } });
    fireEvent.change(screen.getByLabelText("Change type"), { target: { value: "emergency" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "critical" } });
    fireEvent.change(screen.getByLabelText("Risk"), { target: { value: "critical" } });
    fireEvent.change(screen.getByLabelText("Scheduled start"), { target: { value: "01-02-2028" } });
    fireEvent.change(screen.getByLabelText("Scheduled end"), { target: { value: "01-02-2028" } });
    fireEvent.click(screen.getByRole("button", { name: "Create change draft" }));

    await waitFor(() => expect(submittedChange).not.toBeNull());
    expect(submittedChange?.title).toBe("Edited proposal title");
    expect(submittedChange?.changeCatalogItemId).toBe("change-custom-1");
    expect(submittedChange?.type).toBe("emergency");
    expect(submittedChange?.priority).toBe("critical");
    expect(submittedChange?.risk).toBe("critical");
  });

  it("does not overwrite manually edited type or risk when another template is selected", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);

    const choose = async (label: string) => {
      await user.click(await screen.findByRole("combobox", { name: "Change catalog item" }));
      const option = (await screen.findAllByText(label)).find(element => element.tagName === "SPAN");
      expect(option).toBeTruthy();
      await user.click(option!);
    };
    await choose("Custom network maintenance · Network");
    await waitFor(() => expect((screen.getByLabelText("Risk") as HTMLSelectElement).value).toBe("high"));
    fireEvent.change(screen.getByLabelText("Change type"), { target: { value: "emergency" } });
    fireEvent.change(screen.getByLabelText("Risk"), { target: { value: "critical" } });

    await choose("Other · General");
    await waitFor(() => expect((screen.getByLabelText("Change title") as HTMLInputElement).value).toBe("Other"));
    expect((screen.getByLabelText("Change type") as HTMLSelectElement).value).toBe("emergency");
    expect((screen.getByLabelText("Risk") as HTMLSelectElement).value).toBe("critical");
  });

  it("submits an editable Other catalog request with selected targets", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    changeTargetOptions = {
      applications: [{
        id: "app-1", name: "Finance App", category: "Business", criticalityRating: "high",
        businessOwnerName: null, technicalOwnerName: null,
      }],
      servers: [],
      assets: [{
        id: "asset-1", name: "Finance Laptop", assetTag: "LAP-1", type: "Laptop",
        category: "Computer", criticalityRating: "medium", lifecycleStatus: "In Use",
      }],
    };
    render(<QueryClientProvider client={queryClient}><NewChangePage /></QueryClientProvider>);

    await user.click(await screen.findByRole("combobox", { name: "Change catalog item" }));
    const otherOption = (await screen.findAllByText("Other · General")).find(element => element.tagName === "SPAN");
    expect(otherOption).toBeTruthy();
    await user.click(otherOption!);

    await waitFor(() => expect((screen.getByLabelText("Change title") as HTMLInputElement).value).toBe("Other"));
    expect((screen.getByLabelText("Change type") as HTMLSelectElement).value).toBe("normal");
    expect((screen.getByLabelText("Change type") as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByLabelText("Priority") as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByLabelText("Risk") as HTMLSelectElement).value).toBe("medium");
    expect((screen.getByLabelText("Risk") as HTMLSelectElement).disabled).toBe(false);
    expect(screen.getByText("Target Services & Assets")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Change title"), { target: { value: "Replace a legacy reporting tool" } });
    fireEvent.change(screen.getByLabelText(/Description/), { target: { value: "Replace the unsupported reporting tool." } });
    fireEvent.change(screen.getByLabelText(/Impact analysis/), { target: { value: "Finance users may lose access during cutover." } });
    fireEvent.change(screen.getByLabelText("Change type"), { target: { value: "standard" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "high" } });
    fireEvent.change(screen.getByLabelText("Risk"), { target: { value: "critical" } });
    fireEvent.change(screen.getByLabelText(/Implementation plan/), { target: { value: "Deploy the replacement tool." } });
    fireEvent.change(screen.getByLabelText(/Rollback plan/), { target: { value: "Restore the legacy tool." } });
    fireEvent.change(screen.getByLabelText(/Test and validation plan/), { target: { value: "Validate report output with Finance." } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Finance App/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Finance Laptop/ }));
    fireEvent.change(screen.getByLabelText("Scheduled start"), { target: { value: "01-02-2028" } });
    fireEvent.change(screen.getByLabelText("Scheduled end"), { target: { value: "01-02-2028" } });
    fireEvent.click(screen.getByRole("button", { name: "Create change draft" }));

    await waitFor(() => expect(submittedChange).not.toBeNull());
    expect(submittedChange).toMatchObject({
      title: "Replace a legacy reporting tool",
      description: "Replace the unsupported reporting tool.",
      impact: "Finance users may lose access during cutover.",
      type: "standard",
      priority: "high",
      risk: "critical",
      implementationPlan: "Deploy the replacement tool.",
      rollbackPlan: "Restore the legacy tool.",
      testPlan: "Validate report output with Finance.",
      changeCatalogItemId: "change-other",
      targetApplicationIds: ["app-1"],
      targetAssetIds: ["asset-1"],
    });
  });
});
