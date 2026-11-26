import { eq, sql } from "drizzle-orm";
import { dropdownOptions } from "@shared/schema";
import { BUILTIN_DROPDOWNS } from "@shared/builtin-dropdowns";
import { dropdownIdentity, normalizeLookupKey } from "@shared/dropdown-utils";
import { db } from "./db";

/** Add missing defaults and protection metadata, never overwrite customer labels/settings. */
export async function ensureBuiltinDropdowns(database = db) {
  return database.transaction(async tx => {
    await tx.execute(sql`LOCK TABLE dropdown_options IN SHARE ROW EXCLUSIVE MODE`);
    const existing = await tx.select().from(dropdownOptions);
    const byKey = new Map(existing.map(row => [dropdownIdentity(row.category, row.value), row]));
    const categoryValues = new Map(existing.filter(row => normalizeLookupKey(row.category) === "assetcategory")
      .map(row => [normalizeLookupKey(row.value), row.value]));
    let created = 0;
    let protectedCount = 0;
    // Resolve parents only after their categories exist, retaining customer keys.
    const definitions = [...BUILTIN_DROPDOWNS.filter(item => item.category === "assetCategory"),
      ...BUILTIN_DROPDOWNS.filter(item => item.category !== "assetCategory")];
    for (const item of definitions) {
      const row = byKey.get(dropdownIdentity(item.category, item.value));
      if (item.category === "assetCategory") {
        categoryValues.set(normalizeLookupKey(item.value), row?.value ?? item.value);
      }
      const requestedParent = row?.parentValue ?? item.parentValue ?? null;
      const parentValue = requestedParent === null ? null
        : categoryValues.get(normalizeLookupKey(requestedParent)) ?? requestedParent;
      if (!row) {
        await tx.insert(dropdownOptions).values({ ...item, parentValue, isSystem: true, isActive: true });
        created++;
      } else {
        // An operator's existing inactive default stays inactive. Protection is not
        // permission to silently reactivate or rename customer configuration.
        const description = row.description ?? item.description ?? null;
        if (!row.isSystem || parentValue !== row.parentValue || description !== row.description) {
          await tx.update(dropdownOptions).set({ isSystem: true, parentValue, description })
            .where(eq(dropdownOptions.id, row.id));
          protectedCount++;
        }
      }
    }
    return { created, protectedCount };
  });
}
