-- Record summary reference number, as a credit note's: RS26-001, one sequence per year of the
-- summary date (number_sequences key RECORD_SUMMARY:<year>, the same counter the app uses).
ALTER TABLE record_summaries ADD COLUMN rs_no text;
--> statement-breakpoint
-- The summaries there already: numbered in date order within each year, oldest first.
UPDATE record_summaries r SET rs_no = n.no
FROM (
  SELECT id, 'RS' || to_char(summary_date, 'YY') || '-' || lpad(rn::text, greatest(3, length(rn::text)), '0') AS no
  FROM (
    SELECT id, summary_date,
           row_number() OVER (PARTITION BY extract(year FROM summary_date) ORDER BY summary_date, created_at, id) AS rn
    FROM record_summaries
  ) x
) n
WHERE n.id = r.id;
--> statement-breakpoint
INSERT INTO number_sequences (key, next_value)
SELECT 'RECORD_SUMMARY:' || extract(year FROM summary_date)::int, count(*) + 1
FROM record_summaries GROUP BY 1
ON CONFLICT (key) DO UPDATE SET next_value = GREATEST(number_sequences.next_value, EXCLUDED.next_value), updated_at = now();
--> statement-breakpoint
-- A row inserted without a number (the saved seed data) takes the year's next one.
CREATE FUNCTION record_summary_number() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  IF NEW.rs_no IS NULL THEN
    INSERT INTO number_sequences (key, next_value)
    VALUES ('RECORD_SUMMARY:' || extract(year FROM NEW.summary_date)::int, 2)
    ON CONFLICT (key) DO UPDATE SET next_value = number_sequences.next_value + 1, updated_at = now()
    RETURNING next_value - 1 INTO n;
    NEW.rs_no := 'RS' || to_char(NEW.summary_date, 'YY') || '-' || lpad(n::text, greatest(3, length(n::text)), '0');
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER record_summary_number BEFORE INSERT ON record_summaries
FOR EACH ROW EXECUTE FUNCTION record_summary_number();
--> statement-breakpoint
ALTER TABLE record_summaries ALTER COLUMN rs_no SET NOT NULL;
--> statement-breakpoint
ALTER TABLE record_summaries ADD CONSTRAINT record_summaries_rs_no_unique UNIQUE (rs_no);
