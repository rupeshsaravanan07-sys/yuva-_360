import express, { Router } from 'express';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { env, isRazorpayConfigured } from '../config/env';
import { prisma } from '../lib/prisma';
import { requireCustomerAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import {
  CheckoutError,
  buildCheckoutQuote,
  finalizeRazorpayPayment,
  generateInvoiceNumber,
  generateOrderNumber,
  reserveInventoryAtomic,
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature,
} from '../services/checkoutService';
import { notifyOrderConfirmation, notifyPaymentFailure } from '../services/whatsappService';

const router = Router();

const previewSchema = z.object({
  addressId: z.string().min(1).optional(),
  pincode: z.string().trim().optional(),
});

const placeOrderSchema = z.object({
  addressId: z.string().min(1, 'Delivery address is required'),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

const verifyRazorpaySchema = z.object({
  orderId: z.string().min(1),
  razorpayOrderId: z.string().min(1),
  razorpayPaymentId: z.string().min(1),
  razorpaySignature: z.string().min(1),
});

const failureRazorpaySchema = z.object({
  orderId: z.string().min(1),
  razorpayOrderId: z.string().min(1).optional(),
  reason: z.string().trim().max(300).optional(),
});

function handleCheckoutError(err: unknown, res: express.Response) {
  if (err instanceof CheckoutError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  console.error('Checkout error:', err);
  res.status(500).json({ error: 'Checkout processing failed.' });
}

// GET /api/checkout/config (public capability check — exposes only public keyId, never secrets)
router.get('/config', (_req, res) => {
  res.json({
    razorpayConfigured: isRazorpayConfigured(),
    razorpayKeyId: isRazorpayConfigured() ? env.razorpayKeyId : null,
  });
});

// POST /api/checkout/preview
router.post('/preview', requireCustomerAuth, validateBody(previewSchema), async (req, res) => {
  try {
    const { addressId, pincode } = req.body as z.infer<typeof previewSchema>;
    const quote = await buildCheckoutQuote(req.customer!.id, addressId, pincode);
    res.json({
      lines: quote.lines,
      rate: quote.rate,
      breakdown: quote.breakdown,
    });
  } catch (err) {
    handleCheckoutError(err, res);
  }
});

// POST /api/checkout/cod
router.post('/cod', requireCustomerAuth, validateBody(placeOrderSchema), async (req, res) => {
  try {
    const userId = req.customer!.id;
    const { addressId, idempotencyKey } = req.body as z.infer<typeof placeOrderSchema>;
    const headerKey = req.header('Idempotency-Key')?.trim();
    const effectiveKey = idempotencyKey || headerKey || undefined;

    if (effectiveKey) {
      const existing = await prisma.order.findUnique({
        where: { idempotencyKey: effectiveKey },
        include: { items: true, payments: true, invoice: true },
      });
      if (existing) {
        if (existing.userId !== userId) {
          res.status(403).json({ error: 'Invalid idempotency key for this user.' });
          return;
        }
        res.json({ order: existing, deduplicated: true });
        return;
      }
    }

    const quote = await buildCheckoutQuote(userId, addressId);
    if (!quote.address) {
      throw new CheckoutError('Delivery address is required.', 400, 'ADDRESS_REQUIRED');
    }
    if (!quote.rate.codAvailable) {
      throw new CheckoutError(
        `Cash on Delivery is not available for PIN ${quote.rate.pincode} (${quote.rate.district}). Please pay online via Razorpay.`,
        422,
        'COD_NOT_ELIGIBLE',
      );
    }

    const orderNumber = generateOrderNumber();
    const invoiceNumber = generateInvoiceNumber();
    const shippingSnapshot = JSON.stringify({
      recipientName: quote.address.recipientName,
      phone: quote.address.phone,
      addressLine1: quote.address.addressLine1,
      addressLine2: quote.address.addressLine2,
      landmark: quote.address.landmark,
      city: quote.address.city,
      district: quote.address.district,
      state: quote.address.state,
      pincode: quote.address.pincode,
    });

    const order = await prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
        data: {
          orderNumber,
          userId,
          idempotencyKey: effectiveKey ?? null,
          status: 'CONFIRMED',
          paymentMethod: 'COD',
          paymentStatus: 'COD_PENDING_COLLECTION',
          subtotal: quote.breakdown.subtotal,
          discountAmount: quote.breakdown.discountAmount,
          deliveryCharge: quote.breakdown.deliveryCharge,
          taxAmount: quote.breakdown.taxAmount,
          totalAmount: quote.breakdown.totalAmount,
          shippingAddressJson: shippingSnapshot,
          deliveryPincode: quote.rate.pincode,
          expectedDeliveryDate: new Date(quote.breakdown.expectedDeliveryDate),
          items: {
            create: quote.lines.map((l) => ({
              productId: l.productId,
              variantId: l.variantId,
              productName: l.productName,
              variantLabel: l.variantLabel,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              lineTotal: l.lineTotal,
            })),
          },
          payments: {
            create: {
              method: 'COD',
              status: 'PENDING_COLLECTION',
              amount: quote.breakdown.totalAmount,
              currency: 'INR',
            },
          },
          invoice: {
            create: {
              invoiceNumber,
            },
          },
        },
        include: { items: true, payments: true, invoice: true },
      });

      // COD reserves stock immediately upon successful order confirmation
      await reserveInventoryAtomic(
        tx,
        quote.lines,
        created.id,
        `COD order ${created.orderNumber}`,
      );

      // Clear customer cart
      const cart = await tx.cart.findUnique({ where: { userId } });
      if (cart) {
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      }

      return created;
    });

    await notifyOrderConfirmation(order.id).catch((err) => {
      console.error('WhatsApp COD confirmation dispatch failed:', err);
    });

    res.status(201).json({ order });
  } catch (err) {
    handleCheckoutError(err, res);
  }
});

// POST /api/checkout/razorpay/create-order
router.post(
  '/razorpay/create-order',
  requireCustomerAuth,
  validateBody(placeOrderSchema),
  async (req, res) => {
    try {
      if (!isRazorpayConfigured()) {
        res.status(503).json({
          error:
            'Razorpay credentials (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET) are not configured yet.',
          missingCredentials: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET'],
        });
        return;
      }

      const userId = req.customer!.id;
      const { addressId, idempotencyKey } = req.body as z.infer<typeof placeOrderSchema>;
      const headerKey = req.header('Idempotency-Key')?.trim();
      const effectiveKey = idempotencyKey || headerKey || undefined;

      if (effectiveKey) {
        const existing = await prisma.order.findUnique({
          where: { idempotencyKey: effectiveKey },
          include: { payments: true },
        });
        if (existing) {
          if (existing.userId !== userId) {
            res.status(403).json({ error: 'Invalid idempotency key for this user.' });
            return;
          }
          const pay = existing.payments[0];
          res.json({
            orderId: existing.id,
            orderNumber: existing.orderNumber,
            razorpayOrderId: pay?.razorpayOrderId,
            amountPaise: existing.totalAmount * 100,
            currency: 'INR',
            razorpayKeyId: env.razorpayKeyId,
            deduplicated: true,
          });
          return;
        }
      }

      const quote = await buildCheckoutQuote(userId, addressId);
      if (!quote.address) {
        throw new CheckoutError('Delivery address is required.', 400, 'ADDRESS_REQUIRED');
      }

      const orderNumber = generateOrderNumber();
      const rzp = new Razorpay({
        key_id: env.razorpayKeyId,
        key_secret: env.razorpayKeySecret,
      });

      const rzpOrder = await rzp.orders.create({
        amount: quote.breakdown.totalAmount * 100,
        currency: 'INR',
        receipt: orderNumber,
        notes: {
          orderNumber,
          userId,
          pincode: quote.rate.pincode,
        },
      });

      const shippingSnapshot = JSON.stringify({
        recipientName: quote.address.recipientName,
        phone: quote.address.phone,
        addressLine1: quote.address.addressLine1,
        addressLine2: quote.address.addressLine2,
        landmark: quote.address.landmark,
        city: quote.address.city,
        district: quote.address.district,
        state: quote.address.state,
        pincode: quote.address.pincode,
      });

      // Online payment: create ORDER_PLACED + Payment INITIATED without reserving stock until verified
      const created = await prisma.order.create({
        data: {
          orderNumber,
          userId,
          idempotencyKey: effectiveKey ?? null,
          status: 'ORDER_PLACED',
          paymentMethod: 'RAZORPAY',
          paymentStatus: 'PENDING',
          subtotal: quote.breakdown.subtotal,
          discountAmount: quote.breakdown.discountAmount,
          deliveryCharge: quote.breakdown.deliveryCharge,
          taxAmount: quote.breakdown.taxAmount,
          totalAmount: quote.breakdown.totalAmount,
          shippingAddressJson: shippingSnapshot,
          deliveryPincode: quote.rate.pincode,
          expectedDeliveryDate: new Date(quote.breakdown.expectedDeliveryDate),
          items: {
            create: quote.lines.map((l) => ({
              productId: l.productId,
              variantId: l.variantId,
              productName: l.productName,
              variantLabel: l.variantLabel,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              lineTotal: l.lineTotal,
            })),
          },
          payments: {
            create: {
              method: 'RAZORPAY',
              status: 'INITIATED',
              amount: quote.breakdown.totalAmount,
              currency: 'INR',
              razorpayOrderId: rzpOrder.id,
            },
          },
        },
      });

      res.status(201).json({
        orderId: created.id,
        orderNumber: created.orderNumber,
        razorpayOrderId: rzpOrder.id,
        amountPaise: quote.breakdown.totalAmount * 100,
        currency: 'INR',
        razorpayKeyId: env.razorpayKeyId,
      });
    } catch (err) {
      handleCheckoutError(err, res);
    }
  },
);

// POST /api/checkout/razorpay/verify
router.post(
  '/razorpay/verify',
  requireCustomerAuth,
  validateBody(verifyRazorpaySchema),
  async (req, res) => {
    try {
      if (!isRazorpayConfigured()) {
        res.status(503).json({ error: 'Razorpay credentials not configured.' });
        return;
      }

      const { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } =
        req.body as z.infer<typeof verifyRazorpaySchema>;

      const order = await prisma.order.findFirst({
        where: { id: orderId, userId: req.customer!.id },
        include: { payments: true },
      });

      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      const matchingPayment = order.payments.find(
        (p) => p.razorpayOrderId === razorpayOrderId,
      );
      if (!matchingPayment) {
        res.status(400).json({ error: 'Razorpay order ID does not match this order.' });
        return;
      }

      const isValid = verifyRazorpaySignature(
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
        env.razorpayKeySecret,
      );

      if (!isValid) {
        await prisma.$transaction(async (tx) => {
          await tx.payment.update({
            where: { id: matchingPayment.id },
            data: { status: 'FAILED', failureReason: 'Invalid Razorpay signature' },
          });
          await tx.order.update({
            where: { id: order.id },
            data: { paymentStatus: 'FAILED' },
          });
        });
        res.status(400).json({ error: 'Payment signature verification failed.' });
        return;
      }

      const result = await finalizeRazorpayPayment({
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
      });

      res.json({ order: result.order, alreadyProcessed: result.alreadyProcessed });
    } catch (err) {
      handleCheckoutError(err, res);
    }
  },
);

// POST /api/checkout/razorpay/failure
router.post(
  '/razorpay/failure',
  requireCustomerAuth,
  validateBody(failureRazorpaySchema),
  async (req, res) => {
    try {
      const { orderId, razorpayOrderId, reason } = req.body as z.infer<typeof failureRazorpaySchema>;
      const order = await prisma.order.findFirst({
        where: { id: orderId, userId: req.customer!.id },
        include: { payments: true },
      });
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      if (order.paymentStatus === 'PAID') {
        res.json({ order, message: 'Order already paid.' });
        return;
      }

      await prisma.$transaction(async (tx) => {
        const pay = razorpayOrderId
          ? order.payments.find((p) => p.razorpayOrderId === razorpayOrderId)
          : order.payments[0];
        if (pay && pay.status !== 'CAPTURED') {
          await tx.payment.update({
            where: { id: pay.id },
            data: {
              status: 'FAILED',
              failureReason: reason || 'Customer payment failed or cancelled',
            },
          });
        }
        await tx.order.update({
          where: { id: order.id },
          data: { paymentStatus: 'FAILED' },
        });
      });

      await notifyPaymentFailure(order.id, reason).catch((err) => {
        console.error('WhatsApp payment failure alert error:', err);
      });

      res.json({ message: 'Payment failure recorded without deducting stock.' });
    } catch (err) {
      handleCheckoutError(err, res);
    }
  },
);

// POST /api/checkout/razorpay/webhook (Verified via rawBody + RAZORPAY_WEBHOOK_SECRET)
router.post('/razorpay/webhook', async (req, res) => {
  try {
    if (!env.razorpayWebhookSecret) {
      res.status(503).json({ error: 'Razorpay webhook secret not configured.' });
      return;
    }

    const signature = req.header('x-razorpay-signature') || '';
    const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody;
    if (!rawBody) {
      res.status(400).json({ error: 'Missing raw webhook body.' });
      return;
    }

    const valid = verifyRazorpayWebhookSignature(
      rawBody,
      signature,
      env.razorpayWebhookSecret,
    );
    if (!valid) {
      res.status(400).json({ error: 'Invalid webhook signature.' });
      return;
    }

    const eventId = req.header('x-razorpay-event-id') || undefined;
    const payload = req.body as {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            error_description?: string;
          };
        };
      };
    };

    const payEntity = payload.payload?.payment?.entity;
    const rzpOrderId = payEntity?.order_id;
    const rzpPaymentId = payEntity?.id;

    if (payload.event === 'payment.captured' && rzpOrderId && rzpPaymentId) {
      await finalizeRazorpayPayment({
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        webhookEventId: eventId,
        rawPayloadJson: rawBody.toString('utf8'),
      });
    } else if (payload.event === 'payment.failed' && rzpOrderId) {
      const payment = await prisma.payment.findUnique({
        where: { razorpayOrderId: rzpOrderId },
      });
      if (payment && payment.status !== 'CAPTURED') {
        if (eventId) {
          const dup = await prisma.payment.findUnique({ where: { webhookEventId: eventId } });
          if (dup) {
            res.json({ status: 'ok', duplicate: true });
            return;
          }
        }
        await prisma.$transaction(async (tx) => {
          await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: 'FAILED',
              failureReason: payEntity?.error_description || 'Razorpay webhook payment.failed',
              ...(eventId ? { webhookEventId: eventId } : {}),
              rawPayloadJson: rawBody.toString('utf8'),
            },
          });
          await tx.order.update({
            where: { id: payment.orderId },
            data: { paymentStatus: 'FAILED' },
          });
        });
        await notifyPaymentFailure(
          payment.orderId,
          payEntity?.error_description || 'Razorpay webhook payment.failed',
        ).catch((err) => {
          console.error('WhatsApp webhook payment failure dispatch failed:', err);
        });
      }
    }

    res.json({ status: 'ok' });
  } catch (err) {
    handleCheckoutError(err, res);
  }
});

export default router;
