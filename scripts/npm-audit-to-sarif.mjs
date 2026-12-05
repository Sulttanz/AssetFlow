import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const sarifSchema = "https://json.schemastore.org/sarif-2.1.0.json";

function severityToLevel(severity) {
  switch (String(severity ?? "").toLowerCase()) {
    case "critical":
    case "high":
      return "error";
    case "moderate":
      return "warning";
    default:
      return "note";
  }
}

function advisoryId(advisory) {
  const id = advisory.source ?? advisory.url ?? advisory.name ?? "unknown";
  return `npm-advisory-${String(id).replace(/[^a-zA-Z0-9._-]/g, "-")}`;
}

function findAdvisories(packageName, vulnerabilities, visited = new Set()) {
  if (visited.has(packageName)) return [];
  visited.add(packageName);
  const vulnerability = vulnerabilities[packageName];
  if (!vulnerability || !Array.isArray(vulnerability.via)) return [];

  const results = [];
  for (const via of vulnerability.via) {
    if (via && typeof via === "object" && (via.source || via.url || via.title)) {
      results.push(via);
    } else if (typeof via === "string") {
      results.push(...findAdvisories(via, vulnerabilities, new Set(visited)));
    }
  }
  return results;
}

export function convertNpmAuditToSarif(auditReport) {
  if (!auditReport || typeof auditReport !== "object" ||
      !auditReport.vulnerabilities || typeof auditReport.vulnerabilities !== "object" ||
      Array.isArray(auditReport.vulnerabilities)) {
    throw new Error("npm audit JSON must contain a vulnerabilities object");
  }

  const vulnerabilities = auditReport.vulnerabilities;
  const rules = new Map();
  const results = [];
  const seenResults = new Set();

  for (const [packageName, vulnerability] of Object.entries(vulnerabilities)) {
    if (!vulnerability || typeof vulnerability !== "object") continue;
    const advisories = findAdvisories(packageName, vulnerabilities);
    const packageAdvisories = advisories.length > 0
      ? advisories
      : [{
          name: packageName,
          title: `${packageName} has a known security vulnerability`,
          range: vulnerability.range ?? "unknown",
        }];

    for (const advisory of packageAdvisories) {
      const ruleId = advisoryId(advisory);
      const title = advisory.title || `${packageName} security advisory`;
      const range = advisory.range || vulnerability.range || "unknown";
      const severity = vulnerability.severity || advisory.severity || "moderate";
      const nodes = Array.isArray(vulnerability.nodes) ? vulnerability.nodes : [];
      if (!rules.has(ruleId)) {
        const cweTags = Array.isArray(advisory.cwe)
          ? advisory.cwe.map((cwe) => `external/cwe/${String(cwe).toLowerCase()}`)
          : [];
        const score = Number(advisory.cvss?.score);
        rules.set(ruleId, {
          id: ruleId,
          shortDescription: { text: title },
          fullDescription: {
            text: `${title}. Affected version range: ${range}.${advisory.url ? ` Advisory: ${advisory.url}` : ""}`,
          },
          ...(advisory.url ? { helpUri: advisory.url } : {}),
          defaultConfiguration: { level: severityToLevel(severity) },
          properties: {
            tags: ["security", ...cweTags],
            ...(Number.isFinite(score) && score >= 0 ? { "security-severity": score.toFixed(1) } : {}),
          },
        });
      }

      const resultKey = `${packageName}:${ruleId}`;
      if (seenResults.has(resultKey)) continue;
      seenResults.add(resultKey);
      results.push({
        ruleId,
        level: severityToLevel(severity),
        message: {
          text: `${packageName} is affected by ${title} (versions ${range}).` +
            (nodes.length ? ` Installed dependency paths: ${nodes.join(", ")}.` : ""),
        },
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: "package-lock.json" },
          },
        }],
        properties: {
          packageName,
          affectedRange: range,
          installedDependencyPaths: nodes,
          ...(advisory.url ? { advisoryUrl: advisory.url } : {}),
        },
      });
    }
  }

  return {
    version: "2.1.0",
    $schema: sarifSchema,
    runs: [{
      tool: {
        driver: {
          name: "npm audit",
          informationUri: "https://docs.npmjs.com/cli/commands/npm-audit",
          rules: [...rules.values()],
        },
      },
      results,
    }],
  };
}

async function main() {
  const [, , inputPath, outputPath] = process.argv;
  if (!inputPath || !outputPath) {
    throw new Error("Usage: node scripts/npm-audit-to-sarif.mjs <npm-audit.json> <report.sarif>");
  }
  const auditReport = JSON.parse(await readFile(inputPath, "utf8"));
  const sarif = convertNpmAuditToSarif(auditReport);
  await writeFile(outputPath, `${JSON.stringify(sarif, null, 2)}\n`, "utf8");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(`Could not create dependency SARIF report: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
