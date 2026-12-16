import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  DELIVERY_STATUSES,
  DELIVERY_STATUS_LABEL,
  type DeliveriesResponse,
  type DeliveryRow,
  type DeliveryStatus,
} from '@gs/shared';
import { useActiveDrivers, useDeleteDelivery, useSaveDelivery } from '../../features/drivers';
import { ErrorBanner, Modal, ui } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { fmtDate } from '../../lib/format';

const PP = 'Asia/Phnom_Penh';
export const TONE: Record<DeliveryStatus, 'pending' | 'progress' | 'completed' | 'neutral'> = {
  ASSIGNED: 'pending',
  PICKED_UP: 'progress',
  DELIVERED: 'completed',
  CANCELLED: 'neutral',
};

/** ISO → "10-DEC-26 14:30" in Phnom Penh time. */
export function fmtWhen(iso: string | null): string {
  if (!iso) return '-';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PP,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${fmtDate(`${get('year')}-${get('month')}-${get('day')}`)} ${get('hour')}:${get('minute')}`;
}
/** ISO → value for <input type="datetime-local"> in Phnom Penh time. */
const toLocalInput = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat('sv-SE', {
        timeZone: PP,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
        .format(new Date(iso))
        .replace(' ', 'T')
    : '';

/**
 * Assign a driver to a container (or the whole shipment), or edit that trip. Used on the
 * shipment's Delivery tab and on Drivers → Assign; each trip saves on its own.
 */
export function TripDialog({
  shipmentId,
  reference,
  route,
  trip,
  containerNo,
  editable,
  onClose,
  onSaved,
}: {
  shipmentId: string;
  reference: string;
  /** Where a new trip starts and ends. */
  route: { from: string; to: string };
  trip: DeliveryRow | null;
  containerNo: string | null;
  editable: boolean;
  onClose: () => void;
  /** After a save; without it, a plain "Driver assigned" / "Trip saved" toast. */
  onSaved?: (res: DeliveriesResponse, isNew: boolean) => void;
}) {
  const toast = useToast();
  const drivers = useActiveDrivers();
  const save = useSaveDelivery(shipmentId);
  const del = useDeleteDelivery(shipmentId);
  const [v, setV] = useState({
    factoryTruck: trip?.factoryTruck ?? false,
    driverId: trip?.driverId ?? '',
    driverName: trip?.driverName ?? '',
    driverPhone: trip?.driverPhone ?? '',
    plateNo: trip?.plateNo ?? '',
    fromPlace: trip ? (trip.fromPlace ?? '') : route.from,
    toPlace: trip ? (trip.toPlace ?? '') : route.to,
    pickupAt: toLocalInput(trip?.pickupAt ?? null),
    deliveredAt: toLocalInput(trip?.deliveredAt ?? null),
    status: (trip?.status ?? 'ASSIGNED') as DeliveryStatus,
    charge: trip?.charge ?? '',
    note: trip?.note ?? '',
  });
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((p) => ({ ...p, [k]: x }));
  // A trip's driver may since have been made inactive: keep them in the list for this trip.
  const options = [...(drivers.data ?? [])];
  if (trip?.driverId && !options.some((d) => d.id === trip.driverId))
    options.unshift({
      id: trip.driverId,
      name: `${trip.driverName ?? 'Driver'} (inactive)`,
      plateNo: trip.plateNo ?? '',
    } as (typeof options)[number]);

  const pickDriver = (id: string) => {
    const d = options.find((x) => x.id === id);
    setV((p) => ({
      ...p,
      driverId: id,
      driverName: d?.name.replace(/ \(inactive\)$/, '') ?? '',
      driverPhone: d?.phone ?? p.driverPhone,
      plateNo: d?.plateNo ?? '',
    }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // The dialog sits in a portal but React still bubbles its submit to the shipment form.
    e.stopPropagation();
    const res = await save.mutateAsync({
      id: trip?.id ?? null,
      body: {
        shipmentId,
        containerNo: trip ? trip.containerNo : containerNo,
        ...v,
        driverId: v.factoryTruck ? null : v.driverId,
      },
    });
    if (onSaved) onSaved(res, !trip);
    else toast(trip ? 'Trip saved.' : 'Driver assigned.');
    onClose();
  };

  const label = trip?.containerNo ?? containerNo;
  return (
    <Modal
      title={`${trip ? 'Delivery' : 'Assign driver'} · ${label ?? 'Whole shipment'}`}
      sub={reference}
      onClose={onClose}
      width={720}
    >
      <ErrorBanner error={save.error ?? del.error ?? drivers.error} />
      <form onSubmit={(e) => void submit(e)} noValidate>
        <fieldset disabled={!editable} style={{ border: 'none' }}>
          <div className="form-fields-grid">
            <div className="form-field-group" style={{ gridColumn: 'span 4' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  checked={v.factoryTruck}
                  onChange={(e) => set('factoryTruck', e.target.checked)}
                />
                Factory&rsquo;s own truck (no driver of ours)
              </label>
            </div>
            {!v.factoryTruck && (
              <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
                <label htmlFor="dl-driver">Driver</label>
                <select
                  id="dl-driver"
                  className="form-select-box"
                  value={v.driverId}
                  onChange={(e) => pickDriver(e.target.value)}
                >
                  <option value="">Select driver</option>
                  {options.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} · {d.plateNo}
                    </option>
                  ))}
                </select>
                {drivers.data?.length === 0 && (
                  <div style={{ fontSize: 12, marginTop: 4 }}>
                    No drivers yet. Add them on{' '}
                    <Link to="/drivers" style={{ color: 'var(--accent-primary)' }}>
                      Drivers
                    </Link>
                    .
                  </div>
                )}
              </div>
            )}
            {v.factoryTruck && (
              <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
                <label htmlFor="dl-name">Driver name (optional)</label>
                <input
                  id="dl-name"
                  className="form-field-box"
                  value={v.driverName}
                  onChange={(e) => set('driverName', e.target.value)}
                />
              </div>
            )}
            <div className="form-field-group">
              <label htmlFor="dl-phone">Phone</label>
              <input
                id="dl-phone"
                type="tel"
                className="form-field-box"
                value={v.driverPhone}
                onChange={(e) => set('driverPhone', e.target.value)}
              />
            </div>
            <div className="form-field-group">
              <label htmlFor="dl-plate">Plate No.</label>
              <input
                id="dl-plate"
                className="form-field-box"
                style={{ textTransform: 'uppercase' }}
                value={v.plateNo}
                onChange={(e) => set('plateNo', e.target.value)}
              />
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <label htmlFor="dl-from">From</label>
              <input
                id="dl-from"
                className="form-field-box"
                value={v.fromPlace}
                onChange={(e) => set('fromPlace', e.target.value)}
              />
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <label htmlFor="dl-to">To</label>
              <input
                id="dl-to"
                className="form-field-box"
                value={v.toPlace}
                onChange={(e) => set('toPlace', e.target.value)}
              />
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <label htmlFor="dl-status">Status</label>
              <select
                id="dl-status"
                className="form-select-box"
                value={v.status}
                onChange={(e) => set('status', e.target.value as DeliveryStatus)}
              >
                {DELIVERY_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {DELIVERY_STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <label htmlFor="dl-charge">Charge (USD)</label>
              <input
                id="dl-charge"
                inputMode="decimal"
                className="form-field-box"
                placeholder="Information only"
                value={v.charge}
                onChange={(e) => set('charge', e.target.value)}
              />
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <label htmlFor="dl-pickup">Pickup</label>
              <input
                id="dl-pickup"
                type="datetime-local"
                className="form-field-box"
                value={v.pickupAt}
                onChange={(e) => set('pickupAt', e.target.value)}
              />
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <label htmlFor="dl-delivered">Delivered</label>
              <input
                id="dl-delivered"
                type="datetime-local"
                className="form-field-box"
                value={v.deliveredAt}
                onChange={(e) => set('deliveredAt', e.target.value)}
              />
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 4' }}>
              <label htmlFor="dl-note">Note</label>
              <textarea
                id="dl-note"
                className="form-field-box"
                rows={2}
                value={v.note}
                onChange={(e) => set('note', e.target.value)}
              />
            </div>
          </div>
          <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '4px 0 0' }}>
            Times are Phnom Penh time. Picked up and Delivered fill in the time now when left empty;
            a delivered time marks the trip Delivered.
          </p>
        </fieldset>
        {editable && (
          <div className={ui.actions}>
            {trip && (
              <button
                type="button"
                className="btn-delete-shipment"
                onClick={() =>
                  window.confirm('Remove this trip? (Cancelled keeps it on record.)') &&
                  void del.mutateAsync(trip.id).then(() => {
                    toast('Trip removed.');
                    onClose();
                  })
                }
              >
                Remove
              </button>
            )}
            <button type="button" className="btn-cancel-shipment" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-create-submit" disabled={save.isPending}>
              {trip ? 'Save' : 'Assign'}
            </button>
          </div>
        )}
      </form>
    </Modal>
  );
}
