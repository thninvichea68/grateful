import { Router, type Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  deliveryAssignQuerySchema,
  deliveryBoardQuerySchema,
  deliveryInputSchema,
  deliveryListQuerySchema,
  type DeliveriesResponse,
  type DeliveryAssignRow,
  type DeliveryBoardRow,
  type DeliveryRow,
  type ShipmentStatus,
} from '@gs/shared';
import { db, type Tx } from '../../db/client';
import { deliveries } from '../../db/schema';
import { shipmentStatusSql } from '../../db/shipmentStatus';
import { env } from '../../config/env';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { parse } from '../../lib/validate';
import { audit } from '../../lib/audit';
import { badRequest, businessRule, conflict, notFound } from '../../lib/errors';
import { isoTs, likePattern, paginate, queryRows, toPaginated, whereAll } from '../../lib/listing';
import {
  assertClientAllowed,
  assertClientVisible,
  clientCondition,
  scopeClients,
} from '../../lib/clientScope';
import { shipmentClientId } from '../shipments/service';

/** Delivery trips on a shipment: which driver takes which container, and how far it got. */
export const deliveriesRouter = Router();
deliveriesRouter.use(requireAuth);

const idParam = z.object({ id: z.string().uuid() });
type Parsed = z.output<typeof deliveryInputSchema>;

/** "2026-12-10T14:30" (no zone) is Phnom Penh local time; an ISO instant is kept as is. */
function toInstant(v: string | null, field: string): Date | null {
  if (!v) return null;
  const withZone = /[zZ]|[+-]\d{2}:?\d{2}$/.test(v) ? v : `${v}+07:00`;
  const d = new Date(withZone);
  if (Number.isNaN(d.getTime())) throw badRequest(`${field} is not a valid date and time`);
  return d;
}

const COLUMNS = sql`
  d.id, d.shipment_id AS "shipmentId", d.container_no AS "containerNo", d.factory_truck AS "factoryTruck",
  d.driver_id AS "driverId", d.driver_name AS "driverName", d.driver_phone AS "driverPhone",
  d.plate_no AS "plateNo", d.from_place AS "fromPlace", d.to_place AS "toPlace",
  ${isoTs('d.pickup_at')} AS "pickupAt", ${isoTs('d.delivered_at')} AS "deliveredAt",
  d.status, d.charge::text AS charge, d.note, ${isoTs('d.updated_at')} AS "updatedAt"`;

/** The shipment's trips (in its container order, then loose trips) and its Arrive FTY. */
async function shipmentDeliveries(shipmentId: string): Promise<DeliveriesResponse> {
  const rows = await queryRows<DeliveryRow>(
    db,
    sql`SELECT ${COLUMNS} FROM deliveries d
        LEFT JOIN containers c ON c.shipment_id = d.shipment_id AND c.container_no = d.container_no
        WHERE d.shipment_id = ${shipmentId}
        ORDER BY c.sort_order NULLS LAST, d.container_no NULLS LAST, d.created_at`,
  );
  const [s] = await queryRows<{ arriveFty: string | null; status: ShipmentStatus }>(
    db,
    sql`SELECT to_char(arrive_fty, 'YYYY-MM-DD') AS "arriveFty", status FROM shipments WHERE id = ${shipmentId}`,
  );
  return { deliveries: rows, arriveFty: s?.arriveFty ?? null, shipmentStatus: s!.status };
}

/**
 * The broker's delivery board, across shipments: trips still open (assigned or picked up),
 * those picked up or delivered today (Phnom Penh), or every trip. Open ones nearest first.
 */
deliveriesRouter.get('/board', requirePermission('drivers:read'), async (req, res) => {
  const q = parse(deliveryBoardQuerySchema, req.query);
  const today = sql`(now() AT TIME ZONE ${env.BUSINESS_TIMEZONE})::date`;
  const local = (col: string) => sql`(${sql.raw(col)} AT TIME ZONE ${env.BUSINESS_TIMEZONE})::date`;
  const c = [sql`s.deleted_at IS NULL`];
  if (q.view === 'open') c.push(sql`d.status IN ('ASSIGNED', 'PICKED_UP')`);
  if (q.view === 'today')
    c.push(sql`(${local('d.pickup_at')} = ${today} OR ${local('d.delivered_at')} = ${today})`);
  const scoped = clientCondition(sql`s.client_id`, scopeClients(req, null, 'shipments'));
  if (scoped) c.push(scoped);
  if (q.q) {
    const like = likePattern(q.q);
    c.push(sql`(s.reference ILIKE ${like} OR d.container_no ILIKE ${like} OR d.driver_name ILIKE ${like}
      OR d.plate_no ILIKE ${like} OR cl.code ILIKE ${like}
      OR EXISTS (SELECT 1 FROM cargo_invoices i WHERE i.shipment_id = s.id AND i.invoice_no ILIKE ${like}))`);
  }
  const rows = await queryRows<DeliveryBoardRow & { total_count: string }>(
    db,
    sql`
    SELECT ${COLUMNS}, s.reference AS "shipmentReference", cl.code AS "clientCode", s.direction,
           coalesce((SELECT array_agg(invoice_no ORDER BY sort_order) FROM cargo_invoices WHERE shipment_id = s.id), '{}') AS "invoiceNos",
           count(*) OVER () AS total_count
    FROM deliveries d JOIN shipments s ON s.id = d.shipment_id JOIN clients cl ON cl.id = s.client_id
    ${whereAll(c)}
    ORDER BY CASE d.status WHEN 'PICKED_UP' THEN 0 WHEN 'ASSIGNED' THEN 1 WHEN 'DELIVERED' THEN 2 ELSE 3 END,
             coalesce(d.delivered_at, d.pickup_at, d.created_at) DESC, s.reference, d.container_no
    ${paginate(q.page, q.pageSize)}`,
  );
  res.json(toPaginated(rows, q.page, q.pageSize));
});

/**
 * Drivers → Assign: shipments to put drivers on, imports and exports together, so the broker
 * assigns without opening each shipment. Waiting = a container (or a shipment without
 * containers) has no live trip, and the cargo hasn't arrived yet (an import without Arrive FTY,
 * an export without ATD), LCL left out. Show All = every shipment not Completed, CY, LCL and AIR. Newest plan date first.
 */
deliveriesRouter.get('/assign', requirePermission('drivers:read'), async (req, res) => {
  const q = parse(deliveryAssignQuerySchema, req.query);
  const c = [sql`s.deleted_at IS NULL`, sql`s.status <> 'COMPLETED'`];
  if (q.direction) c.push(sql`s.direction = ${q.direction}`);
  if (q.view === 'waiting')
    c.push(
      // LCL cargo rarely needs one of our trucks: only Show All lists it.
      sql`s.load_type <> 'LCL'`,
      sql`(CASE WHEN s.direction = 'IMPORT' THEN s.arrive_fty IS NULL ELSE s.atd IS NULL END)`,
      sql`(EXISTS (SELECT 1 FROM containers k WHERE k.shipment_id = s.id AND NOT EXISTS (
              SELECT 1 FROM deliveries t WHERE t.shipment_id = s.id AND t.container_no = k.container_no
                 AND t.status <> 'CANCELLED'))
           OR (NOT EXISTS (SELECT 1 FROM containers k WHERE k.shipment_id = s.id)
               AND NOT EXISTS (SELECT 1 FROM deliveries t WHERE t.shipment_id = s.id AND t.status <> 'CANCELLED')))`,
    );
  const scoped = clientCondition(sql`s.client_id`, scopeClients(req, null, 'shipments'));
  if (scoped) c.push(scoped);
  if (q.q) {
    const like = likePattern(q.q);
    c.push(sql`(s.reference ILIKE ${like} OR cl.code ILIKE ${like} OR cl.name ILIKE ${like}
      OR s.hbl_no ILIKE ${like} OR s.so_no ILIKE ${like}
      OR EXISTS (SELECT 1 FROM containers k WHERE k.shipment_id = s.id AND k.container_no ILIKE ${like})
      OR EXISTS (SELECT 1 FROM cargo_invoices i WHERE i.shipment_id = s.id AND i.invoice_no ILIKE ${like}))`);
  }
  const planDate = sql`CASE WHEN s.direction = 'EXPORT' THEN s.etd ELSE s.eta END`;
  const rows = await queryRows<DeliveryAssignRow & { total_count: string }>(
    db,
    sql`
    SELECT s.id AS "shipmentId", s.reference, s.direction, cl.code AS "clientCode",
           coalesce((SELECT array_agg(invoice_no ORDER BY sort_order) FROM cargo_invoices WHERE shipment_id = s.id), '{}') AS "invoiceNos",
           to_char(${planDate}, 'YYYY-MM-DD') AS "planDate",
           coalesce(p.short_name, p.name) AS "portName",
           s.hbl_no AS "hblNo", s.so_no AS "soNo",
           s.transport_mode AS "transportMode", s.load_type AS "loadType",
           coalesce((SELECT json_agg(json_build_object('containerNo', k.container_no, 'size', k.size)
                       ORDER BY k.sort_order, k.container_no)
                     FROM containers k WHERE k.shipment_id = s.id), '[]') AS containers,
           coalesce((SELECT json_agg(x ORDER BY x."containerNo" NULLS LAST) FROM (
             SELECT ${COLUMNS} FROM deliveries d WHERE d.shipment_id = s.id AND d.status <> 'CANCELLED') x), '[]') AS trips,
           CASE WHEN s.direction = 'IMPORT' THEN coalesce(p.name, '') ELSE cl.name END AS "routeFrom",
           CASE WHEN s.direction = 'IMPORT' THEN coalesce(cn.name, cl.name) ELSE coalesce(s.etd_port, p.name, '') END AS "routeTo",
           count(*) OVER () AS total_count
    FROM shipments s JOIN clients cl ON cl.id = s.client_id
    LEFT JOIN ports p ON p.id = s.clearance_port_id
    LEFT JOIN consignees cn ON cn.id = s.consignee_id
    ${whereAll(c)}
    ORDER BY ${planDate} DESC NULLS LAST, s.reference DESC
    ${paginate(q.page, q.pageSize)}`,
  );
  res.json(toPaginated(rows, q.page, q.pageSize));
});

deliveriesRouter.get('/', requirePermission('drivers:read'), async (req, res) => {
  const { shipmentId } = parse(deliveryListQuerySchema, req.query);
  assertClientVisible(req, await shipmentClientId(shipmentId), 'Shipment', 'shipments');
  res.json(await shipmentDeliveries(shipmentId));
});

/**
 * The trip as it is stored: the container's spelling from the shipment, the driver's details
 * where left empty, and the status and times kept consistent.
 */
async function prepare(tx: Tx, v: Parsed, exceptId?: string) {
  const [ship] = await queryRows<{ id: string }>(
    tx,
    sql`SELECT id FROM shipments WHERE id = ${v.shipmentId} AND deleted_at IS NULL FOR UPDATE`,
  );
  if (!ship) throw notFound('Shipment');

  let containerNo: string | null = null;
  if (v.containerNo) {
    const [c] = await queryRows<{ no: string }>(
      tx,
      sql`SELECT container_no AS no FROM containers
          WHERE shipment_id = ${v.shipmentId} AND upper(container_no) = upper(${v.containerNo})`,
    );
    if (!c) throw businessRule(`Container ${v.containerNo} is not on this shipment`);
    containerNo = c.no;
  }

  let { driverName, driverPhone, plateNo } = v;
  let driverId: string | null = null;
  if (!v.factoryTruck) {
    const [d] = await queryRows<{
      id: string;
      name: string;
      phone: string;
      plateNo: string;
      isActive: boolean;
    }>(
      tx,
      sql`SELECT id, name, phone, plate_no AS "plateNo", is_active AS "isActive"
          FROM drivers WHERE id = ${v.driverId} AND deleted_at IS NULL`,
    );
    if (!d) throw businessRule('That driver no longer exists. Pick another one.');
    // An inactive driver can stay on a trip already theirs, but not be given a new one.
    if (!d.isActive) {
      const [kept] = await queryRows<{ id: string }>(
        tx,
        sql`SELECT id FROM deliveries WHERE id = ${exceptId ?? null} AND driver_id = ${d.id}`,
      );
      if (!kept) throw businessRule(`${d.name} is marked inactive. Pick another driver.`);
    }
    driverId = d.id;
    driverName = driverName ?? d.name;
    driverPhone = driverPhone ?? d.phone;
    plateNo = plateNo ?? d.plateNo;
  }

  let pickupAt = toInstant(v.pickupAt, 'Pickup time');
  let deliveredAt = toInstant(v.deliveredAt, 'Delivered time');
  let status = v.status;
  // A delivered time means it was delivered.
  if (deliveredAt && (status === 'ASSIGNED' || status === 'PICKED_UP')) status = 'DELIVERED';
  if (deliveredAt && status === 'CANCELLED')
    throw businessRule('A cancelled trip has no delivered time. Clear it, or change the status.');
  const now = new Date();
  if (status === 'PICKED_UP' && !pickupAt) pickupAt = now;
  if (status === 'DELIVERED' && !deliveredAt) deliveredAt = now;
  if (deliveredAt && deliveredAt.getTime() > now.getTime() + 5 * 60_000)
    throw businessRule('The delivered time is still to come.');
  if (pickupAt && deliveredAt && deliveredAt < pickupAt)
    throw businessRule('The delivered time is before the pickup time.');

  // One live trip per container (the unique index backs this up).
  if (containerNo && status !== 'CANCELLED') {
    const [taken] = await queryRows<{ who: string | null }>(
      tx,
      sql`SELECT coalesce(driver_name, CASE WHEN factory_truck THEN 'the factory’s own truck' END) AS who
          FROM deliveries
          WHERE shipment_id = ${v.shipmentId} AND container_no = ${containerNo}
            AND status <> 'CANCELLED' ${exceptId ? sql`AND id <> ${exceptId}` : sql``}`,
    );
    if (taken)
      throw conflict(
        `Container ${containerNo} already has a delivery${taken.who ? ` (${taken.who})` : ''}. Edit or cancel that one.`,
      );
  }

  return {
    shipmentId: v.shipmentId,
    containerNo,
    factoryTruck: v.factoryTruck,
    driverId,
    driverName,
    driverPhone,
    plateNo,
    fromPlace: v.fromPlace,
    toPlace: v.toPlace,
    pickupAt,
    deliveredAt,
    status,
    charge: v.charge,
    note: v.note,
  };
}

/**
 * An import arrives at the factory when its last trip is delivered: once every live trip is
 * delivered and every container has a delivered trip, an empty Arrive FTY takes the latest
 * delivered date (Phnom Penh), and the shipment's status follows. A date already in is kept.
 */
async function fillArriveFty(tx: Tx, req: Request, shipmentId: string) {
  const filled = await queryRows<{ arriveFty: string }>(
    tx,
    sql`
    UPDATE shipments s
       SET arrive_fty = x.day, updated_at = now()
      FROM (
        SELECT max((delivered_at AT TIME ZONE ${env.BUSINESS_TIMEZONE})::date) AS day
          FROM deliveries
         WHERE shipment_id = ${shipmentId} AND status <> 'CANCELLED'
        HAVING count(*) > 0 AND bool_and(status = 'DELIVERED')
      ) x
     WHERE s.id = ${shipmentId} AND s.direction = 'IMPORT' AND s.arrive_fty IS NULL
       AND x.day IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM containers k
          WHERE k.shipment_id = s.id
            AND NOT EXISTS (
              SELECT 1 FROM deliveries t
               WHERE t.shipment_id = s.id AND t.container_no = k.container_no
                 AND t.status = 'DELIVERED'))
    RETURNING to_char(s.arrive_fty, 'YYYY-MM-DD') AS "arriveFty"`,
  );
  if (!filled[0]) return;
  // Its own statement: a SET reads the row as it was, before Arrive FTY was filled.
  await tx.execute(
    sql`UPDATE shipments s SET status = ${shipmentStatusSql} WHERE s.id = ${shipmentId}`,
  );
  await audit(
    tx,
    {
      action: 'UPDATE',
      entity: 'shipment',
      entityId: shipmentId,
      before: { arriveFty: null },
      after: { arriveFty: filled[0].arriveFty },
      reason: 'Every delivery delivered',
    },
    req,
  );
}

async function assertShipmentAllowed(req: Request, shipmentId: string) {
  assertClientAllowed(req, await shipmentClientId(shipmentId), 'shipments');
}

deliveriesRouter.post('/', requirePermission('drivers:write'), async (req, res) => {
  const v = parse(deliveryInputSchema, req.body);
  await assertShipmentAllowed(req, v.shipmentId);
  await db.transaction(async (tx) => {
    const values = await prepare(tx, v);
    const [row] = await tx
      .insert(deliveries)
      .values({ ...values, createdById: req.auth!.userId })
      .returning();
    await audit(tx, { action: 'CREATE', entity: 'delivery', entityId: row!.id, after: row }, req);
    await fillArriveFty(tx, req, v.shipmentId);
  });
  res.status(201).json(await shipmentDeliveries(v.shipmentId));
});

async function existing(tx: Tx, id: string) {
  const [before] = await tx
    .select()
    .from(deliveries)
    .where(sql`${deliveries.id} = ${id}`)
    .for('update');
  if (!before) throw notFound('Delivery');
  return before;
}

deliveriesRouter.put('/:id', requirePermission('drivers:write'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const v = parse(deliveryInputSchema, req.body);
  await assertShipmentAllowed(req, v.shipmentId);
  await db.transaction(async (tx) => {
    const before = await existing(tx, id);
    if (before.shipmentId !== v.shipmentId)
      throw businessRule('A delivery cannot move to another shipment');
    const values = await prepare(tx, v, id);
    const [after] = await tx
      .update(deliveries)
      .set(values)
      .where(sql`${deliveries.id} = ${id}`)
      .returning();
    await audit(tx, { action: 'UPDATE', entity: 'delivery', entityId: id, before, after }, req);
    await fillArriveFty(tx, req, v.shipmentId);
  });
  res.json(await shipmentDeliveries(v.shipmentId));
});

deliveriesRouter.delete('/:id', requirePermission('drivers:write'), async (req, res) => {
  const { id } = parse(idParam, req.params);
  const shipmentId = await db.transaction(async (tx) => {
    const before = await existing(tx, id);
    assertClientAllowed(req, await shipmentClientId(before.shipmentId), 'shipments');
    await tx.delete(deliveries).where(sql`${deliveries.id} = ${id}`);
    await audit(tx, { action: 'DELETE', entity: 'delivery', entityId: id, before }, req);
    // Removing the last trip still to deliver can complete the others.
    await fillArriveFty(tx, req, before.shipmentId);
    return before.shipmentId;
  });
  res.json(await shipmentDeliveries(shipmentId));
});
