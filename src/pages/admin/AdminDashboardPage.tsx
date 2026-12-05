import React, { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Package,
  Boxes,
  ShoppingCart,
  Truck,
  BarChart3,
  Users,
  LogOut,
  ExternalLink,
  AlertTriangle,
  MessageSquare,
  RotateCcw,
  Clock,
} from 'lucide-react';
import { formatINR } from '../../utils/format';
import { BrandLogo } from '../../components/BrandLogo';
import { AdminCategory, AdminProduct, AdminProductsTab } from './AdminProductsTab';
import { AdminInventoryRow, AdminInventoryTab } from './AdminInventoryTab';
import { AdminOrder, AdminOrdersTab } from './AdminOrdersTab';
import { AdminReturnRow, AdminReturnsTab, ReturnPolicyData } from './AdminReturnsTab';

type AdminTab =
  | 'overview'
  | 'products'
  | 'inventory'
  | 'orders'
  | 'delivery'
  | 'returns'
  | 'notifications'
  | 'reports'
  | 'customers';

interface DashboardData {
  overview: {
    totalOrders: number;
    todaysOrders: number;
    totalSales: number;
    todaysSales: number;
    pendingOrders: number;
    processingOrders: number;
    shippedOrders: number;
    deliveredOrders: number;
    cancelledOrders: number;
    lowStockCount: number;
    outOfStockCount: number;
    pendingReturnRequests: number;
  };
  alerts: {
    lowStock: Array<{ inventoryId: string; productName: string; variantLabel: string; available: number }>;
    outOfStock: Array<{ inventoryId: string; productName: string; variantLabel: string }>;
  };
}

interface ReportsData {
  dailySales: Array<{ date: string; orders: number; sales: number }>;
  weeklySales: Array<{ week: string; orders: number; sales: number }>;
  monthlySales: Array<{ month: string; orders: number; sales: number }>;
  productSales: Array<{ productId: string; name: string; qty: number; revenue: number }>;
  categorySales: Array<{ category: string; qty: number; revenue: number }>;
  bestSellingProducts: Array<{ productId: string; name: string; qty: number; revenue: number }>;
  paymentMethodBreakdown: Array<{ method: string; count: number; amount: number }>;
}

interface PinRateRow {
  pincode: string;
  district: string;
  area: string;
  deliveryCharge: number;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  codAvailable: boolean;
  serviceable: boolean;
}

interface CustomerRow {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
  _count: { orders: number; addresses: number };
}

interface WhatsappLogRow {
  id: string;
  orderId: string | null;
  recipientRole: string;
  recipientPhone: string;
  eventType: string;
  templateName: string;
  status: string;
  providerMessageId: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export const AdminDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [admin, setAdmin] = useState<{ id: string; email: string; fullName: string; role: string } | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<AdminTab>('overview');

  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [inventory, setInventory] = useState<AdminInventoryRow[]>([]);
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [pincodes, setPincodes] = useState<PinRateRow[]>([]);
  const [reports, setReports] = useState<ReportsData | null>(null);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [waLogs, setWaLogs] = useState<WhatsappLogRow[]>([]);
  const [waConfigured, setWaConfigured] = useState(false);
  const [waScheduler, setWaScheduler] = useState<{
    automatic: boolean;
    intervalMinutes: number;
    lastRunAt: string | null;
  } | null>(null);
  const [waStatusMsg, setWaStatusMsg] = useState<string | null>(null);
  const [returnPolicy, setReturnPolicy] = useState<ReturnPolicyData | null>(null);
  const [returnRows, setReturnRows] = useState<AdminReturnRow[]>([]);

  // PIN add form
  const [pinCode, setPinCode] = useState('');
  const [pinDistrict, setPinDistrict] = useState('');
  const [pinArea, setPinArea] = useState('');
  const [pinCharge, setPinCharge] = useState('59');
  const [pinErr, setPinErr] = useState<string | null>(null);
  const [pinSearch, setPinSearch] = useState('');

  const loadAll = useCallback(async () => {
    const [dRes, pRes, cRes, iRes, oRes, pinRes, rRes, cuRes, waRes, polRes, retRes] =
      await Promise.all([
        fetch('/api/admin/dashboard', { credentials: 'include' }),
        fetch('/api/admin/products', { credentials: 'include' }),
        fetch('/api/admin/categories', { credentials: 'include' }),
        fetch('/api/admin/inventory', { credentials: 'include' }),
        fetch('/api/admin/orders', { credentials: 'include' }),
        fetch('/api/admin/pincodes', { credentials: 'include' }),
        fetch('/api/admin/reports', { credentials: 'include' }),
        fetch('/api/admin/customers', { credentials: 'include' }),
        fetch('/api/admin/whatsapp-logs', { credentials: 'include' }),
        fetch('/api/admin/return-policy', { credentials: 'include' }),
        fetch('/api/admin/returns', { credentials: 'include' }),
      ]);

    if (dRes.ok) setDashboard(await dRes.json());
    if (pRes.ok) setProducts((await pRes.json()).products ?? []);
    if (cRes.ok) setCategories((await cRes.json()).categories ?? []);
    if (iRes.ok) setInventory((await iRes.json()).inventory ?? []);
    if (oRes.ok) setOrders((await oRes.json()).orders ?? []);
    if (pinRes.ok) setPincodes((await pinRes.json()).pincodes ?? []);
    if (rRes.ok) setReports(await rRes.json());
    if (cuRes.ok) setCustomers((await cuRes.json()).customers ?? []);
    if (waRes.ok) {
      const waData = await waRes.json();
      setWaLogs(waData.logs ?? []);
      setWaConfigured(Boolean(waData.whatsappConfigured));
      setWaScheduler(waData.scheduler ?? null);
    }
    if (polRes.ok) setReturnPolicy((await polRes.json()).policy ?? null);
    if (retRes.ok) setReturnRows((await retRes.json()).returns ?? []);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/admin/auth/me', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          setAdmin(data.admin);
          await loadAll();
        }
      } finally {
        setCheckingAuth(false);
      }
    })();
  }, [loadAll]);

  if (checkingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#07080c] text-sm text-zinc-400">
        Verifying admin session...
      </div>
    );
  }

  if (!admin) {
    return <Navigate to="/admin/login" replace />;
  }

  const handleLogout = async () => {
    await fetch('/api/admin/auth/logout', { method: 'POST', credentials: 'include' });
    navigate('/admin/login');
  };

  const handleAddPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinErr(null);
    const res = await fetch('/api/admin/pincodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        pincode: pinCode,
        district: pinDistrict,
        area: pinArea,
        deliveryCharge: Number(pinCharge),
        estimatedDaysMin: 1,
        estimatedDaysMax: 3,
        codAvailable: true,
        serviceable: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setPinErr(data.details?.[0]?.message || data.error || 'Failed to add PIN.');
      return;
    }
    setPinCode('');
    setPinDistrict('');
    setPinArea('');
    await loadAll();
  };

  const togglePinCod = async (row: PinRateRow) => {
    await fetch(`/api/admin/pincodes/${row.pincode}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ codAvailable: !row.codAvailable }),
    });
    await loadAll();
  };

  const handleRetryLog = async (logId: string) => {
    setWaStatusMsg(null);
    const res = await fetch(`/api/admin/whatsapp-logs/${logId}/retry`, {
      method: 'POST',
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok) {
      setWaStatusMsg(`Retry result: ${data.log.status}${data.log.errorMessage ? ` — ${data.log.errorMessage}` : ''}`);
      await loadAll();
    }
  };

  const navItems: Array<{ id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'products', label: 'Products', icon: Package },
    { id: 'inventory', label: 'Inventory', icon: Boxes },
    { id: 'orders', label: 'Orders', icon: ShoppingCart },
    { id: 'delivery', label: 'PIN Rates', icon: Truck },
    { id: 'returns', label: 'Returns', icon: RotateCcw },
    { id: 'notifications', label: 'WhatsApp', icon: MessageSquare },
    { id: 'reports', label: 'Reports', icon: BarChart3 },
    { id: 'customers', label: 'Customers', icon: Users },
  ];

  return (
    <div className="flex min-h-screen bg-[#07080c] text-zinc-100">
      {/* Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col justify-between border-r border-white/10 bg-[#0c0e14] p-5 lg:flex">
        <div>
          <div className="px-2 pb-6">
            <BrandLogo size="sm" subtitle="Admin Portal" />
            <div className="mt-2 text-[11px] text-zinc-400">{admin.fullName} · {admin.role}</div>
          </div>

          <nav className="space-y-1">
            {navItems.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition ${
                  tab === id
                    ? 'bg-[#C8FF00] text-black'
                    : 'text-zinc-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="space-y-2 border-t border-white/10 pt-4">
          <Link
            to="/"
            className="flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs text-zinc-300 hover:bg-white/5 hover:text-white"
          >
            <ExternalLink className="h-3.5 w-3.5" /> View Storefront
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center gap-2 rounded-xl px-3.5 py-2 text-xs text-red-300 hover:bg-red-500/10"
          >
            <LogOut className="h-3.5 w-3.5" /> Logout
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 overflow-x-hidden">
        {/* Mobile Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#0c0e14] px-4 py-3 lg:hidden">
          <BrandLogo size="sm" subtitle="Admin" />
          <div className="flex gap-2 overflow-x-auto">
            {navItems.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  tab === id ? 'bg-[#C8FF00] text-black' : 'bg-white/5 text-zinc-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </header>

        <main className="mx-auto max-w-6xl p-5 sm:p-8">
          {tab === 'overview' && dashboard && (
            <div className="space-y-8">
              <div>
                <h1 className="text-2xl font-bold text-white">Store Overview</h1>
                <p className="text-xs text-zinc-400">Live database metrics across orders, sales, inventory, and returns.</p>
              </div>

              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {[
                  ['Total Sales', formatINR(dashboard.overview.totalSales)],
                  ["Today's Sales", formatINR(dashboard.overview.todaysSales)],
                  ['Total Orders', dashboard.overview.totalOrders],
                  ["Today's Orders", dashboard.overview.todaysOrders],
                  ['Pending Orders', dashboard.overview.pendingOrders],
                  ['Processing / Packed', dashboard.overview.processingOrders],
                  ['Shipped', dashboard.overview.shippedOrders],
                  ['Delivered', dashboard.overview.deliveredOrders],
                  ['Cancelled', dashboard.overview.cancelledOrders],
                  ['Low-Stock Alerts', dashboard.overview.lowStockCount],
                  ['Out-of-Stock', dashboard.overview.outOfStockCount],
                  ['Pending Returns', dashboard.overview.pendingReturnRequests],
                ].map(([label, val]) => (
                  <div key={String(label)} className="rounded-2xl border border-white/10 bg-[#0e1017] p-4">
                    <div className="text-[11px] text-zinc-400 uppercase">{label}</div>
                    <div className="mt-1.5 text-2xl font-extrabold tabular-nums text-white">{val}</div>
                  </div>
                ))}
              </div>

              {(dashboard.alerts.lowStock.length > 0 || dashboard.alerts.outOfStock.length > 0) && (
                <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5">
                  <div className="flex items-center gap-2 text-sm font-bold text-amber-200">
                    <AlertTriangle className="h-4 w-4" /> Stock Alerts
                  </div>
                  <ul className="mt-3 space-y-1 text-xs text-zinc-200">
                    {dashboard.alerts.outOfStock.map((i) => (
                      <li key={i.inventoryId}>
                        OUT OF STOCK: <strong>{i.productName}</strong> ({i.variantLabel})
                      </li>
                    ))}
                    {dashboard.alerts.lowStock.map((i) => (
                      <li key={i.inventoryId}>
                        LOW STOCK: <strong>{i.productName}</strong> ({i.variantLabel}) — {i.available} left
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {tab === 'products' && (
            <AdminProductsTab products={products} categories={categories} onRefresh={loadAll} />
          )}

          {tab === 'inventory' && (
            <AdminInventoryTab inventory={inventory} onRefresh={loadAll} />
          )}

          {tab === 'orders' && (
            <AdminOrdersTab orders={orders} onRefresh={loadAll} />
          )}

          {tab === 'returns' && (
            <AdminReturnsTab policy={returnPolicy} returns={returnRows} onRefresh={loadAll} />
          )}

          {tab === 'delivery' && (() => {
            const q = pinSearch.trim().toLowerCase();
            const matchingPins = q
              ? pincodes.filter(
                  (p) =>
                    p.pincode.includes(q) ||
                    p.district.toLowerCase().includes(q) ||
                    p.area.toLowerCase().includes(q),
                )
              : pincodes;
            const visiblePins = matchingPins.slice(0, 80);
            return (
              <div className="space-y-8">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-xl font-bold text-white">
                      Tamil Nadu PIN Code Rates ({pincodes.length})
                    </h2>
                    <input
                      type="search"
                      value={pinSearch}
                      onChange={(e) => setPinSearch(e.target.value)}
                      placeholder="Search PIN, district, or post office..."
                      className="w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2 text-xs text-white sm:w-72"
                    />
                  </div>
                  <form onSubmit={handleAddPin} className="mt-4 rounded-2xl border border-white/10 bg-[#0e1017] p-5">
                    {pinErr && <p className="mb-2 text-xs text-red-400">{pinErr}</p>}
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                      <input
                        type="text"
                        required
                        value={pinCode}
                        onChange={(e) => setPinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="6-digit TN PIN"
                        className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="text"
                        required
                        value={pinDistrict}
                        onChange={(e) => setPinDistrict(e.target.value)}
                        placeholder="District"
                        className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="text"
                        required
                        value={pinArea}
                        onChange={(e) => setPinArea(e.target.value)}
                        placeholder="Area"
                        className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="number"
                        required
                        min={0}
                        value={pinCharge}
                        onChange={(e) => setPinCharge(e.target.value)}
                        placeholder="Charge ₹"
                        className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
                      />
                      <button
                        type="submit"
                        className="rounded-xl bg-[#C8FF00] px-4 py-2 text-xs font-bold text-black uppercase"
                      >
                        Add PIN
                      </button>
                    </div>
                  </form>

                  <p className="mt-4 text-[11px] text-zinc-400">
                    Showing {visiblePins.length} of {matchingPins.length} matching PIN codes
                    {matchingPins.length > visiblePins.length ? ' (type above to filter further)' : ''}.
                  </p>

                  <div className="mt-2 overflow-x-auto rounded-2xl border border-white/10 bg-[#0e1017]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/10 bg-black/40 text-zinc-400 uppercase">
                        <tr>
                          <th className="px-4 py-2.5">PIN</th>
                          <th className="px-4 py-2.5">District / Area</th>
                          <th className="px-4 py-2.5">Charge</th>
                          <th className="px-4 py-2.5">ETA</th>
                          <th className="px-4 py-2.5">COD</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10">
                        {visiblePins.map((p) => (
                          <tr key={p.pincode}>
                            <td className="px-4 py-2.5 font-mono text-[#C8FF00]">{p.pincode}</td>
                            <td className="px-4 py-2.5 text-white">{p.district} — {p.area}</td>
                            <td className="px-4 py-2.5 tabular-nums text-white">{formatINR(p.deliveryCharge)}</td>
                            <td className="px-4 py-2.5 text-zinc-400">{p.estimatedDaysMin}–{p.estimatedDaysMax} days</td>
                            <td className="px-4 py-2.5">
                              <button
                                type="button"
                                onClick={() => togglePinCod(p)}
                                className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                                  p.codAvailable ? 'bg-emerald-500/20 text-emerald-300' : 'bg-zinc-700/40 text-zinc-400'
                                }`}
                              >
                                {p.codAvailable ? 'COD Enabled' : 'Prepaid Only'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })()}

          {tab === 'reports' && reports && (
            <div className="space-y-6">
              <h2 className="text-xl font-bold text-white">Sales & Revenue Reports</h2>
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5 text-xs">
                  <h3 className="font-bold text-white uppercase">Payment Method Breakdown</h3>
                  <div className="mt-3 space-y-2">
                    {reports.paymentMethodBreakdown.length === 0 ? (
                      <p className="text-zinc-500">No sales recorded yet.</p>
                    ) : (
                      reports.paymentMethodBreakdown.map((pm) => (
                        <div key={pm.method} className="flex justify-between text-zinc-300">
                          <span>{pm.method} ({pm.count} orders)</span>
                          <span className="font-bold text-white">{formatINR(pm.amount)}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5 text-xs">
                  <h3 className="font-bold text-white uppercase">Category-Wise Sales</h3>
                  <div className="mt-3 space-y-2">
                    {reports.categorySales.length === 0 ? (
                      <p className="text-zinc-500">No category sales yet.</p>
                    ) : (
                      reports.categorySales.map((c) => (
                        <div key={c.category} className="flex justify-between text-zinc-300">
                          <span>{c.category} ({c.qty} units)</span>
                          <span className="font-bold text-white">{formatINR(c.revenue)}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5 text-xs">
                  <h3 className="font-bold text-white uppercase">Daily Sales</h3>
                  <div className="mt-3 space-y-2">
                    {reports.dailySales.length === 0 ? (
                      <p className="text-zinc-500">No daily data yet.</p>
                    ) : (
                      reports.dailySales.map((d) => (
                        <div key={d.date} className="flex justify-between text-zinc-300">
                          <span>{d.date} ({d.orders} orders)</span>
                          <span className="font-bold text-white">{formatINR(d.sales)}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-5 text-xs">
                  <h3 className="font-bold text-white uppercase">Best-Selling Products</h3>
                  <div className="mt-3 space-y-2">
                    {reports.bestSellingProducts.length === 0 ? (
                      <p className="text-zinc-500">No product sales yet.</p>
                    ) : (
                      reports.bestSellingProducts.map((p) => (
                        <div key={p.productId} className="flex justify-between text-zinc-300">
                          <span>{p.name} ({p.qty} sold)</span>
                          <span className="font-bold text-white">{formatINR(p.revenue)}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'customers' && (
            <div className="space-y-4">
              <h2 className="text-xl font-bold text-white">Registered Customers ({customers.length})</h2>
              <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0e1017]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 bg-black/40 text-zinc-400 uppercase">
                    <tr>
                      <th className="px-4 py-3">Name</th>
                      <th className="px-4 py-3">Email</th>
                      <th className="px-4 py-3">Phone</th>
                      <th className="px-4 py-3">Orders</th>
                      <th className="px-4 py-3">Addresses</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {customers.map((c) => (
                      <tr key={c.id}>
                        <td className="px-4 py-3 font-semibold text-white">{c.fullName}</td>
                        <td className="px-4 py-3 text-zinc-300">{c.email}</td>
                        <td className="px-4 py-3 text-zinc-400">{c.phone || '—'}</td>
                        <td className="px-4 py-3 tabular-nums text-white">{c._count.orders}</td>
                        <td className="px-4 py-3 tabular-nums text-zinc-300">{c._count.addresses}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'notifications' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-white">WhatsApp Cloud API &amp; Automatic Reminders</h2>
                  <p className="text-xs text-zinc-400">
                    Status:{' '}
                    <span className={waConfigured ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                      {waConfigured
                        ? 'Meta Cloud API Configured'
                        : 'Awaiting WHATSAPP_ACCESS_TOKEN & WHATSAPP_PHONE_NUMBER_ID in .env'}
                    </span>
                  </p>
                </div>
                <div className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
                  <Clock className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Auto-Reminders Active (Every {waScheduler?.intervalMinutes ?? 15} min)
                    {waScheduler?.lastRunAt
                      ? ` · Last scan ${new Date(waScheduler.lastRunAt).toLocaleTimeString('en-IN')}`
                      : ''}
                  </span>
                </div>
              </div>

              {waStatusMsg && (
                <div className="rounded-xl border border-[#C8FF00]/30 bg-[#C8FF00]/10 px-4 py-2.5 text-xs text-[#C8FF00]">
                  {waStatusMsg}
                </div>
              )}

              <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0e1017]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 bg-black/40 text-zinc-400 uppercase">
                    <tr>
                      <th className="px-4 py-3">Role / Phone</th>
                      <th className="px-4 py-3">Event / Template</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Details / Error</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {waLogs.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-zinc-400">
                          No WhatsApp notification logs recorded yet.
                        </td>
                      </tr>
                    ) : (
                      waLogs.map((l) => (
                        <tr key={l.id}>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-white">{l.recipientRole}</div>
                            <div className="font-mono text-[11px] text-zinc-400">{l.recipientPhone}</div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-zinc-200">{l.eventType}</div>
                            <div className="font-mono text-[11px] text-zinc-500">{l.templateName}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                                l.status === 'DELIVERED' || l.status === 'SENT'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : l.status === 'FAILED'
                                    ? 'bg-red-500/20 text-red-300'
                                    : 'bg-amber-500/20 text-amber-300'
                              }`}
                            >
                              {l.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-zinc-400">
                            {l.errorMessage || l.providerMessageId || '—'}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {(l.status === 'QUEUED' || l.status === 'FAILED') && (
                              <button
                                type="button"
                                onClick={() => handleRetryLog(l.id)}
                                className="rounded-lg border border-white/15 px-2.5 py-1 text-[11px] text-zinc-200 hover:border-[#C8FF00]"
                              >
                                Retry
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
