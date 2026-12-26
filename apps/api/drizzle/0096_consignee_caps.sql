-- Bills show the consignee in capitals, as the shipping plan does (the name is copied from the
-- consignee list in capitals from now on). Only the letter case changes.
UPDATE tax_invoices SET consignee = upper(consignee) WHERE consignee <> upper(consignee);
--> statement-breakpoint
UPDATE disbursements SET consignee = upper(consignee) WHERE consignee <> upper(consignee);
--> statement-breakpoint
UPDATE debit_notes SET consignee = upper(consignee) WHERE consignee <> upper(consignee);
