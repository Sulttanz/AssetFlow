---
name: Disposable test resource limits
description: RAM-backed temporary PostgreSQL clusters can starve verification after interrupted runs
---

Run long full-suite commands in the background rather than repeatedly imposing a
short foreground-shell deadline. Check for abandoned disposable databases after an
interrupted run before assuming application code or test assertions are responsible
for severe slowness.

**Why:** This workspace's `/tmp` is RAM-backed. Stopped PostgreSQL benchmark clusters
left by interrupted runs consumed about three gigabytes and caused memory pressure,
slow module loading, test timeouts, and unresponsive application health checks.

**How to apply:** Confirm an exact test cluster is stopped with its PostgreSQL control
tool before removing its generated temporary directory. Preserve running clusters and
all application databases. Do not indiscriminately delete temporary directories or
terminate unrelated processes. Use the background task's completion result instead
of starting duplicate test runs.
