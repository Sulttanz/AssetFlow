---
name: Dashboard reporting windows
description: Distinguishing period-based SLA activity from current operational snapshots.
---

Both dashboards distinguish period outcomes from current snapshots. Their timeframe applies to incident resolution and Service Request completion dates (and explicitly labeled created-in-period comparisons on the KPI Dashboard). Inventory, employee and project totals, open queues, access expiry and attention items remain current snapshots.

**Why:** Filtering open queues by creation date would hide older unresolved work and misrepresent current workload. Likewise, a period selector must not imply historical inventory snapshots that the system does not store. The user requested that Service Requests remain separate from Incidents and use consistent scope on both dashboards.

**How to apply:** Keep timeframe scope explicit in the UI. New period-based metrics need the appropriate event date. Hide-zero controls only remove breakdown rows, never change totals or percentage denominators. Label calendar-month and all-time metrics separately.
