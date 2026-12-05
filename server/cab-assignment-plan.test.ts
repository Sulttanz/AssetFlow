// @vitest-environment node
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool, type PoolClient } from "pg";
import { getTableConfig } from "drizzle-orm/pg-core";
import { changeApprovals } from "@shared/schema";

const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl);
const cabAssignmentBenchmarkEnabled = process.env.RUN_CAB_ASSIGNMENT_BENCHMARK === "1";
const cabAssignmentWriteBenchmarkEnabled =
  process.env.RUN_CAB_ASSIGNMENT_WRITE_BENCHMARK === "1";
const cabAssignmentConcurrentBenchmarkEnabled =
  process.env.RUN_CAB_ASSIGNMENT_CONCURRENT_BENCHMARK === "1";

async function createCabAssignmentPlannerPools(
  databaseUrl: string,
  schema: string,
  initialize: (plannerPool: Pool) => Promise<void>,
  createPool: (connectionString: string) => Pool = connectionString =>
    new Pool({ connectionString }),
): Promise<{ plannerPool: Pool; cleanup: () => Promise<void> }> {
  const setupPool = createPool(databaseUrl);
  let plannerPool: Pool | undefined;
  let schemaCreated = false;

  const cleanup = async () => {
    try {
      await plannerPool?.end();
    } finally {
      try {
        if (schemaCreated) await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await setupPool.end();
      }
    }
  };

  try {
    await setupPool.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;

    const isolatedUrl = new URL(databaseUrl);
    isolatedUrl.searchParams.set("options", `-c search_path=${schema}`);
    plannerPool = createPool(isolatedUrl.toString());
    await initialize(plannerPool);

    return { plannerPool, cleanup };
  } catch (error) {
    try {
      await cleanup();
    } catch {
      // Preserve the setup failure; cleanup still attempts to close both pools.
    }
    throw error;
  }
}

describe("CAB assignment history lookup index", () => {
  const schema = `cab_assignment_plan_${randomUUID().replaceAll("-", "")}`;
  const databaseUrl = testDatabaseUrl;
  let plannerPool: Pool | undefined;

  beforeAll(async () => {
    if (!databaseIntegrationEnabled) return;
    if (!databaseUrl) throw new Error("VITEST_TEST_DATABASE_URL is required for the CAB assignment planner test");
    const resources = await createCabAssignmentPlannerPools(databaseUrl, schema, async plannerPool => {
      const plannerClient = await plannerPool.connect();
      try {
        const schemaResult = await plannerClient.query<{ active_schema: string | null }>(
          "SELECT current_schema() AS active_schema",
        );
        const activeSchema = schemaResult.rows[0]?.active_schema;
        if (activeSchema !== schema) {
          throw new Error(
            `CAB assignment planner test expected schema "${schema}", but the connection uses "${activeSchema ?? "NULL"}"`,
          );
        }

        await plannerClient.query(`
          CREATE TABLE change_approvals (
            id varchar PRIMARY KEY,
            change_id varchar NOT NULL,
            original_approver_id varchar NOT NULL,
            removed_at timestamp
          );
          INSERT INTO change_approvals (id, change_id, original_approver_id, removed_at)
          SELECT
            'approval-' || approval_no,
            'change-1',
            'approver-' || approval_no,
            CASE WHEN approval_no % 19 = 0 THEN now() ELSE NULL END
          FROM generate_series(1, 60000) AS approval_rows(approval_no);
          -- Historical duplicate assignments must remain legal and searchable.
          INSERT INTO change_approvals (id, change_id, original_approver_id, removed_at)
          VALUES ('historical-duplicate', 'change-1', 'approver-59999', now());
        `);

        const migration = await readFile(
          new URL("../migrations/onprem/20261110_cab_assignment_history_lookup_idx.sql", import.meta.url),
          "utf8",
        );
        await plannerClient.query(migration);
        await plannerClient.query("ANALYZE change_approvals");
      } finally {
        plannerClient.release();
      }
    });
    plannerPool = resources.plannerPool;
    cleanupPools = resources.cleanup;
  });

  let cleanupPools: (() => Promise<void>) | undefined;

  afterAll(async () => {
    await cleanupPools?.();
  });

  it("closes both pools and removes the schema when setup fails", async () => {
    const schema = "cab_assignment_plan_setup_failure";
    const setupQueries: string[] = [];
    const setupEnd = vi.fn(async () => undefined);
    const plannerEnd = vi.fn(async () => undefined);
    const clientRelease = vi.fn();
    const setupPool = {
      query: vi.fn(async (sql: string) => {
        setupQueries.push(sql);
        return { rows: [], rowCount: 0 };
      }),
      end: setupEnd,
    } as unknown as Pool;
    const plannerPool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async () => {
          throw new Error("simulated setup failure");
        }),
        release: clientRelease,
      })),
      end: plannerEnd,
    } as unknown as Pool;
    const createPool = vi.fn()
      .mockReturnValueOnce(setupPool)
      .mockReturnValueOnce(plannerPool);

    await expect(createCabAssignmentPlannerPools(
      "postgres://test.invalid/database",
      schema,
      async pool => {
        const client = await pool.connect();
        try {
          await client.query("SIMULATE SETUP FAILURE");
        } finally {
          client.release();
        }
      },
      createPool,
    )).rejects.toThrow("simulated setup failure");

    expect(setupEnd).toHaveBeenCalledOnce();
    expect(plannerEnd).toHaveBeenCalledOnce();
    expect(clientRelease).toHaveBeenCalledOnce();
    expect(setupQueries).toEqual([
      `CREATE SCHEMA "${schema}"`,
      `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
    ]);
  });

  it("closes the setup pool without dropping a schema when CREATE SCHEMA fails", async () => {
    const schema = "cab_assignment_plan_create_schema_failure";
    const setupQueries: string[] = [];
    const setupEnd = vi.fn(async () => undefined);
    const setupPool = {
      query: vi.fn(async (sql: string) => {
        setupQueries.push(sql);
        throw new Error("simulated schema creation failure");
      }),
      end: setupEnd,
    } as unknown as Pool;
    const createPool = vi.fn().mockReturnValue(setupPool);
    const initialize = vi.fn(async () => undefined);

    await expect(createCabAssignmentPlannerPools(
      "postgres://test.invalid/database",
      schema,
      initialize,
      createPool,
    )).rejects.toThrow("simulated schema creation failure");

    expect(setupEnd).toHaveBeenCalledOnce();
    expect(setupQueries).toEqual([`CREATE SCHEMA "${schema}"`]);
    expect(createPool).toHaveBeenCalledOnce();
    expect(initialize).not.toHaveBeenCalled();
  });

  it("preserves the setup error when schema cleanup fails and closes both pools", async () => {
    const schema = "cab_assignment_plan_cleanup_failure";
    const setupFailure = new Error("simulated setup failure");
    const setupQueries: string[] = [];
    const setupEnd = vi.fn(async () => undefined);
    const plannerEnd = vi.fn(async () => undefined);
    const clientRelease = vi.fn();
    const setupPool = {
      query: vi.fn(async (sql: string) => {
        setupQueries.push(sql);
        if (sql.startsWith("DROP SCHEMA")) throw new Error("simulated schema drop failure");
        return { rows: [], rowCount: 0 };
      }),
      end: setupEnd,
    } as unknown as Pool;
    const plannerPool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async () => { throw setupFailure; }),
        release: clientRelease,
      })),
      end: plannerEnd,
    } as unknown as Pool;
    const createPool = vi.fn()
      .mockReturnValueOnce(setupPool)
      .mockReturnValueOnce(plannerPool);

    await expect(createCabAssignmentPlannerPools(
      "postgres://test.invalid/database",
      schema,
      async pool => {
        const client = await pool.connect();
        try {
          await client.query("SIMULATE SETUP FAILURE");
        } finally {
          client.release();
        }
      },
      createPool,
    )).rejects.toBe(setupFailure);

    expect(setupEnd).toHaveBeenCalledOnce();
    expect(plannerEnd).toHaveBeenCalledOnce();
    expect(clientRelease).toHaveBeenCalledOnce();
    expect(setupQueries).toEqual([
      `CREATE SCHEMA "${schema}"`,
      `DROP SCHEMA IF EXISTS "${schema}" CASCADE`,
    ]);
  });

  it("declares a non-unique index matching serialized assignment history lookups", () => {
    const index = getTableConfig(changeApprovals).indexes.find(
      candidate => candidate.config.name === "change_approvals_change_original_approver_idx",
    );
    expect(index).toBeDefined();
    expect(index!.config.columns.map(column => column.name)).toEqual([
      "change_id",
      "original_approver_id",
    ]);
    expect(index!.config.unique).toBe(false);
  });

  it.skipIf(!databaseIntegrationEnabled)("uses the index and preserves duplicate historical assignment rows", async () => {
    if (!plannerPool) throw new Error("CAB assignment planner database was not initialized");

    const history = await plannerPool.query(
      `SELECT removed_at
       FROM change_approvals
       WHERE change_id = $1 AND original_approver_id = $2`,
      ["change-1", "approver-59999"],
    );
    expect(history.rows).toHaveLength(2);

    const result = await plannerPool.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
       SELECT removed_at
       FROM change_approvals
       WHERE change_id = $1 AND original_approver_id = $2`,
      ["change-1", "approver-59999"],
    );
    const json = result.rows[0]?.["QUERY PLAN"] as unknown;
    const [plan] = typeof json === "string"
      ? JSON.parse(json) as { Plan: PlanNode }[]
      : json as { Plan: PlanNode }[];
    const nodes = flattenPlan(plan.Plan);
    expect(nodes.some(node =>
      node["Index Name"] === "change_approvals_change_original_approver_idx" &&
      node["Node Type"] === "Index Scan" &&
      String(node["Index Cond"]).includes("change_id") &&
      String(node["Index Cond"]).includes("original_approver_id"),
    )).toBe(true);

    const indexDetails = await plannerPool.query(`
      SELECT
        index_info.indisunique AS is_unique,
        index_info.indisvalid AS is_valid,
        pg_get_indexdef(index_info.indexrelid) AS definition
      FROM pg_index AS index_info
      JOIN pg_class AS index_class ON index_class.oid = index_info.indexrelid
      JOIN pg_namespace AS index_namespace ON index_namespace.oid = index_class.relnamespace
      WHERE index_class.relname = $1 AND index_namespace.nspname = $2
    `, ["change_approvals_change_original_approver_idx", schema]);
    expect(indexDetails.rows).toHaveLength(1);
    expect(indexDetails.rows[0].is_unique).toBe(false);
    expect(indexDetails.rows[0].is_valid).toBe(true);
    expect(indexDetails.rows[0].definition).toContain("(change_id, original_approver_id)");
  });

  if (cabAssignmentBenchmarkEnabled) {
    it.skipIf(!databaseIntegrationEnabled)(
      "benchmarks assignment lookups with and without the composite index",
      async () => {
        if (!plannerPool) throw new Error("CAB assignment benchmark database was not initialized");

        const client = await plannerPool.connect();
        try {
          await client.query("SET max_parallel_workers_per_gather = 0");

          const historySizes = [8_000, 64_000, 450_000];
          const lookupRounds = 25;
          const report: {
            distribution: "spread" | "concentrated" | "dominant-pair";
            historySize: number;
            matchingRows: number;
            indexBytes: number;
            withIndex: { medianMsPerLookup: number; totalElapsedMs: number };
            withoutIndex: { medianMsPerLookup: number; totalElapsedMs: number };
          }[] = [];

          for (const historySize of historySizes) {
            for (const distribution of ["spread", "concentrated", "dominant-pair"] as const) {
              const withIndexTable = "cab_assignment_benchmark_with_index";
              const withoutIndexTable = "cab_assignment_benchmark_without_index";
              await client.query(`
                DROP TABLE IF EXISTS ${withIndexTable}, ${withoutIndexTable};
                CREATE TABLE ${withIndexTable} (
                  id varchar NOT NULL,
                  change_id varchar NOT NULL,
                  original_approver_id varchar NOT NULL,
                  removed_at timestamp
                );
                CREATE TABLE ${withoutIndexTable} (
                  id varchar NOT NULL,
                  change_id varchar NOT NULL,
                  original_approver_id varchar NOT NULL,
                  removed_at timestamp
                );
              `);

              for (const table of [withIndexTable, withoutIndexTable]) {
                await client.query(`
                  INSERT INTO ${table} (id, change_id, original_approver_id, removed_at)
                  SELECT
                    'approval-' || approval_no,
                    CASE
                      WHEN $2 = 'dominant-pair' AND approval_no <= ($1::int / 100)
                        THEN 'change-1'
                      WHEN $2 = 'concentrated' AND approval_no <= (($1::int * 9) / 10)
                        THEN 'change-1'
                      WHEN $2 = 'concentrated'
                        THEN 'change-' || ((((approval_no - (($1::int * 9) / 10) - 1) / 4) + 2))
                      ELSE 'change-' || (((approval_no - 1) / 4) + 1)
                    END,
                    CASE
                      WHEN $2 = 'dominant-pair' AND approval_no <= ($1::int / 100)
                        THEN 'approver-1'
                      ELSE 'approver-' || (approval_no % 256)
                    END,
                    CASE WHEN approval_no % 19 = 0 THEN TIMESTAMP '2026-01-01 00:00:00' ELSE NULL END
                  FROM generate_series(1, $1::int) AS approval_rows(approval_no);
                `, [historySize, distribution]);
              }

              const changeId = distribution === "spread"
                ? `change-${Math.ceil(historySize / 4)}`
                : "change-1";
              const approverId = distribution === "spread"
                ? `approver-${historySize % 256}`
                : "approver-1";
              const duplicateBaseId = distribution === "spread"
                ? `approval-${historySize}`
                : "approval-1";

              // Keep duplicate historical assignments legal and searchable for every distribution.
              for (const table of [withIndexTable, withoutIndexTable]) {
                await client.query(`
                  INSERT INTO ${table} (id, change_id, original_approver_id, removed_at)
                  VALUES ('historical-duplicate', $1, $2, TIMESTAMP '2026-01-01 00:00:00')
                `, [changeId, approverId]);
              }

              await client.query(`
                CREATE INDEX cab_assignment_benchmark_lookup_idx
                  ON ${withIndexTable} (change_id, original_approver_id);
                ANALYZE ${withIndexTable};
                ANALYZE ${withoutIndexTable};
              `);

              const lookupSql = (table: string) => `
                SELECT id, removed_at
                FROM ${table}
                WHERE change_id = $1 AND original_approver_id = $2
              `;

              const compareRows = async (table: string) => {
                const result = await client.query(lookupSql(table), [changeId, approverId]);
                return result.rows
                  .map(row => ({
                    id: String(row.id),
                    removedAt: row.removed_at === null
                      ? null
                      : new Date(row.removed_at).toISOString(),
                  }))
                  .sort((left, right) => left.id.localeCompare(right.id));
              };

              const indexedRows = await compareRows(withIndexTable);
              const unindexedRows = await compareRows(withoutIndexTable);
              const resultIds = indexedRows.map(row => row.id);
              expect(indexedRows).toEqual(unindexedRows);
              expect(resultIds).toContain(duplicateBaseId);
              expect(resultIds).toContain("historical-duplicate");
              expect(resultIds.length).toBeGreaterThanOrEqual(2);
              if (distribution === "dominant-pair") {
                expect(indexedRows).toHaveLength(Math.floor(historySize / 100) + 1);
              }

              const explain = async (table: string) => {
                const result = await client.query(
                  `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${lookupSql(table)}`,
                  [changeId, approverId],
                );
                const json = result.rows[0]?.["QUERY PLAN"] as unknown;
                const [plan] = typeof json === "string"
                  ? JSON.parse(json) as { Plan: PlanNode }[]
                  : json as { Plan: PlanNode }[];
                return flattenPlan(plan.Plan);
              };
              const indexedPlan = await explain(withIndexTable);
              const unindexedPlan = await explain(withoutIndexTable);
              expect(indexedPlan.some(node =>
                node["Index Name"] === "cab_assignment_benchmark_lookup_idx" &&
                ["Index Scan", "Bitmap Index Scan"].includes(node["Node Type"]),
              )).toBe(true);
              expect(unindexedPlan.some(node =>
                node["Node Type"] === "Seq Scan" &&
                node["Relation Name"] === withoutIndexTable,
              )).toBe(true);

              const sizeResult = await client.query(
                "SELECT pg_relation_size($1::regclass)::bigint AS index_bytes",
                ["cab_assignment_benchmark_lookup_idx"],
              );
              const indexBytes = Number(sizeResult.rows[0]?.index_bytes);
              expect(indexBytes).toBeGreaterThan(0);

              const elapsedSamples: Record<"withIndex" | "withoutIndex", number[]> = {
                withIndex: [],
                withoutIndex: [],
              };
              const tables = {
                withIndex: withIndexTable,
                withoutIndex: withoutIndexTable,
              } as const;
              for (let round = 0; round < lookupRounds + 3; round += 1) {
                const order = round % 2 === 0
                  ? ["withIndex", "withoutIndex"] as const
                  : ["withoutIndex", "withIndex"] as const;
                for (const scenario of order) {
                  const startedAt = performance.now();
                  const result = await client.query(lookupSql(tables[scenario]), [changeId, approverId]);
                  const elapsedMs = performance.now() - startedAt;
                  expect(result.rowCount).toBe(indexedRows.length);
                  if (round >= 3) elapsedSamples[scenario].push(elapsedMs);
                }
              }

              const median = (values: number[]) => {
                const ordered = [...values].sort((left, right) => left - right);
                return ordered[Math.floor(ordered.length / 2)];
              };
              const withIndexTotal = elapsedSamples.withIndex.reduce((sum, value) => sum + value, 0);
              const withoutIndexTotal = elapsedSamples.withoutIndex.reduce((sum, value) => sum + value, 0);
              report.push({
                distribution,
                historySize,
                matchingRows: indexedRows.length,
                indexBytes,
                withIndex: {
                  medianMsPerLookup: median(elapsedSamples.withIndex),
                  totalElapsedMs: withIndexTotal,
                },
                withoutIndex: {
                  medianMsPerLookup: median(elapsedSamples.withoutIndex),
                  totalElapsedMs: withoutIndexTotal,
                },
              });
            }
          }

          console.info("CAB assignment history lookup benchmark by distribution", JSON.stringify({
            lookupRounds,
            workloads: report,
          }));
        } finally {
          client.release();
        }
      },
      120_000,
    );
  }

  if (cabAssignmentWriteBenchmarkEnabled) {
    it.skipIf(!databaseIntegrationEnabled)(
      "benchmarks assignment writes across history sizes and distributions with and without the composite index",
      async () => {
        if (!plannerPool) throw new Error("CAB assignment write benchmark database was not initialized");

        const client = await plannerPool.connect();
        try {
          await client.query("SET max_parallel_workers_per_gather = 0");

          const historySizes = [8_000, 60_000, 240_000];
          const distributions = ["spread", "concentrated"] as const;
          const benchmarkWorkloads = historySizes.flatMap(baselineRows =>
            distributions.map(distribution => ({ baselineRows, distribution })),
          );
          const reportedWorkloads: Array<Record<string, unknown>> = [];
          for (const { baselineRows, distribution } of benchmarkWorkloads) {
          const withIndexTable = "cab_assignment_write_benchmark_with_index";
          const withoutIndexTable = "cab_assignment_write_benchmark_without_index";
          const writesPerOperation = 1_000;
          const rounds = 3;
          const tables = {
            withIndex: withIndexTable,
            withoutIndex: withoutIndexTable,
          } as const;

          await client.query(`
            DROP TABLE IF EXISTS ${withIndexTable}, ${withoutIndexTable};
            CREATE TABLE ${withIndexTable} (
              id varchar PRIMARY KEY,
              change_id varchar NOT NULL,
              original_approver_id varchar NOT NULL,
              decision varchar NOT NULL,
              removed_at timestamp
            );
            CREATE TABLE ${withoutIndexTable} (
              id varchar PRIMARY KEY,
              change_id varchar NOT NULL,
              original_approver_id varchar NOT NULL,
              decision varchar NOT NULL,
              removed_at timestamp
            );
          `);

          for (const table of Object.values(tables)) {
            await client.query(`
              INSERT INTO ${table} (id, change_id, original_approver_id, decision, removed_at)
              SELECT
                'history-' || lpad(row_no::text, 7, '0'),
                CASE
                  WHEN $2 = 'concentrated' AND row_no <= (($1::int * 9) / 10)
                    THEN 'change-1'
                  WHEN $2 = 'concentrated'
                    THEN 'change-' || ((((row_no - (($1::int * 9) / 10) - 1) / 4) + 2))
                  ELSE 'change-' || (((row_no - 1) / 4) + 1)
                END,
                'approver-' || (row_no % 256),
                'approved',
                CASE WHEN row_no % 19 = 0 THEN TIMESTAMP '2026-01-01 00:00:00' ELSE NULL END
              FROM generate_series(1, $1::int) AS rows(row_no);
            `, [baselineRows, distribution]);
            await client.query(`
              INSERT INTO ${table} (id, change_id, original_approver_id, decision, removed_at)
              SELECT
                operation || '-' || lpad(round_no::text, 3, '0') || '-' || lpad(row_no::text, 4, '0'),
                CASE
                  WHEN $1 = 'concentrated' THEN 'change-1'
                  ELSE 'write-change-' || round_no || '-' || row_no
                END,
                'write-approver-' || row_no,
                'pending',
                NULL
              FROM unnest(ARRAY['decision', 'removal']) AS operations(operation)
              CROSS JOIN generate_series(1, ${rounds}) AS rounds(round_no)
              CROSS JOIN generate_series(1, ${writesPerOperation}) AS targets(row_no);
            `, [distribution]);
          }

          await client.query(`
            CREATE INDEX cab_assignment_write_benchmark_lookup_idx
              ON ${withIndexTable} (change_id, original_approver_id);
            ANALYZE ${withIndexTable};
            ANALYZE ${withoutIndexTable};
          `);

          type Operation = "insert" | "decision" | "removal";
          type Scenario = keyof typeof tables;
          const samples: Record<Operation, Record<Scenario, number[]>> = {
            insert: { withIndex: [], withoutIndex: [] },
            decision: { withIndex: [], withoutIndex: [] },
            removal: { withIndex: [], withoutIndex: [] },
          };

          const runWrite = async (
            table: string,
            operation: Operation,
            round: number,
          ): Promise<number> => {
            const roundId = String(round + 1).padStart(3, "0");
            let result;
            const startedAt = performance.now();
            if (operation === "insert") {
              result = await client.query(`
                INSERT INTO ${table} (id, change_id, original_approver_id, decision, removed_at)
                SELECT
                  'insert-' || '${roundId}' || '-' || lpad(row_no::text, 4, '0'),
                  ${distribution === "concentrated"
                    ? "'change-1'"
                    : `'insert-change-${roundId}-' || row_no`},
                  'insert-approver-' || (row_no % 256),
                  'pending',
                  NULL
                FROM generate_series(1, $1::int) AS rows(row_no)
              `, [writesPerOperation]);
            } else if (operation === "decision") {
              result = await client.query(`
                UPDATE ${table}
                SET decision = 'approved'
                WHERE id LIKE $1 AND decision = 'pending' AND removed_at IS NULL
              `, [`decision-${roundId}-%`]);
            } else {
              result = await client.query(`
                UPDATE ${table}
                SET removed_at = TIMESTAMP '2026-02-01 00:00:00'
                WHERE id LIKE $1 AND decision = 'pending' AND removed_at IS NULL
              `, [`removal-${roundId}-%`]);
            }
            const elapsedMs = performance.now() - startedAt;
            expect(result.rowCount).toBe(writesPerOperation);
            return elapsedMs;
          };

          for (const operation of ["insert", "decision", "removal"] as const) {
            for (let round = 0; round < rounds; round += 1) {
              const order: Scenario[] = round % 2 === 0
                ? ["withIndex", "withoutIndex"]
                : ["withoutIndex", "withIndex"];
              for (const scenario of order) {
                samples[operation][scenario].push(
                  await runWrite(tables[scenario], operation, round),
                );
              }
            }
          }

          const median = (values: number[]) => {
            const ordered = [...values].sort((left, right) => left - right);
            return ordered[Math.floor(ordered.length / 2)];
          };
          const operationResults = (["insert", "decision", "removal"] as const).map(operation => {
            const withIndexMs = median(samples[operation].withIndex);
            const withoutIndexMs = median(samples[operation].withoutIndex);
            return {
              operation,
              withIndexMedianMs: withIndexMs,
              withoutIndexMedianMs: withoutIndexMs,
              overheadPercent: withoutIndexMs === 0
                ? null
                : Number((((withIndexMs - withoutIndexMs) / withoutIndexMs) * 100).toFixed(1)),
            };
          });

          const finalCounts = await Promise.all(
            Object.entries(tables).map(async ([scenario, table]) => {
              const result = await client.query(`
                SELECT
                  count(*)::int AS total,
                  count(*) FILTER (WHERE decision = 'pending' AND removed_at IS NULL)::int AS pending,
                  count(*) FILTER (WHERE decision = 'approved' AND removed_at IS NULL)::int AS approved,
                  count(*) FILTER (WHERE removed_at IS NOT NULL)::int AS removed
                FROM ${table}
              `);
              return { scenario, ...result.rows[0] } as {
                scenario: Scenario;
                total: number;
                pending: number;
                approved: number;
                removed: number;
              };
            }),
          );
          expect(finalCounts.map(({ total, pending, approved, removed }) => ({
            total,
            pending,
            approved,
            removed,
          }))).toEqual([
            {
              total: baselineRows + 3 * rounds * writesPerOperation,
              pending: rounds * writesPerOperation,
              approved: baselineRows - Math.floor(baselineRows / 19) + rounds * writesPerOperation,
              removed: Math.floor(baselineRows / 19) + rounds * writesPerOperation,
            },
            {
              total: baselineRows + 3 * rounds * writesPerOperation,
              pending: rounds * writesPerOperation,
              approved: baselineRows - Math.floor(baselineRows / 19) + rounds * writesPerOperation,
              removed: Math.floor(baselineRows / 19) + rounds * writesPerOperation,
            },
          ]);

          const indexSizeResult = await client.query(
            "SELECT pg_relation_size($1::regclass)::bigint AS index_bytes",
            ["cab_assignment_write_benchmark_lookup_idx"],
          );
          const indexBytes = Number(indexSizeResult.rows[0]?.index_bytes);
          expect(indexBytes).toBeGreaterThan(0);

          reportedWorkloads.push({
            baselineRows,
            distribution,
            writesPerOperation,
            rounds,
            indexBytes,
            finalAssignmentCounts: finalCounts,
            operations: operationResults,
          });
          }

          console.info("CAB assignment history write benchmark across history sizes and distributions", JSON.stringify({
            workloads: reportedWorkloads,
          }));
        } finally {
          client.release();
        }
      },
      120_000,
    );
  }

  if (cabAssignmentConcurrentBenchmarkEnabled) {
    it.skipIf(!databaseIntegrationEnabled)(
      "benchmarks concurrent assignment writes with and without the composite index",
      async () => {
        if (!plannerPool) {
          throw new Error("CAB concurrent assignment benchmark database was not initialized");
        }

        const pool = plannerPool;
        const setupClient = await pool.connect();
        const workerCount = 6;
        const writesPerWorker = 500;
        const rounds = 4;
        const warmupRounds = 1;
        const baselineRows = 60_000;
        const withIndexTable = "cab_assignment_concurrent_benchmark_with_index";
        const withoutIndexTable = "cab_assignment_concurrent_benchmark_without_index";
        const tables = {
          withIndex: withIndexTable,
          withoutIndex: withoutIndexTable,
        } as const;
        const workerClients: PoolClient[] = [];
        let setupSucceeded = false;

        try {
          await setupClient.query("SET max_parallel_workers_per_gather = 0");
          await setupClient.query(`
            DROP TABLE IF EXISTS ${withIndexTable}, ${withoutIndexTable};
            CREATE TABLE ${withIndexTable} (
              id varchar PRIMARY KEY,
              change_id varchar NOT NULL,
              original_approver_id varchar NOT NULL,
              decision varchar NOT NULL,
              removed_at timestamp
            );
            CREATE TABLE ${withoutIndexTable} (
              id varchar PRIMARY KEY,
              change_id varchar NOT NULL,
              original_approver_id varchar NOT NULL,
              decision varchar NOT NULL,
              removed_at timestamp
            );
          `);

          for (const table of Object.values(tables)) {
            await setupClient.query(`
              INSERT INTO ${table} (id, change_id, original_approver_id, decision, removed_at)
              SELECT
                'history-' || lpad(row_no::text, 7, '0'),
                'change-' || (((row_no - 1) / 4) + 1),
                'approver-' || (row_no % 256),
                'approved',
                CASE WHEN row_no % 19 = 0 THEN TIMESTAMP '2026-01-01 00:00:00' ELSE NULL END
              FROM generate_series(1, $1::int) AS rows(row_no)
            `, [baselineRows]);
            await setupClient.query(`
              INSERT INTO ${table} (id, change_id, original_approver_id, decision, removed_at)
              SELECT
                operation || '-r' || round_no || '-w' || worker_no || '-' ||
                  lpad(row_no::text, 5, '0'),
                operation || '-change-r' || round_no || '-w' || worker_no || '-' || row_no,
                operation || '-approver-' || worker_no,
                'pending',
                NULL
              FROM unnest(ARRAY['concurrent-decision', 'concurrent-removal']) AS operations(operation)
              CROSS JOIN generate_series(1, $1::int) AS targets(row_no)
              CROSS JOIN generate_series(1, $2::int) AS rounds(round_no)
              CROSS JOIN generate_series(1, $3::int) AS workers(worker_no)
            `, [writesPerWorker, rounds, workerCount]);
          }

          await setupClient.query(`
            CREATE INDEX cab_assignment_concurrent_lookup_idx
              ON ${withIndexTable} (change_id, original_approver_id);
            ANALYZE ${withIndexTable};
            ANALYZE ${withoutIndexTable};
          `);
          for (let worker = 0; worker < workerCount; worker += 1) {
            workerClients.push(await pool.connect());
          }
          setupSucceeded = true;

          type Operation = "insert" | "decision" | "removal";
          type Scenario = keyof typeof tables;
          const operations = ["insert", "decision", "removal"] as const;
          const samples: Record<Operation, Record<Scenario, number[]>> = {
            insert: { withIndex: [], withoutIndex: [] },
            decision: { withIndex: [], withoutIndex: [] },
            removal: { withIndex: [], withoutIndex: [] },
          };
          const runConcurrentOperation = async (
            table: string,
            operation: Operation,
            round: number,
          ) => {
            const startedAt = performance.now();
            const results = await Promise.all(workerClients.map(async (workerClient, workerIndex) => {
              const worker = workerIndex + 1;
              if (operation === "insert") {
                return workerClient.query(`
                  INSERT INTO ${table} (id, change_id, original_approver_id, decision, removed_at)
                  SELECT
                    'concurrent-insert-r' || $1::text || '-w' || $2::text || '-' ||
                      lpad(row_no::text, 5, '0'),
                    'concurrent-insert-change-r' || $1::text || '-w' || $2::text || '-' || row_no,
                    'concurrent-insert-approver-' || $2::text,
                    'pending',
                    NULL
                  FROM generate_series(1, $3::int) AS targets(row_no)
                `, [round, worker, writesPerWorker]);
              }
              const operationName = operation === "decision"
                ? "concurrent-decision"
                : "concurrent-removal";
              const prefix = `${operationName}-r${round}-w${worker}-%`;
              if (operation === "decision") {
                return workerClient.query(`
                  UPDATE ${table}
                  SET decision = 'approved'
                  WHERE id LIKE $1 AND decision = 'pending' AND removed_at IS NULL
                `, [prefix]);
              }
              return workerClient.query(`
                UPDATE ${table}
                SET removed_at = TIMESTAMP '2026-02-01 00:00:00'
                WHERE id LIKE $1 AND decision = 'pending' AND removed_at IS NULL
              `, [prefix]);
            }));
            const elapsedMs = performance.now() - startedAt;
            const expectedPerWorker = writesPerWorker;
            for (const result of results) {
              expect(result.rowCount).toBe(expectedPerWorker);
            }
            return workerCount * writesPerWorker * 1000 / elapsedMs;
          };

          for (const operation of operations) {
            for (let round = 1; round <= rounds; round += 1) {
              const scenarioOrder: Scenario[] = round % 2 === 1
                ? ["withIndex", "withoutIndex"]
                : ["withoutIndex", "withIndex"];
              for (const scenario of scenarioOrder) {
                const rowsPerSecond = await runConcurrentOperation(
                  tables[scenario],
                  operation,
                  round,
                );
                if (round > warmupRounds) {
                  samples[operation][scenario].push(rowsPerSecond);
                }
              }
            }
          }

          const median = (values: number[]) => {
            const ordered = [...values].sort((left, right) => left - right);
            return ordered[Math.floor(ordered.length / 2)];
          };
          const operationResults = operations.map(operation => {
            const withIndexRowsPerSecond = median(samples[operation].withIndex);
            const withoutIndexRowsPerSecond = median(samples[operation].withoutIndex);
            expect(withIndexRowsPerSecond).toBeGreaterThan(0);
            expect(withoutIndexRowsPerSecond).toBeGreaterThan(0);
            return {
              operation,
              withIndexRowsPerSecond: Number(withIndexRowsPerSecond.toFixed(1)),
              withoutIndexRowsPerSecond: Number(withoutIndexRowsPerSecond.toFixed(1)),
              throughputChangePercent: Number(
                (((withIndexRowsPerSecond - withoutIndexRowsPerSecond) /
                  withoutIndexRowsPerSecond) * 100).toFixed(1),
              ),
            };
          });

          const finalCounts = await Promise.all(
            Object.entries(tables).map(async ([scenario, table]) => {
              const result = await setupClient.query(`
                SELECT
                  count(*)::int AS total,
                  count(*) FILTER (WHERE decision = 'pending' AND removed_at IS NULL)::int AS pending,
                  count(*) FILTER (WHERE decision = 'approved' AND removed_at IS NULL)::int AS approved,
                  count(*) FILTER (WHERE removed_at IS NOT NULL)::int AS removed
                FROM ${table}
              `);
              return { scenario, ...result.rows[0] } as {
                scenario: Scenario;
                total: number;
                pending: number;
                approved: number;
                removed: number;
              };
            }),
          );
          const expectedFinalCounts = {
            total: baselineRows + 3 * rounds * workerCount * writesPerWorker,
            pending: rounds * workerCount * writesPerWorker,
            approved: baselineRows - Math.floor(baselineRows / 19) +
              rounds * workerCount * writesPerWorker,
            removed: Math.floor(baselineRows / 19) +
              rounds * workerCount * writesPerWorker,
          };
          expect(finalCounts.map(({ total, pending, approved, removed }) => ({
            total,
            pending,
            approved,
            removed,
          }))).toEqual([expectedFinalCounts, expectedFinalCounts]);

          const outcomeCounts = await Promise.all(
            Object.values(tables).map(async table => {
              const result = await setupClient.query(`
                SELECT decision, (removed_at IS NOT NULL) AS is_removed, count(*)::int AS count
                FROM ${table}
                GROUP BY decision, (removed_at IS NOT NULL)
                ORDER BY decision, is_removed
              `);
              return result.rows;
            }),
          );
          expect(outcomeCounts[0]).toEqual(outcomeCounts[1]);

          const rowDifferences = await setupClient.query(`
            WITH with_index_only AS (
              SELECT id, change_id, original_approver_id, decision, removed_at
              FROM ${withIndexTable}
              EXCEPT
              SELECT id, change_id, original_approver_id, decision, removed_at
              FROM ${withoutIndexTable}
            ),
            without_index_only AS (
              SELECT id, change_id, original_approver_id, decision, removed_at
              FROM ${withoutIndexTable}
              EXCEPT
              SELECT id, change_id, original_approver_id, decision, removed_at
              FROM ${withIndexTable}
            )
            SELECT
              (SELECT count(*) FROM with_index_only) +
              (SELECT count(*) FROM without_index_only) AS difference_count
          `);
          expect(Number(rowDifferences.rows[0]?.difference_count)).toBe(0);

          const indexSizeResult = await setupClient.query(
            "SELECT pg_relation_size($1::regclass)::bigint AS index_bytes",
            ["cab_assignment_concurrent_lookup_idx"],
          );
          const indexBytes = Number(indexSizeResult.rows[0]?.index_bytes);
          expect(indexBytes).toBeGreaterThan(0);

          console.info("CAB concurrent assignment history write benchmark", JSON.stringify({
            baselineRows,
            workerCount,
            writesPerWorker,
            rounds,
            warmupRounds,
            indexBytes,
            finalAssignmentCounts: finalCounts,
            operations: operationResults,
          }));
        } finally {
          for (const workerClient of workerClients) {
            workerClient.release();
          }
          if (!setupSucceeded) {
            await setupClient.query(`
              DROP TABLE IF EXISTS ${withIndexTable}, ${withoutIndexTable}
            `).catch(() => {});
          }
          setupClient.release();
        }
      },
      120_000,
    );
  }
});

type PlanNode = {
  "Node Type": string;
  "Index Name"?: string;
  "Index Cond"?: string;
  Plans?: PlanNode[];
};

function flattenPlan(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(flattenPlan)];
}
