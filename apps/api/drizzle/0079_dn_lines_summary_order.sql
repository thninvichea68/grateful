-- Debit notes list their lines in their record summary's order (not A–Z any more). Each line
-- takes the place of the summary line with the same description, else of the longest summary
-- description it starts with ("INCREASE TRUCKING FEE (65%)" → "INCREASE TRUCKING FEE"); lines
-- with no match follow, in their present order. Debit notes with no record summary are left.
UPDATE "debit_note_lines" l
SET "line_no" = o.n
FROM (
  SELECT x.id, row_number() OVER (
    PARTITION BY x.debit_note_id
    ORDER BY x.rs_no IS NULL, x.rs_no, x.line_no
  ) AS n
  FROM (
    SELECT dl.id, dl.debit_note_id, dl.line_no,
      (SELECT sl.line_no
         FROM "record_summary_lines" sl
         JOIN "record_summaries" t ON t.id = sl.record_summary_id
        WHERE t.accounting_record_id = dn.accounting_record_id AND t.status <> 'VOID'
          AND btrim(coalesce(sl.description, '')) <> ''
          AND starts_with(upper(btrim(dl.description)), upper(btrim(sl.description)))
        ORDER BY upper(btrim(dl.description)) = upper(btrim(sl.description)) DESC,
                 length(btrim(sl.description)) DESC, sl.line_no
        LIMIT 1) AS rs_no
    FROM "debit_note_lines" dl
    JOIN "debit_notes" dn ON dn.id = dl.debit_note_id
    WHERE dn.accounting_record_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM "record_summaries" t
                   WHERE t.accounting_record_id = dn.accounting_record_id AND t.status <> 'VOID')
  ) x
) o
WHERE o.id = l.id AND l.line_no <> o.n;
