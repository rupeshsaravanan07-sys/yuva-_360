import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { requireCustomerAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';

const router = Router();
router.use(requireCustomerAuth);

const addItemSchema = z.object({
  productId: z.string().min(1),
  variantId: z.string().min(1).optional().nullable(),
  quantity: z.number().int().min(1).max(20).default(1),
});

const updateItemSchema = z.object({
  quantity: z.number().int().min(0).max(20),
});

const mergeCartSchema = z.object({
  items: z.array(addItemSchema).max(50),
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
  if (variantId) {
    const variant = await prisma.productVariant.findFirst({
      where: { id: variantId, productId, isActive: true },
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
    const { productId, variantId, quantity } = req.body as z.infer<typeof addItemSchema>;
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
    const cart =
      (await prisma.cart.findUnique({ where: { userId } })) ??
      (await prisma.cart.create({ data: { userId } }));

    const existingItem = await prisma.cartItem.findFirst({
      where: { cartId: cart.id, productId, variantId: variantId ?? null },
    });

    if (existingItem) {
      const nextQty = existingItem.quantity + quantity;
      if (nextQty > stockCheck.available) {
        res.status(409).json({
          error: `Cannot exceed available stock (${stockCheck.available} unit(s)).`,
        });
        return;
      }
      await prisma.cartItem.update({
        where: { id: existingItem.id },
        data: { quantity: nextQty },
      });
    } else {
      await prisma.cartItem.create({
        data: {
          cartId: cart.id,
          productId,
          variantId: variantId ?? null,
          quantity,
        },
      });
    }

    const updated = await getHydratedCart(userId);
    res.status(201).json({ cart: updated });
  } catch (err) {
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
    const userId = req.customer!.id;
    const cart =
      (await prisma.cart.findUnique({ where: { userId } })) ??
      (await prisma.cart.create({ data: { userId } }));

    for (const incoming of items) {
      const stockCheck = await resolveAvailableStock(incoming.productId, incoming.variantId);
      if (!stockCheck.valid || stockCheck.available <= 0) continue;

      const existing = await prisma.cartItem.findFirst({
        where: {
          cartId: cart.id,
          productId: incoming.productId,
          variantId: incoming.variantId ?? null,
        },
      });
      const targetQty = Math.min(
        stockCheck.available,
        (existing?.quantity ?? 0) + incoming.quantity,
      );
      if (existing) {
        await prisma.cartItem.update({
          where: { id: existing.id },
          data: { quantity: targetQty },
        });
      } else {
        await prisma.cartItem.create({
          data: {
            cartId: cart.id,
            productId: incoming.productId,
            variantId: incoming.variantId ?? null,
            quantity: targetQty,
          },
        });
      }
    }

    const updated = await getHydratedCart(userId);
    res.json({ cart: updated });
  } catch (err) {
    console.error('Cart merge error:', err);
    res.status(500).json({ error: 'Unable to merge guest cart.' });
  }
});

export default router;
