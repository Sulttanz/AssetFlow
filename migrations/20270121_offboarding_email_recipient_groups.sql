ALTER TABLE outbound_email_settings
  ADD COLUMN IF NOT EXISTS offboarding_recipients jsonb NOT NULL
  DEFAULT '{"employee":{"enabled":false,"emails":[]},"hr":{"enabled":false,"emails":[]},"manager":{"enabled":false,"emails":[]},"itManagement":{"enabled":true,"emails":[]},"department":{"enabled":false,"emails":[]}}'::jsonb;

ALTER TABLE outbound_email_deliveries
  ADD COLUMN IF NOT EXISTS recipient_email text,
  ADD COLUMN IF NOT EXISTS recipient_group text;
