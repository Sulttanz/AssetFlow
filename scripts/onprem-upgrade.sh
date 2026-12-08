#!/usr/bin/env bash
set -Eeuo pipefail

RELEASE_DIR="${RELEASE_DIR:-$PWD}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/assetflow}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT:-5000}/api/health}"
SERVICE_MANAGER="${SERVICE_MANAGER:-systemd}"
SYSTEMD_SERVICE="${SYSTEMD_SERVICE:-assetflow.service}"

for command_name in pg_dump npm curl date node; do
  command -v "$command_name" >/dev/null 2>&1 || {
    echo "Required command not found: $command_name" >&2
    exit 1
  }
done
[[ -n "${DATABASE_URL:-}" ]] || { echo "DATABASE_URL must be configured in the service environment." >&2; exit 1; }
[[ -f "$RELEASE_DIR/package.json" && -f "$RELEASE_DIR/scripts/onprem-runtime.sh" &&
   -f "$RELEASE_DIR/scripts/onprem-npm.sh" && -f "$RELEASE_DIR/scripts/check-npm-version.mjs" &&
   -d "$RELEASE_DIR/docs/system-manual" ]] || {
  echo "Run this script from an AssetFlow release containing its package manifest, on-prem helpers, and docs/system-manual/." >&2
  exit 1
}

mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(realpath -- "$BACKUP_DIR")"
RELEASE_DIR="$(realpath -- "$RELEASE_DIR")"
if [[ "$BACKUP_DIR" == "$RELEASE_DIR" || "$BACKUP_DIR" == "$RELEASE_DIR/"* ]]; then
  echo "BACKUP_DIR must be outside the release directory on persistent storage." >&2; exit 1
fi
chmod 700 "$BACKUP_DIR"
umask 077
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
# Reserve an exclusively created, private directory. Even concurrent runs in
# the same second cannot select/overwrite the same dump.
backup_run="$(mktemp -d "$BACKUP_DIR/pre-upgrade-${timestamp}-$$-XXXXXXXX")"
backup_file="$backup_run/database.dump"
[[ ! -e "$backup_file" ]] || { echo "Backup already exists; refusing overwrite." >&2; exit 1; }
env_file="$RELEASE_DIR/.env"
if [[ -L "$env_file" ]]; then
  echo "Refusing to upgrade with a symlinked .env file." >&2
  exit 1
fi
if [[ -f "$env_file" ]]; then
  install -d -m 0700 "$backup_run/config"
  cp -a -- "$env_file" "$backup_run/config/.env"
fi
service_file="$(mktemp "$BACKUP_DIR/.pgservice-${timestamp}-XXXXXX")"
trap 'rm -f "$service_file"' EXIT
echo "Creating PostgreSQL backup: $backup_file"
node --input-type=module - "$service_file" <<'NODE'
import { writeFileSync } from "node:fs";
const url = new URL(process.env.DATABASE_URL);
if (!["postgres:", "postgresql:"].includes(url.protocol)) {
  throw new Error("DATABASE_URL must use the PostgreSQL protocol.");
}
const quote = value => `"${String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
const host = url.hostname.replace(/^\[|\]$/g, "");
const fields = {
  host,
  port: url.port || "5432",
  dbname: decodeURIComponent(url.pathname.replace(/^\//, "")),
  user: decodeURIComponent(url.username),
  ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
  ...Object.fromEntries(["sslmode", "sslrootcert", "sslcert", "sslkey", "application_name"]
    .flatMap(key => url.searchParams.get(key) ? [[key, url.searchParams.get(key)]] : [])),
};
const body = ["[pre_upgrade_backup]", ...Object.entries(fields).map(([key, value]) => `${key}=${quote(value)}`)].join("\n") + "\n";
writeFileSync(process.argv[2], body, { mode: 0o600 });
NODE
( set -o noclobber
  PGSERVICEFILE="$service_file" PGSERVICE=pre_upgrade_backup \
    pg_dump --format=custom > "$backup_file"
)

cd "$RELEASE_DIR"
source "$RELEASE_DIR/scripts/onprem-runtime.sh"
ensure_assetflow_service_account
if [[ -f "$env_file" ]]; then
  APP_UPLOAD_DIR="$(node scripts/onprem-env.mjs read "$env_file" UPLOAD_DIR)"
fi
APP_UPLOAD_DIR="${UPLOAD_DIR:-${APP_UPLOAD_DIR:-/var/lib/assetflow/uploads}}"
ensure_assetflow_app_ownership "$RELEASE_DIR" "$env_file" "$APP_UPLOAD_DIR"
if [[ -f "$env_file" ]]; then
  assetflow_privileged chown root:root -- "$env_file"
  assetflow_privileged chmod 0600 -- "$env_file"
fi

case "$SERVICE_MANAGER" in
  systemd)
    command -v systemctl >/dev/null 2>&1 || { echo "systemctl not found." >&2; exit 1; }
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
      systemctl stop "$SYSTEMD_SERVICE"
    else
      sudo systemctl stop "$SYSTEMD_SERVICE"
    fi
    ;;
esac

echo "Aligning npm, installing the locked dependency tree, and building the production application..."
# The server bundle still imports runtime packages externally. Keep dev
# dependencies installed and build with the npm version pinned in package.json.
run_as_assetflow env \
  PATH="$PATH" \
  NPM_CONFIG_REGISTRY="https://registry.npmjs.org/" \
  npm_config_registry="https://registry.npmjs.org/" \
  ASSETFLOW_NPM_ROOT="$ASSETFLOW_NPM_ROOT" \
  ASSETFLOW_NPM_HOME="${ASSETFLOW_NPM_HOME:-}" \
  bash -c '
    set -Eeuo pipefail
    cd "$1"
    source scripts/onprem-npm.sh
    align_assetflow_npm "$PWD"
    npm run build:onprem
  ' _ "$RELEASE_DIR"
if [[ ! -s "$RELEASE_DIR/dist/index.js" ]]; then
  echo "The production server bundle is missing or empty at $RELEASE_DIR/dist/index.js; refusing to restart the service." >&2
  exit 1
fi

case "$SERVICE_MANAGER" in
  systemd)
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
      systemctl daemon-reload
      systemctl restart "$SYSTEMD_SERVICE"
    else
      sudo systemctl daemon-reload
      sudo systemctl restart "$SYSTEMD_SERVICE"
    fi
    ;;
  pm2)
    : "${PM2_APP:?Set PM2_APP to the configured PM2 process name}"
    command -v pm2 >/dev/null 2>&1 || { echo "pm2 not found." >&2; exit 1; }
    pm2 restart "$PM2_APP" --update-env
    ;;
  docker)
    : "${DOCKER_CONTAINER:?Set DOCKER_CONTAINER to the running application container}"
    command -v docker >/dev/null 2>&1 || { echo "docker not found." >&2; exit 1; }
    docker restart "$DOCKER_CONTAINER"
    ;;
  docker-compose)
    : "${DOCKER_COMPOSE_SERVICE:?Set DOCKER_COMPOSE_SERVICE to the Compose application service name}"
    command -v docker >/dev/null 2>&1 || { echo "docker not found." >&2; exit 1; }
    docker compose up -d --force-recreate --no-deps "$DOCKER_COMPOSE_SERVICE"
    ;;
  *)
    echo "Unsupported SERVICE_MANAGER '$SERVICE_MANAGER'. Choose systemd, pm2, docker, or docker-compose." >&2
    exit 1
    ;;
esac

echo "Waiting for the service to apply startup migrations and become healthy..."
HEALTH_DEADLINE=$((SECONDS + 60))
while (( SECONDS < HEALTH_DEADLINE )); do
  remaining=$((HEALTH_DEADLINE - SECONDS))
  poll_timeout=$((remaining < 5 ? remaining : 5))
  service_active=true
  if [[ "$SERVICE_MANAGER" == "systemd" ]]; then
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
      systemctl is-active --quiet "$SYSTEMD_SERVICE" || service_active=false
    else
      sudo systemctl is-active --quiet "$SYSTEMD_SERVICE" || service_active=false
    fi
  fi
  if [[ "$service_active" == true ]] &&
    curl --fail --silent --show-error --connect-timeout 2 --max-time "$poll_timeout" "$HEALTH_URL" >/dev/null 2>&1; then
    echo "Upgrade completed; health endpoint is responding: $HEALTH_URL"
    exit 0
  fi
  (( SECONDS >= HEALTH_DEADLINE )) || sleep 1
done

echo "Health check failed after restart. Backup retained at: $backup_file" >&2
case "$SERVICE_MANAGER" in
  systemd)
    if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
      systemctl status "$SYSTEMD_SERVICE" --no-pager || true
    else
      sudo systemctl status "$SYSTEMD_SERVICE" --no-pager || true
    fi
    ;;
  pm2) pm2 logs "$PM2_APP" --lines 100 --nostream || true ;;
  docker) docker logs --tail 100 "$DOCKER_CONTAINER" || true ;;
  docker-compose) docker compose logs --tail 100 "$DOCKER_COMPOSE_SERVICE" || true ;;
esac
exit 1
