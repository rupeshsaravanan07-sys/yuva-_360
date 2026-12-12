import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Star,
  Plus,
  Minus,
  ShoppingBag,
  ArrowRight,
  CheckCircle2,
  ShieldCheck,
} from 'lucide-react';
import { SAMPLE_REVIEWS } from '../data/reviews';
import { ProductPhotoStage } from '../components/ProductPhotoStage';
import { PinCodeChecker } from '../components/PinCodeChecker';
import { ProductCard } from '../components/ProductCard';
import { useCart, MAX_CART_ITEM_QUANTITY } from '../context/CartContext';
import { useCatalog } from '../context/CatalogContext';
import { formatINR, getDiscountPercent } from '../utils/format';

export const ProductDetailPage: React.FC = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { addItem } = useCart();
  const { products } = useCatalog();

  const product = useMemo(
    () => products.find((p) => p.slug === slug) ?? products[0] ?? null,
    [products, slug],
  );

  const [selectedVariantId, setSelectedVariantId] = useState<string>(
    () => product?.variants.find((v) => v.stock > 0)?.id ?? product?.variants[0]?.id ?? '',
  );
  const [quantity, setQuantity] = useState(1);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
    setQuantity(1);
    if (!product) return;
    const avail = product.variants.find((v) => v.stock > 0) ?? product.variants[0];
    setSelectedVariantId(avail?.id ?? '');
  }, [product]);

  if (!product) {
    return (
      <div className="min-h-screen bg-transparent pt-32 pb-24">
        <div className="mx-auto max-w-2xl px-4 text-center sm:px-6">
          <div className="arena-card rounded-3xl p-12">
            <span className="font-mono-label text-xs tracking-[0.2em] text-[#38BDF8] uppercase">
              // Catalogue Empty
            </span>
            <h1 className="mt-3 font-display text-4xl font-extrabold text-white uppercase">
              Product Not Available Yet
            </h1>
            <p className="mt-3 text-sm text-slate-300">
              No products have been published yet. Once the store owner adds products, photos, prices, and descriptions via the Admin Portal, they will appear here.
            </p>
            <div className="mt-7 flex flex-wrap justify-center gap-3">
              <Link
                to="/shop"
                className="rounded-full bg-[#C8FF00] px-6 py-3 text-xs font-bold tracking-wider text-black uppercase"
              >
                Go to Shop
              </Link>
              <Link
                to="/"
                className="rounded-full border border-white/20 px-6 py-3 text-xs font-bold tracking-wider text-white uppercase"
              >
                Back Home
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const activeVariant =
    product.variants.find((v) => v.id === selectedVariantId) ?? product.variants[0];
  const unitPrice = Math.max(0, product.price + (activeVariant?.priceDelta ?? 0));
  const unitOriginal = Math.max(unitPrice, product.originalPrice + (activeVariant?.priceDelta ?? 0));
  const discount = getDiscountPercent(unitPrice, unitOriginal);
  const maxStock = activeVariant?.stock ?? 0;
  const maxSelectableQty = Math.min(MAX_CART_ITEM_QUANTITY, maxStock);
  const outOfStock = maxStock <= 0;

  const productReviews = SAMPLE_REVIEWS.filter(
    (r) => !r.productId || r.productId === product.id,
  );
  const relatedProducts = products.filter(
    (p) => p.id !== product.id && (p.categorySlug === product.categorySlug || p.isRecommended),
  ).slice(0, 3);

  return (
    <div className="min-h-screen bg-[#06070b] pt-28 pb-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Breadcrumb */}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <Link to="/shop" className="inline-flex items-center gap-1.5 hover:text-[#C8FF00]">
              <ArrowLeft className="h-3.5 w-3.5" /> Back to Shop
            </Link>
            <span>/</span>
            <Link
              to={`/shop?category=${product.categorySlug}`}
              className="hover:text-white"
            >
              {product.categoryName}
            </Link>
            <span>/</span>
            <span className="text-zinc-200">{product.name}</span>
          </div>
          <span className="font-mono-label text-[10px] tracking-[0.2em] text-zinc-500 uppercase">
            SKU · {product.id.toUpperCase()}
          </span>
        </div>

        {/* Main Product Stage */}
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
          {/* Left: Owner-Uploaded Product Photo Gallery */}
          <div className="lg:col-span-7">
            <ProductPhotoStage
              key={product.id}
              images={product.images}
              productName={product.name}
              categorySlug={product.categorySlug}
              badgeText="Click or Hover to Zoom"
              className="h-[420px] sm:h-[540px]"
            />
          </div>

          {/* Right: Info, Variants, Quantity, CTAs & PIN Checker */}
          <div className="space-y-6 lg:col-span-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono-label text-xs tracking-[0.2em] text-[#C8FF00] uppercase">
                  {product.brand} · {product.categoryName}
                </span>
                <div className="flex items-center gap-1.5 text-xs">
                  <Star className="h-4 w-4 fill-[#C8FF00] text-[#C8FF00]" />
                  <span className="font-bold text-white">{product.rating.toFixed(1)}</span>
                  <span className="text-zinc-400">({product.reviewCount} reviews)</span>
                </div>
              </div>

              <h1 className="mt-2 font-display text-4xl leading-[0.95] font-extrabold tracking-tight text-white uppercase sm:text-5xl">
                {product.name}
              </h1>

              <p className="mt-4 text-sm leading-relaxed text-zinc-300">{product.description}</p>
            </div>

            {/* Pricing & Stock */}
            <div className="rounded-2xl border border-white/10 bg-[#0b0b10] p-5">
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="text-3xl font-extrabold tabular-nums text-white">
                  {formatINR(unitPrice)}
                </span>
                {unitOriginal > unitPrice && (
                  <>
                    <span className="text-base tabular-nums text-zinc-500 line-through">
                      {formatINR(unitOriginal)}
                    </span>
                    <span className="rounded-full bg-[#C8FF00] px-2.5 py-0.5 font-mono-label text-[11px] font-bold text-black">
                      {discount}% OFF
                    </span>
                  </>
                )}
              </div>

              <div className="mt-2.5 flex items-center gap-2 text-xs">
                <span
                  className={`h-2 w-2 rounded-full ${
                    outOfStock ? 'bg-red-400' : maxStock <= 5 ? 'bg-amber-400' : 'bg-emerald-400'
                  }`}
                />
                <span className={outOfStock ? 'text-red-300' : 'text-emerald-300'}>
                  {outOfStock
                    ? 'Selected variant currently out of stock'
                    : `In stock — ${maxStock} units available for dispatch`}
                </span>
              </div>
            </div>

            {/* Variants */}
            <div>
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono-label tracking-[0.18em] text-zinc-400 uppercase">
                  Select Size / Spec
                </span>
                <span className="text-zinc-300">{activeVariant?.sizeOrWeight}</span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2.5">
                {product.variants.map((v) => {
                  const selected = v.id === activeVariant?.id;
                  const disabled = v.stock <= 0;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => {
                        setSelectedVariantId(v.id);
                        setQuantity((q) =>
                          Math.max(1, Math.min(q, MAX_CART_ITEM_QUANTITY, Math.max(1, v.stock))),
                        );
                      }}
                      className={`rounded-2xl border px-4 py-2.5 text-left text-xs transition ${
                        selected
                          ? 'border-[#C8FF00] bg-[#C8FF00]/15 text-white'
                          : disabled
                            ? 'border-white/5 bg-white/[0.02] text-zinc-500 line-through'
                            : 'border-white/15 bg-[#0c0c11] text-zinc-300 hover:border-white/35'
                      }`}
                    >
                      <div className="font-semibold">{v.label}</div>
                      <div className="mt-0.5 text-[10px] text-zinc-400">
                        {v.stock > 0 ? `${v.stock} left` : 'Out of stock'}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quantity & CTA Buttons */}
            <div className="space-y-3">
              <div className="flex items-center gap-4">
                <div className="inline-flex items-center rounded-full border border-white/15 bg-[#0c0c11] p-1">
                  <button
                    type="button"
                    disabled={outOfStock || quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    aria-label="Decrease quantity"
                    className="flex h-10 w-10 items-center justify-center rounded-full text-zinc-300 hover:bg-white/10 disabled:opacity-40"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <span className="w-10 text-center text-sm font-bold tabular-nums text-white">
                    {outOfStock ? 0 : quantity}
                  </span>
                  <button
                    type="button"
                    disabled={outOfStock || quantity >= maxSelectableQty}
                    onClick={() => setQuantity((q) => Math.min(maxSelectableQty, q + 1))}
                    aria-label="Increase quantity"
                    className="flex h-10 w-10 items-center justify-center rounded-full text-zinc-300 hover:bg-white/10 disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={outOfStock}
                  onClick={() => addItem(product.id, activeVariant?.id, quantity, true)}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-4 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d] disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-zinc-500"
                >
                  <ShoppingBag className="h-4 w-4" /> Add to Cart
                </button>
              </div>

              <button
                type="button"
                disabled={outOfStock}
                onClick={() => {
                  addItem(product.id, activeVariant?.id, quantity, false);
                  navigate('/cart');
                }}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-white/20 bg-white/5 px-6 py-3.5 text-xs font-bold tracking-wider text-white uppercase transition hover:border-[#C8FF00] hover:text-[#C8FF00] disabled:cursor-not-allowed disabled:opacity-40"
              >
                Buy Now — Proceed to Cart <ArrowRight className="h-4 w-4" />
              </button>
            </div>

            {/* Tamil Nadu PIN Code Delivery Checker */}
            <PinCodeChecker />

            <div className="flex items-center gap-2.5 text-xs text-zinc-400">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#C8FF00]" />
              <span>100% genuine match-grade hardware · Protected Razorpay & COD checkout in Phase 3</span>
            </div>
          </div>
        </div>

        {/* Specifications & Reviews */}
        <div className="mt-16 grid grid-cols-1 gap-8 border-t border-white/10 pt-12 lg:grid-cols-12">
          <div className="arena-card rounded-3xl p-6 sm:p-8 lg:col-span-5">
            <h2 className="font-display text-2xl font-bold tracking-wide text-white uppercase">
              Technical Specifications
            </h2>
            <dl className="mt-5 divide-y divide-white/10 text-sm">
              {product.specs.map((s) => (
                <div key={s.label} className="flex items-center justify-between gap-4 py-3.5">
                  <dt className="text-zinc-400">{s.label}</dt>
                  <dd className="text-right font-medium text-white">{s.value}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="arena-card rounded-3xl p-6 sm:p-8 lg:col-span-7">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-2xl font-bold tracking-wide text-white uppercase">
                Athlete Reviews
              </h2>
              <span className="font-mono-label text-xs text-[#C8FF00]">
                {product.rating.toFixed(1)} ★ AVERAGE
              </span>
            </div>
            <div className="mt-5 space-y-4">
              {productReviews.map((rev) => (
                <div
                  key={rev.id}
                  className="rounded-2xl border border-white/10 bg-black/40 p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-white">{rev.author}</span>
                      <span className="text-xs text-zinc-500">· {rev.city}</span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Verified
                    </span>
                  </div>
                  <p className="mt-2 text-xs font-semibold text-zinc-200">{rev.title}</p>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-400">{rev.comment}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Related Products */}
        {relatedProducts.length > 0 && (
          <div className="mt-16 border-t border-white/10 pt-12">
            <div className="flex items-end justify-between">
              <h2 className="font-display text-3xl font-extrabold tracking-tight text-white uppercase sm:text-4xl">
                Complete Your Kit
              </h2>
              <Link to="/shop" className="text-xs font-semibold text-[#C8FF00] uppercase">
                View All →
              </Link>
            </div>
            <div className="mt-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {relatedProducts.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
