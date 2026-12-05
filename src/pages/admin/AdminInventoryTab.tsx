import React, { useState } from 'react';
import { History, Plus, Minus, X } from 'lucide-react';

export interface AdminInventoryRow {
  id: string;
  productId: string;
  variantId: string | null;
  currentStock: number;
  reservedStock: number;
  availableStock: number;
  soldQuantity: number;
  minStockAlert: number;
  status: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';
  product: { id: string; name: string; brand: string; isActive: boolean };
  variant: { id: string; label: string; sizeOrWeight: string } | null;
}

interface MovementRow {
  id: string;
  changeType: string;
  quantityDelta: number;
  previousStock: number;
  newStock: number;
  note: string | null;
  createdAt: string;
}

interface AdminInventoryTabProps {
  inventory: AdminInventoryRow[];
  onRefresh: () => Promise<void>;
}

export const AdminInventoryTab: React.FC<AdminInventoryTabProps> = ({
  inventory,
  onRefresh,
}) => {
  const [selectedInv, setSelectedInv] = useState<AdminInventoryRow | null>(null);
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const adjustStock = async (inventoryId: string, delta: number) => {
    setError(null);
    const res = await fetch('/api/inventory/adjust', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ inventoryId, quantityDelta: delta }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Unable to adjust stock.');
      return;
    }
    await onRefresh();
  };

  const openHistory = async (row: AdminInventoryRow) => {
    setSelectedInv(row);
    const res = await fetch(`/api/admin/inventory/${row.id}/movements`, {
      credentials: 'include',
    });
    if (res.ok) {
      const data = await res.json();
      setMovements(data.movements ?? []);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl font-bold text-white">Inventory & Stock Movements</h2>
        <p className="text-xs text-zinc-400">
          Live current, reserved, available, and sold quantities with full audit trail.
        </p>
      </div>

      {error && <p className="rounded-xl bg-red-500/15 p-3 text-xs text-red-300">{error}</p>}

      <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0e1017]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 bg-black/40 text-zinc-400 uppercase">
            <tr>
              <th className="px-4 py-3">Product / Variant</th>
              <th className="px-4 py-3">Current</th>
              <th className="px-4 py-3">Reserved</th>
              <th className="px-4 py-3">Available</th>
              <th className="px-4 py-3">Sold</th>
              <th className="px-4 py-3">Alert</th>
              <th className="px-4 py-3 text-right">Adjust / Log</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {inventory.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-zinc-400">
                  No inventory records yet. Add a product to initialize stock tracking.
                </td>
              </tr>
            ) : (
              inventory.map((row) => (
                <tr key={row.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-white">{row.product.name}</div>
                    <div className="text-[11px] text-zinc-500">
                      {row.variant?.label ?? 'Standard'} · {row.product.brand}
                    </div>
                  </td>
                  <td className="px-4 py-3 tabular-nums text-white">{row.currentStock}</td>
                  <td className="px-4 py-3 tabular-nums text-amber-300">{row.reservedStock}</td>
                  <td className="px-4 py-3 font-bold tabular-nums text-[#C8FF00]">
                    {row.availableStock}
                  </td>
                  <td className="px-4 py-3 tabular-nums text-zinc-300">{row.soldQuantity}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                        row.status === 'OUT_OF_STOCK'
                          ? 'bg-red-500/20 text-red-300'
                          : row.status === 'LOW_STOCK'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {row.status.replace('_', ' ')}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => adjustStock(row.id, -1)}
                        title="Decrease stock by 1"
                        className="rounded-lg border border-white/15 p-1.5 text-zinc-300 hover:text-white"
                      >
                        <Minus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => adjustStock(row.id, 1)}
                        title="Increase stock by 1"
                        className="rounded-lg border border-white/15 p-1.5 text-zinc-300 hover:text-[#C8FF00]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openHistory(row)}
                        title="View stock movement history"
                        className="rounded-lg border border-white/15 p-1.5 text-zinc-300 hover:text-white"
                      >
                        <History className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {selectedInv && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setSelectedInv(null)}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border border-white/15 bg-[#10121a] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-sm font-bold text-white">
                Stock Movement History — {selectedInv.product.name}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedInv(null)}
                className="text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 max-h-80 overflow-y-auto divide-y divide-white/10 text-xs">
              {movements.length === 0 ? (
                <p className="py-6 text-center text-zinc-400">No stock movements logged yet.</p>
              ) : (
                movements.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-4 py-2.5">
                    <div>
                      <span className="font-mono text-[11px] font-semibold text-[#C8FF00]">
                        {m.changeType}
                      </span>
                      <p className="text-zinc-300">{m.note || 'Stock update'}</p>
                      <p className="text-[10px] text-zinc-500">
                        {new Date(m.createdAt).toLocaleString('en-IN')}
                      </p>
                    </div>
                    <div className="text-right tabular-nums">
                      <span
                        className={`font-bold ${
                          m.quantityDelta >= 0 ? 'text-emerald-400' : 'text-amber-300'
                        }`}
                      >
                        {m.quantityDelta >= 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                      </span>
                      <p className="text-[10px] text-zinc-400">
                        {m.previousStock} → {m.newStock}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
