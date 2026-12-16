import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ClientStampRow, ClientStampUpdate } from '@gs/shared';
import { api } from '../lib/api';
import { fetchFile } from '../lib/files';
import { queryKeys } from '../lib/queryKeys';

const stampsKey = (clientId: string) => [...queryKeys.client(clientId), 'stamps'] as const;

/** A client's stamps (Clients → a client → Stamps), the default first. */
export const useClientStamps = (clientId: string, enabled = true) =>
  useQuery({
    queryKey: stampsKey(clientId),
    queryFn: () => api<ClientStampRow[]>(`/clients/${clientId}/stamps`),
    enabled,
  });

/** Every change returns the client's stamps; a VGM offers them too, so it refetches. */
function useStampMutation<V>(clientId: string, fn: (v: V) => Promise<ClientStampRow[]>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (rows) => {
      qc.setQueryData(stampsKey(clientId), rows);
      return qc.invalidateQueries({ queryKey: [...queryKeys.shipments, 'vgm'] });
    },
  });
}

export const useUploadStamp = (clientId: string) =>
  useStampMutation(clientId, (v: { file: File; name: string; isDefault: boolean }) => {
    const fd = new FormData();
    fd.append('file', v.file);
    fd.append('name', v.name);
    fd.append('isDefault', String(v.isDefault));
    return api<ClientStampRow[]>(`/clients/${clientId}/stamps`, { method: 'POST', body: fd });
  });

export const useUpdateStamp = (clientId: string) =>
  useStampMutation(clientId, ({ id, ...body }: ClientStampUpdate & { id: string }) =>
    api<ClientStampRow[]>(`/clients/stamps/${id}`, { method: 'PATCH', json: body }),
  );

export const useDeleteStamp = (clientId: string) =>
  useStampMutation(clientId, (id: string) =>
    api<ClientStampRow[]>(`/clients/stamps/${id}`, { method: 'DELETE' }),
  );

/**
 * A stamp's image as an object URL (the API needs the sign-in header, so a plain <img src>
 * can't load it). Null while loading, or when there is no stamp.
 */
export function useStampImage(stampId: string | null | undefined): {
  url: string | null;
  failed: boolean;
} {
  const [state, setState] = useState<{ id: string; url: string | null; failed: boolean } | null>(
    null,
  );
  useEffect(() => {
    if (!stampId) return;
    const ctrl = new AbortController();
    let url: string | null = null;
    fetchFile(`/clients/stamps/${stampId}/image`, {}, ctrl.signal)
      .then(({ blob }) => {
        url = URL.createObjectURL(blob);
        setState({ id: stampId, url, failed: false });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setState({ id: stampId, url: null, failed: true });
      });
    return () => {
      ctrl.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [stampId]);
  return state && state.id === stampId
    ? { url: state.url, failed: state.failed }
    : { url: null, failed: false };
}
