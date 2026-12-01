import { createHash, timingSafeEqual } from "node:crypto";

export function matchesEvidenceDigest(contents: Buffer, expectedDigest: string | null): boolean {
  if (!expectedDigest || !/^[a-f0-9]{64}$/.test(expectedDigest)) return false;
  return timingSafeEqual(createHash("sha256").update(contents).digest(), Buffer.from(expectedDigest, "hex"));
}
