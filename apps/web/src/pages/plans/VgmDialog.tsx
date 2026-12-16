import { useEffect, useState } from 'react';
import {
  VGM_METHODS,
  vgmKg,
  vgmSize,
  type VgmData,
  type VgmInput,
  type VgmMethod,
} from '@gs/shared';
import { ErrorBanner, Modal, ui } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../auth/AuthProvider';
import { useSaveVgm, useVgm } from '../../features/vgm';
import { downloadFile } from '../../lib/files';
import { fmtNum } from '../../lib/format';
import { printInPlace } from '../../lib/printInPlace';
import { StampSizer } from './StampSizer';
import v from './VgmDialog.module.css';

interface Row {
  containerNo: string;
  size: string;
  linerSeal: string;
  cargoGrossKg: string;
  tareWeightKg: string;
  method: VgmMethod;
}
interface Draft {
  signatoryName: string;
  signatoryPosition: string;
  signatoryPhone: string;
  date: string;
  /** '' = no stamp. */
  stampId: string;
  /** % of "fits the signature box". */
  stampScale: number;
  rows: Row[];
}

const toDraft = (d: VgmData): Draft => ({
  signatoryName: d.signatoryName ?? '',
  signatoryPosition: d.signatoryPosition ?? '',
  signatoryPhone: d.signatoryPhone ?? '',
  date: d.date,
  stampId: d.stampId ?? '',
  stampScale: d.stampScale,
  rows: d.containers.map((c) => ({
    containerNo: c.containerNo,
    size: vgmSize(c.size),
    linerSeal: c.linerSeal ?? '',
    // "8859.000" → "8859": the input shows what was typed, not the stored scale.
    cargoGrossKg: c.cargoGrossKg === null ? '' : String(Number(c.cargoGrossKg)),
    tareWeightKg: c.tareWeightKg === null ? '' : String(Number(c.tareWeightKg)),
    method: c.method,
  })),
});

/**
 * An export CY/CY shipment's VGM (Verified Gross Mass): the cargo G.W. and tare of each
 * container, the method and the signatory, then the form as PDF or Excel. Downloading saves
 * first, so the files and the next VGM start from what was typed here.
 */
export function VgmDialog({
  shipmentId,
  reference,
  onClose,
}: {
  shipmentId: string;
  reference: string;
  onClose: () => void;
}) {
  const { can } = useAuth();
  const editable = can('shipments:write');
  const toast = useToast();
  const vgm = useVgm(shipmentId);
  const save = useSaveVgm(shipmentId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<'pdf' | 'excel' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Filled once, when the VGM has loaded (a refetch doesn't wipe what is being typed).
  useEffect(() => {
    if (vgm.data && !draft) setDraft(toDraft(vgm.data));
  }, [vgm.data, draft]);

  const set = <K extends keyof Draft>(k: K, value: Draft[K]) =>
    setDraft((d) => (d ? { ...d, [k]: value } : d));
  const setRow = (i: number, patch: Partial<Row>) =>
    setDraft((d) =>
      d ? { ...d, rows: d.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) } : d,
    );

  const download = async (kind: 'pdf' | 'excel') => {
    if (!draft) return;
    const blank = draft.rows.find((r) => vgmKg(r) === null);
    if (blank) return setProblem(`Enter the cargo G.W. and tare weight of ${blank.containerNo}.`);
    if (!draft.date) return setProblem('Enter the date.');
    setProblem(null);
    setBusy(kind);
    try {
      // A failed save shows in the banner above.
      if (editable) {
        const input: VgmInput = {
          signatoryName: draft.signatoryName,
          signatoryPosition: draft.signatoryPosition,
          signatoryPhone: draft.signatoryPhone,
          date: draft.date,
          stampId: draft.stampId || null,
          stampScale: draft.stampScale,
          containers: draft.rows.map((r) => ({
            containerNo: r.containerNo,
            cargoGrossKg: r.cargoGrossKg,
            tareWeightKg: r.tareWeightKg,
            method: r.method,
          })),
        };
        await save.mutateAsync(input);
      }
    } catch {
      return setBusy(null);
    }
    try {
      if (kind === 'excel') {
        await downloadFile(`/shipments/${shipmentId}/vgm.xlsx`);
        toast('VGM saved as Excel.');
      } else printInPlace(`/print/vgm/${shipmentId}`);
    } catch {
      setProblem('Could not make the file. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const d = vgm.data;
  const typedGross = draft?.rows.reduce((t, r) => t + (Number(r.cargoGrossKg) || 0), 0) ?? 0;
  const invoiceGross = Number(d?.invoiceGrossKg ?? 0);
  // Two containers or more: their weights should add up to the invoices'.
  const splitOff =
    !!draft &&
    draft.rows.length > 1 &&
    invoiceGross > 0 &&
    draft.rows.every((r) => r.cargoGrossKg !== '') &&
    Math.abs(typedGross - invoiceGross) > 0.001;

  return (
    <Modal
      title={`VGM · ${reference}`}
      sub="Verified Gross Mass, one form per container: VGM = cargo G.W. + container tare."
      onClose={onClose}
      width={980}
    >
      <ErrorBanner error={vgm.error ?? save.error} />
      {!draft ? (
        !vgm.error && <div className={v.loading}>Loading…</div>
      ) : (
        <fieldset disabled={!editable} className={v.fields}>
          <div className={v.tableWrap}>
            <table className={v.table}>
              <thead>
                <tr>
                  <th>Container No.</th>
                  <th>Size</th>
                  <th>Carrier Seal</th>
                  <th>Cargo G.W. (KGS)</th>
                  <th>Tare (KGS)</th>
                  <th>VGM (KGS)</th>
                  <th>Method</th>
                </tr>
              </thead>
              <tbody>
                {draft.rows.map((r, i) => {
                  const total = vgmKg(r);
                  return (
                    <tr key={r.containerNo}>
                      <td className={v.strong}>{r.containerNo}</td>
                      <td>{r.size || '-'}</td>
                      <td>{r.linerSeal || '-'}</td>
                      <td>
                        <input
                          className="form-field-box"
                          inputMode="decimal"
                          aria-label={`Cargo gross weight of ${r.containerNo}`}
                          value={r.cargoGrossKg}
                          onChange={(e) => setRow(i, { cargoGrossKg: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          className="form-field-box"
                          inputMode="decimal"
                          aria-label={`Tare weight of ${r.containerNo}`}
                          placeholder="On the container door"
                          value={r.tareWeightKg}
                          onChange={(e) => setRow(i, { tareWeightKg: e.target.value })}
                        />
                      </td>
                      <td className={v.strong}>{total === null ? '-' : fmtNum(total)}</td>
                      <td>
                        <select
                          className="form-select-box"
                          aria-label={`VGM method of ${r.containerNo}`}
                          value={r.method}
                          onChange={(e) => setRow(i, { method: e.target.value as VgmMethod })}
                        >
                          {VGM_METHODS.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className={splitOff ? v.warn : v.note}>
            Cargo G.W. on the invoices: {fmtNum(invoiceGross)} KGS
            {draft.rows.length > 1 &&
              ` · containers: ${fmtNum(typedGross)} KGS${splitOff ? ' (not the same)' : ''}`}
            . The tare is saved to the container&rsquo;s Seal Plan. Method 1: the packed container
            weighed; method 2: the cargo weighed, plus the tare.
          </p>

          <div className="form-fields-grid">
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <label htmlFor="vgm-name">Authorized person</label>
              <input
                id="vgm-name"
                className="form-field-box"
                style={{ textTransform: 'uppercase' }}
                value={draft.signatoryName}
                onChange={(e) => set('signatoryName', e.target.value)}
              />
            </div>
            <div className="form-field-group">
              <label htmlFor="vgm-position">Position</label>
              <input
                id="vgm-position"
                className="form-field-box"
                style={{ textTransform: 'uppercase' }}
                value={draft.signatoryPosition}
                onChange={(e) => set('signatoryPosition', e.target.value)}
              />
            </div>
            <div className="form-field-group">
              <label htmlFor="vgm-phone">Contact number</label>
              <input
                id="vgm-phone"
                type="tel"
                className="form-field-box"
                value={draft.signatoryPhone}
                onChange={(e) => set('signatoryPhone', e.target.value)}
              />
            </div>
            <div className="form-field-group">
              <label htmlFor="vgm-date">Date</label>
              <input
                id="vgm-date"
                type="date"
                className="form-field-box"
                value={draft.date}
                onChange={(e) => set('date', e.target.value)}
              />
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <label htmlFor="vgm-stamp">Stamp</label>
              <select
                id="vgm-stamp"
                className="form-select-box"
                value={draft.stampId}
                onChange={(e) => set('stampId', e.target.value)}
              >
                <option value="">No stamp</option>
                {d?.stamps.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                    {st.isDefault ? ' (default)' : ''}
                  </option>
                ))}
              </select>
              {d?.stamps.length === 0 && (
                <small className={v.hint}>
                  No stamps for this client yet: upload them on Clients → the client → Stamps.
                </small>
              )}
            </div>
            <div className="form-field-group" style={{ gridColumn: 'span 2' }}>
              <span className={v.stampLabel}>Stamp size · drag the corner or the slider</span>
              <StampSizer
                stamp={d?.stamps.find((x) => x.id === draft.stampId) ?? null}
                scale={draft.stampScale}
                onChange={(n) => set('stampScale', n)}
                disabled={!editable}
              />
            </div>
          </div>
          <p className={v.note}>
            Shipper {d?.shipperName} · Booking {d?.bookingNo || '-'} · Vessel {d?.vesselName || '-'}{' '}
            · Voyage {d?.voyageNo || '-'} (from the shipment). The authorized person is filled in
            again on this client&rsquo;s next VGM.
          </p>
        </fieldset>
      )}
      {problem && (
        <div className={ui.alert} role="alert">
          {problem}
        </div>
      )}
      <div className={ui.actions}>
        <button type="button" className="btn-cancel-shipment" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="btn-cancel-shipment"
          disabled={!draft || !!busy}
          onClick={() => void download('excel')}
        >
          {busy === 'excel' ? 'Saving…' : 'Download Excel'}
        </button>
        <button
          type="button"
          className="btn-create-submit"
          disabled={!draft || !!busy}
          onClick={() => void download('pdf')}
        >
          {busy === 'pdf' ? 'Saving…' : 'Download PDF'}
        </button>
      </div>
    </Modal>
  );
}
