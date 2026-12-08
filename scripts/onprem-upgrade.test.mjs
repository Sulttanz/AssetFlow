import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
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

test("backs up, repairs ownership, aligns npm, builds, then restarts and verifies systemd", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "assetflow-onprem-upgrade-"));
  try {
    const releaseDir = path.join(root, "release");
    const backupDir = path.join(root, "backups");
    const stateDir = path.join(root, "assetflow-state");
    const binDir = path.join(root, "bin");
    const callsFile = path.join(root, "calls.log");
  const serviceCapture = path.join(root, "pg_service.conf");
    await Promise.all([
      mkdir(path.join(releaseDir, "uploads"), { recursive: true }),
      mkdir(path.join(releaseDir, "docs/system-manual"), { recursive: true }),
      mkdir(path.join(releaseDir, "scripts"), { recursive: true }),
      mkdir(binDir, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(path.join(releaseDir, "package.json"), '{"name":"assetflow-fixture","packageManager":"npm@10.8.2"}\n'),
      writeFile(path.join(releaseDir, ".env"), `UPLOAD_DIR="${path.join(releaseDir, "uploads")}"\nSESSION_SECRET=preserve-this-value\n`),
      writeFile(path.join(releaseDir, "uploads/receipt.pdf"), "existing upload bytes\n"),
      writeFile(
        path.join(releaseDir, "scripts/check-npm-version.mjs"),
        await readFile(path.join(projectRoot, "scripts/check-npm-version.mjs"), "utf8"),
      ),
      writeFile(
        path.join(releaseDir, "scripts/onprem-runtime.sh"),
        await readFile(path.join(projectRoot, "scripts/onprem-runtime.sh"), "utf8"),
      ),
      writeFile(
        path.join(releaseDir, "scripts/onprem-npm.sh"),
        await readFile(path.join(projectRoot, "scripts/onprem-npm.sh"), "utf8"),
      ),
      writeFile(
        path.join(releaseDir, "scripts/onprem-pgservice.mjs"),
        await readFile(path.join(projectRoot, "scripts/onprem-pgservice.mjs"), "utf8"),
      ),
      writeFile(
        path.join(releaseDir, "scripts/onprem-env.mjs"),
        await readFile(path.join(projectRoot, "scripts/onprem-env.mjs"), "utf8"),
      ),
    ]);

    await executable(path.join(binDir, "pg_dump"), `#!/bin/sh
printf 'pg_dump %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
cat "$PGSERVICEFILE" > "$ONPREM_UPGRADE_SERVICE_CAPTURE"
printf 'private test dump'
`);
    await executable(path.join(binDir, "npm"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo 9.9.9; exit 0; fi
if [ "$1" = "install" ]; then
  printf 'npm install %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
  prefix=""
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--prefix" ]; then shift; prefix="$1"; fi
    shift
  done
  mkdir -p "$prefix/node_modules/.bin"
  cat > "$prefix/node_modules/.bin/npm" <<'NPM'
#!/bin/sh
if [ "$1" = "--version" ]; then echo 10.8.2; exit 0; fi
printf 'pinned-npm %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
if [ "$1" = "run" ] && [ "$2" = "build:onprem" ]; then
  mkdir -p "$RELEASE_DIR/dist"
  printf 'production bundle\\n' > "$RELEASE_DIR/dist/index.js"
  printf 'SELECT 1;\\n' > "$RELEASE_DIR/dist/onprem-bootstrap.sql"
  exit 0
fi
exit 90
NPM
  chmod 0755 "$prefix/node_modules/.bin/npm"
  exit 0
fi
exit 90
`);
    await executable(path.join(binDir, "systemctl"), `#!/bin/sh
printf 'systemctl %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
case "$1" in
  stop|daemon-reload|restart) exit 0 ;;
  is-active) [ "$2" = "--quiet" ] && [ "$3" = "assetflow.service" ] ;;
  status) exit 0 ;;
  *) exit 90 ;;
esac
`);
    await executable(path.join(binDir, "id"), `#!/bin/sh
case "$*" in
  "-u assetflow") echo 1001 ;;
  "-gn assetflow") echo assetflow ;;
  "-un") echo root ;;
  *) exec /usr/bin/id "$@" ;;
esac
`);
    await executable(path.join(binDir, "getent"), `#!/bin/sh
[ "$1" = "group" ] && [ "$2" = "assetflow" ]
`);
    await executable(path.join(binDir, "usermod"), `#!/bin/sh
printf 'usermod %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
`);
    await executable(path.join(binDir, "install"), `#!/bin/sh
printf 'install %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
for arg do
  case "$arg" in
    --|-o|-g|-m|assetflow|0750) ;;
    *) mkdir -p "$arg" 2>/dev/null || true ;;
  esac
done
`);
    await executable(path.join(binDir, "chown"), `#!/bin/sh
printf 'chown %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
`);
    await executable(path.join(binDir, "runuser"), `#!/bin/sh
printf 'runuser %s\\n' "$*" >> "$ONPREM_UPGRADE_CALLS"
[ "$1" = "-u" ] && shift 2
[ "$1" = "--" ] && shift
exec "$@"
`);
    await executable(path.join(binDir, "sudo"), `#!/bin/sh
[ "$1" = "-u" ] && shift 2
[ "$1" = "--" ] && shift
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
        ASSETFLOW_STATE_DIR: stateDir,
        ASSETFLOW_NPM_ROOT: path.join(stateDir, "tooling/npm"),
        ASSETFLOW_NPM_HOME: path.join(stateDir, "tooling/npm/10.8.2"),
        DATABASE_URL: "postgresql://assetflow:test-password@127.0.0.1:5432/assetflow",
        ONPREM_UPGRADE_SERVICE_CAPTURE: serviceCapture,
        SERVICE_MANAGER: "systemd",
        SYSTEMD_SERVICE: "assetflow.service",
        ONPREM_UPGRADE_CALLS: callsFile,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Upgrade completed; health endpoint is responding/);

    const calls = (await readFile(callsFile, "utf8")).trim().split(/\r?\n/);
    const backupIndex = calls.findIndex(call => call.startsWith("pg_dump --format=custom"));
    const ownershipIndex = calls.findIndex(call => call.includes(`chown -h assetflow:assetflow -- ${releaseDir}`));
    const npmAlignIndex = calls.findIndex(call => call.startsWith("npm install"));
    const stopIndex = calls.indexOf("systemctl stop assetflow.service");
    const buildIndex = calls.indexOf("pinned-npm run build:onprem");
    const reloadIndex = calls.indexOf("systemctl daemon-reload");
    const restartIndex = calls.indexOf("systemctl restart assetflow.service");
    const activeIndex = calls.indexOf("systemctl is-active --quiet assetflow.service");
    const healthIndex = calls.findIndex(call => call.includes("curl") && call.includes("/api/health"));
    assert.ok(backupIndex >= 0 && backupIndex < ownershipIndex, calls.join("\n"));
    assert.ok(ownershipIndex < stopIndex && stopIndex < npmAlignIndex, calls.join("\n"));
    assert.ok(npmAlignIndex < buildIndex && buildIndex < reloadIndex, calls.join("\n"));
    assert.ok(reloadIndex < restartIndex && restartIndex < activeIndex && activeIndex < healthIndex, calls.join("\n"));

    const backupName = (await readdir(backupDir)).find(name => name.startsWith("pre-upgrade-"));
    assert.ok(backupName, "a timestamped backup directory should be retained");
    const backupPath = path.join(backupDir, backupName);
    assert.equal(await readFile(path.join(backupPath, "database.dump"), "utf8"), "private test dump");
    const serviceConfig = await readFile(serviceCapture, "utf8");
    assert.match(serviceConfig, /^\[pre_upgrade_backup\]$/m);
    assert.match(serviceConfig, /^port=5432$/m);
    assert.match(serviceConfig, /^host='127\.0\.0\.1'$/m);
    assert.match(serviceConfig, /^dbname='assetflow'$/m);
    assert.match(serviceConfig, /^user='assetflow'$/m);
    assert.match(serviceConfig, /^password='test-password'$/m);
    assert.equal(
      await readFile(path.join(backupPath, "config/.env"), "utf8"),
      `UPLOAD_DIR="${path.join(releaseDir, "uploads")}"\nSESSION_SECRET=preserve-this-value\n`,
    );
    assert.equal(await readFile(path.join(releaseDir, ".env"), "utf8"), `UPLOAD_DIR="${path.join(releaseDir, "uploads")}"\nSESSION_SECRET=preserve-this-value\n`);
    assert.equal((await stat(path.join(releaseDir, ".env"))).mode & 0o777, 0o600);
    assert.equal(await readFile(path.join(releaseDir, "uploads/receipt.pdf"), "utf8"), "existing upload bytes\n");
    assert.equal(await readFile(path.join(releaseDir, "dist/index.js"), "utf8"), "production bundle\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
