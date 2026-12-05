import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cases = [
  {
    runner: "full",
    signal: "SIGINT",
    expectedStatus: 130,
    prefix: "full-vitest-postgres-",
    marker: "Running selected Vitest tests",
    args: ["scripts/run-full-vitest.mjs", "client/src/pages/reports/changes.test.tsx"],
  },
  {
    runner: "full",
    signal: "SIGTERM",
    expectedStatus: 143,
    prefix: "full-vitest-postgres-",
    marker: "Running selected Vitest tests",
    args: ["scripts/run-full-vitest.mjs", "client/src/pages/reports/changes.test.tsx"],
  },
  {
    runner: "CAB schema sync",
    signal: "SIGINT",
    expectedStatus: 130,
    prefix: "cab-schema-sync-test-",
    marker: "Running CAB schema sync PostgreSQL regression tests.",
    args: ["scripts/run-cab-schema-sync-test.mjs"],
  },
  {
    runner: "CAB schema sync",
    signal: "SIGTERM",
    expectedStatus: 143,
    prefix: "cab-schema-sync-test-",
    marker: "Running CAB schema sync PostgreSQL regression tests.",
    args: ["scripts/run-cab-schema-sync-test.mjs"],
  },
];

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function runnerEnvironment(tempDirectory) {
  const env = { TMPDIR: tempDirectory };
  for (const key of [
    "PATH",
    "HOME",
    "LANG",
    "LC_ALL",
    "CI",
    "EXPECTED_POSTGRES_MAJOR",
    "TEST_MAX_WORKERS",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function appendOutput(current, chunk) {
  const next = current + chunk;
  return next.length > 500_000 ? next.slice(-500_000) : next;
}

async function waitForMarker(child, marker, getOutput, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const output = getOutput();
    if (output.includes(marker)) return;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Runner exited before reaching its test phase.\n${output}`);
    }
    await delay(50);
  }
  throw new Error(`Runner did not reach its test phase within ${timeoutMs}ms.\n${getOutput()}`);
}

async function waitForRunnerCluster(tempDirectory, prefix, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entries = await readdir(tempDirectory, { withFileTypes: true });
    const roots = entries
      .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
      .map(entry => path.join(tempDirectory, entry.name));
    if (roots.length === 1) {
      const dataDirectory = path.join(roots[0], "postgres-data");
      try {
        const lines = (await readFile(path.join(dataDirectory, "postmaster.pid"), "utf8")).split(/\r?\n/);
        const pid = Number(lines[0]);
        const port = Number(lines[3]);
        if (Number.isInteger(pid) && pid > 0 && Number.isInteger(port) && port > 0) {
          return { root: roots[0], dataDirectory, pid, port };
        }
      } catch {
        // The runner is still starting the temporary PostgreSQL server.
      }
    }
    await delay(50);
  }
  throw new Error(`Could not find the temporary PostgreSQL cluster under ${tempDirectory}.`);
}

function canConnect(port, timeoutMs = 500) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const finish = result => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function waitForPostgresConnection(port, expected, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await canConnect(port) === expected) return;
    await delay(50);
  }
  throw new Error(
    expected
      ? `The isolated PostgreSQL server on port ${port} did not accept connections.`
      : `The isolated PostgreSQL server on port ${port} still accepts connections.`,
  );
}

async function isOwnedPostgresProcessRunning(pid, dataDirectory) {
  try {
    process.kill(pid, 0);
    const [rawCommand, processStat, currentDirectory] = await Promise.all([
      readFile(`/proc/${pid}/cmdline`, "utf8"),
      readFile(`/proc/${pid}/stat`, "utf8"),
      realpath(`/proc/${pid}/cwd`).catch(() => ""),
    ]);
    const state = processStat.slice(processStat.lastIndexOf(")") + 2).split(" ")[0];
    return state !== "Z" && (rawCommand.includes(dataDirectory) || currentDirectory === dataDirectory);
  } catch {
    return false;
  }
}

async function waitForOwnedPostgresExit(pid, dataDirectory, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isOwnedPostgresProcessRunning(pid, dataDirectory))) return true;
    await delay(50);
  }
  return !(await isOwnedPostgresProcessRunning(pid, dataDirectory));
}

function waitForClose(child, timeoutMs = 15_000) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The interrupted runner did not exit promptly.")), timeoutMs);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function stopKnownCluster(cluster) {
  if (!(await isOwnedPostgresProcessRunning(cluster.pid, cluster.dataDirectory))) return;
  spawnSync("pg_ctl", ["-D", cluster.dataDirectory, "-m", "fast", "-w", "stop"], {
    cwd: projectRoot,
    timeout: 10_000,
    stdio: "ignore",
  });
  if (await waitForOwnedPostgresExit(cluster.pid, cluster.dataDirectory)) return;

  try {
    if (await isOwnedPostgresProcessRunning(cluster.pid, cluster.dataDirectory)) {
      process.kill(cluster.pid, "SIGTERM");
    }
  } catch {
    // The server may have exited between checking its identity and signaling it.
  }
  if (await waitForOwnedPostgresExit(cluster.pid, cluster.dataDirectory)) return;

  try {
    if (await isOwnedPostgresProcessRunning(cluster.pid, cluster.dataDirectory)) {
      process.kill(cluster.pid, "SIGKILL");
    }
  } catch {
    // The exact temporary server may have exited before the final cleanup signal.
  }
  await waitForOwnedPostgresExit(cluster.pid, cluster.dataDirectory);
}

async function stopOwnedClusters(tempDirectory, prefix) {
  const entries = await readdir(tempDirectory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const root = path.join(tempDirectory, entry.name);
    const dataDirectory = path.join(root, "postgres-data");
    const pidFile = path.join(dataDirectory, "postmaster.pid");
    let pid = null;
    try {
      pid = Number((await readFile(pidFile, "utf8")).split(/\r?\n/)[0]);
    } catch {
      // The cluster may not have started or may already have stopped.
    }
    if (pid && Number.isInteger(pid)) {
      await stopKnownCluster({ pid, dataDirectory });
    }
  }
}

async function runInterruptedCase(testCase) {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "runner-interruption-check-"));
  const child = spawn(process.execPath, testCase.args, {
    cwd: projectRoot,
    env: runnerEnvironment(tempDirectory),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", chunk => { output = appendOutput(output, chunk); });
  child.stderr.on("data", chunk => { output = appendOutput(output, chunk); });

  let cluster;
  try {
    await waitForMarker(child, testCase.marker, () => output);
    cluster = await waitForRunnerCluster(tempDirectory, testCase.prefix);
    await waitForPostgresConnection(cluster.port, true);

    assert.equal(child.kill(testCase.signal), true, `Could not send ${testCase.signal} to the ${testCase.runner} runner.`);
    const result = await waitForClose(child);
    assert.equal(result.code, testCase.expectedStatus, `${testCase.runner} runner exit output:\n${output}`);
    assert.equal(result.signal, null, "The runner should exit with its signal status, not be killed directly.");
    assert.equal(
      await isOwnedPostgresProcessRunning(cluster.pid, cluster.dataDirectory),
      false,
      "The runner left its isolated PostgreSQL server running.",
    );
    await waitForPostgresConnection(cluster.port, false);
    const remainingRunnerDirectories = (await readdir(tempDirectory))
      .filter(name => name.startsWith(testCase.prefix));
    assert.deepEqual(
      remainingRunnerDirectories,
      [],
      "The runner did not remove its temporary PostgreSQL directory.",
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      try {
        await waitForClose(child);
      } catch {
        child.kill("SIGKILL");
        await waitForClose(child, 5_000).catch(() => {});
      }
    }
    if (cluster) await stopKnownCluster(cluster);
    await stopOwnedClusters(tempDirectory, testCase.prefix);
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test("interrupted PostgreSQL test runners stop only their own temporary servers", async t => {
  for (const testCase of cases) {
    await t.test(`${testCase.runner} runner handles ${testCase.signal}`, { timeout: 90_000 }, async () => {
      await runInterruptedCase(testCase);
    });
  }
});
