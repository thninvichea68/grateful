DROP INDEX IF EXISTS "cargo_invoices_client_invoice_no_unique";--> statement-breakpoint
ALTER TABLE "cargo_invoices" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
UPDATE "cargo_invoices" ci SET "deleted_at" = s."deleted_at" FROM "shipments" s WHERE s."id" = ci."shipment_id" AND s."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cargo_invoices_client_invoice_no_unique" ON "cargo_invoices" USING btree ("client_id",upper("invoice_no")) WHERE "cargo_invoices"."deleted_at" IS NULL;
