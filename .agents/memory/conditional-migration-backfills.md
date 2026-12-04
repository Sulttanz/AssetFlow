---
name: Conditional migration backfills
description: Safe backfills that may run against both complete and minimal legacy schemas.
---

When an additive startup migration backfills from an optional legacy table, guard the backfill when that source table is absent and allowlist only the exact statement in the startup migration validator. Development schema-sync tests may run migrations against intentionally minimal databases, so an unguarded `INSERT ... SELECT` can fail even when production schemas contain the source table. The validator rejects general-purpose `DO` blocks, so avoid broadening its accepted SQL.

**Why:** The first migration attempt failed in a reduced schema without the source relation; wrapping it in a conditional then hit the validator's rejection of unreviewed procedural SQL. A name-scoped, exact-statement allowance preserves both paths without weakening the general guard.

**How to apply:** Use this for additive startup/on-prem migrations that copy historical rows from tables not guaranteed to exist in isolated test schemas. Keep the allowance tied to the migration filename and normalized SQL text.
