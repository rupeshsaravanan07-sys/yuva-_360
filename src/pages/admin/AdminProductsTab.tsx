import React, { useState } from 'react';
import { Plus, Upload, Trash2, Edit3, Power, X, FolderPlus } from 'lucide-react';
import { formatINR } from '../../utils/format';
import { getPrimaryProductImage, handleProductImageError } from '../../utils/productImages';

export interface AdminCategory {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  _count?: { products: number };
}

export interface AdminProduct {
  id: string;
  categoryId: string;
  slug: string;
  name: string;
  brand: string;
  shortDescription: string;
  description: string;
  price: number;
  originalPrice: number;
  specsJson: string;
  isNewArrival: boolean;
  isBestSeller: boolean;
  isTrending: boolean;
  isRecommended: boolean;
  isSpecialOffer: boolean;
  offerTag: string | null;
  isActive: boolean;
  isArchived: boolean;
  category: { id: string; name: string };
  images: Array<{ id: string; url: string }>;
  variants: Array<{
    id: string;
    label: string;
    sizeOrWeight: string;
    colorName: string;
    colorHex: string;
    priceDelta: number;
    inventory: {
      id: string;
      currentStock: number;
      reservedStock: number;
      minStockAlert: number;
    } | null;
  }>;
}

interface VariantDraft {
  id?: string;
  label: string;
  sizeOrWeight: string;
  colorName: string;
  colorHex: string;
  priceDelta: number;
  stock: number;
  minStockAlert: number;
}

interface AdminProductsTabProps {
  products: AdminProduct[];
  categories: AdminCategory[];
  onRefresh: () => Promise<void>;
}

export const AdminProductsTab: React.FC<AdminProductsTabProps> = ({
  products,
  categories,
  onRefresh,
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const [catFormOpen, setCatFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [categoryId, setCategoryId] = useState(categories[0]?.id || '');
  const [shortDescription, setShortDescription] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [originalPrice, setOriginalPrice] = useState('');
  const [offerTag, setOfferTag] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [uploading, setUploading] = useState(false);
  const [variants, setVariants] = useState<VariantDraft[]>([
    {
      label: 'Standard',
      sizeOrWeight: 'Standard',
      colorName: 'Black',
      colorHex: '#C8FF00',
      priceDelta: 0,
      stock: 10,
      minStockAlert: 5,
    },
  ]);
  const [isNewArrival, setIsNewArrival] = useState(true);
  const [isBestSeller, setIsBestSeller] = useState(false);
  const [isTrending, setIsTrending] = useState(false);
  const [isRecommended, setIsRecommended] = useState(false);
  const [isSpecialOffer, setIsSpecialOffer] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [saving, setSaving] = useState(false);

  // New Category form state
  const [catName, setCatName] = useState('');
  const [catSlug, setCatSlug] = useState('');
  const [catTagline, setCatTagline] = useState('');

  const openCreate = () => {
    setEditingId(null);
    setName('');
    setBrand('');
    setCategoryId(categories[0]?.id || '');
    setShortDescription('');
    setDescription('');
    setPrice('');
    setOriginalPrice('');
    setOfferTag('');
    setImages([]);
    setVariants([
      {
        label: 'Standard',
        sizeOrWeight: 'Standard',
        colorName: 'Black',
        colorHex: '#C8FF00',
        priceDelta: 0,
        stock: 10,
        minStockAlert: 5,
      },
    ]);
    setIsNewArrival(true);
    setIsBestSeller(false);
    setIsTrending(false);
    setIsRecommended(false);
    setIsSpecialOffer(false);
    setIsActive(true);
    setError(null);
    setFormOpen(true);
  };

  const openEdit = (p: AdminProduct) => {
    setEditingId(p.id);
    setName(p.name);
    setBrand(p.brand);
    setCategoryId(p.categoryId);
    setShortDescription(p.shortDescription);
    setDescription(p.description);
    setPrice(String(p.price));
    setOriginalPrice(String(p.originalPrice));
    setOfferTag(p.offerTag || '');
    setImages(p.images.map((i) => i.url));
    setVariants(
      p.variants.map((v) => ({
        id: v.id,
        label: v.label,
        sizeOrWeight: v.sizeOrWeight,
        colorName: v.colorName,
        colorHex: v.colorHex,
        priceDelta: v.priceDelta,
        stock: v.inventory?.currentStock ?? 0,
        minStockAlert: v.inventory?.minStockAlert ?? 5,
      })),
    );
    setIsNewArrival(p.isNewArrival);
    setIsBestSeller(p.isBestSeller);
    setIsTrending(p.isTrending);
    setIsRecommended(p.isRecommended);
    setIsSpecialOffer(p.isSpecialOffer);
    setIsActive(p.isActive);
    setError(null);
    setFormOpen(true);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append('images', f));
      const res = await fetch('/api/admin/uploads', {
        method: 'POST',
        credentials: 'include',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed.');
      setImages((prev) => [...prev, ...(data.urls || [])]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = {
        categoryId,
        name,
        brand,
        shortDescription,
        description,
        price: Number(price),
        originalPrice: originalPrice ? Number(originalPrice) : Number(price),
        offerTag: offerTag || null,
        images,
        variants,
        isNewArrival,
        isBestSeller,
        isTrending,
        isRecommended,
        isSpecialOffer,
        isActive,
      };

      const url = editingId ? `/api/admin/products/${editingId}` : '/api/admin/products';
      const method = editingId ? 'PATCH' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.details?.[0]?.message || data.error || 'Failed to save product.');
      }
      setFormOpen(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save product.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (p: AdminProduct) => {
    await fetch(`/api/admin/products/${p.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ isActive: !p.isActive }),
    });
    await onRefresh();
  };

  const handleDeleteOrArchive = async (p: AdminProduct) => {
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/products/${p.id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || `Unable to remove "${p.name}".`);
        return;
      }
      if (data.archived) {
        setNotice(
          `"${p.name}" has existing order or exchange history, so it was archived and hidden from your storefront (use "Show Archived" to view).`,
        );
      } else {
        setNotice(`"${p.name}" was permanently deleted.`);
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to remove "${p.name}".`);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await fetch('/api/admin/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        name: catName,
        slug: catSlug || catName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        tagline: catTagline,
      }),
    });
    if (res.ok) {
      setCatName('');
      setCatSlug('');
      setCatTagline('');
      setCatFormOpen(false);
      await onRefresh();
    }
  };

  const archivedCount = products.filter((p) => p.isArchived).length;
  const visibleProducts = showArchived ? products : products.filter((p) => !p.isArchived);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">
            Products & Categories ({visibleProducts.length})
          </h2>
          <p className="text-xs text-zinc-400">
            Upload product photos, set prices/discounts, sizes/variants, and stock alerts.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {archivedCount > 0 && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="rounded-xl border border-white/15 px-3.5 py-2 text-xs font-semibold text-zinc-300 hover:border-[#C8FF00] hover:text-[#C8FF00]"
            >
              {showArchived ? 'Hide Archived' : `Show Archived (${archivedCount})`}
            </button>
          )}
          <button
            type="button"
            onClick={() => setCatFormOpen((o) => !o)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 px-4 py-2 text-xs font-semibold text-zinc-200 hover:border-[#C8FF00]"
          >
            <FolderPlus className="h-4 w-4" /> Add Category
          </button>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#C8FF00] px-4 py-2 text-xs font-bold text-black uppercase"
          >
            <Plus className="h-4 w-4" /> Add Product
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {notice}
        </div>
      )}
      {error && !formOpen && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          {error}
        </div>
      )}

      {catFormOpen && (
        <form
          onSubmit={handleCreateCategory}
          className="rounded-2xl border border-white/10 bg-[#12141d] p-5"
        >
          <h3 className="text-sm font-bold text-white">New Sports Category</h3>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              value={catName}
              onChange={(e) => setCatName(e.target.value)}
              placeholder="Category Name (e.g. Swimming)"
              className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              value={catSlug}
              onChange={(e) => setCatSlug(e.target.value)}
              placeholder="Slug (auto if blank)"
              className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              value={catTagline}
              onChange={(e) => setCatTagline(e.target.value)}
              placeholder="Short tagline"
              className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>
          <button
            type="submit"
            className="mt-3 rounded-xl bg-[#C8FF00] px-4 py-2 text-xs font-bold text-black"
          >
            Save Category
          </button>
        </form>
      )}

      {formOpen && (
        <form
          onSubmit={handleSaveProduct}
          className="rounded-2xl border border-white/15 bg-[#11131b] p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-white/10 pb-3">
            <h3 className="text-base font-bold text-white">
              {editingId ? 'Edit Product' : 'Add New Product'}
            </h3>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="text-zinc-400 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {error && <p className="rounded-xl bg-red-500/15 p-3 text-xs text-red-300">{error}</p>}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block text-xs">
              <span className="text-zinc-400">Product Name *</span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white"
              />
            </label>
            <label className="block text-xs">
              <span className="text-zinc-400">Brand *</span>
              <input
                type="text"
                required
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white"
              />
            </label>
            <label className="block text-xs">
              <span className="text-zinc-400">Category *</span>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs">
              <span className="text-zinc-400">Selling Price (INR ₹) *</span>
              <input
                type="number"
                required
                min={1}
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white"
              />
            </label>
            <label className="block text-xs">
              <span className="text-zinc-400">MRP / Original Price (INR ₹)</span>
              <input
                type="number"
                min={1}
                value={originalPrice}
                onChange={(e) => setOriginalPrice(e.target.value)}
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white"
              />
            </label>
            <label className="block text-xs">
              <span className="text-zinc-400">Offer Tag (optional)</span>
              <input
                type="text"
                value={offerTag}
                onChange={(e) => setOfferTag(e.target.value)}
                placeholder="e.g. MATCH SPEC"
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white"
              />
            </label>
          </div>

          <label className="block text-xs">
            <span className="text-zinc-400">Short Summary *</span>
            <input
              type="text"
              required
              value={shortDescription}
              onChange={(e) => setShortDescription(e.target.value)}
              className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white"
            />
          </label>

          <label className="block text-xs">
            <span className="text-zinc-400">Full Description *</span>
            <textarea
              required
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white"
            />
          </label>

          {/* Product Image Upload */}
          <div className="space-y-2 rounded-xl border border-white/10 bg-black/30 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">Product Photos</span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-black hover:bg-[#C8FF00]">
                <Upload className="h-3.5 w-3.5" />
                {uploading ? 'Uploading...' : 'Upload Images'}
                <input
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={imageUrlInput}
                onChange={(e) => setImageUrlInput(e.target.value)}
                placeholder="Or paste image path/URL..."
                className="flex-1 rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-xs text-white"
              />
              <button
                type="button"
                onClick={() => {
                  if (imageUrlInput.trim()) {
                    setImages((prev) => [...prev, imageUrlInput.trim()]);
                    setImageUrlInput('');
                  }
                }}
                className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-zinc-200"
              >
                Add URL
              </button>
            </div>
            {images.length > 0 && (
              <div className="flex flex-wrap gap-3 pt-2">
                {images.map((url, idx) => (
                  <div key={`${url}-${idx}`} className="relative h-16 w-16 overflow-hidden rounded-lg border border-white/15">
                    <img src={url} alt="" className="h-full w-full object-cover" />
                    <button
                      type="button"
                      onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                      className="absolute top-0.5 right-0.5 rounded bg-black/80 p-0.5 text-red-400"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Variants & Stock */}
          <div className="space-y-3 rounded-xl border border-white/10 bg-black/30 p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">Sizes / Variants & Stock</span>
              <button
                type="button"
                onClick={() =>
                  setVariants((prev) => [
                    ...prev,
                    {
                      label: `Size ${prev.length + 1}`,
                      sizeOrWeight: 'Standard',
                      colorName: 'Black',
                      colorHex: '#C8FF00',
                      priceDelta: 0,
                      stock: 5,
                      minStockAlert: 5,
                    },
                  ])
                }
                className="rounded-lg border border-white/15 px-3 py-1 text-xs text-[#C8FF00]"
              >
                + Add Variant
              </button>
            </div>
            {variants.map((v, idx) => (
              <div key={idx} className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                <input
                  type="text"
                  required
                  value={v.label}
                  onChange={(e) => {
                    const copy = [...variants];
                    copy[idx] = { ...v, label: e.target.value };
                    setVariants(copy);
                  }}
                  placeholder="Label (e.g. UK 9)"
                  className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white"
                />
                <input
                  type="text"
                  required
                  value={v.sizeOrWeight}
                  onChange={(e) => {
                    const copy = [...variants];
                    copy[idx] = { ...v, sizeOrWeight: e.target.value };
                    setVariants(copy);
                  }}
                  placeholder="Spec"
                  className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white"
                />
                <input
                  type="number"
                  value={v.priceDelta}
                  onChange={(e) => {
                    const copy = [...variants];
                    copy[idx] = { ...v, priceDelta: Number(e.target.value) };
                    setVariants(copy);
                  }}
                  placeholder="Price +/-"
                  className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white"
                />
                <input
                  type="number"
                  min={0}
                  value={v.stock}
                  onChange={(e) => {
                    const copy = [...variants];
                    copy[idx] = { ...v, stock: Number(e.target.value) };
                    setVariants(copy);
                  }}
                  placeholder="Stock"
                  className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white"
                />
                <input
                  type="number"
                  min={0}
                  value={v.minStockAlert}
                  onChange={(e) => {
                    const copy = [...variants];
                    copy[idx] = { ...v, minStockAlert: Number(e.target.value) };
                    setVariants(copy);
                  }}
                  placeholder="Min Alert"
                  className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white"
                />
                {variants.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setVariants((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-lg border border-red-500/30 text-xs text-red-400"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-4 text-xs text-zinc-300">
            {[
              ['Enabled (Visible)', isActive, setIsActive],
              ['New Arrival', isNewArrival, setIsNewArrival],
              ['Best Seller', isBestSeller, setIsBestSeller],
              ['Trending', isTrending, setIsTrending],
              ['Recommended', isRecommended, setIsRecommended],
              ['Special Offer', isSpecialOffer, setIsSpecialOffer],
            ].map(([label, val, setter]) => (
              <label key={String(label)} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={Boolean(val)}
                  onChange={(e) => (setter as React.Dispatch<React.SetStateAction<boolean>>)(e.target.checked)}
                  className="accent-[#C8FF00]"
                />
                {String(label)}
              </label>
            ))}
          </div>

          <div className="flex gap-3">
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-[#C8FF00] px-6 py-2.5 text-xs font-extrabold text-black uppercase"
            >
              {saving ? 'Saving...' : editingId ? 'Update Product' : 'Publish Product'}
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="rounded-xl border border-white/15 px-5 py-2.5 text-xs text-zinc-300"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Products Table */}
      <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0e1017]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 bg-black/40 text-zinc-400 uppercase">
            <tr>
              <th className="px-4 py-3">Product</th>
              <th className="px-4 py-3">Category</th>
              <th className="px-4 py-3">Price</th>
              <th className="px-4 py-3">Stock</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {visibleProducts.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-zinc-400">
                  {products.length === 0
                    ? 'No products yet. Click "Add Product" above to add photos, prices, and descriptions.'
                    : 'No active products shown. Click "Show Archived" above to view archived products, or "Add Product" to publish a new item.'}
                </td>
              </tr>
            ) : (
              visibleProducts.map((p) => {
                const avail = p.variants.reduce(
                  (s, v) =>
                    s + Math.max(0, (v.inventory?.currentStock ?? 0) - (v.inventory?.reservedStock ?? 0)),
                  0,
                );
                return (
                  <tr key={p.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <img
                          src={getPrimaryProductImage(p.images.map((img) => img.url))}
                          alt=""
                          onError={(e) => handleProductImageError(e)}
                          className="h-10 w-10 rounded-lg object-cover bg-black"
                        />
                        <div>
                          <div className="font-semibold text-white">{p.name}</div>
                          <div className="text-[11px] text-zinc-500">{p.brand}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-zinc-300">{p.category?.name}</td>
                    <td className="px-4 py-3 font-semibold tabular-nums text-white">
                      {formatINR(p.price)}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-zinc-300">{avail} avail</td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                          p.isArchived
                            ? 'bg-zinc-700/40 text-zinc-400'
                            : p.isActive
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {p.isArchived ? 'Archived' : p.isActive ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEdit(p)}
                          title="Edit"
                          className="rounded-lg border border-white/15 p-1.5 text-zinc-300 hover:text-white"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleActive(p)}
                          title={p.isActive ? 'Disable' : 'Enable'}
                          className="rounded-lg border border-white/15 p-1.5 text-zinc-300 hover:text-[#C8FF00]"
                        >
                          <Power className="h-3.5 w-3.5" />
                        </button>
                        {!p.isArchived && (
                          <button
                            type="button"
                            onClick={() => handleDeleteOrArchive(p)}
                            title="Delete / Archive"
                            className="rounded-lg border border-white/15 p-1.5 text-zinc-400 hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
