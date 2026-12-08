import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const upgradeScript = path.join(projectRoot, "scripts/onprem-upgrade.sh");

async function executable(filePath, content) {
  await writeFile(filePath, content);
  await chmod(filePath, 0o755);
}

test("backs up before reloading and restarting systemd, then checks active service and API health", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "assetflow-onprem-upgrade-"));
  try {
    const releaseDir = path.join(root, "release");
    const backupDir = path.join(root, "backups");
    const binDir = path.join(root, "bin");
    const callsFile = path.join(root, "calls.log");
    await Promise.all([
      mkdir(path.join(releaseDir, "dist"), { recursive: true }),
      mkdir(path.join(releaseDir, "docs/system-manual"), { recursive: true }),
      mkdir(path.join(releaseDir, "scripts"), { recursive: true }),
      mkdir(binDir, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(path.join(releaseDir, "package.json"), '{"name":"assetflow-fixture","packageManager":"npm@10.8.2"}\n'),
      writeFile(path.join(releaseDir, "dist/index.js"), "production bundle\n"),
      writeFile(path.join(releaseDir, "dist/onprem-bootstrap.sql"), "SELECT 1;\n"),
      writeFile(
        path.join(releaseDir, "scripts/check-npm-version.mjs"),
        await readFile(path.join(projectRoot, "scripts/check-npm-version.mjs"), "utf8"),
      ),
    ]);

    await executable(path.join(binDir, "pg_dump"), `#!/bin/sh
printf 'pg_dump %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
printf 'private test dump'
`);
    await executable(path.join(binDir, "npm"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo 10.8.2; exit 0; fi
printf 'npm %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
[ "$*" = "ci --include=dev" ]
`);
    await executable(path.join(binDir, "systemctl"), `#!/bin/sh
printf 'systemctl %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
case "$1" in
  daemon-reload|restart) exit 0 ;;
  is-active) [ "$2" = "--quiet" ] && [ "$3" = "assetflow.service" ] ;;
  status) exit 0 ;;
  *) exit 90 ;;
esac
`);
    await executable(path.join(binDir, "sudo"), `#!/bin/sh
exec "$@"
`);
    await executable(path.join(binDir, "curl"), `#!/bin/sh
printf 'curl %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
case "$*" in
  *http://127.0.0.1:5000/api/health*) exit 0 ;;
  *) exit 91 ;;
esac
`);

    const result = spawnSync("bash", [upgradeScript], {
      cwd: projectRoot,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        RELEASE_DIR: releaseDir,
        BACKUP_DIR: backupDir,
        DATABASE_URL: "postgresql://assetflow:test-password@127.0.0.1:5432/assetflow",
        SERVICE_MANAGER: "systemd",
        SYSTEMD_SERVICE: "assetflow.service",
        ONPREM_UPGRADE_CALLS: callsFile,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Upgrade completed; health endpoint is responding/);

    const calls = (await readFile(callsFile, "utf8")).trim().split(/\r?\n/);
    const backupIndex = calls.findIndex(call => call.startsWith("pg_dump --format=custom"));
    const installIndex = calls.indexOf("npm ci --include=dev");
    const reloadIndex = calls.indexOf("systemctl daemon-reload");
    const restartIndex = calls.indexOf("systemctl restart assetflow.service");
    const activeIndex = calls.indexOf("systemctl is-active --quiet assetflow.service");
    const healthIndex = calls.findIndex(call => call.includes("curl") && call.includes("/api/health"));
    assert.ok(backupIndex >= 0 && backupIndex < installIndex, calls.join("\n"));
    assert.ok(installIndex < reloadIndex && reloadIndex < restartIndex, calls.join("\n"));
    assert.ok(restartIndex < activeIndex && activeIndex < healthIndex, calls.join("\n"));

    const backupName = (await readdir(backupDir)).find(name => name.startsWith("pre-upgrade-"));
    assert.ok(backupName, "a timestamped backup directory should be retained");
    const backupPath = path.join(backupDir, backupName);
    assert.equal(await readFile(path.join(backupPath, "database.dump"), "utf8"), "private test dump");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
