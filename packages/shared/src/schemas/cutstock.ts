import { z } from 'zod';
import { CUT_STOCK_CATEGORIES, type CutStockCategory } from '../enums';
import { paginationQuerySchema } from './common';
import { decimal, headerFiltersParam, optDate, optText, optUuid } from './fields';

export const CUT_STOCK_CATEGORY_LABEL: Record<CutStockCategory, string> = {
  MACHINERY_EQUIPMENT: 'I. Machineries & Equipments',
  RAW_MATERIAL: 'II. Raw Material',
  ACCESSORY: 'III. Accessory',
};

/* ------------------------------ CDC master lists ------------------------------ */

/** A client's CDC master list (QIP licence): an old one and its renewal can both be kept. */
export const cdcMasterListInputSchema = z
  .object({
    clientId: z.string().uuid('Choose a client'),
    cdcNo: optText(60),
    issueDate: optDate,
    expireDate: optDate,
    remark: optText(300),
  })
  .refine((v) => !v.issueDate || !v.expireDate || v.expireDate >= v.issueDate, {
    message: 'The expire date cannot be before the issue date',
    path: ['expireDate'],
  });
export type CdcMasterListInput = z.input<typeof cdcMasterListInputSchema>;
export const cdcMasterListUpdateSchema = z
  .object({
    cdcNo: optText(60),
    issueDate: optDate,
    expireDate: optDate,
    remark: optText(300),
  })
  .partial()
  .refine((v) => !v.issueDate || !v.expireDate || v.expireDate >= v.issueDate, {
    message: 'The expire date cannot be before the issue date',
    path: ['expireDate'],
  });

/** Expired: past its expire date; Upcoming: not issued yet; otherwise Active. */
export type CdcMasterListState = 'ACTIVE' | 'EXPIRED' | 'UPCOMING';

export interface CdcMasterList {
  id: string;
  clientId: string;
  cdcNo: string | null;
  issueDate: string | null;
  expireDate: string | null;
  remark: string | null;
  /** Items on the list, and import invoice items that cut stock from it. */
  items: number;
  usedLines: number;
  /** Import shipments set to cut from it. */
  shipments: number;
  /** The list the client cuts from today (valid today, else the newest). */
  current: boolean;
}

/** A list's state on a date (YYYY-MM-DD). */
export function cdcListState(
  l: { issueDate: string | null; expireDate: string | null },
  on: string,
): CdcMasterListState {
  if (l.expireDate && l.expireDate < on) return 'EXPIRED';
  if (l.issueDate && l.issueDate > on) return 'UPCOMING';
  return 'ACTIVE';
}

export const cutStockItemInputSchema = z.object({
  clientId: z.string().uuid('Choose a client'),
  /** Its master list; left out = the client's current list. */
  masterListId: optUuid,
  declareRef: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[IVX]+-\d+$/, 'Use the master list format, e.g. I-12 or III-195'),
  category: z.enum(CUT_STOCK_CATEGORIES),
  name: z.string().trim().min(2, 'Enter the item name').max(200),
  newOrUsed: optText(20),
  unit: z.string().trim().toUpperCase().min(1, 'Enter the unit').max(10),
  qty: decimal(3, { min: 0, allowEmpty: false }),
  unitPrice: decimal(4, { min: 0 }).transform((v) => v ?? '0'),
  remarks: optText(300),
  openingImportedQty: decimal(3, { min: 0 }).transform((v) => v ?? '0'),
});
export type CutStockItemInput = z.input<typeof cutStockItemInputSchema>;
export const cutStockItemUpdateSchema = cutStockItemInputSchema
  .omit({ clientId: true, masterListId: true })
  .partial();

export const CUT_STOCK_SORT_FIELDS = ['lineNo', 'name', 'balance', 'balancePct', 'qty'] as const;

export const cutStockListQuerySchema = paginationQuerySchema.extend({
  clientId: z.string().uuid(),
  /** One master list; left out = every list of the client. */
  masterListId: z.string().uuid().optional(),
  category: z.enum(CUT_STOCK_CATEGORIES).optional(),
  condition: z.enum(['OK', 'CHECK', 'OVER']).optional(),
  pageSize: z.coerce.number().int().min(1).max(500).default(500),
  /** Header filters, Excel style: the values each list column keeps. */
  filters: headerFiltersParam.optional(),
});

export interface CutStockRow {
  id: string;
  clientId: string;
  /** Its master list's id, CDC no., issue and expire date. */
  masterListId: string;
  cdcNo: string | null;
  cdcIssueDate: string | null;
  cdcExpireDate: string | null;
  lineNo: number;
  declareRef: string;
  category: CutStockCategory;
  name: string;
  newOrUsed: string | null;
  unit: string;
  qty: string;
  unitPrice: string;
  totalPrice: string;
  remarks: string | null;
  importedQty: string;
  importedValue: string;
  importedNw: string;
  balance: string;
  balancePct: string | null;
  condition: 'OK' | 'CHECK';
}

export interface CutStockSummary {
  items: number;
  checkCount: number;
  overImported: number;
  totalValue: string;
  importedValue: string;
}

/** An import invoice item that drew this item down. */
export interface CutStockMovement {
  id: string;
  invoiceNo: string;
  invoiceDate: string | null;
  shipmentId: string;
  shipmentReference: string;
  qty: string;
  unitPrice: string;
  netWeightKg: string;
  overrideReason: string | null;
  overrideBy: string | null;
  createdAt: string;
}

export interface CutStockOption {
  id: string;
  declareRef: string;
  name: string;
  unit: string;
  unitPrice: string;
  balance: string;
}

export interface CutStockImportResult {
  dryRun: boolean;
  /** The list the items went to (null on a dry run of a new list). */
  masterListId: string | null;
  created: number;
  updated: number;
  unchanged: number;
  errors: { row: number; message: string }[];
}
