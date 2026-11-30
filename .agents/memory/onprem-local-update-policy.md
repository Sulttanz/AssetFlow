---
name: On-prem local update preservation
description: Installer policy for preserving local work, uploads and secrets during Git updates.
---

On-prem installer reruns must automatically preserve staged, modified and untracked
work (including uploads) before updating main. Restore it afterward when possible;
on restoration conflicts retain a recoverable stash, warn explicitly, and build
clean upstream code rather than unresolved merge results. Never stash root `.env`
files or silently discard local commits.

**Why:** The user requires routine updates not to fail simply because runtime uploads
or local edits exist, without losing that work or putting deployment secrets in Git.

**How to apply:** Keep preservation/recovery notices in both update warnings and the
success summary. Test real Git conflicts and untracked-path collisions in disposable
repositories, never by altering the application's working checkout.
