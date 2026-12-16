import ExcelJS from 'exceljs';
import {
  VGM_SIGN_BOX_MM,
  VGM_TEXT as T,
  vgmKg,
  vgmSize,
  vgmStampMm,
  type VgmContainer,
  type VgmData,
} from '@gs/shared';

/*
 * The VGM workbook, laid out like the carriers' sheet (SAMPLE VGM-OOCU7636192-40'HQ.xls): one
 * sheet per container, named after it, holding the form twice on one A4 page with a cut line
 * between. The second copy's values are formulas on the first, so an edit carries to both, and
 * VGM = cargo G.W. + the tare kept beside the form (J6, outside the print area).
 */

const KM = 'Khmer OS System';
const EN = 'Arial';
/** Column widths of the sample, in Excel character units (A–J). */
const WIDTHS = [3.4, 49.3, 20.6, 9.9, 39.3, 9.3, 32.1, 31.9, 14.7, 12];
/** Row heights (pt) of one copy of the form, rows 1–21; the second copy starts at row 22. */
const HEIGHTS = [
  47.45, 22.15, 50.25, 50.1, 30, 36.75, 50.1, 38.45, 18.6, 50.1, 33.6, 19.15, 50.1, 10.15, 30,
  162.75, 30, 50.1, 31.9, 7.9, 7.9,
];
const COPY = 21;
const KG = '#,##0.00\\ "KGS"';
const MEDIUM = { style: 'medium' } as const;

type Value = ExcelJS.CellValue;

/** "2026-12-11" → a Date at UTC midnight, so Excel shows the same calendar day. */
const xlDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const num = (v: string | null) => (v === null || v === '' ? null : Number(v));

/** A client stamp to print in the signature box. */
export interface VgmStamp {
  buffer: Buffer;
  extension: 'png' | 'jpeg';
  width: number;
  height: number;
}

export function vgmWorkbook(d: VgmData, stamp?: VgmStamp | null): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'GS Command Center';
  const imageId = stamp
    ? wb.addImage({ buffer: stamp.buffer as unknown as ExcelJS.Buffer, extension: stamp.extension })
    : null;
  const used = new Set<string>();
  for (const c of d.containers) {
    let name = c.containerNo.slice(0, 31);
    for (let i = 2; used.has(name); i++) name = `${c.containerNo.slice(0, 28)} ${i}`;
    used.add(name);
    const ws = addSheet(wb, name, d, c);
    if (stamp && imageId !== null) {
      placeStamp(ws, imageId, stamp, d.stampScale, 0);
      placeStamp(ws, imageId, stamp, d.stampScale, COPY);
    }
  }
  return wb;
}

/** Pixel sizes of the sheet's columns (A–J) and of a row (0-based; both copies alike). */
const COL_PX = WIDTHS.map((w) => Math.round(w * 7 + 5));
const rowPx = (r: number) => Math.round(((HEIGHTS[r >= COPY ? r - COPY : r] ?? 15) * 96) / 72);
/** The signature box: B16:C16 of a copy (row index 15). */
const SIGN_ROW = 15;

/** Pixel offset from the sheet's top-left corner → a cell anchor with fractions. */
function anchorAt(x: number, y: number): ExcelJS.Anchor {
  let col = 0;
  while (col < COL_PX.length - 1 && x >= COL_PX[col]!) x -= COL_PX[col++]!;
  let row = 0;
  while (y >= rowPx(row)) y -= rowPx(row++);
  return { col: col + x / COL_PX[col]!, row: row + y / rowPx(row) } as ExcelJS.Anchor;
}

/**
 * The stamp centred on the signature box of a copy (starting `o` rows down), the same size
 * against the box as on the PDF: inside it at 100%, spilling onto the cells round it when larger.
 */
function placeStamp(
  ws: ExcelJS.Worksheet,
  imageId: number,
  stamp: VgmStamp,
  scalePct: number,
  o: number,
) {
  const boxX = COL_PX[0]!;
  const boxW = COL_PX[1]! + COL_PX[2]!;
  let boxY = 0;
  for (let r = 0; r < SIGN_ROW + o; r++) boxY += rowPx(r);
  const boxH = rowPx(SIGN_ROW);
  // Sized in mm like the PDF's 69 mm box, scaled to this box's width: the sample's box is
  // taller, and fitting its height would print the stamp bigger than the PDF at every size.
  const mm = vgmStampMm({ widthPx: stamp.width, heightPx: stamp.height }, scalePct);
  const pxPerMm = boxW / VGM_SIGN_BOX_MM.width;
  const width = Math.round(mm.width * pxPerMm);
  const height = Math.round(mm.height * pxPerMm);
  const x = Math.max(0, boxX + (boxW - width) / 2);
  const y = Math.max(0, boxY + (boxH - height) / 2);
  ws.addImage(imageId, { tl: anchorAt(x, y), ext: { width, height }, editAs: 'oneCell' });
}

function addSheet(
  wb: ExcelJS.Workbook,
  name: string,
  d: VgmData,
  c: VgmContainer,
): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(name, {
    views: [{ showGridLines: false, zoomScale: 63 }],
    pageSetup: {
      paperSize: 9,
      orientation: 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 1,
      horizontalCentered: true,
      margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.3, header: 0.2, footer: 0.2 },
      printArea: `A1:H${COPY * 2 - 3}`,
    },
  });
  WIDTHS.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  for (let copy = 0; copy < 2; copy++)
    HEIGHTS.forEach((h, i) => {
      // The second copy has no cut line under it.
      if (copy === 0 || i < 18) ws.getRow(copy * COPY + i + 1).height = h;
    });

  // The tare, outside the print area, as on the sample (J6); VGM sums it with the cargo G.W.
  const tareLabel = ws.getCell('I6');
  tareLabel.value = 'TARE';
  tareLabel.font = { name: EN, size: 14, bold: true };
  tareLabel.alignment = { horizontal: 'right', vertical: 'middle' };
  const tare = ws.getCell('J6');
  tare.value = num(c.tareWeightKg);
  tare.numFmt = '#,##0.00';
  tare.font = { name: 'Calibri', size: 14 };

  const vgm = vgmKg(c);
  const values: Record<string, Value> = {
    B4: d.shipperName,
    F4: d.bookingNo ?? '',
    B7: c.containerNo,
    C7: vgmSize(c.size),
    E7: num(c.cargoGrossKg),
    G7: { formula: 'IF(OR(E7="",$J$6=""),"",E7+$J$6)', result: vgm ?? '' },
    H7: c.method,
    B10: d.vesselName ?? '',
    D10: d.voyageNo ?? '',
    F10: c.linerSeal ?? '',
    B13: (d.signatoryName ?? '').toUpperCase(),
    D13: (d.signatoryPosition ?? '').toUpperCase(),
    G13: d.signatoryPhone ?? '',
    B18: xlDate(d.date),
  };
  form(ws, 0, (ref) => values[ref] ?? '');
  // The second copy repeats the first through formulas.
  form(ws, COPY, (ref) => {
    const v = values[ref];
    const result = v && typeof v === 'object' && 'formula' in v ? v.result : v;
    return { formula: ref, result: result ?? '' } as Value;
  });
  cutLine(ws);
  return ws;
}

/** One copy of the form, starting `o` rows down; `value(ref)` gives a value cell's content. */
function form(ws: ExcelJS.Worksheet, o: number, value: (ref: string) => Value) {
  const r = (n: number) => n + o;
  const at = (col: string, row: number) => `${col}${r(row)}`;

  const text = (
    range: string,
    v: string,
    font: Partial<ExcelJS.Font>,
    align: Partial<ExcelJS.Alignment> = { horizontal: 'center', vertical: 'bottom' },
  ) => {
    const [first] = range.split(':') as [string];
    if (range.includes(':')) ws.mergeCells(range);
    const cell = ws.getCell(first);
    cell.value = v;
    cell.font = font;
    cell.alignment = align;
  };
  const km = { name: KM, size: 13, bold: true };
  const en12 = { name: EN, size: 12, bold: true };
  const en14 = { name: EN, size: 14, bold: true };

  /** A boxed value: medium border round the merged cells, Arial 18 centred. */
  const box = (from: string, to: string, row: number, numFmt?: string) => {
    const a = at(from, row);
    const range = from === to ? a : `${a}:${at(to, row)}`;
    if (from !== to) ws.mergeCells(range);
    const cell = ws.getCell(a);
    // Keyed by the first copy's address (the second copy's formulas point there).
    cell.value = value(`${from}${row}`);
    cell.font = { name: EN, size: 18 };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    if (numFmt) cell.numFmt = numFmt;
    const c0 = from.charCodeAt(0);
    const c1 = to.charCodeAt(0);
    for (let c = c0; c <= c1; c++)
      ws.getCell(`${String.fromCharCode(c)}${r(row)}`).border = {
        top: MEDIUM,
        bottom: MEDIUM,
        ...(c === c0 ? { left: MEDIUM } : {}),
        ...(c === c1 ? { right: MEDIUM } : {}),
      };
  };

  text(
    `${at('B', 1)}:${at('H', 1)}`,
    T.titleKm,
    { name: KM, size: 26, bold: true },
    {
      horizontal: 'center',
      vertical: 'bottom',
    },
  );
  text(
    `${at('B', 2)}:${at('H', 2)}`,
    T.title,
    { name: 'Calibri', size: 17, bold: true },
    {
      horizontal: 'center',
      vertical: 'middle',
    },
  );

  text(`${at('B', 3)}:${at('E', 3)}`, T.shipper, en14, { horizontal: 'left', vertical: 'bottom' });
  text(`${at('F', 3)}:${at('H', 3)}`, T.booking, en14, { horizontal: 'left', vertical: 'bottom' });
  box('B', 'E', 4);
  box('F', 'H', 4);

  text(at('B', 5), T.containerKm, km);
  text(`${at('C', 5)}:${at('D', 5)}`, T.sizeKm, km);
  text(`${at('E', 5)}:${at('F', 5)}`, T.grossKm, km);
  text(at('G', 5), T.vgmKm, km);
  text(at('H', 5), T.methodKm, km);
  text(at('B', 6), T.container, en12);
  text(`${at('C', 6)}:${at('D', 6)}`, T.size, en12);
  text(`${at('E', 6)}:${at('F', 6)}`, T.gross, en12);
  // "VGM (KGS)" large, the formula small under it, as on the sheet.
  const [vgmHead = '', vgmNote = ''] = T.vgm.split('\n');
  const vgmLabel = ws.getCell(at('G', 6));
  vgmLabel.value = {
    richText: [
      { text: `${vgmHead}\n`, font: en14 },
      { text: vgmNote, font: { name: EN, size: 7, bold: true } },
    ],
  };
  vgmLabel.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  text(at('H', 6), T.method, en14, { horizontal: 'center', vertical: 'middle' });
  box('B', 'B', 7);
  box('C', 'D', 7);
  box('E', 'F', 7, KG);
  box('G', 'G', 7, KG);
  box('H', 'H', 7);

  text(`${at('B', 8)}:${at('C', 8)}`, T.vesselKm, km);
  text(`${at('D', 8)}:${at('E', 8)}`, T.voyageKm, km);
  text(`${at('B', 9)}:${at('C', 9)}`, T.vessel, en12);
  text(`${at('D', 9)}:${at('E', 9)}`, T.voyage, en12);
  text(`${at('F', 9)}:${at('G', 9)}`, T.seal, en12);
  box('B', 'C', 10);
  box('D', 'E', 10);
  box('F', 'G', 10);

  text(`${at('B', 11)}:${at('C', 11)}`, T.nameKm, km);
  text(`${at('D', 11)}:${at('F', 11)}`, T.positionKm, km);
  text(`${at('G', 11)}:${at('H', 11)}`, T.phoneKm, km);
  text(`${at('B', 12)}:${at('C', 12)}`, T.name, en14);
  text(`${at('D', 12)}:${at('F', 12)}`, T.position, en14);
  text(`${at('G', 12)}:${at('H', 12)}`, T.phone, en14);
  box('B', 'C', 13);
  box('D', 'F', 13);
  box('G', 'H', 13);

  text(`${at('B', 15)}:${at('C', 15)}`, T.signature, en14);
  // The signature box: left empty for the signature and stamp.
  ws.mergeCells(`${at('B', 16)}:${at('C', 16)}`);
  ws.getCell(at('B', 16)).border = { top: MEDIUM, bottom: MEDIUM, left: MEDIUM };
  ws.getCell(at('C', 16)).border = { top: MEDIUM, bottom: MEDIUM, right: MEDIUM };
  const certify = ws.getCell(at('D', 16));
  ws.mergeCells(`${at('D', 16)}:${at('H', 18)}`);
  certify.value = `${T.certifyKm.join('\n')}\n${T.certify}`;
  certify.font = { name: KM, size: 13 };
  certify.alignment = { horizontal: 'left', vertical: 'top', wrapText: true, indent: 1 };

  text(`${at('B', 17)}:${at('C', 17)}`, T.date, { name: EN, size: 14 });
  // Escaped slashes: a plain "/" turns into the computer's own date separator.
  box('B', 'B', 18, 'dd\\/mm\\/yy');
  ws.getCell(at('B', 18)).font = { name: 'Calibri', size: 18 };
}

/** The dash-dot cut line under the first copy, with scissors (Wingdings) at its left end. */
function cutLine(ws: ExcelJS.Worksheet) {
  for (const col of 'BCDEFGH')
    ws.getCell(`${col}20`).border = { bottom: { style: 'mediumDashDotDot' } };
  ws.mergeCells('A20:A21');
  const scissors = ws.getCell('A20');
  scissors.value = '"';
  scissors.font = { name: 'Wingdings', size: 12 };
  scissors.alignment = { horizontal: 'center', vertical: 'middle' };
}
