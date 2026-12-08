#!/usr/bin/env bash

# Shared on-prem runtime helpers. Source this file from a Bash installer or
# upgrade script; paths passed to these functions are always treated as data.
ASSETFLOW_STATE_DIR="${ASSETFLOW_STATE_DIR:-/var/lib/assetflow}"
ASSETFLOW_NPM_ROOT="${ASSETFLOW_NPM_ROOT:-${ASSETFLOW_STATE_DIR}/tooling/npm}"

assetflow_privileged() {
  if [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "Root privileges or sudo are required to repair AssetFlow ownership." >&2
    return 1
  fi
}

ensure_assetflow_service_account() {
  if ! id -u assetflow >/dev/null 2>&1; then
    assetflow_privileged useradd --system --user-group --home-dir "$ASSETFLOW_STATE_DIR" \
      --create-home --shell /usr/sbin/nologin assetflow
  fi

  if ! getent group assetflow >/dev/null 2>&1; then
    assetflow_privileged groupadd --system assetflow
  fi

  assetflow_privileged usermod --home "$ASSETFLOW_STATE_DIR" --gid assetflow \
    --shell /usr/sbin/nologin assetflow
  assetflow_privileged install -d -o assetflow -g assetflow -m 0750 \
    "$ASSETFLOW_STATE_DIR" \
    "$ASSETFLOW_STATE_DIR/uploads" \
    "$ASSETFLOW_STATE_DIR/uploads/backup-evidence" \
    "$ASSETFLOW_STATE_DIR/tooling" \
    "$ASSETFLOW_NPM_ROOT"

  if [[ -d "$ASSETFLOW_NPM_ROOT" ]]; then
    assetflow_privileged find "$ASSETFLOW_NPM_ROOT" -mindepth 1 \
      -exec chown -h assetflow:assetflow -- {} +
  fi
}

ensure_assetflow_app_ownership() {
  local app_dir="${1:?APP_DIR is required}"
  local env_file="${2:?ENV_FILE is required}"
  local upload_dir="${3:-}"
  local app_real upload_real upload_is_inside=false upload_component upload_access_failure
  local env_pattern

  [[ "$app_dir" == /* && -d "$app_dir" && ! -L "$app_dir" ]] || {
    echo "AssetFlow application directory must be an existing, non-symlinked absolute directory." >&2
    return 1
  }
  [[ "$env_file" == "$app_dir/.env" && ! -L "$env_file" ]] || {
    echo "Refusing to change ownership through a symlinked or unexpected .env path." >&2
    return 1
  }

  app_real="$(realpath -- "$app_dir")"
  if [[ -n "$upload_dir" ]]; then
    [[ "$upload_dir" == /* && "$upload_dir" != *$'\n'* && "$upload_dir" != *$'\r'* ]] || {
      echo "UPLOAD_DIR must be an absolute, single-line path." >&2
      return 1
    }
    [[ ! -L "$upload_dir" ]] || {
      echo "Refusing to change ownership through a symlinked UPLOAD_DIR." >&2
      return 1
    }
    upload_component="${upload_dir%/}"
    while [[ "$upload_component" != "/" && "$upload_component" != "." ]]; do
      if [[ -L "$upload_component" ]]; then
        echo "Refusing to change ownership through a symlinked UPLOAD_DIR component: $upload_component" >&2
        return 1
      fi
      upload_component="$(dirname -- "$upload_component")"
    done
    upload_real="$(realpath -m -- "$upload_dir")"
    [[ "$upload_real" != "$app_real" ]] || {
      echo "UPLOAD_DIR must be a dedicated directory, not the application root." >&2
      return 1
    }
    case "$upload_real" in
      /|/bin|/boot|/dev|/etc|/home|/lib|/lib64|/media|/mnt|/opt|/proc|/root|/run|/sbin|/srv|/sys|/tmp|/usr|/var|/var/lib|/var/lib/assetflow)
        echo "UPLOAD_DIR must be a dedicated directory, not a shared system root." >&2
        return 1
        ;;
    esac
    if [[ "$upload_real" == "$app_real/"* ]]; then
      upload_is_inside=true
    elif [[ "$app_real" == "$upload_real/"* ]]; then
      echo "UPLOAD_DIR must not contain the AssetFlow application directory." >&2
      return 1
    fi
  fi

  env_pattern="${env_file}.*"
  assetflow_privileged chown -h assetflow:assetflow -- "$app_dir"
  assetflow_privileged find "$app_dir" -mindepth 1 \
    \( -path "$env_file" -o -path "$env_pattern" \) -prune -o \
    -exec chown -h assetflow:assetflow -- {} +
  assetflow_privileged chmod 0750 -- "$app_dir"

  if [[ "$upload_is_inside" == true ]]; then
    assetflow_privileged find "$app_dir" \
      \( -path "$env_file" -o -path "$env_pattern" -o -path "$upload_real" \) -prune -o \
      -type d -exec chmod 0750 -- {} +
    assetflow_privileged find "$app_dir" \
      \( -path "$env_file" -o -path "$env_pattern" -o -path "$upload_real" \) -prune -o \
      -type f -perm /111 -exec chmod 0750 -- {} +
    assetflow_privileged find "$app_dir" \
      \( -path "$env_file" -o -path "$env_pattern" -o -path "$upload_real" \) -prune -o \
      -type f ! -perm /111 -exec chmod 0640 -- {} +
    assetflow_privileged install -d -o assetflow -g assetflow -m 0750 -- "$upload_real"
    assetflow_privileged find "$upload_real" -type d -exec chmod 0750 -- {} +
    assetflow_privileged find "$upload_real" -type f -exec chmod 0640 -- {} +
  else
    assetflow_privileged find "$app_dir" \
      \( -path "$env_file" -o -path "$env_pattern" \) -prune -o \
      -type d -exec chmod 0750 -- {} +
    assetflow_privileged find "$app_dir" \
      \( -path "$env_file" -o -path "$env_pattern" \) -prune -o \
      -type f -perm /111 -exec chmod 0750 -- {} +
    assetflow_privileged find "$app_dir" \
      \( -path "$env_file" -o -path "$env_pattern" \) -prune -o \
      -type f ! -perm /111 -exec chmod 0640 -- {} +

    if [[ -n "$upload_dir" ]]; then
      if [[ ! -d "$upload_real" ]]; then
        assetflow_privileged install -d -o assetflow -g assetflow -m 0750 -- "$upload_real"
      fi
      upload_access_failure=""
      if [[ -d "$upload_real" ]]; then
        if ! upload_access_failure="$(run_as_assetflow find "$upload_real" \
          \( -type d \( ! -readable -o ! -writable -o ! -executable \) -o \
             -type f ! -readable \) -print -quit 2>/dev/null)"; then
          upload_access_failure="inaccessible"
        fi
      fi
      if [[ -n "$upload_access_failure" ]]; then
        assetflow_privileged install -d -o assetflow -g assetflow -m 0750 -- "$upload_real"
        assetflow_privileged find "$upload_real" -mindepth 1 \
          -exec chown -h assetflow:assetflow -- {} +
        assetflow_privileged find "$upload_real" -type d -exec chmod 0750 -- {} +
        assetflow_privileged find "$upload_real" -type f -exec chmod 0640 -- {} +
      fi
    fi
  fi
}

run_as_assetflow() {
  if [[ "$(id -un)" == "assetflow" ]]; then
    "$@"
  elif [[ "${EUID:-$(id -u)}" -eq 0 ]]; then
    command -v runuser >/dev/null 2>&1 || {
      echo "runuser is required to execute the build as assetflow." >&2
      return 1
    }
    runuser -u assetflow -- "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo -u assetflow -- "$@"
  else
    echo "Run the build as assetflow or provide sudo access." >&2
    return 1
  fi
}
