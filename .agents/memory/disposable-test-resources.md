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

Signal listeners do not run while a Node.js runner is blocked in `spawnSync`. Keep
runner subprocesses asynchronous, stop the active child on the first SIGINT/SIGTERM,
then let awaited final cleanup stop PostgreSQL and remove that runner's exact temp
root. Do not call `process.exit()` inside the signal handler. Mark PostgreSQL as
possibly started before invoking `pg_ctl start`.

**Why:** Interrupting `pg_ctl start` can kill the synchronous child before Node
dispatches its signal callback, even though PostgreSQL may already be starting;
exiting from a signal handler can also skip orderly child and database cleanup.

**How to apply:** Keep long-running child processes asynchronous and retain the
expected `128 + signal` exit code while awaiting cleanup. If a synchronous child
remains, verify its result signal too.

The full Vitest suite and the dedicated CAB PostgreSQL suite can interfere when
started together: a UI test with a short timeout may fail under the combined load,
even though both suites pass when run separately.

**Why:** A parallel completion-validation run timed out in a report-export UI test;
the standalone full suite and CAB schema-sync suite both passed afterward.

**How to apply:** Diagnose resource-sensitive failures by running these database-heavy
validation commands sequentially before changing test timeouts or application code.
