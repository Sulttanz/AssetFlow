import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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

describe("audit logs", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          queryFn: async () => [blockedDeactivation, ordinaryAccountUpdate, deletedActorLog, unknownActorLog],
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
});
