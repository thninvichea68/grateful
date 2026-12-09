ALTER TABLE "record_summaries" ADD COLUMN "shipment_id" uuid;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "record_summaries" ADD CONSTRAINT "record_summaries_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- Existing summaries: the shipment of their declare no., else the client's one shipment with
-- their BL / HAWB no.
UPDATE "record_summaries" r SET "shipment_id" = d."shipment_id"
FROM "customs_declarations" d JOIN "shipments" s ON s."id" = d."shipment_id"
WHERE r."shipment_id" IS NULL AND btrim(coalesce(r."declare_no", '')) <> ''
  AND upper(d."declare_no") = upper(r."declare_no") AND s."client_id" = r."client_id";--> statement-breakpoint
UPDATE "record_summaries" r SET "shipment_id" = (
    SELECT s."id" FROM "shipments" s
    WHERE s."client_id" = r."client_id" AND s."deleted_at" IS NULL
      AND upper(btrim(s."hbl_no")) = upper(btrim(r."bl_no")))
WHERE r."shipment_id" IS NULL AND btrim(coalesce(r."bl_no", '')) <> ''
  AND (SELECT count(*) FROM "shipments" s
       WHERE s."client_id" = r."client_id" AND s."deleted_at" IS NULL
         AND upper(btrim(s."hbl_no")) = upper(btrim(r."bl_no"))) = 1;
