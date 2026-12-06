import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireAdminAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';

const router = Router();
router.use(requireAdminAuth(['SUPER_ADMIN', 'ADMIN']));

const tnPinSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'PIN code must be 6 digits')
  .refine(
    (pin) => {
      const n = Number(pin);
      return n >= 600001 && n <= 643253;
    },
    { message: 'Only Tamil Nadu PIN codes (600001–643253) are allowed.' },
  );

const pinRateSchema = z.object({
  pincode: tnPinSchema,
  district: z.string().trim().min(2).max(80),
  area: z.string().trim().min(2).max(120),
  deliveryCharge: z.number().int().min(0).max(5000),
  estimatedDaysMin: z.number().int().min(1).max(30).default(1),
  estimatedDaysMax: z.number().int().min(1).max(30).default(3),
  codAvailable: z.boolean().default(true),
  serviceable: z.boolean().default(true),
});

const pinRatePatchSchema = z
  .object({
    district: z.string().trim().min(2).max(80).optional(),
    area: z.string().trim().min(2).max(120).optional(),
    deliveryCharge: z.number().int().min(0).max(5000).optional(),
    estimatedDaysMin: z.number().int().min(1).max(30).optional(),
    estimatedDaysMax: z.number().int().min(1).max(30).optional(),
    codAvailable: z.boolean().optional(),
    serviceable: z.boolean().optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: 'At least one field to update is required.',
  });

const bulkPinPatchSchema = z
  .object({
    pincodes: z.array(tnPinSchema).min(1).max(5000).optional(),
    district: z.string().trim().min(2).max(80).optional(),
    deliveryCharge: z.number().int().min(0).max(5000).optional(),
    estimatedDaysMin: z.number().int().min(1).max(30).optional(),
    estimatedDaysMax: z.number().int().min(1).max(30).optional(),
    codAvailable: z.boolean().optional(),
    serviceable: z.boolean().optional(),
  })
  .refine((d) => Boolean(d.pincodes?.length || d.district), {
    message: 'Specify pincodes or district to update.',
  })
  .refine(
    (d) =>
      d.deliveryCharge !== undefined ||
      d.estimatedDaysMin !== undefined ||
      d.estimatedDaysMax !== undefined ||
      d.codAvailable !== undefined ||
      d.serviceable !== undefined,
    { message: 'At least one field to update is required.' },
  );

// GET /api/admin/pincodes
router.get('/', async (_req, res) => {
  const pincodes = await prisma.deliveryPincodeRate.findMany({
    orderBy: [{ district: 'asc' }, { pincode: 'asc' }],
  });
  res.json({ pincodes });
});

// POST /api/admin/pincodes
router.post('/', validateBody(pinRateSchema), async (req, res) => {
  try {
    const data = req.body as z.infer<typeof pinRateSchema>;
    if (data.estimatedDaysMax < data.estimatedDaysMin) {
      res.status(400).json({ error: 'estimatedDaysMax must be >= estimatedDaysMin.' });
      return;
    }

    const existing = await prisma.deliveryPincodeRate.findUnique({
      where: { pincode: data.pincode },
    });
    if (existing) {
      res.status(409).json({ error: `PIN code ${data.pincode} already exists.` });
      return;
    }

    const created = await prisma.deliveryPincodeRate.create({
      data: { ...data, state: 'Tamil Nadu' },
    });
    res.status(201).json({ pincode: created });
  } catch (err) {
    console.error('Create PIN rate error:', err);
    res.status(500).json({ error: 'Failed to create PIN code rate.' });
  }
});

// PATCH /api/admin/pincodes/bulk
router.patch('/bulk', validateBody(bulkPinPatchSchema), async (req, res) => {
  try {
    const {
      pincodes,
      district,
      deliveryCharge,
      estimatedDaysMin,
      estimatedDaysMax,
      codAvailable,
      serviceable,
    } = req.body as z.infer<typeof bulkPinPatchSchema>;

    if (
      estimatedDaysMin !== undefined &&
      estimatedDaysMax !== undefined &&
      estimatedDaysMax < estimatedDaysMin
    ) {
      res.status(400).json({ error: 'estimatedDaysMax must be >= estimatedDaysMin.' });
      return;
    }

    const updateData = {
      ...(deliveryCharge !== undefined ? { deliveryCharge } : {}),
      ...(estimatedDaysMin !== undefined ? { estimatedDaysMin } : {}),
      ...(estimatedDaysMax !== undefined ? { estimatedDaysMax } : {}),
      ...(codAvailable !== undefined ? { codAvailable } : {}),
      ...(serviceable !== undefined ? { serviceable } : {}),
    };

    let updatedCount = 0;
    if (pincodes && pincodes.length > 0) {
      await prisma.$transaction(async (tx) => {
        for (let i = 0; i < pincodes.length; i += 400) {
          const batch = pincodes.slice(i, i + 400);
          const result = await tx.deliveryPincodeRate.updateMany({
            where: { pincode: { in: batch } },
            data: updateData,
          });
          updatedCount += result.count;
        }
      });
    } else if (district) {
      const result = await prisma.deliveryPincodeRate.updateMany({
        where: { district },
        data: updateData,
      });
      updatedCount = result.count;
    }

    res.json({ updatedCount });
  } catch (err) {
    console.error('Bulk update PIN rates error:', err);
    res.status(500).json({ error: 'Failed to bulk update PIN code rates.' });
  }
});

// PATCH /api/admin/pincodes/:pincode
router.patch('/:pincode', validateBody(pinRatePatchSchema), async (req, res) => {
  try {
    const pin = String(req.params.pincode).trim();
    const existing = await prisma.deliveryPincodeRate.findUnique({ where: { pincode: pin } });
    if (!existing) {
      res.status(404).json({ error: 'PIN code rate not found.' });
      return;
    }

    const patch = req.body as z.infer<typeof pinRatePatchSchema>;
    const nextMin = patch.estimatedDaysMin ?? existing.estimatedDaysMin;
    const nextMax = patch.estimatedDaysMax ?? existing.estimatedDaysMax;
    if (nextMax < nextMin) {
      res.status(400).json({ error: 'estimatedDaysMax must be >= estimatedDaysMin.' });
      return;
    }

    const updated = await prisma.deliveryPincodeRate.update({
      where: { pincode: pin },
      data: { ...patch, state: 'Tamil Nadu' },
    });
    res.json({ pincode: updated });
  } catch (err) {
    console.error('Update PIN rate error:', err);
    res.status(500).json({ error: 'Failed to update PIN code rate.' });
  }
});

// DELETE /api/admin/pincodes/:pincode
router.delete('/:pincode', async (req, res) => {
  const pin = String(req.params.pincode).trim();
  const existing = await prisma.deliveryPincodeRate.findUnique({ where: { pincode: pin } });
  if (!existing) {
    res.status(404).json({ error: 'PIN code rate not found.' });
    return;
  }
  await prisma.deliveryPincodeRate.delete({ where: { pincode: pin } });
  res.json({ message: 'PIN code rate deleted.' });
});

export default router;
