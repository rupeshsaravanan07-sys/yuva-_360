import React, { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  User,
  MapPin,
  Package,
  LogOut,
  Plus,
  Trash2,
  Star,
  CheckCircle2,
  AlertTriangle,
  FileDown,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatINR } from '../utils/format';
import { downloadAuthenticatedPdf } from '../utils/downloadPdf';
import { AddressFormFields, DetailedAddressFormValues } from '../components/AddressFormFields';

interface AddressRecord {
  id: string;
  label: string;
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2: string | null;
  landmark: string | null;
  city: string;
  district: string;
  state: string;
  pincode: string;
  isDefault: boolean;
}

interface OrderRecord {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  totalAmount: number;
  createdAt: string;
  invoice?: { invoiceNumber: string } | null;
}

export const AccountPage: React.FC = () => {
  const { user, loading, refreshUser, resendVerification, logout } = useAuth();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'profile' | 'addresses' | 'orders'>('profile');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  const [addresses, setAddresses] = useState<AddressRecord[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [addrFormOpen, setAddrFormOpen] = useState(false);
  const [addrError, setAddrError] = useState<string | null>(null);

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
  const [isDefault, setIsDefault] = useState(false);

  const loadAccountData = useCallback(async () => {
    try {
      const [addrRes, ordRes] = await Promise.all([
        fetch('/api/profile/addresses', { credentials: 'include' }),
        fetch('/api/profile/orders', { credentials: 'include' }),
      ]);
      if (addrRes.ok) {
        const d = await addrRes.json();
        setAddresses(d.addresses ?? []);
      }
      if (ordRes.ok) {
        const d = await ordRes.json();
        setOrders(d.orders ?? []);
      }
    } catch {
      // Ignore network hiccup
    }
  }, []);

  useEffect(() => {
    if (user) {
      setFullName(user.fullName);
      setEmail(user.email || '');
      setPhone(user.phone || '');
      loadAccountData();
    }
  }, [user, loadAccountData]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#050507] pt-24 text-sm text-zinc-400">
        Loading athlete account...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    setProfileErr(null);
    const res = await fetch('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        fullName,
        email: email.trim() || null,
        phone: phone || null,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setProfileErr(data.details?.[0]?.message || data.error || 'Failed to update profile.');
      return;
    }
    await refreshUser();
    setProfileMsg('Profile updated.');
  };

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
        isDefault,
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
    setIsDefault(false);
    await loadAccountData();
  };

  const handleSetDefault = async (id: string) => {
    await fetch(`/api/profile/addresses/${id}/default`, {
      method: 'PATCH',
      credentials: 'include',
    });
    await loadAccountData();
  };

  const handleDeleteAddress = async (id: string) => {
    await fetch(`/api/profile/addresses/${id}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    await loadAccountData();
  };

  return (
    <div className="min-h-screen bg-transparent pt-28 pb-24">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-300/15 pb-8">
          <div>
            <span className="font-mono-label text-xs tracking-[0.22em] text-[#38BDF8] uppercase">
              // Athlete Account
            </span>
            <h1 className="mt-2 font-display text-4xl font-extrabold tracking-tight text-white uppercase sm:text-5xl">
              {user.fullName}
            </h1>
            <p className="mt-1 text-xs text-zinc-400">
              {user.phone ? `+91 ${user.phone}` : ''}
              {user.phone && user.email ? ' · ' : ''}
              {user.email || ''}
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              await logout();
              navigate('/');
            }}
            className="inline-flex items-center gap-2 rounded-full border border-white/15 px-5 py-2.5 text-xs font-semibold tracking-wider text-zinc-200 uppercase transition hover:border-red-400/50 hover:text-red-300"
          >
            <LogOut className="h-3.5 w-3.5" /> Logout
          </button>
        </div>

        {/* Tabs */}
        <div className="mt-8 flex flex-wrap gap-2">
          {[
            { id: 'profile' as const, label: 'Profile', icon: User },
            { id: 'addresses' as const, label: `Addresses (${addresses.length})`, icon: MapPin },
            { id: 'orders' as const, label: `Previous Orders (${orders.length})`, icon: Package },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-xs font-semibold tracking-wider uppercase transition ${
                tab === id
                  ? 'bg-[#C8FF00] text-black'
                  : 'border border-white/15 bg-white/5 text-zinc-300 hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>

        {/* Tab Content */}
        <div className="mt-8">
          {tab === 'profile' && (
            <form onSubmit={handleSaveProfile} className="arena-card max-w-xl rounded-3xl p-6 sm:p-8">
              <h2 className="font-display text-2xl font-bold text-white uppercase">
                Personal Information
              </h2>
              {profileMsg && (
                <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" /> {profileMsg}
                </p>
              )}
              {profileErr && (
                <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-red-400">
                  <AlertTriangle className="h-4 w-4" /> {profileErr}
                </p>
              )}

              <div className="mt-4 flex flex-wrap gap-2 text-[11px]">
                <span
                  className={`rounded-full px-3 py-1 font-semibold ${
                    user.emailVerified
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {user.emailVerified ? 'Email Verified' : 'Email Unverified'}
                </span>
                {user.googleLinked && (
                  <span className="rounded-full bg-[#C8FF00]/15 px-3 py-1 font-semibold text-[#C8FF00]">
                    Google Sign-In Linked
                  </span>
                )}
                {user.email && !user.emailVerified && (
                  <button
                    type="button"
                    onClick={async () => {
                      setProfileErr(null);
                      setProfileMsg(null);
                      try {
                        const res = await resendVerification();
                        setProfileMsg(res.message);
                      } catch (err) {
                        setProfileErr(
                          err instanceof Error ? err.message : 'Unable to send verification email.',
                        );
                      }
                    }}
                    className="rounded-full border border-[#C8FF00]/40 px-3 py-1 font-semibold text-[#C8FF00] hover:bg-[#C8FF00]/10"
                  >
                    Send Verification Email
                  </button>
                )}
              </div>

              <div className="mt-5 space-y-4">
                <label className="block">
                  <span className="text-xs text-zinc-400">Email Address (Optional)</span>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="athlete@domain.com"
                    className="mt-1.5 w-full rounded-full border border-white/15 bg-black/50 px-4 py-3 text-sm text-white outline-none focus:border-[#C8FF00]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-zinc-400">Full Name</span>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="mt-1.5 w-full rounded-full border border-white/15 bg-black/50 px-4 py-3 text-sm text-white outline-none focus:border-[#C8FF00]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs text-zinc-400">Mobile Number (10-digit)</span>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="9876543210"
                    className="mt-1.5 w-full rounded-full border border-white/15 bg-black/50 px-4 py-3 text-sm text-white outline-none focus:border-[#C8FF00]"
                  />
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="submit"
                    className="rounded-full bg-[#C8FF00] px-6 py-3 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d]"
                  >
                    Save Profile
                  </button>
                  <Link
                    to="/"
                    className="rounded-full border border-white/15 px-5 py-3 text-xs font-semibold tracking-wider text-zinc-200 uppercase transition hover:border-[#C8FF00] hover:text-[#C8FF00]"
                  >
                    Back to Home →
                  </Link>
                </div>
              </div>
            </form>
          )}

          {tab === 'addresses' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-2xl font-bold text-white uppercase">
                  Tamil Nadu Delivery Addresses
                </h2>
                <button
                  type="button"
                  onClick={() => setAddrFormOpen((o) => !o)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#C8FF00] px-5 py-2.5 text-xs font-bold tracking-wider text-black uppercase"
                >
                  <Plus className="h-4 w-4" /> Add Address
                </button>
              </div>

              {addrFormOpen && (
                <form onSubmit={handleAddAddress} className="arena-card rounded-3xl p-6">
                  <h3 className="text-sm font-bold text-white uppercase">New Tamil Nadu Address</h3>
                  {addrError && (
                    <p className="mt-2 text-xs text-red-400">{addrError}</p>
                  )}
                  <div className="mt-4">
                    <AddressFormFields
                      values={addrForm}
                      onChange={(patch) => setAddrForm((prev) => ({ ...prev, ...patch }))}
                    />
                  </div>
                  <label className="mt-4 flex items-center gap-2 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={isDefault}
                      onChange={(e) => setIsDefault(e.target.checked)}
                      className="accent-[#C8FF00]"
                    />
                    Set as default delivery address
                  </label>
                  <div className="mt-5 flex gap-3">
                    <button
                      type="submit"
                      className="rounded-full bg-[#C8FF00] px-6 py-2.5 text-xs font-bold text-black uppercase"
                    >
                      Save Address
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddrFormOpen(false)}
                      className="rounded-full border border-white/15 px-5 py-2.5 text-xs text-zinc-300 uppercase"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {addresses.length === 0 ? (
                <div className="arena-card rounded-3xl p-10 text-center text-sm text-zinc-400">
                  No saved addresses yet. Add a Tamil Nadu address above for faster checkout.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {addresses.map((a) => (
                    <div
                      key={a.id}
                      className={`arena-card rounded-3xl p-5 ${
                        a.isDefault ? 'border-[#C8FF00]/50' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="rounded-full bg-white/10 px-3 py-1 font-mono-label text-[10px] font-semibold tracking-wider text-white uppercase">
                          {a.label}
                        </span>
                        <div className="flex items-center gap-2">
                          {a.isDefault ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#C8FF00]">
                              <Star className="h-3.5 w-3.5 fill-current" /> Default
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleSetDefault(a.id)}
                              className="text-[11px] text-zinc-400 underline hover:text-white"
                            >
                              Set Default
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteAddress(a.id)}
                            aria-label="Delete address"
                            className="text-zinc-500 hover:text-red-400"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-3 text-sm font-semibold text-white">{a.recipientName}</p>
                      <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                        {a.addressLine1}
                        {a.addressLine2 ? `, ${a.addressLine2}` : ''}
                        {a.landmark ? ` (Landmark: ${a.landmark})` : ''}, {a.city}, {a.district}, {a.state} — {a.pincode}
                      </p>
                      <p className="mt-1 text-xs text-zinc-400">Phone: {a.phone}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'orders' && (
            <div className="space-y-4">
              {orders.length === 0 ? (
                <div className="arena-card rounded-3xl p-10 text-center">
                  <p className="font-display text-2xl font-bold text-white uppercase">
                    No Previous Orders
                  </p>
                  <p className="mt-2 text-sm text-zinc-400">
                    Your order confirmations, invoices, and delivery tracking will appear here once you place an order.
                  </p>
                </div>
              ) : (
                orders.map((ord) => (
                  <div
                    key={ord.id}
                    className="arena-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5 transition hover:border-[#C8FF00]/40"
                  >
                    <Link to={`/order-confirmation/${ord.id}`} className="flex-1">
                      <p className="font-mono-label text-xs text-[#C8FF00]">{ord.orderNumber}</p>
                      <p className="mt-1 text-sm font-semibold text-white">
                        {ord.status} · {ord.paymentMethod} ({ord.paymentStatus})
                      </p>
                      <p className="mt-0.5 text-xs text-zinc-500">
                        {new Date(ord.createdAt).toLocaleDateString('en-IN')} ·{' '}
                        <span className="text-zinc-300 underline">
                          {['DELIVERED', 'RETURN_REQUESTED'].includes(ord.status)
                            ? 'Details / Request Return'
                            : ord.paymentMethod === 'RAZORPAY' && ord.paymentStatus !== 'PAID'
                              ? 'View / Retry Payment'
                              : 'View Order Details'}
                        </span>
                      </p>
                    </Link>
                    <div className="flex items-center gap-4">
                      {(ord.invoice || ord.paymentStatus === 'PAID' || ord.paymentMethod === 'COD') && (
                        <button
                          type="button"
                          onClick={() =>
                            downloadAuthenticatedPdf(
                              `/api/orders/${ord.id}/invoice/pdf`,
                              `${ord.invoice?.invoiceNumber || ord.orderNumber}.pdf`,
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3.5 py-2 text-[11px] font-bold text-zinc-200 uppercase hover:border-[#C8FF00] hover:text-[#C8FF00]"
                        >
                          <FileDown className="h-3.5 w-3.5" /> Invoice
                        </button>
                      )}
                      <div className="text-right">
                        <p className="text-lg font-bold tabular-nums text-white">
                          {formatINR(ord.totalAmount)}
                        </p>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
