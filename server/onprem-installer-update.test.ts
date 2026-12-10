// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const installer = readFileSync("scripts/onprem-install.sh", "utf8");
const helpers = installer.split("# BEGIN installer update helpers")[1]
  .split("\n").slice(1).join("\n").split("# END installer update helpers.")[0];
const roots: string[] = [];
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "Installer Test", GIT_AUTHOR_EMAIL: "installer@example.test",
  GIT_COMMITTER_NAME: "Installer Test", GIT_COMMITTER_EMAIL: "installer@example.test",
  GIT_TERMINAL_PROMPT: "0",
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "assetflow-installer-git-"));
  roots.push(root);
  const upstream = join(root, "upstream");
  const remote = join(root, "remote.git");
  const app = join(root, "app");
  mkdirSync(upstream);
  git(upstream, "init", "-b", "main");
  writeFileSync(join(upstream, "tracked.txt"), "original\n");
  writeFileSync(join(upstream, "staged.txt"), "original\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "-m", "baseline");
  execFileSync("git", ["clone", "--bare", upstream, remote], { env, stdio: "pipe" });
  git(upstream, "remote", "add", "origin", remote);
  execFileSync("git", ["clone", remote, app], { env, stdio: "pipe" });
  return { upstream, remote, app };
}
function publish(upstream: string, file = "new-release.txt", content = "new release\n") {
  writeFileSync(join(upstream, file), content);
  git(upstream, "add", ".");
  git(upstream, "commit", "-m", "release");
  git(upstream, "push", "origin", "main");
}
function update(app: string) {
  const updateEnv: NodeJS.ProcessEnv = {
    ...env, APP_DIR: app, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  };
  for (const key of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) delete updateEnv[key];
  return spawnSync("bash", ["-euo", "pipefail", "-c",
    `${helpers}\nupdate_assetflow_checkout\nprintf '\\nRESULT:%s\\n' "$LOCAL_CHANGES_STATUS"`],
  { env: updateEnv, encoding: "utf8" });
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("on-prem installer automatic preservation", { timeout: 20000 }, () => {
  it("backs up the existing database, environment, service, TLS files, and uploads before upgrade", () => {
    const root = mkdtempSync(join(tmpdir(), "assetflow-installer-backup-"));
    roots.push(root);
    const app = join(root, "app");
    const backupRoot = join(root, "backups");
    const configRoot = join(root, "etc-assetflow");
    const nginxConfig = join(root, "nginx", "assetflow.conf");
    const nginxLink = join(root, "nginx-enabled", "assetflow.conf");
    const systemdUnit = join(root, "systemd", "assetflow.service");
    mkdirSync(join(app, "server/uploads"), { recursive: true });
    mkdirSync(configRoot);
    mkdirSync(join(root, "nginx"));
    mkdirSync(join(root, "nginx-enabled"));
    mkdirSync(join(root, "systemd"));
    writeFileSync(join(app, ".env"), "DATABASE_URL=postgresql://preserved\n");
    writeFileSync(join(app, "server/uploads/receipt.txt"), "local upload\n");
    writeFileSync(join(configRoot, "server.key"), "private test key\n");
    writeFileSync(nginxConfig, "managed TLS config\n");
    writeFileSync(systemdUnit, "service config\n");
    symlinkSync(nginxConfig, nginxLink);

    const result = spawnSync("bash", ["-euo", "pipefail", "-c", `
      ${helpers}
      APP_DIR="$TEST_APP"
      ENV_FILE="$APP_DIR/.env"
      APP_DB_NAME=assetflow
      SYSTEMD_UNIT="$TEST_SYSTEMD"
      BACKUP_DIR="$TEST_BACKUPS"
      ASSETFLOW_CONFIG_DIR="$TEST_ASSETFLOW_CONFIG"
      NGINX_SITE_CONFIG="$TEST_NGINX_CONFIG"
      NGINX_SITE_LINK="$TEST_NGINX_LINK"
      sudo() {
        if [[ "$*" == *pg_dump* ]]; then printf 'custom-format-database-dump'
        elif [[ "$*" == *psql* ]]; then printf '1'
        else return 1; fi
      }
      backup_assetflow_installation
      printf 'BACKUP:%s\\n' "$UPGRADE_BACKUP_DIR"
    `], {
      encoding: "utf8",
      env: {
        ...env, TEST_APP: app, TEST_BACKUPS: backupRoot,
        TEST_ASSETFLOW_CONFIG: configRoot, TEST_NGINX_CONFIG: nginxConfig,
        TEST_NGINX_LINK: nginxLink, TEST_SYSTEMD: systemdUnit,
      },
    });
    expect(result.status, result.stderr).toBe(0);
    const backup = result.stdout.match(/BACKUP:(.+)/)?.[1]?.trim();
    expect(backup).toBeTruthy();
    expect(statSync(backup!).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(backup!, "database.dump"), "utf8")).toBe("custom-format-database-dump");
    expect(readFileSync(join(backup!, "config/.env"), "utf8")).toBe("DATABASE_URL=postgresql://preserved\n");
    expect(readFileSync(join(backup!, "config/assetflow.service"), "utf8")).toBe("service config\n");
    expect(readFileSync(join(backup!, "config/etc-assetflow/server.key"), "utf8")).toBe("private test key\n");
    expect(readFileSync(join(backup!, "config/assetflow-https.conf"), "utf8")).toBe("managed TLS config\n");
    expect(readlinkSync(join(backup!, "config/assetflow-https-enabled.conf"))).toBe(nginxConfig);
    expect(readFileSync(join(app, "server/uploads/receipt.txt"), "utf8")).toBe("local upload\n");
  });

  it("refuses to update when a reachable database cannot be backed up", () => {
    const root = mkdtempSync(join(tmpdir(), "assetflow-installer-backup-failure-"));
    roots.push(root);
    const app = join(root, "app");
    mkdirSync(app);
    writeFileSync(join(app, ".env"), "DATABASE_URL=postgresql://preserved\n");
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", `
      ${helpers}
      APP_DIR="$TEST_APP"
      ENV_FILE="$APP_DIR/.env"
      APP_DB_NAME=assetflow
      BACKUP_DIR="$TEST_BACKUPS"
      SYSTEMD_UNIT="$TEST_BACKUPS-missing.service"
      ASSETFLOW_CONFIG_DIR="$TEST_BACKUPS-missing-config"
      NGINX_SITE_CONFIG="$TEST_BACKUPS-missing-site"
      NGINX_SITE_LINK="$TEST_BACKUPS-missing-link"
      sudo() {
        if [[ "$*" == *pg_dump* ]]; then return 1
        elif [[ "$*" == *psql* ]]; then printf '1'
        else return 1; fi
      }
      backup_assetflow_installation
    `], {
      encoding: "utf8",
      env: { ...env, TEST_APP: app, TEST_BACKUPS: join(root, "backups") },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("PostgreSQL backup failed");
    expect(readFileSync(join(app, ".env"), "utf8")).toBe("DATABASE_URL=postgresql://preserved\n");
  });

  it("updates a clean checkout without creating a stash", () => {
    const { app, upstream } = fixture();
    publish(upstream);
    const result = update(app);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(app, "new-release.txt"), "utf8")).toBe("new release\n");
    expect(git(app, "stash", "list")).toBe("");
    expect(result.stdout).toContain("No local changes");
  });
  it("restores modified, staged and untracked upload files without stashing .env", () => {
    const { app, upstream } = fixture();
    writeFileSync(join(app, "tracked.txt"), "local modification\n");
    writeFileSync(join(app, "staged.txt"), "staged modification\n");
    git(app, "add", "staged.txt");
    mkdirSync(join(app, "server/uploads"), { recursive: true });
    writeFileSync(join(app, "server/uploads/receipt.txt"), "local upload\n");
    writeFileSync(join(app, ".env"), "TEST_ONLY=not-a-real-secret\n");
    publish(upstream);
    const result = update(app);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(app, "tracked.txt"), "utf8")).toBe("local modification\n");
    expect(git(app, "diff", "--cached", "--name-only")).toBe("staged.txt");
    expect(readFileSync(join(app, "server/uploads/receipt.txt"), "utf8")).toBe("local upload\n");
    expect(readFileSync(join(app, ".env"), "utf8")).toBe("TEST_ONLY=not-a-real-secret\n");
    expect(git(app, "stash", "list")).toBe("");
    expect(result.stdout).toContain("restored successfully");
  });
  it("retains a conflicting stash and continues with clean upstream tracked code", () => {
    const { app, upstream } = fixture();
    writeFileSync(join(app, "tracked.txt"), "local change\n");
    writeFileSync(join(app, ".env"), "TEST_ONLY=keep\n");
    publish(upstream, "tracked.txt", "remote change\n");
    const result = update(app);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("WARNING");
    expect(result.stderr).toContain("stash apply --index");
    expect(git(app, "stash", "list")).toContain("onprem-install-auto-");
    expect(git(app, "show", "stash@{0}:tracked.txt")).toBe("local change");
    expect(git(app, "stash", "show", "--include-untracked", "--name-only", "stash@{0}").split("\n")).not.toContain(".env");
    expect(readFileSync(join(app, "tracked.txt"), "utf8")).toBe("remote change\n");
    expect(git(app, "diff", "--name-only", "--diff-filter=U")).toBe("");
    expect(readFileSync(join(app, ".env"), "utf8")).toBe("TEST_ONLY=keep\n");
  });
  it("preserves an upload in the retained stash when upstream adds the same untracked path", () => {
    const { app, upstream } = fixture();
    mkdirSync(join(app, "server/uploads"), { recursive: true });
    mkdirSync(join(upstream, "server/uploads"), { recursive: true });
    writeFileSync(join(app, "server/uploads/receipt.txt"), "original upload\n");
    publish(upstream, "server/uploads/receipt.txt", "upstream file\n");
    const result = update(app);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("saved stash");
    expect(git(app, "show", "stash@{0}^3:server/uploads/receipt.txt")).toBe("original upload");
    expect(readFileSync(join(app, "server/uploads/receipt.txt"), "utf8")).toBe("upstream file\n");
  });
  it("fails safely on a remote error while retaining local work and identifying its stash", () => {
    const { app } = fixture();
    writeFileSync(join(app, "tracked.txt"), "saved before network error\n");
    git(app, "remote", "set-url", "origin", join(app, "missing-remote.git"));
    const result = update(app);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Git update failed");
    expect(result.stderr).toContain(git(app, "rev-parse", "refs/stash"));
    expect(git(app, "show", "stash@{0}:tracked.txt")).toBe("saved before network error");
  });
});

describe("on-prem install summary", () => {
  function summary(fresh: boolean, https = true) {
    return spawnSync("bash", ["-euo", "pipefail", "-c", `${helpers}\nprint_assetflow_install_summary`], {
      encoding: "utf8", env: {
        ...env, PRIMARY_IPV4: "192.0.2.10", TLS_SERVER_NAME: "assetflow.example.test",
        SERVER_HOSTNAME: "assetflow-host.example.test", ALL_IPV4_ADDRESSES: "192.0.2.10, 10.0.0.8",
        ENABLE_HTTPS: String(https),
        OPEN_URL: "https://assetflow.example.test", HEALTH_URL: "http://127.0.0.1:5000/api/health",
        ADMIN_PASSWORD: fresh ? "test-only-generated-password" : "",
        APP_DB_NAME: "assetflow", APP_DB_USER: "assetflow_app", ENV_FILE: "/opt/assetflow/.env",
        GENERATED_DB_PASSWORD: String(fresh), DB_PASSWORD: "test-only-existing-db-secret",
        EXISTING_INSTALLATION: String(!fresh), UPDATE_EXISTING_ENV: "false",
        LOCAL_CHANGES_STATUS: "Local changes/uploads stashed and restored successfully.",
        TLS_INSTALL_STATUS: "Existing certificate/key reused unchanged.",
      },
    });
  }
  it("prints generated administrator credentials only for fresh setup", () => {
    const result = summary(true);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Username: admin");
    expect(result.stdout).toContain("Application Password: test-only-generated-password");
    expect(result.stdout).not.toContain("test-only-existing-db-secret");
    expect(result.stdout).not.toContain("PostgreSQL Password:");
    expect(result.stdout).toContain("Admin:    Initial administrator account created.");
    expect(result.stdout).toContain("Server Name: assetflow-host.example.test");
    expect(result.stdout).toContain("IP Address(es): 192.0.2.10, 10.0.0.8, 127.0.0.1");
    expect(result.stdout).toContain("HTTPS URL: https://192.0.2.10");
    expect(result.stdout).toContain("HTTP URL: http://192.0.2.10");
    expect(result.stdout).toContain("Save this password now");
  });
  it("shows preserved account and database connection details on updates", () => {
    const result = summary(false);
    expect(result.status, result.stderr).toBe(0);
    for (const text of [
      "Existing installation / update", "Existing account credentials preserved",
      "Admin:    Existing user accounts and passwords preserved.",
      "database stores only a password hash", "PostgreSQL User: assetflow_app",
      "health check passed",
      "HTTPS URL: https://192.0.2.10", "systemctl status assetflow", "root:root, mode 0600",
      "host 127.0.0.1; port 5432", "stashed and restored", "certificate/key reused", "hard-refresh",
    ]) expect(result.stdout).toContain(text);
    expect(result.stdout).not.toContain("Application Password: test-only-generated-password");
    expect(result.stdout).not.toContain("test-only-existing-db-secret");
    expect(result.stdout).not.toContain("PostgreSQL Password:");
  });
  it("always reports the HTTP URL and clearly marks disabled HTTPS", () => {
    const result = summary(false, false);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("HTTPS URL: Not configured (ENABLE_HTTPS=false)");
    expect(result.stdout).toContain("HTTP URL: http://192.0.2.10");
    expect(result.stdout).not.toContain("test-only-existing-db-secret");
    expect(result.stdout).not.toContain("PostgreSQL Password:");
  });

  it("resolves a primary non-loopback IPv4 from the route, then global addresses, then loopback", () => {
    const resolve = (route: string, addresses: string) => spawnSync("bash", ["-euo", "pipefail", "-c", `
      ${helpers}
      ip() {
        case "$*" in
          "-4 route get 1.1.1.1") printf '%s\\n' "$TEST_ROUTE" ;;
          "-4 -o addr show scope global up") printf '%s\\n' "$TEST_ADDRESSES" ;;
        esac
      }
      detect_primary_ipv4
    `], {
      encoding: "utf8",
      env: { ...env, TEST_ROUTE: route, TEST_ADDRESSES: addresses },
    });
    expect(resolve("1.1.1.1 via 192.0.2.1 dev eth0 src 192.0.2.10 uid 0", "")
      .stdout.trim()).toBe("192.0.2.10");
    expect(resolve("1.1.1.1 via 192.0.2.1 dev eth0 src 300.2.3.4 uid 0",
      "2: eth0 inet 10.0.0.8/24 scope global eth0").stdout.trim()).toBe("10.0.0.8");
    expect(resolve("1.1.1.1 dev lo src 127.0.0.1 uid 0",
      "1: lo inet 127.0.0.1/8 scope global lo").stdout.trim()).toBe("127.0.0.1");
  });

  it("lists the primary address first and excludes invalid and loopback interface entries", () => {
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", `
      ${helpers}
      ip() {
        [[ "$*" == "-4 -o addr show scope global up" ]] || return 1
        printf '%s\\n' "$TEST_ADDRESSES"
      }
      list_server_ipv4_addresses "192.0.2.10"
    `], {
      encoding: "utf8",
      env: {
        ...env,
        TEST_ADDRESSES: [
          "2: eth0 inet 10.0.0.8/24 scope global eth0",
          "3: eth1 inet 192.0.2.10/24 scope global eth1",
          "4: lo inet 127.0.0.1/8 scope global lo",
          "5: fake inet 300.0.0.1/24 scope global fake",
        ].join("\n"),
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("192.0.2.10, 10.0.0.8");
  });

  it("uses a caller TLS name only when supplied; otherwise it uses the detected server IP", () => {
    const installerSource = readFileSync("scripts/onprem-install.sh", "utf8");
    expect(installerSource).toContain('PRIMARY_IPV4="$(detect_primary_ipv4)"');
    expect(installerSource).toContain('TLS_SERVER_NAME="$(resolve_tls_server_name)"');
    const resolve = (callerName: string) => spawnSync("bash", ["-euo", "pipefail", "-c", `
      ${helpers}
      resolve_tls_server_name
    `], {
      encoding: "utf8",
      env: { ...env, CALLER_TLS_SERVER_NAME: callerName, PRIMARY_IPV4: "192.0.2.10" },
    });
    expect(resolve("").stdout.trim()).toBe("192.0.2.10");
    expect(resolve("assetflow.example.test").stdout.trim()).toBe("assetflow.example.test");
  });

  it("prints the completion summary after installer work as its final command", () => {
    const source = readFileSync("scripts/onprem-install.sh", "utf8");
    const summaryCall = source.lastIndexOf("print_assetflow_install_summary");
    expect(source.slice(summaryCall).trim()).toBe("print_assetflow_install_summary");
    expect(summaryCall).toBeGreaterThan(source.lastIndexOf("systemctl start assetflow.service"));
    expect(summaryCall).toBeGreaterThan(source.lastIndexOf('"$HEALTH_URL" >/dev/null; then'));
    expect(summaryCall).toBeGreaterThan(source.lastIndexOf('"http://127.0.0.1:${APP_PORT}/api/system/seed-data"'));
  });
});

describe("host Nginx proxy configuration", () => {
  const httpHelper = readFileSync("scripts/onprem-http.sh", "utf8");
  const httpsHelper = readFileSync("scripts/onprem-https.sh", "utf8");
  const installerSource = readFileSync("scripts/onprem-install.sh", "utf8");
  const dockerTemplate = readFileSync("deployment/onprem/nginx/default.conf.template", "utf8");

  it("proxies port 80 directly to AssetFlow in both host TLS modes", () => {
    expect(httpHelper).toContain("listen 80 default_server;");
    expect(httpHelper).toContain("proxy_pass http://127.0.0.1:${APP_PORT};");
    expect(httpHelper).toContain('DEFAULT_LINK="${NGINX_DEFAULT_LINK:-${SITES_ENABLED}/default}"');
    const activeHttpsSiteConfig = httpsHelper.split('cat > "$WORK_DIR/site.conf" <<EOF')[1]?.split("\nEOF\n")[0] ?? "";
    expect(activeHttpsSiteConfig).toContain("listen 80 default_server;");
    expect(activeHttpsSiteConfig).toContain("proxy_pass http://127.0.0.1:${APP_PORT};");
    expect(activeHttpsSiteConfig).not.toContain("return 308 https://");
    expect(activeHttpsSiteConfig).toContain("listen 443 ssl;");
  });

  it("installs the HTTP proxy on every installer run and keeps the container template proxied", () => {
    expect(installerSource).toContain("build-essential openssl sudo iproute2 nginx");
    expect(installerSource).toContain('APP_PORT="$APP_PORT" bash "$APP_DIR/scripts/onprem-http.sh"');
    expect(dockerTemplate).toContain("proxy_pass http://app:5000;");
    expect(dockerTemplate).not.toContain("return 308 https://");
  });
});
