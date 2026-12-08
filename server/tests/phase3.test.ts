import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import { signAdminToken } from '../src/middleware/auth';
import { setRazorpayOrderCreator } from '../src/routes/checkout';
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
  const origTestWebhookSecret = env.razorpayTestWebhookSecret;
  const origMode = env.razorpayMode;
  const origLiveWebhookSecret = env.razorpayLiveWebhookSecret;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await seedBaseData();

    // Clean up any leftover test users from interrupted runs
    await prisma.order
      .deleteMany({
        where: { user: { phone: { in: ['9840111111', '9840222222'] } } },
      })
      .catch(() => {});
    await prisma.user
      .deleteMany({
        where: { phone: { in: ['9840111111', '9840222222'] } },
      })
      .catch(() => {});

    // Configure test-only Razorpay secrets in memory for signature & webhook verification tests
    env.razorpayKeyId = 'rzp_test_local_key';
    env.razorpayKeySecret = 'rzp_test_local_secret_123456';
    env.razorpayMode = 'test';
    env.razorpayWebhookSecret = 'rzp_test_webhook_secret_123456';
    env.razorpayTestWebhookSecret = 'rzp_test_webhook_secret_123456';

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

  afterEach(() => {
    setRazorpayOrderCreator(undefined);
    env.razorpayKeyId = 'rzp_test_local_key';
    env.razorpayKeySecret = 'rzp_test_local_secret_123456';
    env.razorpayMode = 'test';
    env.razorpayWebhookSecret = 'rzp_test_webhook_secret_123456';
    env.razorpayTestWebhookSecret = 'rzp_test_webhook_secret_123456';
  });

  afterAll(async () => {
    setRazorpayOrderCreator(undefined);
    env.razorpayKeyId = origKeyId;
    env.razorpayKeySecret = origKeySecret;
    env.razorpayWebhookSecret = origWebhookSecret;
    env.razorpayTestWebhookSecret = origTestWebhookSecret;
    env.razorpayMode = origMode;
    env.razorpayLiveWebhookSecret = origLiveWebhookSecret;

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
      payload: {
        payment: {
          entity: {
            id: rzpPaymentId,
            order_id: rzpOrderId,
            amount: 204900,
            currency: 'INR',
          },
        },
      },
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
        codAvailable: true,
      });
    expect(adminCreate.status).toBe(201);

    // Disable COD (No) first, then edit only deliveryCharge — codAvailable must remain false in DB
    const disableCod = await request(app)
      .patch('/api/admin/pincodes/600999')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ codAvailable: false });
    expect(disableCod.status).toBe(200);
    expect(disableCod.body.pincode.codAvailable).toBe(false);

    const updateChargeOnly = await request(app)
      .patch('/api/admin/pincodes/600999')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ deliveryCharge: 125 });
    expect(updateChargeOnly.status).toBe(200);
    expect(updateChargeOnly.body.pincode.deliveryCharge).toBe(125);
    expect(updateChargeOnly.body.pincode.codAvailable).toBe(false);

    // Verify public PIN lookup returns updated charge and COD=false from SQLite DB
    const lookup = await request(app).get('/api/pincodes/600999');
    expect(lookup.status).toBe(200);
    expect(lookup.body.rate.deliveryCharge).toBe(125);
    expect(lookup.body.rate.codAvailable).toBe(false);

    // Bulk update charge + re-enable COD
    const bulkRes = await request(app)
      .patch('/api/admin/pincodes/bulk')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        pincodes: ['600999'],
        deliveryCharge: 75,
        codAvailable: true,
      });
    expect(bulkRes.status).toBe(200);
    expect(bulkRes.body.updatedCount).toBe(1);

    const dbRow = await prisma.deliveryPincodeRate.findUniqueOrThrow({ where: { pincode: '600999' } });
    expect(dbRow.deliveryCharge).toBe(75);
    expect(dbRow.codAvailable).toBe(true);
  });

  it('handles Test Mode lifecycle and mock Live Mode checkout with safe webhook ordering', async () => {
    // Restore clean cart & inventory state for user1 (inventory has 3 stock, 3 reserved from concurrent test; release by resetting test inventory)
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { currentStock: 5, reservedStock: 0 },
    });
    await prisma.cartItem.deleteMany({ where: { cart: { userId: user1Id } } });

    env.razorpayKeyId = 'rzp_test_local_key';
    env.razorpayKeySecret = 'rzp_test_local_secret_123456';
    env.razorpayMode = 'test';
    env.razorpayWebhookSecret = 'rzp_test_webhook_secret_123456';
    env.razorpayTestWebhookSecret = 'rzp_test_webhook_secret_123456';

    // Config exposes public key only & rejects live keys
    const cfgOk = await request(app).get('/api/checkout/config');
    expect(cfgOk.status).toBe(200);
    expect(cfgOk.body.razorpayConfigured).toBe(true);
    expect(cfgOk.body.razorpayMode).toBe('test');
    expect(cfgOk.body.razorpayKeyId).toBe('rzp_test_local_key');
    expect(JSON.stringify(cfgOk.body)).not.toContain('rzp_test_local_secret');

    env.razorpayKeyId = 'rzp_live_blocked';
    const cfgLive = await request(app).get('/api/checkout/config');
    expect(cfgLive.status).toBe(200);
    expect(cfgLive.body.razorpayConfigured).toBe(false);
    env.razorpayKeyId = 'rzp_test_local_key';

    env.razorpayMode = 'live';
    env.razorpayKeyId = 'rzp_live_local_key';
    env.razorpayKeySecret = 'rzp_live_local_secret_123456';
    const cfgLiveReady = await request(app).get('/api/checkout/config');
    expect(cfgLiveReady.body.razorpayConfigured).toBe(true);
    expect(cfgLiveReady.body.razorpayMode).toBe('live');
    expect(cfgLiveReady.body.razorpayKeyId).toBe('rzp_live_local_key');
    expect(JSON.stringify(cfgLiveReady.body)).not.toContain('rzp_live_local_secret');
    env.razorpayMode = 'test';
    env.razorpayKeyId = 'rzp_test_local_key';
    env.razorpayKeySecret = 'rzp_test_local_secret_123456';

    let rzpCounter = 0;
    let lastRequestedAmountPaise = 0;
    setRazorpayOrderCreator(async (params) => {
      rzpCounter += 1;
      lastRequestedAmountPaise = params.amountPaise;
      return { id: `order_rzp_mock_${rzpCounter}_${Date.now()}` };
    });

    const runLiveModeTest = async () => {
      env.razorpayMode = 'live';
      env.razorpayKeyId = 'rzp_live_local_key';
      env.razorpayKeySecret = 'rzp_live_local_secret_123456';
      env.razorpayLiveWebhookSecret = 'rzp_live_webhook_secret_123456';
      await prisma.inventory.update({
        where: { id: inventoryId },
        data: { currentStock: 10, reservedStock: 0 },
      });
      await prisma.cartItem.deleteMany({ where: { cart: { userId: user1Id } } });

      let orderSequence = 0;
      setRazorpayOrderCreator(async () => ({ id: `order_live_mock_${++orderSequence}` }));
      await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${token1}`)
        .send({ productId, variantId, quantity: 1 });

      const created = await request(app)
        .post('/api/checkout/razorpay/create-order')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          addressId: addrChennaiId,
          idempotencyKey: `live-mode-${Date.now()}-first`,
        });
      expect(created.status).toBe(201);
      expect(created.body.razorpayKeyId).toBe('rzp_live_local_key');

      env.razorpayMode = 'test';
      env.razorpayKeyId = 'rzp_test_local_key';
      env.razorpayKeySecret = 'rzp_test_local_secret_123456';
      const crossModeVerify = await request(app)
        .post('/api/checkout/razorpay/verify')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          orderId: created.body.orderId,
          razorpayOrderId: created.body.razorpayOrderId,
          razorpayPaymentId: 'pay_cross_mode',
          razorpaySignature: 'not-a-valid-signature',
        });
      expect(crossModeVerify.status).toBe(409);
      expect(crossModeVerify.body.code).toBe('RAZORPAY_MODE_MISMATCH');
      env.razorpayMode = 'live';
      env.razorpayKeyId = 'rzp_live_local_key';
      env.razorpayKeySecret = 'rzp_live_local_secret_123456';

      const failedByCustomer = await request(app)
        .post('/api/checkout/razorpay/failure')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          orderId: created.body.orderId,
          razorpayOrderId: created.body.razorpayOrderId,
          outcome: 'FAILED',
        });
      expect(failedByCustomer.status).toBe(200);

      const retry = await request(app)
        .post('/api/checkout/razorpay/retry')
        .set('Authorization', `Bearer ${token1}`)
        .send({ orderId: created.body.orderId });
      expect(retry.status).toBe(201);
      expect(retry.body.razorpayKeyId).toBe('rzp_live_local_key');

      const lateFailure = JSON.stringify({
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_live_late_failure',
              order_id: created.body.razorpayOrderId,
              error_description: 'Late failure from superseded attempt',
            },
          },
        },
      });
      const signWebhook = (body: string) =>
        crypto.createHmac('sha256', env.razorpayLiveWebhookSecret).update(body).digest('hex');
      const lateFailureEventId = `evt-live-late-${Date.now()}`;
      const lateFailureResponse = await request(app)
        .post('/api/checkout/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', signWebhook(lateFailure))
        .set('x-razorpay-event-id', lateFailureEventId)
        .send(lateFailure);
      expect(lateFailureResponse.status).toBe(200);
      const duplicateLateFailure = await request(app)
        .post('/api/checkout/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', signWebhook(lateFailure))
        .set('x-razorpay-event-id', lateFailureEventId)
        .send(lateFailure);
      expect(duplicateLateFailure.status).toBe(200);
      expect(duplicateLateFailure.body.duplicate).toBe(true);
      expect(
        (await prisma.order.findUniqueOrThrow({ where: { id: created.body.orderId } })).paymentStatus,
      ).toBe('PENDING');

      const retryPayment = await prisma.payment.findUniqueOrThrow({
        where: { razorpayOrderId: retry.body.razorpayOrderId },
      });
      const verifySignature = crypto
        .createHmac('sha256', env.razorpayKeySecret)
        .update(`${retry.body.razorpayOrderId}|pay_live_verified`)
        .digest('hex');
      const verified = await request(app)
        .post('/api/checkout/razorpay/verify')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          orderId: created.body.orderId,
          razorpayOrderId: retry.body.razorpayOrderId,
          razorpayPaymentId: 'pay_live_verified',
          razorpaySignature: verifySignature,
        });
      expect(verified.status).toBe(200);
      expect(verified.body.order.paymentStatus).toBe('PAID');
      expect(retryPayment.razorpayMode).toBe('live');

      const paidEvent = JSON.stringify({
        event: 'order.paid',
        payload: {
          payment: {
            entity: {
              id: 'pay_live_verified',
              order_id: retry.body.razorpayOrderId,
              amount: retry.body.amountPaise,
              currency: 'INR',
            },
          },
          order: { entity: { id: retry.body.razorpayOrderId } },
        },
      });
      const eventId = `evt-live-paid-${Date.now()}`;
      const postPaidEvent = () =>
        request(app)
          .post('/api/checkout/razorpay/webhook')
          .set('Content-Type', 'application/json')
          .set('x-razorpay-signature', signWebhook(paidEvent))
          .set('x-razorpay-event-id', eventId)
          .send(paidEvent);
      expect((await postPaidEvent()).status).toBe(200);
      expect((await postPaidEvent()).status).toBe(200);

      const paidOrder = await prisma.order.findUniqueOrThrow({
        where: { id: created.body.orderId },
        include: { invoice: true },
      });
      expect(paidOrder.paymentStatus).toBe('PAID');
      expect(paidOrder.invoice).not.toBeNull();
      expect(
        await prisma.razorpayWebhookEvent.count({ where: { orderId: created.body.orderId } }),
      ).toBe(2);

      await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${token1}`)
        .send({ productId, variantId, quantity: 1 });
      const webhookOrder = await request(app)
        .post('/api/checkout/razorpay/create-order')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          addressId: addrChennaiId,
          idempotencyKey: `live-mode-${Date.now()}-webhook`,
        });
      expect(webhookOrder.status).toBe(201);
      const webhookPaidEvent = JSON.stringify({
        event: 'order.paid',
        payload: {
          payment: {
            entity: {
              id: 'pay_live_webhook',
              order_id: webhookOrder.body.razorpayOrderId,
              amount: webhookOrder.body.amountPaise,
              currency: 'INR',
            },
          },
          order: { entity: { id: webhookOrder.body.razorpayOrderId } },
        },
      });
      const webhookEventId = `evt-live-webhook-${Date.now()}`;
      const postWebhookPaidEvent = () =>
        request(app)
          .post('/api/checkout/razorpay/webhook')
          .set('Content-Type', 'application/json')
          .set('x-razorpay-signature', signWebhook(webhookPaidEvent))
          .set('x-razorpay-event-id', webhookEventId)
          .send(webhookPaidEvent);
      expect((await postWebhookPaidEvent()).status).toBe(200);
      expect((await postWebhookPaidEvent()).status).toBe(200);

      const webhookPaidOrder = await prisma.order.findUniqueOrThrow({
        where: { id: webhookOrder.body.orderId },
        include: { invoice: true },
      });
      expect(webhookPaidOrder.paymentStatus).toBe('PAID');
      expect(webhookPaidOrder.invoice).not.toBeNull();
      expect(
        (await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock,
      ).toBe(2);
      expect(
        await prisma.razorpayWebhookEvent.count({
          where: { orderId: webhookOrder.body.orderId },
        }),
      ).toBe(1);
    };

    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token1}`)
      .send({ productId, variantId, quantity: 1 });

    // 1. Create order on backend (server computes 2000 + 49 = 2049 INR -> 204900 paise)
    const idempKey = `rzp-flow-${Date.now()}`;
    const activeConfig = await request(app).get('/api/checkout/config');
    expect(activeConfig.body.razorpayConfigured).toBe(true);
    expect(activeConfig.body.razorpayMode).toBe('test');
    const createRes = await request(app)
      .post('/api/checkout/razorpay/create-order')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        addressId: addrChennaiId,
        idempotencyKey: idempKey,
        totalAmount: 1, // tampered frontend value must be ignored by backend
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.amountPaise).toBe(204900);
    expect(lastRequestedAmountPaise).toBe(204900);
    const { orderId, razorpayOrderId: rzpOrder1 } = createRes.body;

    // Duplicate create-order with same idempotencyKey reuses pending order without creating duplicate
    const dupCreate = await request(app)
      .post('/api/checkout/razorpay/create-order')
      .set('Authorization', `Bearer ${token1}`)
      .send({ addressId: addrChennaiId, idempotencyKey: idempKey });
    expect(dupCreate.status).toBe(200);
    expect(dupCreate.body.deduplicated).toBe(true);
    expect(dupCreate.body.orderId).toBe(orderId);

    // 2. Customer closes Razorpay checkout window (CANCELLED) -> stock untouched, cart intact
    const cancelRes = await request(app)
      .post('/api/checkout/razorpay/failure')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId,
        razorpayOrderId: rzpOrder1,
        outcome: 'CANCELLED',
        reason: 'Customer closed Razorpay checkout window',
      });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.paymentStatus).toBe('CANCELLED');

    let invCheck = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invCheck.reservedStock).toBe(0);
    let cartCheck = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${token1}`);
    expect(cartCheck.body.cart.totalCount).toBe(1);

    // 3. Customer retries payment -> reuses SAME orderId with a NEW razorpayOrderId
    const retry1 = await request(app)
      .post('/api/checkout/razorpay/retry')
      .set('Authorization', `Bearer ${token1}`)
      .send({ orderId });
    expect(retry1.status).toBe(201);
    expect(retry1.body.orderId).toBe(orderId);
    const rzpOrder2 = retry1.body.razorpayOrderId;
    expect(rzpOrder2).not.toBe(rzpOrder1);

    // 4. Failed test payment -> marks FAILED, stock still untouched
    const failRes = await request(app)
      .post('/api/checkout/razorpay/failure')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId,
        razorpayOrderId: rzpOrder2,
        outcome: 'FAILED',
        reason: 'Card authentication failed',
      });
    expect(failRes.status).toBe(200);
    expect(failRes.body.paymentStatus).toBe('FAILED');
    invCheck = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invCheck.reservedStock).toBe(0);

    // 5. Customer retries again -> third Razorpay order, invalid signature rejected, then valid signature succeeds
    const retry2 = await request(app)
      .post('/api/checkout/razorpay/retry')
      .set('Authorization', `Bearer ${token1}`)
      .send({ orderId });
    expect(retry2.status).toBe(201);
    const rzpOrder3 = retry2.body.razorpayOrderId;
    const rzpPay3 = `pay_rzp_ok_${Date.now()}`;

    const badSig = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId,
        razorpayOrderId: rzpOrder3,
        razorpayPaymentId: rzpPay3,
        razorpaySignature: 'invalid_sig_000',
      });
    expect(badSig.status).toBe(400);
    invCheck = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invCheck.reservedStock).toBe(0);

    // Retry once more and complete with valid HMAC-SHA256 signature
    const retry3 = await request(app)
      .post('/api/checkout/razorpay/retry')
      .set('Authorization', `Bearer ${token1}`)
      .send({ orderId });
    expect(retry3.status).toBe(201);
    const rzpOrder4 = retry3.body.razorpayOrderId;
    const rzpPay4 = `pay_rzp_final_${Date.now()}`;
    const validSig = signHmac(`${rzpOrder4}|${rzpPay4}`, env.razorpayKeySecret);

    const okVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId,
        razorpayOrderId: rzpOrder4,
        razorpayPaymentId: rzpPay4,
        razorpaySignature: validSig,
      });
    expect(okVerify.status).toBe(200);
    expect(okVerify.body.alreadyProcessed).toBe(false);
    expect(okVerify.body.order.status).toBe('CONFIRMED');
    expect(okVerify.body.order.paymentStatus).toBe('PAID');

    invCheck = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invCheck.reservedStock).toBe(1);
    cartCheck = await request(app)
      .get('/api/cart')
      .set('Authorization', `Bearer ${token1}`);
    expect(cartCheck.body.cart.totalCount).toBe(0);

    // 6. Duplicate payment callback & tampered verify after PAID must NOT double-reserve or downgrade PAID
    const dupVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId,
        razorpayOrderId: rzpOrder4,
        razorpayPaymentId: rzpPay4,
        razorpaySignature: validSig,
      });
    expect(dupVerify.status).toBe(200);
    expect(dupVerify.body.alreadyProcessed).toBe(true);

    const badAfterPaid = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId,
        razorpayOrderId: rzpOrder4,
        razorpayPaymentId: rzpPay4,
        razorpaySignature: 'tampered_after_paid',
      });
    expect(badAfterPaid.status).toBe(200);
    expect(badAfterPaid.body.alreadyProcessed).toBe(true);

    // 7. Duplicate webhook events & invalid webhook signature
    const evtId = `evt_dup_${Date.now()}`;
    const whPayload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: rzpPay4, order_id: rzpOrder4, amount: 204900, currency: 'INR' },
        },
      },
    });
    const whSig = signHmac(whPayload, env.razorpayWebhookSecret);

    const whBadSig = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'bad_webhook_sig')
      .send(whPayload);
    expect(whBadSig.status).toBe(400);

    const wh1 = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', whSig)
      .set('x-razorpay-event-id', evtId)
      .send(whPayload);
    expect(wh1.status).toBe(200);

    const wh2 = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', whSig)
      .set('x-razorpay-event-id', evtId)
      .send(whPayload);
    expect(wh2.status).toBe(200);

    // Delayed payment.failed webhook on earlier attempt rzpOrder1 must NOT mark PAID order as FAILED
    const lateFailPayload = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: 'pay_late_fail', order_id: rzpOrder1, error_description: 'Late webhook' },
        },
      },
    });
    const lateFailSig = signHmac(lateFailPayload, env.razorpayWebhookSecret);
    const whLateFail = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', lateFailSig)
      .set('x-razorpay-event-id', `evt_late_fail_${Date.now()}`)
      .send(lateFailPayload);
    expect(whLateFail.status).toBe(200);

    const persistedOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(persistedOrder.paymentStatus).toBe('PAID');
    expect(persistedOrder.status).toBe('CONFIRMED');

    invCheck = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invCheck.reservedStock).toBe(1);

    await runLiveModeTest();
  });
});
