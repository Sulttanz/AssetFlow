---
name: On-prem local update preservation
description: Installer policy for preserving local work, uploads and secrets during Git updates.
---

On-prem installer reruns must automatically preserve staged, modified and untracked
work (including uploads) before updating main. Restore it afterward when possible;
on restoration conflicts retain a recoverable stash, warn explicitly, and build
clean upstream code rather than unresolved merge results. Never stash root `.env`
files or silently discard local commits.

Before any upgrade changes, create a private timestamped PostgreSQL and configuration
backup. Preserve existing `.env` bytes, TLS material, database contents and upload files
by default; require dedicated opt-in flags for intentional configuration replacement.
Database upgrades stay additive and idempotent, with no reset, truncate, or schema push.

**Why:** The user requires routine updates not to fail simply because runtime uploads
or local edits exist, without losing that work or putting deployment secrets in Git.
The user also requires production data, credentials, TLS and uploads to survive upgrades.

**How to apply:** Keep preservation/recovery notices in both update warnings and the
success summary. Test real Git conflicts and untracked-path collisions in disposable
repositories, never by altering the application's working checkout. Test database
backup failure before an upgrade and verify migration-only startup against disposable
databases; never test an installer against a live installation.
