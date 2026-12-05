ALTER TABLE users
  ADD COLUMN IF NOT EXISTS maintenance_schedule_page_size integer,
  ADD COLUMN IF NOT EXISTS maintenance_record_page_size integer,
  ADD COLUMN IF NOT EXISTS vendor_page_size integer,
  ADD COLUMN IF NOT EXISTS application_page_size integer,
  ADD COLUMN IF NOT EXISTS consumable_page_size integer,
  ADD COLUMN IF NOT EXISTS access_governance_page_size integer,
  ADD COLUMN IF NOT EXISTS server_page_size integer;
