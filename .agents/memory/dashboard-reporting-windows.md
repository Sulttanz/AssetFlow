---
name: Dashboard reporting windows
description: Distinguishing period-based SLA activity from current operational snapshots.
---

Both dashboards distinguish period outcomes from current snapshots. Their timeframe applies to incident resolution, Service Request completion, maintenance completion, and risk review events (and explicitly labeled created-in-period comparisons on the KPI Dashboard). Inventory, employee and project totals, open queues, access expiry and attention items remain current snapshots.

**Why:** Filtering open queues by creation date would hide older unresolved work and misrepresent current workload. Likewise, a period selector must not imply historical inventory snapshots that the system does not store. The user requested that Service Requests remain separate from Incidents and use consistent scope on both dashboards.

**How to apply:** Keep timeframe scope explicit in the UI. New period-based metrics need the appropriate event date. Hide-zero controls only remove breakdown rows, never change totals or percentage denominators. Label calendar-month and all-time metrics separately.

The Dashboard is the live operational view; the KPI Dashboard is the performance/governance view across all nine business domains. Dashboard benchmark thresholds are suggestions, not claims about configured organizational targets. A current server-online percentage is not historical uptime.

**Why:** The user explicitly requested distinct purposes for the two pages and transparent formulas/targets across all nine domains. Historical inventory or uptime cannot be reconstructed from current statuses.

**How to apply:** Preserve module-specific gating without making the entire multi-domain KPI page depend on ITSM. Show historical comparisons only when genuine dated records exist.
