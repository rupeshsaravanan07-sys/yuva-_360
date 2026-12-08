import express, { Router } from 'express';
import Razorpay from 'razorpay';
import { z } from 'zod';
import {
  env,
  getRazorpayMode,
  getRazorpayWebhookSecret,
  isRazorpayConfigured,
} from '../config/env';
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
  validatePinRate,
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature,
} from '../services/checkoutService';
import { notifyOrderConfirmation, notifyPaymentFailure } from '../services/whatsappService';

const router = Router();

export type RazorpayOrderCreator = (params: {
  amountPaise: number;
  currency: 'INR';
  receipt: string;
  notes: Record<string, string>;
}) => Promise<{ id: string }>;

let customOrderCreator: RazorpayOrderCreator | undefined;

export function setRazorpayOrderCreator(fn?: RazorpayOrderCreator) {
  customOrderCreator = fn;
}

async function createRazorpayOrder(params: {
  amountPaise: number;
  currency: 'INR';
  receipt: string;
  notes: Record<string, string>;
}): Promise<{ id: string }> {
  if (customOrderCreator) {
    return customOrderCreator(params);
  }
  const rzp = new Razorpay({
    key_id: env.razorpayKeyId,
    key_secret: env.razorpayKeySecret,
  });
  const created = (await rzp.orders.create({
    amount: params.amountPaise,
    currency: params.currency,
    receipt: params.receipt,
    notes: params.notes,
  })) as { id: string };
  return { id: created.id };
}

function assertRazorpayReady(res: express.Response): boolean {
  if (!isRazorpayConfigured()) {
    res.status(503).json({
      error: 'Razorpay is unavailable because its mode or credentials are invalid.',
      code: 'RAZORPAY_CONFIGURATION_INVALID',
    });
    return false;
  }
  return true;
}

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
  outcome: z.enum(['FAILED', 'CANCELLED']).default('FAILED'),
});

const retryRazorpaySchema = z.object({
  orderId: z.string().min(1),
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
  const configured = isRazorpayConfigured();
  const mode = getRazorpayMode();
  res.json({
    razorpayConfigured: configured,
    razorpayMode: configured ? mode : 'unconfigured',
    razorpayKeyId: configured ? env.razorpayKeyId : null,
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
        if (existing.paymentMethod !== 'COD') {
          res.status(409).json({
            error: 'This checkout session was already used for an online payment. Please start a fresh COD confirmation.',
            code: 'IDEMPOTENCY_KEY_CONFLICT',
          });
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
      if (!assertRazorpayReady(res)) return;
      const razorpayMode = getRazorpayMode()!;

      const userId = req.customer!.id;
      const { addressId, idempotencyKey } = req.body as z.infer<typeof placeOrderSchema>;
      const headerKey = req.header('Idempotency-Key')?.trim();
      const effectiveKey = idempotencyKey || headerKey || undefined;

      const quote = await buildCheckoutQuote(userId, addressId);
      if (!quote.address) {
        throw new CheckoutError('Delivery address is required.', 400, 'ADDRESS_REQUIRED');
      }

      if (effectiveKey) {
        const existing = await prisma.order.findUnique({
          where: { idempotencyKey: effectiveKey },
          include: { payments: { orderBy: { createdAt: 'desc' } } },
        });
        if (existing) {
          if (existing.userId !== userId) {
            res.status(403).json({ error: 'Invalid idempotency key for this user.' });
            return;
          }
          if (existing.paymentMethod !== 'RAZORPAY') {
            res.status(409).json({
              error: 'Idempotency key already used for a COD order.',
              code: 'IDEMPOTENCY_KEY_CONFLICT',
            });
            return;
          }
          if (existing.paymentStatus === 'PAID') {
            res.status(409).json({
              error: 'This order has already been paid.',
              code: 'ORDER_ALREADY_PAID',
            });
            return;
          }
          if (existing.status === 'CANCELLED') {
            res.status(409).json({
              error: 'This order was cancelled.',
              code: 'ORDER_CANCELLED',
            });
            return;
          }
          const activePay = existing.payments.find(
            (p) =>
              p.status === 'INITIATED' &&
              p.razorpayOrderId &&
              p.razorpayMode === razorpayMode,
          );
          if (
            existing.paymentStatus === 'PENDING' &&
            activePay?.razorpayOrderId &&
            existing.totalAmount === quote.breakdown.totalAmount &&
            existing.deliveryPincode === quote.rate.pincode
          ) {
            res.json({
              orderId: existing.id,
              orderNumber: existing.orderNumber,
              razorpayOrderId: activePay.razorpayOrderId,
              amountPaise: existing.totalAmount * 100,
              currency: 'INR',
              razorpayKeyId: env.razorpayKeyId,
              deduplicated: true,
            });
            return;
          }
          res.status(409).json({
            error: 'Previous payment attempt was not completed. Please retry payment on the existing order or refresh checkout.',
            code: 'RETRY_REQUIRED',
            orderId: existing.id,
          });
          return;
        }
      }

      const orderNumber = generateOrderNumber();
      const rzpOrder = await createRazorpayOrder({
        amountPaise: quote.breakdown.totalAmount * 100,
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
              razorpayMode,
              status: 'INITIATED',
              amount: quote.breakdown.totalAmount,
              currency: 'INR',
              razorpayOrderId: rzpOrder.id,
            },
          },
        },
      });

      console.info(
        `[Razorpay] Order created: orderNumber=${created.orderNumber} rzpOrder=${rzpOrder.id} amountINR=${created.totalAmount}`,
      );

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

// POST /api/checkout/razorpay/retry (Create a fresh Razorpay payment attempt on an unpaid order)
router.post(
  '/razorpay/retry',
  requireCustomerAuth,
  validateBody(retryRazorpaySchema),
  async (req, res) => {
    try {
      if (!assertRazorpayReady(res)) return;
      const razorpayMode = getRazorpayMode()!;

      const userId = req.customer!.id;
      const { orderId } = req.body as z.infer<typeof retryRazorpaySchema>;

      const order = await prisma.order.findFirst({
        where: { id: orderId, userId },
        include: {
          items: true,
          payments: { orderBy: { createdAt: 'desc' } },
        },
      });

      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      if (order.paymentMethod !== 'RAZORPAY') {
        res.status(400).json({ error: 'Only Razorpay orders can be retried online.' });
        return;
      }
      if (order.paymentStatus === 'PAID') {
        res.status(409).json({ error: 'This order is already paid.', code: 'ORDER_ALREADY_PAID' });
        return;
      }
      if (order.status === 'CANCELLED') {
        res.status(409).json({
          error: 'Cancelled orders cannot be retried.',
          code: 'ORDER_CANCELLED',
        });
        return;
      }

      await validatePinRate(order.deliveryPincode);

      for (const item of order.items) {
        const inv = await prisma.inventory.findFirst({
          where: { productId: item.productId, variantId: item.variantId },
        });
        const available = inv ? Math.max(0, inv.currentStock - inv.reservedStock) : 0;
        if (available < item.quantity) {
          throw new CheckoutError(
            `Insufficient stock for ${item.productName}. Only ${available} unit(s) available.`,
            409,
            'INSUFFICIENT_STOCK',
          );
        }
      }

      const attemptNumber = order.payments.length + 1;
      const receipt = `${order.orderNumber}-R${attemptNumber}`.slice(0, 40);
      const rzpOrder = await createRazorpayOrder({
        amountPaise: order.totalAmount * 100,
        currency: 'INR',
        receipt,
        notes: {
          orderNumber: order.orderNumber,
          orderId: order.id,
          userId,
          attempt: String(attemptNumber),
        },
      });

      await prisma.$transaction(async (tx) => {
        await tx.payment.updateMany({
          where: { orderId: order.id, status: 'INITIATED' },
          data: {
            status: 'CANCELLED',
            failureReason: 'Superseded by new Razorpay payment retry',
          },
        });
        await tx.payment.create({
          data: {
            orderId: order.id,
            method: 'RAZORPAY',
            razorpayMode,
            status: 'INITIATED',
            amount: order.totalAmount,
            currency: 'INR',
            razorpayOrderId: rzpOrder.id,
          },
        });
        await tx.order.update({
          where: { id: order.id },
          data: { paymentStatus: 'PENDING' },
        });
      });

      console.info(
        `[Razorpay] Retry order created: orderNumber=${order.orderNumber} rzpOrder=${rzpOrder.id} attempt=${attemptNumber}`,
      );

      res.status(201).json({
        orderId: order.id,
        orderNumber: order.orderNumber,
        razorpayOrderId: rzpOrder.id,
        amountPaise: order.totalAmount * 100,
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
      if (!assertRazorpayReady(res)) return;
      const razorpayMode = getRazorpayMode()!;

      const { orderId, razorpayOrderId, razorpayPaymentId, razorpaySignature } =
        req.body as z.infer<typeof verifyRazorpaySchema>;

      const order = await prisma.order.findFirst({
        where: { id: orderId, userId: req.customer!.id },
        include: { payments: true, items: true, invoice: true },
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
      if (matchingPayment.razorpayMode !== razorpayMode) {
        res.status(409).json({
          error: 'This payment was created in a different Razorpay mode.',
          code: 'RAZORPAY_MODE_MISMATCH',
        });
        return;
      }

      // Never downgrade an already paid order or captured payment
      if (order.paymentStatus === 'PAID' || matchingPayment.status === 'CAPTURED') {
        if (matchingPayment.razorpayPaymentId === razorpayPaymentId) {
          res.json({ order, alreadyProcessed: true });
          return;
        }
        res.status(409).json({
          error: 'Order payment has already been captured.',
          code: 'ORDER_ALREADY_PAID',
        });
        return;
      }

      const isValid = verifyRazorpaySignature(
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
        env.razorpayKeySecret,
      );

      if (!isValid) {
        console.warn(
          `[Razorpay] Invalid payment signature rejected: order=${order.orderNumber} rzpOrder=${razorpayOrderId}`,
        );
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
        expectedMode: razorpayMode,
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
      });

      console.info(
        `[Razorpay] Payment verified: order=${result.order.orderNumber} rzpOrder=${razorpayOrderId} alreadyProcessed=${result.alreadyProcessed}`,
      );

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
      const { orderId, razorpayOrderId, reason, outcome } = req.body as z.infer<
        typeof failureRazorpaySchema
      >;
      const order = await prisma.order.findFirst({
        where: { id: orderId, userId: req.customer!.id },
        include: { payments: { orderBy: { createdAt: 'desc' } } },
      });
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      if (order.paymentStatus === 'PAID') {
        res.json({ order, message: 'Order already paid.' });
        return;
      }

      const pay = razorpayOrderId
        ? order.payments.find((p) => p.razorpayOrderId === razorpayOrderId)
        : order.payments[0];
      if (razorpayOrderId && !pay) {
        res.status(400).json({ error: 'Razorpay order ID does not match this order.' });
        return;
      }
      if (pay && pay.razorpayMode !== getRazorpayMode()) {
        res.status(409).json({
          error: 'This payment was created in a different Razorpay mode.',
          code: 'RAZORPAY_MODE_MISMATCH',
        });
        return;
      }

      if (pay && pay.status === 'CAPTURED') {
        res.json({ order, message: 'Payment already captured.' });
        return;
      }

      const defaultReason =
        outcome === 'CANCELLED'
          ? 'Customer closed Razorpay checkout window'
          : 'Customer payment failed at gateway';

      const failureReason = reason || defaultReason;
      const shouldNotify = await prisma.$transaction(async (tx) => {
        if (!pay) return false;
        const updated = await tx.payment.updateMany({
          where: {
            id: pay.id,
            status: { notIn: ['CAPTURED', 'FAILED', 'CANCELLED'] },
            razorpayMode: pay.razorpayMode,
          },
          data: { status: outcome, failureReason },
        });
        if (updated.count === 0) return false;

        const activePayments = await tx.payment.count({
          where: { orderId: order.id, status: 'INITIATED' },
        });
        if (activePayments > 0) return false;
        const updatedOrder = await tx.order.updateMany({
          where: { id: order.id, paymentStatus: { not: 'PAID' } },
          data: { paymentStatus: outcome },
        });
        return updatedOrder.count === 1 && outcome === 'FAILED';
      });

      console.info(
        `[Razorpay] Payment ${outcome.toLowerCase()}: order=${order.orderNumber} rzpOrder=${pay?.razorpayOrderId ?? 'n/a'} (stock not reserved)`,
      );

      if (shouldNotify) {
        await notifyPaymentFailure(order.id, failureReason).catch((err) => {
          console.error('WhatsApp payment failure alert error:', err);
        });
      }

      res.json({
        message:
          outcome === 'CANCELLED'
            ? 'Payment cancelled. Stock was not deducted.'
            : 'Payment failure recorded without deducting stock.',
        paymentStatus: outcome,
      });
    } catch (err) {
      handleCheckoutError(err, res);
    }
  },
);

// POST /api/checkout/razorpay/webhook (Verified via rawBody + RAZORPAY_WEBHOOK_SECRET)
router.post('/razorpay/webhook', async (req, res) => {
  try {
    const mode = getRazorpayMode();
    const webhookSecret = getRazorpayWebhookSecret();
    if (!isRazorpayConfigured() || !mode || !webhookSecret) {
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
      webhookSecret,
    );
    if (!valid) {
      console.warn('[Razorpay] Invalid webhook signature rejected.');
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
            amount?: number;
            currency?: string;
            error_description?: string;
          };
        };
        order?: {
          entity?: {
            id?: string;
          };
        };
      };
    };

    const payEntity = payload.payload?.payment?.entity;
    const rzpOrderId = payEntity?.order_id || payload.payload?.order?.entity?.id;
    const rzpPaymentId = payEntity?.id;
    const eventOrderId = payload.payload?.order?.entity?.id;

    if (
      (payload.event === 'payment.captured' || payload.event === 'order.paid') &&
      rzpOrderId &&
      rzpPaymentId
    ) {
      if (
        typeof payEntity?.amount !== 'number' ||
        !Number.isSafeInteger(payEntity.amount) ||
        typeof payEntity.currency !== 'string'
      ) {
        res.status(400).json({ error: 'Captured payment amount or currency is missing.' });
        return;
      }
      if (eventOrderId && payEntity.order_id && eventOrderId !== payEntity.order_id) {
        res.status(400).json({ error: 'Razorpay order entities do not match.' });
        return;
      }
      const result = await finalizeRazorpayPayment({
        expectedMode: mode,
        razorpayOrderId: rzpOrderId,
        razorpayPaymentId: rzpPaymentId,
        webhookEventId: eventId,
        webhookEventType: payload.event,
        paidAmountPaise: payEntity?.amount,
        paidCurrency: payEntity?.currency,
      });
      console.info(
        `[Razorpay] Webhook ${payload.event} processed: order=${result.order.orderNumber} alreadyProcessed=${result.alreadyProcessed}`,
      );
    } else if (payload.event === 'payment.failed' && rzpOrderId) {
      const payment = await prisma.payment.findUnique({
        where: { razorpayOrderId: rzpOrderId },
        include: {
          order: { select: { id: true, orderNumber: true, paymentStatus: true } },
        },
      });
      if (payment && payment.razorpayMode === mode) {
        const failureReason =
          payEntity?.error_description || 'Razorpay webhook payment.failed';
        const result = await prisma.$transaction(async (tx) => {
          if (eventId) {
            const eventClaim = await tx.razorpayWebhookEvent.createMany({
              data: [
                {
                  id: eventId,
                  eventType: 'payment.failed',
                  orderId: payment.orderId,
                },
              ],
              skipDuplicates: true,
            });
            if (eventClaim.count === 0) return { duplicate: true, notify: false };
          }

          const current = await tx.payment.findUniqueOrThrow({
            where: { id: payment.id },
            include: { order: { select: { paymentStatus: true } } },
          });
          if (
            current.razorpayMode !== mode ||
            current.status === 'CAPTURED' ||
            current.order.paymentStatus === 'PAID'
          ) {
            return { duplicate: false, notify: false };
          }

          const updated = await tx.payment.updateMany({
            where: {
              id: current.id,
              status: { notIn: ['FAILED', 'CAPTURED'] },
              razorpayMode: mode,
            },
            data: { status: 'FAILED', failureReason },
          });
          if (updated.count === 0) return { duplicate: false, notify: false };

          const activePayments = await tx.payment.count({
            where: { orderId: payment.orderId, status: 'INITIATED' },
          });
          let notify = false;
          if (activePayments === 0) {
            const failedOrder = await tx.order.updateMany({
              where: { id: payment.orderId, paymentStatus: { not: 'PAID' } },
              data: { paymentStatus: 'FAILED' },
            });
            notify = failedOrder.count === 1;
          }
          return { duplicate: false, notify };
        });

        if (result.duplicate) {
          res.json({ status: 'ok', duplicate: true });
          return;
        }
        console.info(
          `[Razorpay] Webhook payment.failed processed: order=${payment.order.orderNumber} rzpOrder=${rzpOrderId}`,
        );
        if (result.notify) {
          await notifyPaymentFailure(
            payment.orderId,
            failureReason,
          ).catch((err) => {
            console.error('WhatsApp webhook payment failure dispatch failed:', err);
          });
        }
      }
    }

    res.json({ status: 'ok' });
  } catch (err) {
    handleCheckoutError(err, res);
  }
});

export default router;
