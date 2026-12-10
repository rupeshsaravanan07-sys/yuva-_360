import { describe, expect, it, vi } from 'vitest';
import {
  classifyOrderForStoreOverview,
  logUnclassifiedAdminMetricOrders,
  partitionOrdersForAdminMetrics,
} from '../src/services/adminDashboardFilter';

describe('Admin dashboard & reports order mode filter', () => {
  it('includes Razorpay Live orders including the ₹2 Live order and regardless of amount/date', () => {
    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-20261210-69CB8B',
        paymentMethod: 'RAZORPAY',
        payments: [{ method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: 'live' }],
      }),
    ).toBe('INCLUDE');

    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-FUTURE-LIVE',
        paymentMethod: 'RAZORPAY',
        payments: [{ method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: ' LIVE ' }],
      }),
    ).toBe('INCLUDE');
  });

  it('excludes confirmed Razorpay Test orders regardless of payment status', () => {
    for (const status of ['CAPTURED', 'INITIATED', 'FAILED', 'CANCELLED']) {
      expect(
        classifyOrderForStoreOverview({
          orderNumber: `ORD-TEST-${status}`,
          paymentMethod: 'RAZORPAY',
          payments: [{ method: 'RAZORPAY', status, razorpayMode: 'test' }],
        }),
      ).toBe('EXCLUDE_TEST');
    }
  });

  it('includes COD orders even when Payment.razorpayMode is "test" from the DB default', () => {
    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-COD-1',
        paymentMethod: 'COD',
        payments: [{ method: 'COD', status: 'PENDING_COLLECTION', razorpayMode: 'test' }],
      }),
    ).toBe('INCLUDE');

    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-COD-NO-PAYMENT',
        paymentMethod: 'COD',
        payments: [],
      }),
    ).toBe('INCLUDE');
  });

  it('handles multiple Razorpay payment attempts consistently and treats conflicting modes as UNKNOWN', () => {
    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-MULTI-TEST',
        paymentMethod: 'RAZORPAY',
        payments: [
          { method: 'RAZORPAY', status: 'FAILED', razorpayMode: 'test' },
          { method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: 'test' },
        ],
      }),
    ).toBe('EXCLUDE_TEST');

    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-MULTI-LIVE',
        paymentMethod: 'RAZORPAY',
        payments: [
          { method: 'RAZORPAY', status: 'CANCELLED', razorpayMode: 'live' },
          { method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: 'live' },
        ],
      }),
    ).toBe('INCLUDE');

    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-CONFLICT',
        paymentMethod: 'RAZORPAY',
        payments: [
          { method: 'RAZORPAY', status: 'FAILED', razorpayMode: 'test' },
          { method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: 'live' },
        ],
      }),
    ).toBe('UNKNOWN');
  });

  it('classifies missing payment rows, empty/invalid razorpayMode, or missing paymentMethod as UNKNOWN', () => {
    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-MISSING-PAYMENTS',
        paymentMethod: 'RAZORPAY',
        payments: [],
      }),
    ).toBe('UNKNOWN');

    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-NO-PAYMENTS-PROP',
        paymentMethod: 'RAZORPAY',
      }),
    ).toBe('UNKNOWN');

    for (const badMode of [null, undefined, '', 'staging', 'sandbox']) {
      expect(
        classifyOrderForStoreOverview({
          orderNumber: 'ORD-BAD-MODE',
          paymentMethod: 'RAZORPAY',
          payments: [{ method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: badMode }],
        }),
      ).toBe('UNKNOWN');
    }

    expect(
      classifyOrderForStoreOverview({
        orderNumber: 'ORD-NO-METHOD',
        paymentMethod: '',
        payments: [{ method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: 'live' }],
      }),
    ).toBe('UNKNOWN');
  });

  it('partitions mixed orders into included, excludedTestOrders, and unclassifiedOrders without conflating UNKNOWN', () => {
    const orders = [
      {
        orderNumber: 'ORD-LIVE-2RS',
        paymentMethod: 'RAZORPAY',
        payments: [{ method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: 'live' }],
      },
      {
        orderNumber: 'ORD-COD-50RS',
        paymentMethod: 'COD',
        payments: [{ method: 'COD', status: 'PENDING_COLLECTION', razorpayMode: 'test' }],
      },
      {
        orderNumber: 'ORD-TEST-2069RS',
        paymentMethod: 'RAZORPAY',
        payments: [{ method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: 'test' }],
      },
      {
        orderNumber: 'ORD-UNKNOWN',
        paymentMethod: 'RAZORPAY',
        payments: [{ method: 'RAZORPAY', status: 'CAPTURED', razorpayMode: '' }],
      },
    ];

    const result = partitionOrdersForAdminMetrics(orders);
    expect(result.included.map((o) => o.orderNumber)).toEqual(['ORD-LIVE-2RS', 'ORD-COD-50RS']);
    expect(result.excludedTestOrders.map((o) => o.orderNumber)).toEqual(['ORD-TEST-2069RS']);
    expect(result.unclassifiedOrders.map((o) => o.orderNumber)).toEqual(['ORD-UNKNOWN']);
  });

  it('logs a warning only when unclassified orders exist', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      logUnclassifiedAdminMetricOrders('dashboard', []);
      expect(warnSpy).not.toHaveBeenCalled();

      logUnclassifiedAdminMetricOrders('dashboard', [
        { orderNumber: 'ORD-UNK-1', paymentMethod: 'RAZORPAY', payments: [] },
      ]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain('ORD-UNK-1');
    } finally {
      warnSpy.mockRestore();
    }
  });
});
