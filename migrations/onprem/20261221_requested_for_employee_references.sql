ALTER TABLE incidents
  ADD COLUMN IF NOT EXISTS requested_for_employee_id varchar
    REFERENCES employees(id) ON DELETE SET NULL;

ALTER TABLE service_requests
  ADD COLUMN IF NOT EXISTS requested_for_employee_id varchar
    REFERENCES employees(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS incidents_requested_for_employee_idx
  ON incidents (requested_for_employee_id);

CREATE INDEX IF NOT EXISTS service_requests_requested_for_employee_idx
  ON service_requests (requested_for_employee_id);
