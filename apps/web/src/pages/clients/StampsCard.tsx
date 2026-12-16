import { useEffect, useState } from 'react';
import { STAMP_MAX_MB, type ClientStampRow } from '@gs/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useToast } from '../../components/Toast';
import { ErrorBanner, Modal, ui } from '../../components/ui';
import {
  useClientStamps,
  useDeleteStamp,
  useStampImage,
  useUpdateStamp,
  useUploadStamp,
} from '../../features/stamps';
import s from './StampsCard.module.css';

/**
 * Client Details sidebar: the client's stamps (company chop, or chop with signature), PNG or
 * JPG. Documents the client signs print one of them: the VGM lets you pick, the default first.
 */
export function StampsCard({ clientId }: { clientId: string }) {
  const { can } = useAuth();
  const toast = useToast();
  const writable = can('clients:write');
  const list = useClientStamps(clientId);
  const update = useUpdateStamp(clientId);
  const del = useDeleteStamp(clientId);
  const [editing, setEditing] = useState<ClientStampRow | 'new' | null>(null);
  const rows = list.data ?? [];

  const remove = (st: ClientStampRow) => {
    if (!window.confirm(`Delete the stamp "${st.name}"? Documents will no longer offer it.`))
      return;
    del.mutate(st.id, { onSuccess: () => toast('Stamp deleted.') });
  };

  return (
    <div className="card">
      <div className="card-header-row">
        <h3>Stamps {rows.length > 0 && <span className={s.count}>{rows.length}</span>}</h3>
        {writable && (
          <button type="button" className="filter-btn" onClick={() => setEditing('new')}>
            + Upload
          </button>
        )}
      </div>
      <ErrorBanner error={list.error ?? update.error ?? del.error} />
      {list.isLoading ? (
        <span className={s.muted}>Loading…</span>
      ) : rows.length === 0 ? (
        <span className={s.muted}>
          No stamps yet. Upload the company stamp (a PNG with a transparent background prints best)
          to print it on the VGM.
        </span>
      ) : (
        <ul className={s.grid}>
          {rows.map((st) => (
            <li key={st.id} className={s.tile}>
              <StampThumb stampId={st.id} name={st.name} />
              <div className={s.info}>
                <span className={s.name} title={st.name}>
                  {st.name}
                </span>
                {st.isDefault ? (
                  <span className={s.default}>Default</span>
                ) : (
                  <span className={s.meta}>
                    {st.widthPx} × {st.heightPx}
                  </span>
                )}
              </div>
              {writable && (
                <div className={s.actions}>
                  {!st.isDefault && (
                    <button
                      type="button"
                      onClick={() =>
                        update.mutate(
                          { id: st.id, isDefault: true },
                          { onSuccess: () => toast(`${st.name} is now the default stamp.`) },
                        )
                      }
                    >
                      Make default
                    </button>
                  )}
                  <button type="button" onClick={() => setEditing(st)}>
                    Rename
                  </button>
                  <button type="button" className={s.danger} onClick={() => remove(st)}>
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <StampDialog
          clientId={clientId}
          stamp={editing === 'new' ? null : editing}
          first={rows.length === 0}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/** A stamp's image on a checkerboard, so a transparent background shows as such. */
export function StampThumb({
  stampId,
  name,
  className,
}: {
  stampId: string | null;
  name: string;
  className?: string;
}) {
  const img = useStampImage(stampId);
  return (
    <div className={className ? `${s.thumb} ${className}` : s.thumb}>
      {img.url ? (
        <img src={img.url} alt={name} />
      ) : (
        <span className={s.muted}>{img.failed ? 'Image missing' : stampId ? '…' : 'No stamp'}</span>
      )}
    </div>
  );
}

/** + Upload (file, name, default) or Rename (name only). */
function StampDialog({
  clientId,
  stamp,
  first,
  onClose,
}: {
  clientId: string;
  stamp: ClientStampRow | null;
  /** The client's first stamp: it becomes the default by itself. */
  first: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const upload = useUploadStamp(clientId);
  const update = useUpdateStamp(clientId);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [name, setName] = useState(stamp?.name ?? '');
  const [isDefault, setIsDefault] = useState(first);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const pick = (f: File | undefined) => {
    setProblem(null);
    if (!f) return;
    if (!/\.(png|jpe?g)$/i.test(f.name)) return setProblem('Choose a PNG or JPG image.');
    if (f.size > STAMP_MAX_MB * 1024 * 1024)
      return setProblem(`The image is over ${STAMP_MAX_MB} MB.`);
    setFile(f);
    // "JR round stamp.png" → "JR round stamp", unless a name was typed.
    if (!name.trim()) setName(f.name.replace(/\.[^.]+$/, '').slice(0, 80));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setProblem('Name the stamp.');
    try {
      if (stamp) {
        await update.mutateAsync({ id: stamp.id, name: name.trim() });
        toast('Stamp renamed.');
      } else {
        if (!file) return setProblem('Choose the image.');
        await upload.mutateAsync({ file, name: name.trim(), isDefault });
        toast('Stamp uploaded.');
      }
      onClose();
    } catch {
      /* shown in the banner */
    }
  };

  const busy = upload.isPending || update.isPending;
  return (
    <Modal
      title={stamp ? 'Rename stamp' : 'Upload stamp'}
      sub={
        stamp ? undefined : `PNG or JPG, up to ${STAMP_MAX_MB} MB. A transparent PNG prints best.`
      }
      onClose={onClose}
      width={520}
    >
      <ErrorBanner error={upload.error ?? update.error} />
      <form onSubmit={(e) => void submit(e)} noValidate>
        {!stamp && (
          <label className={s.drop}>
            <input
              type="file"
              accept=".png,.jpg,.jpeg,image/png,image/jpeg"
              onChange={(e) => pick(e.target.files?.[0])}
            />
            {preview ? <img src={preview} alt="" /> : <span>Click to choose the stamp image</span>}
          </label>
        )}
        <div className="form-fields-grid">
          <div className="form-field-group" style={{ gridColumn: 'span 4' }}>
            <label htmlFor="stamp-name">Name</label>
            <input
              id="stamp-name"
              className="form-field-box"
              placeholder="e.g. Round stamp, Stamp + signature"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {!stamp && (
            <div className="form-field-group" style={{ gridColumn: 'span 4' }}>
              <label className={s.check}>
                <input
                  type="checkbox"
                  checked={isDefault || first}
                  disabled={first}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                Default stamp (chosen first on documents)
              </label>
            </div>
          )}
        </div>
        {problem && (
          <div className={ui.alert} role="alert">
            {problem}
          </div>
        )}
        <div className={ui.actions}>
          <button type="button" className="btn-cancel-shipment" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-create-submit" disabled={busy}>
            {busy ? 'Saving…' : stamp ? 'Save' : 'Upload'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
