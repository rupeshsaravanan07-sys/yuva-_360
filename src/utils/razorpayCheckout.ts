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
  onFailed: (message: string) => void;
  onCancelled: (message: string) => void;
}): Promise<void> {
  const loaded = await loadRazorpayScript();
  if (!loaded || !window.Razorpay) {
    throw new Error('Unable to load Razorpay Checkout script. Check your internet connection.');
  }

  const { session, prefill, onVerified, onFailed, onCancelled } = params;
  let settled = false;

  const rzp = new window.Razorpay({
    key: session.razorpayKeyId,
    amount: session.amountPaise,
    currency: session.currency,
    name: 'Yuva360 Sports Club',
    description: `Order ${session.orderNumber}`,
    order_id: session.razorpayOrderId,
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
        if (!verifyRes.ok) {
          onFailed(verifyData.error || 'Payment signature verification failed.');
          return;
        }
        onVerified(verifyData.order);
      } catch {
        onFailed('Payment verification failed. Contact support if any amount was debited.');
      }
    },
    modal: {
      ondismiss: async () => {
        if (settled) return;
        settled = true;
        await fetch('/api/checkout/razorpay/failure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            orderId: session.orderId,
            razorpayOrderId: session.razorpayOrderId,
            outcome: 'CANCELLED',
            reason: 'Customer closed Razorpay checkout window',
          }),
        }).catch(() => {});
        onCancelled(
          'Payment window closed. Your cart is still saved — you can retry Razorpay or switch to Cash on Delivery.',
        );
      },
    },
  });

  rzp.on('payment.failed', async (resp: Record<string, unknown>) => {
    if (settled) return;
    settled = true;
    const errObj = resp.error as { description?: string; reason?: string } | undefined;
    const failureMsg = errObj?.description || errObj?.reason || 'Payment failed at gateway';
    await fetch('/api/checkout/razorpay/failure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        orderId: session.orderId,
        razorpayOrderId: session.razorpayOrderId,
        outcome: 'FAILED',
        reason: failureMsg,
      }),
    }).catch(() => {});
    onFailed(`${failureMsg}. Stock was not deducted — you can retry payment or choose COD.`);
  });

  rzp.open();
}
