import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireCustomerAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';

const router = Router();
router.use(requireCustomerAuth);

export const MAX_CART_ITEM_QUANTITY = 20;

export function normalizeVariantId(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeMergeCartItems(
  items: Array<{ productId: string; variantId?: string | null; quantity: number }>,
): Array<{ productId: string; variantId: string | null; quantity: number }> {
  const byKey = new Map<string, { productId: string; variantId: string | null; quantity: number }>();
  for (const item of items) {
    const productId = item.productId.trim();
    if (!productId) continue;
    const variantId = normalizeVariantId(item.variantId);
    const qty = Math.min(MAX_CART_ITEM_QUANTITY, Math.max(1, Math.trunc(item.quantity)));
    const key = `${productId}::${variantId ?? ''}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.quantity = Math.min(MAX_CART_ITEM_QUANTITY, existing.quantity + qty);
    } else {
      byKey.set(key, { productId, variantId, quantity: qty });
    }
  }
  return Array.from(byKey.values());
}

export function resolveTargetMergedQuantity(
  existingQty: number,
  incomingQty: number,
  availableStock: number,
): number {
  const safeAvailable = Math.max(0, Math.trunc(availableStock));
  const safeExisting = Math.max(0, Math.trunc(existingQty));
  const safeIncoming = Math.max(1, Math.trunc(incomingQty));
  return Math.min(MAX_CART_ITEM_QUANTITY, safeAvailable, safeExisting + safeIncoming);
}

class CartValidationError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const optionalVariantIdSchema = z
  .string()
  .trim()
  .transform((v) => (v.length > 0 ? v : null))
  .optional()
  .nullable();

const addItemSchema = z.object({
  productId: z.string().trim().min(1),
  variantId: optionalVariantIdSchema,
  quantity: z.number().int().min(1).max(MAX_CART_ITEM_QUANTITY).default(1),
});

const updateItemSchema = z.object({
  quantity: z.number().int().min(0).max(MAX_CART_ITEM_QUANTITY),
});

const mergeCartItemSchema = z.object({
  productId: z.string().trim().min(1),
  variantId: optionalVariantIdSchema,
  quantity: z.coerce.number().int().min(1).max(1000).default(1),
});

const mergeCartSchema = z.object({
  items: z.array(mergeCartItemSchema).max(50),
});

async function getHydratedCart(userId: string) {
  let cart = await prisma.cart.findUnique({
    where: { userId },
    include: {
      items: {
        include: {
          product: {
            include: {
              images: { orderBy: { sortOrder: 'asc' }, take: 1 },
              category: true,
              inventories: true,
            },
          },
          variant: {
            include: { inventory: true },
          },
        },
        orderBy: { createdAt: 'asc' },
      },
    },
  });

  if (!cart) {
    cart = await prisma.cart.create({
      data: { userId },
      include: {
        items: {
          include: {
            product: {
              include: {
                images: { orderBy: { sortOrder: 'asc' }, take: 1 },
                category: true,
                inventories: true,
              },
            },
            variant: { include: { inventory: true } },
          },
        },
      },
    });
  }

  const lines = cart.items.map((item) => {
    const inv = item.variant?.inventory ?? item.product.inventories[0];
    const availableStock = inv ? Math.max(0, inv.currentStock - inv.reservedStock) : 0;
    const unitPrice = Math.max(0, item.product.price + (item.variant?.priceDelta ?? 0));
    return {
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      slug: item.product.slug,
      name: item.product.name,
      brand: item.product.brand,
      categoryName: item.product.category.name,
      image: item.product.images[0]?.url ?? '/images/hero-arena.jpg',
      variantLabel: item.variant?.label ?? 'Standard',
      quantity: item.quantity,
      unitPrice,
      lineTotal: unitPrice * item.quantity,
      availableStock,
      isAvailable: item.product.isActive && !item.product.isArchived,
    };
  });

  const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
  const totalCount = lines.reduce((sum, l) => sum + l.quantity, 0);

  return { id: cart.id, lines, subtotal, totalCount };
}

async function resolveAvailableStock(productId: string, variantId?: string | null) {
  const product = await prisma.product.findFirst({
    where: { id: productId, isActive: true, isArchived: false },
    select: { id: true },
  });
  if (!product) {
    return { valid: false as const, available: 0 };
  }

  const normalizedVariantId = normalizeVariantId(variantId);
  if (normalizedVariantId) {
    const variant = await prisma.productVariant.findFirst({
      where: { id: normalizedVariantId, productId, isActive: true },
      include: { inventory: true },
    });
    if (!variant) return { valid: false as const, available: 0 };
    const inv = variant.inventory;
    const available = inv ? Math.max(0, inv.currentStock - inv.reservedStock) : 0;
    return { valid: true as const, available };
  }

  const inv = await prisma.inventory.findFirst({
    where: { productId, variantId: null },
  });
  const available = inv ? Math.max(0, inv.currentStock - inv.reservedStock) : 0;
  return { valid: true as const, available };
}

// GET /api/cart
router.get('/', async (req, res) => {
  const cart = await getHydratedCart(req.customer!.id);
  res.json({ cart });
});

// POST /api/cart/items
router.post('/items', validateBody(addItemSchema), async (req, res) => {
  try {
    const { productId, variantId: rawVariantId, quantity } = req.body as z.infer<
      typeof addItemSchema
    >;
    const variantId = normalizeVariantId(rawVariantId);

    const product = await prisma.product.findFirst({
      where: { id: productId, isActive: true, isArchived: false },
    });
    if (!product) {
      res.status(404).json({ error: 'Product not found or unavailable.' });
      return;
    }

    const stockCheck = await resolveAvailableStock(productId, variantId);
    if (!stockCheck.valid) {
      res.status(404).json({ error: 'Selected product variant not found.' });
      return;
    }
    if (stockCheck.available < quantity) {
      res.status(409).json({
        error: `Only ${stockCheck.available} unit(s) currently available in stock.`,
      });
      return;
    }

    const userId = req.customer!.id;
    await prisma.$transaction(async (tx) => {
      const cart =
        (await tx.cart.findUnique({ where: { userId } })) ??
        (await tx.cart.create({ data: { userId } }));

      const existingItems = await tx.cartItem.findMany({
        where: { cartId: cart.id, productId, variantId },
        orderBy: { createdAt: 'asc' },
      });

      const existingQty = existingItems.reduce((sum, item) => sum + item.quantity, 0);
      const nextQty = existingQty + quantity;
      if (nextQty > MAX_CART_ITEM_QUANTITY) {
        throw new CartValidationError(
          `Maximum ${MAX_CART_ITEM_QUANTITY} unit(s) allowed per item in your cart.`,
          400,
          'MAX_CART_QUANTITY_EXCEEDED',
        );
      }
      if (nextQty > stockCheck.available) {
        throw new CartValidationError(
          `Cannot exceed available stock (${stockCheck.available} unit(s)).`,
          409,
          'INSUFFICIENT_STOCK',
        );
      }

      if (existingItems.length > 0) {
        const primary = existingItems[0];
        await tx.cartItem.update({
          where: { id: primary.id },
          data: { quantity: nextQty },
        });
        if (existingItems.length > 1) {
          await tx.cartItem.deleteMany({
            where: { id: { in: existingItems.slice(1).map((i) => i.id) } },
          });
        }
      } else {
        await tx.cartItem.create({
          data: {
            cartId: cart.id,
            productId,
            variantId,
            quantity: nextQty,
          },
        });
      }
    });

    const updated = await getHydratedCart(userId);
    res.status(201).json({ cart: updated });
  } catch (err) {
    if (err instanceof CartValidationError) {
      res.status(err.statusCode).json({ error: err.message, code: err.code });
      return;
    }
    console.error('Add to cart error:', err);
    res.status(500).json({ error: 'Unable to update cart.' });
  }
});

// PATCH /api/cart/items/:itemId
router.patch('/items/:itemId', validateBody(updateItemSchema), async (req, res) => {
  try {
    const { quantity } = req.body as z.infer<typeof updateItemSchema>;
    const userId = req.customer!.id;

    const item = await prisma.cartItem.findFirst({
      where: { id: String(req.params.itemId), cart: { userId } },
    });
    if (!item) {
      res.status(404).json({ error: 'Cart item not found.' });
      return;
    }

    if (quantity === 0) {
      await prisma.cartItem.delete({ where: { id: item.id } });
    } else {
      const stockCheck = await resolveAvailableStock(item.productId, item.variantId);
      if (quantity > stockCheck.available) {
        res.status(409).json({
          error: `Only ${stockCheck.available} unit(s) available.`,
        });
        return;
      }
      await prisma.cartItem.update({
        where: { id: item.id },
        data: { quantity },
      });
    }

    const updated = await getHydratedCart(userId);
    res.json({ cart: updated });
  } catch (err) {
    console.error('Update cart item error:', err);
    res.status(500).json({ error: 'Unable to update cart item.' });
  }
});

// DELETE /api/cart/items/:itemId
router.delete('/items/:itemId', async (req, res) => {
  const userId = req.customer!.id;
  const item = await prisma.cartItem.findFirst({
    where: { id: String(req.params.itemId), cart: { userId } },
  });
  if (!item) {
    res.status(404).json({ error: 'Cart item not found.' });
    return;
  }
  await prisma.cartItem.delete({ where: { id: item.id } });
  const updated = await getHydratedCart(userId);
  res.json({ cart: updated });
});

// DELETE /api/cart
router.delete('/', async (req, res) => {
  const userId = req.customer!.id;
  const cart = await prisma.cart.findUnique({ where: { userId } });
  if (cart) {
    await prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
  }
  const updated = await getHydratedCart(userId);
  res.json({ cart: updated });
});

// POST /api/cart/merge (merge guest cart items upon login)
router.post('/merge', validateBody(mergeCartSchema), async (req, res) => {
  try {
    const { items } = req.body as z.infer<typeof mergeCartSchema>;
    const normalizedItems = normalizeMergeCartItems(items);
    const userId = req.customer!.id;

    await prisma.$transaction(async (tx) => {
      const cart =
        (await tx.cart.findUnique({ where: { userId } })) ??
        (await tx.cart.create({ data: { userId } }));

      for (const incoming of normalizedItems) {
        const stockCheck = await resolveAvailableStock(incoming.productId, incoming.variantId);
        if (!stockCheck.valid || stockCheck.available <= 0) continue;

        const existingRows = await tx.cartItem.findMany({
          where: {
            cartId: cart.id,
            productId: incoming.productId,
            variantId: incoming.variantId,
          },
          orderBy: { createdAt: 'asc' },
        });
        const existingQty = existingRows.reduce((sum, r) => sum + r.quantity, 0);
        const targetQty = resolveTargetMergedQuantity(
          existingQty,
          incoming.quantity,
          stockCheck.available,
        );
        if (targetQty <= 0) continue;

        if (existingRows.length > 0) {
          await tx.cartItem.update({
            where: { id: existingRows[0].id },
            data: { quantity: targetQty },
          });
          if (existingRows.length > 1) {
            await tx.cartItem.deleteMany({
              where: { id: { in: existingRows.slice(1).map((r) => r.id) } },
            });
          }
        } else {
          await tx.cartItem.create({
            data: {
              cartId: cart.id,
              productId: incoming.productId,
              variantId: incoming.variantId,
              quantity: targetQty,
            },
          });
        }
      }
    });

    const updated = await getHydratedCart(userId);
    res.json({ cart: updated });
  } catch (err) {
    console.error('Cart merge error:', err);
    res.status(500).json({ error: 'Unable to merge guest cart.' });
  }
});

export default router;
