import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { ClientStampRow, InvPlData, RoleCode, VgmData } from '@gs/shared';
import { createApp } from '../../app';
import { pool } from '../../db/client';
import { createUser, resetDb, seedBasics, TEST_PASSWORD } from '../../test/helpers';
import { imageSize } from './stamps';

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

/** A 1×1 PNG and a 3×2 one (width, height in the IHDR). */
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const png = (w: number, h: number) => {
  const b = Buffer.from(PNG_1x1);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

const upload = async (name: string, file: Buffer, fileName = 'stamp.png', isDefault = false) =>
  request(app)
    .post(`/api/v1/clients/${basics.jr.id}/stamps`)
    .set(await as('OPERATOR'))
    .field('name', name)
    .field('isDefault', String(isDefault))
    .attach('file', file, fileName);

beforeEach(async () => {
  await resetDb();
  tokens = {};
  basics = await seedBasics();
});
afterAll(async () => {
  await pool.end();
});

describe('client stamps', () => {
  it('reads PNG and JPEG sizes', () => {
    expect(imageSize(png(300, 120))).toEqual({ width: 300, height: 120 });
    // SOI, an APP0 segment, then SOF0 with height 200 and width 400.
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8,
      0x01, 0x90, 0x03,
    ]);
    expect(imageSize(jpeg)).toEqual({ width: 400, height: 200 });
    expect(imageSize(Buffer.from('not an image'))).toBeNull();
  });

  it('uploads, keeps one default, renames and deletes', async () => {
    const first = await upload('Round stamp', png(300, 300));
    expect(first.status).toBe(201);
    // The first stamp becomes the default by itself.
    expect((first.body as ClientStampRow[])[0]).toMatchObject({
      name: 'Round stamp',
      isDefault: true,
      widthPx: 300,
      mimeType: 'image/png',
    });

    const second = await upload('Stamp + signature', png(400, 200), 'chop.png', true);
    const rows = second.body as ClientStampRow[];
    expect(rows.map((r) => [r.name, r.isDefault])).toEqual([
      ['Stamp + signature', true],
      ['Round stamp', false],
    ]);

    // Not an image, or a PNG name on other content.
    expect((await upload('Bad', Buffer.from('hello'), 'x.pdf')).status).toBe(400);
    expect((await upload('Bad', Buffer.from('hello'), 'x.png')).status).toBe(400);

    const round = rows.find((r) => r.name === 'Round stamp')!;
    const renamed = await request(app)
      .patch(`/api/v1/clients/stamps/${round.id}`)
      .set(await as('OPERATOR'))
      .send({ name: 'Round chop', isDefault: true });
    expect((renamed.body as ClientStampRow[])[0]).toMatchObject({
      name: 'Round chop',
      isDefault: true,
    });

    // A viewer sees them but can't change them.
    const viewer = await as('VIEWER');
    expect(
      (await request(app).get(`/api/v1/clients/${basics.jr.id}/stamps`).set(viewer)).body,
    ).toHaveLength(2);
    expect(
      (await request(app).delete(`/api/v1/clients/stamps/${round.id}`).set(viewer)).status,
    ).toBe(403);

    const image = await request(app)
      .get(`/api/v1/clients/stamps/${round.id}/image`)
      .set(viewer)
      .buffer(true);
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');

    const left = await request(app)
      .delete(`/api/v1/clients/stamps/${round.id}`)
      .set(await as('OPERATOR'));
    expect((left.body as ClientStampRow[]).map((r) => r.name)).toEqual(['Stamp + signature']);
  });

  it('prints the chosen stamp on the VGM, the default until one is chosen', async () => {
    const stamps = (await upload('Round stamp', png(300, 300))).body as ClientStampRow[];
    const created = await request(app)
      .post('/api/v1/shipments')
      .set(await as('OPERATOR'))
      .send({
        clientId: basics.jr.id,
        direction: 'EXPORT',
        transportMode: 'SEA',
        loadType: 'FCL',
        containers: [{ containerNo: 'OOCU7636192', size: '40HQ' }],
        invoices: [{ invoiceNo: 'JRA1', lines: [{ poNo: '1', pcs: 1, grossWeightKg: 100 }] }],
      });
    const id = created.body.id as string;

    // The customs broker has shipments but not clients: it still gets the stamps for the VGM.
    const broker = await as('CUSTOMS_BROKER');
    const vgm = (await request(app).get(`/api/v1/shipments/${id}/vgm`).set(broker)).body as VgmData;
    expect(vgm.stampId).toBe(stamps[0]!.id);
    expect(vgm.stamps).toEqual([
      { id: stamps[0]!.id, name: 'Round stamp', isDefault: true, widthPx: 300, heightPx: 300 },
    ]);
    expect(
      (await request(app).get(`/api/v1/clients/stamps/${stamps[0]!.id}/image`).set(broker)).status,
    ).toBe(200);

    const save = (stampId: string | null, stampScale?: number) =>
      request(app)
        .put(`/api/v1/shipments/${id}/vgm`)
        .set(broker)
        .send({
          date: '2026-12-12',
          stampId,
          stampScale,
          containers: [{ containerNo: 'OOCU7636192', cargoGrossKg: 100, tareWeightKg: 3820 }],
        });
    const xlsx = async () => {
      const file = await request(app)
        .get(`/api/v1/shipments/${id}/vgm.xlsx`)
        .set(broker)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(file.body as Buffer);
      return wb.getWorksheet('OOCU7636192')!.getImages().length;
    };

    // The size starts at 100% ("fits the box"), is saved with the VGM, and is remembered for
    // the client's next one; out of range is refused.
    expect(vgm.stampScale).toBe(100);
    expect((await save(stamps[0]!.id, 150)).body).toMatchObject({ stampScale: 150 });
    expect(await xlsx()).toBe(2);
    expect((await save(stamps[0]!.id, 400)).status).toBe(400);
    const next = await request(app)
      .post('/api/v1/shipments')
      .set(await as('OPERATOR'))
      .send({
        clientId: basics.jr.id,
        direction: 'EXPORT',
        transportMode: 'SEA',
        loadType: 'FCL',
        containers: [{ containerNo: 'TGHU1234567', size: '40HQ' }],
      });
    expect(
      (
        await request(app)
          .get(`/api/v1/shipments/${next.body.id as string}/vgm`)
          .set(broker)
      ).body,
    ).toMatchObject({ stampScale: 150 });

    expect((await save(stamps[0]!.id)).body).toMatchObject({ stampId: stamps[0]!.id });
    // In the signature box of both copies.
    expect(await xlsx()).toBe(2);

    // "No stamp" is kept as chosen, not replaced by the default.
    expect((await save(null)).body).toMatchObject({ stampId: null });
    expect(await xlsx()).toBe(0);

    // Another client's stamp is refused.
    const other = await request(app)
      .post(`/api/v1/clients/${basics.jyx.id}/stamps`)
      .set(await as('OPERATOR'))
      .field('name', 'Other')
      .attach('file', png(10, 10), 'o.png');
    expect((await save((other.body as ClientStampRow[])[0]!.id)).status).toBe(422);
  });

  it('prints the chosen stamp on the export INV + PL, or none', async () => {
    const stamps = (await upload('Stamp + signature', png(735, 410))).body as ClientStampRow[];
    const created = await request(app)
      .post('/api/v1/shipments')
      .set(await as('OPERATOR'))
      .send({
        clientId: basics.jr.id,
        direction: 'EXPORT',
        transportMode: 'SEA',
        loadType: 'FCL',
        invoices: [
          {
            invoiceNo: 'JRA1',
            lines: [
              { poNo: '1', styleNo: 'S1', description: 'Shirts', pcs: 10, fobUnitPrice: 2 },
              { poNo: '2', styleNo: 'S2', description: 'Shirts', pcs: 5, fobUnitPrice: 2 },
            ],
          },
          { invoiceNo: 'JRA2', lines: [{ poNo: '3', pcs: 1, grossWeightKg: 100 }] },
        ],
      });
    const id = created.body.id as string;
    const broker = await as('CUSTOMS_BROKER');

    // The PDF's data: one entry per invoice, lines grouped, the client's stamps to pick from.
    const data = (
      await request(app).get(`/api/v1/shipments/${id}/invoice-packing-list`).set(broker)
    ).body as InvPlData;
    expect(data.invoices.map((i) => i.invoiceNo)).toEqual(['JRA1', 'JRA2']);
    expect(data.invoices[0]!.groups).toHaveLength(1);
    expect(data.invoices[0]!.totals).toMatchObject({ pcs: 15, amount: 30 });
    expect(data.stamps.map((s) => s.id)).toEqual([stamps[0]!.id]);
    expect(data.fileName).toMatch(/^INV\+PL-.*JRA1,JRA2/);

    const images = async (query: string) => {
      const file = await request(app)
        .get(`/api/v1/shipments/${id}/invoice-packing-list.xlsx${query}`)
        .set(broker)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      if (file.status !== 200) return file.status;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(file.body as Buffer);
      return wb.worksheets.map((w) => w.getImages().length);
    };
    // Without a stamp as before; with one, under the invoice's and the packing list's SIGNATURE.
    expect(await images('')).toEqual([0, 0]);
    expect(await images(`?stampId=${stamps[0]!.id}`)).toEqual([2, 2]);

    // Another client's stamp is refused.
    const other = await request(app)
      .post(`/api/v1/clients/${basics.jyx.id}/stamps`)
      .set(await as('OPERATOR'))
      .field('name', 'Other')
      .attach('file', png(10, 10), 'o.png');
    expect(await images(`?stampId=${(other.body as ClientStampRow[])[0]!.id}`)).toBe(422);
  });
});
