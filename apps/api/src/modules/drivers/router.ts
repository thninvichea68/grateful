import { Router } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import multer from 'multer';
import {
  driverFileMetaSchema,
  driverInputSchema,
  driverListQuerySchema,
  driverUpdateSchema,
  type DriverFileRow,
  type DriverRow,
} from '@gs/shared';
import { db } from '../../db/client';
import { driverFiles, drivers } from '../../db/schema';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { parse } from '../../lib/validate';
import { audit } from '../../lib/audit';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { fileExists, putFile, readFile } from '../../lib/storage';
import { contentMatchesExtension } from '../documents/router';
import {
  isoTs,
  likePattern,
  orderBy,
  paginate,
  queryRows,
  toPaginated,
  whereAll,
} from '../../lib/listing';

/** The customs broker's drivers: Driver Management. */
export const driversRouter = Router();
driversRouter.use(requireAuth);

const idParam = z.object({ id: z.string().uuid() });

const COLUMNS = sql`
  d.id, d.name, d.phone, d.phone2, d.plate_no AS "plateNo", d.truck_type AS "truckType",
  d.id_card_no AS "idCardNo", d.licence_no AS "licenceNo", d.note, d.is_active AS "isActive",
  ${isoTs('d.updated_at')} AS "updatedAt",
  (SELECT count(*) FROM driver_files f WHERE f.driver_id = d.id AND f.deleted_at IS NULL)::int AS "fileCount",
  (SELECT to_char(min(f.expires_on), 'YYYY-MM-DD') FROM driver_files f
    WHERE f.driver_id = d.id AND f.deleted_at IS NULL AND f.expires_on IS NOT NULL) AS "nextExpiry"`;

const SORT = {
  name: sql`lower(d.name)`,
  phone: sql`d.phone`,
  plateNo: sql`d.plate_no`,
  truckType: sql`d.truck_type`,
  updatedAt: sql`d.updated_at`,
};

/** Digits only, so "012 345 678" and "012-345-678" are the same phone. */
const digits = (v: string) => v.replace(/[^0-9]/g, '');

/** One phone number per driver: a second driver with it is most likely the same person. */
async function assertPhoneFree(phone: string, exceptId?: string) {
  const [dup] = await queryRows<{ name: string }>(
    db,
    sql`SELECT name FROM drivers
        WHERE deleted_at IS NULL AND regexp_replace(phone, '[^0-9]', '', 'g') = ${digits(phone)}
          ${exceptId ? sql`AND id <> ${exceptId}` : sql``}
        LIMIT 1`,
  );
  if (dup) throw conflict(`This phone number is already saved for ${dup.name}.`);
}

driversRouter.get('/', requirePermission('drivers:read'), async (req, res) => {
  const q = parse(driverListQuerySchema, req.query);
  const c = [sql`d.deleted_at IS NULL`];
  if (q.active !== undefined) c.push(sql`d.is_active = ${q.active}`);
  if (q.q) {
    const like = likePattern(q.q);
    const num = digits(q.q);
    c.push(
      sql`(d.name ILIKE ${like} OR d.plate_no ILIKE ${like} OR d.phone ILIKE ${like} OR d.phone2 ILIKE ${like}
           ${num ? sql`OR regexp_replace(d.phone, '[^0-9]', '', 'g') LIKE ${`%${num}%`}` : sql``})`,
    );
  }
  const rows = await queryRows<DriverRow & { total_count: string }>(
    db,
    sql`
    SELECT ${COLUMNS}, count(*) OVER () AS total_count FROM drivers d ${whereAll(c)}
    ${orderBy(q.sort, SORT, sql`d.is_active DESC, lower(d.name)`)}
    ${paginate(q.page, q.pageSize)}`,
  );
  res.json(toPaginated(rows, q.page, q.pageSize));
});

async function getOne(id: string): Promise<DriverRow> {
  const [row] = await queryRows<DriverRow>(
    db,
    sql`SELECT ${COLUMNS} FROM drivers d WHERE d.id = ${id} AND d.deleted_at IS NULL`,
  );
  if (!row) throw notFound('Driver');
  return row;
}

driversRouter.get('/:id', requirePermission('drivers:read'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  res.json(await getOne(id));
});

driversRouter.post('/', requirePermission('drivers:write'), async (req, res) => {
  const v = parse(driverInputSchema, req.body);
  await assertPhoneFree(v.phone);
  const id = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(drivers)
      .values({ ...v, createdById: req.auth!.userId })
      .returning();
    await audit(tx, { action: 'CREATE', entity: 'driver', entityId: row!.id, after: row }, req);
    return row!.id;
  });
  res.status(201).json(await getOne(id));
});

driversRouter.patch('/:id', requirePermission('drivers:write'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const v = parse(driverUpdateSchema, req.body);
  if (v.phone) await assertPhoneFree(v.phone, id);
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(drivers)
      .where(and(eq(drivers.id, id), isNull(drivers.deletedAt)))
      .for('update');
    if (!before) throw notFound('Driver');
    const patch = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
    const [after] = await tx.update(drivers).set(patch).where(eq(drivers.id, id)).returning();
    await audit(tx, { action: 'UPDATE', entity: 'driver', entityId: id, before, after }, req);
  });
  res.json(await getOne(id));
});

driversRouter.delete('/:id', requirePermission('drivers:write'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const [row] = await db
    .update(drivers)
    .set({ deletedAt: new Date() })
    .where(and(eq(drivers.id, id), isNull(drivers.deletedAt)))
    .returning();
  if (!row) throw notFound('Driver');
  await audit(db, { action: 'DELETE', entity: 'driver', entityId: id, before: row }, req);
  res.status(204).end();
});

/* ------------------------------ Files ------------------------------ */

const FILE_TYPES = /\.(pdf|png|jpe?g|webp)$/i;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const fileUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: 1 },
  fileFilter: (_req, file, cb) =>
    FILE_TYPES.test(file.originalname)
      ? cb(null, true)
      : cb(badRequest('Driver files: PDF or images (PNG, JPG, WEBP)')),
}).single('file');

const fileParam = z.object({ fileId: z.string().uuid() });
const FILE_COLUMNS = sql`
  f.id, f.driver_id AS "driverId", f.kind, f.title, f.original_name AS "originalName",
  f.mime_type AS "mimeType", f.size_bytes::int AS "sizeBytes",
  to_char(f.expires_on, 'YYYY-MM-DD') AS "expiresOn", u.full_name AS "uploadedBy",
  ${isoTs('f.created_at')} AS "createdAt"`;

const driverFilesOf = (driverId: string) =>
  queryRows<DriverFileRow>(
    db,
    sql`SELECT ${FILE_COLUMNS} FROM driver_files f LEFT JOIN users u ON u.id = f.uploaded_by_id
        WHERE f.driver_id = ${driverId} AND f.deleted_at IS NULL
        ORDER BY f.created_at DESC`,
  );

driversRouter.get('/:id/files', requirePermission('drivers:read'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  await getOne(id);
  res.json(await driverFilesOf(id));
});

/** multipart/form-data: file + kind, title, expiresOn. */
driversRouter.post(
  '/:id/files',
  requirePermission('drivers:write'),
  fileUpload,
  async (req, res) => {
    const { id } = parse(idParam, req.params);
    await getOne(id);
    if (!req.file) throw badRequest('Attach the file in a form field named "file"');
    if (!contentMatchesExtension(req.file.originalname, req.file.buffer))
      throw badRequest(
        `The file's content doesn't match its .${req.file.originalname.split('.').pop()} extension`,
      );
    const meta = parse(driverFileMetaSchema, req.body);
    const stored = await putFile(req.file.buffer, req.file.originalname);
    await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(driverFiles)
        .values({
          driverId: id,
          ...meta,
          originalName: req.file!.originalname.slice(0, 200),
          mimeType: req.file!.mimetype || 'application/octet-stream',
          sizeBytes: req.file!.size,
          storageKey: stored.key,
          sha256: stored.sha256,
          uploadedById: req.auth!.userId,
        })
        .returning();
      await audit(
        tx,
        { action: 'CREATE', entity: 'driver_file', entityId: row!.id, after: row },
        req,
      );
    });
    res.status(201).json(await driverFilesOf(id));
  },
);

async function liveFile(fileId: string) {
  const [f] = await db
    .select()
    .from(driverFiles)
    .where(and(eq(driverFiles.id, fileId), isNull(driverFiles.deletedAt)));
  if (!f) throw notFound('File');
  return f;
}

/** ?inline=1 opens a PDF or image in the browser; otherwise it downloads. */
driversRouter.get(
  '/files/:fileId/download',
  requirePermission('drivers:read'),
  async (req, res) => {
    const { fileId } = parse(fileParam, req.params);
    const f = await liveFile(fileId);
    if (!(await fileExists(f.storageKey))) throw notFound('File');
    const inline =
      req.query.inline === '1' && /^(application\/pdf|image\/(png|jpeg|webp))$/.test(f.mimeType);
    res.setHeader('Content-Type', inline ? f.mimeType : 'application/octet-stream');
    res.setHeader('Content-Length', String(f.sizeBytes));
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.originalName)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    readFile(f.storageKey)
      .on('error', () => res.destroy())
      .pipe(res);
  },
);

driversRouter.delete('/files/:fileId', requirePermission('drivers:write'), async (req, res) => {
  const { fileId } = parse(fileParam, req.params);
  const f = await liveFile(fileId);
  await db.transaction(async (tx) => {
    await tx.update(driverFiles).set({ deletedAt: new Date() }).where(eq(driverFiles.id, fileId));
    await audit(tx, { action: 'DELETE', entity: 'driver_file', entityId: fileId, before: f }, req);
  });
  res.json(await driverFilesOf(f.driverId));
});
