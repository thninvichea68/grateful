import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipProps,
} from 'recharts';
import type { ForwarderMonthRow, ForwarderRow } from '@gs/shared';
import { ChartState } from '../dashboard/parts';
import s from './ForwarderTrendCard.module.css';

/*
 * Analytics → Most Common Forwarders: one stacked bar per month, split into the 5 busiest
 * forwarders (busiest at the bottom) plus 'Others', with the month's total on top. Hovering a
 * legend chip spotlights that forwarder's segments.
 */

// The logo's cyan family (--accent-primary #06B6D4 in the middle), darkest for the busiest
// forwarder, lightest for Others.
const COLORS = ['#164E63', '#0E7490', '#06B6D4', '#22D3EE', '#67E8F9'];
const OTHERS_COLOR = '#CFFAFE';
const TOTAL = '__total';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(2, 4)}`;

interface Series {
  key: string;
  label: string;
  total: number;
  color: string;
}

function StackTooltip({ active, payload, label }: TooltipProps<number, string>) {
  if (!active || !payload?.length) return null;
  const total = Number(payload[0]?.payload?.[TOTAL] ?? 0);
  return (
    <div className={s.tip}>
      <b>{monthLabel(String(label))}</b>
      {[...payload].reverse().map((p) => (
        <span key={String(p.dataKey)} data-zero={!p.value || undefined}>
          <i style={{ background: p.color }} />
          {p.name}
          <b>{Number(p.value).toLocaleString()}</b>
        </span>
      ))}
      <span className={s.tipTotal}>
        Total
        <b>{total.toLocaleString()}</b>
      </span>
    </div>
  );
}

export function ForwarderTrendCard({
  monthly,
  rows,
  loading,
  error,
}: {
  monthly: ForwarderMonthRow[] | undefined;
  /** Every forwarder's totals, for the share of all shipments. */
  rows: ForwarderRow[] | undefined;
  loading: boolean;
  error: unknown;
}) {
  const [focus, setFocus] = useState<string | null>(null);

  const { data, series } = useMemo(() => {
    const byMonth = new Map<string, Record<string, number | string>>();
    const totals = new Map<string, Series>();
    for (const r of monthly ?? []) {
      // Keyed by id so a forwarder coded 'Others' can't merge with the Others series.
      const key = r.id || 'others';
      const m = byMonth.get(r.month) ?? { month: r.month, [TOTAL]: 0 };
      m[key] = r.shipments;
      m[TOTAL] = Number(m[TOTAL]) + r.shipments;
      byMonth.set(r.month, m);
      const f = totals.get(key) ?? { key, label: r.code, total: 0, color: '' };
      f.total += r.shipments;
      totals.set(key, f);
    }
    // Rows arrive busiest forwarder first, Others last, so colours follow the ranking.
    let i = 0;
    const series = [...totals.values()]
      .filter((f) => f.key !== 'others' || f.total > 0)
      .map((f) => ({
        ...f,
        color: f.key === 'others' ? OTHERS_COLOR : COLORS[i++ % COLORS.length]!,
      }));
    return { data: [...byMonth.values()], series };
  }, [monthly]);

  const top = series.filter((f) => f.key !== 'others');
  const all = (rows ?? []).reduce((t, f) => t + f.shipments, 0);
  const topShare = all ? Math.round((top.reduce((t, f) => t + f.total, 0) / all) * 100) : 0;
  const last = series[series.length - 1]?.key;

  return (
    <div className="card" style={{ marginBottom: 18 }}>
      <div className="an-section-title-row">
        <div>
          <h3>Most Common Forwarders</h3>
          <div className="an-section-sub">
            Shipments each month, split by forwarder: the {top.length || 5} busiest in the period,
            the rest grouped as Others.
          </div>
        </div>
        {all > 0 && top.length > 0 && (
          <span className={s.pill}>
            Top {top.length} carry {topShare}% of {all.toLocaleString()} shipments
          </span>
        )}
      </div>
      <ChartState loading={loading} error={error} empty={!series.length} height={300}>
        <ul className={s.legend}>
          {series.map((f) => (
            <li key={f.key}>
              <button
                type="button"
                data-dim={(focus && focus !== f.key) || undefined}
                onMouseEnter={() => setFocus(f.key)}
                onMouseLeave={() => setFocus(null)}
                onFocus={() => setFocus(f.key)}
                onBlur={() => setFocus(null)}
              >
                <i style={{ background: f.color }} />
                {f.label}
                <b>{f.total.toLocaleString()}</b>
                {all > 0 && <small>{Math.round((f.total / all) * 100)}%</small>}
              </button>
            </li>
          ))}
        </ul>
        <div className={s.chart}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 20, right: 12, bottom: 0, left: -12 }}>
              <CartesianGrid vertical={false} stroke="var(--border-subtle)" strokeDasharray="4 4" />
              <XAxis
                dataKey="month"
                tickFormatter={monthLabel}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: 'var(--text-tertiary)' }}
                dy={6}
              />
              <YAxis
                allowDecimals={false}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: 'var(--text-tertiary)' }}
                width={44}
              />
              <Tooltip content={<StackTooltip />} cursor={{ fill: 'var(--bg-hover, #F1F5F9)' }} />
              {series.map((f) => (
                <Bar
                  key={f.key}
                  dataKey={f.key}
                  name={f.label}
                  stackId="fwd"
                  fill={f.color}
                  fillOpacity={!focus || focus === f.key ? 1 : 0.2}
                  maxBarSize={48}
                  radius={f.key === last ? [4, 4, 0, 0] : 0}
                  isAnimationActive={false}
                >
                  {f.key === last && (
                    <LabelList
                      dataKey={TOTAL}
                      position="top"
                      formatter={(v: number) => (v ? v.toLocaleString() : '')}
                      style={{ fontSize: 11, fontWeight: 600, fill: 'var(--text-primary)' }}
                    />
                  )}
                </Bar>
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      </ChartState>
    </div>
  );
}
