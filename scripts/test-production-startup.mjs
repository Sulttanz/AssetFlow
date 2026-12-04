import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "production-startup-smoke-"));
const dataDirectory = path.join(tempRoot, "postgres-data");
const postgresLog = path.join(tempRoot, "postgres.log");
const uploadsDirectory = path.join(tempRoot, "uploads");
let postgresStarted = false;
let appProcess;
let appExit;
let appOutput = "";

function testEnvironment(extra = {}) {
  const env = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "CI"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { ...env, ...extra };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    encoding: "utf8",
    timeout: 30_000,
    env: testEnvironment(),
    ...options,
  });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`${command} was interrupted by ${result.signal}.`);
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${result.stderr || `exit code ${result.status}`}`);
  }
  return result;
}

async function findAvailablePort(excluded = new Set()) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Could not reserve a local test port.");
    }
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
    if (!excluded.has(address.port)) return address.port;
  }
  throw new Error("Could not reserve a unique non-default test port.");
}

function appendOutput(chunk) {
  appOutput = (appOutput + chunk.toString()).slice(-30_000);
}

class StartupTestError extends Error {}

function startupFailure(reason) {
  return new StartupTestError(`${reason}\nProduction server output:\n${appOutput || "(no output)"}`);
}

async function waitForHealthStatus(port, expectedStatus, expectedBody, timeoutMs, description, requireListenerLog = false) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = "no HTTP response";

  while (Date.now() < deadline) {
    if (appExit) {
      throw startupFailure(`Production server exited while checking ${description} (code ${appExit.code}, signal ${appExit.signal}).`);
    }

    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1_500),
      });
      const body = await response.json().catch(() => null);
      lastStatus = `HTTP ${response.status}${body?.status ? ` (${body.status})` : ""}`;
      const listenLine = appOutput.match(/Listening on http:\/\/[^\s]+:(\d+)/);
      if (listenLine && Number(listenLine[1]) !== port) {
        throw startupFailure(`Production server listened on ${listenLine[1]} instead of the assigned port ${port}.`);
      }
      if (appOutput.includes("EADDRINUSE")) {
        throw startupFailure(`Production server could not bind the assigned port ${port}.`);
      }
      if (response.status === expectedStatus && body?.status === expectedBody) {
        if (!requireListenerLog || appOutput.includes(`Listening on http://127.0.0.1:${port}`)) return;
        lastStatus = "health endpoint responded before the expected listener log";
      }
    } catch (error) {
      if (error instanceof StartupTestError) throw error;
      lastStatus = error instanceof Error ? error.message : String(error);
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  throw startupFailure(`Production server did not report ${expectedBody} for ${description} on assigned PORT=${port} within ${timeoutMs / 1_000} seconds (${lastStatus}).`);
}

async function stopApp() {
  if (!appProcess || appExit) return;
  const exited = new Promise(resolve => appProcess.once("exit", (code, signal) => {
    appExit = { code, signal };
    resolve(true);
  }));
  appProcess.kill("SIGTERM");
  const graceful = await Promise.race([
    exited,
    new Promise(resolve => setTimeout(() => resolve(false), 15_000)),
  ]);
  if (!graceful) {
    appProcess.kill("SIGKILL");
    await exited;
  }
}

async function stopPostgres() {
  if (!postgresStarted) return;
  run("pg_ctl", ["-D", dataDirectory, "-m", "fast", "-w", "stop"]);
  postgresStarted = false;
}

async function startPostgres(databasePort) {
  // Mark it as possibly running before starting so cleanup still attempts to
  // stop it if pg_ctl is interrupted after the server process has launched.
  postgresStarted = true;
  run("pg_ctl", [
    "-D", dataDirectory,
    "-l", postgresLog,
    "-o", `-h 127.0.0.1 -k ${tempRoot} -p ${databasePort} -c listen_addresses=127.0.0.1`,
    "-w",
    "start",
  ]);
}

try {
  for (const requiredOutput of [
    "dist/index.js",
    "dist/onprem-bootstrap.sql",
    "dist/public/index.html",
  ]) {
    await access(path.join(projectRoot, requiredOutput));
  }

  const databasePort = await findAvailablePort();
  const assignedPort = await findAvailablePort(new Set([databasePort, 5000]));

  run("initdb", [
    "-D", dataDirectory,
    "--no-locale",
    "--encoding=UTF8",
    "--auth-local=trust",
    "--auth-host=trust",
    "--username=postgres",
    "--no-instructions",
  ]);
  await startPostgres(databasePort);

  const databaseUrl = new URL(`postgresql://postgres@127.0.0.1:${databasePort}/postgres`);
  appProcess = spawn(process.execPath, [path.join(projectRoot, "dist/index.js")], {
    cwd: projectRoot,
    env: testEnvironment({
      NODE_ENV: "production",
      DATABASE_URL: databaseUrl.toString(),
      DB_DRIVER: "pg",
      SESSION_SECRET: "production-startup-smoke-session-secret",
      HOST: "127.0.0.1",
      PORT: String(assignedPort),
      UPLOAD_DIR: uploadsDirectory,
    }),
  });
  appProcess.stdout.on("data", appendOutput);
  appProcess.stderr.on("data", appendOutput);
  appProcess.once("error", error => { appExit = { code: 1, signal: null, error }; });
  appProcess.once("exit", (code, signal) => { appExit = { code, signal }; });

  await waitForHealthStatus(assignedPort, 200, "ok", 90_000, "startup", true);
  await stopPostgres();
  await waitForHealthStatus(assignedPort, 503, "unavailable", 20_000, "database outage");
  await startPostgres(databasePort);
  await waitForHealthStatus(assignedPort, 200, "ok", 30_000, "database recovery");
  console.log(`Production health smoke test passed: the built server reported healthy, unavailable during an isolated PostgreSQL outage, and healthy again after recovery on assigned PORT=${assignedPort}.`);
} finally {
  await stopApp();
  try {
    await stopPostgres();
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
