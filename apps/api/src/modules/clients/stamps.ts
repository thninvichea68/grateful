import { Router, type Request } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import multer from 'multer';
import { z } from 'zod';
import {
  STAMP_FILE_TYPES,
  STAMP_MAX_MB,
  clientStampMetaSchema,
  clientStampUpdateSchema,
  hasPermission,
  type ClientStampRow,
  type StampChoice,
} from '@gs/shared';
import { db, type Tx } from '../../db/client';
import { clientStamps, clients } from '../../db/schema';
import { requirePermission } from '../../middleware/auth';
import { parse } from '../../lib/validate';
import { audit } from '../../lib/audit';
import { badRequest, businessRule, forbidden, notFound } from '../../lib/errors';
import { isoTs, queryRows } from '../../lib/listing';
import { fileExists, putFile, readFile } from '../../lib/storage';
import { assertClientVisible, canAccessClient } from '../../lib/clientScope';
import { contentMatchesExtension } from '../documents/router';

/*
 * A client's stamps (Clients → a client → Stamps): PNG or JPG images, named, one of them the
 * default, printed on the documents the client signs (the VGM first).
 */

/** Width and height of a PNG or JPEG, read from its header; null when it can't be read. */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  if (
    buf.length > 24 &&
    buf.readUInt32BE(0) === 0x89504e47 &&
    buf.toString('latin1', 12, 16) === 'IHDR'
  )
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1]!;
      // Start-of-frame markers (baseline, progressive…), not DHT/JPG/DAC.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

const COLUMNS = sql`
  s.id, s.client_id AS "clientId", s.name, s.is_default AS "isDefault", s.mime_type AS "mimeType",
  s.size_bytes::int AS "sizeBytes", s.width_px AS "widthPx", s.height_px AS "heightPx",
  u.full_name AS "uploadedBy", ${isoTs('s.created_at')} AS "createdAt"`;

/** The client's live stamps, the default first, then by name. */
export const listStamps = (clientId: string) =>
  queryRows<ClientStampRow>(
    db,
    sql`SELECT ${COLUMNS} FROM client_stamps s LEFT JOIN users u ON u.id = s.uploaded_by_id
        WHERE s.client_id = ${clientId} AND s.deleted_at IS NULL
        ORDER BY s.is_default DESC, lower(s.name), s.created_at`,
  );

export async function stampChoices(clientId: string): Promise<StampChoice[]> {
  return (await listStamps(clientId)).map(({ id, name, isDefault, widthPx, heightPx }) => ({
    id,
    name,
    isDefault,
    widthPx,
    heightPx,
  }));
}

async function liveStamp(stampId: string) {
  const [s] = await db
    .select()
    .from(clientStamps)
    .where(and(eq(clientStamps.id, stampId), isNull(clientStamps.deletedAt)));
  if (!s) throw notFound('Stamp');
  return s;
}

/** A stamp's image, for a document; null when the stamp or its file is gone. */
export async function stampImage(
  stampId: string,
): Promise<{ buffer: Buffer; extension: 'png' | 'jpeg'; width: number; height: number } | null> {
  const [s] = await db
    .select()
    .from(clientStamps)
    .where(and(eq(clientStamps.id, stampId), isNull(clientStamps.deletedAt)));
  if (!s || !(await fileExists(s.storageKey))) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of readFile(s.storageKey)) chunks.push(chunk as Buffer);
  return {
    buffer: Buffer.concat(chunks),
    extension: s.mimeType === 'image/png' ? 'png' : 'jpeg',
    width: s.widthPx,
    height: s.heightPx,
  };
}

/** One of this client's stamps' image, for its documents; another client's stamp is refused. */
export async function clientStampImage(stampId: string, clientId: string) {
  const [s] = await db
    .select({ clientId: clientStamps.clientId })
    .from(clientStamps)
    .where(and(eq(clientStamps.id, stampId), isNull(clientStamps.deletedAt)));
  if (!s || s.clientId !== clientId) throw businessRule("Choose one of the client's stamps");
  return stampImage(stampId);
}

/** Clears the client's other default, so the given one can become it. */
async function clearDefault(tx: Tx, clientId: string) {
  await tx
    .update(clientStamps)
    .set({ isDefault: false })
    .where(
      and(
        eq(clientStamps.clientId, clientId),
        eq(clientStamps.isDefault, true),
        isNull(clientStamps.deletedAt),
      ),
    );
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: STAMP_MAX_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) =>
    STAMP_FILE_TYPES.test(file.originalname)
      ? cb(null, true)
      : cb(badRequest('A stamp is a PNG or JPG image')),
}).single('file');

const idParam = z.object({ id: z.string().uuid('Invalid client id') });
const stampParam = z.object({ stampId: z.string().uuid('Invalid stamp id') });

export const stampsRouter = Router();

stampsRouter.get('/:id/stamps', requirePermission('clients:read'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  assertClientVisible(req, id, 'Client', 'clients');
  res.json(await listStamps(id));
});

/** multipart/form-data: file (PNG/JPG), name, isDefault. The client's first stamp is its default. */
stampsRouter.post('/:id/stamps', requirePermission('clients:write'), upload, async (req, res) => {
  const { id } = parse(idParam, req.params);
  assertClientVisible(req, id, 'Client', 'clients');
  const file = req.file;
  if (!file) throw badRequest('Attach the image in a form field named "file"');
  if (!contentMatchesExtension(file.originalname, file.buffer))
    throw badRequest(
      `The file's content doesn't match its .${file.originalname.split('.').pop()} extension`,
    );
  const size = imageSize(file.buffer);
  if (!size || !size.width || !size.height) throw badRequest('Could not read the image');
  const meta = parse(clientStampMetaSchema, req.body);
  const [client] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, id), isNull(clients.deletedAt)));
  if (!client) throw notFound('Client');
  const stored = await putFile(file.buffer, file.originalname);
  await db.transaction(async (tx) => {
    const [{ n } = { n: 0 }] = await queryRows<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM client_stamps WHERE client_id = ${id} AND deleted_at IS NULL`,
    );
    const isDefault = meta.isDefault || n === 0;
    if (isDefault) await clearDefault(tx, id);
    const [row] = await tx
      .insert(clientStamps)
      .values({
        clientId: id,
        name: meta.name,
        isDefault,
        originalName: file.originalname.slice(0, 200),
        mimeType: /\.png$/i.test(file.originalname) ? 'image/png' : 'image/jpeg',
        sizeBytes: file.size,
        widthPx: size.width,
        heightPx: size.height,
        storageKey: stored.key,
        sha256: stored.sha256,
        uploadedById: req.auth!.userId,
      })
      .returning();
    await audit(
      tx,
      { action: 'CREATE', entity: 'client_stamp', entityId: row!.id, after: row },
      req,
    );
  });
  res.status(201).json(await listStamps(id));
});

/** Rename, or make it the default (false clears it). */
stampsRouter.patch('/stamps/:stampId', requirePermission('clients:write'), async (req, res) => {
  const { stampId } = parse(stampParam, req.params);
  const body = parse(clientStampUpdateSchema, req.body);
  const before = await liveStamp(stampId);
  assertClientVisible(req, before.clientId, 'Stamp', 'clients');
  await db.transaction(async (tx) => {
    if (body.isDefault) await clearDefault(tx, before.clientId);
    await tx.update(clientStamps).set(body).where(eq(clientStamps.id, stampId));
    await audit(
      tx,
      { action: 'UPDATE', entity: 'client_stamp', entityId: stampId, before, after: body },
      req,
    );
  });
  res.json(await listStamps(before.clientId));
});

/** Kept on record (a document already printed with it stays explainable); no longer offered. */
stampsRouter.delete('/stamps/:stampId', requirePermission('clients:write'), async (req, res) => {
  const { stampId } = parse(stampParam, req.params);
  const before = await liveStamp(stampId);
  assertClientVisible(req, before.clientId, 'Stamp', 'clients');
  await db.transaction(async (tx) => {
    await tx
      .update(clientStamps)
      .set({ deletedAt: new Date(), isDefault: false })
      .where(eq(clientStamps.id, stampId));
    await audit(tx, { action: 'DELETE', entity: 'client_stamp', entityId: stampId, before }, req);
  });
  res.json(await listStamps(before.clientId));
});

/**
 * The image, shown inline. Open to whoever can see the client on the Clients page, or its
 * shipments (the VGM prints it): the customs broker has shipments but not clients.
 */
function assertCanSeeStamp(req: Request, clientId: string) {
  const perms = req.auth?.permissions ?? [];
  const viaClients =
    hasPermission(perms, 'clients:read') && canAccessClient(req, clientId, 'clients');
  const viaShipments =
    hasPermission(perms, 'shipments:read') && canAccessClient(req, clientId, 'shipments');
  if (viaClients || viaShipments) return;
  if (!hasPermission(perms, 'clients:read') && !hasPermission(perms, 'shipments:read'))
    throw forbidden('Missing permission: clients:read');
  throw notFound('Stamp');
}

stampsRouter.get('/stamps/:stampId/image', async (req, res) => {
  const { stampId } = parse(stampParam, req.params);
  const s = await liveStamp(stampId);
  assertCanSeeStamp(req, s.clientId);
  if (!(await fileExists(s.storageKey))) throw notFound('Stamp image');
  res.setHeader('Content-Type', s.mimeType);
  res.setHeader('Content-Length', String(s.sizeBytes));
  res.setHeader(
    'Content-Disposition',
    `inline; filename*=UTF-8''${encodeURIComponent(s.originalName)}`,
  );
  res.setHeader('Cache-Control', 'private, no-store');
  readFile(s.storageKey)
    .on('error', () => res.destroy())
    .pipe(res);
});
