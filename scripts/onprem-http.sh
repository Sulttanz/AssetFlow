#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ "${EUID}" -eq 0 ]] || { echo "Run this HTTP proxy helper as root." >&2; exit 1; }
APP_PORT="${APP_PORT:-5000}"
case "$APP_PORT" in
  ''|*[!0-9]*) echo "APP_PORT must be a valid TCP port." >&2; exit 1 ;;
esac
if (( 10#$APP_PORT < 1 || 10#$APP_PORT > 65535 )); then
  echo "APP_PORT must be a valid TCP port." >&2
  exit 1
fi
APP_PORT="$((10#$APP_PORT))"

source /etc/os-release
[[ "${ID:-}" == ubuntu || "${ID:-}" == debian ]] || {
  echo "HTTP proxy helper supports Ubuntu/Debian." >&2
  exit 1
}
if ! command -v nginx >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends nginx
fi

SITES_AVAILABLE="${NGINX_SITES_AVAILABLE:-/etc/nginx/sites-available}"
SITES_ENABLED="${NGINX_SITES_ENABLED:-/etc/nginx/sites-enabled}"
CONFIG="${SITES_AVAILABLE}/assetflow-http.conf"
LINK="${SITES_ENABLED}/assetflow-http.conf"
DEFAULT_CONFIG="${NGINX_DEFAULT_CONFIG:-${SITES_AVAILABLE}/default}"
DEFAULT_LINK="${NGINX_DEFAULT_LINK:-${SITES_ENABLED}/default}"
mkdir -p "$SITES_AVAILABLE" "$SITES_ENABLED"
if [[ -L "$CONFIG" ]]; then
  echo "Refusing to replace a symlinked managed Nginx configuration: $CONFIG" >&2
  exit 1
fi
if [[ -e "$CONFIG" ]] && ! grep -q '^# AssetFlow managed HTTP proxy$' "$CONFIG"; then
  echo "Refusing to overwrite an unmanaged Nginx configuration at $CONFIG." >&2
  exit 1
fi
if [[ -e "$LINK" || -L "$LINK" ]]; then
  [[ -L "$LINK" && "$(readlink -f -- "$LINK")" == "$CONFIG" ]] || {
    echo "Refusing to replace an existing unrelated Nginx site link." >&2
    exit 1
  }
fi

STOCK_DEFAULT_ACTIVE=false
if [[ -L "$DEFAULT_LINK" ]] &&
  [[ "$(readlink -f -- "$DEFAULT_LINK")" == "$(realpath -m -- "$DEFAULT_CONFIG")" ]]; then
  if grep -qE '^[[:space:]]*root[[:space:]]+/var/www/html;' "$DEFAULT_CONFIG" &&
     grep -q 'index.nginx-debian.html' "$DEFAULT_CONFIG"; then
    STOCK_DEFAULT_ACTIVE=true
  else
    echo "The enabled Nginx default site is customized; refusing to replace its port-80 behavior automatically." >&2
    exit 1
  fi
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf -- "$WORK_DIR"' EXIT
HAD_LINK=false
[[ ! -L "$LINK" ]] || HAD_LINK=true
[[ ! -e "$CONFIG" ]] || cp -- "$CONFIG" "$WORK_DIR/previous.conf"
cat > "$WORK_DIR/site.conf" <<EOF
# AssetFlow managed HTTP proxy
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;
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
EOF

install -o root -g root -m 0644 "$WORK_DIR/site.conf" "$CONFIG"
if [[ "$HAD_LINK" != true ]]; then
  ln -s -- "$CONFIG" "$LINK"
fi
DISABLED_DEFAULT=false
if [[ "$STOCK_DEFAULT_ACTIVE" == true ]]; then
  rm -- "$DEFAULT_LINK"
  DISABLED_DEFAULT=true
  echo "Disabled the stock Nginx welcome-page site; its configuration remains available at $DEFAULT_CONFIG."
fi
if ! nginx -t; then
  if [[ -f "$WORK_DIR/previous.conf" ]]; then
    cp -- "$WORK_DIR/previous.conf" "$CONFIG"
  else
    rm -f -- "$CONFIG"
  fi
  [[ "$HAD_LINK" == true ]] || rm -f -- "$LINK"
  if [[ "$DISABLED_DEFAULT" == true ]]; then
    ln -s -- "$DEFAULT_CONFIG" "$DEFAULT_LINK"
  fi
  echo "Nginx validation failed; prior port-80 site configuration was restored." >&2
  exit 1
fi
systemctl enable nginx
if systemctl is-active --quiet nginx; then systemctl reload nginx; else systemctl start nginx; fi
echo "HTTP proxy configured: http://127.0.0.1 (port 80) -> http://127.0.0.1:${APP_PORT}"
