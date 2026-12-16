import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DELIVERY_STATUS_LABEL, type DeliveryBoardRow, type DeliveryStatus } from '@gs/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useDeliveryBoard } from '../../features/drivers';
import { Pager, TableState, ui } from '../../components/ui';
import { SearchBox } from '../../components/SearchBox';
import { Pill } from '../../components/StatusPill';
import { TripDialog } from './TripDialog';
import s from './DeliveriesBoard.module.css';

const TONE: Record<DeliveryStatus, 'pending' | 'progress' | 'completed' | 'neutral'> = {
  ASSIGNED: 'pending',
  PICKED_UP: 'progress',
  DELIVERED: 'completed',
  CANCELLED: 'neutral',
};
const VIEWS = [
  { key: 'open', label: 'Open' },
  { key: 'today', label: 'Today' },
  { key: 'all', label: 'All' },
] as const;

/**
 * The broker's delivery board: every trip across shipments. Open (assigned or picked up, the
 * day's work), Today (picked up or delivered today) or All. Change driver opens the trip
 * (driver, status, times…); drivers are first assigned on the Assign tab.
 */
export function DeliveriesBoard() {
  const { can } = useAuth();
  const editable = can('drivers:write');
  const [params, setParams] = useSearchParams();
  const view = (params.get('view') ?? 'open') as (typeof VIEWS)[number]['key'];
  const q = {
    view,
    q: params.get('q') || undefined,
    page: Number(params.get('page') ?? 1),
    pageSize: Number(params.get('pageSize') ?? 50),
  };
  const list = useDeliveryBoard(q);
  const [open, setOpen] = useState<DeliveryBoardRow | null>(null);
  const set = (k: string, v: string | null) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        if (k !== 'page') n.delete('page');
        return n;
      },
      { replace: true },
    );
  return (
    <div className="card">
      <div className="card-header-row">
        <div>
          <h3>Deliveries</h3>
          <div className="create-header-desc" style={{ marginTop: 4 }}>
            Every trip across shipments. Assign drivers on the Assign tab.
          </div>
        </div>
        <div className={ui.toolbar}>
          <SearchBox
            grow
            placeholder="Shipment, invoice, container, driver or plate…"
            defaultValue={q.q}
            aria-label="Search deliveries"
            onChange={(e) => set('q', e.target.value.trim() || null)}
          />
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              className={`filter-btn${view === v.key ? ' active' : ''}`}
              aria-pressed={view === v.key}
              onClick={() => set('view', v.key === 'open' ? null : v.key)}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>
      <div className="plans-table-scroll">
        <table className="data-table-clean">
          <thead>
            <tr>
              <th>Reference</th>
              <th>Client</th>
              <th>Type</th>
              <th>Container</th>
              <th>Status</th>
              <th>Driver</th>
              <th>Phone</th>
              <th>Plate No.</th>
              <th>From → To</th>
              {editable && <th />}
            </tr>
          </thead>
          <tbody>
            <TableState
              cols={editable ? 10 : 9}
              loading={list.isLoading}
              error={list.error}
              empty={list.data?.data.length === 0}
              emptyText={
                view === 'open'
                  ? 'No trips waiting. Assign drivers on the Assign tab.'
                  : view === 'today'
                    ? 'No trip picked up or delivered today.'
                    : 'No trips yet.'
              }
            />
            {list.data?.data.map((r) => (
              <tr key={r.id} style={r.status === 'CANCELLED' ? { opacity: 0.55 } : undefined}>
                <td className="val-bold">
                  <Link
                    to={`/plans/${r.shipmentId}?tab=delivery`}
                    style={{ color: 'var(--accent-primary)' }}
                    title={`Open ${r.shipmentReference}`}
                  >
                    {r.shipmentReference}
                  </Link>
                </td>
                <td>{r.clientCode}</td>
                <td>
                  <span className={`${s.type} ${r.direction === 'IMPORT' ? s.imp : s.exp}`}>
                    {r.direction === 'IMPORT' ? 'IMPORT' : 'EXPORT'}
                  </span>
                </td>
                <td>{r.containerNo ?? 'Whole shipment'}</td>
                <td>
                  <Pill tone={TONE[r.status]}>{DELIVERY_STATUS_LABEL[r.status]}</Pill>
                </td>
                <td>
                  {r.factoryTruck ? 'Factory’s own truck' : (r.driverName ?? '-')}
                  {r.factoryTruck && r.driverName && <div>{r.driverName}</div>}
                </td>
                <td>
                  {r.driverPhone ? (
                    <a href={`tel:${r.driverPhone.replace(/[^0-9+]/g, '')}`}>{r.driverPhone}</a>
                  ) : (
                    '-'
                  )}
                </td>
                <td>{r.plateNo ?? '-'}</td>
                <td>
                  {r.fromPlace || r.toPlace ? `${r.fromPlace ?? '?'} → ${r.toPlace ?? '?'}` : '-'}
                </td>
                {editable && (
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {r.status !== 'CANCELLED' && (
                      <button type="button" className="filter-btn" onClick={() => setOpen(r)}>
                        Change driver
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.data && (
        <Pager
          {...list.data.meta}
          onPage={(p) => set('page', String(p))}
          onPageSize={(n) => set('pageSize', String(n))}
        />
      )}
      {open && (
        <TripDialog
          shipmentId={open.shipmentId}
          reference={[open.shipmentReference, open.clientCode, ...open.invoiceNos].join(' · ')}
          route={{ from: open.fromPlace ?? '', to: open.toPlace ?? '' }}
          trip={open}
          containerNo={open.containerNo}
          editable={editable}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
