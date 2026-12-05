import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  schedules: [],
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
  tests: [],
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
