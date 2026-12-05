import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { validateQuery } from '../middleware/validate';

const router = Router();

const listProductsQuerySchema = z.object({
  q: z.string().trim().optional(),
  category: z.string().trim().optional(),
  brand: z.string().trim().optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  inStock: z.enum(['true', 'false']).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  offers: z.enum(['true', 'false']).optional(),
  sort: z.enum(['best-selling', 'newest', 'price-asc', 'price-desc']).optional(),
});

function formatProductRecord(
  p: Prisma.ProductGetPayload<{
    include: {
      category: true;
      images: true;
      variants: { include: { inventory: true } };
      inventories: true;
      reviews: true;
    };
  }>,
) {
  const variants = p.variants
    .filter((v) => v.isActive)
    .map((v) => {
      const inv = v.inventory;
      const available = inv ? Math.max(0, inv.currentStock - inv.reservedStock) : 0;
      return {
        id: v.id,
        label: v.label,
        sizeOrWeight: v.sizeOrWeight,
        colorName: v.colorName,
        colorHex: v.colorHex,
        priceDelta: v.priceDelta,
        stock: available,
      };
    });

  const totalStock =
    variants.length > 0
      ? variants.reduce((sum, v) => sum + v.stock, 0)
      : p.inventories.reduce(
          (sum, inv) => sum + Math.max(0, inv.currentStock - inv.reservedStock),
          0,
        );

  const reviewCount = p.reviews.length;
  const rating =
    reviewCount > 0
      ? Number((p.reviews.reduce((sum, r) => sum + r.rating, 0) / reviewCount).toFixed(1))
      : 0;

  let specs: Array<{ label: string; value: string }> = [];
  try {
    const parsed = JSON.parse(p.specsJson);
    if (Array.isArray(parsed)) specs = parsed;
  } catch {
    specs = [];
  }

  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    brand: p.brand,
    categorySlug: p.category.slug,
    categoryName: p.category.name,
    shortDescription: p.shortDescription,
    description: p.description,
    price: p.price,
    originalPrice: p.originalPrice,
    rating,
    reviewCount,
    stock: totalStock,
    isNewArrival: p.isNewArrival,
    isBestSeller: p.isBestSeller,
    isTrending: p.isTrending,
    isRecommended: p.isRecommended,
    isSpecialOffer: p.isSpecialOffer,
    offerTag: p.offerTag ?? undefined,
    images: p.images.sort((a, b) => a.sortOrder - b.sortOrder).map((img) => img.url),
    variants,
    specs,
    createdAt: p.createdAt.toISOString(),
  };
}

// GET /api/categories
router.get('/categories', async (_req, res) => {
  const categories = await prisma.productCategory.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: 'asc' },
    include: {
      products: {
        where: { isActive: true, isArchived: false },
        select: {
          id: true,
          inventories: { select: { currentStock: true, reservedStock: true } },
        },
      },
    },
  });

  res.json({
    categories: categories.map((c) => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
      tagline: c.tagline ?? '',
      environmentLabel: c.environmentLabel ?? '',
      accentColor: c.accentColor ?? '#C8FF00',
      image: c.coverImage ?? '/images/hero-arena.jpg',
      productCount: c.products.length,
    })),
  });
});

// GET /api/products (search, filter, sort)
router.get('/products', validateQuery(listProductsQuerySchema), async (req, res) => {
  const query = (req as typeof req & { validatedQuery: z.infer<typeof listProductsQuerySchema> })
    .validatedQuery;

  const where: Prisma.ProductWhereInput = {
    isActive: true,
    isArchived: false,
  };

  if (query.category && query.category !== 'all') {
    where.category = { slug: query.category };
  }
  if (query.brand && query.brand !== 'all') {
    where.brand = query.brand;
  }
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    where.price = {
      ...(query.minPrice !== undefined ? { gte: query.minPrice } : {}),
      ...(query.maxPrice !== undefined ? { lte: query.maxPrice } : {}),
    };
  }
  if (query.offers === 'true') {
    where.isSpecialOffer = true;
  }
  if (query.q) {
    where.OR = [
      { name: { contains: query.q } },
      { brand: { contains: query.q } },
      { shortDescription: { contains: query.q } },
      { description: { contains: query.q } },
    ];
  }

  const orderBy: Prisma.ProductOrderByWithRelationInput =
    query.sort === 'price-asc'
      ? { price: 'asc' }
      : query.sort === 'price-desc'
        ? { price: 'desc' }
        : { createdAt: 'desc' };

  const rows = await prisma.product.findMany({
    where,
    orderBy,
    include: {
      category: true,
      images: true,
      variants: { include: { inventory: true } },
      inventories: true,
      reviews: true,
    },
  });

  let formatted = rows.map(formatProductRecord);

  if (query.inStock === 'true') {
    formatted = formatted.filter(
      (p) =>
        p.stock > 0 &&
        (p.variants.length === 0 || p.variants.some((v) => v.stock > 0)),
    );
  }
  if (query.minRating && query.minRating > 0) {
    formatted = formatted.filter((p) => p.rating >= query.minRating!);
  }
  if (query.sort === 'best-selling') {
    formatted.sort((a, b) => b.reviewCount - a.reviewCount);
  }

  res.json({ products: formatted });
});

// GET /api/products/:slug
router.get('/products/:slug', async (req, res) => {
  const row = await prisma.product.findFirst({
    where: { slug: String(req.params.slug), isActive: true, isArchived: false },
    include: {
      category: true,
      images: true,
      variants: { include: { inventory: true } },
      inventories: true,
      reviews: {
        include: { user: { select: { fullName: true } } },
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  if (!row) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }

  const product = formatProductRecord(row);
  res.json({
    product,
    reviews: row.reviews.map((r) => ({
      id: r.id,
      productId: r.productId,
      author: r.user.fullName,
      rating: r.rating,
      title: r.title,
      comment: r.comment,
      verified: r.isVerifiedPurchase,
      date: r.createdAt.toISOString(),
    })),
  });
});

export default router;
