import { z } from 'zod';

/** A client's stamps: PNG or JPG images printed on the documents the client signs. */
export const STAMP_FILE_TYPES = /\.(png|jpe?g)$/i;
export const STAMP_MAX_MB = 5;

const flag = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0', 'on'])])
  .transform((v) => v === true || v === 'true' || v === '1' || v === 'on');

/** With the upload (multipart/form-data fields). */
export const clientStampMetaSchema = z.object({
  name: z.string().trim().min(1, 'Name the stamp').max(80),
  isDefault: flag.optional().default(false),
});

export const clientStampUpdateSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the stamp').max(80),
    isDefault: flag,
  })
  .partial();
export type ClientStampUpdate = z.input<typeof clientStampUpdateSchema>;

export interface ClientStampRow {
  id: string;
  clientId: string;
  name: string;
  isDefault: boolean;
  mimeType: string;
  sizeBytes: number;
  widthPx: number;
  heightPx: number;
  uploadedBy: string | null;
  createdAt: string;
}

/** What a document needs to offer and print a stamp. */
export type StampChoice = Pick<
  ClientStampRow,
  'id' | 'name' | 'isDefault' | 'widthPx' | 'heightPx'
>;
