import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("development frontend error recovery", () => {
  it("protects every lazy application page with the shared recovery wrapper", () => {
    const source = readFileSync("client/src/App.tsx", "utf8");
    expect(source).toContain("createRecoverableLazyRoute as lazy");
    expect(source).not.toMatch(/import\s*\{[^}]*\blazy\b[^}]*\}\s*from\s*["']react["']/);
  });

  it("uses Vite's nonfatal logger instead of exiting the backend on transform errors", () => {
    const source = readFileSync("server/vite.ts", "utf8");
    expect(source).toMatch(/customLogger:\s*viteLogger/);
    expect(source).not.toMatch(/process\.exit\s*\(/);
  });

  it("keeps live optimized modules outside the directory replaced by dependency installs", () => {
    const config = readFileSync("vite.config.ts", "utf8");
    expect(config).toContain('cacheDir: path.resolve(import.meta.dirname, "generated-artifacts/vite-cache")');
    expect(config).not.toMatch(/cacheDir:[^\n]*node_modules/);
    // Replit's preview proxy 404s module URLs that pass through dot-directories.
    expect(config).not.toMatch(/cacheDir:[^\n]*["/]\.[^/"]/);
    for (const ignore of [".gitignore", ".replitignore"]) {
      expect(readFileSync(ignore, "utf8")).toContain("/generated-artifacts/");
    }
    // Tests must not reuse or clear the running application's optimizer.
    expect(readFileSync("vitest.config.ts", "utf8")).not.toContain("generated-artifacts/vite-cache");
  });

  it("resolves a single React runtime and optimizes it before lazy pages load", () => {
    const config = readFileSync("vite.config.ts", "utf8");
    expect(config).toContain('dedupe: ["react", "react-dom"]');
    const optimization = config.match(/optimizeDeps:\s*\{([\s\S]*?)\n  \}/)?.[1] ?? "";
    for (const dependency of ["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query"]) {
      expect(optimization).toContain(`"${dependency}"`);
    }
  });
});
