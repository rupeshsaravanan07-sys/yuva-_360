import React, { useState } from 'react';
import { Search, Eye, X, FileDown } from 'lucide-react';
import { formatINR } from '../../utils/format';
import { downloadAuthenticatedPdf } from '../../utils/downloadPdf';

export interface AdminOrder {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  totalAmount: number;
  deliveryCharge: number;
  subtotal: number;
  deliveryPincode: string;
  shippingAddressJson: string;
  createdAt: string;
  expectedDeliveryDate?: string | null;
  user: { id: string; fullName: string; email: string | null; phone: string | null };
  items: Array<{ id: string; productName: string; variantLabel: string | null; quantity: number; lineTotal: number }>;
  payments?: Array<{
    id: string;
    status: string;
    razorpayOrderId: string | null;
    razorpayPaymentId: string | null;
    failureReason: string | null;
    stockReservedAt: string | null;
  }>;
  deliveryAssignment?: {
    id: string;
    staffId: string;
    status: string;
    failedReason: string | null;
    staff: { id: string; fullName: string; email: string };
  } | null;
  statusHistory?: Array<{
    id: string;
    newStatus: string;
    changedByRole: string;
    note: string | null;
    createdAt: string;
  }>;
  invoice: { invoiceNumber: string } | null;
}

export interface DeliveryStaffSummary {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
}

interface AdminOrdersTabProps {
  orders: AdminOrder[];
  deliveryStaff?: DeliveryStaffSummary[];
  onRefresh: () => Promise<void>;
}

const TRANSITIONS: Record<string, string[]> = {
  ORDER_PLACED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['PACKED', 'CANCELLED'],
  PACKED: ['OUT_FOR_DELIVERY', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'DELIVERY_FAILED', 'RETURN_REQUESTED', 'CANCELLED'],
  DELIVERY_FAILED: ['OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'],
  DELIVERED: ['RETURN_REQUESTED'],
  RETURN_REQUESTED: ['RETURNED', 'REFUND_INITIATED', 'EXCHANGE_PROCESSING'],
  RETURNED: ['REFUND_INITIATED', 'EXCHANGE_PROCESSING'],
  REFUND_INITIATED: ['REFUNDED'],
};

export const AdminOrdersTab: React.FC<AdminOrdersTabProps> = ({
  orders,
  deliveryStaff = [],
  onRefresh,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [methodFilter, setMethodFilter] = useState('ALL');
  const [selected, setSelected] = useState<AdminOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [reconcileMessage, setReconcileMessage] = useState<string | null>(null);
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [expectedDateInput, setExpectedDateInput] = useState('');
  const [savingDelivery, setSavingDelivery] = useState(false);

  const filtered = orders.filter((o) => {
    if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
    if (methodFilter !== 'ALL' && o.paymentMethod !== methodFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (
        !o.orderNumber.toLowerCase().includes(q) &&
        !o.user.fullName.toLowerCase().includes(q) &&
        !(o.user.email || '').toLowerCase().includes(q) &&
        !(o.user.phone || '').includes(q)
      ) {
        return false;
      }
    }
    return true;
  });

  const handleStatusChange = async (orderId: string, nextStatus: string) => {
    setError(null);
    const res = await fetch(`/api/admin/orders/${orderId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ status: nextStatus }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Status update rejected.');
      return;
    }
    setSelected(null);
    await onRefresh();
  };

  const handleReconcilePayment = async (orderId: string) => {
    setError(null);
    setReconcileMessage(null);
    setReconciling(true);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/payments/reconcile`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Unable to reconcile Razorpay payment.');
        return;
      }
      const stockHint =
        data.reasonCode === 'INSUFFICIENT_STOCK'
          ? ' Replenish item stock in the Inventory tab and click Reconcile again, or refund in Razorpay before cancelling.'
          : '';
      setReconcileMessage(`${data.outcome}: ${data.message}${stockHint}`);
      await onRefresh();
    } catch {
      setError('Unable to reach reconciliation endpoint.');
    } finally {
      setReconciling(false);
    }
  };

  const handleAssignDelivery = async (orderId: string) => {
    if (!selectedStaffId) return;
    setError(null);
    setSavingDelivery(true);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/assign-delivery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ staffId: selectedStaffId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Unable to assign delivery staff.');
        return;
      }
      setSelected(null);
      await onRefresh();
    } finally {
      setSavingDelivery(false);
    }
  };

  const handleUpdateExpectedDate = async (orderId: string) => {
    if (!expectedDateInput) return;
    setError(null);
    setSavingDelivery(true);
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/expected-delivery`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ expectedDeliveryDate: expectedDateInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Unable to update delivery date.');
        return;
      }
      setSelected(null);
      await onRefresh();
    } finally {
      setSavingDelivery(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">Order Management ({filtered.length})</h2>
          <p className="text-xs text-zinc-400">
            Search orders and manage order status transitions.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Order ID or customer..."
              className="rounded-xl border border-white/15 bg-[#0e1017] py-2 pr-3 pl-8 text-xs text-white outline-none focus:border-[#C8FF00]"
            />
          </div>
          <select
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
            className="rounded-xl border border-white/15 bg-[#0e1017] px-3 py-2 text-xs text-white"
          >
            <option value="ALL">All Payments</option>
            <option value="RAZORPAY">Razorpay</option>
            <option value="COD">COD</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-xl border border-white/15 bg-[#0e1017] px-3 py-2 text-xs text-white"
          >
            <option value="ALL">All Statuses</option>
            {[
              'ORDER_PLACED',
              'CONFIRMED',
              'PROCESSING',
              'PACKED',
              'OUT_FOR_DELIVERY',
              'DELIVERED',
              'CANCELLED',
              'RETURN_REQUESTED',
            ].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && <p className="rounded-xl bg-red-500/15 p-3 text-xs text-red-300">{error}</p>}

      <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0e1017]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 bg-black/40 text-zinc-400 uppercase">
            <tr>
              <th className="px-4 py-3">Order ID</th>
              <th className="px-4 py-3">Customer</th>
              <th className="px-4 py-3">Payment</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Total</th>
              <th className="px-4 py-3 text-right">Manage</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center text-zinc-400">
                  No orders found matching these filters.
                </td>
              </tr>
            ) : (
              filtered.map((ord) => (
                <tr key={ord.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3 font-mono font-semibold text-[#C8FF00]">
                    {ord.orderNumber}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-white">{ord.user.fullName}</div>
                    <div className="text-[11px] text-zinc-500">PIN {ord.deliveryPincode}</div>
                  </td>
                  <td className="px-4 py-3 text-zinc-300">
                    {ord.paymentMethod} · <span className="text-zinc-400">{ord.paymentStatus}</span>
                  </td>
                  <td className="px-4 py-3">
                    <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[10px] font-semibold text-white">
                      {ord.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-bold tabular-nums text-white">
                    {formatINR(ord.totalAmount)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setReconcileMessage(null);
                        setSelectedStaffId(ord.deliveryAssignment?.staffId || '');
                        setExpectedDateInput(
                          ord.expectedDeliveryDate
                            ? new Date(ord.expectedDeliveryDate).toISOString().slice(0, 10)
                            : '',
                        );
                        setSelected(ord);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-[#C8FF00]"
                    >
                      <Eye className="h-3.5 w-3.5" /> Open
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {selected && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setSelected(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-white/15 bg-[#10121a] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <span className="font-mono text-xs text-[#C8FF00]">{selected.orderNumber}</span>
                <h3 className="text-lg font-bold text-white">
                  {selected.user.fullName} ({selected.user.email || selected.user.phone})
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    downloadAuthenticatedPdf(
                      `/api/admin/orders/${selected.id}/invoice/pdf`,
                      `${selected.invoice?.invoiceNumber || selected.orderNumber}.pdf`,
                    ).catch((err) => setError(err instanceof Error ? err.message : 'PDF download failed'))
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#C8FF00]/40 bg-[#C8FF00]/10 px-3 py-1.5 text-[11px] font-bold text-[#C8FF00] uppercase hover:bg-[#C8FF00]/20"
                >
                  <FileDown className="h-3.5 w-3.5" /> Invoice PDF
                </button>
                <button
                  type="button"
                  onClick={() => setSelected(null)}
                  className="text-zinc-400 hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              {(() => {
                let addr: Record<string, string> = {};
                try {
                  addr = JSON.parse(selected.shippingAddressJson) as Record<string, string>;
                } catch {
                  addr = {};
                }
                return (
                  <div className="rounded-xl border border-white/10 bg-black/30 p-3.5">
                    <div className="font-semibold text-white uppercase">Delivery Address</div>
                    <p className="mt-1.5 font-medium text-zinc-200">
                      {addr.recipientName || selected.user.fullName} · {addr.phone || selected.user.phone || '—'}
                    </p>
                    <p className="mt-1 leading-relaxed text-zinc-400">
                      {addr.addressLine1 || '—'}
                      {addr.addressLine2 ? `, ${addr.addressLine2}` : ''}
                      {addr.landmark ? ` (Landmark: ${addr.landmark})` : ''}, {addr.city || ''}, {addr.district || ''},{' '}
                      {addr.state || 'Tamil Nadu'} — {addr.pincode || selected.deliveryPincode}
                    </p>
                  </div>
                );
              })()}

              <div className="rounded-xl border border-white/10 bg-black/30 p-3.5">
                <div className="font-semibold text-white uppercase">Items</div>
                <ul className="mt-2 space-y-1.5">
                  {selected.items.map((it) => (
                    <li key={it.id} className="flex justify-between text-zinc-300">
                      <span>
                        {it.productName} ({it.variantLabel}) × {it.quantity}
                      </span>
                      <span className="font-semibold text-white">{formatINR(it.lineTotal)}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-2 flex justify-between border-t border-white/10 pt-2 font-bold text-[#C8FF00]">
                  <span>Grand Total (incl. delivery ₹{selected.deliveryCharge})</span>
                  <span>{formatINR(selected.totalAmount)}</span>
                </div>
              </div>

              {selected.paymentMethod === 'RAZORPAY' && selected.paymentStatus !== 'PAID' && (
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-amber-200 uppercase">
                        Razorpay Recovery
                      </div>
                      <p className="mt-1 text-zinc-300">
                        Latest payment state:{' '}
                        <strong>{selected.payments?.[0]?.status || 'INITIATED'}</strong>
                        {selected.payments?.[0]?.razorpayPaymentId
                          ? ` (${selected.payments[0].razorpayPaymentId})`
                          : ''}
                      </p>
                      {selected.payments?.[0]?.failureReason && (
                        <p className="mt-1 text-amber-200/80">
                          {selected.payments[0].failureReason}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={reconciling}
                      onClick={() => void handleReconcilePayment(selected.id)}
                      className="rounded-lg bg-[#C8FF00] px-3 py-1.5 text-xs font-bold text-black uppercase hover:bg-[#d8ff4d] disabled:opacity-50"
                    >
                      {reconciling ? 'Reconciling...' : 'Reconcile Razorpay Payment'}
                    </button>
                  </div>
                  {reconcileMessage && (
                    <p className="mt-2 text-xs text-[#C8FF00]">{reconcileMessage}</p>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-white/10 bg-black/30 p-3.5">
                <div className="font-semibold text-white uppercase">Update Order Status</div>
                <p className="mt-1 text-zinc-400">Current: {selected.status}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {(TRANSITIONS[selected.status] || []).map((next) => (
                    <button
                      key={next}
                      type="button"
                      onClick={() => handleStatusChange(selected.id, next)}
                      className="rounded-lg bg-[#C8FF00] px-3 py-1.5 text-xs font-bold text-black uppercase"
                    >
                      Mark {next.replace(/_/g, ' ')}
                    </button>
                  ))}
                  {(TRANSITIONS[selected.status] || []).length === 0 && (
                    <span className="text-zinc-500">No further transitions available.</span>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-black/30 p-3.5 space-y-3">
                <div className="font-semibold text-white uppercase">Delivery Team &amp; Schedule</div>
                <p className="text-zinc-400">
                  Assigned:{' '}
                  <strong className="text-zinc-200">
                    {selected.deliveryAssignment
                      ? `${selected.deliveryAssignment.staff.fullName} (${selected.deliveryAssignment.status})`
                      : 'Unassigned'}
                  </strong>
                </p>
                {deliveryStaff.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={selectedStaffId}
                      onChange={(e) => setSelectedStaffId(e.target.value)}
                      className="rounded-lg border border-white/15 bg-black/50 px-3 py-1.5 text-xs text-white"
                    >
                      <option value="">Select Delivery Staff...</option>
                      {deliveryStaff.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.email})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={savingDelivery || !selectedStaffId}
                      onClick={() => void handleAssignDelivery(selected.id)}
                      className="rounded-lg border border-[#C8FF00]/40 bg-[#C8FF00]/10 px-3 py-1.5 text-xs font-bold text-[#C8FF00] uppercase disabled:opacity-50"
                    >
                      Assign Staff
                    </button>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={expectedDateInput}
                    onChange={(e) => setExpectedDateInput(e.target.value)}
                    className="rounded-lg border border-white/15 bg-black/50 px-3 py-1.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={savingDelivery || !expectedDateInput}
                    onClick={() => void handleUpdateExpectedDate(selected.id)}
                    className="rounded-lg border border-white/20 px-3 py-1.5 text-xs font-semibold text-zinc-200 uppercase hover:border-[#C8FF00] disabled:opacity-50"
                  >
                    Update Expected Date
                  </button>
                </div>
              </div>

              {selected.statusHistory && selected.statusHistory.length > 0 && (
                <div className="rounded-xl border border-white/10 bg-black/30 p-3.5">
                  <div className="font-semibold text-white uppercase">Status History</div>
                  <ul className="mt-2 space-y-1.5">
                    {selected.statusHistory.map((h) => (
                      <li key={h.id} className="flex justify-between gap-2 text-zinc-300">
                        <span>
                          <strong>{h.newStatus}</strong> ({h.changedByRole})
                          {h.note ? ` — ${h.note}` : ''}
                        </span>
                        <span className="font-mono text-[11px] text-zinc-500">
                          {new Date(h.createdAt).toLocaleString('en-IN')}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
