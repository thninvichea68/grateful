-- Driver Management step 2: delivery trips per container (or per shipment without containers).
CREATE TABLE IF NOT EXISTS "deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"container_no" text,
	"factory_truck" boolean DEFAULT false NOT NULL,
	"driver_id" uuid,
	"driver_name" text,
	"driver_phone" text,
	"plate_no" text,
	"from_place" text,
	"to_place" text,
	"pickup_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"status" text DEFAULT 'ASSIGNED' NOT NULL,
	"charge" numeric(14, 2),
	"note" text,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deliveries_status_check" CHECK ("status" IN ('ASSIGNED', 'PICKED_UP', 'DELIVERED', 'CANCELLED'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deliveries_shipment_idx" ON "deliveries" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deliveries_driver_idx" ON "deliveries" USING btree ("driver_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "deliveries_container_live_unique" ON "deliveries" USING btree ("shipment_id", "container_no") WHERE "deliveries"."container_no" IS NOT NULL AND "deliveries"."status" <> 'CANCELLED';
