# Built-in reference data and reset safety audit

## Scope and findings

Reviewed the asset schema, dropdown API/storage and integrity cleanup, application startup, migration streams, value consumers in asset forms, standard role initialization, default Incident/Service Catalog initialization, and the password-confirmed business reset.

| Area | Finding before this change | Result |
| --- | --- | --- |
| Reference storage | `dropdown_options` had category/value/label but no built-in marker, description, or asset type parent. Assets reference text values, not dropdown IDs. | Additive metadata migration adds `is_system`, `description`, and `parent_value`. Existing asset values are not rewritten. |
| Startup | Startup deduplicated options; the broad legacy defaults were available only through an administrator-triggered seed endpoint. Module-specific migrations seeded subsets. | Startup also synchronizes one shared default definition. The administrator seed endpoint uses the same definition. |
| Repeated seeding | Different seed paths could drift; old imports slugified existing asset values when exposing them as options. | Case/space-normalized identities prevent duplicates. Existing labels, descriptions, active status, and order are preserved. Missing metadata is filled; equivalent parent links resolve to the actual saved category spelling, including for newly inserted types. Different customer-selected parents remain intact. Migrating asset values retains their spelling rather than inventing new slugs. |
| Deletion/update | Delete did not check built-ins or all reference contracts. Moving, renaming, reparenting, or deactivating an option could also make referenced data unavailable. | Transactional guards reject built-in identity changes/deactivation/deletion and destructive changes to referenced custom options. Checks cover both text-valued references and access-system dropdown IDs held by employee entitlements. Label, description, and order remain editable. |
| Parent links | Asset types had no managed parent; Asset Category and Condition were absent from the main asset editor. | Managed categories, parent-linked types, category filtering, automatic parent selection, and condition selection are available. Existing unknown values remain usable when editing legacy assets. |
| Duplicate cleanup | Cleanup chose active/oldest rows without understanding built-ins. | Built-ins are preferred. A protected duplicate is never deleted; ambiguous duplicate built-ins stop cleanup for review. Removed redundant custom copies are archived; their category/value identity remains available. |
| Reset | The explicit reset policy already protected the entire dropdown table. | All built-in **and custom** dropdown rows and metadata remain untouched. No reference-data purge or reseed was added to the reset. Warning/audit metadata explicitly includes this protection. |

## Built-in asset taxonomy

The persisted keys already used by the application are retained, including `laptop`, `desktop`, `server`, `network-device`, `storage`, `monitor`, `phone`, `software`, and `cloud_service`.

| Asset type label | Parent Asset Category |
| --- | --- |
| Laptop | End-User Computing |
| Desktop | End-User Computing |
| Server | Data Center & Compute |
| Network Device | Network & Security Infrastructure |
| Storage & Backup | Data Protection & Storage |
| Voice & Conferencing | Unified Communications & VoIP |
| Display & Monitor | Peripherals & Displays |
| Printing & Imaging | Peripherals & Document Imaging |
| Power & Facility | Data Center & Office Infrastructure |
| Mobile & Camera | Mobile Devices & Imaging |
| Accessories & Tools | Peripherals & IT Field Tools |
| Office Equipment | General Office Hardware |
| Software | Software & Endpoint Security |
| Tablet / Handheld | End-User Computing |
| Security & Access Hardware | Network & Security Infrastructure |
| Cloud Service / SaaS | Software & Endpoint Security |

Each built-in type includes a scope description. Categories use their readable names as stable persisted values. Types store that parent value, matching the existing text-based asset category contract rather than introducing a second incompatible ID-based taxonomy.

### Status and condition coverage

- Status keys: `available` (Available / In Stock), `assigned` (Assigned / In Use), `maintenance` (In Maintenance / Repair), `reserved`, `retired`, `disposed`, `lost` (Lost / Missing).
- Condition keys: `new`, `excellent`, `good`, `fair`, `poor`, `damaged` (Damaged / Defective).
- Existing labels for recognized keys are retained rather than overwritten with the new descriptive labels.
- Existing separately stored `condition` and `asset_condition` values are preserved during an unrelated edit; explicitly selecting a new condition updates both fields consistently.

### Other protected built-in groups

The same startup sync protects existing module defaults and supplies the previously manual core defaults:

- Consumable categories; custody handover types and receipt conditions.
- Criticality; compliance status; lifecycle status; information classification; data sensitivity; security and physical security levels; risk score; access control methods.
- Maintenance type/frequency/priority; budget category; purchase order status; payment terms.
- Ticket, service, application, vendor, contract, document, operating-system, and Knowledge Base categories.
- Standard access privilege levels.

Application/network/cloud/server access-system lists remain customer-defined: startup does not invent systems, accounts, or entitlements. Unlike asset type/category text references, these four groups are referenced by dropdown ID through employee entitlements with `catalog_source = 'dropdown'`. Destructive changes are blocked while any such entitlement exists, including historical/revoked records, to avoid dangling audit history. Existing role/permission provisioning, default catalogs, SLA policies, directories, and configuration continue through their existing governed paths. Standard roles already have their own system-role protection.

Previously inactive defaults (including legacy null availability) remain unavailable to respect operator configuration. They are marked built-in and can be explicitly re-enabled; startup does not silently reactivate them. New API writes accept only boolean availability, never null; omitted availability on PATCH-style edits stays omitted. Storage guards also treat a runtime null transition from active as deactivation, preventing an untyped caller from hiding built-in or in-use custom values.

## Reset classification

The authoritative exhaustive table lists remain in `shared/system-data-reset.ts`; the regression test requires every schema table to belong to exactly one list.

**Preserved unchanged:** all users, role assignments, role/permission definitions and mappings, sessions, Incident/Service Catalog records, all dropdown options and their new metadata, system/module settings, Locations, Departments, warehouses, SLA policies, blackout/configuration records, financial numbering/tax configuration, release history, and update history.

**Operational content cleared:** assets/custody/allocations/history, employees/access records, projects/members/tasks, tickets/incidents/requests and activities, changes/CAB records, problems, operational risks and links, vendors/contracts, inventory/stock movements, procurement/finance transactions, CMDB/topology/firewall/backup operational records, staged imports, notifications, and old audit logs. One fresh reset audit entry is written atomically.

**Special handling retained:**

- User accounts remain intact while employee links are nulled.
- Protected catalogs are not reseeded or overwritten; references to removed projects, stock, and non-default assignment groups are detached.
- Repository-managed System Manual guides and governed history remain; custom Knowledge Base articles are operational content and are cleared.
- Assignment-group membership is operational content; standard assignment groups are restored through the existing reset helper.
- No `CASCADE` reset is introduced. An unexpected dependency fails and rolls back instead of silently wiping additional data.

There is one registered business reset endpoint, `POST /api/system/clear-data`, protected by authentication, administrator permission, current-password confirmation, and rate limiting. The storage reset delegates to the transactional reset service. Dropdown deletion, update, seed, migrate-from-assets, and duplicate cleanup are the other relevant mutation paths; none performs a reference-table purge.

## Implementation entry points

- `shared/builtin-dropdowns.ts`: stable built-in definitions.
- `migrations/onprem/20261219_protected_dropdowns.sql`: additive, repeatable upgrade.
- `server/builtin-dropdowns.ts`, `server/index.ts`: idempotent startup sync.
- `server/dropdown-governance.ts`, `server/storage.ts`, `server/routes.ts`: mutation safety and parent validation.
- `server/dropdown-integrity.ts`, `shared/dropdown-utils.ts`: protected duplicate handling.
- `client/src/pages/dropdown-management.tsx`: category-first administration.
- `client/src/components/assets/asset-form.tsx`: synchronized managed selectors.

## Verification boundaries

Regression coverage includes additive migration/reapplication to a legacy table, duplicate-free repeated seeding, preservation of customer customization, real PostgreSQL reference checks, built-in and custom parent protection, API authorization/errors, reset preservation, and asset form state/submission in LTR and RTL. Destructive reset tests use a private schema within the disposable local full-suite PostgreSQL cluster, never the application database.

### Completed verification

- `npm run check`: exit 0.
- `npm test -- --maxWorkers=2`: exit 0 after the directory update and final reference fixes. Main suite: 140 files passed, 1,078 tests passed, two explicitly expected skips. Three isolated suites also passed (six tests), for 1,084 passing tests across all stages. Comprehensive sample-data seeding is opt-in, and the CAB schema lock probe is configured as a separate check.
- `npm run build`: exit 0, including the existing production dependency security gate and fresh-install PostgreSQL schema generation.
- Signed-in browser: desktop 1440px/light and mobile 390px/Arabic RTL. Verified group search, built-in badges/disabled delete, custom category/type creation, searchable parent selection, asset type/category synchronization, and cancel/confirm deletion. No page-level overflow. Temporary test records were removed; no asset or business reset was submitted.
- Restarted application: `/api/health` returned `{"status":"ok"}`. The second startup applied no migrations and created/changed no built-in options, confirming repeat startup did not rewrite the reference data.

The initial unconstrained full-suite attempt overlapped with build/browser work and failed on CAB/report timeouts. No timeouts or assertions were relaxed; the complete suite passed with two workers after competing work ended.

Final protection checks additionally reject null availability through both create and update APIs, prevent direct runtime null transitions from hiding active built-in or in-use custom rows, and verify that untouched legacy null states are not silently reactivated. Additional database regressions cover all four ID-based access-system groups and active/revoked entitlements, plus case/space-varied existing parent categories, new type insertion, and repeated synchronization. The asset form regression verifies filtering and submission against the preserved category key. All three reported reference-integrity gaps have been addressed.

A bounded shell attempt completed the main suite but reached its five-minute limit during benchmarks; subsequent complete commands ran without that shell limit and exited 0.

Completion validation also exposed a teardown race in the existing on-prem deployment fixture: pool shutdown could finish before the underlying connections closed, and a forced database drop then emitted an unhandled termination error despite passing assertions. The fixture now waits for observed client-end events and uses a normal database drop. Its nine focused tests pass; production database/startup behavior is unchanged.

## Directory live search

The subsequent directory update adds shared, accessible live-search controls above the existing Locations and Departments tables. Filtering runs across the complete loaded dataset before pagination and returns to the first page on search or clear.

- Locations: actual name, code, address, city/state/postal/country, description, notes, and manager identity fields.
- Departments: actual name, code, description, cost center, budget, linked location labels/fields, and manager identity fields. No unsupported department notes column was invented.
- Existing nested related records are used when present; otherwise the already-fetched employee/location lists resolve names.
- Search is case-insensitive, normalizes Unicode forms, and supports multiple words and Arabic text. Labels, clear-search, no-match guidance, and result counts support English/Arabic.
- Existing row layouts, horizontal scrolling, edit/delete actions, dialogs, and route/API authorization are retained. No-match guidance stays outside the horizontally scrolling table so it remains visible on narrow screens.
- Directory component regressions cover matched/unmatched searches, related labels, pagination reset, clearing, preserved actions, Arabic translations/RTL markup, and shared-theme classes. These DOM checks do not claim to measure browser dimensions.

The directory task also closes the two remaining reference-data edge cases: ID-based entitlement protection and preserved-category parent canonicalization. Authentication, session timing, existing route URLs, deployment scripts, environment secrets, and existing business records were left intact.
