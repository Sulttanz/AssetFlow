import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const localReferencePrefix = "assetflow-local://v1/";

function decodeLocalReference(reference: string): string {
  const encoded = reference.slice(localReferencePrefix.length);
  const decoded = Buffer.from(encoded, "base64url").toString("utf8");
  if (!decoded || !isAbsolute(decoded) || resolve(decoded) !== decoded) {
    throw new Error("Invalid local backup evidence reference");
  }
  return decoded;
}

function isInside(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot !== "" && pathFromRoot !== ".." &&
    !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot);
}

/** Resolve only existing backup evidence files contained in explicitly trusted evidence roots. */
export async function resolveBackupEvidenceSourcePath(filePath: string, evidenceRoots: string[]): Promise<string> {
  const referencedPath = filePath.startsWith(localReferencePrefix)
    ? decodeLocalReference(filePath)
    : isAbsolute(filePath) ? filePath : resolve(process.cwd(), filePath);
  const actualFile = await realpath(referencedPath);
  const actualRoots: string[] = [];
  for (const root of evidenceRoots) {
    try {
      actualRoots.push(await realpath(resolve(root)));
    } catch {
      // A missing candidate root cannot authorize a source file.
    }
  }
  if (!actualRoots.some(root => isInside(root, actualFile))) {
    throw new Error("Legacy file is outside the configured backup evidence directories");
  }
  return actualFile;
}
