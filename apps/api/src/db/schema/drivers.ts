import {
  bigint,
  boolean,
  date,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { id, money, softDelete, timestamps } from './_common';
import { users } from './auth';
import { shipments } from './shipments';

/**
 * The customs broker's own drivers. Each keeps the truck they usually drive (plate and type);
 * a delivery can still name another plate for one trip.
 */
export const drivers = pgTable(
  'drivers',
  {
    id: id(),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    phone2: text('phone2'),
    plateNo: text('plate_no').notNull(),
    /** DRIVER_TRUCK_TYPES: TRAILER 40FT / 20FT, TRUCK 1.5T / 2.5T / 5T. */
    truckType: text('truck_type'),
    idCardNo: text('id_card_no'),
    licenceNo: text('licence_no'),
    note: text('note'),
    /** Inactive drivers drop out of the pick lists but keep their past deliveries. */
    isActive: boolean('is_active').notNull().default(true),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    index('drivers_name_idx')
      .on(sql`lower(${t.name})`)
      .where(sql`${t.deletedAt} IS NULL`),
    index('drivers_plate_idx')
      .on(t.plateNo)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

/**
 * A delivery trip: a container of a shipment (CY / LCL), or the whole shipment when it has no
 * container (air, loose cargo). Keyed by container no., not the containers row, because saving a
 * shipment replaces its container rows (as Seal Plans do). The driver's name, phone and plate are
 * kept on the trip, so later changes to the driver don't rewrite past deliveries.
 */
export const deliveries = pgTable(
  'deliveries',
  {
    id: id(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    containerNo: text('container_no'),
    /** The factory brings its own truck (no broker driver). */
    factoryTruck: boolean('factory_truck').notNull().default(false),
    driverId: uuid('driver_id').references(() => drivers.id, { onDelete: 'set null' }),
    driverName: text('driver_name'),
    driverPhone: text('driver_phone'),
    plateNo: text('plate_no'),
    fromPlace: text('from_place'),
    toPlace: text('to_place'),
    pickupAt: timestamp('pickup_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    /** DELIVERY_STATUSES: ASSIGNED, PICKED_UP, DELIVERED, CANCELLED. */
    status: text('status').notNull().default('ASSIGNED'),
    /** Information only for now (not billed). */
    charge: money('charge'),
    note: text('note'),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('deliveries_shipment_idx').on(t.shipmentId),
    index('deliveries_driver_idx').on(t.driverId),
    // One live trip per container (a cancelled one can be replaced).
    uniqueIndex('deliveries_container_live_unique')
      .on(t.shipmentId, t.containerNo)
      .where(sql`${t.containerNo} IS NOT NULL AND ${t.status} <> 'CANCELLED'`),
  ],
);

/**
 * A driver's papers: ID card, driving licence, truck registration, photo… The bytes live in
 * file storage like the Document Library's, but these stay with the driver (Driver Management),
 * out of the library the broker cannot open.
 */
export const driverFiles = pgTable(
  'driver_files',
  {
    id: id(),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    /** DRIVER_FILE_KINDS. */
    kind: text('kind').notNull().default('OTHER'),
    title: text('title'),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    storageKey: text('storage_key').notNull().unique(),
    sha256: text('sha256').notNull(),
    /** A licence's or ID card's expiry. */
    expiresOn: date('expires_on'),
    uploadedById: uuid('uploaded_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
    ...softDelete,
  },
  (t) => [index('driver_files_driver_idx').on(t.driverId)],
);
