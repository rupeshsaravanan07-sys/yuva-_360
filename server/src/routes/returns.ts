import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireCustomerAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { recordOrderStatusHistory } from '../services/checkoutService';
import { notifyReturnOrRefundOrExchange } from '../services/notificationService';

const router = Router();

const evidenceDir = path.resolve(process.cwd(), 'public', 'uploads', 'returns');
fs.mkdirSync(evidenceDir, { recursive: true });

const evidenceStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, evidenceDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
    cb(null, `ret-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${safeExt}`);
  },
});

const uploadEvidence = multer({
  storage: evidenceStorage,
  limits: { fileSize: 5 * 1024 * 1024, files: 4 },
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG, PNG, and WebP supporting images are allowed.'));
    }
  },
});

export async function getOrCreateReturnPolicy() {
  return prisma.returnPolicy.upsert({
    where: { id: 'default' },
    update: {},
    create: {
      id: 'default',
      returnsEnabled: true,
      allowRefund: true,
      allowExchange: true,
      returnWindowDays: null,
      refundPercentage: null,
      requireEvidenceImages: false,
      policySummary:
        'Return, refund, and exchange eligibility is governed by the administrator-configured store policy.',
    },
  });
}

const createReturnSchema = z.object({
  orderId: z.string().min(1),
  orderItemId: z.string().min(1),
  requestType: z.enum(['REFUND', 'EXCHANGE']),
  quantity: z.number().int().min(1).max(20),
  reason: z.string().trim().min(3, 'Return reason is required').max(200),
  comments: z.string().trim().max(1000).optional(),
  evidenceImages: z.array(z.string().trim().min(1)).max(4).default([]),
  replacementProductId: z.string().min(1).optional(),
  replacementVariantId: z.string().min(1).optional().nullable(),
});

// GET /api/returns/policy (Publicly readable return policy before submission)
router.get('/policy', async (_req, res) => {
  const policy = await getOrCreateReturnPolicy();
  res.json({ policy });
});

// POST /api/returns/upload-evidence (Customer supporting photo upload)
router.post('/upload-evidence', requireCustomerAuth, (req, res) => {
  uploadEvidence.array('images', 4)(req, res, (err) => {
    if (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Image upload failed' });
      return;
    }
    const files = (req.files as Express.Multer.File[]) ?? [];
    const urls = files.map((f) => `/uploads/returns/${f.filename}`);
    res.status(201).json({ urls });
  });
});

// GET /api/returns (Customer's return/exchange history)
router.get('/', requireCustomerAuth, async (req, res) => {
  const returns = await prisma.returnRequest.findMany({
    where: { userId: req.customer!.id },
    orderBy: { createdAt: 'desc' },
    include: {
      order: { select: { orderNumber: true, createdAt: true, paymentMethod: true } },
      orderItem: {
        select: { productName: true, variantLabel: true, quantity: true, unitPrice: true },
      },
      refund: true,
      exchange: {
        include: {
          replacementProduct: { select: { id: true, name: true } },
          replacementVariant: { select: { id: true, label: true } },
        },
      },
    },
  });

  res.json({ returns });
});

// POST /api/returns (Submit return or exchange request)
router.post('/', requireCustomerAuth, validateBody(createReturnSchema), async (req, res) => {
  try {
    const userId = req.customer!.id;
    const data = req.body as z.infer<typeof createReturnSchema>;
    const policy = await getOrCreateReturnPolicy();

    if (!policy.returnsEnabled) {
      res.status(409).json({ error: 'Returns and exchanges are currently closed by store policy.' });
      return;
    }
    if (data.requestType === 'REFUND' && !policy.allowRefund) {
      res.status(409).json({ error: 'Refund requests are not permitted under the current store policy.' });
      return;
    }
    if (data.requestType === 'EXCHANGE' && !policy.allowExchange) {
      res.status(409).json({ error: 'Exchanges are not permitted under the current store policy.' });
      return;
    }
    if (policy.requireEvidenceImages && data.evidenceImages.length === 0) {
      res.status(400).json({ error: 'Supporting images are required by store return policy.' });
      return;
    }

    const order = await prisma.order.findFirst({
      where: { id: data.orderId, userId },
      include: { items: true },
    });
    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    if (!['DELIVERED', 'RETURN_REQUESTED'].includes(order.status)) {
      res.status(409).json({
        error: `Only delivered orders are eligible for returns or exchanges (current status: ${order.status}).`,
      });
      return;
    }

    if (policy.returnWindowDays !== null) {
      const daysSinceDelivery =
        (Date.now() - order.updatedAt.getTime()) / (1000 * 60 * 60 * 24);
      if (daysSinceDelivery > policy.returnWindowDays) {
        res.status(409).json({
          error: `Return window of ${policy.returnWindowDays} day(s) has expired for this order.`,
        });
        return;
      }
    }

    const item = order.items.find((i) => i.id === data.orderItemId);
    if (!item) {
      res.status(404).json({ error: 'Ordered product item not found in this order.' });
      return;
    }

    const existingRequests = await prisma.returnRequest.findMany({
      where: {
        orderItemId: item.id,
        status: { not: 'REJECTED' },
      },
      select: { quantity: true },
    });
    const usedQty = existingRequests.reduce((sum, r) => sum + r.quantity, 0);
    if (usedQty + data.quantity > item.quantity) {
      res.status(409).json({
        error: `Requested quantity (${data.quantity}) exceeds remaining returnable quantity (${Math.max(0, item.quantity - usedQty)}).`,
      });
      return;
    }

    if (data.requestType === 'EXCHANGE') {
      if (!data.replacementProductId) {
        res.status(400).json({ error: 'Replacement product must be selected for an exchange.' });
        return;
      }
      const repInv = await prisma.inventory.findFirst({
        where: {
          productId: data.replacementProductId,
          ...(data.replacementVariantId ? { variantId: data.replacementVariantId } : {}),
        },
        include: { product: { select: { name: true, isActive: true } } },
      });
      if (!repInv || !repInv.product.isActive) {
        res.status(404).json({ error: 'Selected replacement product/variant is unavailable.' });
        return;
      }
      const available = repInv.currentStock - repInv.reservedStock;
      if (available < data.quantity) {
        res.status(409).json({
          error: `Insufficient stock for replacement item ${repInv.product.name}. Only ${Math.max(0, available)} unit(s) available.`,
        });
        return;
      }
    }

    const created = await prisma.$transaction(async (tx) => {
      const ret = await tx.returnRequest.create({
        data: {
          orderId: order.id,
          orderItemId: item.id,
          userId,
          requestType: data.requestType,
          quantity: data.quantity,
          reason: data.reason,
          comments: data.comments || null,
          evidenceImagesJson: JSON.stringify(data.evidenceImages),
          status: 'PENDING',
        },
      });

      if (data.requestType === 'EXCHANGE' && data.replacementProductId) {
        await tx.exchange.create({
          data: {
            returnRequestId: ret.id,
            replacementProductId: data.replacementProductId,
            replacementVariantId: data.replacementVariantId || null,
            quantity: data.quantity,
            status: 'PENDING',
          },
        });
      }

      if (order.status === 'DELIVERED') {
        await tx.order.update({
          where: { id: order.id },
          data: { status: 'RETURN_REQUESTED' },
        });
        await recordOrderStatusHistory(tx, {
          orderId: order.id,
          previousStatus: order.status,
          newStatus: 'RETURN_REQUESTED',
          changedByRole: 'CUSTOMER',
          changedByEmail: req.customer!.email,
          note: `Return/Exchange requested: ${item.productName} x${data.quantity}`,
        });
      }

      return tx.returnRequest.findUniqueOrThrow({
        where: { id: ret.id },
        include: {
          orderItem: true,
          refund: true,
          exchange: {
            include: {
              replacementProduct: { select: { id: true, name: true } },
              replacementVariant: { select: { id: true, label: true } },
            },
          },
        },
      });
    });

    notifyReturnOrRefundOrExchange(
      order.id,
      'RETURN_SUBMITTED',
      `${item.productName} x${data.quantity} (${data.requestType})`,
    ).catch((err) => console.error('Email return submit alert error:', err));

    res.status(201).json({ returnRequest: created });
  } catch (err) {
    console.error('Create return request error:', err);
    res.status(500).json({ error: 'Unable to submit return request.' });
  }
});

export default router;
