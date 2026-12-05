import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCLI } from "vitest/node";
import { resolveVitestMaxWorkers } from "./vitest-workers.mjs";
import {
  applySkipAuditToResult,
  expectedFullVitestSkips,
  skippedTestsFromVitestReport,
} from "./full-vitest-skip-audit.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Parse before creating PostgreSQL resources. Vitest knows which option tokens
// consume a value, so "--maxWorkers 2" must not select a test named "2".
const cliArguments = process.argv.slice(2);
const { filter: selectedTests, options: cliOptions } = parseCLI(["vitest", "run", ...cliArguments]);
const maxWorkers = resolveVitestMaxWorkers(process.env.TEST_MAX_WORKERS);
const tempRoot = mkdtempSync(path.join(os.tmpdir(), "full-vitest-postgres-"));
const dataDirectory = path.join(tempRoot, "postgres-data");
const postgresLog = path.join(tempRoot, "postgres.log");
const schemaName = `test_full_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
let postgresStarted = false;
let cleanupStarted = false;
let reportSequence = 0;
let activeChild = null;
let interruptSignal = null;

function interruptionError(signal) {
  const error = new Error(`The test runner was interrupted by ${signal}.`);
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
    throw new Error(`${command} failed: ${result.stderr || `exit code ${result.status}`}`);
  }
  return result;
}

async function findAvailablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not reserve a local PostgreSQL port.");
  }
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  return address.port;
}

function testEnvironment(extra = {}) {
  const env = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "CI"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return { ...env, NODE_ENV: "test", ...extra };
}

async function assertExpectedPostgresMajor() {
  const expectedMajor = process.env.EXPECTED_POSTGRES_MAJOR;
  if (!expectedMajor) return;
  if (!/^\d+$/.test(expectedMajor)) {
    throw new Error("EXPECTED_POSTGRES_MAJOR must be a PostgreSQL major version number.");
  }

  const result = await run("postgres", ["--version"], { env: testEnvironment() });
  const actualMajor = result.stdout.match(/\(PostgreSQL\)\s+(\d+)/)?.[1];
  if (actualMajor !== expectedMajor) {
    throw new Error(
      `Expected PostgreSQL ${expectedMajor}, but the selected postgres binary reports ${actualMajor ?? "an unknown version"}.`,
    );
  }
  console.log(`Verified PostgreSQL ${actualMajor} for the isolated full Vitest suite.`);
}

async function cleanupTemporaryPostgres() {
  if (cleanupStarted) return;
  cleanupStarted = true;
  try {
    if (postgresStarted) {
      await run("pg_ctl", ["-D", dataDirectory, "-m", "fast", "-w", "stop"], {
        env: testEnvironment(),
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
  ], { stdio: "inherit", env: testEnvironment() });

  // Treat startup as possibly successful even when an interruption stops
  // pg_ctl after PostgreSQL has begun starting in the background.
  postgresStarted = true;
  await run("pg_ctl", [
    "-D", dataDirectory,
    "-l", postgresLog,
    "-o", `-h 127.0.0.1 -k ${tempRoot} -p ${port} -c listen_addresses=127.0.0.1`,
    "-w",
    "start",
  ], { stdio: "inherit", env: testEnvironment() });
  const adminUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
  await run("psql", [
    "--host", "127.0.0.1",
    "--port", String(port),
    "--username", "postgres",
    "--dbname", "postgres",
    "--set", "ON_ERROR_STOP=1",
    "--file", path.join(projectRoot, "scripts/fixtures/cab-schema-sync-legacy.sql"),
  ], { stdio: "inherit", env: testEnvironment() });

  const schemaSetup = await run(process.execPath, [
    "--import", "tsx",
    path.join(projectRoot, "scripts/initialize-vitest-schema.ts"),
  ], {
    stdio: "inherit",
    env: testEnvironment({
      DATABASE_URL: adminUrl,
      VITEST_SCHEMA_NAME: schemaName,
    }),
  });
  if (schemaSetup.status !== 0) throw new Error("Failed to initialize the isolated Vitest schema.");

  const applicationUrl = new URL(adminUrl);
  applicationUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  const isolatedDatabaseUrl = applicationUrl.toString();

  console.log("Running Vitest against a disposable local PostgreSQL cluster; app database secrets are not passed to tests.");
  const vitestCli = path.join(projectRoot, "node_modules/vitest/vitest.mjs");
  const vitestEnvironment = testEnvironment({
    TEST_MAX_WORKERS: String(maxWorkers),
    DATABASE_URL: isolatedDatabaseUrl,
    VITEST_TEST_DATABASE_URL: isolatedDatabaseUrl,
    CAB_SCHEMA_SYNC_TEST_DATABASE_URL: adminUrl,
    CAB_SCHEMA_SYNC_TEST_REQUIRED: "1",
    RUN_DATABASE_INTEGRATION_TESTS: "1",
    VITEST_NATIVE_PG: "1",
    // Never write upload fixtures into the source tree or require root access
    // to the real on-prem /var/lib directory. Cleanup owns this entire root.
    UPLOAD_DIR: path.join(tempRoot, "uploads"),
    SESSION_SECRET: "isolated-full-vitest-session-secret",
    ...(process.env.RUN_COMPREHENSIVE_SEED_TESTS === "1"
      ? { RUN_COMPREHENSIVE_SEED_TESTS: "1" }
      : {}),
  });
  const runVitest = async (args, suiteName, extraEnvironment = {}) => {
    console.log(`Running ${suiteName} with maxWorkers=${cliOptions.maxWorkers ?? maxWorkers}${cliOptions.maxWorkers === undefined ? " (configured default)" : " (CLI override)"}.`);
    const reportPath = path.join(tempRoot, `vitest-report-${reportSequence++}.json`);
    const result = await runChild(
      process.execPath,
      [
        vitestCli,
        "run",
        "--config",
        "vitest.config.ts",
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${reportPath}`,
        ...args,
      ],
      {
        cwd: projectRoot,
        stdio: "inherit",
        env: { ...vitestEnvironment, ...extraEnvironment },
      },
    );
    if (interruptSignal) throw interruptionError(interruptSignal);
    if (result.signal) throw interruptionError(result.signal);

    const report = JSON.parse(await readFile(reportPath, "utf8"));
    const skipped = skippedTestsFromVitestReport(report.testResults).map(test => ({
      ...test,
      file: path.relative(projectRoot, test.file).replaceAll(path.sep, "/"),
    }));

    // These skips are intentional: comprehensive seeding is opt-in, and the
    // CAB lock probe is exercised by the separately required CAB schema check.
    // Database integration tests are enabled above, so skips gated only on
    // RUN_DATABASE_INTEGRATION_TESTS are not expected here.
    const expectedSkips = expectedFullVitestSkips({
      comprehensiveSeedTestsEnabled: process.env.RUN_COMPREHENSIVE_SEED_TESTS === "1",
    });
    const { audit, status } = applySkipAuditToResult(result, skipped, expectedSkips);
    if (skipped.length > 0) {
      console.log(`Skipped tests in ${suiteName}:`);
      for (const test of audit.classified) {
        console.log(
          `  ${test.expected ? "Expected" : "UNEXPECTED"}: ${test.name} (${test.file}; ${test.status})`,
        );
      }
    } else {
      console.log(`No skipped tests in ${suiteName}.`);
    }
    if (!audit.passed) {
      console.error(`${audit.unexpected.length} unexpected skipped test(s) found in ${suiteName}.`);
    }
    return { ...result, status };
  };
  const runSuite = (tests, name, extraEnvironment = {}) =>
    runVitest([...tests, ...cliArguments], name, extraEnvironment);
  const fullSuiteArgs = selectedTests.length
    ? selectedTests
    : [
        "--exclude", "server/change-overview-plan.test.ts",
        // This test changes the shared ITSM license flag. Run it after the
        // parallel HTTP suites, which require ITSM to stay enabled.
        "--exclude", "server/incident-sla-escalation.test.ts",
      ];
  const selectedBenchmarkEnvironment = selectedTests.includes("server/cab-assignment-plan.test.ts")
    ? Object.fromEntries(
        [
          "RUN_CAB_ASSIGNMENT_BENCHMARK",
          "RUN_CAB_ASSIGNMENT_WRITE_BENCHMARK",
          "RUN_CAB_ASSIGNMENT_CONCURRENT_BENCHMARK",
        ]
          .filter(name => process.env[name] === "1")
          .map(name => [name, "1"]),
      )
    : {};
  const fullSuite = await runVitest(
    selectedTests.length ? cliArguments : [...fullSuiteArgs, ...cliArguments],
    selectedTests.length ? "selected Vitest tests" : "full Vitest suite",
    selectedBenchmarkEnvironment,
  );
  if (fullSuite.error) throw fullSuite.error;
  if (fullSuite.status !== 0) {
    process.exitCode = fullSuite.status ?? 1;
  } else if (selectedTests.length === 0) {
    console.log("Running the ITSM license-toggle escalation test without concurrent portal requests.");
    const isolatedEscalationSuite = await runSuite(
      ["server/incident-sla-escalation.test.ts"],
      "isolated incident SLA escalation suite",
    );
    if (isolatedEscalationSuite.error) throw isolatedEscalationSuite.error;
    if (isolatedEscalationSuite.status !== 0) {
      process.exitCode = isolatedEscalationSuite.status ?? 1;
      throw new Error("Isolated incident SLA escalation verification failed.");
    }
    console.log("Running the CAB overview planner benchmark separately to avoid overlapping PostgreSQL snapshots.");
    const isolatedPlannerSuite = await runSuite(
      ["server/change-overview-plan.test.ts"],
      "isolated CAB overview planner suite",
    );
    if (isolatedPlannerSuite.error) throw isolatedPlannerSuite.error;
    if (isolatedPlannerSuite.status !== 0) process.exitCode = isolatedPlannerSuite.status ?? 1;
    else {
      console.log("Running the CAB assignment lookup benchmark, including repeated assignment pairs, separately from other database tests.");
      const isolatedAssignmentBenchmark = await runSuite(
        ["server/cab-assignment-plan.test.ts"],
        "isolated CAB assignment lookup benchmark across spread and repeated-pair histories",
        { RUN_CAB_ASSIGNMENT_BENCHMARK: "1" },
      );
      if (isolatedAssignmentBenchmark.error) throw isolatedAssignmentBenchmark.error;
      if (isolatedAssignmentBenchmark.status !== 0) {
        process.exitCode = isolatedAssignmentBenchmark.status ?? 1;
      } else {
        console.log("Running the CAB assignment write benchmark across history sizes and layouts separately from other database tests.");
        const isolatedAssignmentWriteBenchmark = await runSuite(
          ["server/cab-assignment-plan.test.ts"],
          "isolated CAB assignment write benchmark across history sizes and layouts",
          { RUN_CAB_ASSIGNMENT_WRITE_BENCHMARK: "1" },
        );
        if (isolatedAssignmentWriteBenchmark.error) throw isolatedAssignmentWriteBenchmark.error;
        if (isolatedAssignmentWriteBenchmark.status !== 0) {
          process.exitCode = isolatedAssignmentWriteBenchmark.status ?? 1;
        } else {
          console.log("Running the CAB concurrent assignment benchmark in isolation from other database tests.");
          const isolatedConcurrentAssignmentBenchmark = await runSuite(
            ["server/cab-assignment-plan.test.ts"],
            "isolated CAB concurrent assignment benchmark",
            { RUN_CAB_ASSIGNMENT_CONCURRENT_BENCHMARK: "1" },
          );
          if (isolatedConcurrentAssignmentBenchmark.error) {
            throw isolatedConcurrentAssignmentBenchmark.error;
          }
          if (isolatedConcurrentAssignmentBenchmark.status !== 0) {
            process.exitCode = isolatedConcurrentAssignmentBenchmark.status ?? 1;
          }
        }
      }
    }
  }
} catch (error) {
  if (error?.exitCode) process.exitCode = error.exitCode;
  else throw error;
} finally {
  await cleanupTemporaryPostgres();
}
