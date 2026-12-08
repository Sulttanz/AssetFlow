import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProductionAudit } from "./audit-production-dependencies.mjs";

const unzipperAdvisory = {
  source: 1252168,
  name: "unzipper",
  dependency: "unzipper",
  title: "unzipper: Zip Slip Arbitrary File Write via Sibling-Prefix Path Validation Bypass",
  url: "https://github.com/advisories/GHSA-2756-j7rr-9464",
  severity: "high",
  range: "<=0.12.3",
};

function auditFixture() {
  return {
    metadata: { vulnerabilities: { moderate: 2, high: 2, critical: 0 } },
    vulnerabilities: {
      archiver: { severity: "moderate", via: ["archiver-utils"] },
      exceljs: { severity: "high", via: ["archiver", "unzipper"] },
      unzipper: { severity: "high", via: [unzipperAdvisory] },
    },
  };
}

test("allows only the documented unzipper advisory and its ExcelJS aggregate", () => {
  const result = analyzeProductionAudit(auditFixture());
  assert.deepEqual(result, {
    blocking: [],
    allowedPackages: ["unzipper", "exceljs"],
    hasAllowedAdvisory: true,
  });
});

test("continues to block any additional high or critical package", () => {
  const report = auditFixture();
  report.vulnerabilities.other = {
    severity: "critical",
    via: [{
      source: 9999999,
      name: "other",
      dependency: "other",
      url: "https://github.com/advisories/GHSA-0000-0000-0000",
      severity: "critical",
      range: "<1.0.0",
    }],
  };
  const result = analyzeProductionAudit(report);
  assert.deepEqual(result.blocking, [{ name: "other", severity: "critical" }]);
  assert.equal(result.hasAllowedAdvisory, true);
});

test("blocks the ExcelJS aggregate if its other dependency becomes high severity", () => {
  const report = auditFixture();
  report.vulnerabilities.archiver.severity = "high";
  const result = analyzeProductionAudit(report);
  assert.deepEqual(result.blocking, [
    { name: "archiver", severity: "high" },
    { name: "exceljs", severity: "high" },
  ]);
});

test("blocks changed or additional unzipper advisories instead of widening the exception", () => {
  const report = auditFixture();
  report.vulnerabilities.unzipper.via[0] = {
    ...unzipperAdvisory,
    source: 555,
    url: "https://github.com/advisories/GHSA-0000-0000-0000",
  };
  const result = analyzeProductionAudit(report);
  assert.deepEqual(result.blocking, [
    { name: "exceljs", severity: "high" },
    { name: "unzipper", severity: "high" },
  ]);
  assert.equal(result.hasAllowedAdvisory, false);
});

test("rejects malformed audit data and npm audit errors", () => {
  assert.throws(() => analyzeProductionAudit({}), /vulnerabilities object/);
  assert.throws(() => analyzeProductionAudit({
    vulnerabilities: {},
    error: { code: "ENOAUDIT", summary: "Registry unavailable" },
  }), /Registry unavailable/);
});
