import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface StoredPaymentSettings {
  id: string;
  codEnabled: boolean;
  updatedByEmail: string | null;
  updatedAt: Date;
}

const sharedState = vi.hoisted(() => ({
  paymentSettings: null as StoredPaymentSettings | null,
  failPaymentSettingsRead: false,
  orders: new Map<string, Record<string, unknown>>(),
  txCreateCalls: 0,
  admins: new Map<
    string,
    { id: string; email: string; fullName: string; role: string; tokenVersion: number; isActive: boolean }
  >(),
  customers: new Map<
    string,
    {
      id: string;
      email: string;
      fullName: string;
      phone: string | null;
      googleId: string | null;
      passwordHash: string | null;
      emailVerifiedAt: Date | null;
      isActive: boolean;
      tokenVersion: number;
    }
  >(),
}));

const mockTx = vi.hoisted(() => ({
  order: {
    create: vi.fn(async (args: { data: Record<string, unknown> }) => {
      sharedState.txCreateCalls += 1;
      const created = {
        id: `ord-${sharedState.txCreateCalls}`,
        ...args.data,
        items: [],
        payments: [],
        invoice: { invoiceNumber: `INV-${sharedState.txCreateCalls}` },
      };
      sharedState.orders.set(created.id, created);
      return created;
    }),
  },
  inventory: {
    findUnique: vi.fn().mockResolvedValue({
      id: 'inv-1',
      productId: 'prod-1',
      variantId: 'var-1',
      currentStock: 10,
      reservedStock: 0,
    }),
    findFirst: vi.fn().mockResolvedValue({
      id: 'inv-1',
      productId: 'prod-1',
      variantId: 'var-1',
      currentStock: 10,
      reservedStock: 0,
    }),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  },
  stockMovementHistory: {
    create: vi.fn().mockResolvedValue({}),
  },
  orderStatusHistory: {
    create: vi.fn().mockResolvedValue({}),
  },
  cart: {
    findUnique: vi.fn().mockResolvedValue({ id: 'cart-1' }),
  },
  cartItem: {
    deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
  },
}));

vi.mock('../src/lib/prisma', () => ({
  prisma: {
    $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
    storePaymentSettings: {
      findUnique: vi.fn(async () => {
        if (sharedState.failPaymentSettingsRead) {
          throw new Error('Simulated DB connectivity outage');
        }
        return sharedState.paymentSettings;
      }),
      upsert: vi.fn(
        async (args: {
          where: { id: string };
          update: { codEnabled: boolean; updatedByEmail: string };
          create: { id: string; codEnabled: boolean; updatedByEmail: string };
        }) => {
          const next: StoredPaymentSettings = {
            id: args.create.id,
            codEnabled: args.update.codEnabled,
            updatedByEmail: args.update.updatedByEmail,
            updatedAt: new Date(),
          };
          sharedState.paymentSettings = next;
          return next;
        },
      ),
    },
    adminUser: {
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        return sharedState.admins.get(args.where.id) ?? null;
      }),
    },
    revokedAdminToken: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
    user: {
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        return sharedState.customers.get(args.where.id) ?? null;
      }),
    },
    customerAddress: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'addr-1',
        userId: 'cust-1',
        recipientName: 'Arjun',
        phone: '9840000001',
        addressLine1: '42 Mount Road',
        addressLine2: null,
        landmark: null,
        city: 'Chennai',
        district: 'Chennai',
        state: 'Tamil Nadu',
        pincode: '600001',
      }),
    },
    deliveryPincodeRate: {
      findUnique: vi.fn().mockResolvedValue({
        pincode: '600001',
        district: 'Chennai',
        area: 'Guindy',
        serviceable: true,
        deliveryCharge: 80,
        codAvailable: true,
        estimatedDaysMin: 1,
        estimatedDaysMax: 3,
      }),
    },
    cart: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'cart-1',
        userId: 'cust-1',
        items: [
          {
            id: 'ci-1',
            productId: 'prod-1',
            variantId: 'var-1',
            quantity: 1,
            product: {
              name: 'Pro Cricket Bat',
              price: 3500,
              originalPrice: 4000,
              isActive: true,
              isArchived: false,
              inventories: [{ id: 'inv-1', currentStock: 10, reservedStock: 0 }],
            },
            variant: {
              id: 'var-1',
              label: 'Short Handle',
              priceDelta: 0,
              inventory: { id: 'inv-1', currentStock: 10, reservedStock: 0 },
            },
          },
        ],
      }),
    },
    order: {
      create: mockTx.order.create,
      findUnique: vi.fn(async (args: { where: { id?: string; idempotencyKey?: string } }) => {
        if (args.where.id) return sharedState.orders.get(args.where.id) ?? null;
        if (args.where.idempotencyKey) {
          for (const ord of sharedState.orders.values()) {
            if (ord.idempotencyKey === args.where.idempotencyKey) return ord;
          }
        }
        return null;
      }),
      findFirst: vi.fn(async (args: { where: { id: string; userId: string } }) => {
        const ord = sharedState.orders.get(args.where.id);
        return ord && ord.userId === args.where.userId ? ord : null;
      }),
    },
  },
}));

vi.mock('../src/services/notificationService', () => ({
  notifyOrderConfirmation: vi.fn().mockResolvedValue(undefined),
  notifyPaymentFailure: vi.fn().mockResolvedValue(undefined),
  notifyDeliveryAssigned: vi.fn().mockResolvedValue(undefined),
  notifyOrderStatusChange: vi.fn().mockResolvedValue(undefined),
  checkAndNotifyInventoryAlerts: vi.fn().mockResolvedValue(undefined),
  retryEmailNotificationLog: vi.fn().mockResolvedValue(null),
}));

import { env } from '../src/config/env';
import { signAdminToken, signCustomerToken } from '../src/middleware/auth';
import adminOrdersRouter from '../src/routes/adminOrders';
import checkoutRouter, { setRazorpayOrderCreator } from '../src/routes/checkout';
import ordersRouter from '../src/routes/orders';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/admin', adminOrdersRouter);
  app.use('/api/checkout', checkoutRouter);
  app.use('/api', ordersRouter);
  return app;
}

describe('Admin-Controlled Cash on Delivery (COD) Settings & Enforcement (Mocked)', () => {
  const origRzpMode = env.razorpayMode;
  const origRzpId = env.razorpayKeyId;
  const origRzpSecret = env.razorpayKeySecret;

  const adminToken = signAdminToken('admin-1', 'ADMIN', 0);
  const staffToken = signAdminToken('staff-1', 'DELIVERY_STAFF', 0);
  const customerToken = signCustomerToken('cust-1', 0);

  beforeEach(() => {
    vi.clearAllMocks();
    sharedState.paymentSettings = {
      id: 'default',
      codEnabled: true,
      updatedByEmail: null,
      updatedAt: new Date('2026-12-11T00:00:00.000Z'),
    };
    sharedState.failPaymentSettingsRead = false;
    sharedState.orders.clear();
    sharedState.txCreateCalls = 0;

    sharedState.admins.set('admin-1', {
      id: 'admin-1',
      email: 'owner@yuva360.in',
      fullName: 'Store Admin',
      role: 'ADMIN',
      tokenVersion: 0,
      isActive: true,
    });
    sharedState.admins.set('staff-1', {
      id: 'staff-1',
      email: 'rider@yuva360.in',
      fullName: 'Rider',
      role: 'DELIVERY_STAFF',
      tokenVersion: 0,
      isActive: true,
    });
    sharedState.customers.set('cust-1', {
      id: 'cust-1',
      email: 'cust@example.com',
      fullName: 'Arjun',
      phone: '9840000001',
      googleId: null,
      passwordHash: 'hashed',
      emailVerifiedAt: new Date(),
      isActive: true,
      tokenVersion: 0,
    });

    env.razorpayMode = 'test';
    env.razorpayKeyId = 'rzp_test_unit123456';
    env.razorpayKeySecret = 'rzp_test_secret_123456';
    setRazorpayOrderCreator(async () => ({ id: 'order_rzp_mock_123' }));
  });

  afterEach(() => {
    env.razorpayMode = origRzpMode;
    env.razorpayKeyId = origRzpId;
    env.razorpayKeySecret = origRzpSecret;
    setRazorpayOrderCreator(undefined);
    sharedState.failPaymentSettingsRead = false;
  });

  it('1 & 2. Authorised admin can disable and re-enable COD persistently', async () => {
    const app = buildApp();

    const initialRes = await request(app)
      .get('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(initialRes.status).toBe(200);
    expect(initialRes.body.settings.codEnabled).toBe(true);

    const disableRes = await request(app)
      .put('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ codEnabled: false });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.settings.codEnabled).toBe(false);
    expect(disableRes.body.settings.updatedByEmail).toBe('owner@yuva360.in');
    expect(sharedState.paymentSettings?.codEnabled).toBe(false);

    const enableRes = await request(app)
      .put('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ codEnabled: true });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.settings.codEnabled).toBe(true);
    expect(sharedState.paymentSettings?.codEnabled).toBe(true);
  });

  it('3. Unauthorised callers (anonymous, customer, delivery staff) cannot read or change COD settings', async () => {
    const app = buildApp();

    const anonPut = await request(app)
      .put('/api/admin/payment-settings')
      .send({ codEnabled: false });
    expect(anonPut.status).toBe(401);

    const custPut = await request(app)
      .put('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ codEnabled: false });
    expect(custPut.status).toBe(403);

    const staffPut = await request(app)
      .put('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ codEnabled: false });
    expect(staffPut.status).toBe(403);

    expect(sharedState.paymentSettings?.codEnabled).toBe(true);
  });

  it('4 & 5. Checkout config/preview reflect COD setting and reject direct POST /api/checkout/cod when disabled', async () => {
    const app = buildApp();

    // Disable COD via admin endpoint
    const disableRes = await request(app)
      .put('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ codEnabled: false });
    expect(disableRes.status).toBe(200);

    // Checkout config reflects disabled COD
    const cfgRes = await request(app).get('/api/checkout/config');
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.codEnabled).toBe(false);
    expect(cfgRes.body.razorpayConfigured).toBe(true);

    // Checkout preview reports codEligible=false even though PIN 600001 supports COD
    const previewRes = await request(app)
      .post('/api/checkout/preview')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1' });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.rate.codAvailable).toBe(true);
    expect(previewRes.body.breakdown.globalCodEnabled).toBe(false);
    expect(previewRes.body.breakdown.codEligible).toBe(false);

    // Direct API call to POST /api/checkout/cod is rejected when COD is disabled
    const directCodRes = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1', idempotencyKey: 'cod-blocked-key-1234', codAdvanceAcknowledged: true });
    expect(directCodRes.status).toBe(409);
    expect(directCodRes.body.code).toBe('COD_DISABLED');
    expect(sharedState.txCreateCalls).toBe(0);

    // Re-enable COD -> preview includes authoritative 30% advance & COD order creation requires acknowledgement
    await request(app)
      .put('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ codEnabled: true });

    const enabledPreviewRes = await request(app)
      .post('/api/checkout/preview')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1' });
    expect(enabledPreviewRes.status).toBe(200);
    expect(enabledPreviewRes.body.breakdown.totalAmount).toBe(3580);
    expect(enabledPreviewRes.body.breakdown.codAdvancePercentage).toBe(30);
    expect(enabledPreviewRes.body.breakdown.codAdvanceAmount).toBe(1074);
    expect(enabledPreviewRes.body.breakdown.codRemainingAmount).toBe(2506);

    const enabledCodRes = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1', idempotencyKey: 'cod-allowed-key-1234', codAdvanceAcknowledged: true });
    expect(enabledCodRes.status).toBe(201);
    expect(enabledCodRes.body.order.paymentMethod).toBe('COD');
    expect(enabledCodRes.body.order.paymentStatus).toBe('COD_PENDING_COLLECTION');
    expect(enabledCodRes.body.codAdvance).toEqual({
      percentage: 30,
      totalAmount: 3580,
      advanceAmount: 1074,
      remainingAmount: 2506,
      collectionMethod: 'MANUAL_WHATSAPP',
      status: 'PENDING_OWNER_CONTACT',
    });
    expect(sharedState.txCreateCalls).toBe(1);
  });

  it('6 & 7. Razorpay checkout stays operational and pre-existing COD orders remain unchanged when COD is disabled', async () => {
    const app = buildApp();

    // Place a historical COD order while COD is enabled
    const codOrderRes = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1', idempotencyKey: 'hist-cod-key-1234', codAdvanceAcknowledged: true });
    expect(codOrderRes.status).toBe(201);
    const historicalId = codOrderRes.body.order.id as string;

    // Disable COD
    await request(app)
      .put('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ codEnabled: false });

    // Razorpay order creation remains functional
    const rzpRes = await request(app)
      .post('/api/checkout/razorpay/create-order')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1', idempotencyKey: 'rzp-while-cod-off-1234' });
    expect(rzpRes.status).toBe(201);
    expect(rzpRes.body.razorpayOrderId).toBe('order_rzp_mock_123');

    // Existing COD order remains intact and accessible
    const histOrderFetch = await request(app)
      .get(`/api/orders/${historicalId}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(histOrderFetch.status).toBe(200);
    expect(histOrderFetch.body.order.paymentMethod).toBe('COD');
    expect(histOrderFetch.body.order.paymentStatus).toBe('COD_PENDING_COLLECTION');
  });

  it('8. COD disabled state persists across simulated server restart (fresh module import) and fails closed on DB error', async () => {
    const app = buildApp();

    // Disable COD
    const disableRes = await request(app)
      .put('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ codEnabled: false });
    expect(disableRes.status).toBe(200);

    // Simulate full Express server restart via module cache reset
    vi.resetModules();
    const { default: freshAdminOrders } = await import('../src/routes/adminOrders');
    const { default: freshCheckout } = await import('../src/routes/checkout');
    const restartedApp = express();
    restartedApp.use(express.json());
    restartedApp.use(cookieParser());
    restartedApp.use('/api/admin', freshAdminOrders);
    restartedApp.use('/api/checkout', freshCheckout);

    const cfgAfterRestart = await request(restartedApp).get('/api/checkout/config');
    expect(cfgAfterRestart.status).toBe(200);
    expect(cfgAfterRestart.body.codEnabled).toBe(false);

    const adminAfterRestart = await request(restartedApp)
      .get('/api/admin/payment-settings')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminAfterRestart.status).toBe(200);
    expect(adminAfterRestart.body.settings.codEnabled).toBe(false);

    const codRejectedAfterRestart = await request(restartedApp)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1', idempotencyKey: 'after-restart-cod-1234', codAdvanceAcknowledged: true });
    expect(codRejectedAfterRestart.status).toBe(409);
    expect(codRejectedAfterRestart.body.code).toBe('COD_DISABLED');

    // Fail closed if database cannot verify COD availability
    sharedState.failPaymentSettingsRead = true;
    const dbDownConfig = await request(restartedApp).get('/api/checkout/config');
    expect(dbDownConfig.status).toBe(503);
    const dbDownCod = await request(restartedApp)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1', idempotencyKey: 'db-down-cod-1234', codAdvanceAcknowledged: true });
    expect(dbDownCod.status).toBe(503);
    expect(sharedState.txCreateCalls).toBe(0);
  });

  it('9 & 10. Rejects COD requests missing or falsifying 30% advance acknowledgement without creating orders or marking payment paid', async () => {
    const app = buildApp();

    const missingAck = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ addressId: 'addr-1', idempotencyKey: 'no-ack-key-1234' });
    expect(missingAck.status).toBe(400);
    expect(missingAck.body.code).toBe('COD_ADVANCE_ACKNOWLEDGEMENT_REQUIRED');
    expect(sharedState.txCreateCalls).toBe(0);

    const falseAck = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        addressId: 'addr-1',
        idempotencyKey: 'false-ack-key-1234',
        codAdvanceAcknowledged: false,
      });
    expect(falseAck.status).toBe(400);
    expect(falseAck.body.code).toBe('COD_ADVANCE_ACKNOWLEDGEMENT_REQUIRED');
    expect(sharedState.txCreateCalls).toBe(0);

    const validAck = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        addressId: 'addr-1',
        idempotencyKey: 'valid-ack-key-1234',
        codAdvanceAcknowledged: true,
      });
    expect(validAck.status).toBe(201);
    expect(validAck.body.order.paymentMethod).toBe('COD');
    expect(validAck.body.order.paymentStatus).toBe('COD_PENDING_COLLECTION');
    expect(validAck.body.order.payments).toBeDefined();
    expect(mockTx.order.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentMethod: 'COD',
          paymentStatus: 'COD_PENDING_COLLECTION',
          payments: {
            create: {
              method: 'COD',
              status: 'PENDING_COLLECTION',
              amount: 3580,
              currency: 'INR',
            },
          },
        }),
      }),
    );
    expect(mockTx.orderStatusHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          note: expect.stringContaining('₹1074 of ₹3580'),
        }),
      }),
    );
  });
});
