---
name: PostgreSQL catalog array types
description: Ensure catalog column-name arrays are parsed as JavaScript arrays by node-postgres.
---

When a PostgreSQL catalog query aggregates `pg_attribute.attname`, cast the value to `text` so the resulting array has type `text[]`. Node-postgres may return PostgreSQL `name[]` values as a string, which breaks code that checks the result with `Array.isArray`.

**Why:** A real PostgreSQL startup verification query returned an index's `name[]` columns as a PostgreSQL array literal instead of a JavaScript array.

**How to apply:** For catalog results consumed as JavaScript arrays, cast `name` values to `text` inside `ARRAY(...)` and verify the result through a real PostgreSQL connection.
