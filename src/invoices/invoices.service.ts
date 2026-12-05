import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { pageMeta } from '../common/dto/pagination.dto.js';
import { emptyToNull } from '../common/utils/sql.js';
import type { SessionUser } from '../auth/sessions.repository.js';
import { normalizeWhatsapp } from '../inquiries/inquiries.service.js';
import type { AdminInvoiceQueryDto, MarkPaidDto, UpdateInvoiceDto, VoidInvoiceDto } from './dto/invoice.dto.js';
import { calculateInvoiceTotals, formatCents, InvoiceTotalsError, toCents } from './invoice-totals.js';
import {
  InvoicesRepository,
  type DraftValues,
  type InvoiceItemRow,
  type InvoiceRow,
  type NewInvoiceItem,
} from './invoices.repository.js';

/** 32 random bytes, base64url: 43 characters. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The invoice has a single "Nama / Perusahaan" field. Older inquiries stored the company separately,
 * so it is folded into the name when a draft is created.
 */
export function combineNameAndCompany(name: string, company: string | null): string {
  const c = company?.trim();
  if (!c || name.toLowerCase().includes(c.toLowerCase())) return name;
  return `${name} / ${c}`;
}

export function formatInvoiceNumber(year: number, sequence: number): string {
  return `INV-${year}-${String(sequence).padStart(6, '0')}`;
}

export function newPublicToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

const toItem = (r: InvoiceItemRow) => ({
  id: r.id,
  productId: r.product_id,
  productName: r.product_name_snapshot,
  sku: r.sku_snapshot,
  variantName: r.variant_name_snapshot,
  description: r.description,
  unit: r.unit,
  quantity: r.quantity,
  unitPrice: r.unit_price,
  discountAmount: r.discount_amount,
  lineTotal: r.line_total,
});

const toPublicItem = (r: InvoiceItemRow) => {
  const { id: _id, productId: _productId, ...rest } = toItem(r);
  return rest;
};

const toInvoice = (r: InvoiceRow) => ({
  id: r.id,
  inquiryId: r.inquiry_id,
  inquiryReferenceCode: r.inquiry_reference_code,
  inquiryStatus: r.inquiry_status,
  invoiceNumber: r.invoice_number,
  status: r.status,
  isOverdue: r.is_overdue,
  currency: r.currency,
  issueDate: r.issue_date,
  dueDate: r.due_date,
  customerName: r.customer_name,
  companyName: r.company_name,
  whatsappNumber: r.whatsapp_number,
  email: r.email,
  billingAddress: r.billing_address,
  notes: r.notes,
  paymentInstructions: r.payment_instructions,
  internalNote: r.internal_note,
  subtotal: r.subtotal,
  discountTotal: r.discount_total,
  taxRate: r.tax_rate,
  taxAmount: r.tax_amount,
  shippingCost: r.shipping_cost,
  grandTotal: r.grand_total,
  issuedAt: r.issued_at,
  paidAt: r.paid_at,
  paymentMethod: r.payment_method,
  paymentReference: r.payment_reference,
  paymentNote: r.payment_note,
  paymentRecordedAt: r.payment_recorded_at,
  voidedAt: r.voided_at,
  voidReason: r.void_reason,
  hasPublicLink: r.status !== 'draft',
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

@Injectable()
export class InvoicesService {
  constructor(private readonly repo: InvoicesRepository) {}

  /** Creates a draft invoice from an inquiry, copying its items (prices start at 0 for the admin to fill in). */
  async createFromInquiry(inquiryId: string, admin: SessionUser) {
    const id = await this.repo.database.transaction(async (tx) => {
      const inquiry = await this.repo.lockInquiry(tx, inquiryId);
      if (!inquiry) throw new NotFoundException('Permintaan tidak ditemukan');
      if (inquiry.status === 'cancelled') throw new ConflictException('Permintaan sudah dibatalkan; invoice tidak dapat dibuat');
      const existing = await this.repo.activeInvoiceId(tx, inquiryId);
      if (existing) {
        throw new ConflictException({ message: 'Permintaan ini sudah memiliki invoice aktif', details: { invoiceId: existing } });
      }

      const sourceItems = await this.repo.inquiryItems(tx, inquiryId);
      const items: NewInvoiceItem[] = sourceItems.map((i) => ({
        productId: i.product_id,
        productName: i.product_name_snapshot,
        sku: i.sku_snapshot,
        variantName: i.variant_name_snapshot,
        description: null,
        unit: null,
        quantity: i.quantity,
        unitPrice: '0.00',
        discountAmount: '0.00',
        lineTotal: '0.00',
      }));
      const values: DraftValues = {
        customerName: combineNameAndCompany(inquiry.customer_name, inquiry.company_name),
        companyName: null,
        whatsappNumber: inquiry.whatsapp_number,
        email: inquiry.email,
        billingAddress: null,
        issueDate: null,
        dueDate: null,
        notes: null,
        paymentInstructions: await this.repo.defaultPaymentInstructions(tx),
        internalNote: null,
        subtotal: '0.00',
        discountTotal: '0.00',
        taxRate: '0.00',
        taxAmount: '0.00',
        shippingCost: '0.00',
        grandTotal: '0.00',
      };
      const invoiceId = await this.repo.insertDraft(tx, { inquiryId, createdBy: admin.user_id, values });
      await this.repo.replaceItems(tx, invoiceId, items);
      await this.repo.audit(tx, {
        entityType: 'invoice',
        entityId: invoiceId,
        action: 'created',
        actorUserId: admin.user_id,
        actorType: 'admin',
        data: { inquiryId, itemCount: items.length },
      });
      return invoiceId;
    });
    return this.getAdmin(id);
  }

  async listAdmin(q: AdminInvoiceQueryDto) {
    const [{ rows, total }, counts] = await Promise.all([
      this.repo.list({
        status: q.status,
        overdue: q.overdue,
        inquiryId: q.inquiryId,
        q: emptyToNull(q.q) ?? undefined,
        page: q.page,
        pageSize: q.pageSize,
      }),
      this.repo.statusCounts(),
    ]);
    return {
      data: rows.map((r) => ({ ...toInvoice(r), itemCount: r.item_count })),
      meta: { ...pageMeta(q.page, q.pageSize, total), statusCounts: counts },
    };
  }

  async getAdmin(id: string) {
    const row = await this.repo.findById(id);
    if (!row) throw new NotFoundException('Invoice tidak ditemukan');
    return { ...toInvoice(row), items: (await this.repo.itemsOf(id)).map(toItem) };
  }

  /** Replaces the whole draft (header, items) and recalculates the totals on the server. */
  async update(id: string, dto: UpdateInvoiceDto, admin: SessionUser) {
    if (dto.issueDate && dto.dueDate && dto.dueDate < dto.issueDate) {
      throw new BadRequestException({ message: 'Jatuh tempo tidak boleh sebelum tanggal invoice', details: { field: 'dueDate' } });
    }
    let whatsapp: string | null = null;
    if (emptyToNull(dto.whatsappNumber)) {
      whatsapp = normalizeWhatsapp(dto.whatsappNumber as string);
      if (!whatsapp) throw new BadRequestException({ message: 'Nomor WhatsApp tidak valid', details: { field: 'whatsappNumber' } });
    }

    let totals;
    try {
      totals = calculateInvoiceTotals({
        items: dto.items.map((i) => ({ quantity: i.quantity, unitPrice: i.unitPrice, discountAmount: i.discountAmount ?? 0 })),
        discountTotal: dto.discountTotal,
        taxRate: dto.taxRate,
        shippingCost: dto.shippingCost,
      });
    } catch (error) {
      if (error instanceof InvoiceTotalsError) throw new BadRequestException({ message: error.message, details: { field: error.field } });
      throw error;
    }

    await this.repo.database.transaction(async (tx) => {
      const current = await this.repo.findById(id, tx, true);
      if (!current) throw new NotFoundException('Invoice tidak ditemukan');
      if (current.status !== 'draft') {
        throw new ConflictException('Invoice yang sudah diterbitkan tidak dapat diubah. Batalkan lalu buat invoice baru.');
      }

      const requestedProductIds = [...new Set(dto.items.flatMap((i) => (i.productId ? [i.productId] : [])))];
      const knownProducts = await this.repo.existingProductIds(tx, requestedProductIds);
      const items: NewInvoiceItem[] = dto.items.map((item, index) => ({
        productId: item.productId && knownProducts.has(item.productId) ? item.productId : null,
        productName: item.productName,
        sku: emptyToNull(item.sku),
        variantName: emptyToNull(item.variantName),
        description: emptyToNull(item.description),
        unit: emptyToNull(item.unit),
        quantity: item.quantity,
        unitPrice: formatCents(toCents(item.unitPrice)),
        discountAmount: formatCents(toCents(item.discountAmount ?? 0)),
        lineTotal: totals.lineTotals[index],
      }));

      await this.repo.updateDraft(tx, id, {
        customerName: dto.customerName,
        companyName: emptyToNull(dto.companyName),
        whatsappNumber: whatsapp,
        email: emptyToNull(dto.email),
        billingAddress: emptyToNull(dto.billingAddress),
        issueDate: dto.issueDate ?? null,
        dueDate: dto.dueDate ?? null,
        notes: emptyToNull(dto.notes),
        paymentInstructions: emptyToNull(dto.paymentInstructions),
        internalNote: emptyToNull(dto.internalNote),
        subtotal: totals.subtotal,
        discountTotal: totals.discountTotal,
        taxRate: totals.taxRate,
        taxAmount: totals.taxAmount,
        shippingCost: totals.shippingCost,
        grandTotal: totals.grandTotal,
      });
      await this.repo.replaceItems(tx, id, items);
      await this.repo.audit(tx, {
        entityType: 'invoice',
        entityId: id,
        action: 'draft_updated',
        actorUserId: admin.user_id,
        actorType: 'admin',
        data: { grandTotal: totals.grandTotal, itemCount: items.length },
      });
    });
    return this.getAdmin(id);
  }

  async removeDraft(id: string, admin: SessionUser): Promise<void> {
    await this.repo.database.transaction(async (tx) => {
      const current = await this.repo.findById(id, tx, true);
      if (!current) throw new NotFoundException('Invoice tidak ditemukan');
      if (current.status !== 'draft') {
        throw new ConflictException('Hanya draft yang dapat dihapus. Invoice yang sudah terbit hanya dapat dibatalkan.');
      }
      await this.repo.deleteDraft(tx, id);
      await this.repo.audit(tx, {
        entityType: 'invoice',
        entityId: id,
        action: 'draft_deleted',
        actorUserId: admin.user_id,
        actorType: 'admin',
        data: { inquiryId: current.inquiry_id },
      });
    });
  }

  /**
   * Issues a draft: assigns the invoice number, locks the commercial content and creates the public link.
   * The raw token is returned only here (and when the link is regenerated); only its hash is stored.
   */
  async issue(id: string, admin: SessionUser) {
    const today = await this.repo.today();
    const { token } = await this.repo.database.transaction(async (tx) => {
      const current = await this.repo.findById(id, tx, true);
      if (!current) throw new NotFoundException('Invoice tidak ditemukan');
      if (current.status !== 'draft') throw new ConflictException('Invoice sudah diterbitkan');
      const items = await this.repo.itemsOf(id, tx);
      if (items.length === 0) throw new BadRequestException('Invoice minimal berisi satu item');
      if (items.some((i) => Number(i.unit_price) <= 0)) {
        throw new BadRequestException({ message: 'Semua item harus memiliki harga satuan', details: { field: 'items' } });
      }
      if (Number(current.grand_total) <= 0) throw new BadRequestException('Total invoice harus lebih dari 0');
      const issueDate = current.issue_date ?? today;
      if (!current.due_date) {
        throw new BadRequestException({ message: 'Tanggal jatuh tempo wajib diisi sebelum menerbitkan', details: { field: 'dueDate' } });
      }
      if (current.due_date < issueDate) {
        throw new BadRequestException({ message: 'Jatuh tempo tidak boleh sebelum tanggal invoice', details: { field: 'dueDate' } });
      }

      const year = Number(issueDate.slice(0, 4));
      const sequence = await this.repo.nextCounter(tx, 'invoice', String(year));
      const invoiceNumber = formatInvoiceNumber(year, sequence);
      const publicToken = newPublicToken();
      await this.repo.issue(tx, id, { invoiceNumber, tokenHash: publicToken.hash, issueDate, dueDate: current.due_date });
      await this.repo.audit(tx, {
        entityType: 'invoice',
        entityId: id,
        action: 'issued',
        actorUserId: admin.user_id,
        actorType: 'admin',
        data: { invoiceNumber, grandTotal: current.grand_total },
      });
      return publicToken;
    });
    return { invoice: await this.getAdmin(id), publicToken: token };
  }

  /** Replaces the public link. The previous link stops working immediately. */
  async regenerateLink(id: string, admin: SessionUser) {
    const { token } = await this.repo.database.transaction(async (tx) => {
      const current = await this.repo.findById(id, tx, true);
      if (!current) throw new NotFoundException('Invoice tidak ditemukan');
      if (current.status === 'draft') throw new ConflictException('Draft belum memiliki tautan publik');
      const publicToken = newPublicToken();
      await this.repo.setTokenHash(tx, id, publicToken.hash);
      await this.repo.audit(tx, { entityType: 'invoice', entityId: id, action: 'link_regenerated', actorUserId: admin.user_id, actorType: 'admin' });
      return publicToken;
    });
    return { invoice: await this.getAdmin(id), publicToken: token };
  }

  /** Records the payment received outside the system and closes the inquiry ("Selesai"). */
  async markPaid(id: string, dto: MarkPaidDto, admin: SessionUser) {
    const today = await this.repo.today();
    if (dto.paidAt > today) {
      throw new BadRequestException({ message: 'Tanggal pembayaran tidak boleh di masa depan', details: { field: 'paidAt' } });
    }
    await this.repo.database.transaction(async (tx) => {
      const current = await this.repo.findById(id, tx, true);
      if (!current) throw new NotFoundException('Invoice tidak ditemukan');
      if (current.status === 'paid') throw new ConflictException('Invoice sudah ditandai lunas');
      if (current.status !== 'issued') throw new ConflictException('Hanya invoice yang sudah terbit yang dapat ditandai lunas');

      await this.repo.markPaid(tx, id, {
        paidAt: dto.paidAt,
        method: dto.paymentMethod,
        reference: emptyToNull(dto.paymentReference),
        note: emptyToNull(dto.paymentNote),
        recordedBy: admin.user_id,
      });
      await this.repo.audit(tx, {
        entityType: 'invoice',
        entityId: id,
        action: 'marked_paid',
        actorUserId: admin.user_id,
        actorType: 'admin',
        data: { paidAt: dto.paidAt, paymentMethod: dto.paymentMethod, grandTotal: current.grand_total },
      });
      const previous = await this.repo.closeInquiry(tx, current.inquiry_id);
      if (previous) {
        await this.repo.audit(tx, {
          entityType: 'inquiry',
          entityId: current.inquiry_id,
          action: 'status_changed',
          actorUserId: admin.user_id,
          actorType: 'admin',
          data: { from: previous, to: 'closed', reason: 'invoice_paid', invoiceId: id },
        });
      }
    });
    return this.getAdmin(id);
  }

  async voidInvoice(id: string, dto: VoidInvoiceDto, admin: SessionUser) {
    await this.repo.database.transaction(async (tx) => {
      const current = await this.repo.findById(id, tx, true);
      if (!current) throw new NotFoundException('Invoice tidak ditemukan');
      if (current.status === 'draft') throw new ConflictException('Draft tidak perlu dibatalkan; hapus saja draft-nya');
      if (current.status === 'paid') throw new ConflictException('Invoice yang sudah lunas tidak dapat dibatalkan');
      if (current.status === 'void') throw new ConflictException('Invoice sudah dibatalkan');
      await this.repo.voidInvoice(tx, id, dto.reason);
      await this.repo.audit(tx, {
        entityType: 'invoice',
        entityId: id,
        action: 'voided',
        actorUserId: admin.user_id,
        actorType: 'admin',
        data: { reason: dto.reason },
      });
    });
    return this.getAdmin(id);
  }

  /** Customer view by public token. Drafts, unknown and malformed tokens are all "not found". */
  async getPublic(token: string) {
    if (!TOKEN_PATTERN.test(token)) throw new NotFoundException('Invoice tidak ditemukan');
    const row = await this.repo.findByTokenHash(hashToken(token));
    if (!row) throw new NotFoundException('Invoice tidak ditemukan');
    const items = await this.repo.itemsOf(row.id);
    return {
      invoiceNumber: row.invoice_number,
      status: row.status,
      isOverdue: row.is_overdue,
      currency: row.currency,
      issueDate: row.issue_date,
      dueDate: row.due_date,
      inquiryReferenceCode: row.inquiry_reference_code,
      customerName: row.customer_name,
      companyName: row.company_name,
      whatsappNumber: row.whatsapp_number,
      email: row.email,
      billingAddress: row.billing_address,
      notes: row.notes,
      paymentInstructions: row.payment_instructions,
      subtotal: row.subtotal,
      discountTotal: row.discount_total,
      taxRate: row.tax_rate,
      taxAmount: row.tax_amount,
      shippingCost: row.shipping_cost,
      grandTotal: row.grand_total,
      paidAt: row.paid_at,
      items: items.map(toPublicItem),
    };
  }
}
