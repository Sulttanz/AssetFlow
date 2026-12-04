-- Keep framework scope independent of evidence mappings. Existing mappings
-- seed the catalog once; later mapping changes do not rewrite catalog entries.
CREATE TABLE IF NOT EXISTS compliance_framework_controls (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  framework text NOT NULL,
  control_id text NOT NULL,
  control_title text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS compliance_framework_controls_unique_ci
  ON compliance_framework_controls (lower(btrim(framework)), lower(btrim(control_id)));
CREATE INDEX IF NOT EXISTS compliance_framework_controls_framework_idx
  ON compliance_framework_controls (framework, control_id);

DO $migration$
BEGIN
  IF to_regclass('kb_article_control_mappings') IS NOT NULL THEN
    EXECUTE $backfill$
      INSERT INTO compliance_framework_controls (framework, control_id, control_title)
      SELECT DISTINCT ON (lower(btrim(framework)), lower(btrim(control_id)))
        btrim(framework), btrim(control_id), btrim(control_title)
      FROM kb_article_control_mappings
      WHERE btrim(framework) <> '' AND btrim(control_id) <> '' AND btrim(control_title) <> ''
      ORDER BY lower(btrim(framework)), lower(btrim(control_id)), created_at DESC, id DESC
      ON CONFLICT (lower(btrim(framework)), lower(btrim(control_id))) DO NOTHING
    $backfill$;
  END IF;
END
$migration$;
