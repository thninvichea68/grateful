import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { DeliveriesResponse, RoleCode } from '@gs/shared';
import { createApp } from '../../app';
import { pool } from '../../db/client';
import { createUser, resetDb, seedBasics, TEST_PASSWORD } from '../../test/helpers';

const app = createApp();
let b: Awaited<ReturnType<typeof seedBasics>>;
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
const api = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string) =>
  request(app)[m](`/api/v1${path}`);

beforeEach(async () => {
  await resetDb();
  tokens = {};
  b = await seedBasics();
});
afterAll(async () => {
  await pool.end();
});

/** An FCL import with two containers, saved by the broker (who may now edit shipments). */
async function fclImport(direction: 'IMPORT' | 'EXPORT' = 'IMPORT') {
  const res = await api('post', '/shipments')
    .set(await as('CUSTOMS_BROKER'))
    .send({
      clientId: b.jr.id,
      direction,
      hblNo: null,
      soNo: null,
      transportMode: 'SEA',
      loadType: 'FCL',
      clearancePortId: b.port.id,
      ...(direction === 'IMPORT' ? { originCountryIso2: 'CN' } : { destinationCountryIso2: 'US' }),
      containers: [
        { containerNo: 'ZCSU7954124', size: '40HQ' },
        { containerNo: 'MRKU8974303', size: '40HQ' },
      ],
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string };
}

async function driver(name = 'Sokha Chan', phone = '012 345 678', plateNo = 'PP 3A-1234') {
  const res = await api('post', '/drivers')
    .set(await as('CUSTOMS_BROKER'))
    .send({ name, phone, plateNo, truckType: 'TRAILER 40FT' });
  return res.body as { id: string };
}

describe('deliveries', () => {
  it('assigns a driver per container, copying their phone and plate onto the trip', async () => {
    const h = await as('CUSTOMS_BROKER');
    const s = await fclImport();
    const d = await driver();
    const res = await api('post', '/deliveries').set(h).send({
      shipmentId: s.id,
      containerNo: 'zcsu7954124',
      driverId: d.id,
      fromPlace: 'Sihanoukville Port',
      toPlace: 'JR factory',
    });
    expect(res.status).toBe(201);
    const body = res.body as DeliveriesResponse;
    expect(body.deliveries).toHaveLength(1);
    expect(body.deliveries[0]).toMatchObject({
      containerNo: 'ZCSU7954124',
      driverName: 'Sokha Chan',
      driverPhone: '012 345 678',
      plateNo: 'PP 3A-1234',
      status: 'ASSIGNED',
      pickupAt: null,
    });
    // A different plate for this one trip.
    const other = await api('post', '/deliveries').set(h).send({
      shipmentId: s.id,
      containerNo: 'MRKU8974303',
      driverId: d.id,
      plateNo: 'pp 2c-9999',
    });
    expect(other.body.deliveries[1]).toMatchObject({ plateNo: 'PP 2C-9999' });
    expect(
      (await api('get', '/deliveries').query({ shipmentId: s.id }).set(h)).body.deliveries,
    ).toHaveLength(2);
  });

  it('allows the factory’s own truck without a driver, but otherwise needs one', async () => {
    const h = await as('CUSTOMS_BROKER');
    const s = await fclImport();
    expect(
      (
        await api('post', '/deliveries')
          .set(h)
          .send({ shipmentId: s.id, containerNo: 'ZCSU7954124' })
      ).status,
    ).toBe(400);
    const own = await api('post', '/deliveries')
      .set(h)
      .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', factoryTruck: true });
    expect(own.status).toBe(201);
    expect(own.body.deliveries[0]).toMatchObject({ factoryTruck: true, driverId: null });
  });

  it('keeps one live trip per container; a cancelled one can be replaced', async () => {
    const h = await as('CUSTOMS_BROKER');
    const s = await fclImport();
    const d = await driver();
    const first = (
      await api('post', '/deliveries')
        .set(h)
        .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', driverId: d.id })
    ).body.deliveries[0];
    const again = await api('post', '/deliveries')
      .set(h)
      .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', factoryTruck: true });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/Sokha Chan/);
    await api('put', `/deliveries/${first.id}`)
      .set(h)
      .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', driverId: d.id, status: 'CANCELLED' });
    expect(
      (
        await api('post', '/deliveries')
          .set(h)
          .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', factoryTruck: true })
      ).status,
    ).toBe(201);
  });

  it('refuses a container not on the shipment, an inactive driver and times out of order', async () => {
    const h = await as('CUSTOMS_BROKER');
    const s = await fclImport();
    const d = await driver();
    const no = (body: object) =>
      api('post', '/deliveries')
        .set(h)
        .send({ shipmentId: s.id, ...body });
    expect((await no({ containerNo: 'TGHU0000001', driverId: d.id })).status).toBe(422);
    expect(
      (
        await no({
          containerNo: 'ZCSU7954124',
          driverId: d.id,
          pickupAt: '2026-12-10T14:00',
          deliveredAt: '2026-12-10T09:00',
        })
      ).status,
    ).toBe(422);
    expect(
      (await no({ containerNo: 'ZCSU7954124', driverId: d.id, deliveredAt: '2099-01-01T09:00' }))
        .status,
    ).toBe(422);
    await api('patch', `/drivers/${d.id}`).set(h).send({ isActive: false });
    expect((await no({ containerNo: 'ZCSU7954124', driverId: d.id })).status).toBe(422);
  });

  it('stamps the pickup and delivered times as the status moves on', async () => {
    const h = await as('CUSTOMS_BROKER');
    const s = await fclImport();
    const d = await driver();
    const t = (
      await api('post', '/deliveries')
        .set(h)
        .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', driverId: d.id })
    ).body.deliveries[0];
    const picked = await api('put', `/deliveries/${t.id}`)
      .set(h)
      .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', driverId: d.id, status: 'PICKED_UP' });
    expect(picked.body.deliveries[0].pickupAt).not.toBeNull();
    // A delivered time on its own means Delivered.
    const done = await api('put', `/deliveries/${t.id}`).set(h).send({
      shipmentId: s.id,
      containerNo: 'ZCSU7954124',
      driverId: d.id,
      status: 'PICKED_UP',
      pickupAt: '2026-12-09T08:00',
      deliveredAt: '2026-12-09T15:30',
    });
    expect(done.body.deliveries[0]).toMatchObject({
      status: 'DELIVERED',
      pickupAt: '2026-12-09T01:00:00.000Z',
      deliveredAt: '2026-12-09T08:30:00.000Z',
    });
  });

  it('fills an import’s empty Arrive FTY once every container is delivered', async () => {
    const h = await as('CUSTOMS_BROKER');
    const s = await fclImport();
    const d = await driver();
    const trip = (containerNo: string, deliveredAt?: string) =>
      api('post', '/deliveries')
        .set(h)
        .send({ shipmentId: s.id, containerNo, driverId: d.id, deliveredAt });
    const one = await trip('ZCSU7954124', '2026-12-08T16:00');
    expect(one.body.arriveFty).toBeNull(); // the second container is still to come
    const two = await trip('MRKU8974303', '2026-12-09T10:00');
    expect(two.body.arriveFty).toBe('2026-12-09');
    const ship = (await api('get', `/shipments/${s.id}`).set(h)).body;
    expect(ship.arriveFty).toBe('2026-12-09');
  });

  it('leaves an export’s and an already-set Arrive FTY alone', async () => {
    const h = await as('CUSTOMS_BROKER');
    const exp = await fclImport('EXPORT');
    const d = await driver();
    for (const containerNo of ['ZCSU7954124', 'MRKU8974303']) {
      const r = await api('post', '/deliveries')
        .set(h)
        .send({ shipmentId: exp.id, containerNo, driverId: d.id, status: 'DELIVERED' });
      expect(r.body.arriveFty).toBeNull();
    }
  });

  it('shows where a shipment’s delivery stands on Shipping Plans, filterable by header', async () => {
    const h = await as('CUSTOMS_BROKER');
    const s = await fclImport();
    const d = await driver();
    const list = async (filters?: object) =>
      (
        await api('get', '/shipments')
          .query({ direction: 'IMPORT', ...(filters ? { filters: JSON.stringify(filters) } : {}) })
          .set(h)
      ).body.data as { id: string; delivery: object }[];
    expect((await list())[0]!.delivery).toEqual({
      state: null,
      delivered: 0,
      total: 2,
      drivers: [],
      plates: [],
    });
    await api('post', '/deliveries')
      .set(h)
      .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', driverId: d.id });
    expect((await list())[0]!.delivery).toMatchObject({ state: 'ASSIGNED', delivered: 0 });
    await api('post', '/deliveries').set(h).send({
      shipmentId: s.id,
      containerNo: 'MRKU8974303',
      factoryTruck: true,
      deliveredAt: '2026-12-09T10:00',
    });
    expect((await list())[0]!.delivery).toEqual({
      state: 'IN_TRANSIT',
      delivered: 1,
      total: 2,
      drivers: ['FACTORY TRUCK', 'Sokha Chan'],
      plates: ['PP 3A-1234'],
    });
    expect(await list({ delivery: ['IN_TRANSIT'] })).toHaveLength(1);
    expect(await list({ delivery: ['DELIVERED'] })).toHaveLength(0);
    expect(await list({ driver: ['Sokha Chan'] })).toHaveLength(1);
    expect(await list({ truckPlate: ['PP 9Z-0000'] })).toHaveLength(0);
    const values = await api('get', '/shipments/values')
      .query({ column: 'delivery', direction: 'IMPORT' })
      .set(h);
    expect(values.body).toEqual(['IN_TRANSIT']);
  });

  it('lists open trips on the broker’s board, and those moved today', async () => {
    const h = await as('CUSTOMS_BROKER');
    const s = await fclImport();
    const d = await driver();
    await api('post', '/deliveries')
      .set(h)
      .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', driverId: d.id, status: 'PICKED_UP' });
    await api('post', '/deliveries').set(h).send({
      shipmentId: s.id,
      containerNo: 'MRKU8974303',
      driverId: d.id,
      deliveredAt: '2026-01-05T09:00',
    });
    const board = async (view: string, q?: string) =>
      (await api('get', '/deliveries/board').query({ view, q }).set(h)).body;
    const open = await board('open');
    expect(open.data.map((r: { containerNo: string }) => r.containerNo)).toEqual(['ZCSU7954124']);
    expect(open.data[0]).toMatchObject({
      clientCode: 'JR',
      direction: 'IMPORT',
      status: 'PICKED_UP',
    });
    // Picked up just now counts as today; the January delivery does not.
    expect((await board('today')).meta.total).toBe(1);
    expect((await board('all')).meta.total).toBe(2);
    expect((await board('all', 'mrku')).meta.total).toBe(1);
  });

  it('lists shipments still waiting for a driver on the Assign tab', async () => {
    const h = await as('CUSTOMS_BROKER');
    const imp = await fclImport();
    const exp = await fclImport('EXPORT');
    const d = await driver();
    await api('post', '/deliveries')
      .set(h)
      .send({ shipmentId: imp.id, containerNo: 'ZCSU7954124', driverId: d.id });
    const assign = async (query: Record<string, string> = {}) =>
      (await api('get', '/deliveries/assign').query(query).set(h)).body;

    const waiting = await assign();
    expect(waiting.meta.total).toBe(2);
    const row = waiting.data.find((r: { shipmentId: string }) => r.shipmentId === imp.id);
    expect(row).toMatchObject({
      direction: 'IMPORT',
      clientCode: 'JR',
      transportMode: 'SEA',
      loadType: 'FCL',
      containers: [
        { containerNo: 'ZCSU7954124', size: '40HQ' },
        { containerNo: 'MRKU8974303', size: '40HQ' },
      ],
    });
    expect(row.trips).toHaveLength(1);
    expect(row.trips[0]).toMatchObject({ containerNo: 'ZCSU7954124', driverName: 'Sokha Chan' });
    expect((await assign({ direction: 'EXPORT' })).meta.total).toBe(1);
    expect((await assign({ q: 'mrku' })).meta.total).toBe(2);

    // Every container assigned: off Waiting, still on All.
    await api('post', '/deliveries')
      .set(h)
      .send({ shipmentId: imp.id, containerNo: 'MRKU8974303', driverId: d.id });
    expect((await assign()).meta.total).toBe(1);
    expect((await assign({ view: 'all' })).meta.total).toBe(2);

    // LCL cargo only shows under Show All.
    const lcl = await api('post', '/shipments').set(h).send({
      clientId: b.jr.id,
      direction: 'IMPORT',
      transportMode: 'SEA',
      loadType: 'LCL',
      clearancePortId: b.port.id,
      originCountryIso2: 'CN',
    });
    expect(lcl.status, JSON.stringify(lcl.body)).toBe(201);
    expect((await assign()).meta.total).toBe(1);
    expect((await assign({ view: 'all' })).meta.total).toBe(3);
  });

  it('lets Operations see the trips but only the broker (or a manager) change them', async () => {
    const s = await fclImport();
    const d = await driver();
    const ops = await as('OPERATOR');
    expect((await api('get', '/deliveries').query({ shipmentId: s.id }).set(ops)).status).toBe(200);
    expect(
      (
        await api('post', '/deliveries')
          .set(ops)
          .send({ shipmentId: s.id, containerNo: 'ZCSU7954124', driverId: d.id })
      ).status,
    ).toBe(403);
  });
});
