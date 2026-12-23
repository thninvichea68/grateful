import { useState } from 'react';
import type { CdcMasterList, CutStockImportResult } from '@gs/shared';
import { useImportMasterList, type NewMasterListFields } from '../../features/hooks';
import { FilePicker } from '../../components/FilePicker';
import { ErrorBanner, Modal, ui } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { cdcListLabel } from './masterLists';

/**
 * Upload a master list workbook, as a new CDC master list (a renewed licence, kept beside the
 * old one) or into an existing list: preview the changes first, then apply.
 */
export function ImportModal({
  clientId,
  clientName,
  lists,
  listId,
  onClose,
  onImported,
}: {
  clientId: string;
  clientName: string;
  /** The client's lists, newest first. */
  lists: CdcMasterList[];
  /** The list picked on the page (the "update" target by default). */
  listId: string | null;
  onClose: () => void;
  /** The list the items went to. */
  onImported?: (listId: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  // A client without a list yet gets its first one as a new list.
  const [asNew, setAsNew] = useState(true);
  const [target, setTarget] = useState(listId ?? lists[0]?.id ?? '');
  const [fields, setFields] = useState<NewMasterListFields>({
    cdcNo: '',
    issueDate: '',
    expireDate: '',
    remark: '',
  });
  const [updateOpening, setUpdateOpening] = useState(false);
  const [preview, setPreview] = useState<CutStockImportResult | null>(null);
  const imp = useImportMasterList();
  const toast = useToast();

  const badDates =
    !!fields.issueDate && !!fields.expireDate && fields.expireDate < fields.issueDate;
  const ready = !!file && (asNew ? !!fields.cdcNo.trim() && !badDates : !!target);
  const change = (fn: () => void) => {
    fn();
    setPreview(null);
  };

  const run = async (dryRun: boolean) => {
    if (!file || !ready) return;
    const r = await imp.mutateAsync({
      clientId,
      file,
      dryRun,
      updateOpening: !asNew && updateOpening,
      ...(asNew ? { newList: fields } : { masterListId: target }),
    });
    if (dryRun) setPreview(r);
    else {
      toast(
        asNew
          ? `New master list ${fields.cdcNo.trim()} added with ${r.created} items.`
          : `Master list updated: ${r.created} added, ${r.updated} changed.`,
      );
      if (r.masterListId) onImported?.(r.masterListId);
      onClose();
    }
  };

  const field = (key: keyof NewMasterListFields, label: string, type = 'text') => (
    <div className="form-field-group">
      <label htmlFor={`ml-${key}`}>{label}</label>
      <input
        id={`ml-${key}`}
        type={type}
        className="form-field-box"
        value={fields[key]}
        onChange={(e) => change(() => setFields({ ...fields, [key]: e.target.value }))}
        aria-invalid={key === 'expireDate' && badDates}
      />
    </div>
  );

  return (
    <Modal
      title={`Upload CDC master list for ${clientName}`}
      width={680}
      onClose={onClose}
      sub="Use the same layout as JR CDC MASTER LIST.xlsx. Items are matched on the Declare column (I-1, III-195…) within the list."
    >
      <ErrorBanner error={imp.error} />
      <div className="form-fields-grid" style={{ gridTemplateColumns: '1fr' }}>
        <div className="form-field-group" role="radiogroup" aria-label="Upload as">
          <label
            className="filter-check-item"
            style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}
          >
            <input type="radio" checked={asNew} onChange={() => change(() => setAsNew(true))} />
            <span>
              <b>New CDC master list</b> (a new or renewed licence). The current list is kept, so
              shipments can still cut from it.
            </span>
          </label>
          <label
            className="filter-check-item"
            style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}
          >
            <input
              type="radio"
              checked={!asNew}
              disabled={!lists.length}
              onChange={() => change(() => setAsNew(false))}
            />
            <span>
              <b>Update an existing list</b> (new and changed items of the same licence).
            </span>
          </label>
        </div>
        {asNew ? (
          <div
            className="form-fields-grid"
            style={{ gridTemplateColumns: '1.4fr 1fr 1fr', padding: 0 }}
          >
            {field('cdcNo', 'CDC No. *')}
            {field('issueDate', 'Issue date', 'date')}
            {field('expireDate', 'Expire date', 'date')}
            {badDates && (
              <div
                style={{ gridColumn: '1 / -1', color: 'var(--status-exception-fg)', fontSize: 12 }}
              >
                The expire date cannot be before the issue date.
              </div>
            )}
            <div style={{ gridColumn: '1 / -1' }}>{field('remark', 'Remark')}</div>
          </div>
        ) : (
          <div className="form-field-group">
            <label htmlFor="ml-target">Master list</label>
            <select
              id="ml-target"
              className="form-select-box"
              value={target}
              onChange={(e) => change(() => setTarget(e.target.value))}
            >
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {cdcListLabel(l)}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="form-field-group">
          <label htmlFor="imp-file">Workbook (.xlsx)</label>
          <FilePicker
            id="imp-file"
            accept=".xlsx"
            hint="Excel workbook (.xlsx)"
            file={file}
            onChange={(f) => change(() => setFile(f))}
          />
        </div>
        {asNew ? (
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            The new list&apos;s items start from the sheet&apos;s IMPORTED columns (blank = 0).
          </div>
        ) : (
          <label
            className="filter-check-item"
            style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}
          >
            <input
              type="checkbox"
              checked={updateOpening}
              onChange={(e) => change(() => setUpdateOpening(e.target.checked))}
            />
            <span>
              Also replace the “imported before this system” figures of existing items with the
              sheet’s IMPORTED column. Leave unticked to keep the balances recorded here.
            </span>
          </label>
        )}
      </div>
      {preview && (
        <div style={{ marginTop: 16, fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
          Preview: {preview.created} new, {preview.updated} changed, {preview.unchanged} unchanged.
          {preview.errors.length > 0 && (
            <ul
              style={{
                margin: '8px 0 0 18px',
                color: 'var(--status-exception-fg)',
                fontWeight: 600,
              }}
            >
              {preview.errors.slice(0, 10).map((e) => (
                <li key={e.row}>
                  Row {e.row}: {e.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className={ui.actions}>
        <button type="button" className="btn-cancel-shipment" onClick={onClose}>
          Cancel
        </button>
        {!preview ? (
          <button
            type="button"
            className="btn-create-submit"
            disabled={!ready || imp.isPending}
            onClick={() => void run(true)}
          >
            {imp.isPending ? 'Reading…' : 'Preview changes'}
          </button>
        ) : (
          <button
            type="button"
            className="btn-create-submit"
            disabled={imp.isPending || preview.created + preview.updated === 0}
            onClick={() => void run(false)}
          >
            {imp.isPending
              ? 'Importing…'
              : asNew
                ? `Create list with ${preview.created} items`
                : `Apply ${preview.created + preview.updated} changes`}
          </button>
        )}
      </div>
    </Modal>
  );
}
