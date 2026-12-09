import {
  billingUnit,
  containerUnit,
  invoiceBank,
  taxInvoiceLabels,
  DEFAULT_VAT_PERCENT,
  type BillingDoc,
  type BillingDocType,
} from '@gs/shared';
import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import { khmerAddressLine, type CompanyInfo } from '../../features/accounting';
import './printFonts';
import s from './print.module.css';
import p from './invoicePrint.module.css';

/*
 * Tax invoice, disbursement and debit note laid out exactly like the accounting engine
 * (accounting-engine.html → #paper-tax, #paper-dis, #paper-dn), filled from the document.
 */

const h = (d: BillingDoc, k: string) => d.header[k] ?? '';

/** An address may take two lines, but "PHNOM PENH" is never split between them. */
const keepCity = (a: string) => a.replace(/PHNOM\s+PENH/gi, (m) => m.replace(/\s+/, '\u00a0'));

/**
 * A header line that never wraps (a customer name ending "ឯ.ក"): when it is too long for its
 * column, its text steps down in size until it fits.
 * The sizes inside scale with --fit (see invoicePrint.module.css .fitLine).
 */
function FitLine({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let live = true;
    const fit = () => {
      if (!live) return;
      let f = 1;
      el.style.setProperty('--fit', '1');
      while (el.scrollWidth > el.clientWidth + 0.5 && f > 0.6) {
        f = Math.round((f - 0.02) * 100) / 100;
        el.style.setProperty('--fit', String(f));
      }
    };
    fit();
    // The Khmer fonts may still be loading: measure again once they are in.
    void document.fonts?.ready.then(fit);
    return () => {
      live = false;
    };
  });
  return (
    <div ref={ref} className={p.fitLine}>
      {children}
    </div>
  );
}
/**
 * Container no. and size as printed, in capitals: TCNU5209621 / 40HQ. LCL alone for LCL; the
 * number alone for CY (its size goes in VOLUME).
 */
const container = (d: BillingDoc) => {
  if (h(d, 'loadType') === 'LCL') return 'LCL';
  // A CY shipment's size prints as its VOLUME instead.
  const size = h(d, 'loadType') === 'FCL' ? '' : h(d, 'containerSize');
  return [h(d, 'containerNo'), size].filter(Boolean).join(' / ').toUpperCase();
};
/** QUANTITY as printed: the quantity and its unit (629 CTNS). */
const pkgs = (d: BillingDoc) => [h(d, 'pkgs'), h(d, 'pkgsUnit')].filter(Boolean).join(' ');
const money = (v: string | number | null | undefined) =>
  Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const riel = (v: string | number | null | undefined) =>
  Math.round(Number(v ?? 0)).toLocaleString('en-US');
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** 2026-06-02 → 02-JUN-2026 (tax invoice / disbursement). */
const longDate = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return y && m && d ? `${d}-${MON[Number(m) - 1]}-${y}` : iso;
};
const kgs = (v: string) => (v ? `${money(v)} KGS` : '');
const cbm = (v: string) =>
  v ? `${Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 })} CBM` : '';
/**
 * CTNR NO: …, or FLIGHT NO: … for a shipment by air: what the document's Container No. holds,
 * else the shipment's flight no.
 */
/** The house bill's label: HAWB (house air waybill) by air, else HBL. */
const blLabel = (d: BillingDoc) => (h(d, 'transportMode') === 'AIR' ? 'HAWB' : 'HBL');
const ctnrLine = (d: BillingDoc) =>
  h(d, 'transportMode') === 'AIR'
    ? `FLIGHT NO: ${(h(d, 'containerNo') || h(d, 'flightNo')).toUpperCase()}`
    : `CTNR NO: ${container(d)}`;
/** The VOLUME line: "NON" by air (no CBM), the container size (40'HQ) for CY, else the CBM. */
const volume = (d: BillingDoc) => {
  if (h(d, 'transportMode') === 'AIR') return 'NON';
  // CY: the container size (40'HQ), not the CBM.
  if (h(d, 'loadType') === 'FCL' && h(d, 'containerSize'))
    return containerUnit(h(d, 'containerSize'));
  return cbm(h(d, 'volumeCbm'));
};
/** A label and its value. */
type Pair = [ReactNode, ReactNode];

/** The shipment's details on the right: weight, volume, container / flight, ports. */
const shipRight = (d: BillingDoc): Pair[] => {
  const air = h(d, 'transportMode') === 'AIR';
  return [
    ['GROSS WEIGHT', kgs(h(d, 'grossWeightKg'))],
    ['VOLUME', volume(d)],
    [
      air ? 'FLIGHT NO' : 'CTNR NO',
      air ? (h(d, 'containerNo') || h(d, 'flightNo')).toUpperCase() : container(d),
    ],
    ['POL', h(d, 'pol').toUpperCase()],
    ['POD', h(d, 'pod').toUpperCase()],
  ];
};
const shipLeft = (d: BillingDoc): Pair[] => [
  ['SHIPPER', h(d, 'shipper')],
  ['CONSIGNEE', h(d, 'consignee')],
  [blLabel(d), h(d, 'hbl')],
  ['QUANTITY', pkgs(d)],
];

/**
 * The header of the November 2026 layout, one grid of four columns (left label, left value,
 * right label, right value), so a line on the right always sits on the same row as its partner
 * on the left (GROSS WEIGHT beside VATTIN, VOLUME beside SHIPPER…) and every value on a side
 * starts at the same point. `customer` fills the top left beside the number and date; `pairs`
 * are the rows under it: the left side is a label : value pair or a whole line (VATTIN).
 */
function HeaderGrid({
  customer,
  top,
  pairs,
}: {
  customer: ReactNode;
  top: Pair[];
  pairs: { left?: Pair | ReactNode; right?: Pair }[];
}) {
  const first = top.length + 2;
  return (
    <div className={p.hdr} style={{ gridTemplateRows: `repeat(${top.length}, auto) 1fr` }}>
      <div className={p.hdrCustomer} style={{ gridRow: `1 / ${first}` }}>
        {customer}
      </div>
      {top.map(([k, v], i) => (
        <Fragment key={`t${i}`}>
          <div className={`${p.hk} ${p.hkRight}`} style={{ gridRow: i + 1 }}>
            {k}
          </div>
          <div className={p.hv} style={{ gridRow: i + 1, gridColumn: 4 }}>
            {v}
          </div>
        </Fragment>
      ))}
      {pairs.map(({ left, right }, i) => {
        const row = first + i;
        return (
          <Fragment key={`p${i}`}>
            {Array.isArray(left) ? (
              <>
                <div className={p.hk} style={{ gridRow: row, gridColumn: 1 }}>
                  {left[0]}
                </div>
                <div className={p.hv} style={{ gridRow: row, gridColumn: 2 }}>
                  {left[1]}
                </div>
              </>
            ) : left ? (
              <div className={p.hLine} style={{ gridRow: row }}>
                {left}
              </div>
            ) : null}
            {right && (
              <>
                <div className={`${p.hk} ${p.hkRight}`} style={{ gridRow: row }}>
                  {right[0]}
                </div>
                <div className={p.hv} style={{ gridRow: row, gridColumn: 4 }}>
                  {right[1]}
                </div>
              </>
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

/** 1 → "1", 3.3 → "3.3" (the debit note's Q'TY column). */
const plain = (v: string | number) =>
  Number(v).toLocaleString('en-US', { maximumFractionDigits: 3 });

/**
 * The newer layout (even margins, details as label : value columns, left-aligned) is switched
 * off: every document prints in the old layout, whatever its date (rolled back 2026-11-27).
 * To bring it back for documents dated from a day, set LAYOUT_2_FROM to that 'YYYY-MM-DD'.
 */
export const LAYOUT_2_FROM = null as string | null;
export const isLayout2 = (date: string | null | undefined) =>
  !!LAYOUT_2_FROM && !!date && date >= LAYOUT_2_FROM;

/** The sheet's class: these three use the engine's own paper (padding and fonts). */
export function sheetClass(type: BillingDocType, date?: string | null): string {
  const two = isLayout2(date) ? ` ${p.sheet2}` : '';
  if (type === 'tax-invoices' || type === 'disbursements')
    return `${s.sheet} ${p.sheetInvoice}${two}`;
  if (type === 'debit-notes') return `${s.sheet} ${p.sheetDn}${two}`;
  // Credit notes and record summaries: narrow side margins.
  return `${s.sheet} ${p.sheetNarrow}`;
}

/** Column widths shared by the line table and the totals under it. */
const COLS = [32, null, 55, 48, 70, 75, 65, 75] as const;
const ColGroup = () => (
  <colgroup>
    {COLS.map((w, i) => (
      <col key={i} style={w ? { width: w } : undefined} />
    ))}
  </colgroup>
);

/**
 * The letterhead: the logo on the left and, centred, the company name in Khmer and English,
 * VATTIN, address and phone (tax invoice, disbursement, invoices account statement).
 * `compact` — the official receipt's: only the English name and VATTIN.
 */
export function Masthead({ c, compact = false }: { c: CompanyInfo; compact?: boolean }) {
  if (compact)
    return (
      <div className={`${p.masthead} ${p.mastheadCompact}`}>
        <div className={p.logo}>
          <img src="/logo.png" alt="" />
        </div>
        <div className={p.companyEn}>{c.nameEn}</div>
        <div className={p.vattin}>( VATTIN ) : {c.vattin}</div>
      </div>
    );
  return (
    <div className={p.masthead}>
      <div className={p.logo}>
        <img src="/logo.png" alt="" />
      </div>
      <div className={p.companyKm}>{c.nameKm}</div>
      <div className={p.companyEn}>{c.nameEn}</div>
      <div className={p.vattin}>លេខអត្តសញ្ញាណកម្ម អតប (VATTIN) : {c.vattin}</div>
      <div className={p.address}>
        {khmerAddressLine(c.addressKm)}
        <br />
        លេខទូរស័ព្ទ: {c.phone}
      </div>
    </div>
  );
}

export function TaxOrDisbursement({ d, c, tax }: { d: BillingDoc; c: CompanyInfo; tax: boolean }) {
  // The invoice's own VAT percent (kept with it; Settings → Tax Management sets new ones), or
  // the tax it was given instead (ពន្ធកាត់ទុក 15%…).
  const taxLbl = taxInvoiceLabels(d.header.vatRate ?? DEFAULT_VAT_PERCENT, d.header);
  // Only the account chosen in Settings → Company is printed.
  const bank = invoiceBank(c);
  return (
    <>
      <Masthead c={c} />

      <div className={p.titleBlock}>
        <div className={p.titleKm}>{tax ? 'វិក្កយបត្រអាករ' : 'វិក្កយបត្របង់ជំនួស'}</div>
        <div className={p.titleEn}>{tax ? 'TAX INVOICE' : 'DISBURSEMENT'}</div>
      </div>

      {isLayout2(d.date) ? (
        <HeaderGrid
          customer={
            <>
              <FitLine>
                <span className={p.lblMuol}>ឈ្មោះអតិថិជន</span>
                <span className={p.custLbl}> / Customer:</span>
                <span className={p.custKm}>{h(d, 'customerNameKm')}</span>
              </FitLine>
              <div className={p.custEn}>{h(d, 'customerNameEn')}</div>
              <div>
                <span className={p.metaLbl}>អាស័យដ្ឋាន / Address:</span>{' '}
                <span className={p.metaVal}>{keepCity(h(d, 'customerAddress'))}</span>
              </div>
            </>
          }
          top={[
            [
              tax ? 'លេខវិក្កយបត្រ / Invoice No' : 'លេខវិក្កយបត្រ / DIS-No',
              <b key="n">{d.number}</b>,
            ],
            [tax ? 'កាលបរិច្ឆេទ / Invoice Date' : 'កាលបរិច្ឆេទ / DIS-Date', longDate(d.date)],
          ]}
          // GROSS WEIGHT on the VATTIN line, then each shipment line beside its partner;
          // the exchange rate on the line under QUANTITY.
          pairs={(() => {
            const left = shipLeft(d);
            const right = shipRight(d);
            return [
              {
                left: (
                  <>
                    <span className={p.metaLbl}>លេខ អតប (VATTIN) :</span>{' '}
                    <span className={p.metaVal}>{h(d, 'customerVattin')}</span>
                  </>
                ),
                right: right[0],
              },
              ...left.map((l, i) => ({ left: l, right: right[i + 1] })),
              { right: ['Exchange Rate', `1 USD = ${riel(h(d, 'exchangeRate'))} KHR`] as Pair },
            ];
          })()}
        />
      ) : (
        <div className={p.meta}>
          <div>
            <FitLine>
              <span className={p.lblMuol}>ឈ្មោះអតិថិជន</span>
              <span className={p.custLbl}> / Customer:</span>
              <span className={p.custKm}>{h(d, 'customerNameKm')}</span>
            </FitLine>
            <div className={p.custEn}>{h(d, 'customerNameEn')}</div>
            <div>
              <span className={p.metaLbl}>អាស័យដ្ឋាន / Address:</span>{' '}
              <span className={p.metaVal}>{keepCity(h(d, 'customerAddress'))}</span>
            </div>
            <div style={{ marginTop: 4 }}>
              <span className={p.metaLbl}>លេខ អតប (VATTIN) :</span>{' '}
              <span className={p.metaVal}>{h(d, 'customerVattin')}</span>
            </div>
            <div className={p.ship}>SHIPPER: {h(d, 'shipper')}</div>
            <div className={p.ship}>CONSIGNEE: {h(d, 'consignee')}</div>
            <div className={p.ship}>
              {blLabel(d)}: {h(d, 'hbl')}
            </div>
            <div className={p.ship}>QUANTITY: {pkgs(d)}</div>
          </div>
          <div className={p.metaRight}>
            {/* Labels in one column, so the number and the date start at the same place. */}
            <div className={p.noDate}>
              <span className={p.metaLbl}>
                {tax ? 'លេខវិក្កយបត្រ / Invoice No:' : 'លេខវិក្កយបត្រ / DIS-No:'}
              </span>
              <span className={p.metaVal}>{d.number}</span>
              <span className={p.metaLbl}>
                {tax ? 'កាលបរិច្ឆេទ / Invoice Date:' : 'កាលបរិច្ឆេទ / DIS-Date:'}
              </span>
              <span className={p.metaVal}>{longDate(d.date)}</span>
            </div>
            <div className={`${p.ship} ${p.shipGap}`}>
              GROSS WEIGHT: {kgs(h(d, 'grossWeightKg'))}
            </div>
            <div className={p.ship}>VOLUME: {volume(d)}</div>
            <div className={p.ship}>{ctnrLine(d)}</div>
            <div className={p.ship}>POL: {h(d, 'pol').toUpperCase()}</div>
            <div className={p.ship}>POD: {h(d, 'pod').toUpperCase()}</div>
            <div className={p.ship}>EXCHANGE RATE: 1 USD = {riel(h(d, 'exchangeRate'))} KHR</div>
          </div>
        </div>
      )}

      <table className={p.lines}>
        <ColGroup />
        <thead>
          <tr>
            <th>
              ល.រ
              <br />
              No
            </th>
            <th>
              បរិយាយមុខទំនិញ
              <br />
              Description
            </th>
            <th>
              បរិមាណ
              <br />
              Quantity
            </th>
            <th>
              ឯកតា
              <br />
              Unit
            </th>
            {/* Money columns, headings included, are right-aligned like their figures. */}
            <th className={p.r}>
              <span className={p.thStack}>
                ថ្លៃឯកតា
                <br />
                Unit Price
              </span>
            </th>
            <th className={p.r}>
              <span className={p.thStack}>
                សរុប
                <br />
                Sub Total
              </span>
            </th>
            <th className={p.r}>
              <span className={p.thStack}>
                {tax ? taxLbl.columnKm : 'អាករ (0%)'}
                <br />
                {tax ? taxLbl.columnEn : 'VAT (0%)'}
              </span>
            </th>
            <th className={p.r}>
              <span className={p.thStack}>
                ថ្លៃទំនិញ
                <br />
                Amount
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id}>
              <td className={p.c}>{l.lineNo}</td>
              <td>{l.description}</td>
              <td className={p.c}>{money(l.qty)}</td>
              <td className={p.c}>{billingUnit(l.description, l.unit)}</td>
              {/* Money right-aligned, as in Excel, so it lines up with the totals below. */}
              <td className={p.r}>{money(l.unitPrice)}</td>
              <td className={p.r}>{money(l.subtotal)}</td>
              <td className={p.r}>{tax ? money(l.vat) : '-'}</td>
              <td className={`${p.r} ${p.strong}`}>{money(tax ? l.amount : l.subtotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <table className={p.totals}>
        <ColGroup />
        <tbody>
          {tax ? (
            <>
              <TaxTotal label="សរុប SUB TOTAL" khr={d.totals.subtotalKhr} usd={d.totals.subtotal} />
              <TaxTotal label={taxLbl.total} khr={d.totals.vatKhr} usd={d.totals.vat} />
              <TaxTotal
                label="សរុបរួម GRAND TOTAL"
                khr={d.totals.totalKhr}
                usd={d.totals.total}
                strong
              />
            </>
          ) : (
            <>
              <UsdTotal label="សរុប SUB TOTAL" value={money(d.totals.total)} />
              <UsdTotal label="អាករលើតម្លៃបន្ថែម (VAT 0%)" value="-" />
              <UsdTotal label="សរុបរួម GRAND TOTAL" value={money(d.totals.total)} strong />
            </>
          )}
        </tbody>
      </table>

      <div className={p.note}>
        Note: You can make payment by cross cheque to:
        <br />
        {bank?.accountName}
        <br />
        or Deposit Cash/Cheque payment to bank as below:
        {bank && (
          <>
            <br />
            {bank.bankName}
            <br />
            AC/NAME: {bank.accountName}
            <br />
            AC/NO: {bank.accountNo}
          </>
        )}
      </div>

      <div className={p.signs}>
        <div className={p.signCol}>
          <div className={p.signRule} />
          <div className={p.signLeft}>ហត្ថលេខា និង ឈ្មោះអ្នកទិញ</div>
          <div className={p.legend}>
            សម្គាល់ច្បាប់ដើមសម្រាប់អ្នកទិញច្បាប់ចម្លងសម្រាប់អ្នកលក់
            <br />
            Note : Original invoice for customer, copies invoice for seller
          </div>
        </div>
        <div className={p.signCol}>
          <div className={p.signRule} />
          <div className={p.signRight}>ហត្ថលេខា និង ឈ្មោះអ្នកលក់</div>
        </div>
      </div>
    </>
  );
}

function TaxTotal({
  label,
  khr,
  usd,
  strong,
}: {
  label: string;
  khr: string | undefined;
  usd: string;
  strong?: boolean;
}) {
  return (
    <tr>
      <td colSpan={3} className={p.label}>
        {label}
      </td>
      <td className={p.c}>KHR</td>
      <td />
      <td className={`${p.r}${strong ? ` ${p.strong}` : ''}`}>{riel(khr)}</td>
      {/* In the VAT column: right-aligned like the VAT figures above it. */}
      <td className={p.r}>USD</td>
      <td className={`${p.r}${strong ? ` ${p.strong}` : ''}`}>{money(usd)}</td>
    </tr>
  );
}

function UsdTotal({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <tr>
      <td colSpan={6} className={p.label}>
        {label}
      </td>
      <td className={p.r}>USD</td>
      <td className={`${p.r}${strong ? ` ${p.strong}` : ''}`}>{value}</td>
    </tr>
  );
}

export function DebitNote({ d }: { d: BillingDoc; c?: CompanyInfo }) {
  // A debit note of no shipment (e.g. the monthly MIH / payroll fee) shows what it charges.
  const shipment = !!(h(d, 'hbl') || h(d, 'containerNo') || h(d, 'shipper'));
  return (
    <>
      <div className={p.dnHeadline}>DEBIT NOTE</div>
      {isLayout2(d.date) ? (
        <div className={p.dnMeta}>
          <HeaderGrid
            customer={
              <>
                <div>
                  <span className={p.custLbl}>Customer: </span>
                  <span className={p.custEn}>{h(d, 'billTo')}</span>
                </div>
                <div>
                  <span className={p.metaLbl}>Address:</span>{' '}
                  <span className={p.metaVal}>{h(d, 'address')}</span>
                </div>
              </>
            }
            top={[
              ['DN No', <b key="n">{d.number}</b>],
              ['DN Date', longDate(d.date)],
            ]}
            // No VATTIN line: GROSS WEIGHT beside SHIPPER, then each line beside its partner.
            pairs={
              shipment
                ? (() => {
                    const left = shipLeft(d);
                    const right = shipRight(d);
                    return right.map((r, i) => ({ left: left[i], right: r }));
                  })()
                : [{ left: ['CHARGE', h(d, 'reference')] as Pair }]
            }
          />
        </div>
      ) : (
        <div className={`${p.meta} ${p.dnMeta}`}>
          <div>
            <div>
              <span className={p.custLbl}>CUSTOMER: </span>
              <span className={p.custEn}>{h(d, 'billTo')}</span>
            </div>
            <div>
              <span className={p.metaLbl}>ADDRESS:</span>{' '}
              <span className={p.metaVal}>{h(d, 'address')}</span>
            </div>
            {shipment ? (
              <>
                <div className={p.ship}>SHIPPER: {h(d, 'shipper')}</div>
                <div className={p.ship}>CONSIGNEE: {h(d, 'consignee')}</div>
                <div className={p.ship}>
                  {blLabel(d)}: {h(d, 'hbl')}
                </div>
                <div className={p.ship}>QUANTITY: {pkgs(d)}</div>
              </>
            ) : (
              <div className={p.ship}>CHARGE: {h(d, 'reference')}</div>
            )}
          </div>
          <div className={p.metaRight}>
            {/* Labels in one column, so the number and the date start at the same place. */}
            <div className={p.noDate}>
              <span className={p.metaLbl}>DN NO:</span>
              <span className={p.metaVal}>{d.number}</span>
              <span className={p.metaLbl}>DN DATE:</span>
              <span className={p.metaVal}>{longDate(d.date)}</span>
            </div>
            {shipment && (
              <>
                <div className={p.ship}>GROSS WEIGHT: {kgs(h(d, 'grossWeightKg'))}</div>
                <div className={p.ship}>VOLUME: {volume(d)}</div>
                <div className={p.ship}>{ctnrLine(d)}</div>
                <div className={p.ship}>POL: {h(d, 'pol').toUpperCase()}</div>
                <div className={p.ship}>POD: {h(d, 'pod').toUpperCase()}</div>
              </>
            )}
          </div>
        </div>
      )}

      <table className={p.dnTable}>
        <thead>
          <tr>
            <th style={{ width: 28 }}>NO</th>
            <th>DESCRIPTION</th>
            <th style={{ width: 45 }}>Q&apos;TY</th>
            <th style={{ width: 55 }}>U/M</th>
            <th style={{ width: 75 }}>PRICE</th>
            <th style={{ width: 85 }}>TOTAL</th>
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id}>
              <td className={p.c}>{l.lineNo}</td>
              <td>{l.description}</td>
              <td className={p.c}>{plain(l.qty)}</td>
              <td className={p.c}>{billingUnit(l.description, l.unit)}</td>
              <td className={p.r}>{money(l.unitPrice)}</td>
              <td className={p.r}>{money(l.subtotal)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className={p.sum}>
            <td colSpan={4} className={p.r} style={{ paddingRight: 8 }}>
              GRAND TOTAL:
            </td>
            <td className={p.c}>USD</td>
            <td className={p.r} style={{ paddingRight: 8 }}>
              {money(d.totals.total)}
            </td>
          </tr>
        </tfoot>
      </table>

      <div className={p.dnFoot}>
        <div>Thank you for your supporting</div>
        <div>AUTHORIZED SIGNATURE</div>
      </div>
    </>
  );
}
