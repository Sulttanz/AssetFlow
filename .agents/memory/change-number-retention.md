---
name: Change number retention
description: Change references are permanent identifiers, not gapless counts of existing records.
---

Change numbering may contain gaps after failed or rolled-back operations. Never reset numbering to close those gaps or derive it from the number of remaining records.

**Why:** Concurrent requests and deletion must not reuse a previously allocated reference. Gapless numbering would compromise that guarantee.

**How to apply:** Preserve the persisted high-water mark during upgrades, retries, and maintenance. An initial upgrade can only account for historical references still present; already-deleted references cannot be reconstructed without independent historical evidence.
