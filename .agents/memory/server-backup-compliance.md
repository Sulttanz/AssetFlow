---
name: Server backup compliance
description: Validation boundaries for production and critical server backup policies
---

Require an explicit backup decision for new production or critical servers. Require a backup method when backups are enabled, and a reason when they are disabled. On updates, enforce these requirements when the policy itself changes; do not block unrelated edits to legacy records that predate the policy.

**Why:** Existing deployments can contain incomplete historic backup fields, and users must still be able to maintain those records without silently changing or migrating their data.

**How to apply:** Keep create and policy-change validation strict, but compare old and new backup policy fields before applying validation to updates.
