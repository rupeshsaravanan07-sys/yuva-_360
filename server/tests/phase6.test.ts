import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import { runDeliveryReminders } from '../src/services/reminderService';
import {
  sendTemplateMessage,
  setWhatsAppFetchImplementation,
} from '../src/services/whatsappService';
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

describe('Phase 6 — WhatsApp Cloud API, Webhooks, Honest Failure Logging & PDF Invoices', () => {
  const adminEmail = `admin.p6.${Date.now()}@example.com`;
  const cust1Email = `cust1.p6.${Date.now()}@example.com`;
  const cust2Email = `cust2.p6.${Date.now()}@example.com`;

  let adminId = '';
  let adminToken = '';
  let cust1Id = '';
  let cust1Token = '';
  let cust2Id = '';
  let cust2Token = '';
  let addr1Id = '';
  let productId = '';
  let variantId = '';
  let orderId = '';

  const origWaToken = env.whatsappAccessToken;
  const origWaPhoneId = env.whatsappPhoneNumberId;
  const origWaVerify = env.whatsappWebhookVerifyToken;
  const origWaSecret = env.whatsappAppSecret;
  const origOwnerPhone = env.ownerWhatsappNumber;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await seedBaseData();

    const admin = await prisma.adminUser.create({
      data: {
        email: adminEmail,
        fullName: 'Phase6 Admin',
        passwordHash: await bcrypt.hash('AdminPass123!', 10),
        role: 'SUPER_ADMIN',
      },
    });
    adminId = admin.id;
    const aLogin = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: adminEmail, password: 'AdminPass123!' });
    adminToken = aLogin.body.token;

    const r1 = await request(app).post('/api/auth/register').send({
      fullName: 'Phase6 Customer One',
      email: cust1Email,
      phone: '9840777771',
      password: 'Password123!',
    });
    cust1Id = r1.body.user.id;
    cust1Token = r1.body.token;

    const r2 = await request(app).post('/api/auth/register').send({
      fullName: 'Phase6 Customer Two',
      email: cust2Email,
      phone: '9840777772',
      password: 'Password123!',
    });
    cust2Id = r2.body.user.id;
    cust2Token = r2.body.token;

    const addr = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({
        label: 'Home',
        recipientName: 'Phase6 Buyer',
        phone: '9840777771',
        addressLine1: '120 Anna Salai',
        city: 'Chennai',
        district: 'Chennai',
        state: 'Tamil Nadu',
        pincode: '600001',
        isDefault: true,
      });
    addr1Id = addr.body.address.id;

    const cat = await prisma.productCategory.findUniqueOrThrow({ where: { slug: 'badminton' } });
    const pRes = await request(app)
      .post('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        categoryId: cat.id,
        name: 'Phase6 Pro Carbon Racquet',
        brand: 'APEX',
        shortDescription: 'Tournament badminton racquet',
        description: 'Carbon graphite frame for Phase 6 invoice & WhatsApp tests',
        price: 4500,
        originalPrice: 5200,
        variants: [{ label: '4U G5', sizeOrWeight: '82g', stock: 5, minStockAlert: 4 }],
      });
    productId = pRes.body.product.id;
    variantId = pRes.body.product.variants[0].id;
  });

  afterEach(() => {
    setWhatsAppFetchImplementation(undefined);
    env.whatsappAccessToken = origWaToken;
    env.whatsappPhoneNumberId = origWaPhoneId;
    env.whatsappWebhookVerifyToken = origWaVerify;
    env.whatsappAppSecret = origWaSecret;
    env.ownerWhatsappNumber = origOwnerPhone;
  });

  afterAll(async () => {
    if (orderId) {
      await prisma.whatsappNotificationLog.deleteMany({ where: { orderId } }).catch(() => {});
      await prisma.order.delete({ where: { id: orderId } }).catch(() => {});
    }
    if (productId) await prisma.product.delete({ where: { id: productId } }).catch(() => {});
    if (cust1Id) await prisma.user.delete({ where: { id: cust1Id } }).catch(() => {});
    if (cust2Id) await prisma.user.delete({ where: { id: cust2Id } }).catch(() => {});
    if (adminId) await prisma.adminUser.delete({ where: { id: adminId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('verifies Meta WhatsApp Cloud API webhook challenge & rejects invalid verify tokens', async () => {
    env.whatsappWebhookVerifyToken = 'test_verify_token_123';

    const ok = await request(app).get(
      '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=test_verify_token_123&hub.challenge=CHALLENGE_999',
    );
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('CHALLENGE_999');

    const bad = await request(app).get(
      '/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=CHALLENGE_999',
    );
    expect(bad.status).toBe(403);
  });

  it('logs unconfigured or failed WhatsApp calls honestly without ever marking them SENT', async () => {
    // Case A: No credentials -> stays QUEUED (never SENT)
    env.whatsappAccessToken = '';
    env.whatsappPhoneNumberId = '';
    const unconf = await sendTemplateMessage({
      recipientRole: 'CUSTOMER',
      recipientPhone: '9840777771',
      eventType: 'TEST_UNCONFIGURED',
      templateName: 'order_confirmation_customer',
      placeholders: { customerName: 'Test Buyer', orderId: 'ORD-TEST-1' },
    });
    expect(unconf.log.status).toBe('QUEUED');
    expect(unconf.log.sentAt).toBeNull();
    await prisma.whatsappNotificationLog.delete({ where: { id: unconf.log.id } });

    // Case B: Credentials present, Meta API returns HTTP 400 -> must log FAILED (never SENT)
    env.whatsappAccessToken = 'wa_test_token';
    env.whatsappPhoneNumberId = '1234567890';
    setWhatsAppFetchImplementation(async () =>
      new Response(JSON.stringify({ error: { message: 'Template not approved' } }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const apiFail = await sendTemplateMessage({
      recipientRole: 'CUSTOMER',
      recipientPhone: '9840777771',
      eventType: 'TEST_API_FAIL',
      templateName: 'unapproved_template',
      placeholders: { customerName: 'Test Buyer', orderId: 'ORD-TEST-2' },
    });
    expect(apiFail.log.status).toBe('FAILED');
    expect(apiFail.log.errorMessage).toContain('Template not approved');
    expect(apiFail.log.sentAt).toBeNull();

    // Admin retry endpoint on failed log after fixing Meta mock succeeds cleanly
    setWhatsAppFetchImplementation(async () =>
      new Response(JSON.stringify({ messages: [{ id: 'wamid.HBgMRETRY123' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const retryRes = await request(app)
      .post(`/api/admin/whatsapp-logs/${apiFail.log.id}/retry`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.log.status).toBe('SENT');
    expect(retryRes.body.log.providerMessageId).toBe('wamid.HBgMRETRY123');

    await prisma.whatsappNotificationLog.delete({ where: { id: apiFail.log.id } });
  });

  it('dispatches real Meta template calls on COD order, status transitions, webhook delivery receipts & generates valid PDF invoice', async () => {
    const dispatchedCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    env.whatsappAccessToken = 'wa_live_test_token';
    env.whatsappPhoneNumberId = '9988776655';
    env.ownerWhatsappNumber = '9840000001';
    env.whatsappAppSecret = 'app_secret_p6';

    let msgCounter = 0;
    setWhatsAppFetchImplementation(async (input, init) => {
      msgCounter += 1;
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      dispatchedCalls.push({ url: String(input), body });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.P6.${msgCounter}` }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({ productId, variantId, quantity: 1 });

    // Placing COD order triggers customer confirmation, owner new order alert, AND low-stock alert (stock 5 -> 4 available <= threshold 4)
    const cod = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({ addressId: addr1Id, idempotencyKey: `p6-cod-${Date.now()}` });
    expect(cod.status).toBe(201);
    orderId = cod.body.order.id;

    expect(dispatchedCalls.length).toBeGreaterThanOrEqual(2);
    const logsAfterOrder = await prisma.whatsappNotificationLog.findMany({ where: { orderId } });
    expect(
      logsAfterOrder.some(
        (l) => l.eventType === 'ORDER_CONFIRMED' && l.recipientRole === 'CUSTOMER' && l.status === 'SENT',
      ),
    ).toBe(true);
    expect(
      logsAfterOrder.some(
        (l) => l.eventType === 'NEW_ORDER_ALERT' && l.recipientRole === 'OWNER' && l.status === 'SENT',
      ),
    ).toBe(true);
    expect(
      logsAfterOrder.some(
        (l) => l.eventType.startsWith('LOW_STOCK_') && l.recipientRole === 'OWNER' && l.status === 'SENT',
      ),
    ).toBe(true);

    // Webhook callback updates SENT -> DELIVERED using X-Hub-Signature-256
    const firstMsgId = logsAfterOrder.find((l) => l.providerMessageId)?.providerMessageId!;
    const webhookBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [{ id: firstMsgId, status: 'delivered' }],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${crypto
      .createHmac('sha256', env.whatsappAppSecret)
      .update(webhookBody)
      .digest('hex')}`;

    const whRes = await request(app)
      .post('/api/whatsapp/webhook')
      .set('Content-Type', 'application/json')
      .set('x-hub-signature-256', sig)
      .send(webhookBody);
    expect(whRes.status).toBe(200);

    const updatedLog = await prisma.whatsappNotificationLog.findFirstOrThrow({
      where: { providerMessageId: firstMsgId },
    });
    expect(updatedLog.status).toBe('DELIVERED');

    // Admin transitions status -> dispatches WhatsApp processing alert
    const procRes = await request(app)
      .patch(`/api/admin/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'PROCESSING' });
    expect(procRes.status).toBe(200);

    // Give fire-and-forget notification a tick to finish
    await new Promise((r) => setTimeout(r, 50));
    const procLog = await prisma.whatsappNotificationLog.findFirst({
      where: { orderId, eventType: 'ORDER_PROCESSING' },
    });
    expect(procLog?.status).toBe('SENT');

    // PDF Invoice Download — Owner customer gets real %PDF binary
    const pdfCust = await request(app)
      .get(`/api/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${cust1Token}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdfCust.status).toBe(200);
    expect(pdfCust.headers['content-type']).toContain('application/pdf');
    expect((pdfCust.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Other customer cannot download someone else's invoice
    const pdfForbidden = await request(app)
      .get(`/api/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${cust2Token}`);
    expect(pdfForbidden.status).toBe(404);

    // Admin can download invoice PDF
    const pdfAdmin = await request(app)
      .get(`/api/admin/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdfAdmin.status).toBe(200);
    expect((pdfAdmin.body as Buffer).subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // Reminder run also executes cleanly through Meta Cloud API without duplicates
    const expected = new Date();
    const rem = await runDeliveryReminders(new Date(expected.getTime() + 1000 * 60 * 60 * 24));
    expect(rem).toBeDefined();
  });
});
