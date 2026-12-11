import type React from 'react';

export const DEFAULT_PRODUCT_FALLBACK_IMAGE = '/images/hero-arena.jpg';

const CATEGORY_FALLBACK_IMAGES: Record<string, string> = {
  cricket: '/images/prod-cricket-bat.jpg',
  football: '/images/prod-football.jpg',
  badminton: '/images/prod-badminton.jpg',
  basketball: '/images/prod-basketball.jpg',
  running: '/images/prod-running-shoe.jpg',
  footwear: '/images/prod-running-shoe.jpg',
  fitness: '/images/prod-gym.jpg',
  gym: '/images/prod-gym.jpg',
  accessories: '/images/prod-accessories.jpg',
};

export function getProductFallbackImage(categorySlug?: string): string {
  if (!categorySlug) return DEFAULT_PRODUCT_FALLBACK_IMAGE;
  return CATEGORY_FALLBACK_IMAGES[categorySlug.toLowerCase()] ?? DEFAULT_PRODUCT_FALLBACK_IMAGE;
}

export function getPrimaryProductImage(images?: string[] | null, categorySlug?: string): string {
  const firstValid = images?.find((url) => typeof url === 'string' && url.trim().length > 0);
  return firstValid ?? getProductFallbackImage(categorySlug);
}

export function handleProductImageError(
  event: React.SyntheticEvent<HTMLImageElement>,
  categorySlug?: string,
): void {
  const img = event.currentTarget;
  if (img.dataset.fallbackApplied === '1') return;
  img.dataset.fallbackApplied = '1';
  img.src = getProductFallbackImage(categorySlug);
}
