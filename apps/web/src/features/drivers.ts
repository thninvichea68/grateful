import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DeliveriesResponse,
  DeliveryAssignRow,
  DeliveryBoardRow,
  DriverFileRow,
  DriverRow,
  Paginated,
} from '@gs/shared';
import { api } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';
import { useApiMutation } from './admin';

type Query = Record<string, string | number | boolean | undefined>;

export const DRIVERS_KEY = ['drivers'] as const;

/** Driver Management's list (search, active filter, paging). */
export const useDrivers = (q: Query) =>
  useQuery({
    queryKey: [...DRIVERS_KEY, q],
    queryFn: () => api<Paginated<DriverRow>>('/drivers', { query: q }),
    placeholderData: keepPreviousData,
  });

export const useSaveDriver = (id: string | null) =>
  useApiMutation(
    (v: Record<string, unknown>) =>
      id
        ? api<DriverRow>(`/drivers/${id}`, { method: 'PATCH', json: v })
        : api<DriverRow>('/drivers', { method: 'POST', json: v }),
    [DRIVERS_KEY],
  );

export const useDeleteDriver = () =>
  useApiMutation((id: string) => api(`/drivers/${id}`, { method: 'DELETE' }), [DRIVERS_KEY]);

/** Active drivers for the delivery pick list (the broker has a handful, never thousands). */
export const useActiveDrivers = () =>
  useQuery({
    queryKey: [...DRIVERS_KEY, 'active'],
    queryFn: () =>
      api<Paginated<DriverRow>>('/drivers', { query: { active: true, pageSize: 1000 } }),
    select: (r) => r.data,
  });

const deliveriesKey = (shipmentId: string) => ['deliveries', shipmentId] as const;
/** The lists across shipments (board, Assign) that a trip change moves. */
const CROSS_SHIPMENT_KEYS = [
  ['deliveries', 'board'],
  ['deliveries', 'assign'],
];

/** A shipment's delivery trips, with its Arrive FTY. */
export const useDeliveries = (shipmentId: string) =>
  useQuery({
    queryKey: deliveriesKey(shipmentId),
    queryFn: () => api<DeliveriesResponse>('/deliveries', { query: { shipmentId } }),
  });

/** Saving can fill an import's Arrive FTY, so shipment lists and figures refetch too. */
export function useSaveDelivery(shipmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: Record<string, unknown> }) =>
      id
        ? api<DeliveriesResponse>(`/deliveries/${id}`, { method: 'PUT', json: body })
        : api<DeliveriesResponse>('/deliveries', { method: 'POST', json: body }),
    onSuccess: (data) => {
      qc.setQueryData(deliveriesKey(shipmentId), data);
      return Promise.all(
        [queryKeys.shipments, queryKeys.overview, queryKeys.analytics, ...CROSS_SHIPMENT_KEYS].map(
          (k) => qc.invalidateQueries({ queryKey: k }),
        ),
      );
    },
  });
}

export function useDeleteDelivery(shipmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<DeliveriesResponse>(`/deliveries/${id}`, { method: 'DELETE' }),
    onSuccess: (data) => {
      qc.setQueryData(deliveriesKey(shipmentId), data);
      return Promise.all(CROSS_SHIPMENT_KEYS.map((k) => qc.invalidateQueries({ queryKey: k })));
    },
  });
}

/** The broker's delivery board (Drivers → Deliveries). */
export const useDeliveryBoard = (q: Query) =>
  useQuery({
    queryKey: ['deliveries', 'board', q],
    queryFn: () => api<Paginated<DeliveryBoardRow>>('/deliveries/board', { query: q }),
    placeholderData: keepPreviousData,
  });

/** Drivers → Assign: shipments with containers still waiting for a driver (or every open one). */
export const useAssignList = (q: Query) =>
  useQuery({
    queryKey: ['deliveries', 'assign', q],
    queryFn: () => api<Paginated<DeliveryAssignRow>>('/deliveries/assign', { query: q }),
    placeholderData: keepPreviousData,
  });

const driverFilesKey = (id: string) => [...DRIVERS_KEY, 'files', id] as const;

export const useDriverFiles = (driverId: string) =>
  useQuery({
    queryKey: driverFilesKey(driverId),
    queryFn: () => api<DriverFileRow[]>(`/drivers/${driverId}/files`),
  });

export function useUploadDriverFile(driverId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { file: File; kind: string; title: string; expiresOn: string }) => {
      const fd = new FormData();
      fd.append('file', v.file);
      fd.append('kind', v.kind);
      if (v.title) fd.append('title', v.title);
      if (v.expiresOn) fd.append('expiresOn', v.expiresOn);
      return api<DriverFileRow[]>(`/drivers/${driverId}/files`, { method: 'POST', body: fd });
    },
    onSuccess: (data) => {
      qc.setQueryData(driverFilesKey(driverId), data);
      return qc.invalidateQueries({ queryKey: DRIVERS_KEY });
    },
  });
}

export function useDeleteDriverFile(driverId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fileId: string) =>
      api<DriverFileRow[]>(`/drivers/files/${fileId}`, { method: 'DELETE' }),
    onSuccess: (data) => {
      qc.setQueryData(driverFilesKey(driverId), data);
      return qc.invalidateQueries({ queryKey: DRIVERS_KEY });
    },
  });
}
