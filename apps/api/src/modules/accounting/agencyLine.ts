import { and, eq, sql } from 'drizzle-orm';
import {
  isThcLine,
  ledgerInputSchema,
  lineAmount,
  sumMoney,
  toMoneyString,
  type AgencyCandidate,
  type Decimalish,
} from '@gs/shared';
import type { Request } from 'express';
import type { DbOrTx, Tx } from '../../db/client';
import { accountingRecords, customsDeclarations } from '../../db/schema';
import { audit } from '../../lib/audit';
import { businessRule, conflict } from '../../lib/errors';
import { issueDateFor } from '../../lib/issueDate';
import { queryRows } from '../../lib/listing';
import { insertLedger, rateOn, recompute, vatRateOn } from './ledger';
import { DECLARE_MONTH_FROM } from './ledgerDate';
import { assignNumbers, resequence } from './numbers';

/*
 * Billing policy: the agency invoice / THC is billed to the client in the month it was paid
 * (the shipping plan's Invoice / THC Date); the tax invoice, the other disbursements and the
 * debit note follow the declare date. When the two months differ the shipment is charged
 * twice, with two DIS numbers: its THC goes on an AGENCY ledger row of its own (a DIS of the
 * THC alone, dated the day it was paid), the rest stays on the SERVICE row. A client set to
 * "billed with the services" (clients.thc_billed_apart false) is always billed in one go in the
 * declare month. Shipments declared before DECLARE_MONTH_FROM keep the workbook as it was.
 */

interface Shipment {
  declarationId: string;
  clientId: string;
  portId: string | null;
  /** The declaration no., else (pending) the shipment reference: for messages. */
  declareNo: string;
  declareDate: string;
  thcDate: string | null;
  /** The client's setting: false = always billed with the services in the declare month. */
  thcBilledApart: boolean;
  agencyId: string | null;
  agencyDate: string | null;
  agencyDisNo: string | null;
}

/** Whether a THC paid on `thcDate` is billed apart from a shipment declared on `declareDate`. */
export const billedApart = (declareDate: string, thcDate: string | null): thcDate is string =>
  !!thcDate &&
  declareDate >= DECLARE_MONTH_FROM &&
  thcDate >= DECLARE_MONTH_FROM &&
  thcDate.slice(0, 7) !== declareDate.slice(0, 7);

/** Whether the SERVICE ledger row's THC is billed on an agency row of its own. */
export async function thcBilledApart(tx: Tx, serviceId: string): Promise<boolean> {
  const s = await shipmentOf(tx, serviceId);
  return !!s && s.thcBilledApart && billedApart(s.declareDate, s.thcDate);
}

async function shipmentOf(tx: Tx, serviceId: string): Promise<Shipment | undefined> {
  const [s] = await queryRows<Shipment>(
    tx,
    sql`SELECT a.declaration_id AS "declarationId", a.client_id AS "clientId", a.port_id AS "portId",
               coalesce(d.declare_no, s.reference) AS "declareNo", to_char(d.declare_date, 'YYYY-MM-DD') AS "declareDate",
               to_char(s.thc_hbl_date, 'YYYY-MM-DD') AS "thcDate", c.thc_billed_apart AS "thcBilledApart",
               g.id AS "agencyId", to_char(g.inv_date, 'YYYY-MM-DD') AS "agencyDate", g.dis_no AS "agencyDisNo"
        FROM accounting_records a JOIN customs_declarations d ON d.id = a.declaration_id
        JOIN shipments s ON s.id = d.shipment_id JOIN clients c ON c.id = a.client_id
        LEFT JOIN accounting_records g ON g.declaration_id = a.declaration_id AND g.kind = 'AGENCY'
        WHERE a.id = ${serviceId} AND a.kind = 'SERVICE'`,
  );
  return s;
}

/**
 * Brings a shipment's agency row in line with its checked record summary's THC (`thc`, the
 * THC / HBL fee lines): billed apart, the row holds that THC as both its cost and its DIS, is
 * dated the day it was paid and takes a DIS number in that month's order; otherwise any agency
 * row goes (unless its DIS was issued). Returns whether the THC is billed apart, so the
 * SERVICE row leaves it out.
 */
export async function syncAgencyLine(
  tx: Tx,
  serviceId: string,
  thc: number,
  req: Request,
): Promise<boolean> {
  const s = await shipmentOf(tx, serviceId);
  if (!s) return false;
  // Its DIS already went out in the paid month ("+ Invoice/THC DIS"): it stays as issued,
  // and the services leave the THC out.
  if (s.agencyId && (await issuedDisOf(tx, s.agencyId))) return true;
  // It has a record summary of its own (the THC billed first): that one decides it.
  if (s.agencyId && (await hasLiveSummary(tx, s.agencyId))) return true;
  // Dated by the shipping plan's Invoice / THC Date; one opened by hand keeps its own date.
  const date = s.thcBilledApart && billedApart(s.declareDate, s.thcDate) ? s.thcDate : s.agencyDate;
  const apart = thc > 0 && s.thcBilledApart && billedApart(s.declareDate, date);
  const userId = req.auth?.userId ?? null;
  if (!apart || !date) {
    if (s.agencyId) await removeAgencyLine(tx, s, req);
    return false;
  }
  const amount = toMoneyString(thc);
  const dated = {
    invDate: date,
    exchangeRate: await rateOn(tx, date),
    vatRate: await vatRateOn(tx, date),
  };
  let id = s.agencyId;
  if (id) {
    await tx
      .update(accountingRecords)
      .set({ ...dated, thc: amount, disTotal: amount, updatedById: userId })
      .where(eq(accountingRecords.id, id));
  } else {
    const [row] = await tx
      .insert(accountingRecords)
      .values({
        declarationId: s.declarationId,
        kind: 'AGENCY',
        clientId: s.clientId,
        portId: s.portId,
        ...dated,
        thc: amount,
        disTotal: amount,
        commission: '0',
        mark: 'Agency invoice / THC',
        createdById: userId,
        updatedById: userId,
      })
      .returning({ id: accountingRecords.id });
    id = row!.id;
  }
  await recompute(tx, id);
  const [after] = await tx.select().from(accountingRecords).where(eq(accountingRecords.id, id));
  await audit(
    tx,
    {
      action: s.agencyId ? 'UPDATE' : 'CREATE',
      entity: 'accounting_record',
      entityId: id,
      after,
      reason: `Agency invoice / THC of ${s.declareNo} billed in the month it was paid (${date})`,
    },
    req,
  );
  if (!s.agencyDisNo) await assignNumbers(tx, id, req, ['DIS']);
  // A new or moved paid date puts the DIS elsewhere in its month's order.
  if (!s.agencyDisNo || s.agencyDate !== date) await resequence(tx, req);
  return true;
}

/** The THC is billed with the services again: the agency row and its draft DIS go. */
async function removeAgencyLine(tx: Tx, s: Shipment, req: Request): Promise<void> {
  const id = s.agencyId!;
  const [issued] = await queryRows<{ no: string }>(
    tx,
    sql`SELECT dis_no AS no FROM disbursements WHERE accounting_record_id = ${id} AND status = 'ISSUED' LIMIT 1`,
  );
  if (issued)
    throw businessRule(
      `The agency invoice DIS ${issued.no} of ${s.declareNo} is issued. Cancel it first, or keep the Invoice / THC Date in a month apart from the declare date.`,
    );
  await tx.execute(
    sql`DELETE FROM disbursements WHERE accounting_record_id = ${id} AND status = 'DRAFT'`,
  );
  const [before] = await tx
    .delete(accountingRecords)
    .where(and(eq(accountingRecords.id, id), eq(accountingRecords.kind, 'AGENCY')))
    .returning();
  await audit(
    tx,
    {
      action: 'DELETE',
      entity: 'accounting_record',
      entityId: id,
      before,
      reason: `Agency invoice / THC of ${s.declareNo} billed with its services again`,
    },
    req,
  );
  if (s.agencyDisNo) await resequence(tx, req);
}

/** The agency row's issued DIS number, if its DIS went out. */
async function issuedDisOf(tx: Tx, agencyId: string): Promise<string | null> {
  const [r] = await queryRows<{ no: string }>(
    tx,
    sql`SELECT dis_no AS no FROM disbursements WHERE accounting_record_id = ${agencyId} AND status = 'ISSUED' LIMIT 1`,
  );
  return r?.no ?? null;
}

/**
 * Where declaration `d` has its THC / HBL fee billed (or about to be) with the services: a
 * priced line on its services' DIS ("DIS488") or record summary. Null when nowhere. The
 * pattern is isThcLine's, without backslashes.
 */
const THC_WITH_SERVICES = sql`(
  SELECT x.held FROM (
    SELECT coalesce(t.dis_no, 'its draft DIS') AS held, 0 AS rank
    FROM accounting_records v JOIN disbursements t ON t.accounting_record_id = v.id AND t.status <> 'VOID'
    JOIN disbursement_lines l ON l.disbursement_id = t.id
    WHERE v.declaration_id = d.id AND v.kind = 'SERVICE'
      AND l.qty * l.unit_price > 0 AND l.description ~* '^[[:space:]]*(THC|HBL)([^a-z0-9_]|$)'
    UNION ALL
    SELECT 'its record summary', 1
    FROM accounting_records v JOIN record_summaries r ON r.accounting_record_id = v.id AND r.status <> 'VOID'
    JOIN record_summary_lines l ON l.record_summary_id = r.id
    WHERE v.declaration_id = d.id AND v.kind = 'SERVICE'
      AND l.qty * l.unit_price > 0 AND l.description ~* '^[[:space:]]*(THC|HBL)([^a-z0-9_]|$)'
  ) x ORDER BY x.rank LIMIT 1)`;

/**
 * The client's shipments that "+ Invoice/THC DIS" can bill in `month` (YYYY-MM), with no agency
 * row yet: declared in a later month (from DECLARE_MONTH_FROM on); a declaration still pending
 * (no number, its date an estimate) dated after the month; shipments not declared yet, for
 * which an estimated declare date is asked; and, for a THC invoice that came late, those
 * declared in the month or before it whose THC was not billed with the services.
 */
export async function agencyCandidates(
  tx: DbOrTx,
  clientId: string,
  month: string,
): Promise<AgencyCandidate[]> {
  const rows = await queryRows<AgencyCandidate & { rank: number }>(
    tx,
    sql`SELECT * FROM (
          SELECT d.id AS "declarationId", s.id AS "shipmentId", d.declare_no AS "declareNo",
                 to_char(d.declare_date, 'YYYY-MM-DD') AS "declareDate", s.reference AS "shipmentReference",
                 s.hbl_no AS hbl, to_char(s.thc_hbl_date, 'YYYY-MM-DD') AS "thcDate",
                 CASE WHEN d.declare_no IS NULL THEN 1 ELSE 0 END AS rank
          FROM customs_declarations d JOIN shipments s ON s.id = d.shipment_id AND s.deleted_at IS NULL
          JOIN clients c ON c.id = s.client_id AND c.thc_billed_apart
          WHERE s.client_id = ${clientId}
            AND to_char(d.declare_date, 'YYYY-MM') > ${month}
            AND (d.declare_no IS NULL OR d.declare_date >= ${DECLARE_MONTH_FROM}::date)
            AND NOT EXISTS (SELECT 1 FROM accounting_records g WHERE g.declaration_id = d.id AND g.kind = 'AGENCY')
          UNION ALL
          SELECT d.id, s.id, d.declare_no, to_char(d.declare_date, 'YYYY-MM-DD'), s.reference,
                 s.hbl_no, to_char(s.thc_hbl_date, 'YYYY-MM-DD'), 3
          FROM customs_declarations d JOIN shipments s ON s.id = d.shipment_id AND s.deleted_at IS NULL
          JOIN clients c ON c.id = s.client_id AND c.thc_billed_apart
          WHERE s.client_id = ${clientId} AND d.declare_no IS NOT NULL
            AND d.declare_date >= ${DECLARE_MONTH_FROM}::date
            AND to_char(d.declare_date, 'YYYY-MM') <= ${month}
            AND NOT EXISTS (SELECT 1 FROM accounting_records g WHERE g.declaration_id = d.id AND g.kind = 'AGENCY')
            AND ${THC_WITH_SERVICES} IS NULL
          UNION ALL
          SELECT NULL, s.id, NULL, NULL, s.reference, s.hbl_no, to_char(s.thc_hbl_date, 'YYYY-MM-DD'), 2
          FROM shipments s JOIN clients c ON c.id = s.client_id AND c.thc_billed_apart
          WHERE s.client_id = ${clientId} AND s.deleted_at IS NULL
            AND s.created_at >= ${DECLARE_MONTH_FROM}::date
            AND NOT EXISTS (SELECT 1 FROM customs_declarations y WHERE y.shipment_id = s.id)
        ) x
        ORDER BY rank, "declareDate", "declareNo", "shipmentReference" DESC
        LIMIT 500`,
  );
  return rows.map(({ rank: _rank, ...c }) => c);
}

/**
 * The declaration "+ Invoice/THC DIS" bills on: the one chosen (a pending one takes the new
 * estimated declare date when one is given), or for a shipment not declared yet a pending
 * declaration (no number) opened on the estimated declare date. The number is entered on the
 * shipment later.
 */
async function agencyDeclaration(
  tx: Tx,
  clientId: string,
  input: { declarationId?: string; shipmentId?: string; declareDate?: string },
  req: Request,
): Promise<string> {
  if (input.declarationId) {
    if (input.declareDate)
      await tx.execute(
        sql`UPDATE customs_declarations SET declare_date = ${input.declareDate}
            WHERE id = ${input.declarationId} AND declare_no IS NULL`,
      );
    return input.declarationId;
  }
  const [s] = await queryRows<{
    clientId: string;
    portId: string | null;
    reference: string;
    declarations: number;
  }>(
    tx,
    sql`SELECT s.client_id AS "clientId", s.clearance_port_id AS "portId", s.reference,
               (SELECT count(*)::int FROM customs_declarations y WHERE y.shipment_id = s.id) AS declarations
        FROM shipments s WHERE s.id = ${input.shipmentId!} AND s.deleted_at IS NULL`,
  );
  if (!s || s.clientId !== clientId)
    throw businessRule('The shipment was not found for this client');
  if (s.declarations)
    throw conflict(`${s.reference} has a declaration already: choose it from the list`);
  const [d] = await tx
    .insert(customsDeclarations)
    .values({
      shipmentId: input.shipmentId!,
      declareNo: null,
      declareDate: input.declareDate!,
      portId: s.portId,
      createdById: req.auth!.userId,
    })
    .returning();
  await audit(
    tx,
    {
      action: 'CREATE',
      entity: 'customs_declaration',
      entityId: d!.id,
      after: d,
      reason: `Pending declaration of ${s.reference} (declare date estimated ${input.declareDate}) for its Invoice/THC DIS`,
    },
    req,
  );
  return d!.id;
}

/**
 * "+ Invoice/THC DIS": bills a shipment's agency invoice / THC in an earlier month than its
 * declaration, before the services. Opens its AGENCY ledger row dated `date`, with a DIS number
 * in that month's order; its DIS is then made and issued like any other. The record summary,
 * checked later, leaves the THC off the services' DIS and keeps an issued agency DIS as it is.
 * A THC invoice that came late is billed the same way in the declare month or after it: the
 * services' documents stay as they are, and must not hold the THC already.
 */
export async function openAgencyLine(
  tx: Tx,
  clientId: string,
  input: { declarationId?: string; shipmentId?: string; declareDate?: string; date: string },
  req: Request,
): Promise<string> {
  const declarationId = await agencyDeclaration(tx, clientId, input, req);
  const [d] = await queryRows<{
    clientId: string;
    portId: string | null;
    declareNo: string | null;
    declareDate: string | null;
    reference: string;
    thcBilledApart: boolean;
    agencyDisNo: string | null;
    agencyId: string | null;
    serviceDisIssued: string | null;
    thcHeld: string | null;
  }>(
    tx,
    sql`SELECT s.client_id AS "clientId", coalesce(d.port_id, s.clearance_port_id) AS "portId",
               d.declare_no AS "declareNo", to_char(d.declare_date, 'YYYY-MM-DD') AS "declareDate",
               s.reference, c.thc_billed_apart AS "thcBilledApart", g.id AS "agencyId", g.dis_no AS "agencyDisNo",
               (SELECT t.dis_no FROM accounting_records a JOIN disbursements t ON t.accounting_record_id = a.id
                 WHERE a.declaration_id = d.id AND a.kind = 'SERVICE' AND t.status = 'ISSUED' LIMIT 1) AS "serviceDisIssued",
               ${THC_WITH_SERVICES} AS "thcHeld"
        FROM customs_declarations d JOIN shipments s ON s.id = d.shipment_id AND s.deleted_at IS NULL
        JOIN clients c ON c.id = s.client_id
        LEFT JOIN accounting_records g ON g.declaration_id = d.id AND g.kind = 'AGENCY'
        WHERE d.id = ${declarationId}`,
  );
  if (!d || d.clientId !== clientId)
    throw businessRule('The declaration was not found for this client');
  // Still pending (no number): billed on its estimated declare date, numbered on the shipment later.
  if (!d.declareDate) throw businessRule('Enter the estimated declare date');
  const declareDate = d.declareDate;
  const pending = !d.declareNo;
  d.declareNo ??= `${d.reference} (declare no. pending)`;
  if (d.agencyId)
    throw conflict(
      `${d.declareNo} already has its Invoice/THC DIS${d.agencyDisNo ? ` (${d.agencyDisNo})` : ''}`,
    );
  if (!d.thcBilledApart)
    throw businessRule(
      "This client's THC is billed with the services in the declare month (client setting)",
    );
  const late = input.date.slice(0, 7) >= declareDate.slice(0, 7);
  if (pending && late)
    throw businessRule(
      `The Invoice/THC DIS date must be in a month before ${d.declareNo}'s estimated declare date (${declareDate})`,
    );
  if (input.date < DECLARE_MONTH_FROM || declareDate < DECLARE_MONTH_FROM)
    throw businessRule(
      `An Invoice/THC DIS is only for shipments declared, and THC billed, from ${DECLARE_MONTH_FROM} on`,
    );
  if (late && d.thcHeld)
    throw businessRule(`The THC / HBL fee of ${d.declareNo} is already on ${d.thcHeld}`);
  if (!late && d.serviceDisIssued)
    throw businessRule(
      `${d.serviceDisIssued} of ${d.declareNo} is issued already and may hold its THC. Cancel it first.`,
    );
  const userId = req.auth?.userId ?? null;
  const [row] = await tx
    .insert(accountingRecords)
    .values({
      declarationId,
      kind: 'AGENCY',
      clientId,
      portId: d.portId,
      invDate: input.date,
      exchangeRate: await rateOn(tx, input.date),
      vatRate: await vatRateOn(tx, input.date),
      commission: '0',
      mark: 'Agency invoice / THC',
      createdById: userId,
      updatedById: userId,
    })
    .returning();
  await recompute(tx, row!.id);
  await audit(
    tx,
    {
      action: 'CREATE',
      entity: 'accounting_record',
      entityId: row!.id,
      after: row,
      reason: `Agency invoice / THC of ${d.declareNo} billed on ${input.date}, ${late ? 'after its services' : 'before its declaration'} (${declareDate})`,
    },
    req,
  );
  await assignNumbers(tx, row!.id, req, ['DIS']);
  await resequence(tx, req);
  return row!.id;
}

/**
 * A shipment's DIS was just issued in a month before its declare month (its THC was paid
 * then): it stays in that month on an agency row of its own, and the shipment's tax invoice,
 * DIS and debit note follow the declare month with new numbers, dated the working day after
 * clearance. Nothing happens for a client billed with the services, or when the shipment
 * already has its agency row. Returns whether it was separated.
 */
export async function separateIfIssuedEarly(
  tx: Tx,
  serviceId: string,
  disDate: string,
  req: Request,
): Promise<boolean> {
  const [r] = await tx
    .select({ kind: accountingRecords.kind })
    .from(accountingRecords)
    .where(eq(accountingRecords.id, serviceId));
  if (r?.kind !== 'SERVICE') return false;
  const s = await shipmentOf(tx, serviceId);
  if (!s || s.agencyId || !s.thcBilledApart) return false;
  if (disDate < DECLARE_MONTH_FROM || disDate.slice(0, 7) >= s.declareDate.slice(0, 7))
    return false;
  const [{ n } = { n: 0 }] = await queryRows<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM disbursements
        WHERE accounting_record_id = ${serviceId} AND status = 'ISSUED'`,
  );
  if (n !== 1) return false;
  await separateAgencyDis(tx, serviceId, req);
  return true;
}

/**
 * "Separate Invoice/THC DIS": a shipment whose DIS was issued for the agency invoice / THC in
 * an earlier month than its declaration (before "+ Invoice/THC DIS" existed). The issued DIS
 * moves, number, date and amount unchanged, to an AGENCY row of its own in that month; the
 * shipment's row keeps its tax invoice and debit note, which follow the declare month: an
 * issue date before that month moves to the working day after clearance, and the INV / DN
 * numbers are put in that month's order. Returns the agency row.
 */
export async function separateAgencyDis(tx: Tx, serviceId: string, req: Request): Promise<string> {
  const s = await shipmentOf(tx, serviceId);
  if (!s) throw businessRule("Only a shipment's own ledger row can be separated");
  if (s.agencyId)
    throw conflict(
      `${s.declareNo} already has its Invoice/THC DIS${s.agencyDisNo ? ` (${s.agencyDisNo})` : ''}`,
    );
  const issued = await queryRows<{
    id: string;
    no: string;
    date: string;
    total: string;
    rate: string;
  }>(
    tx,
    sql`SELECT id, dis_no AS no, to_char(dis_date, 'YYYY-MM-DD') AS date, total::text AS total,
               exchange_rate::text AS rate
        FROM disbursements WHERE accounting_record_id = ${serviceId} AND status = 'ISSUED'`,
  );
  if (issued.length !== 1)
    throw businessRule(
      issued.length
        ? `${s.declareNo} has ${issued.length} issued DIS: separate it by hand`
        : `${s.declareNo} has no issued DIS to separate`,
    );
  const dis = issued[0]!;
  if (dis.date < DECLARE_MONTH_FROM || dis.date.slice(0, 7) >= s.declareDate.slice(0, 7))
    throw businessRule(
      `${dis.no} is dated ${dis.date}, not in a month before ${s.declareNo}'s declare date (${s.declareDate})`,
    );
  const [svc] = await tx
    .select()
    .from(accountingRecords)
    .where(eq(accountingRecords.id, serviceId));
  const userId = req.auth?.userId ?? null;
  const cents = (v: string) => Math.round(Number(v) * 100);
  const moved = svc!.invDate.slice(0, 7) < s.declareDate.slice(0, 7);
  const invDate = moved ? await issueDateFor(tx, s.declareDate) : svc!.invDate;
  const rate = moved ? await rateOn(tx, invDate) : svc!.exchangeRate;

  // The shipment's row: its DIS number and the THC go to the agency row.
  await tx
    .update(accountingRecords)
    .set({
      disNo: null,
      thc: toMoneyString(Math.max(0, cents(svc!.thc) - cents(dis.total)) / 100),
      // Its one DIS goes; any other disbursement comes on a new DIS (or record summary).
      disTotal: '0',
      invDate,
      exchangeRate: rate,
      vatRate: moved ? await vatRateOn(tx, invDate) : svc!.vatRate,
      updatedById: userId,
    })
    .where(eq(accountingRecords.id, serviceId));
  // Its drafts are dated with it.
  if (moved) {
    await tx.execute(sql`UPDATE tax_invoices SET invoice_date = ${invDate}, exchange_rate = ${rate}
      WHERE accounting_record_id = ${serviceId} AND status = 'DRAFT'`);
    await tx.execute(sql`UPDATE debit_notes SET dn_date = ${invDate}
      WHERE accounting_record_id = ${serviceId} AND status = 'DRAFT'`);
  }
  const [row] = await tx
    .insert(accountingRecords)
    .values({
      declarationId: s.declarationId,
      kind: 'AGENCY',
      clientId: s.clientId,
      portId: s.portId,
      disNo: dis.no,
      invDate: dis.date,
      exchangeRate: dis.rate,
      vatRate: await vatRateOn(tx, dis.date),
      thc: dis.total,
      disTotal: dis.total,
      commission: '0',
      mark: 'Agency invoice / THC',
      createdById: userId,
      updatedById: userId,
    })
    .returning();
  await tx.execute(
    sql`UPDATE disbursements SET accounting_record_id = ${row!.id} WHERE id = ${dis.id}`,
  );
  // A record summary of the THC alone goes with it; the services get a summary of their own.
  for (const r of await queryRows<{ id: string }>(
    tx,
    sql`SELECT id FROM record_summaries WHERE accounting_record_id = ${serviceId} AND status <> 'VOID'`,
  )) {
    const lines = await queryRows<SummaryLine>(
      tx,
      sql`SELECT description, qty::text AS qty, unit_price::text AS "unitPrice"
          FROM record_summary_lines WHERE record_summary_id = ${r.id}`,
    );
    if (thcOnly(lines))
      await tx.execute(
        sql`UPDATE record_summaries SET accounting_record_id = ${row!.id} WHERE id = ${r.id}`,
      );
  }
  await recompute(tx, row!.id);
  await recompute(tx, serviceId);
  const [after] = await tx
    .select()
    .from(accountingRecords)
    .where(eq(accountingRecords.id, serviceId));
  await audit(
    tx,
    {
      action: 'CREATE',
      entity: 'accounting_record',
      entityId: row!.id,
      after: row,
      reason: `${dis.no} of ${s.declareNo} (agency invoice / THC, ${dis.date}) separated from its services`,
    },
    req,
  );
  await audit(
    tx,
    {
      action: 'UPDATE',
      entity: 'accounting_record',
      entityId: serviceId,
      before: svc,
      after,
      reason: `${dis.no} separated as the agency invoice / THC; the services follow the declare month (${s.declareDate})`,
    },
    req,
  );
  await resequence(tx, req);
  return row!.id;
}

/** Whether a ledger row has a checked record summary (or one being revised) of its own. */
async function hasLiveSummary(tx: Tx, recordId: string): Promise<boolean> {
  const [r] = await queryRows<{ id: string }>(
    tx,
    sql`SELECT id FROM record_summaries WHERE accounting_record_id = ${recordId}
          AND status = 'ISSUED' AND review_status IN ('CHECKED', 'REVISION_REQUESTED') LIMIT 1`,
  );
  return !!r;
}

type SummaryLine = { description: string; qty: Decimalish; unitPrice: Decimalish };
const priced = (lines: SummaryLine[]) => lines.filter((l) => lineAmount(l.qty, l.unitPrice) > 0);

/** A record summary that bills the agency invoice / THC alone: every priced line a THC / HBL fee. */
export const thcOnly = (lines: SummaryLine[]): boolean => {
  const p = priced(lines);
  return p.length > 0 && p.every((l) => isThcLine(l.description));
};

/**
 * The ledger row a record summary belongs to. A shipment whose THC is billed in an earlier
 * month has two summaries: the THC alone on its AGENCY row (a DIS only, no tax invoice or
 * debit note), and the services on its SERVICE row (INV / DIS / DN in the declare month).
 * A THC-only summary goes to the agency row, any other summary to the services' row. With
 * `open` (on approval) a missing row is opened: the agency row when the shipping plan's
 * Invoice / THC Date is in a month before the declaration, the services' row always.
 * Returns `recordId` unchanged when nothing applies.
 */
export async function summaryRecord(
  tx: Tx,
  summaryId: string | null,
  recordId: string | null,
  lines: SummaryLine[],
  req: Request,
  open = false,
): Promise<string | null> {
  if (!recordId) return recordId;
  const [d] = await queryRows<{
    declarationId: string;
    clientId: string;
    kind: 'SERVICE' | 'AGENCY';
    declareDate: string;
    thcDate: string | null;
    thcBilledApart: boolean;
    serviceId: string | null;
    agencyId: string | null;
    serviceTaken: boolean;
    agencyTaken: boolean;
    serviceDisIssued: boolean;
  }>(
    tx,
    sql`SELECT a.declaration_id AS "declarationId", a.client_id AS "clientId", a.kind,
               to_char(d.declare_date, 'YYYY-MM-DD') AS "declareDate",
               to_char(s.thc_hbl_date, 'YYYY-MM-DD') AS "thcDate", c.thc_billed_apart AS "thcBilledApart",
               v.id AS "serviceId", g.id AS "agencyId",
               EXISTS (SELECT 1 FROM record_summaries r WHERE r.accounting_record_id = v.id
                         AND r.status <> 'VOID' AND r.id IS DISTINCT FROM ${summaryId}::uuid) AS "serviceTaken",
               EXISTS (SELECT 1 FROM record_summaries r WHERE r.accounting_record_id = g.id
                         AND r.status <> 'VOID' AND r.id IS DISTINCT FROM ${summaryId}::uuid) AS "agencyTaken",
               EXISTS (SELECT 1 FROM disbursements t WHERE t.accounting_record_id = v.id
                         AND t.status = 'ISSUED') AS "serviceDisIssued"
        FROM accounting_records a JOIN customs_declarations d ON d.id = a.declaration_id
        JOIN shipments s ON s.id = d.shipment_id JOIN clients c ON c.id = a.client_id
        LEFT JOIN accounting_records v ON v.declaration_id = a.declaration_id AND v.kind = 'SERVICE'
        LEFT JOIN accounting_records g ON g.declaration_id = a.declaration_id AND g.kind = 'AGENCY'
        WHERE a.id = ${recordId}`,
  );
  if (!d) return recordId;
  if (thcOnly(lines)) {
    if (d.agencyId) return d.agencyTaken ? recordId : d.agencyId;
    // No agency row yet: opened when the THC was paid in a month before the declaration and
    // the services have no DIS out that may hold it.
    if (
      open &&
      d.kind === 'SERVICE' &&
      d.thcBilledApart &&
      !d.serviceDisIssued &&
      billedApart(d.declareDate, d.thcDate) &&
      d.thcDate < d.declareDate
    )
      return openAgencyLine(
        tx,
        d.clientId,
        { declarationId: d.declarationId, date: d.thcDate },
        req,
      );
    return recordId;
  }
  if (d.kind === 'SERVICE') return recordId;
  if (d.serviceId) return d.serviceTaken ? recordId : d.serviceId;
  return open
    ? insertLedger(tx, ledgerInputSchema.parse({ declarationId: d.declarationId }), req)
    : null;
}

/**
 * A THC-only record summary checked on the agency row: its total is the agency DIS (and the
 * THC cost), which takes a DIS number in its month's order. No tax invoice, no debit note.
 */
export async function agencySummaryToLedger(
  tx: Tx,
  agencyId: string,
  lines: SummaryLine[],
  req: Request,
): Promise<void> {
  const p = priced(lines);
  const total = toMoneyString(sumMoney(p.map((l) => lineAmount(l.qty, l.unitPrice))));
  const thc = toMoneyString(
    sumMoney(p.filter((l) => isThcLine(l.description)).map((l) => lineAmount(l.qty, l.unitPrice))),
  );
  const [before] = await tx
    .select()
    .from(accountingRecords)
    .where(eq(accountingRecords.id, agencyId));
  await tx
    .update(accountingRecords)
    .set({
      invRevenue: '0',
      thc,
      disTotal: total,
      dnTotal: '0',
      updatedById: req.auth?.userId ?? null,
    })
    .where(eq(accountingRecords.id, agencyId));
  await recompute(tx, agencyId);
  const [after] = await tx
    .select()
    .from(accountingRecords)
    .where(eq(accountingRecords.id, agencyId));
  await audit(
    tx,
    {
      action: 'UPDATE',
      entity: 'accounting_record',
      entityId: agencyId,
      before,
      after,
      reason: 'Invoice / THC record summary checked: billed on its own DIS',
    },
    req,
  );
  if (!before?.disNo) {
    await assignNumbers(tx, agencyId, req, ['DIS']);
    await resequence(tx, req);
  }
}
