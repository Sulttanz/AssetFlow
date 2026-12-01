CREATE TABLE IF NOT EXISTS change_report_layouts (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name varchar(80) NOT NULL,
  field_keys jsonb NOT NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT change_report_layouts_field_keys_array_check
    CHECK (jsonb_typeof(field_keys) = 'array')
);

CREATE UNIQUE INDEX IF NOT EXISTS change_report_layouts_user_name_uidx
  ON change_report_layouts (user_id, lower(btrim(name)));

CREATE INDEX IF NOT EXISTS change_report_layouts_user_updated_idx
  ON change_report_layouts (user_id, updated_at);
