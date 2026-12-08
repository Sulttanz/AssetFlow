import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const generator = path.join(projectRoot, "scripts/onprem-pgservice.mjs");

async function generateServiceFile(databaseUrl) {
  const root = await mkdtemp(path.join(os.tmpdir(), "assetflow-pgservice-"));
  const output = path.join(root, "pg_service.conf");
  try {
    const result = spawnSync("node", [generator, output], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: databaseUrl },
    });
    return {
      result,
      content: result.status === 0 ? await readFile(output, "utf8") : "",
      mode: result.status === 0 ? (await stat(output)).mode & 0o777 : undefined,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("writes an unquoted numeric port and valid single-quoted libpq fields", async () => {
  const generated = await generateServiceFile(
    "postgresql://assetflow:pa%27ss%5Cword@db.example:5432/assetflow?sslmode=require&application_name=AssetFlow",
  );
  assert.equal(generated.result.status, 0, generated.result.stderr);
  assert.match(generated.content, /^\[pre_upgrade_backup\]$/m);
  assert.match(generated.content, /^port=5432$/m);
  assert.match(generated.content, /^host='db\.example'$/m);
  assert.match(generated.content, /^dbname='assetflow'$/m);
  assert.match(generated.content, /^user='assetflow'$/m);
  assert.match(generated.content, /^password='pa\\'ss\\\\word'$/m);
  assert.match(generated.content, /^sslmode='require'$/m);
  assert.match(generated.content, /^application_name='AssetFlow'$/m);
  assert.equal(generated.mode, 0o600);
});

test("normalizes quoted whitespace and defaults an empty port to 5432", async () => {
  const quoted = await generateServiceFile(
    "postgresql://assetflow:secret@db.example/assetflow?port=%20%22%205432%20%22%20",
  );
  assert.equal(quoted.result.status, 0, quoted.result.stderr);
  assert.match(quoted.content, /^port=5432$/m);

  const empty = await generateServiceFile(
    "postgresql://assetflow:secret@db.example/assetflow?port=%20%22%22%20",
  );
  assert.equal(empty.result.status, 0, empty.result.stderr);
  assert.match(empty.content, /^port=5432$/m);
});

test("rejects a non-numeric port instead of passing it to pg_dump", async () => {
  const generated = await generateServiceFile(
    "postgresql://assetflow:secret@db.example/assetflow?port=54abc",
  );
  assert.notEqual(generated.result.status, 0);
  assert.match(generated.result.stderr, /expected digits only/);
});
