import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import type { RazorpayMode } from '../config/razorpayConfig';
import { notifyOrderConfirmation } from './notificationService';
import { getStorePaymentSettings } from './paymentSettingsService';

export const COD_ADVANCE_PERCENTAGE = 30;

export function calculateCodAdvanceSummary(totalAmount: number): {
  percentage: number;
  totalAmount: number;
  advanceAmount: number;
  remainingAmount: number;
} {
  const safeTotal = Number.isFinite(totalAmount) && totalAmount > 0 ? totalAmount : 0;
  const totalPaise = Math.round(safeTotal * 100);
  const advancePaise = Math.round(totalPaise * 0.3);
  const remainingPaise = Math.max(0, totalPaise - advancePaise);

  return {
    percentage: COD_ADVANCE_PERCENTAGE,
    totalAmount: totalPaise / 100,
    advanceAmount: advancePaise / 100,
    remainingAmount: remainingPaise / 100,
  };
}

export async function recordOrderStatusHistory(
  tx: Prisma.TransactionClient,
  params: {
    orderId: string;
    previousStatus: string | null;
    newStatus: string;
    changedByRole: 'CUSTOMER' | 'ADMIN' | 'DELIVERY_STAFF' | 'SYSTEM';
    changedByEmail?: string | null;
    note?: string | null;
  },
) {
  await tx.orderStatusHistory.create({
    data: {
      orderId: params.orderId,
      previousStatus: params.previousStatus,
      newStatus: params.newStatus,
      changedByRole: params.changedByRole,
      changedByEmail: params.changedByEmail ?? null,
      note: params.note ?? null,
    },
  });
}

export class CheckoutError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'CHECKOUT_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function generateOrderNumber(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
    d.getDate(),
  ).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `ORD-${ymd}-${rand}`;
}

export function generateInvoiceNumber(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
    d.getDate(),
  ).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `INV-${ymd}-${rand}`;
}

export function verifyRazorpaySignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
  secret: string,
): boolean {
  if (!secret || !signature) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyRazorpayWebhookSignature(
  rawBody: Buffer | string,
  signature: string,
  webhookSecret: string,
): boolean {
  if (!webhookSecret || !signature) return false;
  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface PricedCartLine {
  productId: string;
  variantId: string | null;
  inventoryId: string;
  productName: string;
  variantLabel: string;
  quantity: number;
  unitPrice: number;
  unitOriginalPrice: number;
  lineTotal: number;
  lineSavings: number;
}

export async function validatePinRate(pincode: string) {
  const pin = pincode.trim();
  if (!/^\d{6}$/.test(pin)) {
    throw new CheckoutError('Enter a valid 6-digit PIN code.', 400, 'INVALID_PIN');
  }
  const num = Number(pin);
  if (num < 600001 || num > 643253) {
    throw new CheckoutError(
      'Delivery is restricted strictly to Tamil Nadu (PIN 600001–643253).',
      422,
      'OUTSIDE_TAMIL_NADU',
    );
  }
  const rate = await prisma.deliveryPincodeRate.findUnique({ where: { pincode: pin } });
  if (!rate || !rate.serviceable) {
    throw new CheckoutError(
      `PIN code ${pin} is currently not serviceable for delivery.`,
      422,
      'PIN_NOT_SERVICEABLE',
    );
  }
  return rate;
}

export async function buildCheckoutQuote(userId: string, addressId?: string, rawPin?: string) {
  let address = null;
  if (addressId) {
    address = await prisma.customerAddress.findFirst({
      where: { id: addressId, userId },
    });
    if (!address) {
      throw new CheckoutError('Selected delivery address not found.', 404, 'ADDRESS_NOT_FOUND');
    }
  }

  const targetPin = address?.pincode ?? rawPin;
  if (!targetPin) {
    throw new CheckoutError('A Tamil Nadu delivery PIN code or address is required.', 400, 'PIN_REQUIRED');
  }

  const paymentSettings = await getStorePaymentSettings();
  const rate = await validatePinRate(targetPin);

  const cart = await prisma.cart.findUnique({
    where: { userId },
    include: {
      items: {
        include: {
          product: { include: { inventories: true } },
          variant: { include: { inventory: true } },
        },
        orderBy: { createdAt: 'asc' },
      },
    },
  });

  if (!cart || cart.items.length === 0) {
    throw new CheckoutError('Your cart is empty.', 400, 'EMPTY_CART');
  }

  const lines: PricedCartLine[] = [];
  for (const item of cart.items) {
    if (!item.product.isActive || item.product.isArchived) {
      throw new CheckoutError(
        `${item.product.name} is no longer available.`,
        409,
        'PRODUCT_UNAVAILABLE',
      );
    }

    const inv = item.variant?.inventory ?? item.product.inventories[0];
    if (!inv) {
      throw new CheckoutError(
        `Inventory record missing for ${item.product.name}.`,
        409,
        'INVENTORY_MISSING',
      );
    }

    if (item.quantity < 1 || item.quantity > 20) {
      throw new CheckoutError(
        `Maximum 20 unit(s) allowed per item (${item.product.name}).`,
        409,
        'MAX_QUANTITY_EXCEEDED',
      );
    }

    const available = Math.max(0, inv.currentStock - inv.reservedStock);
    if (available < item.quantity) {
      throw new CheckoutError(
        `Insufficient stock for ${item.product.name} (${item.variant?.label ?? 'Standard'}). Only ${available} unit(s) available.`,
        409,
        'INSUFFICIENT_STOCK',
      );
    }

    const unitPrice = Math.max(0, item.product.price + (item.variant?.priceDelta ?? 0));
    const unitOriginalPrice = Math.max(
      unitPrice,
      item.product.originalPrice + (item.variant?.priceDelta ?? 0),
    );
    const lineTotal = unitPrice * item.quantity;
    const lineSavings = Math.max(0, (unitOriginalPrice - unitPrice) * item.quantity);

    lines.push({
      productId: item.productId,
      variantId: item.variantId,
      inventoryId: inv.id,
      productName: item.product.name,
      variantLabel: item.variant?.label ?? 'Standard',
      quantity: item.quantity,
      unitPrice,
      unitOriginalPrice,
      lineTotal,
      lineSavings,
    });
  }

  const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
  const discountAmount = lines.reduce((sum, l) => sum + l.lineSavings, 0);
  const deliveryCharge = rate.deliveryCharge;
  const taxAmount = 0; // Product prices are tax-inclusive per storefront pricing; adjustable in admin later
  const totalAmount = subtotal + deliveryCharge + taxAmount;
  const codAdvance = calculateCodAdvanceSummary(totalAmount);

  const expectedDeliveryDate = new Date();
  expectedDeliveryDate.setDate(expectedDeliveryDate.getDate() + rate.estimatedDaysMax);

  return {
    address,
    rate,
    lines,
    breakdown: {
      subtotal,
      discountAmount,
      deliveryCharge,
      taxAmount,
      totalAmount,
      globalCodEnabled: paymentSettings.codEnabled,
      codEligible: paymentSettings.codEnabled && rate.codAvailable,
      codAdvancePercentage: codAdvance.percentage,
      codAdvanceAmount: codAdvance.advanceAmount,
      codRemainingAmount: codAdvance.remainingAmount,
      expectedDeliveryDate: expectedDeliveryDate.toISOString(),
    },
  };
}

/**
 * Atomically reserves stock inside an active Prisma transaction using a conditional
 * optimistic update so concurrent checkouts can never oversell.
 */
export async function reserveInventoryAtomic(
  tx: Prisma.TransactionClient,
  items: Array<{
    inventoryId?: string | null;
    productId: string;
    variantId: string | null;
    quantity: number;
    productName: string;
  }>,
  orderId: string,
  notePrefix: string,
) {
  for (const item of items) {
    const inv = item.inventoryId
      ? await tx.inventory.findUnique({ where: { id: item.inventoryId } })
      : await tx.inventory.findFirst({
          where: { productId: item.productId, variantId: item.variantId },
        });

    if (!inv) {
      throw new CheckoutError(
        `Inventory record missing for ${item.productName}.`,
        409,
        'INVENTORY_MISSING',
      );
    }

    const available = inv.currentStock - inv.reservedStock;
    if (available < item.quantity) {
      throw new CheckoutError(
        `Insufficient stock for ${item.productName}. Only ${Math.max(0, available)} left.`,
        409,
        'INSUFFICIENT_STOCK',
      );
    }

    // Optimistic concurrency guard: only increment if reservedStock hasn't moved past safe ceiling
    const maxAllowedReserved = inv.currentStock - item.quantity;
    const updated = await tx.inventory.updateMany({
      where: {
        id: inv.id,
        currentStock: inv.currentStock,
        reservedStock: { lte: maxAllowedReserved },
      },
      data: {
        reservedStock: { increment: item.quantity },
      },
    });

    if (updated.count !== 1) {
      throw new CheckoutError(
        `Concurrent purchase reduced available stock for ${item.productName}. Please retry.`,
        409,
        'CONCURRENT_STOCK_CONFLICT',
      );
    }

    await tx.stockMovementHistory.create({
      data: {
        inventoryId: inv.id,
        productId: item.productId,
        variantId: item.variantId,
        orderId,
        changeType: 'RESERVE',
        quantityDelta: -item.quantity,
        previousStock: available,
        newStock: available - item.quantity,
        note: `${notePrefix} — reserved ${item.quantity} unit(s)`,
      },
    });
  }
}

export async function reserveRazorpayPaymentInventoryAtomic(
  tx: Prisma.TransactionClient,
  paymentId: string,
  orderId: string,
  items: Array<{
    inventoryId?: string | null;
    productId: string;
    variantId: string | null;
    quantity: number;
    productName: string;
  }>,
  notePrefix: string,
) {
  const claimed = await tx.payment.updateMany({
    where: {
      id: paymentId,
      orderId,
      OR: [{ stockReservedAt: null }, { stockReleasedAt: { not: null } }],
    },
    data: { stockReservedAt: new Date(), stockReleasedAt: null },
  });

  if (claimed.count === 0) {
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      select: { orderId: true, stockReservedAt: true, stockReleasedAt: true },
    });
    if (
      payment?.orderId === orderId &&
      payment.stockReservedAt &&
      !payment.stockReleasedAt
    ) {
      return false;
    }
    throw new CheckoutError(
      'Payment stock reservation could not be claimed safely.',
      409,
      'STOCK_RESERVATION_CONFLICT',
    );
  }

  await reserveInventoryAtomic(tx, items, orderId, notePrefix);
  return true;
}

export async function releaseRazorpayPaymentInventoryAtomic(
  tx: Prisma.TransactionClient,
  paymentId: string,
  orderId: string,
  note: string,
) {
  const released = await tx.payment.updateMany({
    where: {
      id: paymentId,
      orderId,
      stockReservedAt: { not: null },
      stockReleasedAt: null,
    },
    data: { stockReleasedAt: new Date() },
  });

  if (released.count === 0) return false;
  await releaseInventoryAtomic(tx, orderId, note);
  return true;
}

/**
 * Atomically releases reserved stock when an order is cancelled before dispatch.
 */
export async function releaseInventoryAtomic(
  tx: Prisma.TransactionClient,
  orderId: string,
  note: string,
) {
  const orderItems = await tx.orderItem.findMany({ where: { orderId } });
  for (const item of orderItems) {
    const inv = await tx.inventory.findFirst({
      where: { productId: item.productId, variantId: item.variantId },
    });
    if (!inv) continue;

    const releaseQty = Math.min(inv.reservedStock, item.quantity);
    if (releaseQty <= 0) continue;

    const prevAvailable = Math.max(0, inv.currentStock - inv.reservedStock);
    await tx.inventory.update({
      where: { id: inv.id },
      data: { reservedStock: { decrement: releaseQty } },
    });

    await tx.stockMovementHistory.create({
      data: {
        inventoryId: inv.id,
        productId: item.productId,
        variantId: item.variantId,
        orderId,
        changeType: 'RELEASE',
        quantityDelta: releaseQty,
        previousStock: prevAvailable,
        newStock: prevAvailable + releaseQty,
        note,
      },
    });
  }
}

/**
 * Shared confirmation & atomic stock reservation flow for Razorpay payments
 * (called by both `/verify` and verified webhook `payment.captured`).
 */
export async function finalizeRazorpayPayment(params: {
  expectedMode: RazorpayMode;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature?: string;
  webhookEventId?: string;
  webhookEventType?: string;
  paidAmountPaise?: number;
  paidCurrency?: string;
}) {
  const txResult = await prisma.$transaction(
    async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { razorpayOrderId: params.razorpayOrderId },
        include: {
          order: {
            include: {
              items: true,
              payments: true,
              invoice: true,
              user: { select: { phone: true, fullName: true } },
            },
          },
        },
      });

      if (!payment) {
        throw new CheckoutError('Razorpay payment record not found.', 404, 'PAYMENT_NOT_FOUND');
      }

      if (payment.razorpayMode !== params.expectedMode) {
        throw new CheckoutError(
          'Payment was created in a different Razorpay mode.',
          409,
          'RAZORPAY_MODE_MISMATCH',
        );
      }

      if (
        payment.status === 'CAPTURED' &&
        payment.razorpayPaymentId &&
        payment.razorpayPaymentId !== params.razorpayPaymentId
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

      if (params.webhookEventId) {
        const eventClaim = await tx.razorpayWebhookEvent.createMany({
          data: [
            {
              id: params.webhookEventId,
              eventType: params.webhookEventType || 'payment.captured',
              orderId: payment.orderId,
            },
          ],
          skipDuplicates: true,
        });
        if (eventClaim.count === 0) {
          return { order: payment.order, alreadyProcessed: true };
        }
      }

      if (payment.order.paymentStatus === 'PAID') {
        if (
          payment.status !== 'CAPTURED' ||
          payment.razorpayPaymentId !== params.razorpayPaymentId
        ) {
          await tx.payment.updateMany({
            where: {
              id: payment.id,
              razorpayMode: params.expectedMode,
              status: { in: ['INITIATED', 'AUTHORIZED', 'CAPTURE_PENDING', 'CANCEL_PENDING'] },
              OR: [
                { razorpayPaymentId: null },
                { razorpayPaymentId: params.razorpayPaymentId },
              ],
            },
            data: {
              status: 'CAPTURED',
              razorpayPaymentId: params.razorpayPaymentId,
              failureReason:
                'Additional Razorpay capture recorded after the order was paid; manual refund review required.',
            },
          });
        } else if (payment.failureReason) {
          await tx.payment.updateMany({
            where: {
              id: payment.id,
              status: 'CAPTURED',
              razorpayPaymentId: params.razorpayPaymentId,
              failureReason: { not: 'Additional Razorpay capture recorded after the order was paid; manual refund review required.' },
            },
            data: { failureReason: null },
          });
        }
        return { order: payment.order, alreadyProcessed: true };
      }

      if (
        typeof params.paidAmountPaise === 'number' &&
        params.paidAmountPaise !== payment.amount * 100
      ) {
        throw new CheckoutError(
          'Captured Razorpay amount does not match server order total.',
          400,
          'AMOUNT_MISMATCH',
        );
      }

      if (params.paidCurrency && params.paidCurrency.toUpperCase() !== payment.currency) {
        throw new CheckoutError(
          'Captured Razorpay currency does not match INR.',
          400,
          'CURRENCY_MISMATCH',
        );
      }

      const paidOrder = await tx.order.updateMany({
        where: {
          id: payment.order.id,
          status: { not: 'CANCELLED' },
          paymentStatus: { not: 'PAID' },
        },
        data: { status: 'CONFIRMED', paymentStatus: 'PAID' },
      });
      if (paidOrder.count === 0) {
        const currentOrder = await tx.order.findUniqueOrThrow({
          where: { id: payment.order.id },
          include: { items: true, payments: true, invoice: true },
        });
        if (currentOrder.status === 'CANCELLED') {
          throw new CheckoutError(
            'Cancelled orders cannot be finalized.',
            409,
            'ORDER_CANCELLED',
          );
        }
        const currentPayment = currentOrder.payments.find((p) => p.id === payment.id);
        if (
          currentPayment?.status === 'CAPTURED' &&
          currentPayment.razorpayPaymentId &&
          currentPayment.razorpayPaymentId !== params.razorpayPaymentId
        ) {
          throw new CheckoutError(
            'Another payment has already been captured for this order.',
            409,
            'PAYMENT_ALREADY_CAPTURED',
          );
        }
        return { order: currentOrder, alreadyProcessed: true };
      }

      await reserveRazorpayPaymentInventoryAtomic(
        tx,
        payment.id,
        payment.order.id,
        payment.order.items.map((it) => ({
          productId: it.productId,
          variantId: it.variantId,
          quantity: it.quantity,
          productName: it.productName,
        })),
        `Razorpay payment ${params.razorpayPaymentId}`,
      );

      await recordOrderStatusHistory(tx, {
        orderId: payment.order.id,
        previousStatus: payment.order.status,
        newStatus: 'CONFIRMED',
        changedByRole: 'SYSTEM',
        note: `Razorpay payment ${params.razorpayPaymentId} verified and captured`,
      });

      const capturedPayment = await tx.payment.updateMany({
        where: {
          id: payment.id,
          razorpayMode: params.expectedMode,
          status: { in: ['INITIATED', 'AUTHORIZED', 'CAPTURE_PENDING', 'CANCEL_PENDING', 'CAPTURED'] },
          OR: [
            { razorpayPaymentId: null },
            { razorpayPaymentId: params.razorpayPaymentId },
          ],
        },
        data: {
          status: 'CAPTURED',
          razorpayPaymentId: params.razorpayPaymentId,
          failureReason: null,
          ...(params.razorpaySignature ? { razorpaySignature: params.razorpaySignature } : {}),
        },
      });
      if (capturedPayment.count !== 1) {
        throw new CheckoutError(
          'Payment identity or state changed concurrently and could not be finalized.',
          409,
          'PAYMENT_ALREADY_CAPTURED',
        );
      }

      if (!payment.order.invoice) {
        await tx.invoice.create({
          data: {
            invoiceNumber: generateInvoiceNumber(),
            orderId: payment.order.id,
          },
        });
      }

      // Clear customer cart after confirmed online payment
      await tx.cartItem.deleteMany({
        where: { cart: { userId: payment.order.userId } },
      });

      const finalOrder = await tx.order.findUniqueOrThrow({
        where: { id: payment.order.id },
        include: { items: true, payments: true, invoice: true },
      });

      return { order: finalOrder, alreadyProcessed: false };
    },
    { maxWait: 10000, timeout: 15000 },
  );

  if (!txResult.alreadyProcessed) {
    await notifyOrderConfirmation(txResult.order.id).catch((err) => {
      console.error('Email order confirmation dispatch failed:', err);
    });
  }

  return txResult;
}
