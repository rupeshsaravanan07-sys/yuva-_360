import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  launchRazorpayCheckoutModal,
  type RazorpayOrderSession,
} from '../utils/razorpayCheckout';
import { getRazorpayOrderBannerState } from '../utils/razorpayOrderState';
import {
  MAX_RAZORPAY_STATUS_POLLS,
  RAZORPAY_STATUS_POLL_INTERVAL_MS,
  attachRazorpayStatusPolling,
  requestRazorpayReconciliation,
  resolveReconcileOutcome,
} from '../pages/OrderConfirmationPage';

interface MockRazorpayInstance {
  options: Record<string, unknown>;
  open: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  emitEvent: (event: string, payload: Record<string, unknown>) => Promise<void> | void;
}

function createSession(): RazorpayOrderSession {
  return {
    orderId: 'ord_local_123',
    orderNumber: 'ORD-20261209-TEST01',
    razorpayOrderId: 'order_rzp_test_123',
    amountPaise: 204900,
    currency: 'INR',
    razorpayKeyId: 'rzp_test_mock_key',
  };
}

describe('launchRazorpayCheckoutModal (handler-based Standard Checkout)', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalFetch = globalThis.fetch;

  let latestInstance: MockRazorpayInstance | null = null;
  let locationHref = 'https://yuva360-sports-club.onrender.com/checkout';
  let locationAssignSpy: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    latestInstance = null;
    locationHref = 'https://yuva360-sports-club.onrender.com/checkout';
    locationAssignSpy = vi.fn();
    fetchSpy = vi.fn();

    const listeners = new Map<string, (resp: Record<string, unknown>) => Promise<void> | void>();
    const MockRazorpay = vi.fn(function (options: Record<string, unknown>) {
      const instance: MockRazorpayInstance = {
        options,
        open: vi.fn(),
        on: vi.fn((event: string, cb: (resp: Record<string, unknown>) => Promise<void> | void) => {
          listeners.set(event, cb);
        }),
        emitEvent: async (event: string, payload: Record<string, unknown>) => {
          const cb = listeners.get(event);
          if (cb) await cb(payload);
        },
      };
      latestInstance = instance;
      return instance;
    });

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        Razorpay: MockRazorpay,
        location: {
          get href() {
            return locationHref;
          },
          set href(val: string) {
            locationHref = val;
          },
          assign: locationAssignSpy,
        },
      },
    });

    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: {
        querySelector: vi.fn(() => null),
        createElement: vi.fn(),
        body: { appendChild: vi.fn() },
      },
    });

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchSpy,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: originalWindow,
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: originalDocument,
    });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
  });

  it('configures handler-based checkout (redirect: false, no callback_url) without navigating top-level browser away', async () => {
    const onVerified = vi.fn();
    const onPending = vi.fn();
    const onFailed = vi.fn();
    const onCancelled = vi.fn();

    await launchRazorpayCheckoutModal({
      session: createSession(),
      prefill: { name: 'Test Athlete', email: 'test@example.com', contact: '9876543210' },
      onVerified,
      onPending,
      onFailed,
      onCancelled,
    });

    expect(latestInstance).not.toBeNull();
    expect(latestInstance!.options.redirect).toBe(false);
    expect(latestInstance!.options.callback_url).toBeUndefined();
    expect(typeof latestInstance!.options.handler).toBe('function');
    expect(typeof (latestInstance!.options.modal as { ondismiss?: unknown })?.ondismiss).toBe(
      'function',
    );
    expect(latestInstance!.open).toHaveBeenCalledTimes(1);
    expect(locationHref).toBe('https://yuva360-sports-club.onrender.com/checkout');
    expect(locationAssignSpy).not.toHaveBeenCalled();
  });

  it('verifies payment with backend on handler callback and invokes onVerified only after 200 OK', async () => {
    let resolveVerify!: (res: Response) => void;
    fetchSpy.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveVerify = resolve;
        }),
    );

    const navigatedRoutes: string[] = [];
    let cartCleared = false;
    const onVerified = vi.fn((order: { id: string }) => {
      cartCleared = true;
      navigatedRoutes.push(`/order-confirmation/${order.id}`);
    });

    await launchRazorpayCheckoutModal({
      session: createSession(),
      prefill: { name: 'Test Athlete' },
      onVerified,
      onPending: vi.fn(),
      onFailed: vi.fn(),
      onCancelled: vi.fn(),
    });

    const handler = latestInstance!.options.handler as (resp: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    }) => Promise<void>;

    const handlerPromise = handler({
      razorpay_order_id: 'order_rzp_test_123',
      razorpay_payment_id: 'pay_rzp_test_456',
      razorpay_signature: 'sig_valid_789',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/checkout/razorpay/verify',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({
          orderId: 'ord_local_123',
          razorpayOrderId: 'order_rzp_test_123',
          razorpayPaymentId: 'pay_rzp_test_456',
          razorpaySignature: 'sig_valid_789',
        }),
      }),
    );
    expect(onVerified).not.toHaveBeenCalled();
    expect(cartCleared).toBe(false);

    resolveVerify(
      new Response(JSON.stringify({ order: { id: 'ord_local_123' }, paymentStatus: 'PAID' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await handlerPromise;

    expect(onVerified).toHaveBeenCalledTimes(1);
    expect(onVerified).toHaveBeenCalledWith({ id: 'ord_local_123' });
    expect(cartCleared).toBe(true);
    expect(navigatedRoutes).toEqual(['/order-confirmation/ord_local_123']);
  });

  it('ignores duplicate success callbacks after the first settlement', async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ order: { id: 'ord_local_123' }, paymentStatus: 'PAID' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const onVerified = vi.fn();
    await launchRazorpayCheckoutModal({
      session: createSession(),
      prefill: {},
      onVerified,
      onPending: vi.fn(),
      onFailed: vi.fn(),
      onCancelled: vi.fn(),
    });

    const handler = latestInstance!.options.handler as (resp: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    }) => Promise<void>;

    await handler({
      razorpay_order_id: 'order_rzp_test_123',
      razorpay_payment_id: 'pay_rzp_test_456',
      razorpay_signature: 'sig_valid_789',
    });
    await handler({
      razorpay_order_id: 'order_rzp_test_123',
      razorpay_payment_id: 'pay_rzp_test_456',
      razorpay_signature: 'sig_valid_789',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(onVerified).toHaveBeenCalledTimes(1);
  });

  it('keeps cart intact and calls onFailed when verify rejects signature', async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ error: 'Payment signature verification failed.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const onVerified = vi.fn();
    const onFailed = vi.fn();

    await launchRazorpayCheckoutModal({
      session: createSession(),
      prefill: {},
      onVerified,
      onPending: vi.fn(),
      onFailed,
      onCancelled: vi.fn(),
    });

    const handler = latestInstance!.options.handler as (resp: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    }) => Promise<void>;

    await handler({
      razorpay_order_id: 'order_rzp_test_123',
      razorpay_payment_id: 'pay_rzp_test_456',
      razorpay_signature: 'tampered',
    });

    expect(onVerified).not.toHaveBeenCalled();
    expect(onFailed).toHaveBeenCalledWith('Payment signature verification failed.');
  });

  it('calls onPending when verification suffers network interruption or returns 202 PENDING', async () => {
    fetchSpy.mockRejectedValueOnce(new Error('Network offline'));

    const onVerified = vi.fn();
    const onPending = vi.fn();

    await launchRazorpayCheckoutModal({
      session: createSession(),
      prefill: {},
      onVerified,
      onPending,
      onFailed: vi.fn(),
      onCancelled: vi.fn(),
    });

    const handler = latestInstance!.options.handler as (resp: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    }) => Promise<void>;

    await handler({
      razorpay_order_id: 'order_rzp_test_123',
      razorpay_payment_id: 'pay_rzp_test_456',
      razorpay_signature: 'sig_valid_789',
    });

    expect(onVerified).not.toHaveBeenCalled();
    expect(onPending).toHaveBeenCalledTimes(1);
  });

  it('handles payment.failed and modal.ondismiss cleanly', async () => {
    const onFailed = vi.fn();
    const onCancelled = vi.fn();
    const onVerified = vi.fn();

    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Bank declined', paymentStatus: 'FAILED' }), {
        status: 402,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await launchRazorpayCheckoutModal({
      session: createSession(),
      prefill: {},
      onVerified,
      onPending: vi.fn(),
      onFailed,
      onCancelled,
    });

    await latestInstance!.emitEvent('payment.failed', {
      error: {
        description: 'Card declined by issuer',
        metadata: { order_id: 'order_rzp_test_123', payment_id: 'pay_fail_1' },
      },
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/checkout/razorpay/failure',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(onFailed).toHaveBeenCalledWith(
      'Card declined by issuer. Razorpay confirmed that the payment failed.',
    );
    expect(onVerified).not.toHaveBeenCalled();

    // Fresh modal instance for customer dismissal
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ paymentStatus: 'CANCELLED' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await launchRazorpayCheckoutModal({
      session: createSession(),
      prefill: {},
      onVerified,
      onPending: vi.fn(),
      onFailed,
      onCancelled,
    });

    const ondismiss = (latestInstance!.options.modal as { ondismiss: () => Promise<void> }).ondismiss;
    await ondismiss();

    expect(onCancelled).toHaveBeenCalledTimes(1);
    expect(onVerified).not.toHaveBeenCalled();
  });
});

describe('getRazorpayOrderBannerState (OrderConfirmationPage state)', () => {
  it('shows confirmation/reconcile UI without retry for CAPTURED-but-pending orders', () => {
    const state = getRazorpayOrderBannerState({
      status: 'ORDER_PLACED',
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PENDING',
      payments: [
        {
          id: 'pay_rec_1',
          method: 'RAZORPAY',
          status: 'CAPTURED',
          amount: 469,
          currency: 'INR',
          razorpayOrderId: 'order_123',
          failureReason: 'Razorpay confirmed capture; order finalization requires reconciliation.',
          stockReservedAt: null,
          createdAt: new Date().toISOString(),
        },
      ],
    });

    expect(state.mode).toBe('CAPTURED_PENDING');
    expect(state.heading).toBe('Payment received — confirming your order');
    expect(state.allowRetry).toBe(false);
    expect(state.allowReconcile).toBe(true);
    expect(state.shouldAutoRefresh).toBe(true);
  });

  it('shows stock-shortage guidance without retry when CAPTURED order hit insufficient stock', () => {
    const state = getRazorpayOrderBannerState({
      status: 'ORDER_PLACED',
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PENDING',
      payments: [
        {
          id: 'pay_rec_2',
          method: 'RAZORPAY',
          status: 'CAPTURED',
          amount: 469,
          currency: 'INR',
          razorpayOrderId: 'order_456',
          failureReason:
            'Razorpay confirmed capture, but stock is currently insufficient; replenish stock and reconcile.',
          stockReservedAt: null,
          createdAt: new Date().toISOString(),
        },
      ],
    });

    expect(state.mode).toBe('CAPTURED_PENDING');
    expect(state.allowRetry).toBe(false);
    expect(state.description).toContain('stock allocation');
  });

  it('disallows retry when AUTHORIZED or CAPTURE_PENDING and allows retry only for INITIATED/FAILED', () => {
    const authorizedState = getRazorpayOrderBannerState({
      status: 'ORDER_PLACED',
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PENDING',
      payments: [
        {
          id: 'pay_rec_3',
          method: 'RAZORPAY',
          status: 'AUTHORIZED',
          amount: 469,
          currency: 'INR',
          razorpayOrderId: 'order_789',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    expect(authorizedState.mode).toBe('CAPTURE_IN_FLIGHT');
    expect(authorizedState.allowRetry).toBe(false);
    expect(authorizedState.allowReconcile).toBe(true);

    const initiatedState = getRazorpayOrderBannerState({
      status: 'ORDER_PLACED',
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PENDING',
      payments: [
        {
          id: 'pay_rec_4',
          method: 'RAZORPAY',
          status: 'INITIATED',
          amount: 469,
          currency: 'INR',
          razorpayOrderId: 'order_000',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    expect(initiatedState.mode).toBe('RETRY_ALLOWED');
    expect(initiatedState.allowRetry).toBe(true);
    expect(initiatedState.description).toBe(
      'Stock has not been reserved yet. Retry Razorpay payment to confirm this order.',
    );

    const paidState = getRazorpayOrderBannerState({
      status: 'CONFIRMED',
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PAID',
      payments: [],
    });
    expect(paidState.mode).toBe('NONE');
    expect(paidState.shouldAutoRefresh).toBe(false);
  });
});

describe('OrderConfirmationPage polling timeout & reconciliation error display', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow,
    });
  });

  it('reaches polling timeout despite repeated order refreshes and stops on terminal state or new orderId', () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.fn((...args: Parameters<typeof globalThis.setInterval>) =>
      globalThis.setInterval(...args),
    );
    const clearIntervalSpy = vi.fn((...args: Parameters<typeof globalThis.clearInterval>) =>
      globalThis.clearInterval(...args),
    );
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        setInterval: setIntervalSpy,
        clearInterval: clearIntervalSpy,
      },
    });

    const pollCountRef: { current: { orderId: string | null; count: number } } = {
      current: { orderId: null, count: 0 },
    };

    const refreshedOrderPayloads = Array.from({ length: MAX_RAZORPAY_STATUS_POLLS + 3 }, (_, idx) => ({
      id: 'ord_poll_1',
      status: 'ORDER_PLACED',
      paymentMethod: 'RAZORPAY',
      paymentStatus: 'PENDING',
      refreshedAt: idx,
    }));

    const onPoll = vi.fn(() => {
      // Simulate repeated setOrder() producing brand-new order objects with identical id and PENDING status
      const nextOrder = refreshedOrderPayloads[onPoll.mock.calls.length - 1];
      const nextBanner = getRazorpayOrderBannerState({ ...nextOrder, payments: [] });
      expect(nextBanner.shouldAutoRefresh).toBe(true);
    });

    const stopPolling = attachRazorpayStatusPolling({
      orderId: 'ord_poll_1',
      shouldAutoRefresh: true,
      pollCountRef,
      onPoll,
    });
    expect(stopPolling).toBeTypeOf('function');
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    // Advance well past MAX_RAZORPAY_STATUS_POLLS intervals (e.g., 25 ticks = 100s)
    vi.advanceTimersByTime(RAZORPAY_STATUS_POLL_INTERVAL_MS * (MAX_RAZORPAY_STATUS_POLLS + 10));
    expect(onPoll).toHaveBeenCalledTimes(MAX_RAZORPAY_STATUS_POLLS);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(pollCountRef.current).toEqual({
      orderId: 'ord_poll_1',
      count: MAX_RAZORPAY_STATUS_POLLS,
    });

    // Re-attaching with the same still-pending orderId must not reset counter or create another interval
    const reattached = attachRazorpayStatusPolling({
      orderId: 'ord_poll_1',
      shouldAutoRefresh: true,
      pollCountRef,
      onPoll,
    });
    expect(reattached).toBeUndefined();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(RAZORPAY_STATUS_POLL_INTERVAL_MS * 5);
    expect(onPoll).toHaveBeenCalledTimes(MAX_RAZORPAY_STATUS_POLLS);

    // Terminal state does not start polling
    const stoppedTerminal = attachRazorpayStatusPolling({
      orderId: 'ord_poll_terminal',
      shouldAutoRefresh: false,
      pollCountRef,
      onPoll,
    });
    expect(stoppedTerminal).toBeUndefined();

    // Changing orderId resets poll counter and stops immediately when cleaned up on terminal state
    const onPollSecondOrder = vi.fn();
    const stopSecondOrder = attachRazorpayStatusPolling({
      orderId: 'ord_poll_2',
      shouldAutoRefresh: true,
      pollCountRef,
      onPoll: onPollSecondOrder,
    });
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(RAZORPAY_STATUS_POLL_INTERVAL_MS * 2);
    expect(onPollSecondOrder).toHaveBeenCalledTimes(2);
    stopSecondOrder?.();
    vi.advanceTimersByTime(RAZORPAY_STATUS_POLL_INTERVAL_MS * 5);
    expect(onPollSecondOrder).toHaveBeenCalledTimes(2);
    stopPolling?.();
  });

  it('displays data.error on 4xx/5xx/invalid-JSON reconciliation responses instead of generic pending copy', async () => {
    expect(
      resolveReconcileOutcome(false, {
        error: 'No recoverable Razorpay payment attempt was found for this order.',
      }),
    ).toEqual({
      clearCart: false,
      feedback: 'No recoverable Razorpay payment attempt was found for this order.',
      isError: true,
    });

    expect(
      resolveReconcileOutcome(false, {
        error: 'Checkout processing failed.',
      }),
    ).toEqual({
      clearCart: false,
      feedback: 'Checkout processing failed.',
      isError: true,
    });

    expect(resolveReconcileOutcome(false, {})).toEqual({
      clearCart: false,
      feedback: 'Unable to verify Razorpay payment status.',
      isError: true,
    });

    expect(
      resolveReconcileOutcome(false, {
        paymentStatus: 'FAILED',
        error: 'Razorpay confirmed that the payment failed.',
      }),
    ).toEqual({
      clearCart: false,
      feedback: 'Razorpay confirmed that the payment failed.',
      isError: true,
    });

    expect(resolveReconcileOutcome(true, { paymentStatus: 'PAID' })).toEqual({
      clearCart: true,
      feedback: 'Payment verified! Order confirmed and stock reserved.',
      isError: false,
    });

    const mockFetch4xx = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: 'Cancelled orders cannot be finalized.' }),
    }) as unknown as typeof fetch;
    expect(await requestRazorpayReconciliation('ord_1', mockFetch4xx)).toEqual({
      clearCart: false,
      feedback: 'Cancelled orders cannot be finalized.',
      isError: true,
    });

    const mockFetch5xx = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'Checkout processing failed.' }),
    }) as unknown as typeof fetch;
    expect(await requestRazorpayReconciliation('ord_1', mockFetch5xx)).toEqual({
      clearCart: false,
      feedback: 'Checkout processing failed.',
      isError: true,
    });

    const mockFetchInvalidJson = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    }) as unknown as typeof fetch;
    expect(await requestRazorpayReconciliation('ord_1', mockFetchInvalidJson)).toEqual({
      clearCart: false,
      feedback: 'Unable to verify Razorpay payment status.',
      isError: true,
    });
  });
});
