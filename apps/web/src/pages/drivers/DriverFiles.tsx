import { useState } from 'react';
import {
  DRIVER_FILE_KINDS,
  DRIVER_FILE_KIND_LABEL,
  type DriverFileKind,
  type DriverFileRow,
} from '@gs/shared';
import { useDeleteDriverFile, useDriverFiles, useUploadDriverFile } from '../../features/drivers';
import { ErrorBanner } from '../../components/ui';
import { FilePicker } from '../../components/FilePicker';
import { icons } from '../../layout/icons';
import m from './DriverModal.module.css';
import { useToast } from '../../components/Toast';
import { fetchFile, saveBlob } from '../../lib/files';
import { fmtDate, fmtFileSize } from '../../lib/format';

const MAX_MB = 10;
/** Today in Phnom Penh, YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Phnom_Penh' }).format();
/** Expired, or lapsing within 30 days. */
function expiryTone(on: string | null): 'expired' | 'soon' | null {
  if (!on) return null;
  const now = today();
  if (on < now) return 'expired';
  const soon = new Date(`${now}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + 30);
  return on <= soon.toISOString().slice(0, 10) ? 'soon' : null;
}

/**
 * A driver's files in the driver dialog: ID card, licence, truck registration, photo… (PDF or
 * image, up to 10 MB), with an optional expiry date. Open shows it in a new tab. Shown as file
 * cards in the dialog's right-hand pane.
 */
export function DriverFiles({ driverId, editable }: { driverId: string; editable: boolean }) {
  const toast = useToast();
  const files = useDriverFiles(driverId);
  const upload = useUploadDriverFile(driverId);
  const del = useDeleteDriverFile(driverId);
  const [pickerKey, setPickerKey] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<DriverFileKind>('LICENCE');
  const [title, setTitle] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [openError, setOpenError] = useState<unknown>(null);
  const tooBig = !!file && file.size > MAX_MB * 1024 * 1024;

  const send = async () => {
    if (!file || tooBig) return;
    await upload.mutateAsync({ file, kind, title, expiresOn });
    toast('File added.');
    setFile(null);
    setTitle('');
    setExpiresOn('');
    setPickerKey((k) => k + 1);
  };
  const openIt = async (f: DriverFileRow, save: boolean) => {
    setOpenError(null);
    try {
      const { blob, name } = await fetchFile(
        `/drivers/files/${f.id}/download`,
        save ? {} : { inline: '1' },
      );
      if (save) saveBlob(blob, name);
      else window.open(URL.createObjectURL(blob), '_blank', 'noopener');
    } catch (e) {
      setOpenError(e);
    }
  };

  return (
    <section className={m.section}>
      <div className={m.sectionHead}>
        {icons.documents({})}
        Files
        {!!files.data?.length && <span className={m.count}>{files.data.length}</span>}
      </div>
      <ErrorBanner error={upload.error ?? del.error ?? openError ?? files.error} />
      {files.data?.length === 0 && <div className={m.empty}>No files yet.</div>}
      {!!files.data?.length && (
        <div className={m.fileList}>
          {files.data.map((f) => {
            const tone = expiryTone(f.expiresOn);
            return (
              <div key={f.id} className={m.fileRow}>
                <span className={m.fileIcon}>{icons.documents({})}</span>
                <span className={m.fileText}>
                  <span className={m.fileKind}>{DRIVER_FILE_KIND_LABEL[f.kind]}</span>
                  <button
                    type="button"
                    className={m.fileName}
                    onClick={() => void openIt(f, false)}
                    title={`Open ${f.originalName}`}
                  >
                    {f.title || f.originalName}
                  </button>
                  <span className={m.fileMeta}>
                    {fmtFileSize(f.sizeBytes)} · {fmtDate(f.createdAt.slice(0, 10))}
                    {f.uploadedBy && ` · ${f.uploadedBy}`}
                  </span>
                </span>
                {f.expiresOn && (
                  <span
                    className={`${m.expiry} ${tone === 'expired' ? m.expired : tone === 'soon' ? m.soon : ''}`}
                  >
                    {tone === 'expired' ? 'Expired' : 'Expires'} {fmtDate(f.expiresOn)}
                  </span>
                )}
                <button
                  type="button"
                  className={m.iconBtn}
                  onClick={() => void openIt(f, true)}
                  title="Download"
                  aria-label={`Download ${f.title || f.originalName}`}
                >
                  {icons.download({})}
                </button>
                {editable && (
                  <button
                    type="button"
                    className={`${m.iconBtn} ${m.iconBtnDanger}`}
                    disabled={del.isPending}
                    title="Delete"
                    aria-label={`Delete ${f.title || f.originalName}`}
                    onClick={() =>
                      window.confirm(`Delete ${f.title || f.originalName}?`) &&
                      void del.mutateAsync(f.id).then(() => toast('File deleted.'))
                    }
                  >
                    {icons.trash({})}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {editable && (
        <div className={m.upload}>
          <FilePicker
            key={pickerKey}
            id="df-file"
            accept=".pdf,.png,.jpg,.jpeg,.webp"
            hint={`PDF or image · up to ${MAX_MB} MB`}
            file={file}
            onChange={setFile}
          />
          {tooBig && <div className={m.error}>This file is over {MAX_MB} MB.</div>}
          <div className={m.grid2}>
            <div className="form-field-group">
              <label htmlFor="df-kind">Type</label>
              <select
                id="df-kind"
                className="form-select-box"
                value={kind}
                onChange={(e) => setKind(e.target.value as DriverFileKind)}
              >
                {DRIVER_FILE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {DRIVER_FILE_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field-group">
              <label htmlFor="df-expires">Expires</label>
              <input
                id="df-expires"
                type="date"
                className="form-field-box"
                value={expiresOn}
                onChange={(e) => setExpiresOn(e.target.value)}
              />
            </div>
            <div className={`form-field-group ${m.full}`}>
              <label htmlFor="df-title">Title (optional)</label>
              <input
                id="df-title"
                className="form-field-box"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
              />
            </div>
          </div>
          <div className={m.uploadFoot}>
            <button
              type="button"
              className="btn-create-submit"
              disabled={!file || tooBig || upload.isPending}
              onClick={() => void send()}
            >
              {upload.isPending ? 'Uploading…' : 'Upload file'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
