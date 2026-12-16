import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useSearchParams } from 'react-router-dom';
import {
  DRIVER_TRUCK_TYPES,
  DRIVER_TRUCK_TYPE_LABEL,
  driverInputSchema,
  type DriverRow,
} from '@gs/shared';
import { useAuth } from '../auth/AuthProvider';
import { useDeleteDriver, useDrivers, useSaveDriver } from '../features/drivers';
import { ErrorBanner, FieldError, Modal, Pager, TableState, ui } from '../components/ui';
import { SearchBox } from '../components/SearchBox';
import { Pill } from '../components/StatusPill';
import { useToast } from '../components/Toast';
import { formResolver } from '../lib/zodForm';
import { fmtDate } from '../lib/format';
import { AssignBoard } from './drivers/AssignBoard';
import { DeliveriesBoard } from './drivers/DeliveriesBoard';
import { DriverFiles } from './drivers/DriverFiles';
import m from './drivers/DriverModal.module.css';
import { icons } from '../layout/icons';

/** Today in Phnom Penh, YYYY-MM-DD. */
const todayPP = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format();

/** "012345678" → a tel: link that phones can call straight from the list. */
const telHref = (phone: string) => `tel:${phone.replace(/[^0-9+]/g, '')}`;

const TABS = [
  { key: 'deliveries', label: 'Deliveries' },
  { key: 'drivers', label: 'Drivers' },
  { key: 'assign', label: 'Assign' },
] as const;

/**
 * Driver Management: the delivery board (the broker's day: which trips are still open), and
 * the broker's own drivers with their trucks and files, and Assign: shipments whose containers
 * still need a driver (also possible on each shipment's Delivery tab).
 */
export function DriversPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.key === params.get('tab'))?.key ?? 'deliveries';
  return (
    <section className="view active">
      <div className={ui.toolbar} style={{ marginBottom: 12 }} role="tablist">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`filter-btn${tab === t.key ? ' active' : ''}`}
            // Each tab keeps its own search, paging and filters.
            onClick={() => setParams(t.key === 'deliveries' ? {} : { tab: t.key })}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'deliveries' ? (
        <DeliveriesBoard />
      ) : tab === 'assign' ? (
        <AssignBoard />
      ) : (
        <DriversList />
      )}
    </section>
  );
}

/** The broker's own drivers, with the truck each usually drives. */
function DriversList() {
  const { can } = useAuth();
  const editable = can('drivers:write');
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<DriverRow | 'new' | null>(null);
  const show = params.get('show') ?? 'active';
  const q = {
    page: Number(params.get('page') ?? 1),
    pageSize: Number(params.get('pageSize') ?? 50),
    q: params.get('q') || undefined,
    active: show === 'active' ? true : show === 'inactive' ? false : undefined,
  };
  const list = useDrivers(q);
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
    <>
      <div className="card">
        <div className="card-header-row">
          <div>
            <h3>Drivers</h3>
            <div className="create-header-desc" style={{ marginTop: 4 }}>
              The customs broker&rsquo;s drivers and the truck each one drives.
            </div>
          </div>
          <div className={ui.toolbar}>
            <SearchBox
              grow
              placeholder="Name, phone or plate…"
              defaultValue={q.q}
              aria-label="Search drivers"
              onChange={(e) => set('q', e.target.value.trim() || null)}
            />
            <select
              className={ui.input}
              value={show}
              onChange={(e) => set('show', e.target.value)}
              aria-label="Show drivers"
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All</option>
            </select>
            {editable && (
              <button type="button" className="new-shipment-btn" onClick={() => setOpen('new')}>
                + Add Driver
              </button>
            )}
          </div>
        </div>
        <table className="data-table-clean">
          <thead>
            <tr>
              <th>Name</th>
              <th>Phone</th>
              <th>Plate No.</th>
              <th>Truck</th>
              <th>ID Card / Licence</th>
              <th>Note</th>
              <th>Files</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            <TableState
              cols={8}
              loading={list.isLoading}
              error={list.error}
              empty={list.data?.data.length === 0}
              emptyText={
                q.q
                  ? 'No driver matches this search.'
                  : editable
                    ? 'No drivers yet. Add the first one with + Add Driver.'
                    : 'No drivers yet.'
              }
            />
            {list.data?.data.map((r) => (
              <tr
                key={r.id}
                className="plans-row-clickable"
                tabIndex={0}
                onClick={() => setOpen(r)}
                onKeyDown={(e) => e.key === 'Enter' && setOpen(r)}
              >
                <td className="val-bold">{r.name}</td>
                <td>
                  <a href={telHref(r.phone)} onClick={(e) => e.stopPropagation()}>
                    {r.phone}
                  </a>
                  {r.phone2 && (
                    <div>
                      <a href={telHref(r.phone2)} onClick={(e) => e.stopPropagation()}>
                        {r.phone2}
                      </a>
                    </div>
                  )}
                </td>
                <td className="val-bold">{r.plateNo}</td>
                <td>{r.truckType ? DRIVER_TRUCK_TYPE_LABEL[r.truckType] : '-'}</td>
                <td>{[r.idCardNo, r.licenceNo].filter(Boolean).join(' / ') || '-'}</td>
                <td>{r.note ?? '-'}</td>
                <td>
                  {r.fileCount || '-'}
                  {r.nextExpiry && r.nextExpiry < todayPP() && (
                    <div style={{ color: 'var(--status-exception-fg)', fontWeight: 600 }}>
                      Expired {fmtDate(r.nextExpiry)}
                    </div>
                  )}
                </td>
                <td>
                  <Pill tone={r.isActive ? 'completed' : 'neutral'}>
                    {r.isActive ? 'Active' : 'Inactive'}
                  </Pill>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.data && (
          <Pager
            {...list.data.meta}
            onPage={(p) => set('page', String(p))}
            onPageSize={(n) => set('pageSize', String(n))}
          />
        )}
      </div>
      {open && (
        <DriverModal
          row={open === 'new' ? null : open}
          editable={editable}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

function DriverModal({
  row,
  editable,
  onClose,
}: {
  row: DriverRow | null;
  editable: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const save = useSaveDriver(row?.id ?? null);
  const del = useDeleteDriver();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Record<string, unknown>>({
    resolver: formResolver(driverInputSchema) as never,
    defaultValues: {
      name: row?.name ?? '',
      phone: row?.phone ?? '',
      phone2: row?.phone2 ?? '',
      plateNo: row?.plateNo ?? '',
      truckType: row?.truckType ?? '',
      idCardNo: row?.idCardNo ?? '',
      licenceNo: row?.licenceNo ?? '',
      note: row?.note ?? '',
      isActive: row?.isActive ?? true,
    },
  });
  const submit = handleSubmit(async (v) => {
    await save.mutateAsync(v);
    toast(row ? 'Driver saved.' : 'Driver added.');
    onClose();
  });
  const err = (k: string) => errors[k]?.message as string | undefined;

  return (
    <Modal
      title={row ? row.name : 'Add driver'}
      sub={
        row
          ? [row.plateNo, row.phone, row.truckType && DRIVER_TRUCK_TYPE_LABEL[row.truckType]]
              .filter(Boolean)
              .join(' · ')
          : 'Name, phone and plate are required.'
      }
      onClose={onClose}
      width={1120}
    >
      <ErrorBanner error={save.error ?? del.error} />
      <form onSubmit={(e) => void submit(e)} noValidate>
        <div className={m.body}>
          <fieldset disabled={!editable} className={m.fieldset}>
            <section className={m.section}>
              <div className={m.sectionHead}>
                {icons.profile({})}
                Driver
              </div>
              <div className={m.grid2}>
                <div className={`form-field-group ${m.full}`}>
                  <label htmlFor="dr-name">Name</label>
                  <input
                    id="dr-name"
                    className="form-field-box"
                    {...register('name')}
                    aria-invalid={!!errors.name}
                  />
                  <FieldError message={err('name')} />
                </div>
                <div className="form-field-group">
                  <label htmlFor="dr-phone">Phone</label>
                  <input
                    id="dr-phone"
                    type="tel"
                    className="form-field-box"
                    placeholder="012 345 678"
                    {...register('phone')}
                    aria-invalid={!!errors.phone}
                  />
                  <FieldError message={err('phone')} />
                </div>
                <div className="form-field-group">
                  <label htmlFor="dr-phone2">Second phone</label>
                  <input
                    id="dr-phone2"
                    type="tel"
                    className="form-field-box"
                    {...register('phone2')}
                    aria-invalid={!!errors.phone2}
                  />
                  <FieldError message={err('phone2')} />
                </div>
                <div className="form-field-group">
                  <label htmlFor="dr-idcard">ID card no.</label>
                  <input id="dr-idcard" className="form-field-box" {...register('idCardNo')} />
                </div>
                <div className="form-field-group">
                  <label htmlFor="dr-licence">Licence no.</label>
                  <input id="dr-licence" className="form-field-box" {...register('licenceNo')} />
                </div>
              </div>
            </section>

            <section className={m.section}>
              <div className={m.sectionHead}>
                {icons.truck({})}
                Truck
              </div>
              <div className={m.grid2}>
                <div className="form-field-group">
                  <label htmlFor="dr-plate">Plate No.</label>
                  <input
                    id="dr-plate"
                    className="form-field-box"
                    placeholder="PP 3A-1234"
                    style={{ textTransform: 'uppercase' }}
                    {...register('plateNo')}
                    aria-invalid={!!errors.plateNo}
                  />
                  <FieldError message={err('plateNo')} />
                </div>
                <div className="form-field-group">
                  <label htmlFor="dr-truck">Truck type</label>
                  <select id="dr-truck" className="form-select-box" {...register('truckType')}>
                    <option value="">—</option>
                    {DRIVER_TRUCK_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {DRIVER_TRUCK_TYPE_LABEL[t]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className={`form-field-group ${m.full}`}>
                  <label htmlFor="dr-note">Note</label>
                  <textarea
                    id="dr-note"
                    className="form-field-box"
                    rows={3}
                    {...register('note')}
                  />
                </div>
              </div>
            </section>

            <label className={m.toggle}>
              <input type="checkbox" {...register('isActive')} />
              <span className={m.toggleText}>
                <strong>Active</strong>
                <span>Inactive drivers are hidden when assigning deliveries.</span>
              </span>
            </label>
          </fieldset>

          <div className={m.filesPane}>
            {row ? (
              <DriverFiles driverId={row.id} editable={editable} />
            ) : (
              <section className={m.section}>
                <div className={m.sectionHead}>
                  {icons.documents({})}
                  Files
                </div>
                <div className={m.empty}>
                  ID card, licence, truck registration… can be added once the driver is saved.
                </div>
              </section>
            )}
          </div>
        </div>

        {editable && (
          <div className={m.footer}>
            {row && (
              <button
                type="button"
                className="btn-delete-shipment"
                onClick={() =>
                  window.confirm(`Delete driver ${row.name}?`) &&
                  void del.mutateAsync(row.id).then(() => {
                    toast('Driver deleted.');
                    onClose();
                  })
                }
              >
                Delete
              </button>
            )}
            <span className={m.spacer} />
            <button type="button" className="btn-cancel-shipment" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn-create-submit" disabled={save.isPending}>
              {row ? 'Save' : 'Add driver'}
            </button>
          </div>
        )}
      </form>
    </Modal>
  );
}
