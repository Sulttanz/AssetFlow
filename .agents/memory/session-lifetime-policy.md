---
name: Session lifetime policy
description: Single active login, shared configurable idle policy, and store-expiration pitfalls
---

Allow only one active login per account. The eight-hour configurable sliding idle
default supersedes the former fixed ten-minute policy in both server and browser.
Background polling must not count as human activity in the browser.

**Why:** The user requested single-device session enforcement and removal of premature
logouts during active work, while retaining HTTP/HTTPS and authorization behavior.

**How to apply:** Keep browser inactivity and server-cookie policy synchronized.
Short configured windows must also shorten active-reader keepalive intervals. Preserve
the per-user lock when replacing a session and reject an older login even if a stale
request saves its session again. Reloading the active session must not rotate its login.

Use the session store's authoritative expiration for long-lived stream checks, not
the expiry embedded in a serialized session cookie.

**Why:** The PostgreSQL store's touch operation renews its expiry column without
rewriting the cookie JSON. Rechecking that old JSON timestamp incorrectly disconnects
active, renewed sessions.

**How to apply:** Require a live session returned by the expiration-enforcing store,
the correct account identity and latest-login binding, and an active account.
