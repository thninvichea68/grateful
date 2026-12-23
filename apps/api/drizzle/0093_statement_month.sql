-- A tax invoice, DIS or debit note carried to another month's account statement (e.g. one
-- forgotten in August, billed on November's): it leaves its own month's statement and is
-- listed on this month's. NULL = its own month. Always the first day of the month.
ALTER TABLE tax_invoices ADD COLUMN statement_month date CHECK (statement_month = date_trunc('month', statement_month)::date);
--> statement-breakpoint
ALTER TABLE disbursements ADD COLUMN statement_month date CHECK (statement_month = date_trunc('month', statement_month)::date);
--> statement-breakpoint
ALTER TABLE debit_notes ADD COLUMN statement_month date CHECK (statement_month = date_trunc('month', statement_month)::date);
--> statement-breakpoint
CREATE INDEX tax_invoices_statement_month_idx ON tax_invoices (client_id, statement_month) WHERE statement_month IS NOT NULL;
--> statement-breakpoint
CREATE INDEX disbursements_statement_month_idx ON disbursements (client_id, statement_month) WHERE statement_month IS NOT NULL;
--> statement-breakpoint
CREATE INDEX debit_notes_statement_month_idx ON debit_notes (client_id, statement_month) WHERE statement_month IS NOT NULL;
