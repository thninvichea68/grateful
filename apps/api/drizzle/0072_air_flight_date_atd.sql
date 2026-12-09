-- An air export's flight date (kept as the ETD) is its ATD. Fill the ATD where it is empty and
-- bring those shipments' status in line with the rule (db/shipmentStatus.ts).
UPDATE "shipments" SET "atd" = "etd"
WHERE "direction" = 'EXPORT' AND "transport_mode" = 'AIR' AND "etd" IS NOT NULL AND "atd" IS NULL;--> statement-breakpoint
UPDATE "shipments" s SET "status" = CASE
    WHEN s."clearance_status" = 'EXCEPTION' THEN 'EXCEPTION'
    WHEN NOT EXISTS (
      SELECT 1 FROM unnest(COALESCE(
        (SELECT NULLIF(c."export_complete_on", '{}') FROM "clients" c WHERE c."id" = s."client_id"),
        ARRAY['ATD']::text[]
      )) AS m(k)
      WHERE NOT CASE m.k
        WHEN 'ATD' THEN s."atd" IS NOT NULL
        WHEN 'ATA' THEN s."ata" IS NOT NULL
        WHEN 'ARRIVE_FTY' THEN s."arrive_fty" IS NOT NULL
        WHEN 'DO_DATE' THEN s."do_date" IS NOT NULL
        WHEN 'DOCS_RECEIVED' THEN s."received_document_date" IS NOT NULL
        WHEN 'CLEARED' THEN EXISTS (
          SELECT 1 FROM "customs_declarations" d
           WHERE d."shipment_id" = s."id" AND btrim(coalesce(d."declare_no", '')) <> '')
        ELSE false
      END
    ) THEN 'COMPLETED'
    WHEN EXISTS (SELECT 1 FROM "customs_declarations" d WHERE d."shipment_id" = s."id") THEN 'IN_PROGRESS'
    ELSE 'PENDING'
  END::shipment_status
WHERE s."direction" = 'EXPORT' AND s."transport_mode" = 'AIR';
