import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeSource = await readFile(path.join(projectRoot, "scripts/onprem-runtime.sh"), "utf8");

async function executable(filePath, content) {
  await writeFile(filePath, content);
  await chmod(filePath, 0o755);
}

test("repairs application and upload ownership without changing .env or upload bytes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "assetflow-onprem-runtime-"));
  const appDir = path.join(root, "app");
  const binDir = path.join(root, "bin");
  const callsFile = path.join(root, "ownership.log");
  const envFile = path.join(appDir, ".env");
  const uploadDir = path.join(appDir, "uploads");
  try {
    await Promise.all([
      mkdir(path.join(appDir, "dist"), { recursive: true }),
      mkdir(path.join(appDir, "node_modules"), { recursive: true }),
      mkdir(uploadDir, { recursive: true }),
      mkdir(binDir, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(envFile, "SESSION_SECRET=preserve-this-byte-for-byte\n"),
      writeFile(path.join(appDir, ".env.previous"), "PREVIOUS_SECRET=also-preserve\n"),
      writeFile(path.join(appDir, "dist/index.js"), "bundle bytes\n"),
      writeFile(path.join(appDir, "node_modules/cache.txt"), "dependency bytes\n"),
      writeFile(path.join(uploadDir, "invoice.pdf"), "existing upload bytes\n"),
    ]);
    await executable(path.join(binDir, "chown"), `#!/bin/sh
printf 'chown %s\\n' "$*" >> "$ONPREM_OWNERSHIP_LOG"
`);
    await executable(path.join(binDir, "chmod"), `#!/bin/sh
printf 'chmod %s\\n' "$*" >> "$ONPREM_OWNERSHIP_LOG"
`);
    await executable(path.join(binDir, "install"), `#!/bin/sh
printf 'install %s\\n' "$*" >> "$ONPREM_OWNERSHIP_LOG"
target=""
for arg do target="$arg"; done
mkdir -p "$target"
`);

    const result = spawnSync("bash", ["-c", `
      set -Eeuo pipefail
      source "$1"
      assetflow_privileged() { "$@"; }
      ensure_assetflow_app_ownership "$2" "$2/.env" "$2/uploads"
    `, "_", path.join(projectRoot, "scripts/onprem-runtime.sh"), appDir], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        ONPREM_OWNERSHIP_LOG: callsFile,
      },
    });
    assert.equal(result.status, 0, result.stderr);

    const calls = await readFile(callsFile, "utf8");
    assert.match(calls, new RegExp(`chown -h assetflow:assetflow -- ${appDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(calls, /dist\/index\.js/);
    assert.match(calls, /node_modules\/cache\.txt/);
    assert.match(calls, /uploads\/invoice\.pdf/);
    assert.doesNotMatch(calls, /\.env(?:\.|\\s|$)/);
    assert.equal(await readFile(envFile, "utf8"), "SESSION_SECRET=preserve-this-byte-for-byte\n");
    assert.equal(await readFile(path.join(appDir, ".env.previous"), "utf8"), "PREVIOUS_SECRET=also-preserve\n");
    assert.equal(await readFile(path.join(uploadDir, "invoice.pdf"), "utf8"), "existing upload bytes\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("refuses broad system upload roots rather than recursively changing their ownership", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "assetflow-onprem-runtime-"));
  const appDir = path.join(root, "app");
  await mkdir(appDir, { recursive: true });
  try {
    const result = spawnSync("bash", ["-c", `
      source "$1"
      assetflow_privileged() { printf '%s\\n' "$*" >> "$2"; }
      ensure_assetflow_app_ownership "$3" "$3/.env" /var
    `, "_", path.join(projectRoot, "scripts/onprem-runtime.sh"), path.join(root, "calls.log"), appDir], {
      encoding: "utf8",
      env: { ...process.env },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /dedicated directory, not a shared system root/);
    await assert.rejects(readFile(path.join(root, "calls.log")), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("leaves an already accessible external upload mount's ownership and modes alone", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "assetflow-onprem-runtime-"));
  const appDir = path.join(root, "app");
  const uploadDir = path.join(root, "shared-storage");
  const callsFile = path.join(root, "ownership.log");
  await Promise.all([
    mkdir(path.join(appDir, "dist"), { recursive: true }),
    mkdir(uploadDir, { recursive: true }),
  ]);
  try {
    const result = spawnSync("bash", ["-c", `
      set -Eeuo pipefail
      source "$1"
      assetflow_privileged() { printf '%s\\n' "$*" >> "$ONPREM_OWNERSHIP_LOG"; }
      run_as_assetflow() { return 0; }
      ensure_assetflow_app_ownership "$3" "$3/.env" "$4"
    `, "_", path.join(projectRoot, "scripts/onprem-runtime.sh"), callsFile, appDir, uploadDir], {
      encoding: "utf8",
      env: { ...process.env, ONPREM_OWNERSHIP_LOG: callsFile },
    });
    assert.equal(result.status, 0, result.stderr);
    const calls = await readFile(callsFile, "utf8");
    assert.doesNotMatch(calls, new RegExp(uploadDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
