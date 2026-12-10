# On-Premises Upgrade Runbook

This runbook upgrades a staged, built release on a Linux host. The application applies its
allowlisted, additive SQL migrations during startup, before it accepts application traffic.
The upgrade script takes a PostgreSQL backup, installs the release's locked build/runtime
dependencies, reloads systemd before restarting its selected unit, verifies the service is
active, and waits for the database-backed `GET /api/health` readiness check.

## Fresh Ubuntu/Debian installation

For a new Ubuntu or Debian server, the repository includes a one-command installer. Run it
from a trusted terminal as root (or through `sudo`); it installs Git, build tools, and
PostgreSQL, then clones or fast-forwards the official repository into `/opt/assetflow`.
It keeps an already-installed supported Node.js LTS (22 or newer); otherwise it configures
the signed NodeSource Node 22 repository and installs/upgrades Node.js from there. Before
apt runs, it removes stale NodeSource list and keyring files so an obsolete repository entry
cannot prevent package setup. Dependency installation uses the public npm registry; the
lockfile contains public npm tarball URLs, and the installer clears inherited Replit-specific
registry/proxy overrides before running `npm ci`:

```sh
curl --fail --silent --show-error --location \
  https://raw.githubusercontent.com/Sulttanz/AssetFlow/main/scripts/onprem-install.sh | sudo bash
```

For an existing `/opt/assetflow` installation, the same command first creates a private,
timestamped backup under `/var/backups/assetflow/`. It includes a PostgreSQL custom-format
dump when the local application database exists, plus `.env`, the systemd unit, TLS
certificates/configuration, and the managed Nginx site/link. If the database exists but
cannot be backed up, the installer stops before changing the checkout or service. It refuses
to overwrite an unrelated directory or switch the existing database/role, automatically
stashes local Git changes before updating `origin/main`, and does not reset existing role
passwords or database ownership.

Existing `.env` files are preserved byte-for-byte by default. The installer reads settings
without executing the file; it supplies safe defaults through systemd for missing non-secret
runtime settings. To intentionally rewrite installer-managed settings after the backup, use
`UPDATE_EXISTING_ENV=true`. Existing environment values remain the default; use the flag
only when you intend the supplied installer settings to replace them. A missing existing
`SESSION_SECRET`, missing database credentials, or non-local/mismatched `DATABASE_URL`
causes the upgrade to stop rather than generating new credentials or redirecting the app.
Fresh installs create a new protected `.env`.

The installer preserves existing users, passwords, database records, and local upload file
contents. Before rebuilding, it repairs the dedicated `assetflow` account and makes the
application checkout, `dist/`, `node_modules/`, and configured upload directory service-owned.
It refuses upload paths inside `dist/` or `node_modules/`, which are rebuilt. Uploaded file
bytes are never changed; local upload directories that need permission repair use mode
`0750`, and files use mode `0640`. Existing external mounts that the service can already
read and write retain their ownership and permissions.
`.env` and `.env.*` files are excluded from ownership repair; the active `.env` remains
root-owned, mode `0600`, and byte-for-byte unchanged unless `UPDATE_EXISTING_ENV=true` is
explicitly requested. The installer verifies a non-empty `dist/index.js`, configures and
starts `assetflow.service` **once**, confirms that the service is active, and waits for
`/api/health`.

The installer runs `npm run build:onprem` as the unprivileged `assetflow` build user. If the
host npm version differs from `package.json`'s `packageManager` pin, the installer installs
that exact npm version under `/var/lib/assetflow/tooling/npm/` and uses it for the build.
It does not replace the host's npm installation or require manual version switching.
`build:onprem` uses `npm ci --include=dev` before `npm run build`, so Vite, esbuild,
TypeScript tooling, and the `tsx` baseline generator remain available even when the
calling environment exports `NODE_ENV=production` or omits development dependencies by
default. These tools stay in `devDependencies`; the production build audit blocks
unapproved high/critical runtime advisories. It has one exact, warning-only build exception
for `GHSA-2756-j7rr-9464` (`unzipper <=0.12.3`) through the verified ExcelJS dependency
chain. The warning means the vulnerability remains; the full dependency audit continues to
report it. Systemd still runs with `NODE_ENV=production`. The service account owns the
checkout and build artifacts so automated upgrades can repair stale files and rebuild
without root-owned leftovers. A compromised application process can therefore modify its
checkout; `.env` remains excluded from that ownership and root-only.

The build generates `dist/onprem-bootstrap.sql` from the complete Drizzle schema. On the
first startup, under the same advisory lock as the migration runner, the app checks the
current application schema:

- **Empty schema:** applies the complete baseline SQL in a transaction, then applies
  `migrations/onprem/` in filename order.
- **Existing schema with core tables:** skips the baseline entirely and runs only unapplied
  additive migrations. No `drizzle-kit push` or destructive reconciliation runs on startup.
- **Non-empty but incomplete schema:** fails with a readable diagnostic naming missing
  core tables. Restore or repair that installation; automatic bootstrap will not overwrite
  partially provisioned customer data.

The migration ledger is in the separate `onprem_deploy` schema, with checksums and one
transaction per migration. If a later migration fails, its transaction is rolled back;
the completed baseline and recorded migrations remain safe to retry. Production does not
need `drizzle-kit` or other development dependencies to bootstrap. Ship the entire `dist/`
directory, **including `onprem-bootstrap.sql`**, with every built release.

Before the original risk-governance migration runs for an unrecorded deployment, a
transactional preflight assigns new numbers only to duplicate, null, or blank historical
risk numbers. One row retains each existing number, all risk records are retained, and
the original/replacement references are recorded in `onprem_deploy.risk_number_repairs`.
The sequence is advanced past existing generated numbers. The historical SQL file remains
unchanged so existing installations continue to pass their recorded checksum checks.

On a fresh database only, it uses the application's one-time setup API to create the
`admin` System Administrator. A new cryptographically random password is generated for that
account, stored in PostgreSQL only as the application's scrypt password hash, and printed
once in the installer summary. Save it securely before closing the terminal; it is not
written in plaintext to `.env`. If an account already exists, the installer does not reset
or print its password. Each fresh database gets a newly generated password; rerunning an
installer must not unexpectedly rotate credentials on a live system.

Database and session secrets are generated on first install and stored in
`/opt/assetflow/.env`, owned by root with mode `0600`. The systemd manager reads this file
and injects its values into the non-root `assetflow` process. The application directory is
not writable by the service account after the build, so the process cannot replace the
root-only `.env`; only its upload directories and private home are writable. Keep any
operator-added environment variables in `.env`; the installer leaves the file untouched on
normal upgrades and preserves unmanaged entries when `UPDATE_EXISTING_ENV=true`. Prefer one
raw `KEY=value` assignment per line with no `export`, expansion, or
multiline values. The installer can also read whitespace around assignments, `export`
prefixes, single/double quoted single-line values, and trailing comments (after whitespace).
It never executes or sources this file. Installer-managed values are rewritten in a
consistent systemd-compatible format only when `UPDATE_EXISTING_ENV=true`; otherwise missing
non-secret defaults are supplied in the systemd unit and the original file bytes are kept.
Malformed
credentials fail with a diagnostic instead of being silently replaced. Existing role
credentials cannot be regenerated if their managed password has been lost: restore the
root-only environment file before retrying.

### Local changes, uploads, and the completion summary

On an existing Git checkout, the installer saves modified, staged, and untracked
files (including untracked `server/uploads/` files) in an
`onprem-install-auto-<timestamp>` stash before fetching and fast-forwarding `main`.
The root `.env` and `.env.*` files are excluded from the stash. Git-ignored files
are left in place, not added to Git. After updating, the installer attempts to
restore the stash, including the staged index.

If restoration conflicts, the saved stash is retained and its commit reference is
printed both in the warning and final summary. The installer discards the
conflicting tracked merge result and builds clean upstream tracked code; it does
not run `git clean` or delete untracked/ignored uploads. Uploads whose paths now
collide with upstream files may remain only in the retained stash until manually
recovered. Review the stash and restore individual files as appropriate:

```bash
sudo git -C /opt/assetflow stash list
sudo git -C /opt/assetflow stash show --stat <printed-stash-reference>
# After reviewing the changes; this can require manual conflict resolution:
sudo git -C /opt/assetflow stash apply --index <printed-stash-reference>
```

Fetch/network errors or diverged local commits still stop safely rather than
discarding commits or pretending that an update succeeded. Any automatically
created stash remains available at the printed reference.

After successful health checks and administrator setup, every run prints the
server hostname and IPv4 addresses, HTTP and HTTPS URLs, health status, service-status
command, protected `.env` path, database name/user/host/port and PostgreSQL password,
local-change restore status, TLS reuse/generation status, backup location, and a browser
hard-refresh reminder. The summary prints the PostgreSQL password in the root terminal;
restrict access to terminal logs and scrollback. Fresh administrator setup prints the
new one-time password and a save-now reminder. Existing installations report that user
accounts were preserved. An existing application password cannot be recovered from its
database hash; use the existing password manager. Existing database credentials are read
from `.env` and displayed in the summary. Existing `.env` files remain
byte-for-byte unchanged by default. `UPDATE_EXISTING_ENV=true` is the explicit opt-in
for updating installer-managed values after a backup.

### Upgrading an existing `/opt/assetflow` host

1. Confirm `/var/backups/assetflow` is on persistent storage, outside `/opt/assetflow`,
   and has room for a full database dump plus configuration files.
2. Run `sudo bash /opt/assetflow/scripts/onprem-install.sh` (or the trusted current
   installer source). The installer verifies the current local database settings, creates
   the timestamped backup, updates the checkout, rebuilds, starts the systemd service, and
   waits for `/api/health`.
3. Keep the backup until the application and existing uploaded files are verified. The app
   applies only pending, checksum-verified, additive SQL migrations from
   `migrations/onprem/` during startup; it never runs schema push during an upgrade.

To intentionally change installer-managed `.env` values, use
`UPDATE_EXISTING_ENV=true`. Existing database names, roles, passwords, and database URLs
cannot be redirected by installer arguments. HTTPS certificate replacement requires
`ALLOW_TLS_REPLACEMENT=true`; replacing the managed Nginx site requires
`ALLOW_TLS_CONFIG_UPDATE=true`.

`APP_DIR` defaults to `/opt/assetflow`. Custom paths must be a dedicated directory below
`/opt/` or `/srv/`; the installer canonicalizes and validates the path before ownership or
cleanup operations. Symlinked path components are rejected unless the operator deliberately
sets `ALLOW_SYMLINK_APP_DIR=1`, in which case the canonical destination must still satisfy
these restrictions. A symlinked `.env` is always rejected.

The installer configures host-native Nginx to proxy HTTP on port `80` to AssetFlow on
port `5000`. With `ENABLE_HTTPS=true`, Nginx also serves HTTPS on port `443`, and the
application binds to `127.0.0.1` by default. Without TLS, HTTP remains available and the
application binds to `0.0.0.0` by default. The summary prints both URLs and marks HTTPS
as not configured when TLS is disabled. Configure the host firewall before exposing the
service publicly.

Useful service commands:

```sh
sudo systemctl status assetflow
sudo journalctl -u assetflow -f
sudo systemctl restart assetflow
```

The installer script is `scripts/onprem-install.sh`; inspect it before piping it to a root
shell. It is intended for a fresh Ubuntu/Debian host. Nginx HTTP proxying is configured
automatically; TLS configuration is opt-in. The installer does not automatically change
firewall rules or configure scheduled backups.
Use the upgrade procedure below for subsequent staged releases.

PostgreSQL connection acquisition is bounded to 10 seconds for the native `pg` pool.
The cross-instance CAB `LISTEN` connection uses `pg` for standard/local PostgreSQL
and the Neon client only for Neon endpoints. Both use a direct, non-transaction-pooled
connection; the listener also sends a lightweight `SELECT 1` heartbeat every 20 seconds
and enables TCP keepalive for native PostgreSQL. This prevents idle network paths or
PostgreSQL idle-session policies near 30 seconds from repeatedly dropping the listener.
Heartbeats have a 10-second deadline; failed or stalled connections are closed before
reconnecting. The listener uses `CAB_EVENTS_DATABASE_URL` when provided, otherwise
`DATABASE_URL`; known transaction-pooling endpoints are rejected (Neon's fallback
`-pooler` host is converted to its direct endpoint). A dedicated URL selects its driver
from that endpoint rather than inheriting an unrelated main-database driver. Only when
using a custom Neon proxy, set `CAB_EVENTS_DB_DRIVER=neon` explicitly if needed.
On a disconnect it logs one warning per reconnect attempt, not separate `error`/`end`
warnings, and retries with exponential backoff
from 2 seconds up to 30 seconds, resetting only after a stable connection window.
Intentional shutdowns do not log disconnect/retry warnings.
Health probes have connection and total-request timeouts within a 180-second installation
readiness window. `systemctl start` alone is not a readiness signal (`Type=simple`); the
installer and upgrade script check `/api/health` after startup. For unusually large
upgrades, monitor the journal rather than repeatedly restarting a migration in progress.

On `SIGTERM`/`SIGINT`, the app stops accepting requests, drains active HTTP requests,
stops its scheduled workers and CAB streams/listener, and closes the database pool.
It has a 25-second internal deadline; the generated unit allows `TimeoutStopSec=30`.
If drain fails or times out, it exits nonzero so the failure is visible to the service manager.

## HTTPS and session cookies

### Optional Ubuntu 24.04 / Debian Nginx proxy

From a reviewed release checkout, opt into TLS when running the installer:

```sh
sudo env ENABLE_HTTPS=true TLS_SERVER_NAME=192.168.6.1 \
  bash scripts/onprem-install.sh
```

Use your real IPv4 address or DNS hostname, not the literal example. **When both
`TLS_CERT_FILE` and `TLS_KEY_FILE` are omitted (or empty), HTTPS installation automatically
generates the certificate and private key on the server if no existing pair is present.**
No separate certificate-generation command or certificate download is required.
The helper generates a one-year self-signed certificate with an
IP or DNS **Subject Alternative Name**, matching the name you provided. Browsers will
warn until that certificate is trusted through your organization's approved process.
For production, prefer an organizational/public CA certificate and manage its renewal.

To supply your own PEM full certificate chain and matching, unencrypted private key:

```sh
sudo env ENABLE_HTTPS=true TLS_SERVER_NAME=assetflow.example.internal \
  TLS_CERT_FILE=/secure/path/fullchain.pem TLS_KEY_FILE=/secure/path/private-key.pem \
  bash scripts/onprem-install.sh
```

`scripts/onprem-https.sh` installs Nginx if missing, copies the certificate/key to
`/etc/assetflow/tls/`, and creates only the managed
`/etc/nginx/sites-available/assetflow-https.conf` site and its enabled symlink.
The TLS directory is root-only (`0700`), the private key is `root:root` mode `0600`,
and existing valid certificates are reused on reruns. Supplied certificates are checked
for expiry, SAN/name match, and key match before activation. It refuses to overwrite an
unmanaged site with the same filename. `nginx -t` runs before reload/start; validation
failure restores the previous AssetFlow site and certificate/key files. HTTP-only
installations use `scripts/onprem-http.sh`, which proxies port 80 to the application.
Both helpers disable only the stock Debian/Ubuntu Nginx welcome site; customized defaults
are left untouched and require operator review. In HTTPS mode both ports 80 and 443 proxy
to the application, so plain HTTP remains usable without redirecting to HTTPS. On reruns,
existing certificate bytes/metadata and an unchanged managed site are left alone.
Replacing an existing certificate pair requires `ALLOW_TLS_REPLACEMENT=true`;
changing/re-enabling a customized managed site requires `ALLOW_TLS_CONFIG_UPDATE=true`.
The previous installer-generated HTTP-to-HTTPS redirect configuration migrates
automatically to the HTTP proxy. Both paths create private timestamped backups before
modifying existing files.

The final certificate is `/etc/assetflow/tls/server.crt` (`root:root`, `0644`) and the
private key is `/etc/assetflow/tls/server.key` (`root:root`, `0600`). A normal rerun
validates and reuses this pair without rewriting the files or changing their contents.
Expired, mismatched, or incomplete existing pairs fail clearly rather than being
silently replaced. Provide both custom paths together if using an operator certificate.

To **deliberately replace** the existing pair with a newly generated self-signed pair:

```sh
sudo env TLS_SERVER_NAME=192.168.6.1 TLS_REGENERATE=true ALLOW_TLS_REPLACEMENT=true \
  bash /opt/assetflow/scripts/onprem-https.sh
```

The full installer also accepts `ENABLE_HTTPS=true TLS_REGENERATE=true ALLOW_TLS_REPLACEMENT=true`.
Do not combine
regeneration with custom certificate paths. Regeneration changes the key and certificate
fingerprint, so clients that trust/pin the old self-signed certificate must trust the new
one through the approved process. Nginx validation runs before enabling/start/reload.

The proxy listens on **80** and **443**; the HTTPS listener uses TLS 1.2/1.3. Both listeners
forward to `127.0.0.1:5000` (or the configured application port), preserve
the Host header, replaces client-supplied forwarded headers, and disables response
buffering for event streams. This host-native helper is **not** a ModSecurity/OWASP CRS
installation; the separate `deployment/onprem/` WAF deployment remains available.
Do not enable both proxies on the same host ports without adapting the deployment.

For an existing installation, you can configure only the proxy without rebuilding or
touching database credentials:

```sh
sudo env TLS_SERVER_NAME=192.168.6.1 APP_PORT=5000 \
  bash /opt/assetflow/scripts/onprem-https.sh
sudoedit /opt/assetflow/.env
# Set HOST=127.0.0.1, TRUST_PROXY=loopback, COOKIE_SECURE=auto.
# Preserve all other lines, especially DATABASE_URL and SESSION_SECRET.
sudo systemctl restart assetflow
```

The standalone helper does not edit `.env` or restart AssetFlow. Repeat it with new
`TLS_CERT_FILE` / `TLS_KEY_FILE` paths when replacing certificates, and arrange expiry
monitoring/renewal separately. Confirm DNS points at the server when using a hostname.

### Cookie and proxy environment settings

| Variable | Values and behavior |
| --- | --- |
| `COOKIE_SECURE=auto` | Default. Session cookies carry `Secure` on HTTPS and omit it on HTTP. HTTPS is determined by Express `req.secure`, including forwarding headers **only from a configured trusted proxy**. |
| `COOKIE_SECURE=true` | HTTPS-only. Login cannot establish a browser session over plain HTTP because no secure cookie is emitted there. Recommended after moving entirely to HTTPS. |
| `COOKIE_SECURE=false` | Explicit HTTP compatibility; cookies lack `Secure`, even on HTTPS. Use only for controlled local/test environments. |
| `TRUST_PROXY` | Application default: `1` proxy hop. Installer default: `loopback`, appropriate for host-native Nginx. Also accepts `false`/`0`, bounded hop counts, or comma-separated trusted IP/CIDR ranges. Avoid unrestricted `true`. |
| `SESSION_IDLE_TIMEOUT_MS` | Defaults to `28800000` (8 hours). Sets the rolling session-cookie and PostgreSQL session idle lifetime, and the signed-in browser's inactivity logout. Active requests renew the cookie/store expiry; background GET polling does not reset the browser's inactivity clock. Configure `60000` through `2592000000` milliseconds. |
| `HOST` | HTTPS installer default: `127.0.0.1`; HTTP-only default: `0.0.0.0`. Explicit `HOST=0.0.0.0` permits controlled direct HTTP access alongside the proxy, subject to firewall restrictions. |
| `PORT` | Existing application port setting; defaults to `5000`. The installer passes this same port to Nginx and the health check. |
| `BIND_HOST` / `BIND_PORT` | Optional explicit server-bind aliases that take precedence over `HOST` / `PORT`. The installer normalizes these into its managed `HOST` / `PORT` values. Without an explicit host, `ENABLE_HTTPS=true` defaults the app to `127.0.0.1`; HTTP-only mode remains `0.0.0.0`. |
| `HSTS_ENABLED=false` | Optional local/mixed-protocol override. By default production HTTPS responses send HSTS. Disable it only where intentionally testing HTTP on the same hostname; browsers retain earlier HSTS policy until it expires/is cleared. |

`HttpOnly`, `SameSite=Strict`, server-side PostgreSQL sessions, Origin checks, password
hashing, and login rate limiting remain enabled. A successful sign-in invalidates the
user's older sessions before saving the new one; simultaneous sign-ins serialize through
the same PostgreSQL account lock used for deactivation. Sessions also carry the latest
persisted login timestamp, so a revoked session cannot regain access if an older in-flight
request saves it again. Page reloads reuse the current session; only a new successful
login changes that timestamp. The timeout is a sliding idle window, not an absolute
eight-hour cap on an actively used session. None of these options changes the
root-only `.env` ownership, generated database password, administrator password, or
the unprivileged `assetflow` service account. Installer reruns retain existing
`TRUST_PROXY`, `COOKIE_SECURE`, and `SESSION_IDLE_TIMEOUT_MS` settings unless explicitly
overridden.

Never expose port 5000 publicly while trusting arbitrary forwarded headers. With
host-native Nginx use `TRUST_PROXY=loopback`; with Docker use a known proxy address/subnet
or a private single-hop network with no externally published application port.
Only trusted proxies should be able to assert `X-Forwarded-Proto: https`.

### Firewall and plain HTTP compatibility

For HTTPS deployments, keep SSH/management access allowed before changing UFW.
Review existing rules and permit TCP **443** and **80** when both protocols should be reachable.
Keep TCP **5000** blocked externally, or leave AssetFlow bound to loopback:

```sh
sudo ufw allow OpenSSH
sudo ufw allow 443/tcp
sudo ufw allow 80/tcp   # AssetFlow HTTP proxy.
sudo ufw status numbered
# Remove any existing public allow rule for port 5000; do not blindly enable UFW
# or remove management rules on a remote server.
```

For an explicitly authorized HTTP-only LAN installation, configure
`HOST=0.0.0.0`, `COOKIE_SECURE=auto` (or `false`), and `TRUST_PROXY=false` when no proxy
is used. A restricted LAN rule could be:

```sh
sudo ufw allow from 192.168.6.0/24 to any port 5000 proto tcp
```

Then `http://192.168.6.1:5000` supports sign-in. HTTP transmits credentials/session cookies
without encryption; it is not a secure substitute for HTTPS and must not be Internet-facing.
Cookies are hostname-scoped, not port-scoped: prefer HTTPS-only for a hostname used in
production rather than mixing protocols under it.

To verify a deployment, sign in through the browser at the intended URL and inspect the
Network responses: `POST /api/login` should return `200` with `Set-Cookie` (including
`Secure` for HTTPS), and the following `GET /api/user` should return `200` with the
authenticated user. Do not copy cookie values into logs or tickets. Confirm the TLS
certificate/name is trusted; bypassing certificate warnings is not a production fix.

## Prerequisites

- PostgreSQL server 16, 17, or 18, with client utilities such as `pg_dump`
  compatible with that server version.
- Node.js **22+ LTS**, npm, `curl`, and an installed process manager.
- The release source staged in its final directory, including `package.json`,
  `package-lock.json`, on-prem helper scripts, static assets, `migrations/onprem/`, and
  `docs/system-manual/`. The upgrade script builds `dist/` itself.
- A service environment file or secrets manager that provides `DATABASE_URL` and a
  `SESSION_SECRET` of at least 32 characters. Do not put secrets in this repository or
  shell command arguments.
- PostgreSQL credentials must permit reading the database for backup and applying the
  application's additive migrations.

## Upgrade

1. Stage the release artifact and verify it corresponds to the intended release.
2. Set `RELEASE_DIR`, `BACKUP_DIR`, and the service-manager settings below. Provide
   `DATABASE_URL` to the upgrade process from the organization's secret manager or a
   restricted operator environment; the running service separately receives
   `DATABASE_URL`, `SESSION_SECRET`, and other production settings from its secure service
   configuration. The script writes a mode-600 temporary PostgreSQL service file for
   `pg_dump` so the connection password is not placed in the `pg_dump` command line.
3. Run `scripts/onprem-upgrade.sh` as an operator authorized to create database backups
   and restart the application service. The script:
   - creates a custom-format `pg_dump` backup with owner-only file permissions in an
     exclusively created timestamp/PID/random directory and backs up `.env` before changing
     ownership, dependencies, or build output. Existing backups are never overwritten;
   - repairs ownership of the application checkout and configured uploads without changing
     `.env` bytes or uploaded file contents;
   - aligns npm to the exact `packageManager` version in `package.json`, then runs
     `npm run build:onprem` to install locked development/runtime dependencies and create
     the complete production release;
   - verifies a non-empty `dist/index.js`, reloads systemd and restarts the selected unit
     (or restarts the selected PM2 or Docker process);
   - waits up to 60 seconds for the systemd unit to be active and for `/api/health` to
     confirm the application connected to PostgreSQL and completed startup migrations.
4. If health checks fail, inspect service logs and leave the backup in place. Restore a
   backup only under the organization's approved recovery procedure; restoring overwrites
   database changes made after the backup.

`BACKUP_DIR` defaults to `/var/backups/assetflow` and must be outside the canonical
`RELEASE_DIR`. Provision it on persistent storage with sufficient space, writable only
by the authorized deployment operator. Do not store backups in a replaced release directory
or an ephemeral container. A failed `pg_dump` blocks deployment; any partial dump from that
failed run must not be treated as a valid restore point. Configure independent retention,
off-host copies, and restore testing for these backups.

### systemd (default)

```sh
export RELEASE_DIR=/opt/it-platform/current
export BACKUP_DIR=/var/backups/it-platform
export SERVICE_MANAGER=systemd
export SYSTEMD_SERVICE=it-platform.service
scripts/onprem-upgrade.sh
```

Run the script as the deployment operator with write access to the release and backup
directories plus narrowly scoped `sudo` permission to repair ownership and restart/check
the unit. The script does not require a separate manual `chown`, npm version switch, or
`npm run build`. The service unit should load secrets using `EnvironmentFile=` or a systemd
credentials mechanism. Do not place secret values in command arguments.

### PM2

```sh
export RELEASE_DIR=/opt/it-platform/current
export BACKUP_DIR=/var/backups/it-platform
export SERVICE_MANAGER=pm2
export PM2_APP=it-platform
scripts/onprem-upgrade.sh
```

Configure the PM2 ecosystem/service environment securely so the app receives its
database and session settings after `--update-env`.

### Docker

For a pre-created container running the staged release (for example, with the release
directory bind-mounted into the container):

```sh
export RELEASE_DIR=/opt/it-platform/current
export BACKUP_DIR=/var/backups/it-platform
export SERVICE_MANAGER=docker
export DOCKER_CONTAINER=it-platform
scripts/onprem-upgrade.sh
```

For Compose-managed deployments, build/stage the new image and update the Compose release
first, then use the Compose restart mode so the new image is recreated:

```sh
export RELEASE_DIR=/opt/it-platform/current
export BACKUP_DIR=/var/backups/it-platform
export SERVICE_MANAGER=docker-compose
export DOCKER_COMPOSE_SERVICE=app
scripts/onprem-upgrade.sh
```

Persist PostgreSQL backups outside ephemeral containers and configure application secrets
through the deployment secret store.

## Migration and seed safety

- Startup migrations use the `onprem_deploy.sql_migrations` ledger, verify migration
  checksums, serialize concurrent instances, and reject unsupported/destructive SQL.
- Default catalog synchronization inserts missing built-in records but does not replace
  tenant records. System Manual synchronization uses stable source slugs, versions changed
  repository content, and leaves unchanged guides untouched.
- Permission/role synchronization adds missing standard permission mappings; it does not
  overwrite users or user-role assignments. This upgrade process does not run sample-data
  seeders or a data-clear/reset operation.
- The readiness endpoint returns only a health status and HTTP 503 when the database is
  unavailable; it does not disclose connection details.

The administrator-only in-app **Check for Updates** action checks
`UPDATE_AVAILABLE_VERSION` first, then a configured `GITHUB_RELEASE_API_URL` or
`RELEASE_REPO_URL`. It reports version status only; it does not download or install code.
After reviewing a release, the on-premises operator stages and applies it with this
runbook. GitHub checks use public release/tag information and never return the configured
repository URL or credentials to the client.

## Optional administrator-triggered update adapters

The in-app **Apply Update** action never runs on Replit; published Replit projects return
`republish_required` and must be promoted with **Republish**. For self-hosted production,
automatic execution is disabled unless all of these deployment-owned environment variables
point to absolute, executable, non-group/world-writable files:

- `SELF_HOSTED_UPDATE_BACKUP_CHECK_SCRIPT`: create and verify a fresh database backup; exit
  nonzero to stop before release changes.
- `SELF_HOSTED_UPDATE_SCRIPT`: fetch/checkout and stage the checked release tag, then install
  and build it. It receives the tag as its positional argument and
  `UPDATE_TARGET_VERSION`. It must not restart the live service.
- `SELF_HOSTED_UPDATE_RESTART_SCRIPT`: run detached to activate the staged release and
  restart the configured systemd, PM2, or container service.

The server serializes requests with a database lock, audits job transitions, and persists
status in `system_update_jobs`. The new server applies additive migrations at startup and
reconciles the job against its installed version. Do not point the update script at a
user-controlled command or permit client input to select a path, repository, or arbitrary
tag; the server derives and validates the target release before calling the adapters.
Use staging to validate adapter scripts before enabling these settings in production.

## Document and backup evidence storage

In **System Settings → Document & Backup Evidence Storage**, a System Administrator
can choose **Auto**, **Local / Network Mount Path**, or **Cloud Storage**.
Auto uses a live Replit App Storage bucket when available and otherwise uses local
disk. Local mode makes no cloud requests and works without internet access.
Cloud mode cannot be saved unless a live bucket passes its write/read/delete test.

The installer creates `/var/lib/assetflow/uploads` and
`/var/lib/assetflow/uploads/backup-evidence` on every installation or update with
`assetflow:assetflow` ownership and `0750` directory permissions. It adds
`UPLOAD_DIR=/var/lib/assetflow/uploads` to the protected `.env` only if no existing
value is set. Paths saved in System Settings take precedence and are never
overwritten by the installer. Existing credentials and `.env` ownership/mode
(`root:root`, `0600`) remain unchanged.

For NAS, Windows Server SMB, or NFS storage, mount the share on Ubuntu first
(for example `/mnt/assetflow-storage`). Give the `assetflow` service account read,
write, and directory traversal permissions on the mount, then use **Test Path**
and **Save**. Do not enter a Windows UNC path directly. Configure persistent
mounting and service startup ordering with your Ubuntu administrator; avoid
writing to an unmounted mountpoint when a required share is unavailable.

New files retain their original backend and canonical path in their database
storage reference, so changing modes or paths affects only future uploads.
Keep old storage volumes mounted while records still reference them.
`/opt/assetflow/server/uploads` and legacy `./server/uploads` remain read-only
download locations. No existing files are automatically moved or deleted.
See [storage configuration and evidence migration](docs/backup-evidence-storage.md)
for the integrity-checked migration procedure.
