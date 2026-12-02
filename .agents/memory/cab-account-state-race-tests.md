---
name: CAB account-state race tests
description: Test ordering between CAB votes and account deactivation at the PostgreSQL lock boundary.
---

Concurrency tests for a vote racing an account-state update should hold the actual user row in a transaction and confirm the vote is waiting on that lock before committing deactivation. Voting must lock the approver row before locking its approval: permanent deletion locks the user first, then its foreign-key action updates CAB approvals, so the reverse order can deadlock.

**Why:** The vote checks account activity under `FOR UPDATE`; a meaningful regression test must exercise that conflict rather than only delay one request in application code. PostgreSQL also reported a real lock cycle when a vote held the approval row while deletion held the user row and tried to clear the approval's live approver reference.

**How to apply:** For future CAB account-state race cases, use the isolated PostgreSQL test schema and coordinate at the row lock, then assert both the vote record and parent change status. Account operations and vote transactions should acquire the approver row before CAB approval rows. When multiple operations queue behind one held row, later waiters may list the first waiter—not the root lock holder—in `pg_blocking_pids`; count relevant lock-waiting queries rather than matching only the original blocker PID.
