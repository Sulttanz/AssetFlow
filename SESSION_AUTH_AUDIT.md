# Session concurrency and lifetime audit

## Findings and changes

1. **Concurrent device sessions were permitted.** Authentication uses Passport and an
   Express session persisted by `connect-pg-simple` in PostgreSQL, not browser-local
   account state. Successful login now removes prior sessions under the existing
   per-user PostgreSQL advisory lock before saving the replacement session.
2. **Deletion alone was insufficient protection against stale session saves.** A session
   now carries its account's latest login timestamp. Deserialization and CAB stream
   eligibility compare that timestamp with the current account record. An older
   session cannot regain authenticated access by being saved after revocation.
3. **Two separate ten-minute timers existed.** Both the rolling cookie lifetime and
   browser inactivity timer now use the same configurable policy, with an eight-hour
   default. Normal reloads retain the active session ID. Active readers send throttled
   keepalive requests; shorter configured windows also shorten that throttle.
4. **Session payload types differed.** Revocation explicitly casts the session payload
   to JSONB so it works with either the application's text column or the session
   store's JSON column.
5. **Stream expiry checks could reject renewed sessions.** Store touch renews the
   PostgreSQL expiry column without updating the expiry embedded in the JSON payload.
   Streaming checks now rely on the store's enforced expiration rather than that stale
   embedded timestamp.

## Configuration and compatibility

- `SESSION_IDLE_TIMEOUT_MS`: defaults to `28800000` (eight hours); accepted range
  `60000`–`2592000000`. Invalid configuration fails explicitly.
- This is a **sliding idle window**, not an absolute eight-hour limit on active work.
- The signed-in API returns only the numeric idle policy, not environment secrets.
- Background GET polling does not reset the browser's human-activity timer.
- Cookies remain `HttpOnly`, `SameSite=Strict`, `Path=/`, with no `Domain` attribute.
- `COOKIE_SECURE=auto|true|false` and the existing `TRUST_PROXY` behavior are preserved.
  HTTPS detection honors Express's trusted-proxy boundary.
- Username/email login routes, authorization checks, logout cookie removal, account
  deactivation locking, Origin enforcement, and login rate limiting remain in place.
- On-prem installer reruns retain the configured idle policy unless explicitly
  overridden. `.env` remains `root:root` and `0600`; credentials are not rotated.
- No database schema migration or operational-data reset is required. The existing
  account login timestamp is updated on sign-in. Devices with legacy session metadata
  may need one fresh sign-in when adopting the new binding.

See `DEPLOY_ONPREM.md` for operator settings. Restart the service after changing them.

## Verification

All commands below exited **0** on the completed code:

| Check | Result |
| --- | --- |
| `npm run check` | Passed |
| Targeted session, cookie, deactivation, stream, frontend-auth and installer tests | 75 passed; no skips |
| `npm test` | Main suite: 140 files, 1,095 passed, two expected skips; isolated suites: six passed |
| `npm run build` | Passed, including the runtime dependency audit and fresh-install baseline generation |
| `bash -n scripts/onprem-install.sh scripts/onprem-upgrade.sh` | Passed |
| `git diff --check` | Passed |

The full test command therefore passed **1,101 tests** in total. Its two intentional
skips remain the opt-in comprehensive seed and separately exercised CAB schema probe.
Real disposable-PostgreSQL HTTP tests cover proxy/HTTP cookie flags, second-login
revocation, simultaneous login ordering, unrelated-user isolation, stale-session
restoration, sliding renewal beyond the original expiry, and stable session IDs on
reload. Frontend tests cover configured inactivity, active-reader keepalive, ignored
GET polling, and existing 401 session clearing/redirect behavior.

The development application was restarted successfully, `/api/health` returned
`{"status":"ok"}`, and the public sign-in page rendered. No application data was cleared
and no published deployment or customer's on-prem server was modified.
