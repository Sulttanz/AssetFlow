import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { resolveVitestMaxWorkers } from "./scripts/vitest-workers.mjs";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "client/src"),
      "@shared": path.resolve(import.meta.dirname, "shared"),
    },
  },
  test: {
    environment: "jsdom",
    include: ["client/src/**/*.test.{ts,tsx}", "server/**/*.test.ts"],
    restoreMocks: true,
    maxWorkers: resolveVitestMaxWorkers(process.env.TEST_MAX_WORKERS),
  },
});