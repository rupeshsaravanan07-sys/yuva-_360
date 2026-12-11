import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { env, isResendConfigured } from '../config/env';
import { prisma } from '../lib/prisma';
import { requireAdminAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import {
  CheckoutError,
  recordOrderStatusHistory,
  releaseInventoryAtomic,
} from '../services/checkoutService';
import {
  generateInvoicePdfBuffer,
  InvoiceNotAvailableError,
} from '../services/invoiceService';
import { getReminderSchedulerStatus, runDeliveryReminders } from '../services/reminderService';
import {
  checkAndNotifyInventoryAlerts,
  notifyDeliveryAssigned,
  notifyOrderStatusChange,
  retryEmailNotificationLog,
} from '../services/notificationService';
import {
  reconcileRazorpayOrderForAdmin,
  resolveRazorpayCancellation,
} from './checkout';
import {
  classifyOrderForStoreOverview,
  logUnclassifiedAdminMetricOrders,
  partitionOrdersForAdminMetrics,
} from '../services/adminDashboardFilter';
import {
  getStorePaymentSettings,
  PaymentSettingsUnavailableError,
  updateStorePaymentSettings,
} from '../services/paymentSettingsService';

const router = Router();
router.use(requireAdminAuth(['SUPER_ADMIN', 'ADMIN']));

const ALLOWED_ORDER_TRANSITIONS: Record<string, string[]> = {
  ORDER_PLACED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['PACKED', 'CANCELLED'],
  PACKED: ['OUT_FOR_DELIVERY', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'DELIVERY_FAILED', 'RETURN_REQUESTED', 'CANCELLED'],
  DELIVERY_FAILED: ['OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'],
  DELIVERED: ['RETURN_REQUESTED'],
  CANCELLED: [],
  RETURN_REQUESTED: ['RETURNED', 'REFUND_INITIATED', 'EXCHANGE_PROCESSING'],
  RETURNED: ['REFUND_INITIATED', 'EXCHANGE_PROCESSING'],
  REFUND_INITIATED: ['REFUNDED'],
  REFUNDED: [],
  EXCHANGE_PROCESSING: ['DELIVERED'],
};

const updateOrderStatusSchema = z.object({
  status: z.enum([
    'ORDER_PLACED',
    'CONFIRMED',
    'PROCESSING',
    'PACKED',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'DELIVERY_FAILED',
    'CANCELLED',
    'RETURN_REQUESTED',
    'RETURNED',
    'REFUND_INITIATED',
    'REFUNDED',
    'EXCHANGE_PROCESSING',
  ]),
  reason: z.string().trim().max(300).optional(),
});

const assignDeliverySchema = z.object({
  staffId: z.string().min(1, 'Select a delivery staff member'),
});

const updateExpectedDeliverySchema = z.object({
  expectedDeliveryDate: z.string().min(1, 'Expected delivery date is required'),
  note: z.string().trim().max(250).optional(),
});

const createDeliveryStaffSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email(),
  phone: z.string().trim().regex(/^[6-9]\d{9}$/).optional().or(z.literal('')),
  password: z.string().min(8).max(128),
});

// GET /api/admin/dashboard
router.get('/dashboard', async (_req, res) => {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const [allOrders, inventories, pendingReturnRows] = await Promise.all([
    prisma.order.findMany({
      select: {
        id: true,
        orderNumber: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        totalAmount: true,
        createdAt: true,
        payments: {
          orderBy: { createdAt: 'desc' },
          select: {
            method: true,
            status: true,
            razorpayMode: true,
            createdAt: true,
          },
        },
      },
    }),
    prisma.inventory.findMany({
      include: {
        product: { select: { id: true, name: true, isActive: true, isArchived: true } },
        variant: { select: { label: true } },
      },
    }),
    prisma.returnRequest.findMany({
      where: { status: 'PENDING' },
      select: {
        id: true,
        order: {
          select: {
            id: true,
            orderNumber: true,
            paymentMethod: true,
            payments: {
              orderBy: { createdAt: 'desc' },
              select: {
                method: true,
                status: true,
                razorpayMode: true,
                createdAt: true,
              },
            },
          },
        },
      },
    }),
  ]);

  const {
    included: orders,
    excludedTestOrders,
    unclassifiedOrders,
  } = partitionOrdersForAdminMetrics(allOrders);
  logUnclassifiedAdminMetricOrders('dashboard', unclassifiedOrders);

  const pendingReturns = pendingReturnRows.filter(
    (ret) => classifyOrderForStoreOverview(ret.order) === 'INCLUDE',
  ).length;

  const activeSalesOrders = orders.filter(
    (o) =>
      o.status !== 'CANCELLED' &&
      o.paymentStatus !== 'FAILED' &&
      o.paymentStatus !== 'CANCELLED',
  );
  const todaysOrders = orders.filter((o) => o.createdAt >= startOfToday);
  const todaysSalesOrders = activeSalesOrders.filter((o) => o.createdAt >= startOfToday);

  const countStatus = (statuses: string[]) =>
    orders.filter((o) => statuses.includes(o.status)).length;

  const activeInv = inventories.filter((i) => i.product.isActive && !i.product.isArchived);
  const lowStockProducts = activeInv.filter((i) => {
    const avail = Math.max(0, i.currentStock - i.reservedStock);
    return avail > 0 && avail <= i.minStockAlert;
  });
  const outOfStockProducts = activeInv.filter(
    (i) => Math.max(0, i.currentStock - i.reservedStock) <= 0,
  );

  res.json({
    overview: {
      totalOrders: orders.length,
      todaysOrders: todaysOrders.length,
      totalSales: activeSalesOrders.reduce((s, o) => s + o.totalAmount, 0),
      todaysSales: todaysSalesOrders.reduce((s, o) => s + o.totalAmount, 0),
      pendingOrders: countStatus(['ORDER_PLACED']),
      processingOrders: countStatus(['CONFIRMED', 'PROCESSING', 'PACKED']),
      shippedOrders: countStatus(['OUT_FOR_DELIVERY']),
      deliveredOrders: countStatus(['DELIVERED']),
      cancelledOrders: countStatus(['CANCELLED']),
      lowStockCount: lowStockProducts.length,
      outOfStockCount: outOfStockProducts.length,
      pendingReturnRequests: pendingReturns,
      excludedTestOrders: excludedTestOrders.length,
      unclassifiedOrders: unclassifiedOrders.length,
    },
    alerts: {
      lowStock: lowStockProducts.map((i) => ({
        inventoryId: i.id,
        productName: i.product.name,
        variantLabel: i.variant?.label ?? 'Standard',
        available: Math.max(0, i.currentStock - i.reservedStock),
        minStockAlert: i.minStockAlert,
      })),
      outOfStock: outOfStockProducts.map((i) => ({
        inventoryId: i.id,
        productName: i.product.name,
        variantLabel: i.variant?.label ?? 'Standard',
      })),
    },
  });
});

// GET /api/admin/orders
router.get('/orders', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const paymentMethod =
    typeof req.query.paymentMethod === 'string' ? req.query.paymentMethod.trim() : '';
  const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
  const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';

  const where: Prisma.OrderWhereInput = {};
  if (status && status !== 'ALL') where.status = status;
  if (paymentMethod && paymentMethod !== 'ALL') where.paymentMethod = paymentMethod;
  if (dateFrom || dateTo) {
    where.createdAt = {
      ...(dateFrom ? { gte: new Date(dateFrom) } : {}),
      ...(dateTo ? { lte: new Date(`${dateTo}T23:59:59.999Z`) } : {}),
    };
  }
  if (q) {
    where.OR = [
      { orderNumber: { contains: q } },
      { user: { fullName: { contains: q } } },
      { user: { email: { contains: q } } },
    ];
  }

  const orders = await prisma.order.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: {
      user: { select: { id: true, fullName: true, email: true, phone: true } },
      items: true,
      payments: { orderBy: { createdAt: 'desc' } },
      invoice: true,
      deliveryAssignment: {
        include: { staff: { select: { id: true, fullName: true, email: true } } },
      },
      statusHistory: { orderBy: { createdAt: 'asc' } },
    },
  });

  res.json({ orders });
});

router.get('/orders/payments/reconciliation', async (req, res) => {
  const parsedPage = z.coerce.number().int().min(1).safeParse(req.query.page ?? 1);
  if (!parsedPage.success) {
    res.status(400).json({ error: 'Page must be a positive integer.' });
    return;
  }
  const pageSize = 100;
  const skip = (parsedPage.data - 1) * pageSize;
  const where: Prisma.PaymentWhereInput = {
    method: 'RAZORPAY',
    status: { in: ['INITIATED', 'AUTHORIZED', 'CANCEL_PENDING', 'CAPTURE_PENDING', 'CAPTURED'] },
    order: { paymentStatus: { not: 'PAID' } },
  };
  const [payments, totalCount] = await Promise.all([
    prisma.payment.findMany({
      where,
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      skip,
      take: pageSize,
      select: {
        id: true,
        orderId: true,
        status: true,
        amount: true,
        currency: true,
        razorpayMode: true,
        updatedAt: true,
        order: {
          select: {
            orderNumber: true,
            paymentStatus: true,
            status: true,
          },
        },
      },
    }),
    prisma.payment.count({ where }),
  ]);
  res.json({
    payments,
    page: parsedPage.data,
    pageSize,
    totalCount,
    hasMore: skip + payments.length < totalCount,
  });
});

router.post('/orders/:id/payments/reconcile', async (req, res) => {
  try {
    const result = await reconcileRazorpayOrderForAdmin(String(req.params.id));
    res.status(result.outcome === 'UNRESOLVED' ? 202 : 200).json(result);
  } catch (error) {
    if (error instanceof CheckoutError) {
      res.status(error.statusCode).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Admin Razorpay reconciliation error:', error);
    res.status(500).json({ error: 'Unable to reconcile Razorpay payment.' });
  }
});

// GET /api/admin/orders/:id
router.get('/orders/:id', async (req, res) => {
  const order = await prisma.order.findUnique({
    where: { id: String(req.params.id) },
    include: {
      user: { select: { id: true, fullName: true, email: true, phone: true } },
      items: true,
      payments: { orderBy: { createdAt: 'desc' } },
      invoice: true,
      returnRequests: true,
      deliveryAssignment: {
        include: { staff: { select: { id: true, fullName: true, email: true } } },
      },
      statusHistory: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!order) {
    res.status(404).json({ error: 'Order not found.' });
    return;
  }
  res.json({ order, allowedNextStatuses: ALLOWED_ORDER_TRANSITIONS[order.status] ?? [] });
});

// PATCH /api/admin/orders/:id/status (Validates transitions + atomic inventory settlement)
router.patch('/orders/:id/status', validateBody(updateOrderStatusSchema), async (req, res) => {
  try {
    const orderId = String(req.params.id);
    const { status: nextStatus, reason } = req.body as z.infer<typeof updateOrderStatusSchema>;

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true },
    });
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    if (order.status === nextStatus) {
      res.json({ order });
      return;
    }

    const allowed = ALLOWED_ORDER_TRANSITIONS[order.status] ?? [];
    if (!allowed.includes(nextStatus)) {
      res.status(409).json({
        error: `Transition from ${order.status} to ${nextStatus} is not permitted.`,
        allowedNextStatuses: allowed,
      });
      return;
    }

    if (nextStatus === 'CANCELLED' && order.paymentMethod === 'RAZORPAY') {
      const resolution = await resolveRazorpayCancellation(order.id);
      if (resolution.status === 'paid') {
        res.status(409).json({
          error: 'Payment has been captured. Reconcile or refund it before cancelling the order.',
          code: 'PAYMENT_ALREADY_CAPTURED',
        });
        return;
      }
      if (resolution.status === 'pending') {
        res.status(409).json({
          error: resolution.message || 'Payment is still being reconciled.',
          code: 'PAYMENT_RECONCILIATION_PENDING',
        });
        return;
      }
    }

    const deductedInventoryIds: string[] = [];
    const updated = await prisma.$transaction(async (tx) => {
      if (nextStatus === 'CANCELLED') {
        const changed = await tx.order.updateMany({
          where: {
            id: order.id,
            status: order.status,
            paymentStatus: order.paymentStatus,
          },
          data: {
            status: nextStatus,
            ...(reason ? { cancellationReason: reason } : {}),
          },
        });
        if (changed.count !== 1) return null;

        if (order.paymentStatus === 'PAID' || order.paymentStatus === 'COD_PENDING_COLLECTION') {
          await releaseInventoryAtomic(
            tx,
            order.id,
            `Cancelled by admin ${req.admin!.email}${reason ? `: ${reason}` : ''}`,
          );
        }
        await recordOrderStatusHistory(tx, {
          orderId: order.id,
          previousStatus: order.status,
          newStatus: nextStatus,
          changedByRole: 'ADMIN',
          changedByEmail: req.admin!.email,
          note: reason || 'Cancelled by administrator',
        });
        return tx.order.findUniqueOrThrow({
          where: { id: order.id },
          include: {
            items: true,
            payments: true,
            invoice: true,
            statusHistory: { orderBy: { createdAt: 'asc' } },
          },
        });
      }

      // Convert reservedStock -> soldQuantity & deduct currentStock upon delivery
      if (nextStatus === 'DELIVERED') {
        for (const item of order.items) {
          const inv = await tx.inventory.findFirst({
            where: { productId: item.productId, variantId: item.variantId },
          });
          if (!inv) continue;
          deductedInventoryIds.push(inv.id);
          const releaseReserved = Math.min(inv.reservedStock, item.quantity);
          const deductCurrent = Math.min(inv.currentStock, item.quantity);
          await tx.inventory.update({
            where: { id: inv.id },
            data: {
              reservedStock: { decrement: releaseReserved },
              currentStock: { decrement: deductCurrent },
              soldQuantity: { increment: item.quantity },
            },
          });
          await tx.stockMovementHistory.create({
            data: {
              inventoryId: inv.id,
              productId: item.productId,
              variantId: item.variantId,
              orderId: order.id,
              changeType: 'DEDUCT',
              quantityDelta: -item.quantity,
              previousStock: inv.currentStock,
              newStock: inv.currentStock - deductCurrent,
              note: `Order ${order.orderNumber} delivered`,
            },
          });
        }
        if (order.paymentMethod === 'COD') {
          await tx.payment.updateMany({
            where: { orderId: order.id, method: 'COD' },
            data: { status: 'CAPTURED' },
          });
        }
      }

      const nextOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          status: nextStatus,
          ...(nextStatus === 'DELIVERED' && order.paymentMethod === 'COD'
            ? { paymentStatus: 'PAID' }
            : {}),
        },
        include: {
          items: true,
          payments: true,
          invoice: true,
          statusHistory: { orderBy: { createdAt: 'asc' } },
        },
      });

      await recordOrderStatusHistory(tx, {
        orderId: order.id,
        previousStatus: order.status,
        newStatus: nextStatus,
        changedByRole: 'ADMIN',
        changedByEmail: req.admin!.email,
        note: reason ?? null,
      });

      return nextOrder;
    });

    if (!updated) {
      res.status(409).json({
        error: 'The order payment or status changed while cancellation was being processed.',
        code: 'ORDER_STATE_CHANGED',
      });
      return;
    }

    res.json({ order: updated });
    notifyOrderStatusChange(updated.id, nextStatus, reason).catch((err) => {
      console.error('Email order status notification error:', err);
    });
    if (deductedInventoryIds.length > 0) {
      checkAndNotifyInventoryAlerts(deductedInventoryIds).catch((err) => {
        console.error('Post-delivery inventory alert error:', err);
      });
    }
  } catch (err) {
    console.error('Admin update order status error:', err);
    res.status(500).json({ error: 'Unable to update order status.' });
  }
});

// GET /api/admin/customers
router.get('/customers', async (_req, res) => {
  const customers = await prisma.user.findMany({
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      fullName: true,
      email: true,
      phone: true,
      isActive: true,
      createdAt: true,
      _count: { select: { orders: true, addresses: true } },
    },
  });
  res.json({ customers });
});

// GET /api/admin/orders/:id/invoice/pdf (Admin PDF invoice download)
router.get('/orders/:id/invoice/pdf', async (req, res) => {
  try {
    const pdf = await generateInvoicePdfBuffer(String(req.params.id));
    if (!pdf) {
      res.status(404).json({ error: 'Order or invoice not found.' });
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
    console.error('Admin invoice PDF error:', err);
    res.status(500).json({ error: 'Unable to generate invoice PDF.' });
  }
});

// GET /api/admin/delivery-staff
router.get('/delivery-staff', async (_req, res) => {
  const staff = await prisma.adminUser.findMany({
    where: { role: 'DELIVERY_STAFF', isActive: true },
    orderBy: { fullName: 'asc' },
    select: { id: true, fullName: true, email: true, phone: true, isActive: true },
  });
  res.json({ staff });
});

// POST /api/admin/delivery-staff
router.post(
  '/delivery-staff',
  validateBody(createDeliveryStaffSchema),
  async (req, res) => {
    try {
      const { fullName, email, phone, password } = req.body as z.infer<
        typeof createDeliveryStaffSchema
      >;
      const existing = await prisma.adminUser.findUnique({ where: { email } });
      if (existing) {
        res.status(409).json({ error: 'An admin or delivery staff user already uses that email.' });
        return;
      }
      const staff = await prisma.adminUser.create({
        data: {
          fullName,
          email,
          phone: phone || null,
          passwordHash: await bcrypt.hash(password, 12),
          role: 'DELIVERY_STAFF',
        },
        select: { id: true, fullName: true, email: true, phone: true, role: true },
      });
      res.status(201).json({ staff });
    } catch (err) {
      console.error('Create delivery staff error:', err);
      res.status(500).json({ error: 'Unable to create delivery staff account.' });
    }
  },
);

// POST /api/admin/orders/:id/assign-delivery
router.post(
  '/orders/:id/assign-delivery',
  validateBody(assignDeliverySchema),
  async (req, res) => {
    try {
      const orderId = String(req.params.id);
      const { staffId } = req.body as z.infer<typeof assignDeliverySchema>;

      const [order, staff] = await Promise.all([
        prisma.order.findUnique({ where: { id: orderId } }),
        prisma.adminUser.findFirst({
          where: { id: staffId, role: 'DELIVERY_STAFF', isActive: true },
          select: { id: true, fullName: true, email: true },
        }),
      ]);
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      if (!staff) {
        res.status(404).json({ error: 'Active delivery staff member not found.' });
        return;
      }
      if (['CANCELLED', 'DELIVERED', 'REFUNDED'].includes(order.status)) {
        res.status(409).json({ error: `Cannot assign delivery for ${order.status} order.` });
        return;
      }

      const assignment = await prisma.$transaction(async (tx) => {
        const upserted = await tx.deliveryAssignment.upsert({
          where: { orderId: order.id },
          update: {
            staffId: staff.id,
            status: 'ASSIGNED',
            codAmountToCollect:
              order.paymentMethod === 'COD' && order.paymentStatus !== 'PAID'
                ? order.totalAmount
                : 0,
            failedReason: null,
          },
          create: {
            orderId: order.id,
            staffId: staff.id,
            status: 'ASSIGNED',
            codAmountToCollect:
              order.paymentMethod === 'COD' && order.paymentStatus !== 'PAID'
                ? order.totalAmount
                : 0,
          },
          include: { staff: { select: { id: true, fullName: true, email: true } } },
        });
        await recordOrderStatusHistory(tx, {
          orderId: order.id,
          previousStatus: order.status,
          newStatus: order.status,
          changedByRole: 'ADMIN',
          changedByEmail: req.admin!.email,
          note: `Assigned delivery to ${staff.fullName}`,
        });
        return upserted;
      });

      res.json({ assignment });
      notifyDeliveryAssigned(order.id, staff.fullName).catch((err) => {
        console.error('Delivery assignment email error:', err);
      });
    } catch (err) {
      console.error('Assign delivery error:', err);
      res.status(500).json({ error: 'Unable to assign delivery staff.' });
    }
  },
);

// PATCH /api/admin/orders/:id/expected-delivery
router.patch(
  '/orders/:id/expected-delivery',
  validateBody(updateExpectedDeliverySchema),
  async (req, res) => {
    try {
      const orderId = String(req.params.id);
      const { expectedDeliveryDate, note } = req.body as z.infer<
        typeof updateExpectedDeliverySchema
      >;
      const parsedDate = new Date(expectedDeliveryDate);
      if (Number.isNaN(parsedDate.getTime())) {
        res.status(400).json({ error: 'Invalid expected delivery date.' });
        return;
      }

      const existing = await prisma.order.findUnique({ where: { id: orderId } });
      if (!existing) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      const updated = await prisma.$transaction(async (tx) => {
        const ord = await tx.order.update({
          where: { id: orderId },
          data: { expectedDeliveryDate: parsedDate },
          include: {
            items: true,
            payments: true,
            invoice: true,
            statusHistory: { orderBy: { createdAt: 'asc' } },
          },
        });
        await recordOrderStatusHistory(tx, {
          orderId,
          previousStatus: existing.status,
          newStatus: existing.status,
          changedByRole: 'ADMIN',
          changedByEmail: req.admin!.email,
          note: note || `Expected delivery updated to ${parsedDate.toISOString().slice(0, 10)}`,
        });
        return ord;
      });

      res.json({ order: updated });
    } catch (err) {
      console.error('Expected delivery date update error:', err);
      res.status(500).json({ error: 'Unable to update expected delivery date.' });
    }
  },
);

// POST /api/admin/reminders/run (Trigger automated 1-day-before & day-of reminder job)
router.post('/reminders/run', async (_req, res) => {
  const result = await runDeliveryReminders(new Date());
  res.json(result);
});

// GET /api/admin/email-logs
router.get('/email-logs', async (_req, res) => {
  const [logs, legacyWhatsappLogCount] = await Promise.all([
    prisma.emailNotificationLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        customerId: true,
        orderId: true,
        recipientEmail: true,
        recipientRole: true,
        notificationType: true,
        idempotencyKey: true,
        subject: true,
        deliveryStatus: true,
        gmailMessageId: true,
        attemptCount: true,
        lastAttemptAt: true,
        errorDetails: true,
        hasAttachment: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.whatsappNotificationLog.count().catch(() => 0),
  ]);
  res.json({
    logs,
    emailConfigured: isResendConfigured(),
    resendConfigured: isResendConfigured(),
    senderEmail: env.resendFromEmail || null,
    ownerEmailConfigured: Boolean(env.businessOwnerEmail),
    legacyWhatsappLogCount,
    scheduler: getReminderSchedulerStatus(),
  });
});

// POST /api/admin/email-logs/:id/retry
router.post('/email-logs/:id/retry', async (req, res) => {
  const updated = await retryEmailNotificationLog(String(req.params.id));
  if (!updated) {
    res.status(404).json({ error: 'Email notification log not found.' });
    return;
  }
  const { payloadJson: _omittedPayload, ...safeLog } = updated;
  res.json({ log: safeLog });
});

// GET /api/admin/whatsapp-logs (Read-only historical archive of retired WhatsApp logs)
router.get('/whatsapp-logs', async (_req, res) => {
  const logs = await prisma.whatsappNotificationLog.findMany({
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  res.json({
    logs,
    retired: true,
    scheduler: getReminderSchedulerStatus(),
  });
});

// GET /api/admin/reports
router.get('/reports', async (_req, res) => {
  const rawOrders = await prisma.order.findMany({
    where: {
      status: { not: 'CANCELLED' },
      paymentStatus: { notIn: ['FAILED', 'CANCELLED'] },
    },
    include: {
      payments: {
        orderBy: { createdAt: 'desc' },
        select: {
          method: true,
          status: true,
          razorpayMode: true,
          createdAt: true,
        },
      },
      items: {
        include: {
          product: { include: { category: { select: { name: true } } } },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });

  const {
    included: orders,
    excludedTestOrders,
    unclassifiedOrders,
  } = partitionOrdersForAdminMetrics(rawOrders);
  logUnclassifiedAdminMetricOrders('reports', unclassifiedOrders);

  const dailyMap = new Map<string, { date: string; orders: number; sales: number }>();
  const weeklyMap = new Map<string, { week: string; orders: number; sales: number }>();
  const monthlyMap = new Map<string, { month: string; orders: number; sales: number }>();
  const productMap = new Map<string, { productId: string; name: string; qty: number; revenue: number }>();
  const categoryMap = new Map<string, { category: string; qty: number; revenue: number }>();
  const paymentMap = new Map<string, { method: string; count: number; amount: number }>();

  for (const ord of orders) {
    const d = ord.createdAt;
    const dayKey = d.toISOString().slice(0, 10);
    const monthKey = d.toISOString().slice(0, 7);

    // ISO week approx key YYYY-Wnn
    const startOfYear = new Date(d.getFullYear(), 0, 1);
    const weekNum = Math.ceil(((d.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7);
    const weekKey = `${d.getFullYear()}-W${String(weekNum).padStart(2, '0')}`;

    const dayCur = dailyMap.get(dayKey) ?? { date: dayKey, orders: 0, sales: 0 };
    dayCur.orders += 1;
    dayCur.sales += ord.totalAmount;
    dailyMap.set(dayKey, dayCur);

    const wkCur = weeklyMap.get(weekKey) ?? { week: weekKey, orders: 0, sales: 0 };
    wkCur.orders += 1;
    wkCur.sales += ord.totalAmount;
    weeklyMap.set(weekKey, wkCur);

    const moCur = monthlyMap.get(monthKey) ?? { month: monthKey, orders: 0, sales: 0 };
    moCur.orders += 1;
    moCur.sales += ord.totalAmount;
    monthlyMap.set(monthKey, moCur);

    const payCur = paymentMap.get(ord.paymentMethod) ?? {
      method: ord.paymentMethod,
      count: 0,
      amount: 0,
    };
    payCur.count += 1;
    payCur.amount += ord.totalAmount;
    paymentMap.set(ord.paymentMethod, payCur);

    for (const item of ord.items) {
      const pCur = productMap.get(item.productId) ?? {
        productId: item.productId,
        name: item.productName,
        qty: 0,
        revenue: 0,
      };
      pCur.qty += item.quantity;
      pCur.revenue += item.lineTotal;
      productMap.set(item.productId, pCur);

      const catName = item.product?.category?.name ?? 'Uncategorized';
      const cCur = categoryMap.get(catName) ?? { category: catName, qty: 0, revenue: 0 };
      cCur.qty += item.quantity;
      cCur.revenue += item.lineTotal;
      categoryMap.set(catName, cCur);
    }
  }

  const productSales = Array.from(productMap.values()).sort((a, b) => b.revenue - a.revenue);
  const bestSellingProducts = [...productSales].sort((a, b) => b.qty - a.qty).slice(0, 10);

  res.json({
    dailySales: Array.from(dailyMap.values()).slice(-14),
    weeklySales: Array.from(weeklyMap.values()).slice(-12),
    monthlySales: Array.from(monthlyMap.values()).slice(-12),
    productSales,
    categorySales: Array.from(categoryMap.values()).sort((a, b) => b.revenue - a.revenue),
    bestSellingProducts,
    paymentMethodBreakdown: Array.from(paymentMap.values()),
    excludedTestOrders: excludedTestOrders.length,
    unclassifiedOrders: unclassifiedOrders.length,
  });
});

const updatePaymentSettingsSchema = z.object({
  codEnabled: z.boolean(),
});

// GET /api/admin/payment-settings
router.get('/payment-settings', async (_req, res) => {
  try {
    const settings = await getStorePaymentSettings();
    res.json({ settings });
  } catch (err) {
    if (err instanceof PaymentSettingsUnavailableError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('Load payment settings error:', err);
    res.status(500).json({ error: 'Unable to load store payment settings.' });
  }
});

// PUT /api/admin/payment-settings
router.put('/payment-settings', validateBody(updatePaymentSettingsSchema), async (req, res) => {
  try {
    const { codEnabled } = req.body as z.infer<typeof updatePaymentSettingsSchema>;
    const settings = await updateStorePaymentSettings({
      codEnabled,
      updatedByEmail: req.admin!.email,
    });
    res.json({
      settings,
      message: codEnabled
        ? 'Cash on Delivery (COD) has been enabled for customer checkout.'
        : 'Cash on Delivery (COD) has been disabled. Customers can continue paying via Razorpay.',
    });
  } catch (err) {
    console.error('Update payment settings error:', err);
    res.status(503).json({ error: 'Unable to save payment settings right now. Please try again.' });
  }
});

export default router;
