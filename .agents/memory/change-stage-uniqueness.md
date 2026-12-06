---
name: Change stage uniqueness
description: Safe handling of historical stages when enforcing one environment per change
---
Do not automatically merge or delete duplicate environment stages during upgrades. Stop the uniqueness migration and require explicit reconciliation if duplicates exist.

**Why:** Separate stage records can contain conflicting deployment evidence, notes, assignments and attempt history; choosing a survivor automatically could discard audit history.

**How to apply:** Check duplicate change/environment pairs before upgrades. Preserve all records on failure, and only reconcile historical conflicts with an explicit operator decision. Deployment retries belong to the existing stage's attempt history, not a second stage.

Keep previously shipped migration SQL byte-for-byte unchanged when adding preflight diagnostics; put the check in the runners before pending SQL executes.

**Why:** Existing installations record migration checksums. Editing even a non-destructive preflight into an applied migration blocks startup, despite passing fresh-database tests.

**How to apply:** Verify both pending/conflicting databases and an already-upgraded installation. Never repair this by modifying the customer's migration ledger.
