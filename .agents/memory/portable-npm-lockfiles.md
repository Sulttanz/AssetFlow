---
name: Portable npm lockfiles
description: Avoid npm install failures when CI runs outside Replit.
---

When generating or updating `package-lock.json` inside Replit, check that resolved package tarball URLs do not point to Replit-internal package proxy hosts. GitHub-hosted runners cannot resolve those hosts, so `npm ci` fails before any tests execute. Keep package tarballs on a public npm registry when packages are public.

**Why:** The environment's configured npm registry can cause lockfile entries to capture an internal proxy address that is not portable to external CI.

**How to apply:** Before finishing dependency updates, inspect resolved URLs in `package-lock.json`; verify CI installs from public URLs without relying on Replit-only hostnames.
