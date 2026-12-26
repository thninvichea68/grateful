import { useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import {
  amountInWords,
  BILLING_PACK_TYPES,
  PAYMENT_METHOD_LABEL,
  PAYMENT_METHODS,
  receiptInputSchema,
  type AgencyCandidate,
  type BillingPackType,
  type BillingStatement,
  type CarryCandidate,
  type ReceiptInput,
} from '@gs/shared';
import {
  useAgencyCandidates,
  useCarryCandidates,
  useCarryDocs,
  useCreateDrafts,
  useCreateReceipt,
  useOpenAgencyLine,
} from '../../features/billing';
import { ErrorBanner, FieldError, Modal, ui } from '../../components/ui';
import { NumberInput } from '../../components/NumberInput';
import { useToast } from '../../components/Toast';
import { fmtDate, fmtMoney } from '../../lib/format';
import { formResolver } from '../../lib/zodForm';
import { monthDocDate, monthName, PACK_LABEL, periodCode, STATEMENT_TITLE } from './billingUi';
import b from './Billing.module.css';

/** Drafts for the month's shipments that are missing a document, in one go. */
export function DraftsModal({
  clientId,
  clientCode,
  month,
  missing,
  onClose,
}: {
  clientId: string;
  clientCode: string;
  month: string;
  missing: Record<BillingPackType, number>;
  onClose: () => void;
}) {
  const toast = useToast();
  const create = useCreateDrafts(clientId);
  const [types, setTypes] = useState<BillingPackType[]>(
    BILLING_PACK_TYPES.filter((t) => missing[t] > 0),
  );
  const [lines, setLines] = useState<'previous' | 'ledger'>('previous');
  const count = types.reduce((n, t) => n + missing[t], 0);
  const toggle = (t: BillingPackType) =>
    setTypes((xs) => (xs.includes(t) ? xs.filter((x) => x !== t) : [...xs, t]));

  const submit = async () => {
    const r = await create.mutateAsync({ month, types, lines });
    const sources = [...new Set(r.created.map((c) => c.copiedFrom).filter(Boolean))];
    toast(
      `${r.created.length} draft${r.created.length === 1 ? '' : 's'} created` +
        (sources.length ? ` (lines from ${sources.join(', ')})` : '') +
        '. Check them, then issue.',
    );
    onClose();
  };

  return (
    <Modal
      title="Create missing drafts"
      sub={`${clientCode} · ${monthName(month)}: for each shipment without the document, filled from the shipment (customer, HBL, container, weights, POL/POD).`}
      onClose={onClose}
      width={620}
    >
      <ErrorBanner error={create.error} />
      <div className="form-section-title" style={{ marginBottom: 10 }}>
        Documents
      </div>
      <div className={b.methods} style={{ marginBottom: 16 }}>
        {BILLING_PACK_TYPES.map((t) => (
          <label key={t} className={b.choice} style={{ marginTop: 0, flex: '1 1 160px' }}>
            <input
              type="checkbox"
              checked={types.includes(t)}
              disabled={missing[t] === 0}
              onChange={() => toggle(t)}
            />
            <span>
              <b>{PACK_LABEL[t]}s</b>
              {missing[t]} missing
            </span>
          </label>
        ))}
      </div>
      <div className="form-section-title" style={{ marginBottom: 10 }}>
        Line items
      </div>
      <label className={b.choice}>
        <input
          type="radio"
          name="lines"
          checked={lines === 'previous'}
          onChange={() => setLines('previous')}
        />
        <span>
          <b>Copy from {clientCode}&apos;s last issued document (recommended)</b>
          Same import/export, the same container size when there is one. Change quantities or prices
          where this shipment differs.
        </span>
      </label>
      <label className={b.choice}>
        <input
          type="radio"
          name="lines"
          checked={lines === 'ledger'}
          onChange={() => setLines('ledger')}
        />
        <span>
          <b>One line with the Monthly Ledger amount</b>
          Used anyway when the client has no earlier document to copy.
        </span>
      </label>
      <p className={ui.dialogSub} style={{ marginTop: 14 }}>
        Drafts change nothing in the Monthly Ledger until they are issued.
      </p>
      <div className={ui.actions}>
        <button type="button" className="btn-cancel-shipment" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-create-submit"
          disabled={!count || create.isPending}
          onClick={() => void submit()}
        >
          {create.isPending ? 'Creating…' : `Create ${count} draft${count === 1 ? '' : 's'}`}
        </button>
      </div>
    </Modal>
  );
}

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format(new Date());
const plain = (v: string) => String(Number(v));

/** A payment against one statement; saving issues the official receipt (OR26-001…). */
export function ReceiptModal({
  clientId,
  clientName,
  month,
  statement,
  onClose,
}: {
  clientId: string;
  clientName: string;
  month: string;
  statement: BillingStatement;
  onClose: () => void;
}) {
  const toast = useToast();
  const create = useCreateReceipt();
  const {
    register,
    handleSubmit,
    control,
    setValue,
    formState: { errors },
  } = useForm<ReceiptInput>({
    resolver: formResolver(receiptInputSchema),
    defaultValues: {
      clientId,
      month,
      kind: statement.kind,
      receiptDate: today(),
      amount: plain(statement.balance),
      paymentMethod: 'BANK_TRANSFER',
      paymentRef: '',
      note: '',
    },
  });
  const amount = useWatch({ control, name: 'amount' });
  const method = useWatch({ control, name: 'paymentMethod' });
  const valid = /^\d+(\.\d{1,2})?$/.test(
    String(amount ?? '')
      .replace(/,/g, '')
      .trim(),
  );

  const onSubmit = handleSubmit(async (values) => {
    const r = await create.mutateAsync(values);
    toast(`Receipt ${r.receiptNo} issued for ${fmtMoney(r.amount)}.`);
    onClose();
  });

  return (
    <Modal
      title="Record payment"
      sub={
        <>
          {clientName} · {STATEMENT_TITLE[statement.kind]} statement {periodCode(month)} · balance
          due <b>{fmtMoney(statement.balance)}</b>
        </>
      }
      onClose={onClose}
      width={620}
    >
      <ErrorBanner error={create.error} />
      <form onSubmit={(e) => void onSubmit(e)} noValidate>
        <div
          className="form-fields-grid"
          style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}
        >
          <div className="form-field-group">
            <label htmlFor="rc-date">Date received</label>
            <input
              id="rc-date"
              type="date"
              className="form-field-box"
              {...register('receiptDate')}
              aria-invalid={!!errors.receiptDate}
            />
            <FieldError message={errors.receiptDate?.message} />
          </div>
          <div className="form-field-group">
            <label htmlFor="rc-amount">Amount (USD)</label>
            <NumberInput
              id="rc-amount"
              className="form-field-box"
              decimals={2}
              {...register('amount')}
              aria-invalid={!!errors.amount}
            />
            <FieldError message={errors.amount?.message} />
          </div>
          <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
            <span className={b.fieldLabel}>Payment method</span>
            <div className={b.methods} role="radiogroup" aria-label="Payment method">
              {PAYMENT_METHODS.map((pm) => (
                <button
                  key={pm}
                  type="button"
                  role="radio"
                  aria-checked={method === pm}
                  className={`filter-btn${method === pm ? ' active' : ''}`}
                  onClick={() => setValue('paymentMethod', pm)}
                >
                  {PAYMENT_METHOD_LABEL[pm]}
                </button>
              ))}
            </div>
          </div>
          <div className="form-field-group">
            <label htmlFor="rc-ref">
              {method === 'CHEQUE'
                ? 'Cheque no.'
                : method === 'CASH'
                  ? 'Reference'
                  : 'Transfer reference'}
            </label>
            <input
              id="rc-ref"
              className="form-field-box"
              placeholder={method === 'CHEQUE' ? 'e.g. CHQ 004512' : 'optional'}
              {...register('paymentRef')}
            />
          </div>
          <div className="form-field-group">
            <label htmlFor="rc-note">Note</label>
            <input
              id="rc-note"
              className="form-field-box"
              placeholder="optional"
              {...register('note')}
            />
          </div>
        </div>
        <div className={b.words}>
          <b>Amount in words (printed on the receipt)</b>
          {valid ? amountInWords(String(amount).replace(/,/g, '')) : '—'}
        </div>
        <div className={ui.actions}>
          <button type="button" className="btn-cancel-shipment" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-create-submit" disabled={create.isPending}>
            {create.isPending ? 'Saving…' : 'Save & issue receipt'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** What the declaration field holds for a shipment: its declare no., or its reference. */
const agencyLabel = (c: AgencyCandidate) => c.declareNo ?? c.shipmentReference;
const agencyDetail = (c: AgencyCandidate) =>
  [
    c.declareNo
      ? `declared ${fmtDate(c.declareDate)}`
      : c.declareDate
        ? `Pending, est. ${fmtDate(c.declareDate)}`
        : 'Not declared yet',
    c.declareNo ? c.shipmentReference : null,
    c.hbl,
  ]
    .filter(Boolean)
    .join(' · ');
const squash = (v: string) => v.replace(/\s+/g, '').toUpperCase();
/** The texts that name a shipment: "E 359986", "359986", its reference or its HBL. */
const agencyNames = (c: AgencyCandidate) =>
  [c.declareNo, c.declareNo?.replace(/^\s*[A-Za-z]+\s*/, ''), c.shipmentReference, c.hbl]
    .filter((v): v is string => !!v)
    .map(squash);
/** The one shipment the typed text names in full; none when it fits several. */
function findAgency(list: AgencyCandidate[], text: string): AgencyCandidate | undefined {
  const t = squash(text);
  if (!t) return undefined;
  const full = list.filter((c) => squash(agencyLabel(c)) === t);
  const hits = full.length ? full : list.filter((c) => agencyNames(c).includes(t));
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * "+ Invoice/THC DIS": a shipment's agency invoice / THC billed in this month on a DIS of its
 * own: before its declaration (the services follow in the declare month), or late, after its
 * services were billed (their documents stay as they are). Opens the DIS editor for it.
 */
export function AgencyDisModal({
  clientId,
  clientCode,
  month,
  back,
  onClose,
}: {
  clientId: string;
  clientCode: string;
  month: string;
  /** Encoded return URL for the DIS editor. */
  back: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const list = useAgencyCandidates(clientId, month, true);
  const open = useOpenAgencyLine(clientId);
  const [text, setText] = useState('');
  const [date, setDate] = useState(monthDocDate(month));
  const [declareDate, setDeclareDate] = useState('');
  const candidates = list.data ?? [];
  const picked = findAgency(candidates, text);
  const typed = squash(text);
  const partial = candidates.some((c) => agencyNames(c).some((n) => n.includes(typed)));
  // No declare no. yet: billed on an estimated declare date, numbered on the shipment later.
  const pending = !!picked && !picked.declareNo;
  // Declared in this month or before it: the THC invoice came late.
  const late = !!picked?.declareNo && (picked.declareDate ?? '').slice(0, 7) <= month;
  const pick = (v: string) => {
    setText(v);
    const c = findAgency(candidates, v);
    if (c === picked) return;
    // The shipping plan's Invoice / THC Date, when it falls in this month.
    if (c?.thcDate?.startsWith(month)) setDate(c.thcDate);
    setDeclareDate(c && !c.declareNo ? (c.declareDate ?? '') : '');
  };
  const dateOk = date.startsWith(month);
  // The estimate must fall in a month after the DIS.
  const declareOk = !pending || (!!declareDate && declareDate.slice(0, 7) > month);

  const submit = async () => {
    const r = await open.mutateAsync({
      declarationId: picked?.declarationId ?? undefined,
      shipmentId: picked?.declarationId ? undefined : picked?.shipmentId,
      declareDate: pending ? declareDate : undefined,
      date,
    });
    toast(
      `${picked?.declareNo ?? picked?.shipmentReference ?? 'The shipment'}'s Invoice/THC DIS is numbered. Enter the THC, then issue.`,
    );
    navigate(`/accounting/disbursements/new?recordId=${r.recordId}&back=${back}`);
  };

  return (
    <Modal
      title="Invoice/THC DIS"
      sub={`${clientCode} · ${monthName(month)}: bill a shipment's agency invoice / THC in this month on a DIS of its own, before its declaration or late. Its tax invoice, other disbursements and debit note stay in the declare month.`}
      onClose={onClose}
      width={620}
    >
      <ErrorBanner error={list.error ?? open.error} />
      <div
        className="form-fields-grid"
        style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)' }}
      >
        <div className="form-field-group">
          <label htmlFor="ag-decl">Declaration</label>
          <input
            id="ag-decl"
            className="form-field-box"
            list="ag-decls"
            autoComplete="off"
            placeholder={
              list.isLoading
                ? 'Loading…'
                : candidates.length
                  ? 'Type or select a declare no.'
                  : 'No shipment with THC left to bill'
            }
            disabled={!candidates.length}
            value={text}
            onChange={(e) => pick(e.target.value)}
            aria-invalid={!!typed && !partial}
          />
          <datalist id="ag-decls">
            {candidates.map((c) => (
              <option key={c.declarationId ?? c.shipmentId} value={agencyLabel(c)}>
                {agencyDetail(c)}
              </option>
            ))}
          </datalist>
          {picked ? (
            <p className={ui.dialogSub}>{agencyDetail(picked)}</p>
          ) : typed && !partial ? (
            <FieldError
              message={
                "No shipment with THC left to bill matches. Check the number, and that its THC / HBL fee isn't on a DIS or record summary already."
              }
            />
          ) : (
            typed && (
              <p className={ui.dialogSub}>Type the full declare no., or select it from the list.</p>
            )
          )}
        </div>
        <div className="form-field-group">
          <label htmlFor="ag-date">DIS date</label>
          <input
            id="ag-date"
            type="date"
            className="form-field-box"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            aria-invalid={!dateOk}
          />
          {!dateOk && <FieldError message={`Pick a date in ${monthName(month)}`} />}
        </div>
        {pending && (
          <div className="form-field-group">
            <label htmlFor="ag-declare">Estimated declare date</label>
            <input
              id="ag-declare"
              type="date"
              className="form-field-box"
              value={declareDate}
              onChange={(e) => setDeclareDate(e.target.value)}
              aria-invalid={!declareOk}
            />
            {!declareOk && (
              <FieldError
                message={
                  declareDate
                    ? `Pick a date after ${monthName(month)}`
                    : 'Enter the estimated declare date'
                }
              />
            )}
          </div>
        )}
      </div>
      <p className={ui.dialogSub} style={{ marginTop: 14 }}>
        The DIS takes its number in {monthName(month)}&apos;s order.{' '}
        {late
          ? 'It has the same shipment details; the tax invoice, DIS and debit note already made for the shipment stay as they are.'
          : "When the record summary is checked later, the THC stays off the services' DIS."}
        {pending &&
          ' No declare no. yet: the declaration is kept pending on the shipment with this estimated date; enter its number there when customs gives it.'}
      </p>
      <div className={ui.actions}>
        <button type="button" className="btn-cancel-shipment" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-create-submit"
          disabled={!picked || !dateOk || !declareOk || open.isPending}
          onClick={() => void submit()}
        >
          {open.isPending ? 'Creating…' : 'Create DIS'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * "+ From an earlier month": pick issued documents of earlier months (e.g. a tax invoice and
 * DIS forgotten in August) to bill on this month's statement. They leave their own month's.
 */
export function CarryModal({
  clientId,
  clientCode,
  month,
  onClose,
}: {
  clientId: string;
  clientCode: string;
  month: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const list = useCarryCandidates(clientId, month, true);
  const carry = useCarryDocs(clientId);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const needle = q.trim().toLowerCase();
  const matches = (g: CarryCandidate) =>
    !needle ||
    [g.declareNo, g.ref, ...g.docs.map((d) => d.number)].some((v) =>
      v?.toLowerCase().includes(needle),
    );
  const groups = (list.data ?? []).filter(matches);
  // Newest month first, its shipments under it.
  const months = [...new Set(groups.map((g) => g.fromMonth))];
  const all = (list.data ?? []).flatMap((g) => g.docs);
  // A typed (ledger) number shares its ledger entry's id with the others: keyed with its type.
  const keyOf = (d: { type: string; id: string }) => `${d.type}:${d.id}`;
  const chosen = all.filter((d) => picked.has(keyOf(d)));
  const total = chosen.reduce((t, d) => t + Number(d.total), 0);
  const toggle = (ids: string[], on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      for (const id of ids) on ? n.add(id) : n.delete(id);
      return n;
    });

  const submit = async () => {
    await carry.mutateAsync({
      month,
      docs: chosen.map((d) => ({ type: d.type, id: d.id, manual: d.manual })),
    });
    toast(
      `${chosen.length} document${chosen.length === 1 ? '' : 's'} added to the ${monthName(month)} statement.`,
    );
    onClose();
  };

  return (
    <Modal
      title="Add from an earlier month"
      sub={`${clientCode} · pick documents of earlier months to bill on the ${monthName(month)} statement. They leave their own month's statement; the documents and the Monthly Ledger stay as they are.`}
      onClose={onClose}
      width={720}
    >
      <ErrorBanner error={list.error ?? carry.error} />
      <input
        type="search"
        className="form-field-box"
        placeholder="Search tax invoice, DIS, DN, BL or declare no…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Search documents"
        style={{ width: '100%', marginBottom: 12 }}
      />
      <div className={b.carryList}>
        {list.isLoading && <div className={b.carryEmpty}>Loading…</div>}
        {!list.isLoading && !groups.length && (
          <div className={b.carryEmpty}>
            {needle ? 'Nothing matches the search.' : 'No issued documents in earlier months.'}
          </div>
        )}
        {months.map((mo) => (
          <section key={mo}>
            <div className={b.carryMonth}>{monthName(mo)}</div>
            {groups
              .filter((g) => g.fromMonth === mo)
              .map((g) => {
                const ids = g.docs.map(keyOf);
                const on = ids.filter((id) => picked.has(id)).length;
                return (
                  <div key={g.key} className={b.carryRow} data-on={on > 0 || undefined}>
                    <label className={b.carryShip}>
                      <input
                        type="checkbox"
                        checked={on === ids.length}
                        ref={(el) => {
                          if (el) el.indeterminate = on > 0 && on < ids.length;
                        }}
                        onChange={(e) => toggle(ids, e.target.checked)}
                      />
                      <span>
                        <b>{g.ref ?? g.declareNo ?? 'No shipment'}</b>
                        {g.declareNo && g.ref && <small>{g.declareNo}</small>}
                      </span>
                    </label>
                    <div className={b.carryDocs}>
                      {g.docs.map((d) => (
                        <label key={keyOf(d)} className={b.carryDoc}>
                          <input
                            type="checkbox"
                            checked={picked.has(keyOf(d))}
                            onChange={(e) => toggle([keyOf(d)], e.target.checked)}
                          />
                          <span>
                            {PACK_LABEL[d.type]} <b>{d.number}</b>
                            {d.manual && <em className={b.carryTag}>ledger</em>}
                            {d.status === 'DRAFT' && <em className={b.carryTag}>draft</em>}
                          </span>
                          <small>
                            {fmtDate(d.date)} · {fmtMoney(d.total)}
                          </small>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
          </section>
        ))}
      </div>
      <div className={ui.actions}>
        <span className={b.carryTotal}>
          {chosen.length ? `${chosen.length} selected · ${fmtMoney(total)}` : 'Nothing selected'}
        </span>
        <button type="button" className="btn-cancel-shipment" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-create-submit"
          disabled={!chosen.length || carry.isPending}
          onClick={() => void submit()}
        >
          {carry.isPending ? 'Adding…' : `Add to ${monthName(month)} statement`}
        </button>
      </div>
    </Modal>
  );
}
