export type OrderMetricClassification = 'INCLUDE' | 'EXCLUDE_TEST' | 'UNKNOWN';

export interface OrderPaymentForClassification {
  method?: string | null;
  status?: string | null;
  razorpayMode?: string | null;
  createdAt?: Date | string | null;
}

export interface OrderForClassification {
  id?: string;
  orderNumber?: string;
  paymentMethod: string;
  payments?: OrderPaymentForClassification[];
}

export interface PartitionedOrdersResult<T extends OrderForClassification> {
  included: T[];
  excludedTestOrders: T[];
  unclassifiedOrders: T[];
}

function normalizeRazorpayMode(rawMode: string | null | undefined): 'test' | 'live' | null {
  const normalized = rawMode?.trim().toLowerCase();
  if (normalized === 'live' || normalized === 'test') {
    return normalized;
  }
  return null;
}

/**
 * Classifies an order for Store Overview and Sales & Revenue Reports using
 * persisted payment-mode metadata only (never amount, date, email, or product).
 *
 * - COD and other non-Razorpay methods are always included even when
 *   `Payment.razorpayMode` carries the PostgreSQL schema default `'test'`.
 * - Confirmed `RAZORPAY` orders with unambiguous `razorpayMode === 'live'` are included.
 * - Confirmed `RAZORPAY` orders with unambiguous `razorpayMode === 'test'` are excluded.
 * - Missing payment rows, missing/invalid `razorpayMode`, or conflicting `'test'` + `'live'`
 *   attempts on a single order are marked `'UNKNOWN'` rather than silently counted.
 */
export function classifyOrderForStoreOverview(
  order: OrderForClassification,
): OrderMetricClassification {
  const orderMethod = order.paymentMethod?.trim().toUpperCase() || '';
  if (!orderMethod) {
    return 'UNKNOWN';
  }

  if (orderMethod !== 'RAZORPAY') {
    return 'INCLUDE';
  }

  const rzpPayments = (order.payments ?? []).filter((p) => {
    const payMethod = p.method?.trim().toUpperCase();
    return !payMethod || payMethod === 'RAZORPAY';
  });

  if (rzpPayments.length === 0) {
    return 'UNKNOWN';
  }

  const modes = new Set<'test' | 'live'>();
  for (const payment of rzpPayments) {
    const mode = normalizeRazorpayMode(payment.razorpayMode);
    if (!mode) {
      return 'UNKNOWN';
    }
    modes.add(mode);
  }

  if (modes.size !== 1) {
    return 'UNKNOWN';
  }

  return modes.has('live') ? 'INCLUDE' : 'EXCLUDE_TEST';
}

export function partitionOrdersForAdminMetrics<T extends OrderForClassification>(
  orders: T[],
): PartitionedOrdersResult<T> {
  const included: T[] = [];
  const excludedTestOrders: T[] = [];
  const unclassifiedOrders: T[] = [];

  for (const order of orders) {
    const classification = classifyOrderForStoreOverview(order);
    if (classification === 'INCLUDE') {
      included.push(order);
    } else if (classification === 'EXCLUDE_TEST') {
      excludedTestOrders.push(order);
    } else {
      unclassifiedOrders.push(order);
    }
  }

  return { included, excludedTestOrders, unclassifiedOrders };
}

export function logUnclassifiedAdminMetricOrders(
  endpointName: string,
  unclassifiedOrders: OrderForClassification[],
): void {
  if (unclassifiedOrders.length === 0) return;
  const refs = unclassifiedOrders
    .slice(0, 10)
    .map((o) => o.orderNumber || o.id || 'unknown-order')
    .join(', ');
  console.warn(
    `[AdminMetrics:${endpointName}] ${unclassifiedOrders.length} order(s) have missing, invalid, or conflicting Razorpay payment mode and were excluded from Live totals: ${refs}`,
  );
}
