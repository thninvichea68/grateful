import { useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { Link } from 'react-router-dom';
import {
  DELIVERY_STATUS_LABEL,
  type DeliveryRow,
  type LookupsResponse,
  type ShipmentDetail,
} from '@gs/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useDeliveries } from '../../features/drivers';
import { ErrorBanner } from '../../components/ui';
import { Pill } from '../../components/StatusPill';
import { useToast } from '../../components/Toast';
import { fmtDate, fmtMoney } from '../../lib/format';
import type { FormValues } from './formModel';
import { fi } from './formIcons';
import { TONE, TripDialog, fmtWhen } from '../drivers/TripDialog';

/** Where a trip usually starts and ends: an import port → factory, an export factory → port. */
function defaultRoute(detail: ShipmentDetail, lookups: LookupsResponse) {
  const port = lookups.ports.find((p) => p.id === detail.clearancePortId)?.name ?? '';
  const client = lookups.clients.find((c) => c.id === detail.clientId)?.name ?? '';
  const consignee = lookups.consignees.find((c) => c.id === detail.consigneeId)?.name;
  return detail.direction === 'IMPORT'
    ? { from: port, to: consignee ?? client }
    : { from: client, to: detail.etdPort ?? port };
}

/** One table line: a trip, or a container still waiting for one. */
type Line = { containerNo: string | null; trip: DeliveryRow | null; gone?: boolean };

/**
 * The shipment's Delivery tab: which driver takes each container (or the whole shipment when
 * it has none), from where to where, and how far it got. Kept apart from the shipment's Save:
 * each trip saves on its own, so the broker assigns drivers without editing the shipment.
 */
export function DeliverySection({
  detail,
  lookups,
}: {
  detail: ShipmentDetail;
  lookups: LookupsResponse;
}) {
  const { can } = useAuth();
  const editable = can('drivers:write');
  const toast = useToast();
  const form = useFormContext<FormValues>();
  const q = useDeliveries(detail.id);
  const [open, setOpen] = useState<{ trip: DeliveryRow | null; containerNo: string | null } | null>(
    null,
  );
  const trips = q.data?.deliveries ?? [];
  const containerNos = detail.containers.map((c) => c.containerNo);

  // Each container with its trips (an unassigned one gets an Assign line), then trips without
  // a container, then trips on a container no longer on the shipment.
  const lines: Line[] = [];
  for (const no of containerNos) {
    const own = trips.filter((t) => t.containerNo === no);
    if (!own.some((t) => t.status !== 'CANCELLED')) lines.push({ containerNo: no, trip: null });
    for (const t of own) lines.push({ containerNo: no, trip: t });
  }
  for (const t of trips.filter((t) => !t.containerNo)) lines.push({ containerNo: null, trip: t });
  for (const t of trips.filter((t) => t.containerNo && !containerNos.includes(t.containerNo)))
    lines.push({ containerNo: t.containerNo, trip: t, gone: true });

  const noContainers = containerNos.length === 0;
  const live = trips.filter((t) => t.status !== 'CANCELLED');
  const delivered = live.filter((t) => t.status === 'DELIVERED').length;

  return (
    <div className="cx-card">
      <div className="cx-card-head">
        <div className="cx-title">
          <span className="cx-title-icon">{fi.truck({ width: 18, height: 18 })}</span>
          <h3>Delivery</h3>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {live.length > 0 && (
            <Pill tone={delivered === live.length ? 'completed' : 'progress'}>
              {delivered} of {live.length} delivered
            </Pill>
          )}
          {editable && (noContainers || trips.some((t) => !t.containerNo)) && (
            <button
              type="button"
              className="cargo-btn cargo-btn-primary"
              onClick={() => setOpen({ trip: null, containerNo: null })}
            >
              + Add Trip
            </button>
          )}
        </div>
      </div>
      <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-secondary)' }}>
        {noContainers
          ? 'No containers on this shipment: add a trip for the whole cargo (air or loose cargo).'
          : 'One driver per container. '}
        {detail.direction === 'IMPORT' &&
          'Once every container is delivered, an empty ETA Factory date is filled with the delivered date. '}
        Drivers are kept on{' '}
        <Link to="/drivers" style={{ color: 'var(--accent-primary)' }}>
          Drivers
        </Link>
        .
      </p>
      <ErrorBanner error={q.error} />
      <div className="plans-table-scroll">
        <table className="data-table-clean">
          <thead>
            <tr>
              <th>Container</th>
              <th>Driver</th>
              <th>Phone</th>
              <th>Plate No.</th>
              <th>From → To</th>
              <th>Pickup</th>
              <th>Delivered</th>
              <th>Status</th>
              <th>Charge</th>
            </tr>
          </thead>
          <tbody>
            {q.isLoading && (
              <tr>
                <td colSpan={9}>Loading…</td>
              </tr>
            )}
            {!q.isLoading && lines.length === 0 && (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', color: 'var(--text-tertiary)' }}>
                  No trips yet.
                </td>
              </tr>
            )}
            {lines.map((l, i) => {
              const t = l.trip;
              const openIt = () => setOpen({ trip: t, containerNo: l.containerNo });
              const clickable = !!t || editable;
              return (
                <tr
                  key={t?.id ?? `c-${l.containerNo ?? i}`}
                  className={clickable ? 'plans-row-clickable' : undefined}
                  tabIndex={clickable ? 0 : undefined}
                  onClick={clickable ? openIt : undefined}
                  onKeyDown={(e) => clickable && e.key === 'Enter' && openIt()}
                  style={t?.status === 'CANCELLED' ? { opacity: 0.55 } : undefined}
                >
                  <td className="val-bold">
                    {l.containerNo ?? 'Whole shipment'}
                    {l.gone && (
                      <div style={{ fontSize: 11, color: 'var(--status-exception-fg)' }}>
                        No longer on this shipment
                      </div>
                    )}
                  </td>
                  {t ? (
                    <>
                      <td>
                        {t.factoryTruck ? (
                          <>
                            Factory&rsquo;s own truck
                            {t.driverName && <div>{t.driverName}</div>}
                          </>
                        ) : (
                          (t.driverName ?? '-')
                        )}
                      </td>
                      <td>{t.driverPhone ?? '-'}</td>
                      <td>{t.plateNo ?? '-'}</td>
                      <td>
                        {t.fromPlace || t.toPlace
                          ? `${t.fromPlace ?? '?'} → ${t.toPlace ?? '?'}`
                          : '-'}
                      </td>
                      <td>{fmtWhen(t.pickupAt)}</td>
                      <td>{fmtWhen(t.deliveredAt)}</td>
                      <td>
                        <Pill tone={TONE[t.status]}>{DELIVERY_STATUS_LABEL[t.status]}</Pill>
                      </td>
                      <td>{t.charge ? fmtMoney(t.charge) : '-'}</td>
                    </>
                  ) : (
                    <td colSpan={8} style={{ color: 'var(--text-tertiary)' }}>
                      {editable ? (
                        <span className="filter-btn" style={{ display: 'inline-block' }}>
                          Assign driver
                        </span>
                      ) : (
                        'Not assigned'
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {open && (
        <TripDialog
          shipmentId={detail.id}
          reference={detail.reference}
          route={defaultRoute(detail, lookups)}
          trip={open.trip}
          containerNo={open.containerNo}
          editable={editable}
          onClose={() => setOpen(null)}
          onSaved={(res, isNew) => {
            // Arrive FTY filled by the last delivery: show it on the open form too, so a later
            // Save of the shipment keeps it.
            if (res.arriveFty && !form.getValues('arriveFty')) {
              form.setValue('arriveFty', res.arriveFty);
              toast(`Delivered. ETA Factory set to ${fmtDate(res.arriveFty)}.`);
            } else toast(isNew ? 'Driver assigned.' : 'Trip saved.');
          }}
        />
      )}
    </div>
  );
}
