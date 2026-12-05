// Requires the docker compose infrastructure (PostgreSQL + MinIO) and the root .env.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { DatabaseService } from '../src/database/database.service.js';
import { setupApp } from '../src/setup-app.js';

describe('Invoices (e2e)', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let token: string;
  let categoryId: string;
  let productId: string;
  const sfx = randomBytes(4).toString('hex');
  const mail = `e2e-inv-${sfx}@test.local`;
  const pw = `pw-${randomBytes(12).toString('hex')}`;
  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, ['http://localhost:3000']);
    await app.init();
    db = app.get(DatabaseService);
    await db.query(`INSERT INTO users (name, email, password_hash, role) VALUES ('E2E', $1, $2, 'admin')`, [mail, await hashPassword(pw)]);
    token = (await http().post('/api/v1/admin/auth/login').send({ email: mail, password: pw })).body.data.token;
    categoryId = (await http().post('/api/v1/admin/categories').set(auth()).send({ name: `E2E Inv ${sfx}`, slug: `e2e-inv-${sfx}` })).body.data.id;
    productId = (
      await http()
        .post('/api/v1/admin/products')
        .set(auth())
        .send({ name: `E2E Inv Produk ${sfx}`, slug: `e2e-inv-p-${sfx}`, sku: `E2E-INV-${sfx}`, categoryId, status: 'published' })
        .expect(201)
    ).body.data.id;
  });

  afterAll(async () => {
    const inquiries = `SELECT id FROM inquiries WHERE customer_name LIKE $1`;
    await db.query(`DELETE FROM invoices WHERE inquiry_id IN (${inquiries})`, [`E2E ${sfx}%`]);
    await db.query(`DELETE FROM inquiries WHERE customer_name LIKE $1`, [`E2E ${sfx}%`]);
    await db.query(`DELETE FROM products WHERE slug = $1`, [`e2e-inv-p-${sfx}`]);
    await db.query(`DELETE FROM categories WHERE slug = $1`, [`e2e-inv-${sfx}`]);
    await db.query(`DELETE FROM users WHERE email = $1`, [mail]);
    await app.close();
  });

  async function newInquiry(): Promise<string> {
    const res = await http()
      .post('/api/v1/inquiries')
      .send({ customerName: `E2E ${sfx} Sari`, companyName: 'PT Uji', whatsappNumber: '0812-1111-2222', items: [{ productId, quantity: 10 }] })
      .expect(201);
    const row = await db.query<{ id: string }>(`SELECT id FROM inquiries WHERE reference_code = $1`, [res.body.data.referenceCode]);
    return row.rows[0].id;
  }

  const draftBody = (extra: Record<string, unknown> = {}) => ({
    customerName: `E2E ${sfx} Sari / PT Uji`,
    whatsappNumber: '0812-1111-2222',
    issueDate: '2026-12-01',
    dueDate: '2026-12-15',
    paymentInstructions: 'Transfer ke rekening perusahaan',
    internalNote: 'harga nego final',
    discountTotal: 100_000,
    taxRate: 11,
    shippingCost: 75_000,
    items: [
      { productId, productName: `E2E Inv Produk ${sfx}`, sku: `E2E-INV-${sfx}`, quantity: 10, unitPrice: 85_000, discountAmount: 50_000 },
      { productName: 'Ongkos pemasangan', quantity: 3, unitPrice: 1_200_000 },
    ],
    ...extra,
  });

  it('admin endpoints require a session', async () => {
    await http().get('/api/v1/admin/invoices').expect(401);
  });

  it('runs draft → issue → public link → paid, closing the inquiry', async () => {
    const inquiryId = await newInquiry();

    const created = await http().post(`/api/v1/admin/inquiries/${inquiryId}/invoices`).set(auth()).expect(201);
    const invoice = created.body.data;
    expect(invoice).toMatchObject({ status: 'draft', invoiceNumber: null, customerName: `E2E ${sfx} Sari / PT Uji`, companyName: null, grandTotal: '0.00' });
    expect(invoice.items).toEqual([expect.objectContaining({ productId, quantity: 10, unitPrice: '0.00' })]);

    // Only one active invoice per inquiry.
    await http().post(`/api/v1/admin/inquiries/${inquiryId}/invoices`).set(auth()).expect(409);

    // A draft without prices cannot be issued.
    await http().post(`/api/v1/admin/invoices/${invoice.id}/issue`).set(auth()).expect(400);

    // Totals come from the server, whatever the client believes.
    const updated = await http().put(`/api/v1/admin/invoices/${invoice.id}`).set(auth()).send(draftBody()).expect(200);
    expect(updated.body.data).toMatchObject({
      subtotal: '4400000.00',
      discountTotal: '100000.00',
      taxAmount: '473000.00',
      shippingCost: '75000.00',
      grandTotal: '4848000.00',
      whatsappNumber: '+6281211112222',
    });
    expect(updated.body.data.items.map((i: { lineTotal: string }) => i.lineTotal)).toEqual(['800000.00', '3600000.00']);
    await http().put(`/api/v1/admin/invoices/${invoice.id}`).set(auth()).send(draftBody({ grandTotal: 1 })).expect(400);
    await http().put(`/api/v1/admin/invoices/${invoice.id}`).set(auth()).send(draftBody({ discountTotal: 99_000_000 })).expect(400);
    await http().put(`/api/v1/admin/invoices/${invoice.id}`).set(auth()).send(draftBody({ dueDate: '2026-11-01' })).expect(400);

    const issued = await http().post(`/api/v1/admin/invoices/${invoice.id}/issue`).set(auth()).expect(200);
    const publicToken: string = issued.body.data.publicToken;
    expect(publicToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.body.data.invoice).toMatchObject({ status: 'issued', invoiceNumber: expect.stringMatching(/^INV-2026-\d{6}$/) });
    const stored = await db.query(`SELECT public_token_hash FROM invoices WHERE id = $1`, [invoice.id]);
    expect(stored.rows[0].public_token_hash.toString('base64url')).not.toBe(publicToken);

    // Issued invoices are locked.
    await http().put(`/api/v1/admin/invoices/${invoice.id}`).set(auth()).send(draftBody()).expect(409);
    await http().delete(`/api/v1/admin/invoices/${invoice.id}`).set(auth()).expect(409);

    const pub = await http().get(`/api/v1/invoices/public/${publicToken}`).expect(200);
    expect(pub.body.data).toMatchObject({ status: 'issued', grandTotal: '4848000.00', paymentInstructions: 'Transfer ke rekening perusahaan' });
    expect(pub.body.data).not.toHaveProperty('internalNote');
    expect(pub.body.data).not.toHaveProperty('id');
    expect(pub.body.data.items[0]).not.toHaveProperty('productId');
    await http().get(`/api/v1/invoices/public/${'A'.repeat(43)}`).expect(404);
    await http().get('/api/v1/invoices/public/short').expect(404);

    // Regenerating the link revokes the old one.
    const regenerated = await http().post(`/api/v1/admin/invoices/${invoice.id}/regenerate-link`).set(auth()).expect(200);
    await http().get(`/api/v1/invoices/public/${publicToken}`).expect(404);
    await http().get(`/api/v1/invoices/public/${regenerated.body.data.publicToken}`).expect(200);

    await http().post(`/api/v1/admin/invoices/${invoice.id}/mark-paid`).set(auth()).send({ paidAt: '2999-01-01', paymentMethod: 'bank_transfer' }).expect(400);
    await http().post(`/api/v1/admin/invoices/${invoice.id}/mark-paid`).set(auth()).send({ paidAt: '2026-12-02', paymentMethod: 'crypto' }).expect(400);
    const paid = await http()
      .post(`/api/v1/admin/invoices/${invoice.id}/mark-paid`)
      .set(auth())
      .send({ paidAt: '2026-12-02', paymentMethod: 'bank_transfer', paymentReference: 'TRX-001' })
      .expect(200);
    expect(paid.body.data).toMatchObject({ status: 'paid', paidAt: '2026-12-02', paymentReference: 'TRX-001', inquiryStatus: 'closed' });
    await http().post(`/api/v1/admin/invoices/${invoice.id}/mark-paid`).set(auth()).send({ paidAt: '2026-12-02', paymentMethod: 'cash' }).expect(409);
    await http().post(`/api/v1/admin/invoices/${invoice.id}/void`).set(auth()).send({ reason: 'salah' }).expect(409);

    const audit = await db.query(`SELECT action FROM audit_logs WHERE entity_type = 'invoice' AND entity_id = $1 ORDER BY id`, [invoice.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(['created', 'draft_updated', 'issued', 'link_regenerated', 'marked_paid']);
    const inquiryAudit = await db.query(
      `SELECT data FROM audit_logs WHERE entity_type = 'inquiry' AND entity_id = $1 AND action = 'status_changed'`,
      [inquiryId],
    );
    expect(inquiryAudit.rows[0].data).toMatchObject({ to: 'closed', reason: 'invoice_paid' });
  });

  it('voids an issued invoice and allows a replacement; drafts can be deleted', async () => {
    const inquiryId = await newInquiry();
    const first = (await http().post(`/api/v1/admin/inquiries/${inquiryId}/invoices`).set(auth()).expect(201)).body.data;
    await http().put(`/api/v1/admin/invoices/${first.id}`).set(auth()).send(draftBody()).expect(200);
    const issued = await http().post(`/api/v1/admin/invoices/${first.id}/issue`).set(auth()).expect(200);

    await http().post(`/api/v1/admin/invoices/${first.id}/void`).set(auth()).send({ reason: '' }).expect(400);
    const voided = await http().post(`/api/v1/admin/invoices/${first.id}/void`).set(auth()).send({ reason: 'Harga salah ketik' }).expect(200);
    expect(voided.body.data).toMatchObject({ status: 'void', voidReason: 'Harga salah ketik' });
    // The customer still sees the cancellation, but not the internal reason.
    const pub = await http().get(`/api/v1/invoices/public/${issued.body.data.publicToken}`).expect(200);
    expect(pub.body.data.status).toBe('void');
    expect(pub.body.data).not.toHaveProperty('voidReason');

    const second = (await http().post(`/api/v1/admin/inquiries/${inquiryId}/invoices`).set(auth()).expect(201)).body.data;
    await http().delete(`/api/v1/admin/invoices/${second.id}`).set(auth()).expect(204);
    await http().get(`/api/v1/admin/invoices/${second.id}`).set(auth()).expect(404);

    const list = await http().get('/api/v1/admin/invoices').query({ inquiryId }).set(auth()).expect(200);
    expect(list.body.data.map((i: { id: string }) => i.id)).toEqual([first.id]);
    expect(list.body.meta.statusCounts).toHaveProperty('overdue');
    await http().get('/api/v1/admin/invoices').query({ overdue: 'maybe' }).set(auth()).expect(400);
  });

  it('flags issued invoices past their due date as overdue', async () => {
    const inquiryId = await newInquiry();
    const inv = (await http().post(`/api/v1/admin/inquiries/${inquiryId}/invoices`).set(auth()).expect(201)).body.data;
    await http().put(`/api/v1/admin/invoices/${inv.id}`).set(auth()).send(draftBody({ issueDate: '2025-01-01', dueDate: '2025-01-15' })).expect(200);
    await http().post(`/api/v1/admin/invoices/${inv.id}/issue`).set(auth()).expect(200);
    const list = await http().get('/api/v1/admin/invoices').query({ overdue: 'true', inquiryId }).set(auth()).expect(200);
    expect(list.body.data).toEqual([expect.objectContaining({ id: inv.id, isOverdue: true, invoiceNumber: expect.stringMatching(/^INV-2025-/) })]);
  });

  it('refuses invoices for cancelled inquiries', async () => {
    const inquiryId = await newInquiry();
    await http().patch(`/api/v1/admin/inquiries/${inquiryId}`).set(auth()).send({ status: 'cancelled' }).expect(200);
    await http().post(`/api/v1/admin/inquiries/${inquiryId}/invoices`).set(auth()).expect(409);
  });
});
