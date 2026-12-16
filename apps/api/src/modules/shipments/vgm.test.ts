import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { RoleCode, SealPlanRow, VgmData } from '@gs/shared';
import { createApp } from '../../app';
import { pool } from '../../db/client';
import { createUser, resetDb, seedBasics, TEST_PASSWORD } from '../../test/helpers';

const app = createApp();
let basics: Awaited<ReturnType<typeof seedBasics>>;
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

const line = (grossWeightKg: number) => ({ poNo: '1', pcs: 100, ctns: 10, grossWeightKg });

function exportShipment(overrides: Record<string, unknown> = {}) {
  return {
    clientId: basics.jr.id,
    direction: 'EXPORT',
    transportMode: 'SEA',
    loadType: 'FCL',
    clearancePortId: basics.port.id,
    destinationCountryIso2: 'US',
    bookingNo: '2345098060',
    vesselName: 'MEKONG 28',
    voyageNo: '083E',
    etd: '2026-12-13',
    containers: [{ containerNo: 'OOCU7636192', size: '40HQ', linerSeal: 'OOLKNN9614' }],
    invoices: [{ invoiceNo: 'JRA26090', lines: [line(5000), line(3859)] }],
    ...overrides,
  };
}

async function create(overrides: Record<string, unknown> = {}) {
  const res = await request(app)
    .post('/api/v1/shipments')
    .set(await as('OPERATOR'))
    .send(exportShipment(overrides));
  expect(res.status).toBe(201);
  return res.body.id as string;
}

beforeEach(async () => {
  await resetDb();
  tokens = {};
  basics = await seedBasics();
});
afterAll(async () => {
  await pool.end();
});

describe('VGM', () => {
  it('fills a one-container shipment from its invoices, saves it and exports the workbook', async () => {
    const id = await create();
    const first = await request(app)
      .get(`/api/v1/shipments/${id}/vgm`)
      .set(await as('VIEWER'));
    expect(first.status).toBe(200);
    const blank = first.body as VgmData;
    expect(blank).toMatchObject({
      bookingNo: '2345098060',
      vesselName: 'MEKONG 28',
      voyageNo: '083E',
      invoiceGrossKg: '8859.000',
    });
    expect(blank.containers).toEqual([
      {
        containerNo: 'OOCU7636192',
        size: '40HQ',
        linerSeal: 'OOLKNN9614',
        cargoGrossKg: '8859.000',
        tareWeightKg: null,
        method: '2',
      },
    ]);

    // No tare yet: the workbook can't be made.
    const early = await request(app)
      .get(`/api/v1/shipments/${id}/vgm.xlsx`)
      .set(await as('VIEWER'));
    expect(early.status).toBe(422);

    // A viewer may download but not save.
    const body = {
      signatoryName: 'NI, CUNLAN',
      signatoryPosition: 'MANAGER',
      signatoryPhone: '092418484',
      date: '2026-12-11',
      containers: [{ containerNo: 'OOCU7636192', cargoGrossKg: '8859', tareWeightKg: '3,820' }],
    };
    const denied = await request(app)
      .put(`/api/v1/shipments/${id}/vgm`)
      .set(await as('VIEWER'))
      .send(body);
    expect(denied.status).toBe(403);

    const saved = await request(app)
      .put(`/api/v1/shipments/${id}/vgm`)
      .set(await as('OPERATOR'))
      .send(body);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      signatoryPosition: 'MANAGER',
      date: '2026-12-11',
      containers: [{ cargoGrossKg: '8859.000', tareWeightKg: '3820.000', method: '2' }],
    });

    // The tare is the Seal Plan's.
    const plans = (
      await request(app)
        .get('/api/v1/seal-plans')
        .query({ year: 2026, month: 12 })
        .set(await as('VIEWER'))
    ).body as SealPlanRow[];
    expect(plans[0]).toMatchObject({ containerNo: 'OOCU7636192', tareWeightKg: '3820.000' });

    const file = await request(app)
      .get(`/api/v1/shipments/${id}/vgm.xlsx`)
      .set(await as('VIEWER'))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain(
      `filename*=UTF-8''VGM-OOCU7636192-40%27HQ.xlsx`,
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.body as Buffer);
    const ws = wb.getWorksheet('OOCU7636192')!;
    expect(ws.getCell('B4').value).toBe('JR APPAREL CORP');
    expect(ws.getCell('F4').value).toBe('2345098060');
    expect(ws.getCell('C7').value).toBe("40'HQ");
    expect(ws.getCell('E7').value).toBe(8859);
    expect(ws.getCell('J6').value).toBe(3820);
    expect(ws.getCell('G7').value).toMatchObject({ result: 12679 });
    expect(ws.getCell('F10').value).toBe('OOLKNN9614');
    expect(ws.getCell('B13').value).toBe('NI, CUNLAN');
    // The second copy follows the first.
    expect(ws.getCell('G28').value).toMatchObject({ formula: 'G7', result: 12679 });
  });

  it('remembers the signatory for the client and leaves split containers blank', async () => {
    const one = await create();
    await request(app)
      .put(`/api/v1/shipments/${one}/vgm`)
      .set(await as('OPERATOR'))
      .send({
        signatoryName: 'NI, CUNLAN',
        signatoryPosition: 'MANAGER',
        signatoryPhone: '092418484',
        containers: [{ containerNo: 'OOCU7636192', cargoGrossKg: 8859, tareWeightKg: 3820 }],
      })
      .expect(200);

    const two = await create({
      bookingNo: 'BK2',
      invoices: [{ invoiceNo: 'JRA26091', lines: [line(9000)] }],
      containers: [
        { containerNo: 'TGHU1234567', size: '40HQ' },
        { containerNo: 'TGHU7654321', size: '20GP' },
      ],
    });
    const res = await request(app)
      .get(`/api/v1/shipments/${two}/vgm`)
      .set(await as('VIEWER'));
    const d = res.body as VgmData;
    expect(d).toMatchObject({ signatoryName: 'NI, CUNLAN', signatoryPosition: 'MANAGER' });
    expect(d.containers.map((c) => c.cargoGrossKg)).toEqual([null, null]);

    // A container that isn't on the shipment is refused.
    const wrong = await request(app)
      .put(`/api/v1/shipments/${two}/vgm`)
      .set(await as('OPERATOR'))
      .send({ containers: [{ containerNo: 'OOCU7636192', cargoGrossKg: 1, tareWeightKg: 1 }] });
    expect(wrong.status).toBe(422);
  });

  it('is only for export CY/CY shipments', async () => {
    const lcl = await create({ loadType: 'LCL', containers: [] });
    const res = await request(app)
      .get(`/api/v1/shipments/${lcl}/vgm`)
      .set(await as('VIEWER'));
    expect(res.status).toBe(422);
  });
});
