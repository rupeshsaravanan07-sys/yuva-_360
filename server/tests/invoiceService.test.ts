import fs from 'fs';
import { Prisma } from '@prisma/client';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/prisma', () => ({
  prisma: {
    order: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    invoice: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
    },
    user: { findUnique: vi.fn() },
    adminUser: { findUnique: vi.fn() },
    revokedAdminToken: { findFirst: vi.fn() },
  },
}));

import { prisma } from '../src/lib/prisma';
import {
  generateInvoicePdfBuffer,
  InvoiceNotAvailableError,
} from '../src/services/invoiceService';
import { signAdminToken, signCustomerToken } from '../src/middleware/auth';
import ordersRouter from '../src/routes/orders';
import adminOrdersRouter from '../src/routes/adminOrders';

const app = express();
app.use(express.json());
app.use('/api/admin', adminOrdersRouter);
app.use('/api', ordersRouter);

const orderId = 'invoice-test-order';
const customerId = 'invoice-test-customer';
const adminId = 'invoice-test-admin';
const invoice = {
  id: 'invoice-test-id',
  invoiceNumber: 'INV-TEST-1',
  orderId,
  gstin: null,
  pdfStoragePath: null,
  issuedAt: new Date('2026-01-01T00:00:00.000Z'),
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

function makeOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: orderId,
    orderNumber: 'ORD-INVOICE-TEST',
    userId: customerId,
    status: 'CONFIRMED',
    paymentMethod: 'RAZORPAY',
    paymentStatus: 'PAID',
    totalAmount: 709,
    subtotal: 709,
    discountAmount: 0,
    deliveryCharge: 0,
    taxAmount: 0,
    shippingAddressJson: '{}',
    deliveryPincode: '600001',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    user: { fullName: 'Invoice Test', email: 'invoice@example.test', phone: '9000000000' },
    items: [],
    invoice: null,
    payments: [
      {
        method: 'RAZORPAY',
        status: 'CAPTURED',
        amount: 709,
        currency: 'INR',
        razorpayPaymentId: 'pay_invoice_test',
        refunds: [],
      },
    ],
    ...overrides,
  };
}

function configureInvoiceMocks(order: ReturnType<typeof makeOrder>) {
  vi.mocked(prisma.order.findUnique).mockResolvedValue(order as never);
  vi.mocked(prisma.invoice.upsert).mockResolvedValue(invoice as never);
  vi.mocked(prisma.invoice.update).mockResolvedValue(invoice as never);
}

describe('invoice eligibility and access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined);
    vi.mocked(prisma.order.findFirst).mockImplementation(async (args) => {
      const where = args.where as { id?: string; userId?: string };
      return where.id === orderId && where.userId === customerId
        ? ({ id: orderId } as never)
        : null;
    });
    vi.mocked(prisma.user.findUnique).mockImplementation(async (args) => {
      const id = (args.where as { id: string }).id;
      return {
        id,
        email: `${id}@example.test`,
        fullName: 'Invoice Test',
        phone: '9000000000',
        isActive: true,
        tokenVersion: 0,
      } as never;
    });
    vi.mocked(prisma.adminUser.findUnique).mockResolvedValue({
      id: adminId,
      email: 'admin@example.test',
      fullName: 'Invoice Admin',
      role: 'ADMIN',
      tokenVersion: 0,
      isActive: true,
    } as never);
    vi.mocked(prisma.revokedAdminToken.findFirst).mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['unpaid', makeOrder({ paymentStatus: 'PENDING' })],
    ['failed', makeOrder({ paymentStatus: 'FAILED' })],
    ['pending capture', makeOrder({ paymentStatus: 'PENDING' })],
    [
      'authorized only',
      makeOrder({
        payments: [
          {
            method: 'RAZORPAY',
            status: 'AUTHORIZED',
            amount: 709,
            currency: 'INR',
            razorpayPaymentId: 'pay_invoice_test',
            refunds: [],
          },
        ],
      }),
    ],
    [
      'paid order without a captured payment',
      makeOrder({
        payments: [
          {
            method: 'RAZORPAY',
            status: 'CAPTURE_PENDING',
            amount: 709,
            currency: 'INR',
            razorpayPaymentId: 'pay_invoice_test',
            refunds: [],
          },
        ],
      }),
    ],
    [
      'cancelled COD',
      makeOrder({
        paymentMethod: 'COD',
        status: 'CANCELLED',
        paymentStatus: 'COD_PENDING_COLLECTION',
      }),
    ],
    ['failed COD', makeOrder({ paymentMethod: 'COD', paymentStatus: 'FAILED' })],
  ])('does not create or expose an invoice for %s orders', async (_label, order) => {
    configureInvoiceMocks(order);

    await expect(generateInvoicePdfBuffer(orderId)).rejects.toBeInstanceOf(
      InvoiceNotAvailableError,
    );
    expect(prisma.invoice.upsert).not.toHaveBeenCalled();
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('generates an invoice for a captured Razorpay payment', async () => {
    const order = makeOrder();
    configureInvoiceMocks(order);

    const result = await generateInvoicePdfBuffer(orderId);

    expect(result?.invoiceNumber).toBe(invoice.invoiceNumber);
    expect(result?.buffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(prisma.invoice.upsert).toHaveBeenCalledOnce();
    expect(prisma.invoice.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orderId }, update: {} }),
    );
  });

  it.each([
    ['partial', 100],
    ['full', 709],
  ])('allows an invoice after a completed %s Razorpay refund', async (_label, refundAmount) => {
    const order = makeOrder({
      status: 'REFUNDED',
      payments: [
        {
          method: 'RAZORPAY',
          status: 'REFUNDED',
          amount: 709,
          currency: 'INR',
          razorpayPaymentId: 'pay_invoice_test',
          refunds: [{ status: 'COMPLETED', amount: refundAmount }],
        },
      ],
    });
    configureInvoiceMocks(order);

    const result = await generateInvoicePdfBuffer(orderId);

    expect(result?.invoiceNumber).toBe(invoice.invoiceNumber);
    expect(prisma.invoice.upsert).toHaveBeenCalledOnce();
  });

  it('rejects a refunded Razorpay payment without a completed refund', async () => {
    const order = makeOrder({
      status: 'REFUND_INITIATED',
      payments: [
        {
          method: 'RAZORPAY',
          status: 'REFUNDED',
          amount: 709,
          currency: 'INR',
          razorpayPaymentId: 'pay_invoice_test',
          refunds: [],
        },
      ],
    });
    configureInvoiceMocks(order);

    await expect(generateInvoicePdfBuffer(orderId)).rejects.toBeInstanceOf(
      InvoiceNotAvailableError,
    );
    expect(prisma.invoice.upsert).not.toHaveBeenCalled();
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it.each(['COD_PENDING_COLLECTION', 'PAID'])(
    'preserves the COD invoice policy for %s without changing payment state',
    async (paymentStatus) => {
      const order = makeOrder({
        paymentMethod: 'COD',
        paymentStatus,
        payments: [
          {
            method: 'COD',
            status: paymentStatus === 'PAID' ? 'CAPTURED' : 'PENDING_COLLECTION',
            amount: 709,
            currency: 'INR',
            razorpayPaymentId: null,
            refunds: [],
          },
        ],
      });
      configureInvoiceMocks(order);

      const result = await generateInvoicePdfBuffer(orderId);

      expect(result?.invoiceNumber).toBe(invoice.invoiceNumber);
      expect(prisma.order.update).not.toHaveBeenCalled();
      expect(order.paymentStatus).toBe(paymentStatus);
    },
  );

  it('keeps already-created invoices inaccessible when the current payment state is ineligible', async () => {
    const order = makeOrder({
      paymentStatus: 'PENDING',
      invoice,
    });
    configureInvoiceMocks(order);

    await expect(generateInvoicePdfBuffer(orderId)).rejects.toBeInstanceOf(
      InvoiceNotAvailableError,
    );
    expect(prisma.invoice.upsert).not.toHaveBeenCalled();
  });

  it('preserves an existing eligible invoice record and number', async () => {
    const existingInvoice = { ...invoice, invoiceNumber: 'INV-EXISTING-42' };
    const order = makeOrder({ invoice: existingInvoice });
    configureInvoiceMocks(order);
    vi.mocked(prisma.invoice.upsert).mockResolvedValue(existingInvoice as never);

    const result = await generateInvoicePdfBuffer(orderId);

    expect(result?.invoiceNumber).toBe('INV-EXISTING-42');
    expect(prisma.invoice.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId },
        update: {},
        create: expect.objectContaining({ invoiceNumber: expect.any(String) }),
      }),
    );
  });

  it('returns the same invoice from concurrent first-time generation requests', async () => {
    configureInvoiceMocks(makeOrder());

    let upsertArrivals = 0;
    let createdCount = 0;
    let releaseUpserts!: () => void;
    const upsertBarrier = new Promise<void>((resolve) => {
      releaseUpserts = resolve;
    });
    let storedInvoice: typeof invoice | null = null;
    vi.mocked(prisma.invoice.upsert).mockImplementation(async ({ create }) => {
      upsertArrivals += 1;
      if (upsertArrivals === 2) releaseUpserts();
      await upsertBarrier;
      if (!storedInvoice) {
        createdCount += 1;
        storedInvoice = {
          ...invoice,
          invoiceNumber: create.invoiceNumber,
        };
        return storedInvoice as never;
      }
      throw new Prisma.PrismaClientKnownRequestError('Unique invoice order constraint.', {
        code: 'P2002',
        clientVersion: 'invoice-mock',
      });
    });
    vi.mocked(prisma.invoice.findUnique).mockImplementation(async () => storedInvoice as never);

    const [first, second] = await Promise.all([
      generateInvoicePdfBuffer(orderId),
      generateInvoicePdfBuffer(orderId),
    ]);

    expect(upsertArrivals).toBe(2);
    expect(createdCount).toBe(1);
    expect(first?.invoiceNumber).toBe(second?.invoiceNumber);
    expect(first?.invoiceNumber).toBe(storedInvoice?.invoiceNumber);
    expect(prisma.invoice.upsert).toHaveBeenCalledTimes(2);
  });

  it('enforces the same policy for customer ownership and admin invoice access', async () => {
    const order = makeOrder({ invoice });
    configureInvoiceMocks(order);
    const customerToken = signCustomerToken(customerId, 0);
    const otherCustomerToken = signCustomerToken('other-customer', 0);
    const adminToken = signAdminToken(adminId, 'ADMIN');

    const customerResponse = await request(app)
      .get(`/api/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${customerToken}`);
    expect(customerResponse.status).toBe(200);
    expect(customerResponse.headers['content-type']).toContain('application/pdf');

    const otherCustomerResponse = await request(app)
      .get(`/api/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${otherCustomerToken}`);
    expect(otherCustomerResponse.status).toBe(404);

    const adminResponse = await request(app)
      .get(`/api/admin/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminResponse.status).toBe(200);
    expect(prisma.invoice.upsert).toHaveBeenCalledTimes(2);

    configureInvoiceMocks(makeOrder({ paymentStatus: 'PENDING' }));
    const rejectedAdminResponse = await request(app)
      .get(`/api/admin/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(rejectedAdminResponse.status).toBe(409);
    expect(rejectedAdminResponse.body.code).toBe('INVOICE_NOT_AVAILABLE');

    const unauthorizedAdminResponse = await request(app).get(
      `/api/admin/orders/${orderId}/invoice/pdf`,
    );
    expect(unauthorizedAdminResponse.status).toBe(401);
  });

  it('returns a conflict response for customer requests on ineligible orders', async () => {
    configureInvoiceMocks(makeOrder({ paymentStatus: 'PENDING' }));
    const response = await request(app)
      .get(`/api/orders/${orderId}/invoice/pdf`)
      .set('Authorization', `Bearer ${signCustomerToken(customerId, 0)}`);

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('INVOICE_NOT_AVAILABLE');
  });
});
