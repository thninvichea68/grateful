import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { CreditNoteReviewStatus, RecordSummaryReviewRow } from '@gs/shared';
import {
  useRecordSummaryReview,
  useRecordSummaryReviewColumnValues,
  useSetRecordSummaryReview,
} from '../../features/accounting';
import { useLookups } from '../../features/hooks';
import { ErrorBanner, Modal, Pager, ui } from '../../components/ui';
import { SearchBox } from '../../components/SearchBox';
import { HeaderFilter } from '../../components/HeaderFilter';
import { useHeaderFilters } from '../../components/useHeaderFilters';
import { DirectionToggle } from '../../components/DirectionToggle';
import { useToast } from '../../components/Toast';
import { fmtDateFull, fmtMoney } from '../../lib/format';
import { periodFilter } from '../../lib/period';
import { icons } from '../../layout/icons';
import { MODE, MONTHS, REVIEW } from './CreditNotesReview';
import s from './CreditNotesReview.module.css';
import { ReviewTabs } from './ReviewTabs';

/** The Status filter's values as the column shows them. */
const statusLabel = (v: string) => REVIEW[v as CreditNoteReviewStatus]?.label ?? v;

/**
 * The columns' least widths (px), No. to Status, sharing out what is left in proportion: the
 * same on every page, whatever its rows hold.
 */
const COLS = [48, 90, 172, 82, 120, 108, 120, 104, 122, 124, 94, 136];

/**
 * Accounting → Expense to Clients: Operations' submitted Record Summaries, for accounting to
 * check, as Broker Payments does for the broker's credit notes. Checking one fills the
 * shipment's Monthly Ledger row (INV, THC, REIM, DN); summaries are made in the sidebar's
 * Record Summary, not here. The five stat cards double as the status filter. Opening an
 * Unchecked summary marks it Reviewed; Approve and Revise are inside the summary.
 */
export function ExpenseToClients() {
  const navigate = useNavigate();
  const lookups = useLookups();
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
    review: get('review'),
  };
  // Excel-style header filters (?f=) and sort (?sort=key / -key), as on Broker Payments.
  const header = useHeaderFilters(params, setParams);
  const sort = get('sort');
  const list = useRecordSummaryReview({ ...q, filters: header.raw, sort });
  const { page: _page, pageSize: _size, ...valuesQuery } = q;
  const colValues = useRecordSummaryReviewColumnValues(header.openCol, {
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
  const counts = list.data?.counts;
  const thisYear = new Date().getFullYear();
  const years = [thisYear, thisYear - 1, thisYear - 2];
  const open = (id: string) => navigate(`/accounting/record-summaries/${id}`);
  const filtered = !!(
    q.clientId ||
    q.direction ||
    q.q ||
    period.changed ||
    q.review ||
    header.active ||
    sort
  );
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
      <ReviewTabs
        counts={counts}
        value={q.review ?? ''}
        onChange={(review) => set('review', review)}
        allIcon={icons.recordsummary({})}
      />

      <ErrorBanner error={list.error} />
      <div className={s.card}>
        <div className={s.toolbar}>
          <SearchBox
            className={s.search}
            placeholder="Search declare no. or RS no., e.g. I 122050"
            defaultValue={q.q}
            onChange={(e) => set('q', e.target.value.trim())}
            aria-label="Search by declare no."
          />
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
        </div>

        <div className={s.scroll}>
          <table
            className={`${s.table} ${s.fixed}`}
            style={{ minWidth: COLS.reduce((sum, w) => sum + w, 0) }}
          >
            <colgroup>
              {COLS.map((w, i) => (
                <col key={i} style={{ width: w }} />
              ))}
            </colgroup>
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
                        : 'No expenses to clients this month'}
                    </b>
                    <span>
                      {filtered
                        ? 'Try another client, month or status.'
                        : 'Pick another month for earlier ones. Record summaries appear here once Operations submit them to the Monthly Ledger.'}
                    </span>
                  </td>
                </tr>
              )}
              {list.data?.data.map((r, i) => (
                <tr
                  key={r.id}
                  tabIndex={0}
                  onClick={() => open(r.id)}
                  onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open(r.id)}
                >
                  <td className={s.muted}>{(q.page - 1) * q.pageSize + i + 1}</td>
                  <td className={s.mono}>{r.number ?? '-'}</td>
                  <td>
                    <span className={s.client}>{r.clientName.toUpperCase()}</span>
                  </td>
                  <td>
                    <span className={`${s.type} ${r.direction === 'IMPORT' ? s.imp : s.exp}`}>
                      {r.direction === 'IMPORT' ? 'IMPORT' : 'EXPORT'}
                    </span>
                  </td>
                  <td className={s.mono}>{r.declareNo ?? '-'}</td>
                  <td>{fmtDateFull(r.date)}</td>
                  <td className={s.mono}>{r.invNo ?? '-'}</td>
                  <td>{r.quantityText ?? '-'}</td>
                  <td>{r.port ?? '-'}</td>
                  <td>{MODE[r.transportMode] ?? '-'}</td>
                  <td className={`${s.num} ${s.fee}`}>{fmtMoney(r.total)}</td>
                  <td>
                    {/* Approve and Revise are inside the record summary, as in Broker Payments. */}
                    <span
                      className={`${s.statusPill} ${REVIEW[r.reviewStatus].cls}`}
                      // Sent back; it returns as Unchecked when Operations submit it again.
                      title={
                        r.reviewStatus === 'REVISED'
                          ? 'Returned to Operations for revision'
                          : undefined
                      }
                    >
                      {REVIEW[r.reviewStatus].label}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {list.data && list.data.meta.total > 0 && (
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

/** "Revised": send the summary back to Operations with what to change. */
export function SummaryReviseModal({
  row,
  onClose,
}: {
  row: Pick<RecordSummaryReviewRow, 'id' | 'declareNo' | 'clientName' | 'total'>;
  onClose: () => void;
}) {
  const toast = useToast();
  const setReview = useSetRecordSummaryReview();
  const [message, setMessage] = useState('');
  const send = () =>
    setReview.mutate(
      { id: row.id, reviewStatus: 'REVISED', message: message.trim() },
      {
        onSuccess: () => {
          toast(`${row.declareNo ?? 'Record summary'} sent back to Operations.`);
          onClose();
        },
      },
    );
  return (
    <Modal
      title="Send back for revision"
      sub={`${row.declareNo ?? '-'} · ${row.clientName} · ${fmtMoney(row.total)}`}
      onClose={onClose}
      width={500}
    >
      <ErrorBanner error={setReview.error} />
      <label className={s.reviseField}>
        <span>What should Operations change?</span>
        <textarea
          className="form-field-box"
          rows={4}
          maxLength={1000}
          placeholder="e.g. THC should be 35.00, and add the LOLO empty container line."
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      <p className={s.reviseNote}>
        The record summary goes back to Operations as a draft with this note, and its amounts leave
        the Monthly Ledger until they submit it again and you approve it.
      </p>
      <div className={ui.actions}>
        <button type="button" className="btn-cancel-shipment" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-create-submit"
          disabled={message.trim().length < 3 || setReview.isPending}
          onClick={send}
        >
          Send back
        </button>
      </div>
    </Modal>
  );
}
