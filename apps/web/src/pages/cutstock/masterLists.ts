import { cdcListState, type CdcMasterList, type CdcMasterListState } from '@gs/shared';
import { fmtDateFull } from '../../lib/format';

/** Today as YYYY-MM-DD in local time (Phnom Penh), for a list's Active / Expired state. */
export function todayIso(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const LIST_STATE_LABEL: Record<CdcMasterListState, string> = {
  ACTIVE: 'Active',
  EXPIRED: 'Expired',
  UPCOMING: 'Not issued yet',
};

/** A list's state on a date (default today). */
export const listState = (l: CdcMasterList, on = todayIso()) => cdcListState(l, on);

/** "QIP25021226-C01996 · 21-MAY-2026 → 20-MAY-2027 · Expired" for pickers. */
export function cdcListLabel(l: CdcMasterList, on = todayIso()): string {
  const dates =
    l.issueDate || l.expireDate
      ? ` · ${l.issueDate ? fmtDateFull(l.issueDate) : '?'} → ${l.expireDate ? fmtDateFull(l.expireDate) : 'no expiry'}`
      : '';
  const state = listState(l, on);
  return `${l.cdcNo || 'No CDC no.'}${dates}${state === 'ACTIVE' ? '' : ` · ${LIST_STATE_LABEL[state]}`}`;
}
