import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Category, Product } from '../types/store';
import { SAMPLE_CATEGORIES } from '../data/categories';
import { SAMPLE_PRODUCTS } from '../data/products';

interface CatalogContextValue {
  categories: Category[];
  products: Product[];
  loading: boolean;
  refreshCatalog: () => Promise<void>;
}

const CatalogContext = createContext<CatalogContextValue | null>(null);

export const CatalogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [categories, setCategories] = useState<Category[]>(SAMPLE_CATEGORIES);
  const [products, setProducts] = useState<Product[]>(SAMPLE_PRODUCTS);
  const [loading, setLoading] = useState(true);

  const refreshCatalog = useCallback(async () => {
    try {
      const [catRes, prodRes] = await Promise.all([
        fetch('/api/categories'),
        fetch('/api/products'),
      ]);
      if (catRes.ok) {
        const data = await catRes.json();
        if (Array.isArray(data.categories) && data.categories.length > 0) {
          setCategories(data.categories);
        }
      }
      if (prodRes.ok) {
        const data = await prodRes.json();
        if (Array.isArray(data.products)) {
          setProducts(data.products);
        }
      }
    } catch {
      // Fallback gracefully to static Phase 1 defaults if API server is not started
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshCatalog();
  }, [refreshCatalog]);

  return (
    <CatalogContext.Provider value={{ categories, products, loading, refreshCatalog }}>
      {children}
    </CatalogContext.Provider>
  );
};

export function useCatalog(): CatalogContextValue {
  const ctx = useContext(CatalogContext);
  if (!ctx) throw new Error('useCatalog must be used within CatalogProvider');
  return ctx;
}
