import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const helperSource = await readFile(path.join(projectRoot, "scripts/onprem-npm.sh"), "utf8");

async function executable(filePath, content) {
  await writeFile(filePath, content);
  await chmod(filePath, 0o755);
}

async function fixture(initialNpmVersion, packageManager = "npm@10.8.2") {
  const root = await mkdtemp(path.join(os.tmpdir(), "assetflow-onprem-npm-"));
  const projectDir = path.join(root, "project");
  const binDir = path.join(root, "bin");
  const npmHome = path.join(root, "state/tooling/npm/10.8.2");
  const logFile = path.join(root, "npm-calls.log");
  await Promise.all([
    mkdir(path.join(projectDir, "scripts"), { recursive: true }),
    mkdir(binDir, { recursive: true }),
  ]);
  await writeFile(path.join(projectDir, "package.json"), JSON.stringify({ packageManager }));
  await writeFile(path.join(projectDir, "scripts/onprem-npm.sh"), helperSource);
  await executable(path.join(binDir, "npm"), `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "${initialNpmVersion}"
  exit 0
fi
if [ "$1" = "install" ]; then
  printf '%s\\n' "$*" >> "$ASSETFLOW_NPM_LOG"
  prefix=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--prefix" ]; then shift; prefix="$1"; fi
    shift
  done
  mkdir -p "$prefix/node_modules/.bin"
  cat > "$prefix/node_modules/.bin/npm" <<'NPM'
#!/bin/sh
if [ "$1" = "--version" ]; then echo "10.8.2"; else echo "$*" >> "$ASSETFLOW_NPM_LOG"; fi
NPM
  chmod 0755 "$prefix/node_modules/.bin/npm"
  exit 0
fi
echo "unexpected npm command: $*" >&2
exit 90
`);

  return { root, projectDir, binDir, npmHome, logFile };
}

test("installs and activates the packageManager-pinned npm without changing the host npm", async () => {
  const testFixture = await fixture("9.9.9");
  try {
    const result = spawnSync("bash", ["-c", `
      set -Eeuo pipefail
      source "$1/scripts/onprem-npm.sh"
      align_assetflow_npm "$1"
      align_assetflow_npm "$1"
      printf 'ACTIVE:%s\\n' "$(npm --version)"
    `, "_", testFixture.projectDir], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${testFixture.binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        ASSETFLOW_NPM_ROOT: path.dirname(testFixture.npmHome),
        ASSETFLOW_NPM_HOME: testFixture.npmHome,
        ASSETFLOW_NPM_LOG: testFixture.logFile,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Activated pinned npm 10\.8\.2/);
    assert.match(result.stdout, /ACTIVE:10\.8\.2/);
    const calls = await readFile(testFixture.logFile, "utf8");
    assert.equal(calls.trim().split(/\r?\n/).length, 1, calls);
    assert.match(calls, /npm@10\.8\.2/);
    assert.match(calls, /--no-save --package-lock=false --ignore-scripts --no-audit --no-fund/);
  } finally {
    await rm(testFixture.root, { recursive: true, force: true });
  }
});

test("does not install an extra npm copy when the active version already matches", async () => {
  const testFixture = await fixture("10.8.2");
  try {
    const result = spawnSync("bash", ["-c", `
      set -Eeuo pipefail
      source "$1/scripts/onprem-npm.sh"
      align_assetflow_npm "$1"
      printf 'ACTIVE:%s\\n' "$(npm --version)"
    `, "_", testFixture.projectDir], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${testFixture.binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        ASSETFLOW_NPM_ROOT: path.dirname(testFixture.npmHome),
        ASSETFLOW_NPM_HOME: testFixture.npmHome,
        ASSETFLOW_NPM_LOG: testFixture.logFile,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /matches package\.json packageManager/);
    assert.match(result.stdout, /ACTIVE:10\.8\.2/);
    await assert.rejects(readFile(testFixture.logFile), { code: "ENOENT" });
  } finally {
    await rm(testFixture.root, { recursive: true, force: true });
  }
});

test("rejects an invalid packageManager before attempting npm installation", async () => {
  const testFixture = await fixture("9.9.9", "pnpm@9.1.0");
  try {
    const result = spawnSync("bash", ["-c", `
      source "$1/scripts/onprem-npm.sh"
      align_assetflow_npm "$1"
    `, "_", testFixture.projectDir], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${testFixture.binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        ASSETFLOW_NPM_ROOT: path.dirname(testFixture.npmHome),
        ASSETFLOW_NPM_HOME: testFixture.npmHome,
        ASSETFLOW_NPM_LOG: testFixture.logFile,
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /package\.json must pin npm as packageManager/);
    await assert.rejects(readFile(testFixture.logFile), { code: "ENOENT" });
  } finally {
    await rm(testFixture.root, { recursive: true, force: true });
  }
});
