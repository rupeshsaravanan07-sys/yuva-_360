import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

describe('Phase 4 — Admin Dashboard, Product CRUD, Order Transitions & Reports', () => {
  const adminEmail = `owner.p4.${Date.now()}@example.com`;
  const custEmail = `cust.p4.${Date.now()}@example.com`;

  let adminId = '';
  let adminToken = '';
  let custId = '';
  let custToken = '';
  let addressId = '';
  let categoryId = '';
  let productId = '';
  let unusedProductId = '';
  let replacementProductId = '';
  let exchangeReturnRequestId = '';
  let orderId = '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await seedBaseData();

    const admin = await prisma.adminUser.create({
      data: {
        email: adminEmail,
        fullName: 'Phase4 Store Owner',
        passwordHash: await bcrypt.hash('OwnerPass123!', 10),
        role: 'SUPER_ADMIN',
      },
    });
    adminId = admin.id;

    const reg = await request(app).post('/api/auth/register').send({
      fullName: 'Phase4 Customer',
      email: custEmail,
      phone: '9840333333',
      password: 'Password123!',
    });
    custId = reg.body.user.id;
    custToken = reg.body.token;

    const addr = await request(app)
      .post('/api/profile/addresses')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        label: 'Home',
        recipientName: 'P4 Customer',
        phone: '9840333333',
        addressLine1: '15 Cathedral Rd',
        city: 'Chennai',
        district: 'Chennai',
        state: 'Tamil Nadu',
        pincode: '600001',
        isDefault: true,
      });
    addressId = addr.body.address.id;
  });

  afterAll(async () => {
    if (exchangeReturnRequestId) {
      await prisma.returnRequest.delete({ where: { id: exchangeReturnRequestId } }).catch(() => {});
    }
    if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => {});
    if (productId) await prisma.product.delete({ where: { id: productId } }).catch(() => {});
    if (unusedProductId) await prisma.product.delete({ where: { id: unusedProductId } }).catch(() => {});
    if (replacementProductId) {
      await prisma.product.delete({ where: { id: replacementProductId } }).catch(() => {});
    }
    if (categoryId) await prisma.productCategory.delete({ where: { id: categoryId } }).catch(() => {});
    if (custId) await prisma.user.delete({ where: { id: custId } }).catch(() => {});
    if (adminId) await prisma.adminUser.delete({ where: { id: adminId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('authenticates admin and blocks customer tokens from admin routes', async () => {
    const custTry = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${custToken}`);
    expect(custTry.status).toBe(403);

    const login = await request(app).post('/api/admin/auth/login').send({
      email: adminEmail,
      password: 'OwnerPass123!',
    });
    expect(login.status).toBe(200);
    expect(login.body.admin.role).toBe('SUPER_ADMIN');
    adminToken = login.body.token;

    const me = await request(app)
      .get('/api/admin/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(me.status).toBe(200);
    expect(me.body.admin.email).toBe(adminEmail);
  });

  it('creates categories, publishes products with variants/inventory, and exposes them to storefront', async () => {
    const catRes = await request(app)
      .post('/api/admin/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: `Test Hockey ${Date.now()}`,
        slug: `test-hockey-${Date.now()}`,
        tagline: 'Composite sticks & turf balls',
      });
    expect(catRes.status).toBe(201);
    categoryId = catRes.body.category.id;

    const prodRes = await request(app)
      .post('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        categoryId,
        name: 'Apex Carbon Field Stick',
        brand: 'APEX PRO',
        shortDescription: '95% carbon hockey stick',
        description: 'High-modulus carbon field stick built for turf.',
        price: 7500,
        originalPrice: 9000,
        images: ['/images/hero-arena.jpg'],
        variants: [
          {
            label: '37.5"',
            sizeOrWeight: '37.5 inch · 525g',
            colorName: 'Obsidian',
            priceDelta: 0,
            stock: 6,
            minStockAlert: 2,
          },
        ],
        isNewArrival: true,
      });
    expect(prodRes.status).toBe(201);
    productId = prodRes.body.product.id;

    // Public storefront immediately lists it
    const publicList = await request(app).get('/api/products?inStock=true');
    expect(publicList.status).toBe(200);
    expect(publicList.body.products.some((p: { id: string }) => p.id === productId)).toBe(true);

    // Unused product deletes cleanly
    const unused = await request(app)
      .post('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        categoryId,
        name: 'Temp Unused Stick',
        brand: 'APEX PRO',
        shortDescription: 'Temp',
        description: 'Temp',
        price: 1000,
        variants: [{ label: 'S', sizeOrWeight: 'S', stock: 1 }],
      });
    unusedProductId = unused.body.product.id;
    const delUnused = await request(app)
      .delete(`/api/admin/products/${unusedProductId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delUnused.status).toBe(200);
    expect(delUnused.body.deleted).toBe(true);
    unusedProductId = '';
  });

  it('enforces order status transitions, settles inventory on delivery, and generates reports', async () => {
    const prod = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      include: { variants: true },
    });
    const variantId = prod.variants[0].id;

    // Customer adds to cart and places COD order
    await request(app)
      .post('/api/cart/items')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ productId, variantId, quantity: 2 });

    const cod = await request(app)
      .post('/api/checkout/cod')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ addressId, idempotencyKey: `p4-cod-${Date.now()}`, codAdvanceAcknowledged: true });
    expect(cod.status).toBe(201);
    orderId = cod.body.order.id;

    // Invalid transition CONFIRMED -> DELIVERED must be rejected
    const badJump = await request(app)
      .patch(`/api/admin/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'DELIVERED' });
    expect(badJump.status).toBe(409);

    // Valid transition chain
    for (const s of ['PROCESSING', 'PACKED', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      const step = await request(app)
        .patch(`/api/admin/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: s });
      expect(step.status).toBe(200);
    }

    // Inventory settled: initial 6 -> 2 sold, 0 reserved, 4 remaining
    const inv = await prisma.inventory.findFirstOrThrow({ where: { productId } });
    expect(inv.currentStock).toBe(4);
    expect(inv.reservedStock).toBe(0);
    expect(inv.soldQuantity).toBe(2);

    // Deleting ordered product archives it instead of breaking order history
    const arch = await request(app)
      .delete(`/api/admin/products/${productId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(arch.status).toBe(200);
    expect(arch.body.archived).toBe(true);

    // Dashboard & Reports reflect real sales
    const [dash, rep] = await Promise.all([
      request(app).get('/api/admin/dashboard').set('Authorization', `Bearer ${adminToken}`),
      request(app).get('/api/admin/reports').set('Authorization', `Bearer ${adminToken}`),
    ]);

    expect(dash.status).toBe(200);
    expect(dash.body.overview.deliveredOrders).toBeGreaterThanOrEqual(1);
    expect(rep.status).toBe(200);
    expect(rep.body.bestSellingProducts.some((b: { productId: string }) => b.productId === productId)).toBe(true);
  });

  it('archives a product referenced as an exchange replacement', async () => {
    const orderItem = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });
    const replacement = await prisma.product.create({
      data: {
        categoryId,
        slug: `exchange-replacement-${Date.now()}`,
        name: 'Exchange Replacement Product',
        brand: 'APEX PRO',
        shortDescription: 'Replacement item',
        description: 'Created to verify exchange replacement products are archived.',
        price: 1000,
        originalPrice: 1000,
      },
    });
    replacementProductId = replacement.id;

    const returnRequest = await prisma.returnRequest.create({
      data: {
        orderId,
        orderItemId: orderItem.id,
        userId: custId,
        requestType: 'EXCHANGE',
        reason: 'Wrong size',
      },
    });
    exchangeReturnRequestId = returnRequest.id;
    await prisma.exchange.create({
      data: {
        returnRequestId: returnRequest.id,
        replacementProductId,
      },
    });

    const response = await request(app)
      .delete(`/api/admin/products/${replacementProductId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(response.status).toBe(200);
    expect(response.body.archived).toBe(true);
    expect(
      (await prisma.product.findUniqueOrThrow({ where: { id: replacementProductId } })).isArchived,
    ).toBe(true);
  });
});
