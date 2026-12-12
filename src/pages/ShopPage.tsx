import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SlidersHorizontal, Search, X, RotateCcw } from 'lucide-react';
import { useCatalog } from '../context/CatalogContext';
import { ProductCard } from '../components/ProductCard';

type SortOption = 'best-selling' | 'newest' | 'price-asc' | 'price-desc';

export const ShopPage: React.FC = () => {
  const { categories, products } = useCatalog();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialCategory = searchParams.get('category') || 'all';
  const initialQuery = searchParams.get('q') || '';
  const initialSort = (searchParams.get('sort') as SortOption) || 'best-selling';
  const initialOffers = searchParams.get('offers') === 'true';

  const [selectedCategory, setSelectedCategory] = useState<string>(initialCategory);
  const [searchQuery, setSearchQuery] = useState<string>(initialQuery);
  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [maxPrice, setMaxPrice] = useState<number>(20000);
  const [inStockOnly, setInStockOnly] = useState<boolean>(true);
  const [minRating, setMinRating] = useState<number>(0);
  const [offersOnly, setOffersOnly] = useState<boolean>(initialOffers);
  const [sortBy, setSortBy] = useState<SortOption>(initialSort);
  const [filtersOpenMobile, setFiltersOpenMobile] = useState(false);

  // Keep synced when URL params change via header links
  React.useEffect(() => {
    setSelectedCategory(searchParams.get('category') || 'all');
    setSearchQuery(searchParams.get('q') || '');
    const s = searchParams.get('sort') as SortOption | null;
    if (s) setSortBy(s);
    setOffersOnly(searchParams.get('offers') === 'true');
  }, [searchParams]);

  const brands = useMemo(
    () => Array.from(new Set(products.map((p) => p.brand))),
    [products],
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = products.filter((p) => {
      if (selectedCategory !== 'all' && p.categorySlug !== selectedCategory) return false;
      if (selectedBrand !== 'all' && p.brand !== selectedBrand) return false;
      if (p.price > maxPrice) return false;
      const hasAvailableVariant =
        p.variants.length === 0 || p.variants.some((v) => v.stock > 0);
      if (inStockOnly && (p.stock <= 0 || !hasAvailableVariant)) return false;
      if (p.rating < minRating) return false;
      if (offersOnly && !p.isSpecialOffer) return false;
      if (q) {
        const hay = `${p.name} ${p.brand} ${p.categoryName} ${p.shortDescription}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'price-asc':
          return a.price - b.price;
        case 'price-desc':
          return b.price - a.price;
        case 'newest':
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        case 'best-selling':
        default:
          return b.reviewCount - a.reviewCount;
      }
    });
  }, [products, selectedCategory, selectedBrand, maxPrice, inStockOnly, minRating, offersOnly, searchQuery, sortBy]);

  const resetAll = () => {
    setSelectedCategory('all');
    setSearchQuery('');
    setSelectedBrand('all');
    setMaxPrice(20000);
    setInStockOnly(true);
    setMinRating(0);
    setOffersOnly(false);
    setSortBy('best-selling');
    setSearchParams({});
  };

  return (
    <div className="min-h-screen bg-transparent pt-28 pb-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="flex flex-col justify-between gap-6 border-b border-slate-300/15 pb-8 md:flex-row md:items-end">
          <div>
            <span className="font-mono-label text-xs tracking-[0.22em] text-[#38BDF8] uppercase">
              // Arena Catalogue · Live Storefront
            </span>
            <h1 className="mt-2 font-display text-5xl font-extrabold tracking-tight text-white uppercase sm:text-6xl">
              Shop Pro Gear
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 sm:w-72 sm:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search gear or brand..."
                aria-label="Filter products"
                className="w-full rounded-full border border-slate-300/20 bg-[#0b1326] py-2.5 pr-4 pl-10 text-sm text-white placeholder-slate-400 outline-none focus:border-[#C8FF00]"
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              aria-label="Sort products"
              className="rounded-full border border-slate-300/20 bg-[#0b1326] px-4 py-2.5 text-xs font-semibold tracking-wider text-white uppercase outline-none focus:border-[#C8FF00]"
            >
              <option value="best-selling">Sort: Best Selling</option>
              <option value="newest">Sort: Newest</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="price-desc">Price: High to Low</option>
            </select>

            <button
              type="button"
              onClick={() => setFiltersOpenMobile((o) => !o)}
              className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-[#0c0c11] px-4 py-2.5 text-xs font-semibold tracking-wider text-white uppercase lg:hidden"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-[#C8FF00]" /> Filters
            </button>
          </div>
        </div>

        {/* Main Grid: Sidebar + Products */}
        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
          <aside
            className={`${
              filtersOpenMobile ? 'block' : 'hidden'
            } arena-card h-fit rounded-3xl p-6 lg:sticky lg:top-24 lg:col-span-3 lg:block`}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-4">
              <h2 className="font-display text-xl font-bold tracking-wide text-white uppercase">
                Filters
              </h2>
              <button
                type="button"
                onClick={resetAll}
                className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-[#C8FF00]"
              >
                <RotateCcw className="h-3 w-3" /> Reset
              </button>
            </div>

            {/* Category */}
            <div className="mt-5">
              <h3 className="font-mono-label text-[11px] tracking-[0.18em] text-zinc-400 uppercase">
                Sport Category
              </h3>
              <div className="mt-3 flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('all')}
                  className={`flex items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium transition ${
                    selectedCategory === 'all'
                      ? 'bg-[#C8FF00] font-bold text-black'
                      : 'text-zinc-300 hover:bg-white/5'
                  }`}
                >
                  <span>All Sports</span>
                  <span>{products.length}</span>
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.slug)}
                    className={`flex items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-medium transition ${
                      selectedCategory === cat.slug
                        ? 'bg-[#C8FF00] font-bold text-black'
                        : 'text-zinc-300 hover:bg-white/5'
                    }`}
                  >
                    <span>{cat.name}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Price Range */}
            <div className="mt-6 border-t border-white/10 pt-5">
              <div className="flex items-center justify-between">
                <span className="font-mono-label text-[11px] tracking-[0.18em] text-zinc-400 uppercase">
                  Max Price
                </span>
                <span className="text-xs font-bold tabular-nums text-[#C8FF00]">
                  ₹{maxPrice.toLocaleString('en-IN')}
                </span>
              </div>
              <input
                type="range"
                min={2000}
                max={20000}
                step={500}
                value={maxPrice}
                onChange={(e) => setMaxPrice(Number(e.target.value))}
                aria-label="Maximum price filter"
                className="mt-3 w-full accent-[#C8FF00]"
              />
            </div>

            {/* Brand */}
            <div className="mt-6 border-t border-white/10 pt-5">
              <span className="font-mono-label text-[11px] tracking-[0.18em] text-zinc-400 uppercase">
                Brand
              </span>
              <select
                value={selectedBrand}
                onChange={(e) => setSelectedBrand(e.target.value)}
                aria-label="Filter by brand"
                className="mt-2.5 w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white outline-none focus:border-[#C8FF00]"
              >
                <option value="all">All Brands</option>
                {brands.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>

            {/* Rating */}
            <div className="mt-6 border-t border-white/10 pt-5">
              <span className="font-mono-label text-[11px] tracking-[0.18em] text-zinc-400 uppercase">
                Minimum Rating
              </span>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {[0, 4.5, 4.8].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setMinRating(r)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                      minRating === r
                        ? 'bg-[#C8FF00] font-bold text-black'
                        : 'border border-white/15 text-zinc-300 hover:border-white/30'
                    }`}
                  >
                    {r === 0 ? 'Any' : `${r}★+`}
                  </button>
                ))}
              </div>
            </div>

            {/* Availability & Offers */}
            <div className="mt-6 space-y-3 border-t border-white/10 pt-5 text-xs">
              <label className="flex cursor-pointer items-center justify-between text-zinc-300">
                <span>Available (In Stock) Only</span>
                <input
                  type="checkbox"
                  checked={inStockOnly}
                  onChange={(e) => setInStockOnly(e.target.checked)}
                  className="h-4 w-4 accent-[#C8FF00]"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between text-zinc-300">
                <span>Special Offers Only</span>
                <input
                  type="checkbox"
                  checked={offersOnly}
                  onChange={(e) => setOffersOnly(e.target.checked)}
                  className="h-4 w-4 accent-[#C8FF00]"
                />
              </label>
            </div>
          </aside>

          {/* Results Grid */}
          <div className="lg:col-span-9">
            <div className="mb-5 flex items-center justify-between text-xs text-zinc-400">
              <span>
                Showing <strong className="text-white">{filtered.length}</strong>{' '}
                {filtered.length === 1 ? 'product' : 'products'}
              </span>
              {(selectedCategory !== 'all' || searchQuery || selectedBrand !== 'all' || offersOnly) && (
                <button
                  type="button"
                  onClick={resetAll}
                  className="inline-flex items-center gap-1 rounded-full border border-white/15 px-3 py-1 text-zinc-300 hover:border-[#C8FF00] hover:text-[#C8FF00]"
                >
                  Clear Filters <X className="h-3 w-3" />
                </button>
              )}
            </div>

            {filtered.length === 0 ? (
              <div className="arena-card flex flex-col items-center justify-center rounded-3xl p-14 text-center">
                {products.length === 0 ? (
                  <>
                    <span className="font-mono-label rounded-full border border-[#38BDF8]/35 bg-[#38BDF8]/12 px-3.5 py-1 text-[10px] tracking-[0.2em] text-[#7DD3FC] uppercase">
                      Catalogue Empty
                    </span>
                    <p className="mt-4 font-display text-3xl font-bold text-white uppercase">
                      No Products Added Yet
                    </p>
                    <p className="mt-2 max-w-md text-sm text-slate-300">
                      Product photos, pricing, and descriptions will be uploaded by the website owner through the Admin Portal.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="font-display text-3xl font-bold text-white uppercase">
                      No Matching Gear Found
                    </p>
                    <p className="mt-2 max-w-sm text-sm text-zinc-400">
                      Try widening your price ceiling or clearing your active category and search filters.
                    </p>
                    <button
                      type="button"
                      onClick={resetAll}
                      className="mt-6 rounded-full bg-[#C8FF00] px-6 py-3 text-xs font-bold tracking-wider text-black uppercase"
                    >
                      Reset All Filters
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-3">
                {filtered.map((product) => (
                  <ProductCard key={product.id} product={product} />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
