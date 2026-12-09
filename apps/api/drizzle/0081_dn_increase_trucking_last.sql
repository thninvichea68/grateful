-- The increase trucking fee is the last line of every debit note (import and export, every
-- client); the other lines keep their order. The app saves them so from now on; this renumbers
-- the existing ones.
UPDATE "debit_note_lines" l
SET "line_no" = o.n
FROM (
  SELECT dl.id, row_number() OVER (
    PARTITION BY dl.debit_note_id
    ORDER BY upper(btrim(dl.description)) ~ '^INCREASE TRUCKING FEE([^A-Z]|$)', dl.line_no
  ) AS n
  FROM "debit_note_lines" dl
) o
WHERE o.id = l.id AND l.line_no <> o.n;
