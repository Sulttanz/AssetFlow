import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkerPath = path.join(projectRoot, "scripts/check-tailwind-selector-parser.mjs");

describe("dependency override lockfile guard", () => {
  it("reports drift for a global override", async () => {
    await assertOverrideDrift({
      overrides: { lodash: "4.18.1" },
      packages: {
        "node_modules/lodash": { version: "4.18.0" },
      },
      expectedMessage: /Dependency override mismatch for lodash: package-lock\.json resolves lodash@4\.18\.0/,
    });
  });

  it("reports drift for a range-scoped override", async () => {
    await assertOverrideDrift({
      overrides: { "minimatch@^5": "5.1.8" },
      packages: {
        "node_modules/fixture-parent": {
          version: "1.0.0",
          dependencies: { minimatch: "^5.0.0" },
        },
        "node_modules/fixture-parent/node_modules/minimatch": { version: "5.1.7" },
      },
      expectedMessage: /Dependency override mismatch for minimatch@\^5: package-lock\.json resolves minimatch@5\.1\.7/,
    });
  });

  it("reports drift for a nested override", async () => {
    await assertOverrideDrift({
      overrides: { fixtureParent: { minimatch: "5.1.8" } },
      packages: {
        "node_modules/fixtureParent": {
          version: "1.0.0",
          dependencies: { minimatch: "^5.0.0" },
        },
        "node_modules/fixtureParent/node_modules/minimatch": { version: "5.1.7" },
      },
      expectedMessage: /Dependency override mismatch for fixtureParent → minimatch: package-lock\.json resolves minimatch@5\.1\.7/,
    });
  });

  it("passes aligned overrides and still runs the specialized Tailwind parser check", async () => {
    const result = await runFixture({
      overrides: {
        lodash: "4.18.1",
        "minimatch@^5": "5.1.8",
        fixtureParent: { minimatch: "5.1.8" },
      },
      packages: {
        "node_modules/lodash": { version: "4.18.1" },
        "node_modules/fixture-parent": {
          version: "1.0.0",
          dependencies: { minimatch: "^5.0.0" },
        },
        "node_modules/fixture-parent/node_modules/minimatch": { version: "5.1.8" },
        "node_modules/fixtureParent": {
          version: "1.0.0",
          dependencies: { minimatch: "^5.0.0" },
        },
        "node_modules/fixtureParent/node_modules/minimatch": { version: "5.1.8" },
      },
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /Tailwind Typography parser lock check passed/);
    assert.match(result.stdout, /Other dependency override lock checks passed/);
  });

  it("rejects parser drift through the specialized Tailwind check", async () => {
    const result = await runFixture({
      overrides: {},
      packages: {
        "node_modules/postcss-selector-parser": { version: "7.1.5" },
      },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /expected at least 7\.1\.6/);
    assert.doesNotMatch(result.stderr, /Dependency override mismatch/);
  });

  it("matches exact selectors against compatible dependency ranges", async () => {
    await assertRangeOverrideMatches("5.1.8", "^5.0.0", "5.1.8");
  });

  it("matches tilde selectors against overlapping dependency ranges", async () => {
    await assertRangeOverrideMatches("~5.1.0", ">=5.0.0 <5.2.0", "5.1.8");
  });

  it("matches compound selectors against overlapping dependency ranges", async () => {
    await assertRangeOverrideMatches(">=5.1.0 <5.2.0", "^5.0.0", "5.1.8");
  });

  it("matches a range-scoped parent selector against the installed parent version", async () => {
    const result = await runFixture({
      overrides: {
        "fixture-parent@~1.2": { minimatch: "5.1.8" },
      },
      packages: {
        "node_modules/fixture-parent": {
          version: "1.2.5",
          dependencies: { minimatch: ">=5.1.0 <6" },
        },
        "node_modules/fixture-parent/node_modules/minimatch": { version: "5.1.8" },
      },
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  });

  it("fails clearly for a malformed override selector", async () => {
    const result = await runFixture({
      overrides: { "minimatch@^not-a-range": "5.1.8" },
      packages: {},
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unsupported dependency override selector "\^not-a-range"/);
    assert.match(result.stderr, /valid npm semver range/);
  });
});

async function assertOverrideDrift({ overrides, packages, expectedMessage }) {
  const result = await runFixture({ overrides, packages });
  const output = `${result.stdout}\n${result.stderr}`;

  assert.notEqual(result.status, 0, output);
  assert.match(output, expectedMessage);
}

async function assertRangeOverrideMatches(selector, requestedRange, resolvedVersion) {
  const result = await runFixture({
    overrides: { [`minimatch@${selector}`]: resolvedVersion },
    packages: {
      "node_modules/fixture-parent": {
        version: "1.0.0",
        dependencies: { minimatch: requestedRange },
      },
      "node_modules/fixture-parent/node_modules/minimatch": { version: resolvedVersion },
    },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

async function runFixture({ overrides, packages }) {
  const tempRoot = await mkdtemp(path.join(projectRoot, ".dependency-override-lock-"));
  try {
    const fixtureScripts = path.join(tempRoot, "scripts");
    await mkdir(fixtureScripts, { recursive: true });
    const fixtureChecker = path.join(fixtureScripts, "check-tailwind-selector-parser.mjs");
    await copyFile(checkerPath, fixtureChecker);

    const packageJson = {
      overrides: {
        "@tailwindcss/typography": { "postcss-selector-parser": "7.1.6" },
        ...overrides,
      },
    };
    const packageLock = {
      lockfileVersion: 3,
      packages: {
        "": {},
        "node_modules/@tailwindcss/typography": {
          version: "0.5.20",
          dependencies: { "postcss-selector-parser": "6.0.10" },
        },
        "node_modules/postcss-selector-parser": { version: "7.1.6" },
        ...packages,
      },
    };
    await Promise.all([
      writeFile(path.join(tempRoot, "package.json"), `${JSON.stringify(packageJson, null, 2)}\n`),
      writeFile(path.join(tempRoot, "package-lock.json"), `${JSON.stringify(packageLock, null, 2)}\n`),
    ]);

    return spawnSync(process.execPath, [fixtureChecker], {
      cwd: tempRoot,
      encoding: "utf8",
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
