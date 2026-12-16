import { useEffect, type CSSProperties, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { invPlStampMm, type InvPlData, type InvPlInvoice, type InvPlLine } from '@gs/shared';
import { useInvPl } from '../../features/invoicePackingList';
import { useStampImage } from '../../features/stamps';
import './printFonts'; // Moul for the Khmer company name when Khmer MEF2 isn't installed
import { useAutoPrint } from './useAutoPrint';
import s from './invPlPrint.module.css';

/*
 * Shipping Plans → an export shipment → Export INV + PL → PDF: per cargo invoice an INVOICE
 * page and a PACKING LIST page, laid out row for row like the Excel sheet (JR's own file) as it
 * prints at 78%, with the chosen stamp (?stamp=) under each SIGNATURE.
 */

/** The sheet prints at 78%: Excel's column pixels and row points shrink by this much. */
const SCALE = 0.78;
const INV_COLS = [13, 17.875, 15.125, 14, 14, 10.375, 11.625, 17.875];
const PL_COLS = [13, 17.875, 15.125, 14, 6.875, 14, 10.375, 11.625, 11.125, 11];
const colPx = (w: number) => Math.round(w * 7 + 5) * SCALE;
const pt = (h: number) => `${h * SCALE}pt`;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-09-27" → "27-Sep-26" (or "27-Sep-2026" when long). */
function date(iso: string | null, long = false) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  const day = long ? String(Number(d)) : d;
  return `${day}-${MON[Number(m) - 1]}-${long ? y : y!.slice(2)}`;
}
const num = (v: number, dp: number) =>
  v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const price = (v: number) => (v < 0 ? `(${num(-v, 3)})` : num(v, 3));

interface Cell {
  v: ReactNode;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
  size?: number;
  span?: number;
  rowSpan?: number;
  wrap?: boolean;
  /** Placed as is (the stamp, positioned over the rows below). */
  raw?: boolean;
}
/** The stamp's image and printed size (mm). */
interface Stamp {
  url: string;
  width: number;
  height: number;
}
interface Row {
  h: number;
  cells: Record<number, Cell>;
  /** A row of the goods box: column separators and the right edge. */
  frame?: boolean;
  top?: boolean;
  bottom?: boolean;
}

export function PrintInvPlPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const q = useInvPl(id);
  const d = q.data;
  const stamp = d?.stamps.find((x) => x.id === params.get('stamp')) ?? null;
  const img = useStampImage(stamp?.id);
  // Printing waits for the stamp (a missing image prints without it).
  const ready = !!d && (!stamp || !!img.url || img.failed);

  useEffect(() => {
    if (d) document.title = d.fileName;
  }, [d]);
  useAutoPrint(ready);

  if (q.isLoading) return <div className={s.page}>Loading…</div>;
  if (q.error || !d) return <div className={s.page}>Could not load the INV + PL.</div>;
  const stampEl: Stamp | null = stamp && img.url ? { url: img.url, ...invPlStampMm(stamp) } : null;
  return (
    <div className={s.page}>
      <div className={s.toolbar}>
        <b>
          INV + PL · {d.reference} · {d.invoices.length} invoice
          {d.invoices.length === 1 ? '' : 's'} · {stamp ? `stamp: ${stamp.name}` : 'no stamp'}
        </b>
        <button type="button" className={s.btn} onClick={() => window.close()}>
          Close
        </button>
        <button type="button" className={s.btnPrimary} onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      {d.invoices.map((inv) => (
        <div key={inv.invoiceNo}>
          <Sheet d={d} inv={inv} side={0} stamp={stampEl} />
          <Sheet d={d} inv={inv} side={1} stamp={stampEl} />
        </div>
      ))}
    </div>
  );
}

/** One page: the INVOICE (side 0, columns A–H) or the PACKING LIST (side 1, I–R). */
function Sheet({
  d,
  inv,
  side,
  stamp,
}: {
  d: InvPlData;
  inv: InvPlInvoice;
  side: 0 | 1;
  stamp: Stamp | null;
}) {
  const cols = side ? PL_COLS : INV_COLS;
  // The sheet's letters → this page's column index. The packing list has one more column
  // (O, the cartons), so the invoice's G and H fields sit at P and Q there.
  const at = (letter: string) => letter.charCodeAt(0) - 65 + (side && letter >= 'G' ? 1 : 0);
  const rows: Record<number, Row> = {};
  const row = (r: number, h = 15): Row => (rows[r] ??= { h, cells: {} });
  const put = (r: number, letter: string | number, cell: Cell) => {
    row(r).cells[typeof letter === 'number' ? letter : at(letter)] = cell;
  };
  const full = cols.length;

  // ---- Letterhead (rows 1–5) ----
  row(1, 39);
  row(2, 20);
  row(3, 20);
  row(4, 20);
  row(5, 33);
  row(6, 20);
  for (let r = 7; r <= 14; r++) row(r, 18);
  put(1, 0, { v: <span className={s.km}>{d.companyKm ?? ''}</span>, span: full, size: 18 });
  put(2, 0, { v: d.company, span: full, size: 16, bold: true });
  put(3, 0, { v: (d.address ?? '').toUpperCase(), span: full, wrap: true });
  put(4, 0, { v: d.phone ? `TEL ${d.phone}` : '', span: full });
  put(5, 0, {
    v: <span className={s.title}>{side ? 'PACKING LIST' : 'INVOICE'}</span>,
    span: full,
    size: 20,
    bold: true,
  });

  // ---- Invoice no / date / consignee (rows 6–14) ----
  put(6, 'G', { v: 'Invoice No:', align: 'right' });
  put(6, 'H', { v: inv.invoiceNo });
  put(7, 'A', { v: 'Consignee:', align: 'left' });
  put(7, 'B', { v: (d.consigneeName ?? '').toUpperCase(), align: 'left' });
  put(7, 'G', { v: 'Date:', align: 'right' });
  put(7, 'H', { v: date(inv.invoiceDate) });
  d.consigneeAddressLines.forEach((t, i) => put(8 + i, 'B', { v: t, align: 'left' }));
  put(12, 'A', { v: 'BY:', align: 'left' });
  put(12, 'B', { v: d.mode, align: 'left' });
  put(13, 'B', { v: d.route, align: 'left' });
  put(14, 'A', { v: 'SHIPPED ON :', align: 'left' });
  put(14, 'B', { v: date(d.etd, true) });

  // ---- Goods table header (row 16) ----
  const head = (v: string): Cell => ({ v, size: 10, wrap: true });
  row(16, 24).top = true;
  rows[16]!.bottom = true;
  put(16, 0, { v: 'Marks & Numbers', size: 10, align: 'left' });
  put(16, 1, { ...head('Description of Goods'), span: 4 });
  if (side) {
    ['Quantity\nPCS', 'TOTAL\nCTN', 'TTL N.W\nKGS', 'TTL GR.W\nKGS', 'CBM\nM3'].forEach((t, i) =>
      put(16, 5 + i, head(t)),
    );
  } else {
    ['Quantity\nPCS', 'Unit Price', 'Amount\n(USD)'].forEach((t, i) => put(16, 5 + i, head(t)));
  }

  // ---- Goods rows ----
  ['AS PER', 'COMMERCIAL', 'INVOICE'].forEach((t, i) => put(18 + i, 0, { v: t, size: 10 }));
  let r = 18;
  const values = (l: InvPlLine): ReactNode[] =>
    side
      ? [num(l.pcs, 0), num(l.ctns, 0), num(l.nw, 2), num(l.gw, 2), num(l.cbm, 2)]
      : [num(l.pcs, 0), price(l.price), num(l.amount, 2)];
  inv.groups.forEach((g, gi) => {
    put(r++, 1, { v: g.description.toUpperCase(), bold: true, align: 'left' });
    if (gi === 0) {
      put(r, 1, { v: 'P.O NO.:', bold: true });
      put(r++, 2, { v: 'STYLE NO.:', bold: true });
    }
    for (const l of g.lines) {
      put(r, 1, { v: l.poNo ?? '' });
      put(r, 2, { v: l.styleNo ?? '' });
      values(l).forEach((v, i) => put(r, 5 + i, { v }));
      r++;
    }
  });
  if (inv.hts) {
    put(r, 1, { v: 'HTS CODE:', bold: true });
    put(r, 2, { v: inv.hts, bold: true });
  }

  // ---- Totals (two rows) ----
  const t = Math.max(41, r + 2);
  for (let k = 16; k <= t + 1; k++) row(k).frame = true;
  row(t).top = true;
  row(t + 1).bottom = true;
  const tot = inv.totals;
  put(t, 1, { v: 'TOTAL', bold: true, span: 4, rowSpan: 2 });
  const totals = side
    ? [
        [num(tot.pcs, 0), 'PCS'],
        [num(tot.ctns, 0), 'CTNS'],
        [num(tot.nw, 2), 'KGS'],
        [num(tot.gw, 2), 'KGS'],
        [num(tot.cbm, 2), 'M3'],
      ]
    : [
        [num(tot.pcs, 0), 'PCS'],
        ['', ''],
        [num(tot.amount, 2), 'USD'],
      ];
  totals.forEach(([v, unit], i) => {
    put(t, 5 + i, { v, bold: true });
    put(t + 1, 5 + i, { v: unit, bold: true });
  });

  // ---- CDC no, signature, totals summary ----
  const f = t + 4;
  put(f, 'A', { v: '(CDC No) :', bold: true, align: 'left' });
  put(f, 'B', { v: d.cdcNo ?? '', bold: true, align: 'left' });
  put(f + 1, 'A', { v: 'Issue date :', bold: true, align: 'left' });
  put(f + 1, 'B', { v: date(d.cdcIssueDate, true), bold: true, align: 'left' });
  put(f, 'G', { v: d.company });
  put(f + 1, 'G', { v: 'SIGNATURE' });
  // The stamp in the nine blank rows under SIGNATURE, centred on the column.
  if (stamp)
    put(f + 2, 'G', {
      v: (
        <img
          src={stamp.url}
          alt=""
          className={s.stamp}
          style={{
            width: `${stamp.width}mm`,
            height: `${stamp.height}mm`,
            // Nine rows of 15 pt at 78%, the stamp centred in them.
            top: `calc((${9 * 15 * SCALE}pt - ${stamp.height}mm) / 2)`,
          }}
        />
      ),
      raw: true,
    });
  put(f + 11, 'G', { v: d.contactName ?? '', align: 'left' });
  if (!side) {
    put(f + 3, 'A', { v: 'TOTAL: CTNS:', align: 'left' });
    put(f + 3, 'B', { v: `${num(tot.ctns, 0)} CTNS`, align: 'left' });
    put(f + 4, 'A', { v: 'TOTAL: N.W :', align: 'left' });
    put(f + 4, 'B', { v: `${num(tot.nw, 2)} KGS`, align: 'left' });
    put(f + 5, 'A', { v: 'TOTAL:G.W:', align: 'left' });
    put(f + 5, 'B', { v: `${num(tot.gw, 2)} KGS`, align: 'left' });
  }

  // Column separators of the goods box (left edges) and its right edge.
  const separators = new Set(side ? [0, 1, 5, 6, 7, 8, 9] : [0, 1, 5, 6, 7]);
  const last = f + 11;
  const covered = new Set<string>();
  const body: ReactNode[] = [];
  for (let k = 1; k <= last; k++) {
    const rw = rows[k] ?? { h: 15, cells: {} };
    const tds: ReactNode[] = [];
    for (let c = 0; c < full; c++) {
      if (covered.has(`${k}:${c}`)) continue;
      const cell = rw.cells[c];
      const span = cell?.span ?? 1;
      const rowSpan = cell?.rowSpan ?? 1;
      for (let dr = 0; dr < rowSpan; dr++)
        for (let dc = 0; dc < span; dc++) if (dr || dc) covered.add(`${k + dr}:${c + dc}`);
      const style: CSSProperties = {};
      if (rw.frame) {
        if (separators.has(c)) style.borderLeft = '1px solid #000';
        if (c + span === full) style.borderRight = '1px solid #000';
      }
      if (rw.top) style.borderTop = '1px solid #000';
      if (rw.bottom || (rowSpan > 1 && rows[k + rowSpan - 1]?.bottom))
        style.borderBottom = '1px solid #000';
      if (cell?.size) style.fontSize = pt(cell.size);
      if (cell?.bold) style.fontWeight = 700;
      const align = cell?.align ?? 'center';
      // As in Excel, left-aligned text runs on only over an empty neighbour; else it is cut.
      const clip = align === 'left' && rw.cells[c + span] !== undefined;
      tds.push(
        <td key={c} colSpan={span} rowSpan={rowSpan} style={style}>
          {cell &&
            (cell.raw ? (
              <div className={s.anchor}>{cell.v}</div>
            ) : cell.wrap ? (
              <div className={s.wrap} style={{ textAlign: align }}>
                {cell.v}
              </div>
            ) : (
              <div className={s.cell} data-align={align} data-clip={clip || undefined}>
                <span>{cell.v}</span>
              </div>
            ))}
        </td>,
      );
    }
    body.push(
      <tr key={k} style={{ height: pt(rw.h) }}>
        {tds}
      </tr>,
    );
  }

  return (
    <div className={s.sheet}>
      <table className={s.grid} style={{ width: cols.reduce((a, w) => a + colPx(w), 0) }}>
        <colgroup>
          {cols.map((w, i) => (
            <col key={i} style={{ width: colPx(w) }} />
          ))}
        </colgroup>
        <tbody>{body}</tbody>
      </table>
    </div>
  );
}
