import React, { useState } from 'react';
import { MapPin, Truck, CheckCircle2, AlertTriangle, Calendar } from 'lucide-react';
import { checkTamilNaduPin, PinLookupResult } from '../data/pincodes';
import { formatINR } from '../utils/format';

interface PinCodeCheckerProps {
  onPinResolved?: (result: PinLookupResult) => void;
  compact?: boolean;
}

const QUICK_TEST_PINS = [
  { label: 'Chennai 600001', pin: '600001' },
  { label: 'Coimbatore 641001', pin: '641001' },
  { label: 'Madurai 625001', pin: '625001' },
];

export const PinCodeChecker: React.FC<PinCodeCheckerProps> = ({
  onPinResolved,
  compact = false,
}) => {
  const [pin, setPin] = useState('');
  const [result, setResult] = useState<PinLookupResult | null>(null);

  const runCheck = async (targetPin: string) => {
    const clean = targetPin.replace(/\D/g, '').slice(0, 6);
    setPin(clean);
    if (!/^\d{6}$/.test(clean)) {
      const invalid = checkTamilNaduPin(clean);
      setResult(invalid);
      onPinResolved?.(invalid);
      return;
    }

    try {
      const res = await fetch(`/api/pincodes/${clean}`);
      const data = await res.json();
      if (data && typeof data.status === 'string') {
        const mapped: PinLookupResult =
          data.status === 'serviceable'
            ? {
                status: 'serviceable',
                rate: data.rate,
                estimatedWindowLabel: data.estimatedWindowLabel,
                isExactMatch: true,
              }
            : {
                status: data.status,
                message: data.message || 'PIN code check failed.',
              };
        setResult(mapped);
        onPinResolved?.(mapped);
        return;
      }
    } catch {
      // Fallback to local lookup if API server is offline
    }

    const fallback = checkTamilNaduPin(clean);
    setResult(fallback);
    onPinResolved?.(fallback);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runCheck(pin);
  };

  return (
    <div
      className={`rounded-2xl border border-white/10 bg-[#0d0d13] ${
        compact ? 'p-4' : 'p-5'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MapPin className="h-4 w-4 text-[#C8FF00]" />
          <span className="text-xs font-semibold tracking-wider text-white uppercase">
            Tamil Nadu Direct Delivery Check
          </span>
        </div>
        <span className="font-mono-label text-[10px] tracking-widest text-zinc-500 uppercase">
          TN Only
        </span>
      </div>

      <form onSubmit={handleSubmit} className="mt-3 flex gap-2">
        <input
          type="text"
          inputMode="numeric"
          maxLength={6}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder="TN 6-digit PIN (e.g. 600001)"
          aria-label="Tamil Nadu 6-digit PIN code"
          className="w-full rounded-full border border-white/15 bg-black/50 px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
        />
        <button
          type="submit"
          className="shrink-0 rounded-full bg-white px-5 py-2.5 text-xs font-bold tracking-wider text-black uppercase transition hover:bg-[#C8FF00]"
        >
          Check
        </button>
      </form>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-zinc-500">Sample PINs:</span>
        {QUICK_TEST_PINS.map((q) => (
          <button
            key={q.pin}
            type="button"
            onClick={() => runCheck(q.pin)}
            className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] text-zinc-300 transition hover:border-[#C8FF00]/50 hover:text-[#C8FF00]"
          >
            {q.label}
          </button>
        ))}
      </div>

      {result && (
        <div className="mt-4">
          {result.status === 'serviceable' ? (
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3.5 text-xs">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <div className="flex-1 space-y-1">
                  <p className="font-semibold text-emerald-200">
                    Serviceable: {result.rate.district} ({result.rate.pincode})
                  </p>
                  <p className="text-zinc-300">
                    Tamil Nadu Delivery Charge:{' '}
                    <strong className="text-white">
                      {formatINR(result.rate.deliveryCharge)}
                    </strong>{' '}
                    · {result.rate.codAvailable ? 'COD & Online Eligible' : 'Online Payment Only'}
                  </p>
                  <p className="inline-flex items-center gap-1.5 text-zinc-300">
                    <Calendar className="h-3.5 w-3.5 text-[#C8FF00]" />
                    Est. Delivery: <strong className="text-white">{result.estimatedWindowLabel}</strong>
                  </p>
                </div>
                <Truck className="h-4 w-4 shrink-0 text-emerald-400" />
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{result.message}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
