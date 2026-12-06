// @vitest-environment node
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { changeApprovals, changeEnvironmentStages, changes, users } from "@shared/schema";

const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl);

const database = vi.hoisted(() => ({
  select: vi.fn(),
  selectDistinct: vi.fn(),
}));
vi.mock("./db", () => ({ db: database }));

import { DatabaseStorage } from "./storage";

describe("CAB alert storage query", () => {
  const dialect = new PgDialect();
  const joinedRows = [
    { id: "change-1", changeNumber: "CHG-000001", title: "Pending change", type: "normal", createdAt: new Date("2026-10-04T10:00:00Z") },
    // Legacy duplicate assignments join to the same projected change.
    { id: "change-1", changeNumber: "CHG-000001", title: "Pending change", type: "normal", createdAt: new Date("2026-10-04T10:00:00Z") },
    { id: "change-2", changeNumber: "CHG-000002", title: "Legacy null decision", type: "emergency", createdAt: new Date("2026-10-03T10:00:00Z") },
  ];
  const disabledApproverRows = [
    { id: "change-3", changeNumber: "CHG-000003", title: "Blocked change", type: "normal", status: "submitted", approverLabel: "Inactive Reviewer", approverId: "inactive-user", approverIsActive: false, createdAt: new Date("2026-10-02T10:00:00Z") },
    // Older history can contain the same reviewer assignment more than once.
    { id: "change-3", changeNumber: "CHG-000003", title: "Blocked change", type: "normal", status: "submitted", approverLabel: "Inactive Reviewer", approverId: "inactive-user", approverIsActive: false, createdAt: new Date("2026-10-02T10:00:00Z") },
    { id: "change-3", changeNumber: "CHG-000003", title: "Blocked change", type: "normal", status: "submitted", approverLabel: "Another Inactive Reviewer", approverId: "another-inactive-user", approverIsActive: false, createdAt: new Date("2026-10-02T10:00:00Z") },
    { id: "change-4", changeNumber: "CHG-000004", title: "Deleted approver change", type: "normal", status: "submitted", approverLabel: "Former Reviewer", approverId: null, approverIsActive: null, createdAt: new Date("2026-10-01T10:00:00Z") },
    { id: "change-5", changeNumber: "CHG-000005", title: "Started change", type: "normal", status: "in_progress", approverLabel: "Inactive Reviewer", approverId: "inactive-user", approverIsActive: false, createdAt: new Date("2026-10-03T10:00:00Z") },
    { id: "change-6", changeNumber: "CHG-000006", title: "Closed change", type: "normal", status: "completed", approverLabel: "Inactive Reviewer", approverId: "inactive-user", approverIsActive: false, createdAt: new Date("2026-10-04T10:00:00Z") },
    { id: "change-7", changeNumber: "CHG-000007", title: "Failed with disabled reviewer", type: "normal", status: "failed", approverLabel: "Inactive Reviewer", approverId: "inactive-user", approverIsActive: false, createdAt: new Date("2026-10-05T10:00:00Z") },
    { id: "change-8", changeNumber: "CHG-000008", title: "Failed with deleted reviewer", type: "normal", status: "failed", approverLabel: "Former Reviewer", approverId: null, approverIsActive: null, createdAt: new Date("2026-10-06T10:00:00Z") },
    { id: "change-9", changeNumber: "CHG-000009", title: "Cancelled with disabled reviewer", type: "normal", status: "cancelled", approverLabel: "Inactive Reviewer", approverId: "inactive-user", approverIsActive: false, createdAt: new Date("2026-10-07T10:00:00Z") },
    { id: "change-10", changeNumber: "CHG-000010", title: "Cancelled with deleted reviewer", type: "normal", status: "cancelled", approverLabel: "Former Reviewer", approverId: null, approverIsActive: null, createdAt: new Date("2026-10-08T10:00:00Z") },
    { id: "change-11", changeNumber: "CHG-000011", title: "Rejected with disabled reviewer", type: "normal", status: "rejected", approverLabel: "Inactive Reviewer", approverId: "inactive-user", approverIsActive: false, createdAt: new Date("2026-10-09T10:00:00Z") },
    { id: "change-12", changeNumber: "CHG-000012", title: "Rejected with deleted reviewer", type: "normal", status: "rejected", approverLabel: "Former Reviewer", approverId: null, approverIsActive: null, createdAt: new Date("2026-10-10T10:00:00Z") },
  ];
  let query: {
    selection?: Record<string, unknown>;
    source?: unknown;
    joins?: {
      table: unknown;
      condition: Parameters<typeof dialect.sqlToQuery>[0];
      sql: string;
    }[];
    whereCondition?: Parameters<typeof dialect.sqlToQuery>[0];
    whereSql?: string;
    whereParams?: unknown[];
    orderByConditions?: Parameters<typeof dialect.sqlToQuery>[0][];
    orderBySql?: string[];
  };

  beforeEach(() => {
    vi.clearAllMocks();
    disabledApproverRows
      .filter(row => row.approverId === "inactive-user")
      .forEach(row => { row.approverIsActive = false; });
    disabledApproverRows.filter(row => row.id === "change-11" || row.id === "change-12")
      .forEach(row => { row.status = "rejected"; });
    query = {};
    database.selectDistinct.mockImplementation((selection: Record<string, unknown>) => {
      query = {};
      query.selection = selection;
      const builder = {
        from(source: unknown) {
          query.source = source;
          return builder;
        },
        innerJoin(table: unknown, condition: Parameters<typeof dialect.sqlToQuery>[0]) {
          query.joins ??= [];
          query.joins.push({ table, condition, sql: dialect.sqlToQuery(condition).sql });
          return builder;
        },
        leftJoin(table: unknown, condition: Parameters<typeof dialect.sqlToQuery>[0]) {
          query.joins ??= [];
          query.joins.push({ table, condition, sql: dialect.sqlToQuery(condition).sql });
          return builder;
        },
        where(condition: Parameters<typeof dialect.sqlToQuery>[0]) {
          query.whereCondition = condition;
          const compiled = dialect.sqlToQuery(condition);
          query.whereSql = compiled.sql;
          query.whereParams = compiled.params;
          return builder;
        },
        orderBy(...ordering: Parameters<typeof dialect.sqlToQuery>[0][]) {
          query.orderByConditions = ordering;
          query.orderBySql = ordering.map(item => dialect.sqlToQuery(item).sql);
          return builder;
        },
        then(resolve: (value: typeof joinedRows) => unknown, reject?: (reason: unknown) => unknown) {
          // Model PostgreSQL SELECT DISTINCT over the projected change fields.
          const sourceRows = query.joins?.length === 2
            ? disabledApproverRows.filter(row =>
              row.status === "submitted" && (row.approverId === null || row.approverIsActive === false))
            : joinedRows;
          const uniqueRows = Array.from(new Map(
            sourceRows.map(row => [
              JSON.stringify(Object.keys(selection).map(key => (row as Record<string, unknown>)[key])),
              row,
            ]),
          ).values());
          return Promise.resolve(uniqueRows).then(resolve, reject);
        },
      };
      return builder;
    });
  });

  it("declares a partial index for active pending votes by approver and change", () => {
    const index = getTableConfig(changeApprovals).indexes.find(
      candidate => candidate.config.name === "change_approvals_pending_approver_change_idx",
    );

    expect(index).toBeDefined();
    expect(index!.config.columns.map(column => column.name)).toEqual(["approver_id", "change_id"]);
    const predicate = dialect.sqlToQuery(index!.config.where!);
    expect(predicate.sql).toContain('"removed_at" IS NULL');
    expect(predicate.sql).toContain('"decision" = \'pending\'');
    expect(predicate.sql).toContain('"decision" IS NULL');
    expect(predicate.params).toEqual([]);
  });

  it("filters to the user's active pending or undecided assignments and returns one lightweight alert per change", async () => {
    const result = await new DatabaseStorage().getPendingCabAlertChanges("alice");

    expect(result).toEqual([
      { id: "change-1", changeNumber: "CHG-000001", title: "Pending change", type: "normal" },
      { id: "change-2", changeNumber: "CHG-000002", title: "Legacy null decision", type: "emergency" },
    ]);

    expect(database.selectDistinct).toHaveBeenCalledTimes(1);
    expect(database.select).not.toHaveBeenCalled();
    expect(query.source).toBe(changes);
    expect(query.joins).toHaveLength(1);
    expect(query.joins?.[0]?.table).toBe(changeApprovals);
    expect(query.joins?.[0]?.sql).toContain('"change_approvals"."change_id"');

    expect(query.whereSql).toMatch(/"change_approvals"\."approver_id" = \$1/);
    expect(query.whereSql).toContain('"change_approvals"."removed_at" is null');
    expect(query.whereSql).toMatch(
      /"change_approvals"\."decision" = \$2 or "change_approvals"\."decision" is null/,
    );
    expect(query.whereParams).toEqual(["alice", "pending"]);

    expect(Object.keys(query.selection!)).toEqual(["id", "changeNumber", "title", "type", "createdAt"]);
    expect(query.selection).not.toHaveProperty("approvals");
    expect(query.selection).not.toHaveProperty("comments");
    expect(query.orderBySql?.join(" ")).toContain('"changes"."created_at"');
    expect(query.orderBySql?.join(" ")).toContain('"changes"."id"');
  });

  it("includes pending disabled or deleted approvers only while changes remain submitted", async () => {
    const result = await new DatabaseStorage().getDisabledCabAlertChanges();

    expect(result).toEqual([
      {
        id: "change-3",
        changeNumber: "CHG-000003",
        title: "Blocked change",
        type: "normal",
        approverLabel: "Inactive Reviewer",
        approverAccountStatus: "disabled",
      },
      {
        id: "change-3",
        changeNumber: "CHG-000003",
        title: "Blocked change",
        type: "normal",
        approverLabel: "Another Inactive Reviewer",
        approverAccountStatus: "disabled",
      },
      {
        id: "change-4",
        changeNumber: "CHG-000004",
        title: "Deleted approver change",
        type: "normal",
        approverLabel: "Former Reviewer",
        approverAccountStatus: "deleted",
      },
    ]);
    expect(database.selectDistinct).toHaveBeenCalledTimes(1);
    expect(query.source).toBe(changes);
    expect(query.joins?.map(join => join.table)).toEqual([changeApprovals, users]);
    expect(query.whereSql).toContain('"change_approvals"."approver_id" is null');
    expect(query.whereSql).toContain('"users"."is_active" = $1');
    expect(query.whereSql).toContain('"change_approvals"."removed_at" is null');
    expect(query.whereSql).toMatch(
      /"change_approvals"\."decision" = \$2 or "change_approvals"\."decision" is null/,
    );
    expect(query.whereSql).toContain('"changes"."status" = $3');
    expect(query.whereParams).toEqual([false, "pending", "submitted"]);
    expect(query.selection).toHaveProperty("approverLabel");
  });

  it("deduplicates repeated inactive reviewer rows without hiding distinct reviewers", async () => {
    const result = await new DatabaseStorage().getDisabledCabAlertChanges();
    const reviewers = result.filter(row => row.id === "change-3");

    expect(reviewers.map(row => row.approverLabel)).toEqual([
      "Inactive Reviewer",
      "Another Inactive Reviewer",
    ]);
    expect(new Set(reviewers.map(row => row.approverLabel)).size).toBe(2);
    expect(database.selectDistinct).toHaveBeenCalledTimes(1);
    expect(query.selection).toHaveProperty("approverId");
    expect(query.selection).toHaveProperty("approverLabel");
  });

  it("restores blockers when a rejected change with pending assignments is resubmitted", async () => {
    const storage = new DatabaseStorage();
    const rejectedIds = ["change-11", "change-12"];
    const labels = ["Inactive Reviewer", "Former Reviewer"];

    for (const id of rejectedIds) {
      expect((await storage.getDisabledCabAlertChanges()).map(row => row.id)).not.toContain(id);
    }

    disabledApproverRows
      .filter(row => rejectedIds.includes(row.id))
      .forEach(row => { row.status = "submitted"; });

    const resubmitted = await storage.getDisabledCabAlertChanges();
    expect(resubmitted.filter(row => rejectedIds.includes(row.id))).toEqual([
      {
        id: "change-11",
        changeNumber: "CHG-000011",
        title: "Rejected with disabled reviewer",
        type: "normal",
        approverLabel: labels[0],
        approverAccountStatus: "disabled",
      },
      {
        id: "change-12",
        changeNumber: "CHG-000012",
        title: "Rejected with deleted reviewer",
        type: "normal",
        approverLabel: labels[1],
        approverAccountStatus: "deleted",
      },
    ]);
    expect(query.whereParams).toEqual([false, "pending", "submitted"]);
  });

  it("excludes failed and cancelled blockers without hiding their pending approval history", async () => {
    const failedChangeId = "failed-change";
    const cancelledChangeId = "cancelled-change";
    const terminalChanges = [
      {
        id: failedChangeId,
        changeNumber: "CHG-FAILED",
        title: "Failed change with pending CAB history",
        type: "normal",
        status: "failed",
        requestedById: null,
        assignedToId: null,
        departmentId: null,
      },
      {
        id: cancelledChangeId,
        changeNumber: "CHG-CANCELLED",
        title: "Cancelled change with pending CAB history",
        type: "normal",
        status: "cancelled",
        requestedById: null,
        assignedToId: null,
        departmentId: null,
      },
    ];
    const historicalApprovals = [
      {
        id: "failed-pending-approval",
        changeId: failedChangeId,
        approverId: null,
        originalApproverId: "deleted-reviewer",
        approverLabel: "Former Reviewer",
        decision: "pending",
        removedAt: null,
        removedById: null,
        createdAt: new Date("2026-10-05T10:00:00Z"),
      },
      {
        id: "cancelled-pending-approval",
        changeId: cancelledChangeId,
        approverId: null,
        originalApproverId: "deleted-reviewer",
        approverLabel: "Former Reviewer",
        decision: "pending",
        removedAt: null,
        removedById: null,
        createdAt: new Date("2026-10-06T10:00:00Z"),
      },
    ];
    database.select.mockImplementation(() => {
      let source: unknown;
      let condition: Parameters<typeof dialect.sqlToQuery>[0] | undefined;
      const builder: any = {
        from(table: unknown) {
          source = table;
          return builder;
        },
        where(whereCondition: Parameters<typeof dialect.sqlToQuery>[0]) {
          condition = whereCondition;
          return builder;
        },
        orderBy() {
          return builder;
        },
        then(resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) {
          const params = condition ? dialect.sqlToQuery(condition).params : [];
          const rows = source === changes
            ? terminalChanges.filter(change => change.id === params[0])
            : source === changeApprovals
              ? historicalApprovals.filter(approval => params.includes(approval.changeId))
              : source === changeEnvironmentStages
                ? []
                : [];
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return builder;
    });

    const alerts = await new DatabaseStorage().getDisabledCabAlertChanges();
    expect(alerts.map(change => change.id)).not.toContain("change-7");
    expect(alerts.map(change => change.id)).not.toContain("change-8");
    expect(alerts.map(change => change.id)).not.toContain("change-9");
    expect(alerts.map(change => change.id)).not.toContain("change-10");
    expect(query.whereParams).toEqual([false, "pending", "submitted"]);

    const failedChange = await new DatabaseStorage().getChange(failedChangeId);
    const cancelledChange = await new DatabaseStorage().getChange(cancelledChangeId);
    expect(failedChange?.approvals).toEqual([
      expect.objectContaining({ id: "failed-pending-approval", decision: "pending", removedAt: null }),
    ]);
    expect(cancelledChange?.approvals).toEqual([
      expect.objectContaining({ id: "cancelled-pending-approval", decision: "pending", removedAt: null }),
    ]);
  });

  it("refreshes disabled approvers when an account is disabled again", async () => {
    const storage = new DatabaseStorage();

    expect((await storage.getDisabledCabAlertChanges())
      .filter(row => row.id === "change-3").map(row => row.approverLabel))
      .toEqual(["Inactive Reviewer", "Another Inactive Reviewer"]);

    disabledApproverRows
      .filter(row => row.approverId === "inactive-user")
      .forEach(row => { row.approverIsActive = true; });
    expect((await storage.getDisabledCabAlertChanges())
      .filter(row => row.id === "change-3").map(row => row.approverLabel))
      .toEqual(["Another Inactive Reviewer"]);

    disabledApproverRows
      .filter(row => row.approverId === "inactive-user")
      .forEach(row => { row.approverIsActive = false; });
    expect((await storage.getDisabledCabAlertChanges())
      .filter(row => row.id === "change-3").map(row => row.approverLabel))
      .toEqual(["Inactive Reviewer", "Another Inactive Reviewer"]);
    expect(query.joins?.map(join => join.table)).toEqual([changeApprovals, users]);
    expect(query.whereSql).toContain('"users"."is_active" = $1');
    expect(query.whereParams).toEqual([false, "pending", "submitted"]);
  });

  describe.skipIf(!databaseIntegrationEnabled)("PostgreSQL query plan", () => {
    const schema = `cab_alert_plan_${randomUUID().replace(/-/g, "")}`;
    const databaseUrl = testDatabaseUrl;
    let setupPool: Pool | undefined;
    let plannerPool: Pool | undefined;

    beforeAll(async () => {
      if (!databaseUrl) throw new Error("VITEST_TEST_DATABASE_URL is required for the CAB alert planner test");
      setupPool = new Pool({ connectionString: databaseUrl });
      await setupPool.query(`CREATE SCHEMA "${schema}"`);

      const isolatedUrl = new URL(databaseUrl);
      isolatedUrl.searchParams.set("options", `-c search_path=${schema}`);
      plannerPool = new Pool({ connectionString: isolatedUrl.toString() });

      const plannerClient = await plannerPool.connect();
      try {
        const schemaResult = await plannerClient.query<{ active_schema: string | null }>(
          "SELECT current_schema() AS active_schema",
        );
        const activeSchema = schemaResult.rows[0]?.active_schema;
        if (activeSchema !== schema) {
          throw new Error(
            `CAB alert planner test expected schema "${schema}", but the connection uses "${activeSchema ?? "NULL"}"`,
          );
        }

        await plannerClient.query(`
          CREATE TABLE changes (
            id varchar PRIMARY KEY,
            change_number text NOT NULL,
            title text NOT NULL,
            type text NOT NULL,
            created_at timestamp NOT NULL
          );
          CREATE TABLE change_approvals (
            id varchar PRIMARY KEY,
            change_id varchar NOT NULL,
            approver_id varchar,
            decision text,
            removed_at timestamp
          )
        `);

        const indexMigration = await readFile(
          new URL("../migrations/20261004_cab_pending_approver_lookup_idx.sql", import.meta.url),
          "utf8",
        );
        await plannerClient.query(indexMigration);

        // Model a large approval history: multiple votes per change, many
        // approvers, completed and removed assignments, plus legacy NULL votes.
        await plannerClient.query(`
          INSERT INTO changes (id, change_number, title, type, created_at)
          SELECT
            'change-' || change_id,
            'CHG-' || lpad(change_id::text, 6, '0'),
            'Historical CAB change ' || change_id,
            CASE WHEN change_id % 7 = 0 THEN 'emergency' ELSE 'normal' END,
            now() - (change_id || ' minutes')::interval
          FROM generate_series(1, 15000) AS change_rows(change_id);

          INSERT INTO change_approvals (id, change_id, approver_id, decision, removed_at)
          SELECT
            'approval-' || approval_no,
            'change-' || (((approval_no - 1) / 4) + 1),
            CASE
              WHEN approval_no <= 3 THEN 'selective-target'
              ELSE 'reviewer-' || (approval_no % 256)
            END,
            CASE
              WHEN approval_no = 2 THEN NULL
              WHEN approval_no <= 3 THEN 'pending'
              WHEN approval_no % 5 = 0 THEN 'pending'
              WHEN approval_no % 5 = 1 THEN NULL
              WHEN approval_no % 2 = 0 THEN 'approved'
              ELSE 'rejected'
            END,
            CASE WHEN approval_no % 19 = 0 THEN now() ELSE NULL END
          FROM generate_series(1, 60000) AS approval_rows(approval_no);

          ANALYZE changes;
          ANALYZE change_approvals
        `);
      } finally {
        plannerClient.release();
      }
    });

    afterAll(async () => {
      try {
        await plannerPool?.end();
      } finally {
        if (setupPool) {
          try {
            await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
          } finally {
            await setupPool.end();
          }
        }
      }
    });

    it("uses the pending-approver index for a selective lookup over approval history", async () => {
      if (!plannerPool) throw new Error("CAB alert planner database was not initialized");

      // Capture the selection, joins, filters, and sort expressions used by
      // the storage method, then compile that query with a real Drizzle client.
      await new DatabaseStorage().getPendingCabAlertChanges("selective-target");
      expect(query.joins).toHaveLength(1);
      expect(query.whereParams?.[0]).toBe("selective-target");
      expect(query.selection).toBeDefined();
      expect(query.source).toBe(changes);
      expect(query.whereCondition).toBeDefined();
      expect(query.orderByConditions).toHaveLength(2);

      const queryDatabase = drizzle({ client: plannerPool, schema: { changes, changeApprovals } });
      const join = query.joins![0]!;
      const alertQuery = queryDatabase
        .selectDistinct(query.selection as never)
        .from(query.source as typeof changes)
        .innerJoin(join.table as typeof changeApprovals, join.condition as never)
        .where(query.whereCondition as never)
        .orderBy(...(query.orderByConditions as never[]));
      const compiled = alertQuery.toSQL();
      const result = await plannerPool.query(
        `EXPLAIN (FORMAT JSON) ${compiled.sql}`,
        compiled.params,
      );
      const explainJson = result.rows[0]?.["QUERY PLAN"] as unknown;
      const [explain] = typeof explainJson === "string"
        ? JSON.parse(explainJson) as { Plan: PlanNode }[]
        : explainJson as { Plan: PlanNode }[];
      const nodes = flattenPlan(explain.Plan);

      expect(nodes.some(node => node["Index Name"] === "change_approvals_pending_approver_change_idx")).toBe(true);
      expect(nodes.some(
        node => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "change_approvals",
      )).toBe(false);
    });
  });
});

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  Plans?: PlanNode[];
};

function flattenPlan(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(flattenPlan)];
}