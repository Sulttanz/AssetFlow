// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { devResizeWarningPlugin } from "../scripts/dev-resize-warning-plugin";

describe("early development resize warning guard", () => {
  it("runs before the real overlay script and suppresses only browser delivery warnings", async () => {
    const server = await createServer({
      configFile: false,
      server: { middlewareMode: true },
      plugins: [devResizeWarningPlugin(), runtimeErrorOverlay()],
    });
    try {
      const html = await server.transformIndexHtml("/", "<html><head></head><body></body></html>");
      const guard = html.match(/<script data-assetflow-resize-guard[^>]*>([\s\S]*?)<\/script>/);
      expect(guard).not.toBeNull();
      expect(html.indexOf("data-assetflow-resize-guard")).toBeLessThan(html.indexOf("function sendError"));
      const dom = new JSDOM("", { runScripts: "outside-only" });
      const target = dom.window;
      const overlay = vi.fn();
      const warn = vi.spyOn(target.console, "warn").mockImplementation(() => {});
      try {
        // Run the generated classic script, not a separate copy of its logic.
        target.eval(guard![1]);
        target.addEventListener("error", overlay);
        target.dispatchEvent(new target.ErrorEvent("error", {
          message: "ResizeObserver loop completed with undelivered notifications.",
          cancelable: true,
        }));
        expect(overlay).not.toHaveBeenCalled();
        target.dispatchEvent(new target.ErrorEvent("error", {
          message: "Real error", error: new Error("Application failed"),
        }));
        expect(overlay).toHaveBeenCalledOnce();
      } finally {
        warn.mockRestore();
        dom.window.close();
      }
    } finally {
      await server.close();
    }
  });
});
