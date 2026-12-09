import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireCustomerAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import {
  recordOrderStatusHistory,
  releaseInventoryAtomic,
} from '../services/checkoutService';
import {
  generateInvoicePdfBuffer,
  InvoiceNotAvailableError,
} from '../services/invoiceService';
import { notifyOrderStatusChange } from '../services/notificationService';
import { resolveRazorpayCancellation } from './checkout';

const router = Router();
router.use(requireCustomerAuth);

const cancelOrderSchema = z.object({
  reason: z.string().trim().min(3, 'Cancellation reason is required').max(300),
});

// GET /api/orders
router.get('/orders', async (req, res) => {
  const orders = await prisma.order.findMany({
    where: { userId: req.customer!.id },
    orderBy: { createdAt: 'desc' },
    include: {
      items: true,
      payments: {
        select: { id: true, method: true, status: true, amount: true, createdAt: true },
      },
      invoice: { select: { id: true, invoiceNumber: true, issuedAt: true } },
    },
  });
  res.json({ orders });
});

// GET /api/orders/:id
router.get('/orders/:id', async (req, res) => {
  const order = await prisma.order.findFirst({
    where: { id: String(req.params.id), userId: req.customer!.id },
    include: {
      items: true,
      payments: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          method: true,
          status: true,
          amount: true,
          currency: true,
          razorpayOrderId: true,
          failureReason: true,
          stockReservedAt: true,
          createdAt: true,
        },
      },
      invoice: true,
      statusHistory: {
        orderBy: { createdAt: 'asc' },
      },
      deliveryAssignment: {
        select: {
          status: true,
          failedReason: true,
          deliveredAt: true,
          updatedAt: true,
        },
      },
      returnRequests: {
        include: { refund: true, exchange: true },
      },
    },
  });

  if (!order) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }

  res.json({ order });
});

// GET /api/orders/:id/invoice/pdf (Customer PDF invoice download)
router.get('/orders/:id/invoice/pdf', async (req, res) => {
  try {
    const order = await prisma.order.findFirst({
      where: { id: String(req.params.id), userId: req.customer!.id },
      select: { id: true },
    });
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    const pdf = await generateInvoicePdfBuffer(order.id);
    if (!pdf) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${pdf.invoiceNumber}.pdf"`,
    );
    res.send(pdf.buffer);
  } catch (err) {
    if (err instanceof InvoiceNotAvailableError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('Customer invoice PDF error:', err);
    res.status(500).json({ error: 'Unable to generate invoice PDF.' });
  }
});

// GET /api/payments/order/:orderId
router.get('/payments/order/:orderId', async (req, res) => {
  const order = await prisma.order.findFirst({
    where: { id: String(req.params.orderId), userId: req.customer!.id },
    select: { id: true },
  });
  if (!order) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }

  const payments = await prisma.payment.findMany({
    where: { orderId: order.id },
    select: {
      id: true,
      orderId: true,
      method: true,
      status: true,
      amount: true,
      currency: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });

  res.json({ payments });
});

// POST /api/orders/:id/cancel (Restores reserved stock if not yet dispatched)
router.post('/orders/:id/cancel', validateBody(cancelOrderSchema), async (req, res) => {
  try {
    const orderId = String(req.params.id);
    const { reason } = req.body as z.infer<typeof cancelOrderSchema>;

    const order = await prisma.order.findFirst({
      where: { id: orderId, userId: req.customer!.id },
    });

    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    const cancellableStatuses = ['ORDER_PLACED', 'CONFIRMED', 'PROCESSING', 'PACKED'];
    if (!cancellableStatuses.includes(order.status)) {
      res.status(409).json({
        error: `Order cannot be cancelled once status is ${order.status}.`,
      });
      return;
    }

    if (order.paymentMethod === 'RAZORPAY') {
      const resolution = await resolveRazorpayCancellation(order.id);
      if (resolution.status === 'paid') {
        res.status(409).json({
          error: 'Payment has been captured. Contact support to request a cancellation or refund.',
          code: 'PAYMENT_ALREADY_CAPTURED',
        });
        return;
      }
      if (resolution.status === 'pending') {
        res.status(409).json({
          error: resolution.message || 'Payment is still being reconciled. Try cancellation again later.',
          code: 'PAYMENT_RECONCILIATION_PENDING',
        });
        return;
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const changed = await tx.order.updateMany({
        where: {
          id: order.id,
          status: order.status,
          ...(order.paymentMethod === 'RAZORPAY'
            ? { paymentStatus: { not: 'PAID' } }
            : { paymentStatus: order.paymentStatus }),
        },
        data: {
          status: 'CANCELLED',
          cancellationReason: reason,
        },
      });
      if (changed.count !== 1) return null;

      if (order.paymentStatus === 'PAID' || order.paymentStatus === 'COD_PENDING_COLLECTION') {
        await releaseInventoryAtomic(
          tx,
          order.id,
          `Order ${order.orderNumber} cancelled: ${reason}`,
        );
      }

      await recordOrderStatusHistory(tx, {
        orderId: order.id,
        previousStatus: order.status,
        newStatus: 'CANCELLED',
        changedByRole: 'CUSTOMER',
        changedByEmail: req.customer!.email,
        note: reason,
      });

      return tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: { items: true, payments: true, invoice: true },
      });
    });

    if (!updated) {
      res.status(409).json({
        error: 'The order payment or status changed while cancellation was being processed.',
        code: 'ORDER_STATE_CHANGED',
      });
      return;
    }

    res.json({ order: updated });
    notifyOrderStatusChange(updated.id, 'CANCELLED', reason).catch((err) => {
      console.error('Email cancellation notification error:', err);
    });
  } catch (err) {
    console.error('Cancel order error:', err);
    res.status(500).json({ error: 'Unable to cancel order.' });
  }
});

export default router;
