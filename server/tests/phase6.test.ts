import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import type { CreateEmailOptions } from 'resend';
import {
  resetResendRuntimeState,
  setResendSendImplementation,
} from '../src/services/resendService';
import { dispatchEmailNotification } from '../src/services/notificationService';
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

describe('Phase 6 — Resend Email Notifications, Key Redaction, Retry, Delivery Team & PDF Invoices', () => {
  const adminEmail = `admin.p6.${Date.now()}@example.com`;
  const staffEmail = `staff.p6.${Date.now()}@example.com`;
  const cust1Email = `cust1.p6.${Date.now()}@example.com`;
  const cust2Email = `cust2.p6.${Date.now()}@example.com`;

  let adminId = '';
  let adminToken = '';
  let staffId = '';
  let staffToken = '';
  let cust1Id = '';
  let cust1Token = '';
  let cust2Id = '';
  let cust2Token = '';
  let addr1Id = '';
  let productId = '';
  let variantId = '';
  let orderId = '';

  const origResendKey = env.resendApiKey;
  const origResendFrom = env.resendFromEmail;
  const origOwnerEmail = env.businessOwnerEmail;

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

    const createStaff = await request(app)
      .post('/api/admin/delivery-staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        fullName: 'Ravi Delivery Staff',
        email: staffEmail,
        phone: '9840777799',
        password: 'StaffPass123!',
      });
    expect(createStaff.status).toBe(201);
    staffId = createStaff.body.staff.id;

    const sLogin = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: staffEmail, password: 'StaffPass123!' });
    expect(sLogin.status).toBe(200);
    expect(sLogin.body.admin.role).toBe('DELIVERY_STAFF');
    staffToken = sLogin.body.token;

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
        description: 'Carbon graphite frame for Phase 6 invoice & Gmail tests',
        price: 4500,
        originalPrice: 5200,
        variants: [{ label: '4U G5', sizeOrWeight: '82g', stock: 5, minStockAlert: 4 }],
      });
    productId = pRes.body.product.id;
    variantId = pRes.body.product.variants[0].id;
  });

  afterEach(() => {
    resetResendRuntimeState();
    env.resendApiKey = origResendKey;
    env.resendFromEmail = origResendFrom;
    env.businessOwnerEmail = origOwnerEmail;
  });

  afterAll(async () => {
    if (orderId) {
      await prisma.emailNotificationLog.deleteMany({ where: { orderId } }).catch(() => {});
      await prisma.order.delete({ where: { id: orderId } }).catch(() => {});
    }
    if (productId) await prisma.product.delete({ where: { id: productId } }).catch(() => {});
    if (cust1Id) {
      await prisma.emailNotificationLog.deleteMany({ where: { customerId: cust1Id } }).catch(() => {});
      await prisma.user.delete({ where: { id: cust1Id } }).catch(() => {});
    }
    if (cust2Id) {
      await prisma.emailNotificationLog.deleteMany({ where: { customerId: cust2Id } }).catch(() => {});
      await prisma.user.delete({ where: { id: cust2Id } }).catch(() => {});
    }
    if (staffId) await prisma.adminUser.delete({ where: { id: staffId } }).catch(() => {});
    if (adminId) await prisma.adminUser.delete({ where: { id: adminId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('logs unconfigured, Resend API failure/redaction, retry, and duplicate email idempotency honestly', async () => {
    // 1. Unconfigured Resend stays PENDING (never falsely SENT)
    env.resendApiKey = '';
    env.resendFromEmail = '';
    const unconf = await dispatchEmailNotification({
      recipientEmail: cust1Email,
      recipientRole: 'CUSTOMER',
      notificationType: 'TEST_UNCONFIGURED',
      subject: 'Pending Test Email',
      layout: {
        title: 'Pending Test',
        statusBadge: 'Pending',
        recipientName: 'Customer',
        intro: 'Testing unconfigured state.',
      },
    });
    expect(unconf.log.deliveryStatus).toBe('PENDING');
    expect(unconf.log.gmailMessageId).toBeNull();
    await prisma.emailNotificationLog.delete({ where: { id: unconf.log.id } });

    // Configure Resend credentials
    env.resendApiKey = 're_test_p6_key_999';
    env.resendFromEmail = 'orders@yuva360.in';
    env.businessOwnerEmail = 'owner@yuva360.in';

    // 2. Resend error / rejected key logs FAILED cleanly without exposing secret/key
    setResendSendImplementation(async () => ({
      data: null,
      error: {
        name: 'validation_error',
        statusCode: 403,
        message: 'API key rejected: Bearer re_secret_should_redact',
      },
      headers: null,
    }));
    const failedRes = await dispatchEmailNotification({
      recipientEmail: cust1Email,
      recipientRole: 'CUSTOMER',
      notificationType: 'TEST_RESEND_ERROR',
      subject: 'Failed Resend Test',
      layout: {
        title: 'Failed Test',
        statusBadge: 'Test',
        recipientName: 'Customer',
        intro: 'Testing Resend error handling and redaction.',
      },
    });
    expect(failedRes.log.deliveryStatus).toBe('FAILED');
    expect(failedRes.log.errorDetails).toContain('rejected');
    expect(failedRes.log.errorDetails).not.toContain('re_secret_should_redact');

    // 3. Admin retry after transient error resolves -> succeeds as SENT
    let sendCalls = 0;
    setResendSendImplementation(async () => {
      sendCalls += 1;
      return {
        data: { id: 're_msg_retry_ok' },
        error: null,
        headers: null,
      };
    });

    const retryRes = await request(app)
      .post(`/api/admin/email-logs/${failedRes.log.id}/retry`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(retryRes.status).toBe(200);
    expect(retryRes.body.log.deliveryStatus).toBe('SENT');
    expect(retryRes.body.log.gmailMessageId).toBe('re_msg_retry_ok');
    expect(sendCalls).toBe(1);
    await prisma.emailNotificationLog.delete({ where: { id: failedRes.log.id } });

    // 4. Duplicate idempotencyKey sends once and skips replay cleanly
    const dedupeKey = `TEST_DEDUPE_${Date.now()}`;
    const first = await dispatchEmailNotification({
      recipientEmail: cust1Email,
      recipientRole: 'CUSTOMER',
      notificationType: 'TEST_DEDUPE',
      idempotencyKey: dedupeKey,
      subject: 'Dedupe Test',
      layout: {
        title: 'Dedupe Test',
        statusBadge: 'Test',
        recipientName: 'Customer',
        intro: 'Testing idempotency.',
      },
    });
    const dup = await dispatchEmailNotification({
      recipientEmail: cust1Email,
      recipientRole: 'CUSTOMER',
      notificationType: 'TEST_DEDUPE',
      idempotencyKey: dedupeKey,
      subject: 'Dedupe Test',
      layout: {
        title: 'Dedupe Test',
        statusBadge: 'Test',
        recipientName: 'Customer',
        intro: 'Testing idempotency.',
      },
    });
    expect(first.skippedDuplicate).toBe(false);
    expect(dup.skippedDuplicate).toBe(true);
    await prisma.emailNotificationLog.delete({ where: { id: first.log.id } });
  });

  it('sends Resend notifications with PDF invoice attachment, records status history, supports delivery staff updates, and serves PDF downloads', async () => {
    const sentPayloads: CreateEmailOptions[] = [];
    env.resendApiKey = 're_test_p6_live_key';
    env.resendFromEmail = 'orders@yuva360.in';
    env.businessOwnerEmail = 'owner@yuva360.in';

    let msgCounter = 0;
    setResendSendImplementation(async (payload) => {
      msgCounter += 1;
      sentPayloads.push(payload);
      return {
        data: { id: `resend_p6_${msgCounter}` },
        error: null,
        headers: null,
      };
    });

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({ productId, variantId, quantity: 1 });

    // Placing COD order sends customer confirmation (with PDF attachment), owner COD order alert, and low-stock alert (5 -> 4 <= 4)
    const cod = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${cust1Token}`)
      .send({ addressId: addr1Id, idempotencyKey: `p6-cod-${Date.now()}`, codAdvanceAcknowledged: true });
    expect(cod.status).toBe(201);
    orderId = cod.body.order.id;

    expect(sentPayloads.length).toBeGreaterThanOrEqual(3);
    const logsAfterOrder = await prisma.emailNotificationLog.findMany({ where: { orderId } });
    const custConfLog = logsAfterOrder.find(
      (l) => l.notificationType === 'ORDER_CONFIRMATION' && l.recipientRole === 'CUSTOMER',
    );
    expect(custConfLog?.deliveryStatus).toBe('SENT');
    expect(custConfLog?.hasAttachment).toBe(true);
    expect(sentPayloads[0]?.attachments?.[0]?.contentType).toBe('application/pdf');
    expect(Buffer.isBuffer(sentPayloads[0]?.attachments?.[0]?.content)).toBe(true);
    expect(
      logsAfterOrder.some(
        (l) => l.notificationType === 'COD_ORDER_OWNER' && l.recipientRole === 'OWNER' && l.deliveryStatus === 'SENT',
      ),
    ).toBe(true);

    const lowStockLog = await prisma.emailNotificationLog.findFirst({
      where: { notificationType: 'LOW_STOCK_ALERT_OWNER', deliveryStatus: 'SENT' },
      orderBy: { createdAt: 'desc' },
    });
    expect(lowStockLog).not.toBeNull();
    if (lowStockLog) {
      await prisma.emailNotificationLog.delete({ where: { id: lowStockLog.id } }).catch(() => {});
    }

    // Admin advances status ORDER_PLACED -> CONFIRMED -> PROCESSING -> PACKED and assigns delivery staff
    for (const next of ['CONFIRMED', 'PROCESSING', 'PACKED']) {
      const stRes = await request(app)
        .patch(`/api/admin/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: next });
      expect(stRes.status).toBe(200);
    }

    const assignRes = await request(app)
      .post(`/api/admin/orders/${orderId}/assign-delivery`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ staffId });
    expect(assignRes.status).toBe(200);

    // Delivery staff cannot access admin product creation (role isolation)
    const staffDenied = await request(app)
      .get('/api/admin/customers')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(staffDenied.status).toBe(403);

    // Delivery staff sees assigned order and marks OUT_FOR_DELIVERY -> DELIVERY_FAILED -> DELIVERED
    const myDeliveries = await request(app)
      .get('/api/delivery/assignments')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(myDeliveries.status).toBe(200);
    expect(myDeliveries.body.assignments.some((a: { orderId: string }) => a.orderId === orderId)).toBe(true);

    const outRes = await request(app)
      .patch(`/api/delivery/assignments/${orderId}/status`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'OUT_FOR_DELIVERY' });
    expect(outRes.status).toBe(200);

    const failDelRes = await request(app)
      .patch(`/api/delivery/assignments/${orderId}/status`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'DELIVERY_FAILED', note: 'Customer gate locked' });
    expect(failDelRes.status).toBe(200);

    const deliveredRes = await request(app)
      .patch(`/api/delivery/assignments/${orderId}/status`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'DELIVERED', codCollected: true });
    expect(deliveredRes.status).toBe(200);

    // Wait briefly for fire-and-forget notification writes
    await new Promise((r) => setTimeout(r, 100));

    // Customer GET /api/orders/:id reflects exact DB status, timeline, and delivery assignment
    const custOrderGet = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${cust1Token}`);
    expect(custOrderGet.status).toBe(200);
    expect(custOrderGet.body.order.status).toBe('DELIVERED');
    expect(custOrderGet.body.order.paymentStatus).toBe('PAID');
    expect(custOrderGet.body.order.statusHistory.length).toBeGreaterThanOrEqual(5);

    const deliveryLogs = await prisma.emailNotificationLog.findMany({ where: { orderId } });
    expect(deliveryLogs.some((l) => l.notificationType === 'DELIVERY_ASSIGNED_OWNER')).toBe(true);
    expect(deliveryLogs.some((l) => l.notificationType === 'ORDER_STATUS_OUT_FOR_DELIVERY')).toBe(true);
    expect(deliveryLogs.some((l) => l.notificationType === 'ORDER_STATUS_DELIVERY_FAILED')).toBe(true);
    expect(deliveryLogs.some((l) => l.notificationType === 'ORDER_STATUS_DELIVERED')).toBe(true);
    expect(deliveryLogs.some((l) => l.notificationType === 'DELIVERY_FAILED_OWNER')).toBe(true);
    expect(deliveryLogs.some((l) => l.notificationType === 'DELIVERED_OWNER')).toBe(true);

    // PDF Invoice Download — Owner customer gets %PDF binary; unrelated customer gets 404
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

    const pdfForbidden = await request(app)
      .get(`/api/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${cust2Token}`);
    expect(pdfForbidden.status).toBe(404);

    // Admin email logs endpoint returns records & configuration status
    const adminLogsRes = await request(app)
      .get('/api/admin/email-logs')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminLogsRes.status).toBe(200);
    expect(adminLogsRes.body.emailConfigured).toBe(true);
    expect(adminLogsRes.body.resendConfigured).toBe(true);
    expect(adminLogsRes.body.logs.length).toBeGreaterThan(0);

    // Clean up any post-delivery stock alert created for this test inventory
    await prisma.emailNotificationLog.deleteMany({
      where: { notificationType: { in: ['LOW_STOCK_ALERT_OWNER', 'OUT_OF_STOCK_ALERT_OWNER'] } },
    }).catch(() => {});
  });
});
