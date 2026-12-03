# Running the regression suite on small hosts

`npm test` starts a disposable local PostgreSQL cluster and a fresh test schema.
It does not pass application database secrets to Vitest. Run it as a non-root
user with Node.js, installed npm dependencies, and PostgreSQL tools (`initdb`,
`pg_ctl`, `psql`, and `postgres`) on `PATH`.

## Worker limit

The default is **at most two Vitest workers**, reduced to one if Node.js reports
only one available CPU (`os.availableParallelism()`). The same default applies
to direct `npx vitest run` commands. This deliberately favors reliable execution
on small CI runners and on-prem build hosts over maximum parallel throughput.
It is not a memory detector or a reservation of CPU: avoid running builds,
browser tests, or other database-heavy suites alongside the full suite.

Use a positive integer environment setting for a host-specific limit:

```sh
TEST_MAX_WORKERS=1 npm test
TEST_MAX_WORKERS=4 npm test
```

Command-line options take precedence over that setting and the default:

```sh
npm test -- --maxWorkers=1
npm test -- --maxWorkers 3
TEST_MAX_WORKERS=1 npm test -- --maxWorkers=2
```

Invalid environment values (including zero, fractions, percentages, and empty
strings) fail before PostgreSQL is created. CLI values follow Vitest's own
validation, including its percentage syntax. The runner prints the effective
worker setting for every invocation. Explicit limits can exceed available CPUs;
only raise them after measuring the host's spare CPU and memory.

Use `TEST_MAX_WORKERS`, not Vitest's built-in `VITEST_MAX_WORKERS`: Vitest's
built-in variable overrides CLI settings. The isolated runner only forwards
`TEST_MAX_WORKERS`, preserving the CLI precedence documented above.

Arguments can also select tests, for example:

```sh
npm test -- server/cab-assignment-plan.test.ts --maxWorkers 1
```

Selecting files intentionally runs only those tests. With no filename filters,
worker overrides still run the complete suite and all its separate phases.

## Isolation and failure policy

The main suite is followed sequentially by the ITSM license-toggle test, CAB
overview planner test, and the CAB assignment read/write benchmarks. Each phase
receives the same worker policy. These phases must not be combined: license
changes and planner/index measurements can interfere with concurrent tests.

Unexpected skips fail the run; only the existing documented skip allowlist is
permitted. Worker limits do not raise timeouts, add retries, or relax assertions.
The disposable PostgreSQL cluster and uploads are cleaned up when the runner
exits. Run `npm run test:cab-schema-sync` separately, not alongside `npm test`.

On Linux, a reproducible CPU-constrained check is:

```sh
# Choose CPU IDs allowed by `taskset -pc $$` on the current host.
taskset -c 0,1 npm test
```

`npm run test:vitest-workers` checks the policy, configuration wiring, validation,
and both equals-style and space-separated CLI worker arguments without a database.

### Verification record

On 2026-12-03, `taskset -c 0,1 npm test` passed with the default two-worker limit:
172 main-suite files, 1,466 passing tests and two allowlisted skips. The four
separate phases also passed (12 additional passing test executions). Existing
timeouts and assertions were unchanged. CPU affinity constrained the runner and
its child processes to two CPUs; no build or browser suite ran alongside it.
