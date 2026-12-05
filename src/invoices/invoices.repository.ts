import { Injectable } from '@nestjs/common';
import { DatabaseService, type Queryable } from '../database/database.service.js';
import { likeContains } from '../common/utils/sql.js';
import type { InvoiceStatus, PaymentMethod } from './dto/invoice.dto.js';

/** "Today" for due dates is the business day in Jakarta, not the server's time zone. */
const TODAY_SQL = `(now() AT TIME ZONE 'Asia/Jakarta')::date`;

export interface InvoiceRow {
  id: string;
  inquiry_id: string;
  quotation_id: string | null;
  invoice_number: string | null;
  status: InvoiceStatus;
  currency: string;
  issue_date: string | null;
  due_date: string | null;
  customer_name: string;
  company_name: string | null;
  whatsapp_number: string | null;
  email: string | null;
  billing_address: string | null;
  notes: string | null;
  payment_instructions: string | null;
  internal_note: string | null;
  subtotal: string;
  discount_total: string;
  tax_rate: string;
  tax_amount: string;
  shipping_cost: string;
  grand_total: string;
  issued_at: Date | null;
  paid_at: string | null;
  payment_method: PaymentMethod | null;
  payment_reference: string | null;
  payment_note: string | null;
  payment_recorded_at: Date | null;
  payment_recorded_by: string | null;
  voided_at: Date | null;
  void_reason: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  /** Computed: issued and past the due date (Jakarta time). */
  is_overdue: boolean;
  /** Joined from inquiries. */
  inquiry_reference_code: string;
  inquiry_status: string;
}

export interface InvoiceItemRow {
  id: string;
  product_id: string | null;
  product_name_snapshot: string;
  sku_snapshot: string | null;
  variant_name_snapshot: string | null;
  description: string | null;
  unit: string | null;
  quantity: number;
  unit_price: string;
  discount_amount: string;
  line_total: string;
}

export interface InquirySourceRow {
  id: string;
  reference_code: string;
  customer_name: string;
  company_name: string | null;
  whatsapp_number: string;
  email: string | null;
  status: string;
}

export interface InquirySourceItemRow {
  product_id: string | null;
  product_name_snapshot: string;
  sku_snapshot: string | null;
  variant_name_snapshot: string | null;
  quantity: number;
  customer_note: string | null;
}

export interface NewInvoiceItem {
  productId: string | null;
  productName: string;
  sku: string | null;
  variantName: string | null;
  description: string | null;
  unit: string | null;
  quantity: number;
  unitPrice: string;
  discountAmount: string;
  lineTotal: string;
}

export interface DraftValues {
  customerName: string;
  companyName: string | null;
  whatsappNumber: string | null;
  email: string | null;
  billingAddress: string | null;
  issueDate: string | null;
  dueDate: string | null;
  notes: string | null;
  paymentInstructions: string | null;
  internalNote: string | null;
  subtotal: string;
  discountTotal: string;
  taxRate: string;
  taxAmount: string;
  shippingCost: string;
  grandTotal: string;
}

const SELECT_INVOICE = `
  SELECT inv.*,
         (inv.status = 'issued' AND inv.due_date < ${TODAY_SQL}) AS is_overdue,
         inq.reference_code AS inquiry_reference_code,
         inq.status AS inquiry_status
    FROM invoices inv
    JOIN inquiries inq ON inq.id = inv.inquiry_id`;

@Injectable()
export class InvoicesRepository {
  constructor(private readonly db: DatabaseService) {}

  get database(): DatabaseService {
    return this.db;
  }

  async today(): Promise<string> {
    const { rows } = await this.db.query<{ today: string }>(`SELECT ${TODAY_SQL} AS today`);
    return rows[0].today;
  }

  /** Locks the inquiry row so two admins cannot create two invoices for it at the same time. */
  async lockInquiry(tx: Queryable, inquiryId: string): Promise<InquirySourceRow | null> {
    const { rows } = await tx.query<InquirySourceRow>(
      `SELECT id, reference_code, customer_name, company_name, whatsapp_number, email, status
         FROM inquiries WHERE id = $1 FOR UPDATE`,
      [inquiryId],
    );
    return rows[0] ?? null;
  }

  async inquiryItems(tx: Queryable, inquiryId: string): Promise<InquirySourceItemRow[]> {
    const { rows } = await tx.query<InquirySourceItemRow>(
      `SELECT product_id, product_name_snapshot, sku_snapshot, variant_name_snapshot, quantity, customer_note
         FROM inquiry_items WHERE inquiry_id = $1 ORDER BY sort_order`,
      [inquiryId],
    );
    return rows;
  }

  async activeInvoiceId(tx: Queryable, inquiryId: string): Promise<string | null> {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT id FROM invoices WHERE inquiry_id = $1 AND status <> 'void' LIMIT 1`,
      [inquiryId],
    );
    return rows[0]?.id ?? null;
  }

  async defaultPaymentInstructions(tx: Queryable): Promise<string | null> {
    const { rows } = await tx.query<{ value: unknown }>(`SELECT value FROM settings WHERE key = 'invoice.payment_instructions'`);
    const value = rows[0]?.value;
    return typeof value === 'string' && value.trim() !== '' ? value : null;
  }

  async insertDraft(
    tx: Queryable,
    v: { inquiryId: string; createdBy: string; values: DraftValues },
  ): Promise<string> {
    const d = v.values;
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO invoices
         (inquiry_id, created_by, customer_name, company_name, whatsapp_number, email, billing_address,
          issue_date, due_date, notes, payment_instructions, internal_note,
          subtotal, discount_total, tax_rate, tax_amount, shipping_cost, grand_total)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       RETURNING id`,
      [
        v.inquiryId, v.createdBy, d.customerName, d.companyName, d.whatsappNumber, d.email, d.billingAddress,
        d.issueDate, d.dueDate, d.notes, d.paymentInstructions, d.internalNote,
        d.subtotal, d.discountTotal, d.taxRate, d.taxAmount, d.shippingCost, d.grandTotal,
      ],
    );
    return rows[0].id;
  }

  async updateDraft(tx: Queryable, id: string, d: DraftValues): Promise<void> {
    await tx.query(
      `UPDATE invoices
          SET customer_name = $2, company_name = $3, whatsapp_number = $4, email = $5, billing_address = $6,
              issue_date = $7, due_date = $8, notes = $9, payment_instructions = $10, internal_note = $11,
              subtotal = $12, discount_total = $13, tax_rate = $14, tax_amount = $15, shipping_cost = $16, grand_total = $17
        WHERE id = $1 AND status = 'draft'`,
      [
        id, d.customerName, d.companyName, d.whatsappNumber, d.email, d.billingAddress,
        d.issueDate, d.dueDate, d.notes, d.paymentInstructions, d.internalNote,
        d.subtotal, d.discountTotal, d.taxRate, d.taxAmount, d.shippingCost, d.grandTotal,
      ],
    );
  }

  async replaceItems(tx: Queryable, invoiceId: string, items: NewInvoiceItem[]): Promise<void> {
    await tx.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [invoiceId]);
    for (const [index, item] of items.entries()) {
      await tx.query(
        `INSERT INTO invoice_items
           (invoice_id, product_id, product_name_snapshot, sku_snapshot, variant_name_snapshot, description, unit,
            quantity, unit_price, discount_amount, line_total, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          invoiceId, item.productId, item.productName, item.sku, item.variantName, item.description, item.unit,
          item.quantity, item.unitPrice, item.discountAmount, item.lineTotal, index,
        ],
      );
    }
  }

  /** Product ids that still exist (archived ones included), used to keep item links valid. */
  async existingProductIds(tx: Queryable, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const { rows } = await tx.query<{ id: string }>(`SELECT id FROM products WHERE id = ANY($1::uuid[])`, [ids]);
    return new Set(rows.map((r) => r.id));
  }

  async findById(id: string, tx: Queryable = this.db, forUpdate = false): Promise<InvoiceRow | null> {
    const { rows } = await tx.query<InvoiceRow>(
      `${SELECT_INVOICE} WHERE inv.id = $1${forUpdate ? ' FOR UPDATE OF inv' : ''}`,
      [id],
    );
    return rows[0] ?? null;
  }

  async findByTokenHash(tokenHash: Buffer): Promise<InvoiceRow | null> {
    const { rows } = await this.db.query<InvoiceRow>(
      `${SELECT_INVOICE} WHERE inv.public_token_hash = $1 AND inv.status <> 'draft'`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  async itemsOf(invoiceId: string, tx: Queryable = this.db): Promise<InvoiceItemRow[]> {
    const { rows } = await tx.query<InvoiceItemRow>(
      `SELECT id, product_id, product_name_snapshot, sku_snapshot, variant_name_snapshot, description, unit,
              quantity, unit_price, discount_amount, line_total
         FROM invoice_items WHERE invoice_id = $1 ORDER BY sort_order`,
      [invoiceId],
    );
    return rows;
  }

  async list(opts: { status?: InvoiceStatus; overdue?: boolean; inquiryId?: string; q?: string; page: number; pageSize: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.status) {
      params.push(opts.status);
      where.push(`inv.status = $${params.length}`);
    }
    if (opts.overdue) {
      where.push(`inv.status = 'issued' AND inv.due_date < ${TODAY_SQL}`);
    }
    if (opts.inquiryId) {
      params.push(opts.inquiryId);
      where.push(`inv.inquiry_id = $${params.length}`);
    }
    if (opts.q) {
      params.push(likeContains(opts.q));
      const p = `$${params.length}`;
      where.push(
        `(inv.invoice_number ILIKE ${p} ESCAPE '\\' OR inv.customer_name ILIKE ${p} ESCAPE '\\'
          OR inv.company_name ILIKE ${p} ESCAPE '\\' OR inq.reference_code ILIKE ${p} ESCAPE '\\')`,
      );
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number(
      (
        await this.db.query<{ n: string }>(
          `SELECT count(*) AS n FROM invoices inv JOIN inquiries inq ON inq.id = inv.inquiry_id ${whereSql}`,
          params,
        )
      ).rows[0].n,
    );
    params.push(opts.pageSize, (opts.page - 1) * opts.pageSize);
    const { rows } = await this.db.query<InvoiceRow & { item_count: number }>(
      `SELECT sub.*, (SELECT count(*)::int FROM invoice_items it WHERE it.invoice_id = sub.id) AS item_count
         FROM (${SELECT_INVOICE} ${whereSql}
               ORDER BY inv.created_at DESC, inv.id
               LIMIT $${params.length - 1} OFFSET $${params.length}) sub
        ORDER BY sub.created_at DESC, sub.id`,
      params,
    );
    return { rows, total };
  }

  async statusCounts(): Promise<Record<string, number>> {
    const { rows } = await this.db.query<{ status: string; n: number; overdue: number }>(
      `SELECT status, count(*)::int AS n,
              count(*) FILTER (WHERE status = 'issued' AND due_date < ${TODAY_SQL})::int AS overdue
         FROM invoices GROUP BY status`,
    );
    const counts: Record<string, number> = Object.fromEntries(rows.map((r) => [r.status, r.n]));
    counts.overdue = rows.reduce((sum, r) => sum + r.overdue, 0);
    return counts;
  }

  async deleteDraft(tx: Queryable, id: string): Promise<void> {
    await tx.query(`DELETE FROM invoices WHERE id = $1 AND status = 'draft'`, [id]);
  }

  async issue(
    tx: Queryable,
    id: string,
    v: { invoiceNumber: string; tokenHash: Buffer; issueDate: string; dueDate: string },
  ): Promise<void> {
    await tx.query(
      `UPDATE invoices
          SET status = 'issued', invoice_number = $2, public_token_hash = $3, issue_date = $4, due_date = $5, issued_at = now()
        WHERE id = $1 AND status = 'draft'`,
      [id, v.invoiceNumber, v.tokenHash, v.issueDate, v.dueDate],
    );
  }

  async setTokenHash(tx: Queryable, id: string, tokenHash: Buffer): Promise<void> {
    await tx.query(`UPDATE invoices SET public_token_hash = $2 WHERE id = $1`, [id, tokenHash]);
  }

  async markPaid(
    tx: Queryable,
    id: string,
    v: { paidAt: string; method: PaymentMethod; reference: string | null; note: string | null; recordedBy: string },
  ): Promise<void> {
    await tx.query(
      `UPDATE invoices
          SET status = 'paid', paid_at = $2, payment_method = $3, payment_reference = $4, payment_note = $5,
              payment_recorded_at = now(), payment_recorded_by = $6
        WHERE id = $1 AND status = 'issued'`,
      [id, v.paidAt, v.method, v.reference, v.note, v.recordedBy],
    );
  }

  async voidInvoice(tx: Queryable, id: string, reason: string): Promise<void> {
    await tx.query(
      `UPDATE invoices SET status = 'void', voided_at = now(), void_reason = $2 WHERE id = $1 AND status = 'issued'`,
      [id, reason],
    );
  }

  /** Concurrency-safe next number for `scope` in `period` (single atomic upsert). */
  async nextCounter(tx: Queryable, scope: string, period: string): Promise<number> {
    const { rows } = await tx.query<{ last_value: number }>(
      `INSERT INTO document_counters (scope, period, last_value) VALUES ($1, $2, 1)
       ON CONFLICT (scope, period) DO UPDATE SET last_value = document_counters.last_value + 1
       RETURNING last_value`,
      [scope, period],
    );
    return rows[0].last_value;
  }

  /** Marks the inquiry "closed" (Selesai). Returns the previous status, or null when it was already closed. */
  async closeInquiry(tx: Queryable, inquiryId: string): Promise<string | null> {
    const { rows } = await tx.query<{ previous: string }>(
      `UPDATE inquiries i SET status = 'closed'
         FROM (SELECT id, status AS previous FROM inquiries WHERE id = $1 FOR UPDATE) prev
        WHERE i.id = prev.id AND prev.previous <> 'closed'
        RETURNING prev.previous`,
      [inquiryId],
    );
    return rows[0]?.previous ?? null;
  }

  async audit(
    tx: Queryable,
    entry: {
      entityType: 'invoice' | 'inquiry';
      entityId: string;
      action: string;
      actorUserId: string | null;
      actorType: 'admin' | 'customer' | 'system';
      data?: unknown;
    },
  ): Promise<void> {
    await tx.query(
      `INSERT INTO audit_logs (entity_type, entity_id, action, actor_user_id, actor_type, data)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [entry.entityType, entry.entityId, entry.action, entry.actorUserId, entry.actorType, JSON.stringify(entry.data ?? {})],
    );
  }
}
