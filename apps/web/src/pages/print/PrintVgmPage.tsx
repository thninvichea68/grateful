import { Fragment, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import {
  VGM_TEXT as T,
  vgmFileName,
  vgmIncomplete,
  vgmKg,
  vgmSize,
  vgmStampMm,
  type VgmContainer,
  type VgmData,
} from '@gs/shared';
import { useStampImage } from '../../features/stamps';
import { useVgm } from '../../features/vgm';
import './printFonts'; // Siemreap for the Khmer labels when Khmer OS isn't installed
import { useAutoPrint } from './useAutoPrint';
import s from './vgmPrint.module.css';

/** "8,859.00 KGS", as the sheet's number format shows it. */
const kgs = (v: number | string | null) =>
  v === null || v === ''
    ? ''
    : `${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} KGS`;
/** "2026-12-11" → "11/12/26". */
const ddmmyy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;

/**
 * Shipping Plans → an export CY/CY shipment → VGM → PDF: one A4 page per container, the form
 * twice with a cut line between, laid out like the carriers' VGM sheet (and the Excel file).
 */
export function PrintVgmPage() {
  const { id = '' } = useParams();
  const vgm = useVgm(id);
  const d = vgm.data;
  const missing = d ? vgmIncomplete(d) : null;
  const stamp = useStampImage(d?.stampId);
  // Printing waits for the stamp (a missing image prints without it).
  const stampReady = !d?.stampId || !!stamp.url || stamp.failed;

  useEffect(() => {
    if (d) document.title = vgmFileName(d);
  }, [d]);
  useAutoPrint(!!d && !missing && stampReady);

  if (vgm.isLoading) return <div className={s.page}>Loading…</div>;
  if (vgm.error || !d) return <div className={s.page}>Could not load the VGM.</div>;
  if (missing) return <div className={s.page}>{missing} first (Shipping Plans → VGM).</div>;
  return (
    <div className={s.page}>
      <div className={s.toolbar}>
        <b>
          VGM · {d.reference} · {d.containers.length} container
          {d.containers.length === 1 ? '' : 's'}
        </b>
        <button type="button" className={s.btn} onClick={() => window.close()}>
          Close
        </button>
        <button type="button" className={s.btnPrimary} onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      {d.containers.map((c) => (
        <div key={c.containerNo} className={s.sheet}>
          <Form d={d} c={c} stampUrl={stamp.url} />
          <div className={s.cut} aria-hidden>
            <span>✂</span>
          </div>
          <Form d={d} c={c} stampUrl={stamp.url} />
        </div>
      ))}
    </div>
  );
}

function Form({ d, c, stampUrl }: { d: VgmData; c: VgmContainer; stampUrl: string | null }) {
  const km = (text: string) => <div className={s.km}>{text}</div>;
  const en = (text: string) => <div className={s.en}>{text}</div>;
  const stamp = d.stamps.find((x) => x.id === d.stampId);
  const stampSize = stamp ? vgmStampMm(stamp, d.stampScale) : null;
  return (
    <table className={s.form}>
      <colgroup>
        {/* B–H of the sheet, in proportion. */}
        {[25.6, 10.7, 5.1, 20.4, 4.9, 16.7, 16.6].map((w, i) => (
          <col key={i} style={{ width: `${w}%` }} />
        ))}
      </colgroup>
      <tbody>
        <tr>
          <td colSpan={7} className={s.titleKm}>
            {T.titleKm}
          </td>
        </tr>
        <tr>
          <td colSpan={7} className={s.title}>
            {T.title}
          </td>
        </tr>

        <tr className={s.labels}>
          <td colSpan={4} className={s.left}>
            {en(T.shipper)}
          </td>
          <td colSpan={3} className={s.left}>
            {en(T.booking)}
          </td>
        </tr>
        <tr className={s.values}>
          <td colSpan={4}>{d.shipperName}</td>
          <td colSpan={3}>{d.bookingNo}</td>
        </tr>

        <tr className={s.labels}>
          <td>
            {km(T.containerKm)}
            {en(T.container)}
          </td>
          <td colSpan={2}>
            {km(T.sizeKm)}
            {en(T.size)}
          </td>
          <td colSpan={2}>
            {km(T.grossKm)}
            {en(T.gross)}
          </td>
          <td>
            {km(T.vgmKm)}
            {T.vgm.split('\n').map((line, i) => (
              <Fragment key={line}>
                {i === 0 ? en(line) : <div className={`${s.en} ${s.small}`}>{line}</div>}
              </Fragment>
            ))}
          </td>
          <td>
            {km(T.methodKm)}
            {en(T.method)}
          </td>
        </tr>
        <tr className={s.values}>
          <td>{c.containerNo}</td>
          <td colSpan={2}>{vgmSize(c.size)}</td>
          <td colSpan={2}>{kgs(c.cargoGrossKg)}</td>
          <td>{kgs(vgmKg(c))}</td>
          <td>{c.method}</td>
        </tr>

        <tr className={s.labels}>
          <td colSpan={2}>
            {km(T.vesselKm)}
            {en(T.vessel)}
          </td>
          <td colSpan={2}>
            {km(T.voyageKm)}
            {en(T.voyage)}
          </td>
          <td colSpan={2}>{en(T.seal)}</td>
          <td />
        </tr>
        <tr className={s.values}>
          <td colSpan={2}>{d.vesselName}</td>
          <td colSpan={2}>{d.voyageNo}</td>
          <td colSpan={2}>{c.linerSeal}</td>
          <td className={s.none} />
        </tr>

        <tr className={s.labels}>
          <td colSpan={2}>
            {km(T.nameKm)}
            {en(T.name)}
          </td>
          <td colSpan={3}>
            {km(T.positionKm)}
            {en(T.position)}
          </td>
          <td colSpan={2}>
            {km(T.phoneKm)}
            {en(T.phone)}
          </td>
        </tr>
        <tr className={s.values}>
          <td colSpan={2}>{d.signatoryName?.toUpperCase()}</td>
          <td colSpan={3}>{d.signatoryPosition?.toUpperCase()}</td>
          <td colSpan={2}>{d.signatoryPhone}</td>
        </tr>

        <tr className={s.labels}>
          <td colSpan={2}>{en(T.signature)}</td>
          <td colSpan={5} />
        </tr>
        <tr>
          <td colSpan={2} className={s.signature}>
            {stampUrl && stampSize && (
              <img
                src={stampUrl}
                alt=""
                style={{ width: `${stampSize.width}mm`, height: `${stampSize.height}mm` }}
              />
            )}
          </td>
          <td colSpan={5} rowSpan={3} className={s.certify}>
            {T.certifyKm.map((line) => (
              <p key={line} className={s.km}>
                {line}
              </p>
            ))}
            <p>{T.certify}</p>
          </td>
        </tr>
        <tr className={s.labels}>
          <td colSpan={2} className={s.dateLabel}>
            {T.date}
          </td>
        </tr>
        <tr className={s.values}>
          <td>{ddmmyy(d.date)}</td>
          <td className={s.none} />
        </tr>
      </tbody>
    </table>
  );
}
