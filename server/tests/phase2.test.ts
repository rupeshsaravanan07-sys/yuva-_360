import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import {
  setGoogleCodeExchangeImplementation,
  setGoogleIdTokenVerifyImplementation,
} from '../src/services/googleAuthService';
import { resetResendRuntimeState } from '../src/services/resendService';
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

describe('Phase 2 — Database, Auth, Profile, Security & APIs', () => {
  const testEmail = `athlete.test.${Date.now()}@example.com`;
  const testPhone = '9840123456';
  let customerToken = '';
  let customerId = '';
  let address1Id = '';
  let address2Id = '';
  let tempProductId = '';
  let tempVariantId = '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await seedBaseData();
  });

  afterAll(async () => {
    if (tempProductId) {
      await prisma.product.delete({ where: { id: tempProductId } }).catch(() => {});
    }
    if (customerId) {
      await prisma.user.delete({ where: { id: customerId } }).catch(() => {});
    }
    await prisma.$disconnect();
  });

  it('serves health check and public categories + TN pincode validation without login', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    const cats = await request(app).get('/api/categories');
    expect(cats.status).toBe(200);
    expect(cats.body.categories.length).toBeGreaterThanOrEqual(8);

    const prods = await request(app).get('/api/products');
    expect(prods.status).toBe(200);
    expect(Array.isArray(prods.body.products)).toBe(true);

    const tnPin = await request(app).get('/api/pincodes/600001');
    expect(tnPin.status).toBe(200);
    expect(tnPin.body.status).toBe('serviceable');
    expect(tnPin.body.rate.district).toBe('Chennai');

    const outsideTn = await request(app).get('/api/pincodes/110001');
    expect(outsideTn.status).toBe(422);
    expect(outsideTn.body.status).toBe('outside-tn');

    const invalidPin = await request(app).get('/api/pincodes/abc');
    expect(invalidPin.status).toBe(400);
  });

  it('blocks unauthenticated requests on protected customer routes', async () => {
    const [me, prof, cart, orders] = await Promise.all([
      request(app).get('/api/auth/me'),
      request(app).get('/api/profile'),
      request(app).get('/api/cart'),
      request(app).get('/api/orders'),
    ]);
    expect(me.status).toBe(401);
    expect(prof.status).toBe(401);
    expect(cart.status).toBe(401);
    expect(orders.status).toBe(401);
  });

  it('registers customer with hashed password, rejects duplicate email, and logs in', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      fullName: 'Karthik Test',
      email: testEmail,
      phone: testPhone,
      password: 'Password123!',
    });

    expect(reg.status).toBe(201);
    expect(reg.body.user.email).toBe(testEmail);
    expect(reg.body.user.emailVerified).toBe(false);
    expect(reg.body.user.passwordHash).toBeUndefined();
    expect(typeof reg.body.token).toBe('string');
    expect(typeof reg.body.devVerifyToken).toBe('string');

    const verifyEmailRes = await request(app)
      .post('/api/auth/verify-email')
      .send({ token: reg.body.devVerifyToken });
    expect(verifyEmailRes.status).toBe(200);

    const meAfterVerify = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${reg.body.token}`);
    expect(meAfterVerify.status).toBe(200);
    expect(meAfterVerify.body.user.emailVerified).toBe(true);

    customerId = reg.body.user.id;
    customerToken = reg.body.token;

    const dbUser = await prisma.user.findUnique({ where: { id: customerId } });
    expect(dbUser?.passwordHash).not.toBe('Password123!');

    const dup = await request(app).post('/api/auth/register').send({
      fullName: 'Karthik Dup',
      email: testEmail,
      password: 'Password123!',
    });
    expect(dup.status).toBe(409);

    const badLogin = await request(app).post('/api/auth/login').send({
      email: testEmail,
      password: 'WrongPassword',
    });
    expect(badLogin.status).toBe(401);
  });

  it('manages customer profile and Tamil Nadu addresses with atomic default switching', async () => {
    const update = await request(app)
      .patch('/api/profile')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ fullName: 'Karthik Updated' });
    expect(update.status).toBe(200);
    expect(update.body.profile.fullName).toBe('Karthik Updated');

    // Reject non-Tamil Nadu PIN code
    const badAddr = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        label: 'Home',
        recipientName: 'Karthik',
        phone: '9840123456',
        addressLine1: '12 Connaught Place',
        city: 'Delhi',
        district: 'New Delhi',
        state: 'Tamil Nadu',
        pincode: '110001',
      });
    expect(badAddr.status).toBe(400);

    const a1 = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        label: 'Home',
        recipientName: 'Karthik',
        phone: '9840123456',
        addressLine1: '42 Anna Salai',
        city: 'Chennai',
        district: 'Chennai',
        state: 'Tamil Nadu',
        pincode: '600001',
      });
    expect(a1.status).toBe(201);
    expect(a1.body.address.isDefault).toBe(true);
    address1Id = a1.body.address.id;

    const a2 = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        label: 'Office',
        recipientName: 'Karthik',
        phone: '9840123456',
        addressLine1: '18 Race Course Rd',
        city: 'Coimbatore',
        district: 'Coimbatore',
        state: 'Tamil Nadu',
        pincode: '641001',
        isDefault: true,
      });
    expect(a2.status).toBe(201);
    expect(a2.body.address.isDefault).toBe(true);
    address2Id = a2.body.address.id;

    const list = await request(app)
      .get('/api/profile/addresses')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(list.status).toBe(200);
    expect(list.body.addresses.filter((x: { isDefault: boolean }) => x.isDefault)).toHaveLength(1);

    const switchDef = await request(app)
      .patch(`/api/profile/addresses/${address1Id}/default`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(switchDef.status).toBe(200);
    expect(switchDef.body.address.isDefault).toBe(true);

    const del = await request(app)
      .delete(`/api/profile/addresses/${address2Id}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(del.status).toBe(200);
  });

  it('prevents customer token from accessing admin inventory adjustment endpoint', async () => {
    const res = await request(app)
      .post('/api/inventory/adjust')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ inventoryId: 'fake', quantityDelta: 5 });
    expect(res.status).toBe(403);
  });

  it('validates cart operations against real database inventory', async () => {
    const cricket = await prisma.productCategory.findUniqueOrThrow({ where: { slug: 'cricket' } });
    const created = await prisma.product.create({
      data: {
        categoryId: cricket.id,
        slug: `test-bat-${Date.now()}`,
        name: 'Test Match Willow Bat',
        brand: 'TESTPRO',
        shortDescription: 'Integration test bat',
        description: 'Temporary record for Phase 2 backend inventory & cart verification',
        price: 5000,
        originalPrice: 6000,
      },
    });
    tempProductId = created.id;

    const variant = await prisma.productVariant.create({
      data: {
        productId: created.id,
        label: 'SH',
        sizeOrWeight: 'Short Handle',
        colorName: 'Natural',
      },
    });
    tempVariantId = variant.id;

    await prisma.inventory.create({
      data: {
        productId: created.id,
        variantId: variant.id,
        currentStock: 3,
        reservedStock: 1, // Available = 2
      },
    });

    const invCheck = await request(app).get(`/api/inventory/${tempProductId}`);
    expect(invCheck.status).toBe(200);
    expect(invCheck.body.inventory[0].availableStock).toBe(2);

    const overAdd = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId: tempProductId, variantId: tempVariantId, quantity: 3 });
    expect(overAdd.status).toBe(409);

    const okAdd = await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ productId: tempProductId, variantId: tempVariantId, quantity: 2 });
    expect(okAdd.status).toBe(201);
    expect(okAdd.body.cart.totalCount).toBe(2);
    expect(okAdd.body.cart.subtotal).toBe(10000);

    const lineId = okAdd.body.cart.lines[0].id;
    const delLine = await request(app)
      .delete(`/api/cart/items/${lineId}`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(delLine.status).toBe(200);
    expect(delLine.body.cart.totalCount).toBe(0);
  });

  it('supports forgot password, reset password, token invalidation, and logout', async () => {
    const forgot = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: testEmail });
    expect(forgot.status).toBe(200);
    expect(typeof forgot.body.devResetToken).toBe('string');

    const reset = await request(app).post('/api/auth/reset-password').send({
      token: forgot.body.devResetToken,
      newPassword: 'NewPassword456!',
    });
    expect(reset.status).toBe(200);

    // Old token invalidated by tokenVersion increment
    const oldMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(oldMe.status).toBe(401);

    const relogin = await request(app).post('/api/auth/login').send({
      email: testEmail,
      password: 'NewPassword456!',
    });
    expect(relogin.status).toBe(200);
    const newToken = relogin.body.token;

    const logout = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${newToken}`);
    expect(logout.status).toBe(200);

    const afterLogout = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${newToken}`);
    expect(afterLogout.status).toBe(401);
  });

  it('handles Google Sign-In creation, cancellation, invalid tokens, duplicate prevention & secure account linking', async () => {
    const origGoogleId = env.googleClientId;
    const origGoogleSecret = env.googleClientSecret;
    const origFrontendUrl = env.frontendUrl;

    const googleEmail = `google.new.${Date.now()}@example.com`;
    const googleSub = `google_sub_${Date.now()}`;
    let createdGoogleUserId = '';

    env.googleClientId = 'test-google-client-id.apps.googleusercontent.com';
    env.googleClientSecret = 'test-google-client-secret';
    env.frontendUrl = 'http://localhost:5173';

    try {
      const cfg = await request(app).get('/api/auth/google/config');
      expect(cfg.status).toBe(200);
      expect(cfg.body.configured).toBe(true);
      expect(cfg.body.clientId).toBe(env.googleClientId);
      expect(JSON.stringify(cfg.body)).not.toContain('test-google-client-secret');

      // 1. OAuth start -> sets state cookie & redirects to Google; callback handles cancellation cleanly
      const startRes = await request(app).get('/api/auth/google?redirect=/checkout');
      expect(startRes.status).toBe(302);
      expect(startRes.headers.location).toContain('https://accounts.google.com/o/oauth2/v2/auth');
      expect(startRes.headers.location).toContain('scope=openid%20email%20profile');
      const stateCookieHeader = startRes.headers['set-cookie'];

      const cancelRes = await request(app)
        .get('/api/auth/google/callback?error=access_denied')
        .set('Cookie', stateCookieHeader);
      expect(cancelRes.status).toBe(302);
      expect(cancelRes.headers.location).toContain('googleError=cancelled');

      // 2. Invalid ID token -> 401
      setGoogleIdTokenVerifyImplementation(async () => {
        throw new Error('Token used too late or invalid signature');
      });
      const invalidRes = await request(app)
        .post('/api/auth/google/verify-token')
        .send({ idToken: 'invalid.google.token.payload.signature' });
      expect(invalidRes.status).toBe(401);

      // 3. Valid Google OAuth callback creates brand-new verified customer & prevents duplicate accounts
      const stateUrl = new URL(startRes.headers.location);
      const stateParam = stateUrl.searchParams.get('state')!;
      setGoogleCodeExchangeImplementation(async (code) => {
        expect(code).toBe('auth_code_ok_123');
        return {
          sub: googleSub,
          email: googleEmail,
          emailVerified: true,
          name: 'Google Athlete',
        };
      });
      const cbOk = await request(app)
        .get(`/api/auth/google/callback?code=auth_code_ok_123&state=${encodeURIComponent(stateParam)}`)
        .set('Cookie', stateCookieHeader);
      expect(cbOk.status).toBe(302);
      expect(cbOk.headers.location).toBe('http://localhost:5173/checkout');

      const createdGoogleUser = await prisma.user.findUniqueOrThrow({
        where: { googleId: googleSub },
      });
      createdGoogleUserId = createdGoogleUser.id;
      expect(createdGoogleUser.email).toBe(googleEmail);
      expect(createdGoogleUser.emailVerifiedAt).not.toBeNull();

      // Re-signing in with the same Google account reuses existing profile cleanly (no duplicate user)
      setGoogleIdTokenVerifyImplementation(async () => ({
        sub: googleSub,
        email: googleEmail,
        emailVerified: true,
        name: 'Google Athlete Updated',
      }));
      const secondSignIn = await request(app)
        .post('/api/auth/google/verify-token')
        .send({ idToken: 'valid.google.id.token.second' });
      expect(secondSignIn.status).toBe(200);
      expect(secondSignIn.body.isNewUser).toBe(false);
      expect(secondSignIn.body.user.id).toBe(createdGoogleUserId);
      expect(await prisma.user.count({ where: { email: googleEmail } })).toBe(1);

      // 4. Existing email/password customer (testEmail) using Google Sign-In MUST NOT auto-link without verifying ownership!
      const linkSub = `google_link_sub_${Date.now()}`;
      setGoogleIdTokenVerifyImplementation(async () => ({
        sub: linkSub,
        email: testEmail,
        emailVerified: true,
        name: 'Karthik Google',
      }));
      const blockedAutoLink = await request(app)
        .post('/api/auth/google/verify-token')
        .send({ idToken: 'valid.google.token.matching.email' });
      expect(blockedAutoLink.status).toBe(409);
      expect(blockedAutoLink.body.code).toBe('ACCOUNT_LINK_REQUIRED');
      expect(blockedAutoLink.body.linkToken).toBeTruthy();

      // Account must remain unlinked until ownership verified
      const unlinkedUser = await prisma.user.findUniqueOrThrow({ where: { id: customerId } });
      expect(unlinkedUser.googleId).toBeNull();

      // Wrong password rejected
      const wrongPassLink = await request(app)
        .post('/api/auth/google/link-confirm')
        .send({ linkToken: blockedAutoLink.body.linkToken, password: 'WrongPassword!' });
      expect(wrongPassLink.status).toBe(401);

      // Correct existing password securely links googleId while preserving customerId & addresses
      const okPassLink = await request(app)
        .post('/api/auth/google/link-confirm')
        .send({ linkToken: blockedAutoLink.body.linkToken, password: 'NewPassword456!' });
      expect(okPassLink.status).toBe(200);
      expect(okPassLink.body.user.id).toBe(customerId);
      expect(okPassLink.body.user.googleLinked).toBe(true);

      const linkedUser = await prisma.user.findUniqueOrThrow({ where: { id: customerId } });
      expect(linkedUser.googleId).toBe(linkSub);

      // Also verify linking via Gmail email verification token flow on another existing account without password
      const noPassEmail = `nopass.${Date.now()}@example.com`;
      const noPassSub = `google_nopass_${Date.now()}`;
      const noPassUser = await prisma.user.create({
        data: { fullName: 'Legacy User', email: noPassEmail, passwordHash: null },
      });
      try {
        setGoogleIdTokenVerifyImplementation(async () => ({
          sub: noPassSub,
          email: noPassEmail,
          emailVerified: true,
          name: 'Legacy User',
        }));
        const emailLinkReq = await request(app)
          .post('/api/auth/google/verify-token')
          .send({ idToken: 'valid.google.token.nopass' });
        expect(emailLinkReq.status).toBe(409);

        const emailDispatch = await request(app)
          .post('/api/auth/google/link-email')
          .send({ linkToken: emailLinkReq.body.linkToken });
        expect(emailDispatch.status).toBe(200);
        expect(typeof emailDispatch.body.devEmailLinkToken).toBe('string');

        const emailLinkConfirm = await request(app)
          .post('/api/auth/google/link-verify-email')
          .send({ token: emailDispatch.body.devEmailLinkToken });
        expect(emailLinkConfirm.status).toBe(200);
        expect(emailLinkConfirm.body.user.id).toBe(noPassUser.id);
        expect(emailLinkConfirm.body.user.googleLinked).toBe(true);
      } finally {
        await prisma.emailNotificationLog.deleteMany({ where: { customerId: noPassUser.id } }).catch(() => {});
        await prisma.user.delete({ where: { id: noPassUser.id } }).catch(() => {});
      }
    } finally {
      setGoogleCodeExchangeImplementation(undefined);
      setGoogleIdTokenVerifyImplementation(undefined);
      resetResendRuntimeState();
      env.googleClientId = origGoogleId;
      env.googleClientSecret = origGoogleSecret;
      env.frontendUrl = origFrontendUrl;
      if (createdGoogleUserId) {
        await prisma.emailNotificationLog.deleteMany({ where: { customerId: createdGoogleUserId } }).catch(() => {});
        await prisma.user.delete({ where: { id: createdGoogleUserId } }).catch(() => {});
      }
      if (customerId) {
        await prisma.emailNotificationLog.deleteMany({ where: { customerId } }).catch(() => {});
      }
    }
  });
});
