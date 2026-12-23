-- A ledger entry numbered after every other document of the same date (accountant's workbook order).
ALTER TABLE "accounting_records" ADD COLUMN IF NOT EXISTS "number_last" boolean NOT NULL DEFAULT false;
