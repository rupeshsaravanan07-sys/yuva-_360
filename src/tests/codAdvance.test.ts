import { describe, expect, it } from 'vitest';
import {
  COD_ADVANCE_PERCENTAGE,
  calculateCodAdvanceBreakdown,
  canSubmitCheckoutOrder,
  formatCodINR,
  resolvePaymentMethodSelection,
} from '../utils/codAdvance';

describe('COD 30% Advance Requirement helpers', () => {
  it('calculates exact 30% advance and 70% balance from whole and fractional totals', () => {
    expect(COD_ADVANCE_PERCENTAGE).toBe(30);

    expect(calculateCodAdvanceBreakdown(3580)).toEqual({
      percentage: 30,
      totalAmount: 3580,
      advanceAmount: 1074,
      remainingAmount: 2506,
    });

    // Avoid floating-point drift on 2049 * 0.3 (= 614.70, not 614.6999999999999)
    expect(calculateCodAdvanceBreakdown(2049)).toEqual({
      percentage: 30,
      totalAmount: 2049,
      advanceAmount: 614.7,
      remainingAmount: 1434.3,
    });
  });

  it('recalculates advance dynamically whenever cart quantity or order total changes', () => {
    const qtyOne = calculateCodAdvanceBreakdown(1500);
    const qtyTwoAfterDiscountAndShipping = calculateCodAdvanceBreakdown(2849);

    expect(qtyOne.advanceAmount).toBe(450);
    expect(qtyTwoAfterDiscountAndShipping.advanceAmount).toBe(854.7);
    expect(formatCodINR(qtyOne.advanceAmount)).toBe('₹450');
    expect(formatCodINR(qtyTwoAfterDiscountAndShipping.advanceAmount)).toBe('₹854.70');
  });

  it('requires ticking the acknowledgement checkbox before confirming COD, while Razorpay does not require it', () => {
    // Unchecked COD must remain blocked
    expect(
      canSubmitCheckoutOrder({
        submitting: false,
        hasQuote: true,
        paymentMethod: 'COD',
        razorpayConfigured: true,
        codConfigLoaded: true,
        codEnabled: true,
        codEligible: true,
        codAdvanceAcknowledged: false,
      }),
    ).toBe(false);

    // Checked COD can proceed when admin COD & PIN eligibility are enabled
    expect(
      canSubmitCheckoutOrder({
        submitting: false,
        hasQuote: true,
        paymentMethod: 'COD',
        razorpayConfigured: true,
        codConfigLoaded: true,
        codEnabled: true,
        codEligible: true,
        codAdvanceAcknowledged: true,
      }),
    ).toBe(true);

    // Disabled admin COD blocks submission even if acknowledged
    expect(
      canSubmitCheckoutOrder({
        submitting: false,
        hasQuote: true,
        paymentMethod: 'COD',
        razorpayConfigured: true,
        codConfigLoaded: true,
        codEnabled: false,
        codEligible: false,
        codAdvanceAcknowledged: true,
      }),
    ).toBe(false);

    // Razorpay checkout does not require COD acknowledgement
    expect(
      canSubmitCheckoutOrder({
        submitting: false,
        hasQuote: true,
        paymentMethod: 'RAZORPAY',
        razorpayConfigured: true,
        codConfigLoaded: true,
        codEnabled: true,
        codEligible: true,
        codAdvanceAcknowledged: false,
      }),
    ).toBe(true);
  });

  it('resets COD acknowledgement when switching to Razorpay and back to COD', () => {
    const toRazorpay = resolvePaymentMethodSelection('RAZORPAY');
    expect(toRazorpay).toEqual({
      paymentMethod: 'RAZORPAY',
      codAdvanceAcknowledged: false,
    });

    const backToCod = resolvePaymentMethodSelection('COD');
    expect(backToCod).toEqual({
      paymentMethod: 'COD',
      codAdvanceAcknowledged: false,
    });
  });
});
