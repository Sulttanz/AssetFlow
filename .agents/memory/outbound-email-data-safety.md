---
name: Outbound email data safety
description: Persistence changes for outbound email must not reset existing application data.
---

When adding outbound email settings, verification, or notification delivery, use additive schema and migration changes. Never reset, delete, or overwrite existing business records as part of email setup.

**Why:** The user explicitly required existing database records not be deleted, reset, or overwritten during the email-delivery work.

**How to apply:** Keep startup changes additive. Limit database writes to records explicitly managed through authorized email settings or feature flows, and use disposable database fixtures for tests.

## Offboarding recipient consolidation
When simplifying offboarding recipient settings, move existing group-specific custom addresses into one deduplicated CC list; keep the Human Resources list separate.

**Why:** the user chose this behavior so saved addresses remain editable after the redundant per-group inputs are removed. Older clients also need to retain CC entries when they submit the legacy group-only shape.

**How to apply:** preserve every saved address during normalization, avoid duplicate delivery entries, and keep recipient delivery audit records intact. If an older client omits `ccEmails`, merge the stored CC list; only an explicit CC list replaces it.
