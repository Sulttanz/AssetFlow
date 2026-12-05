import assert from "node:assert/strict";
import test from "node:test";

import {
  applySkipAuditToResult,
  auditSkippedTests,
  expectedFullVitestSkips,
  skippedTestsFromVitestReport,
} from "./full-vitest-skip-audit.mjs";

test("accepts a documented expected skip", () => {
  const skipped = [{
    file: "server/comprehensive-sample-data.test.ts",
    name: "comprehensive sample-data seed integration creates a complete dataset, preserves unrelated records, and is idempotent",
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

for (const status of ["pending", "todo"]) {
  test(`rejects an unapproved ${status} test from the Vitest report`, () => {
    const report = [{
      name: "server/example.test.ts",
      assertionResults: [{
        fullName: `an unapproved ${status} test`,
        status,
      }],
    }];

    const skipped = skippedTestsFromVitestReport(report);
    assert.deepEqual(skipped, [{
      file: "server/example.test.ts",
      name: `an unapproved ${status} test`,
      status,
    }]);

    const audit = auditSkippedTests(skipped, expectedFullVitestSkips());
    assert.equal(audit.passed, false);
    assert.deepEqual(audit.unexpected, [{ ...skipped[0], expected: false }]);
  });
}

test("fails an isolated suite result when its rerun reports an unexpected skip", () => {
  const skipped = [{
    file: "server/isolated-rerun.test.ts",
    name: "an unexpected skip in an isolated rerun",
    status: "skipped",
  }];

  const { audit, status } = applySkipAuditToResult(
    { status: 0 },
    skipped,
    expectedFullVitestSkips(),
  );

  assert.equal(status, 1);
  assert.equal(audit.passed, false);
  assert.deepEqual(audit.unexpected, [{ ...skipped[0], expected: false }]);
});
