import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import {
  CUT_STOCK_CATEGORY_LABEL,
  cdcMasterListUpdateSchema,
  cutStockItemInputSchema,
  type CdcMasterList,
  type CdcMasterListInput,
  type CutStockCategory,
  type CutStockImportResult,
  type CutStockMovement,
  type CutStockOption,
  type CutStockRow,
  type CutStockSummary,
  type HeaderFilters,
  type Paginated,
} from '@gs/shared';
import type { Request } from 'express';
import type { z } from 'zod';
import { db, type Tx } from '../../db/client';
import { cdcMasterLists, clients, cutStockItems } from '../../db/schema';
import { audit } from '../../lib/audit';
import { badRequest, businessRule, conflict, notFound } from '../../lib/errors';
import {
  likePattern,
  orderBy,
  paginate,
  queryRows,
  toPaginated,
  whereAll,
  isoTs,
} from '../../lib/listing';
import { readMasterList } from '../../lib/masterList';
import {
  columnOrder,
  headerFilterConds,
  headerFilterValuesQuery,
  type FilterColumns,
} from '../../lib/headerFilter';

const rowSelect = (extra: SQL = sql``) => sql`
  SELECT i.id, i.client_id AS "clientId", i.master_list_id AS "masterListId", m.cdc_no AS "cdcNo",
         to_char(m.issue_date, 'YYYY-MM-DD') AS "cdcIssueDate", to_char(m.expire_date, 'YYYY-MM-DD') AS "cdcExpireDate",
         i.line_no AS "lineNo", i.declare_ref AS "declareRef", i.category, i.name,
         i.new_or_used AS "newOrUsed", i.unit, i.qty::text AS qty, i.unit_price::text AS "unitPrice",
         round(i.qty * i.unit_price, 2)::text AS "totalPrice", i.remarks,
         b.imported_qty::text AS "importedQty", b.imported_value::text AS "importedValue", b.imported_nw::text AS "importedNw",
         b.balance::text AS balance, b.balance_pct::text AS "balancePct", b.condition
         ${extra}
  ${FROM}`;

/** Items with their balances and master list (alias m). */
const FROM = sql`FROM cut_stock_items i JOIN cut_stock_balances b ON b.item_id = i.id
  JOIN cdc_master_lists m ON m.id = i.master_list_id`;

interface ListParams {
  clientId: string;
  /** One master list; left out = every list of the client. */
  masterListId?: string | undefined;
  q?: string | undefined;
  category?: CutStockCategory | undefined;
  condition?: 'OK' | 'CHECK' | 'OVER' | undefined;
  page: number;
  pageSize: number;
  sort?: string | undefined;
  filters?: HeaderFilters | undefined;
}

const num = (e: string) => ({ value: sql.raw(`${e}::text`), order: sql.raw(e) });
/** Header filters (Excel style), keyed as the web's CDC Master List columns. */
const CUT_COLUMNS: FilterColumns = {
  lineNo: { value: sql`i.line_no::text`, order: sql`i.category, i.line_no` },
  name: { value: sql`i.name` },
  newOrUsed: { value: sql`i.new_or_used` },
  unit: { value: sql`i.unit` },
  qty: num('i.qty'),
  unitPrice: num('i.unit_price'),
  totalPrice: num('round(i.qty * i.unit_price, 2)'),
  importedQty: num('b.imported_qty'),
  importedValue: num('b.imported_value'),
  importedNw: num('b.imported_nw'),
  balance: num('b.balance'),
  balancePct: num('b.balance_pct'),
  condition: { value: sql`b.condition::text` },
  declareRef: { value: sql`i.declare_ref` },
  cdcNo: { value: sql`m.cdc_no` },
  cdcIssueDate: { value: sql`to_char(m.issue_date, 'YYYY-MM-DD')`, order: sql`m.issue_date` },
  cdcExpireDate: { value: sql`to_char(m.expire_date, 'YYYY-MM-DD')`, order: sql`m.expire_date` },
};
/** Every list: the newest list's items first, each list in master-list order. */
const DEFAULT_ORDER = sql`m.issue_date DESC NULLS LAST, m.created_at DESC, i.category, i.line_no`;
const CUT_SORTS = Object.fromEntries(
  Object.entries(CUT_COLUMNS).map(([k, c]) => [k, columnOrder(c)]),
);

function where(p: Omit<ListParams, 'page' | 'pageSize' | 'sort'>, except?: string) {
  const conds = [
    sql`i.deleted_at IS NULL`,
    sql`i.client_id = ${p.clientId}`,
    ...headerFilterConds(CUT_COLUMNS, p.filters, except),
  ];
  if (p.masterListId) conds.push(sql`i.master_list_id = ${p.masterListId}`);
  if (p.category) conds.push(sql`i.category = ${p.category}`);
  if (p.condition === 'OVER') conds.push(sql`b.balance < 0`);
  else if (p.condition) conds.push(sql`b.condition = ${p.condition}`);
  if (p.q) {
    const like = likePattern(p.q);
    conds.push(
      sql`(i.name ILIKE ${like} OR i.declare_ref ILIKE ${like} OR i.remarks ILIKE ${like})`,
    );
  }
  return whereAll(conds);
}

export async function listCutStock(
  p: ListParams,
): Promise<Paginated<CutStockRow> & { summary: CutStockSummary }> {
  const rows = await queryRows<CutStockRow & { total_count: string }>(
    db,
    sql`
    ${rowSelect(sql`, count(*) OVER () AS total_count`)} ${where(p)}
    ${orderBy(p.sort, CUT_SORTS, DEFAULT_ORDER)}
    ${paginate(p.page, p.pageSize)}`,
  );
  const [s] = await queryRows<CutStockSummary>(
    db,
    sql`
    SELECT count(*)::int AS items, (count(*) FILTER (WHERE b.condition = 'CHECK'))::int AS "checkCount",
           (count(*) FILTER (WHERE b.balance < 0))::int AS "overImported",
           coalesce(sum(round(i.qty * i.unit_price, 2)), 0)::text AS "totalValue",
           coalesce(sum(b.imported_value), 0)::text AS "importedValue"
    ${FROM}
    WHERE i.deleted_at IS NULL AND i.client_id = ${p.clientId}
      ${p.masterListId ? sql`AND i.master_list_id = ${p.masterListId}` : sql``}`,
  );
  return { ...toPaginated(rows, p.page, p.pageSize), summary: s! };
}

/** A column's values for its header filter, under the list's other filters ('' = blanks). */
export async function listCutStockColumnValues(
  column: string,
  p: Omit<ListParams, 'page' | 'pageSize' | 'sort'>,
): Promise<string[]> {
  const col = Object.hasOwn(CUT_COLUMNS, column) ? CUT_COLUMNS[column] : undefined;
  if (!col) throw badRequest('Unknown column');
  const rows = await queryRows<{ v: string }>(
    db,
    headerFilterValuesQuery(col, sql`${FROM} ${where(p, column)}`),
  );
  return [...new Set(rows.map((r) => r.v))];
}

export async function cutStockOptions(
  clientId: string,
  q: string | undefined,
  masterListId?: string,
  limit = 20,
): Promise<CutStockOption[]> {
  return queryRows<CutStockOption>(
    db,
    sql`
    SELECT i.id, i.declare_ref AS "declareRef", i.name, i.unit, i.unit_price::text AS "unitPrice", b.balance::text AS balance
    ${FROM}
    ${where({ clientId, q, masterListId })}
    ORDER BY (CASE WHEN ${q ?? ''} <> '' AND i.name ILIKE ${`${q ?? ''}%`} THEN 0 ELSE 1 END), i.category, i.line_no
    LIMIT ${limit}`,
  );
}

export async function getCutStockItem(
  id: string,
): Promise<CutStockRow & { movements: CutStockMovement[]; openingImportedQty: string }> {
  const [row] = await queryRows<CutStockRow & { openingImportedQty: string }>(
    db,
    sql`
    ${rowSelect(sql`, i.opening_imported_qty::text AS "openingImportedQty"`)} WHERE i.id = ${id} AND i.deleted_at IS NULL`,
  );
  if (!row) throw notFound('Cut-stock item');
  const movements = await queryRows<CutStockMovement>(
    db,
    sql`
    SELECT l.id, ci.invoice_no AS "invoiceNo", to_char(ci.invoice_date, 'YYYY-MM-DD') AS "invoiceDate", s.id AS "shipmentId",
           s.reference AS "shipmentReference", l.pcs::text AS qty, l.fob_unit_price::text AS "unitPrice", l.net_weight_kg::text AS "netWeightKg",
           l.override_reason AS "overrideReason", u.full_name AS "overrideBy", ${isoTs('l.created_at')} AS "createdAt"
    FROM cargo_invoice_lines l JOIN cargo_invoices ci ON ci.id = l.invoice_id
    JOIN shipments s ON s.id = ci.shipment_id AND s.deleted_at IS NULL
    LEFT JOIN users u ON u.id = l.override_by_id
    WHERE l.cut_stock_item_id = ${id} ORDER BY ci.invoice_date DESC NULLS LAST, l.created_at DESC`,
  );
  return { ...row, movements };
}

type ItemInput = z.output<typeof cutStockItemInputSchema>;

async function nextLineNo(masterListId: string, category: CutStockCategory): Promise<number> {
  const [r] = await queryRows<{ n: number }>(
    db,
    sql`
    SELECT coalesce(max(line_no), 0)::int + 1 AS n FROM cut_stock_items WHERE master_list_id = ${masterListId} AND category = ${category}`,
  );
  return r?.n ?? 1;
}

export async function createCutStockItem(input: ItemInput, req: Request): Promise<string> {
  const [client] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, input.clientId), isNull(clients.deletedAt)));
  if (!client) throw businessRule('The selected client does not exist');
  return db.transaction(async (tx) => {
    const masterListId = (await listOf(tx, input.clientId, input.masterListId ?? null, true))!;
    const lineNo = await nextLineNo(masterListId, input.category);
    const [row] = await tx
      .insert(cutStockItems)
      .values({
        ...input,
        masterListId,
        qty: input.qty!,
        lineNo,
        openingImportedQty: input.openingImportedQty,
      })
      .returning();
    await audit(
      tx,
      { action: 'CREATE', entity: 'cut_stock_item', entityId: row!.id, after: row },
      req,
    );
    return row!.id;
  });
}

export async function updateCutStockItem(
  id: string,
  patch: Partial<Omit<ItemInput, 'clientId'>>,
  req: Request,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(cutStockItems)
      .where(and(eq(cutStockItems.id, id), isNull(cutStockItems.deletedAt)))
      .for('update');
    if (!before) throw notFound('Cut-stock item');
    const values = Object.fromEntries(
      Object.entries(patch).filter(([k, v]) => v !== undefined && !(k === 'qty' && v === null)),
    );
    const [after] = await tx
      .update(cutStockItems)
      .set(values)
      .where(eq(cutStockItems.id, id))
      .returning();
    await audit(
      tx,
      { action: 'UPDATE', entity: 'cut_stock_item', entityId: id, before, after },
      req,
    );
  });
}

export async function deleteCutStockItem(id: string, req: Request): Promise<void> {
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(cutStockItems)
      .where(and(eq(cutStockItems.id, id), isNull(cutStockItems.deletedAt)))
      .for('update');
    if (!before) throw notFound('Cut-stock item');
    const [used] = await queryRows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM cargo_invoice_lines WHERE cut_stock_item_id = ${id}`,
    );
    if (used!.n)
      throw conflict(`${before.name} is on ${used!.n} invoice item(s) and cannot be deleted`);
    await tx.update(cutStockItems).set({ deletedAt: new Date() }).where(eq(cutStockItems.id, id));
    await audit(tx, { action: 'DELETE', entity: 'cut_stock_item', entityId: id, before }, req);
  });
}

/** A new master list uploaded with its workbook. */
export interface NewMasterList {
  cdcNo: string | null;
  issueDate: string | null;
  expireDate: string | null;
  remark: string | null;
}

/**
 * Import a master list workbook (same layout as JR CDC MASTER LIST.xlsx), matched on the
 * Declare column within one list: an existing list (masterListId, else the client's current
 * one) or a new list (newList: a renewed CDC licence, kept beside the old one). New items take
 * the sheet's IMPORTED figures as their opening balance; existing items only get their master
 * fields updated (declarations recorded here are kept) unless updateOpening is set.
 */
export async function importMasterList(
  clientId: string,
  buffer: Buffer,
  opts: {
    dryRun: boolean;
    updateOpening: boolean;
    masterListId?: string | undefined;
    newList?: NewMasterList | undefined;
  },
  req: Request,
): Promise<CutStockImportResult> {
  const [client] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)));
  if (!client) throw businessRule('The selected client does not exist');
  let rows;
  try {
    rows = await readMasterList(buffer);
  } catch {
    throw businessRule('The file could not be read as a master list workbook (.xlsx)');
  }
  if (!rows.length)
    throw businessRule(
      'No items found. The sheet needs category heading rows (e.g. "I. MACHINERIES & EQUIPMENTS") followed by item rows.',
    );

  const result: CutStockImportResult = {
    dryRun: opts.dryRun,
    masterListId: null,
    created: 0,
    updated: 0,
    unchanged: 0,
    errors: [],
  };

  try {
    await db.transaction(async (tx) => {
      let masterListId: string | null;
      if (opts.newList) {
        await assertCdcNoFree(tx, clientId, opts.newList.cdcNo, null);
        masterListId = opts.dryRun
          ? null
          : await insertMasterList(tx, { clientId, ...opts.newList }, req);
      } else masterListId = await listOf(tx, clientId, opts.masterListId ?? null, !opts.dryRun);
      result.masterListId = masterListId;
      const existing = masterListId
        ? await tx
            .select()
            .from(cutStockItems)
            .where(
              and(eq(cutStockItems.masterListId, masterListId), isNull(cutStockItems.deletedAt)),
            )
        : [];
      const byRef = new Map(existing.map((e) => [e.declareRef.toUpperCase(), e]));

      for (const r of rows) {
        const parsed = cutStockItemInputSchema.safeParse({
          clientId,
          declareRef: r.declareRef,
          category: r.category,
          name: r.name,
          newOrUsed: r.newOrUsed,
          unit: r.unit,
          qty: r.qty,
          unitPrice: r.unitPrice,
          remarks: r.remarks,
          openingImportedQty: r.importedQty,
        });
        if (!parsed.success) {
          result.errors.push({
            row: r.sheetRow,
            message: `${r.declareRef || r.name}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
          });
          continue;
        }
        const v = parsed.data;
        const prev = byRef.get(v.declareRef);
        if (!prev) {
          result.created++;
          if (!opts.dryRun)
            await tx.insert(cutStockItems).values({
              ...v,
              masterListId: masterListId!,
              qty: v.qty!,
              lineNo: r.lineNo,
              openingImportedValue: r.importedValue.toFixed(2),
              openingImportedNw: String(r.importedNw),
            });
          continue;
        }
        const patch: Partial<typeof cutStockItems.$inferInsert> = {};
        if (prev.name !== v.name) patch.name = v.name;
        if (prev.unit !== v.unit) patch.unit = v.unit;
        if (Number(prev.qty) !== Number(v.qty)) patch.qty = v.qty!;
        if (Number(prev.unitPrice) !== Number(v.unitPrice)) patch.unitPrice = v.unitPrice;
        if (prev.category !== v.category) patch.category = v.category;
        if ((prev.remarks ?? null) !== v.remarks) patch.remarks = v.remarks;
        if ((prev.newOrUsed ?? null) !== v.newOrUsed) patch.newOrUsed = v.newOrUsed;
        if (opts.updateOpening && Number(prev.openingImportedQty) !== r.importedQty) {
          patch.openingImportedQty = String(r.importedQty);
          patch.openingImportedValue = r.importedValue.toFixed(2);
          patch.openingImportedNw = String(r.importedNw);
        }
        if (!Object.keys(patch).length) {
          result.unchanged++;
          continue;
        }
        result.updated++;
        if (!opts.dryRun)
          await tx.update(cutStockItems).set(patch).where(eq(cutStockItems.id, prev.id));
      }
      if (!opts.dryRun)
        await audit(
          tx,
          {
            action: 'IMPORT',
            entity: 'cut_stock_item',
            entityId: clientId,
            after: {
              masterListId,
              newList: opts.newList ?? null,
              created: result.created,
              updated: result.updated,
              errors: result.errors.length,
            },
          },
          req,
        );
    });
  } catch (err) {
    return uniqueItem(err);
  }
  return result;
}

/** Two rows of one list with the same item name or declare no. */
function uniqueItem(err: unknown): never {
  const cause =
    (err as { cause?: { code?: string; constraint?: string; detail?: string } }).cause ??
    (err as { code?: string; constraint?: string; detail?: string });
  if (cause?.code === '23505' && cause.constraint?.startsWith('cut_stock_items_list_')) {
    const value = /\)=\((.*)\)/
      .exec(cause.detail ?? '')?.[1]
      ?.split(', ')
      .slice(1)
      .join(', ');
    throw conflict(`${value ?? 'An item'} appears twice on this master list`);
  }
  throw err;
}

/* ------------------------------ CDC master lists ------------------------------ */

const LIST_SELECT = sql`
  SELECT m.id, m.client_id AS "clientId", m.cdc_no AS "cdcNo",
         to_char(m.issue_date, 'YYYY-MM-DD') AS "issueDate", to_char(m.expire_date, 'YYYY-MM-DD') AS "expireDate",
         m.remark,
         (SELECT count(*) FROM cut_stock_items i WHERE i.master_list_id = m.id AND i.deleted_at IS NULL)::int AS items,
         (SELECT count(*) FROM cargo_invoice_lines l JOIN cut_stock_items i ON i.id = l.cut_stock_item_id
           JOIN cargo_invoices ci ON ci.id = l.invoice_id JOIN shipments s ON s.id = ci.shipment_id AND s.deleted_at IS NULL
           WHERE i.master_list_id = m.id)::int AS "usedLines",
         (SELECT count(*) FROM shipments s WHERE s.cdc_master_list_id = m.id AND s.deleted_at IS NULL)::int AS shipments,
         m.id = cdc_current_list(m.client_id, current_date) AS current
  FROM cdc_master_lists m`;

/** A client's master lists, newest first. */
export async function listMasterLists(clientId: string): Promise<CdcMasterList[]> {
  return queryRows<CdcMasterList>(
    db,
    sql`${LIST_SELECT} WHERE m.client_id = ${clientId} AND m.deleted_at IS NULL
        ORDER BY m.issue_date DESC NULLS LAST, m.created_at DESC`,
  );
}

export async function getMasterList(id: string): Promise<CdcMasterList> {
  const [row] = await queryRows<CdcMasterList>(
    db,
    sql`${LIST_SELECT} WHERE m.id = ${id} AND m.deleted_at IS NULL`,
  );
  if (!row) throw notFound('CDC master list');
  return row;
}

/**
 * The list to work on: the one given (it must be the client's), else the client's current
 * list, made from the client's CDC no. and issue date when it has none and `create` is set.
 */
async function listOf(
  tx: Tx,
  clientId: string,
  id: string | null,
  create: boolean,
): Promise<string | null> {
  if (id) {
    const [l] = await tx
      .select({ id: cdcMasterLists.id })
      .from(cdcMasterLists)
      .where(
        and(
          eq(cdcMasterLists.id, id),
          eq(cdcMasterLists.clientId, clientId),
          isNull(cdcMasterLists.deletedAt),
        ),
      );
    if (!l) throw businessRule("The selected CDC master list is not one of this client's lists");
    return l.id;
  }
  const [r] = await queryRows<{ id: string | null }>(
    tx,
    sql`SELECT cdc_current_list(${clientId}, current_date) AS id`,
  );
  if (r?.id) return r.id;
  if (!create) return null;
  const [c] = await tx
    .select({ cdcNo: clients.cdcNo, issueDate: clients.cdcIssueDate })
    .from(clients)
    .where(eq(clients.id, clientId));
  const [l] = await tx
    .insert(cdcMasterLists)
    .values({ clientId, cdcNo: c?.cdcNo ?? null, issueDate: c?.issueDate ?? null })
    .returning({ id: cdcMasterLists.id });
  return l!.id;
}

async function assertCdcNoFree(
  tx: Tx,
  clientId: string,
  cdcNo: string | null | undefined,
  exceptId: string | null,
): Promise<void> {
  if (!cdcNo) return;
  const [dup] = await queryRows<{ id: string }>(
    tx,
    sql`SELECT id FROM cdc_master_lists WHERE client_id = ${clientId} AND deleted_at IS NULL
          AND upper(cdc_no) = upper(${cdcNo}) AND id IS DISTINCT FROM ${exceptId}::uuid`,
  );
  if (dup) throw conflict(`CDC no. ${cdcNo} is already on another master list of this client`);
}

async function insertMasterList(
  tx: Tx,
  input: CdcMasterListInput & { remark?: string | null },
  req: Request,
): Promise<string> {
  const [row] = await tx
    .insert(cdcMasterLists)
    .values({
      clientId: input.clientId,
      cdcNo: input.cdcNo ?? null,
      issueDate: input.issueDate ?? null,
      expireDate: input.expireDate ?? null,
      remark: input.remark ?? null,
      createdById: req.auth?.userId ?? null,
    })
    .returning();
  await audit(
    tx,
    { action: 'CREATE', entity: 'cdc_master_list', entityId: row!.id, after: row },
    req,
  );
  return row!.id;
}

export async function createMasterList(input: CdcMasterListInput, req: Request): Promise<string> {
  const [client] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, input.clientId), isNull(clients.deletedAt)));
  if (!client) throw businessRule('The selected client does not exist');
  return db.transaction(async (tx) => {
    await assertCdcNoFree(tx, input.clientId, input.cdcNo, null);
    return insertMasterList(tx, input, req);
  });
}

export async function updateMasterList(
  id: string,
  patch: z.output<typeof cdcMasterListUpdateSchema>,
  req: Request,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(cdcMasterLists)
      .where(and(eq(cdcMasterLists.id, id), isNull(cdcMasterLists.deletedAt)))
      .for('update');
    if (!before) throw notFound('CDC master list');
    const values = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    if ('issueDate' in values || 'expireDate' in values) {
      const i = 'issueDate' in values ? (values.issueDate as string | null) : before.issueDate;
      const e = 'expireDate' in values ? (values.expireDate as string | null) : before.expireDate;
      if (i && e && e < i) throw businessRule('The expire date cannot be before the issue date');
    }
    if ('cdcNo' in values)
      await assertCdcNoFree(tx, before.clientId, values.cdcNo as string | null, id);
    const [after] = await tx
      .update(cdcMasterLists)
      .set(values)
      .where(eq(cdcMasterLists.id, id))
      .returning();
    await audit(
      tx,
      { action: 'UPDATE', entity: 'cdc_master_list', entityId: id, before, after },
      req,
    );
  });
}

/**
 * Removes a list and its items. Refused once any import invoice item has cut stock from it;
 * shipments that were only set to cut from it go back to the client's current list.
 */
export async function deleteMasterList(id: string, req: Request): Promise<void> {
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(cdcMasterLists)
      .where(and(eq(cdcMasterLists.id, id), isNull(cdcMasterLists.deletedAt)))
      .for('update');
    if (!before) throw notFound('CDC master list');
    const [used] = await queryRows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM cargo_invoice_lines l JOIN cut_stock_items i ON i.id = l.cut_stock_item_id
          WHERE i.master_list_id = ${id}`,
    );
    if (used!.n)
      throw conflict(
        `Import invoices have cut stock from this list (${used!.n} item(s)), so it cannot be deleted`,
      );
    const now = new Date();
    await tx
      .update(cutStockItems)
      .set({ deletedAt: now })
      .where(and(eq(cutStockItems.masterListId, id), isNull(cutStockItems.deletedAt)));
    await tx.execute(
      sql`UPDATE shipments SET cdc_master_list_id = NULL WHERE cdc_master_list_id = ${id}`,
    );
    await tx.update(cdcMasterLists).set({ deletedAt: now }).where(eq(cdcMasterLists.id, id));
    await audit(tx, { action: 'DELETE', entity: 'cdc_master_list', entityId: id, before }, req);
  });
}

/** Master list workbook in the original layout, with live imported/balance figures. */
export async function exportMasterList(
  clientId: string,
  masterListId?: string,
): Promise<ExcelJS.Workbook> {
  const rows = await queryRows<CutStockRow>(
    db,
    sql`${rowSelect()} ${where({ clientId, masterListId })} ORDER BY ${DEFAULT_ORDER}`,
  );
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('CDC', { views: [{ state: 'frozen', ySplit: 2 }] });
  ws.mergeCells('I1:K1');
  ws.getCell('I1').value = 'IMPORTED';
  ws.getCell('I1').alignment = { horizontal: 'center' };
  const widths = [6, 42, 9, 7, 11, 12, 14, 12, 10, 12, 10, 11, 8, 10, 10];
  widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  const header = [
    'No',
    'Item',
    'New/ Used',
    'Unit',
    'Quantity',
    'Unit Price\nUSD',
    'Total Price\nUSD',
    'Remarks',
    "Q'TY",
    'PRICE',
    'N.W',
    'BALANCE',
    '<50%',
    'Condition',
    'Declare',
  ];
  let category: string | null = null;
  for (const r of rows) {
    if (r.category !== category) {
      category = r.category;
      const label = {
        MACHINERY_EQUIPMENT: 'I. MACHINERIES & EQUIPMENTS',
        RAW_MATERIAL: 'II. RAW MATERIAL',
        ACCESSORY: 'III. ACCESSORY',
      }[r.category];
      const h = ws.addRow([label, ...header.slice(1)]);
      h.font = { bold: true };
      h.alignment = { wrapText: true, vertical: 'middle' };
    }
    ws.addRow([
      r.lineNo,
      r.name,
      r.newOrUsed,
      r.unit,
      Number(r.qty),
      Number(r.unitPrice),
      Number(r.totalPrice),
      r.remarks,
      Number(r.importedQty),
      Number(r.importedValue),
      Number(r.importedNw),
      Number(r.balance),
      r.balancePct === null ? null : Number(r.balancePct),
      r.condition,
      r.declareRef,
    ]);
  }
  ws.getColumn(13).numFmt = '0%';
  [6, 7, 10].forEach((c) => (ws.getColumn(c).numFmt = '#,##0.00'));
  void CUT_STOCK_CATEGORY_LABEL;
  return wb;
}
