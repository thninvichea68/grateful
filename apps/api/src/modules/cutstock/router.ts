import { Router } from 'express';
import { z } from 'zod';
import {
  boolParam,
  cdcMasterListInputSchema,
  cdcMasterListUpdateSchema,
  cutStockItemInputSchema,
  cutStockItemUpdateSchema,
  cutStockListQuerySchema,
} from '@gs/shared';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { parse } from '../../lib/validate';
import { forbidden } from '../../lib/errors';
import { attachmentName, excelUpload, requireFile } from '../../lib/http';
import { db } from '../../db/client';
import { clients } from '../../db/schema';
import { eq } from 'drizzle-orm';
import * as svc from './service';
import { assertClientAllowed, assertClientVisible } from '../../lib/clientScope';

const idParam = z.object({ id: z.string().uuid('Invalid item id') });
const clientQuery = z.object({ clientId: z.string().uuid('Choose a client') });
export const cutStockRouter = Router();
cutStockRouter.use(requireAuth);

cutStockRouter.get('/', requirePermission('cutstock:read'), async (req, res) => {
  const q = parse(cutStockListQuerySchema, req.query);
  assertClientVisible(req, q.clientId, 'Client', 'cutstock');
  res.json(await svc.listCutStock(q));
});

// A column's values for its header filter, under the list's other filters.
cutStockRouter.get('/values', requirePermission('cutstock:read'), async (req, res) => {
  const {
    column,
    page: _p,
    pageSize: _s,
    sort: _o,
    ...q
  } = parse(cutStockListQuerySchema.extend({ column: z.string().max(40) }), req.query);
  assertClientVisible(req, q.clientId, 'Client', 'cutstock');
  res.json(await svc.listCutStockColumnValues(column, q));
});

/** Item picker for CDC lines (any role that can edit shipments). */
cutStockRouter.get('/options', requirePermission('shipments:read'), async (req, res) => {
  const { clientId, q, masterListId } = parse(
    clientQuery.extend({
      q: z.string().trim().max(80).optional(),
      masterListId: z.string().uuid().optional(),
    }),
    req.query,
  );
  assertClientVisible(req, clientId, 'Client', 'cutstock');
  res.json(await svc.cutStockOptions(clientId, q, masterListId));
});

/* A client's CDC master lists (old licence, renewal…) with CDC no., issue and expire date. */
const listParam = z.object({ listId: z.string().uuid('Invalid master list id') });

cutStockRouter.get('/lists', requirePermission('cutstock:read'), async (req, res) => {
  const { clientId } = parse(clientQuery, req.query);
  assertClientVisible(req, clientId, 'Client', 'cutstock');
  res.json(await svc.listMasterLists(clientId));
});

cutStockRouter.post('/lists', requirePermission('cutstock:write'), async (req, res) => {
  const input = parse(cdcMasterListInputSchema, req.body);
  assertClientAllowed(req, input.clientId, 'cutstock');
  res.status(201).json(await svc.getMasterList(await svc.createMasterList(input, req)));
});

cutStockRouter.patch('/lists/:listId', requirePermission('cutstock:write'), async (req, res) => {
  const { listId } = parse(listParam, req.params);
  assertClientAllowed(req, (await svc.getMasterList(listId)).clientId, 'cutstock');
  await svc.updateMasterList(listId, parse(cdcMasterListUpdateSchema, req.body), req);
  res.json(await svc.getMasterList(listId));
});

cutStockRouter.delete('/lists/:listId', requirePermission('cutstock:write'), async (req, res) => {
  const { listId } = parse(listParam, req.params);
  assertClientAllowed(req, (await svc.getMasterList(listId)).clientId, 'cutstock');
  await svc.deleteMasterList(listId, req);
  res.status(204).end();
});

cutStockRouter.get('/export.xlsx', requirePermission('cutstock:read'), async (req, res) => {
  const { clientId, masterListId } = parse(
    clientQuery.extend({ masterListId: z.string().uuid().optional() }),
    req.query,
  );
  assertClientVisible(req, clientId, 'Client', 'cutstock');
  const [c] = await db.select({ code: clients.code }).from(clients).where(eq(clients.id, clientId));
  const wb = await svc.exportMasterList(clientId, masterListId);
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader(
    'Content-Disposition',
    attachmentName(
      `${c?.code ?? 'client'}-cdc-master-list-${new Date().toISOString().slice(0, 10)}.xlsx`,
    ),
  );
  await wb.xlsx.write(res);
  res.end();
});

cutStockRouter.post(
  '/import',
  requirePermission('cutstock:write'),
  excelUpload,
  async (req, res) => {
    const q = parse(
      clientQuery.extend({
        dryRun: boolParam,
        updateOpening: boolParam,
        /** Into this existing list (else the client's current one)… */
        masterListId: z.string().uuid().optional(),
        /** …or, with asNew, into a new list with these details. */
        asNew: boolParam,
        cdcNo: z.string().trim().max(60).optional(),
        issueDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        expireDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        remark: z.string().trim().max(300).optional(),
      }),
      req.query,
    );
    assertClientAllowed(req, q.clientId, 'cutstock');
    const newList = q.asNew
      ? parse(cdcMasterListInputSchema, {
          clientId: q.clientId,
          cdcNo: q.cdcNo,
          issueDate: q.issueDate,
          expireDate: q.expireDate,
          remark: q.remark,
        })
      : undefined;
    const file = requireFile(req.file);
    res.json(
      await svc.importMasterList(
        q.clientId,
        file.buffer,
        {
          dryRun: q.dryRun ?? true,
          updateOpening: q.updateOpening ?? false,
          masterListId: q.asNew ? undefined : q.masterListId,
          newList: newList && {
            cdcNo: newList.cdcNo ?? null,
            issueDate: newList.issueDate ?? null,
            expireDate: newList.expireDate ?? null,
            remark: newList.remark ?? null,
          },
        },
        req,
      ),
    );
  },
);

cutStockRouter.get('/:id', requirePermission('cutstock:read'), async (req, res) => {
  const item = await svc.getCutStockItem(parse(idParam, req.params).id);
  assertClientVisible(req, item.clientId, 'Item', 'cutstock');
  res.json(item);
});

cutStockRouter.post('/', requirePermission('cutstock:write'), async (req, res) => {
  // New master-list items are added by the IT administrator only; the rest import or edit.
  if (req.auth!.role !== 'ADMIN') throw forbidden('Only an administrator can add items');
  const input = parse(cutStockItemInputSchema, req.body);
  assertClientAllowed(req, input.clientId, 'cutstock');
  const id = await svc.createCutStockItem(input, req);
  res.status(201).json(await svc.getCutStockItem(id));
});

cutStockRouter.patch('/:id', requirePermission('cutstock:write'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  assertClientVisible(req, (await svc.getCutStockItem(id)).clientId, 'Item', 'cutstock');
  await svc.updateCutStockItem(id, parse(cutStockItemUpdateSchema, req.body), req);
  res.json(await svc.getCutStockItem(id));
});

cutStockRouter.delete('/:id', requirePermission('cutstock:write'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  assertClientVisible(req, (await svc.getCutStockItem(id)).clientId, 'Item', 'cutstock');
  await svc.deleteCutStockItem(id, req);
  res.status(204).end();
});
