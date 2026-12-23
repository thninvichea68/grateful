import { describe, expect, it } from 'vitest';
import { lastWeekdayOfMonth } from './ledgerDate';

describe('lastWeekdayOfMonth', () => {
  it('is the last day of the month when that is a weekday', () => {
    expect(lastWeekdayOfMonth('2026-12-03')).toBe('2026-12-31'); // Thursday
    expect(lastWeekdayOfMonth('2026-11-27')).toBe('2026-11-30'); // Monday
  });
  it('steps back over Saturday and Sunday', () => {
    expect(lastWeekdayOfMonth('2027-01-05')).toBe('2027-01-29'); // 31 Jan is a Sunday
    expect(lastWeekdayOfMonth('2027-07-01')).toBe('2027-07-30'); // 31 Jul is a Saturday
    expect(lastWeekdayOfMonth('2027-02-10')).toBe('2027-02-26'); // 28 Feb is a Sunday
  });
});
