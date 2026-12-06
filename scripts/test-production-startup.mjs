import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { access, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "production-startup-smoke-"));
const dataDirectory = path.join(tempRoot, "postgres-data");
const postgresLog = path.join(tempRoot, "postgres.log");
const uploadsDirectory = path.join(tempRoot, "uploads");
let postgresStarted = false;
let appProcess;
let appExit;
let appOutput = "";
let postgresProxy;
let neonWebSocketProxy;

// Health checks have a 5-second total deadline, including PostgreSQL connection
// setup. Allow two extra seconds for HTTP delivery and process scheduling.
const STALLED_DATABASE_HEALTH_BOUND_MS = 7_000;
// Exceed the default 10-connection PostgreSQL pool to exercise queued probes.
const CONCURRENT_HEALTH_CHECK_COUNT = 12;
const REPEATED_STALLED_PROBE_BURST_COUNT = 3;
const REPEATED_NEON_SETUP_STALL_CYCLE_COUNT = 3;
const APPLICATION_POOL_MAX = 10;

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

async function startPostgresProxy(targetPort, proxyPort) {
  const connections = new Set();
  let stalled = false;
  const server = net.createServer(client => {
    const upstream = net.createConnection({ host: "127.0.0.1", port: targetPort });
    const connection = { client, upstream };
    connections.add(connection);
    const closeConnection = () => {
      connections.delete(connection);
      client.destroy();
      upstream.destroy();
    };

    client.on("data", data => {
      if (!upstream.destroyed) upstream.write(data);
    });
    upstream.on("data", data => {
      if (!client.destroyed) client.write(data);
    });
    client.on("error", closeConnection);
    upstream.on("error", closeConnection);
    client.on("close", closeConnection);
    upstream.on("close", closeConnection);
    if (stalled) upstream.pause();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(proxyPort, "127.0.0.1", resolve);
  });

  return {
    port: proxyPort,
    async stallHandshake() {
      stalled = true;
      for (const { client, upstream } of connections) {
        client.destroy();
        upstream.destroy();
      }
      const deadline = Date.now() + 5_000;
      while (connections.size > 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(connections.size, 0, "Existing proxy connections did not close before the handshake test.");
    },
    setStalled(value) {
      stalled = value;
      for (const { upstream } of connections) {
        if (value) upstream.pause();
        else upstream.resume();
      }
    },
    async close() {
      for (const { client, upstream } of connections) {
        client.destroy();
        upstream.destroy();
      }
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    },
  };
}

async function startNeonWebSocketProxy(targetPort, proxyPort) {
  const server = createServer();
  const webSocketServer = new WebSocketServer({ noServer: true });
  const webSockets = new Set();
  const healthWebSockets = new Set();
  const pendingUpgrades = new Set();
  let stalled = false;
  let pendingHealthQueryDrop;
  let activeHealthQuerySocket;

  function acceptUpgrade(upgrade) {
    if (!pendingUpgrades.delete(upgrade)) return;
    webSocketServer.handleUpgrade(upgrade.request, upgrade.socket, upgrade.head, webSocket => {
      webSockets.add(webSocket);
      webSocket.once("close", () => {
        webSockets.delete(webSocket);
        healthWebSockets.delete(webSocket);
      });
      const upstream = net.createConnection({ host: "127.0.0.1", port: targetPort });
      const closeConnection = () => {
        webSocket.terminate();
        upstream.destroy();
      };
      webSocket.on("message", data => {
        if (upstream.destroyed) return;
        const message = Buffer.from(data);
        if (message.includes(Buffer.from("SELECT 1"))) healthWebSockets.add(webSocket);
        if (pendingHealthQueryDrop && message.includes(Buffer.from("SELECT 1"))) {
          upstream.write(message);
          upstream.pause();
          const resolve = pendingHealthQueryDrop;
          pendingHealthQueryDrop = undefined;
          activeHealthQuerySocket = webSocket;
          resolve();
          return;
        }
        upstream.write(message);
      });
      webSocket.on("error", closeConnection);
      webSocket.on("close", () => upstream.destroy());
      upstream.on("data", data => {
        if (webSocket.readyState === webSocket.OPEN) webSocket.send(data, { binary: true });
      });
      upstream.on("error", closeConnection);
      upstream.on("close", () => webSocket.terminate());
    });
  }

  server.on("upgrade", (request, socket, head) => {
    const upgrade = { request, socket, head };
    pendingUpgrades.add(upgrade);
    socket.once("close", () => pendingUpgrades.delete(upgrade));
    if (!stalled) acceptUpgrade(upgrade);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(proxyPort, "127.0.0.1", resolve);
  });

  return {
    async stallHandshake() {
      stalled = true;
      for (const webSocket of healthWebSockets) webSocket.terminate();
      const deadline = Date.now() + 5_000;
      while (healthWebSockets.size > 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(healthWebSockets.size, 0, "Existing Neon health connections did not close before the handshake test.");
    },
    setStalled(value) {
      stalled = value;
      if (!stalled) {
        for (const upgrade of [...pendingUpgrades]) acceptUpgrade(upgrade);
      }
    },
    async waitForStalledHandshake(timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (pendingUpgrades.size === 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(
        pendingUpgrades.size > 0,
        `No Neon WebSocket handshake reached the stalled proxy within ${timeoutMs}ms.`,
      );
      assert.ok(
        pendingUpgrades.size <= 1,
        `The stalled Neon setup queued ${pendingUpgrades.size} WebSocket handshakes instead of sharing one.`,
      );
    },
    assertPendingHandshakeBounded() {
      assert.ok(
        pendingUpgrades.size <= 1,
        `The stalled Neon setup queued ${pendingUpgrades.size} WebSocket handshakes instead of sharing one.`,
      );
    },
    waitForHealthQuery() {
      assert.equal(pendingHealthQueryDrop, undefined, "A Neon health-query drop is already armed.");
      assert.equal(activeHealthQuerySocket, undefined, "A Neon health query is already paused.");
      let resolve;
      const queryStarted = new Promise(done => {
        resolve = done;
      });
      pendingHealthQueryDrop = resolve;
      return queryStarted;
    },
    dropActiveHealthQuery() {
      assert.ok(activeHealthQuerySocket, "No active Neon health query is available to drop.");
      const webSocket = activeHealthQuerySocket;
      activeHealthQuerySocket = undefined;
      webSocket.terminate();
    },
    async close() {
      for (const upgrade of pendingUpgrades) upgrade.socket.destroy();
      pendingUpgrades.clear();
      for (const webSocket of webSockets) webSocket.terminate();
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    },
  };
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

async function assertPoolTestEndpointsUnavailable(port) {
  const endpoints = [
    { method: "POST", path: "/api/health/test/pool-saturation" },
    { method: "DELETE", path: "/api/health/test/pool-saturation" },
    { method: "GET", path: "/api/health/test/probe-state" },
  ];

  for (const { method, path } of endpoints) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      signal: AbortSignal.timeout(5_000),
    });
    const contentType = response.headers.get("content-type") ?? "";
    assert.ok(
      response.status === 404 || contentType.includes("text/html"),
      `Production server without READINESS_POOL_SATURATION_TEST=1 exposed ${method} ${path} (HTTP ${response.status}, ${contentType || "no content type"}).`,
    );
  }
  console.log("Pool saturation test endpoints are unavailable without the opt-in test flag.");
}

async function assertUnavailableConcurrentlyWithin(port, timeoutMs) {
  const checks = await Promise.all(Array.from({ length: CONCURRENT_HEALTH_CHECK_COUNT }, async (_, index) => {
    const startedAt = Date.now();
    let response;
    try {
      response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw startupFailure(
        `Concurrent health check ${index + 1}/${CONCURRENT_HEALTH_CHECK_COUNT} did not respond during the ${timeoutMs / 1_000}-second stalled-database bound: ${error instanceof Error ? error.message : String(error)}.`,
      );
    }

    const body = await response.json().catch(() => null);
    const elapsedMs = Date.now() - startedAt;
    assert.equal(
      response.status,
      503,
      `Concurrent health check ${index + 1}/${CONCURRENT_HEALTH_CHECK_COUNT} expected unavailable HTTP status within ${timeoutMs}ms, got ${response.status} after ${elapsedMs}ms.`,
    );
    assert.equal(
      body?.status,
      "unavailable",
      `Concurrent health check ${index + 1}/${CONCURRENT_HEALTH_CHECK_COUNT} expected unavailable response within ${timeoutMs}ms, got ${JSON.stringify(body)} after ${elapsedMs}ms.`,
    );
    assert.ok(
      elapsedMs <= timeoutMs,
      `Concurrent health check ${index + 1}/${CONCURRENT_HEALTH_CHECK_COUNT} took ${elapsedMs}ms, exceeding the ${timeoutMs}ms bound.`,
    );
    return elapsedMs;
  }));

  console.log(
    `All ${checks.length} concurrent health checks returned unavailable within ${timeoutMs / 1_000}s (slowest ${Math.max(...checks)}ms).`,
  );
}

async function assertApplicationRequestRecovers(port, timeoutMs) {
  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/system/status`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw startupFailure(
      `Database-backed application request did not recover within ${timeoutMs / 1_000}s after PostgreSQL was restored: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }

  const body = await response.json().catch(() => null);
  const elapsedMs = Date.now() - startedAt;
  assert.equal(
    response.status,
    200,
    `Database-backed application request expected HTTP 200 within ${timeoutMs}ms, got ${response.status} after ${elapsedMs}ms (${JSON.stringify(body)}).`,
  );
  assert.deepEqual(
    body,
    { initialized: false, userCount: 0, needsSetup: true },
    "Database-backed application request returned an unexpected system status.",
  );
  assert.ok(
    elapsedMs <= timeoutMs,
    `Database-backed application request took ${elapsedMs}ms, exceeding the ${timeoutMs}ms recovery bound.`,
  );
  console.log(`Database-backed application request recovered in ${elapsedMs}ms after PostgreSQL was restored.`);
}

async function assertHealthAvailable(port, timeoutMs, description) {
  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw startupFailure(
      `Health check did not remain available during ${description}: ${error instanceof Error ? error.message : String(error)}.`,
    );
  }

  const body = await response.json().catch(() => null);
  const elapsedMs = Date.now() - startedAt;
  assert.equal(
    response.status,
    200,
    `Health check expected HTTP 200 during ${description}, got ${response.status} after ${elapsedMs}ms (${JSON.stringify(body)}).`,
  );
  assert.deepEqual(body, { status: "ok" }, `Health check returned an unexpected response during ${description}.`);
  assert.ok(elapsedMs <= timeoutMs, `Health check took ${elapsedMs}ms during ${description}, exceeding ${timeoutMs}ms.`);
  console.log(`Health remained available during ${description} (${elapsedMs}ms).`);
}

async function assertRepeatedUnavailableBurstsStayBounded(
  port,
  timeoutMs,
  burstCount = REPEATED_STALLED_PROBE_BURST_COUNT,
  description = "stalled database query",
  waitForStall,
  requirePendingWork = true,
) {
  const checksResults = [];
  for (let burst = 1; burst <= burstCount; burst += 1) {
    const checks = assertUnavailableConcurrentlyWithin(port, timeoutMs);
    checksResults.push(checks.then(
      () => ({ error: undefined }),
      error => ({ error }),
    ));
    if (waitForStall) await waitForStall(burst);
    await new Promise(resolve => setTimeout(resolve, 100));

    const stateResponse = await fetch(`http://127.0.0.1:${port}/api/health/test/probe-state`);
    const state = await stateResponse.json().catch(() => null);
    assert.equal(stateResponse.status, 200, `Could not inspect readiness probe state during ${description}, burst ${burst}.`);
    assert.ok(
      state?.pendingReadinessProbes <= 1,
      `${description}, burst ${burst} queued ${state?.pendingReadinessProbes} readiness database probes instead of sharing one.`,
    );
    assert.ok(
      state?.waitingPoolRequests <= 1,
      `${description}, burst ${burst} queued ${state?.waitingPoolRequests} database pool requests instead of sharing one.`,
    );
    if (requirePendingWork) {
      assert.ok(
        state?.pendingReadinessProbes === 1 || state?.waitingPoolRequests === 1,
        `${description}, burst ${burst} did not leave a stalled readiness probe pending (${JSON.stringify(state)}).`,
      );
    }
  }
  const checkResults = await Promise.all(checksResults);
  const failedChecks = checkResults.find(result => result.error);
  if (failedChecks) throw failedChecks.error;
  console.log(
    `${burstCount} ${description} burst${burstCount === 1 ? "" : "s"} of ${CONCURRENT_HEALTH_CHECK_COUNT} health checks kept readiness database work bounded.`,
  );
}

async function assertRepeatedNeonSetupStallsRecover(port, timeoutMs) {
  for (let cycle = 1; cycle <= REPEATED_NEON_SETUP_STALL_CYCLE_COUNT; cycle += 1) {
    const description = `Neon setup stall cycle ${cycle}`;
    await neonWebSocketProxy.stallHandshake();
    try {
      await assertRepeatedUnavailableBurstsStayBounded(
        port,
        timeoutMs,
        REPEATED_STALLED_PROBE_BURST_COUNT,
        description,
        burst => burst === 1
          ? neonWebSocketProxy.waitForStalledHandshake(timeoutMs)
          : neonWebSocketProxy.assertPendingHandshakeBounded(),
        false,
      );
    } finally {
      neonWebSocketProxy.setStalled(false);
    }

    await waitForHealthStatus(port, 200, "ok", 30_000, `${description} recovery`);
    await assertHealthAvailable(port, timeoutMs, `health check after ${description} recovery`);
    const stateResponse = await fetch(`http://127.0.0.1:${port}/api/health/test/probe-state`);
    const state = await stateResponse.json().catch(() => null);
    assert.equal(stateResponse.status, 200, `Could not inspect readiness probe state after ${description}.`);
    assert.equal(
      state?.pendingReadinessProbes,
      0,
      `Readiness probe remained pending after ${description} recovery.`,
    );
    assert.equal(
      state?.waitingPoolRequests,
      0,
      `Database pool requests remained queued after ${description} recovery.`,
    );
  }
  console.log(
    `${REPEATED_NEON_SETUP_STALL_CYCLE_COUNT} repeated Neon setup-stall cycles, each with ${REPEATED_STALLED_PROBE_BURST_COUNT} health-check bursts, recovered and passed follow-up health checks without restarting the application.`,
  );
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

function startApp(environment) {
  appExit = undefined;
  appOutput = "";
  appProcess = spawn(process.execPath, [path.join(projectRoot, "dist/index.js")], {
    cwd: projectRoot,
    env: testEnvironment(environment),
  });
  appProcess.stdout.on("data", appendOutput);
  appProcess.stderr.on("data", appendOutput);
  appProcess.once("error", error => { appExit = { code: 1, signal: null, error }; });
  appProcess.once("exit", (code, signal) => { appExit = { code, signal }; });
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
  const proxyPort = await findAvailablePort(new Set([databasePort, 5000]));
  const assignedPort = await findAvailablePort(new Set([databasePort, proxyPort, 5000]));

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
  postgresProxy = await startPostgresProxy(databasePort, proxyPort);

  const databaseUrl = new URL(`postgresql://postgres@127.0.0.1:${postgresProxy.port}/postgres`);
  const commonAppEnvironment = {
    NODE_ENV: "production",
    SESSION_SECRET: "production-startup-smoke-session-secret",
    HOST: "127.0.0.1",
    PORT: String(assignedPort),
    UPLOAD_DIR: uploadsDirectory,
  };
  startApp({
    ...commonAppEnvironment,
    DATABASE_URL: databaseUrl.toString(),
    DB_DRIVER: "pg",
  });
  await waitForHealthStatus(assignedPort, 200, "ok", 90_000, "startup without pool test flag", true);
  await assertPoolTestEndpointsUnavailable(assignedPort);
  await stopApp();

  startApp({
    ...commonAppEnvironment,
    DATABASE_URL: databaseUrl.toString(),
    DB_DRIVER: "pg",
    READINESS_POOL_SATURATION_TEST: "1",
  });

  await waitForHealthStatus(assignedPort, 200, "ok", 90_000, "startup", true);
  postgresProxy.setStalled(true);
  try {
    await assertRepeatedUnavailableBurstsStayBounded(assignedPort, STALLED_DATABASE_HEALTH_BOUND_MS);
  } finally {
    postgresProxy.setStalled(false);
  }
  await waitForHealthStatus(assignedPort, 200, "ok", 30_000, "stalled database recovery");
  await assertApplicationRequestRecovers(assignedPort, STALLED_DATABASE_HEALTH_BOUND_MS);
  await postgresProxy.stallHandshake();
  try {
    await assertUnavailableConcurrentlyWithin(assignedPort, STALLED_DATABASE_HEALTH_BOUND_MS);
  } finally {
    postgresProxy.setStalled(false);
  }
  await waitForHealthStatus(assignedPort, 200, "ok", 30_000, "stalled PostgreSQL handshake recovery");
  const partiallyBusyConnections = APPLICATION_POOL_MAX - 1;
  const partialLoadResponse = await fetch(`http://127.0.0.1:${assignedPort}/api/health/test/pool-saturation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connections: partiallyBusyConnections }),
    signal: AbortSignal.timeout(10_000),
  });
  const partialLoadBody = await partialLoadResponse.json().catch(() => null);
  assert.equal(partialLoadResponse.status, 200, `Could not partially occupy the application PostgreSQL pool: ${JSON.stringify(partialLoadBody)}.`);
  assert.deepEqual(
    partialLoadBody,
    {
      status: "busy",
      connections: partiallyBusyConnections,
      availableConnections: 1,
    },
    "The partial-load test must leave one regular PostgreSQL pool connection available.",
  );
  try {
    await assertHealthAvailable(assignedPort, STALLED_DATABASE_HEALTH_BOUND_MS, "one available pool connection");
  } finally {
    const releaseResponse = await fetch(`http://127.0.0.1:${assignedPort}/api/health/test/pool-saturation`, {
      method: "DELETE",
      signal: AbortSignal.timeout(20_000),
    });
    const releaseBody = await releaseResponse.json().catch(() => null);
    assert.equal(releaseResponse.status, 200, `Could not release the partially busy PostgreSQL pool: ${JSON.stringify(releaseBody)}.`);
    assert.deepEqual(
      releaseBody,
      { status: "released", connections: partiallyBusyConnections },
      "The partial-load test must release every held connection.",
    );
  }
  await assertApplicationRequestRecovers(assignedPort, STALLED_DATABASE_HEALTH_BOUND_MS);
  await waitForHealthStatus(assignedPort, 200, "ok", 30_000, "partial pool load recovery");

  try {
    const poolSaturationResponse = await fetch(`http://127.0.0.1:${assignedPort}/api/health/test/pool-saturation`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
    });
    const poolSaturationBody = await poolSaturationResponse.json().catch(() => null);
    assert.equal(poolSaturationResponse.status, 200, `Could not occupy the application PostgreSQL pool: ${JSON.stringify(poolSaturationBody)}.`);
    assert.deepEqual(
      poolSaturationBody,
      { status: "saturated", connections: APPLICATION_POOL_MAX },
      "The pool saturation test must hold every regular PostgreSQL pool connection.",
    );
    await assertUnavailableConcurrentlyWithin(assignedPort, STALLED_DATABASE_HEALTH_BOUND_MS);
  } finally {
    const releaseResponse = await fetch(`http://127.0.0.1:${assignedPort}/api/health/test/pool-saturation`, {
      method: "DELETE",
      signal: AbortSignal.timeout(20_000),
    });
    const releaseBody = await releaseResponse.json().catch(() => null);
    assert.equal(releaseResponse.status, 200, `Could not release the application PostgreSQL pool: ${JSON.stringify(releaseBody)}.`);
    assert.deepEqual(
      releaseBody,
      { status: "released", connections: APPLICATION_POOL_MAX },
      "The pool saturation test must release every held connection.",
    );
  }
  await waitForHealthStatus(assignedPort, 200, "ok", 30_000, "application pool saturation recovery");
  await stopPostgres();
  await waitForHealthStatus(assignedPort, 503, "unavailable", 20_000, "database outage");
  await startPostgres(databasePort);
  await waitForHealthStatus(assignedPort, 200, "ok", 30_000, "database recovery");

  await stopApp();
  const neonProxyPort = await findAvailablePort(new Set([databasePort, proxyPort, assignedPort, 5000]));
  neonWebSocketProxy = await startNeonWebSocketProxy(databasePort, neonProxyPort);
  startApp({
    ...commonAppEnvironment,
    DATABASE_URL: `postgresql://postgres@127.0.0.1:${databasePort}/postgres?sslmode=disable`,
    DB_DRIVER: "neon",
    // Keep the independent LISTEN connection off the proxy used to stall health-check handshakes.
    CAB_EVENTS_DB_DRIVER: "pg",
    READINESS_NEON_PROXY_TEST: "1",
    READINESS_NEON_TEST_WS_PROXY: `127.0.0.1:${neonProxyPort}/v2`,
    READINESS_POOL_SATURATION_TEST: "1",
  });
  await waitForHealthStatus(assignedPort, 200, "ok", 90_000, "Neon driver startup", true);
  const healthQueryStarted = neonWebSocketProxy.waitForHealthQuery();
  const droppedConnectionHealthStartedAt = Date.now();
  const droppedConnectionHealthCheck = fetch(`http://127.0.0.1:${assignedPort}/api/health`, {
    signal: AbortSignal.timeout(STALLED_DATABASE_HEALTH_BOUND_MS),
  });
  let healthQueryStartTimeout;
  try {
    await Promise.race([
      healthQueryStarted,
      new Promise((_, reject) => {
        healthQueryStartTimeout = setTimeout(
          () => reject(startupFailure("Neon health query did not reach the established WebSocket.")),
          STALLED_DATABASE_HEALTH_BOUND_MS,
        );
      }),
    ]);
  } finally {
    if (healthQueryStartTimeout) clearTimeout(healthQueryStartTimeout);
  }
  await new Promise(resolve => setTimeout(resolve, 50));
  neonWebSocketProxy.dropActiveHealthQuery();
  const droppedConnectionResponse = await droppedConnectionHealthCheck;
  const droppedConnectionBody = await droppedConnectionResponse.json().catch(() => null);
  const droppedConnectionElapsedMs = Date.now() - droppedConnectionHealthStartedAt;
  assert.equal(
    droppedConnectionResponse.status,
    503,
    `Health check expected HTTP 503 after its established Neon WebSocket dropped, got ${droppedConnectionResponse.status} (${JSON.stringify(droppedConnectionBody)}).`,
  );
  assert.deepEqual(
    droppedConnectionBody,
    { status: "unavailable" },
    "Health check returned an unexpected response after its established Neon WebSocket dropped.",
  );
  assert.ok(
    droppedConnectionElapsedMs <= STALLED_DATABASE_HEALTH_BOUND_MS,
    `Health check took ${droppedConnectionElapsedMs}ms after its established Neon WebSocket dropped, exceeding the ${STALLED_DATABASE_HEALTH_BOUND_MS}ms bound.`,
  );
  console.log(`Health returned unavailable after its established Neon WebSocket dropped (${droppedConnectionElapsedMs}ms).`);
  await waitForHealthStatus(assignedPort, 200, "ok", 30_000, "Neon WebSocket mid-query recovery");
  await assertRepeatedNeonSetupStallsRecover(assignedPort, STALLED_DATABASE_HEALTH_BOUND_MS);
  console.log(`Production health smoke test passed: ${CONCURRENT_HEALTH_CHECK_COUNT} concurrent health requests returned unavailable within ${STALLED_DATABASE_HEALTH_BOUND_MS / 1_000}s during PostgreSQL connection stalls and Neon WebSocket setup stalls, an established Neon WebSocket drop during SELECT 1 returned unavailable and recovered within bounds, repeated stalled-query bursts kept readiness pool work bounded, ${REPEATED_NEON_SETUP_STALL_CYCLE_COUNT} repeated Neon setup-stall cycles recovered without restarting the application, a database-backed application request recovered promptly after PostgreSQL was restored, health recovered after each condition was removed, and health also recovered after a full database outage on assigned PORT=${assignedPort}.`);
} finally {
  await stopApp();
  try {
    if (neonWebSocketProxy) await neonWebSocketProxy.close();
  } finally {
    try {
      if (postgresProxy) await postgresProxy.close();
    } finally {
      try {
        await stopPostgres();
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    }
  }
}
