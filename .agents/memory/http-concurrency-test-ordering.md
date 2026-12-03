---
name: HTTP concurrency test ordering
description: Keep concurrent HTTP regression tests deterministic when a specific request commit order matters
---

When a concurrency test requires a specific lifecycle ordering, coordinate requests by their semantic operation (such as `submitted` versus `draft`), not by whichever request reaches a mocked storage method first. Release the dependent request only after the first storage transaction resolves.

**Why:** Concurrent HTTP requests do not guarantee arrival order. A barrier based on call count can accidentally let a stale edit commit before the transition it is supposed to follow.

**How to apply:** In PostgreSQL-backed route tests that assert commit order, gate by the request's intended status or operation and release after the prior transaction commits.
