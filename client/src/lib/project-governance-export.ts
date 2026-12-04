export type ProjectGovernanceView = "variance" | "throughput" | "risk";

export async function exportProjectGovernanceReport(view: ProjectGovernanceView, projectId: string) {
  const params = new URLSearchParams({ view });
  if (projectId) params.set("projectId", projectId);
  const response = await fetch(`/api/reports/project-governance/export.xlsx?${params}`, {
    credentials: "include",
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? "Failed to export project governance report.");
  }

  const blobUrl = window.URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = blobUrl;
  anchor.download = `project-governance-${view}.xlsx`;
  anchor.click();
  window.URL.revokeObjectURL(blobUrl);
}
