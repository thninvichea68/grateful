import type { StampChoice } from './stamps';

/*
 * The export "INV + PL" (Shipping Plans → Export INV + PL): one commercial invoice and its
 * packing list per cargo invoice, as Excel or PDF, with or without one of the client's stamps.
 */

export interface InvPlLine {
  poNo: string | null;
  styleNo: string | null;
  pcs: number;
  ctns: number;
  nw: number;
  gw: number;
  cbm: number;
  price: number;
  amount: number;
}

export interface InvPlTotals {
  pcs: number;
  ctns: number;
  nw: number;
  gw: number;
  cbm: number;
  amount: number;
}

/** One cargo invoice: its lines grouped under their description, as on the sheet. */
export interface InvPlInvoice {
  invoiceNo: string;
  invoiceDate: string | null;
  groups: { description: string; lines: InvPlLine[] }[];
  /** The lines' HTS codes, comma-separated ('' when none). */
  hts: string;
  totals: InvPlTotals;
}

export interface InvPlData {
  shipmentId: string;
  reference: string;
  /** "INV+PL-TO USA-1X40'HQ-JRA26057-ETD 27-SEP", without the extension. */
  fileName: string;
  company: string;
  companyKm: string | null;
  address: string | null;
  phone: string | null;
  contactName: string | null;
  consigneeName: string | null;
  consigneeAddressLines: string[];
  /** SEA, AIR, LAND… */
  mode: string;
  /** "FROM PHNOM PENH PORT KINGDOM OF CAMBODIA VIA VIETNAM TO USA" */
  route: string;
  etd: string | null;
  cdcNo: string | null;
  cdcIssueDate: string | null;
  invoices: InvPlInvoice[];
  /** The client's stamps; the default one is preselected. */
  stamps: StampChoice[];
}

/** The stamp's printed size: fitted into the space under "SIGNATURE" (mm on the PDF page). */
export const INVPL_STAMP_BOX_MM = { width: 52, height: 30 } as const;

export function invPlStampMm(stamp: { widthPx: number; heightPx: number }) {
  const k = Math.min(
    INVPL_STAMP_BOX_MM.width / stamp.widthPx,
    INVPL_STAMP_BOX_MM.height / stamp.heightPx,
  );
  return { width: stamp.widthPx * k, height: stamp.heightPx * k };
}
