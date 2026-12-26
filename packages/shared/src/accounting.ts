/**
 * Accounting formulas ported from accounting-engine.html (`pushMonthlyRow`,
 * `renderTaxPreview`). The API calls these to compute and STORE totals; the web
 * app calls the same functions only to preview values while a form is edited.
 */
import {
  round2,
  sumMoney,
  toCents,
  fromCents,
  lineAmount,
  usdToKhr,
  toNumber,
  type Decimalish,
} from './money';

/**
 * The VAT percent before any change in Settings → Invoice Management. Each document stores the
 * percent in force on its own date, so a later change never alters documents already made.
 */
export const DEFAULT_VAT_PERCENT = 10;

/** One dated VAT percent (Settings → Invoice Management): in force from its date on. */
export interface VatRate {
  id: string;
  effectiveDate: string;
  /** e.g. "10.00". */
  percent: string;
  note: string | null;
}

/** The VAT percent in force on a date (YYYY-MM-DD): the latest rate dated on/before it. */
export function vatPercentOn(
  rates: readonly Pick<VatRate, 'effectiveDate' | 'percent'>[] | undefined,
  date: string | null | undefined,
): number {
  let best: Pick<VatRate, 'effectiveDate' | 'percent'> | undefined;
  for (const r of rates ?? [])
    if ((!date || r.effectiveDate <= date) && (!best || r.effectiveDate > best.effectiveDate))
      best = r;
  return best ? Number(best.percent) : DEFAULT_VAT_PERCENT;
}

/** 10 → "10", "12.50" → "12.5". */
export const fmtVatPercent = (percent: Decimalish): string =>
  String(Number(toNumber(percent).toFixed(2)));

/** "VAT 10%": a line's Mark and the column / total label. */
export const vatLabel = (percent: Decimalish = DEFAULT_VAT_PERCENT): string =>
  `VAT ${fmtVatPercent(percent)}%`;

/** A tax invoice's own tax names, set in place of VAT (e.g. ពន្ធកាត់ទុក / WHT). */
export interface TaxNames {
  taxNameKm?: string | null | undefined;
  taxNameEn?: string | null | undefined;
}

/**
 * How a tax invoice prints its tax, at its percent: VAT ("អាករ 10%" / "VAT (10%)" over the
 * column, "អាករលើតម្លៃបន្ថែម (VAT 10%)" beside the total), or the names it was given instead
 * ("ពន្ធកាត់ទុក (15%)"). `short` is the editor's one-line label.
 */
export function taxInvoiceLabels(
  percent: Decimalish = DEFAULT_VAT_PERCENT,
  names: TaxNames = {},
): { columnKm: string; columnEn: string; total: string; short: string } {
  const p = fmtVatPercent(percent);
  const km = names.taxNameKm?.trim() ?? '';
  const en = names.taxNameEn?.trim() ?? '';
  if (!km && !en)
    return {
      columnKm: `អាករ ${p}%`,
      columnEn: `VAT (${p}%)`,
      total: `អាករលើតម្លៃបន្ថែម (VAT ${p}%)`,
      short: vatLabel(percent),
    };
  return {
    columnKm: km ? `${km} (${p}%)` : '',
    columnEn: en ? `${en} (${p}%)` : '',
    total: km && en ? `${km} (${en} ${p}%)` : `${km || en} (${p}%)`,
    short: `${en || km} ${p}%`,
  };
}

const vatOf = (amount: number, percent: Decimalish) => round2((amount * toNumber(percent)) / 100);

export interface LedgerInput {
  clearFee: Decimalish;
  thc: Decimalish;
  otherPay: Decimalish;
  /** "CM" — commission paid out. Comes from the client's `commission_usd` setting. */
  commission: Decimalish;
  /** "INV (REVENUE)" — service revenue on the tax invoice, before VAT. */
  invRevenue: Decimalish;
  /** "DIS" — disbursement total re-billed to the client. */
  disTotal: Decimalish;
  /** "DN TOTAL" — debit note total re-billed to the client. */
  dnTotal: Decimalish;
}

export interface LedgerTotals {
  vat: number;
  totalInflow: number;
  totalOutflow: number;
  netProfit: number;
}

/**
 * Net profit = (INV revenue + DIS + DN total) − (clear fee + THC + CM + other pay).
 * VAT (the row's percent, 10% by default) is computed on INV revenue but is pass-through: it is
 * NOT part of profit.
 */
export function computeLedger(
  i: LedgerInput,
  vatPercent: Decimalish = DEFAULT_VAT_PERCENT,
): LedgerTotals {
  const vat = vatOf(toNumber(i.invRevenue), vatPercent);
  const inflowC = toCents(i.invRevenue) + toCents(i.disTotal) + toCents(i.dnTotal);
  const outflowC =
    toCents(i.clearFee) + toCents(i.thc) + toCents(i.commission) + toCents(i.otherPay);
  return {
    vat: fromCents(toCents(vat)),
    totalInflow: fromCents(inflowC),
    totalOutflow: fromCents(outflowC),
    netProfit: fromCents(inflowC - outflowC),
  };
}

export interface TaxLineInput {
  qty: Decimalish;
  unitPrice: Decimalish;
  /** Defaults to true. Disbursements are VAT 0%. */
  vatable?: boolean;
}

export interface TaxLineTotals {
  subtotal: number;
  vat: number;
  amount: number;
}

export function computeTaxLine(
  line: TaxLineInput,
  vatPercent: Decimalish = DEFAULT_VAT_PERCENT,
): TaxLineTotals {
  const subtotal = lineAmount(line.qty, line.unitPrice);
  const vat = line.vatable === false ? 0 : vatOf(subtotal, vatPercent);
  return { subtotal, vat, amount: round2(subtotal + vat) };
}

export interface TaxDocumentTotals {
  subtotal: number;
  vat: number;
  total: number;
  subtotalKhr: number;
  vatKhr: number;
  totalKhr: number;
}

/**
 * Totals for a bilingual tax invoice. VAT is computed per line and summed, and the
 * KHR figures are converted from the USD totals (as in the prototype), rounded to riel.
 */
export function computeTaxDocument(
  lines: TaxLineInput[],
  exchangeRate: Decimalish,
  vatPercent: Decimalish = DEFAULT_VAT_PERCENT,
): TaxDocumentTotals {
  const computed = lines.map((l) => computeTaxLine(l, vatPercent));
  const subtotal = sumMoney(computed.map((l) => l.subtotal));
  const vat = sumMoney(computed.map((l) => l.vat));
  const total = round2(subtotal + vat);
  return {
    subtotal,
    vat,
    total,
    subtotalKhr: usdToKhr(subtotal, exchangeRate),
    vatKhr: usdToKhr(vat, exchangeRate),
    totalKhr: usdToKhr(total, exchangeRate),
  };
}

/** Sum of qty × price lines (credit notes, debit notes, record summaries). */
export function computeLinesTotal(lines: { qty: Decimalish; unitPrice: Decimalish }[]): number {
  return sumMoney(lines.map((l) => lineAmount(l.qty, l.unitPrice)));
}

/** A Mark that charges VAT: "VAT 10%", "VAT 12.5%". */
export const isVatMark = (mark: string | null | undefined): boolean =>
  /^\s*VAT\s*[\d.]+\s*%\s*$/i.test(mark ?? '');

/**
 * Credit notes and record summaries: GS's own services, charged with VAT on top (the
 * document's percent) and billed on the tax invoice. That is the import / export processing
 * fee, and any other line whose Mark reads "VAT 10%" (a service added later). Every other line
 * is a pass-through.
 */
export const isVatChargedLine = (
  description: string | null | undefined,
  mark?: string | null,
): boolean =>
  /^\s*(IMPORT|EXPORT)\s+PROCESSING\s+FEE\b/i.test(description ?? '') || isVatMark(mark);

/** The multiplier a VAT-charged line's amount takes: 10% → 1.1. */
export const vatFactor = (vatPercent: Decimalish = DEFAULT_VAT_PERCENT): number =>
  Number(((100 + toNumber(vatPercent)) / 100).toFixed(4));

/** A credit note / record summary line's subtotal: qty × price, plus VAT on the processing fee. */
export function chargeLineAmount(
  line: {
    description?: string | null;
    mark?: string | null;
    qty: Decimalish;
    unitPrice: Decimalish;
  },
  vatPercent: Decimalish = DEFAULT_VAT_PERCENT,
): number {
  const amount = lineAmount(line.qty, line.unitPrice);
  return isVatChargedLine(line.description, line.mark)
    ? lineAmount(amount, vatFactor(vatPercent))
    : amount;
}

/**
 * A record summary's standard breakdown ("Updated IM & EX -Record Summary-R.xlsx"), import and
 * export; each with its usual Mark. Prices are filled in per shipment.
 */
export const RECORD_SUMMARY_ITEMS: Record<
  'IMPORT' | 'EXPORT',
  readonly (readonly [description: string, mark: string])[]
> = {
  IMPORT: [
    ['IMPORT PROCESSING FEE', 'VAT 10%'],
    ['THC FEE', 'Receipt'],
    ['CUSTOMS PROCESSING FEE', 'Receipt'],
    ['LOLO AT PORT', 'Receipt'],
    ['LOLO EMPTY CONTAINER', 'Receipt'],
    ['WAREHOUSE / STORAGE FEE', 'Receipt'],
    ['TRUCKING FEE', ''],
    ['INCREASE TRUCKING FEE', ''],
    ['EXTRA TRUCKING FEE', ''],
    ['HANDLING FEE', ''],
    ['PERMIT FEE', ''],
    ['SERVICE TAXATION', ''],
    ['DOCUMENT FEE', ''],
    ['MISSING INSURANCE', ''],
    ['FUEL SURCHARGE', ''],
    ['RETURN EMPTY CONTAINER', ''],
    ['EXPRESS PERMIT FEE', ''],
    ['RED SIGNAL', ''],
    ['TRUCK STAND FEE', ''],
    ['OVER WEIGHT', ''],
    ['ADDITIONAL DECLARATION', ''],
    ['OT DOCUMENT', ''],
    ['SCAN FEE', ''],
    ['TRUCKING TO SECOND PLACE', ''],
  ],
  EXPORT: [
    ['EXPORT PROCESSING FEE', 'VAT 10%'],
    ['HBL FEE', 'Receipt'],
    ['CUSTOMS PROCESSING FEE', 'Receipt'],
    ['LOLO AT PORT', 'Receipt'],
    ['LOLO EMPTY CONTAINER', 'Receipt'],
    ['WAREHOUSE / STORAGE FEE', ''],
    ['TRUCKING FEE', ''],
    ['HANDLING FEE', ''],
    ['DOCUMENT FEE', ''],
    ['FUEL SURCHARGE', ''],
    ['SERVICE TAXATION', ''],
    ['PETROL ALLOWANCE FEE', ''],
    ['RED SIGNAL', ''],
    ['TRUCKING STANDBY FEE', ''],
    ['OVER WEIGHT', ''],
    ['ADDITIONAL DECLARATION', ''],
    ['OT DOCUMENT', ''],
    ['OT INSPECTION', ''],
    ['OT CHECK IN SUNDAY', ''],
    ['INCREASE TRUCKING FEE', ''],
    ['LOCK SEAL DRYPORT', ''],
    ['APPLY CO FOR INV:', ''],
    ['EQMC FOR INV:', ''],
  ],
};

/** The standard breakdown with the processing fee's Mark showing the given VAT percent. */
export const recordSummaryItems = (
  direction: 'IMPORT' | 'EXPORT',
  vatPercent: Decimalish = DEFAULT_VAT_PERCENT,
): (readonly [description: string, mark: string])[] =>
  RECORD_SUMMARY_ITEMS[direction].map(([d, m]) =>
    isVatChargedLine(d) ? ([d, vatLabel(vatPercent)] as const) : ([d, m] as const),
  );

/**
 * A line's Mark at the document's VAT percent: a "VAT 10%" Mark (the processing fee, or another
 * tax invoice line) follows the percent (e.g. "VAT 12%"); any other Mark stays as typed.
 */
export const vatMark = (
  line: { description?: string | null; mark?: string | null },
  vatPercent: Decimalish = DEFAULT_VAT_PERCENT,
): string | null => (isVatMark(line.mark) ? vatLabel(vatPercent) : (line.mark ?? null));

/** Charges billed per set, whatever the shipment. */
export const PER_SET_CHARGES = [
  'PERMIT FEE',
  'SERVICE TAXATION',
  'MISSING INSURANCE',
  'DOCUMENT FEE',
];

/** Short and older forms of a container size and their full name (20G → 20GP, 40H → 40HQ). */
const SIZE_TYPE: Record<string, string> = { G: 'GP', GP: 'GP', H: 'HQ', HQ: 'HQ', HC: 'HQ' };

/**
 * A container size in full, with no apostrophe, as every bill shows it: "40'HQ", "40H" → 40HQ,
 * "20'GP", "20G" → 20GP, "40G" → 40GP, "45H" → 45HQ. A 20-foot is always a GP ("20H" was an
 * old misprint of it). Several ("40H,20G") come out as "40HQ, 20GP". Anything else is left
 * as it is (a bare "40'" has no type to add).
 */
export function containerUnit(size: string): string {
  const parts = size.split(',').map((p) => p.trim());
  const full = parts.map((p) => {
    const m = /^(\d{2})\s*'?\s*(GP|HQ|HC|G|H)$/i.exec(p);
    if (!m) return p;
    return `${m[1]}${m[1] === '20' ? 'GP' : SIZE_TYPE[m[2]!.toUpperCase()]}`;
  });
  return full.join(', ');
}

/**
 * The unit a shipment's charges are billed in: its container size (40HQ), or SHIP for air,
 * LCL and anything without a size.
 */
export function shipmentChargeUnit(s: {
  transportMode?: string | null;
  loadType?: string | null;
  containerSize?: string | null;
}): string {
  if (s.transportMode === 'AIR' || s.loadType === 'LCL' || !s.containerSize?.trim()) return 'SHIP';
  return containerUnit(s.containerSize);
}

/** Charges billed per invoice ("APPLY CO FOR INV: JRA26051"), matched on the description's start. */
const PER_INV_CHARGES = /^(APPLY\s+CO|EQMC)\s+FOR\s+INV\b/i;

/**
 * A credit note / record summary line's unit: SET for the per-set charges, INV for the per-invoice
 * ones, else the shipment's.
 */
export function chargeLineUnit(description: string | null | undefined, shipUnit: string): string {
  const d = (description ?? '').trim();
  if (PER_INV_CHARGES.test(d)) return 'INV';
  return PER_SET_CHARGES.includes(d.toUpperCase()) ? 'SET' : shipUnit;
}

/**
 * A unit that follows the shipment (SHIP, SET or a container size: 20GP, 40HQ, 40'). Others
 * (DAY, CBM, TRUCK 5T…) were picked on purpose and are left alone.
 */
export const isShipmentUnit = (unit: string | null | undefined): boolean =>
  /^(SHIP|SET|\d{2}'?\s*[A-Z]{0,2})$/i.test((unit ?? '').trim());

/** Billing charges billed per truck or per shipment rather than per container. */
const BILLING_UNITS: [RegExp, string][] = [
  [/^INCREASE\s+TRUCKING\b/i, 'TRUCK'],
  [/^SERVICE\s+TAXATION\b/i, 'SHIP'],
];

/**
 * A tax invoice, DIS or debit note line's U/M: the container size in full (40HQ, 20GP; never
 * 40'HQ or 40H), SHIP for air / LCL, TRUCK for the increased trucking fee, SHIP for service
 * taxation. A unit picked on purpose (DAY, CBM…) stays.
 */
export function billingUnit(
  description: string | null | undefined,
  unit: string | null | undefined,
): string {
  const u = (unit ?? '').trim();
  if (!isShipmentUnit(u)) return containerUnit(u);
  // Typed in the sheet's short form (40H, 40G…): the user set it, keep the size (in full).
  if (/^\d{2}[A-Z]$/i.test(u)) return containerUnit(u.toUpperCase());
  const fixed = BILLING_UNITS.find(([re]) => re.test((description ?? '').trim()));
  if (fixed) return fixed[1];
  return containerUnit(u.toUpperCase());
}

/** A line's unit once the shipment's unit or the line's description changed. */
export const followShipmentUnit = (
  line: { description?: string | null; unit?: string | null },
  shipUnit: string,
): string =>
  isShipmentUnit(line.unit) ? chargeLineUnit(line.description, shipUnit) : (line.unit ?? '');

/**
 * Where a record summary line goes ("Accountant (Monthly) data flow"):
 * - INV: the Import / Export Processing Fee and any line marked "VAT 10%" (GS's services,
 *   VAT on top);
 * - DIS: every line marked "Receipt" (paid on the client's behalf and re-billed at cost),
 *   except LOLO Empty Container, which is billed on the debit note even with a receipt;
 * - DN: everything else (trucking, handling, document, permit, LOLO empty container…).
 * Lines saved while a Type was picked on the summary (Nov 2026) keep it until saved again;
 * the Type column is gone (2026-11-28), so every line now follows the rule.
 */
export const RECORD_SUMMARY_LEDGER_GROUPS = ['INV', 'DIS', 'DN'] as const;
export type RecordSummaryLedgerGroup = (typeof RECORD_SUMMARY_LEDGER_GROUPS)[number];
/** How a line's Type reads on screen. */
export const RECORD_SUMMARY_GROUP_LABEL: Record<RecordSummaryLedgerGroup, string> = {
  INV: 'Tax',
  DIS: 'DIS',
  DN: 'DN',
};
export function recordSummaryLedgerGroup(
  description: string,
  mark?: string | null,
  ledgerType?: string | null,
): RecordSummaryLedgerGroup {
  if (ledgerType === 'INV' || ledgerType === 'DIS' || ledgerType === 'DN') return ledgerType;
  if (isVatChargedLine(description, mark)) return 'INV';
  if (/^\s*LOLO\s+EMPTY\s+CONTAINER\b/i.test(description)) return 'DN';
  if (/^\s*receipts?\s*$/i.test(mark ?? '')) return 'DIS';
  return 'DN';
}

/** The THC / HBL fee line: the THC the ledger pays out (also re-billed in DIS by its receipt). */
export const isThcLine = (description: string): boolean => /^\s*(THC|HBL)\b/i.test(description);

/**
 * The Monthly Ledger amounts a checked record summary fills: INV (processing fee before VAT),
 * DIS / REIM (receipt lines), DN (the rest) and THC (the THC / HBL fee).
 */
export function recordSummaryLedger(
  lines: {
    description: string;
    mark?: string | null;
    ledgerType?: string | null;
    qty: Decimalish;
    unitPrice: Decimalish;
  }[],
): { invRevenue: number; thc: number; disTotal: number; dnTotal: number } {
  const sum = (keep: (l: (typeof lines)[number]) => boolean) =>
    sumMoney(lines.filter(keep).map((l) => lineAmount(l.qty, l.unitPrice)));
  const group = (g: RecordSummaryLedgerGroup) => (l: (typeof lines)[number]) =>
    recordSummaryLedgerGroup(l.description, l.mark, l.ledgerType) === g;
  return {
    invRevenue: sum(group('INV')),
    thc: sum((l) => isThcLine(l.description)),
    disTotal: sum(group('DIS')),
    dnTotal: sum(group('DN')),
  };
}

/** Sum of credit note / record summary lines (see {@link chargeLineAmount}). */
export function computeChargeLinesTotal(
  lines: {
    description?: string | null;
    mark?: string | null;
    qty: Decimalish;
    unitPrice: Decimalish;
  }[],
  vatPercent: Decimalish = DEFAULT_VAT_PERCENT,
): number {
  return sumMoney(lines.map((l) => chargeLineAmount(l, vatPercent)));
}

/**
 * Issue date of a tax invoice, disbursement or debit note = the next working day after the
 * customs declaration (clearance) date: Saturdays, Sundays and the given Cambodian public
 * holidays (YYYY-MM-DD) are skipped, however many in a row (Friday → Monday; Friday before a
 * holiday Monday → Tuesday). Documents use {@link invoiceIssueDate}, which keeps a shipment
 * in its clearance month. Works on plain YYYY-MM-DD strings, so the result doesn't depend on
 * the server's time zone.
 */
export function nextBusinessDay(
  isoDate: string,
  holidays: ReadonlySet<string> = new Set(),
): { date: string; weekday: string } {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) throw new Error(`Invalid ISO date: ${isoDate}`);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const off = () => {
    const dow = dt.getUTCDay();
    return dow === 0 || dow === 6 || holidays.has(dt.toISOString().slice(0, 10));
  };
  // At least one day on; then on past weekends and holidays (a year has well under 200).
  dt.setUTCDate(dt.getUTCDate() + 1);
  for (let guard = 0; off() && guard < 200; guard++) dt.setUTCDate(dt.getUTCDate() + 1);
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return { date: dt.toISOString().slice(0, 10), weekday: weekdays[dt.getUTCDay()]! };
}

/**
 * Issue date of a shipment's tax invoice, DIS and debit note: the next working day after
 * clearance, but never in a later month. When that day falls in the next month (cleared on
 * the month's last day, or on Fri 30 Oct with the 31st a Saturday), the clearance date
 * itself, even a Saturday: a shipment cleared in a month is invoiced in that month.
 */
export function invoiceIssueDate(
  clearanceDate: string,
  holidays: ReadonlySet<string> = new Set(),
): { date: string; weekday: string } {
  const next = nextBusinessDay(clearanceDate, holidays);
  if (next.date.slice(0, 7) === clearanceDate.slice(0, 7)) return next;
  const [y, m, d] = clearanceDate.split('-').map(Number);
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return {
    date: clearanceDate,
    weekday: weekdays[new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()]!,
  };
}
