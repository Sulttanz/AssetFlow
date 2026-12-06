ALTER TABLE changes
  ADD COLUMN IF NOT EXISTS cancellation_reason text;
