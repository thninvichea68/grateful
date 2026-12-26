import { z } from 'zod';
import {
  BILLING_DOC_STATUSES,
  PAYMENT_METHODS,
  STATEMENT_KINDS,
  type BillingDocStatus,
  type Direction,
  type TransportMode,
  type PaymentMethod,
  type StatementKind,
} from '../enums';
import type { BillingDoc } from './accounting';
import { paginationQuerySchema } from './common';
import { decimal, optText } from './fields';

/*
 * Client Billing: a client's month as the Excel pack had it — each shipment's tax invoice,
 * disbursement and debit note, the two account statements, and the official receipts.
 */

const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date');

export const billingMonthQuerySchema = z.object({ month });

/** The documents billed per shipment, in print order. */
export const BILLING_PACK_TYPES = ['tax-invoices', 'disbursements', 'debit-notes'] as const;
export type BillingPackType = (typeof BILLING_PACK_TYPES)[number];

/**
 * Drafts for the month's shipments that have no document of a type yet.
 * lines "previous": copy the line items of the client's last issued document of that type
 * (same direction and container size when there is one); "ledger": one line with the
 * amount in the Monthly Ledger.
 */
export const billingDraftsInputSchema = z.object({
  month,
  types: z.array(z.enum(BILLING_PACK_TYPES)).min(1, 'Choose at least one document type'),
  lines: z.enum(['previous', 'ledger']).default('previous'),
});
export type BillingDraftsInput = z.input<typeof billingDraftsInputSchema>;

export const billingIssueInputSchema = z.object({ month });

/**
 * "+ Invoice/THC DIS": the agency invoice / THC of a shipment, billed on a DIS of its own
 * dated `date` (the month it was paid), before its declaration or late. The tax invoice, the
 * other disbursements and the debit note are billed in the declare month.
 */
export const agencyLineInputSchema = z
  .object({
    /** A declaration, numbered or still pending. */
    declarationId: z.string().uuid().optional(),
    /** Or a shipment not declared yet: a pending declaration is opened on `declareDate`. */
    shipmentId: z.string().uuid().optional(),
    /** The estimated declare date of a declaration with no number yet. */
    declareDate: isoDate.optional(),
    date: isoDate,
  })
  .refine((v) => !!(v.declarationId || v.shipmentId), {
    message: 'Choose a shipment',
    path: ['declarationId'],
  })
  .refine((v) => !!(v.declarationId || v.declareDate), {
    message: 'Enter the estimated declare date',
    path: ['declareDate'],
  });
export type AgencyLineInput = z.input<typeof agencyLineInputSchema>;

/** A declaration that can have its agency invoice / THC billed on a DIS of its own. */
export interface AgencyCandidate {
  /** Null: the shipment is not declared yet (an estimated declare date is asked for). */
  declarationId: string | null;
  shipmentId: string;
  /** Null while customs has not numbered the declaration (pending). */
  declareNo: string | null;
  /** The declare date, an estimate while the number is pending; null when not declared. */
  declareDate: string | null;
  shipmentReference: string;
  hbl: string | null;
  /** The shipping plan's Invoice / THC Date. */
  thcDate: string | null;
}

export interface BillingDraftsResult {
  created: {
    type: BillingPackType;
    id: string;
    number: string | null;
    copiedFrom: string | null;
  }[];
}
export interface BillingIssueResult {
  issued: { type: BillingPackType; id: string; number: string | null }[];
  /** Drafts left as they were, with why (e.g. a $0.00 total). */
  skipped: { type: BillingPackType; id: string; number: string | null; reason: string }[];
}

/* ------------------------------ Official receipts ------------------------------ */

export const receiptInputSchema = z.object({
  clientId: z.string().uuid('Choose a client'),
  /** The statement month this payment is for. */
  month,
  kind: z.enum(STATEMENT_KINDS),
  receiptDate: isoDate,
  // Required (allowEmpty: false), so never null once parsed.
  amount: decimal(2, { min: 0.01, allowEmpty: false }).transform((v) => v as string),
  paymentMethod: z.enum(PAYMENT_METHODS),
  paymentRef: optText(80),
  note: optText(300),
});
export type ReceiptInput = z.input<typeof receiptInputSchema>;

export const receiptListQuerySchema = paginationQuerySchema.extend({
  clientId: z.string().uuid().optional(),
  /** Month of the receipt date. */
  month: month.optional(),
  status: z.enum(BILLING_DOC_STATUSES).optional(),
  pageSize: z.coerce.number().int().min(1).max(1000).default(50),
});

export interface OfficialReceipt {
  id: string;
  receiptNo: string;
  clientId: string;
  clientCode: string;
  clientName: string;
  /** Legal name (upper case) as printed after "Received from". */
  receivedFrom: string;
  /** Statement month, YYYY-MM. */
  month: string;
  kind: StatementKind;
  receiptDate: string;
  amount: string;
  paymentMethod: PaymentMethod;
  paymentRef: string | null;
  note: string | null;
  status: BillingDocStatus;
  createdByName: string | null;
  createdAt: string;
}

/* ------------------------------ A client's month ------------------------------ */

export interface BillingDocSlot {
  id: string;
  type: BillingPackType;
  number: string | null;
  date: string;
  status: BillingDocStatus;
  total: string;
  /** Edited after it was issued (shown as Revised). */
  revised?: boolean;
  /** Left off the month statement (Exclude from statement). */
  excluded?: boolean;
  /** Carried to another month's statement (YYYY-MM): listed there, not on its own month's. */
  carriedTo?: string | null;
  /** A number typed in the Monthly Ledger (no document here); `id` is the ledger entry's. */
  manual?: boolean;
}

export interface BillingShipmentRow {
  recordId: string;
  /** SERVICE (INV / DIS / DN), or AGENCY: the agency invoice / THC's own DIS in its paid month. */
  kind: 'SERVICE' | 'AGENCY';
  /**
   * Its DIS was issued in a month before the declaration (the agency invoice / THC billed
   * first): "Separate Invoice/THC DIS" can move it to a row of its own.
   */
  separable: boolean;
  invDate: string;
  /** Null while customs has not numbered the declaration (approved summary, pending). */
  declareNo: string | null;
  /** The declaration's own date (an estimate while it has no number). */
  declareDate: string;
  shipmentId: string;
  shipmentReference: string;
  direction: Direction;
  /** SEA, AIR or ROAD (Truck). */
  transportMode: TransportMode;
  hbl: string | null;
  containers: string | null;
  /** The shipment's package count and its unit (PKGS, CTNS, ROLLS…). */
  quantity: string | null;
  quantityUnit: string | null;
  /** Live (non-void) documents of each type. */
  docs: Record<BillingPackType, BillingDocSlot[]>;
  /**
   * A number typed in the Monthly Ledger with no issued document behind it: the document
   * was made outside the system (e.g. in Excel). It still counts on the statement.
   */
  manual: Record<
    BillingPackType,
    { number: string; total: string; carriedTo?: string | null } | null
  >;
  /**
   * Nothing to bill on this type: the shipment is numbered, but this type has no number and
   * no amount (no processing fee → no tax invoice; no DN charges → no debit note).
   */
  none: Record<BillingPackType, boolean>;
}

export interface StatementLine {
  date: string;
  invNo: string | null;
  disNo: string | null;
  dnNo: string | null;
  /** HBL, else the declaration (or, for a debit note without a shipment, its reference). */
  ref: string | null;
  amount: string;
  /** Invoice statement: the tax invoice's and the disbursement's parts of `amount`. */
  invAmount: string | null;
  disAmount: string | null;
  /** Comes from numbers typed in the Monthly Ledger, not an issued document. */
  manual: boolean;
  /** Its document (or one of them) is still a draft: shown, and printed, marked DRAFT. */
  draft: boolean;
  /** Carried from an earlier month (YYYY-MM): listed after the month's own lines. */
  carriedFrom?: string;
}

/** Documents of one shipment (or one loose document) carried onto this month's statement. */
export interface CarriedGroup {
  key: string;
  recordId: string | null;
  /** The month the documents belong to (YYYY-MM). */
  fromMonth: string;
  declareNo: string | null;
  ref: string | null;
  docs: BillingDocSlot[];
}

/** Documents of an earlier month that can be carried onto a later month's statement. */
export type CarryCandidate = CarriedGroup;

export const carryDocsSchema = z.object({
  /** The statement month to carry to; null puts the documents back on their own month's. */
  month: month.nullable(),
  docs: z
    .array(
      z.object({
        type: z.enum(BILLING_PACK_TYPES),
        id: z.string().uuid(),
        /** A number typed in the Monthly Ledger: `id` is the ledger entry's. */
        manual: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(200),
});
export type CarryDocsInput = z.infer<typeof carryDocsSchema>;

export interface BillingStatement {
  kind: StatementKind;
  lines: StatementLine[];
  total: string;
  /** Sum of the issued (non-void) receipts. */
  received: string;
  balance: string;
  receipts: OfficialReceipt[];
  /** Lines whose document is still a draft (the statement prints marked DRAFT). */
  drafts: number;
}

/**
 * Where a client's month stands, earliest open step first: shipments without a tax invoice,
 * drafts to issue, then payment.
 */
export const BILLING_STAGES = [
  'EMPTY',
  'NOT_INVOICED',
  'DRAFTS',
  'AWAITING_PAYMENT',
  'PARTLY_PAID',
  'PAID',
] as const;
export type BillingStage = (typeof BILLING_STAGES)[number];

export interface BillingSummary {
  shipments: number;
  /** Tax invoices, disbursements and debit notes of the month by status. */
  issued: number;
  drafts: number;
  /** Numbers typed in the Monthly Ledger with no document in the system (made in Excel). */
  manual: number;
  /** Shipments with no document of the type (and no number typed in the ledger). */
  missing: Record<BillingPackType, number>;
  billed: string;
  received: string;
  balance: string;
  stage: BillingStage;
}

export interface BillingClient {
  id: string;
  code: string;
  name: string;
  legalName: string | null;
  legalNameKm: string | null;
  address: string | null;
  vattin: string | null;
}

export interface BillingClientMonth {
  client: BillingClient;
  month: string;
  /**
   * The invoice statement shows "Amount Invoice", "Amount Dis" and "Total" columns in place
   * of Currency and Amount (JR, from 2026-10).
   */
  amountColumns: boolean;
  rows: BillingShipmentRow[];
  /** Documents of the month tied to no shipment, e.g. a monthly service-fee debit note. */
  others: (BillingDocSlot & { reference: string | null })[];
  /** Documents of earlier months carried onto this month's statement. */
  carriedIn: CarriedGroup[];
  statements: Record<StatementKind, BillingStatement>;
  summary: BillingSummary;
}

export interface BillingOverviewRow extends BillingSummary {
  clientId: string;
  clientCode: string;
  clientName: string;
  /** The client's VAT TIN, shown under its name. */
  vattin: string | null;
  invoiceTotal: string;
  debitNoteTotal: string;
}

export interface BillingOverview {
  month: string;
  rows: BillingOverviewRow[];
  totals: {
    clients: number;
    shipments: number;
    drafts: number;
    notInvoiced: number;
    billed: string;
    received: string;
    balance: string;
  };
}

/** Everything the print pack needs: the month plus each issued document in full. */
export interface BillingPack extends BillingClientMonth {
  /** Issued documents in print order: per shipment tax invoice, disbursement, then debit notes. */
  docs: BillingDoc[];
}
