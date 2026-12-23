-- A client can hold several CDC master lists (an old licence and its renewal), each with its
-- CDC no., issue and expire date. Items belong to a list; an import shipment cuts stock from one.
CREATE TABLE IF NOT EXISTS "cdc_master_lists" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "client_id" uuid NOT NULL REFERENCES "clients"("id") ON DELETE RESTRICT,
  "cdc_no" text,
  "issue_date" date,
  "expire_date" date,
  "remark" text,
  "created_by_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  CONSTRAINT "cdc_master_lists_dates" CHECK ("expire_date" IS NULL OR "issue_date" IS NULL OR "expire_date" >= "issue_date")
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cdc_master_lists_client_idx" ON "cdc_master_lists" ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cdc_master_lists_client_cdc_no_unique" ON "cdc_master_lists" ("client_id", upper("cdc_no"))
  WHERE "deleted_at" IS NULL AND "cdc_no" IS NOT NULL;--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_cdc_master_lists_updated_at ON "cdc_master_lists";--> statement-breakpoint
CREATE TRIGGER trg_cdc_master_lists_updated_at BEFORE UPDATE ON "cdc_master_lists" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- The list a client's stock is cut from on a date: the one valid then, else the newest.
CREATE OR REPLACE FUNCTION cdc_current_list(p_client uuid, p_on date) RETURNS uuid AS $$
  SELECT id FROM cdc_master_lists
  WHERE client_id = p_client AND deleted_at IS NULL
  ORDER BY (coalesce(issue_date, '-infinity'::date) <= p_on AND coalesce(expire_date, 'infinity'::date) >= p_on) DESC,
           issue_date DESC NULLS LAST, created_at DESC
  LIMIT 1
$$ LANGUAGE sql STABLE;--> statement-breakpoint

-- Every client with items today gets its first list, from its CDC no. and issue date.
INSERT INTO "cdc_master_lists" ("client_id", "cdc_no", "issue_date")
SELECT c.id, c.cdc_no, c.cdc_issue_date FROM "clients" c
WHERE EXISTS (SELECT 1 FROM "cut_stock_items" i WHERE i.client_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM "cdc_master_lists" m WHERE m.client_id = c.id);--> statement-breakpoint
ALTER TABLE "cut_stock_items" ADD COLUMN IF NOT EXISTS "master_list_id" uuid REFERENCES "cdc_master_lists"("id") ON DELETE RESTRICT;--> statement-breakpoint
UPDATE "cut_stock_items" i SET "master_list_id" = cdc_current_list(i.client_id, current_date) WHERE i.master_list_id IS NULL;--> statement-breakpoint
ALTER TABLE "cut_stock_items" ALTER COLUMN "master_list_id" SET NOT NULL;--> statement-breakpoint
DROP INDEX IF EXISTS "cut_stock_items_client_ref_unique";--> statement-breakpoint
DROP INDEX IF EXISTS "cut_stock_items_client_name_unique";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cut_stock_items_list_ref_unique" ON "cut_stock_items" ("master_list_id", "declare_ref");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cut_stock_items_list_name_unique" ON "cut_stock_items" ("master_list_id", upper("name"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "cut_stock_items_list_idx" ON "cut_stock_items" ("master_list_id");--> statement-breakpoint

-- An item added without a list joins its client's current one (made from the client's CDC
-- no. when it has none); a list of another client is refused.
CREATE OR REPLACE FUNCTION cut_stock_items_master_list() RETURNS trigger AS $$
BEGIN
  IF NEW.master_list_id IS NULL THEN
    NEW.master_list_id := cdc_current_list(NEW.client_id, current_date);
    IF NEW.master_list_id IS NULL THEN
      INSERT INTO cdc_master_lists (client_id, cdc_no, issue_date)
      SELECT id, cdc_no, cdc_issue_date FROM clients WHERE id = NEW.client_id
      RETURNING id INTO NEW.master_list_id;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM cdc_master_lists WHERE id = NEW.master_list_id AND client_id = NEW.client_id) THEN
    RAISE EXCEPTION 'CDC master list % belongs to another client', NEW.master_list_id;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_cut_stock_items_master_list ON "cut_stock_items";--> statement-breakpoint
CREATE TRIGGER trg_cut_stock_items_master_list BEFORE INSERT OR UPDATE OF master_list_id, client_id ON "cut_stock_items"
  FOR EACH ROW EXECUTE FUNCTION cut_stock_items_master_list();--> statement-breakpoint

-- The list an import shipment cuts from (saved ones: the list of the items they already cut).
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "cdc_master_list_id" uuid REFERENCES "cdc_master_lists"("id") ON DELETE RESTRICT;--> statement-breakpoint
UPDATE "shipments" s SET "cdc_master_list_id" = (
  SELECT i.master_list_id FROM cargo_invoices ci
  JOIN cargo_invoice_lines l ON l.invoice_id = ci.id
  JOIN cut_stock_items i ON i.id = l.cut_stock_item_id
  WHERE ci.shipment_id = s.id LIMIT 1)
WHERE s.direction = 'IMPORT' AND s.cdc_master_list_id IS NULL;
