-- Debit notes list their lines A–Z by description (the app saves them so from now on; this
-- renumbers the existing ones). Same descriptions keep the order typed.
UPDATE "debit_note_lines" l
SET "line_no" = o.n
FROM (
  SELECT id, row_number() OVER (
    PARTITION BY debit_note_id
    ORDER BY lower(btrim(coalesce(description, ''))) COLLATE "C", line_no
  ) AS n
  FROM "debit_note_lines"
) o
WHERE o.id = l.id AND l.line_no <> o.n;
