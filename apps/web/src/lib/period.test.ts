import { describe, expect, it } from 'vitest';
import { monthFilter, periodFilter } from './period';

const now = new Date(2026, 11, 25);
const read = (qs: string) => periodFilter(new URLSearchParams(qs), now);

describe('periodFilter', () => {
  it('opens on the current month and year', () => {
    expect(read('')).toEqual({ month: '12', year: '2026', changed: false });
    expect(read('review=UNCHECKED')).toEqual({ month: '12', year: '2026', changed: false });
  });
  it('keeps a picked month or year', () => {
    expect(read('month=9')).toEqual({ month: '9', year: '2026', changed: true });
    expect(read('month=12&year=2025')).toEqual({ month: '12', year: '2025', changed: true });
  });
  it('shows every month or year when All is picked', () => {
    expect(read('month=all')).toEqual({ month: undefined, year: '2026', changed: true });
    expect(read('month=all&year=all')).toEqual({
      month: undefined,
      year: undefined,
      changed: true,
    });
  });
  it('searches every period unless one is picked', () => {
    expect(read('q=I122050')).toEqual({ month: undefined, year: undefined, changed: true });
    expect(read('q=I122050&month=9&year=2026')).toMatchObject({ month: '9', year: '2026' });
  });
});

describe('monthFilter', () => {
  const month = (qs: string) => monthFilter(new URLSearchParams(qs), now);
  it('opens on the current month, keeping a picked one, All, or a search', () => {
    expect(month('')).toBe('2026-12');
    expect(month('month=2026-09')).toBe('2026-09');
    expect(month('month=all')).toBeUndefined();
    expect(month('q=GS26')).toBeUndefined();
    expect(month('q=GS26&month=2026-09')).toBe('2026-09');
  });
});
