CREATE TABLE IF NOT EXISTS shared_change_report_layouts (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(80) NOT NULL,
  field_keys jsonb NOT NULL,
  created_by_id varchar REFERENCES users(id) ON DELETE SET NULL,
  updated_by_id varchar REFERENCES users(id) ON DELETE SET NULL,
  retired_by_id varchar REFERENCES users(id) ON DELETE SET NULL,
  retired_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT shared_change_report_layouts_field_keys_array_check
    CHECK (jsonb_typeof(field_keys) = 'array')
);

CREATE UNIQUE INDEX IF NOT EXISTS shared_change_report_layouts_active_name_uidx
  ON shared_change_report_layouts (lower(btrim(name)))
  WHERE retired_at IS NULL;

CREATE INDEX IF NOT EXISTS shared_change_report_layouts_active_updated_idx
  ON shared_change_report_layouts (updated_at)
  WHERE retired_at IS NULL;
