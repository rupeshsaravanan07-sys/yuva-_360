import crypto from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import { signAdminToken } from '../src/middleware/auth';
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

function signHmac(message: string, secret: string) {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

describe('Phase 3 — Checkout, Razorpay Verification, COD, Webhooks & Atomic Inventory', () => {
  const user1Email = `p3.user1.${Date.now()}@example.com`;
  const user2Email = `p3.user2.${Date.now()}@example.com`;
  let token1 = '';
  let user1Id = '';
  let token2 = '';
  let user2Id = '';
  let addrChennaiId = '';
  let addrThanjavurId = '';
  let addrUser2Id = '';
  let adminId = '';
  let adminToken = '';
  let productId = '';
  let variantId = '';
  let inventoryId = '';

  const origKeyId = env.razorpayKeyId;
  const origKeySecret = env.razorpayKeySecret;
  const origWebhookSecret = env.razorpayWebhookSecret;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await seedBaseData();

    // Configure test-only Razorpay secrets in memory for signature & webhook verification tests
    env.razorpayKeyId = 'rzp_test_local_key';
    env.razorpayKeySecret = 'rzp_test_local_secret_123456';
    env.razorpayWebhookSecret = 'rzp_test_webhook_secret_123456';

    // Create 2 test customers
    const r1 = await request(app).post('/api/auth/register').send({
      fullName: 'Phase3 Customer One',
      email: user1Email,
      phone: '9840111111',
      password: 'Password123!',
    });
    user1Id = r1.body.user.id;
    token1 = r1.body.token;

    const r2 = await request(app).post('/api/auth/register').send({
      fullName: 'Phase3 Customer Two',
      email: user2Email,
      phone: '9840222222',
      password: 'Password123!',
    });
    user2Id = r2.body.user.id;
    token2 = r2.body.token;

    // Add Chennai (COD eligible) and Thanjavur (COD ineligible) addresses
    const a1 = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        label: 'Chennai',
        recipientName: 'C1',
        phone: '9840111111',
        addressLine1: '10 Marina Road',
        city: 'Chennai',
        district: 'Chennai',
        state: 'Tamil Nadu',
        pincode: '600001',
        isDefault: true,
      });
    addrChennaiId = a1.body.address.id;

    const a2 = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        label: 'Thanjavur',
        recipientName: 'C1',
        phone: '9840111111',
        addressLine1: '20 Palace Street',
        city: 'Thanjavur',
        district: 'Thanjavur',
        state: 'Tamil Nadu',
        pincode: '613001',
      });
    addrThanjavurId = a2.body.address.id;

    const a3 = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${token2}`)
      .send({
        label: 'Coimbatore',
        recipientName: 'C2',
        phone: '9840222222',
        addressLine1: '55 RS Puram',
        city: 'Coimbatore',
        district: 'Coimbatore',
        state: 'Tamil Nadu',
        pincode: '641001',
        isDefault: true,
      });
    addrUser2Id = a3.body.address.id;

    // Create temp admin for PIN code rate management test
    const admin = await prisma.adminUser.create({
      data: {
        email: `admin.p3.${Date.now()}@example.com`,
        fullName: 'Test Admin',
        passwordHash: await bcrypt.hash('AdminPass123!', 10),
        role: 'ADMIN',
      },
    });
    adminId = admin.id;
    adminToken = signAdminToken(admin.id, admin.role);

    // Create temp product with 3 units in stock
    const cat = await prisma.productCategory.findUniqueOrThrow({ where: { slug: 'football' } });
    const prod = await prisma.product.create({
      data: {
        categoryId: cat.id,
        slug: `p3-ball-${Date.now()}`,
        name: 'Phase3 Match Ball',
        brand: 'TESTLAB',
        shortDescription: 'Test ball',
        description: 'Temporary product for Phase 3 tests',
        price: 2000,
        originalPrice: 2500,
      },
    });
    productId = prod.id;

    const variant = await prisma.productVariant.create({
      data: {
        productId: prod.id,
        label: 'Size 5',
        sizeOrWeight: 'Size 5',
        colorName: 'Obsidian',
      },
    });
    variantId = variant.id;

    const inv = await prisma.inventory.create({
      data: {
        productId: prod.id,
        variantId: variant.id,
        currentStock: 3,
        reservedStock: 0,
      },
    });
    inventoryId = inv.id;
  });

  afterAll(async () => {
    env.razorpayKeyId = origKeyId;
    env.razorpayKeySecret = origKeySecret;
    env.razorpayWebhookSecret = origWebhookSecret;

    await prisma.order.deleteMany({ where: { userId: { in: [user1Id, user2Id] } } }).catch(() => {});
    if (productId) await prisma.product.delete({ where: { id: productId } }).catch(() => {});
    if (user1Id) await prisma.user.delete({ where: { id: user1Id } }).catch(() => {});
    if (user2Id) await prisma.user.delete({ where: { id: user2Id } }).catch(() => {});
    if (adminId) await prisma.adminUser.delete({ where: { id: adminId } }).catch(() => {});
    await prisma.deliveryPincodeRate.deleteMany({ where: { pincode: '600999' } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('prevents unauthenticated checkout and validates TN PIN / COD eligibility', async () => {
    const unauth = await request(app).post('/api/checkout/preview').send({ pincode: '600001' });
    expect(unauth.status).toBe(401);

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token1}`)
      .send({ productId, variantId, quantity: 1 });

    // Outside Tamil Nadu
    const outside = await request(app)
      .post('/api/checkout/preview')
      .set('Authorization', `Bearer ${token1}`)
      .send({ pincode: '560001' });
    expect(outside.status).toBe(422);

    // Thanjavur (COD disabled)
    const previewThanjavur = await request(app)
      .post('/api/checkout/preview')
      .set('Authorization', `Bearer ${token1}`)
      .send({ addressId: addrThanjavurId });
    expect(previewThanjavur.status).toBe(200);
    expect(previewThanjavur.body.breakdown.codEligible).toBe(false);

    const codThanjavur = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${token1}`)
      .send({ addressId: addrThanjavurId });
    expect(codThanjavur.status).toBe(422);
  });

  it('places COD order atomically, deduplicates idempotent retries, and restores stock on cancellation', async () => {
    const idempKey = `cod-key-${Date.now()}`;
    const cod1 = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${token1}`)
      .send({ addressId: addrChennaiId, idempotencyKey: idempKey });

    expect(cod1.status).toBe(201);
    expect(cod1.body.order.status).toBe('CONFIRMED');
    expect(cod1.body.order.paymentStatus).toBe('COD_PENDING_COLLECTION');
    expect(cod1.body.order.totalAmount).toBe(2049); // 2000 + 49 Chennai delivery
    expect(cod1.body.order.invoice.invoiceNumber).toMatch(/^INV-/);

    const invAfter = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invAfter.reservedStock).toBe(1);

    // Duplicate retry with same idempotencyKey returns existing order without reserving extra stock
    const codDup = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${token1}`)
      .send({ addressId: addrChennaiId, idempotencyKey: idempKey });
    expect(codDup.status).toBe(200);
    expect(codDup.body.deduplicated).toBe(true);
    expect(codDup.body.order.id).toBe(cod1.body.order.id);

    const invAfterDup = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invAfterDup.reservedStock).toBe(1);

    // Cancel pre-dispatch order -> restores stock atomically
    const cancel = await request(app)
      .post(`/api/orders/${cod1.body.order.id}/cancel`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ reason: 'Changed size preference' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('CANCELLED');

    const invRestored = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invRestored.reservedStock).toBe(0);
  });

  it('verifies Razorpay signatures, rejects bad signatures, handles duplicate webhooks, and reserves stock only on capture', async () => {
    const rzpOrderId = `order_test_${Date.now()}`;
    const rzpPaymentId = `pay_test_${Date.now()}`;

    // Create pending Razorpay order & payment directly (equivalent to after Razorpay orders.create)
    const pendingOrder = await prisma.order.create({
      data: {
        orderNumber: `ORD-TEST-${Date.now()}`,
        userId: user1Id,
        status: 'ORDER_PLACED',
        paymentMethod: 'RAZORPAY',
        paymentStatus: 'PENDING',
        subtotal: 2000,
        deliveryCharge: 49,
        totalAmount: 2049,
        shippingAddressJson: '{}',
        deliveryPincode: '600001',
        items: {
          create: {
            productId,
            variantId,
            productName: 'Phase3 Match Ball',
            variantLabel: 'Size 5',
            quantity: 1,
            unitPrice: 2000,
            lineTotal: 2000,
          },
        },
        payments: {
          create: {
            method: 'RAZORPAY',
            status: 'INITIATED',
            amount: 2049,
            razorpayOrderId: rzpOrderId,
          },
        },
      },
    });

    // Invalid signature must fail and NOT reserve stock
    const badVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: pendingOrder.id,
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        razorpaySignature: 'tampered_signature',
      });
    expect(badVerify.status).toBe(400);
    const invBefore = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invBefore.reservedStock).toBe(0);

    // Valid HMAC-SHA256 signature succeeds and reserves 1 unit atomically
    const validSig = signHmac(`${rzpOrderId}|${rzpPaymentId}`, env.razorpayKeySecret);
    const okVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: pendingOrder.id,
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        razorpaySignature: validSig,
      });
    expect(okVerify.status).toBe(200);
    expect(okVerify.body.order.status).toBe('CONFIRMED');
    expect(okVerify.body.order.paymentStatus).toBe('PAID');
    expect(okVerify.body.order.invoice.invoiceNumber).toMatch(/^INV-/);

    const invAfterPay = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invAfterPay.reservedStock).toBe(1);

    // Duplicate webhook payment.captured must be idempotent and NOT double-reserve stock
    const webhookBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: rzpPaymentId, order_id: rzpOrderId } } },
    });
    const webhookSig = signHmac(webhookBody, env.razorpayWebhookSecret);
    const wh1 = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', webhookSig)
      .set('x-razorpay-event-id', `evt_${Date.now()}`)
      .send(webhookBody);
    expect(wh1.status).toBe(200);

    const invAfterWh = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invAfterWh.reservedStock).toBe(1);
  });

  it('prevents overselling during concurrent purchases for remaining stock', async () => {
    // Remaining available stock is 3 - 1 = 2 units.
    // Both Customer 1 and Customer 2 add 2 units and attempt concurrent COD checkout!
    await Promise.all([
      request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${token1}`)
        .send({ productId, variantId, quantity: 2 }),
      request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${token2}`)
        .send({ productId, variantId, quantity: 2 }),
    ]);

    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/checkout/cod')
        .set('Authorization', `Bearer ${token1}`)
        .send({ addressId: addrChennaiId, idempotencyKey: `conc-1-${Date.now()}` }),
      request(app)
        .post('/api/checkout/cod')
        .set('Authorization', `Bearer ${token2}`)
        .send({ addressId: addrUser2Id, idempotencyKey: `conc-2-${Date.now()}` }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const invFinal = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invFinal.reservedStock).toBe(3); // Never exceeds currentStock (3)!
  });

  it('protects admin PIN rate management with admin role authorization', async () => {
    const custAttempt = await request(app)
      .post('/api/admin/pincodes')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        pincode: '600999',
        district: 'Chennai',
        area: 'Test Zone',
        deliveryCharge: 40,
        estimatedDaysMin: 1,
        estimatedDaysMax: 2,
      });
    expect(custAttempt.status).toBe(403);

    const adminCreate = await request(app)
      .post('/api/admin/pincodes')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pincode: '600999',
        district: 'Chennai',
        area: 'Test Zone',
        deliveryCharge: 40,
        estimatedDaysMin: 1,
        estimatedDaysMax: 2,
      });
    expect(adminCreate.status).toBe(201);
  });
});
