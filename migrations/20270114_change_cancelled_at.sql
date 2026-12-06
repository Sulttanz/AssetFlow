ALTER TABLE changes
  ADD COLUMN IF NOT EXISTS cancelled_at timestamp;
