UPDATE "tax_invoices" b SET "pkgs_unit" = nullif(trim(s."quantity_unit"), '')
FROM "accounting_records" a
JOIN "customs_declarations" d ON d."id" = a."declaration_id"
JOIN "shipments" s ON s."id" = d."shipment_id"
WHERE b."accounting_record_id" = a."id" AND b."status" = 'DRAFT'
  AND nullif(trim(s."quantity_unit"), '') IS NOT NULL
  AND b."pkgs_unit" IS DISTINCT FROM nullif(trim(s."quantity_unit"), '');--> statement-breakpoint
UPDATE "disbursements" b SET "pkgs_unit" = nullif(trim(s."quantity_unit"), '')
FROM "accounting_records" a
JOIN "customs_declarations" d ON d."id" = a."declaration_id"
JOIN "shipments" s ON s."id" = d."shipment_id"
WHERE b."accounting_record_id" = a."id" AND b."status" = 'DRAFT'
  AND nullif(trim(s."quantity_unit"), '') IS NOT NULL
  AND b."pkgs_unit" IS DISTINCT FROM nullif(trim(s."quantity_unit"), '');--> statement-breakpoint
UPDATE "debit_notes" b SET "pkgs_unit" = nullif(trim(s."quantity_unit"), '')
FROM "accounting_records" a
JOIN "customs_declarations" d ON d."id" = a."declaration_id"
JOIN "shipments" s ON s."id" = d."shipment_id"
WHERE b."accounting_record_id" = a."id" AND b."status" = 'DRAFT'
  AND nullif(trim(s."quantity_unit"), '') IS NOT NULL
  AND b."pkgs_unit" IS DISTINCT FROM nullif(trim(s."quantity_unit"), '');