import { Router } from 'express';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { env, getRazorpayMode, isRazorpayConfigured } from '../config/env';
import { prisma } from '../lib/prisma';
import { requireAdminAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import {
  CheckoutError,
  recordOrderStatusHistory,
  releaseInventoryAtomic,
  reserveInventoryAtomic,
} from '../services/checkoutService';
import { notifyReturnOrRefundOrExchange } from '../services/notificationService';
import { getOrCreateReturnPolicy } from './returns';

const router = Router();
router.use(requireAdminAuth(['SUPER_ADMIN', 'ADMIN']));

export type RazorpayRefundExecutor = (params: {
  razorpayPaymentId: string;
  amountPaise: number;
  notes: Record<string, string>;
}) => Promise<{ id: string; status: string }>;

let customRefundExecutor: RazorpayRefundExecutor | undefined;

export function setRazorpayRefundExecutor(fn?: RazorpayRefundExecutor) {
  customRefundExecutor = fn;
}

async function executeRazorpayRefund(params: {
  razorpayPaymentId: string;
  amountPaise: number;
  notes: Record<string, string>;
}): Promise<{ id: string; status: string }> {
  if (customRefundExecutor) {
    return customRefundExecutor(params);
  }
  const client = new Razorpay({
    key_id: env.razorpayKeyId,
    key_secret: env.razorpayKeySecret,
  });
  const res = (await client.payments.refund(params.razorpayPaymentId, {
    amount: params.amountPaise,
    notes: params.notes,
  })) as { id: string; status?: string };
  return { id: res.id, status: res.status || 'pending' };
}

const policyUpdateSchema = z.object({
  returnsEnabled: z.boolean(),
  allowRefund: z.boolean(),
  allowExchange: z.boolean(),
  returnWindowDays: z.number().int().min(1).max(365).nullable(),
  refundPercentage: z.number().int().min(1).max(100).nullable(),
  requireEvidenceImages: z.boolean(),
  policySummary: z.string().trim().min(5).max(1000),
});

const decisionSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  rejectionReason: z.string().trim().max(400).optional(),
  refundAmount: z.number().int().min(1).optional(),
  auditNote: z.string().trim().max(400).optional(),
});

const settleRefundSchema = z.object({
  auditNote: z.string().trim().min(2).max(400).optional(),
});

const exchangeStatusSchema = z.object({
  status: z.enum(['DISPATCHED', 'DELIVERED', 'CANCELLED']),
});

// GET /api/admin/return-policy
router.get('/return-policy', async (_req, res) => {
  const policy = await getOrCreateReturnPolicy();
  res.json({ policy });
});

// PUT /api/admin/return-policy
router.put('/return-policy', validateBody(policyUpdateSchema), async (req, res) => {
  const data = req.body as z.infer<typeof policyUpdateSchema>;
  const policy = await prisma.returnPolicy.upsert({
    where: { id: 'default' },
    update: data,
    create: { id: 'default', ...data },
  });
  res.json({ policy });
});

// GET /api/admin/returns
router.get('/returns', async (_req, res) => {
  const returns = await prisma.returnRequest.findMany({
    orderBy: { createdAt: 'desc' },
    include: {
      user: { select: { id: true, fullName: true, email: true, phone: true } },
      order: {
        select: {
          id: true,
          orderNumber: true,
          paymentMethod: true,
          paymentStatus: true,
          totalAmount: true,
          status: true,
        },
      },
      orderItem: true,
      refund: true,
      exchange: {
        include: {
          replacementProduct: { select: { id: true, name: true } },
          replacementVariant: {
            include: { inventory: { select: { currentStock: true, reservedStock: true } } },
          },
        },
      },
    },
  });
  res.json({ returns });
});

// PATCH /api/admin/returns/:id/decision
router.patch('/returns/:id/decision', validateBody(decisionSchema), async (req, res) => {
  try {
    const id = String(req.params.id);
    const { action, rejectionReason, refundAmount, auditNote } = req.body as z.infer<
      typeof decisionSchema
    >;

    const ret = await prisma.returnRequest.findUnique({
      where: { id },
      include: {
        order: { include: { payments: true } },
        orderItem: true,
        refund: true,
        exchange: {
          include: {
            replacementProduct: { select: { name: true } },
          },
        },
      },
    });

    if (!ret) {
      res.status(404).json({ error: 'Return request not found.' });
      return;
    }

    if (ret.status !== 'PENDING') {
      res.status(409).json({
        error: `Return request has already been processed (status: ${ret.status}).`,
      });
      return;
    }

    if (action === 'REJECT') {
      if (!rejectionReason || rejectionReason.trim().length < 3) {
        res.status(400).json({ error: 'Rejection reason is required when rejecting a request.' });
        return;
      }

      const rejected = await prisma.$transaction(async (tx) => {
        if (ret.exchange) {
          await tx.exchange.update({
            where: { id: ret.exchange.id },
            data: { status: 'CANCELLED' },
          });
        }
        return tx.returnRequest.update({
          where: { id: ret.id },
          data: { status: 'REJECTED', rejectionReason: rejectionReason.trim() },
          include: { refund: true, exchange: true, orderItem: true },
        });
      });

      notifyReturnOrRefundOrExchange(
        ret.orderId,
        'RETURN_REJECTED',
        `${ret.orderItem.productName} rejected: ${rejectionReason}`,
      ).catch((err) => console.error('Email return reject alert error:', err));

      res.json({ returnRequest: rejected });
      return;
    }

    // action === 'APPROVE'
    if (ret.requestType === 'REFUND') {
      const policy = await getOrCreateReturnPolicy();
      const computedAmount =
        refundAmount ??
        (policy.refundPercentage !== null
          ? Math.round((ret.orderItem.unitPrice * ret.quantity * policy.refundPercentage) / 100)
          : null);

      if (computedAmount === null || computedAmount <= 0) {
        res.status(400).json({
          error:
            'Specify an approved refundAmount or configure refundPercentage in Return Policy before approving.',
        });
        return;
      }

      if (computedAmount > ret.order.totalAmount) {
        res.status(400).json({
          error: `Approved refund (${computedAmount}) cannot exceed order total (${ret.order.totalAmount}).`,
        });
        return;
      }

      const capturedPayment = ret.order.payments.find(
        (p) => p.status === 'CAPTURED' && p.method === 'RAZORPAY' && p.razorpayPaymentId,
      );

      if (ret.order.paymentMethod === 'RAZORPAY' && capturedPayment?.razorpayPaymentId) {
        if (capturedPayment.razorpayMode !== getRazorpayMode()) {
          res.status(409).json({
            error: 'Payment was created in a different Razorpay mode; refund was not sent.',
            code: 'RAZORPAY_MODE_MISMATCH',
          });
          return;
        }
        if (!isRazorpayConfigured() && !customRefundExecutor) {
          await prisma.refund.create({
            data: {
              returnRequestId: ret.id,
              orderId: ret.orderId,
              paymentId: capturedPayment.id,
              method: 'RAZORPAY',
              amount: computedAmount,
              status: 'FAILED',
              auditNote:
                'Razorpay credentials are not configured; refund was not sent and is NOT marked completed.',
            },
          });
          res.status(503).json({
            error:
              'Razorpay credentials are not configured yet. Recorded refund attempt as FAILED.',
          });
          return;
        }

        try {
          const rzpResult = await executeRazorpayRefund({
            razorpayPaymentId: capturedPayment.razorpayPaymentId,
            amountPaise: computedAmount * 100,
            notes: {
              orderNumber: ret.order.orderNumber,
              returnRequestId: ret.id,
            },
          });

          const isConfirmedProcessed = rzpResult.status === 'processed';
          const approved = await prisma.$transaction(async (tx) => {
            await tx.refund.create({
              data: {
                returnRequestId: ret.id,
                orderId: ret.orderId,
                paymentId: capturedPayment.id,
                method: 'RAZORPAY',
                providerRefundId: rzpResult.id,
                amount: computedAmount,
                status: isConfirmedProcessed ? 'COMPLETED' : 'PROCESSING',
                ...(isConfirmedProcessed ? { settledAt: new Date() } : {}),
                auditNote:
                  auditNote || `Razorpay refund ${rzpResult.id} (status: ${rzpResult.status})`,
              },
            });

            if (isConfirmedProcessed) {
              await tx.payment.update({
                where: { id: capturedPayment.id },
                data: { status: 'REFUNDED' },
              });
            }

            await tx.order.update({
              where: { id: ret.orderId },
              data: { status: isConfirmedProcessed ? 'REFUNDED' : 'REFUND_INITIATED' },
            });
            await recordOrderStatusHistory(tx, {
              orderId: ret.orderId,
              previousStatus: ret.order.status,
              newStatus: isConfirmedProcessed ? 'REFUNDED' : 'REFUND_INITIATED',
              changedByRole: 'ADMIN',
              changedByEmail: req.admin!.email,
              note: `Razorpay refund ${rzpResult.id} (INR ${computedAmount})`,
            });

            return tx.returnRequest.update({
              where: { id: ret.id },
              data: { status: isConfirmedProcessed ? 'COMPLETED' : 'APPROVED' },
              include: { refund: true, exchange: true, orderItem: true },
            });
          });

          notifyReturnOrRefundOrExchange(
            ret.orderId,
            isConfirmedProcessed ? 'REFUND_COMPLETED' : 'REFUND_UPDATE',
            `Refund INR ${computedAmount} (${isConfirmedProcessed ? 'COMPLETED' : 'INITIATED'})`,
          ).catch((err) => console.error('Email refund alert error:', err));

          res.json({ returnRequest: approved });
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Razorpay refund API error';
          await prisma.refund.create({
            data: {
              returnRequestId: ret.id,
              orderId: ret.orderId,
              paymentId: capturedPayment.id,
              method: 'RAZORPAY',
              amount: computedAmount,
              status: 'FAILED',
              auditNote: `Razorpay refund failed: ${msg}`,
            },
          });
          res.status(502).json({
            error: `Razorpay refund failed and was recorded as FAILED: ${msg}`,
          });
          return;
        }
      }

      // COD manual refund workflow (never falsely COMPLETED until manual settlement is confirmed)
      const codApproved = await prisma.$transaction(async (tx) => {
        await tx.refund.create({
          data: {
            returnRequestId: ret.id,
            orderId: ret.orderId,
            paymentId: ret.order.payments[0]?.id || null,
            method: 'COD_MANUAL',
            amount: computedAmount,
            status: 'PROCESSING',
            auditNote:
              auditNote ||
              `Approved by admin ${req.admin!.email}; awaiting manual payout confirmation.`,
          },
        });

        await tx.order.update({
          where: { id: ret.orderId },
          data: { status: 'REFUND_INITIATED' },
        });
        await recordOrderStatusHistory(tx, {
          orderId: ret.orderId,
          previousStatus: ret.order.status,
          newStatus: 'REFUND_INITIATED',
          changedByRole: 'ADMIN',
          changedByEmail: req.admin!.email,
          note: `COD Refund INR ${computedAmount} approved`,
        });

        return tx.returnRequest.update({
          where: { id: ret.id },
          data: { status: 'APPROVED' },
          include: { refund: true, exchange: true, orderItem: true },
        });
      });

      notifyReturnOrRefundOrExchange(
        ret.orderId,
        'REFUND_UPDATE',
        `COD Refund INR ${computedAmount} approved (awaiting payout settlement)`,
      ).catch((err) => console.error('Email COD refund alert error:', err));

      res.json({ returnRequest: codApproved });
      return;
    }

    // Exchange Approval — reserves replacement inventory atomically
    if (!ret.exchange) {
      res.status(409).json({ error: 'Exchange record missing for this return request.' });
      return;
    }

    const approvedExchange = await prisma.$transaction(async (tx) => {
      await reserveInventoryAtomic(
        tx,
        [
          {
            productId: ret.exchange!.replacementProductId,
            variantId: ret.exchange!.replacementVariantId,
            quantity: ret.exchange!.quantity,
            productName: ret.exchange!.replacementProduct.name,
          },
        ],
        ret.orderId,
        `Exchange reservation for Return ${ret.id}`,
      );

      await tx.exchange.update({
        where: { id: ret.exchange!.id },
        data: { status: 'CONFIRMED' },
      });

      await tx.order.update({
        where: { id: ret.orderId },
        data: { status: 'EXCHANGE_PROCESSING' },
      });
      await recordOrderStatusHistory(tx, {
        orderId: ret.orderId,
        previousStatus: ret.order.status,
        newStatus: 'EXCHANGE_PROCESSING',
        changedByRole: 'ADMIN',
        changedByEmail: req.admin!.email,
        note: `Exchange approved for ${ret.exchange!.replacementProduct.name} x${ret.exchange!.quantity}`,
      });

      return tx.returnRequest.update({
        where: { id: ret.id },
        data: { status: 'APPROVED' },
        include: { refund: true, exchange: true, orderItem: true },
      });
    });

    notifyReturnOrRefundOrExchange(
      ret.orderId,
      'EXCHANGE_UPDATE',
      `Exchange approved for ${ret.exchange.replacementProduct.name} x${ret.exchange.quantity}`,
    ).catch((err) => console.error('Email exchange alert error:', err));

    res.json({ returnRequest: approvedExchange });
  } catch (err) {
    if (err instanceof CheckoutError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('Admin return decision error:', err);
    res.status(500).json({ error: 'Unable to process return request decision.' });
  }
});

// POST /api/admin/refunds/:refundId/settle (Confirm settlement of manual/processing refund)
router.post('/refunds/:refundId/settle', validateBody(settleRefundSchema), async (req, res) => {
  const refundId = String(req.params.refundId);
  const { auditNote } = req.body as z.infer<typeof settleRefundSchema>;

  const refund = await prisma.refund.findUnique({ where: { id: refundId } });
  if (!refund) {
    res.status(404).json({ error: 'Refund record not found.' });
    return;
  }
  if (refund.status === 'COMPLETED') {
    res.json({ refund });
    return;
  }
  if (refund.status === 'FAILED') {
    res.status(409).json({ error: 'Failed refund attempts cannot be settled as completed.' });
    return;
  }

  const settled = await prisma.$transaction(async (tx) => {
    const upd = await tx.refund.update({
      where: { id: refund.id },
      data: {
        status: 'COMPLETED',
        settledAt: new Date(),
        auditNote:
          auditNote || `${refund.auditNote ? `${refund.auditNote} | ` : ''}Settled by ${req.admin!.email}`,
      },
    });

    if (refund.paymentId) {
      await tx.payment.update({
        where: { id: refund.paymentId },
        data: { status: 'REFUNDED' },
      });
    }

    await tx.order.update({
      where: { id: refund.orderId },
      data: { status: 'REFUNDED' },
    });
    await recordOrderStatusHistory(tx, {
      orderId: refund.orderId,
      previousStatus: 'REFUND_INITIATED',
      newStatus: 'REFUNDED',
      changedByRole: 'ADMIN',
      changedByEmail: req.admin!.email,
      note: `Refund INR ${refund.amount} settled & completed`,
    });

    await tx.returnRequest.update({
      where: { id: refund.returnRequestId },
      data: { status: 'COMPLETED' },
    });

    return upd;
  });

  notifyReturnOrRefundOrExchange(
    refund.orderId,
    'REFUND_COMPLETED',
    `Refund INR ${refund.amount} settled & completed`,
  ).catch((err) => console.error('Email refund settle alert error:', err));

  res.json({ refund: settled });
});

// PATCH /api/admin/exchanges/:exchangeId/status
router.patch(
  '/exchanges/:exchangeId/status',
  validateBody(exchangeStatusSchema),
  async (req, res) => {
    const exchangeId = String(req.params.exchangeId);
    const { status } = req.body as z.infer<typeof exchangeStatusSchema>;

    const ex = await prisma.exchange.findUnique({
      where: { id: exchangeId },
      include: { returnRequest: true, replacementProduct: { select: { name: true } } },
    });
    if (!ex) {
      res.status(404).json({ error: 'Exchange not found.' });
      return;
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (status === 'DELIVERED' && ex.status !== 'DELIVERED') {
        const inv = await tx.inventory.findFirst({
          where: {
            productId: ex.replacementProductId,
            variantId: ex.replacementVariantId,
          },
        });
        if (inv) {
          const releaseReserved = Math.min(inv.reservedStock, ex.quantity);
          const deductCurrent = Math.min(inv.currentStock, ex.quantity);
          await tx.inventory.update({
            where: { id: inv.id },
            data: {
              reservedStock: { decrement: releaseReserved },
              currentStock: { decrement: deductCurrent },
              soldQuantity: { increment: ex.quantity },
            },
          });
        }
        await tx.returnRequest.update({
          where: { id: ex.returnRequestId },
          data: { status: 'COMPLETED' },
        });
        await tx.order.update({
          where: { id: ex.returnRequest.orderId },
          data: { status: 'DELIVERED' },
        });
      } else if (status === 'CANCELLED' && ex.status === 'CONFIRMED') {
        await releaseInventoryAtomic(
          tx,
          ex.returnRequest.orderId,
          `Exchange ${ex.id} cancelled`,
        );
      }

      return tx.exchange.update({
        where: { id: ex.id },
        data: { status },
      });
    });

    notifyReturnOrRefundOrExchange(
      ex.returnRequest.orderId,
      'EXCHANGE_UPDATE',
      `Exchange ${ex.replacementProduct.name}: ${status}`,
    ).catch((err) => console.error('Email exchange status error:', err));

    res.json({ exchange: updated });
  },
);

export default router;
