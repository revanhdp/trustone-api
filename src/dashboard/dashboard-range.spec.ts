import { bucketStart, resolveRange, startOfWeek, todayInJakarta } from './dashboard-range.js';

describe('resolveRange', () => {
  it('covers the last 7 days including today, compared with the 7 days before', () => {
    const r = resolveRange('7d', '2026-12-05');
    expect(r).toMatchObject({ granularity: 'day', from: '2026-11-29', to: '2026-12-05', previousFrom: '2026-11-22', previousTo: '2026-11-28' });
    expect(r.buckets).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
  });

  it('uses 30 daily buckets for 30d', () => {
    const r = resolveRange('30d', '2026-03-01');
    expect(r.from).toBe('2026-01-31');
    expect(r.previousTo).toBe('2026-01-30');
    expect(r.previousFrom).toBe('2026-01-01');
    expect(r.buckets).toHaveLength(30);
  });

  it('groups 90d into Monday-based weeks, the first one starting before `from`', () => {
    const r = resolveRange('90d', '2026-12-05');
    expect(r.from).toBe('2026-09-07');
    expect(r.granularity).toBe('week');
    expect(r.buckets[0]).toBe('2026-09-07');
    expect(r.buckets.at(-1)).toBe('2026-11-30');
    expect(r.buckets.every((b) => new Date(`${b}T00:00:00Z`).getUTCDay() === 1)).toBe(true);
  });

  it('covers 12 calendar months, this month included', () => {
    const r = resolveRange('12m', '2026-12-05');
    expect(r).toMatchObject({ granularity: 'month', from: '2026-01-01', to: '2026-12-05', previousFrom: '2025-01-01', previousTo: '2025-12-31' });
    expect(r.buckets).toHaveLength(12);
    expect(r.buckets[1]).toBe('2026-02-01');
  });

  it('handles year boundaries', () => {
    expect(resolveRange('12m', '2027-01-15').from).toBe('2026-02-01');
    expect(resolveRange('7d', '2027-01-03').from).toBe('2026-12-28');
  });
});

describe('date helpers', () => {
  it('finds the Monday of the week', () => {
    expect(startOfWeek('2026-12-05')).toBe('2026-11-30');
    expect(startOfWeek('2026-11-30')).toBe('2026-11-30');
    expect(startOfWeek('2026-12-06')).toBe('2026-11-30');
    expect(bucketStart('2026-12-05', 'month')).toBe('2026-12-01');
  });

  it('uses the Jakarta date, not UTC', () => {
    // 2026-12-04 18:30 UTC is already 2026-12-05 01:30 in Jakarta.
    expect(todayInJakarta(new Date('2026-12-04T18:30:00Z'))).toBe('2026-12-05');
  });
});
