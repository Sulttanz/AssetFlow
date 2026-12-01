// @vitest-environment node
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveBackupEvidenceSourcePath } from "./backup-evidence-migration";

let temporaryRoot: string | undefined;

afterEach(async () => {
  if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true });
  temporaryRoot = undefined;
});

describe("backup evidence migration source guard", () => {
  it("accepts legacy paths and per-file local references only inside trusted evidence roots", async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), "assetflow-evidence-migration-"));
    const evidenceRoot = join(temporaryRoot, "uploads", "backup-evidence");
    await mkdir(evidenceRoot, { recursive: true });
    const source = join(evidenceRoot, "trusted.pdf");
    await writeFile(source, "%PDF-1.7");
    const reference = `assetflow-local://v1/${Buffer.from(source).toString("base64url")}`;

    await expect(resolveBackupEvidenceSourcePath(source, [evidenceRoot])).resolves.toBe(await realpath(source));
    await expect(resolveBackupEvidenceSourcePath(reference, [evidenceRoot])).resolves.toBe(await realpath(source));
  });

  it("rejects files outside trusted roots and symlinks that escape the evidence directory", async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), "assetflow-evidence-migration-"));
    const evidenceRoot = join(temporaryRoot, "evidence");
    const otherRoot = join(temporaryRoot, "other");
    await Promise.all([mkdir(evidenceRoot), mkdir(otherRoot)]);
    const outside = join(otherRoot, "secret.txt");
    await writeFile(outside, "not evidence");
    const link = join(evidenceRoot, "linked.txt");
    await symlink(outside, link);

    await expect(resolveBackupEvidenceSourcePath(outside, [evidenceRoot])).rejects.toThrow(/outside/);
    await expect(resolveBackupEvidenceSourcePath(link, [evidenceRoot])).rejects.toThrow(/outside/);
    await expect(resolveBackupEvidenceSourcePath("assetflow-local://v1/not-base64!", [evidenceRoot])).rejects.toThrow();
  });
});
