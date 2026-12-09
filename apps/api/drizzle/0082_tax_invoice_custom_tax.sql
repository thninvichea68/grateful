-- A tax invoice can carry a tax of its own in place of VAT (e.g. ពន្ធកាត់ទុក 15%): the Khmer and
-- English names it prints and its percent. Empty on every existing invoice (VAT as before).
ALTER TABLE "tax_invoices" ADD COLUMN IF NOT EXISTS "tax_name_km" text;--> statement-breakpoint
ALTER TABLE "tax_invoices" ADD COLUMN IF NOT EXISTS "tax_name_en" text;--> statement-breakpoint
ALTER TABLE "tax_invoices" ADD COLUMN IF NOT EXISTS "tax_percent" numeric(5, 2);
