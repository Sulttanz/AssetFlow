-- Extend network inventory without rewriting existing rows. Device types become
-- governed by active System Dropdown values instead of a fixed SQL enum check.
ALTER TABLE network_devices
  ADD COLUMN IF NOT EXISTS location_id varchar REFERENCES locations(id) ON DELETE SET NULL;

ALTER TABLE network_devices
  ADD COLUMN IF NOT EXISTS department_id varchar REFERENCES departments(id) ON DELETE SET NULL;

ALTER TABLE network_devices
  ADD COLUMN IF NOT EXISTS floor text;

ALTER TABLE network_devices
  ADD COLUMN IF NOT EXISTS rack text;

ALTER TABLE network_devices
  ADD COLUMN IF NOT EXISTS closet text;

ALTER TABLE firewall_rules
  ADD COLUMN IF NOT EXISTS rule_type text NOT NULL DEFAULT 'acl';

ALTER TABLE network_devices
  DROP CONSTRAINT IF EXISTS network_devices_device_type_check;

ALTER TABLE network_devices
  DROP CONSTRAINT IF EXISTS network_devices_type_check;
