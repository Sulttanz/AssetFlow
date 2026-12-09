---
name: Access governance evidence policy
description: Preservation and actor separation decisions for enterprise access governance
---

Preserve legacy grants without reinterpreting their provenance as newly approved requests. New requests require approval and separate technical fulfillment evidence before activation.

**Why:** The requested enterprise workflow must not silently activate access or rewrite existing entitlement history.

**How to apply:** Keep historical grants readable, restrict new selections to CMDB/infrastructure, and do not use the retired inline employee grant flow as a bypass.

Lifecycle evidence is retained independently of business-data reset choices. Operations that would remove its referenced grant or employee must fail atomically rather than cascade through evidence.

**Why:** Immutable audit history is part of the requested access governance contract; successful deletion is less important than evidence preservation.

**How to apply:** Classify new governance evidence/configuration tables explicitly in reset policy and verify retained foreign keys when adding tables.

Explicit time-bound renewals extend the existing grant in place instead of creating an overlapping entitlement.

**Why:** Renewal must preserve the original approval/provisioning evidence and must not become a general duplicate-request bypass.

**How to apply:** Keep renewals auditable and separate from ordinary new-request submission; a new time-bound request alone is not a renewal exception.
