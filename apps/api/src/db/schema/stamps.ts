import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { id, softDelete, timestamps } from './_common';
import { users } from './auth';
import { clients } from './reference';

/**
 * A client's stamps (company chop, or a chop with the signature on it): PNG or JPG images,
 * named, printed on the documents the client signs (VGM first). One may be the default.
 */
export const clientStamps = pgTable(
  'client_stamps',
  {
    id: id(),
    clientId: uuid('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** e.g. "Round stamp", "Stamp + signature NI CUNLAN". */
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    /** The image's pixel size, so a document keeps its proportions. */
    widthPx: integer('width_px').notNull(),
    heightPx: integer('height_px').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    sha256: text('sha256').notNull(),
    uploadedById: uuid('uploaded_by_id').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    index('client_stamps_client_idx').on(t.clientId),
    uniqueIndex('client_stamps_one_default')
      .on(t.clientId)
      .where(sql`${t.isDefault} AND ${t.deletedAt} IS NULL`),
  ],
);
