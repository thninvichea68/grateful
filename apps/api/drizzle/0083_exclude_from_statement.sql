-- A tax invoice, DIS or debit note can be left off its client's month statement (Bill to
-- Clients ⋯ → Exclude from statement). The document, its number and the ledger stay as they are.
ALTER TABLE "tax_invoices" ADD COLUMN IF NOT EXISTS "excluded_from_statement_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "disbursements" ADD COLUMN IF NOT EXISTS "excluded_from_statement_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN IF NOT EXISTS "excluded_from_statement_at" timestamp with time zone;
