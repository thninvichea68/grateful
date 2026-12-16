import { useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CLEARANCE_STATUS_LABEL, type ShipmentListItem } from '@gs/shared';
import { useShipments } from '../../features/hooks';
import { Pager, TableState, ui } from '../../components/ui';
import { Pill } from '../../components/StatusPill';
import { fmtDate, fmtNum } from '../../lib/format';

/** The URL params this card owns on the Follow Up page. */
export const CLEARANCE_MONTH_PARAM = 'clearance';
const PAGE_PARAM = 'cpage';
const SIZE_PARAM = 'csize';

/** Pending Review / In Progress: what the dashboard's "pending" badge counts. */
const WAITING = JSON.stringify({ clearanceStatus: ['PENDING', 'IN_PROGRESS'] });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/** An import goes by its ETA, an export by its ETD (each falls back to the other). */
const planDate = (r: ShipmentListItem) =>
  r.direction === 'EXPORT' ? (r.etd ?? r.eta) : (r.eta ?? r.etd);

/**
 * Shipments still waiting for customs clearance, imports and exports together, as the
 * dashboard's Customs Cleared "pending" badge counts them. `?clearance=YYYY-MM` keeps one
 * declaration month (as the badge sends); without it every month shows.
 */
export function ClearanceWaitingCard() {
  const [params, setParams] = useSearchParams();
  const raw = params.get(CLEARANCE_MONTH_PARAM);
  const month = raw && /^\d{4}-\d{2}$/.test(raw) ? raw : undefined;
  const list = useShipments({
    page: Number(params.get(PAGE_PARAM) ?? 1),
    pageSize: Number(params.get(SIZE_PARAM) ?? 20),
    sort: '-clearanceDate',
    month,
    filters: WAITING,
  });

  // Arriving from the dashboard badge: bring this card into view.
  const ref = useRef<HTMLDivElement>(null);
  const cameFromBadge = raw !== null;
  useEffect(() => {
    if (cameFromBadge) ref.current?.scrollIntoView({ block: 'start' });
  }, [cameFromBadge]);

  const set = (k: string, v: string | null) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v === null) n.delete(k);
        else n.set(k, v);
        if (k !== PAGE_PARAM) n.delete(PAGE_PARAM);
        return n;
      },
      { replace: true },
    );

  const total = list.data?.meta.total;
  return (
    <div className="card" ref={ref} id="clearance-waiting" style={{ marginTop: 16 }}>
      <div className="card-header-row">
        <h3>Waiting for Customs Clearance</h3>
        <div className={ui.toolbar}>
          {total !== undefined && total > 0 && <Pill tone="pending">{total} pending</Pill>}
          {month ? (
            <>
              <Pill tone="neutral">{monthLabel(month)}</Pill>
              <button
                type="button"
                className="filter-btn"
                onClick={() => set(CLEARANCE_MONTH_PARAM, 'all')}
              >
                All months
              </button>
            </>
          ) : (
            <Pill tone="neutral">All months</Pill>
          )}
        </div>
      </div>
      <table className="data-table-clean">
        <thead>
          <tr>
            <th>Reference</th>
            <th>Type</th>
            <th>Client</th>
            <th>ETA / ETD</th>
            <th>Port</th>
            <th>Quantity</th>
            <th>HBL No</th>
            <th>Clearance</th>
          </tr>
        </thead>
        <tbody>
          <TableState
            cols={8}
            loading={list.isLoading}
            error={list.error}
            empty={list.data?.data.length === 0}
            emptyText={
              month
                ? `Every shipment in ${monthLabel(month)} is cleared.`
                : 'Every shipment is cleared.'
            }
          />
          {list.data?.data.map((r) => (
            <tr key={r.id}>
              <td className="val-bold">
                <Link to={`/plans/${r.id}`} style={{ color: 'var(--accent-primary)' }}>
                  {r.reference}
                </Link>
              </td>
              <td>{r.direction === 'EXPORT' ? 'Export' : 'Import'}</td>
              <td>{r.clientName}</td>
              <td>{fmtDate(planDate(r))}</td>
              <td>{r.clearancePortShortName ?? r.clearancePortName ?? '-'}</td>
              <td>{r.quantity ? `${fmtNum(r.quantity)} ${r.quantityUnit ?? ''}`.trim() : '-'}</td>
              <td>{r.hblNo?.trim() || '-'}</td>
              <td>
                <Pill tone={r.clearanceStatus === 'IN_PROGRESS' ? 'progress' : 'pending'}>
                  {CLEARANCE_STATUS_LABEL[r.clearanceStatus]}
                </Pill>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.data && (
        <Pager
          {...list.data.meta}
          onPage={(p) => set(PAGE_PARAM, String(p))}
          onPageSize={(n) => set(SIZE_PARAM, String(n))}
        />
      )}
    </div>
  );
}
