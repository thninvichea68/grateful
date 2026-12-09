-- Export debit notes start with the trucking fee, the increase trucking fee and the LOLO empty
-- container (in that order); the other lines keep their order (the record summary's). The app
-- saves them so from now on; this renumbers the existing ones.
UPDATE "debit_note_lines" l
SET "line_no" = o.n
FROM (
  SELECT dl.id, row_number() OVER (
    PARTITION BY dl.debit_note_id
    ORDER BY CASE
      WHEN upper(btrim(dl.description)) ~ '^TRUCKING FEE([^A-Z]|$)' THEN 0
      WHEN upper(btrim(dl.description)) ~ '^INCREASE TRUCKING FEE([^A-Z]|$)' THEN 1
      WHEN upper(btrim(dl.description)) ~ '^LOLO EMPTY CONTAINER([^A-Z]|$)' THEN 2
      ELSE 3
    END, dl.line_no
  ) AS n
  FROM "debit_note_lines" dl
  JOIN "debit_notes" dn ON dn.id = dl.debit_note_id
  JOIN "accounting_records" a ON a.id = dn.accounting_record_id
  JOIN "customs_declarations" d ON d.id = a.declaration_id
  JOIN "shipments" s ON s.id = d.shipment_id
  WHERE s.direction = 'EXPORT'
) o
WHERE o.id = l.id AND l.line_no <> o.n;
