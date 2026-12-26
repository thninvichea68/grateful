import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { BillingDocStatus, CreditNoteReviewRow, CreditNoteReviewStatus } from '@gs/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useCreditNoteList, useCreditNoteListColumnValues } from '../../features/accounting';
import { useLookups } from '../../features/hooks';
import { ErrorBanner, Pager } from '../../components/ui';
import { SearchBox } from '../../components/SearchBox';
import { HeaderFilter } from '../../components/HeaderFilter';
import { useHeaderFilters } from '../../components/useHeaderFilters';
import { DirectionToggle } from '../../components/DirectionToggle';
import { fmtDateFull, fmtMoney } from '../../lib/format';
import { periodFilter } from '../../lib/period';
import { icons } from '../../layout/icons';
import { NewCreditNoteModal } from './NewCreditNoteModal';
import { InboxTable, InboxToggle } from './Inbox';
import { PackMenu } from './PackMenu';
import { packFilters } from './creditNotePack';
import { REVIEW } from '../accounting/CreditNotesReview';
// Same look as Accounting → Broker Payments.
import s from '../accounting/CreditNotesReview.module.css';

const BASE = '/credit-noted';
const STATUS: Record<BillingDocStatus, { label: string; cls: string }> = {
  DRAFT: { label: 'Draft', cls: s.unchecked! },
  ISSUED: { label: 'Submitted', cls: s.checked! },
  VOID: { label: 'Discarded', cls: s.void! },
};
/** Once submitted, accounting's check (Reviewed / Approved) replaces "Submitted". */
const statusOf = (r: CreditNoteReviewRow): { label: string; cls: string } =>
  r.status === 'DRAFT' && r.reviewStatus === 'REVISED'
    ? { label: 'Revised', cls: s.revised! }
    : r.status === 'ISSUED' && r.reviewStatus !== 'UNCHECKED'
      ? REVIEW[r.reviewStatus]
      : STATUS[r.status];
/** The Status filter's values as the column shows them. */
const statusLabel = (v: string) =>
  STATUS[v as BillingDocStatus]?.label ?? REVIEW[v as CreditNoteReviewStatus]?.label ?? v;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MODE: Record<string, string> = { SEA: 'SEA', AIR: 'AIR', ROAD: 'LAND', RAIL: 'RAIL' };

/** Sidebar → Credit Note: the broker's vouchers, drafts and submitted. */
export function CreditNotedList() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const lookups = useLookups();
  const [picking, setPicking] = useState(false);
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) || undefined;
  // The current month and year unless others (or All) are picked.
  const period = periodFilter(params);
  const q = {
    page: Number(params.get('page') ?? 1),
    pageSize: Number(params.get('pageSize') ?? 50),
    clientId: get('clientId'),
    direction: get('direction'),
    q: get('q'),
    month: period.month,
    year: period.year,
    status: get('status'),
  };
  // Excel-style header filters (?f=) and sort (?sort=key / -key), as on Broker Payments.
  const header = useHeaderFilters(params, setParams);
  const sort = get('sort');
  const list = useCreditNoteList({ ...q, filters: header.raw, sort });
  const { page: _page, pageSize: _size, ...valuesQuery } = q;
  const colValues = useCreditNoteListColumnValues(header.openCol, {
    ...valuesQuery,
    filters: header.raw,
  });
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };
  const thisYear = new Date().getFullYear();
  const years = [thisYear, thisYear - 1, thisYear - 2];
  const filtered = !!(
    q.clientId ||
    q.direction ||
    q.q ||
    period.changed ||
    q.status ||
    header.active ||
    sort
  );
  const open = (id: string) => navigate(`${BASE}/${id}`);
  // ?view=inbox: the table shows accounting's messages instead of the credit notes.
  const inboxView = params.get('view') === 'inbox';
  const toggleInbox = () => set('view', inboxView ? '' : 'inbox');

  /** A column header with its filter and sort. */
  const head = (
    col: string,
    label: string,
    o: { kind?: 'number' | 'date'; className?: string; format?: (v: string) => string } = {},
  ) => (
    <th className={o.className}>
      <HeaderFilter
        label={label}
        kind={o.kind}
        format={o.format}
        open={header.openCol === col}
        onOpen={() => header.setOpenCol(col)}
        onClose={header.close}
        values={header.openCol === col ? colValues.data : undefined}
        loading={colValues.isLoading}
        selected={header.filters[col]}
        sort={sort === col ? 'asc' : sort === `-${col}` ? 'desc' : undefined}
        onApply={(kept) => header.apply(col, kept)}
        onSort={(d) => set('sort', d === 'asc' ? col : `-${col}`)}
      />
    </th>
  );

  return (
    <section className={`view active ${s.page} ${s.fill}`}>
      <ErrorBanner error={list.error} />
      <div className={s.card}>
        <div className={s.toolbar}>
          <InboxToggle active={inboxView} onClick={toggleInbox} />
          <SearchBox
            className={s.search}
            placeholder="Search declare no."
            defaultValue={q.q}
            onChange={(e) => set('q', e.target.value.trim())}
            aria-label="Search by declare no."
          />
          {!inboxView && (
            <>
              <select
                className={s.select}
                value={q.status ?? ''}
                onChange={(e) => set('status', e.target.value)}
                aria-label="Status"
              >
                <option value="">All statuses</option>
                <option value="DRAFT">Draft</option>
                <option value="ISSUED">Submitted</option>
                <option value="VOID">Discarded</option>
              </select>
              <select
                className={s.select}
                value={q.clientId ?? ''}
                onChange={(e) => set('clientId', e.target.value)}
                aria-label="Client"
              >
                <option value="">All clients</option>
                {lookups.data?.clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <DirectionToggle value={q.direction} onChange={(d) => set('direction', d)} />
              <select
                className={s.select}
                value={q.month ?? ''}
                onChange={(e) => set('month', e.target.value || 'all')}
                aria-label="Month"
              >
                <option value="">All months</option>
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
              <select
                className={s.select}
                value={q.year ?? ''}
                onChange={(e) => set('year', e.target.value || 'all')}
                aria-label="Year"
              >
                <option value="">All years</option>
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
              {filtered && (
                <button
                  type="button"
                  className={s.clear}
                  onClick={() => setParams({}, { replace: true })}
                >
                  Clear
                </button>
              )}
            </>
          )}
          {can('creditnotes:write') && (
            <button type="button" className={s.newBtn} onClick={() => setPicking(true)}>
              {icons.plus({ width: 15, height: 15 })} New Credit Note
            </button>
          )}
          {!inboxView && (
            <PackMenu
              filters={{ ...packFilters(params), month: q.month, year: q.year }}
              count={list.data?.meta.total ?? 0}
            />
          )}
        </div>

        <div className={s.scroll}>
          {inboxView ? (
            <InboxTable search={q.q} />
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th>No.</th>
                  {head('number', 'CN No.')}
                  {head('client', 'Client')}
                  {head('type', 'Type')}
                  {head('declareNo', 'Declare No.')}
                  {head('date', 'Date', { kind: 'date', format: fmtDateFull })}
                  {head('quantity', 'Quantity')}
                  {head('port', 'Port')}
                  {head('freight', 'Mode', { format: (v) => MODE[v] ?? v })}
                  {head('total', 'Clear fee', {
                    kind: 'number',
                    className: s.num,
                    format: fmtMoney,
                  })}
                  {head('status', 'Status', { format: statusLabel })}
                </tr>
              </thead>
              <tbody>
                {list.isLoading && (
                  <tr>
                    <td colSpan={11} className={s.empty}>
                      Loading…
                    </td>
                  </tr>
                )}
                {list.data?.data.length === 0 && (
                  <tr>
                    <td colSpan={11} className={s.empty}>
                      <span className={s.emptyIcon}>
                        {icons.creditnote({ width: 22, height: 22 })}
                      </span>
                      <b>
                        {filtered ? 'Nothing matches these filters' : 'No credit notes this month'}
                      </b>
                      <span>
                        {filtered
                          ? 'Try another client, month or status.'
                          : 'Pick another month for earlier ones, or start one with “New Credit Note” and pick the declaration.'}
                      </span>
                    </td>
                  </tr>
                )}
                {list.data?.data.map((r, i) => (
                  <tr
                    key={r.id}
                    tabIndex={0}
                    onClick={() => open(r.id)}
                    onKeyDown={(e) => e.key === 'Enter' && open(r.id)}
                  >
                    {/* Row position, as on Record Summary; the voucher number beside it. */}
                    <td className={s.cn}>{(q.page - 1) * q.pageSize + i + 1}</td>
                    <td className={s.mono}>{r.number ?? '-'}</td>
                    <td>
                      <span className={s.client}>{r.clientName.toUpperCase()}</span>
                    </td>
                    <td>
                      {r.direction && (
                        <span className={`${s.type} ${r.direction === 'IMPORT' ? s.imp : s.exp}`}>
                          {r.direction === 'IMPORT' ? 'IMPORT' : 'EXPORT'}
                        </span>
                      )}
                    </td>
                    <td className={s.mono}>{r.declareNo ?? '-'}</td>
                    <td>{fmtDateFull(r.date)}</td>
                    <td>{r.quantityText ?? '-'}</td>
                    <td>{r.port ?? '-'}</td>
                    <td>{r.transportMode ? MODE[r.transportMode] : '-'}</td>
                    <td className={`${s.num} ${s.fee}`}>{fmtMoney(r.total)}</td>
                    <td>
                      <span className={`${s.statusPill} ${statusOf(r).cls}`}>
                        {statusOf(r).label}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {!inboxView && list.data && list.data.meta.total > 0 && (
          <div className={s.foot}>
            <Pager
              {...list.data.meta}
              onPage={(p) => set('page', String(p))}
              onPageSize={(n) => set('pageSize', String(n))}
            />
          </div>
        )}
      </div>
      {picking && <NewCreditNoteModal base={BASE} onClose={() => setPicking(false)} />}
    </section>
  );
}
