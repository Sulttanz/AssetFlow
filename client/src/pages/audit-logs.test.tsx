import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AuditLogs from "./audit-logs";

const blockedDeactivation = {
  id: "blocked-deactivation",
  userId: "admin-id",
  action: "UPDATE",
  tableName: "users",
  recordId: "user-id",
  recordName: "alex",
  oldValues: null,
  newValues: JSON.stringify({
    operation: "deactivate_account",
    outcome: "blocked",
    reason: "session_revocation_failed",
  }),
  timestamp: "2026-12-04T12:00:00.000Z",
  ipAddress: null,
  userAgent: null,
  username: "admin",
};

const ordinaryAccountUpdate = {
  ...blockedDeactivation,
  id: "ordinary-account-update",
  oldValues: JSON.stringify({ firstName: "Alex" }),
  newValues: JSON.stringify({ firstName: "Alexander" }),
};

const deletedActorLog = {
  ...blockedDeactivation,
  id: "deleted-actor",
  userId: null,
  actorName: "Morgan Audit Actor",
  username: null,
  userFullName: null,
};

const unknownActorLog = {
  ...blockedDeactivation,
  id: "unknown-actor",
  userId: null,
  actorName: null,
  username: null,
  userFullName: null,
};

const cabResetLog = {
  ...ordinaryAccountUpdate,
  id: "cab-review-reset",
  action: "CAB_REVIEW_RESET",
  tableName: "changes",
  recordId: "change-id",
  recordName: "CAB review reset: CHG-2048",
  actorName: "Dana Manager",
  username: "dana",
  oldValues: JSON.stringify({ risk: "low", type: "standard", reviewVersion: 1 }),
  newValues: JSON.stringify({
    kind: "cab_review_reset",
    risk: "critical",
    type: "standard",
    reviewVersion: 2,
    managerLabel: "Dana Manager",
  }),
};

describe("audit logs", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          queryFn: async () => [cabResetLog, blockedDeactivation, ordinaryAccountUpdate, deletedActorLog, unknownActorLog],
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  it("identifies blocked account deactivations without changing ordinary updates", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <AuditLogs />
      </QueryClientProvider>,
    );

    const blockedRow = await screen.findByTestId("audit-log-blocked-deactivation");
    expect(within(blockedRow).getByText("UPDATE")).toBeTruthy();
    expect(within(blockedRow).getByText("Deactivation blocked")).toBeTruthy();
    expect(within(blockedRow).queryByText(/session_revocation_failed/)).toBeNull();

    const ordinaryRow = await screen.findByTestId("audit-log-ordinary-account-update");
    await waitFor(() => {
      expect(within(ordinaryRow).getByText("firstName: Alex → Alexander")).toBeTruthy();
    });
    expect(within(ordinaryRow).getByText("UPDATE")).toBeTruthy();
    expect(within(ordinaryRow).queryByText("Deactivation blocked")).toBeNull();
  });

  it("shows captured names after account deletion and does not invent a name for older unknown events", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <AuditLogs />
      </QueryClientProvider>,
    );

    const deletedActorRow = await screen.findByTestId("audit-log-deleted-actor");
    expect(within(deletedActorRow).getByText("Morgan Audit Actor")).toBeTruthy();

    const unknownActorRow = await screen.findByTestId("audit-log-unknown-actor");
    expect(within(unknownActorRow).getByText("Unknown actor")).toBeTruthy();
    expect(within(unknownActorRow).queryByText("System")).toBeNull();
  });

  it("shows reset details and lets administrators search by change reference", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <AuditLogs />
      </QueryClientProvider>,
    );

    const resetRow = await screen.findByTestId("audit-log-cab-review-reset");
    expect(within(resetRow).getByText("CAB review reset")).toBeTruthy();
    expect(within(resetRow).getByText("Risk: low → critical · Type: standard → standard · Review 1 → 2")).toBeTruthy();
    expect(within(resetRow).getByText("Dana Manager")).toBeTruthy();

    fireEvent.change(screen.getByRole("textbox", { name: "Search audit logs" }), { target: { value: "CHG-2048" } });
    await waitFor(() => expect(screen.getByTestId("audit-log-cab-review-reset")).toBeTruthy());
    expect(screen.queryByTestId("audit-log-ordinary-account-update")).toBeNull();
  });
});
