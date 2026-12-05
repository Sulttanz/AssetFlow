LOCK TABLE changes IN ACCESS EXCLUSIVE MODE;

SELECT setval(
  'change_number_seq',
  GREATEST(
    COALESCE((SELECT max(substring(change_number FROM '^CHG-([0-9]{1,18})$')::bigint) FROM changes), 0),
    (SELECT last_value FROM change_number_seq)
  ),
  COALESCE((SELECT max(substring(change_number FROM '^CHG-([0-9]{1,18})$')::bigint) FROM changes), 0) > 0
    OR (SELECT is_called FROM change_number_seq)
);
