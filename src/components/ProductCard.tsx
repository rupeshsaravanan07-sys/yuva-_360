import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ShoppingBag, Star, ArrowUpRight, Check } from 'lucide-react';
import { Product } from '../types/store';
import { formatINR, getDiscountPercent } from '../utils/format';
import { getPrimaryProductImage, handleProductImageError } from '../utils/productImages';
import { useCart } from '../context/CartContext';

interface ProductCardProps {
  product: Product;
}

export const ProductCard: React.FC<ProductCardProps> = ({ product }) => {
  const { addItem } = useCart();
  const [justAdded, setJustAdded] = useState(false);

  const discount = getDiscountPercent(product.price, product.originalPrice);
  const availableVariant = product.variants.find((v) => v.stock > 0);
  const outOfStock = product.stock <= 0 || !availableVariant;
  const lowStock = !outOfStock && product.stock <= 5;

  const handleQuickAdd = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (outOfStock) return;
    addItem(product.id, availableVariant.id, 1, true);
    setJustAdded(true);
    setTimeout(() => setJustAdded(false), 1400);
  };

  return (
    <article className="arena-card group relative flex flex-col overflow-hidden rounded-3xl transition-all duration-300 hover:-translate-y-1 hover:border-[#C8FF00]/45 hover:shadow-[0_18px_45px_-16px_rgba(56,189,248,0.22)]">
      <Link
        to={`/product/${product.slug}`}
        className="relative aspect-[4/3] w-full overflow-hidden bg-[#080d1a]"
      >
        <img
          src={getPrimaryProductImage(product.images, product.categorySlug)}
          alt={product.name}
          loading="lazy"
          onError={(e) => handleProductImageError(e, product.categorySlug)}
          className="h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090f1f] via-transparent to-black/30 opacity-90"
        />

        <div className="absolute top-3.5 right-3.5 left-3.5 flex flex-wrap items-center gap-1.5">
          {discount > 0 && (
            <span className="rounded-full bg-[#C8FF00] px-2.5 py-1 font-mono-label text-[10px] font-bold tracking-wider text-black uppercase shadow-[0_0_16px_rgba(200,255,0,0.35)]">
              -{discount}%
            </span>
          )}
          {product.isNewArrival && (
            <span className="rounded-full border border-[#38BDF8]/40 bg-[#0b172a]/85 px-2.5 py-1 font-mono-label text-[10px] tracking-wider text-[#7DD3FC] uppercase backdrop-blur-md">
              New
            </span>
          )}
          {product.offerTag && (
            <span className="rounded-full border border-[#FF5A1F]/40 bg-[#FF5A1F]/20 px-2.5 py-1 font-mono-label text-[10px] tracking-wider text-[#FF8A5B] uppercase backdrop-blur-md">
              {product.offerTag}
            </span>
          )}
        </div>

        <div className="absolute bottom-3 left-3.5 flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium backdrop-blur-md ${
              outOfStock
                ? 'bg-red-500/20 text-red-300'
                : lowStock
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'bg-emerald-500/15 text-emerald-300'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                outOfStock ? 'bg-red-400' : lowStock ? 'bg-amber-400' : 'bg-emerald-400'
              }`}
            />
            {outOfStock ? 'Out of Stock' : lowStock ? `Only ${product.stock} left` : 'In Stock'}
          </span>
        </div>
      </Link>

      <div className="flex flex-1 flex-col justify-between p-5">
        <div>
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono-label text-[11px] tracking-[0.18em] text-zinc-400 uppercase">
              {product.brand} · {product.categoryName}
            </span>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-200">
              <Star className="h-3.5 w-3.5 fill-[#C8FF00] text-[#C8FF00]" />
              <span className="tabular-nums">{product.rating.toFixed(1)}</span>
              <span className="text-zinc-500">({product.reviewCount})</span>
            </span>
          </div>

          <Link to={`/product/${product.slug}`} className="mt-2 block">
            <h3 className="font-display text-2xl leading-tight font-bold tracking-tight text-white transition-colors group-hover:text-[#C8FF00]">
              {product.name}
            </h3>
          </Link>

          <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-zinc-400">
            {product.shortDescription}
          </p>
        </div>

        <div className="mt-5 flex items-end justify-between gap-3 border-t border-slate-300/12 pt-4">
          <div>
            <div className="flex items-baseline gap-2">
              <span className="text-xl font-bold tabular-nums text-white">
                {formatINR(product.price)}
              </span>
              {product.originalPrice > product.price && (
                <span className="text-xs tabular-nums text-zinc-400 line-through">
                  {formatINR(product.originalPrice)}
                </span>
              )}
            </div>
            <span className="text-[11px] text-zinc-400">Incl. taxes · TN delivery</span>
          </div>

          <div className="flex items-center gap-2">
            <Link
              to={`/product/${product.slug}`}
              aria-label={`View details for ${product.name}`}
              className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/15 text-zinc-300 transition hover:border-white/40 hover:text-white"
            >
              <ArrowUpRight className="h-4 w-4" />
            </Link>
            <button
              type="button"
              disabled={outOfStock}
              onClick={handleQuickAdd}
              className={`inline-flex h-10 items-center gap-1.5 rounded-full px-4 text-xs font-semibold tracking-wider uppercase transition ${
                outOfStock
                  ? 'cursor-not-allowed bg-white/10 text-zinc-500'
                  : justAdded
                    ? 'bg-emerald-400 text-black'
                    : 'bg-white text-black hover:bg-[#C8FF00]'
              }`}
            >
              {justAdded ? (
                <>
                  <Check className="h-3.5 w-3.5" /> Added
                </>
              ) : (
                <>
                  <ShoppingBag className="h-3.5 w-3.5" /> Add
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
};
