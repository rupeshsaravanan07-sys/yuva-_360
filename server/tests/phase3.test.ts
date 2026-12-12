import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

function signHmac(message: string, secret: string) {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let beforeGatewayFetch: ((paymentId: string) => Promise<void>) | undefined;
let beforeGatewayOrderPayments: ((orderId: string) => Promise<void>) | undefined;
let beforeGatewayCapture: ((paymentId: string) => Promise<void>) | undefined;

const mockGatewayPayments = new Map<
  string,
  {
    payment: RazorpayPaymentSnapshot;
    captureStatus?: string;
    captureCalls: number;
    fetchFailures: number;
    captureFailures: number;
  }
>();

function setMockGatewayPayment(
  paymentId: string,
  orderId: string,
  amount: number,
  status: string,
  captureStatus?: string,
) {
  mockGatewayPayments.set(paymentId, {
    payment: { id: paymentId, order_id: orderId, amount, currency: 'INR', status },
    captureStatus,
    captureCalls: 0,
    fetchFailures: 0,
    captureFailures: 0,
  });
}

async function createRazorpayOrderForTest(params: {
  token: string;
  userId: string;
  productId: string;
  variantId: string;
  addressId: string;
  key: string;
}) {
  const { token, userId, productId, variantId, addressId, key } = params;
  await prisma.inventory.updateMany({
    where: { productId, variantId },
    data: { currentStock: 5, reservedStock: 0 },
  });
  await prisma.cartItem.deleteMany({ where: { cart: { userId } } });
  await request(app)
    .post('/api/cart/items')
    .set('Authorization', `Bearer ${token}`)
    .send({ productId, variantId, quantity: 1 });
  setRazorpayOrderCreator(async () => ({ id: `order_${key}_${Date.now()}` }));
  const response = await request(app)
    .post('/api/checkout/razorpay/create-order')
    .set('Authorization', `Bearer ${token}`)
    .send({ addressId, idempotencyKey: `${key}-${Date.now()}` });
  expect(response.status).toBe(201);
  return response.body as {
    orderId: string;
    orderNumber: string;
    razorpayOrderId: string;
    amountPaise: number;
  };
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
    setRazorpayPaymentGateway({
      fetch: async (paymentId) => {
        const record = mockGatewayPayments.get(paymentId);
        if (!record) throw new Error('Mock Razorpay payment was not configured.');
        await beforeGatewayFetch?.(paymentId);
        if (record.fetchFailures > 0) {
          record.fetchFailures -= 1;
          throw new Error('Simulated Razorpay status lookup failure.');
        }
        return { ...record.payment };
      },
      fetchOrderPayments: async (orderId) => {
        await beforeGatewayOrderPayments?.(orderId);
        return [...mockGatewayPayments.values()]
          .filter((record) => record.payment.order_id === orderId)
          .map((record) => ({ ...record.payment }));
      },
      capture: async (paymentId) => {
        const record = mockGatewayPayments.get(paymentId);
        if (!record) throw new Error('Mock Razorpay payment was not configured.');
        record.captureCalls += 1;
        await beforeGatewayCapture?.(paymentId);
        if (record.captureFailures > 0) {
          record.captureFailures -= 1;
          record.payment.status = record.captureStatus || 'authorized';
          record.fetchFailures = Math.max(record.fetchFailures, 1);
          throw new Error('Simulated Razorpay capture timeout.');
        }
        record.payment.status = record.captureStatus || 'captured';
        return { ...record.payment };
      },
    });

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
    beforeGatewayFetch = undefined;
    beforeGatewayOrderPayments = undefined;
    beforeGatewayCapture = undefined;
    setRazorpayOrderCreator(undefined);
    setRazorpayPaymentFinalizer(undefined);
    mockGatewayPayments.clear();
    env.razorpayKeyId = 'rzp_test_local_key';
    env.razorpayKeySecret = 'rzp_test_local_secret_123456';
    env.razorpayMode = 'test';
    env.razorpayWebhookSecret = 'rzp_test_webhook_secret_123456';
    env.razorpayTestWebhookSecret = 'rzp_test_webhook_secret_123456';
  });

  afterAll(async () => {
    setRazorpayOrderCreator(undefined);
    setRazorpayPaymentFinalizer(undefined);
    setRazorpayPaymentGateway(undefined);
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
      .send({ addressId: addrThanjavurId, codAdvanceAcknowledged: true });
    expect(codThanjavur.status).toBe(422);
  });

  it('places COD order atomically, deduplicates idempotent retries, and restores stock on cancellation', async () => {
    const idempKey = `cod-key-${Date.now()}`;
    const cod1 = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${token1}`)
      .send({ addressId: addrChennaiId, idempotencyKey: idempKey, codAdvanceAcknowledged: true });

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
      .send({ addressId: addrChennaiId, idempotencyKey: idempKey, codAdvanceAcknowledged: true });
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
    setMockGatewayPayment(rzpPaymentId, rzpOrderId, 204900, 'captured');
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

  it('keeps authorized payments pending until Razorpay confirms capture and marks fetched failures failed', async () => {
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { currentStock: 5, reservedStock: 0 },
    });

    const authorizedOrderId = `order_authorized_${Date.now()}`;
    const authorizedPaymentId = `pay_authorized_${Date.now()}`;
    const authorizedOrder = await prisma.order.create({
      data: {
        orderNumber: `ORD-AUTH-${Date.now()}`,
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
            razorpayMode: 'test',
            razorpayOrderId: authorizedOrderId,
          },
        },
      },
    });
    setMockGatewayPayment(
      authorizedPaymentId,
      authorizedOrderId,
      204900,
      'authorized',
      'authorized',
    );
    const authorizedSignature = signHmac(
      `${authorizedOrderId}|${authorizedPaymentId}`,
      env.razorpayKeySecret,
    );

    const awaitingCapture = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: authorizedOrder.id,
        razorpayOrderId: authorizedOrderId,
        razorpayPaymentId: authorizedPaymentId,
        razorpaySignature: authorizedSignature,
      });
    expect(awaitingCapture.status).toBe(202);
    expect(awaitingCapture.body.paymentStatus).toBe('PENDING');
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: authorizedOrder.id } })).paymentStatus,
    ).toBe('PENDING');
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { razorpayOrderId: authorizedOrderId } }))
        .status,
    ).toBe('CAPTURE_PENDING');
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock,
    ).toBe(1);
    expect(
      await prisma.invoice.findUnique({ where: { orderId: authorizedOrder.id } }),
    ).toBeNull();
    expect(mockGatewayPayments.get(authorizedPaymentId)?.captureCalls).toBe(1);

    const duplicateAuthorizedVerify = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: authorizedOrder.id,
        razorpayOrderId: authorizedOrderId,
        razorpayPaymentId: authorizedPaymentId,
        razorpaySignature: authorizedSignature,
      });
    expect(duplicateAuthorizedVerify.status).toBe(202);
    expect(mockGatewayPayments.get(authorizedPaymentId)?.captureCalls).toBe(1);

    const gatewayRecord = mockGatewayPayments.get(authorizedPaymentId)!;
    gatewayRecord.payment.status = 'captured';
    const capturedEvent = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: authorizedPaymentId,
            order_id: authorizedOrderId,
            amount: 204900,
            currency: 'INR',
          },
        },
      },
    });
    const eventId = `evt_authorized_captured_${Date.now()}`;
    const postCapturedEvent = () =>
      request(app)
        .post('/api/checkout/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', signHmac(capturedEvent, env.razorpayTestWebhookSecret))
        .set('x-razorpay-event-id', eventId)
        .send(capturedEvent);
    expect((await postCapturedEvent()).status).toBe(200);
    expect((await postCapturedEvent()).status).toBe(200);
    const finalizedAuthorizedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: authorizedOrder.id },
      include: { invoice: true },
    });
    expect(finalizedAuthorizedOrder.paymentStatus).toBe('PAID');
    expect(finalizedAuthorizedOrder.invoice).not.toBeNull();
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock,
    ).toBe(1);

    const failedOrderId = `order_failed_${Date.now()}`;
    const failedPaymentId = `pay_failed_${Date.now()}`;
    const failedOrder = await prisma.order.create({
      data: {
        orderNumber: `ORD-FAILED-${Date.now()}`,
        userId: user2Id,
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
            razorpayMode: 'test',
            razorpayOrderId: failedOrderId,
          },
        },
      },
    });
    setMockGatewayPayment(failedPaymentId, failedOrderId, 204900, 'failed');
    const failedSignature = signHmac(
      `${failedOrderId}|${failedPaymentId}`,
      env.razorpayKeySecret,
    );
    const failedVerification = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token2}`)
      .send({
        orderId: failedOrder.id,
        razorpayOrderId: failedOrderId,
        razorpayPaymentId: failedPaymentId,
        razorpaySignature: failedSignature,
      });
    expect(failedVerification.status).toBe(402);
    expect(failedVerification.body.paymentStatus).toBe('FAILED');
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: failedOrder.id } })).paymentStatus,
    ).toBe('FAILED');
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock,
    ).toBe(1);
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { currentStock: 3, reservedStock: 1 },
    });
  });

  it('keeps cancellation from racing an authorized payment or a confirmed capture', async () => {
    const authorizedOrder = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'cancel-auth',
    });
    const authorizedPaymentId = `pay_cancel_auth_${Date.now()}`;
    setMockGatewayPayment(
      authorizedPaymentId,
      authorizedOrder.razorpayOrderId,
      authorizedOrder.amountPaise,
      'authorized',
    );

    const authCancel = await request(app)
      .post(`/api/orders/${authorizedOrder.orderId}/cancel`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ reason: 'Test cancellation during authorization' });
    expect(authCancel.status).toBe(409);
    expect(authCancel.body.code).toBe('PAYMENT_RECONCILIATION_PENDING');
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: authorizedOrder.orderId } })).status,
    ).not.toBe('CANCELLED');
    expect(
      (await prisma.payment.findUniqueOrThrow({
        where: { razorpayOrderId: authorizedOrder.razorpayOrderId },
      })).status,
    ).toBe('AUTHORIZED');
    expect(mockGatewayPayments.get(authorizedPaymentId)?.captureCalls).toBe(0);

    const capturedOrder = await createRazorpayOrderForTest({
      token: token2,
      userId: user2Id,
      productId,
      variantId,
      addressId: addrUser2Id,
      key: 'cancel-captured',
    });
    const capturedPaymentId = `pay_cancel_captured_${Date.now()}`;
    setMockGatewayPayment(
      capturedPaymentId,
      capturedOrder.razorpayOrderId,
      capturedOrder.amountPaise,
      'captured',
    );

    const capturedCancel = await request(app)
      .post(`/api/orders/${capturedOrder.orderId}/cancel`)
      .set('Authorization', `Bearer ${token2}`)
      .send({ reason: 'Test cancellation after capture' });
    expect(capturedCancel.status).toBe(409);
    expect(capturedCancel.body.code).toBe('PAYMENT_ALREADY_CAPTURED');
    const paid = await prisma.order.findUniqueOrThrow({
      where: { id: capturedOrder.orderId },
      include: { invoice: true },
    });
    expect(paid.status).toBe('CONFIRMED');
    expect(paid.paymentStatus).toBe('PAID');
    expect(paid.invoice).not.toBeNull();
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock,
    ).toBe(1);
  });

  it('overlaps cancellation with authorization and keeps the order uncancelled', async () => {
    const order = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'cancel-auth-overlap',
    });
    const paymentId = `pay_cancel_overlap_${Date.now()}`;
    setMockGatewayPayment(paymentId, order.razorpayOrderId, order.amountPaise, 'authorized');

    const fetchEntered = deferred();
    const releaseFetch = deferred();
    let pauseOnce = true;
    beforeGatewayOrderPayments = async () => {
      if (!pauseOnce) return;
      pauseOnce = false;
      fetchEntered.resolve();
      await releaseFetch.promise;
    };

    const cancellation = request(app)
      .post(`/api/orders/${order.orderId}/cancel`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ reason: 'Concurrent authorization test' })
      .then((response) => response);
    await fetchEntered.promise;

    const verification = request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: order.orderId,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signHmac(
          `${order.razorpayOrderId}|${paymentId}`,
          env.razorpayKeySecret,
        ),
      })
      .then((response) => response);
    expect((await verification).status).toBe(202);
    releaseFetch.resolve();
    const cancelResponse = await cancellation;

    expect(cancelResponse.status).toBe(409);
    expect(mockGatewayPayments.get(paymentId)?.captureCalls).toBe(0);
    const persistedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.orderId },
    });
    expect(persistedOrder.status).not.toBe('CANCELLED');
  });

  it('does not issue capture from a captured webhook when fetched status is only authorized', async () => {
    const order = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'stale-captured-webhook',
    });
    const paymentId = `pay_stale_captured_${Date.now()}`;
    setMockGatewayPayment(paymentId, order.razorpayOrderId, order.amountPaise, 'authorized');
    const body = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: paymentId,
            order_id: order.razorpayOrderId,
            amount: order.amountPaise,
            currency: 'INR',
          },
        },
      },
    });
    const capturedWebhook = await request(app)
      .post('/api/checkout/razorpay/webhook')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', signHmac(body, env.razorpayTestWebhookSecret))
      .set('x-razorpay-event-id', `evt_stale_captured_${order.orderId}`)
      .send(body);

    expect(capturedWebhook.status).toBe(200);
    expect(mockGatewayPayments.get(paymentId)?.captureCalls).toBe(0);
    expect(
      (await prisma.payment.findUniqueOrThrow({
        where: { razorpayOrderId: order.razorpayOrderId },
      })).status,
    ).toBe('AUTHORIZED');
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock,
    ).toBe(0);
  });

  it('serializes capture with duplicate concurrent webhook finalization', async () => {
    const order = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'capture-webhook-overlap',
    });
    const paymentId = `pay_capture_webhook_${Date.now()}`;
    setMockGatewayPayment(
      paymentId,
      order.razorpayOrderId,
      order.amountPaise,
      'authorized',
    );

    const captureEntered = deferred();
    const releaseCapture = deferred();
    let captureCount = 0;
    beforeGatewayCapture = async () => {
      captureCount += 1;
      if (captureCount === 1) {
        captureEntered.resolve();
        await releaseCapture.promise;
      }
    };
    const verifyPromise = request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: order.orderId,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signHmac(
          `${order.razorpayOrderId}|${paymentId}`,
          env.razorpayKeySecret,
        ),
      })
      .then((response) => response);
    await captureEntered.promise;

    const cancellationDuringCapture = await request(app)
      .post(`/api/orders/${order.orderId}/cancel`)
      .set('Authorization', `Bearer ${token1}`)
      .send({ reason: 'Concurrent capture test' });
    expect(cancellationDuringCapture.status).toBe(409);

    const mock = mockGatewayPayments.get(paymentId)!;
    mock.payment.status = 'captured';
    const body = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: paymentId,
            order_id: order.razorpayOrderId,
            amount: order.amountPaise,
            currency: 'INR',
          },
        },
      },
    });
    const firstFetch = deferred();
    const secondFetch = deferred();
    const releaseWebhookFetches = deferred();
    let fetchCount = 0;
    beforeGatewayFetch = async () => {
      fetchCount += 1;
      if (fetchCount === 1) firstFetch.resolve();
      if (fetchCount === 2) secondFetch.resolve();
      await releaseWebhookFetches.promise;
    };
    const postWebhook = () =>
      request(app)
        .post('/api/checkout/razorpay/webhook')
        .set('Content-Type', 'application/json')
        .set('x-razorpay-signature', signHmac(body, env.razorpayTestWebhookSecret))
        .set('x-razorpay-event-id', `evt_concurrent_${order.orderId}`)
        .send(body);
    const webhookOne = postWebhook().then((response) => response);
    const webhookTwo = postWebhook().then((response) => response);
    await Promise.all([firstFetch.promise, secondFetch.promise]);
    releaseWebhookFetches.resolve();
    const webhookResponses = await Promise.all([webhookOne, webhookTwo]);
    expect(webhookResponses.map((response) => response.status)).toEqual([200, 200]);

    releaseCapture.resolve();
    expect((await verifyPromise).status).toBe(200);
    const finalized = await prisma.order.findUniqueOrThrow({
      where: { id: order.orderId },
      include: { invoice: true },
    });
    expect(finalized.paymentStatus).toBe('PAID');
    expect(finalized.status).not.toBe('CANCELLED');
    expect(finalized.invoice).not.toBeNull();
    expect(await prisma.invoice.count({ where: { orderId: order.orderId } })).toBe(1);
    expect(
      await prisma.stockMovementHistory.count({
        where: { orderId: order.orderId, changeType: 'RESERVE' },
      }),
    ).toBe(1);
    expect(mock.captureCalls).toBe(1);
  });

  it('prevents concurrent Razorpay reservations from overselling limited stock', async () => {
    const orderOne = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'rzp-stock-race-one',
    });
    const orderTwo = await createRazorpayOrderForTest({
      token: token2,
      userId: user2Id,
      productId,
      variantId,
      addressId: addrUser2Id,
      key: 'rzp-stock-race-two',
    });
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { currentStock: 1, reservedStock: 0 },
    });
    const paymentOne = `pay_stock_one_${Date.now()}`;
    const paymentTwo = `pay_stock_two_${Date.now()}`;
    setMockGatewayPayment(
      paymentOne,
      orderOne.razorpayOrderId,
      orderOne.amountPaise,
      'authorized',
      'captured',
    );
    setMockGatewayPayment(
      paymentTwo,
      orderTwo.razorpayOrderId,
      orderTwo.amountPaise,
      'authorized',
      'captured',
    );

    const captureEntered = deferred();
    const releaseCapture = deferred();
    let captureCount = 0;
    beforeGatewayCapture = async () => {
      captureCount += 1;
      if (captureCount === 1) {
        captureEntered.resolve();
        await releaseCapture.promise;
      }
    };
    const verify = (session: typeof orderOne, userToken: string, paymentId: string) =>
      request(app)
        .post('/api/checkout/razorpay/verify')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          orderId: session.orderId,
          razorpayOrderId: session.razorpayOrderId,
          razorpayPaymentId: paymentId,
          razorpaySignature: signHmac(
            `${session.razorpayOrderId}|${paymentId}`,
            env.razorpayKeySecret,
          ),
        });
    const first = verify(orderOne, token1, paymentOne).then((response) => response);
    const second = verify(orderTwo, token2, paymentTwo).then((response) => response);
    await captureEntered.promise;
    const otherResult = await Promise.race([
      first.then((response) => ({ response, paymentId: paymentOne })),
      second.then((response) => ({ response, paymentId: paymentTwo })),
    ]);
    expect([202, 409]).toContain(otherResult.response.status);
    if (otherResult.response.status === 409) {
      expect(otherResult.response.body.code).toBe('CONCURRENT_STOCK_CONFLICT');
    }
    expect(mockGatewayPayments.get(otherResult.paymentId)?.captureCalls).toBe(0);
    releaseCapture.resolve();
    const responses = await Promise.all([first, second]);
    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    const inventory = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(inventory.reservedStock).toBe(1);
    expect(inventory.reservedStock).toBeLessThanOrEqual(inventory.currentStock);
  });

  it('provides authenticated admin reconciliation and deduplicates customer/admin recovery', async () => {
    const order = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'admin-reconcile-race',
    });
    const paymentId = `pay_admin_reconcile_${Date.now()}`;
    setMockGatewayPayment(
      paymentId,
      order.razorpayOrderId,
      order.amountPaise,
      'authorized',
    );
    const mock = mockGatewayPayments.get(paymentId)!;
    mock.captureFailures = 1;
    const verifyResponse = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: order.orderId,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signHmac(
          `${order.razorpayOrderId}|${paymentId}`,
          env.razorpayKeySecret,
        ),
      });
    expect(verifyResponse.status).toBe(202);

    const customerDenied = await request(app)
      .post(`/api/admin/orders/${order.orderId}/payments/reconcile`)
      .set('Authorization', `Bearer ${token1}`);
    expect(customerDenied.status).toBe(403);
    const wrongOwner = await request(app)
      .post('/api/checkout/razorpay/reconcile')
      .set('Authorization', `Bearer ${token2}`)
      .send({ orderId: order.orderId });
    expect(wrongOwner.status).toBe(404);

    const adminList = await request(app)
      .get('/api/admin/orders/payments/reconciliation')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminList.status).toBe(200);
    const savedPayment = await prisma.payment.findUniqueOrThrow({
      where: { razorpayOrderId: order.razorpayOrderId },
    });
    expect(adminList.body.payments.some((payment: { id: string }) =>
      payment.id === savedPayment.id,
    )).toBe(true);

    mock.fetchFailures = 1;
    const unresolvedResolution = await request(app)
      .post(`/api/admin/orders/${order.orderId}/payments/reconcile`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(unresolvedResolution.status).toBe(202);
    expect(unresolvedResolution.body.outcome).toBe('UNRESOLVED');
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock,
    ).toBe(1);

    const authorizedResolution = await request(app)
      .post(`/api/admin/orders/${order.orderId}/payments/reconcile`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(authorizedResolution.status).toBe(200);
    expect(authorizedResolution.body.outcome).toBe('AUTHORIZED');
    expect(authorizedResolution.body.message).toContain('previous capture request remains unresolved');
    expect(mock.captureCalls).toBe(1);
    expect(
      (await prisma.payment.findUniqueOrThrow({
        where: { razorpayOrderId: order.razorpayOrderId },
      })).status,
    ).toBe('CAPTURE_PENDING');

    mock.payment.status = 'captured';
    const firstFetch = deferred();
    const secondFetch = deferred();
    const releaseFetches = deferred();
    let fetchCount = 0;
    beforeGatewayFetch = async () => {
      fetchCount += 1;
      if (fetchCount === 1) firstFetch.resolve();
      if (fetchCount === 2) secondFetch.resolve();
      await releaseFetches.promise;
    };
    const customerRecovery = request(app)
      .post('/api/checkout/razorpay/reconcile')
      .set('Authorization', `Bearer ${token1}`)
      .send({ orderId: order.orderId })
      .then((response) => response);
    const adminRecovery = request(app)
      .post(`/api/admin/orders/${order.orderId}/payments/reconcile`)
      .set('Authorization', `Bearer ${adminToken}`)
      .then((response) => response);
    await Promise.all([firstFetch.promise, secondFetch.promise]);
    releaseFetches.resolve();
    const [customerResult, adminResult] = await Promise.all([
      customerRecovery,
      adminRecovery,
    ]);
    expect(customerResult.status).toBe(200);
    expect(customerResult.body.paymentStatus).toBe('PAID');
    expect(adminResult.status).toBe(200);
    expect(adminResult.body.outcome).toBe('CAPTURED');
    expect(mock.captureCalls).toBe(1);
    expect(await prisma.invoice.count({ where: { orderId: order.orderId } })).toBe(1);
    expect(
      await prisma.stockMovementHistory.count({
        where: { orderId: order.orderId, changeType: 'RESERVE' },
      }),
    ).toBe(1);
  });

  it('does not request capture when atomic stock reservation fails', async () => {
    const order = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'stock-before-capture',
    });
    const paymentId = `pay_stock_race_${Date.now()}`;
    setMockGatewayPayment(paymentId, order.razorpayOrderId, order.amountPaise, 'authorized');
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { reservedStock: 5 },
    });
    const signature = signHmac(
      `${order.razorpayOrderId}|${paymentId}`,
      env.razorpayKeySecret,
    );

    const response = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: order.orderId,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      });
    expect(response.status).toBe(202);
    expect(response.body.paymentStatus).toBe('PENDING');
    expect(mockGatewayPayments.get(paymentId)?.captureCalls).toBe(0);
    expect(
      (await prisma.payment.findUniqueOrThrow({
        where: { razorpayOrderId: order.razorpayOrderId },
      })).status,
    ).toBe('AUTHORIZED');
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { reservedStock: 0 },
    });
  });

  it('releases a Razorpay reservation only after provider-confirmed capture failure', async () => {
    const order = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'release-after-definitive-failure',
    });
    const paymentId = `pay_definitive_failure_${Date.now()}`;
    setMockGatewayPayment(
      paymentId,
      order.razorpayOrderId,
      order.amountPaise,
      'authorized',
      'failed',
    );
    const response = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: order.orderId,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signHmac(
          `${order.razorpayOrderId}|${paymentId}`,
          env.razorpayKeySecret,
        ),
      });

    expect(response.status).toBe(402);
    expect(mockGatewayPayments.get(paymentId)?.captureCalls).toBe(1);
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { razorpayOrderId: order.razorpayOrderId },
    });
    expect(payment.status).toBe('FAILED');
    expect(payment.stockReleasedAt).not.toBeNull();
    expect(
      (await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } })).reservedStock,
    ).toBe(0);
  });

  it('recovers ambiguous capture network failures by fetching status without recapturing', async () => {
    const order = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'capture-network',
    });
    const paymentId = `pay_capture_network_${Date.now()}`;
    setMockGatewayPayment(
      paymentId,
      order.razorpayOrderId,
      order.amountPaise,
      'authorized',
      'captured',
    );
    const mock = mockGatewayPayments.get(paymentId)!;
    mock.captureFailures = 1;
    const signature = signHmac(
      `${order.razorpayOrderId}|${paymentId}`,
      env.razorpayKeySecret,
    );

    const pending = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: order.orderId,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      });
    expect(pending.status).toBe(202);
    expect(
      (await prisma.payment.findUniqueOrThrow({
        where: { razorpayOrderId: order.razorpayOrderId },
      })).status,
    ).toBe('CAPTURE_PENDING');

    const recovered = await request(app)
      .post('/api/checkout/razorpay/reconcile')
      .set('Authorization', `Bearer ${token1}`)
      .send({ orderId: order.orderId });
    expect(recovered.status).toBe(200);
    expect(recovered.body.paymentStatus).toBe('PAID');
    expect(mock.captureCalls).toBe(1);
    const savedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.orderId },
      include: { invoice: true },
    });
    expect(savedOrder.invoice).not.toBeNull();
    expect(
      await prisma.stockMovementHistory.count({
        where: { orderId: order.orderId, changeType: 'RESERVE' },
      }),
    ).toBe(1);
  });

  it('records a confirmed capture when finalization fails and reconciles it later', async () => {
    const order = await createRazorpayOrderForTest({
      token: token1,
      userId: user1Id,
      productId,
      variantId,
      addressId: addrChennaiId,
      key: 'finalize-recovery',
    });
    const paymentId = `pay_finalize_recovery_${Date.now()}`;
    setMockGatewayPayment(
      paymentId,
      order.razorpayOrderId,
      order.amountPaise,
      'authorized',
      'captured',
    );
    setRazorpayPaymentFinalizer(async () => {
      throw new Error('Simulated finalization failure after confirmed capture.');
    });
    const signature = signHmac(
      `${order.razorpayOrderId}|${paymentId}`,
      env.razorpayKeySecret,
    );

    const first = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId: order.orderId,
        razorpayOrderId: order.razorpayOrderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: signature,
      });
    expect(first.status).toBe(202);
    const paymentAfterFailure = await prisma.payment.findUniqueOrThrow({
      where: { razorpayOrderId: order.razorpayOrderId },
    });
    expect(paymentAfterFailure.status).toBe('CAPTURED');
    expect(paymentAfterFailure.stockReservedAt).not.toBeNull();
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.orderId } })).paymentStatus,
    ).toBe('PENDING');

    const adminRecoveryPending = await request(app)
      .post(`/api/admin/orders/${order.orderId}/payments/reconcile`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRecoveryPending.status).toBe(200);
    expect(adminRecoveryPending.body.outcome).toBe('CAPTURED');
    expect(adminRecoveryPending.body.message).toContain('finalization');

    setRazorpayPaymentFinalizer(undefined);
    const recovered = await request(app)
      .post('/api/checkout/razorpay/reconcile')
      .set('Authorization', `Bearer ${token1}`)
      .send({ orderId: order.orderId });
    expect(recovered.status).toBe(200);
    expect(recovered.body.paymentStatus).toBe('PAID');
    expect(mockGatewayPayments.get(paymentId)?.captureCalls).toBe(1);
    expect(
      await prisma.invoice.count({ where: { orderId: order.orderId } }),
    ).toBe(1);
    expect(
      await prisma.stockMovementHistory.count({
        where: { orderId: order.orderId, changeType: 'RESERVE' },
      }),
    ).toBe(1);
  });

  it('prevents overselling during concurrent purchases for remaining stock', async () => {
    await prisma.inventory.update({
      where: { id: inventoryId },
      data: { currentStock: 3, reservedStock: 0 },
    });

    // Both customers race to reserve two units; only one checkout can succeed.
    await prisma.cartItem.deleteMany({ where: { cart: { userId: { in: [user1Id, user2Id] } } } });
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
        .send({ addressId: addrChennaiId, idempotencyKey: `conc-1-${Date.now()}`, codAdvanceAcknowledged: true }),
      request(app)
        .post('/api/checkout/cod')
        .set('Authorization', `Bearer ${token2}`)
        .send({ addressId: addrUser2Id, idempotencyKey: `conc-2-${Date.now()}`, codAdvanceAcknowledged: true }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const invFinal = await prisma.inventory.findUniqueOrThrow({ where: { id: inventoryId } });
    expect(invFinal.reservedStock).toBe(2);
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
      expect(failedByCustomer.status).toBe(202);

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
      setMockGatewayPayment(
        'pay_live_late_failure',
        created.body.razorpayOrderId,
        204900,
        'failed',
      );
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
      expect(
        (await prisma.order.findUniqueOrThrow({ where: { id: created.body.orderId } })).paymentStatus,
      ).toBe('PENDING');

      const retryPayment = await prisma.payment.findUniqueOrThrow({
        where: { razorpayOrderId: retry.body.razorpayOrderId },
      });
      setMockGatewayPayment(
        'pay_live_verified',
        retry.body.razorpayOrderId,
        retry.body.amountPaise,
        'captured',
      );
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
      setMockGatewayPayment(
        'pay_live_webhook',
        webhookOrder.body.razorpayOrderId,
        webhookOrder.body.amountPaise,
        'captured',
      );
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
    const failedPaymentId = `pay_rzp_failed_${Date.now()}`;
    setMockGatewayPayment(failedPaymentId, rzpOrder2, 204900, 'failed');
    const failRes = await request(app)
      .post('/api/checkout/razorpay/failure')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        orderId,
        razorpayOrderId: rzpOrder2,
        razorpayPaymentId: failedPaymentId,
        outcome: 'FAILED',
        reason: 'Card authentication failed',
      });
    expect(failRes.status).toBe(402);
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
    setMockGatewayPayment(rzpPay4, rzpOrder4, 204900, 'captured');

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
    setMockGatewayPayment('pay_late_fail', rzpOrder1, 204900, 'failed');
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
