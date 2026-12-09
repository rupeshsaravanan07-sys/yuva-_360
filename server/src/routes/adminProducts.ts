import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireAdminAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { checkAndNotifyInventoryAlerts } from '../services/notificationService';

const router = Router();
router.use(requireAdminAuth(['SUPER_ADMIN', 'ADMIN']));

// Configure safe local product image uploads in public/uploads/products
const uploadDir = path.resolve(process.cwd(), 'public', 'uploads', 'products');
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext) ? ext : '.jpg';
    cb(null, `prod-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 8 },
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG, PNG, and WebP product images are allowed.'));
    }
  },
});

const categorySchema = z.object({
  name: z.string().trim().min(2).max(60),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/, 'Slug may only contain lowercase letters, numbers, and hyphens'),
  tagline: z.string().trim().max(200).optional(),
  environmentLabel: z.string().trim().max(60).optional(),
  accentColor: z.string().trim().max(20).optional(),
  coverImage: z.string().trim().optional(),
  sortOrder: z.number().int().min(0).default(10),
  isActive: z.boolean().default(true),
});

const variantInputSchema = z.object({
  id: z.string().optional(),
  label: z.string().trim().min(1).max(60),
  sizeOrWeight: z.string().trim().min(1).max(80),
  colorName: z.string().trim().min(1).max(50).default('Standard'),
  colorHex: z.string().trim().max(20).default('#C8FF00'),
  priceDelta: z.number().int().default(0),
  stock: z.number().int().min(0).default(0),
  minStockAlert: z.number().int().min(0).default(5),
});

const productSchema = z.object({
  categoryId: z.string().min(1),
  name: z.string().trim().min(2).max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  sku: z.string().trim().max(60).optional(),
  brand: z.string().trim().min(1).max(80),
  shortDescription: z.string().trim().min(2).max(300),
  description: z.string().trim().min(2).max(5000),
  price: z.number().int().min(1),
  originalPrice: z.number().int().min(1).optional(),
  specs: z.array(z.object({ label: z.string().trim(), value: z.string().trim() })).default([]),
  images: z.array(z.string().trim().min(1)).default([]),
  variants: z.array(variantInputSchema).min(1, 'Add at least one size/variant with stock'),
  isNewArrival: z.boolean().default(false),
  isBestSeller: z.boolean().default(false),
  isTrending: z.boolean().default(false),
  isRecommended: z.boolean().default(false),
  isSpecialOffer: z.boolean().default(false),
  offerTag: z.string().trim().max(40).optional().nullable(),
  isActive: z.boolean().default(true),
});

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// POST /api/admin/uploads (Multi-image upload)
router.post('/uploads', (req, res) => {
  upload.array('images', 8)(req, res, (err) => {
    if (err) {
      res.status(400).json({ error: err.message || 'Image upload failed.' });
      return;
    }
    const files = (req.files as Express.Multer.File[]) || [];
    const urls = files.map((f) => `/uploads/products/${f.filename}`);
    res.status(201).json({ urls });
  });
});

// GET /api/admin/categories
router.get('/categories', async (_req, res) => {
  const categories = await prisma.productCategory.findMany({
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { _count: { select: { products: true } } },
  });
  res.json({ categories });
});

// POST /api/admin/categories
router.post('/categories', validateBody(categorySchema), async (req, res) => {
  try {
    const data = req.body as z.infer<typeof categorySchema>;
    const existing = await prisma.productCategory.findFirst({
      where: { OR: [{ slug: data.slug }, { name: data.name }] },
    });
    if (existing) {
      res.status(409).json({ error: 'Category with this name or slug already exists.' });
      return;
    }
    const category = await prisma.productCategory.create({ data });
    res.status(201).json({ category });
  } catch (err) {
    console.error('Create category error:', err);
    res.status(500).json({ error: 'Unable to create category.' });
  }
});

// PATCH /api/admin/categories/:id
router.patch('/categories/:id', validateBody(categorySchema.partial()), async (req, res) => {
  try {
    const id = String(req.params.id);
    const updated = await prisma.productCategory.update({
      where: { id },
      data: req.body,
    });
    res.json({ category: updated });
  } catch {
    res.status(404).json({ error: 'Category not found.' });
  }
});

// GET /api/admin/products
router.get('/products', async (_req, res) => {
  const products = await prisma.product.findMany({
    orderBy: { createdAt: 'desc' },
    include: {
      category: true,
      images: { orderBy: { sortOrder: 'asc' } },
      variants: { include: { inventory: true } },
    },
  });
  res.json({ products });
});

// POST /api/admin/products
router.post('/products', validateBody(productSchema), async (req, res) => {
  try {
    const data = req.body as z.infer<typeof productSchema>;
    const baseSlug = data.slug || toSlug(data.name);
    const slugConflict = await prisma.product.findUnique({ where: { slug: baseSlug } });
    const finalSlug = slugConflict
      ? `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`
      : baseSlug;

    const created = await prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          categoryId: data.categoryId,
          name: data.name,
          slug: finalSlug,
          sku: data.sku || null,
          brand: data.brand,
          shortDescription: data.shortDescription,
          description: data.description,
          price: data.price,
          originalPrice: Math.max(data.price, data.originalPrice ?? data.price),
          specsJson: JSON.stringify(data.specs),
          isNewArrival: data.isNewArrival,
          isBestSeller: data.isBestSeller,
          isTrending: data.isTrending,
          isRecommended: data.isRecommended,
          isSpecialOffer: data.isSpecialOffer,
          offerTag: data.offerTag || null,
          isActive: data.isActive,
          images: {
            create: data.images.map((url, idx) => ({
              url,
              sortOrder: idx,
              isPrimary: idx === 0,
            })),
          },
        },
      });

      for (const v of data.variants) {
        const variant = await tx.productVariant.create({
          data: {
            productId: product.id,
            label: v.label,
            sizeOrWeight: v.sizeOrWeight,
            colorName: v.colorName,
            colorHex: v.colorHex,
            priceDelta: v.priceDelta,
          },
        });

        const inv = await tx.inventory.create({
          data: {
            productId: product.id,
            variantId: variant.id,
            currentStock: v.stock,
            reservedStock: 0,
            minStockAlert: v.minStockAlert,
          },
        });

        if (v.stock > 0) {
          await tx.stockMovementHistory.create({
            data: {
              inventoryId: inv.id,
              productId: product.id,
              variantId: variant.id,
              changeType: 'ADMIN_ADJUSTMENT',
              quantityDelta: v.stock,
              previousStock: 0,
              newStock: v.stock,
              note: `Initial stock added by ${req.admin!.email}`,
            },
          });
        }
      }

      return tx.product.findUniqueOrThrow({
        where: { id: product.id },
        include: {
          category: true,
          images: { orderBy: { sortOrder: 'asc' } },
          variants: { include: { inventory: true } },
        },
      });
    });

    res.status(201).json({ product: created });
  } catch (err) {
    console.error('Create product error:', err);
    res.status(500).json({ error: 'Failed to create product.' });
  }
});

// PATCH /api/admin/products/:id
router.patch('/products/:id', validateBody(productSchema.partial()), async (req, res) => {
  try {
    const id = String(req.params.id);
    const existing = await prisma.product.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const patch = req.body as Partial<z.infer<typeof productSchema>>;
    const updated = await prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id },
        data: {
          ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId } : {}),
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.brand !== undefined ? { brand: patch.brand } : {}),
          ...(patch.shortDescription !== undefined
            ? { shortDescription: patch.shortDescription }
            : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.price !== undefined ? { price: patch.price } : {}),
          ...(patch.originalPrice !== undefined ? { originalPrice: patch.originalPrice } : {}),
          ...(patch.specs !== undefined ? { specsJson: JSON.stringify(patch.specs) } : {}),
          ...(patch.isNewArrival !== undefined ? { isNewArrival: patch.isNewArrival } : {}),
          ...(patch.isBestSeller !== undefined ? { isBestSeller: patch.isBestSeller } : {}),
          ...(patch.isTrending !== undefined ? { isTrending: patch.isTrending } : {}),
          ...(patch.isRecommended !== undefined ? { isRecommended: patch.isRecommended } : {}),
          ...(patch.isSpecialOffer !== undefined ? { isSpecialOffer: patch.isSpecialOffer } : {}),
          ...(patch.offerTag !== undefined ? { offerTag: patch.offerTag || null } : {}),
          ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        },
      });

      if (patch.images) {
        await tx.productImage.deleteMany({ where: { productId: id } });
        if (patch.images.length > 0) {
          await tx.productImage.createMany({
            data: patch.images.map((url, idx) => ({
              productId: id,
              url,
              sortOrder: idx,
              isPrimary: idx === 0,
            })),
          });
        }
      }

      if (patch.variants) {
        for (const v of patch.variants) {
          if (v.id) {
            await tx.productVariant.update({
              where: { id: v.id },
              data: {
                label: v.label,
                sizeOrWeight: v.sizeOrWeight,
                colorName: v.colorName,
                colorHex: v.colorHex,
                priceDelta: v.priceDelta,
              },
            });
            const inv = await tx.inventory.findUnique({ where: { variantId: v.id } });
            if (inv && v.stock !== inv.currentStock) {
              const safeStock = Math.max(inv.reservedStock, v.stock);
              const delta = safeStock - inv.currentStock;
              await tx.inventory.update({
                where: { id: inv.id },
                data: { currentStock: safeStock, minStockAlert: v.minStockAlert },
              });
              if (delta !== 0) {
                await tx.stockMovementHistory.create({
                  data: {
                    inventoryId: inv.id,
                    productId: id,
                    variantId: v.id,
                    changeType: 'ADMIN_ADJUSTMENT',
                    quantityDelta: delta,
                    previousStock: inv.currentStock,
                    newStock: safeStock,
                    note: `Admin edit by ${req.admin!.email}`,
                  },
                });
              }
            } else if (inv) {
              await tx.inventory.update({
                where: { id: inv.id },
                data: { minStockAlert: v.minStockAlert },
              });
            }
          } else {
            const createdVariant = await tx.productVariant.create({
              data: {
                productId: id,
                label: v.label,
                sizeOrWeight: v.sizeOrWeight,
                colorName: v.colorName,
                colorHex: v.colorHex,
                priceDelta: v.priceDelta,
              },
            });
            await tx.inventory.create({
              data: {
                productId: id,
                variantId: createdVariant.id,
                currentStock: v.stock,
                minStockAlert: v.minStockAlert,
              },
            });
          }
        }
      }

      return tx.product.findUniqueOrThrow({
        where: { id },
        include: {
          category: true,
          images: { orderBy: { sortOrder: 'asc' } },
          variants: { include: { inventory: true } },
        },
      });
    });

    res.json({ product: updated });
    const invIds = updated.variants
      .map((v) => v.inventory?.id)
      .filter((vid): vid is string => Boolean(vid));
    if (invIds.length > 0) {
      checkAndNotifyInventoryAlerts(invIds).catch((err) => {
        console.error('Product inventory alert email error:', err);
      });
    }
  } catch (err) {
    console.error('Update product error:', err);
    res.status(500).json({ error: 'Failed to update product.' });
  }
});

// DELETE /api/admin/products/:id (Archive if ordered, delete if unused)
router.delete('/products/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.product.findUnique({
    where: { id },
    include: { _count: { select: { orderItems: true, replacementExchanges: true } } },
  });
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }

  if (existing._count.orderItems > 0 || existing._count.replacementExchanges > 0) {
    const archived = await prisma.product.update({
      where: { id },
      data: { isArchived: true, isActive: false },
    });
    res.json({ archived: true, product: archived });
    return;
  }

  await prisma.product.delete({ where: { id } });
  res.json({ deleted: true });
});

// GET /api/admin/inventory
router.get('/inventory', async (_req, res) => {
  const items = await prisma.inventory.findMany({
    orderBy: { updatedAt: 'desc' },
    include: {
      product: { select: { id: true, name: true, brand: true, slug: true, isActive: true } },
      variant: { select: { id: true, label: true, sizeOrWeight: true } },
    },
  });

  res.json({
    inventory: items.map((inv) => {
      const availableStock = Math.max(0, inv.currentStock - inv.reservedStock);
      return {
        ...inv,
        availableStock,
        status:
          availableStock <= 0
            ? 'OUT_OF_STOCK'
            : availableStock <= inv.minStockAlert
              ? 'LOW_STOCK'
              : 'IN_STOCK',
      };
    }),
  });
});

// GET /api/admin/inventory/:inventoryId/movements
router.get('/inventory/:inventoryId/movements', async (req, res) => {
  const movements = await prisma.stockMovementHistory.findMany({
    where: { inventoryId: String(req.params.inventoryId) },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({ movements });
});

export default router;
