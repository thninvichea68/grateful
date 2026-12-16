import { z } from 'zod';
import { DRIVER_TRUCK_TYPES, type DriverTruckType, type ShipmentStatus } from '../enums';
import { paginationQuerySchema } from './common';
import { boolParam, decimal, optDate, optText } from './fields';

/** Digits with spaces, dashes, dots or brackets, an optional leading + (e.g. 012 345 678). */
const PHONE = /^\+?[0-9][0-9 ().-]{5,19}$/;
const phone = z.string().trim().regex(PHONE, 'Enter a phone number, e.g. 012 345 678');

/** The customs broker's own drivers. */
export const driverInputSchema = z.object({
  name: z.string().trim().min(2, 'Enter the driver’s name').max(120),
  phone,
  phone2: phone
    .nullish()
    .or(z.literal(''))
    .transform((v) => (v ? v : null)),
  /** Truck plate, kept as typed but upper case (e.g. PP 3A-1234). */
  plateNo: z
    .string()
    .trim()
    .min(2, 'Enter the plate number')
    .max(30)
    .transform((v) => v.toUpperCase().replace(/\s+/g, ' ')),
  truckType: z
    .enum(DRIVER_TRUCK_TYPES)
    .nullish()
    .or(z.literal(''))
    .transform((v) => (v ? v : null)),
  idCardNo: optText(40),
  licenceNo: optText(40),
  note: optText(500),
  isActive: z.boolean().default(true),
});
export const driverUpdateSchema = driverInputSchema.partial();
export type DriverInput = z.input<typeof driverInputSchema>;

export const driverListQuerySchema = paginationQuerySchema.extend({
  /** Leave out to list active and inactive drivers. */
  active: boolParam,
});

export interface DriverRow {
  id: string;
  name: string;
  phone: string;
  phone2: string | null;
  plateNo: string;
  truckType: DriverTruckType | null;
  idCardNo: string | null;
  licenceNo: string | null;
  note: string | null;
  isActive: boolean;
  updatedAt: string;
  /** Files kept with the driver (ID card, licence…). */
  fileCount: number;
  /** The soonest expiry among the driver's files (YYYY-MM-DD), to warn before it lapses. */
  nextExpiry: string | null;
}

/* ------------------------------ Deliveries ------------------------------ */

/** A delivery trip's progress: Assigned → Picked up → Delivered, or Cancelled. */
export const DELIVERY_STATUSES = ['ASSIGNED', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
export const DELIVERY_STATUS_LABEL: Record<DeliveryStatus, string> = {
  ASSIGNED: 'Assigned',
  PICKED_UP: 'Picked up',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

/** Phnom Penh local "YYYY-MM-DDTHH:mm" (a datetime-local input) or ISO; empty = none. */
const optInstant = z
  .string()
  .trim()
  .max(40)
  .nullish()
  .transform((v) => (v ? v : null));

/**
 * One trip on a shipment: a container (CY / LCL), or the whole shipment without a container
 * (air, loose cargo). Driven by one of the broker's drivers, or by the factory's own truck.
 */
export const deliveryInputSchema = z
  .object({
    shipmentId: z.string().uuid(),
    /** The container's no. as on the shipment; empty = the whole shipment (no container). */
    containerNo: optText(20),
    /** The factory brings its own truck: no broker driver (name, phone and plate optional). */
    factoryTruck: z.boolean().default(false),
    driverId: z
      .string()
      .uuid()
      .nullish()
      .or(z.literal(''))
      .transform((v) => (v ? v : null)),
    /** For this trip; filled in from the driver when left empty. */
    driverName: optText(120),
    driverPhone: optText(30),
    plateNo: optText(30).transform((v) => (v ? v.toUpperCase().replace(/\s+/g, ' ') : null)),
    fromPlace: optText(160),
    toPlace: optText(160),
    pickupAt: optInstant,
    deliveredAt: optInstant,
    status: z.enum(DELIVERY_STATUSES).default('ASSIGNED'),
    /** What the trip costs, for information (not billed). */
    charge: decimal(2, { min: 0 }),
    note: optText(500),
  })
  .superRefine((v, ctx) => {
    if (!v.factoryTruck && !v.driverId)
      ctx.addIssue({
        code: 'custom',
        path: ['driverId'],
        message: 'Pick a driver, or tick Factory’s own truck',
      });
  });
export type DeliveryInput = z.input<typeof deliveryInputSchema>;

export const deliveryListQuerySchema = z.object({ shipmentId: z.string().uuid() });

export interface DeliveryRow {
  id: string;
  shipmentId: string;
  containerNo: string | null;
  factoryTruck: boolean;
  driverId: string | null;
  driverName: string | null;
  driverPhone: string | null;
  plateNo: string | null;
  fromPlace: string | null;
  toPlace: string | null;
  /** ISO instants. */
  pickupAt: string | null;
  deliveredAt: string | null;
  status: DeliveryStatus;
  charge: string | null;
  note: string | null;
  updatedAt: string;
}

/** What saving or removing a delivery returns: the shipment's trips, and its Arrive FTY. */
export interface DeliveriesResponse {
  deliveries: DeliveryRow[];
  /** The shipment's Arrive FTY (an import's is filled once every trip is delivered). */
  arriveFty: string | null;
  /** The shipment's status, recomputed when Arrive FTY was filled. */
  shipmentStatus: ShipmentStatus;
}

/* ------------------------------ A shipment's delivery ------------------------------ */

/**
 * Where a shipment's delivery stands, from its live trips: Assigned (no truck moving yet),
 * In transit (one picked up, or some containers delivered), Delivered (every container, or
 * every trip of a shipment without containers). No live trip = not planned (null).
 */
export const SHIPMENT_DELIVERY_STATES = ['ASSIGNED', 'IN_TRANSIT', 'DELIVERED'] as const;
export type ShipmentDeliveryState = (typeof SHIPMENT_DELIVERY_STATES)[number];
export const SHIPMENT_DELIVERY_LABEL: Record<ShipmentDeliveryState, string> = {
  ASSIGNED: 'Assigned',
  IN_TRANSIT: 'In transit',
  DELIVERED: 'Delivered',
};

export interface ShipmentDeliverySummary {
  state: ShipmentDeliveryState | null;
  /** Containers (or trips, without containers) delivered, out of `total`. */
  delivered: number;
  total: number;
  /** On the live trips: the drivers' names ("FACTORY TRUCK" for the factory's own) and plates. */
  drivers: string[];
  plates: string[];
}

/** The broker's delivery board: trips still open, those moved today, or every one. */
export const DELIVERY_BOARD_VIEWS = ['open', 'today', 'all'] as const;
export const deliveryBoardQuerySchema = paginationQuerySchema.extend({
  view: z.enum(DELIVERY_BOARD_VIEWS).default('open'),
});

/**
 * Drivers → Assign: shipments to put drivers on. `waiting` = a container (or, without
 * containers, the shipment) still has no live trip, LCL left out; `all` (Show All) = every
 * shipment not yet Completed, CY, LCL and AIR alike.
 */
export const DELIVERY_ASSIGN_VIEWS = ['waiting', 'all'] as const;
export const deliveryAssignQuerySchema = paginationQuerySchema.extend({
  view: z.enum(DELIVERY_ASSIGN_VIEWS).default('waiting'),
  direction: z.enum(['IMPORT', 'EXPORT']).optional(),
});

export interface DeliveryAssignRow {
  shipmentId: string;
  reference: string;
  direction: 'IMPORT' | 'EXPORT';
  clientCode: string;
  invoiceNos: string[];
  /** An import's HBL no., an export's S/O no. */
  hblNo: string | null;
  soNo: string | null;
  /** An import's ETA, an export's ETD. */
  planDate: string | null;
  portName: string | null;
  transportMode: 'SEA' | 'AIR' | 'ROAD' | 'RAIL';
  loadType: 'FCL' | 'LCL' | 'NONE';
  /** The shipment's containers, in order (empty for air or loose cargo). */
  containers: { containerNo: string; size: string | null }[];
  /** Its live (not cancelled) trips. */
  trips: DeliveryRow[];
  /** Where a new trip starts and ends: an import port → factory, an export factory → port. */
  routeFrom: string;
  routeTo: string;
}

export interface DeliveryBoardRow extends DeliveryRow {
  shipmentReference: string;
  clientCode: string;
  direction: 'IMPORT' | 'EXPORT';
  invoiceNos: string[];
}

/* ------------------------------ Driver files ------------------------------ */

/** What a driver's file is: their ID card, driving licence, the truck's papers, a photo… */
export const DRIVER_FILE_KINDS = [
  'ID_CARD',
  'LICENCE',
  'TRUCK_REGISTRATION',
  'PHOTO',
  'OTHER',
] as const;
export type DriverFileKind = (typeof DRIVER_FILE_KINDS)[number];
export const DRIVER_FILE_KIND_LABEL: Record<DriverFileKind, string> = {
  ID_CARD: 'ID card',
  LICENCE: 'Driving licence',
  TRUCK_REGISTRATION: 'Truck registration',
  PHOTO: 'Photo',
  OTHER: 'Other',
};

/** The form fields sent with a driver's file (multipart). */
export const driverFileMetaSchema = z.object({
  kind: z.enum(DRIVER_FILE_KINDS).default('OTHER'),
  title: optText(120),
  /** A licence's or ID card's expiry date (YYYY-MM-DD). */
  expiresOn: optDate,
});

export interface DriverFileRow {
  id: string;
  driverId: string;
  kind: DriverFileKind;
  title: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  expiresOn: string | null;
  uploadedBy: string | null;
  createdAt: string;
}
