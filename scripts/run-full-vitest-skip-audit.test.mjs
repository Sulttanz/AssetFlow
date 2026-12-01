import assert from "node:assert/strict";
import test from "node:test";

import {
  auditSkippedTests,
  expectedFullVitestSkips,
} from "./full-vitest-skip-audit.mjs";

test("accepts a documented expected skip", () => {
  const skipped = [{
    file: "server/comprehensive-sample-data.test.ts",
    name: "comprehensive sample-data seed integration creates a complete, linked dataset and is idempotent",
  }];

  const audit = auditSkippedTests(skipped, expectedFullVitestSkips());
  assert.equal(audit.passed, true);
  assert.deepEqual(audit.unexpected, []);
  assert.deepEqual(audit.classified, [{ ...skipped[0], expected: true }]);
});

test("rejects an unapproved skipped test", () => {
  const skipped = [{
    file: "server/example.test.ts",
    name: "an undocumented skipped test",
  }];

  const audit = auditSkippedTests(skipped, expectedFullVitestSkips());
  assert.equal(audit.passed, false);
  assert.deepEqual(audit.unexpected, [{ ...skipped[0], expected: false }]);
});
