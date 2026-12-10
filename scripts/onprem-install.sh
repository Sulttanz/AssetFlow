#!/usr/bin/env bash
set -euo pipefail

REPOSITORY_URL="https://github.com/Sulttanz/AssetFlow.git"
APP_DIR="${APP_DIR:-/opt/assetflow}"
APP_DB_NAME="${APP_DB_NAME:-}"
APP_DB_USER="${APP_DB_USER:-}"
APP_PORT="${BIND_PORT:-${PORT:-}}"
ENABLE_HTTPS="${ENABLE_HTTPS:-}"
TLS_SERVER_NAME="${TLS_SERVER_NAME:-}"
CALLER_TLS_SERVER_NAME="$TLS_SERVER_NAME"
UPDATE_EXISTING_ENV="${UPDATE_EXISTING_ENV:-false}"
ALLOW_TLS_REPLACEMENT="${ALLOW_TLS_REPLACEMENT:-false}"
ALLOW_TLS_CONFIG_UPDATE="${ALLOW_TLS_CONFIG_UPDATE:-false}"
SYSTEMD_UNIT="/etc/systemd/system/assetflow.service"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run this installer as root, for example: curl ... | sudo bash" >&2
  exit 1
fi
if [[ "$APP_DIR" != /* || "$APP_DIR" == *[[:space:]]* ]]; then
  echo "APP_DIR must be an absolute path without whitespace." >&2
  exit 1
fi
# Resolve before any root-owned recursive operation. Reject symlinks in every
# existing path component unless the operator explicitly opts into resolution.
RAW_APP_DIR="$APP_DIR"
APP_DIR="$(realpath -m -- "$APP_DIR")"
case "$APP_DIR" in
  /opt/?*|/srv/?*) ;;
  *) echo "APP_DIR must be a dedicated directory below /opt or /srv, never a system root." >&2; exit 1 ;;
esac
if [[ ! "$APP_DIR" =~ ^/[a-zA-Z0-9_./-]+$ ]]; then
  echo "APP_DIR contains unsupported path characters." >&2; exit 1
fi
if [[ "${ALLOW_SYMLINK_APP_DIR:-0}" != "1" ]]; then
  path_component="$RAW_APP_DIR"
  while [[ "$path_component" != "/" && "$path_component" != "." ]]; do
    if [[ -L "$path_component" ]]; then
      echo "Symlinked APP_DIR components are not allowed; use the canonical path or explicitly set ALLOW_SYMLINK_APP_DIR=1." >&2
      exit 1
    fi
    path_component="$(dirname -- "$path_component")"
  done
fi
ENV_FILE="${APP_DIR}/.env"
if [[ ! -r /etc/os-release ]]; then
  echo "Cannot identify the operating system; this installer supports Ubuntu and Debian." >&2
  exit 1
fi
# shellcheck disable=SC1091
source /etc/os-release
if [[ "${ID:-}" != "ubuntu" && "${ID:-}" != "debian" ]]; then
  echo "Unsupported operating system: ${ID:-unknown}. Use Ubuntu or Debian." >&2
  exit 1
fi

APP_CHECKOUT_PRESENT=false
if [[ -d "$APP_DIR/.git" ]]; then APP_CHECKOUT_PRESENT=true; fi

# Preserve an existing default cluster. PostgreSQL major upgrades are not part
# of an AssetFlow installer rerun; an unsupported cluster must be migrated
# explicitly rather than replaced or shadowed by a newly-created cluster.
POSTGRES_5432_CLUSTER_MAJOR=""
if command -v pg_lsclusters >/dev/null 2>&1; then
  POSTGRES_5432_CLUSTER_MAJOR="$(pg_lsclusters --no-header 2>/dev/null |
    awk '$3 == "5432" { print $1; exit }' || true)"
fi
if [[ -n "$POSTGRES_5432_CLUSTER_MAJOR" &&
      ! "$POSTGRES_5432_CLUSTER_MAJOR" =~ ^(16|17|18)$ ]]; then
  echo "PostgreSQL ${POSTGRES_5432_CLUSTER_MAJOR} is installed on port 5432, but AssetFlow supports PostgreSQL 16, 17, and 18." >&2
  echo "The installer will not perform a PostgreSQL major-version upgrade; migrate the cluster explicitly and rerun." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
# Remove stale NodeSource entries before apt-get update: a broken legacy source
# can make apt fail before the installer gets a chance to repair it.
rm -f \
  /etc/apt/sources.list.d/nodesource*.list \
  /etc/apt/sources.list.d/nodesource*.sources \
  /etc/apt/keyrings/nodesource*.gpg \
  /usr/share/keyrings/nodesource*.gpg
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg git build-essential openssl sudo iproute2 nginx

# Fresh installs use the newest PostgreSQL major in the supported 16–18 range.
# On an upgrade, leave all installed PostgreSQL packages and clusters untouched.
if [[ "$APP_CHECKOUT_PRESENT" != true ]]; then
  if [[ -n "$POSTGRES_5432_CLUSTER_MAJOR" ]]; then
    echo "Reusing the existing PostgreSQL ${POSTGRES_5432_CLUSTER_MAJOR} cluster on port 5432."
  else
    POSTGRES_APT_CODENAME="${VERSION_CODENAME:-${UBUNTU_CODENAME:-}}"
    if [[ ! "$POSTGRES_APT_CODENAME" =~ ^[a-z0-9]+$ ]]; then
      echo "Cannot determine a supported Debian/Ubuntu package codename for PostgreSQL." >&2
      exit 1
    fi
    POSTGRES_PGDG_KEYRING_DIR="/usr/share/postgresql-common/pgdg"
    POSTGRES_PGDG_KEY="${POSTGRES_PGDG_KEYRING_DIR}/apt.postgresql.org.asc"
    install -d -m 0755 "$POSTGRES_PGDG_KEYRING_DIR"
    curl --fail --silent --show-error --location \
      https://www.postgresql.org/media/keys/ACCC4CF8.asc \
      | tee "$POSTGRES_PGDG_KEY" >/dev/null
    chmod 0644 "$POSTGRES_PGDG_KEY"
    printf 'deb [signed-by=%s] https://apt.postgresql.org/pub/repos/apt %s-pgdg main\n' \
      "$POSTGRES_PGDG_KEY" "$POSTGRES_APT_CODENAME" \
      > /etc/apt/sources.list.d/pgdg.list
    apt-get update

    POSTGRES_MAJOR_TO_INSTALL=""
    for candidate_major in 18 17 16; do
      packages_available=true
      for package in \
        "postgresql-${candidate_major}" \
        "postgresql-client-${candidate_major}" \
        "postgresql-contrib-${candidate_major}"; do
        package_candidate="$(LC_ALL=C apt-cache policy "$package" |
          awk '$1 == "Candidate:" { print $2; exit }')"
        if [[ -z "$package_candidate" || "$package_candidate" == "(none)" ]]; then
          packages_available=false
          break
        fi
      done
      if [[ "$packages_available" == true ]]; then
        POSTGRES_MAJOR_TO_INSTALL="$candidate_major"
        break
      fi
    done
    if [[ -z "$POSTGRES_MAJOR_TO_INSTALL" ]]; then
      echo "No supported PostgreSQL package (16, 17, or 18) is available for ${POSTGRES_APT_CODENAME}." >&2
      exit 1
    fi
    apt-get install -y --no-install-recommends \
      "postgresql-${POSTGRES_MAJOR_TO_INSTALL}" \
      "postgresql-client-${POSTGRES_MAJOR_TO_INSTALL}" \
      "postgresql-contrib-${POSTGRES_MAJOR_TO_INSTALL}"
    echo "Selected supported PostgreSQL ${POSTGRES_MAJOR_TO_INSTALL}."
  fi
fi

# Keep an already-installed supported Node.js LTS. Otherwise configure the
# signed NodeSource Node 22 repository and install/upgrade nodejs from it.
NODE_LTS_INSTALLED=false
if command -v node >/dev/null 2>&1; then
  INSTALLED_NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
  INSTALLED_NODE_LTS="$(node -p 'process.release.lts || ""')"
  if [[ "$INSTALLED_NODE_MAJOR" -ge 22 && -n "$INSTALLED_NODE_LTS" ]]; then
    NODE_LTS_INSTALLED=true
  fi
fi

if [[ "$NODE_LTS_INSTALLED" == "true" ]]; then
  echo "Keeping installed Node.js LTS $(node --version); skipping NodeSource setup."
else
  # Ensure no stale list/keyring remains before the supported setup script runs.
  rm -f \
    /etc/apt/sources.list.d/nodesource*.list \
    /etc/apt/sources.list.d/nodesource*.sources \
    /etc/apt/keyrings/nodesource*.gpg \
    /usr/share/keyrings/nodesource*.gpg
  curl --fail --silent --show-error --location https://deb.nodesource.com/setup_22.x \
    | bash -
  apt-get update
  apt-get install -y --no-install-recommends nodejs
fi

for tool in git curl psql pg_dump openssl node npm systemctl runuser; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "Required command is unavailable after package installation: $tool" >&2
    exit 1
  }
done

for flag_name in UPDATE_EXISTING_ENV ALLOW_TLS_REPLACEMENT ALLOW_TLS_CONFIG_UPDATE; do
  flag_value="${!flag_name}"
  case "$flag_value" in
    true|false) ;;
    *) echo "${flag_name} must be true or false." >&2; exit 1 ;;
  esac
done

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
NODE_LTS="$(node -p 'process.release.lts || ""')"
if [[ "$NODE_MAJOR" -lt 22 || -z "$NODE_LTS" ]]; then
  echo "A supported Node.js LTS version 22 or newer is required; found $(node --version)." >&2
  exit 1
fi

systemctl enable --now postgresql
assert_supported_postgresql_server() {
  local version_num major
  version_num="$(sudo -u postgres psql --no-psqlrc --no-password \
    --set=ON_ERROR_STOP=1 --tuples-only --no-align \
    --dbname=postgres --command='SHOW server_version_num')" || {
    echo "Could not verify the local PostgreSQL server version; refusing installation changes." >&2
    return 1
  }
  if [[ ! "$version_num" =~ ^[0-9]+$ ]]; then
    echo "PostgreSQL returned an invalid server version number; refusing installation changes." >&2
    return 1
  fi
  major=$((version_num / 10000))
  if [[ ! "$major" =~ ^(16|17|18)$ ]]; then
    echo "PostgreSQL ${major} is unsupported; AssetFlow supports PostgreSQL 16, 17, and 18." >&2
    echo "The installer will not upgrade or replace this database; migrate it explicitly and rerun." >&2
    return 1
  fi
  echo "Verified supported PostgreSQL ${major}."
}
assert_supported_postgresql_server
if ! id assetflow >/dev/null 2>&1; then
  useradd --system --user-group --home-dir /var/lib/assetflow --create-home \
    --shell /usr/sbin/nologin assetflow
else
  getent group assetflow >/dev/null 2>&1 || groupadd --system assetflow
  usermod --home /var/lib/assetflow --gid assetflow --shell /usr/sbin/nologin assetflow
fi
install -d -o assetflow -g assetflow -m 0750 \
  /var/lib/assetflow \
  /var/lib/assetflow/uploads \
  /var/lib/assetflow/uploads/backup-evidence

read_env_value() {
  local key="$1"
  if [[ -f "$ENV_FILE" ]]; then
    node "$APP_DIR/scripts/onprem-env.mjs" read "$ENV_FILE" "$key"
  fi
}

assert_local_database_url() {
  local database_url="$1" database_name="$2" database_user="$3" expected_password="$4"
  node --input-type=module - "$database_url" "$database_name" "$database_user" "$expected_password" <<'NODE'
const [raw, expectedDatabase, expectedUser, expectedPassword] = process.argv.slice(2);
let url;
try {
  url = new URL(raw);
} catch {
  console.error("Existing DATABASE_URL is not a PostgreSQL URL; refusing to redirect an existing installation.");
  process.exit(1);
}
const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
const username = decodeURIComponent(url.username);
if (
  !["postgres:", "postgresql:"].includes(url.protocol) ||
  !["127.0.0.1", "localhost", "::1"].includes(url.hostname) ||
  (url.port && url.port !== "5432") ||
  database !== expectedDatabase ||
  username !== expectedUser ||
  decodeURIComponent(url.password) !== expectedPassword
) {
  console.error("Existing DATABASE_URL does not match this local installation credentials; refusing to switch databases.");
  process.exit(1);
}
NODE
}

# BEGIN installer update helpers (also exercised with disposable Git repositories).
update_assetflow_checkout() {
  LOCAL_CHANGES_STATUS="No local changes or untracked uploads needed stashing."
  LOCAL_STASH_OID=""
  local changes exclude_file
  # Never put the protected environment file (or temporary copies) into Git.
  if [[ -n "$(git -C "$APP_DIR" ls-files -- '.env' '.env.*')" ]]; then
    echo "Refusing to stash tracked .env files; remove secrets from Git tracking before updating." >&2
    return 1
  fi
  exclude_file="$(git -C "$APP_DIR" rev-parse --absolute-git-dir)/info/exclude"
  mkdir -p -- "$(dirname -- "$exclude_file")"
  # Local-only exclusions also protect installations predating .gitignore.
  for pattern in '/.env' '/.env.*'; do
    if ! grep -Fxq -- "$pattern" "$exclude_file" 2>/dev/null; then
      printf '\n%s\n' "$pattern" >> "$exclude_file"
    fi
  done
  changes="$(git -C "$APP_DIR" status --porcelain --untracked-files=all)"
  if [[ -n "$changes" ]]; then
    # Fresh root accounts often have no Git identity; scope this identity to
    # the stash command instead of changing the operator's Git configuration.
    git -C "$APP_DIR" -c user.name="AssetFlow installer" -c user.email="installer@localhost" stash push --include-untracked \
      -m "onprem-install-auto-$(date +%s)"
    LOCAL_STASH_OID="$(git -C "$APP_DIR" rev-parse refs/stash)"
    LOCAL_CHANGES_STATUS="Local changes/uploads saved in stash ${LOCAL_STASH_OID}."
    echo "$LOCAL_CHANGES_STATUS"
  fi
  if ! {
    git -C "$APP_DIR" fetch origin main &&
    git -C "$APP_DIR" checkout main &&
    git -C "$APP_DIR" pull --ff-only origin main
  }; then
    echo "Git update failed; stopping before rebuilding. ${LOCAL_CHANGES_STATUS}" >&2
    echo "No local commits were discarded. Resolve the Git/network issue before retrying." >&2
    return 1
  fi
  if [[ -n "$LOCAL_STASH_OID" ]]; then
    # Do not pop somebody else's stash if another operator changed the stack.
    if [[ "$(git -C "$APP_DIR" rev-parse refs/stash)" != "$LOCAL_STASH_OID" ]]; then
      LOCAL_CHANGES_STATUS="WARNING: stash stack changed; local changes/uploads remain saved in ${LOCAL_STASH_OID}; restore manually."
    elif git -C "$APP_DIR" stash pop --index 'stash@{0}'; then
      LOCAL_CHANGES_STATUS="Local changes/uploads stashed and restored successfully (including staged changes)."
    else
      # pop retains the stash on failure. Remove only the tracked merge result,
      # not untracked/ignored uploads or .env; all pre-update work stays saved.
      git -C "$APP_DIR" reset --hard HEAD
      LOCAL_CHANGES_STATUS="WARNING: local changes/uploads could not be fully restored; saved stash ${LOCAL_STASH_OID} retained. Continuing with clean upstream tracked code."
    fi
    echo "$LOCAL_CHANGES_STATUS" >&2
    if [[ "$LOCAL_CHANGES_STATUS" == WARNING:* ]]; then
      echo "Inspect: git -C \"$APP_DIR\" stash show --stat \"$LOCAL_STASH_OID\"" >&2
      echo "Recover manually after review: git -C \"$APP_DIR\" stash apply --index \"$LOCAL_STASH_OID\"" >&2
    fi
  fi
}

is_ipv4_address() {
  local address="$1" octet
  local -a octets
  [[ "$address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  IFS=. read -r -a octets <<< "$address"
  for octet in "${octets[@]}"; do
    (( 10#$octet <= 255 )) || return 1
  done
}

is_non_loopback_ipv4() {
  is_ipv4_address "$1" && [[ "$1" != 127.* ]]
}

detect_primary_ipv4() {
  local candidate
  candidate="$(ip -4 route get 1.1.1.1 2>/dev/null |
    awk '{for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}' || true)"
  if is_non_loopback_ipv4 "$candidate"; then
    printf '%s\n' "$candidate"
    return 0
  fi

  while IFS= read -r candidate; do
    if is_non_loopback_ipv4 "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done < <(ip -4 -o addr show scope global up 2>/dev/null |
    awk '{print $4}' | cut -d/ -f1)

  printf '127.0.0.1\n'
}

list_server_ipv4_addresses() {
  local primary="$1" result="$1" candidate
  while IFS= read -r candidate; do
    if is_non_loopback_ipv4 "$candidate" && [[ ", ${result}, " != *", ${candidate}, "* ]]; then
      result="${result}, ${candidate}"
    fi
  done < <(ip -4 -o addr show scope global up 2>/dev/null |
    awk '{print $4}' | cut -d/ -f1)
  printf '%s\n' "$result"
}

resolve_tls_server_name() {
  printf '%s\n' "${CALLER_TLS_SERVER_NAME:-$PRIMARY_IPV4}"
}

print_assetflow_install_summary() {
  local https_url="Not configured (ENABLE_HTTPS=false)"
  local http_url="http://${PRIMARY_IPV4}"
  local hostname_value="${SERVER_HOSTNAME:-$(hostname -f 2>/dev/null || hostname)}"
  local ip_addresses="${ALL_IPV4_ADDRESSES:-$PRIMARY_IPV4}"
  if [[ ", ${ip_addresses}, " != *", 127.0.0.1, "* ]]; then
    ip_addresses="${ip_addresses}, 127.0.0.1"
  fi
  if [[ "$ENABLE_HTTPS" == "true" ]]; then
    https_url="https://${PRIMARY_IPV4}"
  fi
  echo
  echo "============================================================"
  echo "AssetFlow installation/update completed — health check passed."
  echo "Server Name: ${hostname_value}"
  echo "IP Address(es): ${ip_addresses}"
  echo "HTTPS URL: ${https_url}"
  echo "HTTP URL: ${http_url}"
  echo "Health:   healthy (${HEALTH_URL})"
  if [[ -n "$ADMIN_PASSWORD" ]]; then
    echo "Mode:     Fresh administrator setup"
    echo "Admin:    Initial administrator account created."
    echo "Application Username: admin"
    echo "Application Password: ${ADMIN_PASSWORD}"
    echo "Save this password now; it is not stored in plaintext."
  else
    echo "Mode:     Existing installation / update"
    echo "Admin:    Existing user accounts and passwords preserved."
    echo "Application Username & Password: Existing account credentials preserved; the account username remains in the application database."
    echo "Application Password: The database stores only a password hash; use the existing password kept in your approved password manager."
  fi
  echo "Service:  systemctl status assetflow"
  echo "Secrets:  ${ENV_FILE} (root:root, mode 0600)"
  echo "PostgreSQL User: ${APP_DB_USER}"
  echo "Database: ${APP_DB_NAME}; host 127.0.0.1; port 5432"
  echo "Backup:   ${UPGRADE_BACKUP_STATUS:-not recorded}"
  if [[ "$GENERATED_DB_PASSWORD" == true ]]; then
    echo "DB credentials: newly generated and saved only in the protected .env."
  else
    echo "DB credentials: existing .env / database credentials kept unchanged; reused, not regenerated."
  fi
  if [[ "${EXISTING_INSTALLATION:-false}" == true ]]; then
    if [[ "${UPDATE_EXISTING_ENV:-false}" == true ]]; then
      echo ".env: updated after its protected backup, as explicitly requested."
    else
      echo ".env: preserved byte-for-byte; installer defaults are supplied by systemd."
    fi
  else
    echo ".env: fresh protected configuration created."
  fi
  echo "Git:      ${LOCAL_CHANGES_STATUS}"
  echo "TLS:      ${TLS_INSTALL_STATUS}"
  if [[ -n "$ADMIN_PASSWORD" ]]; then
    echo "The generated application password above is sensitive; restrict access to this terminal output."
  fi
  echo "Reminder: hard-refresh your browser after updating."
  echo "============================================================"
}

backup_assetflow_installation() {
  local timestamp database_exists backup_root assetflow_config_dir nginx_site_config nginx_site_link nginx_http_config nginx_http_link
  APP_DATABASE_EXISTS=false
  assetflow_config_dir="${ASSETFLOW_CONFIG_DIR:-/etc/assetflow}"
  nginx_site_config="${NGINX_SITE_CONFIG:-/etc/nginx/sites-available/assetflow-https.conf}"
  nginx_site_link="${NGINX_SITE_LINK:-/etc/nginx/sites-enabled/assetflow-https.conf}"
  nginx_http_config="${NGINX_HTTP_SITE_CONFIG:-/etc/nginx/sites-available/assetflow-http.conf}"
  nginx_http_link="${NGINX_HTTP_SITE_LINK:-/etc/nginx/sites-enabled/assetflow-http.conf}"
  backup_root="${BACKUP_DIR:-/var/backups/assetflow}"
  if [[ "$backup_root" != /* ]]; then
    echo "BACKUP_DIR must be an absolute path." >&2
    return 1
  fi
  backup_root="$(realpath -m -- "$backup_root")"
  if [[ "$backup_root" == "/" || "$backup_root" == "$APP_DIR" || "$backup_root" == "$APP_DIR/"* ]]; then
    echo "BACKUP_DIR must be a dedicated directory outside APP_DIR." >&2
    return 1
  fi
  if [[ -e "$backup_root" ]]; then
    if [[ -L "$backup_root" || ! -d "$backup_root" ]]; then
      echo "BACKUP_DIR must be a real directory, not a file or symlink." >&2
      return 1
    fi
    if [[ "$EUID" -eq 0 ]]; then
      if [[ "$(stat -c '%U:%G' "$backup_root")" != "root:root" ||
            "$(( 8#$(stat -c '%a' "$backup_root") & 0077 ))" -ne 0 ]]; then
        echo "Existing BACKUP_DIR must be root-owned and private; fix it before retrying." >&2
        return 1
      fi
    fi
  else
    install -d -m 0700 "$backup_root"
    # The installer runs as root; keep backups root-owned without requiring root in tests.
    if [[ "$EUID" -eq 0 ]]; then chown root:root "$backup_root"; fi
  fi
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  UPGRADE_BACKUP_DIR="$(mktemp -d "${backup_root}/pre-upgrade-${timestamp}-$$-XXXXXXXX")"
  chmod 0700 "$UPGRADE_BACKUP_DIR"
  install -d -m 0700 "${UPGRADE_BACKUP_DIR}/config"

  if [[ -f "$ENV_FILE" ]]; then
    cp -a -- "$ENV_FILE" "${UPGRADE_BACKUP_DIR}/config/.env"
  fi
  if [[ -e "$SYSTEMD_UNIT" || -L "$SYSTEMD_UNIT" ]]; then
    cp -a -- "$SYSTEMD_UNIT" "${UPGRADE_BACKUP_DIR}/config/assetflow.service"
  fi
  if [[ -e "$assetflow_config_dir" || -L "$assetflow_config_dir" ]]; then
    cp -a -- "$assetflow_config_dir" "${UPGRADE_BACKUP_DIR}/config/etc-assetflow"
  fi
  if [[ -e "$nginx_site_config" || -L "$nginx_site_config" ]]; then
    cp -a -- "$nginx_site_config" "${UPGRADE_BACKUP_DIR}/config/assetflow-https.conf"
  fi
  if [[ -e "$nginx_site_link" || -L "$nginx_site_link" ]]; then
    cp -a -- "$nginx_site_link" "${UPGRADE_BACKUP_DIR}/config/assetflow-https-enabled.conf"
  fi
  if [[ -e "$nginx_http_config" || -L "$nginx_http_config" ]]; then
    cp -a -- "$nginx_http_config" "${UPGRADE_BACKUP_DIR}/config/assetflow-http.conf"
  fi
  if [[ -e "$nginx_http_link" || -L "$nginx_http_link" ]]; then
    cp -a -- "$nginx_http_link" "${UPGRADE_BACKUP_DIR}/config/assetflow-http-enabled.conf"
  fi

  database_exists="$(sudo -u postgres psql --no-psqlrc --tuples-only --no-align \
    --set=ON_ERROR_STOP=1 --dbname=postgres \
    --command="SELECT 1 FROM pg_catalog.pg_database WHERE datname = '${APP_DB_NAME}'" 2>/dev/null)" || {
      echo "Could not check the existing PostgreSQL database; refusing to upgrade without a verified backup." >&2
      return 1
    }
  if [[ "$database_exists" == "1" ]]; then
    APP_DATABASE_EXISTS=true
    echo "Creating PostgreSQL backup in ${UPGRADE_BACKUP_DIR}/database.dump"
    if ! (set -o noclobber; sudo -u postgres pg_dump --no-password --format=custom \
      --dbname="$APP_DB_NAME" > "${UPGRADE_BACKUP_DIR}/database.dump"); then
      echo "PostgreSQL backup failed; refusing to update the installation." >&2
      return 1
    fi
    [[ -s "${UPGRADE_BACKUP_DIR}/database.dump" ]] || {
      echo "PostgreSQL backup is empty; refusing to update the installation." >&2
      return 1
    }
    chmod 0600 "${UPGRADE_BACKUP_DIR}/database.dump"
    UPGRADE_BACKUP_STATUS="${UPGRADE_BACKUP_DIR} (database dump and configuration)"
  else
    UPGRADE_BACKUP_STATUS="${UPGRADE_BACKUP_DIR} (configuration; no existing application database)"
  fi
  echo "Pre-upgrade backup completed: ${UPGRADE_BACKUP_DIR}"
}
# END installer update helpers.

LOCAL_CHANGES_STATUS="Fresh checkout; no pre-existing local changes/uploads to stash."
UPGRADE_BACKUP_STATUS="Not needed for a fresh installation."
TLS_INSTALL_STATUS="Not configured by this run (HTTP mode); existing TLS files untouched."
EXISTING_INSTALLATION=false
APP_DATABASE_EXISTS=false
if [[ -d "$APP_DIR/.git" ]]; then
  EXISTING_INSTALLATION=true
  CURRENT_ORIGIN="$(git -C "$APP_DIR" remote get-url origin)"
  case "$CURRENT_ORIGIN" in
    https://github.com/Sulttanz/AssetFlow|https://github.com/Sulttanz/AssetFlow.git|git@github.com:Sulttanz/AssetFlow.git)
      ;;
    *)
      echo "Refusing to update $APP_DIR: origin is not the expected AssetFlow repository." >&2
      exit 1
      ;;
  esac

  if [[ -L "$ENV_FILE" ]]; then
    echo "Refusing to back up or use a symlinked .env file." >&2
    exit 1
  fi
  [[ -f "$ENV_FILE" ]] || {
    echo "Existing installation has no .env file; refusing to generate credentials or redirect its database." >&2
    exit 1
  }
  existing_db_name="$(read_env_value ASSETFLOW_DB_NAME)"
  existing_db_user="$(read_env_value ASSETFLOW_DB_USER)"
  existing_db_password="$(read_env_value ASSETFLOW_DB_PASSWORD)"
  existing_database_url="$(read_env_value DATABASE_URL)"
  if [[ -n "$existing_db_name" ]]; then
    if [[ -n "$APP_DB_NAME" && "$APP_DB_NAME" != "$existing_db_name" ]]; then
      echo "APP_DB_NAME differs from the existing .env; refusing to switch databases." >&2
      exit 1
    fi
    APP_DB_NAME="$existing_db_name"
  fi
  if [[ -n "$existing_db_user" ]]; then
    if [[ -n "$APP_DB_USER" && "$APP_DB_USER" != "$existing_db_user" ]]; then
      echo "APP_DB_USER differs from the existing .env; refusing to switch database roles." >&2
      exit 1
    fi
    APP_DB_USER="$existing_db_user"
  fi
  APP_DB_NAME="${APP_DB_NAME:-assetflow}"
  APP_DB_USER="${APP_DB_USER:-assetflow_app}"
  if [[ ! "$APP_DB_NAME" =~ ^[a-z][a-z0-9_]{0,62}$ || ! "$APP_DB_USER" =~ ^[a-z][a-z0-9_]{0,62}$ ]]; then
    echo "Database and user names must be lowercase PostgreSQL identifiers." >&2
    exit 1
  fi
  if [[ -z "$existing_database_url" ]]; then
    echo "Existing .env has no DATABASE_URL; refusing to change database selection during upgrade." >&2
    exit 1
  fi
  if [[ -z "$existing_db_password" ]]; then
    echo "Existing .env has no ASSETFLOW_DB_PASSWORD; restore the original credentials before upgrading." >&2
    exit 1
  fi
  assert_local_database_url "$existing_database_url" "$APP_DB_NAME" "$APP_DB_USER" "$existing_db_password"
  backup_assetflow_installation
  if ! PGPASSWORD="$existing_db_password" psql --no-psqlrc --no-password \
    --host=127.0.0.1 --port=5432 --username="$APP_DB_USER" --dbname="$APP_DB_NAME" \
    --set=ON_ERROR_STOP=1 --tuples-only --no-align --command="SELECT 1" >/dev/null; then
    echo "The existing application credentials could not connect to the database; refusing to rebuild or restart." >&2
    exit 1
  fi
  update_assetflow_checkout
elif [[ -e "$APP_DIR" && -n "$(find "$APP_DIR" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]]; then
  echo "$APP_DIR exists but is not an AssetFlow Git checkout; refusing to overwrite it." >&2
  exit 1
else
  install -d -o assetflow -g assetflow -m 0755 "$APP_DIR"
  git clone "$REPOSITORY_URL" "$APP_DIR"
fi

APP_UPLOAD_DIR="$(read_env_value UPLOAD_DIR)"
if [[ "$EXISTING_INSTALLATION" != true || "$UPDATE_EXISTING_ENV" == true ]]; then
  APP_UPLOAD_DIR="${UPLOAD_DIR:-${APP_UPLOAD_DIR:-/var/lib/assetflow/uploads}}"
else
  APP_UPLOAD_DIR="${APP_UPLOAD_DIR:-${UPLOAD_DIR:-/var/lib/assetflow/uploads}}"
fi
if [[ "$APP_UPLOAD_DIR" != /* || "$APP_UPLOAD_DIR" == *$'\n'* || "$APP_UPLOAD_DIR" == *$'\r'* ]]; then
  echo "UPLOAD_DIR must be an absolute, single-line POSIX path." >&2
  exit 1
fi
APP_UPLOAD_DIR_RESOLVED="$(realpath -m -- "$APP_UPLOAD_DIR")"
for protected_path in "$APP_DIR/dist" "$APP_DIR/node_modules"; do
  protected_path_resolved="$(realpath -m -- "$protected_path")"
  if [[ "$APP_UPLOAD_DIR_RESOLVED" == "$protected_path_resolved" ||
        "$APP_UPLOAD_DIR_RESOLVED" == "$protected_path_resolved/"* ]]; then
    echo "UPLOAD_DIR must not be inside a build directory that is replaced during upgrades." >&2
    exit 1
  fi
done

# Keep the running process from using files while the deployment is rebuilt.
systemctl stop assetflow.service >/dev/null 2>&1 || true

if [[ -L "$ENV_FILE" ]]; then
  echo "Refusing to use a symlinked .env file." >&2
  exit 1
fi
if [[ -L "$APP_DIR/server/uploads" ]]; then
  echo "Refusing to change permissions through a symlinked server/uploads directory." >&2
  exit 1
fi
source "$APP_DIR/scripts/onprem-runtime.sh"
ensure_assetflow_service_account
ensure_assetflow_app_ownership "$APP_DIR" "$ENV_FILE" "$APP_UPLOAD_DIR"
if [[ -f "$ENV_FILE" ]]; then
  chown root:root "$ENV_FILE"
  chmod 0600 "$ENV_FILE"
fi

APP_DB_NAME="${APP_DB_NAME:-$(read_env_value ASSETFLOW_DB_NAME)}"
APP_DB_NAME="${APP_DB_NAME:-assetflow}"
APP_DB_USER="${APP_DB_USER:-$(read_env_value ASSETFLOW_DB_USER)}"
APP_DB_USER="${APP_DB_USER:-assetflow_app}"
ENV_BIND_PORT="$(read_env_value BIND_PORT)"
ENV_PORT="$(read_env_value PORT)"
if [[ "$EXISTING_INSTALLATION" == true && "$UPDATE_EXISTING_ENV" != true ]]; then
  APP_PORT="${ENV_BIND_PORT:-${ENV_PORT:-${APP_PORT:-5000}}}"
else
  APP_PORT="${APP_PORT:-${ENV_BIND_PORT:-${ENV_PORT:-5000}}}"
fi
APP_PORT="${APP_PORT:-5000}"
ENV_TRUST_PROXY="$(read_env_value TRUST_PROXY)"
if [[ "$EXISTING_INSTALLATION" == true && "$UPDATE_EXISTING_ENV" != true ]]; then
  APP_TRUST_PROXY="${ENV_TRUST_PROXY:-${TRUST_PROXY:-loopback}}"
else
  APP_TRUST_PROXY="${TRUST_PROXY:-${ENV_TRUST_PROXY:-loopback}}"
fi
APP_TRUST_PROXY="${APP_TRUST_PROXY:-loopback}"
ENV_COOKIE_SECURE="$(read_env_value COOKIE_SECURE)"
if [[ "$EXISTING_INSTALLATION" == true && "$UPDATE_EXISTING_ENV" != true ]]; then
  APP_COOKIE_SECURE="${ENV_COOKIE_SECURE:-${COOKIE_SECURE:-auto}}"
else
  APP_COOKIE_SECURE="${COOKIE_SECURE:-${ENV_COOKIE_SECURE:-auto}}"
fi
APP_COOKIE_SECURE="${APP_COOKIE_SECURE:-auto}"
APP_COOKIE_SECURE="${APP_COOKIE_SECURE,,}"
ENV_SESSION_IDLE_TIMEOUT_MS="$(read_env_value SESSION_IDLE_TIMEOUT_MS)"
if [[ "$EXISTING_INSTALLATION" == true && "$UPDATE_EXISTING_ENV" != true ]]; then
  APP_SESSION_IDLE_TIMEOUT_MS="${ENV_SESSION_IDLE_TIMEOUT_MS:-${SESSION_IDLE_TIMEOUT_MS:-28800000}}"
else
  APP_SESSION_IDLE_TIMEOUT_MS="${SESSION_IDLE_TIMEOUT_MS:-${ENV_SESSION_IDLE_TIMEOUT_MS:-28800000}}"
fi
APP_SESSION_IDLE_TIMEOUT_MS="${APP_SESSION_IDLE_TIMEOUT_MS:-28800000}"
UPLOAD_DIR_ENV="${APP_UPLOAD_DIR//\\/\\\\}"
UPLOAD_DIR_ENV="${UPLOAD_DIR_ENV//\"/\\\"}"

ENV_ENABLE_HTTPS="$(read_env_value ENABLE_HTTPS)"
if [[ "$EXISTING_INSTALLATION" == true && "$UPDATE_EXISTING_ENV" != true ]]; then
  ENABLE_HTTPS="${ENV_ENABLE_HTTPS:-${ENABLE_HTTPS:-false}}"
else
  ENABLE_HTTPS="${ENABLE_HTTPS:-${ENV_ENABLE_HTTPS:-false}}"
fi
TLS_PROXY_ACTIVE=false
if [[ -L /etc/nginx/sites-enabled/assetflow-https.conf ]] &&
  [[ "$(readlink -f -- /etc/nginx/sites-enabled/assetflow-https.conf)" == "/etc/nginx/sites-available/assetflow-https.conf" ]]; then
  TLS_PROXY_ACTIVE=true
fi
if [[ "$EXISTING_INSTALLATION" == true && -z "$ENV_ENABLE_HTTPS" && "$TLS_PROXY_ACTIVE" == true ]]; then
  ENABLE_HTTPS=true
fi
case "$ENABLE_HTTPS" in
  true|false) ;;
  *) echo "ENABLE_HTTPS must be true or false." >&2; exit 1 ;;
esac
if [[ "$EXISTING_INSTALLATION" == true && "$TLS_PROXY_ACTIVE" == true && "$ENABLE_HTTPS" != true ]]; then
  echo "An enabled AssetFlow HTTPS proxy conflicts with ENABLE_HTTPS=false; resolve the TLS configuration explicitly before upgrading." >&2
  exit 1
fi
if [[ "$ENABLE_HTTPS" == "true" ]]; then
  ENV_BIND_HOST="$(read_env_value BIND_HOST)"
  ENV_HOST="$(read_env_value HOST)"
  if [[ "$EXISTING_INSTALLATION" == true && "$UPDATE_EXISTING_ENV" != true ]]; then
    APP_HOST="${ENV_BIND_HOST:-${ENV_HOST:-127.0.0.1}}"
  else
    APP_HOST="${BIND_HOST:-${HOST:-${ENV_BIND_HOST:-${ENV_HOST:-127.0.0.1}}}}"
  fi
  if [[ "$APP_HOST" != "127.0.0.1" && "$APP_HOST" != "0.0.0.0" ]]; then
    echo "The host-native HTTPS proxy requires HOST=127.0.0.1 or HOST=0.0.0.0." >&2; exit 1
  fi
else
  ENV_BIND_HOST="$(read_env_value BIND_HOST)"
  ENV_HOST="$(read_env_value HOST)"
  if [[ "$EXISTING_INSTALLATION" == true && "$UPDATE_EXISTING_ENV" != true ]]; then
    APP_HOST="${ENV_BIND_HOST:-${ENV_HOST:-${BIND_HOST:-${HOST:-0.0.0.0}}}}"
  else
    APP_HOST="${BIND_HOST:-${HOST:-${ENV_BIND_HOST:-${ENV_HOST:-0.0.0.0}}}}"
  fi
fi
if [[ ! "$APP_TRUST_PROXY" =~ ^[a-zA-Z0-9.,:/[:space:]-]+$ || "$APP_TRUST_PROXY" == *$'\n'* || "$APP_TRUST_PROXY" == *$'\r'* ]]; then
  echo "TRUST_PROXY must be a boolean, hop count, or comma-separated IP/CIDR list." >&2; exit 1
fi
case "$APP_COOKIE_SECURE" in
  auto|true|false) ;;
  *) echo "COOKIE_SECURE must be auto, true, or false." >&2; exit 1 ;;
esac
if [[ ! "$APP_SESSION_IDLE_TIMEOUT_MS" =~ ^[0-9]{5,10}$ ]] ||
  (( 10#$APP_SESSION_IDLE_TIMEOUT_MS < 60000 || 10#$APP_SESSION_IDLE_TIMEOUT_MS > 2592000000 )); then
  echo "SESSION_IDLE_TIMEOUT_MS must be between 60000 and 2592000000 milliseconds." >&2; exit 1
fi
if [[ ! "$APP_HOST" =~ ^[a-zA-Z0-9.:-]+$ ]]; then
  echo "HOST must be a valid single hostname/IP binding." >&2; exit 1
fi
PRIMARY_IPV4="$(detect_primary_ipv4)"
SERVER_HOSTNAME="$(hostname -f 2>/dev/null || hostname)"
ALL_IPV4_ADDRESSES="$(list_server_ipv4_addresses "$PRIMARY_IPV4")"
TLS_SERVER_NAME="$(resolve_tls_server_name)"
if [[ "$ENABLE_HTTPS" == "true" && ! "$TLS_SERVER_NAME" =~ ^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$ ]]; then
  echo "TLS_SERVER_NAME must be a hostname or IPv4 address." >&2
  exit 1
fi
HEALTH_URL="http://127.0.0.1:${APP_PORT}/api/health"

DB_PASSWORD="$(read_env_value ASSETFLOW_DB_PASSWORD)"
GENERATED_DB_PASSWORD=false
if [[ -z "$DB_PASSWORD" ]]; then
  if [[ -n "$(read_env_value DATABASE_URL)" ]]; then
    echo "Existing DATABASE_URL has no ASSETFLOW_DB_PASSWORD; refusing to replace database credentials. Restore the installer-managed values first." >&2
    exit 1
  fi
  DB_PASSWORD="$(openssl rand -hex 32)"
  GENERATED_DB_PASSWORD=true
fi
SESSION_SECRET="$(read_env_value SESSION_SECRET)"
if [[ -z "$SESSION_SECRET" ]]; then
  if [[ "$EXISTING_INSTALLATION" == true ]]; then
    echo "Existing .env has no SESSION_SECRET; refusing to rotate or replace the active session secret." >&2
    exit 1
  fi
  SESSION_SECRET="$(openssl rand -hex 48)"
elif [[ "${#SESSION_SECRET}" -lt 32 ]]; then
  echo "Existing SESSION_SECRET is too short; correct it explicitly instead of silently rotating sessions." >&2
  exit 1
fi
if [[ "$SESSION_SECRET" == *$'\n'* || "$SESSION_SECRET" == *$'\r'* ]]; then
  echo "SESSION_SECRET must be a single-line value." >&2
  exit 1
fi
SESSION_SECRET_ENV="${SESSION_SECRET//\\/\\\\}"
SESSION_SECRET_ENV="${SESSION_SECRET_ENV//\"/\\\"}"

if [[ ! "$DB_PASSWORD" =~ ^[a-fA-F0-9]{64}$ ]]; then
  echo "ASSETFLOW_DB_PASSWORD in $ENV_FILE must be a 64-character hexadecimal secret." >&2
  exit 1
fi
if [[ ! "$APP_DB_NAME" =~ ^[a-z][a-z0-9_]{0,62}$ || ! "$APP_DB_USER" =~ ^[a-z][a-z0-9_]{0,62}$ ]]; then
  echo "Database and user names must be lowercase PostgreSQL identifiers." >&2
  exit 1
fi
if [[ ! "$APP_PORT" =~ ^[0-9]{1,5}$ ]] || (( APP_PORT < 1 || APP_PORT > 65535 )); then
  echo "PORT must be a valid TCP port number." >&2
  exit 1
fi
if [[ "$GENERATED_DB_PASSWORD" == "true" ]] && \
  [[ "$(sudo -u postgres psql --no-psqlrc --tuples-only --no-align --set=ON_ERROR_STOP=1 \
      --command="SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${APP_DB_USER}'")" == "1" ]]; then
  echo "Database role already exists but its managed password is missing. Restore .env; refusing unexpected credential rotation." >&2
  exit 1
fi

# Keep the generated password out of the psql command line; SQL is sent over stdin.
sudo -u postgres psql --no-psqlrc --set=ON_ERROR_STOP=1 <<SQL
DO \$assetflow_role\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = '${APP_DB_USER}') THEN
    EXECUTE format('CREATE ROLE ${APP_DB_USER} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', '${DB_PASSWORD}');
  END IF;
END;
\$assetflow_role\$;
SELECT format('CREATE DATABASE ${APP_DB_NAME} OWNER ${APP_DB_USER}')
WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = '${APP_DB_NAME}')\\gexec
SQL

if [[ "$APP_DATABASE_EXISTS" != true ]]; then
  sudo -u postgres psql --no-psqlrc --set=ON_ERROR_STOP=1 <<SQL
ALTER DATABASE ${APP_DB_NAME} OWNER TO ${APP_DB_USER};
SQL
  sudo -u postgres psql --no-psqlrc --set=ON_ERROR_STOP=1 --dbname="$APP_DB_NAME" <<SQL
ALTER SCHEMA public OWNER TO ${APP_DB_USER};
GRANT ALL ON SCHEMA public TO ${APP_DB_USER};
SQL
fi

ENV_TEMP="$(mktemp "${APP_DIR}/.env.XXXXXX")"
trap 'rm -f "${ENV_TEMP:-}" "${BOOTSTRAP_FILE:-}"' EXIT
chmod 0600 "$ENV_TEMP"
if [[ -f "$ENV_FILE" && "$EXISTING_INSTALLATION" == true && "$UPDATE_EXISTING_ENV" != true ]]; then
  rm -f "$ENV_TEMP"
  ENV_TEMP=""
  echo "Preserving existing .env bytes; set UPDATE_EXISTING_ENV=true to update installer-managed values."
else
  if [[ -f "$ENV_FILE" ]]; then
    # Existing values are only replaced when the operator explicitly opts in.
    node "$APP_DIR/scripts/onprem-env.mjs" unmanaged "$ENV_FILE" > "$ENV_TEMP"
  fi
  cat >> "$ENV_TEMP" <<EOF
ASSETFLOW_DB_NAME=${APP_DB_NAME}
ASSETFLOW_DB_USER=${APP_DB_USER}
ASSETFLOW_DB_PASSWORD=${DB_PASSWORD}
DATABASE_URL=postgresql://${APP_DB_USER}:${DB_PASSWORD}@127.0.0.1:5432/${APP_DB_NAME}
SESSION_SECRET="${SESSION_SECRET_ENV}"
UPLOAD_DIR="${UPLOAD_DIR_ENV}"
NODE_ENV=production
PORT=${APP_PORT}
HOST=${APP_HOST}
TRUST_PROXY="${APP_TRUST_PROXY}"
COOKIE_SECURE=${APP_COOKIE_SECURE}
SESSION_IDLE_TIMEOUT_MS=${APP_SESSION_IDLE_TIMEOUT_MS}
ENABLE_HTTPS=${ENABLE_HTTPS}
TLS_SERVER_NAME=${TLS_SERVER_NAME}
EOF
  chown root:root "$ENV_TEMP"
  chmod 0600 "$ENV_TEMP"
  mv -f "$ENV_TEMP" "$ENV_FILE"
fi

echo "Installing dependencies and building the production application..."
# Repair stale/root-owned files before npm's clean install can remove or replace
# node_modules and dist. Keep .env out of the ownership walk and preserve bytes.
ensure_assetflow_app_ownership "$APP_DIR" "$ENV_FILE" "$APP_UPLOAD_DIR"
rm -rf -- "$APP_DIR/node_modules" "$APP_DIR/dist"
install -d -o assetflow -g assetflow -m 0750 "$APP_DIR/node_modules" "$APP_DIR/dist"
unset npm_config_registry npm_config_proxy npm_config_http_proxy npm_config_https_proxy
unset NPM_CONFIG_PROXY NPM_CONFIG_HTTP_PROXY NPM_CONFIG_HTTPS_PROXY
unset npm_config_userconfig NPM_CONFIG_USERCONFIG
unset YARN_REGISTRY YARN_NPM_REGISTRY_SERVER
unset REPLIT_NPM_REGISTRY REPLIT_NPM_PROXY REPLIT_PACKAGE_PROXY
unset REPLIT_HTTP_PROXY REPLIT_HTTPS_PROXY REPLIT_PROXY
export NPM_CONFIG_REGISTRY="https://registry.npmjs.org/"
export npm_config_registry="$NPM_CONFIG_REGISTRY"
# A production shell makes npm ci omit devDependencies by default. The
# dedicated build script explicitly includes them (vite, esbuild, tsx, etc.);
# the systemd runtime still loads NODE_ENV=production from the protected .env.
# Align pinned npm as the service account and never execute project scripts as root.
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
  ' _ "$APP_DIR"
if [[ ! -s "$APP_DIR/dist/index.js" ]]; then
  echo "The production server bundle is missing or empty at $APP_DIR/dist/index.js; refusing to start the service." >&2
  exit 1
fi

# Keep generated bundles and dependencies owned by the account that builds and
# runs them. The protected .env remains root-owned and mode 0600.
ensure_assetflow_app_ownership "$APP_DIR" "$ENV_FILE" "$APP_UPLOAD_DIR"
if [[ -f "$ENV_FILE" ]]; then
  chown root:root "$ENV_FILE"
  chmod 0600 "$ENV_FILE"
fi
install -d -o assetflow -g assetflow -m 0750 \
  /var/lib/assetflow/uploads \
  /var/lib/assetflow/uploads/backup-evidence \
  "$APP_DIR/server/uploads" \
  "$APP_DIR/server/uploads/project-documents" \
  "$APP_DIR/server/uploads/backup-evidence"
if [[ ! -d "$APP_UPLOAD_DIR" ]]; then
  install -d -o assetflow -g assetflow -m 0750 "$APP_UPLOAD_DIR"
fi
if ! runuser -u assetflow -- test -r "$APP_UPLOAD_DIR" -a -w "$APP_UPLOAD_DIR"; then
  echo "UPLOAD_DIR is not readable and writable by the assetflow service account; adjust its permissions without moving or deleting existing files." >&2
  exit 1
fi

NODE_BIN="$(command -v node)"
systemd_escape() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//%/%%}"
  printf '%s' "$value"
}
APP_UPLOAD_DIR_SYSTEMD="$(systemd_escape "$APP_UPLOAD_DIR")"
APP_TRUST_PROXY_SYSTEMD="$(systemd_escape "$APP_TRUST_PROXY")"
cat > "$SYSTEMD_UNIT" <<EOF
[Unit]
Description=AssetFlow IT Asset and Service Management
After=network-online.target postgresql.service
Wants=network-online.target
Requires=postgresql.service

[Service]
Type=simple
User=assetflow
Group=assetflow
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=PORT=${APP_PORT}
Environment=HOST=${APP_HOST}
Environment="UPLOAD_DIR=${APP_UPLOAD_DIR_SYSTEMD}"
Environment="TRUST_PROXY=${APP_TRUST_PROXY_SYSTEMD}"
Environment=COOKIE_SECURE=${APP_COOKIE_SECURE}
Environment=SESSION_IDLE_TIMEOUT_MS=${APP_SESSION_IDLE_TIMEOUT_MS}
Environment=ENABLE_HTTPS=${ENABLE_HTTPS}
Environment="TLS_SERVER_NAME=${TLS_SERVER_NAME}"
EnvironmentFile=${ENV_FILE}
ExecStart=${NODE_BIN} ${APP_DIR}/dist/index.js
Restart=on-failure
RestartSec=5
TimeoutStartSec=180
TimeoutStopSec=30
UMask=0027
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
chmod 0644 "$SYSTEMD_UNIT"
systemctl daemon-reload
systemctl enable assetflow.service
systemctl start assetflow.service

echo "Waiting for database migrations and application health..."
healthy=false
HEALTH_DEADLINE=$((SECONDS + 180))
while (( SECONDS < HEALTH_DEADLINE )); do
  remaining=$((HEALTH_DEADLINE - SECONDS))
  poll_timeout=$((remaining < 5 ? remaining : 5))
  if systemctl is-active --quiet assetflow.service &&
    curl --fail --silent --connect-timeout 2 --max-time "$poll_timeout" "$HEALTH_URL" >/dev/null; then
    healthy=true
    break
  fi
  (( SECONDS >= HEALTH_DEADLINE )) || sleep 1
done
if [[ "$healthy" != "true" ]]; then
  systemctl status assetflow.service --no-pager || true
  journalctl -u assetflow.service -n 100 --no-pager || true
  echo "AssetFlow did not become healthy. Review the systemd logs before retrying." >&2
  exit 1
fi

OPEN_URL="http://${PRIMARY_IPV4}:${APP_PORT}"
if [[ "$ENABLE_HTTPS" == "true" ]]; then
  TLS_SERVER_NAME="${TLS_SERVER_NAME:-$PRIMARY_IPV4}"
  if [[ -n "${TLS_CERT_FILE:-}" || -n "${TLS_KEY_FILE:-}" ]]; then
    TLS_INSTALL_STATUS="Operator-supplied certificate/key installed and validated."
  elif [[ "${TLS_REGENERATE:-false}" == "true" ]]; then
    TLS_INSTALL_STATUS="Self-signed certificate/key explicitly regenerated."
  elif [[ -f /etc/assetflow/tls/server.crt && -f /etc/assetflow/tls/server.key ]]; then
    TLS_INSTALL_STATUS="Existing certificate/key reused unchanged."
  else
    TLS_INSTALL_STATUS="Self-signed certificate/key automatically generated; configure client trust."
  fi
  TLS_SERVER_NAME="$TLS_SERVER_NAME" APP_PORT="$APP_PORT" \
    TLS_CERT_FILE="${TLS_CERT_FILE:-}" TLS_KEY_FILE="${TLS_KEY_FILE:-}" \
    TLS_REGENERATE="${TLS_REGENERATE:-false}" \
    ALLOW_TLS_REPLACEMENT="$ALLOW_TLS_REPLACEMENT" \
    ALLOW_TLS_CONFIG_UPDATE="$ALLOW_TLS_CONFIG_UPDATE" \
    bash "$APP_DIR/scripts/onprem-https.sh"
  OPEN_URL="https://${TLS_SERVER_NAME}"
else
  APP_PORT="$APP_PORT" bash "$APP_DIR/scripts/onprem-http.sh"
  OPEN_URL="http://${PRIMARY_IPV4}"
fi

SYSTEM_STATUS="$(curl --fail --silent --show-error --connect-timeout 2 --max-time 10 "http://127.0.0.1:${APP_PORT}/api/system/status")"
NEEDS_SETUP="$(node -e 'const status = JSON.parse(process.argv[1]); process.stdout.write(status.needsSetup ? "yes" : "no")' "$SYSTEM_STATUS")"
ADMIN_PASSWORD=""
if [[ "$NEEDS_SETUP" == "yes" ]]; then
  # Extra random bytes provide ample entropy; the suffix guarantees all password
  # character classes required by the first-run setup endpoint.
  ADMIN_PASSWORD="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(36).toString("base64url") + "Aa1!")')"
  BOOTSTRAP_FILE="$(mktemp /run/assetflow-admin-bootstrap.XXXXXX)"
  chmod 0600 "$BOOTSTRAP_FILE"
  printf '{"username":"admin","email":"admin@assetflow.example.com","firstName":"System","lastName":"Administrator","password":"%s"}\n' \
    "$ADMIN_PASSWORD" > "$BOOTSTRAP_FILE"
  if ! curl --fail --silent --show-error --connect-timeout 2 --max-time 30 \
    --header "Content-Type: application/json" \
    --data-binary "@${BOOTSTRAP_FILE}" \
    "http://127.0.0.1:${APP_PORT}/api/system/seed-data" >/dev/null; then
    echo "Secure first-administrator setup failed. No generated password is being displayed." >&2
    exit 1
  fi
  rm -f "$BOOTSTRAP_FILE"
  unset BOOTSTRAP_FILE
else
  echo "An account already exists; preserving current user accounts and passwords."
fi

print_assetflow_install_summary
