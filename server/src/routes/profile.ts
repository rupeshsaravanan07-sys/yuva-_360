import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireCustomerAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';

const router = Router();
router.use(requireCustomerAuth);

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(100),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email('Enter a valid email address')
    .nullable()
    .optional()
    .or(z.literal('')),
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number')
    .nullable()
    .optional(),
});

const addressSchema = z.object({
  label: z.string().trim().min(1).max(30).default('Home'),
  recipientName: z.string().trim().min(2, 'Recipient name is required').max(100),
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'),
  addressLine1: z.string().trim().min(4, 'Address line 1 is required').max(200),
  addressLine2: z.string().trim().max(200).optional().or(z.literal('')),
  landmark: z.string().trim().max(120).optional().or(z.literal('')),
  city: z.string().trim().min(2, 'City is required').max(80),
  district: z.string().trim().min(2, 'District is required').max(80),
  state: z
    .string()
    .trim()
    .refine((v) => v.toLowerCase() === 'tamil nadu', {
      message: 'Delivery is restricted to Tamil Nadu addresses only.',
    })
    .default('Tamil Nadu'),
  pincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'PIN code must be 6 digits')
    .refine(
      (pin) => {
        const n = Number(pin);
        return n >= 600001 && n <= 643253;
      },
      { message: 'PIN code must be within Tamil Nadu (600001–643253).' },
    ),
  isDefault: z.boolean().optional().default(false),
});

// GET /api/profile
router.get('/', async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.customer!.id },
    select: {
      id: true,
      email: true,
      fullName: true,
      phone: true,
      googleId: true,
      emailVerifiedAt: true,
      passwordHash: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  res.json({
    profile: user
      ? {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          phone: user.phone,
          emailVerified: Boolean(user.emailVerifiedAt),
          hasPassword: Boolean(user.passwordHash),
          googleLinked: Boolean(user.googleId),
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        }
      : null,
  });
});

// PATCH /api/profile
router.patch('/', validateBody(updateProfileSchema), async (req, res) => {
  try {
    const { fullName, email, phone } = req.body as z.infer<typeof updateProfileSchema>;
    const cleanPhone = phone === undefined ? undefined : phone || null;
    const cleanEmail = email === undefined ? undefined : email || null;

    if (cleanPhone) {
      const conflict = await prisma.user.findFirst({
        where: { phone: cleanPhone, NOT: { id: req.customer!.id } },
        select: { id: true },
      });
      if (conflict) {
        res.status(409).json({ error: 'Phone number is already linked to another account.' });
        return;
      }
    }

    if (cleanEmail) {
      const emailConflict = await prisma.user.findFirst({
        where: { email: cleanEmail, NOT: { id: req.customer!.id } },
        select: { id: true },
      });
      if (emailConflict) {
        res.status(409).json({ error: 'Email is already linked to another account.' });
        return;
      }
    }

    const emailChanged = cleanEmail !== undefined && cleanEmail !== req.customer!.email;
    const updated = await prisma.user.update({
      where: { id: req.customer!.id },
      data: {
        fullName,
        ...(cleanEmail !== undefined ? { email: cleanEmail } : {}),
        ...(emailChanged
          ? {
              emailVerifiedAt: null,
              emailVerifyTokenHash: null,
              emailVerifyTokenExpiresAt: null,
            }
          : {}),
        ...(cleanPhone !== undefined ? { phone: cleanPhone } : {}),
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        emailVerifiedAt: true,
        updatedAt: true,
      },
    });
    res.json({ profile: updated });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});

// GET /api/profile/addresses
router.get('/addresses', async (req, res) => {
  const addresses = await prisma.customerAddress.findMany({
    where: { userId: req.customer!.id },
    orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
  });
  res.json({ addresses });
});

// POST /api/profile/addresses
router.post('/addresses', validateBody(addressSchema), async (req, res) => {
  try {
    const data = req.body as z.infer<typeof addressSchema>;
    const userId = req.customer!.id;

    const created = await prisma.$transaction(async (tx) => {
      const existingCount = await tx.customerAddress.count({ where: { userId } });
      const shouldBeDefault = data.isDefault || existingCount === 0;

      if (shouldBeDefault) {
        await tx.customerAddress.updateMany({
          where: { userId, isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.customerAddress.create({
        data: {
          userId,
          label: data.label,
          recipientName: data.recipientName,
          phone: data.phone,
          addressLine1: data.addressLine1,
          addressLine2: data.addressLine2 || null,
          landmark: data.landmark || null,
          city: data.city,
          district: data.district,
          state: 'Tamil Nadu',
          pincode: data.pincode,
          isDefault: shouldBeDefault,
        },
      });
    });

    res.status(201).json({ address: created });
  } catch (err) {
    console.error('Add address error:', err);
    res.status(500).json({ error: 'Unable to save address.' });
  }
});

// PATCH /api/profile/addresses/:id
router.patch('/addresses/:id', validateBody(addressSchema.partial()), async (req, res) => {
  try {
    const userId = req.customer!.id;
    const addressId = String(req.params.id);
    const existing = await prisma.customerAddress.findFirst({
      where: { id: addressId, userId },
    });

    if (!existing) {
      res.status(404).json({ error: 'Address not found.' });
      return;
    }

    const patch = req.body as Partial<z.infer<typeof addressSchema>>;
    const updated = await prisma.$transaction(async (tx) => {
      if (patch.isDefault) {
        await tx.customerAddress.updateMany({
          where: { userId, isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.customerAddress.update({
        where: { id: addressId },
        data: {
          ...patch,
          ...(patch.addressLine2 !== undefined
            ? { addressLine2: patch.addressLine2 || null }
            : {}),
          ...(patch.landmark !== undefined ? { landmark: patch.landmark || null } : {}),
          state: 'Tamil Nadu',
        },
      });
    });

    res.json({ address: updated });
  } catch (err) {
    console.error('Edit address error:', err);
    res.status(500).json({ error: 'Unable to update address.' });
  }
});

// PATCH /api/profile/addresses/:id/default
router.patch('/addresses/:id/default', async (req, res) => {
  try {
    const userId = req.customer!.id;
    const addressId = String(req.params.id);
    const existing = await prisma.customerAddress.findFirst({
      where: { id: addressId, userId },
    });

    if (!existing) {
      res.status(404).json({ error: 'Address not found.' });
      return;
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.customerAddress.updateMany({
        where: { userId, isDefault: true },
        data: { isDefault: false },
      });
      return tx.customerAddress.update({
        where: { id: addressId },
        data: { isDefault: true },
      });
    });

    res.json({ address: updated });
  } catch (err) {
    console.error('Set default address error:', err);
    res.status(500).json({ error: 'Unable to update default address.' });
  }
});

// DELETE /api/profile/addresses/:id
router.delete('/addresses/:id', async (req, res) => {
  try {
    const userId = req.customer!.id;
    const addressId = String(req.params.id);
    const existing = await prisma.customerAddress.findFirst({
      where: { id: addressId, userId },
    });

    if (!existing) {
      res.status(404).json({ error: 'Address not found.' });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.customerAddress.delete({ where: { id: addressId } });
      if (existing.isDefault) {
        const next = await tx.customerAddress.findFirst({
          where: { userId },
          orderBy: { updatedAt: 'desc' },
        });
        if (next) {
          await tx.customerAddress.update({
            where: { id: next.id },
            data: { isDefault: true },
          });
        }
      }
    });

    res.json({ message: 'Address deleted.' });
  } catch (err) {
    console.error('Delete address error:', err);
    res.status(500).json({ error: 'Unable to delete address.' });
  }
});

// GET /api/profile/orders (previous orders)
router.get('/orders', async (req, res) => {
  const orders = await prisma.order.findMany({
    where: { userId: req.customer!.id },
    orderBy: { createdAt: 'desc' },
    include: {
      items: true,
      payments: {
        select: {
          id: true,
          method: true,
          status: true,
          amount: true,
          createdAt: true,
        },
      },
      invoice: {
        select: { id: true, invoiceNumber: true, issuedAt: true },
      },
    },
  });
  res.json({ orders });
});

export default router;
