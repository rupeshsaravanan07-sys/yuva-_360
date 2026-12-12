import crypto from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import { setRazorpayRefundExecutor } from '../src/routes/adminReturns';
import {
  setRazorpayPaymentGateway,
  type RazorpayPaymentSnapshot,
} from '../src/routes/checkout';
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

describe('Phase 7 — Return Policy, Customer Returns, Razorpay/COD Refunds, Exchanges & QA', () => {
  const adminEmail = `admin.p7.${Date.now()}@example.com`;
  const custEmail = `cust.p7.${Date.now()}@example.com`;

  let adminId = '';
  let adminToken = '';
  let custId = '';
  let custToken = '';
  let addrId = '';
  let prodMainId = '';
  let varMainId = '';
  let prodRepId = '';
  let varRepInStockId = '';
  let varRepOutOfStockId = '';

  const createdOrderIds: string[] = [];
  const origRzpKey = env.razorpayKeyId;
  const origRzpSecret = env.razorpayKeySecret;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await seedBaseData();

    const admin = await prisma.adminUser.create({
      data: {
        email: adminEmail,
        fullName: 'Phase7 Admin',
        passwordHash: await bcrypt.hash('AdminPass123!', 10),
        role: 'SUPER_ADMIN',
      },
    });
    adminId = admin.id;
    const aLogin = await request(app)
      .post('/api/admin/auth/login')
      .send({ email: adminEmail, password: 'AdminPass123!' });
    adminToken = aLogin.body.token;

    const reg = await request(app).post('/api/auth/register').send({
      fullName: 'Phase7 Customer',
      email: custEmail,
      phone: '9840888888',
      password: 'Password123!',
    });
    custId = reg.body.user.id;
    custToken = reg.body.token;

    const addr = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        label: 'Home',
        recipientName: 'P7 Buyer',
        phone: '9840888888',
        addressLine1: '100 Gandhi Nagar',
        city: 'Chennai',
        district: 'Chennai',
        state: 'Tamil Nadu',
        pincode: '600001',
        isDefault: true,
      });
    addrId = addr.body.address.id;

    const cat = await prisma.productCategory.findUniqueOrThrow({ where: { slug: 'cricket' } });

    const p1 = await request(app)
      .post('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        categoryId: cat.id,
        name: 'Phase7 Cricket Gloves',
        brand: 'APEX',
        shortDescription: 'Batting gloves',
        description: 'Pro leather cricket gloves for Phase 7 return tests',
        price: 2000,
        variants: [{ label: 'L', sizeOrWeight: 'Large', stock: 8 }],
      });
    prodMainId = p1.body.product.id;
    varMainId = p1.body.product.variants[0].id;

    const p2 = await request(app)
      .post('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        categoryId: cat.id,
        name: 'Phase7 Replacement Pads',
        brand: 'APEX',
        shortDescription: 'Batting pads',
        description: 'Replacement gear for exchange tests',
        price: 2000,
        variants: [
          { label: 'M (In Stock)', sizeOrWeight: 'Medium', stock: 3 },
          { label: 'XXL (Empty)', sizeOrWeight: 'XXL', stock: 0 },
        ],
      });
    prodRepId = p2.body.product.id;
    varRepInStockId = p2.body.product.variants[0].id;
    varRepOutOfStockId = p2.body.product.variants[1].id;
  });

  afterEach(() => {
    setRazorpayRefundExecutor(undefined);
    setRazorpayPaymentGateway(undefined);
    env.razorpayKeyId = origRzpKey;
    env.razorpayKeySecret = origRzpSecret;
  });

  afterAll(async () => {
    await prisma.returnPolicy.deleteMany({ where: { id: 'default' } }).catch(() => {});
    for (const oid of createdOrderIds) {
      await prisma.whatsappNotificationLog.deleteMany({ where: { orderId: oid } }).catch(() => {});
      await prisma.order.delete({ where: { id: oid } }).catch(() => {});
    }
    if (prodMainId) await prisma.product.delete({ where: { id: prodMainId } }).catch(() => {});
    if (prodRepId) await prisma.product.delete({ where: { id: prodRepId } }).catch(() => {});
    if (custId) await prisma.user.delete({ where: { id: custId } }).catch(() => {});
    if (adminId) await prisma.adminUser.delete({ where: { id: adminId } }).catch(() => {});
    await prisma.$disconnect();
  });

  async function placeAndDeliverCodOrder(qty = 1) {
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ productId: prodMainId, variantId: varMainId, quantity: qty });

    const cod = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ addressId: addrId, idempotencyKey: `p7-cod-${Date.now()}-${Math.random()}`, codAdvanceAcknowledged: true });
    expect(cod.status).toBe(201);
    const ord = cod.body.order;
    createdOrderIds.push(ord.id);

    for (const st of ['PROCESSING', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      const u = await request(app)
        .patch(`/api/admin/orders/${ord.id}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: st });
      expect(u.status).toBe(200);
    }
    return ord;
  }

  it('keeps default return policy free of invented days/% and enforces admin policy updates', async () => {
    const def = await request(app).get('/api/returns/policy');
    expect(def.status).toBe(200);
    expect(def.body.policy.returnWindowDays).toBeNull();
    expect(def.body.policy.refundPercentage).toBeNull();

    const upd = await request(app)
      .put('/api/admin/return-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        returnsEnabled: true,
        allowRefund: true,
        allowExchange: true,
        returnWindowDays: 7,
        refundPercentage: 100,
        requireEvidenceImages: false,
        policySummary: 'Approved 7-day return & 100% refund policy.',
      });
    expect(upd.status).toBe(200);
    expect(upd.body.policy.returnWindowDays).toBe(7);
    expect(upd.body.policy.refundPercentage).toBe(100);
  });

  it('handles COD return submission, rejection reason check, COD manual refund settlement & inventory-safe exchange', async () => {
    // Undelivered order cannot request return
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ productId: prodMainId, variantId: varMainId, quantity: 1 });
    const pendingOrd = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ addressId: addrId, idempotencyKey: `p7-pend-${Date.now()}`, codAdvanceAcknowledged: true });
    createdOrderIds.push(pendingOrd.body.order.id);

    const earlyRet = await request(app)
      .post('/api/returns')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        orderId: pendingOrd.body.order.id,
        orderItemId: pendingOrd.body.order.items[0].id,
        requestType: 'REFUND',
        quantity: 1,
        reason: 'Changed mind',
      });
    expect(earlyRet.status).toBe(409);

    // Delivered order with qty 2
    const ord = await placeAndDeliverCodOrder(2);
    const itemId = ord.items[0].id;

    // Exceeding ordered qty is rejected
    const tooMany = await request(app)
      .post('/api/returns')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        orderId: ord.id,
        orderItemId: itemId,
        requestType: 'REFUND',
        quantity: 3,
        reason: 'Damaged',
      });
    expect(tooMany.status).toBe(409);

    // Submit qty 1 REFUND -> Admin rejects without reason (400), then rejects with reason (200)
    const ret1 = await request(app)
      .post('/api/returns')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        orderId: ord.id,
        orderItemId: itemId,
        requestType: 'REFUND',
        quantity: 1,
        reason: 'Stitching issue',
        comments: 'Left thumb seam loose',
      });
    expect(ret1.status).toBe(201);

    const badReject = await request(app)
      .patch(`/api/admin/returns/${ret1.body.returnRequest.id}/decision`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'REJECT', rejectionReason: '' });
    expect(badReject.status).toBe(400);

    const okReject = await request(app)
      .patch(`/api/admin/returns/${ret1.body.returnRequest.id}/decision`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'REJECT', rejectionReason: 'Wear and tear outside policy' });
    expect(okReject.status).toBe(200);
    expect(okReject.body.returnRequest.status).toBe('REJECTED');

    // Re-submit REFUND qty 1 -> Admin approves -> COD_MANUAL is PROCESSING (NOT completed until manual settle)
    const ret2 = await request(app)
      .post('/api/returns')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        orderId: ord.id,
        orderItemId: itemId,
        requestType: 'REFUND',
        quantity: 1,
        reason: 'Defective palm grip',
      });
    expect(ret2.status).toBe(201);

    const appCod = await request(app)
      .patch(`/api/admin/returns/${ret2.body.returnRequest.id}/decision`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'APPROVE' });
    expect(appCod.status).toBe(200);
    expect(appCod.body.returnRequest.refund.method).toBe('COD_MANUAL');
    expect(appCod.body.returnRequest.refund.status).toBe('PROCESSING');
    expect(appCod.body.returnRequest.refund.amount).toBe(2000); // 100% of 1 unit

    // Confirm manual payout -> Refund becomes COMPLETED
    const settled = await request(app)
      .post(`/api/admin/refunds/${appCod.body.returnRequest.refund.id}/settle`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ auditNote: 'NEFT ref UTR123456' });
    expect(settled.status).toBe(200);
    expect(settled.body.refund.status).toBe('COMPLETED');

    // Separate delivered order for Exchange checks
    const ordEx = await placeAndDeliverCodOrder(1);
    const exItemId = ordEx.items[0].id;

    // Out-of-stock exchange replacement blocked (409)
    const badEx = await request(app)
      .post('/api/returns')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        orderId: ordEx.id,
        orderItemId: exItemId,
        requestType: 'EXCHANGE',
        quantity: 1,
        reason: 'Wrong size',
        replacementProductId: prodRepId,
        replacementVariantId: varRepOutOfStockId,
      });
    expect(badEx.status).toBe(409);

    // In-stock exchange succeeds -> reserves & settles stock cleanly on delivery
    const okEx = await request(app)
      .post('/api/returns')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        orderId: ordEx.id,
        orderItemId: exItemId,
        requestType: 'EXCHANGE',
        quantity: 1,
        reason: 'Need Medium pads',
        replacementProductId: prodRepId,
        replacementVariantId: varRepInStockId,
      });
    expect(okEx.status).toBe(201);

    const appEx = await request(app)
      .patch(`/api/admin/returns/${okEx.body.returnRequest.id}/decision`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'APPROVE' });
    expect(appEx.status).toBe(200);
    expect(appEx.body.returnRequest.exchange.status).toBe('CONFIRMED');

    const repInvAfterReserve = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: varRepInStockId },
    });
    expect(repInvAfterReserve.reservedStock).toBe(1);

    const delivEx = await request(app)
      .patch(`/api/admin/exchanges/${appEx.body.returnRequest.exchange.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'DELIVERED' });
    expect(delivEx.status).toBe(200);

    const repInvAfterDeliv = await prisma.inventory.findUniqueOrThrow({
      where: { variantId: varRepInStockId },
    });
    expect(repInvAfterDeliv.currentStock).toBe(2);
    expect(repInvAfterDeliv.reservedStock).toBe(0);
    expect(repInvAfterDeliv.soldQuantity).toBe(1);
  });

  it('processes Razorpay online refunds honestly — logs FAILED if provider fails, COMPLETED only on confirmation', async () => {
    env.razorpayKeyId = 'rzp_test_p7';
    env.razorpayKeySecret = 'rzp_test_secret_p7_12345';

    // Create captured Razorpay order & deliver it
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ productId: prodMainId, variantId: varMainId, quantity: 1 });

    const rzpOrdId = `order_p7_${Date.now()}`;
    const rzpPayId = `pay_p7_${Date.now()}`;
    const capturedPayment: RazorpayPaymentSnapshot = {
      id: rzpPayId,
      order_id: rzpOrdId,
      amount: 204900,
      currency: 'INR',
      status: 'captured',
    };
    setRazorpayPaymentGateway({
      fetch: async (paymentId) => {
        if (paymentId !== capturedPayment.id) {
          throw new Error('Unexpected mocked Razorpay payment ID.');
        }
        return capturedPayment;
      },
      fetchOrderPayments: async () => [capturedPayment],
      capture: async () => {
        throw new Error('Capture is not expected for an already captured test payment.');
      },
    });
    const ord = await prisma.order.create({
      data: {
        orderNumber: `ORD-P7RZP-${Date.now()}`,
        userId: custId,
        status: 'ORDER_PLACED',
        paymentMethod: 'RAZORPAY',
        paymentStatus: 'PENDING',
        subtotal: 2000,
        deliveryCharge: 49,
        totalAmount: 2049,
        shippingAddressJson: '{}',
        deliveryPincode: '600001',
        items: {
          create: [
            {
              productId: prodMainId,
              variantId: varMainId,
              productName: 'Phase7 Cricket Gloves',
              variantLabel: 'L',
              quantity: 1,
              unitPrice: 2000,
              lineTotal: 2000,
            },
          ],
        },
        payments: {
          create: {
            method: 'RAZORPAY',
            status: 'INITIATED',
            amount: 2049,
            currency: 'INR',
            razorpayOrderId: rzpOrdId,
          },
        },
      },
      include: { items: true },
    });
    createdOrderIds.push(ord.id);

    const sig = crypto
      .createHmac('sha256', env.razorpayKeySecret)
      .update(`${rzpOrdId}|${rzpPayId}`)
      .digest('hex');

    const ver = await request(app)
      .post('/api/checkout/razorpay/verify')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        orderId: ord.id,
        razorpayOrderId: rzpOrdId,
        razorpayPaymentId: rzpPayId,
        razorpaySignature: sig,
      });
    expect(ver.status).toBe(200);

    for (const st of ['PROCESSING', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      await request(app)
        .patch(`/api/admin/orders/${ord.id}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: st });
    }

    const r1 = await request(app)
      .post('/api/returns')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        orderId: ord.id,
        orderItemId: ord.items[0].id,
        requestType: 'REFUND',
        quantity: 1,
        reason: 'Wrong size delivered',
      });
    expect(r1.status).toBe(201);

    // Case 1: Razorpay provider failure -> must log FAILED and NEVER claim COMPLETED
    setRazorpayRefundExecutor(async () => {
      throw new Error('Gateway timeout from Razorpay');
    });

    const failApprove = await request(app)
      .patch(`/api/admin/returns/${r1.body.returnRequest.id}/decision`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'APPROVE', refundAmount: 2000 });
    expect(failApprove.status).toBe(502);

    const failedRefundRow = await prisma.refund.findUniqueOrThrow({
      where: { returnRequestId: r1.body.returnRequest.id },
    });
    expect(failedRefundRow.status).toBe('FAILED');
    await prisma.refund.delete({ where: { id: failedRefundRow.id } });

    // Case 2: Razorpay returns confirmed processed refund -> records providerRefundId & COMPLETED
    setRazorpayRefundExecutor(async () => ({
      id: `rfnd_confirmed_${Date.now()}`,
      status: 'processed',
    }));

    const okApprove = await request(app)
      .patch(`/api/admin/returns/${r1.body.returnRequest.id}/decision`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'APPROVE', refundAmount: 2000 });
    expect(okApprove.status).toBe(200);
    expect(okApprove.body.returnRequest.refund.status).toBe('COMPLETED');
    expect(okApprove.body.returnRequest.refund.providerRefundId).toMatch(/^rfnd_confirmed_/);
  });
});
