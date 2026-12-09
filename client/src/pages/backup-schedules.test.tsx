import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  schedules: [] as any[],
  runs: [{
    id: "run-1",
    scheduleId: "schedule-1",
    status: "success",
    startedAt: "2026-01-05T10:00:00.000Z",
    completedAt: null,
    dataSizeMb: null,
    restorePoint: null,
    evidenceReference: null,
    notes: "Backup run recorded for testing",
    targetName: "Primary database",
    scheduleName: "Nightly database backup",
    evidence: [{
      id: "legacy-evidence-1",
      originalName: "legacy-backup.pdf",
      fileType: "application/pdf",
      fileSize: 1024,
      version: 1,
      uploadedAt: "2025-12-20T10:00:00.000Z",
      uploadedByName: "Former manager",
      jobRunId: "run-1",
      restoreTestId: null,
      sha256Digest: null,
      integrityVerifiedAt: null,
      integrityVerifiedByName: null,
      integrityVerificationSource: null,
      integrityVerificationMethod: null,
    }],
  }],
  tests: [] as any[],
  options: { servers: [], applications: [], owners: [] },
  permissions: ["audit_view"],
  roles: [{ name: "auditor" }],
}));

vi.mock("@tanstack/react-query", async importOriginal => ({
  ...await importOriginal<typeof import("@tanstack/react-query")>(),
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => ({
    data: queryKey[0] === "/api/backup-schedules" ? fixtures.schedules
      : queryKey[0] === "/api/backup-schedules/runs" ? fixtures.runs
        : queryKey[0] === "/api/backup-schedules/restore-tests" ? fixtures.tests
          : fixtures.options,
    isLoading: false,
  }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false, variables: undefined }),
}));
vi.mock("@/components/layout/header", () => ({ default: () => null }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { permissions: fixtures.permissions, roles: fixtures.roles } }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import BackupSchedulesPage from "./backup-schedules";

beforeEach(() => {
  fixtures.permissions = ["audit_view"];
  fixtures.roles = [{ name: "auditor" }];
  fixtures.schedules = [];
  fixtures.runs = [{
    id: "run-1", scheduleId: "schedule-1", status: "success", startedAt: "2026-01-05T10:00:00.000Z",
    completedAt: null, dataSizeMb: null, restorePoint: null, evidenceReference: null,
    notes: "Backup run recorded for testing", targetName: "Primary database", scheduleName: "Nightly database backup",
    evidence: [{
      id: "legacy-evidence-1", originalName: "legacy-backup.pdf", fileType: "application/pdf", fileSize: 1024,
      version: 1, uploadedAt: "2025-12-20T10:00:00.000Z", uploadedByName: "Former manager",
      jobRunId: "run-1", restoreTestId: null, sha256Digest: null, integrityVerifiedAt: null,
      integrityVerifiedByName: null, integrityVerificationSource: null, integrityVerificationMethod: null,
    }],
  }];
  fixtures.tests = [];
  window.history.replaceState({}, "", "/backup-schedules");
});
afterEach(cleanup);

async function openJobHistory() {
  const user = userEvent.setup();
  render(<BackupSchedulesPage />);
  await user.click(screen.getByRole("tab", { name: /Job history/ }));
}

describe("backup evidence integrity status", () => {
  it("clearly blocks downloads for auditors until legacy evidence has a trusted digest", async () => {
    await openJobHistory();

    expect(screen.getByText("Legacy evidence · unverified")).toBeTruthy();
    expect(screen.getByText(/Download is blocked until this file is verified or a replacement version is uploaded/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "legacy-backup.pdf · v1" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /trusted original/ })).toBeNull();
  });

  it("requires managers to attest to the trusted original before selecting it", async () => {
    fixtures.permissions = ["asset_update"];
    fixtures.roles = [];
    const user = userEvent.setup();
    render(<BackupSchedulesPage />);
    await user.click(screen.getByRole("tab", { name: /Job history/ }));

    const confirmation = screen.getByRole("checkbox", {
      name: "I confirm the comparison file is a trusted original from an independent source.",
    });
    const originalInput = screen.getByLabelText("Choose trusted original for legacy-backup.pdf") as HTMLInputElement;
    expect(originalInput.disabled).toBe(true);
    await user.type(screen.getByRole("textbox", { name: "Trusted source / reference" }), "Signed backup catalog");
    expect(originalInput.disabled).toBe(true);
    await user.click(confirmation);
    expect(confirmation.getAttribute("aria-checked")).toBe("true");
    expect(originalInput.disabled).toBe(false);
  });
});

describe("server-specific backup history links", () => {
  it("filters schedules and history from a server detail link and clears the URL filter", async () => {
    fixtures.schedules = [
      {
        id: "schedule-server-1", name: "Server one nightly", serverId: "server-1", applicationId: null,
        targetName: "db-01", targetType: "server", backupType: "full", frequency: "daily", customFrequency: null,
        retentionDays: 30, retentionPolicy: null, destination: "Vault", ownerId: null, isActive: true, nextDueAt: null,
        latestJob: null, latestRestoreTest: null,
      },
      {
        id: "schedule-server-2", name: "Server two nightly", serverId: "server-2", applicationId: null,
        targetName: "web-01", targetType: "server", backupType: "full", frequency: "daily", customFrequency: null,
        retentionDays: 30, retentionPolicy: null, destination: "Vault", ownerId: null, isActive: true, nextDueAt: null,
        latestJob: null, latestRestoreTest: null,
      },
    ];
    fixtures.runs = [
      { id: "run-server-1", scheduleId: "schedule-server-1", status: "success", startedAt: "2026-02-01T10:00:00.000Z", completedAt: null, dataSizeMb: null, restorePoint: null, evidenceReference: null, notes: "Server one backup record", targetName: "db-01", scheduleName: "Server one nightly", evidence: [] },
      { id: "run-server-2", scheduleId: "schedule-server-2", status: "failed", startedAt: "2026-02-02T10:00:00.000Z", completedAt: null, dataSizeMb: null, restorePoint: null, evidenceReference: null, notes: "Server two backup record", targetName: "web-01", scheduleName: "Server two nightly", evidence: [] },
    ];
    fixtures.tests = [
      { id: "test-server-1", scheduleId: "schedule-server-1", outcome: "passed", testedAt: "2026-02-03T10:00:00.000Z", recoveryPoint: null, measuredRtoMinutes: 30, measuredRpoMinutes: 10, evidenceReference: null, notes: "Server one restore test", targetName: "db-01", scheduleName: "Server one nightly", evidence: [] },
      { id: "test-server-2", scheduleId: "schedule-server-2", outcome: "failed", testedAt: "2026-02-04T10:00:00.000Z", recoveryPoint: null, measuredRtoMinutes: null, measuredRpoMinutes: null, evidenceReference: null, notes: "Server two restore test", targetName: "web-01", scheduleName: "Server two nightly", evidence: [] },
    ];
    window.history.replaceState({}, "", "/backup-schedules?serverId=server-1&tab=jobs");
    const user = userEvent.setup();
    render(<BackupSchedulesPage />);

    expect(screen.getByRole("tab", { name: /Job history/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Server one backup record")).toBeTruthy();
    expect(screen.queryByText("Server two backup record")).toBeNull();
    await user.click(screen.getByRole("tab", { name: /Restore tests/ }));
    expect(screen.getByText("Recovery Time Objective (RTO): 30 min")).toBeTruthy();
    expect(screen.queryByText("Server two restore test")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear server filter" }));
    expect(new URLSearchParams(window.location.search).has("serverId")).toBe(false);
  });
});
