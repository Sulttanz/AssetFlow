import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
const replitConfig = await readFile(path.join(projectRoot, ".replit"), "utf8");
const productionAuditScript = await readFile(
  path.join(projectRoot, "scripts/audit-production-dependencies.mjs"),
  "utf8",
);
const scheduledAudit = await readFile(
  path.join(projectRoot, ".github/workflows/dependency-security-audit.yml"),
  "utf8",
);
const npmExecutable = execFileSync("which", ["npm"], { encoding: "utf8" }).trim();

assert.equal(
  packageJson.scripts["audit:security:all"],
  "npm audit --audit-level=moderate",
  "package.json must define a full locked-dependency audit that fails on moderate advisories",
);
assert.match(scheduledAudit, /^\s{2}schedule:\s*$/m, "dependency audit workflow must run on a schedule");
assert.match(
  scheduledAudit,
  /^\s{2}workflow_dispatch:\s*$/m,
  "dependency audit workflow must be manually runnable",
);
const pullRequestTrigger = scheduledAudit.match(
  /^\s{2}pull_request:\s*\n((?:\s{4,}.*(?:\n|$))+)/m,
)?.[1];
assert.ok(pullRequestTrigger, "dependency audit workflow must run for pull requests");
assert.match(pullRequestTrigger, /^\s{4}paths:\s*$/m, "pull request audit must be limited to dependency changes");
assert.match(pullRequestTrigger, /^\s{6}-\s*"?package\.json"?\s*$/m, "pull request audit must cover package.json changes");
assert.match(pullRequestTrigger, /^\s{6}-\s*"?package-lock\.json"?\s*$/m, "pull request audit must cover package-lock.json changes");
assert.match(
  scheduledAudit,
  /^\s+run: npm run --silent audit:security:all -- --json > dependency-audit\.json\s*$/m,
  "dependency audit workflow must capture JSON from the full locked-dependency audit",
);
assert.match(scheduledAudit, /^\s{8}continue-on-error: true\s*$/m, "audit output must still be processed when advisories fail the audit");
assert.match(scheduledAudit, /^\s{2}security-events:\s*write\s*$/m, "SARIF upload must have permission to publish security alerts");
assert.match(scheduledAudit, /^\s{8}uses: github\/codeql-action\/upload-sarif@v4\s*$/m, "dependency advisories must upload through GitHub's SARIF action");
assert.match(scheduledAudit, /^\s{8}if: always\(\) && hashFiles\('dependency-audit\.sarif'\) != ''\s*$/m, "upload must run after audit failure when a report exists");
assert.match(scheduledAudit, /^\s{10}AUDIT_OUTCOME: \$\{\{ steps\.audit\.outcome \}\}\s*$/m, "workflow must retain the audit outcome after SARIF upload");
assert.match(scheduledAudit, /echo "::error::Dependency audit failed\./, "workflow must fail with an actionable audit status after uploading advisories");

function getDeploymentCommands(configText) {
  let currentTable = [];
  let deploymentTableCount = 0;
  let deploymentTarget;
  let deploymentTargetCount = 0;
  let deploymentBuildCommand;
  let deploymentBuildCount = 0;
  let deploymentRunCommand;
  let deploymentRunCount = 0;
  const rootAssignments = new Set();
  const rootTables = new Set();

  function fail(message, lineNumber) {
    assert.fail(`${message} (line ${lineNumber})`);
  }

  function removeComment(line) {
    let inString = false;
    let escaped = false;
    for (let index = 0; index < line.length; index += 1) {
      const character = line[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
      } else if (character === '"') {
        inString = true;
      } else if (character === "#") {
        return line.slice(0, index);
      }
    }
    return line;
  }

  function parseValue(value, lineNumber) {
    const trimmed = value.trim();
    if (trimmed.startsWith('"') || trimmed.startsWith("[")) {
      try {
        return JSON.parse(trimmed);
      } catch {
        fail("unsupported or malformed TOML value in .replit", lineNumber);
      }
    }
    if (/^(?:true|false)$/.test(trimmed)) return trimmed === "true";
    if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      return Number(trimmed);
    }
    fail("unsupported TOML value in .replit", lineNumber);
  }

  for (const [index, rawLine] of configText.split(/\r?\n/).entries()) {
    const lineNumber = index + 1;
    const line = removeComment(rawLine).trim();
    if (!line) continue;

    const arrayTableMatch = line.match(/^\[\[\s*([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\s*\]\]$/);
    if (arrayTableMatch) {
      const tablePath = arrayTableMatch[1].split(".");
      if (tablePath[0] === "deployment") {
        fail("unsupported deployment array-table structure in .replit", lineNumber);
      }
      if (rootAssignments.has(tablePath[0])) {
        fail(`TOML key ${tablePath[0]} cannot also be a table in .replit`, lineNumber);
      }
      rootTables.add(tablePath[0]);
      currentTable = tablePath;
      continue;
    }

    const tableMatch = line.match(/^\[\s*([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\s*\]$/);
    if (tableMatch) {
      const tablePath = tableMatch[1].split(".");
      if (tablePath[0] === "deployment" && tablePath.length !== 1) {
        fail("unsupported nested deployment table structure in .replit", lineNumber);
      }
      if (rootAssignments.has(tablePath[0])) {
        fail(`TOML key ${tablePath[0]} cannot also be a table in .replit`, lineNumber);
      }
      rootTables.add(tablePath[0]);
      const tableName = tablePath.join(".");
      if (tableName === "deployment") deploymentTableCount += 1;
      currentTable = tablePath;
      continue;
    }

    if (line.startsWith("[") || line.startsWith("'")) {
      fail("unsupported TOML table or key syntax in .replit", lineNumber);
    }

    const assignment = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!assignment) fail("unsupported TOML assignment syntax in .replit", lineNumber);
    const [, key, rawValue] = assignment;
    if (currentTable.length === 0) {
      if (rootTables.has(key)) {
        fail(`TOML table ${key} cannot also be a key in .replit`, lineNumber);
      }
      if (rootAssignments.has(key)) {
        if (key === "deploymentTarget") {
          fail("duplicate deployment target setting in .replit", lineNumber);
        }
        fail(`duplicate TOML key ${key} in .replit`, lineNumber);
      }
      rootAssignments.add(key);
    }
    const value = parseValue(rawValue, lineNumber);
    if (key === "deploymentTarget") {
      if (currentTable.join(".") !== "deployment") {
        fail("deploymentTarget must be inside the [deployment] table in .replit", lineNumber);
      }
      deploymentTargetCount += 1;
      if (deploymentTargetCount > 1) {
        fail("duplicate deployment target setting in .replit", lineNumber);
      }
      if (value !== "autoscale") {
        fail('unsupported deploymentTarget in .replit; expected "autoscale"', lineNumber);
      }
      deploymentTarget = value;
    }
    if (currentTable.join(".") === "deployment" && key === "build") {
      deploymentBuildCount += 1;
      if (deploymentBuildCount > 1) {
        fail("duplicate deployment build setting in .replit", lineNumber);
      }
      deploymentBuildCommand = value;
    }
    if (currentTable.join(".") === "deployment" && key === "run") {
      deploymentRunCount += 1;
      if (deploymentRunCount > 1) {
        fail("duplicate deployment run setting in .replit", lineNumber);
      }
      deploymentRunCommand = value;
    }
  }

  assert.equal(deploymentTableCount, 1, ".replit must define exactly one [deployment] section");
  assert.equal(deploymentTargetCount, 1, '.replit [deployment] must define exactly one deploymentTarget = "autoscale"');
  assert.equal(deploymentBuildCount, 1, ".replit [deployment] section must define exactly one build command");
  assert.equal(deploymentRunCount, 1, ".replit [deployment] section must define exactly one run command");
  assert.ok(
    Array.isArray(deploymentBuildCommand) && deploymentBuildCommand.every(item => typeof item === "string"),
    ".replit deployment build command must be a string array",
  );
  assert.ok(
    Array.isArray(deploymentRunCommand) && deploymentRunCommand.every(item => typeof item === "string"),
    ".replit deployment run command must be a string array",
  );
  return { target: deploymentTarget, build: deploymentBuildCommand, run: deploymentRunCommand };
}

const expectedDeploymentCommands = {
  target: "autoscale",
  build: ["npm", "run", "build"],
  run: ["npm", "run", "start"],
};

function verifyDeploymentConfiguration(configText) {
  assert.deepEqual(
    getDeploymentCommands(configText),
    expectedDeploymentCommands,
    ".replit deployment must build through the audited command and start the prepared app without rebuilding",
  );
}

verifyDeploymentConfiguration(replitConfig);
for (const [description, configText] of [
  ["duplicate deployment sections", `${replitConfig}\n[deployment]\nbuild = ["npm", "run", "build"]\n`],
  ["duplicate deployment build keys", replitConfig.replace(
    'build = ["npm", "run", "build"]',
    'build = ["npm", "run", "build"]\nbuild = ["npm", "run", "other"]',
  )],
  ["duplicate deployment run keys", replitConfig.replace(
    'run = ["npm", "run", "start"]',
    'run = ["npm", "run", "start"]\nrun = ["npm", "run", "other"]',
  )],
  ["duplicate deployment target keys", replitConfig.replace(
    'deploymentTarget = "autoscale"',
    'deploymentTarget = "autoscale"\ndeploymentTarget = "autoscale"',
  )],
  ["missing deployment target", replitConfig.replace('deploymentTarget = "autoscale"\n', "")],
  ["unquoted deployment target", replitConfig.replace(
    'deploymentTarget = "autoscale"',
    "deploymentTarget = autoscale",
  )],
  ["non-string deployment target", replitConfig.replace(
    'deploymentTarget = "autoscale"',
    'deploymentTarget = ["autoscale"]',
  )],
  ["unsupported deployment target value", replitConfig.replace(
    'deploymentTarget = "autoscale"',
    'deploymentTarget = "not-supported"',
  )],
  ["deployment target in an unrelated table", replitConfig.replace(
    "[nix]",
    '[nix]\ndeploymentTarget = "autoscale"',
  )],
  ["deployment target outside the deployment table", `deploymentTarget = "autoscale"\n${replitConfig.replace(
    'deploymentTarget = "autoscale"\n',
    "",
  )}`],
  ["deployment array table", replitConfig.replace("[deployment]", "[[deployment]]")],
  ["deployment key and section collision", `deployment = true\n${replitConfig}`],
  ["nested deployment table", `${replitConfig}\n[deployment.build]\ncommand = ["npm", "run", "build"]\n`],
  ["dotted deployment build key", replitConfig.replace(
    'build = ["npm", "run", "build"]',
    'build = ["npm", "run", "build"]\ndeployment.build = ["npm", "run", "other"]',
  )],
  ["inline deployment table", replitConfig.replace(
    '[deployment]\ndeploymentTarget = "autoscale"\nbuild = ["npm", "run", "build"]\nrun = ["npm", "run", "start"]',
    'deployment = { build = ["npm", "run", "other"] }',
  )],
  ["malformed build array", replitConfig.replace(
    'build = ["npm", "run", "build"]',
    'build = ["npm", "run",]',
  )],
  ["malformed run array", replitConfig.replace(
    'run = ["npm", "run", "start"]',
    'run = ["npm", "run",]',
  )],
  ["scalar deployment run command", replitConfig.replace(
    'run = ["npm", "run", "start"]',
    'run = "npm run start"',
  )],
  ["unexpected deployment run command", replitConfig.replace(
    'run = ["npm", "run", "start"]',
    'run = ["npm", "run", "dev"]',
  )],
  ["deployment startup build step", replitConfig.replace(
    'run = ["npm", "run", "start"]',
    'run = ["npm", "run", "build", "&&", "npm", "run", "start"]',
  )],
]) {
  assert.throws(
    () => verifyDeploymentConfiguration(configText),
    undefined,
    `.replit checker must reject ${description}`,
  );
}
assert.deepEqual(
  getDeploymentCommands(`${replitConfig}\n# [deployment]\n# build = ["npm", "run", "other"]\n`),
  expectedDeploymentCommands,
  "comments must not be treated as additional deployment settings",
);

assert.equal(
  packageJson.scripts.start,
  "NODE_ENV=production node dist/index.js",
  "package.json start script must launch the already-built production application directly",
);
assert.equal(
  packageJson.scripts.prestart,
  undefined,
  "package.json must not define a prestart lifecycle hook that could build outside the deployment gate",
);
assert.equal(
  packageJson.scripts.poststart,
  undefined,
  "package.json must not define a poststart lifecycle hook that could build outside the deployment gate",
);

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "build-audit-gate-"));
const fixtureDir = path.join(tempRoot, "fixture");
const shimDir = path.join(tempRoot, "bin");
const npmShim = path.join(shimDir, "npm");
const auditLog = path.join(tempRoot, "audit-calls.jsonl");
const auditReportFile = path.join(tempRoot, "audit-report.json");
const buildMarker = path.join(fixtureDir, "build-ran");
const productionBundleCheckMarker = path.join(fixtureDir, "production-bundle-check-ran");

try {
  assert.ok(packageJson.scripts["audit:security"], "package.json must define the security audit");
  assert.equal(
    packageJson.scripts["audit:security"],
    "node scripts/audit-production-dependencies.mjs",
    "production build must use the explicit, deterministic advisory allowlist",
  );
  assert.match(
    packageJson.scripts.build,
    /^npm run audit:security && /,
    "package.json build script must invoke the security audit directly instead of relying on lifecycle hooks",
  );
  await Promise.all([
    mkdir(fixtureDir, { recursive: true }),
    mkdir(shimDir, { recursive: true }),
    mkdir(path.join(fixtureDir, "scripts"), { recursive: true }),
  ]);

  await writeFile(path.join(fixtureDir, "package.json"), JSON.stringify({
    name: "build-audit-gate-fixture",
    private: true,
    type: "module",
    scripts: {
      "audit:security": packageJson.scripts["audit:security"],
      build: packageJson.scripts.build,
    },
  }, null, 2));
  await writeFile(path.join(fixtureDir, ".npmrc"), "ignore-scripts=true\n");
  await writeFile(path.join(fixtureDir, "scripts/audit-production-dependencies.mjs"), productionAuditScript);
  const buildMarkerShim = `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(process.env.BUILD_AUDIT_GATE_BUILD_MARKER, "build script ran");
`;
  await writeFile(path.join(fixtureDir, "scripts/check-production-bundle.mjs"), `import { existsSync, writeFileSync } from "node:fs";
if (!existsSync(process.env.BUILD_AUDIT_GATE_BUILD_MARKER)) {
  throw new Error("production bundle check ran before build tools");
}
writeFileSync(process.env.BUILD_AUDIT_GATE_BUNDLE_CHECK_MARKER, "bundle check ran");
`);
  for (const buildTool of ["vite", "esbuild", "tsx"]) {
    const shimPath = path.join(shimDir, buildTool);
    await writeFile(shimPath, buildMarkerShim);
    await chmod(shimPath, 0o755);
  }
  await writeFile(npmShim, `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const { readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);

if (args[0] === "audit") {
  appendFileSync(process.env.BUILD_AUDIT_GATE_LOG, JSON.stringify(args) + "\\n");
  process.stdout.write(readFileSync(process.env.BUILD_AUDIT_GATE_AUDIT_REPORT, "utf8"));
  process.exit(Number(process.env.BUILD_AUDIT_GATE_STATUS));
}

const result = spawnSync(process.env.BUILD_AUDIT_GATE_REAL_NPM, args, {
  stdio: "inherit",
  env: process.env,
});
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
`);
  await chmod(npmShim, 0o755);

  async function runScenario(auditStatus, auditReport, ignoreScriptsMode) {
    await rm(buildMarker, { force: true });
    await rm(productionBundleCheckMarker, { force: true });
    await writeFile(auditLog, "");
    await writeFile(auditReportFile, JSON.stringify(auditReport));
    await writeFile(
      path.join(fixtureDir, ".npmrc"),
      `ignore-scripts=${ignoreScriptsMode === "project" ? "true" : "false"}\n`,
    );

    const env = { ...process.env };
    delete env.npm_config_ignore_scripts;
    delete env.NPM_CONFIG_IGNORE_SCRIPTS;
    Object.assign(env, {
      PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ""}`,
      BUILD_AUDIT_GATE_LOG: auditLog,
      BUILD_AUDIT_GATE_AUDIT_REPORT: auditReportFile,
      BUILD_AUDIT_GATE_REAL_NPM: npmExecutable,
      BUILD_AUDIT_GATE_STATUS: String(auditStatus),
      BUILD_AUDIT_GATE_BUILD_MARKER: buildMarker,
      BUILD_AUDIT_GATE_BUNDLE_CHECK_MARKER: productionBundleCheckMarker,
    });
    if (ignoreScriptsMode === "environment") {
      env.npm_config_ignore_scripts = "true";
      env.NPM_CONFIG_IGNORE_SCRIPTS = "true";
    }

    const npmArgs = ignoreScriptsMode === "cli"
      ? ["--ignore-scripts", "run", "build"]
      : ["run", "build"];
    const result = spawnSync(npmExecutable, npmArgs, {
      cwd: fixtureDir,
      env,
      encoding: "utf8",
      timeout: 60_000,
    });
    if (result.error) throw result.error;

    const auditCalls = (await readFile(auditLog, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map(line => JSON.parse(line));
    assert.deepEqual(
      auditCalls,
      [["audit", "--omit=dev", "--audit-level=high", "--json"]],
      "build must inspect structured production audit results before deciding whether to proceed",
    );
    return result;
  }

  async function verifyGate(ignoreScriptsMode) {
    const configuration = {
      project: "project .npmrc ignore-scripts setting",
      environment: "npm ignore-scripts environment setting",
      cli: "npm --ignore-scripts command-line option",
    }[ignoreScriptsMode];
    const failedAudit = await runScenario(1, {
      vulnerabilities: {
        another: { severity: "high", via: [{ source: 1, name: "another", severity: "high" }] },
      },
    }, ignoreScriptsMode);
    assert.notEqual(failedAudit.status, 0, `npm run build must fail when the security audit fails with the ${configuration}`);
    assert.equal(await readFile(buildMarker, "utf8").catch(() => null), null,
      `the build script must not run after a failed audit with the ${configuration}`);
    assert.equal(await readFile(productionBundleCheckMarker, "utf8").catch(() => null), null,
      `the production bundle check must not run after a failed audit with the ${configuration}`);

    const successfulAudit = await runScenario(0, { vulnerabilities: {} }, ignoreScriptsMode);
    assert.equal(successfulAudit.status, 0, `npm run build must succeed when the security audit passes with the ${configuration}`);
    assert.equal(await readFile(buildMarker, "utf8"), "build script ran",
      `the build script must run after a successful audit with the ${configuration}`);
    assert.equal(await readFile(productionBundleCheckMarker, "utf8"), "bundle check ran",
      `the production bundle check must run after a successful build with the ${configuration}`);

    const knownAdvisory = await runScenario(1, {
      vulnerabilities: {
        archiver: { severity: "moderate", via: ["archiver-utils"] },
        exceljs: { severity: "high", via: ["archiver", "unzipper"] },
        unzipper: {
          severity: "high",
          via: [{
            source: 1252168,
            name: "unzipper",
            dependency: "unzipper",
            url: "https://github.com/advisories/GHSA-2756-j7rr-9464",
            severity: "high",
            range: "<=0.12.3",
          }],
        },
      },
    }, ignoreScriptsMode);
    assert.equal(knownAdvisory.status, 0,
      `npm run build must proceed for the one exact allowlisted advisory with the ${configuration}`);
    assert.equal(await readFile(buildMarker, "utf8"), "build script ran",
      `the production build must run after the allowlisted advisory with the ${configuration}`);
    assert.equal(await readFile(productionBundleCheckMarker, "utf8"), "bundle check ran",
      `the production bundle check must run after the allowlisted advisory with the ${configuration}`);
  }

  await verifyGate("project");
  await verifyGate("environment");
  await verifyGate("cli");
  console.log("Build audit gate check passed for failed and successful audits with project .npmrc, environment, and CLI ignore-scripts settings.");
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}