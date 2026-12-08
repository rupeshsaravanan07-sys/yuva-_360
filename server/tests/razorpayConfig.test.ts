import { describe, expect, it } from 'vitest';
import {
  resolveRazorpayModeConfiguration,
  selectRazorpayWebhookSecret,
} from '../src/config/razorpayConfig';

describe('Razorpay mode configuration', () => {
  it('defaults to Test Mode when no mode is supplied', () => {
    expect(resolveRazorpayModeConfiguration(undefined, 'rzp_test_public', 'test-secret')).toEqual({
      mode: 'test',
      configured: true,
    });
  });

  it('accepts credentials only when their prefix matches the selected mode', () => {
    expect(resolveRazorpayModeConfiguration('test', 'rzp_test_public', 'test-secret').configured)
      .toBe(true);
    expect(resolveRazorpayModeConfiguration('live', 'rzp_live_public', 'live-secret').configured)
      .toBe(true);
    expect(resolveRazorpayModeConfiguration('live', 'rzp_test_public', 'test-secret').configured)
      .toBe(false);
    expect(resolveRazorpayModeConfiguration('test', 'rzp_live_public', 'live-secret').configured)
      .toBe(false);
  });

  it('fails closed on invalid mode or missing credentials', () => {
    expect(resolveRazorpayModeConfiguration('sandbox', 'rzp_test_public', 'test-secret')).toEqual({
      mode: null,
      configured: false,
    });
    expect(resolveRazorpayModeConfiguration('live', 'rzp_live_public', '')).toEqual({
      mode: 'live',
      configured: false,
    });
    expect(resolveRazorpayModeConfiguration('test', '', 'test-secret').configured).toBe(false);
  });

  it('selects separate webhook secrets by mode and fails closed on invalid mode', () => {
    expect(selectRazorpayWebhookSecret('test', 'test-webhook', 'live-webhook', 'legacy'))
      .toBe('test-webhook');
    expect(selectRazorpayWebhookSecret('live', 'test-webhook', 'live-webhook', 'legacy'))
      .toBe('live-webhook');
    expect(selectRazorpayWebhookSecret('test', '', 'live-webhook', 'legacy')).toBe('');
    expect(selectRazorpayWebhookSecret('live', '', '', 'legacy')).toBe('legacy');
    expect(selectRazorpayWebhookSecret(null, 'test-webhook', 'live-webhook', 'legacy')).toBe('');
  });
});
