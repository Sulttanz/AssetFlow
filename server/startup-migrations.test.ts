// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { insertServiceContractSchema, updateServiceContractSchema } from "@shared/schema";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";
import {
  applyStartupMigrations,
  assertCabStreamLeasesTable,
  assertAdditiveMigration,
  compareAppVersions,
  safeFailureDetail,
} from "./startup-migrations";

class MigrationClient {
  ledger = new Map<string, string>();
  executedSql: string[] = [];

  async query(query: string, values?: unknown[]) {
    if (query.startsWith("SELECT checksum")) {
      const checksum = this.ledger.get(String(values?.[0]));
      return { rows: checksum ? [{ checksum }] : [] };
    }
    if (query.includes(".sql_migrations (migration_name, checksum)")) {
      this.ledger.set(String(values?.[0]), String(values?.[1]));
      return { rows: [] };
    }
    if (/^INSERT INTO settings\b/i.test(query.trim())) {
      this.executedSql.push(query);
    }
    if (/^CREATE TABLE IF NOT EXISTS cab_stream_leases\b/i.test(query.trim())) {
      this.executedSql.push(query);
    }
    if (/CREATE INDEX IF NOT EXISTS\b/i.test(query)) {
      this.executedSql.push(query);
    }
    return { rows: [] };
  }
}

let tempDirectory: string | undefined;
afterEach(async () => {
  if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true });
  tempDirectory = undefined;
});

const cabLeaseTestDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const cabLeaseDatabaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1"
  && process.env.VITEST_NATIVE_PG === "1"
  && Boolean(cabLeaseTestDatabaseUrl);

async function withIsolatedCabLeaseSchema(
  run: (client: Pool) => Promise<void>,
): Promise<void> {
  if (!cabLeaseTestDatabaseUrl) {
    throw new Error("VITEST_TEST_DATABASE_URL is required for CAB lease schema verification tests.");
  }

  const schema = `cab_lease_verify_${randomUUID().replace(/-/g, "")}`;
  const adminPool = new Pool({ connectionString: cabLeaseTestDatabaseUrl });
  let isolatedPool: Pool | undefined;
  try {
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    const isolatedUrl = new URL(cabLeaseTestDatabaseUrl);
    isolatedUrl.searchParams.set("options", `-c search_path=${schema}`);
    isolatedPool = new Pool({ connectionString: isolatedUrl.toString() });
    await run(isolatedPool);
  } finally {
    await isolatedPool?.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await adminPool.end();
  }
}

async function withIsolatedCabLeaseDatabase(
  run: (pool: Pool) => Promise<void>,
): Promise<void> {
  if (!cabLeaseTestDatabaseUrl) {
    throw new Error("VITEST_TEST_DATABASE_URL is required for CAB lease migration tests.");
  }

  const databaseName = `cab_lease_verify_${randomUUID().replace(/-/g, "")}`;
  const adminPool = new Pool({ connectionString: cabLeaseTestDatabaseUrl });
  let isolatedPool: Pool | undefined;
  try {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    const isolatedUrl = new URL(cabLeaseTestDatabaseUrl);
    isolatedUrl.pathname = `/${databaseName}`;
    isolatedUrl.searchParams.delete("options");
    isolatedPool = new Pool({ connectionString: isolatedUrl.toString() });
    await run(isolatedPool);
  } finally {
    await isolatedPool?.end();
    const connectionDeadline = Date.now() + 5000;
    while (Date.now() < connectionDeadline) {
      const { rows } = await adminPool.query(
        "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = $1",
        [databaseName],
      );
      if (Number(rows[0]?.count ?? 0) === 0) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
    await adminPool.end();
  }
}

async function withIsolatedApplicationSchema(
  run: (pool: Pool) => Promise<void>,
): Promise<void> {
  if (!cabLeaseTestDatabaseUrl) {
    throw new Error("VITEST_TEST_DATABASE_URL is required for application schema verification.");
  }

  const schema = `test_audit_actor_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const setupPool = new Pool({ connectionString: cabLeaseTestDatabaseUrl });
  let schemaInitialized = false;
  let applicationPool: Pool | undefined;
  try {
    const client = await setupPool.connect();
    try {
      await initializeTestSchema(client, schema);
      schemaInitialized = true;
    } finally {
      client.release();
    }
    applicationPool = new Pool({
      connectionString: testDatabaseUrlForSchema(cabLeaseTestDatabaseUrl, schema),
    });
    await run(applicationPool);
  } finally {
    try {
      await applicationPool?.end();
    } finally {
      try {
        if (schemaInitialized) await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await setupPool.end();
      }
    }
  }
}

describe("on-prem startup migrations", () => {
  it("formats plain objects and nested aggregate connection failures readably", () => {
    expect(safeFailureDetail({
      message: "database refused connection",
      code: "ECONNREFUSED",
      cause: { message: "socket unavailable", code: "EHOSTUNREACH" },
    })).toContain("database refused connection: code ECONNREFUSED: caused by: socket unavailable: code EHOSTUNREACH");

    const detail = safeFailureDetail(new AggregateError(
      [
        Object.assign(new Error("connection timed out"), { code: "ETIMEDOUT" }),
        { message: "postgres://operator:secret@db.example/app failed", code: "08006" },
      ],
      "all database endpoints failed",
    ));
    expect(detail).toContain("AggregateError");
    expect(detail).toContain("connection timed out");
    expect(detail).toContain("08006");
    expect(detail).toContain("postgres://[REDACTED]@db.example/app");
    expect(detail).not.toContain("secret");
    expect(detail).not.toContain("[object Object]");
  });

  it("applies an additive migration once and verifies its checksum on later boots", async () => {
    tempDirectory = await mkdtemp(path.join(os.tmpdir(), "onprem-migration-test-"));
    const filename = "20261019_system_version.sql";
    const migrationSql = `
      INSERT INTO settings (key, value, description)
      VALUES ('system_version', 'v2.2.0', 'Current version')
      ON CONFLICT (key) DO NOTHING;
    `;
    await writeFile(path.join(tempDirectory, filename), migrationSql);
    const client = new MigrationClient();

    await expect(applyStartupMigrations(client, tempDirectory)).resolves.toMatchObject({
      applied: [filename],
      alreadyApplied: [],
    });
    await expect(applyStartupMigrations(client, tempDirectory)).resolves.toMatchObject({
      applied: [],
      alreadyApplied: [filename],
    });
    expect(client.executedSql).toHaveLength(1);

    await writeFile(path.join(tempDirectory, filename), migrationSql.replace("v2.2.0", "v2.2.1"));
    await expect(applyStartupMigrations(client, tempDirectory)).rejects.toThrow(
      /changed after it was recorded/,
    );
  });

  it("uses an additive startup migration for optional user email", async () => {
    const migration = await readFile("migrations/onprem/20261211_users_optional_email.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20261211_users_optional_email.sql")).not.toThrow();
    expect(migration).toMatch(/btrim\(email\)\s*=\s*''/i);
    expect(migration).toMatch(/ALTER COLUMN email DROP NOT NULL/i);
  });

  it("adds optional service contract license fields without changing existing records", async () => {
    const filename = "20270115_service_contract_license_fields.sql";
    const migration = await readFile(`migrations/onprem/${filename}`, "utf8");
    expect(() => assertAdditiveMigration(migration, filename)).not.toThrow();
    for (const field of [
      "ADD COLUMN IF NOT EXISTS contract_type text",
      "ADD COLUMN IF NOT EXISTS vendor_name text",
      "ADD COLUMN IF NOT EXISTS seat_quantity integer",
      "ADD COLUMN IF NOT EXISTS annual_value numeric(15, 2)",
      "ADD COLUMN IF NOT EXISTS application_id varchar",
    ]) {
      expect(migration.toLowerCase()).toContain(field.toLowerCase());
    }
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS service_contracts_application_idx/i);
    expect(migration).not.toMatch(/^\s*(?:DROP|DELETE\s+FROM|TRUNCATE)\b/im);

    const legacyContract = {
      contractNumber: "SC-LEGACY-001",
      contractName: "Existing support",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      contractType: null,
      vendorName: null,
      seatQuantity: null,
      annualValue: null,
      applicationId: null,
    };
    expect(insertServiceContractSchema.parse(legacyContract)).toMatchObject({
      contractType: null,
      vendorName: null,
      seatQuantity: null,
      annualValue: null,
      applicationId: null,
    });
    expect(updateServiceContractSchema.parse({
      contractType: "Software license",
      vendorName: "Contoso Systems",
      seatQuantity: 25,
      annualValue: "1200.50",
      applicationId: "application-id",
    })).toMatchObject({
      contractType: "Software license",
      vendorName: "Contoso Systems",
      seatQuantity: 25,
      annualValue: "1200.50",
      applicationId: "application-id",
    });
    expect(insertServiceContractSchema.safeParse({ ...legacyContract, seatQuantity: 0 }).success).toBe(false);
    expect(insertServiceContractSchema.safeParse({ ...legacyContract, annualValue: "-1" }).success).toBe(false);
  });

  it("adds the offboarding lifecycle and checklist without destructive DDL", async () => {
    const filename = "20270116_employee_offboarding_lifecycle.sql";
    const migration = await readFile(`migrations/onprem/${filename}`, "utf8");
    expect(() => assertAdditiveMigration(migration, filename)).not.toThrow();
    for (const column of ["offboarding_started_at", "offboarding_completed_at", "archived_at", "archive_reason", "reactivated_at"]) {
      expect(migration).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS ${column}`, "i"));
    }
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS employee_offboarding_cases/i);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS employee_offboarding_checklist_items/i);
    expect(migration).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS employee_offboarding_case_active_uidx/i);
    expect(migration).not.toMatch(/^\s*(?:DROP|DELETE\s+FROM|TRUNCATE)\b/im);
  });

  it("adds owner arrays and review cadence defaults without changing grants or uploads", async () => {
    const filename = "20270117_access_governance_review_cadence.sql";
    const migration = await readFile(`migrations/onprem/${filename}`, "utf8");
    expect(() => assertAdditiveMigration(migration, filename)).not.toThrow();
    const normalized = migration.toLowerCase().replace(/\s+/g, " ");
    for (const table of ["cmdb_applications", "servers"]) {
      expect(normalized).toContain(`alter table ${table} add column if not exists additional_technical_owner_ids jsonb not null default '[]'::jsonb`);
      expect(normalized).toContain(`add column if not exists access_review_cadence text not null default 'quarterly'`);
    }
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS employee_access_rights_review_idx/i);
    expect(migration).not.toMatch(/^\s*(?:DROP|DELETE\s+FROM|TRUNCATE)\b/im);
  });

  it("adds mover review flags and delegated reviewer fields without rewriting existing access data", async () => {
    const filename = "20270119_access_review_certification_and_mover_flags.sql";
    const migration = await readFile(`migrations/onprem/${filename}`, "utf8");
    expect(() => assertAdditiveMigration(migration, filename)).not.toThrow();
    expect(migration).toMatch(/employee_access_rights\s+ADD COLUMN IF NOT EXISTS review_due_reason text/i);
    expect(migration).toMatch(/cmdb_applications\s+ADD COLUMN IF NOT EXISTS backup_reviewer_employee_ids jsonb NOT NULL DEFAULT '\[\]'::jsonb/i);
    expect(migration).toMatch(/servers\s+ADD COLUMN IF NOT EXISTS backup_reviewer_employee_ids jsonb NOT NULL DEFAULT '\[\]'::jsonb/i);
    expect(migration).not.toMatch(/^\s*(?:DROP|DELETE\s+FROM|TRUNCATE)\b/im);
  });

  it("accepts the additive maintenance technician and vendor link migration", async () => {
    const migration = await readFile("migrations/onprem/20261220_maintenance_technician_vendor_links.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20261220_maintenance_technician_vendor_links.sql")).not.toThrow();
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS technician_employee_id varchar\s+REFERENCES employees\(id\) ON DELETE SET NULL/i);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS vendor_id varchar\s+REFERENCES vendors\(id\) ON DELETE SET NULL/i);
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS maintenance_records_technician_employee_idx/i);
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS maintenance_records_vendor_idx/i);
  });

  it("accepts the idempotent requested-for employee links for incidents and service requests", async () => {
    const migration = await readFile("migrations/onprem/20261221_requested_for_employee_references.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20261221_requested_for_employee_references.sql")).not.toThrow();
    expect(migration).toMatch(/ALTER TABLE incidents\s+ADD COLUMN IF NOT EXISTS requested_for_employee_id varchar\s+REFERENCES employees\(id\) ON DELETE SET NULL/i);
    expect(migration).toMatch(/ALTER TABLE service_requests\s+ADD COLUMN IF NOT EXISTS requested_for_employee_id varchar\s+REFERENCES employees\(id\) ON DELETE SET NULL/i);
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS incidents_requested_for_employee_idx/i);
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS service_requests_requested_for_employee_idx/i);
  });

  it("accepts the additive change report page-size preference", async () => {
    const migration = await readFile("migrations/onprem/20261224_change_report_page_size_preference.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20261224_change_report_page_size_preference.sql")).not.toThrow();
    expect(migration).toMatch(/ALTER TABLE users\s+ADD COLUMN IF NOT EXISTS change_report_page_size integer/i);
  });

  it("accepts the additive PostgreSQL change-number sequence migration", async () => {
    const migration = await readFile("migrations/onprem/20270105_change_number_sequence.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20270105_change_number_sequence.sql")).not.toThrow();
    expect(migration).toMatch(/CREATE SEQUENCE IF NOT EXISTS change_number_seq/i);
    expect(migration).toMatch(/max\(substring\(change_number FROM '\^CHG-/i);
    expect(migration).toMatch(/ALTER TABLE changes ALTER COLUMN change_number SET DEFAULT/i);
    for (const unsafe of [
      migration.replace("GREATEST(", "LEAST("),
      migration.replace("SET DEFAULT", "SET NOT NULL"),
      `${migration}\nDELETE FROM changes;`,
    ]) {
      expect(() => assertAdditiveMigration(unsafe, "20270105_change_number_sequence.sql")).toThrow();
    }
    const alignment = await readFile("migrations/onprem/20270106_change_number_sequence_alignment.sql", "utf8");
    expect(() => assertAdditiveMigration(alignment, "20270106_change_number_sequence_alignment.sql")).not.toThrow();
    expect(() => assertAdditiveMigration(alignment.replace("GREATEST(", "LEAST("),
      "20270106_change_number_sequence_alignment.sql")).toThrow();
  });

  it("allows only the audited actor-name snapshot triggers", async () => {
    const filename = "20270112_audit_log_actor_name_snapshot.sql";
    const migration = await readFile(`migrations/onprem/${filename}`, "utf8");
    expect(() => assertAdditiveMigration(migration, filename)).not.toThrow();
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS actor_name text/i);
    expect(() => assertAdditiveMigration(
      migration.replace("BEFORE DELETE ON users", "AFTER DELETE ON users"),
      filename,
    )).toThrow(/non-additive or unsupported statement/);
  });

  it.skipIf(!cabLeaseDatabaseIntegrationEnabled)(
    "captures audit actor names and preserves them when an account is deleted",
    async () => {
      await withIsolatedApplicationSchema(async pool => {
        const suffix = randomUUID();
        const actorId = randomUUID();
        await pool.query(
          `INSERT INTO users (id, username, email, password, first_name, last_name)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [actorId, `audit-actor-${suffix}`, `audit-actor-${suffix}@example.invalid`, "test-only", "Audit", "Actor"],
        );

        const inserted = await pool.query(
          `INSERT INTO audit_logs (user_id, action, table_name, record_id)
           VALUES ($1, 'UPDATE', 'users', $2)
           RETURNING actor_name`,
          [actorId, actorId],
        );
        expect(inserted.rows[0]?.actor_name).toBe("Audit Actor");

        const legacy = await pool.query(
          `INSERT INTO audit_logs (user_id, action, table_name, record_id)
           VALUES ($1, 'DELETE', 'users', $2)
           RETURNING id`,
          [actorId, actorId],
        );
        await pool.query("UPDATE audit_logs SET actor_name = NULL WHERE id = $1", [legacy.rows[0].id]);
        await pool.query("DELETE FROM users WHERE id = $1", [actorId]);

        const history = await pool.query(
          "SELECT user_id, actor_name FROM audit_logs WHERE record_id = $1",
          [actorId],
        );
        expect(history.rows).toHaveLength(2);
        expect(history.rows).toEqual(expect.arrayContaining([
          { user_id: null, actor_name: "Audit Actor" },
          { user_id: null, actor_name: "Audit Actor" },
        ]));
      });
    },
    120_000,
  );

  it("reports a blocked migration with a credential-safe startup failure signal", async () => {
    tempDirectory = await mkdtemp(path.join(os.tmpdir(), "onprem-migration-failure-test-"));
    const filename = "20261208_blocked_upgrade.sql";
    const migrationSql = "CREATE TABLE IF NOT EXISTS blocked_table (id integer);";
    await writeFile(path.join(tempDirectory, filename), migrationSql);

    class FailingMigrationClient extends MigrationClient {
      async query(query: string, values?: unknown[]) {
        if (query === migrationSql) {
          throw Object.assign(
            new Error("permission denied while connecting to postgres://operator:db-secret@db.example/app"),
            { code: "42501" },
          );
        }
        return super.query(query, values);
      }
    }

    let failure: unknown;
    try {
      await applyStartupMigrations(new FailingMigrationClient(), tempDirectory);
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({
      name: "StartupMigrationError",
      diagnostic: {
        code: "STARTUP_SCHEMA_UPGRADE_FAILED",
        stage: "migration",
        migration: filename,
        sqlState: "42501",
      },
    });
    const diagnostic = (failure as Error & { diagnostic: { detail: string } }).diagnostic;
    expect(diagnostic.detail).toContain("postgres://[REDACTED]@db.example/app");
    expect(diagnostic.detail).not.toContain("db-secret");
  });

  it("rejects destructive or unsupported migration SQL", () => {
    expect(() => assertAdditiveMigration(
      "ALTER TABLE assets DROP COLUMN serial_number;",
      "unsafe.sql",
    )).toThrow(/destructive|non-additive or unsupported/);
    expect(() => assertAdditiveMigration(
      "DELETE FROM assets;",
      "unsafe.sql",
    )).toThrow(/destructive|non-additive or unsupported/);
  });

  it("allows only the narrowly approved employee email relaxation and blank cleanup", async () => {
    const migration = await readFile("migrations/onprem/20261206_optional_employee_email.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "optional_employee_email.sql")).not.toThrow();
    for (const sql of [
      "ALTER TABLE users ALTER COLUMN email DROP NOT NULL;",
      "ALTER TABLE employees DROP COLUMN email;",
      "ALTER TABLE employees ALTER COLUMN first_name DROP NOT NULL;",
      "UPDATE employees SET email = NULL;",
      "UPDATE employees SET email = NULL WHERE email IS NOT NULL;",
    ]) {
      expect(() => assertAdditiveMigration(sql, "unsafe.sql")).toThrow(/destructive|unsupported/);
    }
  });

  it("accepts only the exact reviewed built-in role merge migration", async () => {
    const migration = await readFile("migrations/onprem/20261207_standardize_standard_roles.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20261207_standardize_standard_roles.sql")).not.toThrow();
    expect(() => assertAdditiveMigration(
      `${migration}\nDROP TABLE users;`,
      "20261207_standardize_standard_roles.sql",
    )).toThrow(/reviewed role-merging migration/);
  });

  it("accepts the ITSM migrations' additive foreign keys and activity tables", async () => {
    for (const name of [
      "20261020_incident_management.sql",
      "20261021_service_request_management.sql",
      "20261025_maintenance_log_analytics.sql",
      "20261026_consumables_inventory.sql",
      "20261027_warehouse_site.sql",
      "20261028_seed_consumable_categories.sql",
      "20261029_employee_offboarding_access_entitlements.sql",
      "20261030_access_governance_catalog.sql",
      "20261031_cmdb_applications_servers_documents.sql",
      "20261101_access_expiry_offboarding_clearances.sql",
      "20261102_cmdb_dependency_change_impact.sql",
      "20261128_change_asset_impact_links.sql",
      "20261107_network_backup_policy_compliance.sql",
      "20261108_it_component_compliance_reviews.sql",
      "20261111_enterprise_project_management.sql",
      "20261112_project_delivery_governance.sql",
      "20261113_project_document_versions.sql",
      "20261114_project_workspace_timestamps.sql",
      "20261115_project_baselines_risk_residuals.sql",
      "20270102_application_audit_metadata.sql",
      "20270107_application_recovery_objectives.sql",
      "20261127_assignment_groups.sql",
      "20261124_change_calendar_blackouts.sql",
      "20261204_procurement_catalog_stock_adjustments.sql",
      "20261214_app_release_history.sql",
      "20261215_system_update_jobs.sql",
      "20270101_access_governance_workflow.sql",
      "20270116_employee_offboarding_lifecycle.sql",
    ]) {
      const migration = await readFile(path.resolve(process.cwd(), "migrations/onprem", name), "utf8");
      expect(() => assertAdditiveMigration(migration, name)).not.toThrow();
    }
  });

  it("includes the CAB assignment history index in the additive deployment migrations", async () => {
    const deployedMigration = await readFile(
      path.resolve(process.cwd(), "migrations/onprem/20261110_cab_assignment_history_lookup_idx.sql"),
      "utf8",
    );
    const developmentMigration = await readFile(
      path.resolve(process.cwd(), "migrations/20261018_cab_assignment_history_lookup_idx.sql"),
      "utf8",
    );

    expect(() => assertAdditiveMigration(
      deployedMigration,
      "20261110_cab_assignment_history_lookup_idx.sql",
    )).not.toThrow();
    expect(deployedMigration.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim())
      .toBe(developmentMigration.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim());

    tempDirectory = await mkdtemp(path.join(os.tmpdir(), "onprem-cab-index-test-"));
    const filename = "20261110_cab_assignment_history_lookup_idx.sql";
    await writeFile(path.join(tempDirectory, filename), deployedMigration);
    const client = new MigrationClient();
    await expect(applyStartupMigrations(client, tempDirectory)).resolves.toMatchObject({
      applied: [filename],
      alreadyApplied: [],
    });
    expect(client.executedSql).toContain(deployedMigration);
  });

  it("applies the CAB stream lease table migration and verifies it before startup", async () => {
    const deployedMigration = await readFile(
      path.resolve(process.cwd(), "migrations/onprem/20261205_cab_stream_leases.sql"),
      "utf8",
    );
    const developmentMigration = await readFile(
      path.resolve(process.cwd(), "migrations/20261004_cab_stream_leases.sql"),
      "utf8",
    );

    expect(() => assertAdditiveMigration(deployedMigration, "CAB stream leases")).not.toThrow();
    expect(deployedMigration.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim())
      .toBe(developmentMigration.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim());

    tempDirectory = await mkdtemp(path.join(os.tmpdir(), "onprem-cab-leases-test-"));
    const filename = "20261205_cab_stream_leases.sql";
    await writeFile(path.join(tempDirectory, filename), deployedMigration);
    const client = new MigrationClient();
    await expect(applyStartupMigrations(client, tempDirectory)).resolves.toMatchObject({
      applied: [filename],
      alreadyApplied: [],
    });
    await expect(applyStartupMigrations(client, tempDirectory)).resolves.toMatchObject({
      applied: [],
      alreadyApplied: [filename],
    });
    expect(client.executedSql).toHaveLength(1);
    expect(client.executedSql[0]).toContain("CREATE TABLE IF NOT EXISTS cab_stream_leases");
    expect(client.executedSql[0]).toContain("CREATE INDEX IF NOT EXISTS cab_stream_leases_user_expiry_idx");
    expect(client.executedSql[0]).toContain("CREATE INDEX IF NOT EXISTS cab_stream_leases_expiry_idx");

    const completeTableClient = {
      query: async (query: string) => {
        if (query.includes("FROM pg_attribute")) {
          return { rows: ["id", "user_id", "session_id", "expires_at"].map((column_name) => ({ column_name })) };
        }
        if (query.includes("FROM pg_index")) {
          return {
            rows: [
              { index_name: "cab_stream_leases_user_expiry_idx", indexed_columns: ["user_id", "expires_at"] },
              { index_name: "cab_stream_leases_expiry_idx", indexed_columns: ["expires_at"] },
            ],
          };
        }
        return { rows: [{ table_name: "cab_stream_leases" }] };
      },
    };
    await expect(assertCabStreamLeasesTable(completeTableClient)).resolves.toBeUndefined();
    await expect(assertCabStreamLeasesTable({
      query: async () => ({ rows: [{ table_name: null }] }),
    })).rejects.toThrow(/required CAB event lease table cab_stream_leases is missing/i);
  });

  describe.skipIf(!cabLeaseDatabaseIntegrationEnabled)("CAB lease schema verification against PostgreSQL", () => {
    it("preflights clean stage history and preserves every conflicting stage", async () => {
      const filename = "20261231_change_environment_stage_uniqueness.sql";
      const migrationSql = await readFile(
        path.resolve(process.cwd(), "migrations/onprem", filename),
        "utf8",
      );
      tempDirectory = await mkdtemp(
        path.join(os.tmpdir(), "onprem-change-stage-preflight-test-"),
      );
      await writeFile(path.join(tempDirectory, filename), migrationSql);

      await withIsolatedCabLeaseDatabase(async (pool) => {
        const cleanSchema = `stage_clean_${randomUUID().replaceAll("-", "")}`;
        const conflictSchema = `stage_conflict_${randomUUID().replaceAll("-", "")}`;
        const client = await pool.connect();
        const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
        const createTables = async () => client.query(`
          CREATE TABLE changes (
            id varchar PRIMARY KEY,
            change_number varchar NOT NULL
          );
          CREATE TABLE change_environment_stages (
            id varchar PRIMARY KEY,
            change_id varchar NOT NULL REFERENCES changes(id),
            environment text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            notes text,
            evidence text
          );
        `);
        try {
          await client.query("CREATE SCHEMA IF NOT EXISTS onprem_deploy");
          await client.query(`
            CREATE TABLE IF NOT EXISTS onprem_deploy.sql_migrations (
              migration_name text PRIMARY KEY,
              checksum text NOT NULL,
              applied_at timestamptz NOT NULL DEFAULT now()
            )
          `);
          await client.query(
            "DELETE FROM onprem_deploy.sql_migrations WHERE migration_name = $1",
            [filename],
          );
          await client.query(`CREATE SCHEMA ${quote(cleanSchema)}`);
          await client.query(`SET search_path TO ${quote(cleanSchema)}`);
          await createTables();
          const cleanResult = await applyStartupMigrations(client, tempDirectory!);
          expect(cleanResult).toEqual({ applied: [filename], alreadyApplied: [] });
          const { rows: cleanIndex } = await client.query(
            "SELECT to_regclass('change_environment_stages_change_environment_unique') AS index_name",
          );
          expect(cleanIndex[0]?.index_name).toBe(
            "change_environment_stages_change_environment_unique",
          );
          await client.query(
            "DELETE FROM onprem_deploy.sql_migrations WHERE migration_name = $1",
            [filename],
          );

          await client.query(`CREATE SCHEMA ${quote(conflictSchema)}`);
          await client.query(`SET search_path TO ${quote(conflictSchema)}`);
          await createTables();
          await client.query(`
            INSERT INTO changes (id, change_number) VALUES
              ('change-a', 'CHG-9201'),
              ('change-b', 'CHG-9202');
            INSERT INTO change_environment_stages
              (id, change_id, environment, notes, evidence)
            VALUES
              ('stage-a', 'change-a', 'staging', 'first notes', 'first evidence'),
              ('stage-b', 'change-a', 'staging', 'second notes', 'second evidence'),
              ('stage-c', 'change-b', 'production', 'third notes', 'third evidence'),
              ('stage-d', 'change-b', 'production', 'fourth notes', 'fourth evidence');
          `);
          const { rows: before } = await client.query(`
            SELECT id, change_id, environment, created_at, notes, evidence
            FROM change_environment_stages ORDER BY id
          `);

          await expect(applyStartupMigrations(client, tempDirectory!))
            .rejects.toMatchObject({
              name: "StartupMigrationError",
              diagnostic: {
                stage: "migration",
                migration: filename,
                detail: expect.stringMatching(
                  /CHG-9201[\s\S]*stage-a, stage-b[\s\S]*CHG-9202[\s\S]*stage-c, stage-d/,
                ),
              },
            });
          await expect(client.query(migrationSql)).rejects.toMatchObject({ code: "23505" });

          const { rows: after } = await client.query(`
            SELECT id, change_id, environment, created_at, notes, evidence
            FROM change_environment_stages ORDER BY id
          `);
          expect(after).toEqual(before);
          const { rows: [conflictIndex] } = await client.query(
            "SELECT to_regclass('change_environment_stages_change_environment_unique') AS index_name",
          );
          expect(conflictIndex?.index_name).toBeNull();
          const { rows: [ledger] } = await client.query(
            `SELECT count(*)::int AS count FROM onprem_deploy.sql_migrations
             WHERE migration_name = $1`,
            [filename],
          );
          expect(ledger.count).toBe(0);
        } finally {
          client.release();
          await pool.query(
            "DELETE FROM onprem_deploy.sql_migrations WHERE migration_name = $1",
            [filename],
          );
          await pool.query(`DROP SCHEMA IF EXISTS ${quote(cleanSchema)} CASCADE`);
          await pool.query(`DROP SCHEMA IF EXISTS ${quote(conflictSchema)} CASCADE`);
        }
      });
    }, 30_000);

    it("serializes simultaneous startup attempts and records the lease migration once", async () => {
      const filename = "20261205_cab_stream_leases.sql";
      const migrationSql = await readFile(
        path.resolve(process.cwd(), "migrations/onprem", filename),
        "utf8",
      );
      const migrationDirectory = await mkdtemp(
        path.join(os.tmpdir(), "onprem-cab-lease-concurrency-test-"),
      );
      tempDirectory = migrationDirectory;
      await writeFile(path.join(migrationDirectory, filename), migrationSql);

      await withIsolatedCabLeaseDatabase(async (pool) => {
        const clients = await Promise.all([pool.connect(), pool.connect()]);
        try {
          const results = await Promise.all(
            clients.map((client) => applyStartupMigrations(client, migrationDirectory)),
          );

          expect(results.flatMap((result) => result.applied)).toEqual([filename]);
          expect(results.flatMap((result) => result.alreadyApplied)).toEqual([filename]);

          await Promise.all(clients.map((client) => assertCabStreamLeasesTable(client)));

          const { rows } = await clients[0].query(
            `SELECT count(*)::int AS migration_count
             FROM onprem_deploy.sql_migrations
             WHERE migration_name = $1`,
            [filename],
          );
          expect(rows[0]?.migration_count).toBe(1);
        } finally {
          clients.forEach((client) => client.release());
        }
      });
    });

    it("rolls back a failed migration, releases the lock, and allows a corrected retry", async () => {
      const filename = "20270201_retry_after_failure.sql";
      tempDirectory = await mkdtemp(
        path.join(os.tmpdir(), "onprem-migration-retry-test-"),
      );
      const failingSql = `
        CREATE TABLE IF NOT EXISTS retry_probe (id integer);
        ALTER TABLE retry_missing_table ADD COLUMN IF NOT EXISTS failed text;
      `;
      await writeFile(path.join(tempDirectory, filename), failingSql);

      await withIsolatedCabLeaseDatabase(async (pool) => {
        const [failedAttemptClient, retryClient] = await Promise.all([
          pool.connect(),
          pool.connect(),
        ]);
        try {
          await expect(applyStartupMigrations(failedAttemptClient, tempDirectory!))
            .rejects.toMatchObject({
              name: "StartupMigrationError",
              diagnostic: {
                stage: "migration",
                migration: filename,
                sqlState: "42P01",
              },
            });

          const rollbackResult = await failedAttemptClient.query(
            "SELECT to_regclass('retry_probe') AS table_name",
          );
          expect(rollbackResult.rows[0]?.table_name).toBeNull();
          const failedLedgerResult = await failedAttemptClient.query(
            `SELECT count(*)::int AS migration_count
             FROM onprem_deploy.sql_migrations
             WHERE migration_name = $1`,
            [filename],
          );
          expect(failedLedgerResult.rows[0]?.migration_count).toBe(0);

          await retryClient.query("SET statement_timeout TO '5000ms'");
          const correctedSql = `
            CREATE TABLE IF NOT EXISTS retry_probe (id integer);
            ALTER TABLE retry_probe ADD COLUMN IF NOT EXISTS completed boolean;
          `;
          await writeFile(path.join(tempDirectory!, filename), correctedSql);
          await expect(applyStartupMigrations(retryClient, tempDirectory!))
            .resolves.toMatchObject({
              applied: [filename],
              alreadyApplied: [],
            });

          const correctedSchemaResult = await retryClient.query(
            `SELECT column_name
             FROM information_schema.columns
             WHERE table_schema = current_schema()
               AND table_name = 'retry_probe'
             ORDER BY ordinal_position`,
          );
          expect(correctedSchemaResult.rows.map((row) => row.column_name))
            .toEqual(["id", "completed"]);
          const retryLedgerResult = await retryClient.query(
            `SELECT count(*)::int AS migration_count
             FROM onprem_deploy.sql_migrations
             WHERE migration_name = $1`,
            [filename],
          );
          expect(retryLedgerResult.rows[0]?.migration_count).toBe(1);
        } finally {
          failedAttemptClient.release();
          retryClient.release();
        }
      });
    }, 15000);

    it("stops startup verification when a required lease column is missing", async () => {
      await withIsolatedCabLeaseSchema(async (client) => {
        await client.query(`
          CREATE TABLE cab_stream_leases (
            id varchar(36) PRIMARY KEY,
            user_id varchar NOT NULL,
            expires_at timestamptz NOT NULL
          );
          CREATE INDEX cab_stream_leases_user_expiry_idx
            ON cab_stream_leases (user_id, expires_at);
          CREATE INDEX cab_stream_leases_expiry_idx
            ON cab_stream_leases (expires_at);
        `);

        await expect(assertCabStreamLeasesTable(client)).rejects.toThrow(
          /missing columns: session_id/i,
        );
      });
    });

    it("stops startup verification when a required lease lookup index is missing", async () => {
      await withIsolatedCabLeaseSchema(async (client) => {
        await client.query(`
          CREATE TABLE cab_stream_leases (
            id varchar(36) PRIMARY KEY,
            user_id varchar NOT NULL,
            session_id text NOT NULL,
            expires_at timestamptz NOT NULL
          );
          CREATE INDEX cab_stream_leases_expiry_idx
            ON cab_stream_leases (expires_at);
        `);

        await expect(assertCabStreamLeasesTable(client)).rejects.toThrow(
          /cab_stream_leases_user_expiry_idx \(user_id, expires_at\)/i,
        );
      });
    });

    it("rejects same-name CAB lease indexes with incorrect columns or order", async () => {
      const malformedIndexes = [
        {
          indexName: "cab_stream_leases_user_expiry_idx",
          expectedColumns: "user_id, expires_at",
          wrongIndex: "CREATE INDEX cab_stream_leases_user_expiry_idx ON cab_stream_leases (expires_at, user_id)",
          validIndex: "CREATE INDEX cab_stream_leases_expiry_idx ON cab_stream_leases (expires_at)",
        },
        {
          indexName: "cab_stream_leases_expiry_idx",
          expectedColumns: "expires_at",
          wrongIndex: "CREATE INDEX cab_stream_leases_expiry_idx ON cab_stream_leases (session_id)",
          validIndex: "CREATE INDEX cab_stream_leases_user_expiry_idx ON cab_stream_leases (user_id, expires_at)",
        },
      ];

      for (const malformed of malformedIndexes) {
        await withIsolatedCabLeaseSchema(async (client) => {
          await client.query(`
            CREATE TABLE cab_stream_leases (
              id varchar(36) PRIMARY KEY,
              user_id varchar NOT NULL,
              session_id text NOT NULL,
              expires_at timestamptz NOT NULL
            );
            ${malformed.wrongIndex};
            ${malformed.validIndex};
          `);

          await expect(assertCabStreamLeasesTable(client)).rejects.toThrow(
            new RegExp(`${malformed.indexName} \\(${malformed.expectedColumns}\\)`, "i"),
          );
        });
      }
    });
  });

  it("adds offboarding email recipients and delivery evidence without changing existing records", async () => {
    const filename = "20270121_offboarding_email_recipient_groups.sql";
    const migration = await readFile(`migrations/onprem/${filename}`, "utf8");
    expect(() => assertAdditiveMigration(migration, filename)).not.toThrow();
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS offboarding_recipients jsonb NOT NULL/i);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS recipient_email text/i);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS recipient_group text/i);
    expect(migration).not.toMatch(/^\s*(?:DROP|DELETE\s+FROM|TRUNCATE)\b/im);
  });

  it("compares configured release versions numerically", () => {
    expect(compareAppVersions("v2.3.0", "v2.2.0")).toBe(1);
    expect(compareAppVersions("2.1.9", "v2.2.0")).toBe(-1);
    expect(compareAppVersions("v2.2.0", "2.2.0")).toBe(0);
  });
});
