---
name: Asset handover custody
description: Authorization, acknowledgement, and accessory accounting for device handover receipts.
---

Only the account linked to a receipt's employee can view or acknowledge it as recipient. Acknowledgement requires the associated assignment to remain active and records the user and timestamp in the existing signature data.

Return receipts derive issued accessories from the latest issue receipt on the same active assignment. Persist only items confirmed returned in `includedAccessories`; record omitted issued items in the return receipt's notes as missing.

**Why:** Custody history must distinguish what was issued from what was physically returned without losing a missing-item audit trail or adding a second accessory ledger.

**How to apply:** Keep reads and acknowledgement scoped by the authenticated linked employee ID. Resolve return accessories against the currently active assignment, and preserve missing items in the durable return receipt.
