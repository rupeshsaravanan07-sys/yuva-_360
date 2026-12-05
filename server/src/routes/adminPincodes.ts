import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireAdminAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';

const router = Router();
router.use(requireAdminAuth(['SUPER_ADMIN', 'ADMIN']));

const pinRateSchema = z.object({
  pincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'PIN code must be 6 digits')
    .refine(
      (pin) => {
        const n = Number(pin);
        return n >= 600001 && n <= 643253;
      },
      { message: 'Only Tamil Nadu PIN codes (600001–643253) are allowed.' },
    ),
  district: z.string().trim().min(2).max(80),
  area: z.string().trim().min(2).max(120),
  deliveryCharge: z.number().int().min(0).max(5000),
  estimatedDaysMin: z.number().int().min(1).max(30),
  estimatedDaysMax: z.number().int().min(1).max(30),
  codAvailable: z.boolean().default(true),
  serviceable: z.boolean().default(true),
});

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

// PATCH /api/admin/pincodes/:pincode
router.patch('/:pincode', validateBody(pinRateSchema.partial()), async (req, res) => {
  try {
    const pin = String(req.params.pincode).trim();
    const existing = await prisma.deliveryPincodeRate.findUnique({ where: { pincode: pin } });
    if (!existing) {
      res.status(404).json({ error: 'PIN code rate not found.' });
      return;
    }

    const patch = req.body as Partial<z.infer<typeof pinRateSchema>>;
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
