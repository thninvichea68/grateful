import { currentMonth } from '../components/MonthInput';

/**
 * Lists open on the current month and year. A picked "All months" / "All years" is kept in the
 * URL as "all", so it doesn't snap back. A search looks in every period unless one was picked,
 * so a record is found whichever month it is in.
 */
const read = (params: URLSearchParams, key: string, current: string) => {
  const v = params.get(key) || (params.get('q') ? 'all' : current);
  return v === 'all' ? undefined : v;
};

/** A Month and a Year dropdown: ?month=12&year=2026. */
export function periodFilter(params: URLSearchParams, now = new Date()) {
  const current = { month: String(now.getMonth() + 1), year: String(now.getFullYear()) };
  const month = read(params, 'month', current.month);
  const year = read(params, 'year', current.year);
  return {
    month,
    year,
    /** On another period than the current month and year. */
    changed: month !== current.month || year !== current.year,
  };
}

/** One month picker: ?month=2026-12. */
export const monthFilter = (params: URLSearchParams, now = new Date()) =>
  read(params, 'month', currentMonth(now));
