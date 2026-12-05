---
name: Vitest worker override precedence
description: Why the host worker setting must not reuse Vitest's built-in environment variable
---

Use a project-specific environment setting for a configurable default when CLI
worker overrides must win. Do not forward Vitest's built-in
`VITEST_MAX_WORKERS` as that default. Keep the full report UI test out of the
parallel full-suite run; it passes alone but can time out when competing test
workers starve its event loop.

**Why:** Vitest 4 resolves its built-in worker environment variable after merging
CLI options, so it overrides even an explicit `--maxWorkers`. A normal config
default preserves CLI precedence; an environment variable with the built-in name
does not. The full report suite uses a gated multi-page export and has timed out
only under full parallel load, while the PDF exporter itself is mocked.

**How to apply:** When updating Vitest or its runner, verify resolved configuration
with a different CLI worker count from the host setting, not just argument parsing
or a run where both counts happen to match. Run the change report test file in its
own one-worker invocation before the remaining parallel full suite.
