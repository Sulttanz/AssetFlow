import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkProductionBundle } from "./check-production-bundle.mjs";

async function withBundleFixture(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "production-bundle-check-"));
  const publicAssets = path.join(root, "public", "assets");
  const manifestDirectory = path.join(root, "public", ".vite");
  await mkdir(publicAssets, { recursive: true });
  await mkdir(manifestDirectory, { recursive: true });
  await writeFile(path.join(root, "index.js"), "server bundle");
  await writeFile(path.join(root, "onprem-bootstrap.sql"), "SELECT 1;");
  await writeFile(path.join(publicAssets, "app.js"), "client bundle");
  await writeFile(path.join(publicAssets, "app.css"), "body {}");
  await writeFile(path.join(publicAssets, "lazy-route.js"), "lazy route bundle");
  await writeFile(path.join(root, "public", "index.html"), [
    '<script type="module" src="/assets/app.js"></script>',
    '<link rel="stylesheet" href="/assets/app.css">',
    '<link rel="preconnect" href="https://fonts.example.invalid">',
  ].join("\n"));
  await writeFile(path.join(manifestDirectory, "manifest.json"), JSON.stringify({
    "index.html": { file: "assets/app.js", isEntry: true, css: ["assets/app.css"] },
    "src/pages/lazy-route.tsx": { file: "assets/lazy-route.js", isDynamicEntry: true },
  }));

  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("accepts the server bundle, on-prem bootstrap, and referenced client assets", async () => {
  await withBundleFixture(async root => {
    const result = await checkProductionBundle(root);
    assert.deepEqual(result, { checkedAssetCount: 3 });
  });
});

test("reports a missing production server bundle clearly", async () => {
  await withBundleFixture(async root => {
    await rm(path.join(root, "index.js"));
    await assert.rejects(
      checkProductionBundle(root),
      /Missing required production server bundle: index\.js/,
    );
  });
});

test("reports a missing client entry clearly", async () => {
  await withBundleFixture(async root => {
    await rm(path.join(root, "public", "index.html"));
    await assert.rejects(
      checkProductionBundle(root),
      /Missing required production client entry: public\/index\.html/,
    );
  });
});

test("reports a missing referenced client asset clearly", async () => {
  await withBundleFixture(async root => {
    await rm(path.join(root, "public", "assets", "app.js"));
    await assert.rejects(
      checkProductionBundle(root),
      /Missing required client asset in production output: assets\/app\.js/,
    );
  });
});

test("reports a missing lazy-loaded client asset from the Vite manifest", async () => {
  await withBundleFixture(async root => {
    await rm(path.join(root, "public", "assets", "lazy-route.js"));
    await assert.rejects(
      checkProductionBundle(root),
      /Missing required client asset in production output: assets\/lazy-route\.js/,
    );
  });
});
