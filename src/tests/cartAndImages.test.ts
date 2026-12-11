import { describe, expect, it } from 'vitest';
import { normalizeGuestCartItemsForMerge } from '../context/AuthContext';
import { MAX_CART_ITEM_QUANTITY } from '../context/CartContext';
import {
  DEFAULT_PRODUCT_FALLBACK_IMAGE,
  getPrimaryProductImage,
  getProductFallbackImage,
} from '../utils/productImages';

describe('Frontend cart normalization & product image compatibility helpers', () => {
  it('enforces max 20 quantity cap constant across cart state', () => {
    expect(MAX_CART_ITEM_QUANTITY).toBe(20);
  });

  it('normalizes empty variantId strings, deduplicates lines, and caps merged quantities at 20', () => {
    const normalized = normalizeGuestCartItemsForMerge([
      { productId: 'prod-1', variantId: '', quantity: 14 },
      { productId: 'prod-1', variantId: '   ', quantity: 10 },
      { productId: 'prod-2', variantId: 'var-9', quantity: 35 },
      { productId: '', variantId: 'x', quantity: 2 },
      null,
    ]);

    expect(normalized).toEqual([
      { productId: 'prod-1', variantId: null, quantity: 20 },
      { productId: 'prod-2', variantId: 'var-9', quantity: 20 },
    ]);
  });

  it('preserves Cloudinary and existing URLs while safely falling back for empty product image lists', () => {
    const cloudinaryUrl =
      'https://res.cloudinary.com/isyma4db/image/upload/v1796918681/yuva360/products/glhiw4fa7qoox9eawisf.jpg';
    expect(getPrimaryProductImage([cloudinaryUrl], 'cricket')).toBe(cloudinaryUrl);
    expect(getPrimaryProductImage([], 'cricket')).toBe('/images/prod-cricket-bat.jpg');
    expect(getPrimaryProductImage([], 'unknown-sport')).toBe(DEFAULT_PRODUCT_FALLBACK_IMAGE);
    expect(getProductFallbackImage('badminton')).toBe('/images/prod-badminton.jpg');
  });
});
