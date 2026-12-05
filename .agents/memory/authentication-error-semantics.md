---
name: Authentication error semantics
description: Distinguish expired sessions from incorrect credentials inside an authenticated account flow.
---

An HTTP 401 outside the dedicated login/password-verification and logout exceptions is interpreted by the client as loss of the authenticated session, clearing private caches and notifying other tabs. Logout revocation is broadcast only after a successful logout response; a failed logout request is not confirmation. Incorrect data within a successfully authenticated request, such as mistyping the current password during an account change, must use a recoverable validation response instead. Reserve 401 for a genuinely unauthenticated request.

**Why:** Treating a wrong current password as 401 unexpectedly signed a user out of the profile and revoked the apparent session in other tabs. A rejected logout request must not be treated as a confirmed cross-tab logout.

**How to apply:** When adding authenticated forms that check credentials or other user-provided proof, test both the server status and the client session/cache behavior after rejection. For logout, exclude its response from generic unauthorized handling and broadcast only from the success path.
