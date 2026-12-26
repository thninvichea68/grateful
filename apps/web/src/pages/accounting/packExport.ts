import type { Workbook, Worksheet } from 'exceljs';
import {
  amountInWords,
  type BillingPack,
  type BillingStatement,
  type PaymentMethod,
} from '@gs/shared';
import type { CompanyInfo } from '../../features/accounting';
import { api } from '../../lib/api';
import { saveBlob } from '../../lib/files';
import {
  checklistRows,
  statementHeads,
  statementReceipts,
  type ReceiptView,
} from '../print/PrintBillingPage';
import { periodCode, periodRange, periodTitle, type PackPart } from './billingUi';
import {
  a4Sheet,
  addDocSheet,
  addPairSheet,
  box,
  dateCell,
  docCells,
  DOUBLE,
  EN,
  f,
  height,
  invoiceSheetName,
  logoImage,
  longDate,
  masthead,
  MONEY,
  MONEY3,
  num,
  put,
  px,
  rule,
  stamp,
  THICK,
  THIN,
  type Value,
  workbookBlob,
} from './invoiceExport';
import { logoDataUrl } from './recordSummaryExport';

/*
 * A client's month as one workbook, laid out like the printed month pack
 * (print/PrintBillingPage.tsx + billingPrint.module.css): each document's sheet (a shipment's
 * tax invoice and disbursement side by side on one, a page each), the two
 * account statements (amounts linked to the document sheets), the official receipts (two A5
 * receipts to an A4 page) and the handover checklist. Same parts and documents as the print.
 */

/** "JR_SEP-2026_Pack". */
export const packFileName = (code: string, month: string) =>
  `${code}_${periodCode(month)}_Pack`.replace(/[^A-Za-z0-9._-]+/g, '_');

const todayIso = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format(new Date());

export async function exportPackExcel(opts: {
  clientId: string;
  month: string;
  parts: readonly PackPart[];
  /** One shipment's row: its tax invoice, disbursement and debit note only. */
  record?: { id: string; label: string };
}) {
  const [pack, company, logo, { default: ExcelJS }] = await Promise.all([
    api<BillingPack>(`/accounting/billing/${opts.clientId}/pack`, {
      query: { month: opts.month, recordId: opts.record?.id },
    }),
    api<CompanyInfo>('/meta/company'),
    logoDataUrl(),
    import('exceljs'),
  ]);
  const wb = new ExcelJS.Workbook();
  const parts = opts.record ? (['docs'] as const) : opts.parts;
  buildPackWorkbook(wb, pack, company, logo, opts.month, parts, todayIso());
  if (!wb.worksheets.length) throw new Error('Nothing to export for these choices yet.');
  const name = opts.record
    ? `${pack.client.code}_${opts.record.label}`.replace(/[^A-Za-z0-9._-]+/g, '_')
    : packFileName(pack.client.code, opts.month);
  saveBlob(await workbookBlob(wb), `${name}.xlsx`);
}

export function buildPackWorkbook(
  wb: Workbook,
  pack: BillingPack,
  c: CompanyInfo,
  logo: string | null,
  month: string,
  parts: readonly PackPart[],
  today: string,
) {
  const on = (k: PackPart) => parts.includes(k);
  // Each document's grand total cell, by number, for the statements' formulas.
  const totals = new Map<string, string>();
  if (on('docs'))
    for (let i = 0; i < pack.docs.length; i++) {
      const d = pack.docs[i]!;
      // A shipment's tax invoice and the disbursement after it share a sheet, as in the
      // client's workbook.
      const next = pack.docs[i + 1];
      if (
        d.type === 'tax-invoices' &&
        next?.type === 'disbursements' &&
        d.accountingRecordId &&
        next.accountingRecordId === d.accountingRecordId
      ) {
        const [a, b] = addPairSheet(wb, d, next, c, logo, invoiceSheetName(d));
        if (d.number) totals.set(d.number, a);
        if (next.number) totals.set(next.number, b);
        i += 1;
        continue;
      }
      const ref = addDocSheet(wb, d, c, logo, invoiceSheetName(d));
      if (d.number) totals.set(d.number, ref);
    }
  for (const kind of ['INVOICE', 'DEBIT_NOTE'] as const)
    if (on(`st-${kind}`) && pack.statements[kind].lines.length)
      statementSheet(wb, pack, month, kind === 'INVOICE', c, logo, totals);
  const receipts = (['INVOICE', 'DEBIT_NOTE'] as const)
    .filter((kind) => on('receipts') || parts.includes(`rc-${kind}` as PackPart))
    .flatMap((kind) => statementReceipts(pack, month, kind));
  if (receipts.length) receiptSheet(wb, receipts, c, logo);
  if (on('checklist')) checklistSheet(wb, pack, c, today);
}

/* ------------------------------ Account statements ------------------------------ */

/** As printed: ST-INV with the invoice's letterhead, STA-DN with none. */
function statementSheet(
  wb: Workbook,
  pack: BillingPack,
  month: string,
  inv: boolean,
  c: CompanyInfo,
  logo: string | null,
  totals: Map<string, string>,
) {
  const st: BillingStatement = pack.statements[inv ? 'INVOICE' : 'DEBIT_NOTE'];
  const ws = a4Sheet(wb, inv ? 'Statement INV' : 'Statement DN', {
    left: 8,
    right: 8,
    top: 10,
    bottom: 10,
  });
  // JR: the invoice statement's amounts in Invoice / Dis / Total columns, no Currency.
  const split = inv && pack.amountColumns;
  ws.columns = split
    ? px(36, 86, 92, 96, 140, 106, 96, 92)
    : inv
      ? px(40, 95, 110, 110, 200, 70, 108)
      : px(40, 100, 140, 250, 80, 123);
  const n = split ? 8 : inv ? 7 : 6;
  // The last column before the amounts (REF).
  const refCol = inv ? 5 : 4;
  // About how many 8.5pt characters fit on one line of the REF column.
  const refChars = Math.floor((split ? 140 : inv ? 200 : 250) / 6.5);
  const ALL: [number, number] = [1, n];
  // Printed for checking before the documents are issued.
  stamp(ws, 1, n, st.drafts > 0 ? 'DRAFT' : 'ISSUED');
  height(ws, 1, 14);
  let r = inv ? masthead(wb, ws, c, logo, n, 2) : 2;
  height(ws, r, 16);
  put(ws, r + 1, ALL, 'Account Statement', f(EN, 17, { bold: true }), 'center');
  height(ws, r + 1, 24);
  put(ws, r + 2, ALL, `Date: ${periodRange(month)}`, f(EN, 10.5, { bold: true }), 'center');
  height(ws, r + 2, 16);
  height(ws, r + 3, 16);
  r += 4;

  // Bill to: the name in bold over the address, in the left 62%.
  const name = `CUSTOMER: ${(pack.client.legalName ?? pack.client.name).toUpperCase()}`;
  const address = pack.client.address ? `ADDRESS: ${pack.client.address.toUpperCase()}` : '';
  const span: [number, number] = [1, refCol];
  put(ws, r, span, name, f(EN, 9, { bold: true }));
  height(ws, r, 14);
  put(ws, r + 1, span, address, f(EN, 8), 'left', { wrap: true, valign: 'top' });
  height(ws, r + 1, 12 * Math.max(1, Math.ceil(address.length / 85)));
  height(ws, r + 2, 14);
  r += 3;

  // A boxed table: ruled heading cells, open rows, the balance between a thin and a heavy rule.
  const heads = statementHeads(st.kind, pack.amountColumns);
  const cell = f(EN, 8.5);
  heads.forEach((t, i) =>
    Object.assign(put(ws, r, [i + 1, i + 1], t, cell, 'center'), { border: box() }),
  );
  height(ws, r, 15);
  ws.pageSetup.printTitlesRow = `${r}:${r}`; // the headings again on each page
  const sides = (row: number) => {
    ws.getCell(row, 1).border = { ...ws.getCell(row, 1).border, left: THIN };
    ws.getCell(row, n).border = { ...ws.getCell(row, n).border, right: THIN };
  };
  height(ws, r + 1, 5);
  sides(r + 1);
  r += 2;
  const first = r;
  st.lines.forEach((l, i) => {
    // Date, numbers and REF point at the documents' own cells when they are in the workbook
    // and hold the same (sample sheet): the tax invoice's, else the disbursement's.
    const at = (cell: { ref: string; value: string | number } | undefined, value: Value) =>
      cell && value !== '' && cell.value === value ? { formula: cell.ref, result: value } : value;
    const main = docCells(wb, inv ? l.invNo || l.disNo : l.dnNo);
    const date = at(main.date, longDate(l.date));
    // A shipment billed on its disbursement only has no tax invoice: "NON".
    const docs = inv
      ? [
          l.invNo ? at(docCells(wb, l.invNo).number, l.invNo) : 'NON',
          at(docCells(wb, l.disNo).number, l.disNo ?? ''),
        ]
      : [at(docCells(wb, l.dnNo).number, l.dnNo ?? '')];
    const values: Value[] = [
      i + 1,
      typeof date === 'string' ? dateCell(l.date) : date,
      ...docs,
      l.ref ? at(main.bl, l.ref) : 'NON',
      ...(split ? [] : ['USD']),
    ];
    values.forEach((v, j) =>
      put(
        ws,
        r,
        [j + 1, j + 1],
        v,
        cell,
        'center',
        j === 1 ? { numFmt: 'dd\\-mmm\\-yyyy' } : j === refCol - 1 ? { wrap: true } : {},
      ),
    );
    // A long REF (a monthly-fee debit note's list of services) wraps onto more lines.
    const rowHeight = 12 * Math.max(1, Math.ceil(String(l.ref ?? '').length / refChars)) + 2;
    // Linked to the documents' sheets when they are in the workbook.
    const linked = (no: string | null, value: string | null) => {
      const ref = no ? totals.get(no) : undefined;
      // No amount of that kind on the line: a dash, as on the printed statement.
      if (!value) return '-';
      return ref ? { formula: ref, result: num(value) } : num(value);
    };
    if (split) {
      const [fc, gc] = [ws.getColumn(n - 2).letter, ws.getColumn(n - 1).letter];
      put(ws, r, [n - 2, n - 2], linked(l.invNo, l.invAmount), cell, 'right', { numFmt: MONEY3 });
      put(ws, r, [n - 1, n - 1], linked(l.disNo, l.disAmount), cell, 'right', { numFmt: MONEY3 });
      put(
        ws,
        r,
        [n, n],
        { formula: `SUM(${fc}${r}:${gc}${r})`, result: num(l.amount) },
        cell,
        'right',
        {
          numFmt: MONEY3,
        },
      );
      sides(r);
      height(ws, r, rowHeight);
      r += 1;
      return;
    }
    const nums = (inv ? [l.invNo, l.disNo] : [l.dnNo]).filter((x): x is string => !!x);
    const refs = nums.map((x) => totals.get(x));
    const amount =
      nums.length && refs.every(Boolean)
        ? { formula: refs.length > 1 ? `SUM(${refs.join(',')})` : refs[0]!, result: num(l.amount) }
        : num(l.amount);
    put(ws, r, [n, n], amount, cell, 'right', { numFmt: MONEY3 });
    sides(r);
    height(ws, r, rowHeight);
    r += 1;
  });
  height(ws, r, 9);
  sides(r);
  const col = ws.getColumn(n).letter;
  r += 1;
  const bold = f(EN, 8.5, { bold: true });
  put(
    ws,
    r,
    [2, refCol],
    {
      richText: [
        { text: 'BALANCE AS  ', font: bold },
        { text: periodCode(month), font: bold },
      ],
    } as never,
    bold,
  );
  // "USD" just before the balance: in the Currency column, or at the right of Amount Dis (JR).
  put(ws, r, [n - 1, n - 1], 'USD', bold, split ? 'right' : 'center');
  put(
    ws,
    r,
    [n, n],
    { formula: `SUM(${col}${first}:${col}${r - 1})`, result: num(st.total) },
    bold,
    'right',
    {
      numFmt: MONEY3,
    },
  );
  rule(ws, r, ALL, 'top', THIN);
  rule(ws, r, ALL, 'bottom', THICK);
  sides(r);
  height(ws, r, 17);
  ws.pageSetup.printArea = `A1:${col}${r}`;
}

/* ------------------------------ Official receipts ------------------------------ */

/** The receipt's payment boxes, in the sheet's order and wording. */
const METHODS: [PaymentMethod, string][] = [
  ['BANK_TRANSFER', 'BANK'],
  ['CASH', 'CASH'],
  ['CHEQUE', 'CHEQUE'],
];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-09-30 → 30-Sep-26, the receipt's date. */
const receiptDate = (iso: string) =>
  `${iso.slice(8, 10)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(2, 4)}`;
const PT_PER_MM = 72 / 25.4;
/** The invoices receipt's letterhead rows (22 + 20 + 14 + 16 pt), which the DN receipt has not. */
const LETTERHEAD_PT = 72;

/** Two A5-landscape receipts to each A4 page, a dashed line between them, as printed. */
function receiptSheet(wb: Workbook, receipts: ReceiptView[], c: CompanyInfo, logo: string | null) {
  // The receipt's own padding (8 mm top, 14 mm sides, 7 mm bottom) is the page margin.
  const ws = a4Sheet(wb, 'Receipts', { left: 14, right: 14, top: 8, bottom: 7 });
  // Label 30 mm · 4 mm · field (50% − 13 mm = 78 mm) · 4 mm · the date side (66 mm).
  ws.columns = px(...[30, 4, 44, 34, 4, 30, 12, 24].map((mm) => mm * 3.78));
  let r = 1;
  receipts.forEach((rc, i) => {
    const start = r;
    r = receiptBlock(wb, ws, r, rc, c, logo);
    // Each receipt is 148 mm tall, less the padding between the two. The signing space
    // (the row over "Authorized Signature") takes what is spare, room for the stamp, so the
    // signature sits near the foot as printed; a 3 mm row is left under it.
    const total = (148 - 15) * PT_PER_MM;
    let used = 0;
    for (let row = start; row < r; row++) used += ws.getRow(row).height ?? 15;
    const sign = ws.getRow(r - 2);
    // The DN receipt has no letterhead (72 pt): it keeps the invoices receipt's signing space.
    const spare = total - used - 3 * PT_PER_MM - (rc.kind === 'DEBIT_NOTE' ? LETTERHEAD_PT : 0);
    if (spare > 0) height(ws, r - 2, Math.min(409, (sign.height ?? 15) + spare));
    fillBlock(ws, start, r, total);
    r += 1;
    if (i % 2 === 0 && i < receipts.length - 1) {
      // The 7 mm under this receipt, the dashed line, the 8 mm over the next.
      height(ws, r, 7 * PT_PER_MM);
      rule(ws, r, [1, 8], 'bottom', { style: 'dashed', color: { argb: 'FF9CA3AF' } });
      height(ws, r + 1, 8 * PT_PER_MM);
      r += 2;
    } else if (i < receipts.length - 1) ws.getRow(r - 1).addPageBreak();
  });
  ws.pageSetup.printArea = `A1:H${r - 1}`;
}

/** Sets row `fill`'s height so rows `start`…`fill` take `total` points (one receipt). */
function fillBlock(ws: Worksheet, start: number, fill: number, total: number) {
  let used = 0;
  for (let row = start; row < fill; row++) used += ws.getRow(row).height ?? 15;
  height(ws, fill, Math.min(409, Math.max(4, total - used)));
}

/** One receipt from `s`; returns the row left for filling to the receipt's height. */
function receiptBlock(
  wb: Workbook,
  ws: Worksheet,
  s: number,
  rc: ReceiptView,
  c: CompanyInfo,
  logo: string | null,
): number {
  const ALL: [number, number] = [1, 8];
  const t9 = f(EN, 9);
  let r = s;
  // As on the Excel OR-INV sheet: the invoices receipt has the letterhead, the DN one none.
  if (rc.kind !== 'DEBIT_NOTE') {
    height(ws, r, 22);
    put(ws, r + 1, ALL, c.nameEn ?? '', f(EN, 13, { bold: true }), 'center');
    height(ws, r + 1, 20);
    put(ws, r + 2, ALL, `( VATTIN ) : ${c.vattin ?? ''}`, f(EN, 8.5), 'center');
    height(ws, r + 2, 14);
    height(ws, r + 3, 16);
    if (logo)
      ws.addImage(logoImage(wb, logo), {
        tl: { col: 0, row: r - 1 },
        ext: { width: 96, height: 96 },
      });
    r += 4;
  }
  height(ws, r, 6);
  put(ws, r + 1, ALL, 'OFFICIAL RECEIPT', f(EN, 13, { bold: true, underline: true }), 'center');
  height(ws, r + 1, 18);
  const mark = rc.status === 'VOID' ? 'VOID' : rc.draft ? 'DRAFT' : 'ISSUED';
  stamp(ws, r + 1, 8, mark);
  height(ws, r + 2, 12);
  r += 3;

  const field = (row: number, span: [number, number]) => rule(ws, row, span, 'bottom', THIN);
  const line = (label: string) => {
    put(ws, r, [1, 1], label, t9, 'left', { valign: 'bottom' });
    height(ws, r, 21);
  };
  const bottom = { valign: 'bottom' as const };
  line('Received from');
  put(ws, r, [3, 4], `: ${rc.receivedFrom}`, f(EN, 9, { bold: true }), 'left', bottom);
  field(r, [3, 4]);
  put(ws, r, [7, 7], 'Date:', t9, 'left', bottom);
  put(ws, r, [8, 8], receiptDate(rc.receiptDate), t9, 'right', bottom);
  field(r, [7, 8]);
  r += 1;
  line('Amount');
  put(ws, r, [3, 3], ': $', f(EN, 10, { bold: true }), 'left', bottom);
  put(ws, r, [4, 4], num(rc.amount), f(EN, 10, { bold: true }), 'right', {
    ...bottom,
    numFmt: MONEY,
  });
  field(r, [3, 4]);
  r += 1;
  line('Amount in word');
  put(ws, r, [3, 8], `: ${amountInWords(rc.amount)}`, t9, 'left', { ...bottom, wrap: true });
  field(r, [3, 8]);
  r += 1;
  line('Received for');
  put(
    ws,
    r,
    [3, 3],
    `: ${periodCode(rc.month)}${rc.note ? ` · ${rc.note}` : ''}`,
    t9,
    'left',
    bottom,
  );
  field(r, [3, 3]);
  r += 1;
  line('Payment Method');
  const methods = METHODS.map(([m, label]) => `${rc.paymentMethod === m ? '☑' : '☐'} ${label}`);
  put(
    ws,
    r,
    [3, 4],
    `:  ${methods.join('      ')}${rc.paymentRef ? `      REF: ${rc.paymentRef}` : ''}`,
    t9,
    'left',
    bottom,
  );
  field(r, [3, 4]);
  r += 1;

  // A rule across, then "Received by:" and the signature on the right.
  height(ws, r, 12);
  rule(ws, r, ALL, 'bottom', THIN);
  height(ws, r + 1, 6);
  r += 2;
  put(ws, r, [6, 7], 'Received by:', t9, 'right', { indent: 2 });
  height(ws, r, 14);
  height(ws, r + 1, 34 * PT_PER_MM - 28);
  put(ws, r + 2, [6, 7], 'Authorized Signature', f(EN, 9, { bold: true }), 'right');
  height(ws, r + 2, 14);
  return r + 3;
}

/* ------------------------------ Handover checklist ------------------------------ */

/** Heights in points, as in the client's workbook: a document row; the gap and signing block. */
const CL_ROW = 21;
const CL_SIGNS = [30, 18.95, 18.95, 18.95, 15, 15, 15, 15, 15, 15, 18.95];

/** "IMPORT & EXPORT SHIPMENT CHECKLIST": the originals handed to the client, to sign for. */
function checklistSheet(wb: Workbook, pack: BillingPack, c: CompanyInfo, today: string) {
  const margin = { left: 14, right: 14, top: 14, bottom: 16 };
  const ws = a4Sheet(wb, 'Checklist', margin);
  const widths = [71, 260, 130, 110, 148];
  ws.columns = px(...widths);
  const t = f(EN, 10);
  const b = f(EN, 10, { bold: true });
  const cell = f(EN, 8.6);
  const bold = f(EN, 8.6, { bold: true });
  const fill = (argb: string) =>
    ({ type: 'pattern', pattern: 'solid', fgColor: { argb } }) as const;
  const blue = fill('FF92CDDC');
  const pink = fill('FFE6B8B7');
  const grey = { style: 'thin', color: { argb: 'FF6B7280' } } as const;
  const ALL: [number, number] = [1, 5];
  const client = (pack.client.legalName ?? pack.client.name).toUpperCase();
  const company = c.nameEn ?? '';

  // From and to, a double rule between them.
  put(ws, 2, [1, 1], 'FROM:', t, 'left', { valign: 'top' });
  put(ws, 2, [2, 2], company, b, 'left', { valign: 'top' });
  rule(ws, 2, ALL, 'bottom', DOUBLE);
  put(ws, 3, [1, 1], 'TO:', t, 'left', { valign: 'bottom' });
  put(ws, 3, [2, 2], client, b, 'left', { valign: 'bottom' });
  // The subject and the month it is handed over in, on a blue band.
  put(ws, 5, [1, 1], 'SUBJECT:', t);
  put(ws, 5, [2, 4], 'IMPORT & EXPORT SHIPMENT CHECKLIST', b);
  put(ws, 5, [5, 5], periodTitle(today), b, 'center');
  for (let col = 1; col <= 5; col++) ws.getCell(5, col).fill = blue;
  [6, 21.75, 21.75, 15, 18, 15, 15].forEach((pt, i) => height(ws, i + 1, pt));

  let r = 7;
  ['NO.', 'DOCUMENT NO.', 'DECLARE / BL NO.', 'DATE', 'REMARK'].forEach((h, i) =>
    Object.assign(put(ws, r, [i + 1, i + 1], h, bold, 'center'), { fill: pink, border: box(grey) }),
  );
  ws.pageSetup.printTitlesRow = `${r}:${r}`; // the headings again on each page
  r += 1;
  const first = r;
  const rows = checklistRows(pack);
  rows.forEach((x, i) => {
    const values = [i + 1, x.doc, x.declare, dateCell(x.date), 'ORIGINAL'];
    values.forEach((v, j) =>
      Object.assign(
        put(ws, r, [j + 1, j + 1], v, cell, 'center', {
          wrap: j === 1,
          shrink: j === 2,
          numFmt: j === 3 ? 'dd\\-mmm\\-yy' : undefined,
        }),
        { border: box(grey) },
      ),
    );
    height(ws, r, CL_ROW);
    r += 1;
  });
  const total: Value = rows.length
    ? { formula: `COUNTA(B${first}:B${r - 1})`, result: rows.length }
    : 0;
  ['TOTAL:', total, null, null, null].forEach((v, i) =>
    Object.assign(
      put(ws, r, [i + 1, i + 1], v, bold, 'center', {
        numFmt: i === 1 ? '[=1]0\\ "SET";0\\ "SETS"' : undefined,
      }),
      { fill: pink, border: box() },
    ),
  );
  height(ws, r, 15);

  // The signing block stays whole: onto the next page when this one has no room for it.
  const mm = (v: number) => v * PT_PER_MM;
  const scale = Math.min(
    1,
    mm(210 - margin.left - margin.right) / (widths.reduce((x, w) => x + w, 0) * 0.75),
  );
  const page = mm(297 - margin.top - margin.bottom) / scale;
  let used = 0;
  for (let row = 1; row <= r; row++) {
    const pt = ws.getRow(row).height ?? 15;
    // A new page starts with the headings again.
    used = used + pt > page ? 15 + pt : used + pt;
  }
  // A long client name wraps in its two columns (about 38 bold capitals to a line).
  const received = `RECEIVED BY: ${client}`;
  const signs = [...CL_SIGNS];
  signs[1] = Math.max(signs[1]!, 12 * Math.ceil(received.length / 38));
  if (used + signs.reduce((x, pt) => x + pt, 0) > page) ws.getRow(r).addPageBreak();
  r += 1;
  signs.forEach((pt, i) => height(ws, r + i, pt));
  const L: [number, number] = [1, 2];
  const R: [number, number] = [4, 5];
  const top = { wrap: true, valign: signs[1]! > CL_SIGNS[1]! ? ('top' as const) : undefined };
  put(ws, r + 1, [1, 3], `PREPARED BY: ${company}`, bold, 'left', top); // room for the full name
  put(ws, r + 1, R, received, bold, 'left', top);
  for (const [i, label] of ['NAME: ', 'DATE: '].entries()) {
    put(ws, r + 2 + i, L, label, cell);
    put(ws, r + 2 + i, R, label, cell);
  }
  r += signs.length - 1;
  put(ws, r, L, "PREPARER'S SIGNATURE", cell);
  put(ws, r, R, "RECEIVER'S SIGNATURE", cell);
  rule(ws, r, L, 'top', THIN);
  rule(ws, r, R, 'top', THIN);
  ws.pageSetup.printArea = `A1:E${r}`;
}
