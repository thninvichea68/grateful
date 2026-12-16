-- VGM (Verified Gross Mass) of export CY/CY containers: the cargo's gross weight, the method
-- and the date sit on the container's Seal Plan (next to its tare weight); the signatory is
-- remembered on the client for its next VGM.
ALTER TABLE "container_seal_plans" ADD COLUMN IF NOT EXISTS "cargo_gross_kg" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "container_seal_plans" ADD COLUMN IF NOT EXISTS "vgm_method" text;--> statement-breakpoint
ALTER TABLE "container_seal_plans" ADD COLUMN IF NOT EXISTS "vgm_date" date;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "container_seal_plans" ADD CONSTRAINT "container_seal_plans_vgm_method_check" CHECK ("vgm_method" IN ('1', '2'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "vgm_signatory_name" text;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "vgm_signatory_position" text;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "vgm_signatory_phone" text;
