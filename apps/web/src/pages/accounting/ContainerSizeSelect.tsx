import { CONTAINER_SIZES } from '@gs/shared';

const NEW_SIZE = '__new__';

/**
 * A bill's or record summary's container size: one of the standard sizes, or any size typed
 * with "+ Add New" (2X40HQ, 40HQ + 20GP…), kept on this document only.
 */
export function ContainerSizeSelect({
  id,
  value,
  onChange,
  className = 'form-select-box',
}: {
  id?: string;
  value: string | null | undefined;
  onChange: (size: string) => void;
  className?: string;
}) {
  const current = (value ?? '').trim();
  const typed = current && !(CONTAINER_SIZES as readonly string[]).includes(current);
  return (
    <select
      id={id}
      className={className}
      value={current}
      onChange={(e) => {
        if (e.target.value !== NEW_SIZE) return onChange(e.target.value);
        const size = window.prompt('New container size (e.g. 2X40HQ)')?.trim().toUpperCase();
        if (size) onChange(size.slice(0, 30));
      }}
    >
      <option value="">—</option>
      {CONTAINER_SIZES.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
      {typed && <option value={current}>{current}</option>}
      <option value={NEW_SIZE}>+ Add New</option>
    </select>
  );
}
