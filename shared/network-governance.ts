export const NETWORK_ENFORCING_DEVICE_TYPES = [
  "firewall",
  "router",
  "switch",
  "access_point",
] as const;

export type NetworkEnforcingDeviceType = typeof NETWORK_ENFORCING_DEVICE_TYPES[number];

export const NETWORK_DEVICE_TYPE_DROPDOWN = "network_device_type";
export const NETWORK_RULE_TYPE_DROPDOWN = "network_rule_type";
export const NETWORK_ZONE_SECURITY_DROPDOWN = "network_zone_security_level";
