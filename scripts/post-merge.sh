#!/bin/bash
set -e

if [[ "${NODE_ENV:-development}" == "production" ]]; then
  echo "Refusing to run development schema setup in production."
  exit 1
fi
if [[ -z "${REPLIT_DEV_DOMAIN:-}" || -n "${REPLIT_DEPLOYMENT:-}" ]]; then
  echo "Refusing to run development schema setup outside a Replit development workspace."
  exit 1
fi
export NODE_ENV=development

mkdir -p .local
exec 9>.local/post-merge.lock
if command -v flock >/dev/null 2>&1; then
  if ! flock -w 90 9; then
    echo "Another post-merge setup is still running; retry after it finishes."
    exit 1
  fi
fi

dependency_marker=".local/post-merge-dependencies.sha256"
dependency_fingerprint() {
  sha256sum package.json package-lock.json | sha256sum | cut -d ' ' -f 1
}
current_dependency_fingerprint="$(dependency_fingerprint)"
dependencies_ready=false
if [[ -f "$dependency_marker" ]] &&
  [[ "$(cat "$dependency_marker")" == "$current_dependency_fingerprint" ]] &&
  [[ -f node_modules/.package-lock.json ]] &&
  [[ -x node_modules/.bin/tsc ]] &&
  [[ -f node_modules/vitest/vitest.mjs ]]; then
  dependencies_ready=true
fi

if [[ "$dependencies_ready" == true ]]; then
  echo "==> Dependency lock unchanged; keeping the existing installation."
else
  echo "==> Installing dependencies without clearing the existing node_modules tree..."
  node scripts/check-npm-version.mjs
  npm install --legacy-peer-deps --no-audit --no-fund --prefer-offline --no-progress
  # npm may normalize optional/dev metadata in package-lock.json during install.
  printf '%s\n' "$(dependency_fingerprint)" > "${dependency_marker}.tmp"
  mv "${dependency_marker}.tmp" "$dependency_marker"
fi

echo "==> Applying available development SQL migrations..."
npm run db:sync:dev -- --defer-missing-schema

# Keep automated setup data-safe and non-interactive. drizzle-kit push can ask
# to truncate populated tables while resolving schema conflicts; schema changes
# must use reviewed, additive SQL migrations instead.
echo "==> Applying remaining development SQL migrations..."
npm run db:sync:dev

echo "==> Post-merge setup complete."
