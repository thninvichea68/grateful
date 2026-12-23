-- A tax invoice, DIS or debit note number typed in the Monthly Ledger (made outside the
-- system, no document here) carried to another month's account statement. NULL = its own
-- month. Always the first day of the month.
ALTER TABLE accounting_records ADD COLUMN inv_statement_month date CHECK (inv_statement_month = date_trunc('month', inv_statement_month)::date);
--> statement-breakpoint
ALTER TABLE accounting_records ADD COLUMN dis_statement_month date CHECK (dis_statement_month = date_trunc('month', dis_statement_month)::date);
--> statement-breakpoint
ALTER TABLE accounting_records ADD COLUMN dn_statement_month date CHECK (dn_statement_month = date_trunc('month', dn_statement_month)::date);
