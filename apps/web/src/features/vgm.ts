import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { VgmData, VgmInput } from '@gs/shared';
import { api } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

/** Under shipments, so saving the shipment (containers, invoices) refreshes the VGM too. */
const vgmKey = (id: string) => [...queryKeys.shipments, 'vgm', id] as const;

/** An export CY/CY shipment's VGM: as saved, with blanks filled from the shipment. */
export const useVgm = (id: string, enabled = true) =>
  useQuery({
    queryKey: vgmKey(id),
    queryFn: () => api<VgmData>(`/shipments/${id}/vgm`),
    enabled,
  });

/** Saves the weights (the tare goes to the Seal Plan) and the signatory. */
export function useSaveVgm(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: VgmInput) => api<VgmData>(`/shipments/${id}/vgm`, { method: 'PUT', json: v }),
    onSuccess: (data) => {
      qc.setQueryData(vgmKey(id), data);
      return qc.invalidateQueries({ queryKey: queryKeys.sealPlans });
    },
  });
}
