-- Debit notes: lines A–Z, except that EQMC follows the last Apply CO line (the app saves them
-- so from now on; this renumbers the existing ones).
UPDATE "debit_note_lines" l
SET "line_no" = o.n
FROM (
  SELECT x.id, row_number() OVER (
    PARTITION BY x.debit_note_id
    ORDER BY CASE
      WHEN x.description ~* '(^|[^A-Z])EQMC([^A-Z]|$)' AND co.k IS NOT NULL THEN co.k || chr(1) || x.k
      ELSE x.k
    END COLLATE "C", x.line_no
  ) AS n
  FROM (
    SELECT id, debit_note_id, description, line_no, lower(btrim(coalesce(description, ''))) AS k
    FROM "debit_note_lines"
  ) x
  LEFT JOIN (
    SELECT debit_note_id, max(lower(btrim(description))) COLLATE "C" AS k
    FROM "debit_note_lines"
    WHERE description ~* '(^|[^A-Z])APPLY[[:space:]]+CO([^A-Z]|$)'
    GROUP BY debit_note_id
  ) co ON co.debit_note_id = x.debit_note_id
) o
WHERE o.id = l.id AND l.line_no <> o.n;
