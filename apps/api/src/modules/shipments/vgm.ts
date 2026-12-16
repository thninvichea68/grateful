import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import {
  VGM_STAMP_SCALE,
  type VgmContainer,
  type VgmData,
  type VgmMethod,
  type VgmValues,
} from '@gs/shared';
import { db } from '../../db/client';
import { clients, containerSealPlans, shipments } from '../../db/schema';
import { audit } from '../../lib/audit';
import { businessRule, notFound } from '../../lib/errors';
import { queryRows } from '../../lib/listing';
import { assertClientAllowed, assertClientVisible } from '../../lib/clientScope';
import { stampChoices } from '../clients/stamps';

/*
 * VGM (Verified Gross Mass) of an export CY/CY shipment, one form per container. The cargo's
 * gross weight, tare, method and date are kept on each container's Seal Plan row (created when
 * missing); the signatory is remembered on the client.
 */

interface Head extends Omit<VgmData, 'containers' | 'date' | 'stampId' | 'stamps' | 'stampScale'> {
  clientId: string;
  direction: string;
  loadType: string;
  savedDate: string | null;
  savedStampId: string | null;
  savedStampScale: number | null;
  clientStampScale: number | null;
  today: string;
}
interface Row extends Omit<VgmContainer, 'method' | 'cargoGrossKg'> {
  savedGrossKg: string | null;
  method: VgmMethod | null;
}

/** The shipment, checked to be a live export CY/CY shipment the user may see. */
async function loadHead(id: string): Promise<Head> {
  const [head] = await queryRows<Head>(
    db,
    sql`
    SELECT s.id AS "shipmentId", s.reference, s.client_id AS "clientId", s.direction,
           s.load_type AS "loadType",
           upper(coalesce(nullif(trim(cl.legal_name), ''), cl.name)) AS "shipperName",
           coalesce(nullif(trim(s.booking_no), ''), nullif(trim(s.so_no), '')) AS "bookingNo",
           s.vessel_name AS "vesselName", s.voyage_no AS "voyageNo",
           coalesce((SELECT sum(l.gross_weight_kg) FROM cargo_invoices ci
                     JOIN cargo_invoice_lines l ON l.invoice_id = ci.id
                     WHERE ci.shipment_id = s.id), 0)::text AS "invoiceGrossKg",
           coalesce(cl.vgm_signatory_name, cl.contact_name) AS "signatoryName",
           cl.vgm_signatory_position AS "signatoryPosition",
           coalesce(cl.vgm_signatory_phone, cl.contact_phone) AS "signatoryPhone",
           (SELECT to_char(max(sp.vgm_date), 'YYYY-MM-DD') FROM container_seal_plans sp
             WHERE sp.shipment_id = s.id) AS "savedDate",
           (SELECT sp.vgm_stamp_id FROM container_seal_plans sp
              JOIN client_stamps st ON st.id = sp.vgm_stamp_id AND st.deleted_at IS NULL
             WHERE sp.shipment_id = s.id AND sp.vgm_date IS NOT NULL LIMIT 1) AS "savedStampId",
           (SELECT max(sp.vgm_stamp_scale)::int FROM container_seal_plans sp
             WHERE sp.shipment_id = s.id) AS "savedStampScale",
           cl.vgm_stamp_scale::int AS "clientStampScale",
           to_char((now() AT TIME ZONE 'Asia/Phnom_Penh')::date, 'YYYY-MM-DD') AS today
    FROM shipments s JOIN clients cl ON cl.id = s.client_id
    WHERE s.id = ${id} AND s.deleted_at IS NULL`,
  );
  if (!head) throw notFound('Shipment');
  return head;
}

function assertVgmShipment(head: Head) {
  if (head.direction !== 'EXPORT' || head.loadType !== 'FCL')
    throw businessRule('A VGM is made for export CY/CY shipments only');
}

/** The VGM as saved, with blanks filled from the shipment, its Seal Plans and the client. */
export async function getVgm(id: string, req: Request): Promise<VgmData> {
  const head = await loadHead(id);
  assertClientVisible(req, head.clientId, 'Shipment', 'shipments');
  assertVgmShipment(head);
  const rows = await queryRows<Row>(
    db,
    sql`
    SELECT c.container_no AS "containerNo", c.size, c.liner_seal AS "linerSeal",
           sp.cargo_gross_kg::text AS "savedGrossKg", sp.tare_weight_kg::text AS "tareWeightKg",
           sp.vgm_method AS method
    FROM containers c
    LEFT JOIN container_seal_plans sp ON sp.shipment_id = c.shipment_id AND sp.container_no = c.container_no
    WHERE c.shipment_id = ${id}
    ORDER BY c.sort_order, c.container_no`,
  );
  // One container carries all the cargo; two or more need their own weights.
  const single = rows.length === 1 && Number(head.invoiceGrossKg) > 0;
  const {
    clientId,
    direction: _d,
    loadType: _l,
    savedDate,
    savedStampId,
    savedStampScale,
    clientStampScale,
    today,
    ...rest
  } = head;
  const stamps = await stampChoices(clientId);
  return {
    ...rest,
    date: savedDate ?? today,
    // Saved once: the stamp chosen then (or none); before that, the client's default.
    stampId: savedDate ? savedStampId : (stamps.find((x) => x.isDefault)?.id ?? null),
    stampScale: savedStampScale ?? clientStampScale ?? VGM_STAMP_SCALE.default,
    stamps,
    containers: rows.map(({ savedGrossKg, method, ...r }) => ({
      ...r,
      cargoGrossKg: savedGrossKg ?? (single ? head.invoiceGrossKg : null),
      method: method ?? '2',
    })),
  };
}

/** Saves the weights, method and date per container, and the signatory on the client. */
export async function saveVgm(id: string, input: VgmValues, req: Request): Promise<VgmData> {
  await db.transaction(async (tx) => {
    const [ship] = await tx
      .select({
        clientId: shipments.clientId,
        direction: shipments.direction,
        loadType: shipments.loadType,
      })
      .from(shipments)
      .where(and(eq(shipments.id, id), isNull(shipments.deletedAt)))
      .for('update');
    if (!ship) throw notFound('Shipment');
    assertClientAllowed(req, ship.clientId, 'shipments');
    if (ship.direction !== 'EXPORT' || ship.loadType !== 'FCL')
      throw businessRule('A VGM is made for export CY/CY shipments only');

    const have = new Set(
      (
        await queryRows<{ no: string }>(
          tx,
          sql`SELECT container_no AS no FROM containers WHERE shipment_id = ${id}`,
        )
      ).map((r) => r.no),
    );
    const missing = input.containers.find((c) => !have.has(c.containerNo));
    if (missing)
      throw businessRule(
        `Container ${missing.containerNo} is not on this shipment. Reload the page and try again.`,
      );

    if (input.stampId) {
      const [stamp] = await queryRows<{ id: string }>(
        tx,
        sql`SELECT id FROM client_stamps
            WHERE id = ${input.stampId} AND client_id = ${ship.clientId} AND deleted_at IS NULL`,
      );
      if (!stamp)
        throw businessRule("That stamp is not one of this client's. Reload and try again.");
    }

    const userId = req.auth?.userId ?? null;
    for (const c of input.containers) {
      const values = {
        cargoGrossKg: c.cargoGrossKg,
        tareWeightKg: c.tareWeightKg,
        vgmMethod: c.method,
        vgmDate: input.date,
        vgmStampId: input.stampId,
        vgmStampScale: input.stampScale,
        updatedById: userId,
      };
      await tx
        .insert(containerSealPlans)
        .values({ shipmentId: id, containerNo: c.containerNo, ...values })
        .onConflictDoUpdate({
          target: [containerSealPlans.shipmentId, containerSealPlans.containerNo],
          set: values,
        });
    }
    await tx
      .update(clients)
      .set({
        vgmSignatoryName: input.signatoryName,
        vgmSignatoryPosition: input.signatoryPosition,
        vgmSignatoryPhone: input.signatoryPhone,
        vgmStampScale: input.stampScale,
      })
      .where(eq(clients.id, ship.clientId));
    await audit(tx, { action: 'UPDATE', entity: 'shipment_vgm', entityId: id, after: input }, req);
  });
  return getVgm(id, req);
}
