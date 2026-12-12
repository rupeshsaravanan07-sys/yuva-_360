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
  Mail,
  RotateCcw,
  Clock,
  CreditCard,
} from 'lucide-react';
import { formatINR } from '../../utils/format';
import { BrandLogo } from '../../components/BrandLogo';
import { AdminCategory, AdminProduct, AdminProductsTab } from './AdminProductsTab';
import { AdminInventoryRow, AdminInventoryTab } from './AdminInventoryTab';
import { AdminOrder, AdminOrdersTab, DeliveryStaffSummary } from './AdminOrdersTab';
import { AdminPincodesTab, PinRateRow } from './AdminPincodesTab';
import { AdminReturnRow, AdminReturnsTab, ReturnPolicyData } from './AdminReturnsTab';

type AdminTab =
  | 'overview'
  | 'products'
  | 'inventory'
  | 'orders'
  | 'delivery'
  | 'returns'
  | 'notifications'
  | 'payment-settings'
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
    excludedTestOrders?: number;
    unclassifiedOrders?: number;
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
  excludedTestOrders?: number;
  unclassifiedOrders?: number;
}

interface CustomerRow {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
  _count: { orders: number; addresses: number };
}

interface EmailLogRow {
  id: string;
  orderId: string | null;
  recipientRole: string;
  recipientEmail: string;
  notificationType: string;
  subject: string;
  deliveryStatus: string;
  // `gmailMessageId` is reused as the provider-neutral message ID column (stores Resend email ID).
  gmailMessageId: string | null;
  attemptCount: number;
  errorDetails: string | null;
  hasAttachment: boolean;
  createdAt: string;
}

interface DeliveryAssignmentRow {
  id: string;
  orderId: string;
  status: string;
  codAmountToCollect: number;
  codCollected: boolean;
  failedReason: string | null;
  order: {
    id: string;
    orderNumber: string;
    status: string;
    paymentMethod: string;
    paymentStatus: string;
    totalAmount: number;
    deliveryPincode: string;
    shippingAddressJson: string;
    expectedDeliveryDate: string | null;
    user: { fullName: string; email: string | null; phone: string | null };
  };
}

interface PaymentSettingsState {
  id: string;
  codEnabled: boolean;
  updatedByEmail: string | null;
  updatedAt: string | null;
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
  const [deliveryStaff, setDeliveryStaff] = useState<DeliveryStaffSummary[]>([]);
  const [deliveryAssignments, setDeliveryAssignments] = useState<DeliveryAssignmentRow[]>([]);
  const [emailLogs, setEmailLogs] = useState<EmailLogRow[]>([]);
  const [emailConfigured, setEmailConfigured] = useState(false);
  const [senderEmail, setSenderEmail] = useState<string | null>(null);
  const [ownerEmailConfigured, setOwnerEmailConfigured] = useState(false);
  const [legacyWaCount, setLegacyWaCount] = useState(0);
  const [emailScheduler, setEmailScheduler] = useState<{
    automatic: boolean;
    timezone?: string;
    intervalMinutes: number;
    lastRunAt: string | null;
  } | null>(null);
  const [emailStatusMsg, setEmailStatusMsg] = useState<string | null>(null);
  const [returnPolicy, setReturnPolicy] = useState<ReturnPolicyData | null>(null);
  const [returnRows, setReturnRows] = useState<AdminReturnRow[]>([]);
  const [paymentSettings, setPaymentSettings] = useState<PaymentSettingsState | null>(null);
  const [paymentSettingsLoadError, setPaymentSettingsLoadError] = useState<string | null>(null);
  const [savingPaymentSettings, setSavingPaymentSettings] = useState(false);
  const [paymentSettingsFeedback, setPaymentSettingsFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const loadAll = useCallback(async (role?: string) => {
    if (role === 'DELIVERY_STAFF') {
      const aRes = await fetch('/api/delivery/assignments', { credentials: 'include' });
      if (aRes.ok) {
        setDeliveryAssignments((await aRes.json()).assignments ?? []);
      }
      return;
    }

    const [
      dRes,
      pRes,
      cRes,
      iRes,
      oRes,
      pinRes,
      rRes,
      cuRes,
      emailRes,
      polRes,
      retRes,
      staffRes,
      paySettingsRes,
    ] = await Promise.all([
      fetch('/api/admin/dashboard', { credentials: 'include' }),
      fetch('/api/admin/products', { credentials: 'include' }),
      fetch('/api/admin/categories', { credentials: 'include' }),
      fetch('/api/admin/inventory', { credentials: 'include' }),
      fetch('/api/admin/orders', { credentials: 'include' }),
      fetch('/api/admin/pincodes', { credentials: 'include' }),
      fetch('/api/admin/reports', { credentials: 'include' }),
      fetch('/api/admin/customers', { credentials: 'include' }),
      fetch('/api/admin/email-logs', { credentials: 'include' }),
      fetch('/api/admin/return-policy', { credentials: 'include' }),
      fetch('/api/admin/returns', { credentials: 'include' }),
      fetch('/api/admin/delivery-staff', { credentials: 'include' }),
      fetch('/api/admin/payment-settings', { credentials: 'include' }),
    ]);

    if (dRes.ok) setDashboard(await dRes.json());
    if (pRes.ok) setProducts((await pRes.json()).products ?? []);
    if (cRes.ok) setCategories((await cRes.json()).categories ?? []);
    if (iRes.ok) setInventory((await iRes.json()).inventory ?? []);
    if (oRes.ok) setOrders((await oRes.json()).orders ?? []);
    if (pinRes.ok) setPincodes((await pinRes.json()).pincodes ?? []);
    if (rRes.ok) setReports(await rRes.json());
    if (cuRes.ok) setCustomers((await cuRes.json()).customers ?? []);
    if (emailRes.ok) {
      const emailData = await emailRes.json();
      setEmailLogs(emailData.logs ?? []);
      setEmailConfigured(Boolean(emailData.resendConfigured ?? emailData.emailConfigured));
      setSenderEmail(emailData.senderEmail || null);
      setOwnerEmailConfigured(Boolean(emailData.ownerEmailConfigured));
      setLegacyWaCount(Number(emailData.legacyWhatsappLogCount || 0));
      setEmailScheduler(emailData.scheduler ?? null);
    }
    if (polRes.ok) setReturnPolicy((await polRes.json()).policy ?? null);
    if (retRes.ok) setReturnRows((await retRes.json()).returns ?? []);
    if (staffRes.ok) setDeliveryStaff((await staffRes.json()).staff ?? []);
    if (paySettingsRes.ok) {
      const psData = await paySettingsRes.json();
      setPaymentSettings(psData.settings ?? null);
      setPaymentSettingsLoadError(null);
    } else {
      setPaymentSettings(null);
      setPaymentSettingsLoadError('Unable to load saved Cash on Delivery status from the server.');
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/admin/auth/me', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          setAdmin(data.admin);
          await loadAll(data.admin?.role);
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

  const handleToggleCodSetting = async (nextCodEnabled: boolean) => {
    setPaymentSettingsFeedback(null);
    setSavingPaymentSettings(true);
    try {
      const res = await fetch('/api/admin/payment-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ codEnabled: nextCodEnabled }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Unable to update Cash on Delivery setting.');
      }
      setPaymentSettings(data.settings);
      setPaymentSettingsLoadError(null);
      setPaymentSettingsFeedback({
        type: 'success',
        text:
          data.message ||
          (nextCodEnabled
            ? 'Cash on Delivery has been enabled.'
            : 'Cash on Delivery has been disabled.'),
      });
    } catch (err) {
      setPaymentSettingsFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save payment setting.',
      });
    } finally {
      setSavingPaymentSettings(false);
    }
  };

  const handleRetryLog = async (logId: string) => {
    setEmailStatusMsg(null);
    const res = await fetch(`/api/admin/email-logs/${logId}/retry`, {
      method: 'POST',
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok) {
      setEmailStatusMsg(
        `Retry result: ${data.log.deliveryStatus}${data.log.errorDetails ? ` — ${data.log.errorDetails}` : ''}`,
      );
      await loadAll(admin.role);
    }
  };

  const handleRunRemindersNow = async () => {
    setEmailStatusMsg(null);
    const res = await fetch('/api/admin/reminders/run', {
      method: 'POST',
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok) {
      setEmailStatusMsg(
        `Reminder check complete (Asia/Kolkata): ${data.dayBeforeQueued} day-before, ${data.dayOfQueued} delivery-day reminder(s) queued.`,
      );
      await loadAll(admin.role);
    }
  };

  const handleStaffDeliveryUpdate = async (
    orderId: string,
    status: 'PICKED_UP' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'DELIVERY_FAILED',
  ) => {
    setEmailStatusMsg(null);
    let note: string | undefined;
    if (status === 'DELIVERY_FAILED') {
      const reason = window.prompt('Enter failure reason (e.g., Customer unavailable):');
      if (!reason || reason.trim().length < 3) return;
      note = reason.trim();
    }
    const res = await fetch(`/api/delivery/assignments/${orderId}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ status, ...(note ? { note } : {}) }),
    });
    const data = await res.json();
    if (!res.ok) {
      setEmailStatusMsg(data.error || 'Failed to update delivery status.');
      return;
    }
    setEmailStatusMsg(`Delivery updated to ${status}.`);
    await loadAll(admin.role);
  };

  if (admin.role === 'DELIVERY_STAFF') {
    return (
      <div className="min-h-screen bg-[#07080c] p-6 text-zinc-100">
        <div className="mx-auto max-w-4xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div>
              <BrandLogo size="sm" subtitle="Delivery Team" />
              <div className="mt-1 text-xs text-zinc-400">
                {admin.fullName} ({admin.email}) · Own Delivery Staff
              </div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-4 py-2 text-xs text-red-300 hover:bg-red-500/10"
            >
              <LogOut className="h-3.5 w-3.5" /> Logout
            </button>
          </div>
          {emailStatusMsg && (
            <div className="rounded-xl border border-[#C8FF00]/30 bg-[#C8FF00]/10 px-4 py-2.5 text-xs text-[#C8FF00]">
              {emailStatusMsg}
            </div>
          )}
          <h2 className="text-xl font-bold text-white">
            Assigned Deliveries ({deliveryAssignments.length})
          </h2>
          <div className="space-y-3">
            {deliveryAssignments.length === 0 ? (
              <div className="rounded-2xl border border-white/10 bg-[#0e1017] p-8 text-center text-xs text-zinc-400">
                No orders currently assigned to you.
              </div>
            ) : (
              deliveryAssignments.map((a) => (
                <div
                  key={a.id}
                  className="rounded-2xl border border-white/10 bg-[#0e1017] p-4 text-xs space-y-2"
                >
                  <div className="flex flex-wrap justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-[#C8FF00]">
                        {a.order.orderNumber}
                      </span>{' '}
                      · <strong>{a.order.user.fullName}</strong> ({a.order.deliveryPincode})
                    </div>
                    <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-semibold text-white">
                      {a.order.status}
                    </span>
                  </div>
                  <div className="text-zinc-400">
                    Payment: {a.order.paymentMethod} ({a.order.paymentStatus}) · Collect: ₹
                    {a.codAmountToCollect}
                  </div>
                  {!['DELIVERED', 'CANCELLED', 'REFUNDED'].includes(a.order.status) && (
                    <div className="flex flex-wrap gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => void handleStaffDeliveryUpdate(a.orderId, 'OUT_FOR_DELIVERY')}
                        className="rounded-lg border border-white/20 px-3 py-1.5 font-semibold text-zinc-200 hover:border-[#C8FF00]"
                      >
                        Mark Out for Delivery
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleStaffDeliveryUpdate(a.orderId, 'DELIVERED')}
                        className="rounded-lg bg-[#C8FF00] px-3 py-1.5 font-bold text-black"
                      >
                        Mark Delivered
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleStaffDeliveryUpdate(a.orderId, 'DELIVERY_FAILED')}
                        className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-1.5 font-semibold text-red-300"
                      >
                        Delivery Failed
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'products', label: 'Products', icon: Package },
    { id: 'inventory', label: 'Inventory', icon: Boxes },
    { id: 'orders', label: 'Orders', icon: ShoppingCart },
    { id: 'delivery', label: 'PIN Rates', icon: Truck },
    { id: 'returns', label: 'Returns', icon: RotateCcw },
    { id: 'notifications', label: 'Email Logs', icon: Mail },
    { id: 'payment-settings', label: 'Payment Settings', icon: CreditCard },
    { id: 'reports', label: 'Reports', icon: BarChart3 },
    { id: 'customers', label: 'Customers', icon: Users },
  ];

  return (
    <div className="flex min-h-screen bg-transparent text-zinc-100">
      {/* Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col justify-between border-r border-slate-300/15 bg-[#090f1f]/90 p-5 backdrop-blur-xl lg:flex">
        <div>
          <div className="px-2 pb-6">
            <BrandLogo size="sm" subtitle="Admin Portal" />
            <div className="mt-2 text-[11px] text-slate-300">{admin.fullName} · {admin.role}</div>
          </div>

          <nav className="space-y-1">
            {navItems.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-semibold transition ${
                  tab === id
                    ? 'bg-[#C8FF00] text-black shadow-[0_0_20px_rgba(200,255,0,0.22)]'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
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
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-300/15 bg-[#090f1f]/90 px-4 py-3 backdrop-blur-xl lg:hidden">
          <div className="flex w-full items-center justify-between gap-3">
            <BrandLogo size="sm" subtitle="Admin" />
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-semibold text-red-300 hover:bg-red-500/20"
            >
              <LogOut className="h-3.5 w-3.5" /> Logout
            </button>
          </div>
          <div className="flex w-full gap-2 overflow-x-auto">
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
                <span className="font-mono-label text-[10px] tracking-[0.22em] text-[#38BDF8] uppercase">
                  // Command Telemetry
                </span>
                <h1 className="mt-1 font-display text-3xl font-extrabold tracking-tight text-white uppercase">
                  Store Overview
                </h1>
                <p className="mt-0.5 text-xs text-slate-300">
                  Live Razorpay &amp; COD metrics across orders, sales, inventory, and returns.
                  {(dashboard.overview.excludedTestOrders ?? 0) > 0 && (
                    <span className="ml-1 text-slate-400">
                      ({dashboard.overview.excludedTestOrders} Razorpay Test order(s) excluded; still accessible in Orders.)
                    </span>
                  )}
                </p>
              </div>

              {(dashboard.overview.unclassifiedOrders ?? 0) > 0 && (
                <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    {dashboard.overview.unclassifiedOrders} order(s) have missing, invalid, or conflicting Razorpay payment mode and were held out of Live metrics instead of being silently counted.
                  </div>
                </div>
              )}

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
                ].map(([label, val], i) => (
                  <div
                    key={String(label)}
                    className="arena-card relative overflow-hidden rounded-2xl p-4"
                  >
                    <div
                      aria-hidden="true"
                      className={`absolute inset-x-0 top-0 h-0.5 ${
                        i < 2 ? 'bg-[#C8FF00]/75' : i % 2 === 0 ? 'bg-[#38BDF8]/50' : 'bg-slate-400/20'
                      }`}
                    />
                    <div className="text-[11px] font-medium tracking-wider text-slate-300 uppercase">
                      {label}
                    </div>
                    <div
                      className={`mt-1.5 text-2xl font-extrabold tabular-nums ${
                        i < 2 ? 'text-[#C8FF00]' : 'text-white'
                      }`}
                    >
                      {val}
                    </div>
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
            <AdminOrdersTab
              orders={orders}
              deliveryStaff={deliveryStaff}
              onRefresh={() => loadAll(admin.role)}
            />
          )}

          {tab === 'returns' && (
            <AdminReturnsTab policy={returnPolicy} returns={returnRows} onRefresh={loadAll} />
          )}

          {tab === 'delivery' && (
            <AdminPincodesTab pincodes={pincodes} onRefresh={loadAll} />
          )}

          {tab === 'reports' && reports && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-bold text-white">Sales & Revenue Reports</h2>
                <p className="text-xs text-zinc-400">
                  Includes Razorpay Live and COD orders only.
                  {(reports.excludedTestOrders ?? 0) > 0 && (
                    <span className="ml-1 text-zinc-500">
                      ({reports.excludedTestOrders} Razorpay Test order(s) excluded.)
                    </span>
                  )}
                </p>
              </div>
              {(reports.unclassifiedOrders ?? 0) > 0 && (
                <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    {reports.unclassifiedOrders} order(s) have missing, invalid, or conflicting Razorpay payment mode and were held out of Sales &amp; Revenue Reports instead of being silently counted.
                  </div>
                </div>
              )}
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
                  <h2 className="text-xl font-bold text-white">Resend Email Notifications &amp; Delivery Reminders</h2>
                  <p className="text-xs text-zinc-400">
                    Email Provider Status:{' '}
                    <span className={emailConfigured ? 'font-semibold text-emerald-400' : 'font-semibold text-amber-400'}>
                      {emailConfigured
                        ? `Resend Configured (${senderEmail})`
                        : 'Awaiting RESEND_API_KEY & RESEND_FROM_EMAIL'}
                    </span>
                    {' · '}Owner Email:{' '}
                    <span className={ownerEmailConfigured ? 'text-emerald-300' : 'text-amber-300'}>
                      {ownerEmailConfigured ? 'Configured' : 'Missing BUSINESS_OWNER_EMAIL'}
                    </span>
                    {legacyWaCount > 0 ? ` · Archived WhatsApp logs preserved (${legacyWaCount})` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
                    <Clock className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Auto-Reminders ({emailScheduler?.timezone || 'Asia/Kolkata'}, Every {emailScheduler?.intervalMinutes ?? 15} min)
                      {emailScheduler?.lastRunAt
                        ? ` · Last scan ${new Date(emailScheduler.lastRunAt).toLocaleTimeString('en-IN')}`
                        : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRunRemindersNow()}
                    className="rounded-xl bg-[#C8FF00] px-3.5 py-2 text-xs font-bold text-black uppercase hover:bg-[#d8ff4d]"
                  >
                    Run Reminders Now
                  </button>
                </div>
              </div>

              {emailStatusMsg && (
                <div className="rounded-xl border border-[#C8FF00]/30 bg-[#C8FF00]/10 px-4 py-2.5 text-xs text-[#C8FF00]">
                  {emailStatusMsg}
                </div>
              )}

              <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0e1017]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 bg-black/40 text-zinc-400 uppercase">
                    <tr>
                      <th className="px-4 py-3">Role / Recipient</th>
                      <th className="px-4 py-3">Type / Subject</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Details / Provider ID</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {emailLogs.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-zinc-400">
                          No email notification logs recorded yet.
                        </td>
                      </tr>
                    ) : (
                      emailLogs.map((l) => (
                        <tr key={l.id}>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-white">{l.recipientRole}</div>
                            <div className="font-mono text-[11px] text-zinc-400">{l.recipientEmail}</div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold text-zinc-200">
                              {l.notificationType}
                              {l.hasAttachment ? ' (PDF)' : ''}
                            </div>
                            <div className="text-[11px] text-zinc-500">{l.subject}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                                l.deliveryStatus === 'SENT'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : l.deliveryStatus === 'FAILED'
                                    ? 'bg-red-500/20 text-red-300'
                                    : 'bg-amber-500/20 text-amber-300'
                              }`}
                            >
                              {l.deliveryStatus} (×{l.attemptCount})
                            </span>
                          </td>
                          <td className="px-4 py-3 text-zinc-400">
                            {l.errorDetails || l.gmailMessageId || '—'}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {(l.deliveryStatus === 'PENDING' || l.deliveryStatus === 'FAILED') && (
                              <button
                                type="button"
                                onClick={() => void handleRetryLog(l.id)}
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

          {tab === 'payment-settings' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-bold text-white">Payment Settings</h2>
                <p className="mt-1 text-xs text-zinc-400">
                  Control store-wide Cash on Delivery (COD) availability during customer checkout. Existing historical COD orders and online Razorpay payments remain unaffected.
                </p>
              </div>

              {paymentSettingsLoadError && (
                <div className="flex items-start gap-2.5 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <span>{paymentSettingsLoadError}</span>
                </div>
              )}

              {paymentSettingsFeedback && (
                <div
                  role="status"
                  className={`rounded-2xl border px-4 py-3 text-xs font-medium ${
                    paymentSettingsFeedback.type === 'success'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-red-500/40 bg-red-500/10 text-red-200'
                  }`}
                >
                  {paymentSettingsFeedback.text}
                </div>
              )}

              <div className="arena-card rounded-2xl p-6">
                <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h3 className="text-base font-bold text-white">Cash on Delivery (COD)</h3>
                      {paymentSettings ? (
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold tracking-wider uppercase ${
                            paymentSettings.codEnabled
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-red-500/20 text-red-300'
                          }`}
                        >
                          Saved Status: {paymentSettings.codEnabled ? 'Enabled' : 'Disabled'}
                        </span>
                      ) : (
                        <span className="rounded-full bg-zinc-700/40 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-zinc-300 uppercase">
                          Status Unavailable
                        </span>
                      )}
                    </div>
                    <p className="text-xs leading-relaxed text-zinc-400">
                      When disabled, customers cannot place new COD orders anywhere at checkout (while PIN-level COD settings are preserved for whenever COD is re-enabled).
                    </p>
                    {paymentSettings?.updatedAt && (
                      <p className="text-[11px] text-zinc-500">
                        Last updated {new Date(paymentSettings.updatedAt).toLocaleString('en-IN')}
                        {paymentSettings.updatedByEmail ? ` by ${paymentSettings.updatedByEmail}` : ''}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(paymentSettings?.codEnabled)}
                      aria-label="Toggle Cash on Delivery"
                      disabled={!paymentSettings || savingPaymentSettings}
                      onClick={() => void handleToggleCodSetting(!paymentSettings?.codEnabled)}
                      className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-extrabold tracking-wider uppercase transition disabled:cursor-not-allowed disabled:opacity-50 ${
                        paymentSettings?.codEnabled
                          ? 'border border-red-500/40 bg-red-500/15 text-red-200 hover:bg-red-500/25'
                          : 'bg-[#C8FF00] text-black hover:bg-[#d8ff4d]'
                      }`}
                    >
                      {savingPaymentSettings
                        ? 'Saving...'
                        : paymentSettings?.codEnabled
                          ? 'Disable COD'
                          : 'Enable COD'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
