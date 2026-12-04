import { afterEach, describe, expect, it, vi } from "vitest";
import { exportProjectGovernanceReport } from "./project-governance-export";

describe("project governance export download", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("requests the selected authorized report scope and downloads the workbook", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(["xlsx"]) });
    vi.stubGlobal("fetch", fetchMock);
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:governance-report");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    try {
      await exportProjectGovernanceReport("risk", "project / 1");
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/reports/project-governance/export.xlsx?view=risk&projectId=project+%2F+1",
        { credentials: "include" },
      );
      expect(click.mock.instances[0].download).toBe("project-governance-risk.xlsx");
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:governance-report");
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
      click.mockRestore();
    }
  });

  it("surfaces server export authorization errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ message: "Project access is required." }),
    }));
    await expect(exportProjectGovernanceReport("variance", "restricted"))
      .rejects.toThrow("Project access is required.");
  });
});
