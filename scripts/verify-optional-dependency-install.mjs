import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";

export function platformAllows(constraint, value) {
  if (!constraint?.length) return true;

  const excludedValues = constraint
    .filter(item => item.startsWith("!"))
    .map(item => item.slice(1));
  if (excludedValues.includes(value)) return false;

  const includedValues = constraint.filter(item => !item.startsWith("!"));
  return includedValues.length === 0 || includedValues.includes(value);
}

export function verifyOptionalInstall(lockPackages, installedPackages, platform, arch, nodeVersion = process.version) {
  const packagePaths = new Set(
    Object.keys(lockPackages[""]?.optionalDependencies ?? {}).map(name => `node_modules/${name}`),
  );

  for (const [packagePath, metadata] of Object.entries(lockPackages)) {
    if (metadata.optional && (metadata.os?.length || metadata.cpu?.length)) {
      packagePaths.add(packagePath);
    }
  }

  const errors = [];
  let installedCount = 0;
  let skippedCount = 0;
  for (const packagePath of packagePaths) {
    const lockedPackage = lockPackages[packagePath];
    if (!lockedPackage) {
      errors.push(`${packagePath} is declared optional but has no lockfile entry.`);
      continue;
    }

    const compatible = platformAllows(lockedPackage.os, platform)
      && platformAllows(lockedPackage.cpu, arch)
      && (!lockedPackage.engines?.node || semver.satisfies(nodeVersion, lockedPackage.engines.node));
    const installedPackage = installedPackages[packagePath];

    if (compatible && !installedPackage) {
      errors.push(`${packagePath}@${lockedPackage.version} should be installed on ${platform}/${arch}, but is missing.`);
      continue;
    }
    if (!compatible && installedPackage) {
      errors.push(`${packagePath}@${installedPackage.version} should be skipped on ${platform}/${arch}.`);
      continue;
    }
    if (compatible && installedPackage.version !== lockedPackage.version) {
      errors.push(
        `${packagePath} is ${installedPackage.version}, but package-lock.json requires ${lockedPackage.version}.`,
      );
      continue;
    }

    if (compatible) installedCount += 1;
    else skippedCount += 1;
  }

  if (errors.length) {
    throw new Error(`Optional dependency install check failed:\n- ${errors.join("\n- ")}`);
  }

  return { checked: packagePaths.size, installed: installedCount, skipped: skippedCount };
}

async function main() {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const packageLock = JSON.parse(await readFile(path.join(projectRoot, "package-lock.json"), "utf8"));
  const installedLockPath = path.join(projectRoot, "node_modules/.package-lock.json");
  const installedLock = JSON.parse(await readFile(installedLockPath, "utf8"));
  const result = verifyOptionalInstall(
    packageLock.packages,
    installedLock.packages,
    process.platform,
    process.arch,
    process.version,
  );

  console.log(
    `Optional dependencies verified for ${process.platform}/${process.arch}: ` +
    `${result.installed} installed, ${result.skipped} skipped as incompatible (${result.checked} checked).`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
