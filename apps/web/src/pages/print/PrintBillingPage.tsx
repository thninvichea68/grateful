import { useEffect, type ReactNode } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  amountInWords,
  type BillingClient,
  type BillingPack,
  type BillingStatement,
  type OfficialReceipt,
  type PaymentMethod,
  type StatementKind,
} from '@gs/shared';
import { useCompany, type CompanyInfo } from '../../features/accounting';
import { useBillingPack, useReceipt } from '../../features/billing';
import {
  PACK_PARTS as PARTS,
  periodCode,
  periodRange,
  periodTitle,
  type PackPart as Part,
} from '../accounting/billingUi';
import { DebitNote, Masthead, sheetClass, TaxOrDisbursement } from './InvoicePrint';
import s from './print.module.css';
import p from './billingPrint.module.css';
import { useAutoPrint } from './useAutoPrint';

const money = (v: string | number | null | undefined) =>
  Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-09-30 → 30-Sep-26, the official receipt's and the checklist's date (as in Excel). */
const receiptDate = (iso: string) =>
  `${iso.slice(8, 10)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(2, 4)}`;
/** The receipt's payment boxes, in the Excel's order and wording. */
const RECEIPT_METHOD: Record<PaymentMethod, string> = {
  BANK_TRANSFER: 'BANK',
  CASH: 'CASH',
  CHEQUE: 'CHEQUE',
};
/** 2026-09-03 → 03-Sep-2026: the account statements' dates, always a two-digit day. */
const shortDate = (iso: string) =>
  `${iso.slice(8, 10)}-${MON[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}`;
/** 903.45 → 903.450: the statements show three decimals, as on the Excel sheets. */
const money3 = (v: string | number) =>
  Number(v).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format(new Date());

function Toolbar({ children }: { children?: ReactNode }) {
  return (
    <div className={p.toolbar}>
      {children}
      <div className={p.buttons}>
        <button type="button" className={s.btn} onClick={() => window.close()}>
          Close
        </button>
        <button type="button" className={s.btnPrimary} onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
    </div>
  );
}

/**
 * A client's month as one printable pack, replacing the Excel workbook: each shipment's tax
 * invoice, disbursement and debit note, the two account statements, the official receipts
 * and the handover checklist. Drafts are included, printed marked DRAFT; the checklist lists
 * only issued originals.
 */
export function PrintPackPage() {
  const { clientId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : '';
  // ?record=: one shipment's row (its tax invoice, DIS and DN, drafts marked DRAFT).
  const record = params.get('record') || undefined;
  const pack = useBillingPack(clientId, month, record);
  const company = useCompany();
  const asked = params.get('parts')?.split(',') ?? PARTS.map(([k]) => k);
  const on = (k: Part) => asked.includes(k);
  const toggle = (k: Part) => {
    const next = on(k) ? asked.filter((x) => x !== k) : [...asked, k];
    setParams({ month, parts: next.join(',') }, { replace: true });
  };
  useEffect(() => {
    if (pack.data)
      document.title = `${pack.data.client.code} ${periodCode(month)} — Grateful Solutions`;
  }, [pack.data, month]);
  useAutoPrint(!!pack.data && !company.isLoading);

  if (!month) return <div className={s.page}>Choose a month.</div>;
  if (pack.isLoading || company.isLoading) return <div className={s.page}>Loading…</div>;
  if (!pack.data) return <div className={s.page}>Not found.</div>;
  const d = pack.data;
  const c = company.data ?? {};
  // "receipts": every statement's receipts; "rc-INVOICE" / "rc-DEBIT_NOTE": one statement's.
  const receipts = (['INVOICE', 'DEBIT_NOTE'] as const)
    .filter((kind) => on('receipts') || asked.includes(`rc-${kind}`))
    .flatMap((kind) => statementReceipts(d, month, kind));
  const drafts = d.summary.drafts;

  const sheets: ReactNode[] = [];
  if (record) {
    const row = d.rows.find((r) => r.recordId === record);
    return (
      <div className={s.page}>
        <Toolbar />
        {d.docs.length ? (
          <div className={p.pack}>
            {d.docs.map((doc) => (
              <div className={sheetClass(doc.type, doc.date)} key={doc.id}>
                {doc.status === 'DRAFT' && <div className={s.stamp}>DRAFT</div>}
                {doc.type === 'debit-notes' ? (
                  <DebitNote d={doc} c={c} />
                ) : (
                  <TaxOrDisbursement d={doc} c={c} tax={doc.type === 'tax-invoices'} />
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className={p.hint}>
            {row ? `${row.declareNo} has no documents to print yet.` : 'Shipment not found.'}
          </div>
        )}
      </div>
    );
  }
  if (on('docs'))
    for (const doc of d.docs)
      sheets.push(
        <div className={sheetClass(doc.type, doc.date)} key={doc.id}>
          {doc.status === 'DRAFT' && <div className={s.stamp}>DRAFT</div>}
          {doc.type === 'debit-notes' ? (
            <DebitNote d={doc} c={c} />
          ) : (
            <TaxOrDisbursement d={doc} c={c} tax={doc.type === 'tax-invoices'} />
          )}
        </div>,
      );
  for (const kind of ['INVOICE', 'DEBIT_NOTE'] as const)
    if (on(`st-${kind}`) && d.statements[kind].lines.length)
      sheets.push(
        <div className={`${s.sheet} ${p.statementSheet}`} key={`st-${kind}`}>
          <StatementSheet
            client={d.client}
            month={month}
            st={d.statements[kind]}
            c={c}
            amountColumns={d.amountColumns}
          />
        </div>,
      );
  for (let i = 0; i < receipts.length; i += 2)
    sheets.push(
      <div className={`${s.sheet} ${p.receiptSheet}`} key={`or-${i}`}>
        {receipts.slice(i, i + 2).map((r) => (
          <ReceiptBlock key={r.id} r={r} c={c} />
        ))}
      </div>,
    );
  if (on('checklist'))
    sheets.push(
      <div className={`${s.sheet} ${p.checklistSheet}`} key="checklist">
        <ChecklistSheet pack={d} c={c} />
      </div>,
    );

  return (
    <div className={s.page}>
      <Toolbar>
        <div className={p.toggles}>
          {PARTS.map(([k, label]) => (
            <label key={k}>
              <input type="checkbox" checked={on(k)} onChange={() => toggle(k)} />
              {label}
            </label>
          ))}
        </div>
      </Toolbar>
      {drafts > 0 && (
        <div className={p.hint}>
          {drafts} draft{drafts === 1 ? ' is' : 's are'} in this pack marked DRAFT. Issue{' '}
          {drafts === 1 ? 'it' : 'them'} in Invoice to Clients to make the pack final.
        </div>
      )}
      {sheets.length ? (
        <div className={p.pack}>{sheets}</div>
      ) : (
        <div className={p.hint}>Nothing to print for these choices yet.</div>
      )}
    </div>
  );
}

/** One official receipt (on the top half of an A4 sheet). */
export function PrintReceiptPage() {
  const { id = '' } = useParams();
  const receipt = useReceipt(id);
  const company = useCompany();
  useEffect(() => {
    if (receipt.data) document.title = `${receipt.data.receiptNo} — Grateful Solutions`;
  }, [receipt.data]);
  useAutoPrint(!!receipt.data && !company.isLoading);
  if (receipt.isLoading || company.isLoading) return <div className={s.page}>Loading…</div>;
  if (!receipt.data) return <div className={s.page}>Receipt not found.</div>;
  return (
    <div className={s.page}>
      <Toolbar />
      <div className={`${s.sheet} ${p.receiptSheet}`}>
        <ReceiptBlock r={receipt.data} c={company.data ?? {}} />
      </div>
    </div>
  );
}

/**
 * A statement's headings, as on the Excel ST-INV (mixed case) and STA-DN (capitals). With
 * amount columns (JR) the invoice statement's Currency and Amount become the tax invoice's
 * amount, the disbursement's and their total.
 */
export function statementHeads(kind: StatementKind, amountColumns = false): string[] {
  if (kind === 'DEBIT_NOTE') return ['NO:', 'DATE', 'DN NUMBER', 'REF NO:', 'CURRENCY', 'AMOUNT'];
  // JR's layout is headed in capitals throughout, the disbursement column "DIS NUMBER".
  if (amountColumns)
    return [
      'NO:',
      'DATE',
      'INV NUMBER',
      'DIS NUMBER',
      'REF #',
      'AMOUNT INV (USD)',
      'AMOUNT DIS (USD)',
      'TOTAL:',
    ];
  return ['No:', 'Date', 'INV Number', 'DISBURSEMENT', 'REF #', 'Currency', 'Amount'];
}

/** Account statement, laid out like the Excel ST-INV / STA-DN sheets. */
export function StatementSheet({
  client,
  month,
  st,
  c,
  amountColumns = false,
}: {
  client: BillingClient;
  month: string;
  st: BillingStatement;
  c: CompanyInfo;
  /** The invoice statement's amounts in Invoice / Dis / Total columns (JR). */
  amountColumns?: boolean;
}) {
  const inv = st.kind === 'INVOICE';
  const split = inv && amountColumns;
  // Columns before the amounts: No, Date, (INV, DIS | DN), REF.
  const before = inv ? 5 : 4;
  const heads = statementHeads(st.kind, amountColumns);
  // Cells between the balance label and the total: Currency, or the invoice and dis amounts.
  const gap = split ? 2 : 1;
  const total = (label: ReactNode, value: string, cls?: string) => (
    <tr className={cls}>
      <td />
      <td colSpan={before - 1}>{label}</td>
      {gap > 1 && <td colSpan={gap - 1} />}
      {/* "USD" just before the amount: in the Currency column, or at the right of Amount Dis. */}
      <td className={split ? p.r : p.c}>USD</td>
      <td className={p.r}>{money3(value)}</td>
    </tr>
  );
  return (
    <>
      {/* Printed for checking before the documents are issued. */}
      {st.drafts > 0 && <div className={s.stamp}>DRAFT</div>}
      {/* As in the Excel: ST-INV has the invoice's letterhead, STA-DN none at all. */}
      {inv && <Masthead c={c} />}
      <div className={p.stTitle}>Account Statement</div>
      <div className={p.stPeriod}>Date: {periodRange(month)}</div>
      <div className={p.billTo}>
        <b>CUSTOMER: {(client.legalName ?? client.name).toUpperCase()}</b>
        {client.address && <>ADDRESS: {client.address.toUpperCase()}</>}
      </div>
      {/* Laid out like the Excel ST-INV / STA-DN: a boxed table, ruled heading cells, open
          rows, then the balance between a thin and a heavy rule. */}
      <table className={p.stTable}>
        <thead>
          <tr>
            {heads.map((t, i) => (
              <th key={t} className={i === before - 1 ? p.stRef : undefined}>
                {t}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {st.lines.map((l, i) => (
            <tr key={i}>
              <td className={p.c}>{i + 1}</td>
              <td className={p.c}>{shortDate(l.date)}</td>
              {inv ? (
                <>
                  {/* A shipment billed on its disbursement only has no tax invoice: "NON". */}
                  <td className={p.c}>{l.invNo || 'NON'}</td>
                  <td className={p.c}>{l.disNo ?? ''}</td>
                </>
              ) : (
                <td className={p.c}>{l.dnNo}</td>
              )}
              <td className={`${p.c} ${p.stRef}`}>{l.ref ?? 'NON'}</td>
              {split ? (
                <>
                  <td className={p.r}>{l.invAmount ? money3(l.invAmount) : '-'}</td>
                  <td className={p.r}>{l.disAmount ? money3(l.disAmount) : '-'}</td>
                </>
              ) : (
                <td className={p.c}>USD</td>
              )}
              <td className={p.r}>{money3(l.amount)}</td>
            </tr>
          ))}
          <tr className={p.stGap}>
            <td colSpan={before + gap + 1} />
          </tr>
          {total(
            <>
              BALANCE AS <span className={p.stPeriodCode}>{periodCode(month)}</span>
            </>,
            st.total,
            p.balanceRow,
          )}
        </tbody>
      </table>
    </>
  );
}

/** A receipt not recorded yet: printed in advance for a statement's balance, filled in by hand. */
export type ReceiptView = Omit<OfficialReceipt, 'paymentMethod'> & {
  paymentMethod: OfficialReceipt['paymentMethod'] | null;
  /** True for the advance copy: no number, method or signer yet. */
  pending?: boolean;
  /** Its statement still has drafts: printed marked DRAFT. */
  draft?: boolean;
};

/** The month's last day (2026-09 → 2026-09-30), the date on the Excel's OR-INV sheet. */
const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, '0')}`;
};

/**
 * A statement's receipts: those recorded (not void), then — while something is still due —
 * one for the balance, so it can be printed and handed over before the client pays.
 */
export function statementReceipts(
  d: BillingPack,
  month: string,
  kind: StatementKind,
): ReceiptView[] {
  const st = d.statements[kind];
  const draft = st.drafts > 0;
  const list: ReceiptView[] = st.receipts
    .filter((r) => r.status === 'ISSUED')
    .sort((a, b) => a.receiptNo.localeCompare(b.receiptNo))
    .map((r) => ({ ...r, draft }));
  if (Number(st.balance) > 0)
    list.push({
      id: `pending-${kind}`,
      receiptNo: '',
      clientId: d.client.id,
      clientCode: d.client.code,
      clientName: d.client.name,
      receivedFrom: (d.client.legalName ?? d.client.name).toUpperCase(),
      month,
      kind,
      receiptDate: monthEnd(month),
      amount: st.balance,
      paymentMethod: null,
      paymentRef: null,
      note: null,
      status: 'DRAFT',
      createdByName: null,
      createdAt: '',
      pending: true,
      draft,
    });
  return list;
}

/**
 * Official receipt (A5 landscape), like the Excel OR-INV sheet, amount in words generated.
 * As on that sheet, the debit-note receipt has no letterhead (logo and company details).
 */
export function ReceiptBlock({ r, c }: { r: ReceiptView; c: CompanyInfo }) {
  // As on the Excel OR-INV sheet: the invoices receipt has the letterhead, the DN one none.
  const letterhead = r.kind !== 'DEBIT_NOTE';
  return (
    <div className={p.receipt}>
      {r.status === 'VOID' ? (
        <div className={p.void}>CANCELLED</div>
      ) : (
        r.draft && <div className={p.void}>DRAFT</div>
      )}
      {letterhead && <Masthead c={c} compact />}
      <div className={p.rcTitle}>OFFICIAL RECEIPT</div>
      <div className={p.rcGrid}>
        <span className={p.rcLabel}>Received from</span>
        <span className={p.rcField}>
          <b>{r.receivedFrom}</b>
        </span>
        <span className={p.rcSide}>
          <span>Date:</span>
          <span className={p.rcField}>{receiptDate(r.receiptDate)}</span>
        </span>

        <span className={p.rcLabel}>Amount</span>
        <span className={`${p.rcField} ${p.rcAmount}`}>
          <b>$</b>
          <b>{money(r.amount)}</b>
        </span>

        <span className={p.rcLabel}>Amount in word</span>
        <span className={`${p.rcField} ${p.rcWide}`}>{amountInWords(r.amount)}</span>

        <span className={p.rcLabel}>Received for</span>
        <span className={`${p.rcField} ${p.rcShort}`}>
          {periodCode(r.month)}
          {r.note ? ` · ${r.note}` : ''}
        </span>

        <span className={p.rcLabel}>Payment Method</span>
        <span className={`${p.rcField} ${p.rcMethods}`}>
          {(Object.keys(RECEIPT_METHOD) as PaymentMethod[]).map((m) => (
            <span key={m}>
              <span className={p.box}>{r.paymentMethod === m ? '✓' : ''}</span>
              {RECEIPT_METHOD[m]}
            </span>
          ))}
          {r.paymentRef && <span>REF: {r.paymentRef}</span>}
        </span>
      </div>
      <div className={p.rcRule} />
      <div className={p.rcSign}>
        <div>Received by:</div>
        <div className={p.rcSignedBold}>Authorized Signature</div>
      </div>
      {/* No letterhead on the DN receipt: the same height is kept under it, so its signing
          space is the same as the invoices receipt's. */}
      {!letterhead && (
        <div className={p.rcSpacer} aria-hidden>
          <Masthead c={c} compact />
        </div>
      )}
    </div>
  );
}

/** Shown where a document has no declaration, bill of lading or declare date. */
const NON = 'NON';

/**
 * The checklist's rows (sheet and Excel), one per set of originals. A shipment's documents are
 * one set, named by its tax invoice, else its disbursement, else its debit note; then the
 * issued documents tied to no shipment. DATE is the customs declare date. Statements and receipts are not listed.
 */
export function checklistRows(pack: BillingPack) {
  const issued = (list: { number: string | null; status: string }[]) =>
    list.filter((x) => x.status === 'ISSUED').map((x) => x.number ?? '');
  const rows: { doc: string; declare: string; date: string }[] = [];
  for (const r of pack.rows) {
    const set = [r.docs['tax-invoices'], r.docs.disbursements, r.docs['debit-notes']]
      .map(issued)
      .find((nos) => nos.length);
    if (set)
      rows.push({
        doc: set.join(' · '),
        declare: r.declareNo || r.hbl || NON,
        date: r.declareNo ? r.declareDate : NON, // only an estimate until customs numbers it
      });
  }
  for (const o of pack.others.filter((x) => x.status === 'ISSUED')) {
    // One typed with a bill of lading is for a shipment; a monthly fee has none.
    const doc = pack.docs.find((d) => d.id === o.id);
    rows.push({
      doc: o.number ?? '',
      declare: doc?.header.hbl || NON,
      date: doc?.declared?.date ?? NON,
    });
  }
  return rows;
}

/** "10 SETS". */
const sets = (n: number) => `${n} ${n === 1 ? 'SET' : 'SETS'}`;

/**
 * "IMPORT & EXPORT SHIPMENT CHECKLIST": the originals handed to the client, to sign for. Its
 * month is the one it is handed over in (the November documents go out in December).
 */
export function ChecklistSheet({ pack, c }: { pack: BillingPack; c: CompanyInfo }) {
  const rows = checklistRows(pack);
  const clientName = (pack.client.legalName ?? pack.client.name).toUpperCase();
  return (
    <div className={p.checklist}>
      <div className={p.clFrom}>
        <span>FROM:</span>
        <b>{c.nameEn}</b>
      </div>
      <div className={p.clTo}>
        <span>TO:</span>
        <b>{clientName}</b>
      </div>
      <div className={p.clSubject}>
        <span>SUBJECT:</span>
        <b>IMPORT &amp; EXPORT SHIPMENT CHECKLIST</b>
        <b className={p.clMonth}>{periodTitle(today())}</b>
      </div>
      <table className={p.clTable}>
        <colgroup>
          <col style={{ width: '9.9%' }} />
          <col style={{ width: '36.2%' }} />
          <col style={{ width: '18%' }} />
          <col style={{ width: '15.3%' }} />
          <col style={{ width: '20.6%' }} />
        </colgroup>
        <thead>
          <tr>
            <th>NO.</th>
            <th>DOCUMENT NO.</th>
            <th>DECLARE / BL NO.</th>
            <th>DATE</th>
            <th>REMARK</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{r.doc}</td>
              <td>{r.declare}</td>
              <td>{r.date === NON ? NON : receiptDate(r.date)}</td>
              <td>ORIGINAL</td>
            </tr>
          ))}
          <tr className={p.clTotal}>
            <td>TOTAL:</td>
            <td>{sets(rows.length)}</td>
            <td />
            <td />
            <td />
          </tr>
        </tbody>
      </table>
      <div className={p.clSigns}>
        <div>
          <b>PREPARED BY: {c.nameEn}</b>
          <div>NAME:</div>
          <div>DATE:</div>
          <div className={p.clSignature}>PREPARER&apos;S SIGNATURE</div>
        </div>
        <div>
          <b>RECEIVED BY: {clientName}</b>
          <div>NAME:</div>
          <div>DATE:</div>
          <div className={p.clSignature}>RECEIVER&apos;S SIGNATURE</div>
        </div>
      </div>
    </div>
  );
}
