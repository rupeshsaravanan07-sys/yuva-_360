import React from 'react';
import { Link } from 'react-router-dom';
import { X, Trash2, Plus, Minus, ShoppingBag, ArrowRight } from 'lucide-react';
import { useCart, MAX_CART_ITEM_QUANTITY } from '../context/CartContext';
import { formatINR } from '../utils/format';
import { getPrimaryProductImage, handleProductImageError } from '../utils/productImages';

export const CartDrawer: React.FC = () => {
  const { lines, subtotal, totalCount, isDrawerOpen, closeDrawer, updateQuantity, removeItem } =
    useCart();

  if (!isDrawerOpen) return null;

  return (
    <div className="fixed inset-0 z-[65] flex justify-end">
      <div
        className="fixed inset-0 bg-black/70 backdrop-blur-sm transition-opacity"
        onClick={closeDrawer}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Shopping Cart"
        className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-slate-300/15 bg-[#080d1a] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-300/15 px-6 py-5">
          <div className="flex items-center gap-2.5">
            <ShoppingBag className="h-5 w-5 text-[#C8FF00]" />
            <h2 className="font-display text-2xl font-bold tracking-wide text-white uppercase">
              Your Kit ({totalCount})
            </h2>
          </div>
          <button
            type="button"
            onClick={closeDrawer}
            aria-label="Close cart drawer"
            className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-zinc-400 transition hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {lines.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full border border-[#38BDF8]/30 bg-[#38BDF8]/10">
                <ShoppingBag className="h-7 w-7 text-[#38BDF8]" />
              </div>
              <p className="font-display text-2xl font-semibold text-white uppercase">
                Your Locker Is Empty
              </p>
              <p className="mt-2 max-w-xs text-sm text-slate-300">
                Explore pro-grade sports equipment and inspect studio photos before adding to your kit.
              </p>
              <Link
                to="/shop"
                onClick={closeDrawer}
                className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#C8FF00] px-6 py-3 text-xs font-semibold tracking-wider text-black uppercase"
              >
                Browse Gear <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          ) : (
            <ul className="space-y-4">
              {lines.map(({ product, variant, quantity, unitPrice, lineTotal }) => (
                <li
                  key={`${product.id}-${variant.id}`}
                  className="flex gap-4 rounded-2xl border border-white/10 bg-[#111117] p-3.5"
                >
                  <Link
                    to={`/product/${product.slug}`}
                    onClick={closeDrawer}
                    className="h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-[#07070a]"
                  >
                    <img
                      src={getPrimaryProductImage(product.images, product.categorySlug)}
                      alt={product.name}
                      onError={(e) => handleProductImageError(e, product.categorySlug)}
                      className="h-full w-full object-cover"
                    />
                  </Link>

                  <div className="flex min-w-0 flex-1 flex-col justify-between">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <Link
                          to={`/product/${product.slug}`}
                          onClick={closeDrawer}
                          className="block truncate text-sm font-semibold text-white hover:text-[#C8FF00]"
                        >
                          {product.name}
                        </Link>
                        <p className="mt-0.5 text-xs text-zinc-400">{variant.label}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeItem(product.id, variant.id)}
                        aria-label={`Remove ${product.name}`}
                        className="text-zinc-500 transition hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="mt-3 flex items-center justify-between">
                      <div className="inline-flex items-center rounded-full border border-white/10 bg-black/50">
                        <button
                          type="button"
                          onClick={() => updateQuantity(product.id, variant.id, quantity - 1)}
                          aria-label="Decrease quantity"
                          className="flex h-7 w-7 items-center justify-center text-zinc-300 hover:text-white"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="w-7 text-center text-xs font-medium tabular-nums text-white">
                          {quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateQuantity(product.id, variant.id, quantity + 1)}
                          disabled={quantity >= Math.min(MAX_CART_ITEM_QUANTITY, variant.stock)}
                          aria-label="Increase quantity"
                          className="flex h-7 w-7 items-center justify-center text-zinc-300 hover:text-white disabled:opacity-40"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-semibold tabular-nums text-white">
                          {formatINR(lineTotal)}
                        </p>
                        {quantity > 1 && (
                          <p className="text-[11px] tabular-nums text-zinc-500">
                            {formatINR(unitPrice)} each
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {lines.length > 0 && (
          <div className="border-t border-white/10 bg-[#07070a] px-6 py-5">
            <div className="flex items-center justify-between text-sm">
              <span className="text-zinc-400">Subtotal</span>
              <span className="text-lg font-bold tabular-nums text-white">
                {formatINR(subtotal)}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              Delivery charges calculated by Tamil Nadu PIN code on the Cart page.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-2.5">
              <Link
                to="/cart"
                onClick={closeDrawer}
                className="inline-flex items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-3.5 text-xs font-bold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d]"
              >
                Open Full Cart & PIN Estimator <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
};
