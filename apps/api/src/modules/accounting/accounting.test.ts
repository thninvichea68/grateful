import request from 'supertest';
import ExcelJS from 'exceljs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { RoleCode } from '@gs/shared';
import { createApp } from '../../app';
import { db, pool } from '../../db/client';
import { exchangeRates } from '../../db/schema';
import { createUser, resetDb, seedBasics, TEST_PASSWORD, typedLines } from '../../test/helpers';

const app = createApp();
let b: Awaited<ReturnType<typeof seedBasics>>;
let tokens: Partial<Record<RoleCode, string>> = {};
async function as(role: RoleCode) {
  if (!tokens[role]) {
    await createUser(role);
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: `${role.toLowerCase()}@test.local`, password: TEST_PASSWORD });
    tokens[role] = res.body.accessToken as string;
  }
  return { Authorization: `Bearer ${tokens[role]}` };
}

/** Creates a shipment with one declaration and returns the declaration id. */
async function declaration(
  clientId: string,
  declareNo: string,
  declareDate: string,
  direction = 'EXPORT',
) {
  const res = await request(app)
    .post('/api/v1/shipments')
    .set(await as('ADMIN'))
    .send({
      clientId,
      direction,
      transportMode: 'SEA',
      loadType: 'FCL',
      clearancePortId: b.port.id,
      destinationCountryIso2: 'US',
      originCountryIso2: 'KH',
      hblNo: 'NON',
      eta: declareDate,
      containers: [{ containerNo: 'MRKU8974303', size: '40HQ' }],
      invoices: [
        {
          invoiceNo: `INV-${declareNo.replace(/\D/g, '')}`,
          lines: [{ pcs: 1000, ctns: '978', cbm: '45.5', grossWeightKg: '8800', fobUnitPrice: 2 }],
        },
      ],
      declarations: [{ declareNo, declareDate, portId: b.port.id }],
    });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.declarations[0].id as string;
}

// The accounting engine's own example row (I 122050, JR Apparel).
const I122050 = {
  clearFee: '982.45',
  thc: '355',
  otherPay: '0',
  invRevenue: '185',
  disTotal: '21.25',
  dnTotal: '1334',
};

beforeEach(async () => {
  await resetDb();
  tokens = {};
  b = await seedBasics();
  await db.insert(exchangeRates).values([
    { effectiveDate: '2026-08-01', usdToKhr: '4030' },
    { effectiveDate: '2026-09-01', usdToKhr: '4041' },
  ]);
});
afterAll(async () => {
  await pool.end();
});

describe('monthly ledger', () => {
  it('computes invoice date, rate, commission, VAT and net profit on the server', async () => {
    const declId = await declaration(b.jr.id, 'I 122050', '2026-08-21'); // a Friday
    const res = await request(app)
      .post('/api/v1/accounting/ledger')
      .set(await as('ACCOUNTANT'))
      .send({ declarationId: declId, ...I122050 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      declareNo: 'I 122050',
      clientCode: 'JR',
      invDate: '2026-08-24',
      exchangeRate: '4030.0000',
      commission: '0.00',
      vat: '18.50',
      netProfit: '202.80',
      cheaStatus: 'UNPAID',
      documents: [],
    });
  });

  it('uses the client commission (JYX $50) and recalculates on edit', async () => {
    const declId = await declaration(b.jyx.id, 'I 95925', '2026-09-02');
    const h = await as('ACCOUNTANT');
    const created = (
      await request(app).post('/api/v1/accounting/ledger').set(h).send({
        declarationId: declId,
        clearFee: '285.53',
        invRevenue: '150',
        disTotal: '190.53',
        dnTotal: '347.11',
      })
    ).body;
    expect(created).toMatchObject({
      commission: '50.00',
      netProfit: '352.11',
      exchangeRate: '4041.0000',
      invDate: '2026-09-03',
    });
    const upd = await request(app)
      .patch(`/api/v1/accounting/ledger/${created.id}`)
      .set(h)
      .send({ otherPay: '12.50', commission: '0', cheaStatus: 'PAID' });
    expect(upd.body).toMatchObject({
      otherPay: '12.50',
      commission: '0.00',
      netProfit: '389.61',
      cheaStatus: 'PAID',
    });
    const reset = await request(app)
      .patch(`/api/v1/accounting/ledger/${created.id}`)
      .set(h)
      .send({ commission: null });
    expect(reset.body).toMatchObject({ commission: '50.00', netProfit: '339.61' });
  });

  it('one ledger row per declaration; the picker hides used declarations', async () => {
    const h = await as('ACCOUNTANT');
    const declId = await declaration(b.jr.id, 'I 1', '2026-08-03');
    await declaration(b.jr.id, 'I 2', '2026-08-04');
    await request(app).post('/api/v1/accounting/ledger').set(h).send({ declarationId: declId });
    const dup = await request(app)
      .post('/api/v1/accounting/ledger')
      .set(h)
      .send({ declarationId: declId });
    expect(dup.status).toBe(409);
    const opts = await request(app).get('/api/v1/accounting/declarations').set(h);
    expect(opts.body.map((o: { declareNo: string }) => o.declareNo)).toEqual(['I 2']);
  });

  it('lists a month with totals and exports it', async () => {
    const h = await as('ACCOUNTANT');
    await request(app)
      .post('/api/v1/accounting/ledger')
      .set(h)
      .send({ declarationId: await declaration(b.jr.id, 'I 122050', '2026-08-21'), ...I122050 });
    await request(app)
      .post('/api/v1/accounting/ledger')
      .set(h)
      .send({ declarationId: await declaration(b.jyx.id, 'I 7', '2026-09-10'), invRevenue: '100' });
    const aug = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ month: '2026-08' })
      .set(h);
    expect(aug.body.meta.total).toBe(1);
    expect(aug.body.totals).toMatchObject({
      rows: 1,
      netProfit: '202.80',
      invRevenue: '185.00',
      unpaid: 1,
    });
    const xlsx = await request(app)
      .get('/api/v1/accounting/ledger/export.xlsx')
      .query({ month: '2026-08' })
      .set(h)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-disposition']).toContain('monthly-ledger-2026-08');
    // A month is laid out as the accounts' LIST I & E sheet: sheet "08", header on row 2.
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(xlsx.body as ArrayBuffer);
    const ws = book.getWorksheet('08')!;
    expect(ws.getCell('E1').value).toBe('REVENUE & EXPENSE — AUGUST 2026');
    expect(['A2', 'E2', 'H2', 'N2', 'S2', 'T2', 'V2'].map((a) => ws.getCell(a).value)).toEqual([
      'CHEA\nPAYMENT',
      'DECLARE/ INV F.W NO',
      'INV',
      'CLEAR\nFEE',
      'REIM',
      'VAT 10%',
      'NET \nPROFIT',
    ]);
    expect(ws.getCell('A3').value).toBe('NOT YET');
    expect(ws.getCell('E3').value).toBe('I 122050');
    expect(ws.getCell('V3').value).toMatchObject({ result: 202.8 });
    expect(ws.getCell('E4').value).toBe('TOTAL:');
    expect(ws.getCell('V4').value).toMatchObject({ formula: 'SUBTOTAL(9,V3:V3)', result: 202.8 });

    // Whole year: both months together; another year has nothing.
    const y2026 = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ year: '2026' })
      .set(h);
    expect(y2026.body.meta.total).toBe(2);
    expect(y2026.body.totals.rows).toBe(2);
    const y2025 = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ year: '2025' })
      .set(h);
    expect(y2025.body.meta.total).toBe(0);
    // A month wins over a year when both are sent.
    const both = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ year: '2026', month: '2026-08' })
      .set(h);
    expect(both.body.meta.total).toBe(1);
    const yx = await request(app)
      .get('/api/v1/accounting/ledger/export.xlsx')
      .query({ year: '2026' })
      .set(h);
    expect(yx.headers['content-disposition']).toContain('yearly-ledger-2026');

    // Header filters, Excel style: the totals follow them; a column's values come from the others.
    const values = (column: string, filters?: object) =>
      request(app)
        .get('/api/v1/accounting/ledger/values')
        .query({ year: '2026', column, ...(filters ? { filters: JSON.stringify(filters) } : {}) })
        .set(h);
    expect((await values('client')).body).toEqual(['JR', 'JYX']);
    expect((await values('client', { declareNo: ['I 7'] })).body).toEqual(['JYX']);
    const jyx = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ year: '2026', filters: JSON.stringify({ client: ['JYX'] }) })
      .set(h);
    expect(jyx.body.meta.total).toBe(1);
    expect(jyx.body.totals).toMatchObject({ rows: 1, invRevenue: '100.00' });
    const byProfit = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ year: '2026', sort: '-netProfit' })
      .set(h);
    expect(byProfit.body.data.map((r: { clientCode: string }) => r.clientCode)).toEqual([
      'JR',
      'JYX',
    ]);
    expect((await values('nope')).status).toBe(400);
    for (const column of [
      'chea',
      'portNo',
      'portCode',
      'portName',
      'declareNo',
      'declareDate',
      'client',
      'inv',
      'dis',
      'dn',
      'invDate',
      'exchangeRate',
      'weekday',
      'clearFee',
      'thc',
      'otherPay',
      'commission',
      'invRevenue',
      'disTotal',
      'vat',
      'dnTotal',
      'netProfit',
      'mark',
    ]) {
      const vs = await values(column);
      expect(vs.status, column).toBe(200);
      const kept = await request(app)
        .get('/api/v1/accounting/ledger')
        .query({ year: '2026', filters: JSON.stringify({ [column]: vs.body }), sort: column })
        .set(h);
      expect(kept.body.meta.total, column).toBe(2);
    }
  });

  it('roles: operators cannot see accounting; viewers can read but not write', async () => {
    expect(
      (
        await request(app)
          .get('/api/v1/accounting/ledger')
          .set(await as('OPERATOR'))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get('/api/v1/accounting/ledger')
          .set(await as('VIEWER'))
      ).status,
    ).toBe(200);
    const declId = await declaration(b.jr.id, 'I 3', '2026-08-05');
    expect(
      (
        await request(app)
          .post('/api/v1/accounting/ledger')
          .set(await as('VIEWER'))
          .send({ declarationId: declId })
      ).status,
    ).toBe(403);
  });
});

describe('clear fee payments to the broker', () => {
  const URL = '/api/v1/accounting/clear-fee-payments';

  it("pays a month's clear fee in parts and shows the balance (negative = overpaid)", async () => {
    const h = await as('ACCOUNTANT');
    for (const [no, date, fee] of [
      ['I 1', '2026-09-02', '600.25'],
      ['I 2', '2026-09-03', '400'],
    ] as const)
      await request(app)
        .post('/api/v1/accounting/ledger')
        .set(h)
        .send({ declarationId: await declaration(b.jr.id, no, date), clearFee: fee });

    const empty = await request(app).get(URL).query({ month: '2026-09' }).set(h);
    expect(empty.body).toMatchObject({ clearFee: '1000.25', paid: '0.00', balance: '1000.25' });
    expect(empty.body.payments).toEqual([]);

    // Entered out of order: listed by pay date.
    await request(app).post(URL).set(h).send({
      month: '2026-09',
      paidOn: '2026-10-08',
      amount: '600',
      remark: 'Paid for next month',
    });
    const res = await request(app)
      .post(URL)
      .set(h)
      .send({ month: '2026-09', paidOn: '2026-09-20', amount: '1,000.25' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ clearFee: '1000.25', paid: '1600.25', balance: '-600.00' });
    expect(res.body.payments.map((p: { paidOn: string }) => p.paidOn)).toEqual([
      '2026-09-20',
      '2026-10-08',
    ]);
    expect(res.body.payments[1]).toMatchObject({ amount: '600.00', remark: 'Paid for next month' });

    // Another month is untouched.
    const oct = await request(app).get(URL).query({ month: '2026-10' }).set(h);
    expect(oct.body).toMatchObject({ clearFee: '0.00', paid: '0.00', payments: [] });

    const id = res.body.payments[1].id as string;
    expect(
      (await request(app).patch(`${URL}/${id}`).set(h).send({ amount: '0', remark: null })).status,
    ).toBe(400);
    await request(app).patch(`${URL}/${id}`).set(h).send({ amount: '500', remark: null });
    await request(app).delete(`${URL}/${res.body.payments[0].id}`).set(h);
    const after = await request(app).get(URL).query({ month: '2026-09' }).set(h);
    expect(after.body).toMatchObject({ paid: '500.00', balance: '500.25' });
    expect(after.body.payments).toEqual([
      expect.objectContaining({ paidOn: '2026-10-08', amount: '500.00', remark: null }),
    ]);
  });

  it('carries an overpayment forward from months before payment tracking', async () => {
    const h = await as('ACCOUNTANT');
    for (const [no, date, fee] of [
      ['I 21', '2026-08-04', '900'],
      ['I 22', '2026-09-07', '1200'],
    ] as const)
      await request(app)
        .post('/api/v1/accounting/ledger')
        .set(h)
        .send({ declarationId: await declaration(b.jr.id, no, date), clearFee: fee });
    for (const month of ['2026-08', '2026-09'])
      await request(app)
        .post(URL)
        .set(h)
        .send({ month, paidOn: `${month}-28`, amount: '1000' });

    const aug = await request(app).get(URL).query({ month: '2026-08' }).set(h);
    expect(aug.body).toMatchObject({ carriedIn: '0.00', balance: '-100.00' });
    const sep = await request(app).get(URL).query({ month: '2026-09' }).set(h);
    expect(sep.body).toMatchObject({ carriedIn: '100.00', balance: '100.00' });

    // Payments settle an older month (Paid) but leave an uncovered one as imported.
    const status = async (month: string) =>
      (await request(app).get('/api/v1/accounting/ledger').query({ month }).set(h)).body.data.map(
        (r: { cheaStatus: string }) => r.cheaStatus,
      );
    expect(await status('2026-08')).toEqual(['PAID']);
    expect(await status('2026-09')).toEqual(['UNPAID']);
    await request(app)
      .post(URL)
      .set(h)
      .send({ month: '2026-09', paidOn: '2026-10-30', amount: '100' });
    expect(await status('2026-09')).toEqual(['PAID']);
  });

  it('never counts a row with no clear fee as unpaid', async () => {
    const h = await as('ACCOUNTANT');
    for (const [no, fee] of [
      ['I 31', '0'],
      ['I 32', '250'],
    ] as const)
      await request(app)
        .post('/api/v1/accounting/ledger')
        .set(h)
        .send({ declarationId: await declaration(b.jr.id, no, '2026-12-03'), clearFee: fee });
    const res = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ month: '2026-12', cheaStatus: 'UNPAID' })
      .set(h);
    expect(res.body.totals.unpaid).toBe(1);
    expect(res.body.data.map((r: { clearFee: string }) => Number(r.clearFee))).toEqual([250]);
    const all = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ month: '2026-12' })
      .set(h);
    expect(
      all.body.data.map((r: { clearFee: string; cheaStatus: string }) => [
        Number(r.clearFee),
        r.cheaStatus,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [0, 'NA'],
        [250, 'UNPAID'],
      ]),
    );
  });

  it('marks a month Paid once its payments (plus earlier overpayment) cover its clear fee', async () => {
    const h = await as('ACCOUNTANT');
    for (const [no, date, fee] of [
      ['I 11', '2026-10-02', '300'],
      ['I 12', '2026-10-05', '200'],
      ['I 13', '2026-11-03', '400'],
    ] as const)
      await request(app)
        .post('/api/v1/accounting/ledger')
        .set(h)
        .send({ declarationId: await declaration(b.jr.id, no, date), clearFee: fee });
    const status = async (month: string) => {
      const res = await request(app).get('/api/v1/accounting/ledger').query({ month }).set(h);
      return {
        rows: res.body.data.map((r: { cheaStatus: string }) => r.cheaStatus),
        unpaid: res.body.totals.unpaid,
      };
    };
    expect(await status('2026-10')).toEqual({ rows: ['UNPAID', 'UNPAID'], unpaid: 2 });

    // Paid in two parts; the second overpays by 150, which is deducted from November.
    await request(app)
      .post(URL)
      .set(h)
      .send({ month: '2026-10', paidOn: '2026-10-20', amount: '250' });
    expect((await status('2026-10')).unpaid).toBe(2);
    await request(app)
      .post(URL)
      .set(h)
      .send({ month: '2026-10', paidOn: '2026-11-02', amount: '400' });
    expect(await status('2026-10')).toEqual({ rows: ['PAID', 'PAID'], unpaid: 0 });

    const nov = await request(app).get(URL).query({ month: '2026-11' }).set(h);
    expect(nov.body).toMatchObject({ carriedIn: '150.00', balance: '250.00' });
    await request(app)
      .post(URL)
      .set(h)
      .send({ month: '2026-11', paidOn: '2026-12-01', amount: '250' });
    expect(await status('2026-11')).toEqual({ rows: ['PAID'], unpaid: 0 });
    const unpaidOnly = await request(app)
      .get('/api/v1/accounting/ledger')
      .query({ month: '2026-11', cheaStatus: 'UNPAID' })
      .set(h);
    expect(unpaidOnly.body.data).toEqual([]);
  });

  it('needs accounting:write to record a payment', async () => {
    const res = await request(app)
      .post(URL)
      .set(await as('VIEWER'))
      .send({ month: '2026-09', paidOn: '2026-09-20', amount: '100' });
    expect(res.status).toBe(403);
    expect(
      (
        await request(app)
          .get(URL)
          .query({ month: '2026-09' })
          .set(await as('VIEWER'))
      ).status,
    ).toBe(200);
  });
});

describe('billing documents', () => {
  /** The ledger row with the example amounts, approved in Broker Payments (so it has numbers). */
  async function ledgerRow(clientId = b.jr.id, declareNo = 'I 122050', date = '2026-08-21') {
    const h = await as('ACCOUNTANT');
    const declarationId = await declaration(clientId, declareNo, date);
    const res = await request(app)
      .post('/api/v1/accounting/ledger')
      .set(h)
      .send({ declarationId, ...I122050 });
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/credit-notes/prefill')
        .query({ declarationId })
        .set(h)
    ).body;
    const cn = await request(app)
      .post('/api/v1/accounting/docs/credit-notes')
      .set(h)
      .send({ ...pre, lines: [{ ...pre.lines[0], unitPrice: I122050.clearFee }] });
    await request(app).post(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/issue`).set(h);
    await request(app)
      .patch(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/review`)
      .set(h)
      .send({ reviewStatus: 'CHECKED' })
      .expect(200);
    return res.body as { id: string };
  }

  it('a corrected exchange rate refreshes the ledger entry and documents dated under it', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/tax-invoices/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const inv = await request(app).post('/api/v1/accounting/docs/tax-invoices').set(h).send(pre);
    expect(inv.body.header.exchangeRate).toBe('4030.0000');
    // Any signed-in user reads the rate of a date (the editor's rate follows its date).
    expect(
      (await request(app).get('/api/v1/meta/exchange-rate').query({ date: '2026-08-24' }).set(h))
        .body,
    ).toEqual({ date: '2026-08-24', usdToKhr: '4030.0000' });

    const admin = await as('ADMIN');
    await request(app)
      .post('/api/v1/settings/exchange-rates')
      .set(admin)
      .send({ effectiveDate: '2026-08-01', usdToKhr: '4100' })
      .expect(201);
    const doc = (
      await request(app).get(`/api/v1/accounting/docs/tax-invoices/${inv.body.id}`).set(h)
    ).body;
    expect(doc.header.exchangeRate).toBe('4100.0000');
    expect(doc.totals.totalKhr).toBe('834350'); // 203.50 × 4100
    const rateOf = async () =>
      (
        await pool.query<{ r: string }>(
          'SELECT exchange_rate::text AS r FROM accounting_records WHERE id = $1',
          [rec.id],
        )
      ).rows[0]!.r;
    expect(await rateOf()).toBe('4100.0000');
    // A rate dated after it (September) leaves it alone.
    await request(app)
      .post('/api/v1/settings/exchange-rates')
      .set(admin)
      .send({ effectiveDate: '2026-09-01', usdToKhr: '4200' })
      .expect(201);
    expect(await rateOf()).toBe('4100.0000');
  });

  it('tax invoice: prefill → create (GS26-001, VAT and KHR) → issue syncs the ledger → void reverses it', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/tax-invoices/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    expect(pre).toMatchObject({
      invoiceDate: '2026-08-24',
      exchangeRate: '4030.0000',
      containerNo: 'MRKU8974303',
      pkgs: '978',
      pkgsUnit: 'CTNS',
      grossWeightKg: '8800',
      volumeCbm: '45.5',
      pod: 'UNITED STATES',
    });
    expect(pre.lines[0]).toMatchObject({
      description: expect.stringContaining('EXPORT PROCESSING FEE'),
      unitPrice: '185',
    });

    const created = await request(app)
      .post('/api/v1/accounting/docs/tax-invoices')
      .set(h)
      .send(pre);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      number: 'GS26-001',
      status: 'DRAFT',
      declareNo: 'I 122050',
    });
    expect(created.body.totals).toEqual({
      subtotal: '185.00',
      vat: '18.50',
      total: '203.50',
      subtotalKhr: '745550',
      vatKhr: '74555',
      totalKhr: '820105',
    });
    expect(created.body.lines[0]).toMatchObject({
      subtotal: '185.00',
      vat: '18.50',
      amount: '203.50',
    });
    // The shipment's mode rides along for printing (by air the volume prints "NON").
    expect(created.body.header.transportMode).toBe('SEA');
    const shipMode = (mode: string) =>
      pool.query(
        `UPDATE shipments SET transport_mode = $1 WHERE id = (SELECT d.shipment_id FROM accounting_records a
           JOIN customs_declarations d ON d.id = a.declaration_id WHERE a.id = $2)`,
        [mode, rec.id],
      );
    await shipMode('AIR');
    expect(
      (await request(app).get(`/api/v1/accounting/docs/tax-invoices/${created.body.id}`).set(h))
        .body.header.transportMode,
    ).toBe('AIR');
    await shipMode('SEA');

    // Change the fee while still a draft; then issue.
    const id = created.body.id;
    await request(app)
      .put(`/api/v1/accounting/docs/tax-invoices/${id}`)
      .set(h)
      .send({ ...pre, lines: [{ ...pre.lines[0], unitPrice: '200' }] });
    const issued = await request(app)
      .post(`/api/v1/accounting/docs/tax-invoices/${id}/issue`)
      .set(h);
    expect(issued.body).toMatchObject({ status: 'ISSUED', number: 'GS26-001' });
    let led = (await request(app).get(`/api/v1/accounting/ledger/${rec.id}`).set(h)).body;
    expect(led).toMatchObject({
      invNo: 'GS26-001',
      invRevenue: '200.00',
      vat: '20.00',
      netProfit: '217.80',
    });
    expect(led.documents).toContainEqual({
      type: 'tax-invoices',
      id,
      number: 'GS26-001',
      status: 'ISSUED',
    });

    // Issued, it can still be fixed: it stays issued with its number, and the ledger follows.
    const edited = await request(app)
      .put(`/api/v1/accounting/docs/tax-invoices/${id}`)
      .set(h)
      .send({ ...pre, invoiceNo: 'GS26-999', lines: [{ ...pre.lines[0], unitPrice: '210' }] });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ status: 'ISSUED', number: 'GS26-001' });
    expect(
      (await request(app).get(`/api/v1/accounting/ledger/${rec.id}`).set(h)).body,
    ).toMatchObject({ invNo: 'GS26-001', invRevenue: '210.00' });
    await request(app)
      .put(`/api/v1/accounting/docs/tax-invoices/${id}`)
      .set(h)
      .send({ ...pre, lines: [{ ...pre.lines[0], unitPrice: '200' }] });
    expect(
      (await request(app).delete(`/api/v1/accounting/docs/tax-invoices/${id}`).set(h)).status,
    ).toBe(409);
    expect((await request(app).delete(`/api/v1/accounting/ledger/${rec.id}`).set(h)).status).toBe(
      409,
    );

    const voided = await request(app)
      .post(`/api/v1/accounting/docs/tax-invoices/${id}/void`)
      .set(h)
      .send({ reason: 'Wrong customer' });
    expect(voided.body.status).toBe('VOID');
    led = (await request(app).get(`/api/v1/accounting/ledger/${rec.id}`).set(h)).body;
    // A cancelled number is never reused: the shipment takes the next one.
    expect(led).toMatchObject({ invNo: 'GS26-002', invRevenue: '0.00', netProfit: '17.80' });
    // A cancelled invoice stays on record with its number.
    expect(
      (await request(app).delete(`/api/v1/accounting/docs/tax-invoices/${id}`).set(h)).status,
    ).toBe(409);

    const next = await request(app).post('/api/v1/accounting/docs/tax-invoices').set(h).send(pre);
    expect(next.body.number).toBe('GS26-002');
  });

  it('a tax invoice can carry a tax of its own (ពន្ធកាត់ទុក 15%) in place of VAT', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow(); // invoice date 2026-08-24, VAT 10%
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/tax-invoices/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const created = await request(app)
      .post('/api/v1/accounting/docs/tax-invoices')
      .set(h)
      .send({ ...pre, taxNameKm: 'ពន្ធកាត់ទុក', taxNameEn: 'WHT', taxPercent: '15' });
    expect(created.status).toBe(201);
    expect(created.body.header).toMatchObject({
      taxNameKm: 'ពន្ធកាត់ទុក',
      taxNameEn: 'WHT',
      taxPercent: '15.00',
      vatRate: '15.00',
    });
    expect(created.body.totals).toMatchObject({
      subtotal: '185.00',
      vat: '27.75',
      total: '212.75',
    });
    expect(created.body.lines[0]).toMatchObject({ vat: '27.75', amount: '212.75' });

    // Taken off again: back to the VAT of the invoice date.
    const back = await request(app)
      .put(`/api/v1/accounting/docs/tax-invoices/${created.body.id}`)
      .set(h)
      .send({ ...pre, taxNameKm: '', taxNameEn: '', taxPercent: '' });
    expect(back.status).toBe(200);
    expect(back.body.header).toMatchObject({ taxNameKm: null, taxPercent: null, vatRate: '10.00' });
    expect(back.body.totals).toMatchObject({ vat: '18.50', total: '203.50' });
  });

  it('a new VAT rate in Settings applies to documents made from then on, never to ones already made', async () => {
    const h = await as('ACCOUNTANT');
    const before = await ledgerRow(); // invoice date 2026-08-24, made at the standard 10%
    expect(
      (await request(app).get(`/api/v1/accounting/ledger/${before.id}`).set(h)).body,
    ).toMatchObject({ vatRate: '10.00', vat: '18.50' });

    // Only an admin (settings:manage) changes it; everyone signed in can read it.
    await request(app)
      .post('/api/v1/settings/vat-rates')
      .set(h)
      .send({ effectiveDate: '2026-08-01', percent: 12 })
      .expect(403);
    const added = await request(app)
      .post('/api/v1/settings/vat-rates')
      .set(await as('ADMIN'))
      .send({ effectiveDate: '2026-08-01', percent: 12, note: 'Prakas 123' });
    expect(added.status).toBe(201);
    await request(app)
      .post('/api/v1/settings/vat-rates')
      .set(await as('ADMIN'))
      .send({ effectiveDate: '2026-08-01', percent: 11 })
      .expect(409);
    expect(
      (
        await request(app)
          .get('/api/v1/meta/vat-rates')
          .set(await as('VIEWER'))
      ).body,
    ).toEqual([
      { id: added.body.id, effectiveDate: '2026-08-01', percent: '12.00', note: 'Prakas 123' },
    ]);

    // The row made before keeps its 10%, even when edited later.
    const edited = await request(app)
      .patch(`/api/v1/accounting/ledger/${before.id}`)
      .set(h)
      .send({ invRevenue: '200' });
    expect(edited.body).toMatchObject({ vatRate: '10.00', vat: '20.00' });

    // A shipment made now takes 12% everywhere: ledger, tax invoice, record summary.
    const after = await ledgerRow(b.jr.id, 'I 122051', '2026-08-21');
    expect(
      (await request(app).get(`/api/v1/accounting/ledger/${after.id}`).set(h)).body,
    ).toMatchObject({ vatRate: '12.00', vat: '22.20' });
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/tax-invoices/prefill')
        .query({ recordId: after.id })
        .set(h)
    ).body;
    expect(pre.vatRate).toBe('12.00');
    const inv = await request(app).post('/api/v1/accounting/docs/tax-invoices').set(h).send(pre);
    expect(inv.body.header.vatRate).toBe('12.00');
    expect(inv.body.totals).toMatchObject({ subtotal: '185.00', vat: '22.20', total: '207.20' });
    expect(inv.body.lines[0]).toMatchObject({ vat: '22.20', amount: '207.20' });

    const rs = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ recordId: after.id })
        .set(h)
    ).body;
    expect(rs.vatRate).toBe('12.00');
    expect(rs.lines[0]).toMatchObject({ mark: 'VAT 12%', unitPrice: '185' });
    const summary = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      // A stale "VAT 10%" Mark from the browser follows the summary's percent.
      .send(typedLines({ ...rs, lines: [{ ...rs.lines[0], mark: 'VAT 10%' }] }));
    expect(summary.status).toBe(201);
    expect(summary.body.lines[0]).toMatchObject({ mark: 'VAT 12%', subtotal: '207.20' });
    expect(summary.body.totals.total).toBe('207.20');

    // Removing the rate changes nothing already made.
    await request(app)
      .delete(`/api/v1/settings/vat-rates/${added.body.id}`)
      .set(await as('ADMIN'))
      .expect(204);
    expect(
      (await request(app).get(`/api/v1/accounting/docs/tax-invoices/${inv.body.id}`).set(h)).body
        .totals.vat,
    ).toBe('22.20');
  });

  it('keeps decimals the prototype dropped (18.75 is not 18)', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/disbursements/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const res = await request(app)
      .post('/api/v1/accounting/docs/disbursements')
      .set(h)
      .send({
        ...pre,
        lines: [
          { description: 'CUSTOMS PROCESSING FEE', qty: 1, unitPrice: '18.75' },
          { description: 'LOLO', qty: '2', unitPrice: '1.25' },
        ],
      });
    expect(res.body).toMatchObject({ number: 'DIS001' });
    expect(res.body.totals).toMatchObject({ total: '21.25', vat: '0.00', totalKhr: '85638' });
  });

  it('a disbursement lists the HBL / THC fee first, then the customs processing fee', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/disbursements/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const order = async (id: string) =>
      (await request(app).get(`/api/v1/accounting/docs/disbursements/${id}`).set(h)).body.lines.map(
        (l: { description: string }) => l.description,
      );
    const res = await request(app)
      .post('/api/v1/accounting/docs/disbursements')
      .set(h)
      .send({
        ...pre,
        lines: [
          { description: 'LOLO AT PORT', qty: 1, unitPrice: '77' },
          { description: 'CUSTOMS PROCESSING FEE', qty: 1, unitPrice: '21.25' },
          { description: 'HBL FEE', qty: 1, unitPrice: '539' },
        ],
      })
      .expect(201);
    expect(await order(res.body.id)).toEqual(['HBL FEE', 'CUSTOMS PROCESSING FEE', 'LOLO AT PORT']);
    await request(app)
      .put(`/api/v1/accounting/docs/disbursements/${res.body.id}`)
      .set(h)
      .send({
        ...pre,
        lines: [
          { description: 'CUSTOMS PROCESSING FEE', qty: 1, unitPrice: '21.25' },
          { description: 'STORAGE', qty: 1, unitPrice: '5' },
          { description: 'THC FEE', qty: 1, unitPrice: '120' },
          { description: 'LOLO AT PORT', qty: 1, unitPrice: '77' },
        ],
      })
      .expect(200);
    expect(await order(res.body.id)).toEqual([
      'THC FEE',
      'CUSTOMS PROCESSING FEE',
      'STORAGE',
      'LOLO AT PORT',
    ]);
  });

  it("a shipment's tax invoice, DIS and debit note follow each other's details", async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const make = async (type: string) => {
      const pre = (
        await request(app)
          .get(`/api/v1/accounting/docs/${type}/prefill`)
          .query({ recordId: rec.id })
          .set(h)
      ).body;
      const res = await request(app).post(`/api/v1/accounting/docs/${type}`).set(h).send(pre);
      expect(res.status).toBe(201);
      return { id: res.body.id as string, pre };
    };
    const inv = await make('tax-invoices');
    const dis = await make('disbursements');
    const dn = await make('debit-notes');
    await request(app)
      .put(`/api/v1/accounting/docs/tax-invoices/${inv.id}`)
      .set(h)
      .send({
        ...inv.pre,
        customerNameEn: 'JR APPAREL (FIXED) CO., LTD',
        grossWeightKg: '3569.58',
        pol: 'CHINA',
      })
      .expect(200);
    const get = async (type: string, id: string) =>
      (await request(app).get(`/api/v1/accounting/docs/${type}/${id}`).set(h)).body.header;
    expect(await get('disbursements', dis.id)).toMatchObject({
      customerNameEn: 'JR APPAREL (FIXED) CO., LTD',
      pol: 'CHINA',
    });
    const dnHeader = await get('debit-notes', dn.id);
    expect(dnHeader).toMatchObject({ billTo: 'JR APPAREL (FIXED) CO., LTD', pol: 'CHINA' });
    expect(Number(dnHeader.grossWeightKg)).toBe(3569.58);

    // The other way too: a fix on the debit note reaches the tax invoice and the DIS.
    await request(app)
      .put(`/api/v1/accounting/docs/debit-notes/${dn.id}`)
      .set(h)
      .send({ ...dn.pre, ...dnHeader, billTo: 'JR APPAREL CO., LTD', hbl: 'HBL-777' })
      .expect(200);
    for (const [type, id] of [
      ['tax-invoices', inv.id],
      ['disbursements', dis.id],
    ] as const)
      expect(await get(type, id)).toMatchObject({
        customerNameEn: 'JR APPAREL CO., LTD',
        hbl: 'HBL-777',
        pol: 'CHINA',
      });
  });

  it("a shipment's bills always show its shipping plan's CBM", async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const make = async (type: string) => {
      const pre = (
        await request(app)
          .get(`/api/v1/accounting/docs/${type}/prefill`)
          .query({ recordId: rec.id })
          .set(h)
      ).body;
      const res = await request(app).post(`/api/v1/accounting/docs/${type}`).set(h).send(pre);
      expect(res.status).toBe(201);
      return { id: res.body.id as string, pre };
    };
    const header = async (type: string, id: string) =>
      (await request(app).get(`/api/v1/accounting/docs/${type}/${id}`).set(h)).body.header;
    const inv = await make('tax-invoices');
    const dis = await make('disbursements');
    // Typed on the bill: the plan's CBM (the invoice lines' 45.5) stays.
    await request(app)
      .put(`/api/v1/accounting/docs/tax-invoices/${inv.id}`)
      .set(h)
      .send({ ...inv.pre, volumeCbm: '12.43' })
      .expect(200);
    expect(Number((await header('tax-invoices', inv.id)).volumeCbm)).toBe(45.5);

    // A CBM typed on the shipping plan reaches its bills.
    const { rows } = await pool.query(
      `SELECT d.shipment_id AS id FROM accounting_records a JOIN customs_declarations d ON d.id = a.declaration_id WHERE a.id = $1`,
      [rec.id],
    );
    const admin = await as('ADMIN');
    const ship = (await request(app).get(`/api/v1/shipments/${rows[0].id}`).set(admin)).body;
    expect(ship.cbm).toBeNull();
    const { id: _id, reference: _r, clientCode: _c, clientName: _n, ...rest } = ship;
    const put = await request(app)
      .put(`/api/v1/shipments/${ship.id}`)
      .set(admin)
      .send({ ...rest, cbm: '61.5' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(Number((await header('tax-invoices', inv.id)).volumeCbm)).toBe(61.5);
    expect(Number((await header('disbursements', dis.id)).volumeCbm)).toBe(61.5);
    // New bills and the plan list take it too.
    const dnPre = (
      await request(app)
        .get('/api/v1/accounting/docs/debit-notes/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    expect(dnPre.volumeCbm).toBe('61.5');
    const list = await request(app).get('/api/v1/shipments').set(admin);
    expect(list.body.data.find((r: { id: string }) => r.id === ship.id).totals.cbm).toBe('61.500');
  });

  it('a debit note keeps its lines in the order given (its record summary order)', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/debit-notes/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const res = await request(app)
      .post('/api/v1/accounting/docs/debit-notes')
      .set(h)
      .send({
        ...pre,
        lines: [
          { description: 'TRUCKING', qty: 1, unitPrice: '150' },
          { description: 'Increase trucking fee(65%)', qty: 1, unitPrice: '97.5' },
          { description: 'document fee', qty: 1, unitPrice: '10' },
          { description: 'LOLO AT PORT', qty: 1, unitPrice: '77' },
          { description: 'EQMC FOR INV: JRA26061', qty: 1, unitPrice: '15' },
          { description: 'APPLY CO FOR INV: JRA26061', qty: 1, unitPrice: '25' },
        ],
      })
      .expect(201);
    const doc = await request(app).get(`/api/v1/accounting/docs/debit-notes/${res.body.id}`).set(h);
    // ...except the increase trucking fee, which is always the last line.
    expect(doc.body.lines.map((l: { description: string }) => l.description)).toEqual([
      'TRUCKING',
      'document fee',
      'LOLO AT PORT',
      'EQMC FOR INV: JRA26061',
      'APPLY CO FOR INV: JRA26061',
      'Increase trucking fee(65%)',
    ]);

    // An export's debit note starts with the trucking fee and the LOLO empty container, the
    // rest keep their order, and the increase trucking fee goes last.
    await db.execute(sql`UPDATE shipments SET direction = 'EXPORT' WHERE id = (
      SELECT d.shipment_id FROM accounting_records a
      JOIN customs_declarations d ON d.id = a.declaration_id WHERE a.id = ${rec.id})`);
    await request(app)
      .put(`/api/v1/accounting/docs/debit-notes/${res.body.id}`)
      .set(h)
      .send({
        ...pre,
        lines: [
          { description: 'HANDLING FEE', qty: 1, unitPrice: '35' },
          { description: 'LOLO EMPTY CONTAINER', qty: 1, unitPrice: '49.5' },
          { description: 'DOCUMENT FEE', qty: 1, unitPrice: '25' },
          { description: 'INCREASE TRUCKING FEE (65%)', qty: 1, unitPrice: '58.5' },
          { description: 'TRUCKING FEE', qty: 1, unitPrice: '260' },
          { description: 'TRUCKING TO SECOND PLACE', qty: 1, unitPrice: '60' },
        ],
      })
      .expect(200);
    const exp = await request(app).get(`/api/v1/accounting/docs/debit-notes/${res.body.id}`).set(h);
    expect(exp.body.lines.map((l: { description: string }) => l.description)).toEqual([
      'TRUCKING FEE',
      'LOLO EMPTY CONTAINER',
      'HANDLING FEE',
      'DOCUMENT FEE',
      'TRUCKING TO SECOND PLACE',
      'INCREASE TRUCKING FEE (65%)',
    ]);
  });

  it('debit notes take the ledger number (one per shipment); credit notes and record summaries prefill from the ledger', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const dnPre = (
      await request(app)
        .get('/api/v1/accounting/docs/debit-notes/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    expect(
      (await request(app).post('/api/v1/accounting/docs/debit-notes').set(h).send(dnPre)).body
        .number,
    ).toBe('JR2608001');
    expect(
      (await request(app).post('/api/v1/accounting/docs/debit-notes').set(h).send(dnPre)).status,
    ).toBe(409);

    const cnPre = (
      await request(app)
        .get('/api/v1/accounting/docs/credit-notes/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    // The broker's voucher bills Grateful Solutions, with the usual charges to price.
    expect(cnPre.billTo).toMatch(/GRATEFUL SOLUTIONS/);
    expect(cnPre.lines.map((l: { description: string }) => l.description)).toEqual([
      'EXPORT-CLEARANCE',
      'TRUCKING',
      'CUSTOMS ACC',
      'CUSTOM PROCESSING FEE',
      'LOLO',
    ]);
    const prices = ['115', '280', '10', '18.75', '62.70'];
    cnPre.lines.forEach((l: { unitPrice: string }, i: number) => (l.unitPrice = prices[i]!));
    const cn = await request(app).post('/api/v1/accounting/docs/credit-notes').set(h).send(cnPre);
    expect(cn.body).toMatchObject({ number: 'CN26-002' });
    expect(cn.body.totals.total).toBe('486.45');
    // Submitted, then checked: the total becomes the declaration's Clear Fee.
    await request(app)
      .post(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/issue`)
      .set(h)
      .expect(200);
    const fee = async () =>
      (await request(app).get(`/api/v1/accounting/ledger/${rec.id}`).set(h)).body.clearFee;
    expect(await fee()).toBe('982.45');
    await request(app)
      .patch(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/review`)
      .set(h)
      .send({ reviewStatus: 'CHECKED' })
      .expect(200);
    expect(await fee()).toBe('486.45');

    // Checked, so numbered: the shipment waits in the Record Summary picker until it has one.
    const waiting = async () =>
      (await request(app).get('/api/v1/accounting/eligible/record-summaries').set(h)).body.map(
        (r: { recordId: string }) => r.recordId,
      );
    expect(await waiting()).toContain(rec.id);
    const rsPre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      .send(typedLines(rsPre));
    expect(rs.status).toBe(201);
    // The standard export breakdown; the processing fee is the ledger's service fee + 10% VAT.
    expect(rs.body.lines[0]).toMatchObject({
      description: 'EXPORT PROCESSING FEE',
      unitPrice: '185.0000',
      subtotal: '203.50',
      mark: 'VAT 10%',
    });
    expect(rs.body.lines[1]).toMatchObject({ description: 'HBL FEE', unit: '40HQ' });
    // Per-set charges are billed by the SET whatever the container.
    expect(
      rs.body.lines.find((l: { description: string }) => l.description === 'DOCUMENT FEE').unit,
    ).toBe('SET');
    expect(rs.body.totals.total).toBe('203.50');
    expect(rs.body.header).toMatchObject({
      direction: 'EXPORT',
      loadType: 'FCL',
      declareNo: 'I 122050',
      containerSize: '40HQ',
    });
    expect(await waiting()).not.toContain(rec.id);
    const list = await request(app).get('/api/v1/accounting/docs/record-summaries').set(h);
    expect(list.body.data[0]).toMatchObject({
      direction: 'EXPORT',
      invNo: rs.body.header.invNo,
      dnNo: rs.body.header.dnNo,
      quantityText: rs.body.header.quantityText,
    });
    // INV / DIS / DN are the ledger's: a typed one is ignored, and a correction there shows.
    const ledgerInv = rs.body.header.invNo;
    expect(ledgerInv).toBeTruthy();
    await request(app)
      .put(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`)
      .set(h)
      .send(typedLines({ ...rsPre, invNo: 'TYPED-1', disNo: 'TYPED-2', dnNo: 'TYPED-3' }))
      .expect(200);
    const rsDoc = async () =>
      (await request(app).get(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`).set(h))
        .body;
    expect((await rsDoc()).header).toMatchObject({
      invNo: ledgerInv,
      disNo: rs.body.header.disNo,
      dnNo: rs.body.header.dnNo,
    });
    // By air there is no CBM: always "NON", whatever is typed.
    await request(app)
      .put(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`)
      .set(h)
      .send(typedLines({ ...rsPre, transportMode: 'AIR', loadType: 'NONE', cbm: '12.5' }))
      .expect(200);
    expect((await rsDoc()).header).toMatchObject({ transportMode: 'AIR', cbm: 'NON' });
    await request(app)
      .put(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`)
      .set(h)
      .send(typedLines(rsPre))
      .expect(200);
    await pool.query(`UPDATE accounting_records SET inv_no = 'GS26-999' WHERE id = $1`, [rec.id]);
    expect((await rsDoc()).header.invNo).toBe('GS26-999');
    expect(
      (await request(app).get('/api/v1/accounting/docs/record-summaries').set(h)).body.data[0]
        .invNo,
    ).toBe('GS26-999');
    // Credit-Noted-style filters: shipment, year, month of any year.
    const count = async (query: Record<string, string | number>) =>
      (await request(app).get('/api/v1/accounting/docs/record-summaries').query(query).set(h)).body
        .meta.total;
    const [y, m] = rs.body.date.split('-').map(Number);
    expect(await count({ direction: 'EXPORT', year: y, monthOfYear: m })).toBe(1);
    expect(await count({ direction: 'IMPORT' })).toBe(0);
    expect(await count({ year: y - 1 })).toBe(0);
    expect(await count({ monthOfYear: (m % 12) + 1 })).toBe(0);
  });

  it('a record summary line goes on its bill by its Mark; no Type is needed', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const line = (description: string, unitPrice: string, mark = '') => ({
      description,
      qty: '1',
      unit: 'SHIP',
      unitPrice,
      mark,
    });
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      .send({
        ...pre,
        lines: [
          line('EXPORT PROCESSING FEE', '100', 'VAT 10%'),
          line('CUSTOMS PROCESSING FEE', '40', 'Receipt'),
          line('TRUCKING FEE', '20'),
        ],
      })
      .expect(201);
    expect(rs.body.lines.map((l: { ledgerType: string | null }) => l.ledgerType)).toEqual([
      null,
      null,
      null,
    ]);
    await request(app)
      .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/issue`)
      .set(h)
      .expect(200);
    await request(app)
      .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/review`)
      .set(h)
      .send({ reviewStatus: 'CHECKED' })
      .expect(200);
    const led = (await request(app).get(`/api/v1/accounting/ledger/${rec.id}`).set(h)).body;
    expect(led).toMatchObject({ invRevenue: '100.00', disTotal: '40.00', dnTotal: '20.00' });
  });

  it('a record summary checked in Expense to Clients fills INV, THC, DIS and DN and decides them', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const line = (description: string, unitPrice: string, qty = '1', mark = '') => ({
      description,
      qty,
      unit: 'SHIP',
      unitPrice,
      mark,
    });
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      .send(
        typedLines({
          ...pre,
          lines: [
            line('EXPORT PROCESSING FEE', '100', '1', 'VAT 10%'),
            // Another service marked VAT: on the tax invoice too, VAT on top.
            line('CONSULTING FEE', '50', '1', 'VAT 10%'),
            line('CUSTOMS PROCESSING FEE', '20', '1', 'Receipt'),
            line('WAREHOUSE / STORAGE FEE', '10', '1', 'Receipt'),
            line('HBL FEE', '30', '1', 'Receipt'),
            line('LOLO AT PORT', '15', '1', 'Receipt'),
            line('TRUCKING FEE', '100', '2'),
            // A receipt, but billed on the debit note.
            line('LOLO EMPTY CONTAINER', '5', '1', 'Receipt'),
            line('SCAN FEE', '0', '1', 'Receipt'),
          ],
        }),
      )
      .expect(201);
    await request(app)
      .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/issue`)
      .set(h)
      .expect(200);
    const led = async () =>
      (await request(app).get(`/api/v1/accounting/ledger/${rec.id}`).set(h)).body;
    const review = (reviewStatus: string, message?: string) =>
      request(app)
        .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/review`)
        .set(h)
        .send({ reviewStatus, message });
    const before = await led();
    // Submitted: waiting in Expense to Clients, not in the ledger yet.
    const queue = async (review?: string) =>
      (
        await request(app)
          .get('/api/v1/accounting/record-summaries/review')
          .query(review ? { review } : {})
          .set(h)
      ).body;
    expect((await queue('UNCHECKED')).data.map((r: { id: string }) => r.id)).toContain(rs.body.id);
    // Excel-style header filters, as on Broker Payments.
    const rsGet = (path: string, query: object) =>
      request(app).get(`/api/v1/accounting/record-summaries/review${path}`).query(query).set(h);
    const no = rs.body.number as string;
    expect((await rsGet('/values', { column: 'number' })).body).toContain(no);
    expect((await rsGet('/values', { column: 'status' })).body).toEqual(['UNCHECKED']);
    expect((await rsGet('/values', { column: 'nope' })).status).toBe(400);
    const kept = (f: object) => rsGet('', { filters: JSON.stringify(f), sort: '-number' });
    const hit = (await kept({ number: [no] })).body;
    expect(hit.data.map((r: { id: string }) => r.id)).toEqual([rs.body.id]);
    expect(hit.counts.total).toBe(1);
    expect((await kept({ number: ['RS26-999'] })).body.counts.total).toBe(0);
    // The same on Operations' own Record Summary list; Status as that list shows it.
    const docsGet = (path: string, query: object) =>
      request(app).get(`/api/v1/accounting/docs/record-summaries${path}`).query(query).set(h);
    expect((await docsGet('/values', { column: 'number' })).body).toContain(no);
    expect((await docsGet('/values', { column: 'status' })).body).toContain('ISSUED');
    const own = async (f: object) =>
      (await docsGet('', { filters: JSON.stringify(f), sort: 'number', dir: 'desc' })).body.data;
    expect(
      (await own({ number: [no], status: ['ISSUED'] })).map((r: { id: string }) => r.id),
    ).toEqual([rs.body.id]);
    expect(await own({ number: [no], status: ['DRAFT'] })).toHaveLength(0);
    // Every column can be opened and sorted by.
    for (const column of [
      'client',
      'type',
      'declareNo',
      'date',
      'invNo',
      'quantity',
      'port',
      'freight',
      'total',
    ]) {
      expect((await rsGet('/values', { column })).status).toBe(200);
      expect((await rsGet('', { sort: column })).status).toBe(200);
      expect((await docsGet('/values', { column })).status).toBe(200);
      expect((await docsGet('', { sort: column, dir: 'asc' })).status).toBe(200);
    }
    expect((await led()).dnTotal).toBe(before.dnTotal);
    // Operations can't check their own summaries.
    expect(
      (
        await request(app)
          .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/review`)
          .set(await as('OPERATOR'))
          .send({ reviewStatus: 'CHECKED' })
      ).status,
    ).toBe(403);
    // Opened by accounting: Reviewed, still out of the ledger.
    await review('REVIEWED').expect(200);
    expect((await queue()).counts).toMatchObject({ unchecked: 0, reviewed: 1 });
    expect((await led()).dnTotal).toBe(before.dnTotal);
    await review('CHECKED').expect(200);
    expect((await queue()).counts).toMatchObject({ checked: 1, reviewed: 0 });
    // Opening it again keeps it Approved.
    await review('REVIEWED').expect(200);
    expect((await queue()).counts).toMatchObject({ checked: 1 });
    const after = await led();
    // INV = the lines marked VAT; DIS = the receipt lines; DN = the rest; THC = the HBL fee.
    expect(after).toMatchObject({
      invRevenue: '150.00',
      vat: '15.00',
      thc: '30.00',
      disTotal: '75.00',
      dnTotal: '205.00',
    });
    // Net profit = INV + REIM + DN − (Clear Fee + THC + CM + Other Pay).
    expect(Number(after.netProfit)).toBeCloseTo(
      150 +
        75 +
        205 -
        (Number(after.clearFee) + 30 + Number(after.commission) + Number(after.otherPay)),
      2,
    );

    // A new Disbursement / Debit Note for the shipment starts with the summary's lines.
    const prefillOf = async (type: string) =>
      (
        await request(app)
          .get(`/api/v1/accounting/docs/${type}/prefill`)
          .query({ recordId: rec.id })
          .set(h)
      ).body.lines.map((l: { description: string; unitPrice: string }) => [
        l.description,
        l.unitPrice,
      ]);
    expect(await prefillOf('tax-invoices')).toEqual([
      ['កំរៃសេវាបំពេញបែបបទនាំចេញ / EXPORT PROCESSING FEE', '100'],
      ['CONSULTING FEE', '50'],
    ]);
    expect(await prefillOf('disbursements')).toEqual([
      ['CUSTOMS PROCESSING FEE', '20'],
      ['WAREHOUSE / STORAGE FEE', '10'],
      ['HBL FEE', '30'],
      ['LOLO AT PORT', '15'],
    ]);
    expect(await prefillOf('debit-notes')).toEqual([
      ['TRUCKING FEE', '100'],
      ['LOLO EMPTY CONTAINER', '5'],
    ]);

    // Checking also made the shipment's drafts: tax invoice (the processing fee), DIS and DN.
    const drafts = async (table: string) =>
      (
        await pool.query(
          `SELECT id, status FROM ${table} WHERE accounting_record_id = $1 AND status <> 'VOID'`,
          [rec.id],
        )
      ).rows as { id: string; status: string }[];
    const [taxDraft] = await drafts('tax_invoices');
    expect(taxDraft).toMatchObject({ status: 'DRAFT' });
    expect((await drafts('disbursements')).length).toBe(1);
    expect((await drafts('debit_notes')).length).toBe(1);
    const tax = (
      await request(app).get(`/api/v1/accounting/docs/tax-invoices/${taxDraft!.id}`).set(h)
    ).body;
    expect(tax.lines.map((l: { unitPrice: string }) => Number(l.unitPrice))).toEqual([100, 50]);
    // Checking again doesn't make a second set.
    await review('UNCHECKED').expect(200);
    await review('CHECKED').expect(200);
    expect((await drafts('tax_invoices')).length).toBe(1);

    // Issuing the tax invoice now gives the ledger its number only; the amounts stay.
    await request(app)
      .post(`/api/v1/accounting/docs/tax-invoices/${tax.id}/issue`)
      .set(h)
      .expect(200);
    expect(await led()).toMatchObject({ invNo: tax.number, invRevenue: '150.00' });

    // Revised: back to Operations as a draft with the note; its amounts leave the ledger.
    await review('REVISED', 'THC should be 35').expect(200);
    const revised = (
      await request(app).get(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`).set(h)
    ).body;
    expect(revised.status).toBe('DRAFT');
    expect(revised.header).toMatchObject({
      reviewStatus: 'REVISED',
      reviewNote: 'THC should be 35',
    });
    expect(await led()).toMatchObject({ invRevenue: '150.00', thc: '0.00', dnTotal: '0.00' });
    await request(app)
      .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/issue`)
      .set(h)
      .expect(200);
    await review('CHECKED').expect(200);
    expect((await led()).invRevenue).toBe('150.00');

    // Cancelling the summary hands the amounts back to the issued documents.
    await request(app)
      .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/void`)
      .set(h)
      .send({ reason: 'Wrong lines' })
      .expect(200);
    expect(await led()).toMatchObject({
      invRevenue: '150.00',
      thc: '0.00',
      disTotal: '0.00',
      dnTotal: '0.00',
    });

    // A cancelled summary can then be deleted for good; the ledger stays as it is.
    await request(app)
      .delete(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`)
      .set(h)
      .expect(204);
    await request(app)
      .get(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`)
      .set(h)
      .expect(404);
    expect(await led()).toMatchObject({ invRevenue: '150.00', thc: '0.00', dnTotal: '0.00' });
  });

  it('a record summary can start from a shipment not declared yet, found by its reference', async () => {
    const h = await as('ACCOUNTANT');
    const ship = await request(app)
      .post('/api/v1/shipments')
      .set(await as('ADMIN'))
      .send({
        clientId: b.jr.id,
        direction: 'IMPORT',
        transportMode: 'SEA',
        loadType: 'FCL',
        clearancePortId: b.port.id,
        originCountryIso2: 'KH',
        hblNo: 'TBKKOS2610001',
        eta: '2026-11-10',
        containers: [{ containerNo: 'MRKU8974303', size: '40HQ' }],
        invoices: [
          {
            invoiceNo: 'INV-77',
            lines: [{ pcs: 10, ctns: '8', cbm: '3.5', grossWeightKg: '420' }],
          },
        ],
        declarations: [],
      });
    expect(ship.status, JSON.stringify(ship.body)).toBe(201);
    const picker = (await request(app).get('/api/v1/accounting/eligible/record-summaries').set(h))
      .body;
    const hit = picker.find(
      (e: { shipmentReference: string }) => e.shipmentReference === ship.body.reference,
    );
    expect(hit).toMatchObject({
      shipmentId: ship.body.id,
      declarationId: null,
      declareNo: null,
      hbl: 'TBKKOS2610001',
    });
    const pre = await request(app)
      .get('/api/v1/accounting/docs/record-summaries/prefill')
      .query({ shipmentId: ship.body.id })
      .set(h);
    expect(pre.status, JSON.stringify(pre.body)).toBe(200);
    // What was typed on the shipping plan; the declare no. comes later.
    expect(pre.body).toMatchObject({
      accountingRecordId: null,
      clientId: b.jr.id,
      shipmentReference: ship.body.reference,
      declareNo: null,
      direction: 'IMPORT',
      blNo: 'TBKKOS2610001',
      containerNo: 'MRKU8974303',
      grossWeightKg: '420',
      cbm: '3.5',
    });
    expect(pre.body.summaryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      .send(typedLines(pre.body))
      .expect(201);
  });

  it('a record summary starts from the shipping plan and joins the Monthly Ledger row later', async () => {
    const h = await as('ACCOUNTANT');
    const declarationId = await declaration(b.jr.id, 'I 149461', '2026-08-21', 'IMPORT');
    const picker = async () =>
      (await request(app).get('/api/v1/accounting/eligible/record-summaries').set(h)).body;
    // Not in the ledger yet, still listed.
    expect(await picker()).toContainEqual(
      expect.objectContaining({ declarationId, recordId: null, declareNo: 'I 149461' }),
    );
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ declarationId })
        .set(h)
    ).body;
    expect(pre).toMatchObject({
      accountingRecordId: null,
      clientId: b.jr.id,
      declareNo: 'I 149461',
      direction: 'IMPORT',
      containerNo: 'MRKU8974303',
      grossWeightKg: '8800',
    });
    expect(pre.summaryDate > '2026-08-21').toBe(true);
    // DECLARE DATE prints the shipping plan's date, not the summary's issue date.
    expect(pre.declareDate).toBe('2026-08-21');
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      .send(typedLines(pre))
      .expect(201);
    expect(rs.body.accountingRecordId).toBeNull();
    // A reference number, as a credit note's: RS + the summary date's year + a running number.
    expect(rs.body.number).toMatch(new RegExp(`^RS${String(pre.summaryDate).slice(2, 4)}-\\d{3}$`));
    const saved = await request(app)
      .get(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`)
      .set(h)
      .expect(200);
    expect(saved.body.number).toBe(rs.body.number);
    expect(saved.body.header.declareDate).toBe('2026-08-21');
    // Found by its number in the list.
    const found = await request(app)
      .get('/api/v1/accounting/docs/record-summaries')
      .query({ q: rs.body.number })
      .set(h)
      .expect(200);
    expect(found.body.data.map((d: { id: string }) => d.id)).toEqual([rs.body.id]);
    expect((await picker()).map((r: { declarationId: string }) => r.declarationId)).not.toContain(
      declarationId,
    );

    // The shipment reaches the ledger (here through its credit note): the summary joins the row
    // and shows its numbers once the credit note is checked.
    const cnPre = (
      await request(app)
        .get('/api/v1/accounting/docs/credit-notes/prefill')
        .query({ declarationId })
        .set(h)
    ).body;
    const cn = await request(app)
      .post('/api/v1/accounting/docs/credit-notes')
      .set(h)
      .send({ ...cnPre, lines: [{ ...cnPre.lines[0], unitPrice: '100' }] });
    await request(app).post(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/issue`).set(h);
    await request(app)
      .patch(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/review`)
      .set(h)
      .send({ reviewStatus: 'CHECKED' })
      .expect(200);
    const doc = (
      await request(app).get(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`).set(h)
    ).body;
    expect(doc.accountingRecordId).toBeTruthy();
    const led = (
      await request(app).get(`/api/v1/accounting/ledger/${doc.accountingRecordId}`).set(h)
    ).body;
    expect(led.disNo).toBeTruthy();
    expect(doc.header).toMatchObject({ invNo: led.invNo, disNo: led.disNo, dnNo: led.dnNo });
  });

  it('approving a record summary not in the ledger yet puts the shipment there', async () => {
    const h = await as('ACCOUNTANT');
    const declarationId = await declaration(b.jr.id, 'I 151809', '2026-08-21', 'IMPORT');
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ declarationId })
        .set(h)
    ).body;
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      .send(
        typedLines({
          ...pre,
          lines: [
            {
              description: 'IMPORT PROCESSING FEE',
              qty: '1',
              unit: 'SHIP',
              unitPrice: '100',
              mark: 'VAT 10%',
            },
          ],
        }),
      )
      .expect(201);
    await request(app)
      .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/issue`)
      .set(h)
      .expect(200);
    const checked = await request(app)
      .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/review`)
      .set(h)
      .send({ reviewStatus: 'CHECKED' });
    // Approved: numbered straight away, without waiting for its Credit Note, and the tax
    // invoice draft made. Only a processing fee, so no DIS or debit note and no DIS / DN number.
    expect(checked.body).toMatchObject({
      numbered: [{ declareNo: 'I 151809', numbers: [{ kind: 'INV' }] }],
      drafts: 1,
    });
    const summary = async () =>
      (await request(app).get(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`).set(h))
        .body;
    const recordId = (await summary()).accountingRecordId;
    expect(recordId).toBeTruthy();
    expect(
      (await request(app).get(`/api/v1/accounting/ledger/${recordId}`).set(h)).body,
    ).toMatchObject({ invRevenue: '100.00' });

    const invNo = (await summary()).header.invNo;
    expect(invNo).toMatch(/^GS26-/);

    // Its Credit Note checked later: the numbers and the one tax invoice stay as they are.
    const cnPre = (
      await request(app)
        .get('/api/v1/accounting/docs/credit-notes/prefill')
        .query({ declarationId })
        .set(h)
    ).body;
    const cn = await request(app)
      .post('/api/v1/accounting/docs/credit-notes')
      .set(h)
      .send({ ...cnPre, lines: [{ ...cnPre.lines[0], unitPrice: '100' }] });
    await request(app).post(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/issue`).set(h);
    await request(app)
      .patch(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/review`)
      .set(h)
      .send({ reviewStatus: 'CHECKED' })
      .expect(200);
    expect((await summary()).header.invNo).toBe(invNo);
    const invoices = (await request(app).get('/api/v1/accounting/docs/tax-invoices').set(h)).body;
    expect(invoices.data.map((d: { number: string }) => d.number)).toEqual([invNo]);
  });

  it('a record summary is approved without a declare no. and is billed in Invoice to Clients', async () => {
    const h = await as('ACCOUNTANT');
    const admin = await as('ADMIN');
    const plan = {
      clientId: b.jr.id,
      direction: 'IMPORT',
      transportMode: 'SEA',
      loadType: 'FCL',
      clearancePortId: b.port.id,
      originCountryIso2: 'KH',
      hblNo: 'TBKKOS2610077',
      eta: '2026-11-10',
      containers: [{ containerNo: 'MRKU8974377', size: '40HQ' }],
      invoices: [
        { invoiceNo: 'INV-78', lines: [{ pcs: 10, ctns: '8', cbm: '3.5', grossWeightKg: '420' }] },
      ],
    };
    const ship = await request(app)
      .post('/api/v1/shipments')
      .set(admin)
      .send({ ...plan, declarations: [] });
    expect(ship.status, JSON.stringify(ship.body)).toBe(201);
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ shipmentId: ship.body.id })
        .set(h)
    ).body;
    expect(pre.shipmentId).toBe(ship.body.id);
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      .send(
        typedLines({
          ...pre,
          summaryDate: '2026-11-26',
          lines: [
            {
              description: 'IMPORT PROCESSING FEE',
              qty: '1',
              unit: 'SHIP',
              unitPrice: '100',
              mark: 'VAT 10%',
            },
          ],
        }),
      )
      .expect(201);
    await request(app)
      .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/issue`)
      .set(h)
      .expect(200);

    // Approved on its date alone: the shipment's ledger row opens on a pending declaration,
    // takes its numbers and gets its drafts, so it is billed in Invoice to Clients.
    const checked = await request(app)
      .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/review`)
      .set(h)
      .send({ reviewStatus: 'CHECKED' });
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(checked.body).toMatchObject({
      numbered: [{ declareNo: ship.body.reference, numbers: [{ kind: 'INV' }] }],
      drafts: 1,
    });
    const summary = async () =>
      (await request(app).get(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`).set(h))
        .body;
    const recordId = (await summary()).accountingRecordId;
    expect(recordId).toBeTruthy();
    expect((await summary()).header.invNo).toMatch(/^GS26-/);
    const month = (
      await request(app)
        .get(`/api/v1/accounting/billing/${b.jr.id}`)
        .query({ month: '2026-11' })
        .set(h)
    ).body;
    expect(month.rows).toContainEqual(
      expect.objectContaining({
        recordId,
        declareNo: null,
        shipmentReference: ship.body.reference,
      }),
    );

    // The shipping plan still saves with its declaration pending.
    const saved = (await request(app).get(`/api/v1/shipments/${ship.body.id}`).set(admin)).body;
    expect(saved.declarations).toMatchObject([{ declareNo: null, declareDate: '2026-11-26' }]);

    // Entered later (Operations can too): it goes on the declaration and the summary.
    const ops = await as('OPERATOR');
    await request(app)
      .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/declare-no`)
      .set(ops)
      .send({ declareNo: 'i 151877' })
      .expect(200);
    expect(await summary()).toMatchObject({ declareNo: 'I 151877', accountingRecordId: recordId });
    expect(
      (await request(app).get(`/api/v1/accounting/ledger/${recordId}`).set(h)).body,
    ).toMatchObject({
      declareNo: 'I 151877',
      invRevenue: '100.00',
    });
    // Only once.
    await request(app)
      .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/declare-no`)
      .set(h)
      .send({ declareNo: 'I 151878' })
      .expect(409);
  });

  it('a pending declaration typed on the shipping plan reaches its approved record summary', async () => {
    const h = await as('ACCOUNTANT');
    const admin = await as('ADMIN');
    const ship = await request(app)
      .post('/api/v1/shipments')
      .set(admin)
      .send({
        clientId: b.jr.id,
        direction: 'EXPORT',
        transportMode: 'SEA',
        loadType: 'FCL',
        clearancePortId: b.port.id,
        destinationCountryIso2: 'US',
        hblNo: 'KHS26110999',
        etd: '2026-11-20',
        containers: [{ containerNo: 'MRKU8974399', size: '40HQ' }],
        invoices: [
          {
            invoiceNo: 'INV-79',
            lines: [{ pcs: 10, ctns: '8', cbm: '3.5', grossWeightKg: '420' }],
          },
        ],
        declarations: [],
      });
    expect(ship.status, JSON.stringify(ship.body)).toBe(201);
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ shipmentId: ship.body.id })
        .set(h)
    ).body;
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(h)
      .send(typedLines({ ...pre, summaryDate: '2026-11-26' }))
      .expect(201);
    await request(app)
      .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/issue`)
      .set(h)
      .expect(200);
    await request(app)
      .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/review`)
      .set(h)
      .send({ reviewStatus: 'CHECKED' })
      .expect(200);
    const plan = (await request(app).get(`/api/v1/shipments/${ship.body.id}`).set(admin)).body;
    const put = await request(app)
      .put(`/api/v1/shipments/${ship.body.id}`)
      .set(admin)
      .send({
        ...plan,
        declarations: plan.declarations.map((d: Record<string, unknown>) => ({
          ...d,
          declareNo: 'E 345999',
        })),
      });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(
      (await request(app).get(`/api/v1/accounting/docs/record-summaries/${rs.body.id}`).set(h)).body
        .declareNo,
    ).toBe('E 345999');
  });

  it('a record summary revised after approval keeps its ledger amounts until approved again', async () => {
    const acc = await as('ACCOUNTANT');
    const op = await as('OPERATOR');
    const declarationId = await declaration(b.jr.id, 'I 151810', '2026-08-21', 'IMPORT');
    const docs = '/api/v1/accounting/docs/record-summaries';
    const pre = (await request(app).get(`${docs}/prefill`).query({ declarationId }).set(op)).body;
    const fee = (unitPrice: string) => [
      { description: 'IMPORT PROCESSING FEE', qty: '1', unit: 'SHIP', unitPrice, mark: 'VAT 10%' },
    ];
    const rs = await request(app)
      .post(docs)
      .set(op)
      .send(typedLines({ ...pre, lines: fee('100') }))
      .expect(201);
    const id = rs.body.id;
    await request(app).post(`${docs}/${id}/issue`).set(op).expect(200);
    const review = (reviewStatus: string, message?: string) =>
      request(app).patch(`${docs}/${id}/review`).set(acc).send({ reviewStatus, message });
    await review('CHECKED').expect(200);
    const recordId = (await request(app).get(`${docs}/${id}`).set(op)).body.accountingRecordId;
    const inv = async () =>
      (await request(app).get(`/api/v1/accounting/ledger/${recordId}`).set(acc)).body.invRevenue;
    expect(await inv()).toBe('100.00');

    const resubmit = async (unitPrice: string) => {
      const d = (await request(app).get(`${docs}/${id}`).set(op)).body;
      return request(app)
        .post(`${docs}/${id}/resubmit`)
        .set(op)
        .send(typedLines({ ...d.header, clientId: d.clientId, lines: fee(unitPrice) }));
    };
    const res = await resubmit('150');
    expect(res.status).toBe(200);
    expect(res.body.header.reviewStatus).toBe('REVISION_REQUESTED');
    // Waiting for accounting: the ledger keeps the approved amount.
    expect(await inv()).toBe('100.00');
    await review('CHECKED').expect(200);
    expect(await inv()).toBe('150.00');

    // Sent back by accounting while under revision: its amounts leave the ledger.
    await resubmit('160');
    await review('REVISED', 'Fee is 155').expect(200);
    expect(await inv()).toBe('0.00');
  });

  it('record summaries have their own access: Operations work on them, not the rest of accounting', async () => {
    const rec = await ledgerRow();
    const op = await as('OPERATOR');
    // Operations: the picker, prefill, create, list, edit, submit; never the ledger or invoices.
    const picker = await request(app).get('/api/v1/accounting/eligible/record-summaries').set(op);
    expect(picker.status).toBe(200);
    // Each shipment can be found by its shipping plan reference too.
    expect(picker.body[0].shipmentReference).toMatch(/^SHP-26-\d{4}$/);
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ recordId: rec.id })
        .set(op)
    ).body;
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(op)
      .send(typedLines(pre));
    expect(rs.status).toBe(201);
    expect(
      (await request(app).get('/api/v1/accounting/docs/record-summaries').set(op)).body.meta.total,
    ).toBe(1);
    await request(app)
      .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/issue`)
      .set(op)
      .expect(200);
    expect((await request(app).get('/api/v1/accounting/ledger').set(op)).status).toBe(403);
    expect((await request(app).get('/api/v1/accounting/docs/tax-invoices').set(op)).status).toBe(
      403,
    );
    expect(
      (await request(app).get('/api/v1/accounting/eligible/tax-invoices').set(op)).status,
    ).toBe(403);
    // Viewers can look but not write; a customs broker can't see them at all.
    const viewer = await as('VIEWER');
    expect(
      (await request(app).get('/api/v1/accounting/docs/record-summaries').set(viewer)).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post('/api/v1/accounting/docs/record-summaries')
          .set(viewer)
          .send(typedLines(pre))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get('/api/v1/accounting/docs/record-summaries')
          .set(await as('CUSTOMS_BROKER'))
      ).status,
    ).toBe(403);
  });

  it("accounting's Revised lands in Operations' Record Summary inbox; Approved does not", async () => {
    const rec = await ledgerRow();
    const op = await as('OPERATOR');
    const h = await as('ACCOUNTANT');
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/record-summaries/prefill')
        .query({ recordId: rec.id })
        .set(op)
    ).body;
    const rs = await request(app)
      .post('/api/v1/accounting/docs/record-summaries')
      .set(op)
      .send(typedLines(pre))
      .expect(201);
    const submit = () =>
      request(app)
        .post(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/issue`)
        .set(op)
        .expect(200);
    const review = (reviewStatus: string, message?: string) =>
      request(app)
        .patch(`/api/v1/accounting/docs/record-summaries/${rs.body.id}/review`)
        .set(h)
        .send({ reviewStatus, message })
        .expect(200);
    const inbox = async () =>
      (await request(app).get('/api/v1/accounting/record-summaries/inbox').set(op).expect(200))
        .body;
    await submit();
    // Opening it (Reviewed) shows on their list but sends no message.
    await review('REVIEWED');
    expect((await inbox()).unread).toBe(0);
    const listed = (await request(app).get('/api/v1/accounting/docs/record-summaries').set(op)).body
      .data;
    expect(listed[0].reviewStatus).toBe('REVIEWED');
    await review('REVISED', 'THC should be 35.00');
    await submit();
    await review('CHECKED');
    const box = await inbox();
    expect(box.unread).toBe(1);
    expect(box.data.map((m: { kind: string }) => m.kind)).toEqual(['REVISED']);
    expect(box.data[0]).toMatchObject({ recordSummaryId: rs.body.id, body: 'THC should be 35.00' });
    expect(
      (await request(app).get('/api/v1/meta/nav-counts').set(op)).body.recordSummaryInbox,
    ).toBe(1);
    await request(app)
      .post('/api/v1/accounting/record-summaries/inbox/read')
      .set(op)
      .send({ messageId: box.data[0].id })
      .expect(204);
    expect((await inbox()).unread).toBe(0);
    // The accountant who sent it gets nothing.
    expect(
      (await request(app).get('/api/v1/accounting/record-summaries/inbox').set(h)).body.unread,
    ).toBe(0);
  });

  it('ignores a typed number, refuses a second invoice and a ledger row from another client', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/tax-invoices/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const first = await request(app)
      .post('/api/v1/accounting/docs/tax-invoices')
      .set(h)
      .send({ ...pre, invoiceNo: 'gs26-212' });
    expect(first.body.number).toBe('GS26-001');
    const dup = await request(app)
      .post('/api/v1/accounting/docs/tax-invoices')
      .set(h)
      .send({ ...pre, invoiceNo: 'GS26-212' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toContain('GS26-001');
    const wrong = await request(app)
      .post('/api/v1/accounting/docs/tax-invoices')
      .set(h)
      .send({ ...pre, clientId: b.jyx.id });
    expect(wrong.status).toBe(422);
  });

  it('lists documents with filters and exports one to Excel', async () => {
    const h = await as('ACCOUNTANT');
    const rec = await ledgerRow();
    const pre = (
      await request(app)
        .get('/api/v1/accounting/docs/tax-invoices/prefill')
        .query({ recordId: rec.id })
        .set(h)
    ).body;
    const doc = (await request(app).post('/api/v1/accounting/docs/tax-invoices').set(h).send(pre))
      .body;
    const list = await request(app)
      .get('/api/v1/accounting/docs/tax-invoices')
      .query({ month: '2026-08', q: 'GS26' })
      .set(h);
    expect(list.body.data[0]).toMatchObject({
      number: 'GS26-001',
      clientCode: 'JR',
      declareNo: 'I 122050',
      total: '203.50',
      status: 'DRAFT',
    });
    expect(
      (
        await request(app)
          .get('/api/v1/accounting/docs/tax-invoices')
          .query({ status: 'ISSUED' })
          .set(h)
      ).body.meta.total,
    ).toBe(0);
    const x = await request(app)
      .get(`/api/v1/accounting/docs/tax-invoices/${doc.id}/export.xlsx`)
      .set(h);
    expect(x.status).toBe(200);
    expect(x.headers['content-disposition']).toContain('GS26-001');
    expect((await request(app).get('/api/v1/accounting/docs/nope').set(h)).status).toBe(400);
  });
});

describe('credit note charge descriptions', () => {
  it('"+ Add New Item" adds to the Charge list once; viewers cannot', async () => {
    const h = await as('CUSTOMS_BROKER');
    const add = (label: string, who = h) =>
      request(app).post('/api/v1/lookups/charges').set(who).send({ label });
    expect((await add(' Overtime clearance ')).status).toBe(201);
    expect((await add('OVERTIME CLEARANCE')).status).toBe(200); // already there
    const charges = (await request(app).get('/api/v1/lookups').set(h)).body.values.CHARGE;
    expect(charges.filter((c: { label: string }) => c.label === 'OVERTIME CLEARANCE')).toHaveLength(
      1,
    );
    expect((await add('Something', await as('VIEWER'))).status).toBe(403);

    // Units work the same way, into the Charge units list.
    const unit = await request(app)
      .post('/api/v1/lookups/charge-units')
      .set(h)
      .send({ label: 'pallet' });
    expect(unit.status).toBe(201);
    expect(unit.body).toEqual({ value: 'PALLET', label: 'PALLET' });
    const units = (await request(app).get('/api/v1/lookups').set(h)).body.values.CHARGE_UNIT;
    expect(units.map((u: { label: string }) => u.label)).toContain('PALLET');
  });
});

describe('customs broker: Credit Note only', () => {
  it('drafts and submits credit notes; checking puts them in the ledger; sees no other accounting', async () => {
    const declId = await declaration(b.jr.id, 'I 122050', '2026-08-21', 'IMPORT');
    const h = await as('CUSTOMS_BROKER');
    const acc = await as('ACCOUNTANT');
    const api = (m: 'get' | 'post', path: string) =>
      request(app)[m](`/api/v1/accounting${path}`).set(h);

    // The rest of accounting is closed; shipments are readable.
    expect((await api('get', '/ledger')).status).toBe(403);
    expect((await api('get', '/docs/tax-invoices')).status).toBe(403);
    expect((await request(app).get('/api/v1/shipments').set(h)).status).toBe(200);

    const decls = (await api('get', '/credit-notes/declarations')).body;
    expect(decls.map((d: { declareNo: string }) => d.declareNo)).toEqual(['I 122050']);
    const draft = (await api('get', '/docs/credit-notes/prefill').query({ declarationId: declId }))
      .body;
    expect(draft).toMatchObject({ declareNo: 'I 122050', accountingRecordId: '' });
    expect(draft.lines[0]).toMatchObject({ description: 'IMPORT-CLEARANCE', unit: '40HQ' });
    draft.lines = [{ description: 'IMPORT-CLEARANCE', qty: '1', unit: "40'", unitPrice: '115' }];
    const cn = await api('post', '/docs/credit-notes').send(draft);
    expect(cn.status).toBe(201);

    // The broker's list shows the draft with its shipment details.
    const mine = async () => (await api('get', '/credit-notes/list')).body.data[0];
    expect(await mine()).toMatchObject({
      declareNo: 'I 122050',
      direction: 'IMPORT',
      clientCode: 'JR',
      total: '115.00',
      status: 'DRAFT',
    });

    // Excel-style header filters on the broker's own list; Status as that list shows it.
    const listValues = async (column: string) =>
      (await api('get', '/credit-notes/list/values').query({ column })).body;
    const listKept = async (f: object) =>
      (await api('get', '/credit-notes/list').query({ filters: JSON.stringify(f), sort: '-total' }))
        .body.data;
    expect(await listValues('declareNo')).toEqual(['I 122050']);
    expect(await listValues('status')).toEqual(['DRAFT']);
    expect(await listKept({ status: ['DRAFT'], type: ['IMPORT'] })).toHaveLength(1);
    expect(await listKept({ status: ['ISSUED'] })).toHaveLength(0);
    expect((await api('get', '/credit-notes/list/values').query({ column: 'x' })).status).toBe(400);

    // Submitted: it waits for accounting's check before it reaches the Monthly Ledger.
    expect((await api('post', `/docs/credit-notes/${cn.body.id}/issue`)).status).toBe(200);
    expect((await mine()).status).toBe('ISSUED');
    expect(await listValues('status')).toEqual(['ISSUED']);
    expect(
      (await api('get', '/credit-notes/list').query({ status: 'DRAFT' })).body.data,
    ).toHaveLength(0);
    const ledger = () =>
      request(app).get('/api/v1/accounting/ledger').query({ year: '2026' }).set(acc);

    // Voiding a submitted credit note stays with accounting.
    expect(
      (await api('post', `/docs/credit-notes/${cn.body.id}/void`).send({ reason: 'wrong' })).status,
    ).toBe(403);

    // Accounting checks it; the broker can't see or change that.
    expect((await api('get', '/credit-notes/review')).status).toBe(403);
    const review = () =>
      request(app).get('/api/v1/accounting/credit-notes/review').query({ year: 2026 }).set(acc);
    let list = (await review()).body;
    expect(list.counts).toEqual({
      total: 1,
      checked: 0,
      unchecked: 1,
      reviewed: 0,
      revised: 0,
      revisionRequested: 0,
    });
    expect(list.data[0]).toMatchObject({
      declareNo: 'I 122050',
      clientCode: 'JR',
      direction: 'IMPORT',
      total: '115.00',
      reviewStatus: 'UNCHECKED',
    });
    const mark = (who: Record<string, string>, reviewStatus = 'CHECKED') =>
      request(app)
        .patch(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/review`)
        .set(who)
        .send({ reviewStatus });
    // Opened by accounting: Reviewed, nothing else changes and the broker isn't told.
    expect((await mark(acc, 'REVIEWED')).body.numbered).toEqual([]);
    list = (await review()).body;
    expect(list.counts).toMatchObject({ unchecked: 0, reviewed: 1 });
    expect(list.data[0].reviewStatus).toBe('REVIEWED');
    expect((await ledger()).body.data).toHaveLength(0);
    expect((await api('get', '/credit-notes/inbox')).body.unread).toBe(0);
    expect((await mark(h)).status).toBe(403);
    expect((await ledger()).body.data).toHaveLength(0);
    expect((await mark(acc)).status).toBe(200);
    // Checked: in the Monthly Ledger with the clear fee and its numbers.
    expect((await ledger()).body.data[0]).toMatchObject({
      declareNo: 'I 122050',
      clearFee: '115.00',
      invNo: 'GS26-001',
      disNo: 'DIS001',
      dnNo: 'JR2608001',
    });
    list = (await review()).body;
    expect(list.counts).toMatchObject({ checked: 1, unchecked: 0, reviewed: 0 });
    // Opening it again doesn't take it back to Reviewed.
    await mark(acc, 'REVIEWED');
    expect((await review()).body.data[0].reviewStatus).toBe('CHECKED');
    expect((await review().query({ review: 'UNCHECKED' })).body.data).toHaveLength(0);
    expect((await review().query({ q: 'I122050', direction: 'IMPORT' })).body.data).toHaveLength(1);
    // Excel-style header filters: a column's values, then keeping some of them.
    const values = (column: string) =>
      request(app)
        .get('/api/v1/accounting/credit-notes/review/values')
        .query({ year: 2026, column })
        .set(acc);
    expect((await values('declareNo')).body).toEqual(['I 122050']);
    expect((await values('number')).body).toEqual([cn.body.number]);
    expect((await values('status')).body).toEqual(['CHECKED']);
    expect((await values('nope')).status).toBe(400);
    const kept = (f: Record<string, string[]>) =>
      review().query({ filters: JSON.stringify(f), sort: '-total' });
    const hit = (await kept({ declareNo: ['I 122050'], type: ['IMPORT'] })).body;
    expect(hit.data).toHaveLength(1);
    expect(hit.counts.total).toBe(1);
    const miss = (await kept({ declareNo: ['I 999999'] })).body;
    expect(miss.data).toHaveLength(0);
    // The tabs count what the header filters leave.
    expect(miss.counts.total).toBe(0);

    // An approval needs nothing from the broker: it doesn't reach their inbox.
    const inbox = async () => (await api('get', '/credit-notes/inbox')).body;
    let box = await inbox();
    expect(box.unread).toBe(0);
    expect(box.data).toHaveLength(0);

    // "Revised" needs a message, sends the note back as a draft and takes the fee out.
    const revise = (body: object) =>
      request(app)
        .patch(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/review`)
        .set(acc)
        .send({ reviewStatus: 'REVISED', ...body });
    expect((await revise({})).status).toBe(400);
    expect((await revise({ message: 'LOLO should be 62.70' })).status).toBe(200);
    expect((await mine()).status).toBe('DRAFT');
    expect(await listValues('status')).toEqual(['REVISED']);
    const fee = async () =>
      (await request(app).get('/api/v1/accounting/ledger').query({ year: '2026' }).set(acc)).body
        .data[0].clearFee;
    expect(await fee()).toBe('0.00');
    // Accounting still sees it, as Revised.
    expect((await review()).body.counts).toMatchObject({ total: 1, revised: 1 });

    box = await inbox();
    expect(box.unread).toBe(1);
    expect(box.data[0]).toMatchObject({
      kind: 'REVISED',
      body: 'LOLO should be 62.70',
      declareNo: 'I 122050',
      readAt: null,
    });
    const msgs = (await api('get', `/docs/credit-notes/${cn.body.id}/messages`)).body;
    expect(msgs[0].kind).toBe('REVISED');

    // The broker fixes it and submits again: Unchecked for accounting, then checked again.
    const doc = (await api('get', `/docs/credit-notes/${cn.body.id}`)).body;
    const fixed = await request(app)
      .put(`/api/v1/accounting/docs/credit-notes/${cn.body.id}`)
      .set(h)
      .send({
        ...doc.header,
        clientId: doc.clientId,
        accountingRecordId: doc.accountingRecordId,
        lines: [
          { description: 'IMPORT-CLEARANCE', qty: '1', unit: "40'", unitPrice: '115' },
          { description: 'LOLO', qty: '1', unit: "40'", unitPrice: '62.70' },
        ],
      });
    expect(fixed.status).toBe(200);
    expect((await api('post', `/docs/credit-notes/${cn.body.id}/issue`)).status).toBe(200);
    expect(await fee()).toBe('0.00');
    expect((await review()).body.data[0]).toMatchObject({
      reviewStatus: 'UNCHECKED',
      total: '177.70',
    });
    expect((await mark(acc)).status).toBe(200);
    expect(await fee()).toBe('177.70');
    // Its numbers stay the same.
    expect((await ledger()).body.data[0].invNo).toBe('GS26-001');

    // Approved again: still just the one Revised message. Reading it clears the badge.
    expect((await inbox()).unread).toBe(1);
    await api('post', '/credit-notes/inbox/read').send({ messageId: box.data[0].id });
    expect((await inbox()).unread).toBe(0);
  });

  it('Revise → Resubmit: Request Revise keeps the approved fee until accounting approves', async () => {
    await declaration(b.jr.id, 'I 30001', '2026-08-21', 'IMPORT');
    const declId = await declaration(b.jr.id, 'I 30002', '2026-08-22', 'IMPORT');
    const h = await as('CUSTOMS_BROKER');
    const acc = await as('ACCOUNTANT');
    const docs = '/api/v1/accounting/docs/credit-notes';
    const draft = (
      await request(app).get(`${docs}/prefill`).query({ declarationId: declId }).set(h)
    ).body;
    const line = (unitPrice: string) => ({
      description: 'IMPORT-CLEARANCE',
      qty: '1',
      unit: "40'",
      unitPrice,
    });
    const cn = await request(app)
      .post(docs)
      .set(h)
      .send({ ...draft, lines: [line('100')] });
    const id = cn.body.id;
    const body = async (unitPrice: string, extra: object = {}) => {
      const d = (await request(app).get(`${docs}/${id}`).set(h)).body;
      return { ...d.header, clientId: d.clientId, lines: [line(unitPrice)], ...extra };
    };
    const resubmit = async (unitPrice: string, extra: object = {}) =>
      request(app)
        .post(`${docs}/${id}/resubmit`)
        .set(h)
        .send(await body(unitPrice, extra));
    const review = (reviewStatus: string, message?: string) =>
      request(app).patch(`${docs}/${id}/review`).set(acc).send({ reviewStatus, message });
    const fee = async () =>
      (await request(app).get('/api/v1/accounting/ledger').query({ year: '2026' }).set(acc)).body
        .data[0].clearFee;

    // A draft isn't revised: it is simply edited.
    expect((await resubmit('100')).status).toBe(409);
    await request(app).post(`${docs}/${id}/issue`).set(h);
    expect((await review('CHECKED')).status).toBe(200);
    expect(await fee()).toBe('100.00');

    // Resubmitted: Request Revise for accounting, same number and declaration; the ledger
    // keeps the approved fee meanwhile.
    const res = await resubmit('120', { declareNo: 'I 30001' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ISSUED',
      number: cn.body.number,
      declareNo: 'I 30002',
      totals: { total: '120.00' },
    });
    expect(res.body.header.reviewStatus).toBe('REVISION_REQUESTED');
    expect(await fee()).toBe('100.00');
    const list = (
      await request(app)
        .get('/api/v1/accounting/credit-notes/review')
        .query({ year: 2026, review: 'REVISION_REQUESTED' })
        .set(acc)
    ).body;
    expect(list.counts).toMatchObject({ checked: 0, revisionRequested: 1 });
    expect(list.data).toHaveLength(1);
    // Request Revise is the maker's; accounting approves or sends back.
    expect((await review('REVISION_REQUESTED')).status).toBe(400);

    // Approved: the Monthly Ledger takes the revised fee.
    expect((await review('CHECKED')).status).toBe(200);
    expect(await fee()).toBe('120.00');

    // Revised again and sent back by accounting: the approved fee comes out.
    await resubmit('130');
    expect(await fee()).toBe('120.00');
    expect((await review('REVISED', 'Wrong rate')).status).toBe(200);
    expect(await fee()).toBe('0.00');

    // ⋯ → Upload support documents: a file kept with this credit note.
    const up = await request(app)
      .post('/api/v1/documents')
      .set(acc)
      .field('title', 'Chea receipt')
      .field('creditNoteId', id)
      .field('clientId', b.jr.id)
      .attach('file', Buffer.from('%PDF-1.4\n'), {
        filename: 'receipt.pdf',
        contentType: 'application/pdf',
      });
    expect(up.status).toBe(201);
    const files = (await request(app).get('/api/v1/documents').query({ creditNoteId: id }).set(acc))
      .body;
    expect(files.data.map((d: { title: string }) => d.title)).toEqual(['Chea receipt']);
    expect(files.data[0].creditNoteId).toBe(id);
  });

  it("accounting's remarks reach the broker even when someone else created the note", async () => {
    const declId = await declaration(b.jr.id, 'I 95120', '2026-09-19', 'IMPORT');
    const admin = await as('ADMIN');
    const broker = await as('CUSTOMS_BROKER');
    const draft = (
      await request(app)
        .get('/api/v1/accounting/docs/credit-notes/prefill')
        .query({ declarationId: declId })
        .set(admin)
    ).body;
    draft.lines = [{ description: 'LOLO', qty: '1', unit: 'SHIP', unitPrice: '50' }];
    const cn = await request(app)
      .post('/api/v1/accounting/docs/credit-notes')
      .set(admin)
      .send(draft);
    await request(app).post(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/issue`).set(admin);
    await request(app)
      .patch(`/api/v1/accounting/docs/credit-notes/${cn.body.id}/review`)
      .set(admin)
      .send({ reviewStatus: 'REVISED', message: 'LOLO should be 62.70' });

    const box = (await request(app).get('/api/v1/accounting/credit-notes/inbox').set(broker)).body;
    expect(box.unread).toBe(1);
    expect(box.data[0]).toMatchObject({
      kind: 'REVISED',
      body: 'LOLO should be 62.70',
      declareNo: 'I 95120',
      direction: 'IMPORT',
      clientName: expect.any(String),
      total: '50.00',
      status: 'DRAFT',
    });
    // The sender doesn't message themselves.
    expect(
      (await request(app).get('/api/v1/accounting/credit-notes/inbox').set(admin)).body.unread,
    ).toBe(0);
  });
});
