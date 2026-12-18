import { describe, expect, it } from 'vitest';
import { formatDateTime, formatTimeShort } from '@/common/utils/dateTime';

describe('readable date and time display', () => {
  it.each([
    ['2026-12-06T23:56:50+08:00', 'Asia/Shanghai', '2026-12-06 23:56:50'],
    ['2026-12-06T23:56:50+08:00', 'UTC', '2026-12-06 15:56:50'],
    ['2026-12-06T23:56:50+08:00', 'America/New_York', '2026-12-06 10:56:50'],
    ['2026-12-31T16:00:00Z', 'Asia/Shanghai', '2027-01-01 00:00:00'],
    ['2026-11-01T05:30:00Z', 'America/New_York', '2026-11-01 01:30:00'],
    ['2026-11-01T06:30:00Z', 'America/New_York', '2026-11-01 01:30:00'],
  ])('converts %s to %s without an ISO timezone suffix', (value, zone, expected) => {
    expect(formatDateTime(value, '—', zone)).toBe(expected);
  });

  it('uses a readable local format and preserves empty-value labels', () => {
    expect(formatDateTime('2026-12-06T23:56:50+08:00')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime(undefined)).toBe('—');
    expect(formatDateTime(null, '从未登录')).toBe('从未登录');
    expect(formatDateTime('invalid date')).toBe('—');
  });

  it.each([
    ['2026-12-15T20:58:12+08:00', 'Asia/Shanghai', '20:58'],
    ['2026-12-15T20:58:12+08:00', 'UTC', '12:58'],
    ['2026-12-31T16:05:00Z', 'Asia/Shanghai', '00:05'],
  ])('formats short 24h HH:mm time for %s in %s', (value, zone, expected) => {
    expect(formatTimeShort(value, '', zone)).toBe(expected);
  });

  it('formats local HH:mm time and falls back cleanly on invalid or empty input', () => {
    expect(formatTimeShort('2026-12-15T20:58:12+08:00')).toMatch(/^\d{2}:\d{2}$/);
    expect(formatTimeShort(null)).toBe('');
    expect(formatTimeShort(undefined, '--:--')).toBe('--:--');
    expect(formatTimeShort('not-a-date', '')).toBe('');
  });
});
