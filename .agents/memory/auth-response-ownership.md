---
name: Authentication response ownership
description: Prevent requests made for an old session from overwriting a newer authentication decision
---

Treat logout or account replacement as authoritative over older session checks,
including checks paused while reading their JSON body. Preserve an explicit
signed-out state rather than deleting the authentication cache while its
observer is still mounted.

**Why:** Removing the whole cache during logout can cause the mounted auth
observer to start another request. Cancelling just the original request is not
enough if that replacement request can return stale authenticated data.
Also, a recheck can leave its identity-guarded query function on a shared query;
a successful login must fetch complete permissions for the new session instead
of accidentally reusing the previous account's guard.

**How to apply:** Test with deferred network responses and deferred response
bodies. Check both the authenticated identity and private cache after logout or
account replacement, not just whether a network request was cancelled. Do not
use the abbreviated login response as a substitute for complete permissions.
