import { useNavigate, useSearchParams } from 'react-router-dom';
import type { BillingDocListItem, CreditNoteReviewStatus } from '@gs/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useDocColumnValues, useDocs } from '../../features/accounting';
import { useLookups } from '../../features/hooks';
import { ErrorBanner, Pager } from '../../components/ui';
import { SearchBox } from '../../components/SearchBox';
import { HeaderFilter } from '../../components/HeaderFilter';
import { useHeaderFilters } from '../../components/useHeaderFilters';
import { DirectionToggle } from '../../components/DirectionToggle';
import { fmtDateFull, fmtMoney } from '../../lib/format';
import { periodFilter } from '../../lib/period';
import { icons } from '../../layout/icons';
import { REVIEW } from './CreditNotesReview';
import { RecordSummaryInboxTable, RecordSummaryInboxToggle } from './RecordSummaryInbox';
import { RecordSummaryPackMenu } from './RecordSummaryPackMenu';
import { packFilters, STATUS_FILTER } from './recordSummaryPack';
// Same look as Credit Note and Accounting → Broker Payments.
import s from './CreditNotesReview.module.css';

const TYPE = 'record-summaries' as const;
/** Draft / Submitted / Reviewed or Approved by accounting / Revised (sent back) / Cancelled. */
const statusOf = (d: BillingDocListItem): { label: string; cls: string } =>
  d.status === 'VOID'
    ? { label: 'Cancelled', cls: s.void! }
    : d.status === 'DRAFT'
      ? d.reviewStatus === 'REVISED'
        ? { label: 'Revised', cls: s.revised! }
        : { label: 'Draft', cls: s.unchecked! }
      : d.reviewStatus && d.reviewStatus !== 'UNCHECKED'
        ? REVIEW[d.reviewStatus]
        : { label: 'Submitted', cls: s.neutral! };
/** The Status filter's values as the column shows them. */
const statusLabel = (v: string) =>
  STATUS_FILTER[v]?.label ?? REVIEW[v as CreditNoteReviewStatus]?.label ?? v;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MODE: Record<string, string> = { SEA: 'SEA', AIR: 'AIR', ROAD: 'TRUCK', RAIL: 'RAIL' };

/**
 * Sidebar → Record Summary (Operations), laid out like Credit Note: one card with the
 * filters, the table and the pager; a row opens the editor at `base`/:id. Accounting checks
 * the submitted ones in Accounting → Expense to Clients.
 */
export function RecordSummariesList({ base }: { base: string }) {
  const { can } = useAuth();
  const navigate = useNavigate();
  const lookups = useLookups();
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) || undefined;
  // The current month and year unless others (or All) are picked.
  const period = periodFilter(params);
  const filters = {
    q: get('q'),
    clientId: get('clientId'),
    direction: get('direction'),
    monthOfYear: period.month,
    year: period.year,
  };
  const statusKey = get('status');
  const statusFilter = statusKey ? STATUS_FILTER[statusKey] : undefined;
  // Excel-style header filters (?f=) and sort (?sort=key / -key), as on Expense to Clients.
  const header = useHeaderFilters(params, setParams);
  const sort = get('sort');
  const listFilters = {
    ...filters,
    status: statusFilter?.status,
    review: statusFilter?.review,
    filters: header.raw,
  };
  const q = {
    ...listFilters,
    page: Number(params.get('page') ?? 1),
    pageSize: Number(params.get('pageSize') ?? 50),
    sort: sort?.replace(/^-/, ''),
    dir: sort && (sort.startsWith('-') ? 'desc' : 'asc'),
  };
  const list = useDocs(TYPE, q);
  const colValues = useDocColumnValues(TYPE, header.openCol ?? '', listFilters, !!header.openCol);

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
    q.q ||
    q.clientId ||
    q.direction ||
    period.changed ||
    q.status ||
    header.active ||
    sort
  );
  const open = (id: string) => navigate(`${base}/${id}`);
  // ?view=inbox: the table shows accounting's messages instead of the summaries.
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
          <RecordSummaryInboxToggle active={inboxView} onClick={toggleInbox} />
          <SearchBox
            className={s.search}
            placeholder="Search declare no. or RS no."
            defaultValue={q.q}
            onChange={(e) => set('q', e.target.value.trim())}
            aria-label="Search by declare no."
          />
          {!inboxView && (
            <>
              <select
                className={s.select}
                value={statusFilter ? statusKey : ''}
                onChange={(e) => set('status', e.target.value)}
                aria-label="Status"
              >
                <option value="">All statuses</option>
                {Object.entries(STATUS_FILTER).map(([k, f]) => (
                  <option key={k} value={k}>
                    {f.label}
                  </option>
                ))}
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
                value={q.monthOfYear ?? ''}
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
          {can('recordsummaries:write') && (
            <button type="button" className={s.newBtn} onClick={() => navigate(`${base}/new`)}>
              {icons.plus({ width: 15, height: 15 })} New Record Summary
            </button>
          )}
          {!inboxView && (
            <RecordSummaryPackMenu
              filters={{ ...packFilters(params), month: q.monthOfYear, year: q.year }}
              count={list.data?.meta.total ?? 0}
            />
          )}
        </div>

        <div className={s.scroll}>
          {inboxView ? (
            <RecordSummaryInboxTable base={base} search={q.q} />
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th>No.</th>
                  {head('number', 'RS No.')}
                  {head('client', 'Client')}
                  {head('type', 'Type')}
                  {head('declareNo', 'Declare No.')}
                  {head('date', 'Date', { kind: 'date', format: fmtDateFull })}
                  {head('invNo', 'Invoice No.')}
                  {head('quantity', 'Quantity')}
                  {head('port', 'Port')}
                  {head('freight', 'Mode', { format: (v) => MODE[v] ?? v })}
                  {head('total', 'Total', { kind: 'number', className: s.num, format: fmtMoney })}
                  {head('status', 'Status', { format: statusLabel })}
                </tr>
              </thead>
              <tbody>
                {list.isLoading && (
                  <tr>
                    <td colSpan={12} className={s.empty}>
                      Loading…
                    </td>
                  </tr>
                )}
                {list.data?.data.length === 0 && (
                  <tr>
                    <td colSpan={12} className={s.empty}>
                      <span className={s.emptyIcon}>
                        {icons.recordsummary({ width: 22, height: 22 })}
                      </span>
                      <b>
                        {filtered
                          ? 'Nothing matches these filters'
                          : 'No record summaries this month'}
                      </b>
                      <span>
                        {filtered
                          ? 'Try another client, month or status.'
                          : 'Pick another month for earlier ones, or start one with “New Record Summary” and pick the declaration.'}
                      </span>
                    </td>
                  </tr>
                )}
                {list.data?.data.map((d, i) => (
                  <tr
                    key={d.id}
                    tabIndex={0}
                    onClick={() => open(d.id)}
                    onKeyDown={(e) =>
                      e.key === 'Enter' && e.target === e.currentTarget && open(d.id)
                    }
                  >
                    <td className={s.cn}>{(q.page - 1) * q.pageSize + i + 1}</td>
                    <td className={s.mono}>{d.number ?? '-'}</td>
                    <td>
                      <span className={s.client}>{d.clientName.toUpperCase()}</span>
                    </td>
                    <td>
                      {d.direction && (
                        <span className={`${s.type} ${d.direction === 'IMPORT' ? s.imp : s.exp}`}>
                          {d.direction === 'IMPORT' ? 'IMPORT' : 'EXPORT'}
                        </span>
                      )}
                    </td>
                    <td className={s.mono}>{d.billTo ?? d.declareNo ?? '-'}</td>
                    <td>{fmtDateFull(d.date)}</td>
                    <td className={s.mono}>{d.invNo ?? '-'}</td>
                    <td>{d.quantityText ?? '-'}</td>
                    <td>{d.port?.toUpperCase() ?? '-'}</td>
                    <td>{d.transportMode ? (MODE[d.transportMode] ?? d.transportMode) : '-'}</td>
                    <td className={`${s.num} ${s.fee}`}>{fmtMoney(d.total)}</td>
                    <td>
                      <span className={`${s.statusPill} ${statusOf(d).cls}`}>
                        {statusOf(d).label}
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
    </section>
  );
}
