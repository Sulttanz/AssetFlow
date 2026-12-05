import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function assertNpmVersionMatches(packageManager, actualOutput) {
  const declaration = /^npm@(\d+\.\d+\.\d+)(?:\+.*)?$/.exec(packageManager ?? "");
  if (!declaration) {
    throw new Error(
      `package.json must pin npm as packageManager (for example, npm@10.8.2); found "${packageManager ?? "missing"}".`,
    );
  }

  const expectedVersion = declaration[1];
  const actualVersion = String(actualOutput ?? "").trim();
  if (!/^\d+\.\d+\.\d+$/.test(actualVersion)) {
    throw new Error(`Could not determine the active npm version from "${actualVersion || "empty output"}".`);
  }
  if (actualVersion !== expectedVersion) {
    throw new Error(
      `npm version mismatch: package.json requires npm@${expectedVersion}, but the active npm is ${actualVersion}. ` +
      `Switch to npm@${expectedVersion} before running dependency commands so package-lock.json stays reproducible.`,
    );
  }

  return { expectedVersion, actualVersion };
}

async function main() {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  const npmVersion = spawnSync("npm", ["--version"], {
    encoding: "utf8",
    // Windows exposes npm as a .cmd shim, which requires the command shell.
    shell: process.platform === "win32",
  });
  if (npmVersion.error || npmVersion.status !== 0) {
    const details = npmVersion.error?.message || npmVersion.stderr?.trim() || `exit code ${npmVersion.status}`;
    throw new Error(`Could not check the active npm version: ${details}`);
  }
  const { actualVersion } = assertNpmVersionMatches(packageJson.packageManager, npmVersion.stdout);
  console.log(`Active npm ${actualVersion} matches package.json packageManager.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
