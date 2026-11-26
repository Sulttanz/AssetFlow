import { eq, sql } from "drizzle-orm";
import { dropdownOptions } from "@shared/schema";
import { BUILTIN_DROPDOWNS } from "@shared/builtin-dropdowns";
import { dropdownIdentity } from "@shared/dropdown-utils";
import { db } from "./db";

/** Add missing defaults and protection metadata, never overwrite customer labels/settings. */
export async function ensureBuiltinDropdowns(database = db) {
  return database.transaction(async tx => {
    await tx.execute(sql`LOCK TABLE dropdown_options IN SHARE ROW EXCLUSIVE MODE`);
    const existing = await tx.select().from(dropdownOptions);
    const byKey = new Map(existing.map(row => [dropdownIdentity(row.category, row.value), row]));
    let created = 0;
    let protectedCount = 0;
    for (const item of BUILTIN_DROPDOWNS) {
      const row = byKey.get(dropdownIdentity(item.category, item.value));
      if (!row) {
        await tx.insert(dropdownOptions).values({ ...item, isSystem: true, isActive: true });
        created++;
      } else {
        // An operator's existing inactive default stays inactive. Protection is not
        // permission to silently reactivate or rename customer configuration.
        const parentValue = row.parentValue ?? item.parentValue ?? null;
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
