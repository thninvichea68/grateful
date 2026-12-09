-- Disbursements list the HBL / THC fee first, then the customs processing fee, then the rest
-- in the order typed (the app saves them so from now on; this renumbers the existing ones).
UPDATE "disbursement_lines" l
SET "line_no" = o.n
FROM (
  SELECT id, row_number() OVER (
    PARTITION BY disbursement_id
    ORDER BY CASE
      WHEN description ~* '(^|[^A-Z])(HBL|THC)([^A-Z]|$)' THEN 0
      WHEN description ~* 'CUSTOMS[[:space:]]+PROCESSING' THEN 1
      ELSE 2
    END, line_no
  ) AS n
  FROM "disbursement_lines"
) o
WHERE o.id = l.id AND l.line_no <> o.n;
