import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${process.cwd()}/client/src/index.css`, "utf8");
const app = readFileSync(`${process.cwd()}/client/src/App.tsx`, "utf8");
const sidebar = readFileSync(`${process.cwd()}/client/src/components/layout/sidebar.tsx`, "utf8");
const dashboard = readFileSync(`${process.cwd()}/client/src/pages/dashboard.tsx`, "utf8");
const kpis = readFileSync(`${process.cwd()}/client/src/pages/kpis.tsx`, "utf8");

describe("protected app shell scrolling contract", () => {
  it("locks the desktop shell and gives the sidebar and workspace separate scroll ownership", () => {
    expect(css).toMatch(/@media\s*\(min-width:\s*768px\)\s*\{[\s\S]*?\.app-workspace\s*\{[^}]*height:\s*100dvh;[^}]*overflow:\s*hidden;/);
    expect(css).toMatch(/\.app-workspace\s*>\s*\[data-testid="sidebar"\]\s*\{[^}]*height:\s*100%;[^}]*overflow:\s*hidden;/);
    expect(css).toMatch(/\.app-workspace\s*>\s*\.app-content\s*\{[^}]*height:\s*100%;[^}]*overflow-y:\s*auto;/);
    expect(css).toContain("overscroll-behavior-y: contain");
    expect(app).toContain('<Sidebar />');
    expect(app).toContain('className="app-content min-w-0 flex-1 overflow-auto pt-14 md:pt-0"');
    expect(app).toContain('data-scroll-container');
  });

  it("restores natural document scrolling on mobile and avoids nested dashboard scroll panes", () => {
    expect(css).toMatch(/@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*?\.app-workspace\s*\{[^}]*height:\s*auto;[^}]*overflow-x:\s*clip;[^}]*overflow-y:\s*visible;/);
    expect(css).toMatch(/\.app-workspace\s*>\s*\.app-content\s*\{[^}]*height:\s*auto;[^}]*overflow:\s*visible;/);
    expect(dashboard).not.toMatch(/className="[^"]*executive-dashboard[^"]*overflow-y-auto/);
    expect(kpis).not.toMatch(/className="[^"]*kpi-dashboard[^"]*overflow-y-auto/);
    expect(sidebar).toContain('<Sheet open={mobileOpen} onOpenChange={setMobileOpen}>');
  });
});
