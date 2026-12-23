import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BackLink } from '../../components/BackLink';
import { useAuth } from '../../auth/AuthProvider';
import { useClient, useDeleteClient, useLookups, useSaveClient } from '../../features/hooks';
import { Pill } from '../../components/StatusPill';
import { ErrorBanner } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { fmtDate, fmtMoney } from '../../lib/format';
import { icons } from '../../layout/icons';
import { CLIENT_STATUS_PILL } from '../ClientsPage';
import { Flag } from '../../components/CountrySelect';
import { ClientFormModal } from './ClientFormModal';
import { ClientMoreMenu } from './ClientMoreMenu';
import { PartiesCard } from './PartiesCard';
import { RemarksCard } from './RemarksCard';
import { AttachmentsCard } from './AttachmentsCard';
import { StampsCard } from './StampsCard';
import s from './ClientDetailPage.module.css';

/** A field the client record leaves blank. */
function Empty() {
  return <span className={s.empty}>Not set</span>;
}

/** The page's tabs; the open one is kept in the URL (?tab=). */
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'parties', label: 'Suppliers & Consignees' },
  { key: 'documents', label: 'Documents & Stamps' },
  { key: 'remarks', label: 'Remarks' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

/** One label : value row of an Overview card. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={s.row}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** A small Overview card: a title, then its rows. */
function InfoCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={s.info}>
      <h4 className={s.infoTitle}>{title}</h4>
      <dl className={s.rows}>{children}</dl>
    </div>
  );
}

export function ClientDetailPage() {
  const { id = '' } = useParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const client = useClient(id);
  const lookups = useLookups();
  const save = useSaveClient();
  const del = useDeleteClient();
  const [editing, setEditing] = useState(false);
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: TabKey = TABS.some((t) => t.key === tabParam) ? (tabParam as TabKey) : 'overview';
  const openTab = (k: TabKey) => {
    const next = new URLSearchParams(params);
    if (k === 'overview') next.delete('tab');
    else next.set('tab', k);
    setParams(next, { replace: true });
  };
  const c = client.data;

  if (client.isLoading)
    return (
      <section className="view active">
        <div className="card">Loading client…</div>
      </section>
    );
  if (client.error || !c)
    return (
      <section className="view active">
        <ErrorBanner error={client.error} />
        <BackLink to="/clients" label="Back to clients" />
      </section>
    );

  const toggleActive = async () => {
    const next = c.status === 'INACTIVE' ? 'ACTIVE' : 'INACTIVE';
    if (
      next === 'INACTIVE' &&
      !window.confirm(
        `Deactivate ${c.name}? Existing shipments stay; new shipments can't be created for this client.`,
      )
    )
      return;
    await save.mutateAsync({ id: c.id, body: { status: next } });
    await client.refetch();
    toast(next === 'INACTIVE' ? 'Client deactivated.' : 'Client reactivated.');
  };
  const remove = async () => {
    if (
      !window.confirm(
        `Delete ${c.name}? This only works for clients without shipments or cut-stock items.`,
      )
    )
      return;
    await del.mutateAsync(c.id);
    toast('Client deleted.');
    navigate('/clients');
  };

  const country =
    lookups.data?.countries.find((x) => x.iso2 === c.countryIso2)?.name ?? c.countryIso2;
  return (
    <section className="view active">
      {/* Header: who the client is and where to go next, with the key numbers along the bottom;
          then the tabs. */}
      <div className={s.hero}>
        <div className={s.head}>
          <div className={s.identity}>
            <BackLink to="/clients" label="Clients" />
            <span className={s.avatar} aria-hidden>
              {c.code.slice(0, 3)}
            </span>
            <div className={s.titleBlock}>
              <div className={s.titleRow}>
                <h2 className={s.title}>{c.name}</h2>
                <Pill tone={CLIENT_STATUS_PILL[c.status].tone}>
                  {CLIENT_STATUS_PILL[c.status].label}
                </Pill>
              </div>
              <div className={s.sub}>
                <span className={s.code}>{c.code}</span>
                <span className={s.subItem}>
                  {c.countryIso2 && <Flag iso2={c.countryIso2} />}
                  {country}
                </span>
                <span className={s.subDot} aria-hidden />
                <span>Client since {fmtDate(c.createdAt)}</span>
              </div>
            </div>
          </div>
          {/* Where to go from here (the client's shipments and CDC master list), then actions. */}
          <div className={s.actions}>
            <Link to={`/plans?clientId=${c.id}`} className={s.quickLink}>
              {icons.plans({ width: 14, height: 14 })}
              Shipping Plans
            </Link>
            {c.cutStockItems ? (
              <Link to={`/cutstock?clientId=${c.id}`} className={s.quickLink}>
                {icons.cutstock({ width: 14, height: 14 })}
                CDC master list <span className={s.quickCount}>{c.cutStockItems}</span>
              </Link>
            ) : (
              <span
                className={`${s.quickLink} ${s.quickLinkOff}`}
                title="Import one from the Cut Stock page"
              >
                {icons.cutstock({ width: 14, height: 14 })}
                No CDC master list
              </span>
            )}
            {can('clients:write') && (
              <>
                <span className={s.divider} aria-hidden />
                <button type="button" className="new-shipment-btn" onClick={() => setEditing(true)}>
                  {icons.edit({ width: 14, height: 14 })}
                  Edit client
                </button>
                <ClientMoreMenu
                  inactive={c.status === 'INACTIVE'}
                  busy={save.isPending || del.isPending}
                  onToggleActive={() => void toggleActive()}
                  onDelete={
                    c.shipmentCount === 0 && c.cutStockItems === 0 ? () => void remove() : undefined
                  }
                />
              </>
            )}
          </div>
        </div>

        {/* Imports and Exports open the client's shipments in Shipping Plans. */}
        <div className={s.stats}>
          <div className={s.stat} title="In progress or pending">
            <div className={s.statLabel}>Active shipments</div>
            <div className={s.statValue}>{c.activeShipments}</div>
          </div>
          <Link
            to={`/plans?clientId=${c.id}&direction=IMPORT`}
            className={`${s.stat} ${s.statLink}`}
          >
            <div className={s.statLabel}>
              Imports {icons.chevronRight({ width: 12, height: 12, className: s.statArrow })}
            </div>
            <div className={s.statValue}>{c.importCount}</div>
          </Link>
          <Link
            to={`/plans?clientId=${c.id}&direction=EXPORT`}
            className={`${s.stat} ${s.statLink}`}
          >
            <div className={s.statLabel}>
              Exports {icons.chevronRight({ width: 12, height: 12, className: s.statArrow })}
            </div>
            <div className={s.statValue}>{c.exportCount}</div>
          </Link>
          {c.netProfitYtd !== undefined ? (
            <div className={s.stat}>
              <div className={s.statLabel}>Net profit this year</div>
              <div className={s.statValue}>{fmtMoney(c.netProfitYtd)}</div>
            </div>
          ) : (
            <div className={s.stat}>
              <div className={s.statLabel}>Total shipments</div>
              <div className={s.statValue}>{c.shipmentCount}</div>
            </div>
          )}
        </div>
      </div>
      <ErrorBanner error={save.error ?? del.error} />

      <nav className={s.tabs} role="tablist" aria-label="Client sections">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            className={s.tab}
            aria-selected={tab === t.key}
            onClick={() => openTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {tab === 'overview' && (
        <div className={s.overview} role="tabpanel">
          <InfoCard title="Company">
            <Row label="Legal name">{c.legalName ?? <Empty />}</Row>
            <Row label="Khmer name">
              <span lang="km">{c.legalNameKm ?? <Empty />}</span>
            </Row>
            <Row label="VATTIN">
              <span className={s.mono}>{c.vattin ?? <Empty />}</span>
            </Row>
          </InfoCard>
          <InfoCard title="Contact">
            <Row label="Contact person">{c.contactName ?? <Empty />}</Row>
            <Row label="Email">
              {c.contactEmail ? (
                <a className={s.link} href={`mailto:${c.contactEmail}`}>
                  {c.contactEmail}
                </a>
              ) : (
                <Empty />
              )}
            </Row>
            <Row label="Phone">
              {c.contactPhone ? (
                <a className={s.link} href={`tel:${c.contactPhone.replace(/\s+/g, '')}`}>
                  {c.contactPhone}
                </a>
              ) : (
                <Empty />
              )}
            </Row>
          </InfoCard>
          <InfoCard title="Billing">
            <Row label="Commission">
              {fmtMoney(c.commissionUsd)} <span className={s.unit}>per declaration</span>
            </Row>
            <Row label="THC / agency invoice">
              {c.thcBilledApart
                ? 'Billed in the month paid (own DIS)'
                : 'Billed with services (declare month)'}
            </Row>
          </InfoCard>
          <InfoCard title="Address">
            <Row label="English">
              <span className={s.address}>{c.address ?? <Empty />}</span>
            </Row>
            <Row label="Khmer">
              <span className={s.address} lang="km">
                {c.addressKm ?? <Empty />}
              </span>
            </Row>
          </InfoCard>
        </div>
      )}
      {tab === 'parties' && (
        <div role="tabpanel">
          <PartiesCard client={c} />
        </div>
      )}
      {tab === 'documents' && (
        <div className={s.twoCards} role="tabpanel">
          <AttachmentsCard clientId={c.id} title={c.name} />
          <StampsCard clientId={c.id} />
        </div>
      )}
      {tab === 'remarks' && (
        <div role="tabpanel">
          <RemarksCard clientId={c.id} />
        </div>
      )}
      {editing && (
        <ClientFormModal
          client={c}
          onClose={() => {
            setEditing(false);
            void client.refetch();
          }}
        />
      )}
    </section>
  );
}
