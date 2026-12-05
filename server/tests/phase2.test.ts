import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import { setSmsFetchImplementation } from '../src/services/smsService';
import { setWhatsAppFetchImplementation } from '../src/services/whatsappService';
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
    expect(reg.body.user.passwordHash).toBeUndefined();
    expect(typeof reg.body.token).toBe('string');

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

  it('registers and signs in customer via 10-digit phone number and 6-digit OTP', async () => {
    const otpPhone = `99${String(Date.now()).slice(-8)}`;

    const badPhone = await request(app)
      .post('/api/auth/otp/request')
      .send({ phone: '12345' });
    expect(badPhone.status).toBe(400);

    const reqOtp = await request(app)
      .post('/api/auth/otp/request')
      .send({ phone: otpPhone });
    expect(reqOtp.status).toBe(200);
    expect(reqOtp.body.isExistingUser).toBe(false);
    expect(reqOtp.body.devOtp).toMatch(/^\d{6}$/);

    // Wrong OTP -> 401
    const badVerify = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: otpPhone, otp: '000000' });
    expect(badVerify.status).toBe(401);

    // Valid OTP creates account & signs JWT cookie
    const okVerify = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: otpPhone, otp: reqOtp.body.devOtp, fullName: 'Phone OTP Athlete' });
    expect(okVerify.status).toBe(200);
    expect(okVerify.body.isNewUser).toBe(true);
    expect(okVerify.body.user.phone).toBe(otpPhone);
    expect(okVerify.body.user.email).toBeNull();
    expect(okVerify.body.token).toBeTruthy();

    // OTP cannot be reused
    const reuseVerify = await request(app)
      .post('/api/auth/otp/verify')
      .send({ phone: otpPhone, otp: reqOtp.body.devOtp });
    expect(reuseVerify.status).toBe(401);

    // Subsequent OTP request detects existing user
    const req2 = await request(app)
      .post('/api/auth/otp/request')
      .send({ phone: otpPhone });
    expect(req2.status).toBe(200);
    expect(req2.body.isExistingUser).toBe(true);

    // Cleanup temporary phone OTP test records
    await prisma.phoneOtp.deleteMany({ where: { phone: otpPhone } });
    await prisma.user.delete({ where: { id: okVerify.body.user.id } });
  });

  it('dispatches OTP via SMS provider (MSG91) when configured without leaking devOtp', async () => {
    const origProvider = env.smsProvider;
    const origKey = env.smsApiKey;
    const origTpl = env.smsTemplateId;

    const smsPhone = `98${String(Date.now()).slice(-8)}`;
    let calledUrl = '';
    env.smsProvider = 'msg91';
    env.smsApiKey = 'msg91_test_authkey';
    env.smsTemplateId = 'tpl_otp_123';
    setSmsFetchImplementation(async (input) => {
      calledUrl = String(input);
      return new Response(JSON.stringify({ type: 'success' }), { status: 200 });
    });

    try {
      const res = await request(app).post('/api/auth/otp/request').send({ phone: smsPhone });
      expect(res.status).toBe(200);
      expect(res.body.deliveryChannel).toBe('SMS');
      expect(res.body.devOtp).toBeUndefined();
      expect(calledUrl).toContain(`mobile=91${smsPhone}`);
    } finally {
      setSmsFetchImplementation(undefined);
      env.smsProvider = origProvider;
      env.smsApiKey = origKey;
      env.smsTemplateId = origTpl;
      await prisma.phoneOtp.deleteMany({ where: { phone: smsPhone } });
    }
  });

  it('dispatches OTP via Meta WhatsApp Cloud API when configured without leaking devOtp', async () => {
    const origToken = env.whatsappAccessToken;
    const origPhoneId = env.whatsappPhoneNumberId;
    const waPhone = `97${String(Date.now()).slice(-8)}`;
    let payloadSent: Record<string, unknown> = {};

    env.whatsappAccessToken = 'wa_otp_test_token';
    env.whatsappPhoneNumberId = '1122334455';
    setWhatsAppFetchImplementation(async (_input, init) => {
      payloadSent = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.OTP.123' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const res = await request(app).post('/api/auth/otp/request').send({ phone: waPhone });
      expect(res.status).toBe(200);
      expect(res.body.deliveryChannel).toBe('WHATSAPP');
      expect(res.body.devOtp).toBeUndefined();
      expect(payloadSent.to).toBe(`91${waPhone}`);
    } finally {
      setWhatsAppFetchImplementation(undefined);
      env.whatsappAccessToken = origToken;
      env.whatsappPhoneNumberId = origPhoneId;
      await prisma.whatsappNotificationLog.deleteMany({ where: { recipientPhone: `91${waPhone}` } });
      await prisma.phoneOtp.deleteMany({ where: { phone: waPhone } });
    }
  });
});
