import type { Plugin } from "vite";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

/** Install before any module scripts, including the runtime overlay's listener. */
export function devResizeWarningPlugin(): Plugin {
  // Compile source rather than serializing functions: tsx/Vite may insert
  // private name-preservation helpers into Function.toString() output.
  const source = readFileSync("client/src/lib/dev-resize-warning.ts", "utf8");
  const { code } = transformSync(
    `${source.replace(/^export /gm, "")}\ninstallDevResizeWarningHandler(window);`,
    { loader: "ts", format: "iife", target: "es2020", keepNames: false },
  );
  return {
    name: "assetflow-dev-resize-warning",
    apply: "serve",
    transformIndexHtml: {
      order: "post",
      handler: () => [{
        tag: "script",
        attrs: { "data-assetflow-resize-guard": "" },
        injectTo: "head-prepend",
        children: code,
      }],
    },
  };
}
