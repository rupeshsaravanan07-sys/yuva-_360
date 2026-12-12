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
  calculateCodAdvanceSummary,
  finalizeRazorpayPayment,
  generateInvoiceNumber,
  generateOrderNumber,
  recordOrderStatusHistory,
  reserveInventoryAtomic,
  reserveRazorpayPaymentInventoryAtomic,
  releaseRazorpayPaymentInventoryAtomic,
  validatePinRate,
  verifyRazorpaySignature,
  verifyRazorpayWebhookSignature,
} from '../services/checkoutService';
import { notifyOrderConfirmation, notifyPaymentFailure } from '../services/notificationService';
import {
  getStorePaymentSettings,
  PaymentSettingsUnavailableError,
} from '../services/paymentSettingsService';

const router = Router();

export type RazorpayOrderCreator = (params: {
  amountPaise: number;
  currency: 'INR';
  receipt: string;
  notes: Record<string, string>;
}) => Promise<{ id: string }>;

export interface RazorpayPaymentSnapshot {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
}

export interface RazorpayPaymentGateway {
  fetch: (paymentId: string) => Promise<RazorpayPaymentSnapshot>;
  fetchOrderPayments: (orderId: string) => Promise<RazorpayPaymentSnapshot[]>;
  capture: (
    paymentId: string,
    amountPaise: number,
    currency: string,
  ) => Promise<RazorpayPaymentSnapshot>;
}

let customOrderCreator: RazorpayOrderCreator | undefined;
let customPaymentGateway: RazorpayPaymentGateway | undefined;
let customPaymentFinalizer: typeof finalizeRazorpayPayment | undefined;

export function setRazorpayOrderCreator(fn?: RazorpayOrderCreator) {
  customOrderCreator = fn;
}

export function setRazorpayPaymentGateway(gateway?: RazorpayPaymentGateway) {
  customPaymentGateway = gateway;
}

export function setRazorpayPaymentFinalizer(
  finalizer?: typeof finalizeRazorpayPayment,
) {
  customPaymentFinalizer = finalizer;
}

function getRazorpayPaymentGateway(): RazorpayPaymentGateway {
  if (customPaymentGateway) return customPaymentGateway;
  const rzp = new Razorpay({
    key_id: env.razorpayKeyId,
    key_secret: env.razorpayKeySecret,
  });
  return {
    fetch: async (paymentId) =>
      (await rzp.payments.fetch(paymentId)) as RazorpayPaymentSnapshot,
    fetchOrderPayments: async (orderId) => {
      const result = (await rzp.orders.fetchPayments(orderId)) as {
        items?: RazorpayPaymentSnapshot[];
      };
      return result.items ?? [];
    },
    capture: async (paymentId, amountPaise, currency) =>
      (await rzp.payments.capture(paymentId, amountPaise, currency)) as RazorpayPaymentSnapshot,
  };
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

const codOrderSchema = placeOrderSchema.extend({
  codAdvanceAcknowledged: z.boolean().optional(),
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
  razorpayPaymentId: z.string().min(1).optional(),
  reason: z.string().trim().max(300).optional(),
  outcome: z.enum(['FAILED', 'CANCELLED']).default('FAILED'),
});

const retryRazorpaySchema = z.object({
  orderId: z.string().min(1),
});

const reconcileRazorpaySchema = z.object({
  orderId: z.string().min(1),
});

function handleCheckoutError(err: unknown, res: express.Response) {
  if (err instanceof CheckoutError || err instanceof PaymentSettingsUnavailableError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  console.error('Checkout error:', err);
  res.status(500).json({ error: 'Checkout processing failed.' });
}

type TrackedRazorpayPayment = {
  id: string;
  orderId: string;
  razorpayOrderId: string | null;
  razorpayPaymentId?: string | null;
  razorpayMode: string;
  status: string;
  amount: number;
  currency: string;
  order: {
    id: string;
    orderNumber: string;
    paymentStatus: string;
    status?: string;
  };
};

type PaymentReconciliationResult =
  | { status: 'paid'; order: { id: string }; alreadyProcessed: boolean }
  | { status: 'failed'; message: string; duplicate?: boolean }
  | { status: 'pending'; message: string; providerStatus: string; reasonCode?: string };

function validateProviderPayment(
  payment: RazorpayPaymentSnapshot,
  tracked: Pick<TrackedRazorpayPayment, 'razorpayOrderId' | 'amount' | 'currency'>,
  expectedPaymentId: string,
) {
  if (
    payment.id !== expectedPaymentId ||
    payment.order_id !== tracked.razorpayOrderId ||
    !Number.isSafeInteger(payment.amount) ||
    payment.amount !== tracked.amount * 100 ||
    typeof payment.currency !== 'string' ||
    payment.currency.toUpperCase() !== tracked.currency.toUpperCase()
  ) {
    throw new CheckoutError(
      'Razorpay payment details do not match the server order.',
      400,
      'RAZORPAY_PAYMENT_MISMATCH',
    );
  }
}

async function markRazorpayPaymentFailed(
  payment: TrackedRazorpayPayment,
  paymentId: string,
  reason: string,
  webhookEvent?: { id: string; eventType: string },
) {
  return prisma.$transaction(async (tx) => {
    if (webhookEvent) {
      const eventClaim = await tx.razorpayWebhookEvent.createMany({
        data: [
          {
            id: webhookEvent.id,
            eventType: webhookEvent.eventType,
            orderId: payment.orderId,
          },
        ],
        skipDuplicates: true,
      });
      if (eventClaim.count === 0) return { duplicate: true, orderFailed: false };
    }

    const updated = await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: { notIn: ['CAPTURED', 'FAILED'] },
        razorpayMode: payment.razorpayMode,
      },
      data: { status: 'FAILED', razorpayPaymentId: paymentId, failureReason: reason },
    });
    if (updated.count === 0) return { duplicate: false, orderFailed: false };

    await releaseRazorpayPaymentInventoryAtomic(
      tx,
      payment.id,
      payment.orderId,
      `Razorpay payment ${paymentId} definitively failed`,
    );

    const activePayments = await tx.payment.count({
      where: {
        orderId: payment.orderId,
        status: { in: ['INITIATED', 'AUTHORIZED', 'CANCEL_PENDING', 'CAPTURE_PENDING'] },
      },
    });
    if (activePayments > 0) return { duplicate: false, orderFailed: false };

    const failedOrder = await tx.order.updateMany({
      where: { id: payment.orderId, paymentStatus: { not: 'PAID' } },
      data: { paymentStatus: 'FAILED' },
    });
    return { duplicate: false, orderFailed: failedOrder.count === 1 };
  });
}

async function reconcileRazorpayPayment(params: {
  payment: TrackedRazorpayPayment;
  paymentId: string;
  mode: 'test' | 'live';
  allowCapture: boolean;
  webhookEvent?: { id: string; eventType: string };
}): Promise<PaymentReconciliationResult> {
  const { payment, paymentId, mode, allowCapture, webhookEvent } = params;
  if (payment.razorpayMode !== mode || !payment.razorpayOrderId) {
    throw new CheckoutError(
      'This payment was created in a different Razorpay mode.',
      409,
      'RAZORPAY_MODE_MISMATCH',
    );
  }

  const gateway = getRazorpayPaymentGateway();
  let providerPayment: RazorpayPaymentSnapshot;
  try {
    providerPayment = await gateway.fetch(paymentId);
  } catch {
    console.warn('[Razorpay] Payment status fetch failed; payment state and stock were left unchanged.');
    return {
      status: 'pending',
      message: 'Razorpay status could not be confirmed. No payment state or stock was changed.',
      providerStatus: 'unresolved',
    };
  }
  validateProviderPayment(providerPayment, payment, paymentId);

  const nonRecoverableFinalizationCodes = new Set([
    'PAYMENT_NOT_FOUND',
    'RAZORPAY_MODE_MISMATCH',
    'ORDER_CANCELLED',
    'PAYMENT_NOT_RECOVERABLE',
    'PAYMENT_ALREADY_CAPTURED',
    'PAYMENT_ALREADY_FINALIZED',
    'AMOUNT_MISMATCH',
    'CURRENCY_MISMATCH',
  ]);

  const finalizeCapturedPayment = async (captured: RazorpayPaymentSnapshot) => {
    validateProviderPayment(captured, payment, paymentId);
    if (captured.status !== 'captured') {
      throw new CheckoutError(
        'Razorpay has not confirmed that this payment was captured.',
        409,
        'RAZORPAY_CAPTURE_NOT_CONFIRMED',
      );
    }
    if (
      payment.status === 'CAPTURED' &&
      payment.razorpayPaymentId &&
      payment.razorpayPaymentId !== paymentId
    ) {
      throw new CheckoutError(
        'Another payment has already been captured for this order.',
        409,
        'PAYMENT_ALREADY_CAPTURED',
      );
    }
    if (payment.order.status === 'CANCELLED') {
      throw new CheckoutError(
        'Cancelled orders cannot be finalized.',
        409,
        'ORDER_CANCELLED',
      );
    }
    if (['FAILED', 'CANCELLED'].includes(payment.status)) {
      throw new CheckoutError(
        'This payment attempt is no longer active and cannot be finalized.',
        409,
        'PAYMENT_NOT_RECOVERABLE',
      );
    }
    let result: Awaited<ReturnType<typeof finalizeRazorpayPayment>>;
    try {
      result = await (customPaymentFinalizer ?? finalizeRazorpayPayment)({
        expectedMode: mode,
        razorpayOrderId: payment.razorpayOrderId!,
        razorpayPaymentId: paymentId,
        webhookEventId: webhookEvent?.id,
        webhookEventType: webhookEvent?.eventType,
        paidAmountPaise: captured.amount,
        paidCurrency: captured.currency,
      });
    } catch (error) {
      if (error instanceof CheckoutError && nonRecoverableFinalizationCodes.has(error.code)) {
        throw error;
      }
      const errorCode =
        error instanceof CheckoutError
          ? error.code
          : error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code || 'UNKNOWN')
            : 'UNKNOWN';
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error('[Razorpay] Order finalization failed after confirmed capture:', {
        orderId: payment.orderId,
        orderNumber: payment.order.orderNumber,
        paymentRecordId: payment.id,
        razorpayPaymentId: paymentId,
        errorCode,
        errorMessage,
      });

      const isInsufficientStock =
        error instanceof CheckoutError && error.code === 'INSUFFICIENT_STOCK';
      await prisma.payment.updateMany({
        where: {
          id: payment.id,
          razorpayMode: mode,
          status: { in: ['INITIATED', 'AUTHORIZED', 'CAPTURE_PENDING', 'CANCEL_PENDING', 'CAPTURED'] },
          OR: [{ razorpayPaymentId: null }, { razorpayPaymentId: paymentId }],
          order: { status: { not: 'CANCELLED' } },
        },
        data: {
          status: 'CAPTURED',
          razorpayPaymentId: paymentId,
          failureReason: isInsufficientStock
            ? 'Razorpay confirmed capture, but stock is currently insufficient; replenish stock and reconcile.'
            : 'Razorpay confirmed capture; order finalization requires reconciliation.',
        },
      });
      if (isInsufficientStock) {
        return {
          status: 'pending' as const,
          message:
            'Razorpay captured this payment, but stock is currently unavailable. The captured payment is recorded and requires admin stock reconciliation.',
          providerStatus: 'captured',
          reasonCode: 'INSUFFICIENT_STOCK',
        };
      }
      return {
        status: 'pending' as const,
        message:
          'Razorpay captured this payment. Order finalization is pending reconciliation; do not retry payment.',
        providerStatus: 'captured',
        reasonCode: errorCode,
      };
    }
    return {
      status: 'paid' as const,
      order: result.order,
      alreadyProcessed: result.alreadyProcessed,
    };
  };

  if (providerPayment.status === 'captured') {
    return finalizeCapturedPayment(providerPayment);
  }
  if (providerPayment.status === 'failed') {
    const failed = await markRazorpayPaymentFailed(
      payment,
      paymentId,
      'Razorpay confirmed that the payment failed.',
      webhookEvent,
    );
    return {
      status: 'failed',
      duplicate: failed.duplicate,
      message: failed.duplicate
        ? 'This failed payment event was already processed.'
        : 'Razorpay confirmed that the payment failed.',
    };
  }
  if (providerPayment.status !== 'authorized') {
    return {
      status: 'pending',
      message: `Razorpay payment status is ${providerPayment.status}; awaiting capture confirmation.`,
      providerStatus: providerPayment.status,
    };
  }

  if (payment.order.status === 'CANCELLED' || payment.status === 'CANCEL_PENDING') {
    return {
      status: 'pending',
      message: 'Payment is authorized; cancellation is paused until payment is safely resolved.',
      providerStatus: 'authorized',
    };
  }

  if (!allowCapture) {
    await prisma.payment.updateMany({
      where: {
        id: payment.id,
        status: { in: ['INITIATED', 'CANCEL_PENDING'] },
        razorpayMode: mode,
      },
      data: { status: 'AUTHORIZED', razorpayPaymentId: paymentId },
    });
    return {
      status: 'pending',
      message: 'Payment is authorized but not captured yet.',
      providerStatus: 'authorized',
    };
  }

  let captureClaimed = false;
  try {
    await prisma.$transaction(async (tx) => {
      const claim = await tx.payment.updateMany({
        where: {
          id: payment.id,
          status: { in: ['INITIATED', 'AUTHORIZED'] },
          razorpayMode: mode,
          order: { status: { not: 'CANCELLED' }, paymentStatus: { not: 'PAID' } },
        },
        data: {
          status: 'CAPTURE_PENDING',
          razorpayPaymentId: paymentId,
        },
      });
      if (claim.count !== 1) return;

      await reserveRazorpayPaymentInventoryAtomic(
        tx,
        payment.id,
        payment.orderId,
        await tx.orderItem.findMany({
          where: { orderId: payment.orderId },
          select: {
            productId: true,
            variantId: true,
            quantity: true,
            productName: true,
          },
        }),
        `Razorpay payment ${paymentId} before capture`,
      );
      captureClaimed = true;
    });
  } catch (error) {
    if (error instanceof CheckoutError && error.code === 'INSUFFICIENT_STOCK') {
      await prisma.payment.updateMany({
        where: {
          id: payment.id,
          status: { in: ['INITIATED', 'AUTHORIZED'] },
          razorpayMode: mode,
        },
        data: {
          status: 'AUTHORIZED',
          razorpayPaymentId: paymentId,
          failureReason: 'Payment authorized, but stock reservation failed; capture was not requested.',
        },
      });
      return {
        status: 'pending',
        message: 'Payment is authorized, but stock is unavailable so capture was not requested.',
        providerStatus: 'authorized',
      };
    }
    throw error;
  }

  if (!captureClaimed) {
    const current = await prisma.payment.findUnique({
      where: { id: payment.id },
      include: { order: { select: { id: true, paymentStatus: true } } },
    });
    if (current?.status === 'CAPTURED' || current?.order.paymentStatus === 'PAID') {
      return {
        status: 'paid',
        order: { id: payment.orderId },
        alreadyProcessed: true,
      };
    }
    return {
      status: 'pending',
      message: 'Payment capture is already being processed; awaiting confirmation.',
      providerStatus: 'authorized',
    };
  }

  let capturedPayment: RazorpayPaymentSnapshot;
  try {
    capturedPayment = await gateway.capture(
      paymentId,
      payment.amount * 100,
      payment.currency,
    );
  } catch {
    try {
      capturedPayment = await gateway.fetch(paymentId);
      validateProviderPayment(capturedPayment, payment, paymentId);
    } catch {
      console.warn('[Razorpay] Post-capture status lookup failed; payment remains pending.');
      return {
        status: 'pending',
        message: 'Payment capture is awaiting confirmation from Razorpay.',
        providerStatus: 'unresolved',
      };
    }
  }

  validateProviderPayment(capturedPayment, payment, paymentId);
  if (capturedPayment.status === 'captured') {
    return finalizeCapturedPayment(capturedPayment);
  }
  if (capturedPayment.status === 'failed') {
    const failed = await markRazorpayPaymentFailed(
      payment,
      paymentId,
      'Razorpay confirmed that the payment failed.',
    );
    return {
      status: 'failed',
      duplicate: failed.duplicate,
      message: failed.duplicate
        ? 'This failed payment was already processed.'
        : 'Razorpay confirmed that the payment failed.',
    };
  }
  return {
    status: 'pending',
    message:
      capturedPayment.status === 'authorized'
        ? 'Payment remains authorized; capture confirmation is pending. Do not retry the payment.'
        : 'Payment capture is awaiting confirmation from Razorpay.',
    providerStatus: capturedPayment.status,
  };
}

export async function reconcileRazorpayOrderForAdmin(orderId: string): Promise<{
  outcome: 'CAPTURED' | 'AUTHORIZED' | 'PENDING' | 'FAILED' | 'UNRESOLVED';
  message: string;
  orderId: string;
  paymentId?: string;
  reasonCode?: string;
}> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      payments: {
        where: {
          method: 'RAZORPAY',
          status: { in: ['INITIATED', 'AUTHORIZED', 'CANCEL_PENDING', 'CAPTURE_PENDING', 'CAPTURED'] },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
  });
  if (!order) throw new CheckoutError('Order not found.', 404, 'ORDER_NOT_FOUND');
  if (order.paymentStatus === 'PAID') {
    return {
      outcome: 'CAPTURED',
      message: 'Order is already finalized as paid.',
      orderId: order.id,
    };
  }

  const payment = order.payments[0];
  if (!payment?.razorpayOrderId) {
    return {
      outcome: 'UNRESOLVED',
      message: 'No unresolved Razorpay payment attempt was found for this order.',
      orderId: order.id,
    };
  }
  const mode = getRazorpayMode();
  if (!mode || payment.razorpayMode !== mode) {
    throw new CheckoutError(
      'Payment was created in a different Razorpay mode.',
      409,
      'RAZORPAY_MODE_MISMATCH',
    );
  }

  let paymentId = payment.razorpayPaymentId;
  if (!paymentId) {
    try {
      const candidates = await getRazorpayPaymentGateway().fetchOrderPayments(
        payment.razorpayOrderId,
      );
      paymentId = candidates.find(
        (candidate) => candidate.order_id === payment.razorpayOrderId,
      )?.id ?? null;
    } catch {
      console.warn('[Razorpay] Payment lookup by order failed; payment state and stock were left unchanged.');
      return {
        outcome: 'UNRESOLVED',
        message: 'Razorpay could not resolve a payment ID. Local payment state was not changed.',
        orderId: order.id,
      };
    }
  }
  if (!paymentId) {
    return {
      outcome: 'UNRESOLVED',
      message: 'Razorpay has not returned a payment record. Local payment state was not changed.',
      orderId: order.id,
    };
  }

  const result = await reconcileRazorpayPayment({
    mode,
    payment: {
      ...payment,
      razorpayOrderId: payment.razorpayOrderId,
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        paymentStatus: order.paymentStatus,
        status: order.status,
      },
    },
    paymentId,
    allowCapture: false,
  });
  if (result.status === 'paid') {
    return {
      outcome: 'CAPTURED',
      message: result.alreadyProcessed
        ? 'Razorpay confirms capture; the order was already finalized.'
        : 'Razorpay confirms capture and the order is finalized.',
      orderId: order.id,
      paymentId,
    };
  }
  if (result.status === 'failed') {
    return { outcome: 'FAILED', message: result.message, orderId: order.id, paymentId };
  }
  const outcome =
    result.providerStatus === 'captured'
      ? 'CAPTURED'
      : result.providerStatus === 'authorized'
        ? 'AUTHORIZED'
        : result.providerStatus === 'unresolved'
          ? 'UNRESOLVED'
          : 'PENDING';
  const message =
    payment.status === 'CAPTURE_PENDING' && result.providerStatus === 'authorized'
      ? 'Razorpay reports authorized while a previous capture request remains unresolved. No retry was issued and reserved stock was retained. Escalate for provider confirmation, then reconcile again.'
      : result.message;
  return {
    outcome,
    message,
    orderId: order.id,
    paymentId,
    ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
  };
}

export async function resolveRazorpayCancellation(
  orderId: string,
): Promise<{ status: 'clear' | 'paid' | 'pending'; message?: string }> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { payments: { orderBy: { createdAt: 'desc' } } },
  });
  if (!order) return { status: 'clear' };
  if (order.paymentStatus === 'PAID') return { status: 'paid' };

  for (const payment of order.payments) {
    if (payment.method !== 'RAZORPAY' || ['FAILED', 'CANCELLED'].includes(payment.status)) {
      continue;
    }
    if (payment.status === 'CAPTURED') return { status: 'paid' };
    if (!payment.razorpayOrderId || payment.razorpayMode !== getRazorpayMode()) {
      return {
        status: 'pending',
        message: 'A Razorpay payment is unresolved and cannot be safely cancelled yet.',
      };
    }

    if (payment.status !== 'CAPTURE_PENDING') {
      const cancelClaim = await prisma.payment.updateMany({
        where: {
          id: payment.id,
          status: { in: ['INITIATED', 'AUTHORIZED'] },
          razorpayMode: payment.razorpayMode,
        },
        data: { status: 'CANCEL_PENDING' },
      });
      if (cancelClaim.count !== 1) {
        const current = await prisma.payment.findUnique({
          where: { id: payment.id },
          select: { status: true },
        });
        if (current?.status !== 'CANCEL_PENDING') {
          return {
            status: 'pending',
            message: 'Payment is being captured or reconciled; cancellation is paused.',
          };
        }
      }
    }

    const gateway = getRazorpayPaymentGateway();
    let providerPayments: RazorpayPaymentSnapshot[];
    if (payment.razorpayPaymentId) {
      const providerPayment = await gateway.fetch(payment.razorpayPaymentId);
      providerPayments = [providerPayment];
    } else {
      providerPayments = await gateway.fetchOrderPayments(payment.razorpayOrderId);
    }

    const providerPayment = providerPayments.find(
      (candidate) => candidate.order_id === payment.razorpayOrderId,
    );
    if (!providerPayment) {
      const current = await prisma.payment.findUnique({
        where: { id: payment.id },
        select: { status: true },
      });
      if (current?.status !== 'CANCEL_PENDING') {
        return {
          status: 'pending',
          message: 'Payment status is still being confirmed by Razorpay.',
        };
      }
      await prisma.payment.updateMany({
        where: { id: payment.id, status: 'CANCEL_PENDING' },
        data: {
          status: 'CANCELLED',
          failureReason: 'No payment was created at Razorpay before cancellation.',
        },
      });
      continue;
    }

    validateProviderPayment(providerPayment, payment, providerPayment.id);
    const result = await reconcileRazorpayPayment({
      mode: getRazorpayMode()!,
      payment: {
        ...payment,
        razorpayOrderId: payment.razorpayOrderId,
        order: {
          id: order.id,
          orderNumber: order.orderNumber,
          paymentStatus: order.paymentStatus,
          status: order.status,
        },
      },
      paymentId: providerPayment.id,
      allowCapture: false,
    });

    if (result.status === 'paid') return { status: 'paid' };
    if (result.status === 'pending') {
      if (providerPayment.status === 'authorized' && payment.status !== 'CAPTURE_PENDING') {
        await prisma.payment.updateMany({
          where: { id: payment.id, status: 'CANCEL_PENDING' },
          data: { status: 'AUTHORIZED', razorpayPaymentId: providerPayment.id },
        });
      }
      return { status: 'pending', message: result.message };
    }
  }

  return { status: 'clear' };
}

// GET /api/checkout/config (public capability check — exposes only public keyId and saved COD state, never secrets)
router.get('/config', async (_req, res) => {
  try {
    const paymentSettings = await getStorePaymentSettings();
    const configured = isRazorpayConfigured();
    const mode = getRazorpayMode();
    res.json({
      razorpayConfigured: configured,
      razorpayMode: configured ? mode : 'unconfigured',
      razorpayKeyId: configured ? env.razorpayKeyId : null,
      codEnabled: paymentSettings.codEnabled,
    });
  } catch (err) {
    handleCheckoutError(err, res);
  }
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
router.post('/cod', requireCustomerAuth, validateBody(codOrderSchema), async (req, res) => {
  try {
    const userId = req.customer!.id;
    const {
      addressId,
      idempotencyKey,
      codAdvanceAcknowledged,
    } = req.body as z.infer<typeof codOrderSchema>;
    if (codAdvanceAcknowledged !== true) {
      throw new CheckoutError(
        'Cash on Delivery requires acknowledging the 30% advance payment policy before placing your order.',
        400,
        'COD_ADVANCE_ACKNOWLEDGEMENT_REQUIRED',
      );
    }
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

    const paymentSettings = await getStorePaymentSettings();
    if (!paymentSettings.codEnabled) {
      throw new CheckoutError(
        'Cash on Delivery is currently disabled by the store administrator. Please complete payment online via Razorpay.',
        409,
        'COD_DISABLED',
      );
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
    const codAdvance = calculateCodAdvanceSummary(quote.breakdown.totalAmount);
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

      await recordOrderStatusHistory(tx, {
        orderId: created.id,
        previousStatus: null,
        newStatus: 'ORDER_PLACED',
        changedByRole: 'CUSTOMER',
        note: `Order placed via Cash on Delivery — 30% advance requirement (₹${codAdvance.advanceAmount} of ₹${codAdvance.totalAmount}) acknowledged; pending manual WhatsApp arrangement`,
      });

      // Clear customer cart
      const cart = await tx.cart.findUnique({ where: { userId } });
      if (cart) {
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      }

      return created;
    });

    await notifyOrderConfirmation(order.id).catch((err) => {
      console.error('Email COD confirmation dispatch failed:', err);
    });

    res.status(201).json({
      order,
      codAdvance: {
        ...codAdvance,
        collectionMethod: 'MANUAL_WHATSAPP',
        status: 'PENDING_OWNER_CONTACT',
      },
    });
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
              ['INITIATED', 'AUTHORIZED', 'CAPTURE_PENDING', 'CAPTURED'].includes(p.status) &&
              p.razorpayOrderId &&
              p.razorpayMode === razorpayMode,
          );
          if (activePay && activePay.status === 'CAPTURED') {
            res.status(409).json({
              error: 'Payment has already been captured for this order. Check payment status to confirm order finalization.',
              code: 'PAYMENT_ALREADY_CAPTURED',
              orderId: existing.id,
            });
            return;
          }
          if (activePay && activePay.status !== 'INITIATED') {
            res.status(409).json({
              error: 'Payment authorization or capture is still being confirmed. Please wait before retrying.',
              code: 'PAYMENT_CAPTURE_PENDING',
              orderId: existing.id,
            });
            return;
          }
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
          statusHistory: {
            create: {
              previousStatus: null,
              newStatus: 'ORDER_PLACED',
              changedByRole: 'CUSTOMER',
              note: 'Order created awaiting Razorpay payment',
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
      if (order.payments.some((p) => p.status === 'CAPTURED')) {
        res.status(409).json({
          error:
            'Payment has already been captured for this order. Check payment status to confirm order finalization instead of retrying.',
          code: 'PAYMENT_ALREADY_CAPTURED',
        });
        return;
      }
      if (order.payments.some((p) => ['AUTHORIZED', 'CAPTURE_PENDING'].includes(p.status))) {
        res.status(409).json({
          error: 'An earlier payment is authorized or awaiting capture. Please wait for confirmation before retrying.',
          code: 'PAYMENT_CAPTURE_PENDING',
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
        const orderClaim = await tx.order.updateMany({
          where: {
            id: order.id,
            status: { not: 'CANCELLED' },
            paymentStatus: { not: 'PAID' },
          },
          data: { paymentStatus: 'PENDING' },
        });
        if (orderClaim.count !== 1) {
          throw new CheckoutError(
            'Order payment or cancellation state changed. Refresh checkout before retrying.',
            409,
            'ORDER_STATE_CHANGED',
          );
        }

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

router.post(
  '/razorpay/reconcile',
  requireCustomerAuth,
  validateBody(reconcileRazorpaySchema),
  async (req, res) => {
    try {
      if (!assertRazorpayReady(res)) return;
      const order = await prisma.order.findFirst({
        where: { id: req.body.orderId, userId: req.customer!.id },
        include: {
          payments: {
            where: {
              method: 'RAZORPAY',
              status: { in: ['INITIATED', 'AUTHORIZED', 'CANCEL_PENDING', 'CAPTURE_PENDING', 'CAPTURED'] },
            },
            orderBy: { createdAt: 'desc' },
          },
        },
      });
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      if (order.paymentStatus === 'PAID') {
        res.json({ paymentStatus: 'PAID', order: { id: order.id } });
        return;
      }
      const payment = order.payments[0];
      if (!payment?.razorpayOrderId || payment.razorpayMode !== getRazorpayMode()) {
        res.status(409).json({
          error: 'No recoverable Razorpay payment attempt was found for this order.',
          code: 'PAYMENT_NOT_RECOVERABLE',
        });
        return;
      }

      const gateway = getRazorpayPaymentGateway();
      const providerPayment = payment.razorpayPaymentId
        ? await gateway.fetch(payment.razorpayPaymentId)
        : (await gateway.fetchOrderPayments(payment.razorpayOrderId)).find(
            (candidate) => candidate.order_id === payment.razorpayOrderId,
          );
      if (!providerPayment) {
        res.status(202).json({
          paymentStatus: 'PENDING',
          message: 'Razorpay has not returned a payment record yet. Check again later.',
        });
        return;
      }
      validateProviderPayment(providerPayment, payment, providerPayment.id);

      const result = await reconcileRazorpayPayment({
        mode: getRazorpayMode()!,
        payment: {
          ...payment,
          razorpayOrderId: payment.razorpayOrderId,
          order: {
            id: order.id,
            orderNumber: order.orderNumber,
            paymentStatus: order.paymentStatus,
            status: order.status,
          },
        },
        paymentId: providerPayment.id,
        allowCapture: true,
      });

      if (result.status === 'paid') {
        res.json({ paymentStatus: 'PAID', order: result.order });
      } else if (result.status === 'failed') {
        res.status(402).json({ paymentStatus: 'FAILED', error: result.message });
      } else {
        res.status(202).json({
          paymentStatus: 'PENDING',
          message: result.message,
          ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
        });
      }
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

      // Only return alreadyProcessed early when the Order itself is already finalized as PAID
      if (order.paymentStatus === 'PAID') {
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

      if (
        matchingPayment.status === 'CAPTURED' &&
        matchingPayment.razorpayPaymentId &&
        matchingPayment.razorpayPaymentId !== razorpayPaymentId
      ) {
        res.status(409).json({
          error: 'Another payment has already been captured for this order.',
          code: 'PAYMENT_ALREADY_CAPTURED',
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
        res.status(400).json({ error: 'Payment signature verification failed.' });
        return;
      }

      const result = await reconcileRazorpayPayment({
        mode: razorpayMode,
        payment: {
          ...matchingPayment,
          razorpayOrderId: matchingPayment.razorpayOrderId,
          order: {
            id: order.id,
            orderNumber: order.orderNumber,
            paymentStatus: order.paymentStatus,
            status: order.status,
          },
        },
        paymentId: razorpayPaymentId,
        allowCapture: true,
      });

      if (result.status === 'paid') {
        res.json({
          order: result.order,
          paymentStatus: 'PAID',
          alreadyProcessed: result.alreadyProcessed,
        });
      } else if (result.status === 'failed') {
        res.status(402).json({ error: result.message, paymentStatus: 'FAILED' });
      } else {
        res.status(202).json({
          message: result.message,
          paymentStatus: 'PENDING',
          ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
        });
      }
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
      const { orderId, razorpayOrderId, razorpayPaymentId, reason, outcome } = req.body as z.infer<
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

      if (outcome === 'CANCELLED') {
        const resolution = await resolveRazorpayCancellation(order.id);
        if (resolution.status === 'paid') {
          res.status(409).json({
            order,
            paymentStatus: 'PAID',
            error: 'Razorpay has confirmed capture. The order cannot be cancelled here.',
          });
          return;
        }
        if (resolution.status === 'pending') {
          res.status(202).json({
            message: resolution.message || 'Payment status is still being confirmed.',
            paymentStatus: 'PENDING',
          });
          return;
        }
      }

      if (pay && pay.status === 'CAPTURED') {
        res.json({ order, message: 'Payment already captured.' });
        return;
      }

      if (outcome === 'FAILED') {
        if (!pay || !razorpayPaymentId) {
          res.status(202).json({
            message: 'Waiting for Razorpay to confirm the payment result.',
            paymentStatus: 'PENDING',
          });
          return;
        }

        const result = await reconcileRazorpayPayment({
          mode: getRazorpayMode()!,
          payment: {
            ...pay,
            razorpayOrderId: pay.razorpayOrderId,
            order: {
              id: order.id,
              orderNumber: order.orderNumber,
              paymentStatus: order.paymentStatus,
              status: order.status,
            },
          },
          paymentId: razorpayPaymentId,
          allowCapture: true,
        });
        if (result.status === 'paid') {
          res.json({
            order: result.order,
            message: 'Razorpay confirmed payment capture.',
            paymentStatus: 'PAID',
          });
        } else if (result.status === 'failed') {
          notifyPaymentFailure(order.id, result.message).catch((err) => {
            console.error('Email payment failure dispatch failed:', err);
          });
          res.status(402).json({ error: result.message, paymentStatus: 'FAILED' });
        } else {
          res.status(202).json({ message: result.message, paymentStatus: 'PENDING' });
        }
        return;
      }

      if (pay && ['AUTHORIZED', 'CAPTURE_PENDING'].includes(pay.status)) {
        res.status(202).json({
          message: 'Payment is authorized or being captured; awaiting confirmation.',
          paymentStatus: 'PENDING',
        });
        return;
      }

      const failureReason = reason || 'Customer closed Razorpay checkout window';
      await prisma.$transaction(async (tx) => {
        if (!pay) return false;
        const updated = await tx.payment.updateMany({
          where: {
            id: pay.id,
            status: { notIn: ['CAPTURED', 'FAILED', 'CANCELLED'] },
            razorpayMode: pay.razorpayMode,
          },
          data: { status: 'CANCELLED', failureReason },
        });
        if (updated.count === 0) return false;

        const activePayments = await tx.payment.count({
          where: {
            orderId: order.id,
            status: { in: ['INITIATED', 'AUTHORIZED', 'CAPTURE_PENDING'] },
          },
        });
        if (activePayments > 0) return false;
        const updatedOrder = await tx.order.updateMany({
          where: {
            id: order.id,
            paymentStatus: { not: 'PAID' },
            ...(outcome === 'CANCELLED' ? { status: order.status } : {}),
          },
          data: { paymentStatus: 'CANCELLED' },
        });
        if (updatedOrder.count === 0) return false;
        return updatedOrder.count === 1;
      });

      console.info(
        `[Razorpay] Payment ${outcome.toLowerCase()}: order=${order.orderNumber} rzpOrder=${pay?.razorpayOrderId ?? 'n/a'} (stock not reserved)`,
      );

      res.json({
        message: 'Payment cancelled. Stock was not deducted.',
        paymentStatus: 'CANCELLED',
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

    const successEvent = payload.event === 'payment.captured' || payload.event === 'order.paid';
    const failedEvent = payload.event === 'payment.failed';
    const authorizedEvent = payload.event === 'payment.authorized';
    if ((successEvent || failedEvent || authorizedEvent) && rzpOrderId && rzpPaymentId) {
      if (eventOrderId && payEntity?.order_id && eventOrderId !== payEntity.order_id) {
        res.status(400).json({ error: 'Razorpay order entities do not match.' });
        return;
      }

      const payment = await prisma.payment.findUnique({
        where: { razorpayOrderId: rzpOrderId },
        include: {
          order: {
            select: { id: true, orderNumber: true, paymentStatus: true, status: true },
          },
        },
      });
      if (payment && payment.razorpayMode === mode) {
        const result = await reconcileRazorpayPayment({
          mode,
          payment: {
            ...payment,
            razorpayOrderId: payment.razorpayOrderId,
            order: payment.order,
          },
          paymentId: rzpPaymentId,
          allowCapture: authorizedEvent,
          ...(eventId && (successEvent || failedEvent)
            ? { webhookEvent: { id: eventId, eventType: payload.event! } }
            : {}),
        });
        console.info(
          `[Razorpay] Webhook ${payload.event} processed: order=${payment.order.orderNumber} result=${result.status}`,
        );
        if (result.status === 'failed' && !result.duplicate) {
          await notifyPaymentFailure(payment.orderId, result.message).catch((err) => {
            console.error('Email webhook payment failure dispatch failed:', err);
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
