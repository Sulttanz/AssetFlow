/**
 * Explicit reset policy: adding a database table requires choosing whether its
 * data is business content or protected configuration by default. Selective
 * resets may explicitly keep business groups or remove other user accounts;
 * the signed-in actor and authorization definitions are always protected.
 */
export const RESET_BUSINESS_TABLES = [
  "employee_access_rights", "employee_offboarding_clearances", "employees",
  "project_tasks", "project_risks", "project_risk_reviews", "project_changes", "project_documents", "project_baselines",
  "project_milestones", "project_managers", "project_team_members", "project_assets",
  "service_contracts", "projects", "assets", "software_license_allocations", "assignments", "asset_handovers",
  "assignment_groups", "assignment_group_members",
  "vendors", "vendor_certifications", "consumables", "consumable_stock_movements", "consumable_dispatch_log",
  "vendor_quotations", "vendor_quotation_items", "purchase_orders", "purchase_order_items", "purchase_order_item_receipts",
   "purchase_invoices", "purchase_invoice_match_lines", "purchase_invoice_items", "purchase_invoice_payments", "purchase_returns", "purchase_return_items", "budgets",
  "maintenance_schedules", "maintenance_records", "audit_logs", "system_notifications", "data_migration_batches",
  // Server configuration and outage evidence follow servers only in an explicit
  // full business-data reset; deployments and migrations do not use this policy.
  "cmdb_applications", "servers", "server_status_history", "server_port_services",
   "application_server_links", "network_zones", "network_devices",
  "network_device_links", "firewall_rules", "firewall_rule_reviews", "backup_schedules",
  "backup_evidence_attachments", "backup_job_runs", "backup_restore_tests", "it_component_compliance_reviews",
  "contracts", "vendor_contracts", "vendor_contract_assets", "vendor_contract_purchase_orders",
  "vendor_contract_servers", "asset_bookings", "asset_disposal_records", "asset_audit_sessions",
  "asset_audit_items", "asset_relationships", "asset_requests", "asset_attachments",
  "configuration_documents", "tickets", "ticket_comments", "ticket_attachments",
  "kb_articles", "kb_article_versions", "kb_article_attachments", "kb_article_control_mappings",
   "kb_ticket_links", "problems", "problem_incidents",
   "changes", "incidents", "incident_activities", "service_requests", "service_request_activities",
   "service_requests_approvals", "risk_register", "risk_mitigation_actions", "risk_review_history",
   "risk_application_links", "risk_server_links", "risk_network_device_links", "risk_asset_links",
   "risk_vendor_links", "risk_compliance_review_links", "risk_problem_links", "risk_change_links",
   "change_risk_links", "change_ci_links", "change_asset_links",
  "change_approvals", "change_environment_stages", "change_pirs",
] as const;

export const RESET_PROTECTED_TABLES = [
  // Clearance evidence is retained; its RESTRICT links prevent accidental
  // removal of employees whose offboarding history must remain auditable.
  "employee_offboarding_cases", "employee_offboarding_checklist_items",
  "employee_access_governance_events", "employee_access_sod_rules",
  "users", "user_roles", "roles", "permissions", "role_permissions", "sessions", "cab_stream_leases", "app_release_history", "system_update_jobs",
  "change_report_layouts", "shared_change_report_layouts",
  "catalog_items", "service_catalog_items", "incident_catalog_items", "change_catalog_items",
  "system_settings", "settings", "module_settings",
  "outbound_email_settings", "outbound_email_deliveries",
  "compliance_framework_controls",
  "dropdown_options", "locations", "departments", "warehouse_locations", "sla_policies",
    "change_blackouts", "finance_tax_settings", "finance_tax_rates", "finance_document_sequences",
] as const;

export interface SystemDataResetActor {
  userId: string;
  username: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  options?: SystemDataResetOptions;
}

export interface SystemDataResetOptions {
  keepUsers: boolean;
  keepEmployees: boolean;
  keepAssets: boolean;
}

export const DEFAULT_RESET_OPTIONS: SystemDataResetOptions = {
  keepUsers: true, keepEmployees: false, keepAssets: false,
};

export const OPERATIONAL_RESET_TABLES = [
  "ticket_comments", "ticket_attachments", "kb_ticket_links", "problem_incidents",
  "incident_activities", "service_request_activities", "service_requests_approvals",
  "consumable_dispatch_log", "asset_handovers", "assignments", "software_license_allocations",
  "tickets", "service_requests", "incidents",
] as const;

export function systemDataResetSummary(options: SystemDataResetOptions = DEFAULT_RESET_OPTIONS) {
  return {
    options,
    mode: options.keepAssets ? "operational" : "full",
    clearedTables: options.keepAssets
      ? [...OPERATIONAL_RESET_TABLES, ...(!options.keepEmployees ? ["employee_access_rights", "employee_offboarding_clearances", "employees"] : [])]
      : RESET_BUSINESS_TABLES.filter(name => !options.keepEmployees || name !== "employees"),
    preservedTables: [
      ...RESET_PROTECTED_TABLES.filter(name => options.keepUsers || !["users", "user_roles", "sessions", "cab_stream_leases"].includes(name)),
      ...(options.keepEmployees ? ["employees"] : []),
      ...(options.keepAssets ? RESET_BUSINESS_TABLES.filter(name =>
        !(OPERATIONAL_RESET_TABLES as readonly string[]).includes(name) &&
        (options.keepEmployees || !["employees", "employee_access_rights", "employee_offboarding_clearances"].includes(name))) : []),
    ],
    preservedCurrentUser: true,
    removedOtherUserAccounts: !options.keepUsers,
    removedEmployees: !options.keepEmployees,
    resetTables: options.keepAssets ? ["assets"] : [],
    partiallyClearedTables: options.keepUsers ? [] : ["users", "user_roles", "sessions", "cab_stream_leases"],
    preservedAllUserAccounts: options.keepUsers,
    preservedAllUserRoleAssignments: options.keepUsers,
    preservedCatalogRecords: true,
    preservedSystemGuideRecords: true,
    assetsResetToAvailable: options.keepAssets,
  };
}

export function systemDataResetAudit(actor: SystemDataResetActor) {
  return {
    userId: actor.userId,
    action: "CLEAR_SYSTEM_DATA",
    tableName: "system",
    recordId: "clear-data",
    recordName: "Clear All System Data",
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
    newValues: JSON.stringify({
      clearedBy: actor.username,
      ...systemDataResetSummary(actor.options),
      preservedCatalogRecords: true,
      preservedAllDropdownOptions: true,
      preservedBuiltinReferenceData: true,
      detachedCatalogReferencesToClearedRecords: true,
      preservedSystemGuideRecords: true,
      reason: "Administrator confirmed the business-data reset using their current password.",
    }),
  };
}
