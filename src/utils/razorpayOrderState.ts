export interface RazorpayOrderPaymentSummary {
  id: string;
  method: string;
  status: string;
  amount: number;
  currency: string;
  razorpayOrderId: string | null;
  failureReason?: string | null;
  stockReservedAt?: string | null;
  createdAt: string;
}

export interface RazorpayOrderSummary {
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  payments?: RazorpayOrderPaymentSummary[];
}

export type RazorpayBannerMode =
  | 'NONE'
  | 'CAPTURED_PENDING'
  | 'CAPTURE_IN_FLIGHT'
  | 'RETRY_ALLOWED';

export interface RazorpayOrderBannerState {
  mode: RazorpayBannerMode;
  badgeLabel: string;
  badgeTone: 'success' | 'warning' | 'danger';
  heading: string;
  description: string;
  allowRetry: boolean;
  allowReconcile: boolean;
  shouldAutoRefresh: boolean;
}

export function getRazorpayOrderBannerState(
  order: RazorpayOrderSummary,
): RazorpayOrderBannerState {
  if (order.status === 'CANCELLED') {
    return {
      mode: 'NONE',
      badgeLabel: 'Order Cancelled',
      badgeTone: 'danger',
      heading: '',
      description: '',
      allowRetry: false,
      allowReconcile: false,
      shouldAutoRefresh: false,
    };
  }

  if (
    order.paymentMethod !== 'RAZORPAY' ||
    order.paymentStatus === 'PAID' ||
    order.paymentStatus === 'REFUNDED'
  ) {
    return {
      mode: 'NONE',
      badgeLabel: 'Order Confirmed',
      badgeTone: 'success',
      heading: '',
      description: '',
      allowRetry: false,
      allowReconcile: false,
      shouldAutoRefresh: false,
    };
  }

  const razorpayPayments = (order.payments ?? []).filter((p) => p.method === 'RAZORPAY');
  const capturedPayment = razorpayPayments.find((p) => p.status === 'CAPTURED');
  if (capturedPayment) {
    const isStockShortage = /insufficient|unavailable/i.test(
      capturedPayment.failureReason || '',
    );
    return {
      mode: 'CAPTURED_PENDING',
      badgeLabel: 'Confirming Order',
      badgeTone: 'warning',
      heading: 'Payment received — confirming your order',
      description: isStockShortage
        ? 'Razorpay has confirmed your payment, and our team is resolving stock allocation for one or more items. Do not pay again — check payment status below or contact support.'
        : 'Razorpay has confirmed your payment. We are finalizing your order and reserving stock — do not retry payment.',
      allowRetry: false,
      allowReconcile: true,
      shouldAutoRefresh: order.paymentStatus === 'PENDING',
    };
  }

  const inFlightPayment = razorpayPayments.find(
    (p) => p.status === 'AUTHORIZED' || p.status === 'CAPTURE_PENDING',
  );
  if (inFlightPayment) {
    return {
      mode: 'CAPTURE_IN_FLIGHT',
      badgeLabel: 'Payment Pending',
      badgeTone: 'warning',
      heading: 'Payment authorization received — confirming capture',
      description:
        'Your payment is authorized and awaiting capture confirmation from Razorpay. Check payment status before trying again.',
      allowRetry: false,
      allowReconcile: true,
      shouldAutoRefresh: order.paymentStatus === 'PENDING',
    };
  }

  const badgeLabel =
    order.paymentStatus === 'FAILED'
      ? 'Payment Failed'
      : order.paymentStatus === 'CANCELLED'
        ? 'Payment Cancelled'
        : 'Payment Pending';

  const heading =
    order.paymentStatus === 'FAILED'
      ? 'Online Payment Not Completed'
      : order.paymentStatus === 'CANCELLED'
        ? 'Checkout Window Was Closed'
        : 'Awaiting Payment Verification';

  return {
    mode: 'RETRY_ALLOWED',
    badgeLabel,
    badgeTone: order.paymentStatus === 'FAILED' ? 'danger' : 'warning',
    heading,
    description: 'Stock has not been reserved yet. Retry Razorpay payment to confirm this order.',
    allowRetry: true,
    allowReconcile: order.paymentStatus === 'PENDING',
    shouldAutoRefresh: order.paymentStatus === 'PENDING',
  };
}
