-- Driver Management: the customs broker's own drivers (name, phones, truck plate and type).
CREATE TABLE IF NOT EXISTS "drivers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"phone2" text,
	"plate_no" text NOT NULL,
	"truck_type" text,
	"id_card_no" text,
	"licence_no" text,
	"note" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "drivers" ADD CONSTRAINT "drivers_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "drivers_name_idx" ON "drivers" USING btree (lower("name")) WHERE "drivers"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "drivers_plate_idx" ON "drivers" USING btree ("plate_no") WHERE "drivers"."deleted_at" IS NULL;--> statement-breakpoint
-- Everyone who sees shipments can see the drivers; Admin, Manager and the Customs Broker manage
-- them. The broker also edits shipments now (not only looks them up).
UPDATE "roles" SET "permissions" = array_append("permissions", 'drivers:read')
WHERE 'shipments:read' = ANY("permissions") AND NOT ('drivers:read' = ANY("permissions"));--> statement-breakpoint
UPDATE "roles" SET "permissions" = array_append("permissions", 'drivers:write')
WHERE "code" IN ('ADMIN', 'MANAGER', 'CUSTOMS_BROKER') AND NOT ('drivers:write' = ANY("permissions"));--> statement-breakpoint
UPDATE "roles" SET "permissions" = array_append("permissions", 'shipments:write')
WHERE "code" = 'CUSTOMS_BROKER' AND NOT ('shipments:write' = ANY("permissions"));--> statement-breakpoint
UPDATE "users" SET "permissions_add" = array_append("permissions_add", 'drivers:read')
WHERE 'shipments:read' = ANY("permissions_add") AND NOT ('drivers:read' = ANY("permissions_add"));
