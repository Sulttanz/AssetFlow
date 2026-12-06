---
name: CAB vote serialization
description: Transaction ordering rule for deriving a change's status from concurrent CAB votes.
---

When multiple CAB members vote on different assignments for one change, serialize the vote and status calculation on the parent change row inside one database transaction. CAB-derived status recalculation must also preserve terminal workflow states such as completed and cancelled.

**Why:** Locking an individual approval only coordinates requests for the same approver. Separate votes can otherwise derive and write the parent status from different snapshots.

**How to apply:** Keep parent-row locking ahead of the approval write, then calculate status from active decisions inside the same transaction. After acquiring the lock, do not let vote or membership cleanup recalculate a terminal change's status or lifecycle timestamps. Manual status overrides must use the same lock and vote snapshot; when a request clears CAB, preserve the requirement if active approvals appeared since its preflight read.

When any change update also assigns an account, acquire the account lock before the parent change lock, matching CAB removal's account-first order. Both explicit assignment and guarded lifecycle updates must follow this rule.

**Why:** A real start/removal race deadlocked when removal held the starting manager's account lock while start held the parent row and then tried to validate that same account. Updating only the start path leaves an inverted order against explicit assignment.

**How to apply:** Preserve the order account → change → approval. Tests for competing starts must allow the second transaction to wait on an account lock in the parent row's blocking chain.