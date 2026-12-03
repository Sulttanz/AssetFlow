import { getTableName, isNotNull, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@shared/schema";
import {
  RESET_BUSINESS_TABLES, RESET_PROTECTED_TABLES, DEFAULT_RESET_OPTIONS, OPERATIONAL_RESET_TABLES, systemDataResetAudit,
  type SystemDataResetActor,
} from "@shared/system-data-reset";
import { db } from "./db";
import { DEFAULT_ASSIGNMENT_GROUPS, seedDefaultAssignmentGroupsInTransaction } from "./default-catalogs";

export function assertSystemDataResetCoverage() {
  const declared = Object.values(schema).filter(value => is(value, PgTable)).map(table => getTableName(table));
  const business = new Set<string>(RESET_BUSINESS_TABLES);
  const protectedTables = new Set<string>(RESET_PROTECTED_TABLES);
  const unclassified = declared.filter(name => !business.has(name) && !protectedTables.has(name));
  const overlapping = RESET_BUSINESS_TABLES.filter(name => protectedTables.has(name));
  const obsolete = [...RESET_BUSINESS_TABLES, ...RESET_PROTECTED_TABLES].filter(name => !declared.includes(name));
  if (unclassified.length || overlapping.length || obsolete.length) {
    throw new Error(`System reset table policy needs review: ${[...unclassified, ...overlapping, ...obsolete].join(", ")}`);
  }
}

export async function clearDatabaseBusinessData(actor: SystemDataResetActor): Promise<void> {
  assertSystemDataResetCoverage();
  const options = { ...DEFAULT_RESET_OPTIONS, ...actor.options };
  await db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout = '10s'`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('system-clear-data'))`);
    // Lock the invoking identity before removing any other account. This also
    // prevents concurrent deactivation/deletion from defeating lockout safety.
    const actorRows = await tx.execute(sql`SELECT id FROM users WHERE id = ${actor.userId} AND is_active = true FOR UPDATE`);
    if (!actorRows.rows.length) throw new Error("Active reset administrator no longer exists");
    if (options.keepAssets) {
      // DELETE (not TRUNCATE) honors SET NULL links from retained inventory,
      // problems, stock movements and other workspaces to removed tickets.
      await tx.execute(sql`
        UPDATE assets a SET used_seats = GREATEST(0, COALESCE(a.used_seats, 0) - allocation.active_count)
        FROM (SELECT asset_id, count(*)::integer AS active_count
              FROM software_license_allocations WHERE released_at IS NULL GROUP BY asset_id) allocation
        WHERE a.id = allocation.asset_id
      `);
      for (const name of OPERATIONAL_RESET_TABLES) {
        await tx.execute(sql`DELETE FROM ${sql.identifier(name)}`);
      }
      await tx.update(schema.assets).set({
        status: "available", assetCustodian: null,
      });
      if (!options.keepEmployees) {
        await tx.delete(schema.employeeAccessRights);
        await tx.delete(schema.employeeOffboardingClearances);
        await tx.delete(schema.employees);
      }
    } else {
    // All related business tables are named in ONE statement. PostgreSQL
    // handles cycles and RESTRICT relationships without disabling constraints.
    // No CASCADE: unexpected dependencies must fail safely, not erase settings.
    const systemGuideTables = new Set([
      "kb_articles", "kb_article_versions", "kb_article_attachments", "kb_article_control_mappings",
    ]);
    // Retained immutable governance evidence must block removal of its grants.
    // DELETE honors those RESTRICT links without truncating protected history.
    const deleteByFkAction = new Set(["employee_access_rights", "employees", "projects", "consumables", "vendors"]);
    const tables = sql.join(
      RESET_BUSINESS_TABLES.filter(name => !systemGuideTables.has(name) && !deleteByFkAction.has(name)).map(name => sql.identifier(name)),
      sql`, `,
    );
    await tx.execute(sql`TRUNCATE TABLE ${tables} CONTINUE IDENTITY RESTRICT`);
    await tx.delete(schema.employeeAccessRights);
    // Catalog rows are protected, but their references to records being reset
    // must be detached before deleting the referenced employee/project/stock.
    await tx.update(schema.catalogItems).set({ consumableId: null })
      .where(isNotNull(schema.catalogItems.consumableId));
    await tx.update(schema.serviceCatalogItems).set({ projectId: null })
      .where(isNotNull(schema.serviceCatalogItems.projectId));
    await tx.update(schema.incidentCatalogItems).set({ projectId: null })
      .where(isNotNull(schema.incidentCatalogItems.projectId));
    const retainedGroups = sql.join(
      DEFAULT_ASSIGNMENT_GROUPS.map(name => sql`${name.trim().toLowerCase()}`),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE catalog_items
      SET fulfillment_team = NULL
      WHERE fulfillment_team IS NOT NULL
        AND lower(btrim(fulfillment_team)) NOT IN (${retainedGroups})
    `);
    await tx.execute(sql`
      UPDATE incident_catalog_items
      SET default_assignment_group = NULL
      WHERE default_assignment_group IS NOT NULL
        AND lower(btrim(default_assignment_group)) NOT IN (${retainedGroups})
    `);
    // Preserve every account and role mapping while detaching employee links.
    if (!options.keepEmployees) {
      await tx.update(schema.users).set({ employeeId: null });
      await tx.delete(schema.employees);
    }
    await tx.delete(schema.projects);
    await tx.delete(schema.consumables);
    await tx.delete(schema.vendors);
    // Preserve repository-owned system guides and their governed history while
    // removing custom Knowledge Base content as part of the business reset.
    await tx.execute(sql`
      DELETE FROM kb_article_versions
      WHERE article_id IN (SELECT id FROM kb_articles WHERE is_system_guide = false)
    `);
    await tx.execute(sql`
      DELETE FROM kb_article_attachments
      WHERE article_id IN (SELECT id FROM kb_articles WHERE is_system_guide = false)
    `);
    await tx.execute(sql`
      DELETE FROM kb_article_control_mappings
      WHERE article_id IN (SELECT id FROM kb_articles WHERE is_system_guide = false)
    `);
    await tx.execute(sql`DELETE FROM kb_articles WHERE is_system_guide = false`);
    // Keep standard support teams available without touching catalog rows.
    await seedDefaultAssignmentGroupsInTransaction(tx);
    }

    if (!options.keepUsers) {
      // PostgreSQL sessions have no FK; explicitly revoke deleted identities,
      // supporting both Passport's ID and object serialization forms.
      await tx.execute(sql`DELETE FROM sessions WHERE
        COALESCE(sess::jsonb->'passport'->'user'->>'id', sess::jsonb->'passport'->>'user')
          IN (SELECT id FROM users WHERE id <> ${actor.userId})`);
      await tx.execute(sql`DELETE FROM cab_stream_leases WHERE user_id <> ${actor.userId}`);
      await tx.execute(sql`DELETE FROM user_roles WHERE user_id <> ${actor.userId}`);
      // Legacy audit references use NO ACTION rather than SET NULL.
      await tx.execute(sql`UPDATE audit_logs SET user_id = NULL WHERE user_id <> ${actor.userId}`);
      await tx.execute(sql`DELETE FROM users WHERE id <> ${actor.userId}`);
    }

    // If this audit write fails, PostgreSQL rolls the entire reset back.
    await tx.insert(schema.auditLogs).values(systemDataResetAudit(actor));
  });
}
