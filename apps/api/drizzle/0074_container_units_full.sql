-- Container units in full, without an apostrophe, on every bill (20GP, 40HQ, 45HQ; never
-- 20'GP or 20G). A 20-foot is always a GP ("20H" was a misprint of it). Bare sizes ("40'")
-- have no type to add and are left as they are.
CREATE FUNCTION pg_temp.full_container_unit(u text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT string_agg(
    CASE WHEN m IS NULL THEN btrim(p)
         ELSE m[1] || CASE WHEN m[1] = '20' THEN 'GP'
                           WHEN upper(m[2]) IN ('G', 'GP') THEN 'GP' ELSE 'HQ' END
    END, ', ' ORDER BY n)
  FROM unnest(string_to_array(u, ',')) WITH ORDINALITY AS t(p, n),
       LATERAL (SELECT regexp_match(btrim(p), '^([0-9]{2})\s*''?\s*(GP|HQ|HC|G|H)$', 'i') AS m) x
$$;--> statement-breakpoint
UPDATE "tax_invoice_lines" SET "unit" = pg_temp.full_container_unit("unit") WHERE "unit" ~ '^[0-9]{2}' AND "unit" IS DISTINCT FROM pg_temp.full_container_unit("unit");--> statement-breakpoint
UPDATE "disbursement_lines" SET "unit" = pg_temp.full_container_unit("unit") WHERE "unit" ~ '^[0-9]{2}' AND "unit" IS DISTINCT FROM pg_temp.full_container_unit("unit");--> statement-breakpoint
UPDATE "debit_note_lines" SET "unit" = pg_temp.full_container_unit("unit") WHERE "unit" ~ '^[0-9]{2}' AND "unit" IS DISTINCT FROM pg_temp.full_container_unit("unit");--> statement-breakpoint
UPDATE "credit_note_lines" SET "unit" = pg_temp.full_container_unit("unit") WHERE "unit" ~ '^[0-9]{2}' AND "unit" IS DISTINCT FROM pg_temp.full_container_unit("unit");--> statement-breakpoint
UPDATE "record_summary_lines" SET "unit" = pg_temp.full_container_unit("unit") WHERE "unit" ~ '^[0-9]{2}' AND "unit" IS DISTINCT FROM pg_temp.full_container_unit("unit");
