import { useRef } from 'react';
import { VGM_SIGN_BOX_MM, VGM_STAMP_SCALE, vgmStampMm, type StampChoice } from '@gs/shared';
import { useStampImage } from '../../features/stamps';
import z from './StampSizer.module.css';

/** Preview pixels per printed millimetre. */
const PX_PER_MM = 3.4;
const { min, max, step } = VGM_STAMP_SCALE;
const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));

/**
 * The VGM's signature box drawn to scale with the stamp on it: drag the stamp's corner handle
 * (or the slider) to make it larger or smaller. 100% fits inside the box; above that it spills
 * over the label and the certification text beside it, as it will print.
 */
export function StampSizer({
  stamp,
  scale,
  onChange,
  disabled,
}: {
  stamp: StampChoice | null;
  scale: number;
  onChange: (scale: number) => void;
  disabled?: boolean;
}) {
  const img = useStampImage(stamp?.id);
  const drag = useRef<{
    x: number;
    y: number;
    scale: number;
    half: { w: number; h: number };
  } | null>(null);
  const box = {
    width: VGM_SIGN_BOX_MM.width * PX_PER_MM,
    height: VGM_SIGN_BOX_MM.height * PX_PER_MM,
  };
  const size = stamp ? vgmStampMm(stamp, scale) : null;
  const w = (size?.width ?? 0) * PX_PER_MM;
  const h = (size?.height ?? 0) * PX_PER_MM;

  // Resizing from the corner keeps the stamp centred: the handle's distance from the centre
  // sets the size.
  const onPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const centre = e.currentTarget.parentElement!.getBoundingClientRect();
    drag.current = {
      x: centre.left + centre.width / 2,
      y: centre.top + centre.height / 2,
      scale,
      half: { w: w / 2, h: h / 2 },
    };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    const d = drag.current;
    if (!d || !d.half.w || !d.half.h) return;
    const ratio = Math.max((e.clientX - d.x) / d.half.w, (e.clientY - d.y) / d.half.h);
    const next = clamp(d.scale * ratio);
    if (next !== scale) onChange(next);
  };
  const onPointerUp = () => {
    drag.current = null;
  };

  return (
    <div className={z.wrap}>
      <div className={z.frame}>
        <div className={z.sheet} style={{ width: box.width }}>
          <div className={z.label}>Authorized Signature</div>
          <div className={z.box} style={{ width: box.width, height: box.height }}>
            {stamp && size ? (
              <div className={z.stamp} style={{ width: w, height: h }}>
                {img.url ? (
                  <img src={img.url} alt={stamp.name} draggable={false} />
                ) : (
                  <span className={z.muted}>{img.failed ? 'Image missing' : '…'}</span>
                )}
                {!disabled && (
                  <span
                    className={z.handle}
                    role="slider"
                    aria-label="Stamp size: drag to resize"
                    aria-valuemin={min}
                    aria-valuemax={max}
                    aria-valuenow={scale}
                    tabIndex={0}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerUp}
                    onPointerCancel={onPointerUp}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowUp' || e.key === 'ArrowRight')
                        onChange(clamp(scale + step));
                      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft')
                        onChange(clamp(scale - step));
                    }}
                  />
                )}
              </div>
            ) : (
              <span className={z.muted}>No stamp</span>
            )}
          </div>
          {/* The certification text beside the box, which a large stamp overlaps. */}
          <div className={z.text} style={{ left: box.width + 14 }} aria-hidden>
            {[96, 88, 92, 70, 84, 60].map((p, i) => (
              <i key={i} style={{ width: `${p}%` }} />
            ))}
          </div>
        </div>
      </div>
      <div className={z.controls}>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={scale}
          disabled={disabled || !stamp}
          aria-label="Stamp size"
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <b className={z.pct}>{scale}%</b>
        <button
          type="button"
          className={z.reset}
          disabled={disabled || !stamp || scale === VGM_STAMP_SCALE.default}
          onClick={() => onChange(VGM_STAMP_SCALE.default)}
        >
          Fit box
        </button>
      </div>
    </div>
  );
}
