import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { convertNpmAuditToSarif } from "./npm-audit-to-sarif.mjs";

describe("npm audit SARIF conversion", () => {
  it("reports advisory details for affected packages throughout a dependency chain", () => {
    const report = convertNpmAuditToSarif({
      vulnerabilities: {
        root: {
          severity: "moderate",
          range: "<=1.2.3",
          nodes: ["node_modules/root"],
          via: [{
            source: 12345,
            name: "root",
            title: "Example security issue",
            url: "https://github.com/advisories/GHSA-example",
            severity: "moderate",
            range: "<=1.2.3",
            cwe: ["CWE-20"],
            cvss: { score: 5.0 },
          }],
        },
        parent: {
          severity: "moderate",
          range: "*",
          nodes: ["node_modules/parent"],
          via: ["root"],
        },
      },
    });

    assert.equal(report.version, "2.1.0");
    assert.equal(report.$schema, "https://json.schemastore.org/sarif-2.1.0.json");
    assert.equal(report.runs[0].tool.driver.rules.length, 1);
    assert.equal(report.runs[0].results.length, 2);
    assert.deepEqual(
      report.runs[0].results.map((result) => result.properties.packageName),
      ["root", "parent"],
    );
    assert.equal(report.runs[0].results[0].level, "warning");
    assert.match(report.runs[0].results[1].message.text, /Example security issue/);
    assert.equal(report.runs[0].results[1].locations[0].physicalLocation.artifactLocation.uri, "package-lock.json");
  });

  it("emits a valid empty report when npm audit finds no vulnerabilities", () => {
    const report = convertNpmAuditToSarif({ vulnerabilities: {} });
    assert.deepEqual(report.runs[0].tool.driver.rules, []);
    assert.deepEqual(report.runs[0].results, []);
  });

  it("rejects malformed npm audit report shapes", () => {
    assert.throws(
      () => convertNpmAuditToSarif({ metadata: {} }),
      /must contain a vulnerabilities object/,
    );
  });
});
