import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deploymentPath = "DEPLOYMENT.md";
const onPremDeploymentPath = "DEPLOY_ONPREM.md";
const workflowPath = ".github/workflows/postgresql-compatibility.yml";

function parseMajorList(values, source) {
  const majors = values.map(value => Number(value));
  if (
    majors.length === 0 ||
    majors.some(major => !Number.isInteger(major) || major < 1) ||
    new Set(majors).size !== majors.length
  ) {
    throw new Error(`${source} must contain a non-empty list of unique PostgreSQL major versions.`);
  }
  return majors.sort((left, right) => left - right);
}

function formatMajors(majors) {
  return `[${majors.join(", ")}]`;
}

export function readDocumentedPostgresMajors(markdown) {
  const requirementsLine = String(markdown ?? "")
    .split(/\r?\n/)
    .find(line => /^\s*Requirements:/i.test(line));
  if (!requirementsLine) {
    throw new Error(`Could not find the PostgreSQL support list in ${deploymentPath} requirements.`);
  }
  return readPostgresMajorsFromLine(requirementsLine, deploymentPath);
}

export function readOnPremDocumentedPostgresMajors(markdown) {
  const text = String(markdown ?? "");
  const prerequisites = /^## Prerequisites\s*$/im.exec(text);
  if (!prerequisites) {
    throw new Error(`Could not find the PostgreSQL support list in ${onPremDeploymentPath} prerequisites.`);
  }
  const section = text.slice(prerequisites.index + prerequisites[0].length).split(/^## /m, 1)[0];
  const postgresLine = section
    .split(/\r?\n/)
    .find(line => /^\s*-\s*PostgreSQL server\b/i.test(line));
  if (!postgresLine) {
    throw new Error(`Could not find the PostgreSQL support list in ${onPremDeploymentPath} prerequisites.`);
  }
  return readPostgresMajorsFromLine(postgresLine, onPremDeploymentPath);
}

function readPostgresMajorsFromLine(line, source) {
  const postgresStart = /\bPostgreSQL\s+(?:server\s+)?/i.exec(line);
  const supportedList = postgresStart
    ? /^(\d+(?:\s*,\s*\d+)*(?:\s*,?\s+(?:or|and)\s+\d+)?)/i.exec(
        line.slice(postgresStart.index + postgresStart[0].length),
      )
    : null;
  if (!supportedList) {
    throw new Error(
      `Could not parse the PostgreSQL major versions in ${source}.`,
    );
  }

  const trailingText = line.slice(
    postgresStart.index + postgresStart[0].length + supportedList[0].length,
  );
  if (!/^\s*(?:[,.;]|\(|$)/.test(trailingText)) {
    throw new Error(
      `Could not parse the PostgreSQL major versions in ${source}.`,
    );
  }

  return parseMajorList(
    [...supportedList[0].matchAll(/\d+/g)].map(([major]) => major),
    `${source} PostgreSQL requirements`,
  );
}

export function readCiPostgresMajors(workflow) {
  const matrix = /^\s*postgres-version:\s*\[([^\]]*)\]\s*$/m.exec(String(workflow ?? ""));
  if (!matrix) {
    throw new Error(`Could not find the PostgreSQL version matrix in ${workflowPath}.`);
  }
  const values = matrix[1].split(",").map(value => value.trim().replace(/^["']|["']$/g, ""));
  if (values.some(value => !/^\d+$/.test(value))) {
    throw new Error(`The PostgreSQL version matrix in ${workflowPath} must be a list of quoted major versions.`);
  }
  return parseMajorList(values, `${workflowPath} matrix`);
}

export function assertPostgresCompatibilityMatches(deployment, workflow, onPremDeployment) {
  const documents = [
    [deploymentPath, readDocumentedPostgresMajors(deployment)],
    [onPremDeploymentPath, readOnPremDocumentedPostgresMajors(onPremDeployment)],
  ];
  const tested = readCiPostgresMajors(workflow);
  for (const [source, documented] of documents) {
    if (documented.join(",") !== tested.join(",")) {
      throw new Error(
        `PostgreSQL compatibility mismatch: ${source} documents ${formatMajors(documented)}, ` +
        `but ${workflowPath} tests ${formatMajors(tested)}. Update both lists to match.`,
      );
    }
  }
  return documents[0][1];
}

async function main() {
  const [deployment, workflow, onPremDeployment] = await Promise.all([
    readFile(path.join(projectRoot, deploymentPath), "utf8"),
    readFile(path.join(projectRoot, workflowPath), "utf8"),
    readFile(path.join(projectRoot, onPremDeploymentPath), "utf8"),
  ]);
  const majors = assertPostgresCompatibilityMatches(deployment, workflow, onPremDeployment);
  console.log(`Documented PostgreSQL versions match the CI matrix: ${majors.join(", ")}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
