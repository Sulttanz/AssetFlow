import { availableParallelism } from "node:os";

// Keep the same policy for direct Vitest commands and the isolated full runner.
// Do not use VITEST_MAX_WORKERS here: Vitest gives that built-in environment
// variable precedence over even an explicit CLI --maxWorkers override.
export function resolveVitestMaxWorkers(value, cpus = availableParallelism()) {
  if (value === undefined) return Math.min(2, Math.max(1, cpus));
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error("TEST_MAX_WORKERS must be a positive whole number (for example, 1 or 2).");
  }
  return Number(value);
}
