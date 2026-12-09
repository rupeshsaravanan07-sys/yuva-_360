import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import {
  CheckCircle2,
  Calendar,
  MapPin,
  Package,
  ArrowRight,
  AlertTriangle,
  FileDown,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { formatINR } from '../utils/format';
import { downloadAuthenticatedPdf } from '../utils/downloadPdf';
import { launchRazorpayCheckoutModal } from '../utils/razorpayCheckout';
import {
  getRazorpayOrderBannerState,
  type RazorpayOrderPaymentSummary,
} from '../utils/razorpayOrderState';

interface ReturnRequestDetail {
  id: string;
  orderItemId: string;
  requestType: 'REFUND' | 'EXCHANGE';
  quantity: number;
  reason: string;
  comments: string | null;
  status: string;
  rejectionReason: string | null;
  createdAt: string;
  refund?: { id: string; method: string; amount: number; status: string; providerRefundId: string | null } | null;
  exchange?: {
    id: string;
    status: string;
    quantity: number;
    replacementProductId: string;
  } | null;
}

interface PolicyBanner {
  returnsEnabled: boolean;
  allowRefund: boolean;
  allowExchange: boolean;
  returnWindowDays: number | null;
  refundPercentage: number | null;
  requireEvidenceImages: boolean;
  policySummary: string;
}

interface ReplacementProductOption {
  id: string;
  name: string;
  variants: Array<{
    id: string;
    label: string;
    availableStock?: number;
    inStock?: boolean;
  }>;
}

interface OrderDetail {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  subtotal: number;
  discountAmount: number;
  deliveryCharge: number;
  taxAmount: number;
  totalAmount: number;
  shippingAddressJson: string;
  deliveryPincode: string;
  expectedDeliveryDate: string | null;
  createdAt: string;
  items: Array<{
    id: string;
    productId: string;
    productName: string;
    variantLabel: string | null;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  invoice: {
    invoiceNumber: string;
    issuedAt: string;
  } | null;
  payments?: RazorpayOrderPaymentSummary[];
  statusHistory?: Array<{
    id: string;
    previousStatus: string | null;
    newStatus: string;
    changedByRole: string;
    note: string | null;
    createdAt: string;
  }>;
  deliveryAssignment?: {
    status: string;
    failedReason: string | null;
    deliveredAt: string | null;
    updatedAt: string;
  } | null;
  returnRequests?: ReturnRequestDetail[];
}

export const MAX_RAZORPAY_STATUS_POLLS = 15;
export const RAZORPAY_STATUS_POLL_INTERVAL_MS = 4000;

export function resolveReconcileOutcome(
  ok: boolean,
  data: { paymentStatus?: string; error?: string; message?: string },
): { clearCart: boolean; feedback: string; isError: boolean } {
  if (ok && data.paymentStatus === 'PAID') {
    return {
      clearCart: true,
      feedback: 'Payment verified! Order confirmed and stock reserved.',
      isError: false,
    };
  }
  if (data.paymentStatus === 'FAILED') {
    return {
      clearCart: false,
      feedback: data.error || 'Razorpay confirmed that this payment failed.',
      isError: true,
    };
  }
  if (!ok) {
    return {
      clearCart: false,
      feedback: data.error || data.message || 'Unable to verify Razorpay payment status.',
      isError: true,
    };
  }
  return {
    clearCart: false,
    feedback:
      data.message || 'Razorpay payment status is being finalized. Please check again shortly.',
    isError: false,
  };
}

export async function requestRazorpayReconciliation(
  orderId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ clearCart: boolean; feedback: string; isError: boolean }> {
  const res = await fetchImpl('/api/checkout/razorpay/reconcile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ orderId }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    paymentStatus?: string;
    error?: string;
    message?: string;
  };
  return resolveReconcileOutcome(res.ok, data);
}

export function attachRazorpayStatusPolling(params: {
  orderId: string | null;
  shouldAutoRefresh: boolean;
  pollCountRef: { current: { orderId: string | null; count: number } };
  onPoll: () => void;
  maxPolls?: number;
  intervalMs?: number;
}): (() => void) | undefined {
  const {
    orderId,
    shouldAutoRefresh,
    pollCountRef,
    onPoll,
    maxPolls = MAX_RAZORPAY_STATUS_POLLS,
    intervalMs = RAZORPAY_STATUS_POLL_INTERVAL_MS,
  } = params;

  if (!orderId || !shouldAutoRefresh) return undefined;
  if (pollCountRef.current.orderId !== orderId) {
    pollCountRef.current = { orderId, count: 0 };
  }
  if (pollCountRef.current.count >= maxPolls) return undefined;

  const timer = window.setInterval(() => {
    if (pollCountRef.current.orderId !== orderId) {
      pollCountRef.current = { orderId, count: 0 };
    }
    if (pollCountRef.current.count >= maxPolls) {
      window.clearInterval(timer);
      return;
    }
    pollCountRef.current.count += 1;
    if (pollCountRef.current.count >= maxPolls) {
      window.clearInterval(timer);
    }
    onPoll();
  }, intervalMs);

  return () => window.clearInterval(timer);
}

export const OrderConfirmationPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user, loading: authLoading } = useAuth();
  const { clearCart } = useCart();
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [policy, setPolicy] = useState<PolicyBanner | null>(null);
  const [catalogOptions, setCatalogOptions] = useState<ReplacementProductOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryingPayment, setRetryingPayment] = useState(false);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [paymentFeedback, setPaymentFeedback] = useState<string | null>(null);
  const [paymentFeedbackIsError, setPaymentFeedbackIsError] = useState(false);
  const autoReconciledOrderRef = useRef<string | null>(null);
  const pollCountRef = useRef<{ orderId: string | null; count: number }>({
    orderId: null,
    count: 0,
  });
  const latestReconcileRef = useRef<() => Promise<void>>(async () => {});

  const [retItemId, setRetItemId] = useState('');
  const [retType, setRetType] = useState<'REFUND' | 'EXCHANGE'>('REFUND');
  const [retQty, setRetQty] = useState(1);
  const [retReason, setRetReason] = useState('Damaged or defective item');
  const [retComments, setRetComments] = useState('');
  const [retImages, setRetImages] = useState<string[]>([]);
  const [repProductId, setRepProductId] = useState('');
  const [repVariantId, setRepVariantId] = useState('');
  const [retMsg, setRetMsg] = useState<string | null>(null);
  const [retErr, setRetErr] = useState<string | null>(null);
  const [submittingRet, setSubmittingRet] = useState(false);

  const loadOrderData = useCallback(async () => {
    if (!user || !id) return;
    try {
      const [ordRes, polRes, prodRes] = await Promise.all([
        fetch(`/api/orders/${id}`, { credentials: 'include' }),
        fetch('/api/returns/policy'),
        fetch('/api/products?includeOutOfStock=false'),
      ]);
      const data = await ordRes.json();
      if (!ordRes.ok) throw new Error(data.error || 'Order not found.');
      setOrder(data.order);
      if (polRes.ok) {
        setPolicy((await polRes.json()).policy ?? null);
      }
      if (prodRes.ok) {
        const list = ((await prodRes.json()).products ?? []) as ReplacementProductOption[];
        setCatalogOptions(list);
        if (list[0]) {
          setRepProductId((prev) => prev || list[0].id);
          setRepVariantId((prev) => prev || list[0].variants[0]?.id || '');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load order.');
    } finally {
      setLoading(false);
    }
  }, [user, id]);

  useEffect(() => {
    loadOrderData();
  }, [loadOrderData]);

  const handleReconcileRazorpay = useCallback(async () => {
    if (!order || !user) return;
    setCheckingPayment(true);
    try {
      const outcome = await requestRazorpayReconciliation(order.id);
      if (outcome.clearCart) {
        clearCart();
      }
      setPaymentFeedback(outcome.feedback);
      setPaymentFeedbackIsError(outcome.isError);
      await loadOrderData();
    } catch {
      setPaymentFeedback('Unable to check payment status right now. Please try again in a moment.');
      setPaymentFeedbackIsError(true);
    } finally {
      setCheckingPayment(false);
    }
  }, [order, user, clearCart, loadOrderData]);

  latestReconcileRef.current = handleReconcileRazorpay;

  const orderId = order?.id ?? null;
  const activeBanner = order ? getRazorpayOrderBannerState(order) : null;
  const shouldAutoRefresh = Boolean(user && orderId && activeBanner?.shouldAutoRefresh);
  const shouldAutoReconcile = Boolean(
    user &&
      orderId &&
      (activeBanner?.mode === 'CAPTURED_PENDING' ||
        activeBanner?.mode === 'CAPTURE_IN_FLIGHT'),
  );

  useEffect(() => {
    if (pollCountRef.current.orderId !== orderId) {
      pollCountRef.current = { orderId, count: 0 };
    }
  }, [orderId]);

  useEffect(() => {
    if (!orderId || !shouldAutoReconcile) return;
    if (autoReconciledOrderRef.current === orderId) return;
    autoReconciledOrderRef.current = orderId;
    void latestReconcileRef.current();
  }, [orderId, shouldAutoReconcile]);

  useEffect(
    () =>
      attachRazorpayStatusPolling({
        orderId,
        shouldAutoRefresh,
        pollCountRef,
        onPoll: () => {
          void loadOrderData();
        },
      }),
    [orderId, shouldAutoRefresh, loadOrderData],
  );

  const handleUploadEvidence = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setRetErr(null);
    const fd = new FormData();
    Array.from(files).slice(0, 4).forEach((f) => fd.append('images', f));
    const res = await fetch('/api/returns/upload-evidence', {
      method: 'POST',
      credentials: 'include',
      body: fd,
    });
    const d = await res.json();
    if (!res.ok) {
      setRetErr(d.error || 'Image upload failed.');
      return;
    }
    setRetImages((prev) => [...prev, ...(d.urls ?? [])].slice(0, 4));
  };

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!order || !retItemId) return;
    setRetErr(null);
    setRetMsg(null);
    setSubmittingRet(true);
    try {
      const res = await fetch('/api/returns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          orderId: order.id,
          orderItemId: retItemId,
          requestType: retType,
          quantity: retQty,
          reason: retReason,
          comments: retComments.trim() || undefined,
          evidenceImages: retImages,
          ...(retType === 'EXCHANGE'
            ? { replacementProductId: repProductId, replacementVariantId: repVariantId || null }
            : {}),
        }),
      });
      const d = await res.json();
      if (!res.ok) {
        setRetErr(d.error || 'Unable to submit return request.');
        return;
      }
      setRetMsg('Return/exchange request submitted for admin review.');
      setRetItemId('');
      setRetComments('');
      setRetImages([]);
      await loadOrderData();
    } finally {
      setSubmittingRet(false);
    }
  };

  const handleRetryRazorpay = async () => {
    if (!order || !user) return;
    setPaymentFeedback(null);
    setRetryingPayment(true);
    try {
      const res = await fetch('/api/checkout/razorpay/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ orderId: order.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPaymentFeedback(data.error || 'Unable to initiate Razorpay retry.');
        setRetryingPayment(false);
        return;
      }

      await launchRazorpayCheckoutModal({
        session: {
          orderId: data.orderId,
          orderNumber: data.orderNumber,
          razorpayOrderId: data.razorpayOrderId,
          amountPaise: data.amountPaise,
          currency: data.currency,
          razorpayKeyId: data.razorpayKeyId,
        },
        prefill: {
          name: user.fullName,
          email: user.email || undefined,
          contact: user.phone || undefined,
        },
        onVerified: async () => {
          clearCart();
          setPaymentFeedback('Payment verified! Order confirmed and stock reserved.');
          setRetryingPayment(false);
          await loadOrderData();
        },
        onPending: async (msg) => {
          setPaymentFeedback(msg);
          setRetryingPayment(false);
          await loadOrderData();
        },
        onFailed: async (msg) => {
          setPaymentFeedback(msg);
          setRetryingPayment(false);
          await loadOrderData();
        },
        onCancelled: async (msg) => {
          setPaymentFeedback(msg);
          setRetryingPayment(false);
          await loadOrderData();
        },
      });
    } catch (err) {
      setPaymentFeedback(err instanceof Error ? err.message : 'Unable to retry payment.');
      setRetryingPayment(false);
    }
  };

  if (authLoading) return null;
  if (!user) return <Navigate to="/login" replace />;

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#050507] pt-24 text-sm text-zinc-400">
        Loading order confirmation...
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="min-h-screen bg-[#050507] pt-32 pb-24">
        <div className="mx-auto max-w-xl px-4 text-center">
          <div className="arena-card rounded-3xl p-10">
            <AlertTriangle className="mx-auto h-8 w-8 text-red-400" />
            <h1 className="mt-4 font-display text-3xl font-bold text-white uppercase">
              Order Unavailable
            </h1>
            <p className="mt-2 text-sm text-zinc-400">{error}</p>
            <Link
              to="/account"
              className="mt-6 inline-block rounded-full bg-[#C8FF00] px-6 py-3 text-xs font-bold text-black uppercase"
            >
              Go to My Account
            </Link>
          </div>
        </div>
      </div>
    );
  }

  let addr: Record<string, string> = {};
  try {
    addr = JSON.parse(order.shippingAddressJson);
  } catch {
    addr = {};
  }

  const bannerState = getRazorpayOrderBannerState(order);
  const statusBadge =
    bannerState.badgeTone === 'danger'
      ? { label: bannerState.badgeLabel, tone: 'bg-red-500/15 text-red-300', icon: AlertTriangle }
      : bannerState.badgeTone === 'warning'
        ? { label: bannerState.badgeLabel, tone: 'bg-amber-500/15 text-amber-300', icon: AlertTriangle }
        : { label: bannerState.badgeLabel, tone: 'bg-emerald-500/15 text-emerald-300', icon: CheckCircle2 };

  const StatusIcon = statusBadge.icon;

  return (
    <div className="min-h-screen bg-[#050507] pt-28 pb-24">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <div className="arena-card rounded-3xl p-7 sm:p-10">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-6">
            <div>
              <div className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold ${statusBadge.tone}`}>
                <StatusIcon className="h-4 w-4" /> {statusBadge.label}
              </div>
              <h1 className="mt-3 font-display text-4xl font-extrabold text-white uppercase sm:text-5xl">
                {order.orderNumber}
              </h1>
              <p className="mt-1 text-xs text-zinc-400">
                Placed on {new Date(order.createdAt).toLocaleString('en-IN')}
                {order.invoice ? ` · Invoice ${order.invoice.invoiceNumber}` : ''}
              </p>
            </div>
            <div className="text-right">
              <div className="font-mono-label text-[11px] text-zinc-400 uppercase">
                {order.paymentMethod} · {order.paymentStatus}
              </div>
              <div className="mt-1 text-3xl font-extrabold tabular-nums text-[#C8FF00]">
                {formatINR(order.totalAmount)}
              </div>
            </div>
          </div>

          {bannerState.mode !== 'NONE' && (
            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-100">
              <div className="max-w-xl">
                <p className="font-bold uppercase">{bannerState.heading}</p>
                <p className="mt-1 text-amber-200/80">{bannerState.description}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {bannerState.allowReconcile && (
                  <button
                    type="button"
                    disabled={checkingPayment || retryingPayment}
                    onClick={() => void handleReconcileRazorpay()}
                    className={`rounded-full px-5 py-2.5 text-xs font-extrabold uppercase disabled:opacity-50 ${
                      bannerState.allowRetry
                        ? 'border border-amber-400/40 text-amber-100 hover:bg-amber-400/10'
                        : 'bg-[#C8FF00] text-black hover:bg-[#d8ff4d]'
                    }`}
                  >
                    {checkingPayment ? 'Checking Status...' : 'Check Payment Status'}
                  </button>
                )}
                {bannerState.allowRetry && (
                  <button
                    type="button"
                    disabled={retryingPayment || checkingPayment}
                    onClick={handleRetryRazorpay}
                    className="rounded-full bg-[#C8FF00] px-5 py-2.5 text-xs font-extrabold text-black uppercase hover:bg-[#d8ff4d] disabled:opacity-50"
                  >
                    {retryingPayment ? 'Opening Razorpay...' : 'Retry Razorpay Payment'}
                  </button>
                )}
              </div>
            </div>
          )}

          {paymentFeedback && (
            <div
              className={`mt-4 rounded-xl border px-4 py-2.5 text-xs ${
                paymentFeedbackIsError
                  ? 'border-red-500/40 bg-red-500/10 text-red-200'
                  : 'border-[#C8FF00]/30 bg-[#C8FF00]/10 text-[#C8FF00]'
              }`}
            >
              {paymentFeedback}
            </div>
          )}

          <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-white/10 bg-black/40 p-5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-white uppercase">
                <MapPin className="h-4 w-4 text-[#C8FF00]" /> Delivery Address
              </div>
              <p className="mt-2 font-semibold text-zinc-200">{addr.recipientName}</p>
              <p className="mt-1 leading-relaxed text-zinc-400">
                {addr.addressLine1}
                {addr.addressLine2 ? `, ${addr.addressLine2}` : ''}
                {addr.landmark ? ` (Landmark: ${addr.landmark})` : ''}, {addr.city}, {addr.district}, {addr.state} — {order.deliveryPincode}
              </p>
              <p className="mt-1 text-zinc-400">Phone: {addr.phone}</p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-black/40 p-5 text-xs">
              <div className="flex items-center gap-2 font-semibold text-white uppercase">
                <Calendar className="h-4 w-4 text-[#C8FF00]" /> Delivery Schedule
              </div>
              <p className="mt-2 text-sm font-bold text-white">
                {order.expectedDeliveryDate
                  ? new Date(order.expectedDeliveryDate).toLocaleDateString('en-IN', {
                      weekday: 'long',
                      month: 'short',
                      day: 'numeric',
                    })
                  : 'Scheduled'}
              </p>
              <p className="mt-1 text-zinc-400">
                Dispatched via Yuva360 Sports Club Tamil Nadu delivery. Status: <strong className="text-zinc-200">{order.status}</strong>
              </p>
              {order.deliveryAssignment && (
                <p className="mt-1 text-[11px] text-zinc-400">
                  Delivery team status:{' '}
                  <strong className="text-[#C8FF00]">
                    {order.deliveryAssignment.status.replace(/_/g, ' ')}
                  </strong>
                  {order.deliveryAssignment.failedReason
                    ? ` — ${order.deliveryAssignment.failedReason}`
                    : ''}
                </p>
              )}
            </div>
          </div>

          {order.statusHistory && order.statusHistory.length > 0 && (
            <div className="mt-6 rounded-2xl border border-white/10 bg-black/40 p-5 text-xs">
              <div className="font-semibold text-white uppercase">Order &amp; Delivery Timeline</div>
              <ol className="mt-3 space-y-2.5">
                {order.statusHistory.map((step) => (
                  <li
                    key={step.id}
                    className="flex flex-wrap items-start justify-between gap-2 border-l-2 border-[#C8FF00]/50 pl-3"
                  >
                    <div>
                      <span className="font-bold text-white">
                        {step.newStatus.replace(/_/g, ' ')}
                      </span>
                      {step.note && (
                        <span className="ml-2 text-zinc-400">— {step.note}</span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-zinc-500">
                      {new Date(step.createdAt).toLocaleString('en-IN')}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          <div className="mt-8">
            <h2 className="flex items-center gap-2 font-display text-2xl font-bold text-white uppercase">
              <Package className="h-5 w-5 text-[#C8FF00]" /> Ordered Items
            </h2>
            <ul className="mt-3 divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/30 px-5 text-sm">
              {order.items.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                  <div>
                    <p className="font-semibold text-white">{item.productName}</p>
                    <p className="text-xs text-zinc-400">
                      {item.variantLabel} · Qty {item.quantity} × {formatINR(item.unitPrice)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {['DELIVERED', 'RETURN_REQUESTED'].includes(order.status) &&
                      policy?.returnsEnabled && (
                        <button
                          type="button"
                          onClick={() => {
                            setRetItemId(item.id);
                            setRetQty(1);
                            setRetMsg(null);
                            setRetErr(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-full border border-white/20 px-3 py-1 text-[11px] font-bold text-[#C8FF00] uppercase hover:border-[#C8FF00]"
                        >
                          <RotateCcw className="h-3 w-3" /> Return / Exchange
                        </button>
                      )}
                    <span className="font-bold tabular-nums text-white">
                      {formatINR(item.lineTotal)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {policy && (
            <div className="mt-6 rounded-2xl border border-white/10 bg-black/30 p-4 text-xs text-zinc-300">
              <div className="font-bold text-white uppercase">Store Return & Exchange Policy</div>
              <p className="mt-1 text-zinc-400">{policy.policySummary}</p>
              <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-zinc-400">
                <span>Status: {policy.returnsEnabled ? 'Active' : 'Disabled'}</span>
                {policy.returnWindowDays !== null && (
                  <span>Window: {policy.returnWindowDays} day(s) from delivery</span>
                )}
                {policy.refundPercentage !== null && (
                  <span>Approved Refund Rate: {policy.refundPercentage}%</span>
                )}
              </div>
            </div>
          )}

          {retMsg && (
            <div className="mt-4 rounded-xl border border-[#C8FF00]/30 bg-[#C8FF00]/10 px-4 py-2.5 text-xs text-[#C8FF00]">
              {retMsg}
            </div>
          )}
          {retErr && (
            <div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
              {retErr}
            </div>
          )}

          {retItemId && (
            <form
              onSubmit={handleSubmitReturn}
              className="mt-6 rounded-2xl border border-[#C8FF00]/30 bg-black/50 p-5 text-xs"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-white uppercase">Submit Return / Exchange Request</h3>
                <button
                  type="button"
                  onClick={() => setRetItemId('')}
                  className="text-zinc-400 hover:text-white"
                >
                  Cancel
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="block text-[11px] text-zinc-400 uppercase">Resolution Type</label>
                  <select
                    value={retType}
                    onChange={(e) => setRetType(e.target.value as 'REFUND' | 'EXCHANGE')}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3 py-2 text-white"
                  >
                    {policy?.allowRefund !== false && <option value="REFUND">Refund</option>}
                    {policy?.allowExchange !== false && <option value="EXCHANGE">Exchange</option>}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 uppercase">Quantity</label>
                  <input
                    type="number"
                    min={1}
                    max={order.items.find((i) => i.id === retItemId)?.quantity || 1}
                    value={retQty}
                    onChange={(e) => setRetQty(Math.max(1, Number(e.target.value)))}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 uppercase">Reason</label>
                  <select
                    value={retReason}
                    onChange={(e) => setRetReason(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3 py-2 text-white"
                  >
                    <option value="Damaged or defective item">Damaged or defective item</option>
                    <option value="Wrong size or fit">Wrong size or fit</option>
                    <option value="Incorrect item received">Incorrect item received</option>
                    <option value="Quality not as expected">Quality not as expected</option>
                  </select>
                </div>
              </div>

              {retType === 'EXCHANGE' && (
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] text-zinc-400 uppercase">Replacement Product</label>
                    <select
                      value={repProductId}
                      onChange={(e) => {
                        const pid = e.target.value;
                        setRepProductId(pid);
                        const prod = catalogOptions.find((p) => p.id === pid);
                        setRepVariantId(prod?.variants[0]?.id || '');
                      }}
                      className="mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3 py-2 text-white"
                    >
                      {catalogOptions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400 uppercase">Size / Variant</label>
                    <select
                      value={repVariantId}
                      onChange={(e) => setRepVariantId(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3 py-2 text-white"
                    >
                      {(catalogOptions.find((p) => p.id === repProductId)?.variants ?? []).map((v) => (
                        <option key={v.id} value={v.id} disabled={(v.availableStock ?? 0) < retQty}>
                          {v.label} ({v.availableStock ?? 0} in stock)
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div className="mt-4">
                <label className="block text-[11px] text-zinc-400 uppercase">Additional Comments</label>
                <textarea
                  rows={2}
                  value={retComments}
                  onChange={(e) => setRetComments(e.target.value)}
                  placeholder="Describe the issue or replacement preference..."
                  className="mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3 py-2 text-white"
                />
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-white/15 px-3.5 py-2 text-zinc-200 hover:border-[#C8FF00]">
                  <Upload className="h-3.5 w-3.5 text-[#C8FF00]" />
                  <span>Upload Photos ({retImages.length}/4)</span>
                  <input
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleUploadEvidence}
                    className="hidden"
                  />
                </label>

                <button
                  type="submit"
                  disabled={submittingRet}
                  className="rounded-full bg-[#C8FF00] px-6 py-2.5 text-xs font-extrabold text-black uppercase disabled:opacity-50"
                >
                  {submittingRet ? 'Submitting...' : 'Submit Request'}
                </button>
              </div>
            </form>
          )}

          {order.returnRequests && order.returnRequests.length > 0 && (
            <div className="mt-6 space-y-2 rounded-2xl border border-white/10 bg-black/30 p-4 text-xs">
              <div className="font-bold text-white uppercase">Return & Exchange Tracking</div>
              {order.returnRequests.map((rr) => (
                <div key={rr.id} className="rounded-xl border border-white/10 bg-black/40 p-3">
                  <div className="flex justify-between font-semibold text-white">
                    <span>
                      {rr.requestType} · Qty {rr.quantity} — {rr.reason}
                    </span>
                    <span className="text-[#C8FF00]">{rr.status}</span>
                  </div>
                  {rr.rejectionReason && (
                    <p className="mt-1 text-red-400">Reason: {rr.rejectionReason}</p>
                  )}
                  {rr.refund && (
                    <p className="mt-1 text-zinc-300">
                      Refund: {formatINR(rr.refund.amount)} ({rr.refund.method}) · Status:{' '}
                      <strong className="text-white">{rr.refund.status}</strong>
                    </p>
                  )}
                  {rr.exchange && (
                    <p className="mt-1 text-zinc-300">
                      Exchange Status: <strong className="text-white">{rr.exchange.status}</strong>
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="mt-8 flex flex-wrap justify-between gap-4 border-t border-white/10 pt-6">
            <div className="flex flex-wrap gap-3">
              {(order.invoice || order.paymentStatus === 'PAID' || order.paymentMethod === 'COD') && (
                <button
                  type="button"
                  onClick={() =>
                    downloadAuthenticatedPdf(
                      `/api/orders/${order.id}/invoice/pdf`,
                      `${order.invoice?.invoiceNumber || order.orderNumber}.pdf`,
                    )
                  }
                  className="inline-flex items-center gap-2 rounded-full border border-[#C8FF00]/40 bg-[#C8FF00]/10 px-5 py-3 text-xs font-bold tracking-wider text-[#C8FF00] uppercase hover:bg-[#C8FF00]/20"
                >
                  <FileDown className="h-4 w-4" /> Download Invoice (PDF)
                </button>
              )}
              <Link
                to="/account"
                className="rounded-full border border-white/20 px-6 py-3 text-xs font-bold tracking-wider text-white uppercase hover:border-[#C8FF00]"
              >
                View Order History
              </Link>
            </div>
            <Link
              to="/shop"
              className="inline-flex items-center gap-2 rounded-full bg-[#C8FF00] px-7 py-3 text-xs font-extrabold tracking-wider text-black uppercase"
            >
              Continue Shopping <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};
