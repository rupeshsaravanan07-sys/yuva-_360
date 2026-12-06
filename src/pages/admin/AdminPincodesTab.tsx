import React, { useEffect, useState } from 'react';
import { Check, Pencil, Save, Trash2, X } from 'lucide-react';

export interface PinRateRow {
  pincode: string;
  district: string;
  area: string;
  deliveryCharge: number;
  estimatedDaysMin: number;
  estimatedDaysMax: number;
  codAvailable: boolean;
  serviceable: boolean;
}

interface AdminPincodesTabProps {
  pincodes: PinRateRow[];
  onRefresh: () => Promise<void>;
}

interface RowDraft {
  district: string;
  area: string;
  deliveryCharge: string;
  estimatedDaysMin: string;
  estimatedDaysMax: string;
  codAvailable: boolean;
  serviceable: boolean;
}

function toDraft(row: PinRateRow): RowDraft {
  return {
    district: row.district,
    area: row.area,
    deliveryCharge: String(row.deliveryCharge),
    estimatedDaysMin: String(row.estimatedDaysMin),
    estimatedDaysMax: String(row.estimatedDaysMax),
    codAvailable: row.codAvailable,
    serviceable: row.serviceable,
  };
}

/**
 * Editable Tamil Nadu PIN Code delivery charge & COD availability manager.
 * Persists all single-row and bulk changes directly to `DeliveryPincodeRate`.
 */
export const AdminPincodesTab: React.FC<AdminPincodesTabProps> = ({ pincodes, onRefresh }) => {
  // Add form state
  const [pinCode, setPinCode] = useState('');
  const [pinDistrict, setPinDistrict] = useState('');
  const [pinArea, setPinArea] = useState('');
  const [pinCharge, setPinCharge] = useState('59');
  const [pinDaysMin, setPinDaysMin] = useState('1');
  const [pinDaysMax, setPinDaysMax] = useState('3');
  const [pinCodAvailable, setPinCodAvailable] = useState<'yes' | 'no'>('yes');
  const [pinServiceable, setPinServiceable] = useState<'yes' | 'no'>('yes');

  // Filter state
  const [pinSearch, setPinSearch] = useState('');
  const [codFilter, setCodFilter] = useState<'all' | 'yes' | 'no'>('all');

  // Inline row edits & status feedback
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [expandedPin, setExpandedPin] = useState<string | null>(null);
  const [savingPin, setSavingPin] = useState<string | null>(null);
  const [savedPin, setSavedPin] = useState<string | null>(null);
  const [pinErr, setPinErr] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Bulk update controls
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkCharge, setBulkCharge] = useState('');
  const [bulkCod, setBulkCod] = useState<'keep' | 'yes' | 'no'>('keep');
  const [bulkServiceable, setBulkServiceable] = useState<'keep' | 'yes' | 'no'>('keep');
  const [bulkSaving, setBulkSaving] = useState(false);

  // Sync pristine drafts whenever server pincodes refresh
  useEffect(() => {
    const next: Record<string, RowDraft> = {};
    for (const row of pincodes) {
      next[row.pincode] = toDraft(row);
    }
    setDrafts(next);
  }, [pincodes]);

  const extractError = async (res: Response, fallback: string) => {
    try {
      const data = await res.json();
      return data.details?.[0]?.message || data.error || fallback;
    } catch {
      return fallback;
    }
  };

  const patchPin = async (pincode: string, payload: Record<string, unknown>) => {
    setPinErr(null);
    setStatusMsg(null);
    setSavingPin(pincode);
    try {
      const res = await fetch(`/api/admin/pincodes/${pincode}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setPinErr(await extractError(res, `Failed to update PIN ${pincode}.`));
        return false;
      }
      await onRefresh();
      setSavedPin(pincode);
      setTimeout(() => {
        setSavedPin((curr) => (curr === pincode ? null : curr));
      }, 1800);
      return true;
    } finally {
      setSavingPin(null);
    }
  };

  const handleAddPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinErr(null);
    setStatusMsg(null);
    const res = await fetch('/api/admin/pincodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        pincode: pinCode,
        district: pinDistrict,
        area: pinArea,
        deliveryCharge: Number(pinCharge),
        estimatedDaysMin: Number(pinDaysMin) || 1,
        estimatedDaysMax: Number(pinDaysMax) || 3,
        codAvailable: pinCodAvailable === 'yes',
        serviceable: pinServiceable === 'yes',
      }),
    });
    if (!res.ok) {
      setPinErr(await extractError(res, 'Failed to add PIN code rate.'));
      return;
    }
    setStatusMsg(`Added PIN ${pinCode} to database.`);
    setPinCode('');
    setPinDistrict('');
    setPinArea('');
    await onRefresh();
  };

  const updateDraftField = <K extends keyof RowDraft>(
    pincode: string,
    field: K,
    value: RowDraft[K],
  ) => {
    setDrafts((prev) => {
      const base = prev[pincode];
      if (!base) return prev;
      return { ...prev, [pincode]: { ...base, [field]: value } };
    });
  };

  const isRowDirty = (row: PinRateRow, draft?: RowDraft) => {
    if (!draft) return false;
    return (
      Number(draft.deliveryCharge) !== row.deliveryCharge ||
      draft.district.trim() !== row.district ||
      draft.area.trim() !== row.area ||
      Number(draft.estimatedDaysMin) !== row.estimatedDaysMin ||
      Number(draft.estimatedDaysMax) !== row.estimatedDaysMax ||
      draft.codAvailable !== row.codAvailable ||
      draft.serviceable !== row.serviceable
    );
  };

  const handleSaveRow = async (row: PinRateRow) => {
    const draft = drafts[row.pincode];
    if (!draft) return;
    const chargeNum = Number(draft.deliveryCharge);
    const minDays = Number(draft.estimatedDaysMin);
    const maxDays = Number(draft.estimatedDaysMax);
    if (!Number.isInteger(chargeNum) || chargeNum < 0 || chargeNum > 5000) {
      setPinErr(`Charge for PIN ${row.pincode} must be an integer between ₹0 and ₹5000.`);
      return;
    }
    if (!Number.isInteger(minDays) || !Number.isInteger(maxDays) || minDays < 1 || maxDays < minDays) {
      setPinErr(`Invalid delivery days range for PIN ${row.pincode}.`);
      return;
    }

    const ok = await patchPin(row.pincode, {
      district: draft.district.trim(),
      area: draft.area.trim(),
      deliveryCharge: chargeNum,
      estimatedDaysMin: minDays,
      estimatedDaysMax: maxDays,
      codAvailable: draft.codAvailable,
      serviceable: draft.serviceable,
    });
    if (ok && expandedPin === row.pincode) {
      setExpandedPin(null);
    }
  };

  const handleImmediateCodSelect = async (row: PinRateRow, nextCod: boolean) => {
    const draft = drafts[row.pincode];
    if (row.codAvailable === nextCod && draft?.codAvailable === nextCod) return;
    updateDraftField(row.pincode, 'codAvailable', nextCod);
    const payload: Record<string, unknown> = { codAvailable: nextCod };
    const draftCharge = Number(draft?.deliveryCharge);
    if (
      draft &&
      Number.isInteger(draftCharge) &&
      draftCharge >= 0 &&
      draftCharge <= 5000 &&
      draftCharge !== row.deliveryCharge
    ) {
      payload.deliveryCharge = draftCharge;
    }
    await patchPin(row.pincode, payload);
  };

  const handleImmediateServiceableSelect = async (row: PinRateRow, nextServiceable: boolean) => {
    const draft = drafts[row.pincode];
    if (row.serviceable === nextServiceable && draft?.serviceable === nextServiceable) return;
    updateDraftField(row.pincode, 'serviceable', nextServiceable);
    const payload: Record<string, unknown> = { serviceable: nextServiceable };
    const draftCharge = Number(draft?.deliveryCharge);
    if (
      draft &&
      Number.isInteger(draftCharge) &&
      draftCharge >= 0 &&
      draftCharge <= 5000 &&
      draftCharge !== row.deliveryCharge
    ) {
      payload.deliveryCharge = draftCharge;
    }
    await patchPin(row.pincode, payload);
  };

  const handleDeletePin = async (pincode: string) => {
    setPinErr(null);
    setStatusMsg(null);
    setSavingPin(pincode);
    try {
      const res = await fetch(`/api/admin/pincodes/${pincode}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) {
        setPinErr(await extractError(res, `Failed to delete PIN ${pincode}.`));
        return;
      }
      setStatusMsg(`Deleted PIN ${pincode} from database.`);
      await onRefresh();
    } finally {
      setSavingPin(null);
    }
  };

  const q = pinSearch.trim().toLowerCase();
  const matchingPins = pincodes.filter((p) => {
    if (codFilter === 'yes' && !p.codAvailable) return false;
    if (codFilter === 'no' && p.codAvailable) return false;
    if (!q) return true;
    return (
      p.pincode.includes(q) ||
      p.district.toLowerCase().includes(q) ||
      p.area.toLowerCase().includes(q)
    );
  });
  const visiblePins = matchingPins.slice(0, 80);

  const handleBulkApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinErr(null);
    setStatusMsg(null);
    if (matchingPins.length === 0) {
      setPinErr('No matching PIN codes to update.');
      return;
    }

    const payload: Record<string, unknown> = {
      pincodes: matchingPins.map((p) => p.pincode),
    };
    if (bulkCharge.trim() !== '') {
      const num = Number(bulkCharge);
      if (!Number.isInteger(num) || num < 0 || num > 5000) {
        setPinErr('Bulk charge must be a whole number between ₹0 and ₹5000.');
        return;
      }
      payload.deliveryCharge = num;
    }
    if (bulkCod !== 'keep') payload.codAvailable = bulkCod === 'yes';
    if (bulkServiceable !== 'keep') payload.serviceable = bulkServiceable === 'yes';

    if (
      payload.deliveryCharge === undefined &&
      payload.codAvailable === undefined &&
      payload.serviceable === undefined
    ) {
      setPinErr('Enter a new Charge or choose COD / Serviceable option to bulk apply.');
      return;
    }

    setBulkSaving(true);
    try {
      const res = await fetch('/api/admin/pincodes/bulk', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setPinErr(await extractError(res, 'Bulk update failed.'));
        return;
      }
      const data = await res.json();
      setStatusMsg(`Updated ${data.updatedCount ?? matchingPins.length} PIN code rate(s) in database.`);
      setBulkCharge('');
      setBulkCod('keep');
      setBulkServiceable('keep');
      await onRefresh();
    } finally {
      setBulkSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">
            Tamil Nadu PIN Code Rates ({pincodes.length})
          </h2>
          <p className="text-xs text-zinc-400">
            Edit delivery charge (₹) and COD availability (Yes / No) — changes save directly to SQLite.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-white/10 bg-black/40 p-0.5 text-[11px] font-semibold">
            {(['all', 'yes', 'no'] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setCodFilter(opt)}
                className={`rounded-lg px-2.5 py-1.5 transition ${
                  codFilter === opt ? 'bg-[#C8FF00] text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                {opt === 'all' ? 'All' : opt === 'yes' ? 'COD: Yes' : 'COD: No'}
              </button>
            ))}
          </div>
          <input
            type="search"
            value={pinSearch}
            onChange={(e) => setPinSearch(e.target.value)}
            placeholder="Search PIN, district, or area..."
            className="w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2 text-xs text-white sm:w-64"
          />
          <button
            type="button"
            onClick={() => setBulkOpen((v) => !v)}
            className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs font-semibold text-zinc-200 hover:border-[#C8FF00] hover:text-[#C8FF00]"
          >
            {bulkOpen ? 'Close Bulk Edit' : 'Bulk Edit'}
          </button>
        </div>
      </div>

      {pinErr && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
          {pinErr}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {statusMsg}
        </div>
      )}

      {/* Bulk edit panel */}
      {bulkOpen && (
        <form
          onSubmit={handleBulkApply}
          className="rounded-2xl border border-[#C8FF00]/30 bg-[#0e1017] p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#C8FF00] uppercase">
              Bulk Update {matchingPins.length} Matching PIN Code(s)
            </span>
            <span className="text-[11px] text-zinc-400">
              Filter by PIN or district above first, then apply changes to all matching DB rows.
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <label className="text-[11px] text-zinc-400">
              New Charge (₹)
              <input
                type="number"
                min={0}
                max={5000}
                value={bulkCharge}
                onChange={(e) => setBulkCharge(e.target.value)}
                placeholder="Keep existing"
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
              />
            </label>
            <label className="text-[11px] text-zinc-400">
              COD Available
              <select
                value={bulkCod}
                onChange={(e) => setBulkCod(e.target.value as 'keep' | 'yes' | 'no')}
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
              >
                <option value="keep">Keep existing</option>
                <option value="yes">Yes (COD Enabled)</option>
                <option value="no">No (Prepaid Only)</option>
              </select>
            </label>
            <label className="text-[11px] text-zinc-400">
              Serviceable
              <select
                value={bulkServiceable}
                onChange={(e) => setBulkServiceable(e.target.value as 'keep' | 'yes' | 'no')}
                className="mt-1 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
              >
                <option value="keep">Keep existing</option>
                <option value="yes">Yes (Active)</option>
                <option value="no">No (Paused)</option>
              </select>
            </label>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={bulkSaving || matchingPins.length === 0}
                className="w-full rounded-xl bg-[#C8FF00] px-4 py-2 text-xs font-bold text-black uppercase disabled:opacity-50"
              >
                {bulkSaving ? 'Updating...' : `Apply to ${matchingPins.length} PINs`}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Add new PIN code form */}
      <form onSubmit={handleAddPin} className="rounded-2xl border border-white/10 bg-[#0e1017] p-5">
        <div className="mb-3 text-xs font-bold tracking-wider text-zinc-300 uppercase">
          Add New Tamil Nadu PIN Rate
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-8">
          <input
            type="text"
            required
            value={pinCode}
            onChange={(e) => setPinCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="6-digit TN PIN"
            className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
          />
          <input
            type="text"
            required
            value={pinDistrict}
            onChange={(e) => setPinDistrict(e.target.value)}
            placeholder="District"
            className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
          />
          <input
            type="text"
            required
            value={pinArea}
            onChange={(e) => setPinArea(e.target.value)}
            placeholder="Area / Office"
            className="col-span-2 rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white sm:col-span-1"
          />
          <input
            type="number"
            required
            min={0}
            max={5000}
            value={pinCharge}
            onChange={(e) => setPinCharge(e.target.value)}
            placeholder="Charge ₹"
            title="Delivery Charge (INR)"
            className="rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white"
          />
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              required
              min={1}
              max={30}
              value={pinDaysMin}
              onChange={(e) => setPinDaysMin(e.target.value)}
              title="Min Delivery Days"
              className="w-full rounded-xl border border-white/15 bg-black/40 px-2.5 py-2 text-xs text-white"
            />
            <span className="text-zinc-500">–</span>
            <input
              type="number"
              required
              min={1}
              max={30}
              value={pinDaysMax}
              onChange={(e) => setPinDaysMax(e.target.value)}
              title="Max Delivery Days"
              className="w-full rounded-xl border border-white/15 bg-black/40 px-2.5 py-2 text-xs text-white"
            />
          </div>
          <select
            aria-label="COD Available"
            value={pinCodAvailable}
            onChange={(e) => setPinCodAvailable(e.target.value as 'yes' | 'no')}
            className="rounded-xl border border-white/15 bg-black/40 px-2.5 py-2 text-xs text-white"
          >
            <option value="yes">COD: Yes</option>
            <option value="no">COD: No</option>
          </select>
          <select
            aria-label="Serviceable"
            value={pinServiceable}
            onChange={(e) => setPinServiceable(e.target.value as 'yes' | 'no')}
            className="rounded-xl border border-white/15 bg-black/40 px-2.5 py-2 text-xs text-white"
          >
            <option value="yes">Active: Yes</option>
            <option value="no">Active: No</option>
          </select>
          <button
            type="submit"
            className="col-span-2 rounded-xl bg-[#C8FF00] px-4 py-2 text-xs font-bold text-black uppercase sm:col-span-1"
          >
            Add PIN
          </button>
        </div>
      </form>

      <p className="text-[11px] text-zinc-400">
        Showing {visiblePins.length} of {matchingPins.length} matching PIN codes
        {matchingPins.length > visiblePins.length ? ' (type above to filter further)' : ''}.
      </p>

      <div className="overflow-x-auto rounded-2xl border border-white/10 bg-[#0e1017]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 bg-black/40 text-zinc-400 uppercase">
            <tr>
              <th className="px-4 py-2.5">PIN</th>
              <th className="px-4 py-2.5">District / Area</th>
              <th className="px-4 py-2.5">Charge (₹)</th>
              <th className="px-4 py-2.5">ETA (Days)</th>
              <th className="px-4 py-2.5">COD Available</th>
              <th className="px-4 py-2.5">Serviceable</th>
              <th className="px-4 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {visiblePins.map((p) => {
              const draft = drafts[p.pincode] ?? toDraft(p);
              const dirty = isRowDirty(p, draft);
              const isExpanded = expandedPin === p.pincode;
              const isSaving = savingPin === p.pincode;
              const justSaved = savedPin === p.pincode;

              return (
                <tr key={p.pincode} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-2.5 font-mono text-[#C8FF00]">{p.pincode}</td>

                  <td className="px-4 py-2.5 text-white">
                    {isExpanded ? (
                      <div className="flex flex-col gap-1.5 sm:flex-row">
                        <input
                          type="text"
                          value={draft.district}
                          onChange={(e) => updateDraftField(p.pincode, 'district', e.target.value)}
                          placeholder="District"
                          className="w-32 rounded-lg border border-white/15 bg-black/50 px-2.5 py-1 text-xs text-white"
                        />
                        <input
                          type="text"
                          value={draft.area}
                          onChange={(e) => updateDraftField(p.pincode, 'area', e.target.value)}
                          placeholder="Area"
                          className="w-40 rounded-lg border border-white/15 bg-black/50 px-2.5 py-1 text-xs text-white"
                        />
                      </div>
                    ) : (
                      <span>
                        {p.district} — <span className="text-zinc-300">{p.area}</span>
                      </span>
                    )}
                  </td>

                  {/* Directly editable Charge input */}
                  <td className="px-4 py-2.5">
                    <div className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-black/50 px-2 py-1 focus-within:border-[#C8FF00]">
                      <span className="text-zinc-400">₹</span>
                      <input
                        type="number"
                        min={0}
                        max={5000}
                        aria-label={`Delivery charge for ${p.pincode}`}
                        value={draft.deliveryCharge}
                        onChange={(e) =>
                          updateDraftField(p.pincode, 'deliveryCharge', e.target.value)
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSaveRow(p);
                          }
                        }}
                        className="w-16 bg-transparent tabular-nums text-white outline-none"
                      />
                    </div>
                  </td>

                  {/* ETA Days */}
                  <td className="px-4 py-2.5 text-zinc-400">
                    {isExpanded ? (
                      <div className="inline-flex items-center gap-1">
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={draft.estimatedDaysMin}
                          onChange={(e) =>
                            updateDraftField(p.pincode, 'estimatedDaysMin', e.target.value)
                          }
                          className="w-12 rounded-lg border border-white/15 bg-black/50 px-2 py-1 text-xs text-white"
                        />
                        <span>–</span>
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={draft.estimatedDaysMax}
                          onChange={(e) =>
                            updateDraftField(p.pincode, 'estimatedDaysMax', e.target.value)
                          }
                          className="w-12 rounded-lg border border-white/15 bg-black/50 px-2 py-1 text-xs text-white"
                        />
                      </div>
                    ) : (
                      <span>
                        {p.estimatedDaysMin}–{p.estimatedDaysMax} days
                      </span>
                    )}
                  </td>

                  {/* Explicit COD Available: Yes / No */}
                  <td className="px-4 py-2.5">
                    <div className="inline-flex rounded-full border border-white/10 bg-black/50 p-0.5 text-[10px] font-bold">
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void handleImmediateCodSelect(p, true)}
                        className={`rounded-full px-2.5 py-0.5 transition ${
                          draft.codAvailable
                            ? 'bg-emerald-500 text-black'
                            : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void handleImmediateCodSelect(p, false)}
                        className={`rounded-full px-2.5 py-0.5 transition ${
                          !draft.codAvailable
                            ? 'bg-red-500/80 text-white'
                            : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        No
                      </button>
                    </div>
                  </td>

                  {/* Serviceable Yes / No */}
                  <td className="px-4 py-2.5">
                    <div className="inline-flex rounded-full border border-white/10 bg-black/50 p-0.5 text-[10px] font-bold">
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void handleImmediateServiceableSelect(p, true)}
                        className={`rounded-full px-2.5 py-0.5 transition ${
                          draft.serviceable
                            ? 'bg-white text-black'
                            : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void handleImmediateServiceableSelect(p, false)}
                        className={`rounded-full px-2.5 py-0.5 transition ${
                          !draft.serviceable
                            ? 'bg-zinc-600 text-white'
                            : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        No
                      </button>
                    </div>
                  </td>

                  {/* Actions: Save, Full Row Edit, Delete */}
                  <td className="px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {(dirty || isSaving || justSaved) && (
                        <button
                          type="button"
                          disabled={isSaving || (!dirty && !justSaved)}
                          onClick={() => void handleSaveRow(p)}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                            justSaved && !dirty
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-[#C8FF00] text-black hover:bg-[#d8ff4d]'
                          }`}
                        >
                          {justSaved && !dirty ? (
                            <>
                              <Check className="h-3 w-3" /> Saved
                            </>
                          ) : (
                            <>
                              <Save className="h-3 w-3" /> {isSaving ? '...' : 'Save'}
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        title={isExpanded ? 'Close row editor' : 'Edit district, area & ETA'}
                        onClick={() =>
                          setExpandedPin((curr) => (curr === p.pincode ? null : p.pincode))
                        }
                        className="rounded-lg border border-white/10 p-1.5 text-zinc-400 transition hover:border-[#C8FF00] hover:text-[#C8FF00]"
                      >
                        {isExpanded ? <X className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        disabled={isSaving}
                        title={`Delete PIN ${p.pincode}`}
                        onClick={() => void handleDeletePin(p.pincode)}
                        className="rounded-lg border border-white/10 p-1.5 text-zinc-400 transition hover:border-red-500/50 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
