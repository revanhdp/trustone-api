import type { DashboardRange } from './dto/dashboard.dto.js';

export type Granularity = 'day' | 'week' | 'month';

export interface ResolvedRange {
  key: DashboardRange;
  granularity: Granularity;
  /** Inclusive calendar dates (YYYY-MM-DD) in Asia/Jakarta. */
  from: string;
  to: string;
  /** The period of the same length right before `from`, for comparison. */
  previousFrom: string;
  previousTo: string;
  /** Start date of every bucket from `from` to `to`, oldest first. */
  buckets: string[];
}

const DAY_MS = 86_400_000;

const parse = (date: string) => Date.parse(`${date}T00:00:00Z`);
const format = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (date: string, days: number) => format(parse(date) + days * DAY_MS);

function addMonths(date: string, months: number): string {
  const d = new Date(parse(date));
  return format(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
}

/** Monday of the ISO week, matching PostgreSQL `date_trunc('week', …)`. */
export function startOfWeek(date: string): string {
  const weekday = (new Date(parse(date)).getUTCDay() + 6) % 7;
  return addDays(date, -weekday);
}

export const startOfMonth = (date: string) => `${date.slice(0, 7)}-01`;

export function bucketStart(date: string, granularity: Granularity): string {
  if (granularity === 'week') return startOfWeek(date);
  if (granularity === 'month') return startOfMonth(date);
  return date;
}

/** Today's calendar date in Jakarta, the business time zone. */
export function todayInJakarta(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const DAYS: Record<Exclude<DashboardRange, '12m'>, { days: number; granularity: Granularity }> = {
  '7d': { days: 7, granularity: 'day' },
  '30d': { days: 30, granularity: 'day' },
  '90d': { days: 90, granularity: 'week' },
};

export function resolveRange(key: DashboardRange, today: string): ResolvedRange {
  let from: string;
  let previousFrom: string;
  let granularity: Granularity;
  if (key === '12m') {
    granularity = 'month';
    from = addMonths(startOfMonth(today), -11);
    previousFrom = addMonths(from, -12);
  } else {
    const { days, granularity: g } = DAYS[key];
    granularity = g;
    from = addDays(today, -(days - 1));
    previousFrom = addDays(from, -days);
  }

  const buckets: string[] = [];
  for (let b = bucketStart(from, granularity); b <= today; ) {
    buckets.push(b);
    b = granularity === 'day' ? addDays(b, 1) : granularity === 'week' ? addDays(b, 7) : addMonths(b, 1);
  }
  return { key, granularity, from, to: today, previousFrom, previousTo: addDays(from, -1), buckets };
}
