# Enterprise Access Governance

Access work is managed at `/access-governance`, not inside the employee editor.
Only active CMDB applications and eligible infrastructure servers can be selected
for new grants. Existing grants and historical asset/dropdown references remain
stored and visible; they are not converted or removed.

## Existing PostgreSQL installations

Deploy the application code and restart it normally. The existing startup migration
runner applies `migrations/onprem/20270101_access_governance_workflow.sql` once,
using the existing migration ledger.

This migration adds lifecycle columns to `employee_access_rights` and creates
`employee_access_governance_events` and `employee_access_sod_rules`, their indexes,
and an append-only event guard. Existing grants retain their stored status and
values; dated legacy grants are interpreted as time-bound when displayed.

No database reset, table replacement, bulk import, or `db:push` is required.
Follow the installation's normal backup procedure before upgrading. Local
filesystem uploads and offline/on-prem storage configuration are unchanged.

## Workflow and permissions

- `access_governance_view`: read the matrix, rules, checklist and history.
- `access_request_create`: request access for up to 25 active employees.
- `access_request_approve`: approve/reject requests and renew existing grants.
- `access_request_provision`: record technical provisioning evidence.
- `access_request_revoke`: revoke grants or pending requests.
- `access_review_certify`: certify periodic reviews.
- `access_sod_rule_manage`: configure and enable/disable conflicting tier pairs.

Standard IT managers receive governance permissions, IT agents receive
view/provision/revoke permissions, and auditors receive view and review-certification
permissions. Read-only users cannot certify or make other changes. Custom roles
can be configured through the existing permission editor.

Requests start as Pending Approval. A requester cannot approve their own request,
and neither its requester nor its approver can record fulfillment. Use separate
authorized accounts for these steps. Approval alone never activates access.
Provisioning requires evidence and an active employee; future-start grants wait
until their start date. The background reconciliation runs every five minutes.
The recorded status describes governance evidence; administrators must actually
configure or remove access in the external system.

SoD rules are organization-configured tier conflicts. Conflicts are checked in
the wizard and rechecked during submission; flagged requests require an override
reason that is retained with the request event.

Reviews recur after 90 days. Authorized reviewers or the CMDB application's
business/technical owner can certify a grant, but employees cannot certify their
own grants. Infrastructure grants use authorized reviewers.

The revocation checklist includes inactive employees and recent return/offboarding
receipts with open access. Revocation preserves the grant and its event history.

## Audit and exports

Lifecycle events contain the actor identity snapshot, timestamp, reason and
context. The database rejects event updates/deletes, and reset policies preserve
the event and SoD tables. Retained evidence intentionally prevents deleting its
referenced grant or employee; such operations fail atomically.

The matrix exports all filtered matching pages as CSV. Each grant's History
dialog provides its own event CSV and print control. Dates use DD-MM-YYYY in
human-readable output; date-input and storage contracts remain ISO.
