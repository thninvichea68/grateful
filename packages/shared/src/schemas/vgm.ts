import { z } from 'zod';
import type { ContainerSize } from '../enums';
import { decimal, optDate, optText, optUuid } from './fields';
import type { StampChoice } from './stamps';
import { containerNo } from './shipments';

/*
 * VGM (Verified Gross Mass) of an export CY/CY shipment: one form per container, VGM = the
 * cargo's gross weight + the container's tare. The weights, method and date are kept on the
 * container's Seal Plan; the signatory is remembered on the client for its next VGM.
 */

/** Stamp size on the form, in % of "fits the signature box"; above 100 it spills over the box. */
export const VGM_STAMP_SCALE = { min: 50, max: 200, step: 5, default: 100 } as const;

/** The signature box of the PDF form (B–C of the sheet across the A4 page), in mm. */
export const VGM_SIGN_BOX_MM = { width: 69, height: 22 } as const;

/** A stamp's printed size in mm: fitted inside the signature box at 100%, then scaled. */
export function vgmStampMm(
  stamp: { widthPx: number; heightPx: number },
  scale: number,
): { width: number; height: number } {
  const fit = Math.min(
    (VGM_SIGN_BOX_MM.width * 0.92) / stamp.widthPx,
    (VGM_SIGN_BOX_MM.height * 0.91) / stamp.heightPx,
  );
  const k = fit * (scale / 100);
  return { width: stamp.widthPx * k, height: stamp.heightPx * k };
}

/** SOLAS method 1 = the packed container weighed; 2 = the cargo weighed, plus the tare. */
export const VGM_METHODS = ['1', '2'] as const;
export type VgmMethod = (typeof VGM_METHODS)[number];

export const vgmContainerInputSchema = z.object({
  containerNo,
  cargoGrossKg: decimal(3, { min: 0 }),
  tareWeightKg: decimal(3, { min: 0 }),
  method: z.enum(VGM_METHODS).default('2'),
});

export const vgmInputSchema = z.object({
  signatoryName: optText(120),
  signatoryPosition: optText(80),
  signatoryPhone: optText(40),
  date: optDate,
  /** One of the client's stamps, printed in the signature box; empty = none. */
  stampId: optUuid,
  stampScale: z.coerce
    .number()
    .int()
    .min(VGM_STAMP_SCALE.min)
    .max(VGM_STAMP_SCALE.max)
    .default(VGM_STAMP_SCALE.default),
  containers: z.array(vgmContainerInputSchema).min(1, 'This shipment has no containers'),
});
export type VgmInput = z.input<typeof vgmInputSchema>;
export type VgmValues = z.output<typeof vgmInputSchema>;

export interface VgmContainer {
  containerNo: string;
  size: ContainerSize | null;
  /** The liner (carrier) seal. */
  linerSeal: string | null;
  /** Saved on the plan; else, for a shipment of one container, its invoices' gross weight. */
  cargoGrossKg: string | null;
  tareWeightKg: string | null;
  method: VgmMethod;
}

export interface VgmData {
  shipmentId: string;
  reference: string;
  /** The client's legal name (its short name when it has none), in capitals. */
  shipperName: string;
  /** Booking no., else the S/O no. */
  bookingNo: string | null;
  vesselName: string | null;
  voyageNo: string | null;
  /** The cargo invoices' gross weight total, for checking the containers' split. */
  invoiceGrossKg: string;
  /** Remembered from the client's last VGM, else its contact person. */
  signatoryName: string | null;
  signatoryPosition: string | null;
  signatoryPhone: string | null;
  /** YYYY-MM-DD: the date saved with the VGM, else today. */
  date: string;
  /** The stamp saved with the VGM; before it is first saved, the client's default stamp. */
  stampId: string | null;
  /** % of "fits the signature box": as saved, else the client's last, else 100. */
  stampScale: number;
  /** The client's stamps to choose from. */
  stamps: StampChoice[];
  containers: VgmContainer[];
}

/** The form's fixed text (Khmer over English), as on the carriers' VGM sheet. */
export const VGM_TEXT = {
  titleKm: 'បញ្ជាក់ទម្ងន់សរុប',
  title: 'VERIFIED GROSS MASS (VGM)',
  shipper: 'នាមករណ៍អ្នកផ្ញើរទំនិញ Shipper Name (Full Name)',
  booking: 'លេខកក់ទុកឬប័ណ្ណដឹកជញ្ជូន   Booking or B/L Number',
  containerKm: 'លេខកុងទែន័រ',
  container: 'Container number',
  sizeKm: 'ប្រភេទឬទំហំកុងទែន័រ',
  size: 'Container type/size',
  grossKm: 'ទម្ងន់ទំនិញសរុប',
  gross: 'Cargo G.W. (KGS)',
  vgmKm: 'បញ្ជាក់ទម្ងន់សរុប',
  vgm: 'VGM  (KGS)\n(Cargo G.W. + Container Tare Weight)',
  methodKm: 'វិធី',
  method: 'Method (1 or 2)',
  vesselKm: 'ឈ្មោះនាវា(នៅកំពង់ផែផ្ទុកទំនិញ)',
  vessel: 'Vessel Name (at Port of Loading)',
  voyageKm: 'លេខជើងនាវា',
  voyage: 'Voyage Number',
  seal: 'CARRIER SEAL NO.',
  nameKm: 'គោត្តនាម​និងនាមនៃអ្នកទទួលសិទ្ធ',
  name: 'Full Name of Authorized Person (in CAPITAL letter)',
  positionKm: 'តួនាទី',
  position: 'Position',
  phoneKm: 'លេខទំនាក់ទំនង',
  phone: 'Contact Number',
  signature: 'ហត្ថលេខានៃអ្នកទទួលសិទ្ធ Authorized Signature',
  date: 'កាលបរិច្ឆេទ Date (dd/mm/yy)',
  certifyKm: [
    'យើងខ្ញុំសូមបញ្ជាក់ថាទម្ងន់ទាំងអស់ដូចមានក្នុងការប្រកាសខាងលើពិតជាត្រឹមត្រូវប្រាកដមែន។',
    'យើងខ្ញុំសូមបញ្ជាក់ថាជញ្ជីងដែលបានប្រើប្រាស់សម្រាប់ការថ្លឹងទម្ងន់ទំនិញសម្រាប់ផ្ញើរតាមនាវានេះពិតជាបានបញ្ជាក់និងត្រួតពិនិត្យតាមការតម្រូវរបស់អាជ្ញាធរមានសមត្ថិកិច្ច។​ ការបញ្ជាក់នេះអាចបង្ហាញជូនបានតាមការស្នើសុំ។',
  ],
  certify:
    'We hereby certify the weights as declared above to be true and accurate. We certify the scale used for weighing this shipment has been certified and inspected as required by local authorities. Verification is available upon request.',
} as const;

/** "VGM-OOCU7636192-40'HQ" for one container (as the sample is named), else "VGM-<reference>". */
export function vgmFileName(d: Pick<VgmData, 'reference' | 'containers'>): string {
  const [only] = d.containers;
  const name =
    d.containers.length === 1 && only
      ? `VGM-${only.containerNo}${only.size ? `-${vgmSize(only.size)}` : ''}`
      : `VGM-${d.reference}`;
  return name.replace(/[\\/:*?"<>|]+/g, '-');
}

/** The first container missing its cargo G.W. or tare, which a VGM can't be made without. */
export function vgmIncomplete(d: Pick<VgmData, 'containers'>): string | null {
  const c = d.containers.find((x) => vgmKg(x) === null);
  return c ? `Enter the cargo G.W. and tare weight of ${c.containerNo}` : null;
}

/** "40HQ" → "40'HQ", as the carriers' forms write a size. */
export const vgmSize = (size: string | null | undefined): string =>
  size ? size.replace(/^(\d+)/, "$1'") : '';

/** Cargo G.W. + tare, or null while either is missing. */
export function vgmKg(c: {
  cargoGrossKg: string | number | null | undefined;
  tareWeightKg: string | number | null | undefined;
}): number | null {
  const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === '';
  if (blank(c.cargoGrossKg) || blank(c.tareWeightKg)) return null;
  const gw = Number(String(c.cargoGrossKg).replace(/,/g, ''));
  const tare = Number(String(c.tareWeightKg).replace(/,/g, ''));
  if (!Number.isFinite(gw) || !Number.isFinite(tare)) return null;
  // Three decimals at most, without float noise (8859.1 + 3820.2).
  return Math.round((gw + tare) * 1000) / 1000;
}
