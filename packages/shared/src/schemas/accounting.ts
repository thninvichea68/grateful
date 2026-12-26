import { z } from 'zod';
import {
  BILLING_DOC_STATUSES,
  CHEA_STATUSES,
  CREDIT_NOTE_REF_TYPES,
  CREDIT_NOTE_REVIEW_STATUSES,
  DIRECTIONS,
  LOAD_TYPES,
  TRANSPORT_MODES,
  type BillingDocStatus,
  type CheaPaymentStatus,
  type CreditNoteReviewStatus,
  type Direction,
  type TransportMode,
} from '../enums';
import { paginationQuerySchema } from './common';
import { decimal, headerFiltersParam, optDate, optText, optUuid } from './fields';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date');
const money = (allowEmpty = true) => decimal(2, { min: 0, allowEmpty }).transform((v) => v ?? '0');

/* ------------------------------ Monthly ledger ------------------------------ */

/**
 * A ledger row (broker payment / Monthly Ledger). VAT, net profit and — unless given —
 * commission, invoice date and exchange rate are computed by the server.
 */
export const ledgerInputSchema = z.object({
  declarationId: z.string().uuid('Choose a customs declaration'),
  invNo: optText(30),
  disNo: optText(30),
  dnNo: optText(30),
  /** Leave empty: next business day after the declaration date. */
  invDate: optDate,
  /** Leave empty: the USD→KHR rate in force on the invoice date. */
  exchangeRate: decimal(4, { min: 1 }),
  clearFee: money(),
  thc: money(),
  otherPay: money(),
  /** Leave empty: the client's commission setting (JR $0, others $50). */
  commission: decimal(2, { min: 0 }),
  invRevenue: money(),
  disTotal: money(),
  dnTotal: money(),
  cheaStatus: z.enum(CHEA_STATUSES).default('UNPAID'),
  mark: optText(200),
});
export type LedgerEntryInput = z.input<typeof ledgerInputSchema>;
export const ledgerUpdateSchema = ledgerInputSchema.omit({ declarationId: true }).partial();

export const ledgerListQuerySchema = paginationQuerySchema.extend({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM')
    .optional(),
  /** Whole calendar year (Jan–Dec); used when no month is given. */
  year: z
    .string()
    .regex(/^\d{4}$/, 'Use YYYY')
    .optional(),
  clientId: z.string().uuid().optional(),
  cheaStatus: z.enum([...CHEA_STATUSES, 'NA', 'AWAITING']).optional(),
  pageSize: z.coerce.number().int().min(1).max(1000).default(100),
  /** Header filters, Excel style: the values each column keeps. */
  filters: headerFiltersParam.optional(),
});

export interface LedgerRow {
  id: string;
  declarationId: string;
  /** SERVICE (INV / DIS / DN), or AGENCY: the agency invoice / THC billed in its paid month. */
  kind: 'SERVICE' | 'AGENCY';
  declareNo: string;
  declareDate: string;
  shipmentId: string;
  shipmentReference: string;
  direction: 'IMPORT' | 'EXPORT';
  clientId: string;
  clientCode: string;
  clientName: string;
  portCode: string | null;
  portNo: string | null;
  portName: string | null;
  invNo: string | null;
  disNo: string | null;
  dnNo: string | null;
  invDate: string;
  exchangeRate: string;
  /** The VAT percent in force on the invoice date, kept with the row (e.g. "10.00"). */
  vatRate: string;
  clearFee: string;
  thc: string;
  otherPay: string;
  commission: string;
  invRevenue: string;
  disTotal: string;
  vat: string;
  dnTotal: string;
  netProfit: string;
  cheaStatus: CheaPaymentStatus;
  mark: string | null;
  documents: {
    type: BillingDocType;
    id: string;
    number: string | null;
    status: BillingDocStatus;
  }[];
}

export interface LedgerSummary {
  rows: number;
  clearFee: string;
  thc: string;
  otherPay: string;
  commission: string;
  invRevenue: string;
  disTotal: string;
  vat: string;
  dnTotal: string;
  netProfit: string;
  unpaid: number;
}

/* ------------------------ Clear fee payments (to Chea) ------------------------ */

/**
 * One payment to the customs broker against a month's clear fees. A month is often paid in
 * two or three parts, each with its own date and remark ("Paid for next month").
 */
export const clearFeePaymentInputSchema = z.object({
  /** The ledger month the payment is for. */
  month: z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM'),
  paidOn: isoDate,
  amount: decimal(2, { min: 0.01, allowEmpty: false }),
  remark: optText(200),
});
export type ClearFeePaymentInput = z.input<typeof clearFeePaymentInputSchema>;
export const clearFeePaymentUpdateSchema = clearFeePaymentInputSchema
  .omit({ month: true })
  .partial();
export const clearFeePaymentsQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM'),
});

export interface ClearFeePayment {
  id: string;
  paidOn: string;
  amount: string;
  remark: string | null;
  createdByName: string | null;
}

/**
 * A month's clear fee against what has been paid, plus credit overpaid in earlier months;
 * balance < 0 means overpaid (carried into the next month).
 */
export interface ClearFeePaymentMonth {
  month: string;
  clearFee: string;
  paid: string;
  carriedIn: string;
  balance: string;
  payments: ClearFeePayment[];
}

/** INV (GS26-394), DIS (DIS437) or DN (JR2610001): a shipment's three numbers. */
export type InvoiceNumberKind = 'INV' | 'DIS' | 'DN';
/** A shipment given its numbers (on approval, or a released number passed on to it). */
export interface NumberedShipment {
  recordId: string;
  declareNo: string;
  numbers: { kind: InvoiceNumberKind; number: string; reused: boolean }[];
}
/** The result of deleting a shipment's invoice set. */
export interface ReleasedInvoiceSet {
  declareNo: string;
  /** `kept`: held for the next shipment (false when it was the latest of its run). */
  released: { kind: InvoiceNumberKind; number: string; kept: boolean }[];
  /** Approved shipments that were waiting and took numbers straight away. */
  reassigned: NumberedShipment[];
}

/** A shipment ready for a tax invoice, DIS or debit note (numbered, none made yet). */
export interface EligibleRecord {
  recordId: string;
  declareNo: string;
  declareDate: string;
  invDate: string;
  clientId: string;
  clientCode: string;
  /** The number the document will take (record summaries: the invoice no., null until approved). */
  number: string | null;
  direction: 'IMPORT' | 'EXPORT';
  hbl: string | null;
}

/**
 * A declaration on a shipping plan a record summary can start from, with or without a
 * Monthly Ledger row yet (the summary links to the row once it exists).
 */
export interface RecordSummaryShipment {
  /** Null until the shipment is in the Monthly Ledger. */
  recordId: string | null;
  /** Null for a shipment not declared yet. */
  declarationId: string | null;
  shipmentId: string;
  declareNo: string | null;
  declareDate: string | null;
  clientId: string;
  clientCode: string;
  /** The invoice no., null until approved. */
  number: string | null;
  direction: 'IMPORT' | 'EXPORT';
  hbl: string | null;
  /** The shipping plan's reference, e.g. SHP-26-0537 (a summary can be found by it). */
  shipmentReference: string;
}

export interface DeclarationOption {
  id: string;
  declareNo: string;
  declareDate: string;
  shipmentReference: string;
  clientId: string;
  clientCode: string;
  direction: 'IMPORT' | 'EXPORT';
}

/** A declaration in the "New Credit Note" picker, with the shipment details the form copies. */
export interface CreditNoteDeclaration extends DeclarationOption {
  clientName: string;
  transportMode: 'SEA' | 'AIR' | 'ROAD' | 'RAIL';
  loadType: 'FCL' | 'LCL' | 'NONE';
  portName: string | null;
  hblNo: string | null;
  /** First container number, how many there are, and the first one's size (e.g. "40HC"). */
  containerNo: string | null;
  containerCount: number;
  containerSize: string | null;
  grossWeightKg: string;
  cbm: string;
  /** Live (non-void) credit note already made for this declare no. */
  creditNoteNo: string | null;
}

/* ------------------------------ Billing documents ------------------------------ */

export const BILLING_DOC_TYPES = [
  'tax-invoices',
  'disbursements',
  'debit-notes',
  'credit-notes',
  'record-summaries',
] as const;
export type BillingDocType = (typeof BILLING_DOC_TYPES)[number];

export const BILLING_DOC_LABEL: Record<BillingDocType, string> = {
  'tax-invoices': 'Tax Invoice',
  disbursements: 'Disbursement',
  'debit-notes': 'Debit Note',
  'credit-notes': 'Credit Note',
  'record-summaries': 'Record Summary',
};

export const billingLineInputSchema = z.object({
  description: z.string().trim().min(1, 'Enter a description').max(300),
  qty: decimal(3, { min: 0, allowEmpty: false }),
  unit: optText(20),
  unitPrice: decimal(4, { min: 0, allowEmpty: false }),
  mark: optText(100),
  /** Record summaries: a line's Type (Tax (INV), DIS or DN). No longer picked on screen; null lets its Mark decide. */
  ledgerType: z
    .enum(['INV', 'DIS', 'DN'])
    .nullish()
    .or(z.literal(''))
    .transform((v) => (v ? v : null)),
});
export type BillingLineInput = z.input<typeof billingLineInputSchema>;

const docBase = {
  accountingRecordId: optUuid,
  clientId: z.string().uuid('Choose a client'),
  lines: z.array(billingLineInputSchema).min(1, 'Add at least one line'),
};
/**
 * A container size from the list or typed with "+ Add New" (2X40HQ, 40HQ + 20GP…), stored in
 * capitals; none clears it.
 */
const containerSize = z
  .string()
  .trim()
  .toUpperCase()
  .max(30)
  .nullish()
  .transform((v) => (v ? v : null));

const shipmentFields = {
  pol: optText(80),
  pod: optText(80),
  containerNo: optText(120),
  containerSize,
  volumeCbm: decimal(3, { min: 0 }),
  grossWeightKg: decimal(3, { min: 0 }),
  shipper: optText(200),
  consignee: optText(200),
  hbl: optText(60),
  /** Quantity (the printed PKGS) and its unit, e.g. 629 + CTNS. */
  pkgs: optText(60),
  pkgsUnit: optText(30),
};
const customer = {
  customerNameEn: z.string().trim().min(2, 'Enter the customer name').max(200),
  customerNameKm: optText(200),
  customerAddress: optText(400),
  customerVattin: optText(40),
};

export const taxInvoiceInputSchema = z.object({
  ...docBase,
  ...customer,
  ...shipmentFields,
  invoiceNo: optText(30),
  invoiceDate: isoDate,
  exchangeRate: decimal(4, { min: 1, allowEmpty: false }),
  /**
   * A tax of its own in place of VAT: the names it prints (ពន្ធកាត់ទុក / WHT) and its percent.
   * All empty: VAT at the percent of the invoice date. A name without a percent keeps that
   * VAT percent; a percent without a name prints as VAT.
   */
  taxNameKm: optText(60),
  taxNameEn: optText(60),
  taxPercent: decimal(2, { min: 0 }).refine((v) => v === null || Number(v) <= 100, {
    message: 'At most 100',
  }),
});

export const disbursementInputSchema = z.object({
  ...docBase,
  ...customer,
  ...shipmentFields,
  disNo: optText(30),
  disDate: isoDate,
  exchangeRate: decimal(4, { min: 1, allowEmpty: false }),
  reference: optText(120),
});

export const debitNoteInputSchema = z.object({
  ...docBase,
  ...shipmentFields,
  dnNo: optText(30),
  dnDate: isoDate,
  billTo: z.string().trim().min(2, 'Enter who is billed').max(200),
  address: optText(400),
  reference: optText(120),
});

export const creditNoteInputSchema = z.object({
  ...docBase,
  cnNo: optText(30),
  cnDate: isoDate,
  billTo: z.string().trim().min(2, 'Enter who is billed').max(200),
  address: optText(400),
  shipper: optText(200),
  portId: optUuid,
  containerNo: optText(120),
  refType: z
    .enum(CREDIT_NOTE_REF_TYPES)
    .nullish()
    .transform((v) => v ?? null),
  refNo: optText(60),
  quantityText: optText(60),
  grossWeightKg: decimal(3, { min: 0 }),
  cbm: decimal(3, { min: 0 }),
  declareNo: optText(30),
});

export const recordSummaryInputSchema = z.object({
  ...docBase,
  lines: z.array(billingLineInputSchema).min(1, 'Add at least one line'),
  direction: z.enum(DIRECTIONS),
  transportMode: z.enum(TRANSPORT_MODES),
  loadType: z.enum(LOAD_TYPES),
  invNo: optText(30),
  disNo: optText(30),
  dnNo: optText(30),
  forwarderId: optUuid,
  portId: optUuid,
  declareNo: optText(30),
  /** The shipping plan it was made for (set from the prefill). */
  shipmentId: optUuid,
  summaryDate: isoDate,
  quantityText: optText(60),
  refType: z
    .enum(CREDIT_NOTE_REF_TYPES)
    .nullish()
    .transform((v) => v ?? null),
  blNo: optText(60),
  containerNo: optText(120),
  containerSize,
  grossWeightKg: decimal(3, { min: 0 }),
  cbm: optText(30),
});

export const BILLING_DOC_SCHEMAS = {
  'tax-invoices': taxInvoiceInputSchema,
  disbursements: disbursementInputSchema,
  'debit-notes': debitNoteInputSchema,
  'credit-notes': creditNoteInputSchema,
  'record-summaries': recordSummaryInputSchema,
} as const;
export type BillingDocInput<T extends BillingDocType> = z.input<(typeof BILLING_DOC_SCHEMAS)[T]>;

/** The tax invoice / DIS / debit note list columns, filtered and sorted from their headers. */
export const BILLING_LIST_COLUMNS = [
  'number',
  'date',
  'client',
  'billTo',
  'declareNo',
  'declareDate',
  'quantity',
  'freight',
  'total',
  'status',
  // Record summaries only.
  'type',
  'invNo',
  'port',
] as const;
export type BillingListColumn = (typeof BILLING_LIST_COLUMNS)[number];
/** Column → the values kept, as the API returns them ('' for a blank cell). */
export type BillingListFilters = Partial<Record<BillingListColumn, string[]>>;

/** `filters` comes as JSON in the query string: {"client":["JR","SAK"],"freight":[""]}. */
const columnFiltersSchema = z
  .string()
  .transform((s, ctx) => {
    try {
      return JSON.parse(s) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'filters must be JSON' });
      return z.NEVER;
    }
  })
  .pipe(z.record(z.enum(BILLING_LIST_COLUMNS), z.array(z.string().max(300)).max(2000)));

export const billingDocListQuerySchema = paginationQuerySchema.extend({
  filters: columnFiltersSchema.optional(),
  sort: z.enum(BILLING_LIST_COLUMNS).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  clientId: z.string().uuid().optional(),
  status: z.enum(BILLING_DOC_STATUSES).optional(),
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  /** Record Summary's filters (like Credit Note's): a year, a month of any year, a shipment. */
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  monthOfYear: z.coerce.number().int().min(1).max(12).optional(),
  direction: z.enum(DIRECTIONS).optional(),
  /** Record summaries only: accounting's check, so Draft and Revised (both DRAFT) filter apart. */
  review: z.enum(CREDIT_NOTE_REVIEW_STATUSES).optional(),
});

/** Accounting → Credit Note: submitted credit notes waiting for (or past) accounting's check. */
export const creditNoteReviewQuerySchema = paginationQuerySchema.extend({
  clientId: z.string().uuid().optional(),
  direction: z.enum(DIRECTIONS).optional(),
  q: z.string().trim().max(100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  review: z.enum(CREDIT_NOTE_REVIEW_STATUSES).optional(),
  /** Excel-style header filters (JSON) and sort ("key" / "-key"). */
  filters: headerFiltersParam.optional(),
  sort: z.string().max(41).optional(),
});
/** Sidebar → Credit Note: every credit note, by document status. */
export const creditNoteListQuerySchema = creditNoteReviewQuerySchema.omit({ review: true }).extend({
  status: z.enum(BILLING_DOC_STATUSES).optional(),
});
/**
 * Accounting's check. "Revised" sends the note back to the broker to fix, so it needs a
 * message saying what to change; "Checked" can carry an optional note.
 */
export const creditNoteReviewInputSchema = z
  .object({
    // Request Revise is the maker's (by resubmitting), never accounting's decision.
    reviewStatus: z.enum(CREDIT_NOTE_REVIEW_STATUSES).exclude(['REVISION_REQUESTED']),
    message: z.string().trim().max(1000).optional(),
  })
  .refine((v) => v.reviewStatus !== 'REVISED' || (v.message ?? '').length >= 3, {
    message: 'Tell the broker what to change',
    path: ['message'],
  });

/** A message from accounting in the broker's Credit Note inbox. */
export interface CreditNoteMessage {
  id: string;
  creditNoteId: string;
  number: string;
  declareNo: string | null;
  clientName: string;
  /** CHECKED, or REVISED (returned to the broker to fix). */
  kind: CreditNoteReviewStatus;
  body: string;
  senderName: string | null;
  createdAt: string;
  /** When I accepted (read) it; null = new. */
  readAt: string | null;
  // The credit note's details, for the inbox table.
  clientCode: string;
  date: string;
  status: BillingDocStatus;
  direction: Direction | null;
  transportMode: TransportMode | null;
  quantityText: string | null;
  port: string | null;
  total: string;
}
/** A message from accounting in Operations' Record Summary inbox. */
export interface RecordSummaryMessage {
  id: string;
  recordSummaryId: string;
  invNo: string | null;
  declareNo: string | null;
  clientName: string;
  /** CHECKED (shown as "Approved"), or REVISED (returned to Operations to fix). */
  kind: CreditNoteReviewStatus;
  body: string;
  senderName: string | null;
  createdAt: string;
  /** When I accepted (read) it; null = new. */
  readAt: string | null;
  // The summary's details, for the inbox table.
  date: string;
  status: BillingDocStatus;
  direction: Direction;
  transportMode: TransportMode;
  quantityText: string | null;
  port: string | null;
  total: string;
}

export interface CreditNoteReviewRow {
  id: string;
  number: string;
  date: string;
  clientId: string;
  clientCode: string;
  clientName: string;
  direction: Direction | null;
  transportMode: TransportMode | null;
  declareNo: string | null;
  quantityText: string | null;
  port: string | null;
  total: string;
  status: BillingDocStatus;
  reviewStatus: CreditNoteReviewStatus;
}
/** A row of Accounting → Expense to Clients (submitted record summaries to check). */
export interface RecordSummaryReviewRow {
  id: string;
  /** Reference number, RS26-001. */
  number: string;
  date: string;
  clientId: string;
  clientCode: string;
  clientName: string;
  direction: Direction;
  transportMode: TransportMode;
  declareNo: string | null;
  invNo: string | null;
  quantityText: string | null;
  port: string | null;
  total: string;
  status: BillingDocStatus;
  reviewStatus: CreditNoteReviewStatus;
}

export interface CreditNoteReviewCounts {
  total: number;
  checked: number;
  unchecked: number;
  /** Opened by accounting, not decided yet. */
  reviewed: number;
  revised: number;
  /** Revised by its maker after submitting and resubmitted, waiting for approval. */
  revisionRequested: number;
}

/** Header + lines as stored. Field names follow the document type's input schema. */
export interface BillingDoc {
  id: string;
  type: BillingDocType;
  number: string | null;
  date: string;
  status: BillingDocStatus;
  clientId: string;
  clientCode: string;
  clientName: string;
  accountingRecordId: string | null;
  declareNo: string | null;
  /**
   * Tax invoice, disbursement or debit note: its shipment's customs declaration, live. One tied
   * to no ledger entry finds its shipment by the bill of lading. Null without a declare no.
   */
  declared?: { no: string; date: string } | null;
  header: Record<string, string | null>;
  lines: {
    id: string;
    lineNo: number;
    description: string;
    qty: string;
    unit: string | null;
    unitPrice: string;
    subtotal: string;
    vat?: string;
    amount?: string;
    mark: string | null;
    /** Record summaries: Tax (INV), DIS or DN; null on older lines not given one. */
    ledgerType?: 'INV' | 'DIS' | 'DN' | null;
  }[];
  totals: {
    subtotal: string;
    vat: string;
    total: string;
    subtotalKhr?: string;
    vatKhr?: string;
    totalKhr?: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface BillingDocListItem {
  id: string;
  number: string | null;
  date: string;
  status: BillingDocStatus;
  clientCode: string;
  clientName: string;
  billTo: string | null;
  declareNo: string | null;
  /** Tax invoices, DIS and debit notes: the declaration's date (YYYY-MM-DD). */
  declareDate?: string | null;
  total: string;
  /** Record summaries only. */
  direction?: 'IMPORT' | 'EXPORT';
  /** Record summaries, tax invoices, DIS and debit notes (the shipment's, null without one). */
  transportMode?: string | null;
  /** Record summaries, tax invoices, DIS and debit notes ("616 CTNS"). */
  quantityText?: string | null;
  port?: string | null;
  /** Record summaries: accounting's check (Expense to Clients). */
  reviewStatus?: CreditNoteReviewStatus;
  invNo?: string | null;
  disNo?: string | null;
  dnNo?: string | null;
}
