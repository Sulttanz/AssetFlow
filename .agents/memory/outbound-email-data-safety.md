---
name: Outbound email data safety
description: Persistence changes for outbound email must not reset existing application data.
---

When adding outbound email settings, verification, or notification delivery, use additive schema and migration changes. Never reset, delete, or overwrite existing business records as part of email setup.

**Why:** The user explicitly required existing database records not be deleted, reset, or overwritten during the email-delivery work.

**How to apply:** Keep startup changes additive. Limit database writes to records explicitly managed through authorized email settings or feature flows, and use disposable database fixtures for tests.
