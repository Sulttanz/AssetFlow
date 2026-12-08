import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const allowedAdvisory = {
  id: "GHSA-2756-j7rr-9464",
  source: 1252168,
  url: "https://github.com/advisories/GHSA-2756-j7rr-9464",
  packageName: "unzipper",
  affectedRange: "<=0.12.3",
  dependentPackageName: "exceljs",
};
const severityRank = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

function severityAtLeastHigh(value) {
  return (severityRank[String(value ?? "").toLowerCase()] ?? 0) >= severityRank.high;
}

function isAllowedAdvisory(via) {
  return Boolean(
    via &&
    typeof via === "object" &&
    via.source === allowedAdvisory.source &&
    via.name === allowedAdvisory.packageName &&
    via.dependency === allowedAdvisory.packageName &&
    via.url === allowedAdvisory.url &&
    via.range === allowedAdvisory.affectedRange &&
    severityAtLeastHigh(via.severity),
  );
}

function hasExactUnzipperFinding(vulnerabilities) {
  const unzipper = vulnerabilities[allowedAdvisory.packageName];
  if (!unzipper || !Array.isArray(unzipper.via)) return false;

  const highVia = unzipper.via.filter(via =>
    typeof via === "string"
      ? severityAtLeastHigh(vulnerabilities[via]?.severity)
      : severityAtLeastHigh(via?.severity),
  );
  return highVia.length > 0 && highVia.every(isAllowedAdvisory);
}

function isAllowedExceljsAggregate(vulnerability, vulnerabilities, exactUnzipperFinding) {
  if (!exactUnzipperFinding || !Array.isArray(vulnerability?.via)) return false;
  if (!vulnerability.via.includes(allowedAdvisory.packageName)) return false;

  return vulnerability.via.every(via => {
    if (typeof via === "string") {
      if (via === allowedAdvisory.packageName) return true;
      const dependency = vulnerabilities[via];
      return Boolean(dependency) && !severityAtLeastHigh(dependency.severity);
    }
    return !severityAtLeastHigh(via?.severity) || isAllowedAdvisory(via);
  });
}

export function analyzeProductionAudit(report) {
  if (!report || typeof report !== "object" ||
      !report.vulnerabilities || typeof report.vulnerabilities !== "object" ||
      Array.isArray(report.vulnerabilities)) {
    throw new Error("npm audit JSON must contain a vulnerabilities object");
  }
  if (report.error) {
    throw new Error(`npm audit returned an error: ${report.error.summary ?? report.error.code ?? "unknown audit error"}`);
  }

  const vulnerabilities = report.vulnerabilities;
  const exactUnzipperFinding = hasExactUnzipperFinding(vulnerabilities);
  const allowedPackages = new Set();
  if (exactUnzipperFinding) allowedPackages.add(allowedAdvisory.packageName);

  const blocking = [];
  for (const [name, vulnerability] of Object.entries(vulnerabilities)) {
    if (!severityAtLeastHigh(vulnerability?.severity)) continue;

    if (name === allowedAdvisory.packageName && exactUnzipperFinding) continue;
    if (name === allowedAdvisory.dependentPackageName &&
        isAllowedExceljsAggregate(vulnerability, vulnerabilities, exactUnzipperFinding)) {
      allowedPackages.add(name);
      continue;
    }
    blocking.push({ name, severity: vulnerability?.severity ?? "unknown" });
  }

  return {
    blocking,
    allowedPackages: [...allowedPackages],
    hasAllowedAdvisory: exactUnzipperFinding && allowedPackages.size > 0,
  };
}

function runProductionAudit() {
  const result = spawnSync("npm", ["audit", "--omit=dev", "--audit-level=high", "--json"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw new Error(`Could not run npm audit: ${result.error.message}`);

  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    const details = result.stderr?.trim() || result.stdout?.trim() || "npm audit returned no JSON output";
    throw new Error(`Could not parse npm audit JSON: ${details}`);
  }

  const analysis = analyzeProductionAudit(report);
  if (analysis.blocking.length > 0) {
    const findings = analysis.blocking
      .map(finding => `${finding.name} (${finding.severity})`)
      .join(", ");
    throw new Error(`Production dependency audit found unapproved high/critical vulnerabilities: ${findings}`);
  }

  if (result.status !== 0 && !(result.status === 1 && analysis.hasAllowedAdvisory)) {
    throw new Error(`npm audit exited with status ${result.status ?? "unknown"} without an exclusively allowlisted finding`);
  }

  if (analysis.hasAllowedAdvisory) {
    console.warn(
      `WARNING: Continuing the build with the explicit ${allowedAdvisory.id} exception ` +
      `for ${allowedAdvisory.packageName} ${allowedAdvisory.affectedRange} via ExcelJS. ` +
      "The Zip Slip advisory remains a security risk and is still reported by the full dependency audit.",
    );
  } else {
    console.log("Production dependency audit passed with no high or critical findings.");
  }

  const counts = report.metadata?.vulnerabilities;
  if (counts && typeof counts === "object") {
    const nonBlocking = ["moderate", "low", "info"]
      .filter(severity => Number(counts[severity]) > 0)
      .map(severity => `${severity}=${Number(counts[severity])}`);
    if (nonBlocking.length > 0) {
      console.warn(`Non-blocking production dependency findings remain: ${nonBlocking.join(", ")}.`);
    }
  }
}

const currentFile = path.resolve(fileURLToPath(import.meta.url));
if (process.argv[1] && currentFile === path.resolve(process.argv[1]) &&
    import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runProductionAudit();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
