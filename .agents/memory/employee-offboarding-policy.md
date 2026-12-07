---
name: Employee offboarding evidence
description: Lifecycle reporting and retention rules for employee offboarding history.
---

Offboarding cases and checklist evidence are retained audit history, including during an explicitly requested system-data reset. Retained evidence must block employee deletion rather than be removed with it.

**Why:** Employee clearance must remain auditable; the user explicitly required preserving employee and linked history.

**How to apply:** Classify new offboarding evidence as protected and use restrictive employee links. Run reset tests only against disposable databases.

Restoring or reopening an employee's workflow preserves historical completion metadata, but a previous completion must not count as completion of the current offboarding.

**Why:** Historical evidence and current lifecycle state answer different questions; combining them can produce completion totals larger than the eligible population.

**How to apply:** Scope dashboard completion counts to currently archived/inactive employees, not restored active employees or reopened offboarding cases.
