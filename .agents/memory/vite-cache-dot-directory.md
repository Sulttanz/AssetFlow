---
name: Vite cache outside dot-directories
description: Why Vite's optimizer cacheDir must not live under a hidden folder such as .local.
---
Keep Vite's `cacheDir` in a non-hidden, git/replit-ignored folder outside `node_modules` (currently under `generated-artifacts/`).

**Why:** Replit's dev preview proxy returns its own 404 page for module URLs whose path passes through a dot-directory (e.g. `/@fs/.../.local/cache/...`). Loopback requests to the same URL return 200, so screenshots of 127.0.0.1 look fine while the user's preview stays blank because `react-dom/client` and the JSX runtime fail to load. `node_modules` is also unsuitable because post-merge `npm ci` replaces it while the dev server runs.

**How to apply:** If the preview is blank but loopback renders, compare module URLs through `https://$REPLIT_DEV_DOMAIN:5000` with loopback; a 404 only through the proxy points at a hidden path segment.
