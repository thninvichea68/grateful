-- The booking no. and the shipping order (S/O) no. are two fields on an export shipment.
-- Existing values stay in booking_no; so_no starts empty.
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "so_no" text;
