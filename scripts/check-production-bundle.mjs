import { stat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const defaultDistRoot = path.join(projectRoot, "dist");
const resourceAttributePattern = /\b(?:src|href)\s*=\s*(["'])(.*?)\1/gi;

async function requireNonEmptyFile(root, relativePath, description) {
  const fullPath = path.join(root, relativePath);
  let fileInfo;
  try {
    fileInfo = await stat(fullPath);
  } catch {
    throw new Error(`Missing required ${description}: ${relativePath}`);
  }

  if (!fileInfo.isFile() || fileInfo.size === 0) {
    throw new Error(`Required ${description} is empty or not a file: ${relativePath}`);
  }

  return fullPath;
}

function localAssetPath(publicRoot, reference) {
  const trimmed = reference.trim();
  if (!trimmed || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(trimmed)) return null;

  const pathPart = trimmed.split(/[?#]/, 1)[0];
  if (!pathPart) return null;

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathPart);
  } catch {
    throw new Error(`Malformed client asset reference in dist/public/index.html: ${reference}`);
  }

  const relativePath = decodedPath.startsWith("/") ? decodedPath.slice(1) : decodedPath;
  const fullPath = path.resolve(publicRoot, relativePath);
  const pathFromPublic = path.relative(publicRoot, fullPath);
  if (pathFromPublic === ".." || pathFromPublic.startsWith(`..${path.sep}`) || path.isAbsolute(pathFromPublic)) {
    throw new Error(`Client asset reference escapes dist/public: ${reference}`);
  }

  return { fullPath, relativePath };
}

export async function checkProductionBundle(distRoot = defaultDistRoot) {
  const resolvedDistRoot = path.resolve(distRoot);
  await requireNonEmptyFile(resolvedDistRoot, "index.js", "production server bundle");
  await requireNonEmptyFile(resolvedDistRoot, "onprem-bootstrap.sql", "on-prem bootstrap SQL");

  const publicRoot = path.join(resolvedDistRoot, "public");
  const indexPath = await requireNonEmptyFile(resolvedDistRoot, "public/index.html", "production client entry");
  const html = await readFile(indexPath, "utf8");
  const assetReferences = [...html.matchAll(resourceAttributePattern)];
  const manifestPath = await requireNonEmptyFile(
    publicRoot,
    ".vite/manifest.json",
    "production client asset manifest",
  );
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch {
    throw new Error("Production client asset manifest is not valid JSON: public/.vite/manifest.json");
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || Object.keys(manifest).length === 0) {
    throw new Error("Production client asset manifest has no entries: public/.vite/manifest.json");
  }

  const requiredAssets = new Set();
  for (const [entryName, entry] of Object.entries(manifest)) {
    if (!entry || typeof entry !== "object" || typeof entry.file !== "string" || !entry.file) {
      throw new Error(`Production client asset manifest entry is missing its output file: ${entryName}`);
    }
    requiredAssets.add(entry.file);
    for (const field of ["css", "assets"]) {
      if (entry[field] === undefined) continue;
      if (!Array.isArray(entry[field]) || entry[field].some(asset => typeof asset !== "string" || !asset)) {
        throw new Error(`Production client asset manifest entry has invalid ${field}: ${entryName}`);
      }
      for (const asset of entry[field]) requiredAssets.add(asset);
    }
  }

  for (const [, , reference] of assetReferences) {
    const asset = localAssetPath(publicRoot, reference);
    if (asset) requiredAssets.add(asset.relativePath);
  }

  for (const reference of requiredAssets) {
    const asset = localAssetPath(publicRoot, reference);
    if (!asset) {
      throw new Error(`Invalid local client asset in production output: ${reference}`);
    }
    try {
      const fileInfo = await stat(asset.fullPath);
      if (!fileInfo.isFile() || fileInfo.size === 0) {
        throw new Error("not a non-empty file");
      }
    } catch {
      throw new Error(
        `Missing required client asset in production output: ${asset.relativePath}`,
      );
    }
  }

  return { checkedAssetCount: requiredAssets.size };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const { checkedAssetCount } = await checkProductionBundle(process.argv[2] ?? defaultDistRoot);
    console.log(`Production bundle check passed (${checkedAssetCount} local client assets checked).`);
  } catch (error) {
    console.error(`Production bundle check failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
