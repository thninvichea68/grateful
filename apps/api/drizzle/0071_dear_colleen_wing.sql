ALTER TABLE "customs_declarations" DROP CONSTRAINT "customs_declarations_declare_no_unique";--> statement-breakpoint
ALTER TABLE "customs_declarations" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
UPDATE "customs_declarations" d SET "deleted_at" = s."deleted_at" FROM "shipments" s WHERE s."id" = d."shipment_id" AND s."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customs_declarations_declare_no_unique" ON "customs_declarations" USING btree ("declare_no") WHERE "customs_declarations"."deleted_at" IS NULL;