import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { CartItem, Product, ProductVariant } from '../types/store';
import { useCatalog } from './CatalogContext';
import { useAuth } from './AuthContext';

export interface HydratedCartLine {
  serverItemId?: string;
  product: Product;
  variant: ProductVariant;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface UnavailableCartItem {
  id: string;
  productId: string;
  variantId: string;
  name: string;
  quantity: number;
}

interface CartContextValue {
  items: CartItem[];
  lines: HydratedCartLine[];
  unavailableItems: UnavailableCartItem[];
  totalCount: number;
  subtotal: number;
  isDrawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  addItem: (productId: string, variantId?: string, qty?: number, openOnAdd?: boolean) => void;
  updateQuantity: (productId: string, variantId: string, qty: number) => void;
  removeItem: (productId: string, variantId: string) => void;
  removeUnavailableItems: () => Promise<void>;
  clearCart: () => void;
  lastAddedLabel: string | null;
}

const STORAGE_KEY = 'apex_arena_cart_v1';
export const MAX_CART_ITEM_QUANTITY = 20;

function sanitizeStoredCartItems(parsed: unknown[]): CartItem[] {
  const deduped = new Map<string, CartItem>();
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as { productId?: unknown; variantId?: unknown; quantity?: unknown };
    const productId = typeof raw.productId === 'string' ? raw.productId.trim() : '';
    if (!productId) continue;
    const variantId = typeof raw.variantId === 'string' ? raw.variantId.trim() : '';
    const numQty = Number(raw.quantity);
    const qty = Number.isFinite(numQty)
      ? Math.min(MAX_CART_ITEM_QUANTITY, Math.max(1, Math.trunc(numQty)))
      : 1;
    const key = `${productId}::${variantId}`;
    const existing = deduped.get(key);
    if (existing) {
      existing.quantity = Math.min(MAX_CART_ITEM_QUANTITY, existing.quantity + qty);
    } else {
      deduped.set(key, { productId, variantId, quantity: qty });
    }
  }
  return Array.from(deduped.values());
}

const CartContext = createContext<CartContextValue | null>(null);

export const CartProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { products } = useCatalog();
  const { user } = useAuth();

  const [items, setItems] = useState<CartItem[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return sanitizeStoredCartItems(parsed);
      }
    } catch {
      // Ignore storage errors
    }
    return [];
  });
  const [serverLineIds, setServerLineIds] = useState<Record<string, string>>({});
  const [unavailableItems, setUnavailableItems] = useState<UnavailableCartItem[]>([]);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [lastAddedLabel, setLastAddedLabel] = useState<string | null>(null);

  const syncFromServer = useCallback(async () => {
    if (!user) return;
    try {
      const res = await fetch('/api/cart', { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.cart?.lines && Array.isArray(data.cart.lines)) {
        const mapped: CartItem[] = [];
        const idMap: Record<string, string> = {};
        for (const l of data.cart.lines) {
          const vid = l.variantId ?? '';
          mapped.push({ productId: l.productId, variantId: vid, quantity: l.quantity });
          idMap[`${l.productId}::${vid}`] = l.id;
        }
        setItems(mapped);
        setServerLineIds(idMap);
        setUnavailableItems(
          data.cart.lines
            .filter((line: { isAvailable?: boolean }) => line.isAvailable === false)
            .map((line: {
              id: string;
              productId: string;
              variantId: string | null;
              name: string;
              quantity: number;
            }) => ({
              id: line.id,
              productId: line.productId,
              variantId: line.variantId ?? '',
              name: line.name,
              quantity: line.quantity,
            })),
        );
      }
    } catch {
      // Keep local state if offline
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      syncFromServer();
    } else {
      setServerLineIds({});
      setUnavailableItems([]);
    }
  }, [user, syncFromServer]);

  useEffect(() => {
    if (!user) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      } catch {
        // Ignore storage quota errors
      }
    }
  }, [items, user]);

  useEffect(() => {
    if (!lastAddedLabel) return;
    const t = setTimeout(() => setLastAddedLabel(null), 2600);
    return () => clearTimeout(t);
  }, [lastAddedLabel]);

  const lines = useMemo<HydratedCartLine[]>(() => {
    return items
      .map<HydratedCartLine | null>((item) => {
        const product = products.find((p) => p.id === item.productId);
        if (!product) return null;
        const variant =
          product.variants.find((v) => v.id === item.variantId) ??
          product.variants[0] ?? {
            id: '',
            label: 'Standard',
            sizeOrWeight: 'Standard',
            colorName: 'Standard',
            colorHex: '#C8FF00',
            priceDelta: 0,
            stock: product.stock,
          };
        const unitPrice = Math.max(0, product.price + variant.priceDelta);
        const clampedQty = Math.max(
          1,
          Math.min(item.quantity, MAX_CART_ITEM_QUANTITY, Math.max(1, variant.stock)),
        );
        return {
          serverItemId: serverLineIds[`${product.id}::${variant.id}`],
          product,
          variant,
          quantity: clampedQty,
          unitPrice,
          lineTotal: unitPrice * clampedQty,
        };
      })
      .filter((x): x is HydratedCartLine => x !== null);
  }, [items, products, serverLineIds]);

  const totalCount = useMemo(
    () => lines.reduce((sum, l) => sum + l.quantity, 0),
    [lines],
  );

  const subtotal = useMemo(
    () => lines.reduce((sum, l) => sum + l.lineTotal, 0),
    [lines],
  );

  const addItem = (
    productId: string,
    variantId?: string,
    qty = 1,
    openOnAdd = true,
  ) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;
    const chosenVariant =
      (variantId ? product.variants.find((v) => v.id === variantId) : undefined) ??
      product.variants.find((v) => v.stock > 0) ??
      product.variants[0];
    const maxStock = chosenVariant ? chosenVariant.stock : product.stock;
    if (maxStock <= 0) return;

    const vid = chosenVariant?.id ?? '';
    const existingQty =
      items.find((i) => i.productId === productId && i.variantId === vid)?.quantity ?? 0;
    const maxAllowedTotal = Math.min(MAX_CART_ITEM_QUANTITY, maxStock);
    const remainingCapacity = Math.max(0, maxAllowedTotal - existingQty);
    const addableQty = Math.min(remainingCapacity, Math.max(1, Math.trunc(qty)));

    if (addableQty <= 0) {
      if (openOnAdd) setIsDrawerOpen(true);
      return;
    }

    if (user) {
      fetch('/api/cart/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          productId,
          variantId: vid || undefined,
          quantity: addableQty,
        }),
      })
        .then(() => syncFromServer())
        .catch(() => {});
    }

    setItems((prev) => {
      const idx = prev.findIndex((i) => i.productId === productId && i.variantId === vid);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = {
          ...copy[idx],
          quantity: Math.min(maxAllowedTotal, copy[idx].quantity + addableQty),
        };
        return copy;
      }
      return [
        ...prev,
        {
          productId,
          variantId: vid,
          quantity: addableQty,
        },
      ];
    });
    setLastAddedLabel(`${product.name}${chosenVariant ? ` (${chosenVariant.label})` : ''}`);
    if (openOnAdd) setIsDrawerOpen(true);
  };

  const updateQuantity = (productId: string, variantId: string, qty: number) => {
    if (qty <= 0) {
      removeItem(productId, variantId);
      return;
    }
    const product = products.find((p) => p.id === productId);
    const variant = product?.variants.find((v) => v.id === variantId);
    const maxStock = variant?.stock ?? product?.stock ?? MAX_CART_ITEM_QUANTITY;
    const nextQty = Math.min(MAX_CART_ITEM_QUANTITY, maxStock, Math.max(1, Math.trunc(qty)));

    const serverId = serverLineIds[`${productId}::${variantId}`];
    if (user && serverId) {
      fetch(`/api/cart/items/${serverId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ quantity: nextQty }),
      })
        .then(() => syncFromServer())
        .catch(() => {});
    }

    setItems((prev) =>
      prev.map((i) =>
        i.productId === productId && i.variantId === variantId
          ? { ...i, quantity: nextQty }
          : i,
      ),
    );
  };

  const removeItem = (productId: string, variantId: string) => {
    const serverId = serverLineIds[`${productId}::${variantId}`];
    if (user && serverId) {
      fetch(`/api/cart/items/${serverId}`, {
        method: 'DELETE',
        credentials: 'include',
      })
        .then(() => syncFromServer())
        .catch(() => {});
    }
    setItems((prev) =>
      prev.filter((i) => !(i.productId === productId && i.variantId === variantId)),
    );
  };

  const removeUnavailableItems = async () => {
    if (!user || unavailableItems.length === 0) return;

    const responses = await Promise.all(
      unavailableItems.map((item) =>
        fetch(`/api/cart/items/${item.id}`, {
          method: 'DELETE',
          credentials: 'include',
        }),
      ),
    );
    if (responses.some((response) => !response.ok)) {
      throw new Error('Unable to remove unavailable items from your cart. Please try again.');
    }

    await syncFromServer();
  };

  const clearCart = () => {
    if (user) {
      fetch('/api/cart', { method: 'DELETE', credentials: 'include' }).catch(() => {});
    }
    setItems([]);
  };

  return (
    <CartContext.Provider
      value={{
        items,
        lines,
        unavailableItems,
        totalCount,
        subtotal,
        isDrawerOpen,
        openDrawer: () => setIsDrawerOpen(true),
        closeDrawer: () => setIsDrawerOpen(false),
        addItem,
        updateQuantity,
        removeItem,
        removeUnavailableItems,
        clearCart,
        lastAddedLabel,
      }}
    >
      {children}
    </CartContext.Provider>
  );
};

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within CartProvider');
  return ctx;
}
