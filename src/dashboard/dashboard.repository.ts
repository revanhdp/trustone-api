import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import type { Granularity } from './dashboard-range.js';

const TZ = 'Asia/Jakarta';
const TODAY_SQL = `(now() AT TIME ZONE '${TZ}')::date`;

/** `col` (timestamptz) falls on a Jakarta calendar date between the two date parameters, inclusive. */
const onJakartaDates = (col: string, from: string, to: string) =>
  `${col} >= (${from}::date::timestamp AT TIME ZONE '${TZ}') AND ${col} < ((${to}::date + 1)::timestamp AT TIME ZONE '${TZ}')`;

/** Bucket start for a `date` expression; the granularity comes from a fixed allowlist, never from input. */
const BUCKET_SQL: Record<Granularity, (d: string) => string> = {
  day: (d) => d,
  week: (d) => `date_trunc('week', ${d}::timestamp)::date`,
  month: (d) => `date_trunc('month', ${d}::timestamp)::date`,
};

/**
 * Closed inquiries with the Jakarta date they were last closed on. The date comes from the latest
 * `status_changed → closed` audit entry; rows without one (e.g. seeded data) fall back to updated_at.
 */
const CLOSED_CTE = `closed AS (
  SELECT i.id, (COALESCE(ca.at, i.updated_at) AT TIME ZONE '${TZ}')::date AS d
    FROM inquiries i
    LEFT JOIN LATERAL (
      SELECT max(a.created_at) AS at
        FROM audit_logs a
       WHERE a.entity_type = 'inquiry' AND a.entity_id = i.id
         AND a.action = 'status_changed' AND a.data->>'to' = 'closed'
    ) ca ON true
   WHERE i.status = 'closed'
)`;

const MONEY = (expr: string) => `COALESCE(${expr}, 0)::numeric(18, 2)::text`;

export interface Period {
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
}

export interface InterestTotalsRow {
  current: number;
  previous: number;
  units: number;
  pending_new: number;
}

export interface SalesTotalsRow {
  closed_current: number;
  closed_previous: number;
  closed_without_paid_invoice: number;
  revenue_current: string;
  revenue_previous: string;
  paid_invoices: number;
  outstanding_count: number;
  outstanding_amount: string;
  overdue_count: number;
  overdue_amount: string;
}

export interface TopInterestRow {
  product_id: string | null;
  name: string;
  sku: string | null;
  inquiries: number;
  units: number;
}

export interface TopSoldRow {
  product_id: string | null;
  name: string;
  sku: string | null;
  units: number;
  amount: string;
  invoices: number;
}

@Injectable()
export class DashboardRepository {
  constructor(private readonly db: DatabaseService) {}

  async interestTotals(p: Period): Promise<InterestTotalsRow> {
    const { rows } = await this.db.query<InterestTotalsRow>(
      `SELECT
         (SELECT count(*)::int FROM inquiries WHERE ${onJakartaDates('created_at', '$1', '$2')}) AS current,
         (SELECT count(*)::int FROM inquiries WHERE ${onJakartaDates('created_at', '$3', '$4')}) AS previous,
         (SELECT COALESCE(sum(ii.quantity), 0)::int
            FROM inquiry_items ii JOIN inquiries i ON i.id = ii.inquiry_id
           WHERE ${onJakartaDates('i.created_at', '$1', '$2')}) AS units,
         (SELECT count(*)::int FROM inquiries WHERE status = 'new') AS pending_new`,
      [p.from, p.to, p.previousFrom, p.previousTo],
    );
    return rows[0];
  }

  async interestSeries(from: string, to: string, granularity: Granularity): Promise<Array<{ bucket: string; n: number }>> {
    const day = `(created_at AT TIME ZONE '${TZ}')::date`;
    const { rows } = await this.db.query<{ bucket: string; n: number }>(
      `SELECT ${BUCKET_SQL[granularity](day)} AS bucket, count(*)::int AS n
         FROM inquiries
        WHERE ${onJakartaDates('created_at', '$1', '$2')}
        GROUP BY 1`,
      [from, to],
    );
    return rows;
  }

  /** Most requested products: by number of inquiries, then units. Variants count toward their product. */
  async topInterest(from: string, to: string, limit: number): Promise<TopInterestRow[]> {
    const { rows } = await this.db.query<TopInterestRow>(
      `SELECT ii.product_id,
              COALESCE(max(p.name), max(ii.product_name_snapshot)) AS name,
              COALESCE(max(p.sku), max(ii.sku_snapshot)) AS sku,
              count(DISTINCT ii.inquiry_id)::int AS inquiries,
              sum(ii.quantity)::int AS units
         FROM inquiry_items ii
         JOIN inquiries i ON i.id = ii.inquiry_id
         LEFT JOIN products p ON p.id = ii.product_id
        WHERE ${onJakartaDates('i.created_at', '$1', '$2')}
        GROUP BY ii.product_id, CASE WHEN ii.product_id IS NULL THEN lower(ii.product_name_snapshot) END
        ORDER BY inquiries DESC, units DESC, name ASC
        LIMIT $3`,
      [from, to, limit],
    );
    return rows;
  }

  async salesTotals(p: Period): Promise<SalesTotalsRow> {
    const { rows } = await this.db.query<SalesTotalsRow>(
      `WITH ${CLOSED_CTE}
       SELECT
         (SELECT count(*)::int FROM closed WHERE d BETWEEN $1::date AND $2::date) AS closed_current,
         (SELECT count(*)::int FROM closed WHERE d BETWEEN $3::date AND $4::date) AS closed_previous,
         (SELECT count(*)::int FROM closed c
           WHERE c.d BETWEEN $1::date AND $2::date
             AND NOT EXISTS (SELECT 1 FROM invoices v WHERE v.inquiry_id = c.id AND v.status = 'paid')) AS closed_without_paid_invoice,
         (SELECT ${MONEY('sum(grand_total)')} FROM invoices WHERE status = 'paid' AND paid_at BETWEEN $1::date AND $2::date) AS revenue_current,
         (SELECT ${MONEY('sum(grand_total)')} FROM invoices WHERE status = 'paid' AND paid_at BETWEEN $3::date AND $4::date) AS revenue_previous,
         (SELECT count(*)::int FROM invoices WHERE status = 'paid' AND paid_at BETWEEN $1::date AND $2::date) AS paid_invoices,
         (SELECT count(*)::int FROM invoices WHERE status = 'issued') AS outstanding_count,
         (SELECT ${MONEY('sum(grand_total)')} FROM invoices WHERE status = 'issued') AS outstanding_amount,
         (SELECT count(*)::int FROM invoices WHERE status = 'issued' AND due_date < ${TODAY_SQL}) AS overdue_count,
         (SELECT ${MONEY('sum(grand_total)')} FROM invoices WHERE status = 'issued' AND due_date < ${TODAY_SQL}) AS overdue_amount`,
      [p.from, p.to, p.previousFrom, p.previousTo],
    );
    return rows[0];
  }

  async closedSeries(from: string, to: string, granularity: Granularity): Promise<Array<{ bucket: string; n: number }>> {
    const { rows } = await this.db.query<{ bucket: string; n: number }>(
      `WITH ${CLOSED_CTE}
       SELECT ${BUCKET_SQL[granularity]('d')} AS bucket, count(*)::int AS n
         FROM closed
        WHERE d BETWEEN $1::date AND $2::date
        GROUP BY 1`,
      [from, to],
    );
    return rows;
  }

  async revenueSeries(from: string, to: string, granularity: Granularity): Promise<Array<{ bucket: string; amount: string }>> {
    const { rows } = await this.db.query<{ bucket: string; amount: string }>(
      `SELECT ${BUCKET_SQL[granularity]('paid_at')} AS bucket, ${MONEY('sum(grand_total)')} AS amount
         FROM invoices
        WHERE status = 'paid' AND paid_at BETWEEN $1::date AND $2::date
        GROUP BY 1`,
      [from, to],
    );
    return rows;
  }

  /**
   * Best-selling products on paid invoices. `amount` is the sum of line totals, i.e. before the
   * invoice-level discount, tax and shipping.
   */
  async topSold(from: string, to: string, limit: number): Promise<TopSoldRow[]> {
    const { rows } = await this.db.query<TopSoldRow>(
      `SELECT it.product_id,
              COALESCE(max(p.name), max(it.product_name_snapshot)) AS name,
              COALESCE(max(p.sku), max(it.sku_snapshot)) AS sku,
              sum(it.quantity)::int AS units,
              ${MONEY('sum(it.line_total)')} AS amount,
              count(DISTINCT it.invoice_id)::int AS invoices
         FROM invoice_items it
         JOIN invoices v ON v.id = it.invoice_id
         LEFT JOIN products p ON p.id = it.product_id
        WHERE v.status = 'paid' AND v.paid_at BETWEEN $1::date AND $2::date
        GROUP BY it.product_id, CASE WHEN it.product_id IS NULL THEN lower(it.product_name_snapshot) END
        ORDER BY sum(it.line_total) DESC, units DESC, name ASC
        LIMIT $3`,
      [from, to, limit],
    );
    return rows;
  }
}
