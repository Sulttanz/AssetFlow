---
name: Independent page-size preferences
description: Keep separately updated table page sizes isolated in per-user preferences.
---

Store each independently adjustable table page size in its own nullable user preference field instead of replacing a shared JSON object. After an asynchronous save fails, keep using the newest local selection and retry that latest value rather than an older queued one.

**Why:** Multiple open pages can save preferences at the same time; replacing one whole object can lose another page's concurrent update. Separate fields preserve each screen's own allowed values and default. Refetching a failed preference save can also replace the viewer's latest local choice with an older server value.

**How to apply:** When another paginated screen gains a saved page size, add its own profile preference field, validate its supported options on the server, and give it a distinct key in the shared page-size hook. For queued saves, capture the current selection for retries and keep the list usable during account-service failures.
