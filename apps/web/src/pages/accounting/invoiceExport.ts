import type { Borders, Font, Workbook, Worksheet } from 'exceljs';
import {
  billingUnit,
  containerUnit,
  invoiceBank,
  DEFAULT_VAT_PERCENT,
  fmtVatPercent,
  taxInvoiceLabels,
  type BillingDoc,
  type BillingDocType,
} from '@gs/shared';
import { khmerAddressLine, type CompanyInfo } from '../../features/accounting';
import { saveBlob } from '../../lib/files';
import { logoDataUrl } from './recordSummaryExport';

/*
 * Excel for a tax invoice, disbursement or debit note, laid out like its printed sheet
 * (print/InvoicePrint.tsx + invoicePrint.module.css): the same columns, fonts, rules and
 * places on an A4 page, one document per sheet. Totals are live formulas.
 */

export const INVOICE_EXCEL_TYPES: readonly BillingDocType[] = [
  'tax-invoices',
  'disbursements',
  'debit-notes',
];

const LABEL: Partial<Record<BillingDocType, string>> = {
  'tax-invoices': 'TaxInvoice',
  disbursements: 'Disbursement',
  'debit-notes': 'DebitNote',
};

/** "GS26-393", or "TaxInvoice_JR_draft" for a draft that has no number yet. */
export function invoiceFileName(d: BillingDoc): string {
  const name = d.number?.trim() || `${LABEL[d.type] ?? 'Doc'}_${d.clientCode || 'draft'}_draft`;
  return name.replace(/[^A-Za-z0-9._-]+/g, '_');
}

/**
 * A short sheet name, as in the client's workbook: "222" for tax invoice GS26-222, "D001" for
 * debit note JR2606001; a disbursement keeps its number (DIS242), a draft its file name.
 */
export function invoiceSheetName(d: BillingDoc): string {
  const no = d.number?.trim() ?? '';
  const tax = d.type === 'tax-invoices' && /^GS\d{2}-(\d+)$/.exec(no);
  if (tax) return tax[1]!;
  const dn = d.type === 'debit-notes' && /(\d{3})$/.exec(no);
  if (dn) return `D${dn[1]}`;
  return invoiceFileName(d);
}

/** Cyan sheet tab, marking a debit note's sheet (green in the client's workbook). */
const DN_TAB = { argb: 'FF00FFFF' };

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The workbook as a file to save. */
export async function workbookBlob(wb: Workbook): Promise<Blob> {
  const buf = await wb.xlsx.writeBuffer();
  const breaks = wb.worksheets.filter((ws) => colBreaks.has(ws));
  if (!breaks.length) return new Blob([buf], { type: XLSX_TYPE });
  // ExcelJS writes no column breaks: add them to the sheets' XML, where the schema puts them
  // (after any row breaks, before the drawing).
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buf);
  for (const ws of breaks) {
    const path = `xl/worksheets/sheet${ws.id}.xml`;
    const xml = await zip.file(path)!.async('string');
    const cols = colBreaks.get(ws)!;
    const tag =
      `<colBreaks count="${cols.length}" manualBreakCount="${cols.length}">` +
      cols.map((c) => `<brk id="${c}" max="1048575" man="1"/>`).join('') +
      '</colBreaks>';
    const at = xml.search(
      /<(customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|picture|oleObjects|controls|tableParts|extLst)\b|<\/worksheet>/,
    );
    zip.file(path, xml.slice(0, at) + tag + xml.slice(at));
  }
  return new Blob([await zip.generateAsync({ type: 'arraybuffer' })], { type: XLSX_TYPE });
}

/** Manual column breaks (a page ends after each column number), written by workbookBlob. */
const colBreaks = new WeakMap<Worksheet, number[]>();

/** Narrow margins (mm), as on GS's own invoice sheets, so the sheet fills the A4 page. */
const INVOICE_MARGINS = { left: 5, right: 5, top: 5, bottom: 5 };

/** One document as its own workbook. */
export async function exportInvoiceExcel(d: BillingDoc, c: CompanyInfo) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  addDocSheet(wb, d, c, await logoDataUrl(), invoiceSheetName(d));
  saveBlob(await workbookBlob(wb), `${invoiceFileName(d)}.xlsx`);
}

/** A document's sheet; returns where its grand total is ("'GS26-360'!H30"), for formulas. */
export function addDocSheet(
  wb: Workbook,
  d: BillingDoc,
  c: CompanyInfo,
  logo: string | null,
  name: string,
): string {
  const ws = a4Sheet(wb, name, INVOICE_MARGINS, true);
  if (d.type === 'debit-notes') ws.properties.tabColor = DN_TAB;
  return d.type === 'debit-notes'
    ? debitNote(wb, ws, d)
    : taxOrDisbursement(wb, ws, d, c, logo, d.type === 'tax-invoices');
}

/**
 * A shipment's tax invoice and disbursement on one sheet, side by side (A–H, I–P) as in the
 * client's workbook, with a page break between them: two A4 pages. Returns both grand totals.
 */
export function addPairSheet(
  wb: Workbook,
  tax: BillingDoc,
  dis: BillingDoc,
  c: CompanyInfo,
  logo: string | null,
  name: string,
): [string, string] {
  const ws = a4Sheet(wb, name, INVOICE_MARGINS);
  // Excel ignores manual breaks on a sheet scaled to fit, so a fixed scale that keeps each
  // half on its page (the foot is pushed to A4_INVOICE_PT, which prints a little over A4).
  Object.assign(ws.pageSetup, { fitToPage: false, scale: 98 });
  // `foot`: the signatures' row, set by the first half for the second to use.
  const pair = { lines: Math.max(tax.lines.length, dis.lines.length), foot: { row: 0 } };
  const refs: [string, string] = [
    taxOrDisbursement(wb, ws, tax, c, logo, true, { ...pair, o: 0 }),
    taxOrDisbursement(wb, ws, dis, c, logo, false, { ...pair, o: 8 }),
  ];
  colBreaks.set(ws, [8]);
  return refs;
}

/* ------------------------------ Shared ------------------------------ */

export const EN = 'Arial'; // the sheets' Helvetica
export const KM = 'Khmer OS Siemreap';
export const MUOL = 'Khmer OS Muol';
export const MUOL_LIGHT = 'Khmer OS Muol Light';
export const f = (name: string, size: number, extra: Partial<Font> = {}): Partial<Font> => ({
  name,
  size,
  ...extra,
});
const edge = (style: 'thin' | 'medium' | 'thick' | 'double' | 'dashed', argb = 'FF000000') =>
  ({ style, color: { argb } }) as const;
export const THIN = edge('thin');
export const MEDIUM = edge('medium');
export const THICK = edge('thick');
export const DOUBLE = edge('double');
export const box = (e: Borders['top'] = THIN) => ({ top: e, left: e, bottom: e, right: e });
export const MONEY = '#,##0.00';
export const MONEY3 = '#,##0.000';
export const RIEL = '#,##0';
/** The gross weight and the exchange rate as numbers, their unit after them (sample sheet). */
const KGS = '#,##0\\ "KGS"';
const KHR = '#,##0\\ "KHR"';
/** 02-JUN-2026 on the invoices, 03-Sep-2026 on the statements. */
export const DATE_UPPER = 'dd\\-mmm\\-yyyy';
export const num = (v: string | number | null | undefined) => Number(v ?? 0) || 0;
const h = (d: BillingDoc, k: string) => d.header[k] ?? '';
/**
 * Container no. and size, in capitals as on the sheet: TCNU5209621 / 40HQ. LCL alone for LCL;
 * the number alone for CY (its size goes in VOLUME).
 */
const container = (d: BillingDoc) => {
  if (h(d, 'loadType') === 'LCL') return 'LCL';
  // A CY shipment's size prints as its VOLUME instead.
  const size = h(d, 'loadType') === 'FCL' ? '' : h(d, 'containerSize');
  return [h(d, 'containerNo'), size].filter(Boolean).join(' / ').toUpperCase();
};
/** PKGS as printed: the quantity and its unit (629 CTNS). */
const pkgs = (d: BillingDoc) => [h(d, 'pkgs'), h(d, 'pkgsUnit')].filter(Boolean).join(' ');
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** 2026-06-02 → 02-JUN-2026, as printed (text, so the month stays in capitals). */
export const longDate = (iso: string) => {
  const [y, m, day] = iso.split('-');
  return y && m && day ? `${day}-${MON[Number(m) - 1]}-${y}` : iso;
};
/** 2026-09-03 → a date cell (midnight UTC, the way ExcelJS writes it). */
export const dateCell = (iso: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00Z`) : iso;
const cbm = (v: string) =>
  v ? `${Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 })} CBM` : '';
/** The house bill's label: HAWB (house air waybill) by air, else HBL. */
const blLabel = (d: BillingDoc) => (h(d, 'transportMode') === 'AIR' ? 'HAWB' : 'HBL');
/** The VOLUME line: "NON" by air (no CBM), the container size (40'HQ) for CY, else the CBM. */
const volume = (d: BillingDoc) => {
  if (h(d, 'transportMode') === 'AIR') return 'NON';
  // CY: the container size (40'HQ), not the CBM.
  if (h(d, 'loadType') === 'FCL' && h(d, 'containerSize'))
    return containerUnit(h(d, 'containerSize'));
  return cbm(h(d, 'volumeCbm'));
};

const MM = 1 / 25.4; // inches
/**
 * An A4 portrait sheet with the printed sheet's padding as its margins (mm), one page wide;
 * `onePage`: also one page tall (a document's sheet shrinks a little rather than spill over).
 * Opens in Page Break Preview, so the pages show as they print.
 */
export function a4Sheet(
  wb: Workbook,
  name: string,
  m: { left: number; right: number; top: number; bottom: number },
  onePage = false,
) {
  return wb.addWorksheet(sheetName(wb, name), {
    views: [{ showGridLines: false, style: 'pageBreakPreview', zoomScale: 100 }],
    pageSetup: {
      paperSize: 9,
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: onePage ? 1 : 0,
      horizontalCentered: true,
      margins: {
        left: m.left * MM,
        right: m.right * MM,
        top: m.top * MM,
        bottom: m.bottom * MM,
        header: 0,
        footer: 0,
      },
    },
  });
}

/** A valid, unused sheet name. */
function sheetName(wb: Workbook, name: string) {
  const base = name.replace(/[\\/?*[\]:]/g, '-').slice(0, 28) || 'Sheet';
  let n = base;
  for (let i = 2; wb.getWorksheet(n); i++) n = `${base} (${i})`;
  return n;
}

/** Column widths from the printed sheet's pixels (Excel's width ≈ (px − 5) / 7). */
export const px = (...widths: number[]) =>
  widths.map((w) => ({ width: Math.max(0.5, Math.round(((w - 5) / 7) * 100) / 100) }));

/** The logo, added to the workbook once and shared by its sheets. */
const logos = new WeakMap<Workbook, number>();
export function logoImage(wb: Workbook, logo: string): number {
  let id = logos.get(wb);
  if (id === undefined) {
    id = wb.addImage({ base64: logo, extension: 'png' });
    logos.set(wb, id);
  }
  return id;
}

export type Value = string | number | Date | { formula: string; result?: number | string } | null;
type Align = 'left' | 'center' | 'right';
type PutRest = Parameters<typeof put> extends [unknown, unknown, unknown, ...infer T] ? T : never;
/**
 * Set a row span's value and look. A span wider than one cell is merged, or with `merge:
 * false` left as plain cells: centred across the span ("Center Across Selection"), the value
 * in its last cell when right-aligned (so it runs left), else in its first.
 */
export function put(
  ws: Worksheet,
  row: number,
  [c1, c2]: [number, number],
  value: Value,
  font: Partial<Font>,
  horizontal: Align = 'left',
  extra: {
    numFmt?: string;
    wrap?: boolean;
    /** Keep it on one line, the text made smaller to fit (Excel's "Shrink to fit"). */
    shrink?: boolean;
    indent?: number;
    valign?: 'top' | 'bottom';
    /** False: no merged cells (see above). */
    merge?: boolean;
  } = {},
) {
  const merge = extra.merge ?? true;
  if (c2 > c1 && merge) ws.mergeCells(row, c1, row, c2);
  const across = c2 > c1 && !merge && horizontal === 'center';
  const cell = ws.getCell(row, !merge && horizontal === 'right' ? c2 : c1);
  // Khmer in a Khmer font, the rest in Arial, as the printed sheet draws mixed text.
  let cellFont = font;
  if (typeof value === 'string' && value !== '') {
    const runs = byScript([{ text: value, font }]);
    if (runs.length > 1) cell.value = { richText: runs } as never;
    else {
      cell.value = value;
      cellFont = runs[0]!.font;
    }
  } else if (value !== null && value !== '') cell.value = value as never;
  cell.font = cellFont;
  cell.alignment = {
    horizontal: across ? 'centerContinuous' : horizontal,
    vertical: extra.valign ?? 'middle',
    wrapText: !!extra.wrap,
    ...(extra.shrink ? { shrinkToFit: true } : {}),
    ...(extra.indent ? { indent: extra.indent } : {}),
  };
  // Excel centres across the run of cells that all have "Center Across Selection".
  if (across)
    for (let col = c1 + 1; col <= c2; col++)
      ws.getCell(row, col).alignment = { horizontal: 'centerContinuous', vertical: 'middle' };
  if (extra.numFmt) cell.numFmt = extra.numFmt;
  return cell;
}

type Part = { text: string; font: Partial<Font> };

/** Khmer letters, signs and the zero-width space typed between Khmer words. */
const KHMER = /[ក-៿᧠-᧿​]/;

/**
 * Split text runs by script, as the sample sheets draw mixed text: Khmer in the Khmer font
 * (Muol stays Muol), English letters, figures and symbols ( / : ( ) # . , - ) in Arial. Only
 * spaces between two Khmer words stay Khmer. Size, bold and colour are kept.
 */
export function byScript(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const p of parts) {
    // A Khmer font (Siemreap, Muol, Muol Light…) stays for the Khmer; Arial takes the rest.
    const isKmFont = /khmer/i.test(p.font.name ?? '');
    const khmerFont = isKmFont ? p.font.name : KM;
    const other = isKmFont ? EN : p.font.name;
    // Each character: Khmer (true), not (false), or a space, settled by its neighbours (null).
    const chars = [...p.text];
    const km = chars.map((ch) => (KHMER.test(ch) ? true : /\s/.test(ch) ? null : false));
    for (let i = 0; i < km.length; i++) {
      if (km[i] !== null) continue;
      let j = i;
      while (j < km.length && km[j] === null) j++;
      const kmRun = i > 0 && km[i - 1] === true && j < km.length && km[j] === true;
      for (let k = i; k < j; k++) km[k] = kmRun;
      i = j - 1;
    }
    chars.forEach((ch, i) =>
      out.push({ text: ch, font: { ...p.font, name: km[i] ? khmerFont : other } }),
    );
  }
  // Merge neighbours that ended up in the same font.
  return out.reduce<Part[]>((acc, p) => {
    const prev = acc[acc.length - 1];
    if (prev && JSON.stringify(prev.font) === JSON.stringify(p.font)) prev.text += p.text;
    else acc.push({ ...p });
    return acc;
  }, []);
}
/**
 * Breaks text into lines of at most `max` characters, and at most `maxPx` wide as printed
 * (see textPx), at spaces, keeping each part's font: a cell that isn't merged can't wrap
 * across the cells its text runs into, so each line gets a row of its own.
 */
function lineUp(parts: Part[], max: number, maxPx = Infinity): Part[][] {
  const lines: Part[][] = [[]];
  let len = 0;
  for (const p of parts)
    for (const word of p.text.split(/(?<= )/)) {
      const wide = () =>
        textPx(byScript([...lines[lines.length - 1]!, { text: word.trimEnd(), font: p.font }])) >
        maxPx;
      if (len > 0 && (len + word.trimEnd().length > max || wide())) {
        lines.push([]);
        len = 0;
      }
      const text = len === 0 ? word.trimStart() : word;
      if (!text) continue;
      const line = lines[lines.length - 1]!;
      const prev = line[line.length - 1];
      if (prev && prev.font === p.font) prev.text += text;
      else line.push({ text, font: p.font });
      len += text.length;
    }
  // No space left at a line's end.
  for (const line of lines) {
    const last = line[line.length - 1];
    if (last) last.text = last.text.trimEnd();
    if (last && !last.text) line.pop();
  }
  return lines;
}

/** One line of text in a cell, as plain text or rich text when its fonts differ. */
function putLine(ws: Worksheet, row: number, col: number, line: Part[] | undefined, h: Align) {
  const cell = ws.getCell(row, col);
  cell.alignment = { horizontal: h, vertical: 'middle' };
  if (!line?.length) return;
  line = byScript(line);
  if (line.length === 1) {
    cell.value = line[0]!.text;
    cell.font = line[0]!.font;
  } else cell.value = { richText: line } as never;
}

/**
 * A rough width (px on the printed sheet) of a line of text: Khmer marks that sit over, under
 * or after a letter (U+17B4–17D3, the subscript sign and the letter after it) take little or no
 * room; capitals and figures are wider than lower case.
 */
function textPx(line: Part[]): number {
  let w = 0;
  for (const { text, font } of line) {
    const em = ((font.size ?? 10) * 4) / 3;
    let sub = false;
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (sub) sub = false;
      else if (cp === 0x17d2) sub = true;
      else if (cp >= 0x17b6 && cp <= 0x17c5)
        w += em * 0.35; // vowel signs: some take room beside the letter
      else if (cp >= 0x17b4 && cp <= 0x17d3) continue;
      else if (cp >= 0x1780 && cp <= 0x17ff) w += em * 0.62;
      else if (ch === ' ') w += em * 0.28;
      else if (/[A-Z0-9]/.test(ch)) w += em * (font.bold ? 0.7 : 0.64);
      else w += em * 0.5;
    }
  }
  return w;
}

/**
 * The room (px) for a left-hand line: the columns before the right side's first column
 * `rc` (1-based), less a little gap so a line never touches the text beside it.
 */
function leftRoom(widths: number[], rc: number): number {
  return widths.slice(0, rc - 1).reduce((a, b) => a + b, 0) - 12;
}

/** Add a border to one side of every cell in a row's span. */
export function rule(
  ws: Worksheet,
  row: number,
  [c1, c2]: [number, number],
  side: keyof Borders,
  e: Borders['top'],
) {
  for (let col = c1; col <= c2; col++)
    ws.getCell(row, col).border = { ...ws.getCell(row, col).border, [side]: e };
}

export const height = (ws: Worksheet, row: number, pt: number) => {
  ws.getRow(row).height = pt;
};

/**
 * Pushes what follows to the page foot, like the sheet's "margin-top: auto": the height left
 * on a `page`-point page after the rows above and `after` points below is filled with blank
 * rows of about Excel's standard 15 pt, as in the client's workbook (not a few tall rows).
 * Returns the row after them.
 */
export function pushToFoot(ws: Worksheet, row: number, after: number, page: number): number {
  let used = 0;
  for (let r = 1; r < row; r++) used += ws.getRow(r).height ?? 15;
  const gap = Math.max(12, page - used - after);
  const rows = Math.max(1, Math.round(gap / 15));
  for (let i = 0; i < rows; i++) height(ws, row + i, gap / rows);
  return row + rows;
}

/** DRAFT / CANCELLED in red at the top right, for the sheet's faint stamp. */
export function stamp(ws: Worksheet, row: number, col: number, status: string) {
  if (status === 'ISSUED') return;
  put(
    ws,
    row,
    [col, col],
    status === 'VOID' ? 'CANCELLED' : status,
    f(EN, 14, {
      bold: true,
      color: { argb: 'FFDC2626' },
    }),
    'right',
  );
}

/**
 * The page height the foot is pushed to (points). Measured on Excel's own print: the rows
 * print a little shorter than A4 less the 10 mm margins (785 pt) suggests, so this is above
 * it; the sheet is also set to one page tall, so it never spills over.
 */
const A4_INVOICE_PT = 820;

/**
 * The letterhead: logo on the left; the company in Khmer and English, VATTIN, address and
 * phone centred (tax invoice, disbursement and the invoices statement). Returns the next row.
 */
export function masthead(
  wb: Workbook,
  ws: Worksheet,
  c: CompanyInfo,
  logo: string | null,
  cols: number,
  row = 1,
  /** Columns to the left of it (the second document on a shared sheet). */
  col0 = 0,
): number {
  const all: [number, number] = [1 + col0, cols + col0];
  const no = { merge: false };
  put(ws, row, all, c.nameKm ?? '', f(MUOL, 13.5), 'center', no);
  put(ws, row + 1, all, c.nameEn ?? '', f(EN, 11.5, { bold: true }), 'center', no);
  put(
    ws,
    row + 2,
    all,
    `លេខអត្តសញ្ញាណកម្ម អតប (VATTIN) : ${c.vattin ?? ''}`,
    f(KM, 9.5, { bold: true }),
    'center',
    no,
  );
  put(ws, row + 3, all, khmerAddressLine(c.addressKm), f(KM, 8), 'center', no);
  put(ws, row + 4, all, `លេខទូរស័ព្ទ: ${c.phone ?? ''}`, f(KM, 8), 'center', no);
  [26, 18, 17, 24, 14].forEach((pt, i) => height(ws, row + i, pt));
  if (logo)
    ws.addImage(logoImage(wb, logo), {
      tl: { col: col0 + 0.25, row: row - 1 },
      ext: { width: 120, height: 120 },
    });
  return row + 5;
}

/* ------------------------- Tax invoice / disbursement ------------------------- */

/**
 * Where a shipment's details already are in the workbook ('421'!G15 and what it holds), by
 * accounting record: the first sheet to show them (its tax invoice, else its disbursement)
 * notes them, and the record's debit note points at them with ='CELL' instead of repeating.
 */
type Shared = Map<string, { ref: string; value: string | number }>;
const sharedCells = new WeakMap<Workbook, Map<string, Shared>>();
function shipmentCells(wb: Workbook, d: BillingDoc): Shared | null {
  if (!d.accountingRecordId) return null;
  let byRecord = sharedCells.get(wb);
  if (!byRecord) sharedCells.set(wb, (byRecord = new Map()));
  let cells = byRecord.get(d.accountingRecordId);
  if (!cells) byRecord.set(d.accountingRecordId, (cells = new Map()));
  return cells;
}
/** Details the debit note takes from the disbursement rather than the tax invoice (sample). */
const FROM_DISBURSEMENT = new Set(['date', 'HBL:#label', 'BL']);

/**
 * Where each document's number, date and house bill are in the workbook, by its number, so
 * the account statements can point at them with ='CELL' (see packExport).
 */
export type DocCells = Partial<
  Record<'number' | 'date' | 'bl', { ref: string; value: string | number }>
>;
const docCellsByBook = new WeakMap<Workbook, Map<string, DocCells>>();
export function docCells(wb: Workbook, number: string | null | undefined): DocCells {
  return (number && docCellsByBook.get(wb)?.get(number)) || {};
}
function noteDocCell(
  wb: Workbook,
  d: BillingDoc,
  field: keyof DocCells,
  ws: Worksheet,
  row: number,
  col: number,
  value: string | number,
) {
  if (!d.number || value === '') return;
  let byNo = docCellsByBook.get(wb);
  if (!byNo) docCellsByBook.set(wb, (byNo = new Map()));
  const cells = byNo.get(d.number) ?? {};
  cells[field] = { ref: `'${ws.name}'!${ws.getColumn(col).letter}${row}`, value };
  byNo.set(d.number, cells);
}

/**
 * The shipment's declare no. and declare date in the column after the sheet's last, on the rows
 * of the document's number and date: outside the print area, for reference on screen only.
 */
function declaredBeside(ws: Worksheet, d: BillingDoc, row: number, col: number) {
  if (!d.declared) return;
  ws.getColumn(col).width = px(84)[0]!.width;
  put(ws, row, [col, col], d.declared.no, f(EN, 10));
  put(ws, row + 1, [col, col], dateCell(d.declared.date), f(EN, 10), 'left', {
    numFmt: 'dd\\-mmm\\-yy',
  });
}

/** A shipment detail's value, or a formula pointing at the same value on another sheet. */
function linked(cells: Shared | null, key: string, value: string | number, prefix = ''): Value {
  const at = cells?.get(key);
  if (value === '' || !at || at.value !== value) return prefix ? `${prefix}${value}` : value;
  return prefix
    ? { formula: `"${prefix}"&${at.ref}`, result: `${prefix}${value}` }
    : { formula: at.ref, result: value };
}

function taxOrDisbursement(
  wb: Workbook,
  ws: Worksheet,
  d: BillingDoc,
  c: CompanyInfo,
  logo: string | null,
  tax: boolean,
  /** Beside another document (see addPairSheet): its first column less one, and the line
   * rows both lay out, so their totals and signatures fall on the same rows. */
  pair: { o: number; lines: number; foot?: { row: number } } = { o: 0, lines: 0 },
): string {
  const { o } = pair;
  // No merged cells on the invoice sheets.
  const P = (
    row: number,
    [c1, c2]: [number, number],
    value: Value,
    font: Partial<Font>,
    horizontal: Align = 'left',
    extra: PutRest[3] = {},
  ) => put(ws, row, [c1 + o, c2 + o], value, font, horizontal, { ...extra, merge: false });
  const RL = (row: number, [c1, c2]: [number, number], side: keyof Borders, e: Borders['top']) =>
    rule(ws, row, [c1 + o, c2 + o], side, e);
  // A row keeps the taller of the two documents' heights.
  const ht = (row: number, pt: number) =>
    height(ws, row, Math.max(pt, (o && ws.getRow(row).height) || 0));
  const [C, E, F, G, H] = [3, 5, 6, 7, 8].map((n) => ws.getColumn(n + o).letter) as [
    string,
    string,
    string,
    string,
    string,
  ];
  // The invoice's own VAT percent, as printed (10 unless Settings → Tax Management changed it).
  const vat = fmtVatPercent(d.header.vatRate ?? DEFAULT_VAT_PERCENT);
  // …and its names: VAT, or the tax it was given instead (ពន្ធកាត់ទុក 15%…).
  const taxLbl = taxInvoiceLabels(vat, d.header);
  // The sheet's columns (px): No, Description, Quantity, Unit, Unit Price, Sub Total, VAT, Amount,
  // as on the sample sheet (the disbursement beside a tax invoice a little wider in A and G).
  const COLS_PX = o ? [35, 313, 55, 48, 70, 75, 82, 75] : [34, 313, 55, 48, 70, 75, 79, 75];
  px(...COLS_PX).forEach((w, i) => (ws.getColumn(i + 1 + o).width = w.width));
  const ALL: [number, number] = [1, 8];
  // Row 1: room for the DRAFT / CANCELLED mark.
  stamp(ws, 1, 8 + o, d.status);
  ht(1, 14);
  let r = masthead(wb, ws, c, logo, 8, 2, o);

  // Title between the heavy rule (a little space under it) and the details.
  ht(r, 12);
  RL(r + 1, ALL, 'top', THICK);
  ht(r + 1, 8);
  P(r + 2, ALL, tax ? 'វិក្កយបត្រអាករ' : 'វិក្កយបត្របង់ជំនួស', f(MUOL, 14), 'center');
  ht(r + 2, 28);
  P(r + 3, ALL, tax ? 'TAX INVOICE' : 'DISBURSEMENT', f(EN, 13, { bold: true }), 'center');
  ht(r + 3, 19);
  ht(r + 4, 12);
  r += 5;

  // As on the sample sheet: the customer down the left from A, the document and the shipment
  // down the right, labels in D and values in G, each side on rows of its own. A label and
  // its value sit in cells of their own, so the disbursement beside a tax invoice (and a
  // statement) can point at them with ='CELL' rather than repeat them.
  const val = f(EN, 10);
  const ship = f(EN, 9);
  const kmLbl = f(KM, 10);
  const [RC, VC] = [4, 7]; // D, G
  const top0 = r;
  // A cell of the shipment details: beside a tax invoice that holds the same, it points at it.
  // `key`: noted for the record's debit note to point at (see shipmentCells).
  const shared = shipmentCells(wb, d);
  const copy = (
    row: number,
    col: number,
    value: string | number,
    font: Partial<Font>,
    fmt = '',
    key = '',
  ) => {
    const cell = P(row, [col, col], value, font, 'left', fmt ? { numFmt: fmt } : {});
    const twin = o ? ws.getCell(row, col).value : null;
    if (value !== '' && twin === value)
      cell.value = { formula: `${ws.getColumn(col).letter}${row}`, result: value } as never;
    if (key && value !== '' && shared && (!shared.has(key) || (!tax && FROM_DISBURSEMENT.has(key))))
      shared.set(key, { ref: `'${ws.name}'!${ws.getColumn(col + o).letter}${row}`, value });
    return cell;
  };

  // Left: customer, its English name, address and VATTIN (rows as wide as fits before D),
  // then the shipper, consignee, house bill and quantity.
  const leftPx = leftRoom(COLS_PX, RC);
  const lefts: { line: Part[]; vattin?: boolean }[] = [
    {
      line: [
        { text: 'ឈ្មោះអតិថិជន', font: f(MUOL_LIGHT, 10) },
        { text: ' / Customer:', font: f(EN, 10, { bold: true }) },
        { text: ` ${h(d, 'customerNameKm')}`, font: f(MUOL_LIGHT, 10) },
      ],
    },
    ...lineUp([{ text: h(d, 'customerNameEn'), font: f(EN, 10, { bold: true }) }], 68, leftPx).map(
      (line) => ({ line }),
    ),
    ...lineUp(
      [
        { text: 'អាស័យដ្ឋាន / Address: ', font: kmLbl },
        { text: h(d, 'customerAddress'), font: val },
      ],
      68,
      leftPx,
    ).map((line) => ({ line })),
    ...lineUp(
      [
        { text: 'លេខ អតប (VATTIN) : ', font: kmLbl },
        { text: h(d, 'customerVattin'), font: val },
      ],
      68,
      leftPx,
    ).map((line) => ({ line, vattin: true })),
  ];
  const shipLeft: [string, string][] = [
    ['SHIPPER: ', h(d, 'shipper')],
    ['CONSIGNEE: ', h(d, 'consignee')],
  ];
  // Right: the number and date, a blank row, then the shipment.
  const rights: [string, string | number, string?][] = [
    ['', ''],
    ['', ''],
    ['', ''],
    ['GROSS WEIGHT: ', h(d, 'grossWeightKg') ? num(h(d, 'grossWeightKg')) : '', KGS],
    ['VOLUME:', volume(d)],
    h(d, 'transportMode') === 'AIR'
      ? ['FLIGHT NO:', (h(d, 'containerNo') || h(d, 'flightNo')).toUpperCase()]
      : ['CTNR NO:', container(d)],
    ['POL: ', h(d, 'pol').toUpperCase()],
    ['POD: ', h(d, 'pod').toUpperCase()],
  ];
  let row = top0;
  // The customer block, then shipper and consignee, each as long as fits.
  for (const { line } of lefts) {
    putLine(ws, row, o + 1, line, 'left');
    row += 1;
  }
  for (const [lbl, value] of shipLeft) {
    const lines = lineUp([{ text: `${lbl}${value}`, font: ship }], 68, leftPx);
    for (const line of lines) {
      // One line: the debit note can point at it.
      copy(row, 1, line.map((p) => p.text).join(''), ship, '', lines.length === 1 ? lbl : '');
      row += 1;
    }
  }
  // HBL: label in A, number in B (HAWB, wider than A, stays one cell).
  if (blLabel(d) === 'HBL') {
    copy(row, 1, 'HBL:', ship, '', 'HBL:#label');
    copy(row, 2, h(d, 'hbl'), ship, '', 'BL');
    noteDocCell(wb, d, 'bl', ws, row, 2 + o, h(d, 'hbl'));
  } else copy(row, 1, `HAWB: ${h(d, 'hbl')}`, ship);
  row += 1;
  copy(row, 1, `QUANTITY: ${pkgs(d)}`, ship, '', 'QUANTITY');
  row += 1;
  const leftEnd = row;

  // The right side.
  row = top0;
  P(row, [RC, RC], tax ? 'លេខវិក្កយបត្រ / Invoice No: ' : 'លេខវិក្កយបត្រ / DIS-No: ', kmLbl);
  P(row, [VC, VC], d.number ?? '', val);
  noteDocCell(wb, d, 'number', ws, row, VC + o, d.number ?? '');
  P(row + 1, [RC, RC], tax ? 'កាលបរិច្ឆេទ / Invoice Date: ' : 'កាលបរិច្ឆេទ / DIS-Date: ', kmLbl);
  copy(row + 1, VC, longDate(d.date), val, '', 'date');
  noteDocCell(wb, d, 'date', ws, row + 1, VC + o, longDate(d.date));
  // Once, after the last column: beside a disbursement, the tax invoice leaves it to that.
  if (o || !pair.foot) declaredBeside(ws, d, row, 9 + o);
  for (const [i, [lbl, value, fmt]] of rights.entries()) {
    if (i < 3) continue;
    copy(row + i, RC, lbl, ship, '', `${lbl.trim()}#label`);
    if (value !== '') copy(row + i, VC, value, ship, fmt, `${lbl.trim()}#value`);
  }
  // EXCHANGE RATE: 1 USD = 4,084 KHR, the rate a number the KHR totals multiply by.
  const rateRow = row + rights.length;
  copy(rateRow, RC, 'EXCHANGE RATE:', ship);
  copy(rateRow, 6, '1 USD =', ship);
  copy(rateRow, VC, Math.round(num(h(d, 'exchangeRate'))), ship, KHR);
  const rightEnd = rateRow + 1;

  // Row heights: taller for the customer, its English name and the address's first line, and
  // the VATTIN's row.
  r = Math.max(leftEnd, rightEnd);
  const vattinRow = top0 + lefts.findIndex((l) => l.vattin);
  for (let k = top0; k < r; k++)
    ht(k, [22.5, 19.5, 20.25][k - top0] ?? (k === vattinRow ? 18 : 15));
  // A blank row, then a little space before the lines (as on the sample sheet).
  ht(r, 15);
  ht(r + 1, 10);
  r += 2;

  // Lines: a 2px rule above and below the two-line headings.
  const heads: [string, string, Align][] = [
    ['ល.រ', 'No', 'center'],
    ['បរិយាយមុខទំនិញ', 'Description', 'center'],
    ['បរិមាណ', 'Quantity', 'center'],
    ['ឯកតា', 'Unit', 'center'],
    ['ថ្លៃឯកតា', 'Unit Price', 'right'],
    ['សរុប', 'Sub Total', 'right'],
    tax ? [taxLbl.columnKm, taxLbl.columnEn, 'right'] : ['អាករ (0%)', 'VAT (0%)', 'right'],
    ['ថ្លៃទំនិញ', 'Amount', 'right'],
  ];
  heads.forEach(([k, e, align], i) => {
    const cell = P(r, [i + 1, i + 1], null, f(EN, 8, { bold: true }), align, { wrap: true });
    cell.value = {
      richText: byScript([
        { text: `${k}\n`, font: f(KM, 8, { bold: true }) },
        { text: e, font: f(EN, 8, { bold: true }) },
      ]),
    };
  });
  RL(r, ALL, 'top', MEDIUM);
  RL(r, ALL, 'bottom', MEDIUM);
  ht(r, 30);
  r += 1;

  const first = r;
  for (const l of d.lines) {
    const align: Align[] = [
      'center',
      'left',
      'center',
      'center',
      'right',
      'right',
      'right',
      'right',
    ];
    const values: Value[] = [
      l.lineNo,
      l.description,
      num(l.qty),
      billingUnit(l.description, l.unit),
      num(l.unitPrice),
      { formula: `ROUND(${C}${r}*${E}${r},2)`, result: num(l.subtotal) },
      // A line the system charges no VAT on keeps its 0; the rest are the VAT % of the sub total.
      tax && num(l.vat) !== 0
        ? { formula: `ROUND(${F}${r}*${Number(vat) / 100},2)`, result: num(l.vat) }
        : tax
          ? 0
          : '-',
      {
        formula: tax ? `${F}${r}+${G}${r}` : `${F}${r}`,
        result: tax ? num(l.amount) : num(l.subtotal),
      },
    ];
    values.forEach((v, i) =>
      P(r, [i + 1, i + 1], v, f(EN, 8, { bold: i === 7 }), align[i], {
        wrap: i === 1,
        numFmt: i === 2 || i >= 4 ? MONEY : undefined,
      }),
    );
    ht(r, 22 * Math.max(1, Math.ceil(l.description.length / 50)));
    r += 1;
  }
  const last = r - 1;
  r = Math.max(r, first + pair.lines); // blank rows to line up with the other document
  const sum = (col: string, result: number) =>
    d.lines.length ? { formula: `SUM(${col}${first}:${col}${last})`, result } : 0;

  // Totals between double rules: KHR and USD on the tax invoice, USD only on the disbursement.
  ht(r, 3);
  r += 1;
  const top = r;
  const bold = f(EN, 8.2, { bold: true });
  // The grand total's amounts a size larger (sample sheet).
  const grandFont = f(EN, 10, { bold: true });
  const label = (text: string) =>
    P(r, tax ? [1, 3] : [1, 6], text, f(KM, 8.2, { bold: true }), 'right', { indent: 1 });
  if (tax) {
    const rows: [string, Value, number][] = [
      ['សរុប SUB TOTAL', sum(F, num(d.totals.subtotal)), num(d.totals.subtotalKhr)],
      [taxLbl.total, sum(G, num(d.totals.vat)), num(d.totals.vatKhr)],
      [
        'សរុបរួម GRAND TOTAL',
        { formula: `${H}${top}+${H}${top + 1}`, result: num(d.totals.total) },
        num(d.totals.totalKhr),
      ],
    ];
    for (const [i, [text, usd, khr]] of rows.entries()) {
      const amt = i === 2 ? grandFont : bold;
      label(text);
      P(r, [4, 4], 'KHR', bold, 'center');
      // Riel: the dollars times the exchange rate's cell.
      P(r, [6, 6], { formula: `ROUND(${H}${r}*${G}${rateRow},0)`, result: khr }, amt, 'right', {
        numFmt: RIEL,
      });
      P(r, [7, 7], 'USD', bold, 'right');
      P(r, [8, 8], usd, amt, 'right', { numFmt: MONEY });
      ht(r, 17);
      r += 1;
    }
  } else {
    const total = num(d.totals.total);
    const rows: [string, Value][] = [
      ['សរុប SUB TOTAL', sum(H, total)],
      ['អាករលើតម្លៃបន្ថែម (VAT 0%)', '-'],
      ['សរុបរួម GRAND TOTAL', { formula: `${H}${top}`, result: total }],
    ];
    for (const [i, [text, usd]] of rows.entries()) {
      label(text);
      P(r, [7, 7], 'USD', bold, 'right');
      P(r, [8, 8], usd, i === 2 ? grandFont : bold, 'right', { numFmt: MONEY });
      ht(r, 17);
      r += 1;
    }
  }
  RL(top, ALL, 'top', DOUBLE);
  RL(r - 1, ALL, 'bottom', DOUBLE);
  const grand = `'${ws.name}'!${H}${r - 1}`;
  ht(r, 16);
  r += 1;

  // Payment note
  // Only the account chosen in Settings → Company is printed.
  const bank = invoiceBank(c);
  for (const t of [
    'Note: You can make payment by cross cheque to:',
    bank?.accountName ?? '',
    'or Deposit Cash/Cheque payment to bank as below:',
    ...(bank ? [bank.bankName, `AC/NAME: ${bank.accountName}`, `AC/NO: ${bank.accountNo}`] : []),
  ]) {
    P(r, ALL, t, f(EN, 7.8));
    ht(r, 11.5);
    r += 1;
  }

  // Signatures at the page foot: a 2px rule over each, buyer left, seller right.
  // Beside another document, on the row its signatures took (its totals may run longer).
  const foot = pair.foot;
  r = foot?.row && r <= foot.row ? foot.row : pushToFoot(ws, r, 24 + 18 + 12 + 12, A4_INVOICE_PT);
  if (foot && !foot.row) foot.row = r;
  RL(r, [1, 2], 'bottom', MEDIUM);
  RL(r, [6, 8], 'bottom', MEDIUM);
  ht(r, 24);
  P(r + 1, [1, 3], 'ហត្ថលេខា និង ឈ្មោះអ្នកទិញ', f(KM, 10));
  P(r + 1, [6, 8], 'ហត្ថលេខា និង ឈ្មោះអ្នកលក់', f(KM, 10), 'right');
  ht(r + 1, 18);
  const grey = { argb: 'FF444444' };
  P(
    r + 2,
    [1, 3],
    'សម្គាល់ច្បាប់ដើមសម្រាប់អ្នកទិញច្បាប់ចម្លងសម្រាប់អ្នកលក់',
    f(KM, 7.5, { color: grey }),
  );
  P(
    r + 3,
    [1, 3],
    'Note : Original invoice for customer, copies invoice for seller',
    f(EN, 7.5, { color: grey }),
  );
  ht(r + 2, 12);
  ht(r + 3, 12);
  ws.pageSetup.printArea = `A1:${H}${r + 3}`;
  return grand;
}

/* ------------------------------ Debit note ------------------------------ */

function debitNote(wb: Workbook, ws: Worksheet, d: BillingDoc): string {
  // NO, DESCRIPTION, Q'TY, U/M, PRICE, TOTAL (px, as on the sample sheet).
  const COLS_PX = [35, 445, 53, 55, 70, 92];
  ws.columns = px(...COLS_PX);
  const ALL: [number, number] = [1, 6];
  stamp(ws, 1, 6, d.status);
  const no = { merge: false }; // no merged cells on the invoice sheets
  put(ws, 2, ALL, 'DEBIT NOTE', f(EN, 14, { bold: true, underline: true }), 'center', no);
  height(ws, 2, 22);
  height(ws, 3, 35); // the space under the headline

  // Laid out like the tax invoice's details, in English only. A debit note of no shipment
  // (e.g. the monthly MIH / payroll fee) shows what it charges. Each label and value in a
  // cell of its own; a shipment detail its tax invoice (or disbursement) already shows in
  // the workbook points at that cell (='421'!G15) rather than repeating it.
  const shipment = !!(h(d, 'hbl') || h(d, 'containerNo') || h(d, 'shipper'));
  const cells = shipmentCells(wb, d);
  const val = f(EN, 10);
  const ship = f(EN, 9);
  type Row = { label: string; value: string | number; fmt?: string };
  const gw = h(d, 'grossWeightKg');
  const shipRows: Row[] = shipment
    ? [
        {
          label: 'GROSS WEIGHT: ',
          value: gw ? num(gw) : '',
          fmt: KGS,
        },
        { label: 'VOLUME:', value: volume(d) },
        h(d, 'transportMode') === 'AIR'
          ? { label: 'FLIGHT NO:', value: (h(d, 'containerNo') || h(d, 'flightNo')).toUpperCase() }
          : { label: 'CTNR NO:', value: container(d) },
        { label: 'POL: ', value: h(d, 'pol').toUpperCase() },
        { label: 'POD: ', value: h(d, 'pod').toUpperCase() },
      ]
    : [];
  const rightRows: Row[] = [
    { label: 'DN NO: ', value: d.number ?? '' },
    { label: 'DN DATE: ', value: longDate(d.date) },
    ...shipRows,
  ];
  // Labels in C, values in F (sample sheet); DN NO and DN DATE in 10 pt, the shipment in 9 pt.
  const [rc, vc] = [3, 6];
  const leftPx = leftRoom(COLS_PX, rc);

  // The left side: customer and address as long as they take, then the shipment's.
  const top0 = 4;
  let row = top0;
  const lines = (parts: Part[]) => lineUp(parts, 64, leftPx);
  for (const line of [
    ...lines([
      { text: 'CUSTOMER: ', font: f(EN, 10, { bold: true }) },
      { text: h(d, 'billTo'), font: f(EN, 10, { bold: true }) },
    ]),
    ...lines([{ text: `ADDRESS: ${h(d, 'address')}`, font: val }]),
  ])
    putLine(ws, row++, 1, line, 'left');
  const one = (value: Value) => put(ws, row++, [1, 1], value, ship, 'left', no);
  if (shipment) {
    for (const lbl of ['SHIPPER: ', 'CONSIGNEE: '] as const) {
      const text = `${lbl}${h(d, lbl === 'SHIPPER: ' ? 'shipper' : 'consignee')}`;
      const ls = lines([{ text, font: ship }]);
      if (ls.length === 1) one(linked(cells, lbl, text));
      else for (const line of ls) putLine(ws, row++, 1, line, 'left');
    }
    // HBL: label in A, number in B, as on the disbursement (HAWB stays one cell).
    if (blLabel(d) === 'HBL') {
      put(ws, row, [1, 1], linked(cells, 'HBL:#label', 'HBL:'), ship, 'left', no);
      put(ws, row, [2, 2], linked(cells, 'BL', h(d, 'hbl')), ship, 'left', no);
      noteDocCell(wb, d, 'bl', ws, row, 2, h(d, 'hbl'));
      row += 1;
    } else one(`HAWB: ${h(d, 'hbl')}`);
    one(linked(cells, 'QUANTITY', `QUANTITY: ${pkgs(d)}`));
  } else
    for (const line of lines([{ text: `CHARGE: ${h(d, 'reference')}`, font: ship }]))
      putLine(ws, row++, 1, line, 'left');
  const leftEnd = row;

  // The right side.
  rightRows.forEach((x, i) => {
    const font = i < 2 ? val : ship;
    const at = top0 + i;
    put(
      ws,
      at,
      [rc, rc],
      i < 2 ? x.label : linked(cells, `${x.label.trim()}#label`, x.label),
      font,
      'left',
      no,
    );
    if (x.value !== '')
      put(
        ws,
        at,
        [vc, vc],
        // DN NO typed, DN DATE as on the disbursement when the same.
        i === 0 ? x.value : linked(cells, i === 1 ? 'date' : `${x.label.trim()}#value`, x.value),
        font,
        'left',
        { ...no, ...(x.fmt ? { numFmt: x.fmt } : {}) },
      );
    if (i < 2) noteDocCell(wb, d, i === 0 ? 'number' : 'date', ws, at, vc, x.value);
  });
  declaredBeside(ws, d, top0, 7);
  let r = Math.max(leftEnd, top0 + rightRows.length);
  for (let k = top0; k < r; k++) height(ws, k, 15);
  height(ws, r, 28); // one blank line before the table
  r += 1;

  // The table: every cell ruled.
  ['NO', 'DESCRIPTION', "Q'TY", 'U/M', 'PRICE', 'TOTAL'].forEach((t, i) =>
    Object.assign(put(ws, r, [i + 1, i + 1], t, f(EN, 9, { bold: true }), 'center'), {
      border: box(),
    }),
  );
  height(ws, r, 16);
  r += 1;
  const first = r;
  for (const l of d.lines) {
    const align: Align[] = ['center', 'left', 'center', 'center', 'right', 'right'];
    const values: Value[] = [
      l.lineNo,
      l.description,
      num(l.qty),
      billingUnit(l.description, l.unit),
      num(l.unitPrice),
      { formula: `ROUND(C${r}*E${r},2)`, result: num(l.subtotal) },
    ];
    values.forEach((v, i) =>
      Object.assign(
        put(ws, r, [i + 1, i + 1], v, f(EN, 9), align[i], {
          wrap: i === 1,
          numFmt: i >= 4 ? MONEY : undefined,
        }),
        { border: box() },
      ),
    );
    height(ws, r, 15 * Math.max(1, Math.ceil(l.description.length / 75)));
    r += 1;
  }
  const bold = f(EN, 9, { bold: true });
  put(ws, r, [1, 4], 'GRAND TOTAL:', bold, 'right', { indent: 1, merge: false });
  put(ws, r, [5, 5], 'USD', bold, 'center');
  put(
    ws,
    r,
    [6, 6],
    d.lines.length
      ? { formula: `SUM(F${first}:F${r - 1})`, result: num(d.totals.total) }
      : num(d.totals.total),
    bold,
    'right',
    { numFmt: MONEY },
  );
  // Boxed like the table, but "GRAND TOTAL:" runs across A–D with no rules between them.
  for (let col = 1; col <= 6; col++) {
    const { left, right, ...rest } = { ...box(), top: MEDIUM };
    ws.getCell(r, col).border = {
      ...rest,
      ...(col === 1 || col >= 5 ? { left } : {}),
      ...(col >= 4 ? { right } : {}),
    };
  }
  height(ws, r, 16);
  const grand = `'${ws.name}'!F${r}`;

  // Footer at the page foot.
  const footRow = pushToFoot(ws, r + 1, 16, A4_INVOICE_PT);
  const foot = f(EN, 9, { bold: true, underline: true });
  put(ws, footRow, [1, 2], 'Thank you for your supporting', foot, 'left', no);
  put(ws, footRow, [4, 6], 'AUTHORIZED SIGNATURE', foot, 'right', no);
  height(ws, footRow, 16);
  ws.pageSetup.printArea = `A1:F${footRow}`;
  return grand;
}
