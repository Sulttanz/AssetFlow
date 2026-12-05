import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { assertPostgresCompatibilityMatches } from "./check-postgres-compatibility.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [deployment, workflow, onPremDeployment] = await Promise.all([
  readFile(path.join(projectRoot, "DEPLOYMENT.md"), "utf8"),
  readFile(path.join(projectRoot, ".github/workflows/postgresql-compatibility.yml"), "utf8"),
  readFile(path.join(projectRoot, "DEPLOY_ONPREM.md"), "utf8"),
]);

describe("PostgreSQL compatibility policy check", () => {
  it("accepts the supported versions when deployment guidance and CI agree", () => {
    assert.deepEqual(assertPostgresCompatibilityMatches(deployment, workflow, onPremDeployment), [16, 17, 18]);
  });

  it("fails clearly when deployment guidance adds a version absent from CI", () => {
    const changedDeployment = deployment.replace(
      "PostgreSQL 16, 17, or 18",
      "PostgreSQL 16, 17, 18, or 19",
    );
    assert.throws(
      () => assertPostgresCompatibilityMatches(changedDeployment, workflow, onPremDeployment),
      /PostgreSQL compatibility mismatch: DEPLOYMENT\.md documents \[16, 17, 18, 19\], but .* tests \[16, 17, 18\]/,
    );
  });

  it("fails clearly when CI removes a version still documented as supported", () => {
    const changedWorkflow = workflow.replace(
      'postgres-version: ["16", "17", "18"]',
      'postgres-version: ["16", "17"]',
    );
    assert.throws(
      () => assertPostgresCompatibilityMatches(deployment, changedWorkflow, onPremDeployment),
      /PostgreSQL compatibility mismatch: DEPLOYMENT\.md documents \[16, 17, 18\], but .* tests \[16, 17\]/,
    );
  });

  it("fails when the on-premises guide changes without updating CI", () => {
    const changedGuide = onPremDeployment.replace(
      "PostgreSQL server 16, 17, or 18",
      "PostgreSQL server 16, 17",
    );
    assert.throws(
      () => assertPostgresCompatibilityMatches(deployment, workflow, changedGuide),
      /PostgreSQL compatibility mismatch: DEPLOY_ONPREM\.md documents \[16, 17\], but .* tests \[16, 17, 18\]/,
    );
  });

  it("rejects missing or malformed version lists with actionable errors", () => {
    assert.throws(
      () => assertPostgresCompatibilityMatches("No server requirements listed.", workflow, onPremDeployment),
      /Could not find the PostgreSQL support list in DEPLOYMENT\.md requirements/,
    );
    assert.throws(
      () => assertPostgresCompatibilityMatches(
        deployment,
        workflow.replace(/postgres-version:.*/, "postgres-version: latest"),
        onPremDeployment,
      ),
      /Could not find the PostgreSQL version matrix/,
    );
  });
});
