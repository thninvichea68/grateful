import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NavLink } from 'react-router-dom';
import type { BillingStage } from '@gs/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ui } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { icons } from '../../layout/icons';
import { printInPlace } from '../../lib/printInPlace';
import { monthName, PACK_PARTS, shiftMonth, STAGE, type PackPart } from './billingUi';
import b from './Billing.module.css';

/** Client Billing's sections: the month overview and the document and receipt registers. */
const SECTIONS = [
  { to: '/accounting/billing', label: 'Clients', icon: icons.clients, end: true },
  { to: '/accounting/tax-invoices', label: 'Tax Invoices', icon: icons.tax },
  { to: '/accounting/disbursements', label: 'Disbursements', icon: icons.documents },
  { to: '/accounting/debit-notes', label: 'Debit Notes', icon: icons.creditnote },
  { to: '/accounting/receipts', label: 'Receipts', icon: icons.cash },
];
export const BILLING_SECTION_PATHS = SECTIONS.map((s) => s.to);

export function BillingSections({ className }: { className?: string }) {
  return (
    <nav aria-label="Invoice to Clients sections" className={`${b.sections} ${className ?? ''}`}>
      {SECTIONS.map((s) => (
        <NavLink
          key={s.to}
          to={s.to}
          end={s.end}
          className={({ isActive }) => `${b.section}${isActive ? ` ${b.sectionOn}` : ''}`}
        >
          {s.icon({ width: 15, height: 15 })}
          {s.label}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * "Print month pack": pick the parts, then the print dialog opens on this page (no new tab).
 * With `record`, one shipment row's documents instead: no parts to pick, the same two outputs,
 * and `onPreview` adds "Preview" (the three documents side by side) above them.
 */
/** One document in a row's menu. */
export interface PackDoc {
  key: string;
  /** "Tax invoice", "Disbursement", "Debit note". */
  type: string;
  number: string;
  /** Left off the month statement; undefined = no statement switch. */
  excluded?: boolean;
  onRevise?: () => void;
  onToggleStatement?: () => void;
  onDelete?: () => void;
}

export function PackPrintMenu({
  clientId,
  month,
  record,
  className,
  title,
  onPreview,
  docs,
  actions,
  children,
}: {
  clientId: string;
  month: string;
  record?: { id: string; label: string };
  className?: string;
  title?: string;
  onPreview?: () => void;
  /** The row's documents, one block each: Revise, Delete and the statement switch. */
  docs?: PackDoc[];
  /** More row actions, listed last. */
  actions?: { label: string; title?: string; danger?: boolean; onClick: () => void }[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [parts, setParts] = useState<PackPart[]>(PACK_PARTS.map(([k]) => k));
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // A row's menu sits in a scrolling table, so it is placed fixed under its button and
  // portalled to <body>: the page's animated wrapper would otherwise offset a fixed box.
  const [at, setAt] = useState<CSSProperties>();
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (
        e instanceof KeyboardEvent
          ? e.key === 'Escape'
          : !box.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node)
      )
        setOpen(false);
    };
    const shut = () => setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    if (record) {
      window.addEventListener('scroll', shut, true);
      window.addEventListener('resize', shut);
    }
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
      window.removeEventListener('scroll', shut, true);
      window.removeEventListener('resize', shut);
    };
  }, [open, record]);
  const toggleOpen = () => {
    if (record && !open && box.current) {
      const r = box.current.getBoundingClientRect();
      setAt({ position: 'fixed', top: r.bottom + 6, right: window.innerWidth - r.right });
    }
    setOpen((o) => !o);
  };
  const toggle = (k: PackPart) =>
    setParts((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const print = () => {
    setOpen(false);
    printInPlace(
      record
        ? `/print/billing/${clientId}?month=${month}&record=${record.id}`
        : `/print/billing/${clientId}?month=${month}&parts=${parts.join(',')}`,
    );
  };
  const [exporting, setExporting] = useState(false);
  const { user } = useAuth();
  const toast = useToast();
  const excel = async () => {
    setExporting(true);
    try {
      const { exportPackExcel } = await import('./packExport');
      await exportPackExcel({ clientId, month, parts, preparedBy: user?.fullName ?? '', record });
      setOpen(false);
    } catch (e) {
      toast(e instanceof Error && e.message.startsWith('Nothing') ? e.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  };
  const menu = (
    <div
      ref={panel}
      className={`${b.packPanel}${record ? ` ${b.rowPanel}` : ''}`}
      style={at}
      role="dialog"
      aria-label={record ? `Print ${record.label}` : 'Print month pack'}
    >
      {record ? (
        <>
          <div className={b.rowHead}>
            <span className={b.rowHeadName}>{record.label}</span>
            <span className={b.packTitle}>Tax invoice, DIS &amp; DN</span>
          </div>
          <button
            type="button"
            className={`new-shipment-btn ${b.packGo}`}
            disabled={!parts.length}
            onClick={print}
          >
            {icons.printer({ width: 15, height: 15 })}
            Print / Save as PDF
          </button>
          <div className={b.packPair}>
            {onPreview && (
              <button
                type="button"
                className={`filter-btn ${b.packGo}`}
                onClick={() => {
                  setOpen(false);
                  onPreview();
                }}
              >
                {icons.eye({ width: 15, height: 15 })}
                Preview
              </button>
            )}
            <button
              type="button"
              className={`filter-btn ${b.packGo}`}
              disabled={!parts.length || exporting}
              onClick={() => void excel()}
            >
              {icons.download({ width: 15, height: 15 })}
              {exporting ? 'Exporting…' : 'Excel'}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className={b.packTitle}>Include</div>
          {PACK_PARTS.map(([k, label]) => (
            <label key={k} className={b.packOption}>
              <input type="checkbox" checked={parts.includes(k)} onChange={() => toggle(k)} />
              {label}
            </label>
          ))}
          <button
            type="button"
            className={`new-shipment-btn ${b.packGo}`}
            disabled={!parts.length}
            onClick={print}
          >
            Print / Save as PDF
          </button>
          {/* The same parts as one workbook, sheet for sheet like the monthly Excel. */}
          <button
            type="button"
            className={`filter-btn ${b.packGo}`}
            disabled={!parts.length || exporting}
            onClick={() => void excel()}
          >
            {exporting ? 'Exporting…' : 'Export Excel'}
          </button>
        </>
      )}
      {!!docs?.length && (
        <>
          <div className={b.packSection}>Documents</div>
          {docs.map((d) => (
            <div key={d.key} className={b.packDoc}>
              <div className={b.packDocHead}>
                <div className={b.packDocName}>
                  <span>{d.type}</span>
                  <b>{d.number}</b>
                </div>
                {d.onRevise && (
                  <button
                    type="button"
                    className={b.packIcon}
                    title={`Revise ${d.type} ${d.number}: change its amounts or details`}
                    aria-label={`Revise ${d.type} ${d.number}`}
                    onClick={() => {
                      setOpen(false);
                      d.onRevise!();
                    }}
                  >
                    {icons.edit({ width: 15, height: 15 })}
                  </button>
                )}
                {d.onDelete && (
                  <button
                    type="button"
                    className={b.packIcon}
                    data-danger
                    title={`Delete ${d.type} ${d.number}; the row's other documents stay`}
                    aria-label={`Delete ${d.type} ${d.number}`}
                    onClick={() => {
                      setOpen(false);
                      d.onDelete!();
                    }}
                  >
                    {icons.trash({ width: 15, height: 15 })}
                  </button>
                )}
              </div>
              {d.onToggleStatement && (
                <label
                  className={`${b.stmtSwitch} ${b.stmtSwitchSmall}`}
                  title={
                    d.excluded
                      ? 'Not on the month statement. Switch on to include it.'
                      : 'On the month statement. Switch off to leave it out; it stays issued and in the Monthly Ledger.'
                  }
                >
                  <input
                    type="checkbox"
                    role="switch"
                    checked={!d.excluded}
                    onChange={() => {
                      setOpen(false);
                      d.onToggleStatement!();
                    }}
                  />
                  <span className={b.stmtTrack} aria-hidden />
                  <span>{d.excluded ? 'Not on statement' : 'On statement'}</span>
                </label>
              )}
            </div>
          ))}
        </>
      )}
      {!!actions?.length && record && <div className={b.packSection}>More</div>}
      {actions?.map((a) => (
        <button
          key={a.label}
          type="button"
          className={`filter-btn ${b.packGo}`}
          title={a.title}
          data-danger={a.danger || undefined}
          onClick={() => {
            setOpen(false);
            a.onClick();
          }}
        >
          {a.label}
        </button>
      ))}
    </div>
  );
  return (
    <div className={b.packMenu} ref={box}>
      <button
        type="button"
        className={className}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={title}
        onClick={toggleOpen}
      >
        {children}
      </button>
      {open && (record ? createPortal(menu, document.body) : menu)}
    </div>
  );
}

/** ‹ [month] › — one click to the month before or after. */
export function MonthStepper({
  month,
  onChange,
}: {
  month: string;
  onChange: (month: string) => void;
}) {
  return (
    <div className={b.stepper}>
      <button
        type="button"
        className={b.stepBtn}
        onClick={() => onChange(shiftMonth(month, -1))}
        aria-label={`Previous month (${monthName(shiftMonth(month, -1))})`}
        title={monthName(shiftMonth(month, -1))}
      >
        ‹
      </button>
      <input
        type="month"
        className={`${ui.input} ${b.monthInput}`}
        value={month}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        aria-label="Month"
      />
      <button
        type="button"
        className={b.stepBtn}
        onClick={() => onChange(shiftMonth(month, 1))}
        aria-label={`Next month (${monthName(shiftMonth(month, 1))})`}
        title={monthName(shiftMonth(month, 1))}
      >
        ›
      </button>
    </div>
  );
}

export function StagePill({ stage }: { stage: BillingStage }) {
  const s = STAGE[stage];
  return (
    <span
      className={`status-tag ${s.tone === 'neutral' ? b.neutral : s.tone}`}
      title={s.hint}
      style={{ whiteSpace: 'nowrap' }}
    >
      {s.label}
    </span>
  );
}
