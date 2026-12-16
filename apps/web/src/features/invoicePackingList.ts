import { useQuery } from '@tanstack/react-query';
import type { InvPlData } from '@gs/shared';
import { api } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

/** An export shipment's INV + PL as data (PDF page, stamp choice); under shipments so a save refreshes it. */
export const useInvPl = (id: string, enabled = true) =>
  useQuery({
    queryKey: [...queryKeys.shipments, 'invoice-packing-list', id] as const,
    queryFn: () => api<InvPlData>(`/shipments/${id}/invoice-packing-list`),
    enabled,
  });
