import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireAdminAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { recordOrderStatusHistory } from '../services/checkoutService';
import {
  checkAndNotifyInventoryAlerts,
  notifyOrderStatusChange,
} from '../services/notificationService';

const router = Router();
router.use(requireAdminAuth(['SUPER_ADMIN', 'ADMIN', 'DELIVERY_STAFF']));

const updateAssignmentStatusSchema = z.object({
  status: z.enum(['PICKED_UP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED']),
  note: z.string().trim().max(300).optional(),
  codCollected: z.boolean().optional(),
  deliveryConfirmation: z.string().trim().max(250).optional(),
});

// GET /api/delivery/assignments (Assigned deliveries for DELIVERY_STAFF or all for ADMIN)
router.get('/assignments', async (req, res) => {
  const isStaff = req.admin!.role === 'DELIVERY_STAFF';
  const staffFilter = typeof req.query.staffId === 'string' ? req.query.staffId : undefined;

  const assignments = await prisma.deliveryAssignment.findMany({
    where: isStaff
      ? { staffId: req.admin!.id }
      : staffFilter
        ? { staffId: staffFilter }
        : undefined,
    orderBy: { updatedAt: 'desc' },
    include: {
      staff: { select: { id: true, fullName: true, email: true, role: true } },
      order: {
        include: {
          user: { select: { id: true, fullName: true, email: true, phone: true } },
          items: true,
        },
      },
    },
  });

  res.json({ assignments });
});

// PATCH /api/delivery/assignments/:orderId/status
router.patch(
  '/assignments/:orderId/status',
  validateBody(updateAssignmentStatusSchema),
  async (req, res) => {
    try {
      const orderId = String(req.params.orderId);
      const { status: nextDeliveryStatus, note, codCollected, deliveryConfirmation } =
        req.body as z.infer<typeof updateAssignmentStatusSchema>;

      const assignment = await prisma.deliveryAssignment.findUnique({
        where: { orderId },
        include: {
          order: { include: { items: true } },
        },
      });
      if (!assignment) {
        res.status(404).json({ error: 'Delivery assignment not found for this order.' });
        return;
      }

      if (
        req.admin!.role === 'DELIVERY_STAFF' &&
        assignment.staffId !== req.admin!.id
      ) {
        res.status(403).json({ error: 'This delivery is assigned to another staff member.' });
        return;
      }

      const order = assignment.order;
      if (['CANCELLED', 'DELIVERED', 'REFUNDED'].includes(order.status)) {
        res.status(409).json({
          error: `Order is already in terminal status ${order.status}.`,
        });
        return;
      }

      const targetOrderStatus =
        nextDeliveryStatus === 'PICKED_UP'
          ? order.status
          : nextDeliveryStatus;

      if (nextDeliveryStatus === 'DELIVERY_FAILED' && (!note || note.length < 3)) {
        res.status(400).json({ error: 'Provide a reason note when marking delivery failed.' });
        return;
      }

      const deductedInventoryIds: string[] = [];
      const updated = await prisma.$transaction(async (tx) => {
        if (nextDeliveryStatus === 'DELIVERED' && order.status !== 'DELIVERED') {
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
                note: `Delivered by ${req.admin!.email}`,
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

        const updatedAssignment = await tx.deliveryAssignment.update({
          where: { id: assignment.id },
          data: {
            status: nextDeliveryStatus,
            ...(nextDeliveryStatus === 'DELIVERED'
              ? {
                  deliveredAt: new Date(),
                  codCollected: codCollected ?? assignment.codAmountToCollect > 0,
                  deliveryConfirmation:
                    deliveryConfirmation || `Confirmed by ${req.admin!.fullName}`,
                  failedReason: null,
                }
              : {}),
            ...(nextDeliveryStatus === 'DELIVERY_FAILED'
              ? { failedReason: note || 'Delivery attempt failed' }
              : {}),
          },
        });

        let updatedOrder = order;
        if (targetOrderStatus !== order.status) {
          updatedOrder = await tx.order.update({
            where: { id: order.id },
            data: {
              status: targetOrderStatus,
              ...(nextDeliveryStatus === 'DELIVERED' && order.paymentMethod === 'COD'
                ? { paymentStatus: 'PAID' }
                : {}),
            },
            include: { items: true },
          });

          await recordOrderStatusHistory(tx, {
            orderId: order.id,
            previousStatus: order.status,
            newStatus: targetOrderStatus,
            changedByRole: req.admin!.role === 'DELIVERY_STAFF' ? 'DELIVERY_STAFF' : 'ADMIN',
            changedByEmail: req.admin!.email,
            note: note || `Delivery status: ${nextDeliveryStatus}`,
          });
        } else {
          await recordOrderStatusHistory(tx, {
            orderId: order.id,
            previousStatus: order.status,
            newStatus: order.status,
            changedByRole: req.admin!.role === 'DELIVERY_STAFF' ? 'DELIVERY_STAFF' : 'ADMIN',
            changedByEmail: req.admin!.email,
            note: note || 'Picked up for dispatch',
          });
        }

        return { assignment: updatedAssignment, order: updatedOrder };
      });

      res.json(updated);

      if (targetOrderStatus !== order.status) {
        notifyOrderStatusChange(order.id, targetOrderStatus, note).catch((err) => {
          console.error('Delivery email status notification error:', err);
        });
      }
      if (deductedInventoryIds.length > 0) {
        checkAndNotifyInventoryAlerts(deductedInventoryIds).catch((err) => {
          console.error('Delivery inventory alert error:', err);
        });
      }
    } catch (err) {
      console.error('Delivery status update error:', err);
      res.status(500).json({ error: 'Unable to update delivery status.' });
    }
  },
);

export default router;
