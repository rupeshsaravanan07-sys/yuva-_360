import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  MapPin,
  Plus,
  ShieldCheck,
  CreditCard,
  Banknote,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  Lock,
  ArrowLeft,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { formatINR } from '../utils/format';
import { AddressFormFields, DetailedAddressFormValues } from '../components/AddressFormFields';
import {
  launchRazorpayCheckoutModal,
  RazorpayOrderSession,
} from '../utils/razorpayCheckout';
import {
  calculateCodAdvanceBreakdown,
  canSubmitCheckoutOrder,
  formatCodINR,
  resolvePaymentMethodSelection,
} from '../utils/codAdvance';

interface AddressRecord {
  id: string;
  label: string;
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2?: string | null;
  landmark?: string | null;
  city: string;
  district: string;
  state: string;
  pincode: string;
  isDefault: boolean;
}

interface QuotePreview {
  lines: Array<{
    productId: string;
    productName: string;
    variantLabel: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  rate: {
    pincode: string;
    district: string;
    area: string;
    deliveryCharge: number;
    codAvailable: boolean;
  };
  breakdown: {
    subtotal: number;
    discountAmount: number;
    deliveryCharge: number;
    taxAmount: number;
    totalAmount: number;
    globalCodEnabled?: boolean;
    codEligible: boolean;
    codAdvancePercentage?: number;
    codAdvanceAmount?: number;
    codRemainingAmount?: number;
    expectedDeliveryDate: string;
  };
}

interface PendingRazorpaySession extends RazorpayOrderSession {
  addressId: string;
  totalAmount: number;
}

function createIdempotencyKey() {
  return `chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const CheckoutPage: React.FC = () => {
  const { user, loading: authLoading } = useAuth();
  const { lines: cartLines, unavailableItems, clearCart, removeUnavailableItems } = useCart();
  const navigate = useNavigate();

  const [addresses, setAddresses] = useState<AddressRecord[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string>('');
  const [quote, setQuote] = useState<QuotePreview | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'RAZORPAY' | 'COD'>('RAZORPAY');
  const [codAdvanceAcknowledged, setCodAdvanceAcknowledged] = useState(false);
  const [codEnabled, setCodEnabled] = useState(false);
  const [codConfigLoaded, setCodConfigLoaded] = useState(false);
  const [razorpayConfigured, setRazorpayConfigured] = useState(false);
  const [razorpayMode, setRazorpayMode] = useState<'test' | 'live' | 'unconfigured'>(
    'unconfigured',
  );

  const [addrFormOpen, setAddrFormOpen] = useState(false);
  const [addrForm, setAddrForm] = useState<DetailedAddressFormValues>({
    label: 'Home',
    recipientName: '',
    phone: '',
    addressLine1: '',
    addressLine2: '',
    landmark: '',
    city: '',
    district: '',
    pincode: '',
  });
  const [addrError, setAddrError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [cartCleanupError, setCartCleanupError] = useState<string | null>(null);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);
  const [pendingRazorpayOrder, setPendingRazorpayOrder] =
    useState<PendingRazorpaySession | null>(null);
  const idempotencyKeyRef = useRef<string>(createIdempotencyKey());

  const selectPaymentMethod = useCallback(
    (nextMethod: 'RAZORPAY' | 'COD') => {
      setSubmitError(null);
      setPaymentNotice(null);
      if (nextMethod !== paymentMethod) {
        const nextState = resolvePaymentMethodSelection(nextMethod);
        setPaymentMethod(nextState.paymentMethod);
        setCodAdvanceAcknowledged(nextState.codAdvanceAcknowledged);
      } else {
        setPaymentMethod(nextMethod);
      }
    },
    [paymentMethod],
  );

  const fetchConfigAndAddresses = useCallback(async () => {
    try {
      const [cfgRes, addrRes] = await Promise.all([
        fetch('/api/checkout/config'),
        fetch('/api/profile/addresses', { credentials: 'include' }),
      ]);
      if (cfgRes.ok) {
        const cfg = await cfgRes.json();
        const rzpOk = Boolean(cfg.razorpayConfigured);
        const codOk = cfg.codEnabled === true;
        setRazorpayConfigured(rzpOk);
        setCodEnabled(codOk);
        setCodConfigLoaded(true);
        setRazorpayMode(
          rzpOk && (cfg.razorpayMode === 'test' || cfg.razorpayMode === 'live')
            ? cfg.razorpayMode
            : 'unconfigured',
        );
        if (rzpOk) {
          setPaymentMethod('RAZORPAY');
          setCodAdvanceAcknowledged(false);
        } else if (codOk) {
          setPaymentMethod('COD');
          setCodAdvanceAcknowledged(false);
        }
      } else {
        setCodEnabled(false);
        setCodConfigLoaded(true);
      }
      if (addrRes.ok) {
        const data = await addrRes.json();
        const list: AddressRecord[] = data.addresses ?? [];
        setAddresses(list);
        const def = list.find((a) => a.isDefault) ?? list[0];
        if (def) setSelectedAddressId(def.id);
      }
    } catch {
      // Handled by empty address state
    }
  }, []);

  useEffect(() => {
    if (user) {
      fetchConfigAndAddresses();
    }
  }, [user, fetchConfigAndAddresses]);

  useEffect(() => {
    if (!user || !selectedAddressId) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    (async () => {
      setQuoteError(null);
      try {
        const res = await fetch('/api/checkout/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ addressId: selectedAddressId }),
        });
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setQuote(null);
          setQuoteError(data.error || 'Unable to calculate delivery quote.');
          return;
        }
        setQuote(data);
        if (typeof data.breakdown?.globalCodEnabled === 'boolean') {
          setCodEnabled(data.breakdown.globalCodEnabled);
          setCodConfigLoaded(true);
        }
        if (!data.breakdown.codEligible && razorpayConfigured) {
          setPaymentMethod('RAZORPAY');
          setCodAdvanceAcknowledged(false);
        }
      } catch {
        if (!cancelled) setQuoteError('Unable to reach checkout server.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, selectedAddressId, cartLines.length, unavailableItems.length, razorpayConfigured]);

  useEffect(() => {
    setPendingRazorpayOrder(null);
    setPaymentNotice(null);
    setSubmitError(null);
    setCodAdvanceAcknowledged(false);
    idempotencyKeyRef.current = createIdempotencyKey();
  }, [selectedAddressId, cartLines.length]);

  useEffect(() => {
    if (paymentMethod !== 'COD') {
      setCodAdvanceAcknowledged(false);
    }
  }, [paymentMethod]);

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#050507] pt-24 text-sm text-zinc-400">
        Loading checkout...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login?redirect=/checkout" replace />;
  }

  const handleAddAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddrError(null);
    const res = await fetch('/api/profile/addresses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        label: addrForm.label,
        recipientName: addrForm.recipientName,
        phone: addrForm.phone,
        addressLine1: addrForm.addressLine1,
        addressLine2: addrForm.addressLine2,
        landmark: addrForm.landmark,
        city: addrForm.city,
        district: addrForm.district,
        state: 'Tamil Nadu',
        pincode: addrForm.pincode,
        isDefault: addresses.length === 0,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setAddrError(data.details?.[0]?.message || data.error || 'Unable to save address.');
      return;
    }
    setAddrFormOpen(false);
    setAddrForm({
      label: 'Home',
      recipientName: '',
      phone: '',
      addressLine1: '',
      addressLine2: '',
      landmark: '',
      city: '',
      district: '',
      pincode: '',
    });
    await fetchConfigAndAddresses();
    if (data.address?.id) setSelectedAddressId(data.address.id);
  };

  const handlePlaceOrder = async () => {
    if (!selectedAddressId || !quote) return;
    setSubmitError(null);
    setPaymentNotice(null);
    setSubmitting(true);

    try {
      if (paymentMethod === 'COD') {
        if (!codEnabled || !quote.breakdown.codEligible) {
          throw new Error(
            !codEnabled
              ? 'Cash on Delivery is currently disabled by the store administrator.'
              : 'Cash on Delivery is unavailable for this order.',
          );
        }
        if (!codAdvanceAcknowledged) {
          throw new Error(
            'Please acknowledge the 30% Cash on Delivery advance requirement before confirming your order.',
          );
        }
        if (pendingRazorpayOrder) {
          idempotencyKeyRef.current = createIdempotencyKey();
          setPendingRazorpayOrder(null);
        }
        const res = await fetch('/api/checkout/cod', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            addressId: selectedAddressId,
            idempotencyKey: idempotencyKeyRef.current,
            codAdvanceAcknowledged: true,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          if (data.code === 'COD_DISABLED') {
            setCodEnabled(false);
            setCodAdvanceAcknowledged(false);
            if (razorpayConfigured) setPaymentMethod('RAZORPAY');
          }
          throw new Error(data.error || 'COD order could not be placed.');
        }
        clearCart();
        navigate(`/order-confirmation/${data.order.id}`);
        return;
      }

      // Razorpay Standard Checkout Flow (reuse existing unpaid order on retry to prevent duplicates)
      const canRetryExisting =
        pendingRazorpayOrder &&
        pendingRazorpayOrder.addressId === selectedAddressId &&
        pendingRazorpayOrder.totalAmount === quote.breakdown.totalAmount;

      const endpoint = canRetryExisting
        ? '/api/checkout/razorpay/retry'
        : '/api/checkout/razorpay/create-order';

      const bodyPayload = canRetryExisting
        ? { orderId: pendingRazorpayOrder.orderId }
        : {
            addressId: selectedAddressId,
            idempotencyKey: idempotencyKeyRef.current,
          };

      const createRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(bodyPayload),
      });
      const orderPayload = await createRes.json();
      if (!createRes.ok) {
        if (orderPayload.code === 'RETRY_REQUIRED' && orderPayload.orderId) {
          setPendingRazorpayOrder({
            orderId: orderPayload.orderId,
            orderNumber: '',
            razorpayOrderId: '',
            amountPaise: quote.breakdown.totalAmount * 100,
            currency: 'INR',
            razorpayKeyId: '',
            addressId: selectedAddressId,
            totalAmount: quote.breakdown.totalAmount,
          });
        }
        throw new Error(orderPayload.error || 'Unable to initiate Razorpay payment.');
      }

      const session: PendingRazorpaySession = {
        orderId: orderPayload.orderId,
        orderNumber: orderPayload.orderNumber,
        razorpayOrderId: orderPayload.razorpayOrderId,
        amountPaise: orderPayload.amountPaise,
        currency: orderPayload.currency,
        razorpayKeyId: orderPayload.razorpayKeyId,
        addressId: selectedAddressId,
        totalAmount: quote.breakdown.totalAmount,
      };
      setPendingRazorpayOrder(session);

      await launchRazorpayCheckoutModal({
        session,
        prefill: {
          name: user.fullName,
          email: user.email || undefined,
          contact: user.phone || undefined,
        },
        onVerified: (verifiedOrder) => {
          setPendingRazorpayOrder(null);
          clearCart();
          navigate(`/order-confirmation/${verifiedOrder.id}`);
        },
        onPending: (msg) => {
          setPaymentNotice(msg);
          setSubmitting(false);
        },
        onFailed: (msg) => {
          setSubmitError(msg);
          setSubmitting(false);
        },
        onCancelled: (msg) => {
          setPaymentNotice(msg);
          setSubmitting(false);
        },
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Checkout failed.');
      setSubmitting(false);
    }
  };

  const reconcilePendingPayment = async () => {
    if (!pendingRazorpayOrder || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const response = await fetch('/api/checkout/razorpay/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ orderId: pendingRazorpayOrder.orderId }),
      });
      const data = await response.json();
      if (data.paymentStatus === 'PAID' && data.order?.id) {
        setPendingRazorpayOrder(null);
        clearCart();
        navigate(`/order-confirmation/${data.order.id}`);
        return;
      }
      if (data.paymentStatus === 'FAILED') {
        setSubmitError(data.error || 'Razorpay confirmed that this payment failed.');
        return;
      }
      setPaymentNotice(
        data.message || 'Razorpay has not resolved this payment yet. Check again in a moment.',
      );
    } catch {
      setSubmitError('Unable to check payment status with Razorpay. Please try again later.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-transparent pt-28 pb-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="border-b border-slate-300/15 pb-6">
          <Link
            to="/cart"
            className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-[#C8FF00]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Cart
          </Link>
          <h1 className="mt-3 font-display text-4xl font-extrabold tracking-tight text-white uppercase sm:text-5xl">
            Secure Checkout
          </h1>
          <p className="mt-1 text-xs text-zinc-400">
            Delivery strictly across Tamil Nadu via Yuva360 Sports Club.
          </p>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left: Address & Payment Method */}
          <div className="space-y-8 lg:col-span-7">
            {/* Step 1: Address */}
            <section className="arena-card rounded-3xl p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <MapPin className="h-5 w-5 text-[#C8FF00]" />
                  <h2 className="font-display text-2xl font-bold text-white uppercase">
                    1. Delivery Address (Tamil Nadu)
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setAddrFormOpen((o) => !o)}
                  className="inline-flex items-center gap-1 rounded-full border border-white/15 px-3.5 py-1.5 text-xs font-semibold text-white hover:border-[#C8FF00]"
                >
                  <Plus className="h-3.5 w-3.5" /> Add New
                </button>
              </div>

              {addrFormOpen && (
                <form onSubmit={handleAddAddress} className="mt-5 space-y-4 rounded-2xl border border-white/10 bg-black/40 p-4">
                  {addrError && <p className="text-xs text-red-400">{addrError}</p>}
                  <AddressFormFields
                    compact
                    values={addrForm}
                    onChange={(patch) => setAddrForm((prev) => ({ ...prev, ...patch }))}
                  />
                  <button
                    type="submit"
                    className="rounded-full bg-[#C8FF00] px-5 py-2.5 text-xs font-bold text-black uppercase"
                  >
                    Save & Select Address
                  </button>
                </form>
              )}

              <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                {addresses.map((addr) => {
                  const selected = addr.id === selectedAddressId;
                  return (
                    <button
                      key={addr.id}
                      type="button"
                      onClick={() => setSelectedAddressId(addr.id)}
                      className={`rounded-2xl border p-4 text-left transition ${
                        selected
                          ? 'border-[#C8FF00] bg-[#C8FF00]/10'
                          : 'border-white/10 bg-black/40 hover:border-white/25'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono-label text-[10px] font-bold tracking-widest text-[#C8FF00] uppercase">
                          {addr.label}
                        </span>
                        {selected && <CheckCircle2 className="h-4 w-4 text-[#C8FF00]" />}
                      </div>
                      <p className="mt-2 text-sm font-semibold text-white">{addr.recipientName}</p>
                      <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                        {addr.addressLine1}
                        {addr.addressLine2 ? `, ${addr.addressLine2}` : ''}
                        {addr.landmark ? ` (Landmark: ${addr.landmark})` : ''}, {addr.city}, {addr.district}, {addr.state} — {addr.pincode}
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">{addr.phone}</p>
                    </button>
                  );
                })}
                {addresses.length === 0 && !addrFormOpen && (
                  <p className="text-xs text-zinc-400">
                    No saved Tamil Nadu address yet. Click "Add New" above to add one.
                  </p>
                )}
              </div>
            </section>

            {/* Step 2: Payment Method */}
            <section className="arena-card rounded-3xl p-6">
              <h2 className="font-display text-2xl font-bold text-white uppercase">
                2. Payment Method
              </h2>

              <div className="mt-4 space-y-3">
                <button
                  type="button"
                  onClick={() => selectPaymentMethod('RAZORPAY')}
                  disabled={!razorpayConfigured}
                  className={`flex w-full items-start justify-between gap-4 rounded-2xl border p-4 text-left transition ${
                    paymentMethod === 'RAZORPAY' && razorpayConfigured
                      ? 'border-[#C8FF00] bg-[#C8FF00]/10'
                      : 'border-white/10 bg-black/40'
                  } ${!razorpayConfigured ? 'cursor-not-allowed opacity-60' : ''}`}
                >
                  <div className="flex items-start gap-3">
                    <CreditCard className="mt-0.5 h-5 w-5 text-[#C8FF00]" />
                    <div>
                      <div className="text-sm font-semibold text-white">
                        Online Payment via Razorpay (UPI / Cards / NetBanking)
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">
                        {razorpayConfigured
                          ? razorpayMode === 'live'
                            ? 'Live Mode: real payments will be charged. Payment is verified securely before stock is reserved.'
                            : 'Test Mode: test payments only. Payment is verified securely before stock is reserved.'
                          : 'Razorpay is unavailable. Check the selected mode and server credentials.'}
                      </p>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!codConfigLoaded || !codEnabled || Boolean(quote && !quote.breakdown.codEligible)}
                  onClick={() => selectPaymentMethod('COD')}
                  className={`flex w-full items-start justify-between gap-4 rounded-2xl border p-4 text-left transition ${
                    paymentMethod === 'COD' && codEnabled
                      ? 'border-[#C8FF00] bg-[#C8FF00]/10'
                      : 'border-white/10 bg-black/40'
                  } ${!codConfigLoaded || !codEnabled || (quote && !quote.breakdown.codEligible) ? 'cursor-not-allowed opacity-50' : ''}`}
                >
                  <div className="flex items-start gap-3">
                    <Banknote className="mt-0.5 h-5 w-5 text-[#C8FF00]" />
                    <div>
                      <div className="text-sm font-semibold text-white">Cash on Delivery (COD)</div>
                      <p className="mt-1 text-xs text-zinc-400">
                        {!codConfigLoaded
                          ? 'Checking Cash on Delivery availability...'
                          : !codEnabled
                            ? 'Cash on Delivery is currently disabled by the store administrator. Please use Razorpay online payment.'
                            : quote && !quote.breakdown.codEligible
                              ? `COD is unavailable for PIN ${quote.rate.pincode}.`
                              : 'Pay 30% advance via WhatsApp arrangement and remaining balance upon arrival.'}
                      </p>
                    </div>
                  </div>
                </button>

                {paymentMethod === 'COD' && codConfigLoaded && codEnabled && (!quote || quote.breakdown.codEligible) && (() => {
                  const codAdvance = quote ? calculateCodAdvanceBreakdown(quote.breakdown.totalAmount) : null;
                  return (
                    <div
                      data-testid="cod-advance-notice"
                      className="mt-2 space-y-4 rounded-2xl border border-[#C8FF00]/35 bg-[#081022]/90 p-5"
                    >
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono-label text-[10px] font-bold tracking-[0.18em] text-[#38BDF8] uppercase">
                            // COD Advance Requirement
                          </span>
                          <span className="rounded-full border border-[#C8FF00]/40 bg-[#C8FF00]/10 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-[#C8FF00] uppercase">
                            30% Advance
                          </span>
                        </div>
                        <h3 className="mt-2 text-sm font-bold text-white">
                          Cash on Delivery Requires a 30% Advance Payment
                        </h3>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                          Cash on Delivery requires a 30% advance of your final payable order total before dispatch. This advance is not collected through Razorpay or paid online here — after placing your COD order, the Yuva360 team will contact you via WhatsApp to arrange the 30% advance.
                        </p>
                      </div>

                      {codAdvance ? (
                        <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-slate-300/15 bg-[#060913]/80 p-3.5 text-xs sm:grid-cols-3">
                          <div>
                            <div className="text-[11px] text-slate-400">Full Order Total</div>
                            <div
                              data-testid="cod-full-total"
                              className="mt-1 text-base font-bold tabular-nums text-white"
                            >
                              {formatCodINR(codAdvance.totalAmount)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-400">30% Advance Required</div>
                            <div
                              data-testid="cod-advance-amount"
                              className="mt-1 text-base font-extrabold tabular-nums text-[#C8FF00]"
                            >
                              {formatCodINR(codAdvance.advanceAmount)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-slate-400">Balance on Delivery</div>
                            <div className="mt-1 text-base font-semibold tabular-nums text-slate-200">
                              {formatCodINR(codAdvance.remainingAmount)}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <p className="rounded-xl border border-slate-300/15 bg-[#060913]/60 px-3.5 py-2.5 text-xs text-slate-300">
                          Select a serviceable Tamil Nadu delivery address above to calculate your exact 30% advance amount.
                        </p>
                      )}

                      <label
                        htmlFor="cod-advance-acknowledgement"
                        className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-300/15 bg-[#0b1326]/80 p-3.5 text-xs leading-relaxed text-slate-200 transition hover:border-[#C8FF00]/45"
                      >
                        <input
                          id="cod-advance-acknowledgement"
                          type="checkbox"
                          checked={codAdvanceAcknowledged}
                          onChange={(e) => setCodAdvanceAcknowledged(e.target.checked)}
                          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[#C8FF00]"
                        />
                        <span>
                          I understand that Cash on Delivery requires a 30% advance payment of my order total. The Yuva360 team will contact me through WhatsApp to arrange collection of this advance.
                        </span>
                      </label>
                    </div>
                  );
                })()}
              </div>
            </section>
          </div>

          {/* Right: Backend Price Breakdown */}
          <div className="lg:col-span-5">
            <div className="arena-card sticky top-24 rounded-3xl p-6 sm:p-7">
              <h2 className="font-display text-2xl font-bold text-white uppercase">
                Price Breakdown
              </h2>

              {quoteError && (
                <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <div className="flex-1">
                    <p>{quoteError}</p>
                    {unavailableItems.length > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          setCartCleanupError(null);
                          try {
                            await removeUnavailableItems();
                          } catch (err) {
                            setCartCleanupError(
                              err instanceof Error
                                ? err.message
                                : 'Unable to remove unavailable items from your cart.',
                            );
                          }
                        }}
                        className="mt-2 font-semibold underline underline-offset-2 hover:text-white"
                      >
                        Remove unavailable item{unavailableItems.length === 1 ? '' : 's'} from cart
                      </button>
                    )}
                  </div>
                </div>
              )}
              {cartCleanupError && (
                <p className="mt-3 text-xs text-red-300" role="alert">
                  {cartCleanupError}
                </p>
              )}

              {quote ? (
                <>
                  <ul className="mt-4 divide-y divide-white/10 text-xs">
                    {quote.lines.map((l) => (
                      <li key={`${l.productId}-${l.variantLabel}`} className="flex justify-between py-2.5">
                        <span className="text-zinc-300">
                          {l.productName} ({l.variantLabel}) × {l.quantity}
                        </span>
                        <span className="font-semibold tabular-nums text-white">
                          {formatINR(l.lineTotal)}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <div className="mt-4 space-y-2.5 border-t border-white/10 pt-4 text-sm">
                    <div className="flex justify-between text-zinc-300">
                      <span>Product Subtotal</span>
                      <span className="tabular-nums text-white">
                        {formatINR(quote.breakdown.subtotal)}
                      </span>
                    </div>
                    {quote.breakdown.discountAmount > 0 && (
                      <div className="flex justify-between text-emerald-400">
                        <span>Discounts / Savings</span>
                        <span className="tabular-nums">
                          -{formatINR(quote.breakdown.discountAmount)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-zinc-300">
                      <span>Delivery ({quote.rate.district})</span>
                      <span className="tabular-nums text-white">
                        {formatINR(quote.breakdown.deliveryCharge)}
                      </span>
                    </div>
                    <div className="flex justify-between text-zinc-400">
                      <span>Taxes</span>
                      <span className="tabular-nums">{formatINR(quote.breakdown.taxAmount)}</span>
                    </div>
                  </div>

                  <div className="mt-5 flex items-baseline justify-between border-t border-white/10 pt-4">
                    <span className="text-sm font-semibold text-zinc-200">Final Payable Amount</span>
                    <span className="text-3xl font-extrabold tabular-nums text-[#C8FF00]">
                      {formatINR(quote.breakdown.totalAmount)}
                    </span>
                  </div>

                  <div className="mt-4 flex items-center gap-2 rounded-xl bg-white/5 px-3.5 py-2.5 text-xs text-zinc-300">
                    <Calendar className="h-4 w-4 text-[#C8FF00]" />
                    <span>
                      Expected Delivery:{' '}
                      <strong className="text-white">
                        {new Date(quote.breakdown.expectedDeliveryDate).toLocaleDateString('en-IN', {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric',
                        })}
                      </strong>
                    </span>
                  </div>
                </>
              ) : (
                <p className="mt-4 text-xs text-zinc-400">
                  Select a serviceable Tamil Nadu address and ensure your cart has available stock to view your verified total.
                </p>
              )}

              {paymentNotice && (
                <div className="mt-4 flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>{paymentNotice}</span>
                </div>
              )}
              {paymentNotice && pendingRazorpayOrder && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={reconcilePendingPayment}
                  className="mt-3 w-full rounded-full border border-amber-400/40 px-4 py-2.5 text-xs font-semibold text-amber-100 hover:bg-amber-400/10 disabled:opacity-50"
                >
                  {submitting ? 'Checking with Razorpay...' : 'Check payment status'}
                </button>
              )}

              {submitError && (
                <div className="mt-4 flex items-start gap-2 rounded-2xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <span>{submitError}</span>
                </div>
              )}

              <button
                type="button"
                disabled={
                  !canSubmitCheckoutOrder({
                    submitting,
                    hasQuote: Boolean(quote),
                    paymentMethod,
                    razorpayConfigured,
                    codConfigLoaded,
                    codEnabled,
                    codEligible: Boolean(quote?.breakdown.codEligible),
                    codAdvanceAcknowledged,
                  })
                }
                onClick={handlePlaceOrder}
                className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-4 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d] disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-zinc-500"
              >
                <Lock className="h-4 w-4" />
                {submitting
                  ? 'Processing Payment...'
                  : paymentMethod === 'RAZORPAY'
                    ? pendingRazorpayOrder
                      ? 'Retry Payment with Razorpay'
                      : 'Pay Securely with Razorpay'
                    : 'Confirm COD Order'}
              </button>

              {paymentMethod === 'COD' &&
                codConfigLoaded &&
                codEnabled &&
                quote?.breakdown.codEligible &&
                !codAdvanceAcknowledged && (
                  <p className="mt-2.5 text-center text-[11px] text-amber-300/90">
                    Please tick the 30% COD advance acknowledgement checkbox to confirm your COD order.
                  </p>
                )}

              <p className="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-zinc-500">
                <ShieldCheck className="h-3.5 w-3.5 text-[#C8FF00]" />
                Stock reserved atomically on server confirmation
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
