import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import {
  setRazorpayOrderCreator,
  setRazorpayPaymentFinalizer,
  setRazorpayPaymentGateway,
  type RazorpayPaymentSnapshot,
} from '../src/routes/checkout';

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
});
