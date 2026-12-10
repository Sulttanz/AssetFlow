CREATE TABLE IF NOT EXISTS change_catalog_items (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(100) NOT NULL UNIQUE,
  title text NOT NULL,
  category text NOT NULL,
  change_type text NOT NULL DEFAULT 'normal',
  risk text NOT NULL DEFAULT 'medium',
  impact_summary text NOT NULL,
  description text NOT NULL,
  default_implementation_plan text,
  default_rollback_plan text,
  default_test_plan text,
  is_built_in boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT change_catalog_items_type_check CHECK (change_type IN ('standard', 'normal', 'emergency')),
  CONSTRAINT change_catalog_items_risk_check CHECK (risk IN ('low', 'medium', 'high', 'critical'))
);

ALTER TABLE changes
  ADD COLUMN IF NOT EXISTS change_catalog_item_id varchar REFERENCES change_catalog_items(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS change_catalog_items_active_order_idx
  ON change_catalog_items (is_active, display_order);
