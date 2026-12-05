// Requires the docker compose infrastructure (PostgreSQL + MinIO) and the root .env.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { todayInJakarta } from '../src/dashboard/dashboard-range.js';
import { DatabaseService } from '../src/database/database.service.js';
import { setupApp } from '../src/setup-app.js';

// Other e2e files may write inquiries concurrently, so totals are compared with ">=" and exact
// assertions are made on this file's own product.
describe('Dashboard (e2e)', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let token: string;
  let categoryId: string;
  let productId: string;
  const sfx = randomBytes(4).toString('hex');
  const mail = `e2e-dash-${sfx}@test.local`;
  const pw = `pw-${randomBytes(12).toString('hex')}`;
  const http = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${token}` });
  const summary = async (range = '7d') =>
    (await http().get(`/api/v1/admin/dashboard/sales-interest?range=${range}`).set(auth()).expect(200)).body.data;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app, ['http://localhost:3000']);
    await app.init();
    db = app.get(DatabaseService);
    await db.query(`INSERT INTO users (name, email, password_hash, role) VALUES ('E2E', $1, $2, 'admin')`, [mail, await hashPassword(pw)]);
    token = (await http().post('/api/v1/admin/auth/login').send({ email: mail, password: pw })).body.data.token;
    categoryId = (await http().post('/api/v1/admin/categories').set(auth()).send({ name: `E2E Dash ${sfx}`, slug: `e2e-dash-${sfx}` })).body.data.id;
    productId = (
      await http()
        .post('/api/v1/admin/products')
        .set(auth())
        .send({ name: `E2E Dash Produk ${sfx}`, slug: `e2e-dash-p-${sfx}`, sku: `E2E-DASH-${sfx}`, categoryId, status: 'published' })
        .expect(201)
    ).body.data.id;
  });

  afterAll(async () => {
    const inquiries = `SELECT id FROM inquiries WHERE customer_name LIKE $1`;
    await db.query(`DELETE FROM invoices WHERE inquiry_id IN (${inquiries})`, [`E2E ${sfx}%`]);
    await db.query(`DELETE FROM inquiries WHERE customer_name LIKE $1`, [`E2E ${sfx}%`]);
    await db.query(`DELETE FROM products WHERE slug = $1`, [`e2e-dash-p-${sfx}`]);
    await db.query(`DELETE FROM categories WHERE slug = $1`, [`e2e-dash-${sfx}`]);
    await db.query(`DELETE FROM users WHERE email = $1`, [mail]);
    await app.close();
  });

  it('requires a session and a known range', async () => {
    await http().get('/api/v1/admin/dashboard/sales-interest').expect(401);
    await http().get('/api/v1/admin/dashboard/sales-interest?range=1y').set(auth()).expect(400);
  });

  it('returns zero-filled buckets for each range', async () => {
    const today = todayInJakarta();
    const week = await summary('7d');
    expect(week.range).toMatchObject({ key: '7d', granularity: 'day', to: today });
    expect(week.interest.series).toHaveLength(7);
    expect(week.sales.series).toHaveLength(7);
    expect(week.interest.series.at(-1).bucket).toBe(today);
    expect((await summary('30d')).interest.series).toHaveLength(30);
    expect((await summary('12m')).range.granularity).toBe('month');
    expect((await summary()).sales.series[0]).toEqual({ bucket: expect.any(String), closed: expect.any(Number), revenue: expect.any(String) });
  });

  it('counts a new inquiry as interest and a paid invoice as a sale', async () => {
    const before = await summary();
    const today = todayInJakarta();

    const created = await http()
      .post('/api/v1/inquiries')
      .send({ customerName: `E2E ${sfx} Dewi`, whatsappNumber: '0812-3333-4444', items: [{ productId, quantity: 40 }] })
      .expect(201);
    const inquiryId = (await db.query<{ id: string }>(`SELECT id FROM inquiries WHERE reference_code = $1`, [created.body.data.referenceCode]))
      .rows[0].id;

    const afterInquiry = await summary();
    expect(afterInquiry.interest.inquiries.current).toBeGreaterThanOrEqual(before.interest.inquiries.current + 1);
    expect(afterInquiry.interest.units).toBeGreaterThanOrEqual(before.interest.units + 40);
    expect(afterInquiry.interest.pendingNew).toBeGreaterThanOrEqual(1);
    expect(afterInquiry.interest.series.at(-1).inquiries).toBeGreaterThanOrEqual(1);

    // Invoice for 40 × 25,000,000 = 1,000,000,000, large enough to top the best sellers.
    const invoiceId = (await http().post(`/api/v1/admin/inquiries/${inquiryId}/invoices`).set(auth()).expect(201)).body.data.id;
    await http()
      .put(`/api/v1/admin/invoices/${invoiceId}`)
      .set(auth())
      .send({
        customerName: `E2E ${sfx} Dewi`,
        issueDate: today,
        dueDate: today,
        discountTotal: 0,
        taxRate: 0,
        shippingCost: 0,
        items: [{ productId, productName: `E2E Dash Produk ${sfx}`, quantity: 40, unitPrice: 25_000_000 }],
      })
      .expect(200);
    await http().post(`/api/v1/admin/invoices/${invoiceId}/issue`).set(auth()).expect(200);

    const issued = await summary();
    expect(Number(issued.sales.outstanding.amount)).toBeGreaterThanOrEqual(1_000_000_000);

    await http().post(`/api/v1/admin/invoices/${invoiceId}/mark-paid`).set(auth()).send({ paidAt: today, paymentMethod: 'bank_transfer' }).expect(200);

    const after = await summary();
    expect(after.sales.closed.current).toBeGreaterThanOrEqual(before.sales.closed.current + 1);
    expect(Number(after.sales.revenue.current)).toBeGreaterThanOrEqual(Number(before.sales.revenue.current) + 1_000_000_000);
    expect(after.sales.paidInvoices).toBeGreaterThanOrEqual(before.sales.paidInvoices + 1);
    expect(Number(after.sales.series.at(-1).revenue)).toBeGreaterThanOrEqual(1_000_000_000);
    expect(after.sales.series.at(-1).closed).toBeGreaterThanOrEqual(1);
    expect(after.sales.topProducts[0]).toEqual({
      productId,
      name: `E2E Dash Produk ${sfx}`,
      sku: `E2E-DASH-${sfx}`,
      units: 40,
      amount: '1000000000.00',
      invoices: 1,
    });
  });

  it('flags inquiries closed by hand without a paid invoice', async () => {
    const before = await summary();
    const created = await http()
      .post('/api/v1/inquiries')
      .send({ customerName: `E2E ${sfx} Manual`, whatsappNumber: '0812-5555-6666', items: [{ productId, quantity: 1 }] })
      .expect(201);
    const inquiryId = (await db.query<{ id: string }>(`SELECT id FROM inquiries WHERE reference_code = $1`, [created.body.data.referenceCode]))
      .rows[0].id;
    await http().patch(`/api/v1/admin/inquiries/${inquiryId}`).set(auth()).send({ status: 'closed' }).expect(200);

    const after = await summary();
    expect(after.sales.closed.current).toBeGreaterThanOrEqual(before.sales.closed.current + 1);
    expect(after.sales.closedWithoutPaidInvoice).toBeGreaterThanOrEqual(before.sales.closedWithoutPaidInvoice + 1);
  });
});
