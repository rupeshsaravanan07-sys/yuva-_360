import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireAdminAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { checkAndNotifyInventoryAlerts } from '../services/notificationService';

const router = Router();

const adjustStockSchema = z.object({
  inventoryId: z.string().min(1),
  quantityDelta: z.number().int().refine((n) => n !== 0, 'Delta cannot be zero'),
  note: z.string().trim().max(250).optional(),
});

// GET /api/inventory/:productId (public stock availability view — never exposes internal admin history)
router.get('/:productId', async (req, res) => {
  const rows = await prisma.inventory.findMany({
    where: { productId: String(req.params.productId) },
    select: {
      id: true,
      productId: true,
      variantId: true,
      currentStock: true,
      reservedStock: true,
      minStockAlert: true,
      updatedAt: true,
    },
  });

  if (rows.length === 0) {
    res.status(404).json({ error: 'Inventory records not found for this product.' });
    return;
  }

  res.json({
    inventory: rows.map((r) => {
      const availableStock = Math.max(0, r.currentStock - r.reservedStock);
      return {
        id: r.id,
        productId: r.productId,
        variantId: r.variantId,
        availableStock,
        inStock: availableStock > 0,
        lowStock: availableStock > 0 && availableStock <= r.minStockAlert,
        updatedAt: r.updatedAt,
      };
    }),
  });
});

// POST /api/inventory/adjust (Admin-only atomic stock adjustment + StockMovementHistory)
router.post(
  '/adjust',
  requireAdminAuth(['SUPER_ADMIN', 'ADMIN']),
  validateBody(adjustStockSchema),
  async (req, res) => {
    try {
      const { inventoryId, quantityDelta, note } = req.body as z.infer<typeof adjustStockSchema>;

      const updated = await prisma.$transaction(async (tx) => {
        const inv = await tx.inventory.findUnique({ where: { id: inventoryId } });
        if (!inv) {
          throw new Error('NOT_FOUND');
        }
        const nextStock = inv.currentStock + quantityDelta;
        if (nextStock < inv.reservedStock) {
          throw new Error('BELOW_RESERVED');
        }

        const saved = await tx.inventory.update({
          where: { id: inventoryId },
          data: { currentStock: nextStock },
        });

        await tx.stockMovementHistory.create({
          data: {
            inventoryId: inv.id,
            productId: inv.productId,
            variantId: inv.variantId,
            changeType: 'ADMIN_ADJUSTMENT',
            quantityDelta,
            previousStock: inv.currentStock,
            newStock: nextStock,
            note: note || `Adjusted by admin ${req.admin!.email}`,
          },
        });

        return saved;
      });

      res.json({ inventory: updated });
      checkAndNotifyInventoryAlerts([updated.id]).catch((err) => {
        console.error('Inventory alert email error:', err);
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'NOT_FOUND') {
        res.status(404).json({ error: 'Inventory record not found.' });
        return;
      }
      if (err instanceof Error && err.message === 'BELOW_RESERVED') {
        res.status(409).json({
          error: 'Current stock cannot drop below reserved stock for active orders.',
        });
        return;
      }
      console.error('Inventory adjust error:', err);
      res.status(500).json({ error: 'Failed to adjust stock.' });
    }
  },
);

export default router;
