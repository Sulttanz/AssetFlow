---
name: Asset handover custody
description: Authorization, acknowledgement, and accessory accounting for device handover receipts.
---

Only the account linked to a receipt's employee can view or acknowledge it as recipient. Acknowledgement requires the associated assignment to remain active and records the user and timestamp in the existing signature data.

Return receipts derive issued accessories from the latest issue receipt on the same active assignment. Persist only items confirmed returned in `includedAccessories`; record omitted issued items in the return receipt's notes as missing.

Only a System Administrator may verify an awaiting issue/replacement receipt on behalf of its assigned employee. Persist a distinct verification method, administrator ID and name, target employee, timestamp, and optional note on the receipt and in its audit event. Do not present this as an employee signature.

**Why:** Custody history must distinguish what was issued from what was physically returned without losing a missing-item audit trail or adding a second accessory ledger. Administrator verification also needs clear attribution without implying the employee personally signed.

**How to apply:** Keep self-service reads and acknowledgement scoped by the authenticated linked employee ID. Route on-behalf verification through the System Administrator permission and lock the pending receipt plus active assignment before updating. Resolve return accessories against the currently active assignment, and preserve missing items in the durable return receipt.
