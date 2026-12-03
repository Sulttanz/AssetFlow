import assert from "node:assert/strict";
import test from "node:test";
import { createVitest, parseCLI } from "vitest/node";
import { loadConfigFromFile } from "vite";
import { resolveVitestMaxWorkers } from "./vitest-workers.mjs";

test("defaults to at most two workers and respects a single available CPU", () => {
  for (const [cpus, expected] of [[1, 1], [2, 2], [8, 2], [64, 2]]) {
    assert.equal(resolveVitestMaxWorkers(undefined, cpus), expected);
  }
});

test("accepts explicit worker counts above and below the default", () => {
  assert.equal(resolveVitestMaxWorkers("1", 8), 1);
  assert.equal(resolveVitestMaxWorkers("4", 1), 4);
});

test("rejects invalid environment limits instead of silently using an unsafe default", () => {
  for (const value of ["", "0", "-1", "1.5", "50%", "two", "Infinity", " 2 ", "9007199254740992"]) {
    assert.throws(() => resolveVitestMaxWorkers(value, 4), /positive whole number/);
  }
});

test("Vitest config uses the shared worker policy", async () => {
  const loaded = await loadConfigFromFile({ command: "serve", mode: "test" }, "vitest.config.ts");
  assert.equal(loaded.config.test.maxWorkers, resolveVitestMaxWorkers(process.env.TEST_MAX_WORKERS));
});

test("worker overrides do not become filename filters", () => {
  for (const args of [["--maxWorkers=1"], ["--maxWorkers", "3"]]) {
    const parsed = parseCLI(["vitest", "run", ...args]);
    assert.deepEqual(parsed.filter, []);
    assert.equal(parsed.options.maxWorkers, Number(args.at(-1).split("=").at(-1)));
    const selected = parseCLI(["vitest", "run", "server/example.test.ts", ...args]);
    assert.deepEqual(selected.filter, ["server/example.test.ts"]);
  }
});

test("Vitest applies CLI overrides ahead of the environment limit", async () => {
  const previous = process.env.TEST_MAX_WORKERS;
  process.env.TEST_MAX_WORKERS = "2";
  try {
    for (const args of [[], ["--maxWorkers=1"], ["--maxWorkers", "3"]]) {
      const { options } = parseCLI(["vitest", "run", ...args]);
      const vitest = await createVitest("test", options);
      try {
        assert.equal(vitest.config.maxWorkers, args.length ? Number(args.at(-1).split("=").at(-1)) : 2);
      } finally {
        await vitest.close();
      }
    }
  } finally {
    if (previous === undefined) delete process.env.TEST_MAX_WORKERS;
    else process.env.TEST_MAX_WORKERS = previous;
  }
});
