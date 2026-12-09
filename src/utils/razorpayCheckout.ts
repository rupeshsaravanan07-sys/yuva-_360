export interface RazorpayOrderSession {
  orderId: string;
  orderNumber: string;
  razorpayOrderId: string;
  amountPaise: number;
  currency: string;
  razorpayKeyId: string;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, handler: (resp: Record<string, unknown>) => void) => void;
    };
  }
}

export function loadRazorpayScript(): Promise<boolean> {
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export async function launchRazorpayCheckoutModal(params: {
  session: RazorpayOrderSession;
  prefill: { name?: string; email?: string; contact?: string };
  onVerified: (order: { id: string }) => void;
  onPending: (message: string) => void;
  onFailed: (message: string) => void;
  onCancelled: (message: string) => void;
}): Promise<void> {
  const loaded = await loadRazorpayScript();
  if (!loaded || !window.Razorpay) {
    throw new Error('Unable to load Razorpay Checkout script. Check your internet connection.');
  }

  const { session, prefill, onVerified, onPending, onFailed, onCancelled } = params;
  let settled = false;

  const rzp = new window.Razorpay({
    key: session.razorpayKeyId,
    amount: session.amountPaise,
    currency: session.currency,
    name: 'Yuva360 Sports Club',
    description: `Order ${session.orderNumber}`,
    order_id: session.razorpayOrderId,
    redirect: false,
    prefill,
    theme: { color: '#C8FF00' },
    handler: async (resp: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    }) => {
      if (settled) return;
      settled = true;
      try {
        const verifyRes = await fetch('/api/checkout/razorpay/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            orderId: session.orderId,
            razorpayOrderId: resp.razorpay_order_id,
            razorpayPaymentId: resp.razorpay_payment_id,
            razorpaySignature: resp.razorpay_signature,
          }),
        });
        const verifyData = await verifyRes.json();
        if (verifyRes.status === 202 || verifyData.paymentStatus === 'PENDING') {
          onPending(verifyData.message || 'Payment is awaiting capture confirmation from Razorpay.');
          return;
        }
        if (!verifyRes.ok) {
          onFailed(verifyData.error || 'Payment signature verification failed.');
          return;
        }
        onVerified(verifyData.order);
      } catch {
        onPending(
          'Payment status could not be confirmed. Check payment status before retrying or choosing another method.',
        );
      }
    },
    modal: {
      ondismiss: async () => {
        if (settled) return;
        settled = true;
        let cancelRes: Response;
        try {
          cancelRes = await fetch('/api/checkout/razorpay/failure', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({
              orderId: session.orderId,
              razorpayOrderId: session.razorpayOrderId,
              outcome: 'CANCELLED',
              reason: 'Customer closed Razorpay checkout window',
            }),
          });
        } catch {
          onPending(
            'The payment window closed, but Razorpay status could not be confirmed. Check payment status before retrying.',
          );
          return;
        }
        let cancelData: Record<string, unknown>;
        try {
          cancelData = await cancelRes.json();
        } catch {
          onPending(
            'The payment window closed, but its result could not be confirmed. Check payment status before retrying.',
          );
          return;
        }
        if (
          cancelData.paymentStatus === 'PAID' &&
          typeof cancelData.order === 'object' &&
          cancelData.order !== null &&
          'id' in cancelData.order &&
          typeof cancelData.order.id === 'string'
        ) {
          onVerified({ id: cancelData.order.id });
          return;
        }
        if (cancelRes.status === 202 || cancelData.paymentStatus === 'PENDING') {
          onPending(
            typeof cancelData.message === 'string'
              ? cancelData.message
              : 'Razorpay is still confirming this payment. Check again before retrying.',
          );
          return;
        }
        if (!cancelRes.ok && cancelData.paymentStatus !== 'CANCELLED') {
          onPending(
            'The payment result could not be confirmed. Check payment status before retrying.',
          );
          return;
        }
        onCancelled(
          'Payment window closed. Your cart is still saved — you can retry Razorpay or switch to Cash on Delivery.',
        );
      },
    },
  });

  rzp.on('payment.failed', async (resp: Record<string, unknown>) => {
    if (settled) return;
    settled = true;
    const errObj = resp.error as
      | {
          description?: string;
          reason?: string;
          metadata?: { payment_id?: string; order_id?: string };
        }
      | undefined;
    const failureMsg = errObj?.description || errObj?.reason || 'Payment failed at gateway';
    let failureRes: Response;
    try {
      failureRes = await fetch('/api/checkout/razorpay/failure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          orderId: session.orderId,
          razorpayOrderId: errObj?.metadata?.order_id || session.razorpayOrderId,
          ...(errObj?.metadata?.payment_id
            ? { razorpayPaymentId: errObj.metadata.payment_id }
            : {}),
          outcome: 'FAILED',
          reason: failureMsg,
        }),
      });
    } catch {
      onPending(
        'Razorpay reported a payment problem, but the server could not confirm the final status. Check payment status before retrying.',
      );
      return;
    }

    let failureData: Record<string, unknown>;
    try {
      failureData = await failureRes.json();
    } catch {
      onPending(
        'Razorpay reported a payment problem, but the server response could not be verified. Check payment status before retrying.',
      );
      return;
    }
    if (
      failureData.paymentStatus === 'PAID' &&
      typeof failureData.order === 'object' &&
      failureData.order !== null &&
      'id' in failureData.order &&
      typeof failureData.order.id === 'string'
    ) {
      onVerified({ id: failureData.order.id });
      return;
    }
    if (failureRes.status === 202 || failureData.paymentStatus === 'PENDING') {
      onPending(
        typeof failureData.message === 'string'
          ? failureData.message
          : 'Razorpay is still confirming this payment. Check again before retrying.',
      );
      return;
    }
    if (failureRes.status === 402 || failureData.paymentStatus === 'FAILED') {
      onFailed(`${failureMsg}. Razorpay confirmed that the payment failed.`);
      return;
    }
    onPending(
      'Razorpay reported a payment problem, but its final status is not confirmed. Check payment status before retrying.',
    );
  });

  rzp.open();
}
