import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockTx } = vi.hoisted(() => ({
  mockTx: {
    cart: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    cartItem: {
      findMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

vi.mock('../src/lib/prisma', () => ({
  prisma: {
    $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    adminUser: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    revokedAdminToken: {
      findFirst: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
    product: {
      findFirst: vi.fn(),
    },
    productVariant: {
      findFirst: vi.fn(),
    },
    inventory: {
      findFirst: vi.fn(),
    },
    cart: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    cartItem: {
      findFirst: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
    customerAddress: {
      findFirst: vi.fn(),
    },
    deliveryPincodeRate: {
      findUnique: vi.fn(),
    },
    storePaymentSettings: {
      findUnique: vi.fn(),
    },
    emailNotificationLog: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    whatsappNotificationLog: {
      count: vi.fn().mockResolvedValue(0),
    },
  },
}));

import { prisma } from '../src/lib/prisma';
import { env } from '../src/config/env';
import {
  signAdminToken,
  signCustomerToken,
} from '../src/middleware/auth';
import authRouter from '../src/routes/auth';
import adminAuthRouter from '../src/routes/adminAuth';
import adminOrdersRouter from '../src/routes/adminOrders';
import cartRouter, {
  MAX_CART_ITEM_QUANTITY,
  normalizeMergeCartItems,
  normalizeVariantId,
  resolveTargetMergedQuantity,
} from '../src/routes/cart';
import { createGoogleEmailLinkToken } from '../src/services/googleAuthService';
import {
  buildRedactedEmailPayloadSnapshot,
  dispatchEmailNotification,
  retryEmailNotificationLog,
} from '../src/services/notificationService';
import {
  resetResendRuntimeState,
  setResendSendImplementation,
} from '../src/services/resendService';
import { buildCheckoutQuote, CheckoutError } from '../src/services/checkoutService';

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/auth', authRouter);
app.use('/api/admin/auth', adminAuthRouter);
app.use('/api/admin', adminOrdersRouter);
app.use('/api/cart', cartRouter);

describe('Authentication, Email Privacy & Cart Security Fixes (Mocked)', () => {
  const origIsProd = env.isProd;
  const origNodeEnv = process.env.NODE_ENV;
  const origResendKey = env.resendApiKey;
  const origResendFrom = env.resendFromEmail;

  beforeEach(() => {
    vi.clearAllMocks();
    resetResendRuntimeState();
    vi.mocked(prisma.revokedAdminToken.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.revokedAdminToken.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.storePaymentSettings.findUnique).mockResolvedValue({
      id: 'default',
      codEnabled: true,
      updatedByEmail: null,
      updatedAt: new Date(),
    } as never);
    process.env.NODE_ENV = 'test';
    env.isProd = false;
    env.resendApiKey = '';
    env.resendFromEmail = 'orders@yuva360.in';
  });

  afterEach(() => {
    resetResendRuntimeState();
    process.env.NODE_ENV = origNodeEnv;
    env.isProd = origIsProd;
    env.resendApiKey = origResendKey;
    env.resendFromEmail = origResendFrom;
  });

  describe('DEF-008 & Google Account Linking Security', () => {
    it('rejects deactivated user BEFORE updating googleId on /google/link-verify-email', async () => {
      const token = createGoogleEmailLinkToken({
        userId: 'user-deactivated',
        googleSub: 'google-sub-123',
        email: 'inactive@example.com',
      });

      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'user-deactivated',
        email: 'inactive@example.com',
        googleId: null,
        emailVerifiedAt: null,
        isActive: false,
      } as never);

      const res = await request(app)
        .post('/api/auth/google/link-verify-email')
        .send({ token });

      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/deactivated/i);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('rejects email mismatch between token and current user record without updating DB', async () => {
      const token = createGoogleEmailLinkToken({
        userId: 'user-1',
        googleSub: 'google-sub-123',
        email: 'old@example.com',
      });

      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'user-1',
        email: 'new@example.com',
        googleId: null,
        emailVerifiedAt: null,
        isActive: true,
      } as never);

      const res = await request(app)
        .post('/api/auth/google/link-verify-email')
        .send({ token });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/does not match/i);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('rejects linking when user profile already has a different Google account linked', async () => {
      const token = createGoogleEmailLinkToken({
        userId: 'user-1',
        googleSub: 'google-sub-new',
        email: 'player@example.com',
      });

      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'user-1',
        email: 'player@example.com',
        googleId: 'google-sub-existing',
        emailVerifiedAt: new Date(),
        isActive: true,
      } as never);

      const res = await request(app)
        .post('/api/auth/google/link-verify-email')
        .send({ token });

      expect(res.status).toBe(409);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('links Google account cleanly when active owner email matches', async () => {
      const token = createGoogleEmailLinkToken({
        userId: 'user-1',
        googleSub: 'google-sub-ok',
        email: 'Player@Example.com',
      });

      vi.mocked(prisma.user.findUnique)
        .mockResolvedValueOnce({
          id: 'user-1',
          email: 'player@example.com',
          googleId: null,
          emailVerifiedAt: null,
          isActive: true,
        } as never)
        .mockResolvedValueOnce(null as never);

      vi.mocked(prisma.user.update).mockResolvedValueOnce({
        id: 'user-1',
        fullName: 'Test Player',
        email: 'player@example.com',
        phone: null,
        googleId: 'google-sub-ok',
        passwordHash: 'hashed',
        emailVerifiedAt: new Date('2026-12-11T00:00:00.000Z'),
        tokenVersion: 1,
      } as never);

      const res = await request(app)
        .post('/api/auth/google/link-verify-email')
        .send({ token });

      expect(res.status).toBe(200);
      expect(res.body.user.googleLinked).toBe(true);
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('Login Enumeration & Admin Session Revocation', () => {
    it('returns identical uniform 401 message for missing user, Google-only user, and passwordless user', async () => {
      vi.mocked(prisma.user.findUnique)
        .mockResolvedValueOnce(null as never)
        .mockResolvedValueOnce({
          id: 'g1',
          fullName: 'Google User',
          email: 'google@example.com',
          phone: null,
          googleId: 'sub-1',
          emailVerifiedAt: new Date(),
          passwordHash: null,
          tokenVersion: 1,
          isActive: true,
        } as never)
        .mockResolvedValueOnce({
          id: 'p0',
          fullName: 'No Pass User',
          email: 'nopass@example.com',
          phone: null,
          googleId: null,
          emailVerifiedAt: null,
          passwordHash: null,
          tokenVersion: 1,
          isActive: true,
        } as never);

      const rMissing = await request(app)
        .post('/api/auth/login')
        .send({ email: 'missing@example.com', password: 'Password123!' });
      const rGoogle = await request(app)
        .post('/api/auth/login')
        .send({ email: 'google@example.com', password: 'Password123!' });
      const rNoPass = await request(app)
        .post('/api/auth/login')
        .send({ email: 'nopass@example.com', password: 'Password123!' });

      expect(rMissing.status).toBe(401);
      expect(rGoogle.status).toBe(401);
      expect(rNoPass.status).toBe(401);
      expect(rMissing.body.error).toBe('Invalid email or password.');
      expect(rGoogle.body.error).toBe('Invalid email or password.');
      expect(rNoPass.body.error).toBe('Invalid email or password.');
    });

    it('revokes admin Bearer JWT and cookie token on /api/admin/auth/logout', async () => {
      const adminToken = signAdminToken('admin-1', 'ADMIN', 0);
      vi.mocked(prisma.adminUser.findUnique).mockResolvedValue({
        id: 'admin-1',
        email: 'admin@yuva360.in',
        fullName: 'Store Admin',
        role: 'ADMIN',
        tokenVersion: 0,
        isActive: true,
      } as never);
      vi.mocked(prisma.revokedAdminToken.upsert).mockResolvedValue({
        tokenKey: 'jti:hashed',
      } as never);

      const beforeLogout = await request(app)
        .get('/api/admin/auth/me')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(beforeLogout.status).toBe(200);

      const logoutRes = await request(app)
        .post('/api/admin/auth/logout')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(logoutRes.status).toBe(200);

      const upsertArg = vi.mocked(prisma.revokedAdminToken.upsert).mock.calls[0]?.[0];
      expect(upsertArg?.create?.tokenKey).toMatch(/^jti:[a-f0-9]{64}$/);
      expect(upsertArg?.create?.tokenKey).not.toContain(adminToken);

      vi.mocked(prisma.revokedAdminToken.findFirst).mockResolvedValue({
        tokenKey: upsertArg!.create.tokenKey,
      } as never);

      const afterLogoutBearer = await request(app)
        .get('/api/admin/auth/me')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(afterLogoutBearer.status).toBe(401);
      expect(afterLogoutBearer.body.error).toMatch(/logged out/i);

      const afterLogoutCookie = await request(app)
        .get('/api/admin/auth/me')
        .set('Cookie', [`apex_admin_token=${adminToken}`]);
      expect(afterLogoutCookie.status).toBe(401);
    });

    it('rejects admin token if admin role changed in database', async () => {
      const staleRoleToken = signAdminToken('admin-2', 'SUPER_ADMIN', 0);
      vi.mocked(prisma.adminUser.findUnique).mockResolvedValueOnce({
        id: 'admin-2',
        email: 'staff@yuva360.in',
        fullName: 'Delivery Staff',
        role: 'DELIVERY_STAFF',
        tokenVersion: 0,
        isActive: true,
      } as never);

      const res = await request(app)
        .get('/api/admin/auth/me')
        .set('Authorization', `Bearer ${staleRoleToken}`);
      expect(res.status).toBe(403);
    });
  });

  describe('Email Privacy & Password-Reset Token Protection', () => {
    it('never returns devResetToken when NODE_ENV is development, production, or Resend is configured', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue({
        id: 'u-reset',
        email: 'reset@example.com',
        fullName: 'Reset User',
        isActive: true,
      } as never);
      vi.mocked(prisma.user.update).mockResolvedValue({} as never);
      vi.mocked(prisma.emailNotificationLog.create).mockResolvedValue({
        id: 'log-1',
        recipientEmail: 'reset@example.com',
        recipientRole: 'CUSTOMER',
        notificationType: 'PASSWORD_RESET',
        subject: 'Reset your password',
        deliveryStatus: 'PENDING',
        attemptCount: 1,
      } as never);
      vi.mocked(prisma.emailNotificationLog.update).mockResolvedValue({
        id: 'log-1',
        deliveryStatus: 'PENDING',
      } as never);

      process.env.NODE_ENV = 'development';
      env.isProd = false;
      env.resendApiKey = '';
      const devRes = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'reset@example.com' });
      expect(devRes.status).toBe(200);
      expect(devRes.body.devResetToken).toBeUndefined();

      process.env.NODE_ENV = 'production';
      env.isProd = true;
      const prodRes = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'reset@example.com' });
      expect(prodRes.status).toBe(200);
      expect(prodRes.body.devResetToken).toBeUndefined();

      process.env.NODE_ENV = 'test';
      env.isProd = false;
      env.resendApiKey = 're_test_123456';
      setResendSendImplementation(async () => ({
        data: { id: 're_ok' },
        error: null,
        headers: null,
      }));
      const resendRes = await request(app)
        .post('/api/auth/forgot-password')
        .send({ email: 'reset@example.com' });
      expect(resendRes.status).toBe(200);
      expect(resendRes.body.devResetToken).toBeUndefined();
    });

    it('redacts password-reset and verification token URLs in EmailNotificationLog payloadJson and omits payloadJson from admin logs API', async () => {
      const secretResetUrl = 'https://yuva360.in/reset-password?token=super_secret_reset_token_999';
      const snapshotStr = buildRedactedEmailPayloadSnapshot('PASSWORD_RESET', {
        title: 'Reset Your Password',
        statusBadge: 'PASSWORD RESET',
        recipientName: 'Customer',
        intro: 'Reset password instructions',
        ctaLabel: 'Reset Password',
        ctaUrl: secretResetUrl,
      });

      expect(snapshotStr).not.toContain('super_secret_reset_token_999');
      expect(snapshotStr).toContain('"ctaUrlRedacted":true');

      vi.mocked(prisma.emailNotificationLog.create).mockResolvedValueOnce({
        id: 'log-secret',
        recipientEmail: 'cust@example.com',
        recipientRole: 'CUSTOMER',
        notificationType: 'PASSWORD_RESET',
        subject: 'Reset Password',
        deliveryStatus: 'PROCESSING',
        attemptCount: 1,
        payloadJson: snapshotStr,
      } as never);
      vi.mocked(prisma.emailNotificationLog.update).mockResolvedValueOnce({
        id: 'log-secret',
        deliveryStatus: 'PENDING',
      } as never);

      await dispatchEmailNotification({
        recipientEmail: 'cust@example.com',
        recipientRole: 'CUSTOMER',
        notificationType: 'PASSWORD_RESET',
        subject: 'Reset Password',
        layout: {
          title: 'Reset Password',
          statusBadge: 'PASSWORD RESET',
          recipientName: 'Customer',
          intro: 'Click to reset',
          ctaLabel: 'Reset',
          ctaUrl: secretResetUrl,
        },
      });

      const createdCall = vi.mocked(prisma.emailNotificationLog.create).mock.calls[0]?.[0];
      expect(createdCall?.data?.payloadJson).not.toContain('super_secret_reset_token_999');

      // Refuses replaying redacted security links on retry
      vi.mocked(prisma.emailNotificationLog.findUnique).mockResolvedValueOnce({
        id: 'log-secret',
        recipientEmail: 'cust@example.com',
        recipientRole: 'CUSTOMER',
        notificationType: 'PASSWORD_RESET',
        subject: 'Reset Password',
        deliveryStatus: 'FAILED',
        payloadJson: snapshotStr,
      } as never);
      vi.mocked(prisma.emailNotificationLog.update).mockResolvedValueOnce({
        id: 'log-secret',
        deliveryStatus: 'FAILED',
        payloadJson: snapshotStr,
        errorDetails:
          'Security verification/reset tokens are never stored in logs; ask the customer to request a new link.',
      } as never);

      const retried = await retryEmailNotificationLog('log-secret');
      expect(retried?.deliveryStatus).toBe('FAILED');
      expect(retried?.errorDetails).toMatch(/never stored in logs/i);

      // Admin API omits payloadJson from both GET /email-logs and POST /email-logs/:id/retry
      const adminToken = signAdminToken('admin-1', 'ADMIN', 0);
      vi.mocked(prisma.adminUser.findUnique).mockResolvedValue({
        id: 'admin-1',
        email: 'admin@yuva360.in',
        fullName: 'Store Admin',
        role: 'ADMIN',
        tokenVersion: 0,
        isActive: true,
      } as never);
      vi.mocked(prisma.emailNotificationLog.findMany).mockResolvedValueOnce([
        {
          id: 'log-secret',
          customerId: 'u-1',
          orderId: null,
          recipientEmail: 'cust@example.com',
          recipientRole: 'CUSTOMER',
          notificationType: 'PASSWORD_RESET',
          idempotencyKey: null,
          subject: 'Reset Password',
          deliveryStatus: 'SENT',
          gmailMessageId: 're_123',
          attemptCount: 1,
          lastAttemptAt: new Date(),
          errorDetails: null,
          hasAttachment: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ] as never);

      const listRes = await request(app)
        .get('/api/admin/email-logs')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(listRes.status).toBe(200);
      expect(prisma.emailNotificationLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ id: true, subject: true }),
        }),
      );
      const selectArg = vi.mocked(prisma.emailNotificationLog.findMany).mock.calls[0]?.[0]
        ?.select as Record<string, boolean>;
      expect(selectArg.payloadJson).toBeUndefined();
    });
  });

  describe('Cart Quantity Limit (Max 20), Empty Variant Normalization & Checkout Validation', () => {
    it('normalizes variantId, deduplicates merge lines, and enforces max 20 quantity cap', () => {
      expect(normalizeVariantId('')).toBeNull();
      expect(normalizeVariantId('   ')).toBeNull();
      expect(normalizeVariantId(' var-1 ')).toBe('var-1');

      const merged = normalizeMergeCartItems([
        { productId: 'prod-1', variantId: '', quantity: 14 },
        { productId: 'prod-1', variantId: null, quantity: 12 },
        { productId: 'prod-2', variantId: 'var-a', quantity: 55 },
      ]);

      expect(merged).toEqual([
        { productId: 'prod-1', variantId: null, quantity: MAX_CART_ITEM_QUANTITY },
        { productId: 'prod-2', variantId: 'var-a', quantity: MAX_CART_ITEM_QUANTITY },
      ]);

      expect(resolveTargetMergedQuantity(15, 10, 50)).toBe(20);
      expect(resolveTargetMergedQuantity(5, 10, 8)).toBe(8);
      expect(resolveTargetMergedQuantity(5, 3, 25)).toBe(8);
    });

    it('rejects cumulative POST /api/cart/items additions that exceed 20 units', async () => {
      const custToken = signCustomerToken('cust-1', 1);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'cust-1',
        email: 'c@example.com',
        fullName: 'Customer',
        phone: null,
        googleId: null,
        passwordHash: 'hash',
        emailVerifiedAt: new Date(),
        isActive: true,
        tokenVersion: 1,
      } as never);
      vi.mocked(prisma.product.findFirst)
        .mockResolvedValueOnce({ id: 'prod-1', isActive: true, isArchived: false } as never)
        .mockResolvedValueOnce({ id: 'prod-1', isActive: true, isArchived: false } as never);
      vi.mocked(prisma.inventory.findFirst).mockResolvedValueOnce({
        currentStock: 100,
        reservedStock: 0,
      } as never);

      mockTx.cart.findUnique.mockResolvedValueOnce({ id: 'cart-1', userId: 'cust-1' });
      mockTx.cartItem.findMany.mockResolvedValueOnce([
        { id: 'ci-1', cartId: 'cart-1', productId: 'prod-1', variantId: null, quantity: 15 },
      ]);

      const res = await request(app)
        .post('/api/cart/items')
        .set('Authorization', `Bearer ${custToken}`)
        .send({ productId: 'prod-1', variantId: '', quantity: 10 });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe('MAX_CART_QUANTITY_EXCEEDED');
      expect(mockTx.cartItem.update).not.toHaveBeenCalled();
    });

    it('merges guest cart items with empty-string variantId and clamps merged quantity to 20', async () => {
      const custToken = signCustomerToken('cust-1', 1);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
        id: 'cust-1',
        email: 'c@example.com',
        fullName: 'Customer',
        phone: null,
        googleId: null,
        passwordHash: 'hash',
        emailVerifiedAt: new Date(),
        isActive: true,
        tokenVersion: 1,
      } as never);
      vi.mocked(prisma.product.findFirst).mockResolvedValueOnce({
        id: 'prod-1',
        isActive: true,
        isArchived: false,
      } as never);
      vi.mocked(prisma.inventory.findFirst).mockResolvedValueOnce({
        currentStock: 50,
        reservedStock: 0,
      } as never);

      mockTx.cart.findUnique.mockResolvedValueOnce({ id: 'cart-1', userId: 'cust-1' });
      mockTx.cartItem.findMany.mockResolvedValueOnce([
        { id: 'ci-1', cartId: 'cart-1', productId: 'prod-1', variantId: null, quantity: 12 },
      ]);
      mockTx.cartItem.update.mockResolvedValueOnce({ id: 'ci-1', quantity: 20 });

      vi.mocked(prisma.cart.findUnique).mockResolvedValueOnce({
        id: 'cart-1',
        userId: 'cust-1',
        items: [
          {
            id: 'ci-1',
            productId: 'prod-1',
            variantId: null,
            quantity: 20,
            product: {
              slug: 'pro-bat',
              name: 'Pro Bat',
              brand: 'Yuva360',
              price: 1500,
              isActive: true,
              isArchived: false,
              images: [{ url: 'https://res.cloudinary.com/demo/image/upload/bat.jpg' }],
              category: { name: 'Cricket' },
              inventories: [{ currentStock: 50, reservedStock: 0 }],
            },
            variant: null,
          },
        ],
      } as never);

      const res = await request(app)
        .post('/api/cart/merge')
        .set('Authorization', `Bearer ${custToken}`)
        .send({
          items: [
            { productId: 'prod-1', variantId: '', quantity: 10 },
            { productId: 'prod-1', variantId: null, quantity: 5 },
          ],
        });

      expect(res.status).toBe(200);
      expect(mockTx.cartItem.update).toHaveBeenCalledWith({
        where: { id: 'ci-1' },
        data: { quantity: 20 },
      });
      expect(res.body.cart.totalCount).toBe(20);
    });

    it('prevents checkout quote if a cart item exceeds 20 units', async () => {
      vi.mocked(prisma.customerAddress.findFirst).mockResolvedValueOnce({
        id: 'addr-1',
        userId: 'cust-1',
        pincode: '600001',
      } as never);
      vi.mocked(prisma.deliveryPincodeRate.findUnique).mockResolvedValueOnce({
        pincode: '600001',
        serviceable: true,
        deliveryCharge: 80,
        codAvailable: true,
        estimatedDaysMax: 3,
      } as never);
      vi.mocked(prisma.cart.findUnique).mockResolvedValueOnce({
        id: 'cart-1',
        userId: 'cust-1',
        items: [
          {
            id: 'ci-1',
            productId: 'prod-1',
            variantId: null,
            quantity: 25,
            product: {
              name: 'Pro Bat',
              price: 1000,
              originalPrice: 1200,
              isActive: true,
              isArchived: false,
              inventories: [{ id: 'inv-1', currentStock: 100, reservedStock: 0 }],
            },
            variant: null,
          },
        ],
      } as never);

      const err = await buildCheckoutQuote('cust-1', 'addr-1').catch((e) => e);
      expect(err).toBeInstanceOf(CheckoutError);
      expect((err as CheckoutError).code).toBe('MAX_QUANTITY_EXCEEDED');
    });
  });
});
