import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import { signAdminToken } from '../src/middleware/auth';
import {
  setRazorpayOrderCreator,
  setRazorpayPaymentFinalizer,
  setRazorpayPaymentGateway,
  type RazorpayPaymentSnapshot,
} from '../src/routes/checkout';
import { finalizeRazorpayPayment } from '../src/services/checkoutService';

function assertIsolatedLocalTestDatabase() {
  const dbUrl = process.env.DATABASE_URL || '';
  if (!dbUrl) {
    throw new Error(
      'SAFETY ABORT: DATABASE_URL must be explicitly set to a local disposable test database.',
    );
  }
  const parsed = new URL(dbUrl);
  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (!allowedHosts.has(parsed.hostname) || parsed.hostname.includes('neon.tech')) {
    throw new Error(
      `SAFETY ABORT: Refusing to run DB tests against non-local host "${parsed.hostname}".`,
    );
  }
}

assertIsolatedLocalTestDatabase();

const app = createApp();

function signHmac(message: string, secret: string) {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

describe('Razorpay Checkout Redirect Fix & End-to-End Payment Safety', () => {
  const origIsProd = env.isProd;
  const origKeyId = env.razorpayKeyId;
  const origKeySecret = env.razorpayKeySecret;
  const origMode = env.razorpayMode;
  const origWebhookSecret = env.razorpayWebhookSecret;
  const origTestWebhookSecret = env.razorpayTestWebhookSecret;

  let userId = '';
  let token = '';
  let adminId = '';
  let adminToken = '';
  let addressId = '';
  let categoryId = '';
  let productId = '';
  let variantId = '';
  let inventoryId = '';
  const uniqueSuffix = Date.now();

  const gatewayPayments = new Map<
    string,
    {
      snapshot: RazorpayPaymentSnapshot;
      captureCalls: number;
      failCaptureTimes: number;
      failFetchTimes: number;
    }
  >();

  beforeAll(async () => {
    env.razorpayKeyId = 'rzp_test_isolated_key';
    env.razorpayKeySecret = 'rzp_test_isolated_secret_123456';
    env.razorpayMode = 'test';
    env.razorpayWebhookSecret = 'rzp_test_isolated_webhook_123456';
    env.razorpayTestWebhookSecret = 'rzp_test_isolated_webhook_123456';

    setRazorpayPaymentGateway({
      fetch: async (paymentId) => {
        const rec = gatewayPayments.get(paymentId);
        if (!rec) throw new Error('Unknown mock payment');
        if (rec.failFetchTimes > 0) {
          rec.failFetchTimes -= 1;
          throw new Error('Simulated Razorpay fetch network interruption');
        }
        return { ...rec.snapshot };
      },
      fetchOrderPayments: async (orderId) => {
        return [...gatewayPayments.values()]
          .filter((r) => r.snapshot.order_id === orderId)
          .map((r) => ({ ...r.snapshot }));
      },
      capture: async (paymentId) => {
        const rec = gatewayPayments.get(paymentId);
        if (!rec) throw new Error('Unknown mock payment');
        rec.captureCalls += 1;
        if (rec.failCaptureTimes > 0) {
          rec.failCaptureTimes -= 1;
          throw new Error('Simulated Razorpay capture network interruption');
        }
        rec.snapshot.status = 'captured';
        return { ...rec.snapshot };
      },
    });

    await prisma.deliveryPincodeRate.upsert({
      where: { pincode: '600001' },
      update: { serviceable: true, codAvailable: true, deliveryCharge: 49, estimatedDaysMin: 2, estimatedDaysMax: 4 },
      create: {
        pincode: '600001',
        district: 'Chennai',
        area: 'George Town',
        state: 'Tamil Nadu',
        deliveryCharge: 49,
        codAvailable: true,
        estimatedDaysMin: 2,
        estimatedDaysMax: 4,
        serviceable: true,
      },
    });

    const cat = await prisma.productCategory.upsert({
      where: { slug: `rzp-flow-cat-${uniqueSuffix}` },
      update: {},
      create: {
        slug: `rzp-flow-cat-${uniqueSuffix}`,
        name: 'Test Equipment',
        tagline: 'Test category',
        environmentLabel: 'TEST LAB',
        accentColor: '#C8FF00',
        coverImage: '/images/prod-football.jpg',
        sortOrder: 99,
      },
    });
    categoryId = cat.id;

    const prod = await prisma.product.create({
      data: {
        categoryId,
        slug: `rzp-flow-prod-${uniqueSuffix}`,
        name: 'Yuva360 Match Kit',
        brand: 'YUVA360',
        shortDescription: 'Isolated Razorpay test item',
        description: 'Isolated test fixture',
        price: 1000,
        originalPrice: 1200,
        isActive: true,
      },
    });
    productId = prod.id;

    const variant = await prisma.productVariant.create({
      data: {
        productId,
        label: 'Standard',
        sizeOrWeight: 'Standard',
        colorName: 'Obsidian',
        priceDelta: 0,
      },
    });
    variantId = variant.id;

    const inv = await prisma.inventory.create({
      data: {
        productId,
        variantId,
        currentStock: 10,
        reservedStock: 0,
      },
    });
    inventoryId = inv.id;

    const reg = await request(app).post('/api/auth/register').send({
      fullName: 'Razorpay Flow Customer',
      email: `rzp.flow.${uniqueSuffix}@example.com`,
      phone: `98${String(uniqueSuffix).slice(-8)}`,
      password: 'Password123!',
    });
    expect(reg.status).toBe(201);
    userId = reg.body.user.id;
    token = reg.body.token;

    const addr = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${token}`)
      .send({
        label: 'Home',
        recipientName: 'Razorpay Flow Customer',
        phone: `98${String(uniqueSuffix).slice(-8)}`,
        addressLine1: '10 Stadium Road',
        city: 'Chennai',
        district: 'Chennai',
        state: 'Tamil Nadu',
        pincode: '600001',
        isDefault: true,
      });
    expect(addr.status).toBe(201);
    addressId = addr.body.address.id;

    const admin = await prisma.adminUser.create({
      data: {
        email: `rzp.admin.${uniqueSuffix}@example.com`,
        fullName: 'Razorpay Flow Admin',
        passwordHash: await bcrypt.hash('AdminPass123!', 10),
        role: 'ADMIN',
      },
    });
    adminId = admin.id;
    adminToken = signAdminToken(admin.id, admin.role);
  });

  afterEach(() => {
    setRazorpayOrderCreator();
    setRazorpayPaymentFinalizer();
    gatewayPayments.clear();
  });

  afterAll(async () => {
    setRazorpayPaymentGateway();
    env.isProd = origIsProd;
    env.razorpayKeyId = origKeyId;
    env.razorpayKeySecret = origKeySecret;
    env.razorpayMode = origMode;
    env.razorpayWebhookSecret = origWebhookSecret;
    env.razorpayTestWebhookSecret = origTestWebhookSecret;

    if (userId) {
      await prisma.razorpayWebhookEvent.deleteMany({ where: { order: { userId } } }).catch(() => {});
      await prisma.stockMovementHistory.deleteMany({ where: { order: { userId } } }).catch(() => {});
      await prisma.invoice.deleteMany({ where: { order: { userId } } }).catch(() => {});
      await prisma.payment.deleteMany({ where: { order: { userId } } }).catch(() => {});
      await prisma.orderItem.deleteMany({ where: { order: { userId } } }).catch(() => {});
      await prisma.order.deleteMany({ where: { userId } }).catch(() => {});
      await prisma.cartItem.deleteMany({ where: { cart: { userId } } }).catch(() => {});
      await prisma.cart.deleteMany({ where: { userId } }).catch(() => {});
      await prisma.customerAddress.deleteMany({ where: { userId } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
    }
    if (productId) {
      await prisma.inventory.deleteMany({ where: { productId } }).catch(() => {});
      await prisma.productVariant.deleteMany({ where: { productId } }).catch(() => {});
      await prisma.product.deleteMany({ where: { id: productId } }).catch(() => {});
    }
    if (categoryId) {
      await prisma.productCategory.deleteMany({ where: { id: categoryId } }).catch(() => {});
    }
    if (adminId) {
      await prisma.adminUser.deleteMany({ where: { id: adminId } }).catch(() => {});
    }
    await prisma.$disconnect();
  });

  async function seedCartAndCreateOrder(key: string, quantity = 2) {
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { currentStock: 10, reservedStock: 0 },
    });
    await prisma.cartItem.deleteMany({ where: { cart: { userId } } });
    const addRes = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ productId, variantId, quantity });
    expect(addRes.status).toBe(201);

    const rzpOrderId = `order_flow_${key}_${Date.now()}`;
    setRazorpayOrderCreator(async () => ({ id: rzpOrderId }));

    const createRes = await request(app)
      .post('/api/checkout/razorpay/create-order')
      .set('Authorization', `Bearer ${token}`)
      .send({ addressId, idempotencyKey: `idem-${key}-${Date.now()}` });

    expect(createRes.status).toBe(201);
    return {
      orderId: createRes.body.orderId as string,
      razorpayOrderId: createRes.body.razorpayOrderId as string,
      amountPaise: createRes.body.amountPaise as number,
    };
  }

  it('serves Cross-Origin-Opener-Policy: same-origin-allow-popups and Razorpay-compatible CSP headers', async () => {
    const devRes = await request(app).get('/api/health');
    expect(devRes.status).toBe(200);
    expect(devRes.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');

    env.isProd = true;
    let prodRes: request.Response;
    try {
      const prodApp = createApp();
      prodRes = await request(prodApp).get('/api/health');
    } finally {
      env.isProd = origIsProd;
    }

    expect(prodRes.status).toBe(200);
    expect(prodRes.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    const csp = prodRes.headers['content-security-policy'] || '';
    expect(csp).toContain("script-src 'self' https://checkout.razorpay.com");
    expect(csp).toContain("frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com");
    expect(csp).toContain('https://api.razorpay.com');
    expect(csp).toContain('https://lumberjack-metrics.razorpay.com');
    expect(csp).toContain("form-action 'self' https://api.razorpay.com");
  });

  it('verifies signature, captures once, finalizes order, deducts stock once, and ignores duplicate verify & webhooks', async () => {
    const { orderId, razorpayOrderId, amountPaise } = await seedCartAndCreateOrder('success', 2);
    const payId = `pay_success_${Date.now()}`;
    gatewayPayments.set(payId, {
      snapshot: { id: payId, order_id: razorpayOrderId, amount: amountPaise, currency: 'INR', status: 'authorized' },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });

    // Reject invalid signature without reserving stock
    const badVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: 'invalid_sig',
      });
    expect(badVerify.status).toBe(400);

    let inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(0);

    // Valid signature completes capture and finalization
    const validSig = signHmac(`${razorpayOrderId}|${payId}`, env.razorpayKeySecret);
    const okVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
      });
    expect(okVerify.status).toBe(200);
    expect(okVerify.body.paymentStatus).toBe('PAID');
    expect(okVerify.body.order.id).toBe(orderId);
    expect(gatewayPayments.get(payId)!.captureCalls).toBe(1);

    // Duplicate verify callback is idempotent
    const dupVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
      });
    expect(dupVerify.status).toBe(200);
    expect(dupVerify.body.alreadyProcessed).toBe(true);
    expect(gatewayPayments.get(payId)!.captureCalls).toBe(1);

    // Repeated webhook + reconciliation leave stock untouched
    const whBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: payId, order_id: razorpayOrderId, amount: amountPaise, currency: 'INR' },
        },
      },
    });
    const whSig = signHmac(whBody, env.razorpayWebhookSecret);
    const evtId = `evt_flow_${Date.now()}`;

    const wh1 = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', whSig)
      .set('x-razorpay-event-id', evtId)
      .send(whBody);
    expect(wh1.status).toBe(200);

    const wh2 = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', whSig)
      .set('x-razorpay-event-id', evtId)
      .send(whBody);
    expect(wh2.status).toBe(200);

    const recAfterPaid = await request(app)
      .post('/api/checkout/razorpay/reconcile')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId });
    expect(recAfterPaid.status).toBe(200);
    expect(recAfterPaid.body.paymentStatus).toBe('PAID');

    inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(2);

    const reserveMovements = await prisma.stockMovementHistory.count({
      where: { orderId, changeType: 'RESERVE' },
    });
    expect(reserveMovements).toBe(1);

    const persistedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { invoice: true },
    });
    expect(persistedOrder.status).toBe('CONFIRMED');
    expect(persistedOrder.paymentStatus).toBe('PAID');
    expect(persistedOrder.invoice).not.toBeNull();
  });

  it('recovers cleanly from network interruption via pending reconciliation without double stock deduction', async () => {
    const { orderId, razorpayOrderId, amountPaise } = await seedCartAndCreateOrder('pending', 2);
    const payId = `pay_pending_${Date.now()}`;
    gatewayPayments.set(payId, {
      snapshot: { id: payId, order_id: razorpayOrderId, amount: amountPaise, currency: 'INR', status: 'authorized' },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 1,
    });

    const validSig = signHmac(`${razorpayOrderId}|${payId}`, env.razorpayKeySecret);
    const pendingRes = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
      });

    expect(pendingRes.status).toBe(202);
    expect(pendingRes.body.paymentStatus).toBe('PENDING');

    let inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(0);

    // Reconcile recovers once network returns
    const reconcileRes = await request(app)
      .post('/api/checkout/razorpay/reconcile')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId });

    expect(reconcileRes.status).toBe(200);
    expect(reconcileRes.body.paymentStatus).toBe('PAID');
    expect(reconcileRes.body.order.id).toBe(orderId);
    expect(gatewayPayments.get(payId)!.captureCalls).toBe(1);

    inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(2);
  });

  it('handles payment failure and customer dismissal without reserving stock', async () => {
    // 1. Failure flow
    const failOrder = await seedCartAndCreateOrder('fail', 1);
    const failPayId = `pay_failed_${Date.now()}`;
    gatewayPayments.set(failPayId, {
      snapshot: {
        id: failPayId,
        order_id: failOrder.razorpayOrderId,
        amount: failOrder.amountPaise,
        currency: 'INR',
        status: 'failed',
      },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });

    const failRes = await request(app)
      .post('/api/checkout/razorpay/failure')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId: failOrder.orderId,
        razorpayOrderId: failOrder.razorpayOrderId,
        razorpayPaymentId: failPayId,
        outcome: 'FAILED',
        reason: 'Card declined',
      });
    expect(failRes.status).toBe(402);
    expect(failRes.body.paymentStatus).toBe('FAILED');

    let inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(0);

    // 2. Customer dismissal flow
    const dismissOrder = await seedCartAndCreateOrder('dismiss', 1);
    const dismissRes = await request(app)
      .post('/api/checkout/razorpay/failure')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId: dismissOrder.orderId,
        razorpayOrderId: dismissOrder.razorpayOrderId,
        outcome: 'CANCELLED',
        reason: 'Customer closed Razorpay checkout window',
      });
    expect(dismissRes.status).toBe(200);
    expect(dismissRes.body.paymentStatus).toBe('CANCELLED');

    inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(0);
  });

  it('logs finalization failure safely, blocks retry on CAPTURED payment, and recovers via verify/reconcile/webhook with failureReason cleared', async () => {
    const { orderId, razorpayOrderId, amountPaise } = await seedCartAndCreateOrder('captured-fail', 2);
    const payId = `pay_captured_fail_${Date.now()}`;
    gatewayPayments.set(payId, {
      snapshot: {
        id: payId,
        order_id: razorpayOrderId,
        amount: amountPaise,
        currency: 'INR',
        status: 'captured',
      },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });

    // Simulate DB transaction failure during initial finalization
    setRazorpayPaymentFinalizer(async () => {
      throw Object.assign(new Error('Transaction already closed: A timeout occurred'), {
        code: 'P2028',
      });
    });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const validSig = signHmac(`${razorpayOrderId}|${payId}`, env.razorpayKeySecret);
    const firstVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
      });

    expect(firstVerify.status).toBe(202);
    expect(firstVerify.body.paymentStatus).toBe('PENDING');
    expect(errSpy).toHaveBeenCalledWith(
      '[Razorpay] Order finalization failed after confirmed capture:',
      expect.objectContaining({
        orderId,
        razorpayPaymentId: payId,
        errorCode: 'P2028',
      }),
    );
    errSpy.mockRestore();

    // Payment is CAPTURED, Order remains PENDING, 0 stock reserved
    let paymentRow = await prisma.payment.findUniqueOrThrow({ where: { razorpayOrderId } });
    expect(paymentRow.status).toBe('CAPTURED');
    expect(paymentRow.razorpayPaymentId).toBe(payId);
    expect(paymentRow.failureReason).toBe(
      'Razorpay confirmed capture; order finalization requires reconciliation.',
    );
    expect(paymentRow.stockReservedAt).toBeNull();

    let orderRow = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(orderRow.paymentStatus).toBe('PENDING');

    // Customer GET /api/orders/:id exposes status + failureReason (no secret signature)
    const orderGet = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(orderGet.status).toBe(200);
    expect(orderGet.body.order.payments[0].status).toBe('CAPTURED');
    expect(orderGet.body.order.payments[0].failureReason).toContain('reconciliation');
    expect(orderGet.body.order.payments[0].razorpaySignature).toBeUndefined();

    // Retry must be rejected with 409 PAYMENT_ALREADY_CAPTURED and must NOT create a new Razorpay order
    let retryOrderCreateCalls = 0;
    setRazorpayOrderCreator(async () => {
      retryOrderCreateCalls += 1;
      return { id: 'should_not_be_created' };
    });
    const retryRes = await request(app)
      .post('/api/checkout/razorpay/retry')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId });
    expect(retryRes.status).toBe(409);
    expect(retryRes.body.code).toBe('PAYMENT_ALREADY_CAPTURED');
    expect(retryOrderCreateCalls).toBe(0);

    // Clear simulated DB error: re-calling /verify recovers instead of returning early alreadyProcessed!
    setRazorpayPaymentFinalizer(undefined);
    const recoverVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
      });
    expect(recoverVerify.status).toBe(200);
    expect(recoverVerify.body.paymentStatus).toBe('PAID');
    expect(recoverVerify.body.alreadyProcessed).toBe(false);

    // Duplicate verify & duplicate webhook remain idempotent and keep failureReason null
    const dupVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
      });
    expect(dupVerify.status).toBe(200);
    expect(dupVerify.body.alreadyProcessed).toBe(true);

    const whBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: payId, order_id: razorpayOrderId, amount: amountPaise, currency: 'INR' },
        },
      },
    });
    const whSig = signHmac(whBody, env.razorpayWebhookSecret);
    const whRes = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', whSig)
      .set('x-razorpay-event-id', `evt_recover_${Date.now()}`)
      .send(whBody);
    expect(whRes.status).toBe(200);

    paymentRow = await prisma.payment.findUniqueOrThrow({ where: { razorpayOrderId } });
    expect(paymentRow.status).toBe('CAPTURED');
    expect(paymentRow.failureReason).toBeNull();
    expect(paymentRow.stockReservedAt).not.toBeNull();

    orderRow = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(orderRow.status).toBe('CONFIRMED');
    expect(orderRow.paymentStatus).toBe('PAID');

    const inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(2);
    expect(gatewayPayments.get(payId)!.captureCalls).toBe(0);
  });

  it('handles insufficient stock after payment capture safely and finalizes once stock is replenished', async () => {
    const { orderId, razorpayOrderId, amountPaise } = await seedCartAndCreateOrder('shortage', 2);
    const payId = `pay_shortage_${Date.now()}`;
    gatewayPayments.set(payId, {
      snapshot: {
        id: payId,
        order_id: razorpayOrderId,
        amount: amountPaise,
        currency: 'INR',
        status: 'captured',
      },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });

    // Simulate another order consuming stock before finalization (1 left vs 2 ordered)
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { currentStock: 10, reservedStock: 9 },
    });

    const validSig = signHmac(`${razorpayOrderId}|${payId}`, env.razorpayKeySecret);
    const shortageVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payId,
        razorpaySignature: validSig,
      });
    expect(shortageVerify.status).toBe(202);
    expect(shortageVerify.body.paymentStatus).toBe('PENDING');
    expect(shortageVerify.body.reasonCode).toBe('INSUFFICIENT_STOCK');

    // Never oversell & never mark order PAID when stock is short
    let inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(9);
    let orderRow = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(orderRow.paymentStatus).toBe('PENDING');
    let payRow = await prisma.payment.findUniqueOrThrow({ where: { razorpayOrderId } });
    expect(payRow.status).toBe('CAPTURED');
    expect(payRow.failureReason).toContain('insufficient');

    // Admin reconciliation surfaces INSUFFICIENT_STOCK cleanly
    const adminShortage = await request(app)
      .post(`/api/admin/orders/${orderId}/payments/reconcile`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminShortage.status).toBe(200);
    expect(adminShortage.body.outcome).toBe('CAPTURED');
    expect(adminShortage.body.reasonCode).toBe('INSUFFICIENT_STOCK');

    // Admin replenishes stock (+2 units) and reconciles cleanly
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { currentStock: 12 },
    });

    const adminRecovered = await request(app)
      .post(`/api/admin/orders/${orderId}/payments/reconcile`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRecovered.status).toBe(200);
    expect(adminRecovered.body.outcome).toBe('CAPTURED');
    expect(adminRecovered.body.reasonCode).toBeUndefined();

    inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(11);
    orderRow = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(orderRow.status).toBe('CONFIRMED');
    expect(orderRow.paymentStatus).toBe('PAID');
    payRow = await prisma.payment.findUniqueOrThrow({ where: { razorpayOrderId } });
    expect(payRow.failureReason).toBeNull();
    expect(gatewayPayments.get(payId)!.captureCalls).toBe(0);
  });

  it('rejects a different captured payment ID without overwriting stored identity or order state', async () => {
    const { orderId, razorpayOrderId, amountPaise } = await seedCartAndCreateOrder('diff-cap', 2);
    const payA = `pay_captured_a_${Date.now()}`;
    const payB = `pay_captured_b_${Date.now()}`;

    await prisma.payment.update({
      where: { razorpayOrderId },
      data: {
        status: 'CAPTURED',
        razorpayPaymentId: payA,
        failureReason: 'Razorpay confirmed capture; order finalization requires reconciliation.',
      },
    });

    gatewayPayments.set(payB, {
      snapshot: {
        id: payB,
        order_id: razorpayOrderId,
        amount: amountPaise,
        currency: 'INR',
        status: 'captured',
      },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });

    const sigB = signHmac(`${razorpayOrderId}|${payB}`, env.razorpayKeySecret);
    const verifyRes = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId,
        razorpayOrderId,
        razorpayPaymentId: payB,
        razorpaySignature: sigB,
      });
    expect(verifyRes.status).toBe(409);
    expect(verifyRes.body.code).toBe('PAYMENT_ALREADY_CAPTURED');

    const whBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: payB, order_id: razorpayOrderId, amount: amountPaise, currency: 'INR' },
        },
      },
    });
    const whRes = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signHmac(whBody, env.razorpayWebhookSecret))
      .set('x-razorpay-event-id', `evt_diff_cap_${Date.now()}`)
      .send(whBody);
    expect(whRes.status).toBe(409);
    expect(whRes.body.code).toBe('PAYMENT_ALREADY_CAPTURED');

    await expect(
      finalizeRazorpayPayment({
        expectedMode: 'test',
        razorpayOrderId,
        razorpayPaymentId: payB,
        paidAmountPaise: amountPaise,
        paidCurrency: 'INR',
      }),
    ).rejects.toMatchObject({ code: 'PAYMENT_ALREADY_CAPTURED' });

    const payRow = await prisma.payment.findUniqueOrThrow({ where: { razorpayOrderId } });
    expect(payRow.status).toBe('CAPTURED');
    expect(payRow.razorpayPaymentId).toBe(payA);
    const orderRow = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(orderRow.paymentStatus).toBe('PENDING');
    const inv = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inv.reservedStock).toBe(0);
  });

  it('rejects finalization for FAILED/CANCELLED payments and CANCELLED orders without converting to CAPTURED', async () => {
    for (const terminalPaymentStatus of ['FAILED', 'CANCELLED'] as const) {
      const { orderId, razorpayOrderId, amountPaise } = await seedCartAndCreateOrder(
        `term-${terminalPaymentStatus.toLowerCase()}`,
        1,
      );
      await prisma.payment.update({
        where: { razorpayOrderId },
        data: { status: terminalPaymentStatus, failureReason: `Marked ${terminalPaymentStatus}` },
      });

      const latePayId = `pay_late_${terminalPaymentStatus}_${Date.now()}`;
      gatewayPayments.set(latePayId, {
        snapshot: {
          id: latePayId,
          order_id: razorpayOrderId,
          amount: amountPaise,
          currency: 'INR',
          status: 'captured',
        },
        captureCalls: 0,
        failCaptureTimes: 0,
        failFetchTimes: 0,
      });

      const verifyRes = await request(app)
        .post('/api/checkout/razorpay/verify')
        .set('Authorization', `Bearer ${token}`)
        .send({
          orderId,
          razorpayOrderId,
          razorpayPaymentId: latePayId,
          razorpaySignature: signHmac(`${razorpayOrderId}|${latePayId}`, env.razorpayKeySecret),
        });
      expect(verifyRes.status).toBe(409);
      expect(verifyRes.body.code).toBe('PAYMENT_NOT_RECOVERABLE');

      const whBody = JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: latePayId,
              order_id: razorpayOrderId,
              amount: amountPaise,
              currency: 'INR',
            },
          },
        },
      });
      const whRes = await request(app)
        .post('/api/checkout/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', signHmac(whBody, env.razorpayWebhookSecret))
        .set('x-razorpay-event-id', `evt_term_${terminalPaymentStatus}_${Date.now()}`)
        .send(whBody);
      expect(whRes.status).toBe(409);
      expect(whRes.body.code).toBe('PAYMENT_NOT_RECOVERABLE');

      const reconcileRes = await request(app)
        .post('/api/checkout/razorpay/reconcile')
        .set('Authorization', `Bearer ${token}`)
        .send({ orderId });
      expect(reconcileRes.status).toBe(409);
      expect(reconcileRes.body.code).toBe('PAYMENT_NOT_RECOVERABLE');

      const payRow = await prisma.payment.findUniqueOrThrow({ where: { razorpayOrderId } });
      expect(payRow.status).toBe(terminalPaymentStatus);
      const orderRow = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      expect(orderRow.paymentStatus).toBe('PENDING');
      expect((await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock).toBe(0);
    }

    const cancelledOrder = await seedCartAndCreateOrder('cancelled-order', 1);
    await prisma.order.update({
      where: { id: cancelledOrder.orderId },
      data: { status: 'CANCELLED' },
    });

    const payForCancelled = `pay_cancelled_${Date.now()}`;
    gatewayPayments.set(payForCancelled, {
      snapshot: {
        id: payForCancelled,
        order_id: cancelledOrder.razorpayOrderId,
        amount: cancelledOrder.amountPaise,
        currency: 'INR',
        status: 'captured',
      },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });

    const cancelVerifyRes = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId: cancelledOrder.orderId,
        razorpayOrderId: cancelledOrder.razorpayOrderId,
        razorpayPaymentId: payForCancelled,
        razorpaySignature: signHmac(
          `${cancelledOrder.razorpayOrderId}|${payForCancelled}`,
          env.razorpayKeySecret,
        ),
      });
    expect(cancelVerifyRes.status).toBe(409);
    expect(cancelVerifyRes.body.code).toBe('ORDER_CANCELLED');

    const cancelWhBody = JSON.stringify({
      event: 'order.paid',
      payload: {
        payment: {
          entity: {
            id: payForCancelled,
            order_id: cancelledOrder.razorpayOrderId,
            amount: cancelledOrder.amountPaise,
            currency: 'INR',
          },
        },
        order: { entity: { id: cancelledOrder.razorpayOrderId } },
      },
    });
    const cancelWhRes = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signHmac(cancelWhBody, env.razorpayWebhookSecret))
      .set('x-razorpay-event-id', `evt_cancel_ord_${Date.now()}`)
      .send(cancelWhBody);
    expect(cancelWhRes.status).toBe(409);
    expect(cancelWhRes.body.code).toBe('ORDER_CANCELLED');

    const persistedCancelledOrder = await prisma.order.findUniqueOrThrow({
      where: { id: cancelledOrder.orderId },
    });
    expect(persistedCancelledOrder.status).toBe('CANCELLED');
    expect(persistedCancelledOrder.paymentStatus).toBe('PENDING');
    const persistedCancelledPay = await prisma.payment.findUniqueOrThrow({
      where: { razorpayOrderId: cancelledOrder.razorpayOrderId },
    });
    expect(persistedCancelledPay.status).toBe('INITIATED');
    expect((await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock).toBe(0);
  });

  it('prevents concurrent reconciliation/finalization from overwriting payment identity or double-reserving stock', async () => {
    // 1. Concurrent webhooks with different captured payment IDs for the same INITIATED order
    const raceDiff = await seedCartAndCreateOrder('race-diff', 2);
    const racePayA = `pay_race_a_${Date.now()}`;
    const racePayB = `pay_race_b_${Date.now()}`;
    gatewayPayments.set(racePayA, {
      snapshot: {
        id: racePayA,
        order_id: raceDiff.razorpayOrderId,
        amount: raceDiff.amountPaise,
        currency: 'INR',
        status: 'captured',
      },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });
    gatewayPayments.set(racePayB, {
      snapshot: {
        id: racePayB,
        order_id: raceDiff.razorpayOrderId,
        amount: raceDiff.amountPaise,
        currency: 'INR',
        status: 'captured',
      },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });

    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/checkout/razorpay/verify')
        .set('Authorization', `Bearer ${token}`)
        .send({
          orderId: raceDiff.orderId,
          razorpayOrderId: raceDiff.razorpayOrderId,
          razorpayPaymentId: racePayA,
          razorpaySignature: signHmac(
            `${raceDiff.razorpayOrderId}|${racePayA}`,
            env.razorpayKeySecret,
          ),
        }),
      request(app)
        .post('/api/checkout/razorpay/verify')
        .set('Authorization', `Bearer ${token}`)
        .send({
          orderId: raceDiff.orderId,
          razorpayOrderId: raceDiff.razorpayOrderId,
          razorpayPaymentId: racePayB,
          razorpaySignature: signHmac(
            `${raceDiff.razorpayOrderId}|${racePayB}`,
            env.razorpayKeySecret,
          ),
        }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const committedPay = await prisma.payment.findUniqueOrThrow({
      where: { razorpayOrderId: raceDiff.razorpayOrderId },
    });
    expect(committedPay.status).toBe('CAPTURED');
    const winningPayId = resA.status === 200 ? racePayA : racePayB;
    expect(committedPay.razorpayPaymentId).toBe(winningPayId);

    expect(
      await prisma.stockMovementHistory.count({
        where: { orderId: raceDiff.orderId, changeType: 'RESERVE' },
      }),
    ).toBe(1);
    expect(await prisma.invoice.count({ where: { orderId: raceDiff.orderId } })).toBe(1);
    expect((await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock).toBe(2);

    // 2. Concurrent finalizations for the same payment ID both return committed CONFIRMED/PAID order without double-reserving
    const raceSame = await seedCartAndCreateOrder('race-same', 2);
    const samePayId = `pay_race_same_${Date.now()}`;
    const [finOne, finTwo] = await Promise.all([
      finalizeRazorpayPayment({
        expectedMode: 'test',
        razorpayOrderId: raceSame.razorpayOrderId,
        razorpayPaymentId: samePayId,
        paidAmountPaise: raceSame.amountPaise,
        paidCurrency: 'INR',
      }),
      finalizeRazorpayPayment({
        expectedMode: 'test',
        razorpayOrderId: raceSame.razorpayOrderId,
        razorpayPaymentId: samePayId,
        paidAmountPaise: raceSame.amountPaise,
        paidCurrency: 'INR',
      }),
    ]);

    expect(finOne.order.paymentStatus).toBe('PAID');
    expect(finOne.order.status).toBe('CONFIRMED');
    expect(finTwo.order.paymentStatus).toBe('PAID');
    expect(finTwo.order.status).toBe('CONFIRMED');
    expect([finOne.alreadyProcessed, finTwo.alreadyProcessed].sort()).toEqual([false, true]);
    expect(
      await prisma.stockMovementHistory.count({
        where: { orderId: raceSame.orderId, changeType: 'RESERVE' },
      }),
    ).toBe(1);
    expect(await prisma.invoice.count({ where: { orderId: raceSame.orderId } })).toBe(1);
    expect((await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock).toBe(2);

    // 3. Delayed payment.failed webhook on a captured/paid order cannot downgrade payment or order state
    const delayedFailPayId = `pay_delayed_fail_${Date.now()}`;
    gatewayPayments.set(delayedFailPayId, {
      snapshot: {
        id: delayedFailPayId,
        order_id: raceSame.razorpayOrderId,
        amount: raceSame.amountPaise,
        currency: 'INR',
        status: 'failed',
      },
      captureCalls: 0,
      failCaptureTimes: 0,
      failFetchTimes: 0,
    });
    const delayedFailBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: delayedFailPayId,
            order_id: raceSame.razorpayOrderId,
            error_description: 'Delayed failure webhook after capture',
          },
        },
      },
    });
    const delayedFailRes = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signHmac(delayedFailBody, env.razorpayWebhookSecret))
      .set('x-razorpay-event-id', `evt_delayed_fail_${Date.now()}`)
      .send(delayedFailBody);
    expect(delayedFailRes.status).toBe(200);

    const raceSameOrder = await prisma.order.findUniqueOrThrow({ where: { id: raceSame.orderId } });
    expect(raceSameOrder.status).toBe('CONFIRMED');
    expect(raceSameOrder.paymentStatus).toBe('PAID');
    const raceSamePay = await prisma.payment.findUniqueOrThrow({
      where: { razorpayOrderId: raceSame.razorpayOrderId },
    });
    expect(raceSamePay.status).toBe('CAPTURED');
    expect(raceSamePay.razorpayPaymentId).toBe(samePayId);
  });
});
