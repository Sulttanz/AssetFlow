import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
const fullValidationCommand = packageJson.scripts["validate:dependency-security"];
const productionValidationCommand = packageJson.scripts["validate:production-dependency-security"];

describe("clean-install dependency validation", () => {
  it("runs the lockfile install before the full moderate audit", () => {
    assert.equal(
      fullValidationCommand,
      "node scripts/check-npm-version.mjs && npm ci && npm run audit:security:all",
    );
  });

  it("installs only lockfile runtime dependencies before the production moderate audit", () => {
    assert.equal(
      packageJson.scripts["audit:security:production:moderate"],
      "npm audit --omit=dev --audit-level=moderate",
    );
    assert.equal(
      productionValidationCommand,
      "node scripts/check-npm-version.mjs && npm ci --omit=dev && npm run audit:security:production:moderate",
    );
  });

  it("stops before npm ci when the active npm version does not match package.json", async () => {
    await verifyScenario(fullValidationCommand, {
      failCommand: null,
      npmVersion: "11.0.0",
      expectedExitCode: 1,
      expectedCalls: ["version"],
      expectedError: /npm version mismatch.*npm@10\.8\.2.*11\.0\.0/,
    });
  });

  it("fails if npm ci fails and does not continue to the audit", async () => {
    await verifyScenario(fullValidationCommand, {
      failCommand: "ci",
      expectedExitCode: 7,
      expectedCalls: ["version", "ci"],
    });
  });

  it("fails when the full audit fails after a clean install", async () => {
    await verifyScenario(fullValidationCommand, {
      failCommand: "audit",
      expectedExitCode: 9,
      expectedCalls: ["version", "ci", "audit"],
    });
  });

  it("passes only when both the clean install and audit pass", async () => {
    await verifyScenario(fullValidationCommand, {
      failCommand: null,
      expectedExitCode: 0,
      expectedCalls: ["version", "ci", "audit"],
    });
  });

  it("fails the production validation when either the runtime install or audit fails", async () => {
    await verifyScenario(productionValidationCommand, {
      failCommand: "ci",
      expectedExitCode: 7,
      expectedCalls: ["version", "ci:--omit=dev"],
    });
    await verifyScenario(productionValidationCommand, {
      failCommand: "audit",
      expectedExitCode: 9,
      expectedCalls: ["version", "ci:--omit=dev", "audit:--omit=dev,--audit-level=moderate"],
    });
  });
});

async function verifyScenario(command, {
  failCommand,
  expectedExitCode,
  expectedCalls,
  npmVersion = "10.8.2",
  expectedError,
}) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "dependency-security-validation-"));
  try {
    const binDir = path.join(tempRoot, "bin");
    const callLog = path.join(tempRoot, "calls.txt");
    await mkdir(binDir, { recursive: true });
    const npmShim = path.join(binDir, "npm");
    await writeFile(npmShim, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo version >> "$VALIDATION_CALL_LOG"
  echo "$VALIDATION_NPM_VERSION"
  exit 0
fi
if [ "$1" = "ci" ]; then
  if [ "$2" = "--omit=dev" ]; then echo "ci:--omit=dev" >> "$VALIDATION_CALL_LOG"; else echo ci >> "$VALIDATION_CALL_LOG"; fi
  [ "$VALIDATION_FAIL_COMMAND" = "ci" ] && exit 7
  exit 0
fi
if [ "$1" = "run" ] && [ "$2" = "audit:security:all" ]; then
  echo audit >> "$VALIDATION_CALL_LOG"
  [ "$VALIDATION_FAIL_COMMAND" = "audit" ] && exit 9
  exit 0
fi
if [ "$1" = "run" ] && [ "$2" = "audit:security:production:moderate" ]; then
  echo "audit:--omit=dev,--audit-level=moderate" >> "$VALIDATION_CALL_LOG"
  [ "$VALIDATION_FAIL_COMMAND" = "audit" ] && exit 9
  exit 0
fi
echo "unexpected npm command: $*" >&2
exit 99
`);
    await chmod(npmShim, 0o755);
    const result = spawnSync("sh", ["-c", command], {
      cwd: projectRoot,
      env: {
        ...process.env,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        VALIDATION_CALL_LOG: callLog,
        VALIDATION_FAIL_COMMAND: failCommand ?? "",
        VALIDATION_NPM_VERSION: npmVersion,
      },
      encoding: "utf8",
    });

    assert.equal(result.status, expectedExitCode, result.stderr);
    if (expectedError) assert.match(result.stderr, expectedError);
    const calls = (await readFile(callLog, "utf8").catch(() => ""))
      .split(/\r?\n/)
      .filter(Boolean);
    assert.deepEqual(calls, expectedCalls);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
