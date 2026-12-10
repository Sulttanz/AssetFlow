#!/usr/bin/env bash
set -euo pipefail
umask 077

# Optional Ubuntu/Debian host-native TLS proxy. No .env sourcing, app/database
# credential changes, firewall changes, or root execution of application code.
[[ "${EUID}" -eq 0 ]] || { echo "Run this HTTPS helper as root." >&2; exit 1; }
: "${TLS_SERVER_NAME:?Set TLS_SERVER_NAME to the server IPv4 address or DNS hostname}"
APP_PORT="${APP_PORT:-5000}"
TLS_REGENERATE="${TLS_REGENERATE:-false}"
ALLOW_TLS_REPLACEMENT="${ALLOW_TLS_REPLACEMENT:-false}"
ALLOW_TLS_CONFIG_UPDATE="${ALLOW_TLS_CONFIG_UPDATE:-false}"
case "$TLS_REGENERATE" in
  true|false) ;;
  *) echo "TLS_REGENERATE must be true or false." >&2; exit 1 ;;
esac
for flag_name in ALLOW_TLS_REPLACEMENT ALLOW_TLS_CONFIG_UPDATE; do
  flag_value="${!flag_name}"
  case "$flag_value" in
    true|false) ;;
    *) echo "${flag_name} must be true or false." >&2; exit 1 ;;
  esac
done
if [[ "$TLS_REGENERATE" == true && ( -n "${TLS_CERT_FILE:-}" || -n "${TLS_KEY_FILE:-}" ) ]]; then
  echo "Do not combine TLS_REGENERATE=true with supplied certificate paths." >&2; exit 1
fi
if [[ ! "$TLS_SERVER_NAME" =~ ^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$ || ${#TLS_SERVER_NAME} -gt 253 ]]; then
  echo "TLS_SERVER_NAME must be one IPv4 address or DNS hostname, without URL, port, or whitespace." >&2; exit 1
fi
if [[ ! "$APP_PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$APP_PORT < 1 || 10#$APP_PORT > 65535 )); then
  echo "APP_PORT must be a valid TCP port." >&2; exit 1
fi
APP_PORT="$((10#$APP_PORT))"
if [[ -n "${TLS_CERT_FILE:-}" || -n "${TLS_KEY_FILE:-}" ]]; then
  [[ -f "${TLS_CERT_FILE:-}" && -r "${TLS_CERT_FILE:-}" && -f "${TLS_KEY_FILE:-}" && -r "${TLS_KEY_FILE:-}" ]] || {
    echo "Supply both readable TLS_CERT_FILE (PEM full chain) and TLS_KEY_FILE (unencrypted PEM key)." >&2; exit 1;
  }
fi

source /etc/os-release
[[ "$ID" == ubuntu || "$ID" == debian ]] || { echo "HTTPS helper supports Ubuntu/Debian." >&2; exit 1; }
if ! command -v nginx >/dev/null 2>&1 || ! command -v openssl >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends nginx openssl
fi
command -v openssl >/dev/null
TLS_DIR="/etc/assetflow/tls"
if [[ -L "$TLS_DIR" ]]; then
  echo "Refusing to follow a symlinked TLS directory: $TLS_DIR" >&2
  exit 1
fi
if [[ -e "$TLS_DIR" ]]; then
  if [[ ! -d "$TLS_DIR" || "$(stat -c '%U:%G' "$TLS_DIR")" != "root:root" ||
        "$(( 8#$(stat -c '%a' "$TLS_DIR") & 0077 ))" -ne 0 ]]; then
    echo "Existing TLS directory must be root-owned and private; fix its permissions explicitly before retrying." >&2
    exit 1
  fi
else
  install -d -o root -g root -m 0700 "$TLS_DIR"
fi
WORK_DIR="$(mktemp -d "$TLS_DIR/.configure-XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT
CERT="$TLS_DIR/server.crt"
KEY="$TLS_DIR/server.key"
for protected_tls_path in "$TLS_DIR" "$CERT" "$KEY"; do
  if [[ -L "$protected_tls_path" ]]; then
    echo "Refusing to follow symlinked TLS path: $protected_tls_path" >&2
    exit 1
  fi
done

# The full installer forwards optional certificate paths/regeneration explicitly.
# Omitted paths mean generate a new pair only if no existing pair is present.
TLS_REPLACEMENT_REQUESTED=false
if [[ -n "${TLS_CERT_FILE:-}" || "$TLS_REGENERATE" == true ]]; then
  TLS_REPLACEMENT_REQUESTED=true
fi
if [[ "$TLS_REPLACEMENT_REQUESTED" == true && ( -e "$CERT" || -e "$KEY" ) && "$ALLOW_TLS_REPLACEMENT" != true ]]; then
  echo "Existing TLS files are protected. Set ALLOW_TLS_REPLACEMENT=true to replace them." >&2
  exit 1
fi
source "$(dirname -- "${BASH_SOURCE[0]}")/onprem-tls.sh"
prepare_assetflow_tls

CONFIG="/etc/nginx/sites-available/assetflow-https.conf"
LINK="/etc/nginx/sites-enabled/assetflow-https.conf"
HTTP_CONFIG="/etc/nginx/sites-available/assetflow-http.conf"
HTTP_LINK="/etc/nginx/sites-enabled/assetflow-http.conf"
DEFAULT_CONFIG="/etc/nginx/sites-available/default"
DEFAULT_LINK="/etc/nginx/sites-enabled/default"
if [[ -L "$CONFIG" ]]; then
  echo "Refusing to replace a symlinked managed Nginx configuration: $CONFIG" >&2
  exit 1
fi
if [[ -e "$CONFIG" ]] && ! grep -q '^# AssetFlow managed HTTPS proxy$' "$CONFIG"; then
  echo "Refusing to overwrite an unmanaged Nginx configuration at $CONFIG." >&2; exit 1
fi
if [[ -e "$LINK" || -L "$LINK" ]]; then
  [[ -L "$LINK" && "$(readlink -f -- "$LINK")" == "$CONFIG" ]] || {
    echo "Refusing to replace an existing unrelated Nginx site link." >&2; exit 1;
  }
fi
HAD_LINK=false
[[ ! -L "$LINK" ]] || HAD_LINK=true
HTTP_PROXY_ACTIVE=false
if [[ -L "$HTTP_LINK" ]] &&
  [[ "$(readlink -f -- "$HTTP_LINK")" == "$HTTP_CONFIG" ]]; then
  if ! grep -q '^# AssetFlow managed HTTP proxy$' "$HTTP_CONFIG"; then
    echo "Refusing to disable an unrecognized HTTP proxy site: $HTTP_CONFIG" >&2
    exit 1
  fi
  HTTP_PROXY_ACTIVE=true
elif [[ -e "$HTTP_LINK" || -L "$HTTP_LINK" ]]; then
  echo "Refusing to replace an unrelated Nginx HTTP site link." >&2
  exit 1
fi

STOCK_DEFAULT_ACTIVE=false
if [[ -L "$DEFAULT_LINK" ]] &&
  [[ "$(readlink -f -- "$DEFAULT_LINK")" == "$DEFAULT_CONFIG" ]]; then
  if grep -qE '^[[:space:]]*root[[:space:]]+/var/www/html;' "$DEFAULT_CONFIG" &&
     grep -q 'index.nginx-debian.html' "$DEFAULT_CONFIG"; then
    STOCK_DEFAULT_ACTIVE=true
  else
    echo "The enabled Nginx default site is customized; refusing to replace its port-80 behavior automatically." >&2
    exit 1
  fi
fi

cat > "$WORK_DIR/site.conf" <<EOF
# AssetFlow managed HTTPS proxy
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name ${TLS_SERVER_NAME};
    server_tokens off;
    client_max_body_size 30m;
    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Host "";
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
server {
    listen 443 ssl;
    server_name ${TLS_SERVER_NAME};
    server_tokens off;
    ssl_certificate ${CERT};
    ssl_certificate_key ${KEY};
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_tickets off;
    client_max_body_size 30m;
    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        # Replace, never append, client-supplied forwarding chains.
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Host "";
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
EOF

CONFIG_UPDATE_NEEDED=false
if [[ -e "$CONFIG" ]] && ! cmp -s -- "$WORK_DIR/site.conf" "$CONFIG"; then
  CONFIG_UPDATE_NEEDED=true
fi
LEGACY_REDIRECT_CONFIG=false
if [[ "$CONFIG_UPDATE_NEEDED" == true && -e "$CONFIG" ]]; then
  cat > "$WORK_DIR/legacy-redirect.conf" <<EOF
# AssetFlow managed HTTPS proxy
server {
    listen 80;
    server_name ${TLS_SERVER_NAME};
    return 308 https://${TLS_SERVER_NAME}\$request_uri;
}
server {
    listen 443 ssl;
    server_name ${TLS_SERVER_NAME};
    server_tokens off;
    ssl_certificate ${CERT};
    ssl_certificate_key ${KEY};
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_tickets off;
    client_max_body_size 30m;
    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        # Replace, never append, client-supplied forwarding chains.
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Host "";
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
EOF
  if cmp -s -- "$WORK_DIR/legacy-redirect.conf" "$CONFIG"; then
    LEGACY_REDIRECT_CONFIG=true
  fi
fi
if [[ -e "$CONFIG" && "$HAD_LINK" != true ]]; then
  CONFIG_UPDATE_NEEDED=true
fi
if [[ "$CONFIG_UPDATE_NEEDED" == true && "$ALLOW_TLS_CONFIG_UPDATE" != true &&
      "$LEGACY_REDIRECT_CONFIG" != true ]]; then
  echo "Existing AssetFlow TLS configuration differs; set ALLOW_TLS_CONFIG_UPDATE=true to replace/enable it." >&2
  exit 1
fi

if [[ "$CONFIG_UPDATE_NEEDED" == true || "$TLS_REPLACEMENT_REQUESTED" == true ]]; then
  BACKUP_ROOT="${BACKUP_DIR:-/var/backups/assetflow}"
  BACKUP_ROOT="$(realpath -m -- "$BACKUP_ROOT")"
  if [[ "$BACKUP_ROOT" == "/" ]]; then
    echo "BACKUP_DIR must be a dedicated directory, not the filesystem root." >&2
    exit 1
  fi
  if [[ -e "$BACKUP_ROOT" ]]; then
    if [[ -L "$BACKUP_ROOT" || ! -d "$BACKUP_ROOT" ||
          "$(stat -c '%U:%G' "$BACKUP_ROOT")" != "root:root" ||
          "$(( 8#$(stat -c '%a' "$BACKUP_ROOT") & 0077 ))" -ne 0 ]]; then
      echo "Existing BACKUP_DIR must be a root-owned private directory." >&2
      exit 1
    fi
  else
    install -d -o root -g root -m 0700 "$BACKUP_ROOT"
  fi
  TLS_BACKUP="$(mktemp -d "${BACKUP_ROOT}/tls-pre-upgrade-$(date -u +%Y%m%dT%H%M%SZ)-$$-XXXXXXXX")"
  chmod 0700 "$TLS_BACKUP"
  [[ ! -e "$CONFIG" ]] || cp -a -- "$CONFIG" "$TLS_BACKUP/site.conf"
  [[ ! -e "$CERT" ]] || cp -a -- "$CERT" "$TLS_BACKUP/server.crt"
  [[ ! -e "$KEY" ]] || cp -a -- "$KEY" "$TLS_BACKUP/server.key"
  [[ ! -L "$LINK" ]] || cp -a -- "$LINK" "$TLS_BACKUP/site-enabled-link"
  echo "TLS configuration backup created: $TLS_BACKUP"
fi

[[ ! -e "$CONFIG" ]] || cp -- "$CONFIG" "$WORK_DIR/previous.conf"
if [[ "$TLS_PAIR_REUSED" != true ]]; then
  [[ ! -e "$CERT" ]] || cp -- "$CERT" "$WORK_DIR/previous.crt"
  [[ ! -e "$KEY" ]] || cp -- "$KEY" "$WORK_DIR/previous.key"
fi

TLS_FILES_CHANGED=false
if [[ "$TLS_PAIR_REUSED" != true ]]; then
  install -o root -g root -m 0644 "$WORK_DIR/server.crt" "$CERT"
  install -o root -g root -m 0600 "$WORK_DIR/server.key" "$KEY"
  TLS_FILES_CHANGED=true
else
  # Preserve existing certificate/key bytes and filesystem metadata on reruns.
  :
fi
CONFIG_FILE_CHANGED=false
if [[ ! -e "$CONFIG" || "$CONFIG_UPDATE_NEEDED" == true ]]; then
  install -o root -g root -m 0644 "$WORK_DIR/site.conf" "$CONFIG"
  CONFIG_FILE_CHANGED=true
fi
if [[ "$HAD_LINK" != true ]]; then
  ln -s -- "$CONFIG" "$LINK"
fi
DISABLED_HTTP_PROXY=false
if [[ "$HTTP_PROXY_ACTIVE" == true ]]; then
  cp -- "$HTTP_CONFIG" "$WORK_DIR/previous-http.conf"
  rm -- "$HTTP_LINK"
  DISABLED_HTTP_PROXY=true
fi
DISABLED_DEFAULT=false
if [[ "$STOCK_DEFAULT_ACTIVE" == true ]]; then
  rm -- "$DEFAULT_LINK"
  DISABLED_DEFAULT=true
  echo "Disabled the stock Nginx welcome-page site; its configuration remains available at $DEFAULT_CONFIG."
fi
if ! nginx -t; then
  restore_entries=()
  if [[ "$CONFIG_FILE_CHANGED" == true ]]; then
    restore_entries+=("previous.conf:$CONFIG")
  fi
  if [[ "$TLS_FILES_CHANGED" == true ]]; then
    restore_entries+=("previous.crt:$CERT" "previous.key:$KEY")
  fi
  for entry in "${restore_entries[@]}"; do
    previous="${entry%%:*}"
    target="${entry#*:}"
    if [[ -f "$WORK_DIR/$previous" ]]; then cp -- "$WORK_DIR/$previous" "$target"; else rm -f -- "$target"; fi
  done
  [[ "$HAD_LINK" == true ]] || rm -f -- "$LINK"
  if [[ "$DISABLED_HTTP_PROXY" == true ]]; then
    cp -- "$WORK_DIR/previous-http.conf" "$HTTP_CONFIG"
    ln -s -- "$HTTP_CONFIG" "$HTTP_LINK"
  fi
  if [[ "$DISABLED_DEFAULT" == true ]]; then
    ln -s -- "$DEFAULT_CONFIG" "$DEFAULT_LINK"
  fi
  echo "Nginx validation failed; prior AssetFlow TLS configuration restored." >&2
  exit 1
fi
systemctl enable nginx
if systemctl is-active --quiet nginx; then systemctl reload nginx; else systemctl start nginx; fi
echo "HTTPS proxy configured: https://${TLS_SERVER_NAME}"
echo "Use TRUST_PROXY=loopback and COOKIE_SECURE=auto (or true for HTTPS-only). Keep port ${APP_PORT} private."
