import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { RoleCode } from '@gs/shared';
import { createApp } from '../../app';
import { pool } from '../../db/client';
import { createUser, resetDb, seedBasics, TEST_PASSWORD } from '../../test/helpers';

const app = createApp();
let tokens: Partial<Record<RoleCode, string>> = {};
async function as(role: RoleCode) {
  if (!tokens[role]) {
    const u = await createUser(role);
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: u.email, password: TEST_PASSWORD });
    tokens[role] = res.body.accessToken as string;
  }
  return { Authorization: `Bearer ${tokens[role]}` };
}
const api = (m: 'get' | 'post' | 'patch' | 'delete', path: string) =>
  request(app)[m](`/api/v1${path}`);

beforeEach(async () => {
  await resetDb();
  tokens = {};
  await seedBasics();
});
afterAll(async () => {
  await pool.end();
});

const sokha = {
  name: 'Sokha Chan',
  phone: '012 345 678',
  plateNo: 'pp  3a-1234',
  truckType: 'TRAILER 40FT',
};

describe('drivers', () => {
  it('the customs broker adds, edits, deactivates and deletes a driver', async () => {
    const h = await as('CUSTOMS_BROKER');
    const add = await api('post', '/drivers').set(h).send(sokha);
    expect(add.status).toBe(201);
    // The plate is kept upper case with single spaces.
    expect(add.body).toMatchObject({
      name: 'Sokha Chan',
      plateNo: 'PP 3A-1234',
      truckType: 'TRAILER 40FT',
      phone2: null,
      isActive: true,
    });

    const edit = await api('patch', `/drivers/${add.body.id}`)
      .set(h)
      .send({ phone2: '097 111 2222', isActive: false });
    expect(edit.status).toBe(200);
    expect(edit.body).toMatchObject({
      phone2: '097 111 2222',
      isActive: false,
      phone: '012 345 678',
    });

    // Active only by default on the page; inactive ones on request.
    const active = await api('get', '/drivers').query({ active: 'true' }).set(h);
    expect(active.body.data).toHaveLength(0);
    const inactive = await api('get', '/drivers').query({ active: 'false' }).set(h);
    expect(inactive.body.data.map((d: { name: string }) => d.name)).toEqual(['Sokha Chan']);

    expect((await api('delete', `/drivers/${add.body.id}`).set(h)).status).toBe(204);
    expect((await api('get', '/drivers').set(h)).body.meta.total).toBe(0);
  });

  it('finds a driver by name, plate or phone typed any way', async () => {
    const h = await as('CUSTOMS_BROKER');
    await api('post', '/drivers').set(h).send(sokha);
    await api('post', '/drivers')
      .set(h)
      .send({ name: 'Dara Kim', phone: '+855 88 999 0000', plateNo: 'KDL 2B-5678' });
    const find = async (q: string) =>
      (await api('get', '/drivers').query({ q }).set(h)).body.data.map(
        (d: { name: string }) => d.name,
      );
    expect(await find('dara')).toEqual(['Dara Kim']);
    expect(await find('3A-12')).toEqual(['Sokha Chan']);
    expect(await find('012345')).toEqual(['Sokha Chan']);
  });

  it('refuses a missing name, phone or plate, a bad phone, and a phone saved for another driver', async () => {
    const h = await as('CUSTOMS_BROKER');
    for (const bad of [
      { ...sokha, name: '' },
      { ...sokha, phone: '' },
      { ...sokha, plateNo: '' },
      { ...sokha, phone: 'call me' },
      { ...sokha, truckType: 'BICYCLE' },
    ])
      expect((await api('post', '/drivers').set(h).send(bad)).status).toBe(400);
    await api('post', '/drivers').set(h).send(sokha);
    const dup = await api('post', '/drivers')
      .set(h)
      .send({ ...sokha, name: 'Someone Else', phone: '012-345-678' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toMatch(/Sokha Chan/);
  });

  it('keeps the broker’s files with a driver: upload, list, open, delete', async () => {
    const h = await as('CUSTOMS_BROKER');
    const d = (await api('post', '/drivers').set(h).send(sokha)).body;
    const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n', 'latin1');
    const up = await api('post', `/drivers/${d.id}/files`)
      .set(h)
      .field('kind', 'LICENCE')
      .field('expiresOn', '2027-03-31')
      .attach('file', pdf, 'licence.pdf');
    expect(up.status).toBe(201);
    expect(up.body[0]).toMatchObject({
      kind: 'LICENCE',
      originalName: 'licence.pdf',
      expiresOn: '2027-03-31',
    });
    const row = (await api('get', '/drivers').set(h)).body.data[0];
    expect(row).toMatchObject({ fileCount: 1, nextExpiry: '2027-03-31' });

    const open = await api('get', `/drivers/files/${up.body[0].id}/download`)
      .query({ inline: '1' })
      .set(h);
    expect(open.status).toBe(200);
    expect(open.headers['content-type']).toBe('application/pdf');

    // Other roles can look, but not add or remove.
    const ops = await as('OPERATOR');
    expect((await api('get', `/drivers/${d.id}/files`).set(ops)).body).toHaveLength(1);
    expect(
      (await api('post', `/drivers/${d.id}/files`).set(ops).attach('file', pdf, 'x.pdf')).status,
    ).toBe(403);
    expect((await api('delete', `/drivers/files/${up.body[0].id}`).set(ops)).status).toBe(403);

    expect((await api('delete', `/drivers/files/${up.body[0].id}`).set(h)).body).toEqual([]);
  });

  it('refuses a driver file that is not a PDF or image, or not what its name says', async () => {
    const h = await as('CUSTOMS_BROKER');
    const d = (await api('post', '/drivers').set(h).send(sokha)).body;
    const send = (buf: Buffer, name: string) =>
      api('post', `/drivers/${d.id}/files`).set(h).attach('file', buf, name);
    expect((await send(Buffer.from('a,b'), 'list.csv')).status).toBe(400);
    expect((await send(Buffer.from('MZ not a pdf'), 'licence.pdf')).status).toBe(400);
  });

  it('lets Operations look drivers up but not change them', async () => {
    const broker = await as('CUSTOMS_BROKER');
    const d = (await api('post', '/drivers').set(broker).send(sokha)).body;
    const ops = await as('OPERATOR');
    expect((await api('get', '/drivers').set(ops)).status).toBe(200);
    expect((await api('post', '/drivers').set(ops).send(sokha)).status).toBe(403);
    expect((await api('patch', `/drivers/${d.id}`).set(ops).send({ name: 'X Y' })).status).toBe(
      403,
    );
    expect((await api('delete', `/drivers/${d.id}`).set(ops)).status).toBe(403);
  });
});
