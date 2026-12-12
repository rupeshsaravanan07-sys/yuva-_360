export const COD_ADVANCE_PERCENTAGE = 30;

export interface CodAdvanceBreakdown {
  percentage: number;
  totalAmount: number;
  advanceAmount: number;
  remainingAmount: number;
}

/**
 * Computes exact 30% COD advance and 70% delivery balance from the final INR total
 * using integer-paise arithmetic to avoid floating-point rounding drift.
 */
export function calculateCodAdvanceBreakdown(totalAmount: number): CodAdvanceBreakdown {
  const safeTotal = Number.isFinite(totalAmount) && totalAmount > 0 ? totalAmount : 0;
  const totalPaise = Math.round(safeTotal * 100);
  const advancePaise = Math.round(totalPaise * 0.3);
  const remainingPaise = Math.max(0, totalPaise - advancePaise);

  return {
    percentage: COD_ADVANCE_PERCENTAGE,
    totalAmount: totalPaise / 100,
    advanceAmount: advancePaise / 100,
    remainingAmount: remainingPaise / 100,
  };
}

/**
 * Formats an INR amount cleanly: omits decimals for whole rupees and keeps
 * two decimals when paise are present (e.g. exact 30% values like ₹614.70).
 */
export function formatCodINR(amount: number): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const paise = Math.round(safeAmount * 100);
  const hasFraction = paise % 100 !== 0;

  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: hasFraction ? 2 : 0,
  }).format(paise / 100);
}

/**
 * Resets COD-specific acknowledgement when switching payment methods so
 * switching back to COD always requires fresh confirmation.
 */
export function resolvePaymentMethodSelection(
  nextMethod: 'RAZORPAY' | 'COD',
): { paymentMethod: 'RAZORPAY' | 'COD'; codAdvanceAcknowledged: boolean } {
  return {
    paymentMethod: nextMethod,
    codAdvanceAcknowledged: false,
  };
}

export function canSubmitCheckoutOrder(params: {
  submitting: boolean;
  hasQuote: boolean;
  paymentMethod: 'RAZORPAY' | 'COD';
  razorpayConfigured: boolean;
  codConfigLoaded: boolean;
  codEnabled: boolean;
  codEligible: boolean;
  codAdvanceAcknowledged: boolean;
}): boolean {
  if (params.submitting || !params.hasQuote) {
    return false;
  }
  if (params.paymentMethod === 'RAZORPAY') {
    return params.razorpayConfigured;
  }
  return (
    params.codConfigLoaded &&
    params.codEnabled &&
    params.codEligible &&
    params.codAdvanceAcknowledged
  );
}
