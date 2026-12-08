import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { assertNpmVersionMatches } from "./check-npm-version.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));

describe("npm version guard", () => {
  it("accepts the exact npm version pinned by package.json", () => {
    assert.deepEqual(assertNpmVersionMatches("npm@10.8.2", "10.8.2\n"), {
      expectedVersion: "10.8.2",
      actualVersion: "10.8.2",
    });
  });

  it("accepts packageManager integrity suffixes while matching the pinned version", () => {
    assert.deepEqual(assertNpmVersionMatches("npm@10.8.2+sha512.example", "10.8.2"), {
      expectedVersion: "10.8.2",
      actualVersion: "10.8.2",
    });
  });

  it("fails clearly when the active npm version differs", () => {
    assert.throws(
      () => assertNpmVersionMatches("npm@10.8.2", "11.0.0"),
      /npm version mismatch: package\.json requires npm@10\.8\.2, but the active npm is 11\.0\.0.*package-lock\.json stays reproducible/,
    );
  });

  it("rejects missing or unsupported packageManager declarations", () => {
    assert.throws(
      () => assertNpmVersionMatches(undefined, "10.8.2"),
      /package\.json must pin npm as packageManager/,
    );
    assert.throws(
      () => assertNpmVersionMatches("pnpm@9.1.0", "10.8.2"),
      /package\.json must pin npm as packageManager/,
    );
  });

  it("rejects an unparseable active npm version", () => {
    assert.throws(
      () => assertNpmVersionMatches("npm@10.8.2", "npm is missing"),
      /Could not determine the active npm version/,
    );
  });

  it("runs before package scripts that install dependencies", () => {
    for (const scriptName of [
      "validate:dependency-security",
      "validate:production-dependency-security",
      "build:onprem",
    ]) {
      const command = packageJson.scripts[scriptName];
      assert.ok(command.startsWith("node scripts/check-npm-version.mjs && npm ci"), scriptName);
    }
  });

  it("runs before post-merge dependency updates and GitHub lockfile installs", async () => {
    const postMerge = await readFile(path.join(projectRoot, "scripts/post-merge.sh"), "utf8");
    const guardIndex = postMerge.indexOf("node scripts/check-npm-version.mjs");
    const installIndex = postMerge.indexOf("npm install");
    assert.ok(guardIndex >= 0 && guardIndex < installIndex, "post-merge checks npm before npm install");

    const workflow = await readFile(
      path.join(projectRoot, ".github/workflows/postgresql-compatibility.yml"),
      "utf8",
    );
    const workflowGuardIndex = workflow.indexOf("node scripts/check-npm-version.mjs");
    const ciInstallIndex = workflow.indexOf("run: npm ci");
    assert.ok(workflowGuardIndex >= 0 && workflowGuardIndex < ciInstallIndex);

    const onPremUpgrade = await readFile(path.join(projectRoot, "scripts/onprem-upgrade.sh"), "utf8");
    const upgradeAlignIndex = onPremUpgrade.indexOf("align_assetflow_npm");
    const upgradeBuildIndex = onPremUpgrade.indexOf("npm run build:onprem");
    assert.ok(upgradeAlignIndex >= 0 && upgradeAlignIndex < upgradeBuildIndex);

    const onPremInstall = await readFile(path.join(projectRoot, "scripts/onprem-install.sh"), "utf8");
    const installAlignIndex = onPremInstall.indexOf("align_assetflow_npm");
    const installBuildIndex = onPremInstall.indexOf("npm run build:onprem");
    const installOwnershipIndex = onPremInstall.lastIndexOf("ensure_assetflow_app_ownership", installBuildIndex);
    const installCleanupIndex = onPremInstall.indexOf('rm -rf -- "$APP_DIR/node_modules" "$APP_DIR/dist"');
    assert.ok(installOwnershipIndex >= 0 && installOwnershipIndex < installCleanupIndex);
    assert.ok(installCleanupIndex < installAlignIndex && installAlignIndex < installBuildIndex);
  });
});
