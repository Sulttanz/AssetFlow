// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  function summary(fresh: boolean) {
    return spawnSync("bash", ["-euo", "pipefail", "-c", `${helpers}\nprint_assetflow_install_summary`], {
      encoding: "utf8", env: {
        ...env, PRIMARY_IPV4: "192.0.2.10", TLS_SERVER_NAME: "assetflow.example.test",
        OPEN_URL: "https://assetflow.example.test", HEALTH_URL: "http://127.0.0.1:5000/api/health",
        ADMIN_PASSWORD: fresh ? "test-only-generated-password" : "",
        APP_DB_NAME: "assetflow", APP_DB_USER: "assetflow_app", ENV_FILE: "/opt/assetflow/.env",
        GENERATED_DB_PASSWORD: String(fresh), DB_PASSWORD: "test-only-existing-db-secret",
        LOCAL_CHANGES_STATUS: "Local changes/uploads stashed and restored successfully.",
        TLS_INSTALL_STATUS: "Existing certificate/key reused unchanged.",
      },
    });
  }
  it("prints generated administrator credentials only for fresh setup", () => {
    const result = summary(true);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Username: admin");
    expect(result.stdout).toContain("Password: test-only-generated-password");
    expect(result.stdout).toContain("Save this password now");
    expect(result.stdout).not.toContain("test-only-existing-db-secret");
  });
  it("explains reused credentials, health, TLS and local-change status on updates", () => {
    const result = summary(false);
    expect(result.status, result.stderr).toBe(0);
    for (const text of [
      "Existing installation / update", "Existing admin password kept unchanged",
      "existing .env / database credentials kept unchanged", "health check passed",
      "assetflow.example.test", "systemctl status assetflow", "root:root, mode 0600",
      "host 127.0.0.1; port 5432", "stashed and restored", "certificate/key reused", "hard-refresh",
    ]) expect(result.stdout).toContain(text);
    expect(result.stdout).not.toContain("test-only-existing-db-secret");
    expect(result.stdout).not.toContain("Password:");
  });
});
