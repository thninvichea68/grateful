-- How large the stamp prints on a VGM (% of "fits the signature box"), and the client's last.
ALTER TABLE "container_seal_plans" ADD COLUMN IF NOT EXISTS "vgm_stamp_scale" smallint;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "vgm_stamp_scale" smallint;
