---
name: System data reset boundary
description: Identity/configuration protection and isolation rules for destructive reset verification.
---

“Clear All System Data” keeps all users by default, but administrators may explicitly remove other users (never the signed-in administrator) and independently keep/remove employees. Keeping assets means a limited tickets/handovers/assignments reset, not a full workspace wipe. Catalogs, protected dropdowns, RBAC definitions, settings and repository-managed guides always survive.

**Why:** The user replaced the unconditional account-preservation policy with selectable groups while requiring current-admin lockout protection and an inventory-preserving operational-only mode.

**How to apply:** Classify new modules deliberately against this boundary. Verify every destructive reset only in a dedicated schema inside the disposable test cluster, not even the shared full-suite schema, because other tests run concurrently. Keep resets, reference detachment, account/session removal and the fresh audit entry atomic.

Seed missing built-in service request and incident catalogs on startup, but never re-seed or overwrite catalog records during a business reset.

**Why:** The user's finalized reset rule preserves all built-in and custom catalog records and their configurations; earlier permission to re-seed during reset was superseded.

**How to apply:** Startup may insert missing defaults without overwriting customer customization. Reset only detaches references to deleted operational records and recreates default assignment groups; it must not call the catalog seeder.

Configure the private reset-test namespace before importing any module that initializes the application database pool, including indirect imports through startup seed helpers.

**Why:** An early import can bind a shared database pool to the wrong namespace and invalidate destructive-test isolation.

**How to apply:** Import database-dependent helpers lazily after selecting the private namespace, and keep the explicit current-schema assertion before destructive fixture operations.

Disposable-database teardown must wait for PostgreSQL client connections to finish closing, not only for the pool to report that it has drained.

**Why:** The installed pool can resolve shutdown before client sockets finish their graceful close. Forcing a database drop in that interval can produce an unhandled connection-termination error even when every assertion passes.

**How to apply:** Observe client-end events before opening test connections, await both pool shutdown and those events, then use a normal database drop. Do not hide unexpected database errors with blanket error listeners.
