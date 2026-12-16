import { useEffect, useState } from 'react';
import { ErrorBanner, Modal, ui } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { useInvPl } from '../../features/invoicePackingList';
import { downloadFile } from '../../lib/files';
import { printInPlace } from '../../lib/printInPlace';
import { StampThumb } from '../clients/StampsCard';
import d from './InvPlDialog.module.css';

/**
 * Export INV + PL: the commercial invoice and packing list of each cargo invoice, as Excel or
 * PDF, with one of the client's stamps under each SIGNATURE or without.
 */
export function InvPlDialog({
  shipmentId,
  reference,
  onClose,
}: {
  shipmentId: string;
  reference: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const invPl = useInvPl(shipmentId);
  const data = invPl.data;
  const stamps = data?.stamps ?? [];
  const [withStamp, setWithStamp] = useState(false);
  const [stampId, setStampId] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Once loaded: with the client's default stamp when it has one.
  const [picked, setPicked] = useState(false);
  useEffect(() => {
    if (!data || picked) return;
    const first = data.stamps.find((s) => s.isDefault) ?? data.stamps[0];
    setStampId(first?.id ?? '');
    setWithStamp(!!first?.isDefault);
    setPicked(true);
  }, [data, picked]);

  const chosen = withStamp ? stamps.find((s) => s.id === stampId) : undefined;

  const excel = async () => {
    setProblem(null);
    setBusy(true);
    try {
      await downloadFile(
        `/shipments/${shipmentId}/invoice-packing-list.xlsx${chosen ? `?stampId=${chosen.id}` : ''}`,
      );
      toast(`INV + PL saved as Excel ${chosen ? 'with the stamp' : 'without a stamp'}.`);
    } catch {
      setProblem('Could not make the file. Check the cargo invoices and try again.');
    } finally {
      setBusy(false);
    }
  };
  const pdf = () =>
    printInPlace(`/print/invoice-packing-list/${shipmentId}${chosen ? `?stamp=${chosen.id}` : ''}`);

  const count = data?.invoices.length ?? 0;
  return (
    <Modal
      title={`Export INV + PL · ${reference}`}
      sub={
        data
          ? `Commercial invoice + packing list for ${count} cargo invoice${count === 1 ? '' : 's'}: ${data.invoices.map((i) => i.invoiceNo).join(', ')}.`
          : 'Commercial invoice + packing list, one pair per cargo invoice.'
      }
      onClose={onClose}
      width={560}
    >
      <ErrorBanner error={invPl.error} />
      {!data ? (
        !invPl.error && <div className={d.loading}>Loading…</div>
      ) : (
        <div className={d.options} role="radiogroup" aria-label="Stamp">
          <label className={d.option} data-on={!withStamp || undefined}>
            <input
              type="radio"
              name="invpl-stamp"
              checked={!withStamp}
              onChange={() => setWithStamp(false)}
            />
            <span>
              <b>Without stamp</b>
              <small>Signed and stamped by hand after printing.</small>
            </span>
          </label>
          <label
            className={d.option}
            data-on={withStamp || undefined}
            data-disabled={stamps.length === 0 || undefined}
          >
            <input
              type="radio"
              name="invpl-stamp"
              checked={withStamp}
              disabled={stamps.length === 0}
              onChange={() => setWithStamp(true)}
            />
            <span className={d.grow}>
              <b>With stamp</b>
              <small>
                {stamps.length === 0
                  ? 'No stamps for this client yet: upload them on Clients → the client → Stamps.'
                  : 'Printed under SIGNATURE on the invoice and the packing list.'}
              </small>
              {withStamp && stamps.length > 1 && (
                <select
                  aria-label="Which stamp"
                  className={`form-select-box ${d.select}`}
                  value={stampId}
                  onChange={(e) => setStampId(e.target.value)}
                >
                  {stamps.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.isDefault ? ' (default)' : ''}
                    </option>
                  ))}
                </select>
              )}
            </span>
            {stamps.length > 0 && (
              <StampThumb
                stampId={stampId || null}
                name={stamps.find((s) => s.id === stampId)?.name ?? ''}
                className={d.thumb}
              />
            )}
          </label>
        </div>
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
          disabled={!data || busy}
          onClick={() => void excel()}
        >
          {busy ? 'Exporting…' : 'Download Excel'}
        </button>
        <button type="button" className="btn-create-submit" disabled={!data} onClick={pdf}>
          Download PDF
        </button>
      </div>
    </Modal>
  );
}
