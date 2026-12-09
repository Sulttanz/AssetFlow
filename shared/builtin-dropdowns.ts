import { STANDARD_SERVER_PURPOSES } from "./server-purpose";
import { normalizeLookupKey } from "./dropdown-utils";
import {
  NETWORK_DEVICE_TYPE_DROPDOWN,
  NETWORK_RULE_TYPE_DROPDOWN,
  NETWORK_ZONE_SECURITY_DROPDOWN,
} from "./network-governance";

/** Stable value keys are persisted by domain records. Never rename them to improve a label. */
export interface BuiltinDropdown {
  category: string;
  value: string;
  label: string;
  displayOrder: number;
  description?: string;
  parentValue?: string;
}

const BUILTIN_AVAILABILITY_TOGGLE_CATEGORIES = new Set([
  "os_platform", "server_purpose", "infrastructure_ci_type", "offline_reason_category",
  "server_backup_method", NETWORK_DEVICE_TYPE_DROPDOWN, NETWORK_RULE_TYPE_DROPDOWN,
  NETWORK_ZONE_SECURITY_DROPDOWN,
]);

export const canToggleBuiltinDropdownAvailability = (category: string) =>
  BUILTIN_AVAILABILITY_TOGGLE_CATEGORIES.has(normalizeLookupKey(category));

const group = (category: string, values: Array<string | [string, string]>): BuiltinDropdown[] =>
  values.map((entry, displayOrder) => ({
    category, value: typeof entry === "string" ? entry : entry[0],
    label: typeof entry === "string" ? entry : entry[1], displayOrder,
  }));
const levels: Array<[string, string]> = [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["critical", "Critical"]];

// [persisted type key, display label, parent category, scope]
export const BUILTIN_ASSET_TYPES = [
  ["laptop", "Laptop", "End-User Computing", "Portable employee computers."],
  ["desktop", "Desktop", "End-User Computing", "Desktop and all-in-one workstations."],
  ["server", "Server", "Data Center & Compute", "Physical compute hosts and server appliances."],
  ["network-device", "Network Device", "Network & Security Infrastructure", "Switches, routers, firewalls, and wireless infrastructure."],
  ["storage", "Storage & Backup", "Data Protection & Storage", "NAS, SAN, storage arrays, and backup appliances."],
  ["voice-conferencing", "Voice & Conferencing", "Unified Communications & VoIP", "Conference systems, PBXs, and voice equipment."],
  ["monitor", "Display & Monitor", "Peripherals & Displays", "Monitors and dedicated display panels."],
  ["printer", "Printing & Imaging", "Peripherals & Document Imaging", "Printers, scanners, and multifunction imaging devices."],
  ["power-facility", "Power & Facility", "Data Center & Office Infrastructure", "UPS units, power distribution, and facility equipment."],
  ["phone", "Mobile & Camera", "Mobile Devices & Imaging", "Mobile phones, cameras, and mobile imaging devices."],
  ["accessories-tools", "Accessories & Tools", "Peripherals & IT Field Tools", "Reusable peripherals, adapters, and IT tools."],
  ["office-equipment", "Office Equipment", "General Office Hardware", "Shared office hardware not covered by another type."],
  ["software", "Software", "Software & Endpoint Security", "Licensed software and endpoint security entitlements."],
  ["tablet", "Tablet / Handheld", "End-User Computing", "Tablets, rugged handhelds, and portable terminals."],
  ["security-access-hardware", "Security & Access Hardware", "Network & Security Infrastructure", "Access controllers and physical security appliances."],
  ["cloud_service", "Cloud Service / SaaS", "Software & Endpoint Security", "Cloud subscriptions and software-as-a-service entitlements."],
] as const;

export const BUILTIN_DROPDOWNS: BuiltinDropdown[] = [
  ...group("assetCategory", Array.from(new Set(BUILTIN_ASSET_TYPES.map(entry => entry[2])))),
  ...BUILTIN_ASSET_TYPES.map(([value, label, parentValue, description], displayOrder) => ({
    category: "assetType", value, label, parentValue, description, displayOrder,
  })),
  ...group("status", [
    ["available", "Available / In Stock"], ["assigned", "Assigned / In Use"],
    ["maintenance", "In Maintenance / Repair"], ["reserved", "Reserved"],
    ["retired", "Retired"], ["disposed", "Disposed"], ["lost", "Lost / Missing"],
  ]),
  ...group("assetCondition", [["new", "New"], ["excellent", "Excellent"], ["good", "Good"], ["fair", "Fair"], ["poor", "Poor"], ["damaged", "Damaged / Defective"]]),
  ...group("consumable_category", ["Toner", "Peripherals", "Cables", "Adapters", "Batteries", "Paper", "Other"]),
  ...group("criticality", levels),
  ...group("complianceStatus", [["compliant", "Compliant"], ["non-compliant", "Non-Compliant"], ["under-review", "Under Review"], ["not-assessed", "Not Assessed"]]),
  ...group("lifecycleStatus", [["planning", "Planning"], ["procurement", "Procurement"], ["deployment", "Deployment"], ["production", "Production"], ["maintenance", "Maintenance"], ["retirement", "Retirement"]]),
  ...group("informationClassification", [["public", "Public"], ["internal", "Internal"], ["confidential", "Confidential"], ["restricted", "Restricted"]]),
  ...group("dataSensitivityLevel", levels),
  ...group("riskAssessmentScore", levels),
  ...["securityLevel", "physicalSecurityLevel"].flatMap(category =>
    group(category, [["basic", "Basic"], ["standard", "Standard"], ["enhanced", "Enhanced"], ["maximum", "Maximum"]])),
  ...group("accessControlMethod", [["password", "Password"], ["mfa", "Multi-Factor Authentication"], ["biometric", "Biometric"], ["smartcard", "Smart Card"], ["none", "None"]]),
  ...group("maintenanceType", [["preventive", "Preventive"], ["repair", "Repair"], ["upgrade", "Upgrade"], ["inspection", "Inspection"]]),
  ...group("maintenanceFrequency", [["monthly", "Monthly"], ["quarterly", "Quarterly"], ["semi-annual", "Semi-Annual"], ["annually", "Annually"], ["one-time", "One-Time"]]),
  ...group("maintenancePriority", levels.slice(0, 3)),
  ...group("budgetCategory", [["hardware", "Hardware"], ["software", "Software"], ["maintenance", "Maintenance"], ["other", "Other"]]),
  ...group("purchaseOrderStatus", [["pending", "Pending"], ["approved", "Approved"], ["ordered", "Ordered"], ["received", "Received"], ["cancelled", "Cancelled"]]),
  ...group("paymentTerms", [["net-30", "Net 30"], ["net-60", "Net 60"], ["net-90", "Net 90"], ["cod", "COD"], ["prepaid", "Prepaid"]]),
  ...group("ticketCategory", [["hardware", "Hardware"], ["software", "Software"], ["network", "Network"], ["access", "Access / Account"], ["email", "Email"], ["printer", "Printer"], ["security", "Security"], ["other", "Other"]]),
  ...group("access_privilege_level", [["administrator", "Administrator"], ["power_user", "Power User"], ["data_entry", "Data Entry"], ["viewer", "Viewer"]]),
  ...group("handover_type", ["Issue / Assignment", "Return / Offboarding", "Replacement / Swap"]),
  ...group("asset_condition", ["New", "Excellent", "Fair", "Needs Repair"]),
  ...group("application_category", [["business", "Business"], ["finance", "Finance"], ["collaboration", "Collaboration"], ["security", "Security"], ["infrastructure", "Infrastructure"], ["customer_service", "Customer Service"]]),
  ...group("os_platform", [["windows_server", "Windows Server"], ["ubuntu_server", "Ubuntu Server"], ["red_hat_enterprise_linux", "Red Hat Enterprise Linux"], ["debian", "Debian"], ["vmware_esxi", "VMware ESXi"], ["azure_linux", "Azure Linux"]]),
  ...group("server_purpose", [["unspecified", "Unspecified"], ...STANDARD_SERVER_PURPOSES.map(option => [option.value, option.label] as [string, string])]),
  ...group("infrastructure_ci_type", [
    ["physical_host", "Physical Host"], ["virtual_machine", "Virtual Machine"], ["cloud_instance", "Cloud Instance"],
    ["firewall", "Firewall"], ["core_switch", "Core Switch"], ["access_switch", "Access Switch"],
    ["access_point", "Access Point"], ["nvr", "NVR"], ["pbx", "PBX"], ["ups", "UPS"],
    ["workstation", "Workstation"], ["other", "Other"],
  ]),
  ...group("offline_reason_category", [
    ["planned_maintenance", "Planned Maintenance"], ["hardware_failure", "Hardware Failure"],
    ["power_ups_outage", "Power / UPS Outage"], ["network_storage_issue", "Network / Storage Issue"],
    ["decommissioned", "Decommissioned"], ["other", "Other"],
  ]),
  ...group("server_backup_method", [
    ["agent_image", "Agent / Image"], ["hypervisor_snapshot", "Hypervisor Snapshot"],
    ["database_dump", "Database Dump"], ["file_sync", "File / Sync"], ["none", "None"],
  ]),
  ...group("configuration_document_type", [["architecture", "Architecture"], ["runbook", "Runbook"], ["network_diagram", "Network Diagram"], ["configuration", "Configuration"], ["backup", "Backup"], ["license", "License"], ["security_assessment", "Security Assessment"], ["other", "Other"]]),
  ...group(NETWORK_DEVICE_TYPE_DROPDOWN, [
    ["firewall", "Firewall"], ["router", "Router"], ["switch", "Switch"],
    ["access_point", "Wireless access point"], ["load_balancer", "Load balancer"], ["other", "Other"],
  ]),
  ...group(NETWORK_RULE_TYPE_DROPDOWN, [
    ["acl", "Access control list"], ["security_policy", "Security policy"],
    ["wireless_access_policy", "Wireless access policy"], ["nat", "Network address translation"],
  ]),
  ...group(NETWORK_ZONE_SECURITY_DROPDOWN, [
    ["public", "Public"], ["internal", "Internal"], ["restricted", "Restricted"], ["dmz", "DMZ"],
  ]),
  ...group("vendor_category", ["Hardware Supplier", "Software Vendor", "Telecom/ISP", "Cloud Provider", "Managed Services"]),
  ...group("contract_type", ["SLA Support", "Software License", "Hardware Warranty", "ISP Link"]),
  ...group("service_category", ["Hardware", "Software", "Access", "Infrastructure"]),
  ...group("kb_category", ["Policy", "Technical SOP", "User Guide", "KEDB Article", "DR Plan", "Getting Started & Platform Overview", "Employee Support", "My Assets & ITAM / CMDB", "Project Management & Governance", "ITIL Service Operation & Change Management", "GRC & Compliance"]),
];
