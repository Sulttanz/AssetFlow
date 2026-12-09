import { eq, sql } from "drizzle-orm";
import { dropdownOptions, type DropdownOption, type InsertDropdownOption } from "@shared/schema";
import { normalizeLookupKey } from "@shared/dropdown-utils";
import { canToggleBuiltinDropdownAvailability } from "@shared/builtin-dropdowns";
import { ACCESS_DROPDOWN_CATEGORIES } from "@shared/access-governance";
import type { db } from "./db";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export class DropdownProtectionError extends Error {
  readonly status = 409;
  constructor(message: string) { super(message); }
}

/** Serialize access grants with governed dropdown mutations before either reads the catalog. */
export async function lockDropdownOptionsForGovernedWrite(tx: Transaction) {
  await tx.execute(sql`LOCK TABLE dropdown_options IN SHARE ROW EXCLUSIVE MODE`);
}

/** Value-based references are not foreign keys: both legacy fields must be checked. */
export const DROPDOWN_REFERENCES: Record<string, Array<[string, string]>> = {
  assetcategory: [["assets", "category"]],
  assettype: [["assets", "type"]],
  status: [["assets", "status"]],
  assetcondition: [["assets", "condition"], ["assets", "asset_condition"], ["maintenance_records", "condition"]],
  criticality: [["assets", "criticality_rating"], ["servers", "criticality_rating"]],
  compliancestatus: [["assets", "compliance_status"]],
  lifecyclestatus: [["assets", "lifecycle_status"]],
  informationclassification: [["assets", "information_classification"]],
  datasensitivitylevel: [["assets", "data_sensitivity_level"]],
  securitylevel: [["assets", "security_level"]],
  riskassessmentscore: [["assets", "risk_assessment_score"]],
  accesscontrolmethod: [["assets", "access_control_method"]],
  physicalsecuritylevel: [["assets", "physical_security_level"]],
  maintenancetype: [["maintenance_schedules", "maintenance_type"], ["maintenance_records", "maintenance_type"]],
  maintenancefrequency: [["maintenance_schedules", "frequency"]],
  maintenancepriority: [["maintenance_schedules", "priority"]],
  budgetcategory: [["budgets", "category"]],
  purchaseorderstatus: [["purchase_orders", "status"]],
  paymentterms: [["vendors", "payment_terms"], ["purchase_invoices", "payment_terms"]],
  consumable_category: [["consumables", "category"]],
  handover_type: [["asset_handovers", "type"]],
  asset_condition: [["asset_handovers", "condition"]],
  application_category: [["cmdb_applications", "category"]],
  os_platform: [["servers", "os_platform"]],
  server_purpose: [["servers", "purpose"]],
  infrastructure_ci_type: [["servers", "ci_type"]],
  offline_reason_category: [["servers", "offline_reason_category"], ["server_status_history", "reason_category"]],
  server_backup_method: [["servers", "backup_method"]],
  configuration_document_type: [["configuration_documents", "document_type"]],
  kb_category: [["kb_articles", "category"]],
  service_category: [["catalog_items", "category"], ["service_catalog_items", "category"]],
  vendor_category: [["vendors", "category"]],
  contract_type: [["vendor_contracts", "contract_type"]],
  ticketcategory: [["tickets", "category"]],
  access_privilege_level: [["employee_access_rights", "privilege_level"]],
  network_device_type: [["network_devices", "device_type"]],
  network_rule_type: [["firewall_rules", "rule_type"]],
  network_zone_security_level: [["network_zones", "security_level"]],
};

export function assertBuiltinMutation(current: DropdownOption, patch?: Partial<InsertDropdownOption>) {
  if (!current.isSystem) return;
  if (!patch) throw new DropdownProtectionError(`"${current.label}" is a built-in system option and cannot be deleted.`);
  if (
    (patch.category !== undefined && patch.category !== current.category) ||
    (patch.value !== undefined && patch.value !== current.value) ||
    (patch.parentValue !== undefined && patch.parentValue !== current.parentValue) ||
    (patch.isActive !== undefined && patch.isActive !== true && current.isActive === true &&
      !canToggleBuiltinDropdownAvailability(current.category))
  ) throw new DropdownProtectionError(`"${current.label}" is built-in. Its group, value, parent category, and active availability are protected; you may edit its label, description, and order.`);
}

export async function validateDropdownParent(tx: Transaction, option: Pick<Partial<InsertDropdownOption>, "category" | "parentValue">) {
  if (!option.parentValue) return;
  if (normalizeLookupKey(option.category ?? "") !== "assettype") {
    throw new DropdownProtectionError("Only Asset Types can have a parent Asset Category.");
  }
  const [parent] = await tx.select().from(dropdownOptions).where(sql`
    lower(btrim(category)) = 'assetcategory'
    AND lower(btrim(value)) = ${normalizeLookupKey(option.parentValue)}
    AND is_active = true`);
  if (!parent) throw new DropdownProtectionError("Select an active parent Asset Category from Dropdown Management.");
  // Store its exact canonical value so client filtering and asset records agree.
  option.parentValue = parent.value;
}

export async function guardDropdownMutation(tx: Transaction, current: DropdownOption, patch?: Partial<InsertDropdownOption>) {
  assertBuiltinMutation(current, patch);
  const destructive = !patch ||
    (patch.value !== undefined && patch.value !== current.value) ||
    (patch.category !== undefined && patch.category !== current.category) ||
    (patch.parentValue !== undefined && patch.parentValue !== current.parentValue) ||
    (patch.isActive !== undefined && patch.isActive !== true && current.isActive === true);
  if (!destructive) return;

  const key = normalizeLookupKey(current.category);
  if (key === "assetcategory") {
    const [child] = await tx.select({ id: dropdownOptions.id }).from(dropdownOptions).where(sql`
      lower(btrim(category)) = 'assettype' AND lower(btrim(parent_value)) = ${normalizeLookupKey(current.value)}`);
    if (child) throw new DropdownProtectionError(`"${current.label}" has Asset Types beneath it. Move those types to another category first.`);
  }
  const references = DROPDOWN_REFERENCES[key] ?? [];
  const hasEntitlementReferences = Object.prototype.hasOwnProperty.call(ACCESS_DROPDOWN_CATEGORIES, key);
  // Prevent writes between reference checks and mutation. Identifiers originate
  // only from the fixed server allowlist above, never request input.
  for (const table of Array.from(new Set([
    ...references.map(([table]) => table),
    ...(hasEntitlementReferences ? ["employee_access_rights"] : []),
  ])).sort()) {
    await tx.execute(sql`LOCK TABLE ${sql.identifier(table)} IN SHARE ROW EXCLUSIVE MODE`);
  }
  if (hasEntitlementReferences) {
    const result = await tx.execute(sql`SELECT 1 FROM employee_access_rights
      WHERE catalog_source = 'dropdown' AND catalog_item_id = ${current.id} LIMIT 1`);
    if (result.rows.length) throw new DropdownProtectionError(
      `"${current.label}" is in use by employee access rights. Revoke and resolve those entitlement references before deleting, deactivating, or changing this option.`);
  }
  for (const [table, column] of references) {
    const result = await tx.execute(sql`SELECT 1 FROM ${sql.identifier(table)}
      WHERE lower(btrim(${sql.identifier(column)}::text)) = ${normalizeLookupKey(current.value)} LIMIT 1`);
    if (result.rows.length) throw new DropdownProtectionError(
      `"${current.label}" is in use by existing records (${table.replaceAll("_", " ")}). Reassign those records before deleting, deactivating, or changing its value/group/parent.`);
  }
}

export async function createGovernedDropdown(database: typeof db, input: InsertDropdownOption) {
  return database.transaction(async tx => {
    await lockDropdownOptionsForGovernedWrite(tx);
    const option = { ...input };
    await validateDropdownParent(tx, option);
    const [created] = await tx.insert(dropdownOptions).values(option).returning();
    return created;
  });
}

export async function mutateGovernedDropdown(database: typeof db, id: string, input?: Partial<InsertDropdownOption>) {
  return database.transaction(async tx => {
    await lockDropdownOptionsForGovernedWrite(tx);
    const [current] = await tx.select().from(dropdownOptions).where(eq(dropdownOptions.id, id));
    if (!current) return undefined;
    const patch = input ? { ...input } : undefined;
    // HTTP validation trims strings, while historical rows may retain spaces or
    // casing. A full-form presentation edit must not rename that persisted key.
    if (patch?.category !== undefined && normalizeLookupKey(patch.category) === normalizeLookupKey(current.category)) {
      patch.category = current.category;
    }
    if (patch?.value !== undefined && normalizeLookupKey(patch.value) === normalizeLookupKey(current.value)) {
      patch.value = current.value;
    }
    await guardDropdownMutation(tx, current, patch);
    if (!patch) {
      await tx.delete(dropdownOptions).where(eq(dropdownOptions.id, id));
      return current;
    }
    // Preserve an inactive legacy parent's link on unrelated edits.
    if ((patch.parentValue !== undefined && patch.parentValue !== current.parentValue) ||
        (patch.category !== undefined && patch.category !== current.category)) {
      const candidate = { ...current, ...patch };
      await validateDropdownParent(tx, candidate);
      patch.parentValue = candidate.parentValue;
    }
    const [updated] = await tx.update(dropdownOptions).set({ ...patch, updatedAt: new Date() })
      .where(eq(dropdownOptions.id, id)).returning();
    return updated;
  });
}
