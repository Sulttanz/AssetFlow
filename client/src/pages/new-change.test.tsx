import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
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

  beforeEach(() => {
    queryClient.clear();
    requestedRanges.length = 0;
    auth.canManage = true;
    auth.role = "system_admin";
    HTMLElement.prototype.scrollIntoView = () => {};
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/api/incidents/options") return { ok: true, json: async () => ({ projects: [] }) };
      if (url === "/api/module-settings") return { ok: true, json: async () => [] };
      if (url === "/api/cmdb/change-options") {
        return { ok: true, json: async () => ({ applications: [], servers: [], assets: [] }) };
      }
      if (url.startsWith("/api/changes/blackout-conflicts?")) {
        requestedRanges.push(url);
        const params = new URL(url, "http://assetflow.test").searchParams;
        const overlaps = params.get("scheduledStart")! <= blackoutConflict.endDate
          && params.get("scheduledEnd")! >= blackoutConflict.startDate;
        return { ok: true, json: async () => ({ blackoutConflicts: overlaps ? [blackoutConflict] : [] }) };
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
});
