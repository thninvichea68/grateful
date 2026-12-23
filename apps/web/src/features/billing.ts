import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AgencyCandidate,
  AgencyLineInput,
  BillingClientMonth,
  BillingDraftsInput,
  BillingDraftsResult,
  BillingIssueResult,
  BillingOverview,
  BillingPack,
  BillingPackType,
  CarryCandidate,
  CarryDocsInput,
  OfficialReceipt,
  Paginated,
  ReceiptInput,
} from '@gs/shared';
import { api } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

/* Client Billing lives under the accounting key, so document changes refresh it too. */
const KEY = ['accounting'] as const;

function useInvalidateBilling() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [KEY, queryKeys.analytics, queryKeys.overview, queryKeys.clients].map((k) =>
        qc.invalidateQueries({ queryKey: k }),
      ),
    );
}

/** Every client with billing in the month. */
export function useBillingOverview(month: string) {
  return useQuery({
    queryKey: [...KEY, 'billing', month],
    queryFn: () => api<BillingOverview>('/accounting/billing', { query: { month } }),
    placeholderData: keepPreviousData,
  });
}

/** One client's month: shipments with their documents, statements, receipts. */
export function useClientMonth(clientId: string, month: string) {
  return useQuery({
    queryKey: [...KEY, 'billing', clientId, month],
    queryFn: () => api<BillingClientMonth>(`/accounting/billing/${clientId}`, { query: { month } }),
    placeholderData: keepPreviousData,
  });
}

export function useBillingPack(clientId: string, month: string, recordId?: string) {
  return useQuery({
    queryKey: [...KEY, 'billing-pack', clientId, month, recordId],
    queryFn: () =>
      api<BillingPack>(`/accounting/billing/${clientId}/pack`, { query: { month, recordId } }),
    enabled: !!month,
  });
}

export function useCreateDrafts(clientId: string) {
  const invalidate = useInvalidateBilling();
  return useMutation({
    mutationFn: (body: BillingDraftsInput) =>
      api<BillingDraftsResult>(`/accounting/billing/${clientId}/drafts`, {
        method: 'POST',
        json: body,
      }),
    onSuccess: invalidate,
  });
}

/** Issued documents of earlier months that can be carried onto `month`'s statement. */
export function useCarryCandidates(clientId: string, month: string, enabled: boolean) {
  return useQuery({
    queryKey: [...KEY, 'billing-carry', clientId, month],
    queryFn: () =>
      api<CarryCandidate[]>(`/accounting/billing/${clientId}/carry-candidates`, {
        query: { month },
      }),
    enabled,
  });
}

/** Carry documents onto a later month's statement, or (month null) back onto their own. */
export function useCarryDocs(clientId: string) {
  const invalidate = useInvalidateBilling();
  return useMutation({
    mutationFn: (body: CarryDocsInput) =>
      api<{ month: string | null; count: number }>(`/accounting/billing/${clientId}/carry`, {
        method: 'POST',
        json: body,
      }),
    onSuccess: invalidate,
  });
}

/** Declarations whose agency invoice / THC can be billed in `month`, before their declare month. */
export function useAgencyCandidates(clientId: string, month: string, enabled: boolean) {
  return useQuery({
    queryKey: [...KEY, 'billing-agency', clientId, month],
    queryFn: () =>
      api<AgencyCandidate[]>(`/accounting/billing/${clientId}/agency-candidates`, {
        query: { month },
      }),
    enabled,
  });
}

/** "+ Invoice/THC DIS": opens the shipment's agency row (with its DIS number) in an earlier month. */
export function useOpenAgencyLine(clientId: string) {
  const invalidate = useInvalidateBilling();
  return useMutation({
    mutationFn: (body: AgencyLineInput) =>
      api<{ recordId: string }>(`/accounting/billing/${clientId}/agency`, {
        method: 'POST',
        json: body,
      }),
    onSuccess: invalidate,
  });
}

/** "Separate Invoice/THC DIS": an issued THC DIS of an earlier month onto a row of its own. */
export function useSeparateAgency() {
  const invalidate = useInvalidateBilling();
  return useMutation({
    mutationFn: (recordId: string) =>
      api<{ recordId: string }>(`/accounting/ledger/${recordId}/separate-agency`, {
        method: 'POST',
      }),
    onSuccess: invalidate,
  });
}

/** ⋯ → Exclude from statement / Include in statement: one document on or off the month statement. */
export function useStatementExclusion() {
  const invalidate = useInvalidateBilling();
  return useMutation({
    mutationFn: ({
      type,
      id,
      excluded,
    }: {
      type: BillingPackType;
      id: string;
      excluded: boolean;
    }) =>
      api<{ excluded: boolean }>(`/accounting/docs/${type}/${id}/statement`, {
        method: 'POST',
        json: { excluded },
      }),
    onSuccess: invalidate,
  });
}

export function useIssueDrafts(clientId: string) {
  const invalidate = useInvalidateBilling();
  return useMutation({
    mutationFn: (month: string) =>
      api<BillingIssueResult>(`/accounting/billing/${clientId}/issue`, {
        method: 'POST',
        json: { month },
      }),
    onSuccess: invalidate,
  });
}

export function useReceipts(q: Record<string, string | number | undefined>) {
  return useQuery({
    queryKey: [...KEY, 'receipts', q],
    queryFn: () => api<Paginated<OfficialReceipt>>('/accounting/receipts', { query: q }),
    placeholderData: keepPreviousData,
  });
}

export function useReceipt(id: string | undefined) {
  return useQuery({
    queryKey: [...KEY, 'receipt', id],
    queryFn: () => api<OfficialReceipt>(`/accounting/receipts/${id}`),
    enabled: !!id,
  });
}

export function useCreateReceipt() {
  const invalidate = useInvalidateBilling();
  return useMutation({
    mutationFn: (body: ReceiptInput) =>
      api<OfficialReceipt>('/accounting/receipts', { method: 'POST', json: body }),
    onSuccess: invalidate,
  });
}

export function useVoidReceipt() {
  const invalidate = useInvalidateBilling();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      api<OfficialReceipt>(`/accounting/receipts/${id}/void`, {
        method: 'POST',
        json: { reason },
      }),
    onSuccess: invalidate,
  });
}
