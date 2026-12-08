---
name: On-prem build ownership
description: Safe ownership, npm alignment, and build behavior for Ubuntu installs and upgrades.
---

On-prem install and upgrade scripts should repair the application checkout and build outputs
for the `assetflow` service account before cleaning or rebuilding them. Run dependency and
production build commands as that account. Keep the active `.env` root-owned and mode `0600`,
and make a private copy before upgrades. Install a mismatched package-pinned npm under
AssetFlow's service-owned state directory instead of replacing the host npm. Preserve
external upload mounts already accessible to the service; only repair ownership and modes
when the service cannot read the existing files and write to the required directories.

**Why:** The user requires reruns to fix stale root-owned build outputs and avoid manual
ownership or npm switching, while preserving secrets, uploads, and host tooling.

**How to apply:** Apply the same behavior in fresh install and upgrade scripts. Test with
isolated fixtures and mocked backup/restart commands; do not run an upgrade against a live
installation during development.
