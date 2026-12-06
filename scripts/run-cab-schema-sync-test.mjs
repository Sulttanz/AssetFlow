import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = mkdtempSync(path.join(os.tmpdir(), "cab-schema-sync-test-"));
const dataDirectory = path.join(tempRoot, "postgres-data");
const postgresLog = path.join(tempRoot, "postgres.log");
const reportPath = path.join(tempRoot, "vitest-report.json");
let postgresStarted = false;
let cleanupStarted = false;
let activeChild = null;
let interruptSignal = null;
const testEnvironment = {};
for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "CI"]) {
  if (process.env[key]) testEnvironment[key] = process.env[key];
}

function interruptionError(signal) {
  const error = new Error(`The CAB schema sync test runner was interrupted by ${signal}.`);
  error.exitCode = 128 + (signal === "SIGINT" ? 2 : 15);
  return error;
}

function stopActiveChild(signal) {
  const child = activeChild;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  try {
    child.kill(signal);
  } catch (error) {
    console.error(`Could not send ${signal} to the active test child:`, error);
  }

  const forceStop = setTimeout(() => {
    if (activeChild === child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }, 1_000);
  forceStop.unref();
  child.once("close", () => clearTimeout(forceStop));
}

function runChild(command, args, options = {}) {
  const { encoding = "utf8", ...spawnOptions } = options;
  const child = spawn(command, args, {
    cwd: projectRoot,
    stdio: "inherit",
    ...spawnOptions,
  });
  activeChild = child;
  let stdout = "";
  let stderr = "";
  if (child.stdout) {
    if (encoding) child.stdout.setEncoding(encoding);
    child.stdout.on("data", chunk => { stdout += chunk; });
  }
  if (child.stderr) {
    if (encoding) child.stderr.setEncoding(encoding);
    child.stderr.on("data", chunk => { stderr += chunk; });
  }

  return new Promise((resolve, reject) => {
    child.once("error", error => {
      if (activeChild === child) activeChild = null;
      reject(error);
    });
    child.once("close", (status, signal) => {
      if (activeChild === child) activeChild = null;
      resolve({ status, signal, stdout, stderr });
    });
  });
}

async function run(command, args, options = {}) {
  const { allowDuringInterrupt = false, ...childOptions } = options;
  if (interruptSignal && !allowDuringInterrupt) throw interruptionError(interruptSignal);

  const result = await runChild(command, args, childOptions);
  if (interruptSignal && !allowDuringInterrupt) throw interruptionError(interruptSignal);
  if (result.signal) throw interruptionError(result.signal);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
  }
  return result;
}

async function assertExpectedPostgresMajor() {
  const expectedMajor = process.env.EXPECTED_POSTGRES_MAJOR;
  if (!expectedMajor) return;
  assert.match(expectedMajor, /^\d+$/, "EXPECTED_POSTGRES_MAJOR must be a PostgreSQL major version number.");

  const result = await run("postgres", ["--version"], {
    cwd: projectRoot,
    encoding: "utf8",
    env: testEnvironment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const actualMajor = result.stdout.match(/\(PostgreSQL\)\s+(\d+)/)?.[1];
  assert.equal(
    actualMajor,
    expectedMajor,
    `Expected PostgreSQL ${expectedMajor}, but the selected postgres binary reports ${actualMajor ?? "an unknown version"}.`,
  );
  console.log(`Verified PostgreSQL ${actualMajor} for the isolated CAB schema sync suite.`);
}

async function cleanupTemporaryPostgres() {
  if (cleanupStarted) return;
  cleanupStarted = true;
  try {
    if (postgresStarted) {
      await run("pg_ctl", ["-D", dataDirectory, "-m", "fast", "-w", "stop"], {
        allowDuringInterrupt: true,
      });
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (interruptSignal || cleanupStarted) return;
    interruptSignal = signal;
    process.exitCode = interruptionError(signal).exitCode;
    stopActiveChild(signal);
  });
}

async function findAvailablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string", "Could not reserve a local PostgreSQL port.");
  const { port } = address;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function assertNoSkippedTests(report) {
  const expectedIntegrationTests = [
    "restores a deleted recorded CAB lookup index without changing its migration record",
    "recovers a recorded CAB lookup index after an interrupted restoration",
    "preserves a recorded migration and conflicting index when its name is reused",
    "allows an unrelated schema to contain a table named like the target index",
    "explains that concurrent indexes cannot target partitioned parent tables",
    "resolves quoted schema and table names exactly for concurrent index migrations",
    "refuses same-name relations that conflict with a concurrent index migration",
    "preserves a CAB decision when only the deleted approver's original identity remains",
    "retries the unchanged CAB migration after restoring missing approver identity",
    "rolls back partial schema changes and the ledger row, then applies the repaired migration once",
    "serializes concurrent runners and records each migration once",
    "preserves CAB history and schema across repeated syncs in a temporary legacy schema",
    "keeps CAB writes available and retries an interrupted concurrent history index build",
    "uses the index and preserves duplicate historical assignment rows",
    "preflights a clean stage table and preserves duplicate historical stages",
    "preflights clean stage history and preserves every conflicting stage",
  ];
  const assertions = report.testResults.flatMap((file) => file.assertionResults ?? []);
  const skipped = assertions.filter((test) => test.status !== "passed");
  assert.deepEqual(
    skipped.map((test) => `${test.status}: ${test.fullName}`),
    [],
    "CAB schema sync validation cannot pass when any test is skipped.",
  );
  for (const name of expectedIntegrationTests) {
    assert.ok(
      assertions.some((test) => test.fullName.endsWith(name) && test.status === "passed"),
      `Required PostgreSQL regression did not pass: ${name}`,
    );
  }
}

try {
  await assertExpectedPostgresMajor();
  const port = await findAvailablePort();
  await run("initdb", [
    "-D", dataDirectory,
    "--no-locale",
    "--encoding=UTF8",
    "--auth-local=trust",
    "--auth-host=trust",
    "--username=postgres",
    "--no-instructions",
  ]);
  // Treat startup as possibly successful even when an interruption stops
  // pg_ctl after PostgreSQL has begun starting in the background.
  postgresStarted = true;
  await run("pg_ctl", [
    "-D", dataDirectory,
    "-l", postgresLog,
    "-o", `-h 127.0.0.1 -k ${tempRoot} -p ${port} -c listen_addresses=127.0.0.1`,
    "-w",
    "start",
  ]);
  await run("psql", [
    "--host", "127.0.0.1",
    "--port", String(port),
    "--username", "postgres",
    "--dbname", "postgres",
    "--set", "ON_ERROR_STOP=1",
    "--file", path.join(projectRoot, "scripts/fixtures/cab-schema-sync-legacy.sql"),
  ]);

  console.log("Running CAB schema sync PostgreSQL regression tests.");
  const result = await runChild(
    process.execPath,
    [
      path.join(projectRoot, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      "vitest.config.ts",
      "server/dev-cab-schema-sync.test.ts",
      "server/startup-migrations.test.ts",
      "server/cab-assignment-plan.test.ts",
      "--reporter=json",
      `--outputFile=${reportPath}`,
    ],
    {
      cwd: projectRoot,
      stdio: "inherit",
      env: {
        ...testEnvironment,
        NODE_ENV: "test",
        CAB_SCHEMA_SYNC_TEST_REQUIRED: "1",
        CAB_SCHEMA_SYNC_TEST_WITH_LOCK_PROBE: "1",
        RUN_DATABASE_INTEGRATION_TESTS: "1",
        VITEST_NATIVE_PG: "1",
        DATABASE_URL: `postgresql://postgres@127.0.0.1:${port}/postgres`,
        VITEST_TEST_DATABASE_URL: `postgresql://postgres@127.0.0.1:${port}/postgres`,
        CAB_SCHEMA_SYNC_TEST_DATABASE_URL:
          `postgresql://postgres@127.0.0.1:${port}/postgres`,
      },
    },
  );
  if (interruptSignal) throw interruptionError(interruptSignal);
  if (result.signal) throw interruptionError(result.signal);
  const report = JSON.parse(await readFile(reportPath, "utf8"));
  if (result.status !== 0) {
    for (const file of report.testResults.filter((testFile) => testFile.status !== "passed")) {
      console.error(
        `${file.name} (status: ${file.status})\n${file.message || "The test file failed without an assertion result."}`,
      );
    }
    for (const test of report.testResults.flatMap((file) => file.assertionResults ?? [])) {
      if (test.status === "failed") {
        console.error(`${test.fullName}\n${test.failureMessages?.join("\n") ?? ""}`);
      }
    }
    throw new Error(`CAB schema sync integration tests failed with exit code ${result.status}`);
  }

  assertNoSkippedTests(report);
  console.log("CAB schema sync PostgreSQL regression passed with no skipped tests.");
} catch (error) {
  if (error?.exitCode) process.exitCode = error.exitCode;
  else throw error;
} finally {
  await cleanupTemporaryPostgres();
}
