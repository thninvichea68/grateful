-- Driver Management: files kept with a driver (ID card, licence, truck registration, photo…).
CREATE TABLE IF NOT EXISTS "driver_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"driver_id" uuid NOT NULL,
	"kind" text DEFAULT 'OTHER' NOT NULL,
	"title" text,
	"original_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"expires_on" date,
	"uploaded_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "driver_files_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "driver_files_kind_check" CHECK ("kind" IN ('ID_CARD', 'LICENCE', 'TRUCK_REGISTRATION', 'PHOTO', 'OTHER'))
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "driver_files" ADD CONSTRAINT "driver_files_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "driver_files" ADD CONSTRAINT "driver_files_uploaded_by_id_users_id_fk" FOREIGN KEY ("uploaded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "driver_files_driver_idx" ON "driver_files" USING btree ("driver_id");
