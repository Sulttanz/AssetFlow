-- Add metadata only; startup backfills recognized defaults without changing
-- existing labels, activity, order, or operational asset values.
ALTER TABLE dropdown_options ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE dropdown_options ADD COLUMN IF NOT EXISTS parent_value text;
ALTER TABLE dropdown_options ADD COLUMN IF NOT EXISTS is_system boolean NOT NULL DEFAULT false;
