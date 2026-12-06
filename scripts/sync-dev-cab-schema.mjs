import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { neonConfig, Pool } from "@neondatabase/serverless";
import ws from "ws";
import { assertNoDuplicateChangeEnvironmentStages } from "./change-environment-stage-preflight.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationDirectory = path.join(projectRoot, "migrations");
const migrationLockId = 24761005;
const missingSchemaErrorCodes = new Set(["42P01", "42703"]);
const legacyConcurrentIndexMigrationName = "20261018_cab_assignment_history_lookup_idx.sql";
const changeEnvironmentStageUniquenessMigrationName =
  "20261231_change_environment_stage_uniqueness.sql";

function quoteSchemaIdentifier(identifier) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/i.test(identifier)) {
    throw new Error(`Invalid migration ledger schema name: ${identifier}`);
  }
  return `"${identifier}"`;
}

async function discoverMigrations(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort();
}

function migrationChecksum(sql) {
  return createHash("sha256").update(sql).digest("hex");
}

function quoteIdentifier(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function quotedSqlRegionEnd(sql, startIndex) {
  const character = sql[startIndex];
  if (character === "'" || character === '"') {
    const isEscapeString = character === "'" &&
      /[eE]/.test(sql[startIndex - 1] ?? "") &&
      (startIndex < 2 || !/[a-z0-9_$]/i.test(sql[startIndex - 2]));
    for (let index = startIndex + 1; index < sql.length;) {
      if (isEscapeString && sql[index] === "\\") {
        if (index + 1 >= sql.length) return -1;
        index += 2;
      } else if (sql[index] === character) {
        if (sql[index + 1] === character) {
          index += 2;
        } else {
          return index + 1;
        }
      } else {
        index += 1;
      }
    }
    return -1;
  }

  if (character === "$") {
    const delimiter = sql.slice(startIndex).match(/^\$(?:[a-z_][a-z0-9_]*)?\$/i)?.[0];
    if (!delimiter) return startIndex;
    const closingIndex = sql.indexOf(delimiter, startIndex + delimiter.length);
    return closingIndex < 0 ? -1 : closingIndex + delimiter.length;
  }

  return startIndex;
}

function findMatchingParenthesis(sql, openingIndex) {
  let depth = 0;

  for (let index = openingIndex; index < sql.length; index += 1) {
    const character = sql[index];
    if (character === "'" || character === '"' || character === "$") {
      const quotedEnd = quotedSqlRegionEnd(sql, index);
      if (quotedEnd < 0) return -1;
      if (quotedEnd !== index) {
        index = quotedEnd - 1;
        continue;
      }
    }
    if (character === "(") {
      depth += 1;
    } else if (character === ")" && --depth === 0) {
      return index;
    }
  }
  return -1;
}

function splitTopLevelExpressions(sql) {
  const expressions = [];
  let start = 0;
  let depth = 0;

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    if (character === "'" || character === '"' || character === "$") {
      const quotedEnd = quotedSqlRegionEnd(sql, index);
      if (quotedEnd < 0) return null;
      if (quotedEnd !== index) {
        index = quotedEnd - 1;
        continue;
      }
    }
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth < 0) return null;
    } else if (character === "," && depth === 0) {
      expressions.push(sql.slice(start, index).trim());
      start = index + 1;
    }
  }

  if (depth !== 0) return null;
  expressions.push(sql.slice(start).trim());
  return expressions.every(Boolean) ? expressions : null;
}

function stripOuterParentheses(expression) {
  let result = expression.trim();
  while (result.startsWith("(") && findMatchingParenthesis(result, 0) === result.length - 1) {
    result = result.slice(1, -1).trim();
  }
  return result;
}

function skipWhitespace(sql, index) {
  while (index < sql.length && /\s/.test(sql[index])) index += 1;
  return index;
}

function readSqlIdentifier(sql, startIndex) {
  if (sql[startIndex] === '"') {
    let value = "";
    for (let index = startIndex + 1; index < sql.length;) {
      if (sql[index] === '"') {
        if (sql[index + 1] === '"') {
          value += '"';
          index += 2;
        } else {
          return value ? { value, end: index + 1 } : null;
        }
      } else {
        value += sql[index];
        index += 1;
      }
    }
    return null;
  }

  const identifier = sql.slice(startIndex).match(/^[a-z_][a-z0-9_$]*/i);
  return identifier
    ? { value: identifier[0].toLowerCase(), end: startIndex + identifier[0].length }
    : null;
}

// Compare SQL tokens rather than whitespace or keyword casing. String and
// quoted-identifier contents stay exact so a retry cannot discard a different
// predicate or expression that only looks similar after normalization.
function normalizeSqlExpression(expression) {
  const source = stripOuterParentheses(expression);
  const tokens = [];

  for (let index = 0; index < source.length;) {
    const character = source[index];
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    const isEscapeStringPrefix = /[eE]/.test(character) &&
      source[index + 1] === "'" &&
      (index === 0 || !/[a-z0-9_$]/i.test(source[index - 1]));
    if (isEscapeStringPrefix) {
      const quotedEnd = quotedSqlRegionEnd(source, index + 1);
      if (quotedEnd < 0) return JSON.stringify(tokens);
      tokens.push(source.slice(index, quotedEnd));
      index = quotedEnd;
      continue;
    }
    if (character === "'" || character === '"' || character === "$") {
      const quotedEnd = quotedSqlRegionEnd(source, index);
      if (quotedEnd < 0) return JSON.stringify(tokens);
      if (quotedEnd === index) {
        tokens.push(character);
        index += 1;
      } else {
        tokens.push(source.slice(index, quotedEnd));
        index = quotedEnd;
      }
      continue;
    }
    const identifier = source.slice(index).match(/^[a-z_$][a-z0-9_$]*/i);
    if (identifier) {
      tokens.push(identifier[0].toLowerCase());
      index += identifier[0].length;
      continue;
    }
    const number = source.slice(index).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i);
    if (number) {
      tokens.push(number[0].toLowerCase());
      index += number[0].length;
      continue;
    }
    const operator = source.slice(index).match(/^(?:::|<=|>=|<>|!=|->>|->|#>>|#>|[-+*/<>=~!@#%^&|`?]+)/);
    if (operator) {
      tokens.push(operator[0]);
      index += operator[0].length;
      continue;
    }
    tokens.push(character);
    index += 1;
  }
  return JSON.stringify(tokens);
}

function getConcurrentIndexMigration(sql, name) {
  const optedIntoConcurrentIndex = sql
    .split(/\r?\n/)
    .some((line) => /^\s*--\s*replit:\s*concurrent-index\s*$/i.test(line));
  if (name !== legacyConcurrentIndexMigrationName && !optedIntoConcurrentIndex) return null;

  // The legacy migration is already checksum-recorded in existing workspaces.
  // New migrations opt in with a `-- replit: concurrent-index` comment.
  const executableSql = sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .trim();
  const headerMatch = executableSql.match(
    /^CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s+ON\s+/i,
  );
  let targetIndex = headerMatch?.[0].length ?? -1;
  let schemaName = null;
  let tableName = null;
  if (targetIndex >= 0) {
    const firstIdentifier = readSqlIdentifier(
      executableSql,
      skipWhitespace(executableSql, targetIndex),
    );
    if (firstIdentifier) {
      targetIndex = skipWhitespace(executableSql, firstIdentifier.end);
      if (executableSql[targetIndex] === ".") {
        schemaName = firstIdentifier.value;
        const tableIdentifier = readSqlIdentifier(
          executableSql,
          skipWhitespace(executableSql, targetIndex + 1),
        );
        if (tableIdentifier) {
          tableName = tableIdentifier.value;
          targetIndex = skipWhitespace(executableSql, tableIdentifier.end);
          if (executableSql[targetIndex] === ".") tableName = null;
        }
      } else {
        tableName = firstIdentifier.value;
      }
    }
  }
  const openingIndex = targetIndex >= 0 && executableSql[targetIndex] === "("
    ? targetIndex
    : -1;
  const closingIndex = openingIndex < 0
    ? -1
    : findMatchingParenthesis(executableSql, openingIndex);
  const keys = closingIndex < 0
    ? null
    : splitTopLevelExpressions(executableSql.slice(openingIndex + 1, closingIndex));
  const trailingSql = closingIndex < 0
    ? ""
    : executableSql.slice(closingIndex + 1).trim().replace(/;$/, "").trim();
  const predicateMatch = trailingSql.match(/^WHERE\s+([\s\S]+)$/i);
  const predicate = predicateMatch?.[1]?.trim() ?? null;
  if (
    !headerMatch ||
    !keys ||
    (trailingSql !== "" && !predicateMatch) ||
    (predicateMatch && !predicate)
  ) {
    throw new Error(
      `Migration ${name} opts into concurrent-index execution but is not a supported CREATE INDEX statement with default B-tree keys and an optional WHERE predicate.`,
    );
  }
  return {
    indexName: headerMatch[1].toLowerCase(),
    schemaName,
    tableName,
    relationName: schemaName
      ? `${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)}`
      : quoteIdentifier(tableName),
    keys,
    predicate,
    sql: executableSql.replace(/^CREATE\s+INDEX\s+/i, "CREATE INDEX CONCURRENTLY "),
  };
}

function indexExpressionsMatch(actualKeys, actualPredicate, expected) {
  return actualKeys?.length === expected.keys.length &&
    actualKeys.every((key, index) =>
      normalizeSqlExpression(key) === normalizeSqlExpression(expected.keys[index])) &&
    (actualPredicate == null
      ? expected.predicate == null
      : expected.predicate != null &&
        normalizeSqlExpression(actualPredicate) === normalizeSqlExpression(expected.predicate));
}

async function getPostgresCanonicalIndexExpressions(client, existing, definition) {
  const suffix = randomUUID().replaceAll("-", "");
  const tempTable = `cab_retry_target_${suffix}`;
  const tempIndex = `cab_retry_index_${suffix}`;
  const sourceTable =
    `${quoteIdentifier(existing.schema_name)}.${quoteIdentifier(existing.table_name)}`;

  // Let PostgreSQL resolve casts, operators, and function overloads against
  // the real column types. The temporary table has no rows, and rollback
  // removes both temporary objects without touching the source table.
  await client.query("BEGIN");
  try {
    await client.query(
      `CREATE TEMP TABLE ${quoteIdentifier(tempTable)} ON COMMIT DROP ` +
      `AS SELECT * FROM ${sourceTable} WITH NO DATA`,
    );
    const predicateSql = definition.predicate ? ` WHERE ${definition.predicate}` : "";
    const canonicalIndexSql =
      `CREATE INDEX ${quoteIdentifier(tempIndex)} ON ${quoteIdentifier(tempTable)} ` +
      `(${definition.keys.join(", ")})${predicateSql}`;
    await client.query(canonicalIndexSql);
    const { rows: [canonical] } = await client.query(`
      SELECT ARRAY(
        SELECT pg_get_indexdef(index_info.indexrelid, key.ordinal_position, true)
        FROM pg_index AS index_info
        CROSS JOIN LATERAL generate_series(1, index_info.indnkeyatts) AS key(ordinal_position)
        WHERE index_info.indexrelid = index_class.oid
        ORDER BY key.ordinal_position
      )::text[] AS key_definitions,
      pg_get_expr(index_info.indpred, index_info.indrelid, true) AS predicate
      FROM pg_class AS index_class
      JOIN pg_index AS index_info ON index_info.indexrelid = index_class.oid
      WHERE index_class.relnamespace = pg_my_temp_schema()
        AND index_class.relname = $1
    `, [tempIndex]);
    if (!canonical) {
      throw new Error("PostgreSQL did not return the temporary index definition.");
    }
    return { keys: canonical.key_definitions, predicate: canonical.predicate };
  } finally {
    await client.query("ROLLBACK").catch(() => {});
  }
}

async function prepareConcurrentIndexRetry(client, definition) {
  const { rows: [existing] } = await client.query(`
    SELECT table_namespace.nspname AS schema_name,
      indexed_table.relname AS table_name,
      table_class.relkind AS target_relkind,
      index_class.relkind,
      index_info.indisvalid,
      index_info.indisready,
      index_info.indisunique,
      index_info.indrelid = table_class.oid AS targets_requested_table,
      index_info.indnatts = index_info.indnkeyatts AS has_no_included_columns,
      access_method.amname AS access_method,
      ARRAY(
        SELECT pg_get_indexdef(index_info.indexrelid, key.ordinal_position, true)
        FROM generate_series(1, index_info.indnkeyatts) AS key(ordinal_position)
        ORDER BY key.ordinal_position
      )::text[] AS key_definitions,
      pg_get_expr(index_info.indpred, index_info.indrelid, true) AS predicate
    FROM pg_class AS table_class
    JOIN pg_namespace AS table_namespace ON table_namespace.oid = table_class.relnamespace
    LEFT JOIN pg_class AS index_class
      ON index_class.relnamespace = table_class.relnamespace
     AND index_class.relname = $1
    LEFT JOIN pg_index AS index_info ON index_info.indexrelid = index_class.oid
    LEFT JOIN pg_class AS indexed_table ON indexed_table.oid = index_info.indrelid
    LEFT JOIN pg_am AS access_method ON access_method.oid = index_class.relam
    WHERE table_class.oid = to_regclass($2)
  `, [definition.indexName, definition.relationName]);

  if (!existing) return true;
  if (existing.target_relkind === "p") {
    throw new Error(
      `Cannot run a concurrent-index migration against partitioned parent ${definition.relationName}: ` +
      "PostgreSQL does not support CREATE INDEX CONCURRENTLY on partitioned tables. " +
      "Create matching indexes concurrently on each leaf partition, then create the parent index without CONCURRENTLY.",
    );
  }
  if (existing.relkind == null) return true;

  const matchesIndexShape =
    existing.relkind === "i" &&
    existing.targets_requested_table === true &&
    existing.indisunique === false &&
    existing.has_no_included_columns === true &&
    existing.access_method === "btree";
  let expressionsMatch = matchesIndexShape &&
    indexExpressionsMatch(existing.key_definitions, existing.predicate, definition);
  if (matchesIndexShape && !expressionsMatch) {
    const canonicalExpected = await getPostgresCanonicalIndexExpressions(
      client,
      existing,
      definition,
    );
    expressionsMatch = indexExpressionsMatch(
      existing.key_definitions,
      existing.predicate,
      canonicalExpected,
    );
  }
  const matchesDefinition = matchesIndexShape && expressionsMatch;
  if (!matchesDefinition) {
    const relationKind = {
      r: "table",
      p: "partitioned table",
      v: "view",
      m: "materialized view",
      f: "foreign table",
      S: "sequence",
    }[existing.relkind];
    if (existing.relkind !== "i") {
      throw new Error(
        `Relation ${existing.schema_name}.${definition.indexName} exists as a ${relationKind ?? `database object (relkind ${existing.relkind})`}, not an index. ` +
        "Rename the conflicting object or choose a different migration index name before rerunning; no changes were applied.",
      );
    }
    throw new Error(
      `Index ${existing.schema_name}.${definition.indexName} exists with a different table or definition; refusing to replace it. Found ${JSON.stringify({
        relkind: existing.relkind,
        tableName: existing.table_name,
        indisunique: existing.indisunique,
        hasNoIncludedColumns: existing.has_no_included_columns,
        accessMethod: existing.access_method,
        keyDefinitions: existing.key_definitions,
        predicate: existing.predicate,
      })}; expected ${JSON.stringify({
        relkind: "i",
        tableName: definition.tableName,
        indisunique: false,
        hasNoIncludedColumns: true,
        accessMethod: "btree",
        keyDefinitions: definition.keys,
        predicate: definition.predicate,
      })}.`,
    );
  }

  if (existing.indisvalid && existing.indisready) return false;

  await client.query(
    `DROP INDEX CONCURRENTLY IF EXISTS ${quoteIdentifier(existing.schema_name)}.${quoteIdentifier(definition.indexName)}`,
  );
  return true;
}

function assertMigrationHasNoTransactionWrapper(sql, name) {
  const executableLines = sql
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("--"));
  const firstLine = executableLines[0] ?? "";
  const lastLine = executableLines.at(-1) ?? "";

  if (/^(BEGIN|START TRANSACTION)\s*;?$/i.test(firstLine) ||
      /^(COMMIT|END|ROLLBACK)\s*;?$/i.test(lastLine)) {
    throw new Error(
      `Migration ${name} must not include BEGIN/COMMIT; each migration is run in its own transaction.`,
    );
  }
}

async function assertCabApprovalIdentityRecoverable(client) {
  const { rows: [columnInfo] } = await client.query(`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'change_approvals'
        AND column_name = 'original_approver_id'
    ) AS has_original_approver_id
  `);
  const hasOriginalId = columnInfo?.has_original_approver_id === true;
  const identityMissingPredicate = hasOriginalId
    ? "COALESCE(a.original_approver_id, a.approver_id) IS NULL"
    : "(a.approver_id IS NULL OR u.id IS NULL)";
  const { rows: [result] } = await client.query(`
    SELECT string_agg(a.id, ', ' ORDER BY a.id) AS affected_approval_ids
    FROM change_approvals AS a
    LEFT JOIN users AS u ON u.id = a.approver_id
    WHERE ${identityMissingPredicate}
  `);
  if (result?.affected_approval_ids) {
    throw new Error(
      `Cannot safely upgrade CAB approval history: approval row(s) ${result.affected_approval_ids} have no recoverable approver identity. Restore each original approver ID from an authoritative audit record or backup, then rerun the migration; do not delete or recreate the approval decision.`,
    );
  }
}

/**
 * Apply every discovered SQL migration in filename order. The caller owns the
 * connection so this runner can be tested without a live database.
 */
export async function applyDevSqlMigrations(
  client,
  {
    directory = migrationDirectory,
    deferMissingSchema = false,
    ledgerSchema = "replit_workspace_setup",
  } = {},
) {
  const quotedLedgerSchema = quoteSchemaIdentifier(ledgerSchema);
  const migrationLedger = `${quotedLedgerSchema}.sql_migrations`;
  const migrations = await discoverMigrations(directory);
  const result = { applied: [], alreadyApplied: [], deferred: null };

  await client.query(`SELECT pg_advisory_lock(${migrationLockId})`);
  try {
    // Keep setup bookkeeping outside the app schema so Drizzle's schema push
    // does not interpret it as an application table to remove.
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${quotedLedgerSchema}`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${migrationLedger} (
        migration_name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    for (const name of migrations) {
      const sql = await readFile(path.join(directory, name), "utf8");
      assertMigrationHasNoTransactionWrapper(sql, name);
      const checksum = migrationChecksum(sql);
      const concurrentIndex = getConcurrentIndexMigration(sql, name);

      if (concurrentIndex) {
        try {
          const { rows: [existing] } = await client.query(
            `SELECT checksum FROM ${migrationLedger} WHERE migration_name = $1`,
            [name],
          );
          if (existing) {
            if (existing.checksum !== checksum) {
              throw new Error(
                `Migration ${name} changed after it was recorded; add a new migration instead of editing an applied file.`,
              );
            }
            const indexNeedsCreation = await prepareConcurrentIndexRetry(client, concurrentIndex);
            if (indexNeedsCreation) {
              await client.query(concurrentIndex.sql);
            }
            result.alreadyApplied.push(name);
            continue;
          }

          await prepareConcurrentIndexRetry(client, concurrentIndex);
          await client.query(concurrentIndex.sql);
          await client.query("BEGIN");
          try {
            await client.query(
              `INSERT INTO ${migrationLedger} (migration_name, checksum) VALUES ($1, $2)`,
              [name, checksum],
            );
            await client.query("COMMIT");
          } catch (error) {
            await client.query("ROLLBACK").catch(() => {});
            throw error;
          }
          result.applied.push(name);
        } catch (error) {
          if (deferMissingSchema && missingSchemaErrorCodes.has(error?.code)) {
            result.deferred = name;
            break;
          }
          throw new Error(`Failed to apply SQL migration ${name}: ${error.message}`, {
            cause: error,
          });
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        const { rows: [existing] } = await client.query(
          `SELECT checksum FROM ${migrationLedger} WHERE migration_name = $1`,
          [name],
        );

        if (existing) {
          if (existing.checksum !== checksum) {
            throw new Error(
              `Migration ${name} changed after it was recorded; add a new migration instead of editing an applied file.`,
            );
          }
          await client.query("COMMIT");
          result.alreadyApplied.push(name);
          continue;
        }

        if (name === "20260929_preserve_cab_approval_history.sql") {
          await assertCabApprovalIdentityRecoverable(client);
        }
        if (name === changeEnvironmentStageUniquenessMigrationName) {
          await assertNoDuplicateChangeEnvironmentStages(client);
        }
        await client.query(sql);
        await client.query(
          `INSERT INTO ${migrationLedger} (migration_name, checksum) VALUES ($1, $2)`,
          [name, checksum],
        );
        await client.query("COMMIT");
        result.applied.push(name);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        if (deferMissingSchema && missingSchemaErrorCodes.has(error?.code)) {
          result.deferred = name;
          break;
        }
        throw new Error(`Failed to apply SQL migration ${name}: ${error.message}`, {
          cause: error,
        });
      }
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${migrationLockId})`);
  }

  return result;
}

async function main() {
  if (process.env.NODE_ENV !== "development") {
    throw new Error("Development SQL migrations are limited to NODE_ENV=development.");
  }
  if (!process.env.REPLIT_DEV_DOMAIN || process.env.REPLIT_DEPLOYMENT) {
    throw new Error("Development SQL migrations are limited to a Replit development workspace.");
  }
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--defer-missing-schema")) {
    throw new Error("Usage: node scripts/sync-dev-cab-schema.mjs [--defer-missing-schema]");
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for development SQL migrations.");
  }

  neonConfig.webSocketConstructor = ws;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let client;

  try {
    client = await pool.connect();
    const result = await applyDevSqlMigrations(client, {
      deferMissingSchema: args.includes("--defer-missing-schema"),
    });
    console.log(`Development SQL migrations applied: ${result.applied.length}`);
    console.log(`Development SQL migrations already applied: ${result.alreadyApplied.length}`);
    if (result.deferred) {
      console.log(`Deferred ${result.deferred} and later migrations until the schema is available.`);
    }
  } finally {
    client?.release();
    await pool.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("Development SQL migration sync failed:", error.message);
    process.exitCode = 1;
  });
}