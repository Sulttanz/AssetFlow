import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
const packageLock = JSON.parse(await readFile(path.join(projectRoot, "package-lock.json"), "utf8"));
const minimumVersion = "7.1.6";
const typographyPath = "node_modules/@tailwindcss/typography";
const typographyLock = packageLock.packages?.[typographyPath];

function compareVersions(left, right) {
  const parse = version => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+.*)?$/.exec(version);
    assert.ok(match, `Expected a valid numeric package version, received "${version}".`);
    return {
      core: match.slice(1, 4).map(Number),
      prerelease: match[4],
    };
  };
  const a = parse(left);
  const b = parse(right);

  for (let index = 0; index < a.core.length; index++) {
    if (a.core[index] !== b.core[index]) return a.core[index] - b.core[index];
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === undefined) return 1;
  if (b.prerelease === undefined) return -1;
  return a.prerelease.localeCompare(b.prerelease);
}

assert.ok(typographyLock, `Lockfile is missing ${typographyPath}.`);

const overrideVersion =
  packageJson.overrides?.["@tailwindcss/typography"]?.["postcss-selector-parser"];
assert.ok(
  typeof overrideVersion === "string",
  "package.json must keep a scoped postcss-selector-parser override for @tailwindcss/typography.",
);
assert.ok(
  compareVersions(overrideVersion, minimumVersion) >= 0,
  `The scoped parser override must be at least ${minimumVersion}; found ${overrideVersion}.`,
);

const declaredVersion = typographyLock.dependencies?.["postcss-selector-parser"];
assert.ok(
  declaredVersion,
  "The lockfile must retain @tailwindcss/typography's postcss-selector-parser dependency.",
);

// npm installs the scoped override at the nearest applicable node_modules path.
const nestedParserPath = `${typographyPath}/node_modules/postcss-selector-parser`;
const parserPath = packageLock.packages[nestedParserPath]
  ? nestedParserPath
  : "node_modules/postcss-selector-parser";
const parserLock = packageLock.packages?.[parserPath];
assert.ok(
  parserLock,
  `Lockfile does not resolve postcss-selector-parser for @tailwindcss/typography (declares ${declaredVersion}).`,
);
assert.ok(
  compareVersions(parserLock.version, minimumVersion) >= 0,
  `A clean install would resolve postcss-selector-parser@${parserLock.version} for @tailwindcss/typography; expected at least ${minimumVersion}.`,
);
assert.equal(
  parserLock.version,
  overrideVersion,
  `The lockfile resolves postcss-selector-parser@${parserLock.version}, but the scoped override requests ${overrideVersion}.`,
);

function packageNameFromLockPath(lockPath) {
  const marker = "node_modules/";
  const index = lockPath.lastIndexOf(marker);
  if (index === -1) return null;
  const segments = lockPath.slice(index + marker.length).split("/");
  return segments[0].startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
}

function splitOverrideKey(key) {
  const separator = key.lastIndexOf("@");
  if (separator <= 0) return { name: key, selector: null };
  return { name: key.slice(0, separator), selector: key.slice(separator + 1) };
}

function parseOverrideRange(selector) {
  const range = semver.validRange(selector);
  assert.ok(
    range,
    `Unsupported dependency override selector "${selector}". Expected a valid npm semver range.`,
  );
  return range;
}

function selectorMatchesDependencyRange(selector, dependencyRange) {
  const selectorRange = parseOverrideRange(selector);
  const requestedRange = semver.validRange(dependencyRange);
  assert.ok(
    requestedRange,
    `Unsupported dependency range "${dependencyRange}" for override selector "${selector}".`,
  );
  return semver.intersects(selectorRange, requestedRange);
}

function resolveLockDependency(parentPath, dependencyName) {
  let directory = parentPath;
  while (true) {
    const candidate = `${directory ? `${directory}/` : ""}node_modules/${dependencyName}`;
    if (packageLock.packages?.[candidate]) return candidate;
    if (!directory) return null;
    const parentDirectory = path.posix.dirname(directory);
    directory = parentDirectory === "." ? "" : parentDirectory;
  }
}

function addOverrideCheck(
  checks,
  label,
  parentName,
  parentSelector,
  dependencyName,
  dependencySelector,
  expectedVersion,
) {
  const parentPackages = Object.entries(packageLock.packages ?? {}).filter(
    ([lockPath, entry]) =>
      (parentName === null ||
        (lockPath !== "" && packageNameFromLockPath(lockPath) === parentName)) &&
      (!parentName ||
        !parentSelector ||
        selectorMatchesDependencyRange(parentSelector, entry.version)),
  );
  for (const [parentPath, parentEntry] of parentPackages) {
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const requestedRange = parentEntry[section]?.[dependencyName];
      if (!requestedRange) continue;
      if (
        dependencySelector &&
        !selectorMatchesDependencyRange(dependencySelector, requestedRange)
      ) {
        continue;
      }
      const lockPath = resolveLockDependency(parentPath, dependencyName);
      assert.ok(
        lockPath,
        `Lockfile is missing ${dependencyName}, required by ${parentPath || "the project"} (${requestedRange}) for override ${label}.`,
      );
      const actualVersion = packageLock.packages[lockPath].version;
      assert.equal(
        actualVersion,
        expectedVersion,
        `Dependency override mismatch for ${label}: package-lock.json resolves ${dependencyName}@${actualVersion} at ${lockPath}, but package.json requests ${expectedVersion}. Run npm install to refresh the lockfile.`,
      );
      checks.add(`${label} → ${lockPath}`);
    }
  }
}

const checkedOverrides = new Set();
const inactiveOverrides = [];

function checkOverrideTree(overrides, parentName = null, parentSelector = null) {
  for (const [key, value] of Object.entries(overrides ?? {})) {
    const { name, selector } = splitOverrideKey(key);
    if (selector !== null) parseOverrideRange(selector);
    if (typeof value === "string") {
      // The Tailwind parser has a dedicated compatibility/minimum-version
      // check above; do not count or re-check it as a generic override.
      if (parentName === "@tailwindcss/typography" && name === "postcss-selector-parser") {
        continue;
      }

      if (parentName) {
        const checksBefore = checkedOverrides.size;
        addOverrideCheck(
          checkedOverrides,
          `${parentName}${parentSelector ? `@${parentSelector}` : ""} → ${name}${selector ? `@${selector}` : ""}`,
          parentName,
          parentSelector,
          name,
          selector,
          value,
        );
        if (checkedOverrides.size === checksBefore) {
          inactiveOverrides.push(
            `${parentName}${parentSelector ? `@${parentSelector}` : ""} → ${name}${selector ? `@${selector}` : ""}`,
          );
        }
      } else if (selector) {
        const checksBefore = checkedOverrides.size;
        addOverrideCheck(
          checkedOverrides,
          key,
          null,
          null,
          name,
          selector,
          value,
        );
        if (checkedOverrides.size === checksBefore) inactiveOverrides.push(key);
      } else {
        const instances = Object.entries(packageLock.packages ?? {}).filter(
          ([lockPath]) => packageNameFromLockPath(lockPath) === name,
        );
        if (instances.length === 0) inactiveOverrides.push(key);
        for (const [lockPath, entry] of instances) {
          assert.equal(
            entry.version,
            value,
            `Dependency override mismatch for ${key}: package-lock.json resolves ${name}@${entry.version} at ${lockPath}, but package.json requests ${value}. Run npm install to refresh the lockfile.`,
          );
          checkedOverrides.add(`${key} → ${lockPath}`);
        }
      }
    } else if (value && typeof value === "object") {
      checkOverrideTree(value, name, selector);
    }
  }
}

checkOverrideTree(packageJson.overrides);

console.log(
  `Tailwind Typography parser lock check passed: declared ${declaredVersion}, scoped override and clean-install resolution are both ${parserLock.version}.`,
);
console.log(
  `Other dependency override lock checks passed (${checkedOverrides.size} locked resolutions verified).`,
);
if (inactiveOverrides.length > 0) {
  console.log(
    `Configured overrides with no matching locked dependency: ${inactiveOverrides.join(", ")}.`,
  );
}
