import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
const validationCommand = packageJson.scripts["validate:dependency-security"];

describe("clean-install dependency validation", () => {
  it("runs the lockfile install before the full moderate audit", () => {
    assert.equal(validationCommand, "npm ci && npm run audit:security:all");
  });

  it("fails if npm ci fails and does not continue to the audit", async () => {
    await verifyScenario({
      failCommand: "ci",
      expectedExitCode: 7,
      expectedCalls: ["ci"],
    });
  });

  it("fails when the full audit fails after a clean install", async () => {
    await verifyScenario({
      failCommand: "audit",
      expectedExitCode: 9,
      expectedCalls: ["ci", "audit"],
    });
  });

  it("passes only when both the clean install and audit pass", async () => {
    await verifyScenario({
      failCommand: null,
      expectedExitCode: 0,
      expectedCalls: ["ci", "audit"],
    });
  });
});

async function verifyScenario({ failCommand, expectedExitCode, expectedCalls }) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "dependency-security-validation-"));
  try {
    const binDir = path.join(tempRoot, "bin");
    const callLog = path.join(tempRoot, "calls.txt");
    await mkdir(binDir, { recursive: true });
    const npmShim = path.join(binDir, "npm");
    await writeFile(npmShim, `#!/bin/sh
if [ "$1" = "ci" ]; then
  echo ci >> "$VALIDATION_CALL_LOG"
  [ "$VALIDATION_FAIL_COMMAND" = "ci" ] && exit 7
  exit 0
fi
if [ "$1" = "run" ] && [ "$2" = "audit:security:all" ]; then
  echo audit >> "$VALIDATION_CALL_LOG"
  [ "$VALIDATION_FAIL_COMMAND" = "audit" ] && exit 9
  exit 0
fi
echo "unexpected npm command: $*" >&2
exit 99
`);
    await chmod(npmShim, 0o755);
    const result = spawnSync("sh", ["-c", validationCommand], {
      cwd: projectRoot,
      env: {
        ...process.env,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        VALIDATION_CALL_LOG: callLog,
        VALIDATION_FAIL_COMMAND: failCommand ?? "",
      },
      encoding: "utf8",
    });

    assert.equal(result.status, expectedExitCode, result.stderr);
    const calls = (await readFile(callLog, "utf8").catch(() => ""))
      .split(/\r?\n/)
      .filter(Boolean);
    assert.deepEqual(calls, expectedCalls);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
