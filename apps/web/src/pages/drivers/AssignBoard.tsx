import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DELIVERY_STATUS_LABEL, type DeliveryAssignRow, type DeliveryRow } from '@gs/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useAssignList } from '../../features/drivers';
import { Pager, TableState, ui } from '../../components/ui';
import { SearchBox } from '../../components/SearchBox';
import { fmtDate } from '../../lib/format';
import { TONE, TripDialog } from './TripDialog';
import s from './AssignBoard.module.css';

const VIEWS = [
  { key: 'waiting', label: 'Needs driver' },
  { key: 'all', label: 'Show All' },
] as const;
const DIRECTIONS = [
  { key: 'IMPORT', label: 'Import' },
  { key: 'EXPORT', label: 'Export' },
] as const;

/** One chip: a container (or the whole shipment) and its live trip, if any. */
type Slot = { containerNo: string | null; size?: string | null; trip: DeliveryRow | null };

/** CY (full container), LCL, AIR or TRUCK: how the cargo moves. */
function shipType(r: DeliveryAssignRow): string {
  if (r.transportMode === 'AIR') return 'AIR';
  if (r.loadType === 'FCL') return 'CY';
  if (r.loadType === 'LCL') return 'LCL';
  return r.transportMode === 'ROAD' ? 'TRUCK' : r.transportMode;
}

/** A CY shipment's containers by size, e.g. "2 × 40HQ, 1 × 20GP". */
function sizeSummary(r: DeliveryAssignRow): string | null {
  const count = new Map<string, number>();
  for (const c of r.containers) {
    const k = c.size ?? 'No size';
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  return count.size ? [...count].map(([k, n]) => `${n} × ${k}`).join(', ') : null;
}

/** Each container with its trip; trips without a container; an Assign slot when nothing at all. */
function slotsOf(r: DeliveryAssignRow): Slot[] {
  const slots: Slot[] = r.containers.map((c) => ({
    containerNo: c.containerNo,
    size: c.size,
    trip: r.trips.find((t) => t.containerNo === c.containerNo) ?? null,
  }));
  for (const t of r.trips.filter((t) => !t.containerNo)) slots.push({ containerNo: null, trip: t });
  if (slots.length === 0) slots.push({ containerNo: null, trip: null });
  return slots;
}

/**
 * Drivers → Assign: shipments (imports or exports) with containers still waiting for a driver, so the broker assigns from one place instead of opening each shipment. Click a
 * container to assign its driver, or an assigned one to change the trip.
 */
export function AssignBoard() {
  const { can } = useAuth();
  const editable = can('drivers:write');
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'all' ? 'all' : 'waiting';
  // Imports or exports, one at a time (imports first), so the date column is ETA or ETD.
  const direction = params.get('dir') === 'EXPORT' ? 'EXPORT' : 'IMPORT';
  const q = {
    view,
    direction,
    q: params.get('q') || undefined,
    page: Number(params.get('page') ?? 1),
    pageSize: Number(params.get('pageSize') ?? 50),
  };
  const list = useAssignList(q);
  const [open, setOpen] = useState<{ row: DeliveryAssignRow; slot: Slot } | null>(null);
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
          <h3>Assign drivers</h3>
          <div className="create-header-desc" style={{ marginTop: 4 }}>
            Click a container to assign its driver. LCL shows under Show All.
          </div>
        </div>
        <div className={ui.toolbar}>
          <SearchBox
            grow
            placeholder="Shipment, invoice, client, container, HBL or S/O…"
            defaultValue={q.q}
            aria-label="Search shipments"
            onChange={(e) => set('q', e.target.value.trim() || null)}
          />
          <div className={s.segment} role="group" aria-label="Import or export">
            {DIRECTIONS.map((d) => (
              <button
                key={d.key}
                type="button"
                className={direction === d.key ? s.segOn : undefined}
                aria-pressed={direction === d.key}
                onClick={() => set('dir', d.key === 'IMPORT' ? null : d.key)}
              >
                {d.label}
              </button>
            ))}
          </div>
          <div className={s.segment} role="group" aria-label="Show">
            {VIEWS.map((v) => (
              <button
                key={v.key}
                type="button"
                className={view === v.key ? s.segOn : undefined}
                aria-pressed={view === v.key}
                onClick={() => set('view', v.key === 'waiting' ? null : v.key)}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="plans-table-scroll">
        <table className={`data-table-clean ${s.table}`}>
          <thead>
            <tr>
              <th>Reference</th>
              <th>Client</th>
              <th>Type</th>
              <th>Shipment</th>
              <th>{direction === 'EXPORT' ? 'S/O No.' : 'HBL No.'}</th>
              <th>{direction === 'EXPORT' ? 'ETD' : 'ETA'}</th>
              <th>Port</th>
              <th>Containers</th>
              <th>Assigned</th>
            </tr>
          </thead>
          <tbody>
            <TableState
              cols={9}
              loading={list.isLoading}
              error={list.error}
              empty={list.data?.data.length === 0}
              emptyText={
                view === 'waiting' ? 'Every container has a driver.' : 'No open shipments.'
              }
            />
            {list.data?.data.map((r) => {
              const slots = slotsOf(r);
              const assigned = slots.filter((x) => x.trip).length;
              const type = shipType(r);
              const sizes = type === 'CY' ? sizeSummary(r) : null;
              const tone = assigned === slots.length ? s.full : assigned ? s.part : s.none;
              return (
                <tr key={r.shipmentId}>
                  <td>
                    <Link
                      to={`/plans/${r.shipmentId}?tab=delivery`}
                      className={s.ref}
                      title={`Open ${r.reference}`}
                    >
                      {r.reference}
                    </Link>
                  </td>
                  <td>{r.clientCode}</td>
                  <td>
                    <span className={`${s.type} ${r.direction === 'IMPORT' ? s.imp : s.exp}`}>
                      {r.direction === 'IMPORT' ? 'IMPORT' : 'EXPORT'}
                    </span>
                  </td>
                  <td>
                    <span className={s.mode}>{type}</span>
                    {sizes && <span className={s.sizes}>{sizes}</span>}
                  </td>
                  <td>{(direction === 'EXPORT' ? r.soNo : r.hblNo)?.trim() || '-'}</td>
                  <td>{fmtDate(r.planDate)}</td>
                  <td>{r.portName ?? '-'}</td>
                  <td>
                    <div className={s.chips}>
                      {slots.map((slot, i) => {
                        const t = slot.trip;
                        const key = t?.id ?? slot.containerNo ?? `s-${i}`;
                        const label = (
                          <span className={s.no}>
                            {slot.containerNo ?? 'Whole shipment'}
                            {slot.size && <span className={s.size}>{slot.size}</span>}
                          </span>
                        );
                        if (t)
                          return (
                            <button
                              key={key}
                              type="button"
                              className={`${s.chip} ${s.done}`}
                              onClick={() => setOpen({ row: r, slot })}
                              title={`${DELIVERY_STATUS_LABEL[t.status]}: click to change the trip`}
                            >
                              <span className={`${s.dot} ${s[TONE[t.status]]}`} />
                              {label}
                              <span className={s.who}>
                                {t.factoryTruck ? 'Factory truck' : (t.driverName ?? '-')}
                                {t.plateNo && <span className={s.plate}>{t.plateNo}</span>}
                              </span>
                            </button>
                          );
                        return editable ? (
                          <button
                            key={key}
                            type="button"
                            className={`${s.chip} ${s.open}`}
                            onClick={() => setOpen({ row: r, slot })}
                            title="Assign a driver"
                          >
                            <span className={s.plus}>+</span>
                            {label}
                            <span className={s.cta}>Assign</span>
                          </button>
                        ) : (
                          <span key={key} className={`${s.chip} ${s.idle}`}>
                            {label}
                            <span className={s.who}>Not assigned</span>
                          </span>
                        );
                      })}
                    </div>
                  </td>
                  <td>
                    <div className={`${s.meter} ${tone}`}>
                      <span className={s.bar}>
                        <span style={{ width: `${(assigned / slots.length) * 100}%` }} />
                      </span>
                      {assigned}/{slots.length}
                    </div>
                  </td>
                </tr>
              );
            })}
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
          shipmentId={open.row.shipmentId}
          reference={[open.row.reference, open.row.clientCode, ...open.row.invoiceNos].join(' · ')}
          route={{ from: open.row.routeFrom, to: open.row.routeTo }}
          trip={open.slot.trip}
          containerNo={open.slot.containerNo}
          editable={editable}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}
