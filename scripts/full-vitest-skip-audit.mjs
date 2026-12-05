const COMPREHENSIVE_SEED_SKIP =
  "server/comprehensive-sample-data.test.ts::comprehensive sample-data seed integration creates a complete dataset, preserves unrelated records, and is idempotent";
const CAB_SCHEMA_SYNC_SKIP =
  "server/dev-cab-schema-sync.test.ts::development SQL migration sync against PostgreSQL keeps CAB writes available and retries an interrupted concurrent history index build";

export function expectedFullVitestSkips({ comprehensiveSeedTestsEnabled = false } = {}) {
  const expected = new Set([CAB_SCHEMA_SYNC_SKIP]);
  if (!comprehensiveSeedTestsEnabled) expected.add(COMPREHENSIVE_SEED_SKIP);
  return expected;
}

export function skippedTestsFromVitestReport(testResults = []) {
  return testResults.flatMap(file =>
    (file.assertionResults ?? [])
      .filter(test => test.status === "skipped" || test.status === "pending" || test.status === "todo")
      .map(test => ({
        file: file.name,
        name: test.fullName,
        status: test.status,
      })),
  );
}

export function auditSkippedTests(skipped, expectedSkips) {
  const classified = skipped.map((test) => ({
    ...test,
    expected: expectedSkips.has(`${test.file}::${test.name}`),
  }));
  const unexpected = classified.filter((test) => !test.expected);
  return { classified, unexpected, passed: unexpected.length === 0 };
}

export function applySkipAuditToResult(result, skipped, expectedSkips) {
  const audit = auditSkippedTests(skipped, expectedSkips);
  const status = !audit.passed && result.status === 0 ? 1 : result.status;
  return { audit, status };
}
