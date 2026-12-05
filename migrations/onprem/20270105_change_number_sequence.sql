CREATE SEQUENCE IF NOT EXISTS change_number_seq START WITH 1;

SELECT setval(
  'change_number_seq',
  GREATEST(
    COALESCE((SELECT max(substring(change_number FROM '^CHG-([0-9]{1,18})$')::bigint) FROM changes), 0),
    (SELECT last_value FROM change_number_seq)
  ),
  COALESCE((SELECT max(substring(change_number FROM '^CHG-([0-9]{1,18})$')::bigint) FROM changes), 0) > 0
    OR (SELECT is_called FROM change_number_seq)
);

ALTER TABLE changes ALTER COLUMN change_number SET DEFAULT
  ('CHG-' || regexp_replace('000000' || nextval('change_number_seq')::text, '^0+(?=[0-9]{6})', ''));
