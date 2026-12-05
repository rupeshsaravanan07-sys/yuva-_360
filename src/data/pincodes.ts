import { PinCodeRate } from '../types/store';

/**
 * PHASE 1 SAMPLE DATA — Tamil Nadu Delivery PIN Code Rates
 * Delivery coverage is strictly limited to Tamil Nadu (6xxxxx PIN range) via our own delivery fleet.
 * In Phase 2+, this lookup will query the `delivery_pin_code_rates` database table.
 */
export const SAMPLE_TN_PINCODES: PinCodeRate[] = [
  {
    pincode: '600001',
    district: 'Chennai',
    area: 'Parrys / Central Chennai',
    state: 'Tamil Nadu',
    deliveryCharge: 49,
    estimatedDaysMin: 1,
    estimatedDaysMax: 2,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '600040',
    district: 'Chennai',
    area: 'Anna Nagar',
    state: 'Tamil Nadu',
    deliveryCharge: 49,
    estimatedDaysMin: 1,
    estimatedDaysMax: 2,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '641001',
    district: 'Coimbatore',
    area: 'Town Hall / RS Puram',
    state: 'Tamil Nadu',
    deliveryCharge: 69,
    estimatedDaysMin: 2,
    estimatedDaysMax: 3,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '625001',
    district: 'Madurai',
    area: 'Madurai Main',
    state: 'Tamil Nadu',
    deliveryCharge: 79,
    estimatedDaysMin: 2,
    estimatedDaysMax: 3,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '620001',
    district: 'Tiruchirappalli',
    area: 'Trichy Cantt',
    state: 'Tamil Nadu',
    deliveryCharge: 79,
    estimatedDaysMin: 2,
    estimatedDaysMax: 4,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '636001',
    district: 'Salem',
    area: 'Salem Junction',
    state: 'Tamil Nadu',
    deliveryCharge: 79,
    estimatedDaysMin: 2,
    estimatedDaysMax: 4,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '627001',
    district: 'Tirunelveli',
    area: 'Palayamkottai',
    state: 'Tamil Nadu',
    deliveryCharge: 99,
    estimatedDaysMin: 3,
    estimatedDaysMax: 4,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '632001',
    district: 'Vellore',
    area: 'Vellore Fort',
    state: 'Tamil Nadu',
    deliveryCharge: 69,
    estimatedDaysMin: 2,
    estimatedDaysMax: 3,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '638001',
    district: 'Erode',
    area: 'Erode Central',
    state: 'Tamil Nadu',
    deliveryCharge: 79,
    estimatedDaysMin: 2,
    estimatedDaysMax: 4,
    codAvailable: true,
    serviceable: true,
  },
  {
    pincode: '613001',
    district: 'Thanjavur',
    area: 'Thanjavur Palace Zone',
    state: 'Tamil Nadu',
    deliveryCharge: 89,
    estimatedDaysMin: 3,
    estimatedDaysMax: 4,
    codAvailable: false,
    serviceable: true,
  },
];

export type PinLookupResult =
  | {
      status: 'serviceable';
      rate: PinCodeRate;
      estimatedWindowLabel: string;
      isExactMatch: boolean;
    }
  | {
      status: 'outside-tn' | 'unserviceable' | 'invalid';
      message: string;
    };

function formatEstimateWindow(minDays: number, maxDays: number): string {
  const now = new Date();
  const minDate = new Date(now);
  minDate.setDate(now.getDate() + minDays);
  const maxDate = new Date(now);
  maxDate.setDate(now.getDate() + maxDays);
  const fmt = (d: Date) =>
    d.toLocaleDateString('en-IN', { weekday: 'short', month: 'short', day: 'numeric' });
  return `${fmt(minDate)} – ${fmt(maxDate)}`;
}

export function checkTamilNaduPin(rawPin: string): PinLookupResult {
  const pin = rawPin.trim();
  if (!/^\d{6}$/.test(pin)) {
    return { status: 'invalid', message: 'Enter a valid 6-digit PIN code.' };
  }

  // Tamil Nadu PIN codes span 600001–643253
  const num = Number(pin);
  if (num < 600001 || num > 643253) {
    return {
      status: 'outside-tn',
      message: 'Currently we deliver exclusively within Tamil Nadu (PIN 600001–643253).',
    };
  }

  const exact = SAMPLE_TN_PINCODES.find((p) => p.pincode === pin);
  if (exact) {
    if (!exact.serviceable) {
      return {
        status: 'unserviceable',
        message: `Delivery to ${exact.district} (${pin}) is temporarily paused.`,
      };
    }
    return {
      status: 'serviceable',
      rate: exact,
      estimatedWindowLabel: formatEstimateWindow(exact.estimatedDaysMin, exact.estimatedDaysMax),
      isExactMatch: true,
    };
  }

  // Regional Tamil Nadu zone fallback for Phase 1 UI preview
  const prefix = Number(pin.slice(0, 2));
  const district =
    prefix === 60
      ? 'Chennai / Chengalpattu Metro'
      : prefix === 61
        ? 'Cauvery Delta Zone'
        : prefix === 62
          ? 'South Tamil Nadu Zone'
          : prefix === 63
            ? 'Central / North Tamil Nadu'
            : 'Western Tamil Nadu Zone';
  const deliveryCharge = prefix === 60 ? 59 : prefix === 64 || prefix === 63 ? 79 : 89;
  const minD = prefix === 60 ? 1 : 2;
  const maxD = prefix === 60 ? 3 : 4;

  return {
    status: 'serviceable',
    rate: {
      pincode: pin,
      district,
      area: 'Tamil Nadu Own-Fleet Route (Sample Estimate)',
      state: 'Tamil Nadu',
      deliveryCharge,
      estimatedDaysMin: minD,
      estimatedDaysMax: maxD,
      codAvailable: true,
      serviceable: true,
    },
    estimatedWindowLabel: formatEstimateWindow(minD, maxD),
    isExactMatch: false,
  };
}
