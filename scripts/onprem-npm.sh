#!/usr/bin/env bash

# Source this file and call align_assetflow_npm <project-dir> before npm
# dependency or build commands. It keeps the pinned npm release under the
# service account instead of replacing the host's package-manager installation.
align_assetflow_npm() {
  local project_dir="${1:-$PWD}"
  local package_manager expected_version active_version npm_home npm_root candidate_version

  package_manager="$(node --input-type=module - "$project_dir/package.json" <<'NODE'
const fs = await import("node:fs/promises");
const packageJson = JSON.parse(await fs.readFile(process.argv[2], "utf8"));
process.stdout.write(packageJson.packageManager ?? "");
NODE
)" || {
    echo "Could not read packageManager from $project_dir/package.json." >&2
    return 1
  }
  if [[ ! "$package_manager" =~ ^npm@([0-9]+\.[0-9]+\.[0-9]+)(\+.*)?$ ]]; then
    echo "package.json must pin npm as packageManager; found '${package_manager:-missing}'." >&2
    return 1
  fi
  expected_version="${BASH_REMATCH[1]}"

  active_version="$(npm --version 2>/dev/null || true)"
  if [[ "$active_version" == "$expected_version" ]]; then
    echo "Active npm ${active_version} matches package.json packageManager."
    return 0
  fi

  npm_root="${ASSETFLOW_NPM_ROOT:-/var/lib/assetflow/tooling/npm}"
  npm_home="${ASSETFLOW_NPM_HOME:-${npm_root}/${expected_version}}"
  [[ "$npm_root" == /* && "$npm_home" == "${npm_root}/${expected_version}" &&
     ! -L "$npm_root" && ! -L "$npm_home" ]] || {
    echo "The pinned npm directory must stay under the dedicated AssetFlow tooling root." >&2
    return 1
  }

  if [[ -x "$npm_home/node_modules/.bin/npm" ]]; then
    candidate_version="$("$npm_home/node_modules/.bin/npm" --version 2>/dev/null || true)"
    if [[ "$candidate_version" == "$expected_version" ]]; then
      export PATH="$npm_home/node_modules/.bin:$PATH"
      echo "Using pinned npm ${expected_version} from the AssetFlow service tooling directory."
      return 0
    fi
  fi

  mkdir -p -- "$npm_home"
  echo "Installing package.json-pinned npm ${expected_version} for this AssetFlow installation..."
  npm install --prefix "$npm_home" --no-save --package-lock=false \
    --ignore-scripts --no-audit --no-fund "npm@${expected_version}" || {
    echo "Could not install pinned npm ${expected_version}; refusing to run dependency or build commands." >&2
    return 1
  }

  [[ -x "$npm_home/node_modules/.bin/npm" ]] || {
    echo "Pinned npm ${expected_version} was not installed at the expected path." >&2
    return 1
  }
  candidate_version="$("$npm_home/node_modules/.bin/npm" --version 2>/dev/null || true)"
  [[ "$candidate_version" == "$expected_version" ]] || {
    echo "Pinned npm version verification failed: expected ${expected_version}, found '${candidate_version:-unknown}'." >&2
    return 1
  }

  export PATH="$npm_home/node_modules/.bin:$PATH"
  active_version="$(npm --version)"
  [[ "$active_version" == "$expected_version" ]] || {
    echo "Could not activate pinned npm ${expected_version}; active npm is '${active_version:-unknown}'." >&2
    return 1
  }
  echo "Activated pinned npm ${expected_version} for this AssetFlow build."
}
