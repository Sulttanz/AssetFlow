ALTER TABLE change_catalog_items
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'medium';

ALTER TABLE change_catalog_items
  ADD COLUMN IF NOT EXISTS allow_classification_override boolean NOT NULL DEFAULT false;

UPDATE change_catalog_items
SET allow_classification_override = true
WHERE code = 'other' AND is_built_in = true;
