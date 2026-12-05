export type CategorySlug =
  | 'cricket'
  | 'football'
  | 'basketball'
  | 'badminton'
  | 'fitness-gym'
  | 'running'
  | 'sports-accessories'
  | 'other-sports';

export type ModelPreset =
  | 'cricket-bat'
  | 'football'
  | 'basketball'
  | 'badminton-racket'
  | 'dumbbell'
  | 'running-shoe'
  | 'sport-flask'
  | 'tennis-racket';

export interface Category {
  id: string;
  slug: CategorySlug;
  name: string;
  tagline: string;
  environmentLabel: string;
  accentColor: string;
  image: string;
  productCount: number;
}

export interface ProductVariant {
  id: string;
  label: string;
  sizeOrWeight: string;
  colorName: string;
  colorHex: string;
  priceDelta: number;
  stock: number;
}

export interface ProductSpec {
  label: string;
  value: string;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  brand: string;
  categorySlug: CategorySlug;
  categoryName: string;
  shortDescription: string;
  description: string;
  price: number;
  originalPrice: number;
  rating: number;
  reviewCount: number;
  stock: number;
  isNewArrival: boolean;
  isBestSeller: boolean;
  isTrending: boolean;
  isRecommended: boolean;
  isSpecialOffer: boolean;
  offerTag?: string;
  images: string[];
  variants: ProductVariant[];
  specs: ProductSpec[];
  createdAt: string;
}

export interface ProductReview {
  id: string;
  productId?: string;
  author: string;
  city: string;
  sport: string;
  rating: number;
  title: string;
  comment: string;
  verified: boolean;
  date: string;
}

export interface PinCodeRate {
  pincode: string;
  district: string;
  area: string;
  state: 'Tamil Nadu';
  deliveryCharge: number;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  codAvailable: boolean;
  serviceable: boolean;
}

export interface CartItem {
  productId: string;
  variantId: string;
  quantity: number;
}
