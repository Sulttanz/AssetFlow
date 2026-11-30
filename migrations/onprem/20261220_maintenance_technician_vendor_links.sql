ALTER TABLE maintenance_records
  ADD COLUMN IF NOT EXISTS technician_employee_id varchar
    REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS vendor_id varchar
    REFERENCES vendors(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS maintenance_records_technician_employee_idx
  ON maintenance_records (technician_employee_id);
CREATE INDEX IF NOT EXISTS maintenance_records_vendor_idx
  ON maintenance_records (vendor_id);
