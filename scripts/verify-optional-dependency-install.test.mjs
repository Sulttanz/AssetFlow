import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { platformAllows, verifyOptionalInstall } from "./verify-optional-dependency-install.mjs";

describe("platform-aware optional dependency install check", () => {
  it("honors platform allowlists and exclusions", () => {
    assert.equal(platformAllows(["linux", "darwin"], "linux"), true);
    assert.equal(platformAllows(["linux", "darwin"], "win32"), false);
    assert.equal(platformAllows(["!win32"], "linux"), true);
    assert.equal(platformAllows(["!win32"], "win32"), false);
    assert.equal(platformAllows(undefined, "win32"), true);
  });

  it("accepts matching packages and skips incompatible platform packages", () => {
    const result = verifyOptionalInstall(
      {
        "": { optionalDependencies: { bufferutil: "^4.0.8" } },
        "node_modules/bufferutil": { version: "4.0.8", optional: true },
        "node_modules/@esbuild/linux-x64": {
          version: "0.25.12",
          optional: true,
          os: ["linux"],
          cpu: ["x64"],
        },
        "node_modules/@esbuild/win32-x64": {
          version: "0.25.12",
          optional: true,
          os: ["win32"],
          cpu: ["x64"],
        },
        "node_modules/@optional/node22-only": {
          version: "1.0.0",
          optional: true,
          os: ["linux"],
          cpu: ["x64"],
          engines: { node: ">=22" },
        },
      },
      {
        "node_modules/bufferutil": { version: "4.0.8" },
        "node_modules/@esbuild/linux-x64": { version: "0.25.12" },
      },
      "linux",
      "x64",
    );

    assert.deepEqual(result, { checked: 4, installed: 2, skipped: 2 });
  });

  it("rejects missing, unexpected, or mismatched optional packages", () => {
    const lockPackages = {
      "": { optionalDependencies: { bufferutil: "^4.0.8" } },
      "node_modules/bufferutil": { version: "4.0.8", optional: true },
      "node_modules/@esbuild/win32-x64": {
        version: "0.25.12",
        optional: true,
        os: ["win32"],
        cpu: ["x64"],
      },
    };

    assert.throws(
      () => verifyOptionalInstall(lockPackages, {}, "linux", "x64"),
      /bufferutil@4\.0\.8 should be installed/,
    );
    assert.throws(
      () => verifyOptionalInstall(
        lockPackages,
        {
          "node_modules/bufferutil": { version: "4.0.8" },
          "node_modules/@esbuild/win32-x64": { version: "0.25.12" },
        },
        "linux",
        "x64",
      ),
      /should be skipped/,
    );
    assert.throws(
      () => verifyOptionalInstall(
        lockPackages,
        { "node_modules/bufferutil": { version: "4.0.7" } },
        "linux",
        "x64",
      ),
      /package-lock\.json requires 4\.0\.8/,
    );
  });
});
