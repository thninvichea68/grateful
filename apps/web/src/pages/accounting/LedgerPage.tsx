import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { vatLabel, type LedgerRow } from '@gs/shared';
import { useLedger, useLedgerColumnValues } from '../../features/accounting';
import { useLookups } from '../../features/hooks';
import { Pager, TableState, ui } from '../../components/ui';
import { CheaPill, Pill } from '../../components/StatusPill';
import { useToast } from '../../components/Toast';
import { downloadFile } from '../../lib/files';
import { fmtDate, fmtNum } from '../../lib/format';
import { icons } from '../../layout/icons';
import { SearchBox } from '../../components/SearchBox';
import { HeaderFilter } from '../../components/HeaderFilter';
import { useHeaderFilters } from '../../components/useHeaderFilters';
import { StatTile, StatTiles } from '../../components/StatTiles';
import { LedgerModal } from './LedgerModal';
import { ClearFeePayments } from './ClearFeePayments';
import l from './LedgerPage.module.css';

const thisMonth = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format(new Date()).slice(0, 7);
const m = (v: string) => fmtNum(v, 2);
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** 2026-08-22 → Saturday (the date is a plain calendar day, so read it as UTC). */
const weekday = (iso: string | null | undefined) =>
  iso ? (WEEKDAYS[new Date(`${iso.slice(0, 10)}T00:00:00Z`).getUTCDay()] ?? '-') : '-';
const CHEA_LABEL: Record<string, string> = {
  PAID: 'Paid',
  UNPAID: 'Unpaid',
  NA: 'N/A',
  AWAITING: 'Awaiting check',
};
const money = { kind: 'number', format: m } as const;
const asDate = { kind: 'date', format: fmtDate } as const;
/** A rate with its unit: 4,076 KHR. */
const khr = (v: string | number | null | undefined) =>
  v == null || v === '' ? '-' : `${fmtNum(v, 0)} KHR`;

/** The table's columns, keyed as the API's header filters. */
const COLUMNS: {
  key: string;
  label: string;
  kind?: 'number' | 'date';
  align?: 'right';
  format?: (v: string) => string;
}[] = [
  { key: 'chea', label: 'Broker Payment', format: (v) => CHEA_LABEL[v] ?? v },
  { key: 'portNo', label: 'Port Number' },
  { key: 'portCode', label: 'Port Code' },
  { key: 'portName', label: 'Port Name' },
  { key: 'declareNo', label: 'Declare' },
  { key: 'declareDate', label: 'Date', ...asDate },
  { key: 'client', label: 'Client' },
  { key: 'inv', label: 'INV' },
  { key: 'dis', label: 'DIS' },
  { key: 'dn', label: 'DN' },
  { key: 'invDate', label: 'Date (INV)', ...asDate },
  { key: 'exchangeRate', label: 'Rate', ...money, format: khr },
  { key: 'weekday', label: 'Weekday' },
  { key: 'clearFee', label: 'Clear Fee', ...money },
  { key: 'thc', label: 'THC', ...money },
  { key: 'otherPay', label: 'Other Pay', ...money },
  { key: 'commission', label: 'CM', ...money },
  { key: 'invRevenue', label: 'INV (Revenue)', ...money },
  { key: 'disTotal', label: 'DIS (Formula)', ...money },
  { key: 'vat', label: 'VAT', ...money },
  { key: 'dnTotal', label: 'DN Total', ...money },
  { key: 'netProfit', label: 'Net Profit', ...money },
  { key: 'mark', label: 'Mark' },
];
const docNo = (
  r: LedgerRow,
  type: 'tax-invoices' | 'disbursements' | 'debit-notes',
  value: string | null,
) => {
  const d = r.documents.find((x) => x.type === type && x.number === value && x.status !== 'VOID');
  if (!value) return '-';
  return d ? (
    <Link
      to={`/accounting/${type}/${d.id}`}
      onClick={(e) => e.stopPropagation()}
      style={{ color: 'var(--accent-primary)', fontWeight: 600 }}
    >
      {value}
    </Link>
  ) : (
    value
  );
};

export function LedgerPage() {
  const toast = useToast();
  const lookups = useLookups();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<LedgerRow | null>(null);
  const header = useHeaderFilters(params, setParams);
  const sort = params.get('sort') ?? undefined;
  // Period: a month (default) or a whole year (?year=2026, Jan–Dec).
  const year = params.get('year');
  const month = year ? '' : (params.get('month') ?? thisMonth());
  const currentYear = Number(thisMonth().slice(0, 4));
  const years = Array.from({ length: 8 }, (_, i) => String(currentYear + 1 - i));
  const q = {
    month: month || undefined,
    year: year || undefined,
    clientId: params.get('clientId') || undefined,
    cheaStatus: params.get('chea') || undefined,
    q: params.get('q') || undefined,
    filters: header.raw,
    page: Number(params.get('page') ?? 1),
    pageSize: Number(params.get('pageSize') ?? 50),
    sort,
  };
  const list = useLedger(q);
  // The open header filter's values come from the list's other filters, not the page.
  const { page: _page, pageSize: _size, sort: _sort, ...valuesQuery } = q;
  const colValues = useLedgerColumnValues(header.openCol, valuesQuery);
  const t = list.data?.totals;
  // "VAT 10%" while every row shown has the same percent; just "VAT" across a rate change.
  const vatRates = new Set((list.data?.data ?? []).map((r) => Number(r.vatRate)));
  const vatHead = vatRates.size === 1 ? vatLabel([...vatRates][0]) : 'VAT';
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v || k === 'month') next.set(k, v);
    else next.delete(k);
    if (k !== 'page') next.delete('page');
    setParams(next, { replace: true });
  };
  const setPeriod = (p: { month: string } | { year: string }) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    if ('year' in p) {
      next.delete('month');
      next.set('year', p.year);
    } else {
      next.delete('year');
      next.set('month', p.month);
    }
    setParams(next, { replace: true });
  };

  return (
    <section className={`view active ${l.fill}`}>
      <div className="card">
        <div className={l.filters}>
          <select
            className={ui.input}
            value={year ? 'year' : 'month'}
            onChange={(e) =>
              e.target.value === 'year'
                ? setPeriod({ year: (month || thisMonth()).slice(0, 4) })
                : setPeriod({
                    // Back to this month if it's the year being viewed, else that year's January.
                    month: year && !thisMonth().startsWith(year) ? `${year}-01` : thisMonth(),
                  })
            }
            aria-label="View by"
          >
            <option value="month">Monthly</option>
            <option value="year">Yearly</option>
          </select>
          {year ? (
            <select
              className={ui.input}
              value={year}
              onChange={(e) => setPeriod({ year: e.target.value })}
              aria-label="Year"
            >
              {(years.includes(year) ? years : [year, ...years]).map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="month"
              className={ui.input}
              value={month}
              onChange={(e) => set('month', e.target.value)}
              aria-label="Month"
            />
          )}
          <span className={l.divider} aria-hidden="true" />
          <select
            className={ui.input}
            value={q.clientId ?? ''}
            onChange={(e) => set('clientId', e.target.value)}
            aria-label="Client"
          >
            <option value="">All clients</option>
            {lookups.data?.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code}
              </option>
            ))}
          </select>
          <select
            className={ui.input}
            value={q.cheaStatus ?? ''}
            onChange={(e) => set('chea', e.target.value)}
            aria-label="Broker payment"
          >
            <option value="">Paid &amp; unpaid</option>
            <option value="UNPAID">Unpaid</option>
            <option value="PAID">Paid</option>
            <option value="AWAITING">Awaiting check</option>
            <option value="NA">N/A</option>
          </select>
          <SearchBox
            className={l.search}
            placeholder="Search declare, INV or DN no…"
            defaultValue={q.q}
            onChange={(e) => set('q', e.target.value.trim())}
            aria-label="Search"
          />
          {(header.active || sort) && (
            <button
              type="button"
              className={ui.ghostBtn}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.delete('f');
                next.delete('sort');
                next.delete('page');
                setParams(next, { replace: true });
              }}
            >
              Clear filters
            </button>
          )}
          <div className={l.actions}>
            <button
              type="button"
              className={l.export}
              onClick={() =>
                downloadFile('/accounting/ledger/export.xlsx', {
                  month: month || undefined,
                  year: year || undefined,
                  clientId: q.clientId,
                  filters: header.raw,
                  sort,
                }).catch(() => toast('Export failed.'))
              }
            >
              {icons.download({})}
              Export Excel
            </button>
          </div>
        </div>
        {t && (
          <StatTiles columns={8}>
            <StatTile label="Entries" value={fmtNum(t.rows)} />
            <StatTile label="INV (Service revenue)" value={`$${m(t.invRevenue)}`} />
            <StatTile label="Disbursements" value={`$${m(t.disTotal)}`} />
            <StatTile label="Debit notes" value={`$${m(t.dnTotal)}`} />
            <StatTile label={`${vatHead} (Not profit)`} value={`$${m(t.vat)}`} />
            <StatTile
              label="Net profit"
              value={`$${m(t.netProfit)}`}
              tone={Number(t.netProfit) < 0 ? 'danger' : 'success'}
              span={2}
              tooltip="(INV + DIS + DN) − (Clear fee + THC + CM + Other)"
            />
            <StatTile
              label="Unpaid (broker)"
              value={t.unpaid}
              tone={t.unpaid > 0 ? 'warning' : undefined}
              pressed={q.cheaStatus === 'UNPAID'}
              onClick={() => set('chea', q.cheaStatus === 'UNPAID' ? '' : 'UNPAID')}
              tooltip={q.cheaStatus === 'UNPAID' ? 'Show all' : 'Show unpaid only'}
            />
          </StatTiles>
        )}
        <div className={`plans-table-scroll ${l.tableScroll}`}>
          <table className="data-table-clean">
            <thead>
              <tr>
                {COLUMNS.map((c) => (
                  <th key={c.key}>
                    <HeaderFilter
                      label={c.key === 'vat' ? vatHead : c.label}
                      kind={c.kind}
                      align={c.align}
                      format={c.format}
                      open={header.openCol === c.key}
                      onOpen={() => header.setOpenCol(c.key)}
                      onClose={header.close}
                      values={header.openCol === c.key ? colValues.data : undefined}
                      loading={colValues.isLoading}
                      selected={header.filters[c.key]}
                      sort={sort === c.key ? 'asc' : sort === `-${c.key}` ? 'desc' : undefined}
                      onApply={(kept) => header.apply(c.key, kept)}
                      onSort={(d) => set('sort', d === 'asc' ? c.key : `-${c.key}`)}
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <TableState
                cols={23}
                loading={list.isLoading}
                error={list.error}
                empty={list.data?.data.length === 0}
                emptyText="No ledger entries for these filters."
              />
              {list.data?.data.map((r) => (
                <tr
                  key={r.id}
                  className="plans-row-clickable"
                  tabIndex={0}
                  onClick={() => setOpen(r)}
                  onKeyDown={(e) => e.key === 'Enter' && setOpen(r)}
                >
                  <td>
                    {/* N/A: nothing to pay Chea; Awaiting check: credit note not checked yet. */}
                    <CheaPill status={r.cheaStatus} />
                  </td>
                  <td>{r.portNo ?? '-'}</td>
                  <td>{r.portCode ?? '-'}</td>
                  <td>{r.portName ?? '-'}</td>
                  <td className="val-bold">{r.declareNo}</td>
                  <td>{fmtDate(r.declareDate)}</td>
                  <td>{r.clientCode}</td>
                  <td>
                    {r.invNo ? docNo(r, 'tax-invoices', r.invNo) : <Pill tone="pending">Non</Pill>}
                  </td>
                  <td>{docNo(r, 'disbursements', r.disNo)}</td>
                  <td>{docNo(r, 'debit-notes', r.dnNo)}</td>
                  <td>{fmtDate(r.invDate)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{khr(r.exchangeRate)}</td>
                  <td>{weekday(r.invDate)}</td>
                  {[
                    r.clearFee,
                    r.thc,
                    r.otherPay,
                    r.commission,
                    r.invRevenue,
                    r.disTotal,
                    r.vat,
                    r.dnTotal,
                  ].map((v, i) => (
                    // Clear Fee is blank, not 0.00, when there is no broker credit note.
                    <td key={i}>{i === 0 && r.cheaStatus === 'NA' ? '' : m(v)}</td>
                  ))}
                  <td
                    style={{
                      fontWeight: 600,
                      color:
                        Number(r.netProfit) < 0
                          ? 'var(--status-exception-fg)'
                          : 'var(--text-primary)',
                    }}
                  >
                    {m(r.netProfit)}
                  </td>
                  <td className={l.mark} title={r.mark ?? undefined}>
                    {r.mark || '-'}
                  </td>
                </tr>
              ))}
              {t && t.rows > 0 && (
                <tr style={{ fontWeight: 600 }}>
                  <td colSpan={13}>Total</td>
                  {[
                    t.clearFee,
                    t.thc,
                    t.otherPay,
                    t.commission,
                    t.invRevenue,
                    t.disTotal,
                    t.vat,
                    t.dnTotal,
                    t.netProfit,
                  ].map((v, i) => (
                    <td key={i}>{m(v)}</td>
                  ))}
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {list.data && (
          <Pager
            {...list.data.meta}
            onPage={(p) => set('page', String(p))}
            onPageSize={(n) => set('pageSize', String(n))}
          >
            {month && <ClearFeePayments month={month} />}
          </Pager>
        )}
      </div>
      {open && <LedgerModal row={open} onClose={() => setOpen(null)} />}
    </section>
  );
}
