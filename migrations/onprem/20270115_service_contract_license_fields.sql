-- Add optional software-license coverage details without changing existing records.
ALTER TABLE service_contracts
  ADD COLUMN IF NOT EXISTS contract_type text,
  ADD COLUMN IF NOT EXISTS vendor_name text,
  ADD COLUMN IF NOT EXISTS seat_quantity integer,
  ADD COLUMN IF NOT EXISTS annual_value numeric(15, 2),
  ADD COLUMN IF NOT EXISTS application_id varchar REFERENCES cmdb_applications(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS service_contracts_application_idx
  ON service_contracts (application_id);
