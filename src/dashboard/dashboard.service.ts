import { Injectable } from '@nestjs/common';
import { resolveRange, todayInJakarta } from './dashboard-range.js';
import { DashboardRepository } from './dashboard.repository.js';
import type { DashboardRange } from './dto/dashboard.dto.js';

const TOP_LIMIT = 8;

@Injectable()
export class DashboardService {
  constructor(private readonly repo: DashboardRepository) {}

  /**
   * Interest = inquiries received (every inquiry enters as "Baru"), by creation date.
   * Sales = inquiries that reached "Selesai", by the date they were closed; money comes from paid invoices, by payment date.
   */
  async salesAndInterest(key: DashboardRange, today = todayInJakarta()) {
    const range = resolveRange(key, today);
    const { from, to, granularity } = range;

    const [interest, interestSeries, topInterest, sales, closedSeries, revenueSeries, topSold] = await Promise.all([
      this.repo.interestTotals(range),
      this.repo.interestSeries(from, to, granularity),
      this.repo.topInterest(from, to, TOP_LIMIT),
      this.repo.salesTotals(range),
      this.repo.closedSeries(from, to, granularity),
      this.repo.revenueSeries(from, to, granularity),
      this.repo.topSold(from, to, TOP_LIMIT),
    ]);

    const inquiriesBy = new Map(interestSeries.map((r) => [r.bucket, r.n]));
    const closedBy = new Map(closedSeries.map((r) => [r.bucket, r.n]));
    const revenueBy = new Map(revenueSeries.map((r) => [r.bucket, r.amount]));

    return {
      range: {
        key: range.key,
        granularity,
        from,
        to,
        previousFrom: range.previousFrom,
        previousTo: range.previousTo,
      },
      interest: {
        inquiries: { current: interest.current, previous: interest.previous },
        units: interest.units,
        pendingNew: interest.pending_new,
        series: range.buckets.map((bucket) => ({ bucket, inquiries: inquiriesBy.get(bucket) ?? 0 })),
        topProducts: topInterest.map((r) => ({
          productId: r.product_id,
          name: r.name,
          sku: r.sku,
          inquiries: r.inquiries,
          units: r.units,
        })),
      },
      sales: {
        closed: { current: sales.closed_current, previous: sales.closed_previous },
        closedWithoutPaidInvoice: sales.closed_without_paid_invoice,
        revenue: { current: sales.revenue_current, previous: sales.revenue_previous },
        paidInvoices: sales.paid_invoices,
        outstanding: {
          count: sales.outstanding_count,
          amount: sales.outstanding_amount,
          overdueCount: sales.overdue_count,
          overdueAmount: sales.overdue_amount,
        },
        series: range.buckets.map((bucket) => ({
          bucket,
          closed: closedBy.get(bucket) ?? 0,
          revenue: revenueBy.get(bucket) ?? '0.00',
        })),
        topProducts: topSold.map((r) => ({
          productId: r.product_id,
          name: r.name,
          sku: r.sku,
          units: r.units,
          amount: r.amount,
          invoices: r.invoices,
        })),
      },
    };
  }
}
