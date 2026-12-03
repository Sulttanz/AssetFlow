---
name: Governance HTTP authorization tests
description: Testing access rules in HTTP routes that derive permissions from persisted roles.
---

For HTTP integration tests of governance routes, create test users and persisted role assignments instead of mocking the shared storage permission methods.

**Why:** A storage-method spy did not grant the manager access in the isolated full-suite test run, while persisted roles exercised the real role-to-persona path and passed.

**How to apply:** Use isolated database integration tests with real test users and role records when verifying manager, auditor, or other persona-specific route behavior.

Page/API persona policy is an independent authorization layer in addition to route permissions. Adding a permission or sidebar link alone does not make a new workflow usable by a standard persona.

**Why:** Governance operators were denied by the central persona gate despite having the newly assigned action permissions; role-less test identities missed the failure.

**How to apply:** Cover standard manager, agent and auditor identities through persisted roles, including nested read APIs and legacy employee-scoped action endpoints used by the workflow.
