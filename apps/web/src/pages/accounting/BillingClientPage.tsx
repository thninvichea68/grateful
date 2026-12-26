import { lazy, Suspense, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { BackLink, backRow } from '../../components/BackLink';
import {
  BILLING_PACK_TYPES,
  PAYMENT_METHOD_LABEL,
  type BillingClientMonth,
  type BillingDocSlot,
  type BillingPackType,
  type BillingShipmentRow,
  type BillingStatement,
  type OfficialReceipt,
} from '@gs/shared';
import { useAuth } from '../../auth/AuthProvider';
import {
  useClientMonth,
  useIssueDrafts,
  useSeparateAgency,
  useCarryDocs,
  useStatementExclusion,
  useVoidReceipt,
} from '../../features/billing';
import { ErrorBanner, ExpandToggle, ui } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { fmtDate, fmtMoney, fmtNum } from '../../lib/format';
import { icons } from '../../layout/icons';
import { MonthStepper, PackPrintMenu, StagePill } from './billingParts';
import {
  isMonth,
  monthDocDate,
  monthName,
  PACK_LABEL,
  periodCode,
  periodRange,
  STATEMENT_TITLE,
  thisMonth,
} from './billingUi';
import { AgencyDisModal, CarryModal, DraftsModal, ReceiptModal } from './BillingDialogs';
import { DeleteInvoiceDialog } from './DeleteInvoiceDialog';
import b from './Billing.module.css';
import { PrintLink } from '../../components/PrintLink';

// The print layouts load only when a row's preview is first opened.
const RowPreviewModal = lazy(() => import('./RowPreviewModal'));

/**
 * One client's month, in the order the work is done: (1) each shipment's tax invoice,
 * disbursement and debit note, (2) the two account statements, (3) payments and official
 * receipts — then print it all as one pack, like the Excel workbook.
 */
export function BillingClientPage() {
  const { clientId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const asked = params.get('month');
  const month = isMonth(asked) ? asked : thisMonth();
  const data = useClientMonth(clientId, month);
  const setMonth = (m: string) => setParams({ month: m }, { replace: true });

  if (data.error && !data.data)
    return (
      <section className="view active">
        <BackLink to={`/accounting/billing?month=${month}`} label="Invoice to Clients" />
        <div style={{ marginTop: 12 }}>
          <ErrorBanner error={data.error} />
        </div>
      </section>
    );
  if (!data.data)
    return (
      <section className="view active">
        <div className="card">Loading…</div>
      </section>
    );
  return <Workspace m={data.data} month={month} setMonth={setMonth} />;
}

function Workspace({
  m,
  month,
  setMonth,
}: {
  m: BillingClientMonth;
  month: string;
  setMonth: (m: string) => void;
}) {
  const { can } = useAuth();
  const toast = useToast();
  const canWrite = can('accounting:write');
  const issue = useIssueDrafts(m.client.id);
  const [drafting, setDrafting] = useState(false);
  const [agency, setAgency] = useState(false);
  const [carrying, setCarrying] = useState(false);
  const carryDocs = useCarryDocs(m.client.id);
  const separate = useSeparateAgency();
  const separateAgency = async (r: BillingShipmentRow) => {
    const dis = r.docs.disbursements.find((d) => d.status === 'ISSUED');
    if (
      !window.confirm(
        `Separate ${dis?.number ?? 'the DIS'} of ${r.declareNo}?\n\n` +
          `${dis?.number ?? 'The DIS'} stays as issued (number, date, amount) on an Invoice/THC row of its own in ${monthName(month)}. ` +
          `The tax invoice and debit note stay on the shipment and move to its declare month, with numbers in that month's order.`,
      )
    )
      return;
    try {
      await separate.mutateAsync(r.recordId);
      toast(
        `${dis?.number ?? 'The DIS'} is on its own row. ${r.declareNo}'s tax invoice and debit note are in its declare month.`,
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not separate the DIS.');
    }
  };
  // ⋯ → Exclude from statement / Include in statement (the document and ledger stay as they are).
  const exclusion = useStatementExclusion();
  const toggleStatement = async (d: BillingDocSlot) => {
    const name = `${PACK_LABEL[d.type]} ${d.number ?? 'draft'}`;
    const excluded = !d.excluded;
    if (
      excluded &&
      !window.confirm(
        `Exclude ${name} from the ${monthName(month)} statement?\n\n` +
          `It stays issued with its number and stays in the Monthly Ledger; only the statement leaves it out. ` +
          `You can include it again from the same menu.`,
      )
    )
      return;
    try {
      await exclusion.mutateAsync({ type: d.type, id: d.id, excluded });
      toast(excluded ? `${name} is off the statement.` : `${name} is on the statement again.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not change the statement.');
    }
  };
  const [paying, setPaying] = useState<BillingStatement | null>(null);
  const [preview, setPreview] = useState<BillingShipmentRow | null>(null);
  // ⋯ → Delete: one document of a shipment (its number goes to the next approved shipment).
  const [deleting, setDeleting] = useState<{
    row: BillingShipmentRow;
    doc: BillingDocSlot;
  } | null>(null);
  const navigate = useNavigate();
  // The statements stay folded under their heading until opened.
  const [statementsOpen, setStatementsOpen] = useState(false);
  const s = m.summary;
  const here = `/accounting/billing/${m.client.id}?month=${month}`;
  const back = encodeURIComponent(here);
  const missingTotal = BILLING_PACK_TYPES.reduce((n, t) => n + s.missing[t], 0);

  const issueAll = async () => {
    if (
      !window.confirm(
        `Issue ${s.drafts} draft${s.drafts === 1 ? '' : 's'} for ${m.client.code} · ${monthName(month)}?\n\n` +
          'Check their lines first: once issued, their numbers and totals go into the Monthly Ledger and the number and date are fixed. Drafts with a $0.00 total are skipped.',
      )
    )
      return;
    const r = await issue.mutateAsync(month);
    toast(
      `Issued ${r.issued.length}.` +
        (r.skipped.length
          ? ` Skipped ${r.skipped.map((x) => `${x.number ?? PACK_LABEL[x.type]} (${x.reason})`).join(', ')}.`
          : ''),
    );
  };

  return (
    <section className={`view active ${b.page}`}>
      <div className={b.head}>
        <div className={backRow}>
          <BackLink
            to={`/accounting/billing?month=${month}`}
            label={`Invoice to Clients · ${monthName(month)}`}
          />
          <div className={b.headTitle}>
            {m.client.legalName ?? m.client.name}
            <StagePill stage={s.stage} />
          </div>
        </div>
        <div className={b.headActions}>
          <MonthStepper month={month} onChange={setMonth} />
          <PackPrintMenu
            clientId={m.client.id}
            month={month}
            className={`new-shipment-btn ${b.printBtn}`}
          >
            {icons.download({})}
            Print month pack
          </PackPrintMenu>
        </div>
      </div>

      <ErrorBanner error={issue.error} />

      {/* 1 · Shipment documents */}
      <div className="card" id="documents">
        <div className={b.sectionHead}>
          <div>
            <div className={b.sectionTitle}>
              <span className={b.sectionNum}>1</span>
              <h3>Shipment documents</h3>
            </div>
          </div>
          {canWrite && (
            <div className={b.sectionActions}>
              <button
                type="button"
                className="cargo-btn"
                disabled={missingTotal === 0}
                onClick={() => setDrafting(true)}
                title={missingTotal ? undefined : 'Every shipment has its documents'}
              >
                {icons.plus({ width: 14, height: 14 })}
                Create missing drafts{missingTotal ? ` (${missingTotal})` : ''}
              </button>
              <Link
                className="cargo-btn"
                to={`/accounting/debit-notes/new?clientId=${m.client.id}&date=${monthDocDate(month)}&back=${back}`}
                title="A debit note that belongs to no shipment, e.g. a monthly MIH or payroll fee"
              >
                + Other debit note
              </Link>
              <button
                type="button"
                className="cargo-btn"
                onClick={() => setAgency(true)}
                title="Bill a shipment's agency invoice / THC in this month, before its declaration month"
              >
                + Invoice/THC DIS
              </button>
              <button
                type="button"
                className="new-shipment-btn"
                disabled={s.drafts === 0 || issue.isPending}
                onClick={() => void issueAll()}
              >
                {issue.isPending ? 'Issuing…' : `Issue drafts${s.drafts ? ` (${s.drafts})` : ''}`}
              </button>
            </div>
          )}
        </div>
        <div className="plans-table-scroll" style={{ maxHeight: 'none' }}>
          <table className={`data-table-clean ${b.docTable}`}>
            <thead>
              <tr>
                <th>No</th>
                <th>Declaration</th>
                <th>Freight</th>
                <th>Quantity</th>
                <th>HBL · Container</th>
                {BILLING_PACK_TYPES.map((t) => (
                  <th key={t}>{PACK_LABEL[t]}</th>
                ))}
                <th>INV Date</th>
                <th className={b.actionCol}>Action</th>
              </tr>
            </thead>
            <tbody>
              {m.rows.map((r, i) => (
                <tr key={r.recordId} data-active={preview?.recordId === r.recordId}>
                  <td>{i + 1}</td>
                  <td>
                    <span
                      className={b.declare}
                      title={
                        r.declareNo
                          ? undefined
                          : 'Declare no. pending: enter it on the record summary or the shipping plan'
                      }
                    >
                      {r.declareNo ?? 'Pending'}
                    </span>
                    {r.kind === 'AGENCY' && (
                      <span
                        className={b.small}
                        title="The agency invoice / THC, billed in the month it was paid. The services are billed in the declare month."
                      >
                        Invoice/THC only
                      </span>
                    )}
                    <span className={b.small}>
                      <Link to={`/plans/${r.shipmentId}`}>{r.shipmentReference}</Link>
                    </span>
                  </td>
                  <td>{FREIGHT_LABEL[r.transportMode] ?? r.transportMode}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {r.quantity ? `${fmtNum(r.quantity)} ${r.quantityUnit ?? ''}`.trim() : '—'}
                  </td>
                  <td>
                    <span className={b.declare} style={{ fontWeight: 600 }}>
                      {r.hbl ?? '—'}
                    </span>
                    <span className={b.small} title={r.containers ?? undefined}>
                      {shortContainers(r.containers)}
                    </span>
                  </td>
                  {BILLING_PACK_TYPES.map((t) => (
                    <td key={t}>
                      <DocCell row={r} type={t} back={back} canWrite={canWrite} />
                    </td>
                  ))}
                  <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.invDate)}</td>
                  <td className={b.actionCol}>
                    {/* The row's tax invoice, disbursement and debit note in one go. */}
                    {(liveDocs(r).length > 0 || BILLING_PACK_TYPES.some((t) => r.manual[t])) && (
                      <PackPrintMenu
                        clientId={m.client.id}
                        month={month}
                        record={{ id: r.recordId, label: r.declareNo ?? r.shipmentReference }}
                        className={b.rowDots}
                        title={`Preview, print or export ${r.declareNo}'s tax invoice, disbursement and debit note (drafts marked DRAFT)`}
                        onPreview={() => setPreview(r)}
                        docs={
                          canWrite
                            ? liveDocs(r).map((d) => ({
                                key: d.id,
                                type: PACK_LABEL[d.type],
                                number: d.number ?? 'draft',
                                excluded: !!d.excluded,
                                onRevise: () =>
                                  navigate(`/accounting/${d.type}/${d.id}?back=${back}`),
                                onToggleStatement: () => void toggleStatement(d),
                                onDelete: () => setDeleting({ row: r, doc: d }),
                              }))
                            : undefined
                        }
                        actions={
                          canWrite
                            ? [
                                // A number typed in the Monthly Ledger (no document here).
                                ...BILLING_PACK_TYPES.filter(
                                  (t) => !liveDocs(r).some((d) => d.type === t) && r.manual[t],
                                ).map((t) => {
                                  const name = `${PACK_LABEL[t]} ${r.manual[t]!.number}`;
                                  return {
                                    label: `Delete ${name}`,
                                    title: `Take ${name} and its amount out of the Monthly Ledger`,
                                    danger: true,
                                    onClick: () =>
                                      setDeleting({
                                        row: r,
                                        doc: {
                                          id: '',
                                          type: t,
                                          number: r.manual[t]!.number,
                                          date: '',
                                          status: 'ISSUED',
                                          total: r.manual[t]!.total,
                                        },
                                      }),
                                  };
                                }),
                                ...(r.separable
                                  ? [
                                      {
                                        label: 'Separate Invoice/THC DIS',
                                        title:
                                          'Move the DIS issued in the earlier month to a row of its own; the tax invoice and debit note follow the declare month',
                                        onClick: () => void separateAgency(r),
                                      },
                                    ]
                                  : []),
                              ]
                            : undefined
                        }
                      >
                        {icons.dots({ width: 16, height: 16 })}
                      </PackPrintMenu>
                    )}
                  </td>
                </tr>
              ))}
              {m.rows.length === 0 && (
                <tr>
                  <td colSpan={10} className={ui.empty}>
                    No shipments in the Monthly Ledger for {monthName(month)}.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {m.others.length > 0 && (
          <>
            <div className={b.subhead}>Not tied to a shipment</div>
            <table className={`data-table-clean ${b.docTable}`}>
              <tbody>
                {m.others.map((d) => (
                  <tr key={d.id}>
                    <td style={{ width: 110, whiteSpace: 'nowrap' }}>{fmtDate(d.date)}</td>
                    <td>
                      <span className={b.declare}>{PACK_LABEL[d.type]}</span>
                      <span className={b.small}>{d.reference || '—'}</span>
                    </td>
                    <td>
                      <DocChip d={d} back={back} />
                    </td>
                    {canWrite && (
                      <td style={{ width: 1, whiteSpace: 'nowrap', textAlign: 'right' }}>
                        {/* A switch showing whether the document is on the month statement:
                            on = included, off = left out (it stays issued and in the ledger). */}
                        <label
                          className={b.stmtSwitch}
                          title={
                            d.excluded
                              ? `Not on the ${monthName(month)} statement. Switch on to include it.`
                              : `On the ${monthName(month)} statement. Switch off to leave it out; it stays issued and in the Monthly Ledger.`
                          }
                        >
                          <input
                            type="checkbox"
                            role="switch"
                            checked={!d.excluded}
                            disabled={exclusion.isPending}
                            onChange={() => void toggleStatement(d)}
                          />
                          <span className={b.stmtTrack} aria-hidden />
                          <span className={b.stmtText}>
                            {d.excluded ? 'Not on statement' : 'On statement'}
                          </span>
                        </label>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        {/* Documents of earlier months billed on this month's statement (forgotten then). */}
        {(m.carriedIn.length > 0 || canWrite) && (
          <>
            <div className={`${b.subhead} ${b.subheadRow}`}>
              <span>From earlier months</span>
              {canWrite && (
                <button
                  type="button"
                  className="cargo-btn"
                  onClick={() => setCarrying(true)}
                  title={`Bill a tax invoice, DIS or debit note of an earlier month on the ${monthName(month)} statement`}
                >
                  + Add from an earlier month
                </button>
              )}
            </div>
            {m.carriedIn.length > 0 ? (
              <table className={`data-table-clean ${b.docTable}`}>
                <tbody>
                  {m.carriedIn.map((g) => (
                    <tr key={g.key}>
                      <td style={{ width: 110, whiteSpace: 'nowrap' }}>
                        <span className={b.carriedTag}>{monthName(g.fromMonth)}</span>
                      </td>
                      <td>
                        <span className={b.declare}>{g.ref ?? '—'}</span>
                        <span className={b.small}>{g.declareNo ?? 'No shipment'}</span>
                      </td>
                      <td>
                        <div className={b.cellRow}>
                          {g.docs.map((d) => (
                            <DocChip key={`${d.type}:${d.id}`} d={d} back={back} />
                          ))}
                        </div>
                      </td>
                      {canWrite && (
                        <td style={{ width: 1, whiteSpace: 'nowrap', textAlign: 'right' }}>
                          <button
                            type="button"
                            className="filter-btn"
                            disabled={carryDocs.isPending}
                            title={`Take these off the ${monthName(month)} statement; they go back on the ${monthName(g.fromMonth)} statement`}
                            onClick={() => {
                              if (
                                !window.confirm(
                                  `Take ${g.docs.map((d) => d.number).join(', ')} off the ${monthName(month)} statement?\n\nThey go back on the ${monthName(g.fromMonth)} statement.`,
                                )
                              )
                                return;
                              void carryDocs
                                .mutateAsync({
                                  month: null,
                                  docs: g.docs.map((d) => ({
                                    type: d.type,
                                    id: d.id,
                                    manual: d.manual,
                                  })),
                                })
                                .then(() =>
                                  toast(`Back on the ${monthName(g.fromMonth)} statement.`),
                                )
                                .catch((e) =>
                                  toast(
                                    e instanceof Error
                                      ? e.message
                                      : 'Could not change the statement.',
                                  ),
                                );
                            }}
                          >
                            Remove
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className={b.carryHint}>
                Forgot a document in an earlier month? Add it here to bill it on the{' '}
                {monthName(month)} statement.
              </p>
            )}
          </>
        )}
      </div>

      {/* 2 · Statements, 3 · payments */}
      <div className="card" id="statements">
        {/* The whole header opens and closes the section; the chevron button keeps keyboard use. */}
        <div
          className={`${b.sectionHead} ${b.clickableHead}`}
          onClick={(e) => {
            if (!(e.target as HTMLElement).closest('button')) setStatementsOpen((o) => !o);
          }}
        >
          <div>
            <div className={b.sectionTitle}>
              <span className={b.sectionNum}>2</span>
              <h3>Account statements &amp; payments</h3>
            </div>
          </div>
          <ExpandToggle
            open={statementsOpen}
            onToggle={() => setStatementsOpen((o) => !o)}
            label="the statements and payments"
          />
        </div>
        {statementsOpen && (
          <div className={b.statements}>
            {(['INVOICE', 'DEBIT_NOTE'] as const).map((k) => (
              <StatementPanel
                key={k}
                st={m.statements[k]}
                amountColumns={m.amountColumns}
                month={month}
                clientId={m.client.id}
                canWrite={canWrite}
                onPay={() => setPaying(m.statements[k])}
              />
            ))}
          </div>
        )}
      </div>

      {drafting && (
        <DraftsModal
          clientId={m.client.id}
          clientCode={m.client.code}
          month={month}
          missing={s.missing}
          onClose={() => setDrafting(false)}
        />
      )}
      {agency && (
        <AgencyDisModal
          clientId={m.client.id}
          clientCode={m.client.code}
          month={month}
          back={back}
          onClose={() => setAgency(false)}
        />
      )}
      {carrying && (
        <CarryModal
          clientId={m.client.id}
          clientCode={m.client.code}
          month={month}
          onClose={() => setCarrying(false)}
        />
      )}
      {preview && (
        <Suspense fallback={null}>
          <RowPreviewModal
            clientId={m.client.id}
            month={month}
            row={preview}
            back={back}
            onClose={() => setPreview(null)}
          />
        </Suspense>
      )}
      {deleting && (
        <DeleteInvoiceDialog
          recordId={deleting.row.recordId}
          declareNo={deleting.row.declareNo ?? deleting.row.shipmentReference}
          type={deleting.doc.type}
          numbers={deleting.doc.number ? [deleting.doc.number] : []}
          onClose={() => setDeleting(null)}
        />
      )}
      {paying && (
        <ReceiptModal
          clientId={m.client.id}
          clientName={m.client.legalName ?? m.client.name}
          month={month}
          statement={paying}
          onClose={() => setPaying(null)}
        />
      )}
    </section>
  );
}

/** A row's documents that are not cancelled, in pack order (tax invoice, DIS, DN). */
const liveDocs = (r: BillingShipmentRow): BillingDocSlot[] =>
  BILLING_PACK_TYPES.flatMap((t) => r.docs[t].filter((d) => d.status !== 'VOID'));

/** "MAEU4417941, MAEU7075009, MRKU8475691" → "MAEU4417941 +2" (the full list on hover). */
function shortContainers(list: string | null): string {
  if (!list) return 'No container';
  const all = list.split(', ');
  return all.length > 1 ? `${all[0]} +${all.length - 1}` : list;
}

const FREIGHT_LABEL: Record<string, string> = {
  SEA: 'SEA',
  AIR: 'AIR',
  ROAD: 'TRUCK',
  RAIL: 'RAIL',
};

/** A document: number · amount; a draft is yellow. Opens the editor. */
function DocChip({ d, back }: { d: BillingDocSlot; back: string }) {
  // A number typed in the Monthly Ledger: no document to open.
  if (d.manual)
    return (
      <span
        className={b.chip}
        data-status="MANUAL"
        title={`${PACK_LABEL[d.type]} ${d.number}, ${fmtMoney(d.total)}, typed in the Monthly Ledger`}
      >
        <b>{d.number}</b>
        <em>Ledger</em>
        <span>{fmtMoney(d.total)}</span>
      </span>
    );
  const draft = d.status === 'DRAFT';
  const label = `${PACK_LABEL[d.type]} ${d.number ?? ''}, ${fmtMoney(d.total)}, ${draft ? 'draft (not issued yet)' : d.revised ? 'issued, revised' : 'issued'}${d.excluded ? ', not on the statement' : ''}${d.carriedTo ? `, on the ${monthName(d.carriedTo)} statement` : ''}`;
  return (
    <Link
      to={`/accounting/${d.type}/${d.id}?back=${back}`}
      className={b.chip}
      data-status={d.status}
      title={label}
      aria-label={label}
    >
      <b>{d.number ?? 'Draft'}</b>
      {d.carriedTo ? (
        <em data-tag="carried" title={`On the ${monthName(d.carriedTo)} statement`}>
          → {monthName(d.carriedTo)}
        </em>
      ) : d.excluded ? (
        <em data-tag="excluded">Excluded</em>
      ) : (
        d.revised && <em data-tag="revised">Revised</em>
      )}
      <span>{fmtMoney(d.total)}</span>
    </Link>
  );
}

/** A shipment's documents of one type: issued / draft chips, the ledger's typed number, or +. */
function DocCell({
  row,
  type,
  back,
  canWrite,
}: {
  row: BillingShipmentRow;
  type: BillingPackType;
  back: string;
  canWrite: boolean;
}) {
  const docs = row.docs[type];
  const manual = row.manual[type];
  const create = `/accounting/${type}/new?recordId=${row.recordId}&back=${back}`;
  if (docs.length)
    return (
      <div className={b.cellStack}>
        {docs.map((d) => (
          <DocChip key={d.id} d={d} back={back} />
        ))}
      </div>
    );
  if (manual) {
    const chip = (
      <>
        <b>{manual.number}</b>
        <span>{fmtMoney(manual.total)}</span>
        {manual.carriedTo ? (
          <em data-tag="carried">→ {monthName(manual.carriedTo)}</em>
        ) : (
          <em>Ledger</em>
        )}
      </>
    );
    const tip = manual.carriedTo
      ? `Typed in the Monthly Ledger: made outside the system. Billed on the ${monthName(manual.carriedTo)} statement.`
      : 'Typed in the Monthly Ledger: made outside the system. It counts on the statement.';
    return canWrite ? (
      <Link
        to={create}
        className={b.chip}
        data-status="MANUAL"
        title={`${tip} Click to create it here.`}
      >
        {chip}
      </Link>
    ) : (
      <span className={b.chip} data-status="MANUAL" title={tip}>
        {chip}
      </span>
    );
  }
  // No fee / no charges of this type on its record summary: nothing to issue.
  if (row.none[type])
    return (
      <span className={b.none} title="Nothing to bill on this shipment">
        —
      </span>
    );
  return canWrite ? (
    <Link to={create} className={b.addChip}>
      + Create
    </Link>
  ) : (
    <span className={b.none}>—</span>
  );
}

function StatementPanel({
  st,
  amountColumns,
  month,
  clientId,
  canWrite,
  onPay,
}: {
  st: BillingStatement;
  /** JR: the invoice and disbursement amounts in columns of their own, then the total. */
  amountColumns: boolean;
  month: string;
  clientId: string;
  canWrite: boolean;
  onPay: () => void;
}) {
  const toast = useToast();
  const voidReceipt = useVoidReceipt();
  const inv = st.kind === 'INVOICE';
  const split = inv && amountColumns;
  const due = Number(st.balance);
  const total = Number(st.total);
  const doVoid = async (r: OfficialReceipt) => {
    const reason = window.prompt(
      `Cancel receipt ${r.receiptNo} (${fmtMoney(r.amount)})? It keeps its number, and the amount becomes due again.\n\nReason (kept in the audit log):`,
    );
    if (!reason) return;
    await voidReceipt.mutateAsync({ id: r.id, reason });
    toast(`Receipt ${r.receiptNo} cancelled.`);
  };
  return (
    <div className={b.statement}>
      <div className={b.stHead}>
        <div>
          <div className={b.stTitle}>{STATEMENT_TITLE[st.kind]}</div>
          <div className={b.stRange}>Account statement · {periodRange(month)}</div>
        </div>
        <PrintLink
          className="filter-btn"
          href={`/print/billing/${clientId}?month=${month}&parts=st-${st.kind}`}
        >
          {icons.printer({})}
          Print Statement
        </PrintLink>
      </div>
      {st.lines.length ? (
        <div className={b.stScroll}>
          <table className={b.stTable}>
            <thead>
              <tr>
                <th>No</th>
                <th>Date</th>
                {inv ? (
                  <>
                    <th>INV No</th>
                    <th>DIS No</th>
                  </>
                ) : (
                  <th>DN No</th>
                )}
                <th>Ref</th>
                <th className={b.statusCol}>Status</th>
                {split && (
                  <>
                    <th className={b.num}>Invoice</th>
                    <th className={b.num}>Dis</th>
                  </>
                )}
                <th className={b.num}>{split ? 'Total' : 'Amount'}</th>
              </tr>
            </thead>
            <tbody>
              {st.lines.map((l, i) => (
                <tr key={`${l.invNo}-${l.disNo}-${l.dnNo}-${i}`}>
                  <td>{i + 1}</td>
                  <td>{fmtDate(l.date)}</td>
                  {inv ? (
                    <>
                      <td>
                        <b>{l.invNo ?? '—'}</b>
                      </td>
                      <td>{l.disNo ?? '—'}</td>
                    </>
                  ) : (
                    <td>
                      <b>{l.dnNo}</b>
                    </td>
                  )}
                  <td>
                    {l.ref ?? '—'}
                    {l.carriedFrom && (
                      <span
                        className={b.ledgerTag}
                        title={`Carried from the ${monthName(l.carriedFrom)} statement`}
                      >
                        from {monthName(l.carriedFrom)}
                      </span>
                    )}
                    {l.manual && (
                      <span className={b.ledgerTag} title="Number typed in the Monthly Ledger">
                        ledger
                      </span>
                    )}
                  </td>
                  <td className={b.statusCol}>
                    {l.draft ? (
                      <span className={b.draftTag} title="Not issued yet">
                        draft
                      </span>
                    ) : (
                      <span className={`${b.draftTag} ${b.issuedTag}`}>issued</span>
                    )}
                  </td>
                  {split && (
                    <>
                      <td className={b.num}>{l.invAmount ? fmtMoney(l.invAmount) : '—'}</td>
                      <td className={b.num}>{l.disAmount ? fmtMoney(l.disAmount) : '—'}</td>
                    </>
                  )}
                  <td className={b.num}>
                    <b>{fmtMoney(l.amount)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={b.stEmpty}>No {inv ? 'invoices or disbursements' : 'debit notes'} yet.</div>
      )}
      <div className={b.stTotal}>
        <span>BALANCE AS {periodCode(month)}</span>
        <span>{fmtMoney(st.total)}</span>
      </div>
      <div className={b.payments}>
        <span className={b.payLabel}>Payments</span>
        {st.receipts.length === 0 && <span className={b.payRow}>No payment recorded yet.</span>}
        {st.receipts.map((r) => (
          <div key={r.id} className={b.payRow} data-void={r.status === 'VOID'}>
            <b>{r.receiptNo}</b>
            <span className={b.payDesc}>
              {fmtDate(r.receiptDate)} · {PAYMENT_METHOD_LABEL[r.paymentMethod]}
              {r.paymentRef ? ` · ${r.paymentRef}` : ''}
              {r.status === 'VOID' ? ' · cancelled' : ''}
            </span>
            <span className={b.payAmount}>{fmtMoney(r.amount)}</span>
            {r.status !== 'VOID' && (
              <>
                <PrintLink className={b.linkBtn} href={`/print/receipts/${r.id}`}>
                  {icons.printer({})}
                  Print
                </PrintLink>
                {canWrite && (
                  <button
                    type="button"
                    className={b.linkBtn}
                    data-danger="true"
                    onClick={() => void doVoid(r)}
                  >
                    {icons.close({})}
                    Cancel
                  </button>
                )}
              </>
            )}
          </div>
        ))}
        <div className={b.balance}>
          <span>Balance due</span>
          <span className={due > 0 ? b.due : total > 0 ? b.settled : undefined}>
            {total > 0 && due <= 0 ? `Paid · ${fmtMoney(st.balance)}` : fmtMoney(st.balance)}
          </span>
        </div>
        {due > 0 && (
          <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
            {canWrite && (
              <button type="button" className={`btn-create-submit ${b.iconBtn}`} onClick={onPay}>
                {icons.cash({})}
                Record Payment
              </button>
            )}
            <PrintLink
              className="filter-btn"
              href={`/print/billing/${clientId}?month=${month}&parts=rc-${st.kind}`}
              title="A receipt for the balance due, to print before the client pays (number, method and signature filled in by hand)"
            >
              {icons.printer({})}
              Print Receipt
            </PrintLink>
          </div>
        )}
      </div>
    </div>
  );
}
