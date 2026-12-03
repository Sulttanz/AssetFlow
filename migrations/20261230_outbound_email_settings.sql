CREATE TABLE IF NOT EXISTS outbound_email_settings (
  id varchar PRIMARY KEY DEFAULT 'primary',
  enabled boolean NOT NULL DEFAULT false,
  host text NOT NULL DEFAULT '',
  port integer NOT NULL DEFAULT 587,
  security_mode text NOT NULL DEFAULT 'starttls',
  username text NOT NULL DEFAULT '',
  password_ciphertext text,
  from_name text NOT NULL DEFAULT '',
  from_email text NOT NULL DEFAULT '',
  reply_to_email text NOT NULL DEFAULT '',
  application_base_url text NOT NULL DEFAULT '',
  alert_categories jsonb NOT NULL DEFAULT '{"incidentSla":false,"serviceRequests":false,"criticalOverdue":false,"offboarding":false}'::jsonb,
  last_test_at timestamptz,
  last_test_status text NOT NULL DEFAULT 'never',
  last_test_message text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS outbound_email_deliveries (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key text NOT NULL UNIQUE,
  category text NOT NULL,
  recipient_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'sending',
  attempt_count integer NOT NULL DEFAULT 1,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS outbound_email_deliveries_status_updated_idx
  ON outbound_email_deliveries(status, updated_at);
CREATE INDEX IF NOT EXISTS outbound_email_deliveries_recipient_created_idx
  ON outbound_email_deliveries(recipient_user_id, created_at);
