import React, { useState } from 'react';
import { RotateCcw, Check, X, ShieldCheck } from 'lucide-react';
import { formatINR } from '../../utils/format';

export interface ReturnPolicyData {
  returnsEnabled: boolean;
  allowRefund: boolean;
  allowExchange: boolean;
  returnWindowDays: number | null;
  refundPercentage: number | null;
  requireEvidenceImages: boolean;
  policySummary: string;
}

export interface AdminReturnRow {
  id: string;
  orderId: string;
  requestType: 'REFUND' | 'EXCHANGE';
  quantity: number;
  reason: string;
  comments: string | null;
  evidenceImagesJson: string;
  status: string;
  rejectionReason: string | null;
  createdAt: string;
  user: { id: string; fullName: string; email: string | null; phone: string | null };
  order: {
    id: string;
    orderNumber: string;
    paymentMethod: string;
    paymentStatus: string;
    totalAmount: number;
    status: string;
  };
  orderItem: {
    id: string;
    productName: string;
    variantLabel: string | null;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  };
  refund: {
    id: string;
    method: string;
    providerRefundId: string | null;
    amount: number;
    status: string;
    auditNote: string | null;
  } | null;
  exchange: {
    id: string;
    status: string;
    quantity: number;
    replacementProduct: { id: string; name: string };
    replacementVariant: {
      id: string;
      label: string;
      inventory: { currentStock: number; reservedStock: number } | null;
    } | null;
  } | null;
}

interface AdminReturnsTabProps {
  policy: ReturnPolicyData | null;
  returns: AdminReturnRow[];
  onRefresh: () => Promise<void>;
}

export const AdminReturnsTab: React.FC<AdminReturnsTabProps> = ({
  policy,
  returns,
  onRefresh,
}) => {
  const [returnsEnabled, setReturnsEnabled] = useState(policy?.returnsEnabled ?? true);
  const [allowRefund, setAllowRefund] = useState(policy?.allowRefund ?? true);
  const [allowExchange, setAllowExchange] = useState(policy?.allowExchange ?? true);
  const [returnWindowDays, setReturnWindowDays] = useState(
    policy?.returnWindowDays !== null && policy?.returnWindowDays !== undefined
      ? String(policy.returnWindowDays)
      : '',
  );
  const [refundPercentage, setRefundPercentage] = useState(
    policy?.refundPercentage !== null && policy?.refundPercentage !== undefined
      ? String(policy.refundPercentage)
      : '',
  );
  const [requireEvidence, setRequireEvidence] = useState(policy?.requireEvidenceImages ?? false);
  const [policySummary, setPolicySummary] = useState(policy?.policySummary ?? '');

  const [refundAmounts, setRefundAmounts] = useState<Record<string, string>>({});
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErr(null);
    const res = await fetch('/api/admin/return-policy', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        returnsEnabled,
        allowRefund,
        allowExchange,
        returnWindowDays: returnWindowDays.trim() ? Number(returnWindowDays) : null,
        refundPercentage: refundPercentage.trim() ? Number(refundPercentage) : null,
        requireEvidenceImages: requireEvidence,
        policySummary: policySummary.trim(),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'Failed to save return policy.');
      return;
    }
    setMsg('Store return policy updated.');
    await onRefresh();
  };

  const handleApprove = async (row: AdminReturnRow) => {
    setMsg(null);
    setErr(null);
    const explicitAmt = refundAmounts[row.id]?.trim();
    const res = await fetch(`/api/admin/returns/${row.id}/decision`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        action: 'APPROVE',
        ...(row.requestType === 'REFUND' && explicitAmt ? { refundAmount: Number(explicitAmt) } : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'Unable to approve return request.');
      return;
    }
    setMsg(`Approved ${row.requestType.toLowerCase()} for ${row.order.orderNumber}.`);
    await onRefresh();
  };

  const handleReject = async (row: AdminReturnRow) => {
    setMsg(null);
    setErr(null);
    const reason = rejectReasons[row.id]?.trim() || '';
    const res = await fetch(`/api/admin/returns/${row.id}/decision`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ action: 'REJECT', rejectionReason: reason }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'Enter a rejection reason (min 3 characters).');
      return;
    }
    setMsg(`Rejected return request for ${row.order.orderNumber}.`);
    await onRefresh();
  };

  const handleSettleRefund = async (refundId: string) => {
    setMsg(null);
    setErr(null);
    const res = await fetch(`/api/admin/refunds/${refundId}/settle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ auditNote: 'Manual payout confirmed by admin' }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'Unable to settle refund.');
      return;
    }
    setMsg('Refund marked completed.');
    await onRefresh();
  };

  const handleExchangeStatus = async (exchangeId: string, status: string) => {
    setMsg(null);
    setErr(null);
    const res = await fetch(`/api/admin/exchanges/${exchangeId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      setMsg(`Exchange marked ${status}.`);
      await onRefresh();
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="flex items-center gap-2 text-xl font-bold text-white">
          <ShieldCheck className="h-5 w-5 text-[#C8FF00]" /> Approved Return Policy Configuration
        </h2>
        <form onSubmit={handleSavePolicy} className="mt-4 rounded-2xl border border-white/10 bg-[#0e1017] p-5 text-xs">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <label className="flex items-center gap-2 text-zinc-200">
              <input
                type="checkbox"
                checked={returnsEnabled}
                onChange={(e) => setReturnsEnabled(e.target.checked)}
                className="accent-[#C8FF00]"
              />
              Enable Returns Portal
            </label>
            <label className="flex items-center gap-2 text-zinc-200">
              <input
                type="checkbox"
                checked={allowRefund}
                onChange={(e) => setAllowRefund(e.target.checked)}
                className="accent-[#C8FF00]"
              />
              Allow Refunds
            </label>
            <label className="flex items-center gap-2 text-zinc-200">
              <input
                type="checkbox"
                checked={allowExchange}
                onChange={(e) => setAllowExchange(e.target.checked)}
                className="accent-[#C8FF00]"
              />
              Allow Exchanges
            </label>
            <label className="flex items-center gap-2 text-zinc-200">
              <input
                type="checkbox"
                checked={requireEvidence}
                onChange={(e) => setRequireEvidence(e.target.checked)}
                className="accent-[#C8FF00]"
              />
              Require Supporting Photos
            </label>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] text-zinc-400 uppercase">Return Window (Days — leave blank if unset)</label>
              <input
                type="number"
                min={1}
                max={365}
                value={returnWindowDays}
                onChange={(e) => setReturnWindowDays(e.target.value)}
                placeholder="Not set"
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400 uppercase">Refund Percentage % (leave blank if manual)</label>
              <input
                type="number"
                min={1}
                max={100}
                value={refundPercentage}
                onChange={(e) => setRefundPercentage(e.target.value)}
                placeholder="Not set"
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-white"
              />
            </div>
          </div>

          <div className="mt-4">
            <label className="block text-[11px] text-zinc-400 uppercase">Customer-Facing Policy Summary</label>
            <textarea
              rows={2}
              required
              value={policySummary}
              onChange={(e) => setPolicySummary(e.target.value)}
              className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-white"
            />
          </div>

          <button
            type="submit"
            className="mt-4 rounded-xl bg-[#C8FF00] px-5 py-2 font-bold text-black uppercase"
          >
            Save Policy Settings
          </button>
        </form>
      </div>

      {msg && (
        <div className="rounded-xl border border-[#C8FF00]/30 bg-[#C8FF00]/10 px-4 py-2.5 text-xs text-[#C8FF00]">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          {err}
        </div>
      )}

      <div>
        <h2 className="flex items-center gap-2 text-xl font-bold text-white">
          <RotateCcw className="h-5 w-5 text-[#C8FF00]" /> Customer Return, Refund & Exchange Requests ({returns.length})
        </h2>

        <div className="mt-4 space-y-4">
          {returns.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-8 text-center text-xs text-zinc-400">
              No customer return or exchange requests yet.
            </div>
          ) : (
            returns.map((r) => {
              let imgs: string[] = [];
              try {
                imgs = JSON.parse(r.evidenceImagesJson) as string[];
              } catch {
                imgs = [];
              }
              return (
                <div key={r.id} className="rounded-2xl border border-white/10 bg-[#0e1017] p-5 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <span className="font-mono font-bold text-[#C8FF00]">{r.order.orderNumber}</span>
                      <span className="ml-2 rounded-full bg-white/10 px-2.5 py-0.5 text-[10px] font-bold text-white">
                        {r.requestType} · {r.status}
                      </span>
                      <div className="mt-1 text-sm font-semibold text-white">
                        {r.orderItem.productName} ({r.orderItem.variantLabel}) × {r.quantity} — {formatINR(r.orderItem.unitPrice * r.quantity)}
                      </div>
                      <div className="mt-0.5 text-zinc-400">
                        Customer: {r.user.fullName} ({r.user.email}) · Payment: {r.order.paymentMethod}
                      </div>
                    </div>
                    <div className="text-right text-[11px] text-zinc-500">
                      {new Date(r.createdAt).toLocaleString('en-IN')}
                    </div>
                  </div>

                  <p className="mt-3 text-zinc-200">
                    <strong>Reason:</strong> {r.reason}
                    {r.comments ? ` — ${r.comments}` : ''}
                  </p>

                  {imgs.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {imgs.map((url) => (
                        <a key={url} href={url} target="_blank" rel="noreferrer">
                          <img
                            src={url}
                            alt="Return evidence"
                            className="h-14 w-14 rounded-lg border border-white/15 object-cover"
                          />
                        </a>
                      ))}
                    </div>
                  )}

                  {r.exchange && (
                    <div className="mt-3 rounded-xl border border-white/10 bg-black/30 p-3 text-zinc-300">
                      Replacement: <strong className="text-white">{r.exchange.replacementProduct.name}</strong>{' '}
                      {r.exchange.replacementVariant ? `(${r.exchange.replacementVariant.label})` : ''} × {r.exchange.quantity} · Status:{' '}
                      <strong className="text-[#C8FF00]">{r.exchange.status}</strong>
                      {r.exchange.status === 'CONFIRMED' && (
                        <button
                          type="button"
                          onClick={() => handleExchangeStatus(r.exchange!.id, 'DISPATCHED')}
                          className="ml-3 rounded bg-white px-2.5 py-1 text-[10px] font-bold text-black uppercase"
                        >
                          Mark Dispatched
                        </button>
                      )}
                      {r.exchange.status === 'DISPATCHED' && (
                        <button
                          type="button"
                          onClick={() => handleExchangeStatus(r.exchange!.id, 'DELIVERED')}
                          className="ml-3 rounded bg-[#C8FF00] px-2.5 py-1 text-[10px] font-bold text-black uppercase"
                        >
                          Mark Delivered
                        </button>
                      )}
                    </div>
                  )}

                  {r.refund && (
                    <div className="mt-3 rounded-xl border border-white/10 bg-black/30 p-3 text-zinc-300">
                      Refund ({r.refund.method}): <strong className="text-white">{formatINR(r.refund.amount)}</strong> · Status:{' '}
                      <strong className="text-[#C8FF00]">{r.refund.status}</strong>
                      {r.refund.providerRefundId && ` · Ref: ${r.refund.providerRefundId}`}
                      {r.refund.auditNote && <div className="mt-1 text-[11px] text-zinc-400">{r.refund.auditNote}</div>}
                      {r.refund.status === 'PROCESSING' && (
                        <button
                          type="button"
                          onClick={() => handleSettleRefund(r.refund!.id)}
                          className="mt-2 inline-block rounded bg-[#C8FF00] px-3 py-1 text-[10px] font-bold text-black uppercase"
                        >
                          Confirm Manual Settlement (Mark Completed)
                        </button>
                      )}
                    </div>
                  )}

                  {r.rejectionReason && (
                    <p className="mt-2 text-red-400">Rejection reason: {r.rejectionReason}</p>
                  )}

                  {r.status === 'PENDING' && (
                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
                      {r.requestType === 'REFUND' && (
                        <input
                          type="number"
                          min={1}
                          value={refundAmounts[r.id] ?? ''}
                          onChange={(e) =>
                            setRefundAmounts((prev) => ({ ...prev, [r.id]: e.target.value }))
                          }
                          placeholder={
                            policy?.refundPercentage
                              ? `Auto ${policy.refundPercentage}% or override Rs`
                              : `Refund amount (Rs)`
                          }
                          className="w-48 rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-white"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => handleApprove(r)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#C8FF00] px-3.5 py-1.5 font-bold text-black uppercase"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve {r.requestType}
                      </button>
                      <input
                        type="text"
                        value={rejectReasons[r.id] ?? ''}
                        onChange={(e) =>
                          setRejectReasons((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        placeholder="Rejection reason..."
                        className="flex-1 min-w-[160px] rounded-lg border border-white/15 bg-black/40 px-3 py-1.5 text-white"
                      />
                      <button
                        type="button"
                        onClick={() => handleReject(r)}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-1.5 font-bold text-red-300 uppercase"
                      >
                        <X className="h-3.5 w-3.5" /> Reject
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
