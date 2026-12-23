import { useState } from 'react';
import type { CdcMasterList } from '@gs/shared';
import { useDeleteCdcMasterList, useSaveCdcMasterList } from '../../features/hooks';
import { ErrorBanner, Modal, ui } from '../../components/ui';
import { useToast } from '../../components/Toast';
import { fmtNum } from '../../lib/format';

/** A CDC master list's details: CDC no., issue and expire date, remark; delete while unused. */
export function MasterListModal({
  list,
  editable,
  onClose,
  onDeleted,
}: {
  list: CdcMasterList;
  editable: boolean;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const [v, setV] = useState({
    cdcNo: list.cdcNo ?? '',
    issueDate: list.issueDate ?? '',
    expireDate: list.expireDate ?? '',
    remark: list.remark ?? '',
  });
  const save = useSaveCdcMasterList();
  const del = useDeleteCdcMasterList();
  const toast = useToast();
  const badDates = !!v.issueDate && !!v.expireDate && v.expireDate < v.issueDate;

  const submit = async () => {
    await save.mutateAsync({
      id: list.id,
      body: {
        cdcNo: v.cdcNo.trim() || null,
        issueDate: v.issueDate || null,
        expireDate: v.expireDate || null,
        remark: v.remark.trim() || null,
      },
    });
    toast('Master list saved.');
    onClose();
  };
  const remove = async () => {
    if (
      !window.confirm(
        `Delete master list ${list.cdcNo ?? ''} and its ${list.items} items? This cannot be undone here.`,
      )
    )
      return;
    await del.mutateAsync(list.id);
    toast('Master list deleted.');
    onDeleted?.();
    onClose();
  };

  const field = (key: keyof typeof v, label: string, type = 'text') => (
    <div className="form-field-group">
      <label htmlFor={`mle-${key}`}>{label}</label>
      <input
        id={`mle-${key}`}
        type={type}
        className="form-field-box"
        value={v[key]}
        readOnly={!editable}
        onChange={(e) => setV({ ...v, [key]: e.target.value })}
        aria-invalid={key === 'expireDate' && badDates}
      />
    </div>
  );

  return (
    <Modal
      title={`CDC master list ${list.cdcNo ?? ''}`.trim()}
      width={620}
      onClose={onClose}
      sub={`${fmtNum(list.items)} items · ${fmtNum(list.usedLines)} import invoice items cut from it · ${fmtNum(list.shipments)} import shipments use it${list.current ? ' · current list' : ''}`}
    >
      <ErrorBanner error={save.error ?? del.error} />
      <div className="form-fields-grid" style={{ gridTemplateColumns: '1.4fr 1fr 1fr' }}>
        {field('cdcNo', 'CDC No.')}
        {field('issueDate', 'Issue date', 'date')}
        {field('expireDate', 'Expire date', 'date')}
        {badDates && (
          <div style={{ gridColumn: '1 / -1', color: 'var(--status-exception-fg)', fontSize: 12 }}>
            The expire date cannot be before the issue date.
          </div>
        )}
        <div style={{ gridColumn: '1 / -1' }}>{field('remark', 'Remark')}</div>
      </div>
      <div className={ui.actions}>
        {editable && list.usedLines === 0 && (
          <button
            type="button"
            className="btn-cancel-shipment"
            style={{ marginRight: 'auto', color: 'var(--status-exception-fg)' }}
            disabled={del.isPending}
            onClick={() => void remove()}
          >
            Delete list
          </button>
        )}
        <button type="button" className="btn-cancel-shipment" onClick={onClose}>
          {editable ? 'Cancel' : 'Close'}
        </button>
        {editable && (
          <button
            type="button"
            className="btn-create-submit"
            disabled={badDates || save.isPending}
            onClick={() => void submit()}
          >
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
        )}
      </div>
    </Modal>
  );
}
