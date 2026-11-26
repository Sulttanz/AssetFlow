---
name: Protected reference data
description: Stable dropdown identity, additive defaults, and preservation rules for governed reference data.
---

Recognized built-in reference values must be protected without silently replacing customer labels, order, active state, descriptions, or existing parent mappings. Existing inactive defaults, including legacy null availability, stay unavailable until an administrator re-enables them. New writes use boolean availability; nullable storage is retained only for legacy compatibility.

**Why:** The user requires built-ins to survive resets and upgrades while preserving existing configuration and asset records.

**How to apply:** Seed only missing defaults; fill missing protection/relationship metadata. Treat normalized category/value equality as the same identity while preserving the original persisted spelling, including on full-form updates that pass through trimming validation. Resolve a relationship to its target's actual saved key, not the spelling in the built-in definition.

Asset type parents use the existing text-based asset category value, not a new parallel ID taxonomy. Both legacy asset condition fields need reference protection; selecting a new condition can synchronize them, but unrelated edits must preserve distinct saved values.

**Why:** Existing domain records store text references; rewriting keys or collapsing historical fields can silently change customer data.

**How to apply:** Check referenced text values before deletion, renaming, moving, reparenting, or deactivation. Preserve unknown legacy selections in asset editors and prevent built-in protection bypass through alternate cleanup paths.

Audit each consumer's persisted identity rather than assuming all consumers of a shared lookup store use the same reference contract.

**Why:** A dropdown may appear as a label/value in one view but be referenced by ID elsewhere. Protecting only the visible value can leave historical records dangling.

**How to apply:** Inspect creation/update persistence for each consumer when extending reference guards, and protect historical references as well as active assignments.
