ALTER TABLE servers
  ADD COLUMN IF NOT EXISTS ci_type text,
  ADD COLUMN IF NOT EXISTS parent_server_id varchar REFERENCES servers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS hypervisor_platform text,
  ADD COLUMN IF NOT EXISTS linked_asset_id varchar REFERENCES assets(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS offline_reason_category text,
  ADD COLUMN IF NOT EXISTS offline_reason_notes text,
  ADD COLUMN IF NOT EXISTS backup_required boolean,
  ADD COLUMN IF NOT EXISTS backup_required_reason text,
  ADD COLUMN IF NOT EXISTS backup_method text,
  ADD COLUMN IF NOT EXISTS backup_schedule_rpo text,
  ADD COLUMN IF NOT EXISTS storage_location_target text,
  ADD COLUMN IF NOT EXISTS backup_retention text,
  ADD COLUMN IF NOT EXISTS last_backup_note text,
  ADD COLUMN IF NOT EXISTS criticality_rating text,
  ADD COLUMN IF NOT EXISTS criticality_rationale text,
  ADD COLUMN IF NOT EXISTS rto text,
  ADD COLUMN IF NOT EXISTS rpo text;

CREATE TABLE IF NOT EXISTS server_status_history (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id varchar NOT NULL REFERENCES servers(id) ON DELETE RESTRICT,
  previous_status text,
  new_status text NOT NULL,
  reason_category text,
  reason_notes text NOT NULL,
  actor_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  actor_snapshot text NOT NULL,
  occurred_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS server_status_history_server_date_idx
  ON server_status_history (server_id, occurred_at);

CREATE TABLE IF NOT EXISTS server_port_services (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  server_id varchar NOT NULL REFERENCES servers(id) ON DELETE RESTRICT,
  port integer NOT NULL CHECK (port BETWEEN 1 AND 65535),
  protocol text NOT NULL CHECK (protocol IN ('tcp', 'udp')),
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  service_application text NOT NULL,
  allowed_source_zone text,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  deactivated_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS server_port_services_server_idx
  ON server_port_services (server_id, is_active);
CREATE INDEX IF NOT EXISTS servers_parent_server_idx
  ON servers (parent_server_id);
CREATE INDEX IF NOT EXISTS servers_linked_asset_idx
  ON servers (linked_asset_id);
CREATE INDEX IF NOT EXISTS servers_ci_type_idx
  ON servers (ci_type);
