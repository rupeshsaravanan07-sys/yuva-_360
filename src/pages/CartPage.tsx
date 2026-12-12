import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ShoppingBag,
  Trash2,
  Plus,
  Minus,
  ArrowRight,
  Lock,
  ArrowLeft,
} from 'lucide-react';
import { useCart, MAX_CART_ITEM_QUANTITY } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import { PinCodeChecker } from '../components/PinCodeChecker';
import { PinLookupResult } from '../data/pincodes';
import { formatINR } from '../utils/format';
import { getPrimaryProductImage, handleProductImageError } from '../utils/productImages';

export const CartPage: React.FC = () => {
  const {
    lines,
    unavailableItems,
    subtotal,
    totalCount,
    updateQuantity,
    removeItem,
    clearCart,
  } = useCart();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [pinResult, setPinResult] = useState<PinLookupResult | null>(null);

  const deliveryFee =
    pinResult && pinResult.status === 'serviceable' ? pinResult.rate.deliveryCharge : null;
  const estimatedTotal = subtotal + (deliveryFee ?? 0);

  return (
    <div className="min-h-screen bg-transparent pt-28 pb-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-300/15 pb-8">
          <div>
            <span className="font-mono-label text-xs tracking-[0.22em] text-[#38BDF8] uppercase">
              // Kit Bag · Tamil Nadu Dispatch
            </span>
            <h1 className="mt-2 font-display text-5xl font-extrabold tracking-tight text-white uppercase sm:text-6xl">
              Your Shopping Cart ({totalCount})
            </h1>
          </div>
          {(lines.length > 0 || unavailableItems.length > 0) && (
            <button
              type="button"
              onClick={clearCart}
              className="text-xs font-medium text-zinc-400 underline underline-offset-4 hover:text-red-400"
            >
              Clear Entire Cart
            </button>
          )}
        </div>

        {lines.length === 0 && unavailableItems.length === 0 ? (
          <div className="arena-card mt-10 flex flex-col items-center justify-center rounded-3xl p-12 text-center sm:p-16">
            <div className="mb-5 flex h-20 w-20 items-center justify-center rounded-full border border-[#38BDF8]/30 bg-[#38BDF8]/10 shadow-[0_0_28px_rgba(56,189,248,0.16)]">
              <ShoppingBag className="h-9 w-9 text-[#38BDF8]" />
            </div>
            <h2 className="font-display text-3xl font-bold text-white uppercase">
              Your Cart Is Empty
            </h2>
            <p className="mt-2 max-w-md text-sm text-slate-300">
              Explore our sports arenas and studio product showcase to build your match-day kit.
            </p>
            <Link
              to="/shop"
              className="mt-7 inline-flex items-center gap-2 rounded-full bg-[#C8FF00] px-8 py-4 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d]"
            >
              Explore Shop <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        ) : (
          <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-12">
            {/* Cart Lines */}
            <div className="space-y-4 lg:col-span-7">
              {unavailableItems.map((item) => (
                <div
                  key={item.id}
                  className="arena-card flex items-center justify-between gap-4 rounded-3xl border border-amber-500/30 p-5"
                >
                  <div>
                    <p className="font-semibold text-white">{item.name}</p>
                    <p className="mt-1 text-xs text-amber-200">
                      No longer available · quantity {item.quantity}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeItem(item.productId, item.variantId)}
                    aria-label={`Remove unavailable ${item.name}`}
                    className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full border border-white/10 px-3 text-xs text-zinc-300 transition hover:border-red-400/40 hover:text-red-400"
                  >
                    <Trash2 className="h-4 w-4" />
                    Remove
                  </button>
                </div>
              ))}

              {lines.map(({ product, variant, quantity, unitPrice, lineTotal }) => (
                <div
                  key={`${product.id}-${variant.id}`}
                  className="arena-card flex flex-col gap-5 rounded-3xl p-5 sm:flex-row sm:items-center"
                >
                  <Link
                    to={`/product/${product.slug}`}
                    className="h-28 w-full shrink-0 overflow-hidden rounded-2xl bg-[#07070a] sm:w-32"
                  >
                    <img
                      src={getPrimaryProductImage(product.images, product.categorySlug)}
                      alt={product.name}
                      onError={(e) => handleProductImageError(e, product.categorySlug)}
                      className="h-full w-full object-cover"
                    />
                  </Link>

                  <div className="flex flex-1 flex-col justify-between gap-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <span className="font-mono-label text-[10px] tracking-[0.18em] text-[#C8FF00] uppercase">
                          {product.brand} · {product.categoryName}
                        </span>
                        <Link
                          to={`/product/${product.slug}`}
                          className="mt-1 block font-display text-2xl font-bold text-white hover:text-[#C8FF00]"
                        >
                          {product.name}
                        </Link>
                        <p className="mt-0.5 text-xs text-zinc-400">
                          Variant: {variant.sizeOrWeight} · {variant.colorName}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeItem(product.id, variant.id)}
                        aria-label={`Remove ${product.name}`}
                        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 text-zinc-400 transition hover:border-red-400/40 hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-3">
                      <div className="inline-flex items-center rounded-full border border-white/15 bg-black/50">
                        <button
                          type="button"
                          onClick={() => updateQuantity(product.id, variant.id, quantity - 1)}
                          aria-label="Decrease quantity"
                          className="flex h-9 w-9 items-center justify-center text-zinc-300 hover:text-white"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="w-9 text-center text-sm font-semibold tabular-nums text-white">
                          {quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateQuantity(product.id, variant.id, quantity + 1)}
                          disabled={quantity >= Math.min(MAX_CART_ITEM_QUANTITY, variant.stock)}
                          aria-label="Increase quantity"
                          className="flex h-9 w-9 items-center justify-center text-zinc-300 hover:text-white disabled:opacity-40"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="text-right">
                        <div className="text-xl font-bold tabular-nums text-white">
                          {formatINR(lineTotal)}
                        </div>
                        <div className="text-xs tabular-nums text-zinc-500">
                          {formatINR(unitPrice)} × {quantity}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ))}

              <Link
                to="/shop"
                className="inline-flex items-center gap-2 pt-2 text-xs font-semibold tracking-wider text-zinc-300 uppercase hover:text-[#C8FF00]"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Continue Shopping
              </Link>
            </div>

            {/* Summary & Tamil Nadu Delivery Estimator */}
            <div className="space-y-5 lg:col-span-5">
              <PinCodeChecker onPinResolved={setPinResult} />

              <div className="arena-card rounded-3xl p-6 sm:p-7">
                <h2 className="font-display text-2xl font-bold tracking-wide text-white uppercase">
                  Order Summary
                </h2>

                <div className="mt-5 space-y-3 border-b border-white/10 pb-5 text-sm">
                  <div className="flex items-center justify-between text-zinc-300">
                    <span>
                      Products Subtotal ({totalCount} {totalCount === 1 ? 'item' : 'items'})
                    </span>
                    <span className="font-semibold tabular-nums text-white">
                      {formatINR(subtotal)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-zinc-300">
                    <span>Estimated Delivery (Tamil Nadu)</span>
                    <span className="font-semibold tabular-nums text-white">
                      {deliveryFee !== null ? formatINR(deliveryFee) : 'Check PIN above'}
                    </span>
                  </div>
                </div>

                <div className="mt-5 flex items-baseline justify-between">
                  <span className="text-sm font-semibold text-zinc-300">
                    Estimated Final Amount
                  </span>
                  <span className="text-3xl font-extrabold tabular-nums text-[#C8FF00]">
                    {formatINR(estimatedTotal)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => navigate(user ? '/checkout' : '/login?redirect=/checkout')}
                  className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-4 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d]"
                >
                  <Lock className="h-4 w-4" /> Proceed to Checkout
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
