import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import {
  BILLING_DOC_SCHEMAS,
  chargeLineAmount,
  computeChargeLinesTotal,
  computeLinesTotal,
  computeTaxDocument,
  computeTaxLine,
  DEFAULT_VAT_PERCENT,
  ledgerInputSchema,
  lineAmount,
  recordSummaryLedger,
  isThcLine,
  toMoneyString,
  usdToKhr,
  vatMark,
  type BillingDoc,
  type BillingDocListItem,
  type BillingListColumn,
  type BillingListFilters,
  type BillingDocType,
  type BillingLineInput,
  type CreditNoteMessage,
  type RecordSummaryMessage,
  type CreditNoteReviewCounts,
  type CreditNoteReviewRow,
  type CreditNoteReviewStatus,
  type RecordSummaryReviewRow,
  type Paginated,
  type ReleasedInvoiceSet,
  type HeaderFilters,
} from '@gs/shared';
import type { Request } from 'express';
import type { z } from 'zod';
import { db, type Tx } from '../../db/client';
import {
  accountingRecords,
  clients,
  creditNoteLines,
  creditNotes,
  customsDeclarations,
  debitNoteLines,
  debitNotes,
  disbursementLines,
  disbursements,
  recordSummaries,
  recordSummaryLines,
  taxInvoiceLines,
  taxInvoices,
} from '../../db/schema';
import { audit } from '../../lib/audit';
import { planCbm, planUnit } from '../../lib/shipmentCbm';
import { badRequest, businessRule, conflict, notFound } from '../../lib/errors';
import {
  columnOrder,
  headerFilterConds,
  headerFilterValuesQuery,
  type FilterColumns,
} from '../../lib/headerFilter';
import { likePattern, paginate, queryRows, toPaginated, whereAll } from '../../lib/listing';
import { clientCondition } from '../../lib/clientScope';
import { nextNumber } from '../../lib/numbering';
import { issueDateFor } from '../../lib/issueDate';
import { insertLedger, rateOn, recompute, vatRateOn } from './ledger';
import {
  assignNumbers,
  LEDGER_NUMBER_COL,
  lockNumbering,
  numberEligible,
  periodDate,
  periodOf,
  releaseNumber,
  resequence,
  syncDebitNoteNumber,
  syncDisbursementNumber,
  syncInvoiceNumber,
  takeNumber,
  type AssignedNumbers,
  type NumberKind,
} from './numbers';
import { LEDGER_DATE, lastWeekdayOfMonth, MONTH_END_FROM, serviceLedgerDate } from './ledgerDate';
import {
  agencySummaryToLedger,
  separateIfIssuedEarly,
  summaryRecord,
  syncAgencyLine,
} from './agencyLine';

type Row = Record<string, unknown>;
type Input = z.output<(typeof BILLING_DOC_SCHEMAS)[BillingDocType]> & Row;

interface Config {
  table: PgTable;
  lines: PgTable;
  fk: string;
  /** SQL names, for raw list queries. */
  sqlTable: string;
  numberCol: string | null;
  numberSql: string | null;
  dateCol: string;
  dateSql: string;
  billToSql: string;
  /** Allocate the next number when the user didn't type one. */
  allocate: ((tx: Tx, date: string, clientCode: string) => Promise<string>) | null;
  kind: 'tax' | 'khr' | 'plain';
  /** Credit notes and record summaries: the processing fee line carries VAT on top. */
  vatOnFee?: true;
  /** Issuing writes the number (when the ledger has a column for it) + total into the ledger. */
  ledger: {
    numberCol: 'invNo' | 'disNo' | 'dnNo' | null;
    totalCol: 'invRevenue' | 'disTotal' | 'dnTotal' | 'clearFee';
  } | null;
}

const CONFIG: Record<BillingDocType, Config> = {
  'tax-invoices': {
    table: taxInvoices,
    lines: taxInvoiceLines,
    fk: 'taxInvoiceId',
    sqlTable: 'tax_invoices',
    numberCol: 'invoiceNo',
    numberSql: 'invoice_no',
    dateCol: 'invoiceDate',
    dateSql: 'invoice_date',
    billToSql: 'customer_name_en',
    kind: 'tax',
    allocate: async (tx, date, code) => (await takeNumber(tx, 'INV', date, code, null)).number,
    ledger: { numberCol: 'invNo', totalCol: 'invRevenue' },
  },
  disbursements: {
    table: disbursements,
    lines: disbursementLines,
    fk: 'disbursementId',
    sqlTable: 'disbursements',
    numberCol: 'disNo',
    numberSql: 'dis_no',
    dateCol: 'disDate',
    dateSql: 'dis_date',
    billToSql: 'customer_name_en',
    kind: 'khr',
    // One company-wide sequence (every client), restarting at DIS001 each January.
    allocate: async (tx, date, code) => (await takeNumber(tx, 'DIS', date, code, null)).number,
    ledger: { numberCol: 'disNo', totalCol: 'disTotal' },
  },
  'debit-notes': {
    table: debitNotes,
    lines: debitNoteLines,
    fk: 'debitNoteId',
    sqlTable: 'debit_notes',
    numberCol: 'dnNo',
    numberSql: 'dn_no',
    dateCol: 'dnDate',
    dateSql: 'dn_date',
    billToSql: 'bill_to',
    kind: 'plain',
    allocate: async (tx, date, code) => (await takeNumber(tx, 'DN', date, code, null)).number,
    ledger: { numberCol: 'dnNo', totalCol: 'dnTotal' },
  },
  'credit-notes': {
    table: creditNotes,
    lines: creditNoteLines,
    fk: 'creditNoteId',
    sqlTable: 'credit_notes',
    numberCol: 'cnNo',
    numberSql: 'cn_no',
    dateCol: 'cnDate',
    dateSql: 'cn_date',
    billToSql: 'bill_to',
    kind: 'plain',
    vatOnFee: true,
    allocate: async (tx, date) =>
      `CN${date.slice(2, 4)}-${String(await nextNumber(tx, `CREDIT_NOTE:${date.slice(0, 4)}`)).padStart(3, '0')}`,
    // "Submit to Monthly": the broker's credit note total is that declaration's Clear Fee.
    ledger: { numberCol: null, totalCol: 'clearFee' },
  },
  'record-summaries': {
    table: recordSummaries,
    lines: recordSummaryLines,
    fk: 'recordSummaryId',
    sqlTable: 'record_summaries',
    numberCol: 'rsNo',
    numberSql: 'rs_no',
    dateCol: 'summaryDate',
    dateSql: 'summary_date',
    billToSql: 'declare_no',
    kind: 'plain',
    vatOnFee: true,
    // A reference number, as a credit note's: RS26-001, restarting each year.
    allocate: async (tx, date) =>
      `RS${date.slice(2, 4)}-${String(await nextNumber(tx, `RECORD_SUMMARY:${date.slice(0, 4)}`)).padStart(3, '0')}`,
    ledger: null,
  },
};

const col = (t: PgTable, name: string) => (t as unknown as Record<string, PgColumn>)[name]!;

/** Documents that charge VAT keep the percent of their date in vat_rate. */
const hasVat = (cfg: Config) => cfg.kind === 'tax' || !!cfg.vatOnFee;

/**
 * A tax invoice given a tax of its own (ពន្ធកាត់ទុក 15%…) works at that percent whatever its
 * date: it becomes the vat_rate its amounts use.
 */
const ownTaxPercent = (type: BillingDocType, values: Row): string | null =>
  type === 'tax-invoices' && values.taxPercent != null ? String(values.taxPercent) : null;

/**
 * The numbering period a document's date falls in: debit notes run per client per month
 * (JR2610001), tax invoices (GS26-...), DIS and credit notes per year.
 */
const numberPeriod = (type: BillingDocType, date: string) =>
  type === 'debit-notes' ? date.slice(0, 7) : date.slice(0, 4);

/** Compute stored totals and line amounts with the shared formulas, at the document's VAT percent. */
function totals(
  kind: Config['kind'],
  lines: Input['lines'],
  rate: string | null,
  vatOnFee = false,
  vatRate: string = String(DEFAULT_VAT_PERCENT),
) {
  if (kind === 'tax') {
    const t = computeTaxDocument(
      lines.map((l) => ({ qty: l.qty, unitPrice: l.unitPrice })),
      rate,
      vatRate,
    );
    return {
      header: {
        subtotal: toMoneyString(t.subtotal),
        vat: toMoneyString(t.vat),
        total: toMoneyString(t.total),
        subtotalKhr: String(t.subtotalKhr),
        vatKhr: String(t.vatKhr),
        totalKhr: String(t.totalKhr),
      },
      lines: lines.map((l) => {
        const lt = computeTaxLine({ qty: l.qty, unitPrice: l.unitPrice }, vatRate);
        return {
          subtotal: toMoneyString(lt.subtotal),
          vat: toMoneyString(lt.vat),
          amount: toMoneyString(lt.amount),
        };
      }),
      ledgerTotal: toMoneyString(t.subtotal),
    };
  }
  const amount = (l: Input['lines'][number]) =>
    vatOnFee ? chargeLineAmount(l, vatRate) : lineAmount(l.qty, l.unitPrice);
  const total = vatOnFee
    ? computeChargeLinesTotal(lines, vatRate)
    : computeLinesTotal(lines.map((l) => ({ qty: l.qty, unitPrice: l.unitPrice })));
  return {
    header:
      kind === 'khr'
        ? { total: toMoneyString(total), totalKhr: String(usdToKhr(total, rate)) }
        : { total: toMoneyString(total) },
    lines: lines.map((l) => ({ subtotal: toMoneyString(amount(l)) })),
    ledgerTotal: toMoneyString(total),
  };
}

function friendlyUnique(err: unknown, type: BillingDocType): never {
  const c =
    (err as { cause?: { code?: string; detail?: string } }).cause ??
    (err as { code?: string; detail?: string });
  if (c?.code === '23505') {
    const v = /\)=\((.*)\)/.exec(c.detail ?? '')?.[1];
    throw conflict(
      `Number ${v ?? ''} is already used by another ${type.replace(/-/g, ' ').replace(/s$/, '')}`.replace(
        '  ',
        ' ',
      ),
    );
  }
  throw err;
}

async function loadClient(tx: Tx, clientId: string) {
  const [c] = await tx.select().from(clients).where(eq(clients.id, clientId));
  if (!c || c.deletedAt) throw businessRule('The selected client does not exist');
  return c;
}

async function assertRecord(tx: Tx, recordId: string | null, clientId: string) {
  if (!recordId) return;
  const [r] = await tx
    .select({ clientId: accountingRecords.clientId })
    .from(accountingRecords)
    .where(eq(accountingRecords.id, recordId));
  if (!r) throw businessRule('The linked ledger entry does not exist');
  if (r.clientId !== clientId) throw businessRule('The ledger entry belongs to a different client');
}

/** The ledger number kind each shipment document carries. */
const KIND: Record<IssueDatedType, NumberKind> = {
  'tax-invoices': 'INV',
  disbursements: 'DIS',
  'debit-notes': 'DN',
};
const LEDGER_FIELD = { INV: 'invNo', DIS: 'disNo', DN: 'dnNo' } as const;

/**
 * A shipment document's number, date and rates, from its Monthly Ledger entry: the number
 * given when its record summary was approved, the issue date (next working day after
 * clearance), that day's exchange rate and the entry's VAT percent. One live document of each
 * type per shipment.
 */
async function fromLedger(
  tx: Tx,
  type: IssueDatedType,
  recordId: string,
  exceptDocId: string | null,
): Promise<Row> {
  const cfg = CONFIG[type];
  const [r] = await queryRows<{
    declareNo: string;
    invDate: string;
    rate: string;
    vatRate: string;
    invNo: string | null;
    disNo: string | null;
    dnNo: string | null;
  }>(
    tx,
    sql`SELECT d.declare_no AS "declareNo", to_char(a.inv_date, 'YYYY-MM-DD') AS "invDate",
               a.exchange_rate::text AS rate, a.vat_rate::text AS "vatRate", a.inv_no AS "invNo", a.dis_no AS "disNo", a.dn_no AS "dnNo"
        FROM accounting_records a JOIN customs_declarations d ON d.id = a.declaration_id
        WHERE a.id = ${recordId}`,
  );
  if (!r) throw businessRule('The linked ledger entry does not exist');
  const number = r[LEDGER_FIELD[KIND[type]]];
  const label = BILLING_LABEL[type].toLowerCase();
  if (!number)
    throw businessRule(
      `${r.declareNo} has no ${label} number yet. It gets one when its record summary is approved.`,
    );
  const [other] = await queryRows<{ number: string }>(
    tx,
    sql`SELECT ${sql.raw(cfg.numberSql!)} AS number FROM ${sql.raw(cfg.sqlTable)}
        WHERE accounting_record_id = ${recordId} AND status <> 'VOID'
          ${exceptDocId ? sql`AND id <> ${exceptDocId}` : sql``} LIMIT 1`,
  );
  if (other) throw conflict(`${r.declareNo} already has ${label} ${other.number}`);
  return {
    [cfg.numberCol!]: number,
    [cfg.dateCol]: r.invDate,
    ...(cfg.kind !== 'plain' ? { exchangeRate: r.rate } : {}),
    ...(hasVat(cfg) ? { vatRate: r.vatRate } : {}),
  };
}

/**
 * A record summary's INV / DIS / DN: never typed, always its Monthly Ledger row's (given when
 * the accountant approves the record summary, and following any later correction there). An
 * unlinked summary has none.
 */
async function ledgerNumbers(
  tx: Tx | typeof db,
  recordId: string | null,
): Promise<{ invNo: string | null; disNo: string | null; dnNo: string | null }> {
  const [r] = recordId
    ? await queryRows<{ invNo: string | null; disNo: string | null; dnNo: string | null }>(
        tx,
        sql`SELECT inv_no AS "invNo", dis_no AS "disNo", dn_no AS "dnNo" FROM accounting_records WHERE id = ${recordId}`,
      )
    : [];
  return { invNo: r?.invNo ?? null, disNo: r?.disNo ?? null, dnNo: r?.dnNo ?? null };
}

/**
 * A record summary not linked to a ledger row (started from the shipping plan) takes its
 * declaration's row once there is one, so its INV / DIS / DN numbers follow the ledger.
 */
async function linkSummary(tx: Tx, type: BillingDocType, input: Input): Promise<Input> {
  const declareNo = String(input.declareNo ?? '').trim();
  if (type !== 'record-summaries' || input.accountingRecordId || !declareNo) return input;
  const [r] = await queryRows<{ id: string }>(
    tx,
    sql`SELECT a.id FROM accounting_records a JOIN customs_declarations d ON d.id = a.declaration_id
        WHERE a.client_id = ${input.clientId} AND upper(d.declare_no) = upper(${declareNo}) LIMIT 1`,
  );
  return r ? { ...input, accountingRecordId: r.id } : input;
}

/**
 * A record summary on the right one of its shipment's two ledger rows: a THC-only summary on
 * the Invoice/THC (agency) row, which bills a DIS alone; the services' summary on the
 * shipment's own row (INV / DIS / DN).
 */
async function routeSummary(
  tx: Tx,
  type: BillingDocType,
  id: string | null,
  input: Input,
  req: Request,
): Promise<Input> {
  if (type !== 'record-summaries' || !input.accountingRecordId) return input;
  const recordId = await summaryRecord(tx, id, input.accountingRecordId, input.lines, req);
  return recordId === input.accountingRecordId ? input : { ...input, accountingRecordId: recordId };
}

function headerValues(type: BillingDocType, input: Input) {
  const { lines: _l, ...rest } = input;
  const numberCol = CONFIG[type].numberCol;
  // An empty number means "allocate one"; a typed number is stored upper-case.
  const values = Object.fromEntries(
    Object.entries(rest)
      .filter(([k, v]) => !(k === numberCol && !v))
      .map(([k, v]) => [k, k === numberCol && typeof v === 'string' ? v.toUpperCase() : v]),
  ) as Row;
  // An air shipment has no CBM: a record summary by air always shows "NON".
  if (type === 'record-summaries' && values.transportMode === 'AIR') values.cbm = 'NON';
  return values;
}

/**
 * The documents that print the customer's VATTIN: always the client's, never typed (a change
 * on the client reaches them through updateClient).
 */
const VATTIN_TYPES: BillingDocType[] = ['tax-invoices', 'disbursements'];

function withClientVattin(type: BillingDocType, values: Row, client: { vattin: string | null }) {
  if (VATTIN_TYPES.includes(type)) values.customerVattin = client.vattin;
}

/** A bill of a shipment always shows its shipping plan's CBM; one without a shipment keeps its own. */
async function withPlanCbm(tx: Tx, type: BillingDocType, input: Input, values: Row): Promise<void> {
  const cbm = await planCbm(
    tx,
    input.accountingRecordId as string | null | undefined,
    type === 'record-summaries'
      ? { clientId: input.clientId as string, declareNo: input.declareNo as string | null }
      : undefined,
  );
  // The tax invoice / DIS / DN print the plan's quantity unit, never a typed one.
  if (type === 'tax-invoices' || type === 'disbursements' || type === 'debit-notes') {
    const unit = await planUnit(tx, input.accountingRecordId as string | null | undefined);
    if (unit !== null) values.pkgsUnit = unit;
  }
  if (cbm === null) return;
  if (type === 'record-summaries') values.cbm = values.transportMode === 'AIR' ? 'NON' : cbm;
  else if (type === 'credit-notes') values.cbm = cbm;
  else values.volumeCbm = cbm;
}

async function writeLines(
  tx: Tx,
  type: BillingDocType,
  docId: string,
  input: Input,
  lineTotals: Row[],
  vatRate?: string,
) {
  const cfg = CONFIG[type];
  await tx.insert(cfg.lines).values(
    input.lines.map((l, i) => ({
      [cfg.fk]: docId,
      lineNo: i + 1,
      description: l.description,
      qty: l.qty,
      unit: l.unit,
      unitPrice: l.unitPrice,
      // The processing fee's "VAT 10%" Mark follows the document's percent.
      mark: cfg.vatOnFee && vatRate ? vatMark(l, vatRate) : l.mark,
      ...(type === 'record-summaries' ? { ledgerType: l.ledgerType ?? null } : {}),
      ...lineTotals[i],
    })) as never,
  );
}

/**
 * The saved order of a document's lines. A disbursement always lists the HBL / THC fee first,
 * then the customs processing fee, then the other lines in the order typed. A debit note's
 * lines come in its record summary's order, with the increase trucking fee always last; an
 * export's starts with the trucking fee and the LOLO empty container. Other documents keep the
 * order typed.
 */
function docLineOrder<T extends { lines: { description?: string | null }[] }>(
  type: BillingDocType,
  input: T,
  direction: string | null = null,
): T {
  let rank: (d: string) => number;
  if (type === 'disbursements')
    rank = (d) => (/\b(HBL|THC)\b/i.test(d) ? 0 : /CUSTOMS\s+PROCESSING/i.test(d) ? 1 : 2);
  else if (type === 'debit-notes')
    rank = (d) => {
      const t = d.trim().toUpperCase();
      if (/^INCREASE TRUCKING FEE\b/.test(t)) return 3;
      if (direction !== 'EXPORT') return 2;
      return /^TRUCKING FEE\b/.test(t) ? 0 : /^LOLO EMPTY CONTAINER\b/.test(t) ? 1 : 2;
    };
  else return input;
  const lines = input.lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => rank(a.l.description ?? '') - rank(b.l.description ?? '') || a.i - b.i)
    .map((x) => x.l);
  return { ...input, lines };
}

/** A debit note's shipment direction (IMPORT / EXPORT), from its ledger row or saved note. */
async function debitNoteDirection(
  type: BillingDocType,
  recordId: string | null | undefined,
  docId?: string,
): Promise<string | null> {
  if (type !== 'debit-notes') return null;
  const [r] = await queryRows<{ direction: string }>(
    db,
    sql`SELECT s.direction FROM accounting_records a
        JOIN customs_declarations d ON d.id = a.declaration_id
        JOIN shipments s ON s.id = d.shipment_id
        WHERE a.id = coalesce(${recordId ?? null}::uuid,
          (SELECT accounting_record_id FROM debit_notes WHERE id = ${docId ?? null}::uuid))`,
  );
  return r?.direction ?? null;
}

export async function createDoc(type: BillingDocType, typed: Input, req: Request): Promise<string> {
  const cfg = CONFIG[type];
  typed = docLineOrder(
    type,
    typed,
    await debitNoteDirection(type, typed.accountingRecordId as string | null | undefined),
  );
  try {
    return await db.transaction(async (tx) => {
      const input = await routeSummary(tx, type, null, await linkSummary(tx, type, typed), req);
      const client = await loadClient(tx, input.clientId);
      await assertRecord(tx, input.accountingRecordId ?? null, input.clientId);
      const values = headerValues(type, input);
      withClientVattin(type, values, client);
      await withPlanCbm(tx, type, input, values);
      if (isIssueDated(type)) {
        // Never typed: a shipment's document takes its Monthly Ledger number and date.
        values[cfg.numberCol!] = undefined;
        if (input.accountingRecordId)
          Object.assign(values, await fromLedger(tx, type, input.accountingRecordId, null));
      }
      if (type === 'record-summaries')
        Object.assign(values, await ledgerNumbers(tx, input.accountingRecordId ?? null));
      const date = values[cfg.dateCol] as string;
      if (cfg.numberCol && !values[cfg.numberCol] && cfg.allocate)
        values[cfg.numberCol] = await cfg.allocate(tx, date, client.code);
      // The VAT percent in force on the document's date (a shipment's: its ledger entry's).
      if (hasVat(cfg)) values.vatRate ??= await vatRateOn(tx, date);
      if (ownTaxPercent(type, values)) values.vatRate = ownTaxPercent(type, values);
      const t = totals(
        cfg.kind,
        input.lines,
        (values.exchangeRate as string | undefined) ?? null,
        cfg.vatOnFee,
        values.vatRate as string | undefined,
      );
      const [row] = (await tx
        .insert(cfg.table)
        .values({ ...values, ...t.header, status: 'DRAFT', createdById: req.auth!.userId } as never)
        .returning()) as Row[];
      await writeLines(tx, type, row!.id as string, input, t.lines, values.vatRate as string);
      await audit(
        tx,
        {
          action: 'CREATE',
          entity: cfg.sqlTable,
          entityId: row!.id as string,
          after: { ...row, lines: input.lines },
        },
        req,
      );
      // One of its own (a monthly fee) took the next number: put it in date order.
      if (isIssueDated(type) && !input.accountingRecordId) await resequence(tx, req);
      return row!.id as string;
    });
  } catch (err) {
    return friendlyUnique(err, type);
  }
}

async function lockDoc(tx: Tx, type: BillingDocType, id: string): Promise<Row> {
  const cfg = CONFIG[type];
  const [row] = (await tx
    .select()
    .from(cfg.table)
    .where(eq(col(cfg.table, 'id'), id))
    .for('update')) as Row[];
  if (!row) throw notFound(BILLING_LABEL[type]);
  return row;
}

const BILLING_LABEL: Record<BillingDocType, string> = {
  'tax-invoices': 'Tax invoice',
  disbursements: 'Disbursement',
  'debit-notes': 'Debit note',
  'credit-notes': 'Credit note',
  'record-summaries': 'Record summary',
};

/** Submitted credit notes and record summaries can be revised by their makers and resubmitted. */
export const isRevisable = (type: BillingDocType) =>
  type === 'credit-notes' || type === 'record-summaries';

/**
 * Save a document's changes. With `resubmit`, a submitted credit note or record summary is
 * revised in place ("Revise" → "Resubmit"): it stays submitted, keeps its number, client,
 * declaration and ledger entry, and goes back to accounting as Request Revise. The Monthly
 * Ledger keeps its last approved amounts until accounting approves the revision.
 */
export async function updateDoc(
  type: BillingDocType,
  id: string,
  typed: Input,
  req: Request,
  opts: { resubmit?: boolean } = {},
): Promise<void> {
  const cfg = CONFIG[type];
  typed = docLineOrder(
    type,
    typed,
    await debitNoteDirection(type, typed.accountingRecordId as string | null | undefined, id),
  );
  try {
    await db.transaction(async (tx) => {
      const before = await lockDoc(tx, type, id);
      // An issued tax invoice, DIS or debit note stays editable: its lines and details can be
      // fixed, while its number, date, rate, client and ledger entry stay as issued (the number
      // and date change through a correction).
      const issued = before.status === 'ISSUED' && isIssueDated(type);
      const resubmit = !!opts.resubmit;
      if (resubmit && (before.status !== 'ISSUED' || !isRevisable(type)))
        throw conflict(`Only a submitted ${BILLING_LABEL[type].toLowerCase()} can be revised`);
      if (before.status !== 'DRAFT' && !issued && !resubmit)
        throw conflict(
          `${BILLING_LABEL[type]} is ${before.status === 'VOID' ? 'cancelled' : String(before.status).toLowerCase()} and can no longer be edited. Cancel it and create a new one.`,
        );
      const linkedInput = await linkSummary(tx, type, typed);
      const input =
        issued || resubmit
          ? {
              ...linkedInput,
              clientId: before.clientId as string,
              accountingRecordId: (before.accountingRecordId as string | null) ?? null,
              // A revision stays on its declaration (the ledger entry it belongs to).
              ...(resubmit ? { declareNo: before.declareNo as string | null } : {}),
            }
          : await routeSummary(tx, type, id, linkedInput, req);
      const client = await loadClient(tx, input.clientId);
      await assertRecord(tx, input.accountingRecordId ?? null, input.clientId);
      const values = headerValues(type, input);
      withClientVattin(type, values, client);
      await withPlanCbm(tx, type, input, values);
      const linked = isIssueDated(type) && !!input.accountingRecordId;
      if (isIssueDated(type)) values[cfg.numberCol!] = undefined; // never typed
      if (type === 'record-summaries')
        Object.assign(values, await ledgerNumbers(tx, input.accountingRecordId ?? null));
      if (issued)
        Object.assign(values, {
          [cfg.numberCol!]: before[cfg.numberCol!],
          [cfg.dateCol]: before[cfg.dateCol],
          ...(cfg.kind !== 'plain' ? { exchangeRate: before.exchangeRate } : {}),
        });
      else if (linked)
        Object.assign(values, await fromLedger(tx, type, input.accountingRecordId!, id));
      else if (resubmit) {
        if (cfg.numberCol) values[cfg.numberCol] = before[cfg.numberCol]; // keeps its number
      } else {
        if (cfg.numberCol && !values[cfg.numberCol]) values[cfg.numberCol] = before[cfg.numberCol]; // keep the allocated number
        // A draft whose date moves into another month (debit note) or year (the others) takes
        // that period's next number, unless the user typed a number of their own.
        const newDate = values[cfg.dateCol] as string;
        if (
          cfg.numberCol &&
          cfg.allocate &&
          values[cfg.numberCol] === before[cfg.numberCol] &&
          numberPeriod(type, String(before[cfg.dateCol])) !== numberPeriod(type, newDate)
        )
          values[cfg.numberCol] = await cfg.allocate(tx, newDate, client.code);
      }
      // The document keeps its VAT percent while its date stays; a new date takes that date's
      // (as does a tax invoice whose own tax was taken off).
      if (hasVat(cfg) && values.vatRate === undefined) {
        const date = String(values[cfg.dateCol]);
        values.vatRate =
          date === String(before[cfg.dateCol]) && ownTaxPercent(type, before) === null
            ? (before.vatRate as string)
            : await vatRateOn(tx, date);
      }
      if (ownTaxPercent(type, values)) values.vatRate = ownTaxPercent(type, values);
      const t = totals(
        cfg.kind,
        input.lines,
        (values.exchangeRate as string | undefined) ?? null,
        cfg.vatOnFee,
        values.vatRate as string,
      );
      await tx
        .update(cfg.table)
        // Edited after it was issued: Bill to Clients marks it Revised.
        .set({ ...values, ...t.header, ...(issued ? { revisedAt: new Date() } : {}) } as never)
        .where(eq(col(cfg.table, 'id'), id));
      await tx.delete(cfg.lines).where(eq(col(cfg.lines, cfg.fk), id));
      await writeLines(tx, type, id, input, t.lines, values.vatRate as string);
      if (issued) await issuedToLedger(tx, cfg, await lockDoc(tx, type, id), req);
      if (isIssueDated(type) && input.accountingRecordId)
        await followSibling(tx, type, id, input.accountingRecordId, values, req);
      if (
        isIssueDated(type) &&
        !input.accountingRecordId &&
        String(values[cfg.dateCol]) !== String(before[cfg.dateCol])
      )
        await resequence(tx, req);
      // Back to accounting; the ledger keeps the last approved amounts until they approve it.
      if (resubmit)
        await tx
          .update(cfg.table)
          .set({
            reviewStatus: 'REVISION_REQUESTED',
            ...(type === 'record-summaries' ? { reviewNote: null } : {}),
          } as never)
          .where(eq(col(cfg.table, 'id'), id));
      await audit(
        tx,
        {
          action: 'UPDATE',
          entity: cfg.sqlTable,
          entityId: id,
          before,
          after: resubmit ? { ...input, reviewStatus: 'REVISION_REQUESTED' } : input,
        },
        req,
      );
    });
  } catch (err) {
    friendlyUnique(err, type);
  }
}

/** The shipment details a shipment's tax invoice, DIS and debit note all print the same. */
const SHIPMENT_FIELDS = [
  'pol',
  'pod',
  'containerNo',
  'containerSize',
  'volumeCbm',
  'grossWeightKg',
  'shipper',
  'consignee',
  'hbl',
  'pkgs',
  'pkgsUnit',
] as const;

/** A debit note's customer fields under their tax invoice / DIS names. */
const DN_CUSTOMER = { billTo: 'customerNameEn', address: 'customerAddress' } as const;
const CUSTOMER_FIELDS = ['customerNameEn', 'customerNameKm', 'customerAddress', 'customerVattin'];

/**
 * One of a shipment's tax invoice, DIS and debit note was saved: the other two (not cancelled
 * ones) take its customer and shipment details, so a fix is made once, not three times.
 */
async function followSibling(
  tx: Tx,
  source: IssueDatedType,
  sourceId: string,
  recordId: string,
  saved: Row,
  req: Request,
): Promise<void> {
  const ship = Object.fromEntries(
    SHIPMENT_FIELDS.filter((k) => saved[k] !== undefined).map((k) => [k, saved[k]]),
  );
  // The customer under the tax invoice / DIS names, whichever document it came from.
  const from: Row =
    source === 'debit-notes'
      ? Object.fromEntries(
          Object.entries(DN_CUSTOMER)
            .filter(([dn]) => saved[dn] !== undefined)
            .map(([dn, k]) => [k, saved[dn]]),
        )
      : Object.fromEntries(
          CUSTOMER_FIELDS.filter((k) => saved[k] !== undefined).map((k) => [k, saved[k]]),
        );
  const customer = (type: IssueDatedType): Row =>
    type === 'debit-notes'
      ? Object.fromEntries(
          Object.entries(DN_CUSTOMER)
            .filter(([, k]) => from[k] !== undefined)
            .map(([dn, k]) => [dn, from[k]]),
        )
      : from;
  for (const type of ISSUE_DATED) {
    const cfg = CONFIG[type];
    const set = { ...ship, ...customer(type) };
    if (!Object.keys(set).length) continue;
    const docs = (await tx
      .select()
      .from(cfg.table)
      .where(
        and(
          eq(col(cfg.table, 'accountingRecordId'), recordId),
          sql`${col(cfg.table, 'status')} <> 'VOID'`,
        ),
      )
      .for('update')) as Row[];
    for (const doc of docs) {
      if (doc.id === sourceId) continue;
      const changed = Object.fromEntries(
        Object.entries(set).filter(([k, v]) =>
          // 12.43 and 12.430 are the same weight / volume.
          k === 'volumeCbm' || k === 'grossWeightKg'
            ? (doc[k] == null ? null : Number(doc[k])) !==
              (v == null || v === '' ? null : Number(v))
            : String(doc[k] ?? '') !== String(v ?? ''),
        ),
      );
      if (!Object.keys(changed).length) continue;
      await tx
        .update(cfg.table)
        .set(changed as never)
        .where(eq(col(cfg.table, 'id'), doc.id as string));
      await audit(
        tx,
        {
          action: 'UPDATE',
          entity: cfg.sqlTable,
          entityId: doc.id as string,
          before: Object.fromEntries(Object.keys(changed).map((k) => [k, doc[k]])),
          after: changed,
          reason: `Follows its ${BILLING_LABEL[source].toLowerCase()}`,
        },
        req,
      );
    }
  }
}

/**
 * Issue: the document becomes final. For tax invoices, disbursements and debit notes the
 * linked ledger row takes this document's number and total, and net profit is recalculated.
 */
export async function issueDoc(type: BillingDocType, id: string, req: Request): Promise<void> {
  const cfg = CONFIG[type];
  await db.transaction(async (tx) => {
    const doc = await lockDoc(tx, type, id);
    if (doc.status !== 'DRAFT')
      throw conflict(
        `Only drafts can be issued; this one is ${doc.status === 'VOID' ? 'cancelled' : String(doc.status).toLowerCase()}`,
      );
    await tx
      .update(cfg.table)
      // A credit note accounting sent back comes back to them as Unchecked.
      .set(
        (type === 'credit-notes'
          ? { status: 'ISSUED', reviewStatus: 'UNCHECKED' }
          : type === 'record-summaries'
            ? // Submitted to accounting (Expense to Clients) to check.
              { status: 'ISSUED', reviewStatus: 'UNCHECKED', reviewNote: null }
            : { status: 'ISSUED' }) as never,
      )
      .where(eq(col(cfg.table, 'id'), id));
    // A credit note reaches the Monthly Ledger when accounting checks it, not on submission.
    if (type !== 'credit-notes') await issuedToLedger(tx, cfg, doc, req);
    // A DIS issued in a month before the declare month (the THC paid then) stays in that
    // month on its own row; the services follow the declare month.
    if (type === 'disbursements' && doc.accountingRecordId)
      await separateIfIssuedEarly(tx, doc.accountingRecordId as string, String(doc.disDate), req);
    await audit(
      tx,
      {
        action: 'UPDATE',
        entity: cfg.sqlTable,
        entityId: id,
        before: { status: doc.status },
        after: { status: 'ISSUED' },
      },
      req,
    );
  });
}

async function isAgencyRow(tx: Tx, recordId: string): Promise<boolean> {
  const [r] = await tx
    .select({ kind: accountingRecords.kind })
    .from(accountingRecords)
    .where(eq(accountingRecords.id, recordId));
  return r?.kind === 'AGENCY';
}

/** An issued document's number and total into its Monthly Ledger row (on issue, and on later edits). */
async function issuedToLedger(tx: Tx, cfg: Config, doc: Row, req: Request): Promise<void> {
  if (!cfg.ledger || !doc.accountingRecordId) return;
  const total = cfg.kind === 'tax' ? doc.subtotal : doc.total;
  // A submitted record summary decides the amounts; the document then only gives its number.
  const summary = await liveSummaryId(tx, doc.accountingRecordId as string);
  // An agency row's DIS bills the THC as paid: its total is the row's THC cost too.
  const agency = await isAgencyRow(tx, doc.accountingRecordId as string);
  await tx
    .update(accountingRecords)
    .set({
      ...(cfg.ledger.numberCol
        ? { [cfg.ledger.numberCol]: cfg.numberCol ? doc[cfg.numberCol] : null }
        : {}),
      ...(summary ? {} : { [cfg.ledger.totalCol]: total }),
      ...(agency && cfg.ledger.totalCol === 'disTotal' ? { thc: total } : {}),
      updatedById: req.auth!.userId,
    } as never)
    .where(eq(accountingRecords.id, doc.accountingRecordId as string));
  await recompute(tx, doc.accountingRecordId as string);
}

/**
 * The Monthly Ledger row a credit note or record summary belongs to, found through its declare
 * no. When the declaration has no ledger row yet, one is created (amounts 0) so the clear fee
 * or the summary's charges have a home.
 */
async function ledgerRowByDeclareNo(
  tx: Tx,
  doc: Row,
  req: Request,
  what = 'credit note',
): Promise<string> {
  const declareNo = String(doc.declareNo ?? '').trim();
  if (!declareNo)
    throw businessRule(`Enter the declare no. so the ${what} can go into the Monthly Ledger`);
  const [d] = await queryRows<{ id: string; clientId: string; recordId: string | null }>(
    tx,
    sql`
    SELECT d.id, s.client_id AS "clientId", a.id AS "recordId"
    FROM customs_declarations d JOIN shipments s ON s.id = d.shipment_id AND s.deleted_at IS NULL
    LEFT JOIN accounting_records a ON a.declaration_id = d.id AND a.kind = 'SERVICE'
    WHERE upper(d.declare_no) = upper(${declareNo})
    ORDER BY d.declare_date DESC LIMIT 1`,
  );
  if (!d) throw businessRule(`Declaration ${declareNo} was not found on any shipment`);
  if (d.clientId !== doc.clientId)
    throw businessRule(`Declaration ${declareNo} belongs to a different client`);
  return d.recordId ?? insertLedger(tx, ledgerInputSchema.parse({ declarationId: d.id }), req);
}

/**
 * The Monthly Ledger row of a record summary approved before its declare no. is known: its
 * shipment's (the one it was made for, else the client's one shipment with its BL / HAWB no.).
 * A declaration that has its number meanwhile is used as it is (`declareNo` returned for the
 * summary); otherwise the row opens on the shipment's pending declaration, made on the
 * summary's date when there is none. Customs' number goes on that declaration later (on the
 * summary or on the shipping plan).
 */
async function pendingLedgerRow(
  tx: Tx,
  doc: Row,
  req: Request,
): Promise<{ recordId: string; declareNo: string | null }> {
  const noShipment = businessRule(
    'This record summary is not linked to a shipping plan: enter the declare no. to approve it',
  );
  if (!doc.summaryDate) throw businessRule('Enter the date before approving the record summary');
  let shipmentId = doc.shipmentId as string | null;
  if (!shipmentId && String(doc.blNo ?? '').trim()) {
    const hits = await queryRows<{ id: string }>(
      tx,
      sql`SELECT id FROM shipments WHERE client_id = ${doc.clientId as string} AND deleted_at IS NULL
            AND upper(btrim(hbl_no)) = upper(btrim(${doc.blNo as string})) LIMIT 2`,
    );
    if (hits.length === 1) shipmentId = hits[0]!.id;
  }
  if (!shipmentId) throw noShipment;
  const [ship] = await queryRows<{ clientId: string }>(
    tx,
    sql`SELECT client_id AS "clientId" FROM shipments WHERE id = ${shipmentId} AND deleted_at IS NULL`,
  );
  if (!ship) throw noShipment;
  if (ship.clientId !== doc.clientId)
    throw businessRule("The record summary's shipping plan belongs to a different client");
  const decls = await queryRows<{ id: string; declareNo: string | null; recordId: string | null }>(
    tx,
    sql`SELECT d.id, d.declare_no AS "declareNo", a.id AS "recordId"
        FROM customs_declarations d
        LEFT JOIN accounting_records a ON a.declaration_id = d.id AND a.kind = 'SERVICE'
        WHERE d.shipment_id = ${shipmentId} AND d.deleted_at IS NULL
        ORDER BY d.declare_date, d.id`,
  );
  const numbered = decls.filter((d) => d.declareNo);
  if (numbered.length > 1)
    throw businessRule('The shipment has more than one declaration: enter the declare no.');
  if (numbered.length === 1) {
    const declareNo = numbered[0]!.declareNo!;
    return {
      recordId: await ledgerRowByDeclareNo(tx, { ...doc, declareNo }, req, 'record summary'),
      declareNo,
    };
  }
  const pending = decls[0];
  if (pending?.recordId) return { recordId: pending.recordId, declareNo: null };
  let declarationId = pending?.id;
  if (!declarationId) {
    const [made] = await tx
      .insert(customsDeclarations)
      .values({
        shipmentId,
        declareNo: null,
        declareDate: String(doc.summaryDate),
        portId: (doc.portId as string | null) ?? null,
        createdById: req.auth!.userId,
      })
      .returning({ id: customsDeclarations.id });
    declarationId = made!.id;
  }
  const recordId = await insertLedger(tx, ledgerInputSchema.parse({ declarationId }), req, {
    pending: true,
  });
  await tx
    .update(recordSummaries)
    .set({ shipmentId })
    .where(eq(recordSummaries.id, doc.id as string));
  return { recordId, declareNo: null };
}

/** Undo what issuing wrote into the Monthly Ledger row (if that row still shows this document). */
/**
 * The shipment's checked record summary, which decides its INV, THC, REIM and DN. One being
 * revised (Request Revise) still counts: the ledger keeps its approved amounts meanwhile.
 */
async function liveSummaryId(tx: Tx, recordId: string): Promise<string | null> {
  const [r] = await tx
    .select({ id: recordSummaries.id })
    .from(recordSummaries)
    .where(
      and(
        eq(recordSummaries.accountingRecordId, recordId),
        eq(recordSummaries.status, 'ISSUED'),
        inArray(recordSummaries.reviewStatus, ['CHECKED', 'REVISION_REQUESTED']),
      ),
    )
    .limit(1);
  return r?.id ?? null;
}

/**
 * Checked in Expense to Clients: the record summary's lines fill the ledger row ("Accountant (Monthly)
 * data flow"): INV = the processing fee before VAT, DIS / REIM = the receipt lines, DN = the rest,
 * THC = the THC / HBL fee.
 */
async function summaryToLedger(
  tx: Tx,
  summaryId: string,
  recordId: string,
  req: Request,
): Promise<void> {
  const userId = req.auth!.userId;
  const lines = await tx
    .select({
      description: recordSummaryLines.description,
      mark: recordSummaryLines.mark,
      ledgerType: recordSummaryLines.ledgerType,
      qty: recordSummaryLines.qty,
      unitPrice: recordSummaryLines.unitPrice,
    })
    .from(recordSummaryLines)
    .where(eq(recordSummaryLines.recordSummaryId, summaryId));
  // The Invoice/THC summary billed first: a DIS of its own, no tax invoice or debit note.
  if (await isAgencyRow(tx, recordId)) {
    await agencySummaryToLedger(tx, recordId, lines, req);
    return datesToMonthEnd(tx, recordId, req);
  }
  // The agency invoice / THC paid in another month than the declaration is billed on a DIS
  // of its own in that month; the services' INV / DIS / DN leave it out.
  const thcLines = lines.filter((l) => isThcLine(l.description));
  const apart = await syncAgencyLine(tx, recordId, recordSummaryLedger(thcLines).thc, req);
  const t = recordSummaryLedger(apart ? lines.filter((l) => !isThcLine(l.description)) : lines);
  await tx
    .update(accountingRecords)
    .set({
      invRevenue: toMoneyString(t.invRevenue),
      thc: toMoneyString(t.thc),
      disTotal: toMoneyString(t.disTotal),
      dnTotal: toMoneyString(t.dnTotal),
      updatedById: userId,
    })
    .where(eq(accountingRecords.id, recordId));
  await recompute(tx, recordId);
  // No processing fee means no tax invoice, so no INV number; no DIS / DN charges, no DIS / DN
  // number (e.g. the THC billed in another month leaves the services no disbursement).
  await syncInvoiceNumber(tx, recordId, req);
  await syncDisbursementNumber(tx, recordId, req);
  await syncDebitNoteNumber(tx, recordId, req);
  await datesToMonthEnd(tx, recordId, req);
}

/**
 * A shipment billed without a tax invoice (its checked summary has no processing fee: a DIS
 * only, or a DIS + DN; an agency / THC DIS) from MONTH_END_FROM on: its ledger entry and its
 * live DIS and debit note are dated the last working day (Mon–Fri) of its ledger month, at
 * that day's rate, so they are numbered after the month's invoiced shipments.
 */
async function datesToMonthEnd(tx: Tx, recordId: string, req: Request): Promise<void> {
  const [rec] = await queryRows<{
    invDate: string;
    ledgerDate: string;
    invoiced: boolean;
  }>(
    tx,
    sql`SELECT to_char(a.inv_date, 'YYYY-MM-DD') AS "invDate",
               to_char(${LEDGER_DATE}, 'YYYY-MM-DD') AS "ledgerDate",
               (a.inv_revenue <> 0 OR EXISTS (SELECT 1 FROM tax_invoices t
                  WHERE t.accounting_record_id = a.id AND t.status <> 'VOID')) AS invoiced
        FROM accounting_records a WHERE a.id = ${recordId}`,
  );
  if (!rec || rec.invoiced || rec.ledgerDate < MONTH_END_FROM) return;
  const date = lastWeekdayOfMonth(rec.ledgerDate);
  if (date === rec.invDate) return;
  const reason = `No tax invoice: dated the last working day of ${date.slice(0, 7)}`;
  const rate = await rateOn(tx, date);
  const vatRate = await vatRateOn(tx, date);
  await tx
    .update(accountingRecords)
    .set({ invDate: date, exchangeRate: rate, vatRate, updatedById: req.auth?.userId ?? null })
    .where(eq(accountingRecords.id, recordId));
  await recompute(tx, recordId);
  await audit(
    tx,
    {
      action: 'UPDATE',
      entity: 'accounting_record',
      entityId: recordId,
      before: { invDate: rec.invDate },
      after: { invDate: date, exchangeRate: rate },
      reason,
    },
    req,
  );
  for (const type of ['disbursements', 'debit-notes'] as const) {
    const cfg = CONFIG[type];
    const docs = (await tx
      .select()
      .from(cfg.table)
      .where(
        and(
          eq(col(cfg.table, 'accountingRecordId'), recordId),
          inArray(col(cfg.table, 'status'), ['DRAFT', 'ISSUED']),
        ),
      )) as Row[];
    for (const d of docs) {
      if (d[cfg.dateCol] === date) continue;
      const set: Row = {
        [cfg.dateCol]: date,
        ...(cfg.kind !== 'plain' ? { exchangeRate: rate } : {}),
      };
      await tx
        .update(cfg.table)
        .set(set as never)
        .where(eq(col(cfg.table, 'id'), d.id as string));
      if (cfg.kind !== 'plain' && String(d.exchangeRate) !== String(rate))
        await retotal(tx, type, d.id as string, rate, vatRate);
      await audit(
        tx,
        {
          action: 'UPDATE',
          entity: cfg.sqlTable,
          entityId: d.id as string,
          before: { date: d[cfg.dateCol] },
          after: set,
          reason,
        },
        req,
      );
    }
  }
  // Its new date puts it after the month's invoiced shipments in the DIS / DN runs.
  await resequence(tx, req);
}

/** A checked record summary unchecked, revised or cancelled: the amounts go back to the issued documents'. */
async function summaryOutOfLedger(tx: Tx, recordId: string): Promise<void> {
  if (await liveSummaryId(tx, recordId)) return;
  const issued = (table: string, total: string) =>
    sql.raw(
      `coalesce((SELECT sum(${total}) FROM ${table} WHERE accounting_record_id = accounting_records.id AND status = 'ISSUED'), 0)`,
    );
  await tx
    .update(accountingRecords)
    .set({
      invRevenue: sql`${issued('tax_invoices', 'subtotal')}`,
      disTotal: sql`${issued('disbursements', 'total')}`,
      dnTotal: sql`${issued('debit_notes', 'total')}`,
      thc: '0',
    })
    .where(eq(accountingRecords.id, recordId));
  await recompute(tx, recordId);
}

async function takeOutOfLedger(tx: Tx, cfg: Config, doc: Row): Promise<void> {
  if (!cfg.ledger || !doc.accountingRecordId) return;
  const [r] = await tx
    .select()
    .from(accountingRecords)
    .where(eq(accountingRecords.id, doc.accountingRecordId as string));
  const numberCol = cfg.ledger.numberCol;
  const stillOurs = numberCol
    ? !!cfg.numberCol && r?.[numberCol] === doc[cfg.numberCol]
    : Number(r?.[cfg.ledger.totalCol]) === Number(doc.total);
  if (!r || !stillOurs) return;
  // With a submitted record summary, the amount is the summary's: only the number goes.
  const keepTotal = !!(await liveSummaryId(tx, r.id));
  // A credit note has no ledger number, so with the total kept there is nothing to clear.
  if (!numberCol && keepTotal) return;
  await tx
    .update(accountingRecords)
    .set({
      ...(numberCol ? { [numberCol]: null } : {}),
      ...(keepTotal ? {} : { [cfg.ledger.totalCol]: '0' }),
      ...(r.kind === 'AGENCY' && cfg.ledger.totalCol === 'disTotal' ? { thc: '0' } : {}),
    } as never)
    .where(eq(accountingRecords.id, r.id));
  await recompute(tx, r.id);
}

/**
 * A credit note's Clear Fee out of its Monthly Ledger row. Under revision (Request Revise) the
 * row still holds the last approved fee, no longer the note's total, so it goes by status.
 */
async function creditNoteOutOfLedger(tx: Tx, doc: Row): Promise<void> {
  if (doc.reviewStatus !== 'REVISION_REQUESTED' || !doc.accountingRecordId)
    return takeOutOfLedger(tx, CONFIG['credit-notes'], doc);
  await tx
    .update(accountingRecords)
    .set({ clearFee: '0' })
    .where(eq(accountingRecords.id, doc.accountingRecordId as string));
  await recompute(tx, doc.accountingRecordId as string);
}

/**
 * Cancel (void): keeps the document and its number (never reused) and takes it back out of
 * the ledger; a shipment's entry then takes the next number for a replacement document.
 */
export async function voidDoc(
  type: BillingDocType,
  id: string,
  reason: string,
  req: Request,
): Promise<void> {
  const cfg = CONFIG[type];
  await db.transaction(async (tx) => {
    const doc = await lockDoc(tx, type, id);
    if (doc.status === 'VOID') throw conflict('Already cancelled');
    await tx
      .update(cfg.table)
      .set({ status: 'VOID' } as never)
      .where(eq(col(cfg.table, 'id'), id));
    if (doc.status === 'ISSUED')
      await (type === 'credit-notes'
        ? creditNoteOutOfLedger(tx, doc)
        : takeOutOfLedger(tx, cfg, doc));
    if (
      type === 'record-summaries' &&
      (doc.reviewStatus === 'CHECKED' || doc.reviewStatus === 'REVISION_REQUESTED') &&
      doc.accountingRecordId
    )
      await summaryOutOfLedger(tx, doc.accountingRecordId as string);
    // The cancelled document keeps its number, so the shipment takes the next one.
    if (isIssueDated(type) && doc.accountingRecordId) {
      const field = LEDGER_FIELD[KIND[type]];
      await tx
        .update(accountingRecords)
        .set({ [field]: null } as never)
        .where(
          and(
            eq(accountingRecords.id, doc.accountingRecordId as string),
            eq(accountingRecords[field], String(doc[cfg.numberCol!])),
          ),
        );
      await assignNumbers(tx, doc.accountingRecordId as string, req, [KIND[type]]);
      await resequence(tx, req);
    }
    await audit(
      tx,
      {
        action: 'UPDATE',
        entity: cfg.sqlTable,
        entityId: id,
        before: { status: doc.status },
        after: { status: 'VOID' },
        reason,
      },
      req,
    );
  });
}

/**
 * Restore a cancelled tax invoice, DIS or debit note: it goes back to what it was before it
 * was cancelled (issued, or a draft) with its own number. A shipment's document goes back
 * into its Monthly Ledger entry, which gives up the number it took meanwhile; refused while
 * the shipment has another live document of that type. The runs are then put back in order.
 */
export async function restoreDoc(
  type: IssueDatedType,
  id: string,
  reason: string,
  req: Request,
): Promise<void> {
  const cfg = CONFIG[type];
  const label = BILLING_LABEL[type].toLowerCase();
  await db.transaction(async (tx) => {
    const doc = await lockDoc(tx, type, id);
    if (doc.status !== 'VOID') throw conflict(`Only a cancelled ${label} can be restored`);
    const number = String(doc[cfg.numberCol!] ?? '');
    if (!number) throw businessRule(`This ${label} has no number to restore`);
    // Its status before it was cancelled, from the audit history (issued when unknown).
    const [was] = await queryRows<{ status: string | null }>(
      tx,
      sql`SELECT before->>'status' AS status FROM audit_log
          WHERE entity = ${cfg.sqlTable} AND entity_id = ${id} AND after->>'status' = 'VOID'
          ORDER BY at DESC, id DESC LIMIT 1`,
    );
    const status = was?.status === 'DRAFT' ? 'DRAFT' : 'ISSUED';
    const recordId = (doc.accountingRecordId as string | null) ?? null;

    if (recordId) {
      const [other] = await queryRows<{ number: string | null }>(
        tx,
        sql`SELECT ${sql.raw(cfg.numberSql!)} AS number FROM ${sql.raw(cfg.sqlTable)}
            WHERE accounting_record_id = ${recordId} AND status <> 'VOID' AND id <> ${id} LIMIT 1`,
      );
      if (other)
        throw conflict(
          `The shipment already has ${label} ${other.number ?? '(draft)'}: cancel it first to restore this one`,
        );
      // The entry takes its old number back; the one it was given meanwhile is freed, and
      // the runs close up below.
      const field = LEDGER_NUMBER_COL[KIND[type]];
      await tx.execute(sql`
        UPDATE accounting_records SET ${sql.raw(field)} = ${number}, updated_by_id = ${req.auth!.userId}
        WHERE id = ${recordId}`);
    }

    await tx
      .update(cfg.table)
      .set({ status } as never)
      .where(eq(col(cfg.table, 'id'), id));
    if (status === 'ISSUED') {
      await issuedToLedger(tx, cfg, doc, req);
      if (type === 'disbursements' && recordId)
        await separateIfIssuedEarly(tx, recordId, String(doc.disDate), req);
    }
    await resequence(tx, req);
    await audit(
      tx,
      {
        action: 'UPDATE',
        entity: cfg.sqlTable,
        entityId: id,
        before: { status: 'VOID' },
        after: { status, restored: true },
        reason,
      },
      req,
    );
  });
}

/**
 * Leave a tax invoice, DIS or debit note off its client's month statement, or put it back.
 * Only the statement changes: the document, its number and the Monthly Ledger stay as they are.
 */
export async function setStatementExcluded(
  type: IssueDatedType,
  id: string,
  excluded: boolean,
  req: Request,
): Promise<void> {
  const cfg = CONFIG[type];
  await db.transaction(async (tx) => {
    const doc = await lockDoc(tx, type, id);
    if (doc.status === 'VOID')
      throw conflict('A cancelled document is not on the statement already');
    const was = doc.excludedFromStatementAt != null;
    if (was === excluded) return;
    await tx
      .update(cfg.table)
      .set({ excludedFromStatementAt: excluded ? new Date() : null } as never)
      .where(eq(col(cfg.table, 'id'), id));
    await audit(
      tx,
      {
        action: 'UPDATE',
        entity: cfg.sqlTable,
        entityId: id,
        before: { excludedFromStatement: was },
        after: { excludedFromStatement: excluded },
        reason: excluded ? 'Excluded from the statement' : 'Included in the statement again',
      },
      req,
    );
  });
}

/**
 * Carry a client's tax invoices, DIS and debit notes onto a later month's account statement
 * (one forgotten in August billed on November's), or (month null) back onto their own
 * month's. A carried document leaves its own month's statement; the document, its number and
 * the Monthly Ledger stay as they are. Carrying one left off its statement puts it back on.
 */
export async function setStatementMonth(
  clientId: string,
  month: string | null,
  list: { type: IssueDatedType; id: string; manual?: boolean }[],
  req: Request,
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const { type, id, manual } of list) {
      if (manual) {
        await carryTypedNumber(tx, clientId, month, type, id, req);
        continue;
      }
      const cfg = CONFIG[type];
      const doc = await lockDoc(tx, type, id);
      const name = `${BILLING_LABEL[type]} ${(doc[cfg.numberCol!] as string | null) ?? 'draft'}`;
      if (doc.clientId !== clientId) throw notFound(BILLING_LABEL[type]);
      if (doc.status === 'VOID') throw conflict(`${name} is cancelled`);
      const [{ home } = { home: '' }] = await queryRows<{ home: string }>(
        tx,
        sql`SELECT to_char(CASE WHEN a.id IS NOT NULL THEN ${LEDGER_DATE} ELSE t.${sql.raw(cfg.dateSql)} END, 'YYYY-MM') AS home
            FROM ${sql.raw(cfg.sqlTable)} t LEFT JOIN accounting_records a ON a.id = t.accounting_record_id
            WHERE t.id = ${id}`,
      );
      if (month && month <= home)
        throw businessRule(`${name} belongs to ${home}: it can only be carried to a later month`);
      const before = (doc.statementMonth as string | null)?.slice(0, 7) ?? null;
      if (before === month) continue;
      await tx
        .update(cfg.table)
        .set({
          statementMonth: month ? `${month}-01` : null,
          ...(month ? { excludedFromStatementAt: null } : {}),
        } as never)
        .where(eq(col(cfg.table, 'id'), id));
      await audit(
        tx,
        {
          action: 'UPDATE',
          entity: cfg.sqlTable,
          entityId: id,
          before: { statementMonth: before },
          after: { statementMonth: month },
          reason: month
            ? `Carried from the ${home} statement to the ${month} statement`
            : `Back on its own (${home}) statement`,
        },
        req,
      );
    }
  });
}

/** A number typed in the Monthly Ledger (no document here) onto another month's statement. */
async function carryTypedNumber(
  tx: Tx,
  clientId: string,
  month: string | null,
  type: IssueDatedType,
  recordId: string,
  req: Request,
): Promise<void> {
  const kind = KIND[type];
  const no = { INV: 'inv_no', DIS: 'dis_no', DN: 'dn_no' }[kind];
  const at = { INV: 'inv_statement_month', DIS: 'dis_statement_month', DN: 'dn_statement_month' }[
    kind
  ];
  const [r] = await queryRows<{ number: string | null; home: string; before: string | null }>(
    tx,
    sql`SELECT a.${sql.raw(no)} AS number, to_char(${LEDGER_DATE}, 'YYYY-MM') AS home,
               to_char(a.${sql.raw(at)}, 'YYYY-MM') AS before
        FROM accounting_records a WHERE a.id = ${recordId} AND a.client_id = ${clientId} FOR UPDATE`,
  );
  if (!r?.number) throw notFound(BILLING_LABEL[type]);
  const name = `${BILLING_LABEL[type]} ${r.number}`;
  if (month && month <= r.home)
    throw businessRule(`${name} belongs to ${r.home}: it can only be carried to a later month`);
  if (r.before === month) return;
  await tx.execute(
    sql`UPDATE accounting_records SET ${sql.raw(at)} = ${month ? `${month}-01` : null}::date
        WHERE id = ${recordId}`,
  );
  await audit(
    tx,
    {
      action: 'UPDATE',
      entity: 'accounting_record',
      entityId: recordId,
      before: { [`${kind} statement month`]: r.before },
      after: { [`${kind} statement month`]: month },
      reason: month
        ? `${name} (typed in the ledger) carried from the ${r.home} statement to the ${month} statement`
        : `${name} (typed in the ledger) back on its own (${r.home}) statement`,
    },
    req,
  );
}

/** The three documents dated from the clearance date and correctable once issued. */
const ISSUE_DATED = ['tax-invoices', 'disbursements', 'debit-notes'] as const;
export type IssueDatedType = (typeof ISSUE_DATED)[number];
export const isIssueDated = (type: BillingDocType): type is IssueDatedType =>
  (ISSUE_DATED as readonly string[]).includes(type);

/**
 * A declaration's clearance (declare) date changed. While none of its tax invoice, DIS and
 * debit note is issued, its Monthly Ledger entry moves to the new issue date (the next
 * working day) and that day's rate; a number whose period changes (a debit note's issue
 * month, an INV or DIS year) is given back and the period's next one taken. Drafts follow the
 * entry. Once one document is issued, the dates and numbers stay as they are.
 */
export async function applyClearanceDate(
  tx: Tx,
  declarationId: string,
  oldDeclareDate: string,
  req: Request,
): Promise<void> {
  const [rec] = await queryRows<{
    id: string;
    declareDate: string;
    declareNo: string;
    invDate: string;
    code: string;
    invNo: string | null;
    disNo: string | null;
    dnNo: string | null;
  }>(
    tx,
    sql`SELECT a.id, to_char(d.declare_date, 'YYYY-MM-DD') AS "declareDate", d.declare_no AS "declareNo",
               to_char(a.inv_date, 'YYYY-MM-DD') AS "invDate", c.code,
               a.inv_no AS "invNo", a.dis_no AS "disNo", a.dn_no AS "dnNo"
        FROM accounting_records a JOIN customs_declarations d ON d.id = a.declaration_id
        JOIN clients c ON c.id = a.client_id WHERE a.declaration_id = ${declarationId} AND a.kind = 'SERVICE'`,
  );
  if (!rec) return;
  const [{ issued } = { issued: 0 }] = await queryRows<{ issued: number }>(
    tx,
    sql`SELECT ((SELECT count(*) FROM tax_invoices WHERE accounting_record_id = ${rec.id} AND status = 'ISSUED')
              + (SELECT count(*) FROM disbursements WHERE accounting_record_id = ${rec.id} AND status = 'ISSUED')
              + (SELECT count(*) FROM debit_notes WHERE accounting_record_id = ${rec.id} AND status = 'ISSUED'))::int AS issued`,
  );
  if (issued) return;
  const date = await issueDateFor(tx, rec.declareDate);
  const before = { ledgerDate: serviceLedgerDate(oldDeclareDate, rec.invDate) };
  const after = { ledgerDate: serviceLedgerDate(rec.declareDate, date) };
  await lockNumbering(tx);
  // Numbers whose period changes come off the entry, then the new period's are taken.
  const moved = ISSUE_DATED.map((type) => KIND[type]).filter((kind) => {
    const n = rec[LEDGER_FIELD[kind]];
    return (
      !!n &&
      periodOf(kind, periodDate(kind, before), rec.code).key !==
        periodOf(kind, periodDate(kind, after), rec.code).key
    );
  });
  if (date === rec.invDate && !moved.length) return;
  const reason = `Declaration date changed to ${rec.declareDate}`;
  const rate = await rateOn(tx, date);
  const vatRate = await vatRateOn(tx, date);
  await tx
    .update(accountingRecords)
    .set({
      invDate: date,
      exchangeRate: rate,
      vatRate,
      ...Object.fromEntries(moved.map((k) => [LEDGER_FIELD[k], null])),
      updatedById: req.auth?.userId ?? null,
    })
    .where(eq(accountingRecords.id, rec.id));
  await recompute(tx, rec.id);
  const assigned = moved.length ? await assignNumbers(tx, rec.id, req, moved) : null;
  await audit(
    tx,
    {
      action: 'UPDATE',
      entity: 'accounting_record',
      entityId: rec.id,
      before: { invDate: rec.invDate, invNo: rec.invNo, disNo: rec.disNo, dnNo: rec.dnNo },
      after: {
        invDate: date,
        exchangeRate: rate,
        ...Object.fromEntries(
          (assigned?.numbers ?? []).map((n) => [LEDGER_FIELD[n.kind], n.number]),
        ),
      },
      reason,
    },
    req,
  );
  for (const type of ISSUE_DATED) {
    const cfg = CONFIG[type];
    const kind = KIND[type];
    const number = assigned?.numbers.find((n) => n.kind === kind)?.number;
    const drafts = (await tx
      .select()
      .from(cfg.table)
      .where(
        and(
          eq(col(cfg.table, 'accountingRecordId'), rec.id),
          eq(col(cfg.table, 'status'), 'DRAFT'),
        ),
      )) as Row[];
    for (const d of drafts) {
      // A tax invoice with a tax of its own keeps its percent.
      const followsVat = hasVat(cfg) && ownTaxPercent(type, d) === null;
      const set: Row = {
        [cfg.dateCol]: date,
        ...(cfg.kind !== 'plain' ? { exchangeRate: rate } : {}),
        ...(followsVat ? { vatRate } : {}),
        ...(number ? { [cfg.numberCol!]: number } : {}),
      };
      await tx
        .update(cfg.table)
        .set(set as never)
        .where(eq(col(cfg.table, 'id'), d.id as string));
      // Moved past a VAT change: the draft's amounts follow its new percent.
      if (followsVat && Number(d.vatRate) !== Number(vatRate))
        await retotal(tx, type, d.id as string, rate, vatRate);
      await audit(
        tx,
        {
          action: 'UPDATE',
          entity: cfg.sqlTable,
          entityId: d.id as string,
          before: { date: d[cfg.dateCol], number: d[cfg.numberCol!] },
          after: set,
          reason,
        },
        req,
      );
    }
    // The old number is free once neither the entry nor a draft carries it.
    const old = rec[LEDGER_FIELD[kind]];
    if (number && old)
      await releaseNumber(
        tx,
        kind,
        old,
        periodDate(kind, before),
        rec.code,
        rec.declareNo,
        req.auth?.userId ?? null,
      );
  }
  // The new date may put the shipment before or after others in its runs.
  await resequence(tx, req);
}

/** Recalculate a saved document's line and header totals at the given rates. */
async function retotal(
  tx: Tx,
  type: BillingDocType,
  id: string,
  rate: string | null,
  vatRate: string,
): Promise<void> {
  const cfg = CONFIG[type];
  const lines = (await tx
    .select()
    .from(cfg.lines)
    .where(eq(col(cfg.lines, cfg.fk), id))
    .orderBy(asc(col(cfg.lines, 'lineNo')))) as Row[];
  const t = totals(cfg.kind, lines as Input['lines'], rate, cfg.vatOnFee, vatRate);
  await tx
    .update(cfg.table)
    .set(t.header as never)
    .where(eq(col(cfg.table, 'id'), id));
  for (const [i, l] of lines.entries())
    await tx
      .update(cfg.lines)
      .set(t.lines[i] as never)
      .where(eq(col(cfg.lines, 'id'), l.id as string));
}

/**
 * Settings → Exchange rates changed (added, corrected, imported, synced or deleted) on the
 * given effective dates: every Monthly Ledger entry and live (draft or issued) tax invoice /
 * DIS dated from each of those dates up to the next dated rate takes the rate now in force on
 * its own date, and the documents' KHR totals are recalculated. Void documents keep theirs.
 */
export async function refreshExchangeRates(
  tx: Tx,
  effectiveDates: string[],
  userId: string | null,
): Promise<{ ledger: number; documents: number }> {
  const dates = [...new Set(effectiveDates.filter(Boolean))];
  if (!dates.length) return { ledger: 0, documents: 0 };
  // Each date's span: from it to the next rate's date (after the change), open-ended if none.
  const spans: { from: string; to: string | null }[] = [];
  for (const d of dates) {
    const [next] = await queryRows<{ d: string }>(
      tx,
      sql`SELECT to_char(effective_date, 'YYYY-MM-DD') AS d FROM exchange_rates
          WHERE effective_date > ${d}::date ORDER BY effective_date LIMIT 1`,
    );
    spans.push({ from: d, to: next?.d ?? null });
  }
  const inSpans = (dateSql: string) =>
    sql.join(
      spans.map((s) =>
        s.to
          ? sql`(${sql.raw(dateSql)} >= ${s.from}::date AND ${sql.raw(dateSql)} < ${s.to}::date)`
          : sql`${sql.raw(dateSql)} >= ${s.from}::date`,
      ),
      sql` OR `,
    );
  const rates = new Map<string, string>();
  const rateFor = async (date: string) => {
    if (!rates.has(date)) rates.set(date, await rateOn(tx, date));
    return rates.get(date)!;
  };

  let ledger = 0;
  const entries = await queryRows<{ id: string; date: string; rate: string }>(
    tx,
    sql`SELECT id, to_char(inv_date, 'YYYY-MM-DD') AS date, exchange_rate::text AS rate
        FROM accounting_records WHERE ${inSpans('inv_date')}`,
  );
  for (const e of entries) {
    const rate = await rateFor(e.date);
    if (Number(rate) === Number(e.rate)) continue;
    await tx
      .update(accountingRecords)
      .set({ exchangeRate: rate })
      .where(eq(accountingRecords.id, e.id));
    ledger++;
  }

  let documents = 0;
  for (const type of ['tax-invoices', 'disbursements'] as const) {
    const cfg = CONFIG[type];
    const docs = await queryRows<{
      id: string;
      date: string;
      rate: string;
      vatRate: string | null;
    }>(
      tx,
      sql`SELECT id, to_char(${sql.raw(cfg.dateSql)}, 'YYYY-MM-DD') AS date,
                 exchange_rate::text AS rate,
                 ${hasVat(cfg) ? sql`vat_rate::text` : sql`NULL`} AS "vatRate"
          FROM ${sql.raw(cfg.sqlTable)}
          WHERE status <> 'VOID' AND (${inSpans(cfg.dateSql)})`,
    );
    for (const d of docs) {
      const rate = await rateFor(d.date);
      if (Number(rate) === Number(d.rate)) continue;
      await tx
        .update(cfg.table)
        .set({ exchangeRate: rate } as never)
        .where(eq(col(cfg.table, 'id'), d.id));
      await retotal(tx, type, d.id, rate, d.vatRate ?? String(DEFAULT_VAT_PERCENT));
      documents++;
    }
  }
  if (ledger || documents)
    await audit(tx, {
      action: 'UPDATE',
      entity: 'exchange_rate',
      entityId: null,
      after: { refreshed: { from: dates, ledger, documents } },
      reason: 'Exchange rate changed: entries and documents on those dates follow it',
      userId,
    });
  return { ledger, documents };
}

/**
 * An authorised correction of an issued tax invoice, DIS or debit note: its number and/or
 * issue date, with a reason kept in the audit history. The Monthly Ledger entry follows a new
 * number when it still shows the old one. Numbers stay unique (per year for DIS).
 */
export async function correctIssuedDoc(
  type: IssueDatedType,
  id: string,
  input: {
    number?: string | undefined;
    date?: string | undefined;
    reason: string;
    /** The number belongs to another issued document of this type: exchange the two numbers. */
    swap?: boolean | undefined;
  },
  req: Request,
): Promise<void> {
  const cfg = CONFIG[type];
  const numberCol = cfg.numberCol!;
  const ledgerCol = cfg.ledger?.numberCol;
  const userId = req.auth!.userId;
  /** Set a document's number, and its Monthly Ledger entry's when that still shows `from`. */
  const renumber = async (tx: Tx, doc: Row, from: string, to: string) => {
    await tx
      .update(cfg.table)
      .set({ [numberCol]: to } as never)
      .where(eq(col(cfg.table, 'id'), doc.id as string));
    if (ledgerCol && doc.accountingRecordId)
      await tx
        .update(accountingRecords)
        .set({ [ledgerCol]: to, updatedById: userId } as never)
        .where(
          and(
            eq(accountingRecords.id, doc.accountingRecordId as string),
            eq(accountingRecords[ledgerCol], from),
          ),
        );
  };
  try {
    await db.transaction(async (tx) => {
      const doc = await lockDoc(tx, type, id);
      if (doc.status !== 'ISSUED')
        throw conflict(
          doc.status === 'DRAFT'
            ? 'This is a draft: change its number or date in the editor and save'
            : 'A cancelled document cannot be corrected',
        );
      const oldNumber = String(doc[numberCol]);
      const oldDate = String(doc[cfg.dateCol]);
      const number = input.number?.trim().toUpperCase() || oldNumber;
      const date = input.date || oldDate;
      if (number === oldNumber && date === oldDate)
        throw businessRule('Change the number or the date, or close without correcting');
      const label = BILLING_LABEL[type].toLowerCase();

      // A swap: the document holding the number (DIS: in the same year) gets this one's.
      // It is parked on a placeholder first, as numbers are unique at every step.
      let partner: Row | null = null;
      if (input.swap && number !== oldNumber) {
        const sameYear = type === 'disbursements' ? date.slice(0, 4) : null;
        const [hit] = await queryRows<{ id: string }>(
          tx,
          sql`SELECT id FROM ${sql.raw(cfg.sqlTable)}
              WHERE upper(${sql.raw(cfg.numberSql!)}) = ${number} AND id <> ${id}
                ${sameYear ? sql`AND extract(year from ${sql.raw(cfg.dateSql)}) = ${Number(sameYear)}` : sql``}
              LIMIT 1`,
        );
        if (!hit)
          throw businessRule(`No other ${label} has number ${number}: nothing to swap with`);
        partner = await lockDoc(tx, type, hit.id);
        if (partner.status !== 'ISSUED')
          throw conflict(
            `${number} is on a ${partner.status === 'DRAFT' ? 'draft' : 'cancelled'} ${label}: only two issued ones can swap numbers`,
          );
        if (
          type === 'disbursements' &&
          String(partner[cfg.dateCol]).slice(0, 4) !== oldDate.slice(0, 4)
        )
          throw businessRule('DIS numbers run per year: only two from the same year can swap');
        await renumber(tx, partner, number, `${number}~SWAP`);
      }

      await tx
        .update(cfg.table)
        .set({ [numberCol]: number, [cfg.dateCol]: date } as never)
        .where(eq(col(cfg.table, 'id'), id));
      if (ledgerCol && doc.accountingRecordId && number !== oldNumber)
        await tx
          .update(accountingRecords)
          .set({ [ledgerCol]: number, updatedById: userId } as never)
          .where(
            and(
              eq(accountingRecords.id, doc.accountingRecordId as string),
              eq(accountingRecords[ledgerCol], oldNumber),
            ),
          );

      if (partner) {
        await renumber(tx, partner, `${number}~SWAP`, oldNumber);
        await audit(
          tx,
          {
            action: 'UPDATE',
            entity: cfg.sqlTable,
            entityId: partner.id as string,
            before: { number },
            after: { number: oldNumber, correction: true, swappedWith: id },
            reason: `Swapped numbers with ${oldNumber}: ${input.reason}`,
          },
          req,
        );
      }
      // A corrected date within the same year: the shipment's Monthly Ledger INV date follows
      // (it orders the numbers), and the runs are put back in date order. A typed number is
      // left as typed. (A move to another year would change the number's run: not done here.)
      const sameYear = date !== oldDate && date.slice(0, 4) === oldDate.slice(0, 4);
      if (sameYear && doc.accountingRecordId) {
        await tx
          .update(accountingRecords)
          .set({ invDate: date, updatedById: req.auth!.userId })
          .where(eq(accountingRecords.id, doc.accountingRecordId as string));
        // The shipment's other documents (not cancelled ones) are dated the same.
        for (const other of ISSUE_DATED.filter((t) => t !== type)) {
          const o = CONFIG[other];
          const moved = (await tx
            .update(o.table)
            .set({ [o.dateCol]: date } as never)
            .where(
              and(
                eq(col(o.table, 'accountingRecordId'), doc.accountingRecordId as string),
                sql`${col(o.table, 'status')} <> 'VOID'`,
                sql`${col(o.table, o.dateCol)} <> ${date}`,
              ),
            )
            .returning({ id: col(o.table, 'id') })) as { id: string }[];
          for (const m of moved)
            await audit(
              tx,
              {
                action: 'UPDATE',
                entity: o.sqlTable,
                entityId: m.id,
                after: { date },
                reason: `Follows its ${BILLING_LABEL[type].toLowerCase()}: ${input.reason}`,
              },
              req,
            );
        }
      }
      if (sameYear && number === oldNumber) await resequence(tx, req);
      await audit(
        tx,
        {
          action: 'UPDATE',
          entity: cfg.sqlTable,
          entityId: id,
          before: { number: oldNumber, date: oldDate },
          after: {
            number,
            date,
            correction: true,
            ...(partner ? { swappedWith: partner.id } : {}),
          },
          reason: input.reason,
        },
        req,
      );
    });
  } catch (err) {
    friendlyUnique(err, type);
  }
}

export async function deleteDoc(type: BillingDocType, id: string, req: Request): Promise<void> {
  const cfg = CONFIG[type];
  await db.transaction(async (tx) => {
    const doc = await lockDoc(tx, type, id);
    // A discarded credit note or cancelled record summary is already out of the ledger and
    // carries no billing number, so it can go too; cancelled invoices keep theirs on record.
    const voidDeletable = doc.status === 'VOID' && !isIssueDated(type);
    if (doc.status !== 'DRAFT' && !voidDeletable)
      throw conflict('Only drafts can be deleted. Cancel an issued document instead.');
    await tx.delete(cfg.table).where(eq(col(cfg.table, 'id'), id));
    // A shipment's draft only borrowed its ledger number; a loose one gives its number back.
    if (isIssueDated(type) && !doc.accountingRecordId && doc[cfg.numberCol!]) {
      const [c] = await tx
        .select({ code: clients.code })
        .from(clients)
        .where(eq(clients.id, doc.clientId as string));
      await releaseNumber(
        tx,
        KIND[type],
        String(doc[cfg.numberCol!]),
        String(doc[cfg.dateCol]),
        c?.code ?? '',
        null,
        req.auth?.userId ?? null,
      );
      // The later numbers close up the gap.
      await resequence(tx, req);
    }
    // A shipment's $0 DIS draft deleted: with no DIS charges it gives its number back too.
    if (type === 'disbursements' && doc.accountingRecordId)
      await syncDisbursementNumber(tx, String(doc.accountingRecordId), req);
    await audit(tx, { action: 'DELETE', entity: cfg.sqlTable, entityId: id, before: doc }, req);
  });
}

/** The declaration of the client's shipment with this bill of lading (the first, if several). */
async function declaredByBl(clientId: string, bl: string | null): Promise<BillingDoc['declared']> {
  const no = bl?.trim().toUpperCase();
  if (!no || no === 'NON') return null;
  const [d] = await queryRows<{ no: string; date: string }>(
    db,
    sql`SELECT d.declare_no AS no, to_char(d.declare_date, 'YYYY-MM-DD') AS date
        FROM shipments s JOIN customs_declarations d ON d.shipment_id = s.id
        WHERE s.client_id = ${clientId} AND s.deleted_at IS NULL AND d.deleted_at IS NULL
          AND d.declare_no IS NOT NULL AND upper(btrim(s.hbl_no)) = ${no}
        ORDER BY d.declare_date, d.declare_no LIMIT 1`,
  );
  return d ?? null;
}

export async function getDoc(type: BillingDocType, id: string): Promise<BillingDoc> {
  const cfg = CONFIG[type];
  const [doc] = (await db
    .select()
    .from(cfg.table)
    .where(eq(col(cfg.table, 'id'), id))) as Row[];
  if (!doc) throw notFound(BILLING_LABEL[type]);
  const [client] = await db
    .select({ code: clients.code, name: clients.name })
    .from(clients)
    .where(eq(clients.id, doc.clientId as string));
  const lines = (await db
    .select()
    .from(cfg.lines)
    .where(eq(col(cfg.lines, cfg.fk), id))
    .orderBy(asc(col(cfg.lines, 'lineNo')))) as Row[];
  const [rec] = doc.accountingRecordId
    ? await queryRows<{
        declareNo: string;
        declareDate: string | null;
        transportMode: string | null;
        loadType: string | null;
        flightNo: string | null;
        kind: 'SERVICE' | 'AGENCY';
      }>(
        db,
        sql`SELECT d.declare_no AS "declareNo", to_char(d.declare_date, 'YYYY-MM-DD') AS "declareDate",
                   s.transport_mode AS "transportMode", s.load_type AS "loadType",
                   s.flight_no AS "flightNo", a.kind
            FROM accounting_records a JOIN customs_declarations d ON d.id = a.declaration_id
            LEFT JOIN shipments s ON s.id = d.shipment_id WHERE a.id = ${doc.accountingRecordId as string}`,
      )
    : [];
  const skip = new Set([
    'id',
    'clientId',
    'accountingRecordId',
    'status',
    'createdById',
    'createdAt',
    'updatedAt',
    'subtotal',
    'vat',
    'total',
    'subtotalKhr',
    'vatKhr',
    'totalKhr',
  ]);
  const header = Object.fromEntries(
    Object.entries(doc)
      .filter(([k]) => !skip.has(k))
      .map(([k, v]) => [k, v === null || v === undefined ? null : String(v)]),
  );
  // The shipment's mode, for printing: by air the volume shows "NON" (a record summary has its own).
  if (!header.transportMode && rec?.transportMode) header.transportMode = rec.transportMode;
  // And its load: an LCL shipment prints "CTNR NO: LCL".
  if (!header.loadType && rec?.loadType) header.loadType = rec.loadType;
  // By air the CTNR NO line is the FLIGHT NO.
  if (!header.flightNo && rec?.flightNo) header.flightNo = rec.flightNo;
  // Live from the Monthly Ledger, so a number the accountant corrects there shows here too.
  if (type === 'record-summaries' && doc.accountingRecordId)
    Object.assign(header, await ledgerNumbers(db, doc.accountingRecordId as string));
  // The Invoice/THC summary: a DIS only, no tax invoice or debit note.
  if (type === 'record-summaries' && rec?.kind === 'AGENCY') header.agencyThc = 'true';
  // DECLARE DATE prints the shipping plan's declare date, live (the summary's own date is
  // its issue date): the ledger row's declaration, else the linked shipment's first one.
  if (type === 'record-summaries') {
    let declared = rec?.declareDate ?? null;
    if (!rec && doc.shipmentId) {
      const [first] = await queryRows<{ declareDate: string | null }>(
        db,
        sql`SELECT to_char(min(declare_date), 'YYYY-MM-DD') AS "declareDate" FROM customs_declarations
            WHERE shipment_id = ${doc.shipmentId as string} AND deleted_at IS NULL`,
      );
      declared = first?.declareDate ?? null;
    }
    header.declareDate = declared;
  }
  const s = (v: unknown) => (v === null || v === undefined ? undefined : String(v));
  let declared: BillingDoc['declared'] = null;
  if (type === 'tax-invoices' || type === 'disbursements' || type === 'debit-notes') {
    if (rec) {
      if (rec.declareNo && rec.declareDate) declared = { no: rec.declareNo, date: rec.declareDate };
    } else declared = await declaredByBl(doc.clientId as string, doc.hbl as string | null);
  }
  return {
    id,
    type,
    number: cfg.numberCol ? ((doc[cfg.numberCol] as string | null) ?? null) : null,
    date: doc[cfg.dateCol] as string,
    status: doc.status as BillingDoc['status'],
    clientId: doc.clientId as string,
    clientCode: client!.code,
    clientName: client!.name,
    accountingRecordId: (doc.accountingRecordId as string | null) ?? null,
    declareNo: rec?.declareNo ?? (doc.declareNo as string | null) ?? null,
    declared,
    header,
    lines: lines.map((l) => ({
      id: l.id as string,
      lineNo: l.lineNo as number,
      description: l.description as string,
      qty: l.qty as string,
      unit: (l.unit as string | null) ?? null,
      unitPrice: l.unitPrice as string,
      subtotal: l.subtotal as string,
      mark: (l.mark as string | null) ?? null,
      ...(type === 'record-summaries'
        ? { ledgerType: (l.ledgerType as 'INV' | 'DIS' | 'DN' | null) ?? null }
        : {}),
      ...(cfg.kind === 'tax' ? { vat: l.vat as string, amount: l.amount as string } : {}),
    })),
    totals: {
      subtotal: s(doc.subtotal) ?? s(doc.total) ?? '0',
      vat: s(doc.vat) ?? '0.00',
      total: s(doc.total) ?? '0',
      ...(cfg.kind !== 'plain' ? { totalKhr: s(doc.totalKhr) } : {}),
      ...(cfg.kind === 'tax' ? { subtotalKhr: s(doc.subtotalKhr), vatKhr: s(doc.vatKhr) } : {}),
    },
    createdAt: (doc.createdAt as Date).toISOString(),
    updatedAt: (doc.updatedAt as Date).toISOString(),
  };
}

/**
 * A document as it would print from these values, without saving anything: the month pack's
 * sheet for a number typed in the Monthly Ledger (a document made outside the system), so the
 * pack still has every shipment's tax invoice, DIS and debit note. Totals use the same
 * formulas as a saved document.
 */
export function previewDoc(
  type: BillingDocType,
  values: Row & { lines: BillingLineInput[] },
  meta: {
    number: string;
    date: string;
    clientCode: string;
    clientName: string;
    declareNo: string | null;
    declareDate: string;
    recordId: string;
  },
): BillingDoc {
  const cfg = CONFIG[type];
  const lines = values.lines.map((l) => ({
    ...l,
    qty: String(l.qty || '0'),
    unitPrice: String(l.unitPrice || '0'),
  }));
  const rate = values.exchangeRate == null ? null : String(values.exchangeRate);
  const vatRate = values.vatRate == null ? undefined : String(values.vatRate);
  const t = totals(cfg.kind, lines as Input['lines'], rate, cfg.vatOnFee, vatRate);
  const header: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(values))
    if (k !== 'lines' && !/Id$/.test(k))
      header[k] = v === null || v === undefined ? null : String(v);
  if (cfg.numberCol) header[cfg.numberCol] = meta.number;
  header[cfg.dateCol] = meta.date;
  const h = t.header as Record<string, string | undefined>;
  return {
    id: `ledger-${type}-${meta.recordId}`,
    type,
    number: meta.number,
    date: meta.date,
    status: 'ISSUED',
    clientId: String(values.clientId ?? ''),
    clientCode: meta.clientCode,
    clientName: meta.clientName,
    accountingRecordId: meta.recordId,
    declareNo: meta.declareNo,
    declared: meta.declareNo ? { no: meta.declareNo, date: meta.declareDate } : null,
    header,
    lines: lines.map((l, i) => ({
      id: String(i + 1),
      lineNo: i + 1,
      description: l.description,
      qty: l.qty,
      unit: l.unit ?? null,
      unitPrice: l.unitPrice,
      subtotal: t.lines[i]!.subtotal,
      ...(cfg.kind === 'tax'
        ? {
            vat: (t.lines[i] as { vat: string }).vat,
            amount: (t.lines[i] as { amount: string }).amount,
          }
        : {}),
      mark: l.mark || null,
      ledgerType: (l.ledgerType as 'INV' | 'DIS' | 'DN' | null | undefined) ?? null,
    })),
    totals: {
      subtotal: h.subtotal ?? h.total ?? '0',
      vat: h.vat ?? '0.00',
      total: h.total ?? '0',
      ...(cfg.kind !== 'plain' ? { totalKhr: h.totalKhr } : {}),
      ...(cfg.kind === 'tax' ? { subtotalKhr: h.subtotalKhr, vatKhr: h.vatKhr } : {}),
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

type ListParams = {
  page: number;
  pageSize: number;
  q?: string | undefined;
  clientId?: string | undefined;
  /** Per-user client access; undefined = every client. */
  clientIds?: string[] | undefined;
  status?: string | undefined;
  month?: string | undefined;
  year?: number | undefined;
  monthOfYear?: number | undefined;
  /** Record summaries only (the other tables have no direction). */
  direction?: string | undefined;
  /** Record summaries only: accounting's check (UNCHECKED, REVISED, …). */
  review?: string | undefined;
  /** Header filters, Excel style: the values each column keeps ('' = blank). */
  filters?: BillingListFilters | undefined;
  sort?: BillingListColumn | undefined;
  dir?: 'asc' | 'desc' | undefined;
};

/**
 * A credit note's or record summary's status as its maker's list shows it: Draft, Revised (sent
 * back), ISSUED (Submitted, not looked at yet), accounting's check once there is one, or VOID.
 */
const MAKER_STATUS = sql`CASE WHEN t.status = 'VOID' THEN 'VOID'
    WHEN t.status = 'DRAFT' AND t.review_status = 'REVISED' THEN 'REVISED'
    WHEN t.status = 'DRAFT' THEN 'DRAFT'
    WHEN t.review_status = 'UNCHECKED' THEN 'ISSUED'
    ELSE t.review_status::text END`;

const LIST_FROM = (type: BillingDocType) => sql`
    FROM ${sql.raw(CONFIG[type].sqlTable)} t JOIN clients cl ON cl.id = t.client_id
    LEFT JOIN accounting_records a ON a.id = t.accounting_record_id LEFT JOIN customs_declarations d ON d.id = a.declaration_id
    LEFT JOIN shipments s ON s.id = d.shipment_id`;

/** Each header-filter column: the value it shows (as text) and what it sorts by. */
function listColumns(type: BillingDocType): Record<BillingListColumn, { value: SQL; order: SQL }> {
  const cfg = CONFIG[type];
  const dateCol = sql.raw(`t.${cfg.dateSql}`);
  const numCol = cfg.numberSql ? sql.raw(`t.${cfg.numberSql}`) : sql`NULL::text`;
  const same = (e: SQL) => ({ value: e, order: e });
  const quantity =
    type === 'tax-invoices' || type === 'disbursements' || type === 'debit-notes'
      ? sql`NULLIF(trim(concat_ws(' ', t.pkgs, t.pkgs_unit)), '')`
      : sql`t.quantity_text`;
  return {
    number: same(numCol),
    date: { value: sql`to_char(${dateCol}, 'YYYY-MM-DD')`, order: dateCol },
    client: same(sql`cl.code`),
    billTo: same(sql.raw(`t.${cfg.billToSql}`)),
    declareNo: same(sql`d.declare_no`),
    declareDate: { value: sql`to_char(d.declare_date, 'YYYY-MM-DD')`, order: sql`d.declare_date` },
    quantity: same(quantity),
    freight: same(sql`s.transport_mode::text`),
    total: { value: sql`t.total::text`, order: sql`t.total` },
    status: same(sql`t.status::text`),
    type: same(sql`NULL::text`),
    invNo: same(sql`NULL::text`),
    port: same(sql`NULL::text`),
    // Record Summary's list shows the summary's own shipment details.
    ...(type === 'record-summaries'
      ? {
          number: { value: numCol, order: numberOrder(numCol) },
          client: same(sql`upper(cl.name)`),
          type: same(sql`t.direction::text`),
          declareNo: same(sql`coalesce(t.declare_no, d.declare_no)`),
          invNo: same(sql`CASE WHEN a.id IS NULL THEN t.inv_no ELSE a.inv_no END`),
          port: same(sql`(SELECT upper(p.short_name) FROM ports p WHERE p.id = t.port_id)`),
          freight: same(sql`t.transport_mode::text`),
          status: same(MAKER_STATUS),
        }
      : {}),
  };
}

/** The list's conditions; `except` leaves out that column's own header filter. */
function listWhere(type: BillingDocType, p: ListParams, except?: BillingListColumn): SQL[] {
  const cfg = CONFIG[type];
  const dateCol = sql.raw(`t.${cfg.dateSql}`);
  const numCol = cfg.numberSql ? sql.raw(`t.${cfg.numberSql}`) : sql`NULL`;
  const c = [sql`true`];
  if (p.clientId) c.push(sql`t.client_id = ${p.clientId}`);
  const scoped = clientCondition(sql`t.client_id`, p.clientIds);
  if (scoped) c.push(scoped);
  if (p.status) c.push(sql`t.status = ${p.status}`);
  if (p.month)
    c.push(
      sql`${dateCol} >= ${`${p.month}-01`}::date AND ${dateCol} < (${`${p.month}-01`}::date + interval '1 month')`,
    );
  if (p.year) c.push(sql`extract(year from ${dateCol}) = ${p.year}`);
  if (p.monthOfYear) c.push(sql`extract(month from ${dateCol}) = ${p.monthOfYear}`);
  if (p.direction && type === 'record-summaries') c.push(sql`t.direction = ${p.direction}`);
  if (p.review && type === 'record-summaries') c.push(sql`t.review_status = ${p.review}`);
  if (p.q) {
    const like = likePattern(p.q);
    c.push(
      sql`(${numCol} ILIKE ${like} OR ${sql.raw(`t.${cfg.billToSql}`)} ILIKE ${like} OR d.declare_no ILIKE ${like} OR cl.code ILIKE ${like})`,
    );
  }
  const cols = listColumns(type);
  for (const [k, kept] of Object.entries(p.filters ?? {}) as [BillingListColumn, string[]][]) {
    if (k === except) continue;
    c.push(
      kept.length
        ? sql`coalesce(${cols[k].value}, '') IN (${sql.join(
            kept.map((v) => sql`${v}`),
            sql`, `,
          )})`
        : sql`false`,
    );
  }
  return c;
}

export async function listDocs(
  type: BillingDocType,
  p: ListParams,
): Promise<Paginated<BillingDocListItem>> {
  const cfg = CONFIG[type];
  const dateCol = sql.raw(`t.${cfg.dateSql}`);
  const numCol = cfg.numberSql ? sql.raw(`t.${cfg.numberSql}`) : sql`NULL`;
  // Record Summary's list also shows the shipment and its INV / DIS / DN numbers.
  const extra =
    type === 'record-summaries'
      ? sql`, t.direction, t.transport_mode AS "transportMode",
           CASE WHEN a.id IS NULL THEN t.inv_no ELSE a.inv_no END AS "invNo",
           CASE WHEN a.id IS NULL THEN t.dis_no ELSE a.dis_no END AS "disNo",
           CASE WHEN a.id IS NULL THEN t.dn_no ELSE a.dn_no END AS "dnNo",
           t.quantity_text AS "quantityText", (SELECT p.short_name FROM ports p WHERE p.id = t.port_id) AS port,
           t.review_status AS "reviewStatus"`
      : // Tax invoice / DIS / debit note: the declare date, packages and freight, to check at a glance.
        type === 'tax-invoices' || type === 'disbursements' || type === 'debit-notes'
        ? sql`, to_char(d.declare_date, 'YYYY-MM-DD') AS "declareDate",
             NULLIF(trim(concat_ws(' ', t.pkgs, t.pkgs_unit)), '') AS "quantityText",
             s.transport_mode AS "transportMode"`
        : sql``;
  // A header sort first (blanks last, as Excel), then the usual newest first.
  const sorted = p.sort
    ? sql`${listColumns(type)[p.sort].order} ${sql.raw(p.dir === 'desc' ? 'DESC' : 'ASC')} NULLS LAST, `
    : sql``;
  const rows = await queryRows<BillingDocListItem & { total_count: string }>(
    db,
    sql`
    SELECT t.id, ${numCol} AS number, to_char(${dateCol}, 'YYYY-MM-DD') AS date, t.status, cl.code AS "clientCode", cl.name AS "clientName",
           ${sql.raw(`t.${cfg.billToSql}`)} AS "billTo", d.declare_no AS "declareNo", t.total::text AS total${extra}, count(*) OVER () AS total_count
    ${LIST_FROM(type)}
    ${whereAll(listWhere(type, p))} ORDER BY ${sorted}${dateCol} DESC, t.created_at DESC ${paginate(p.page, p.pageSize)}`,
  );
  return toPaginated(rows, p.page, p.pageSize);
}

/**
 * A column's values for its header filter: those left by the list's other filters (as Excel
 * offers), each once, in the column's order; '' stands for blank cells.
 */
export async function listColumnValues(
  type: BillingDocType,
  column: BillingListColumn,
  p: ListParams,
): Promise<string[]> {
  const col = listColumns(type)[column];
  // Document numbers list newest first, as the table does.
  const dir = sql.raw(column === 'number' ? 'DESC' : 'ASC');
  const rows = await queryRows<{ v: string }>(
    db,
    sql`SELECT v FROM (
          SELECT DISTINCT coalesce(${col.value}, '') AS v, ${col.order} AS o
          ${LIST_FROM(type)}
          ${whereAll(listWhere(type, p, column))}
        ) x ORDER BY o ${dir} NULLS LAST, v ${dir} LIMIT 2000`,
  );
  return [...new Set(rows.map((r) => r.v))];
}

/* ---------- Deleting a shipment's issued invoice set ---------- */

export type ReleasedSet = ReleasedInvoiceSet;

/**
 * Deletes a shipment's tax invoice, DIS and debit note (drafts and issued; cancelled ones are
 * kept), takes their numbers and totals off its Monthly Ledger entry, and sends its Chea
 * payment back to Unchecked so it is "not invoiced" again. The numbers are released: the next
 * approved shipment takes them (one already waiting takes them now, earliest clearance
 * first); a number that was the highest of its run simply comes back as the next one.
 */
export async function releaseInvoiceSet(
  recordId: string,
  reason: string,
  req: Request,
  /** Only this document (its number and ledger amount); the whole set when left out. */
  only?: IssueDatedType,
): Promise<ReleasedSet> {
  const types = only ? [only] : ISSUE_DATED;
  const kinds = new Set(types.map((t) => KIND[t]));
  return db.transaction(async (tx) => {
    await lockNumbering(tx);
    const [rec] = await queryRows<{
      declareNo: string;
      declareDate: string;
      invDate: string;
      ledgerDate: string;
      code: string;
      invNo: string | null;
      disNo: string | null;
      dnNo: string | null;
    }>(
      tx,
      sql`SELECT d.declare_no AS "declareNo", to_char(d.declare_date, 'YYYY-MM-DD') AS "declareDate",
                 to_char(a.inv_date, 'YYYY-MM-DD') AS "invDate", c.code,
                 to_char(${LEDGER_DATE}, 'YYYY-MM-DD') AS "ledgerDate",
                 a.inv_no AS "invNo", a.dis_no AS "disNo", a.dn_no AS "dnNo"
          FROM accounting_records a JOIN customs_declarations d ON d.id = a.declaration_id
          JOIN clients c ON c.id = a.client_id
          WHERE a.id = ${recordId} FOR UPDATE OF a`,
    );
    if (!rec) throw notFound('Ledger entry');
    const numbers = new Map<NumberKind, Set<string>>();
    const add = (kind: NumberKind, n: string | null | undefined) => {
      if (n && kinds.has(kind))
        numbers.set(kind, (numbers.get(kind) ?? new Set()).add(n.toUpperCase()));
    };
    add('INV', rec.invNo);
    add('DIS', rec.disNo);
    add('DN', rec.dnNo);
    const deleted: Row[] = [];
    for (const type of types) {
      const cfg = CONFIG[type];
      const docs = (await tx
        .delete(cfg.table)
        .where(
          and(
            eq(col(cfg.table, 'accountingRecordId'), recordId),
            sql`${col(cfg.table, 'status')} <> 'VOID'`,
          ),
        )
        .returning()) as Row[];
      for (const d of docs) {
        add(KIND[type], d[cfg.numberCol!] as string | null);
        deleted.push({ type, id: d.id, number: d[cfg.numberCol!], status: d.status });
      }
    }
    const label = only ? BILLING_LABEL[only] : 'Invoice';
    if (!numbers.size && !deleted.length)
      throw conflict(`${rec.declareNo} has no ${label.toLowerCase()} number or document to delete`);
    // The deleted documents' numbers and amounts leave the ledger row.
    const cleared = {
      ...(kinds.has('INV') ? { invNo: null, invRevenue: '0' } : {}),
      ...(kinds.has('DIS') ? { disNo: null, disTotal: '0' } : {}),
      ...(kinds.has('DN') ? { dnNo: null, dnTotal: '0' } : {}),
    };
    await tx
      .update(accountingRecords)
      .set({ ...cleared, updatedById: req.auth?.userId ?? null })
      .where(eq(accountingRecords.id, recordId));
    await recompute(tx, recordId);
    // Not invoiced again: it waits for accounting to approve its record summary (or check its
    // broker payment) once more. Deleting one document does this too, or the numbering would
    // give the shipment a new number for it straight away; it keeps its other numbers.
    await tx
      .update(recordSummaries)
      .set({
        reviewStatus: 'UNCHECKED',
        reviewedBy: req.auth?.userId ?? null,
        reviewedAt: new Date(),
      })
      .where(
        and(
          eq(recordSummaries.accountingRecordId, recordId),
          eq(recordSummaries.status, 'ISSUED'),
          eq(recordSummaries.reviewStatus, 'CHECKED'),
        ),
      );
    await tx
      .update(creditNotes)
      .set({
        reviewStatus: 'UNCHECKED',
        reviewedBy: req.auth?.userId ?? null,
        reviewedAt: new Date(),
      })
      .where(
        and(
          eq(creditNotes.accountingRecordId, recordId),
          eq(creditNotes.status, 'ISSUED'),
          eq(creditNotes.reviewStatus, 'CHECKED'),
        ),
      );
    const released: ReleasedSet['released'] = [];
    for (const [kind, set] of numbers)
      for (const number of [...set].sort())
        released.push({
          kind,
          number,
          kept: await releaseNumber(
            tx,
            kind,
            number,
            periodDate(kind, rec),
            rec.code,
            rec.declareNo,
            req.auth?.userId ?? null,
          ),
        });
    const reassigned = await numberEligible(tx, req);
    await audit(
      tx,
      {
        action: 'UPDATE',
        entity: 'accounting_record',
        entityId: recordId,
        before: { invNo: rec.invNo, disNo: rec.disNo, dnNo: rec.dnNo, documents: deleted },
        after: {
          ...Object.fromEntries(Object.entries(cleared).filter(([k]) => k.endsWith('No'))),
          invoiceDeleted: only ?? true,
          released,
          reassignedTo: reassigned.flatMap((r) =>
            r.numbers
              .filter((n) => n.reused)
              .map((n) => ({ number: n.number, declareNo: r.declareNo })),
          ),
        },
        reason: `${label} deleted for ${rec.declareNo}: ${reason}`,
      },
      req,
    );
    return { declareNo: rec.declareNo, released, reassigned };
  });
}

/* ---------- Accounting's check of submitted credit notes ---------- */

type CreditNoteReviewParams = {
  q?: string | undefined;
  clientId?: string | undefined;
  clientIds?: string[] | undefined;
  direction?: string | undefined;
  month?: number | undefined;
  year?: number | undefined;
  review?: string | undefined;
  /** The broker's own list (sidebar → Credit Note): drafts and void too, optionally one status. */
  allStatuses?: boolean;
  status?: string | undefined;
  /** Excel-style header filters, keyed as CN_REVIEW_COLUMNS. */
  filters?: HeaderFilters | undefined;
};

/** CN26-037 / RS26-037 in number order: year 26, then no. 37 ([0-9]: the sql tag drops backslashes). */
const numberOrder = (no: SQL) =>
  sql`(substring(${no} from '^[A-Z]+([0-9]+)-')::int * 100000 + substring(${no} from '([0-9]+)$')::int)`;

/**
 * Broker Payments' columns for the header filters and sort (keys as the page's columns).
 * Status is the review status (with "WITH_BROKER" for a note sent back and still a draft).
 */
const CN_REVIEW_COLUMNS: FilterColumns = {
  number: { value: sql`t.cn_no`, order: numberOrder(sql`t.cn_no`) },
  client: { value: sql`upper(cl.name)` },
  type: { value: sql`x.direction::text` },
  declareNo: { value: sql`t.declare_no` },
  date: { value: sql`to_char(t.cn_date, 'YYYY-MM-DD')`, order: sql`t.cn_date` },
  quantity: { value: sql`t.quantity_text` },
  port: { value: sql`po.short_name` },
  freight: { value: sql`x.transport_mode::text` },
  total: { value: sql`t.total::text`, order: sql`t.total` },
  status: {
    value: sql`CASE WHEN t.status = 'DRAFT' AND t.review_status = 'REVISED' THEN 'WITH_BROKER'
                    ELSE t.review_status::text END`,
  },
};

/** The broker's own list (sidebar → Credit Note): the same columns, Status as that list shows it. */
const CN_LIST_COLUMNS: FilterColumns = { ...CN_REVIEW_COLUMNS, status: { value: MAKER_STATUS } };
const cnColumns = (p: CreditNoteReviewParams) =>
  p.allStatuses ? CN_LIST_COLUMNS : CN_REVIEW_COLUMNS;

/** A header sort ("key", or "-key" for descending) ahead of the list's own order. */
function reviewSort(cols: FilterColumns, sort: string | undefined): SQL {
  const key = sort?.replace(/^-/, '');
  const col = key && Object.hasOwn(cols, key) ? cols[key] : undefined;
  return col
    ? sql`${columnOrder(col)} ${sql.raw(sort!.startsWith('-') ? 'DESC' : 'ASC')} NULLS LAST, `
    : sql``;
}

const CN_REVIEW_FROM = sql`
    FROM credit_notes t JOIN clients cl ON cl.id = t.client_id
    LEFT JOIN ports po ON po.id = t.port_id
    LEFT JOIN accounting_records a ON a.id = t.accounting_record_id
    LEFT JOIN LATERAL (
      SELECT s.direction, s.transport_mode
      FROM customs_declarations d JOIN shipments s ON s.id = d.shipment_id
      WHERE d.id = a.declaration_id
         OR (a.declaration_id IS NULL AND d.deleted_at IS NULL AND lower(d.declare_no) = lower(t.declare_no))
      ORDER BY d.created_at DESC LIMIT 1
    ) x ON true`;

/** The list's conditions (not the status tab); `except` leaves out that column's header filter. */
function creditNoteReviewWhere(p: CreditNoteReviewParams, except?: string): SQL[] {
  const c = p.allStatuses
    ? [p.status ? sql`t.status = ${p.status}` : sql`true`]
    : // Submitted ones, plus those sent back to the broker that are still being revised.
      [sql`(t.status = 'ISSUED' OR (t.status = 'DRAFT' AND t.review_status = 'REVISED'))`];
  if (p.clientId) c.push(sql`t.client_id = ${p.clientId}`);
  const scoped = clientCondition(sql`t.client_id`, p.clientIds);
  if (scoped) c.push(scoped);
  if (p.direction) c.push(sql`x.direction = ${p.direction}`);
  if (p.year) c.push(sql`extract(year FROM t.cn_date) = ${p.year}`);
  if (p.month) c.push(sql`extract(month FROM t.cn_date) = ${p.month}`);
  if (p.q) {
    const like = likePattern(p.q.replace(/\s+/g, ''));
    c.push(sql`(replace(t.declare_no, ' ', '') ILIKE ${like} OR t.cn_no ILIKE ${like})`);
  }
  c.push(...headerFilterConds(cnColumns(p), p.filters, except));
  return c;
}

/**
 * Submitted (issued) credit notes for Accounting → Broker Payments, with the shipment's
 * direction and mode, plus the status counts for the same filters (header filters included).
 */
export async function listCreditNoteReview(
  p: CreditNoteReviewParams & {
    page: number;
    pageSize: number;
    /** A header sort: a column key, "-key" for descending. */
    sort?: string | undefined;
  },
): Promise<Paginated<CreditNoteReviewRow> & { counts: CreditNoteReviewCounts }> {
  const c = creditNoteReviewWhere(p);
  const from = CN_REVIEW_FROM;
  const sorted = reviewSort(cnColumns(p), p.sort);
  const [counts] = await queryRows<CreditNoteReviewCounts>(
    db,
    sql`SELECT count(*)::int AS total,
          (count(*) FILTER (WHERE t.review_status = 'CHECKED'))::int AS checked,
          (count(*) FILTER (WHERE t.review_status = 'UNCHECKED'))::int AS unchecked,
          (count(*) FILTER (WHERE t.review_status = 'REVIEWED'))::int AS reviewed,
          (count(*) FILTER (WHERE t.review_status = 'REVISED'))::int AS revised,
          (count(*) FILTER (WHERE t.review_status = 'REVISION_REQUESTED'))::int AS "revisionRequested"
        ${from} ${whereAll(c)}`,
  );
  if (p.review) c.push(sql`t.review_status = ${p.review}`);
  const rows = await queryRows<CreditNoteReviewRow & { total_count: string }>(
    db,
    sql`SELECT t.id, t.cn_no AS number, to_char(t.cn_date, 'YYYY-MM-DD') AS date,
          cl.id AS "clientId", cl.code AS "clientCode", cl.name AS "clientName",
          x.direction, x.transport_mode AS "transportMode", t.declare_no AS "declareNo",
          t.quantity_text AS "quantityText", po.short_name AS port, t.total::text AS total,
          t.status, t.review_status AS "reviewStatus", count(*) OVER () AS total_count
        ${from} ${whereAll(c)}
        -- By number, newest first: CN26-037 is year 26, no. 37 (the counter restarts each year).
        -- [0-9], not a backslash class: the sql tag drops backslashes.
        ORDER BY ${sorted}substring(t.cn_no from '^CN([0-9]+)-')::int DESC NULLS FIRST,
                 substring(t.cn_no from '([0-9]+)$')::int DESC NULLS FIRST,
                 t.cn_date DESC, t.created_at DESC ${paginate(p.page, p.pageSize)}`,
  );
  return { ...toPaginated(rows, p.page, p.pageSize), counts: counts! };
}

/** A Broker Payments (or Credit Note list) column's values, under the list's other filters. */
export async function creditNoteReviewColumnValues(
  column: string,
  p: CreditNoteReviewParams,
): Promise<string[]> {
  const cols = cnColumns(p);
  const col = Object.hasOwn(cols, column) ? cols[column] : undefined;
  if (!col) throw badRequest('Unknown column');
  // The status tab narrows the values too, as it narrows the rows.
  const c = creditNoteReviewWhere(p, column);
  if (p.review) c.push(sql`t.review_status = ${p.review}`);
  const rows = await queryRows<{ v: string }>(
    db,
    headerFilterValuesQuery(col, sql`${CN_REVIEW_FROM} ${whereAll(c)}`),
  );
  return [...new Set(rows.map((r) => r.v))];
}

/**
 * Accounting's check of a submitted credit note.
 * - REVIEWED: set when accounting opens an Unchecked note; nothing else changes.
 * - CHECKED (shown as "Approved"): the declaration goes into the Monthly Ledger (its clear fee is this note's
 *   total) and gets its INV / DIS / DN numbers; the broker gets a "Checked" message.
 * - REVISED: the note goes back to the broker as an editable draft, its Clear Fee comes out of
 *   the Monthly Ledger until it is submitted again, and the broker gets the message saying
 *   what to change.
 */
export async function setCreditNoteReview(
  id: string,
  reviewStatus: CreditNoteReviewStatus,
  message: string | undefined,
  req: Request,
): Promise<AssignedNumbers[]> {
  return db.transaction(async (tx) => {
    const doc = await lockDoc(tx, 'credit-notes', id);
    if (doc.status !== 'ISSUED')
      throw businessRule(
        doc.status === 'DRAFT' && doc.reviewStatus === 'REVISED'
          ? 'This credit note is with the broker for revision; it comes back when they submit it again'
          : 'Only a credit note submitted to the Monthly Ledger can be checked',
      );
    // Opened by accounting: only a note nobody has looked at yet, and the broker isn't told.
    if (reviewStatus === 'REVIEWED') {
      if (doc.reviewStatus !== 'UNCHECKED') return [];
      await tx
        .update(creditNotes)
        .set({ reviewStatus, reviewedBy: req.auth?.userId ?? null, reviewedAt: new Date() })
        .where(eq(creditNotes.id, id));
      await audit(
        tx,
        {
          action: 'UPDATE',
          entity: 'credit_note',
          entityId: id,
          before: { reviewStatus: doc.reviewStatus },
          after: { reviewStatus },
        },
        req,
      );
      return [];
    }
    if (reviewStatus === 'REVISED') {
      await tx.update(creditNotes).set({ status: 'DRAFT' }).where(eq(creditNotes.id, id));
      await creditNoteOutOfLedger(tx, doc);
    }
    // Approved: the declaration goes into the Monthly Ledger with this clear fee.
    if (reviewStatus === 'CHECKED') {
      const recordId =
        (doc.accountingRecordId as string | null) ?? (await ledgerRowByDeclareNo(tx, doc, req));
      await tx
        .update(creditNotes)
        .set({ accountingRecordId: recordId })
        .where(eq(creditNotes.id, id));
      await tx
        .update(accountingRecords)
        .set({ clearFee: String(doc.total), updatedById: req.auth?.userId ?? null })
        .where(eq(accountingRecords.id, recordId));
      await recompute(tx, recordId);
    }
    await tx
      .update(creditNotes)
      .set({ reviewStatus, reviewedBy: req.auth?.userId ?? null, reviewedAt: new Date() })
      .where(eq(creditNotes.id, id));
    // …and every approved shipment still waiting gets its INV / DIS / DN numbers.
    const numbered = reviewStatus === 'CHECKED' ? await numberEligible(tx, req) : [];
    // Revised: the broker hears about it in their Credit Note inbox. An approval needs no
    // action from them, so it is not sent.
    if (reviewStatus === 'REVISED')
      await tx.execute(sql`
        INSERT INTO credit_note_messages (credit_note_id, recipient_id, sender_id, kind, body)
        SELECT ${id}::uuid, u.id, ${req.auth?.userId ?? null}::uuid, ${reviewStatus}::credit_note_review, ${message ?? ''}
        FROM ${creditNoteRecipients(id, doc.createdById as string | null)} u
        WHERE u.id IS DISTINCT FROM ${req.auth?.userId ?? null}::uuid`);
    await audit(
      tx,
      {
        action: 'UPDATE',
        entity: 'credit_note',
        entityId: id,
        before: { status: doc.status, reviewStatus: doc.reviewStatus },
        after: {
          status: reviewStatus === 'REVISED' ? 'DRAFT' : doc.status,
          reviewStatus,
          message,
        },
      },
      req,
    );
    return numbered;
  });
}

/**
 * Who hears about a credit note: every active customs broker who can see its client, plus
 * whoever created it (an accountant or admin may have drafted it for the broker).
 */
function creditNoteRecipients(creditNoteId: string, createdById: string | null) {
  return sql`(
    SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
    JOIN credit_notes t ON t.id = ${creditNoteId}::uuid
    WHERE r.code = 'CUSTOMS_BROKER' AND u.is_active AND u.deleted_at IS NULL
      AND (u.client_ids IS NULL OR t.client_id = ANY(u.client_ids))
    UNION
    SELECT id FROM users WHERE id = ${createdById}::uuid AND deleted_at IS NULL
  )`;
}

/* ---------- Accounting's check of submitted record summaries ---------- */

type RecordSummaryReviewParams = {
  q?: string | undefined;
  clientId?: string | undefined;
  clientIds?: string[] | undefined;
  direction?: string | undefined;
  month?: number | undefined;
  year?: number | undefined;
  review?: string | undefined;
  /** Excel-style header filters, keyed as RS_REVIEW_COLUMNS. */
  filters?: HeaderFilters | undefined;
};

/**
 * Expense to Clients' columns for the header filters and sort (keys as the page's columns).
 */
const RS_REVIEW_COLUMNS: FilterColumns = {
  number: { value: sql`t.rs_no`, order: numberOrder(sql`t.rs_no`) },
  client: { value: sql`upper(cl.name)` },
  type: { value: sql`t.direction::text` },
  declareNo: { value: sql`t.declare_no` },
  date: { value: sql`to_char(t.summary_date, 'YYYY-MM-DD')`, order: sql`t.summary_date` },
  invNo: { value: sql`coalesce(a.inv_no, t.inv_no)` },
  quantity: { value: sql`t.quantity_text` },
  port: { value: sql`po.short_name` },
  freight: { value: sql`t.transport_mode::text` },
  total: { value: sql`t.total::text`, order: sql`t.total` },
  status: { value: sql`t.review_status::text` },
};

const RS_REVIEW_FROM = sql`
    FROM record_summaries t JOIN clients cl ON cl.id = t.client_id
    LEFT JOIN ports po ON po.id = t.port_id
    LEFT JOIN accounting_records a ON a.id = t.accounting_record_id`;

/** The list's conditions (not the status tab); `except` leaves out that column's header filter. */
function recordSummaryReviewWhere(p: RecordSummaryReviewParams, except?: string): SQL[] {
  const c = [sql`(t.status = 'ISSUED' OR (t.status = 'DRAFT' AND t.review_status = 'REVISED'))`];
  if (p.clientId) c.push(sql`t.client_id = ${p.clientId}`);
  const scoped = clientCondition(sql`t.client_id`, p.clientIds);
  if (scoped) c.push(scoped);
  if (p.direction) c.push(sql`t.direction = ${p.direction}`);
  if (p.year) c.push(sql`extract(year FROM t.summary_date) = ${p.year}`);
  if (p.month) c.push(sql`extract(month FROM t.summary_date) = ${p.month}`);
  if (p.q) {
    const like = likePattern(p.q.replace(/\s+/g, ''));
    c.push(sql`(replace(t.declare_no, ' ', '') ILIKE ${like} OR t.rs_no ILIKE ${like})`);
  }
  c.push(...headerFilterConds(RS_REVIEW_COLUMNS, p.filters, except));
  return c;
}

/**
 * Accounting → Expense to Clients: Operations' submitted record summaries (and those sent back
 * for revision), with the status counts for the same filters (header filters included).
 */
export async function listRecordSummaryReview(
  p: RecordSummaryReviewParams & {
    page: number;
    pageSize: number;
    /** A header sort: a column key, "-key" for descending. */
    sort?: string | undefined;
  },
): Promise<Paginated<RecordSummaryReviewRow> & { counts: CreditNoteReviewCounts }> {
  const c = recordSummaryReviewWhere(p);
  const from = RS_REVIEW_FROM;
  const sorted = reviewSort(RS_REVIEW_COLUMNS, p.sort);
  const [counts] = await queryRows<CreditNoteReviewCounts>(
    db,
    sql`SELECT count(*)::int AS total,
          (count(*) FILTER (WHERE t.review_status = 'CHECKED'))::int AS checked,
          (count(*) FILTER (WHERE t.review_status = 'UNCHECKED'))::int AS unchecked,
          (count(*) FILTER (WHERE t.review_status = 'REVIEWED'))::int AS reviewed,
          (count(*) FILTER (WHERE t.review_status = 'REVISED'))::int AS revised,
          (count(*) FILTER (WHERE t.review_status = 'REVISION_REQUESTED'))::int AS "revisionRequested"
        ${from} ${whereAll(c)}`,
  );
  if (p.review) c.push(sql`t.review_status = ${p.review}`);
  const rows = await queryRows<RecordSummaryReviewRow & { total_count: string }>(
    db,
    sql`SELECT t.id, t.rs_no AS number, to_char(t.summary_date, 'YYYY-MM-DD') AS date,
          cl.id AS "clientId", cl.code AS "clientCode", cl.name AS "clientName",
          t.direction, t.transport_mode AS "transportMode", t.declare_no AS "declareNo",
          coalesce(a.inv_no, t.inv_no) AS "invNo", t.quantity_text AS "quantityText",
          po.short_name AS port, t.total::text AS total,
          t.status, t.review_status AS "reviewStatus", count(*) OVER () AS total_count
        ${from} ${whereAll(c)}
        ORDER BY ${sorted}t.summary_date DESC, t.created_at DESC ${paginate(p.page, p.pageSize)}`,
  );
  return { ...toPaginated(rows, p.page, p.pageSize), counts: counts! };
}

/** An Expense to Clients column's values for its header filter, under the list's other filters. */
export async function recordSummaryReviewColumnValues(
  column: string,
  p: RecordSummaryReviewParams,
): Promise<string[]> {
  const col = Object.hasOwn(RS_REVIEW_COLUMNS, column) ? RS_REVIEW_COLUMNS[column] : undefined;
  if (!col) throw badRequest('Unknown column');
  // The status tab narrows the values too, as it narrows the rows.
  const c = recordSummaryReviewWhere(p, column);
  if (p.review) c.push(sql`t.review_status = ${p.review}`);
  const rows = await queryRows<{ v: string }>(
    db,
    headerFilterValuesQuery(col, sql`${RS_REVIEW_FROM} ${whereAll(c)}`),
  );
  return [...new Set(rows.map((r) => r.v))];
}

/**
 * Accounting's check of a submitted record summary.
 * - REVIEWED: set when accounting opens an Unchecked summary; nothing else changes.
 * - CHECKED (shown as "Approved"): its lines fill the shipment's Monthly Ledger row (INV, THC, REIM, DN).
 * - REVISED: back to Operations as an editable draft with the note saying what to change; its
 *   amounts leave the ledger until it is submitted and checked again.
 * - UNCHECKED: back to waiting; its amounts leave the ledger.
 * Returns the shipments numbered by this approval (none unless it was checked).
 */
export async function setRecordSummaryReview(
  id: string,
  reviewStatus: CreditNoteReviewStatus,
  message: string | undefined,
  req: Request,
): Promise<AssignedNumbers[]> {
  return db.transaction(async (tx) => {
    const doc = await lockDoc(tx, 'record-summaries', id);
    if (doc.status !== 'ISSUED')
      throw businessRule(
        doc.status === 'DRAFT' && doc.reviewStatus === 'REVISED'
          ? 'This record summary is with Operations for revision; it comes back when they submit it again'
          : 'Only a submitted record summary can be checked',
      );
    // Opened by accounting: only a summary nobody has looked at yet; nothing else changes.
    if (reviewStatus === 'REVIEWED' && doc.reviewStatus !== 'UNCHECKED') return [];
    let recordId = doc.accountingRecordId as string | null;
    // Started from the shipping plan before the shipment was in the Monthly Ledger: approving
    // it puts the declaration there (as a checked credit note does), and the summary joins it.
    // Without a declare no. yet, the row opens on the shipment's pending declaration.
    if (reviewStatus === 'CHECKED' && !recordId) {
      const found = String(doc.declareNo ?? '').trim()
        ? { recordId: await ledgerRowByDeclareNo(tx, doc, req, 'record summary'), declareNo: null }
        : await pendingLedgerRow(tx, doc, req);
      recordId = found.recordId;
      await tx
        .update(recordSummaries)
        .set({
          accountingRecordId: recordId,
          ...(found.declareNo ? { declareNo: found.declareNo } : {}),
        })
        .where(eq(recordSummaries.id, id));
    }
    // On the right one of the shipment's rows: the THC alone on its Invoice/THC row, the
    // services on its own row (either opened when missing).
    if (reviewStatus === 'CHECKED' && recordId) {
      const lines = await tx
        .select({
          description: recordSummaryLines.description,
          qty: recordSummaryLines.qty,
          unitPrice: recordSummaryLines.unitPrice,
        })
        .from(recordSummaryLines)
        .where(eq(recordSummaryLines.recordSummaryId, id));
      const routed = await summaryRecord(tx, id, recordId, lines, req, true);
      if (routed && routed !== recordId) {
        const from = recordId;
        recordId = routed;
        await tx
          .update(recordSummaries)
          .set({ accountingRecordId: recordId, ...(await ledgerNumbers(tx, recordId)) })
          .where(eq(recordSummaries.id, id));
        // Its old row keeps only what its issued documents bill.
        if (doc.reviewStatus === 'CHECKED' || doc.reviewStatus === 'REVISION_REQUESTED')
          await summaryOutOfLedger(tx, from);
      }
    }
    await tx
      .update(recordSummaries)
      .set({
        reviewStatus,
        reviewedBy: req.auth?.userId ?? null,
        reviewedAt: new Date(),
        ...(reviewStatus === 'REVISED' ? { status: 'DRAFT', reviewNote: message ?? null } : {}),
      })
      .where(eq(recordSummaries.id, id));
    let numbered: AssignedNumbers[] = [];
    if (recordId) {
      if (reviewStatus === 'CHECKED') {
        await summaryToLedger(tx, id, recordId, req);
        // Approved: the shipment (and any other still waiting) gets its INV / DIS / DN numbers.
        numbered = await numberEligible(tx, req);
      } else if (doc.reviewStatus === 'CHECKED' || doc.reviewStatus === 'REVISION_REQUESTED')
        await summaryOutOfLedger(tx, recordId);
    }
    // Revised: Operations hear about it in their Record Summary inbox. An approval needs no
    // action from them, so it is not sent.
    if (reviewStatus === 'REVISED')
      await tx.execute(sql`
        INSERT INTO record_summary_messages (record_summary_id, recipient_id, sender_id, kind, body)
        SELECT ${id}::uuid, u.id, ${req.auth?.userId ?? null}::uuid, ${reviewStatus}::credit_note_review, ${message ?? ''}
        FROM ${recordSummaryRecipients(id, doc.createdById as string | null)} u
        WHERE u.id IS DISTINCT FROM ${req.auth?.userId ?? null}::uuid`);
    await audit(
      tx,
      {
        action: 'UPDATE',
        entity: 'record_summaries',
        entityId: id,
        before: { status: doc.status, reviewStatus: doc.reviewStatus },
        after: {
          status: reviewStatus === 'REVISED' ? 'DRAFT' : doc.status,
          reviewStatus,
          message,
        },
      },
      req,
    );
    return numbered;
  });
}

/**
 * The declare no. of a submitted record summary that went in without one (accounting may
 * approve it on its date alone). It joins its declaration's Monthly Ledger row; an approved
 * one fills the row (INV, THC, REIM, DN) and the shipment gets its numbers, as on approval.
 */
export async function setRecordSummaryDeclareNo(
  id: string,
  typed: string,
  req: Request,
): Promise<AssignedNumbers[]> {
  const declareNo = typed.trim().toUpperCase();
  if (!declareNo) throw businessRule('Enter the declare no.');
  return db.transaction(async (tx) => {
    const doc = await lockDoc(tx, 'record-summaries', id);
    if (doc.status !== 'ISSUED')
      throw businessRule('Only a submitted record summary takes its declare no. here');
    if (String(doc.declareNo ?? '').trim())
      throw conflict(`This record summary already has declare no. ${doc.declareNo}`);
    const approved = doc.reviewStatus === 'CHECKED';
    let recordId = doc.accountingRecordId as string | null;
    // In the ledger already, on a declaration still pending: customs' number goes on it.
    if (recordId) {
      const [d] = await queryRows<{ id: string; declareNo: string | null }>(
        tx,
        sql`SELECT d.id, d.declare_no AS "declareNo" FROM accounting_records a
            JOIN customs_declarations d ON d.id = a.declaration_id WHERE a.id = ${recordId}`,
      );
      if (d && !d.declareNo) {
        const [taken] = await queryRows<{ reference: string }>(
          tx,
          sql`SELECT s.reference FROM customs_declarations x JOIN shipments s ON s.id = x.shipment_id
              WHERE upper(x.declare_no) = upper(${declareNo}) AND x.deleted_at IS NULL LIMIT 1`,
        );
        if (taken) throw conflict(`${declareNo} is already declared on ${taken.reference}`);
        await tx
          .update(customsDeclarations)
          .set({ declareNo })
          .where(eq(customsDeclarations.id, d.id));
      }
      await tx.update(recordSummaries).set({ declareNo }).where(eq(recordSummaries.id, id));
      await audit(
        tx,
        {
          action: 'UPDATE',
          entity: 'record_summaries',
          entityId: id,
          before: { declareNo: null },
          after: { declareNo },
        },
        req,
      );
      return [];
    }
    if (!recordId)
      recordId = approved
        ? await ledgerRowByDeclareNo(tx, { ...doc, declareNo }, req, 'record summary')
        : ((
            await linkSummary(tx, 'record-summaries', {
              clientId: doc.clientId,
              declareNo,
              accountingRecordId: null,
            } as Input)
          ).accountingRecordId as string | null);
    if (approved && recordId) {
      const lines = await tx
        .select({
          description: recordSummaryLines.description,
          qty: recordSummaryLines.qty,
          unitPrice: recordSummaryLines.unitPrice,
        })
        .from(recordSummaryLines)
        .where(eq(recordSummaryLines.recordSummaryId, id));
      recordId = (await summaryRecord(tx, id, recordId, lines, req, true)) ?? recordId;
    }
    await tx
      .update(recordSummaries)
      .set({ declareNo, accountingRecordId: recordId, ...(await ledgerNumbers(tx, recordId)) })
      .where(eq(recordSummaries.id, id));
    let numbered: AssignedNumbers[] = [];
    if (approved && recordId) {
      await summaryToLedger(tx, id, recordId, req);
      numbered = await numberEligible(tx, req);
    }
    await audit(
      tx,
      {
        action: 'UPDATE',
        entity: 'record_summaries',
        entityId: id,
        before: { declareNo: null, accountingRecordId: doc.accountingRecordId },
        after: { declareNo, accountingRecordId: recordId },
      },
      req,
    );
    return numbered;
  });
}

/**
 * Who hears about a record summary: every active Operations user who can see its client, plus
 * whoever created it.
 */
function recordSummaryRecipients(recordSummaryId: string, createdById: string | null) {
  return sql`(
    SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
    JOIN record_summaries t ON t.id = ${recordSummaryId}::uuid
    WHERE r.code = 'OPERATOR' AND u.is_active AND u.deleted_at IS NULL
      AND (u.client_ids IS NULL OR t.client_id = ANY(u.client_ids))
    UNION
    SELECT id FROM users WHERE id = ${createdById}::uuid AND deleted_at IS NULL
  )`;
}

/* ---------- The broker's inbox ---------- */

const MESSAGE_COLUMNS = sql`m.id, m.credit_note_id AS "creditNoteId", t.cn_no AS number,
  t.declare_no AS "declareNo", cl.code AS "clientCode", cl.name AS "clientName", m.kind, m.body,
  u.full_name AS "senderName", m.created_at AS "createdAt", m.read_at AS "readAt",
  to_char(t.cn_date, 'YYYY-MM-DD') AS date, t.status, x.direction, x.transport_mode AS "transportMode",
  t.quantity_text AS "quantityText", po.short_name AS port, t.total::text AS total`;
const MESSAGE_FROM = sql`FROM credit_note_messages m
  JOIN credit_notes t ON t.id = m.credit_note_id JOIN clients cl ON cl.id = t.client_id
  LEFT JOIN users u ON u.id = m.sender_id
  LEFT JOIN ports po ON po.id = t.port_id
  LEFT JOIN accounting_records a ON a.id = t.accounting_record_id
  LEFT JOIN LATERAL (
    SELECT s.direction, s.transport_mode
    FROM customs_declarations d JOIN shipments s ON s.id = d.shipment_id
    WHERE d.id = a.declaration_id
       OR (a.declaration_id IS NULL AND d.deleted_at IS NULL AND lower(d.declare_no) = lower(t.declare_no))
    ORDER BY d.created_at DESC LIMIT 1
  ) x ON true`;

// Only "Revised" messages: Approved ones sent before approvals stopped being sent are left out.

export async function creditNoteInbox(
  userId: string,
): Promise<{ data: CreditNoteMessage[]; unread: number }> {
  const data = await queryRows<CreditNoteMessage>(
    db,
    sql`SELECT ${MESSAGE_COLUMNS} ${MESSAGE_FROM}
        WHERE m.recipient_id = ${userId} AND m.kind = 'REVISED'
        ORDER BY m.created_at DESC LIMIT 50`,
  );
  const [r] = await queryRows<{ n: number }>(
    db,
    sql`SELECT count(*)::int AS n FROM credit_note_messages
        WHERE recipient_id = ${userId} AND read_at IS NULL AND kind = 'REVISED'`,
  );
  return { data, unread: r?.n ?? 0 };
}

/** Marks my messages read: one, or all when no id is given. */
export async function markCreditNoteMessagesRead(userId: string, id?: string): Promise<void> {
  await db.execute(
    sql`UPDATE credit_note_messages SET read_at = now()
        WHERE recipient_id = ${userId} AND read_at IS NULL ${id ? sql`AND id = ${id}` : sql``}`,
  );
}

/** Accounting's messages about one credit note, newest first (the editor's banner). */
export async function creditNoteMessagesFor(id: string): Promise<CreditNoteMessage[]> {
  return queryRows<CreditNoteMessage>(
    db,
    sql`SELECT ${MESSAGE_COLUMNS} ${MESSAGE_FROM}
        WHERE m.credit_note_id = ${id} ORDER BY m.created_at DESC LIMIT 20`,
  );
}

/* ---------- Operations' Record Summary inbox ---------- */

// Only "Revised" messages: Approved ones sent before approvals stopped being sent are left out.

export async function recordSummaryInbox(
  userId: string,
): Promise<{ data: RecordSummaryMessage[]; unread: number }> {
  const data = await queryRows<RecordSummaryMessage>(
    db,
    sql`SELECT m.id, m.record_summary_id AS "recordSummaryId", t.inv_no AS "invNo",
          t.declare_no AS "declareNo", cl.name AS "clientName", m.kind, m.body,
          u.full_name AS "senderName", m.created_at AS "createdAt", m.read_at AS "readAt",
          to_char(t.summary_date, 'YYYY-MM-DD') AS date, t.status, t.direction,
          t.transport_mode AS "transportMode", t.quantity_text AS "quantityText",
          po.short_name AS port, t.total::text AS total
        FROM record_summary_messages m
        JOIN record_summaries t ON t.id = m.record_summary_id
        JOIN clients cl ON cl.id = t.client_id
        LEFT JOIN users u ON u.id = m.sender_id
        LEFT JOIN ports po ON po.id = t.port_id
        WHERE m.recipient_id = ${userId} AND m.kind = 'REVISED'
        ORDER BY m.created_at DESC LIMIT 50`,
  );
  const [r] = await queryRows<{ n: number }>(
    db,
    sql`SELECT count(*)::int AS n FROM record_summary_messages
        WHERE recipient_id = ${userId} AND read_at IS NULL AND kind = 'REVISED'`,
  );
  return { data, unread: r?.n ?? 0 };
}

/** Marks my Record Summary messages read: one, or all when no id is given. */
export async function markRecordSummaryMessagesRead(userId: string, id?: string): Promise<void> {
  await db.execute(
    sql`UPDATE record_summary_messages SET read_at = now()
        WHERE recipient_id = ${userId} AND read_at IS NULL ${id ? sql`AND id = ${id}` : sql``}`,
  );
}
