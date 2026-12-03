---
name: Change stage uniqueness
description: Safe handling of historical stages when enforcing one environment per change
---
Do not automatically merge or delete duplicate environment stages during upgrades. Stop the uniqueness migration and require explicit reconciliation if duplicates exist.

**Why:** Separate stage records can contain conflicting deployment evidence, notes, assignments and attempt history; choosing a survivor automatically could discard audit history.

**How to apply:** Check duplicate change/environment pairs before upgrades. Preserve all records on failure, and only reconcile historical conflicts with an explicit operator decision. Deployment retries belong to the existing stage's attempt history, not a second stage.
