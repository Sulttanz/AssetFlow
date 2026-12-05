---
name: Independent page-size preferences
description: Keep separately updated table page sizes isolated in per-user preferences.
---

Store each independently adjustable table page size in its own nullable user preference field instead of replacing a shared JSON object.

**Why:** Multiple open pages can save preferences at the same time; replacing one whole object can lose another page's concurrent update. Separate fields preserve each screen's own allowed values and default.

**How to apply:** When another paginated screen gains a saved page size, add its own profile preference field, validate its supported options on the server, and give it a distinct key in the shared page-size hook.
