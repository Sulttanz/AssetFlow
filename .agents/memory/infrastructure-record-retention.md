---
name: Infrastructure record retention
description: Retention rules for AssetFlow server and infrastructure changes.
---

For AssetFlow infrastructure work, preserve existing PostgreSQL records and local filesystem uploads. Prefer nullable/additive schema changes, restrict destructive relationships, and soft-retire removable configuration rows so historical evidence remains available.

**Why:** The user explicitly requires preserving production data and on-premises/local-storage compatibility.

**How to apply:** Before infrastructure schema or lifecycle changes, verify migrations do not drop, reset, or overwrite existing data; retain status/audit history and avoid implicit file moves.
