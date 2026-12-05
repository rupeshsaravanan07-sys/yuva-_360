import React from 'react';

export interface DetailedAddressFormValues {
  label: string;
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  landmark: string;
  city: string;
  district: string;
  pincode: string;
}

interface AddressFormFieldsProps {
  values: DetailedAddressFormValues;
  onChange: (patch: Partial<DetailedAddressFormValues>) => void;
  compact?: boolean;
}

export const AddressFormFields: React.FC<AddressFormFieldsProps> = ({
  values,
  onChange,
  compact = false,
}) => {
  const inputCls = compact
    ? 'mt-1 w-full rounded-xl border border-white/15 bg-black/60 px-3.5 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]'
    : 'mt-1.5 w-full rounded-xl border border-white/15 bg-black/50 px-4 py-2.5 text-sm text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]';

  return (
    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
      <label className="block">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">Address Label</span>
        <input
          type="text"
          required
          value={values.label}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="Home / Office / Academy"
          className={inputCls}
        />
      </label>

      <label className="block">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">Recipient Full Name</span>
        <input
          type="text"
          required
          minLength={2}
          value={values.recipientName}
          onChange={(e) => onChange({ recipientName: e.target.value })}
          placeholder="Karthik Subramanian"
          className={inputCls}
        />
      </label>

      <label className="block">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">10-Digit Mobile</span>
        <input
          type="tel"
          inputMode="numeric"
          required
          pattern="[6-9][0-9]{9}"
          value={values.phone}
          onChange={(e) => onChange({ phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
          placeholder="9876543210"
          className={inputCls}
        />
      </label>

      <label className="block">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">Tamil Nadu PIN Code</span>
        <input
          type="text"
          inputMode="numeric"
          required
          pattern="[0-9]{6}"
          value={values.pincode}
          onChange={(e) => onChange({ pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })}
          placeholder="600001 – 643253"
          className={inputCls}
        />
      </label>

      <label className="block sm:col-span-2">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">
          Flat / Door No. / House / Building Name
        </span>
        <input
          type="text"
          required
          minLength={3}
          value={values.addressLine1}
          onChange={(e) => onChange({ addressLine1: e.target.value })}
          placeholder="e.g. No. 14, Flat 3B, Sai Enclave Apartments"
          className={inputCls}
        />
      </label>

      <label className="block sm:col-span-2">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">
          Street / Road / Colony / Area
        </span>
        <input
          type="text"
          required
          minLength={3}
          value={values.addressLine2}
          onChange={(e) => onChange({ addressLine2: e.target.value })}
          placeholder="e.g. 2nd Cross Street, Anna Nagar East"
          className={inputCls}
        />
      </label>

      <label className="block sm:col-span-2">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">
          Nearby Landmark (Optional)
        </span>
        <input
          type="text"
          value={values.landmark}
          onChange={(e) => onChange({ landmark: e.target.value })}
          placeholder="e.g. Near Anna Nagar Tower Metro"
          className={inputCls}
        />
      </label>

      <label className="block">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">City / Town</span>
        <input
          type="text"
          required
          minLength={2}
          value={values.city}
          onChange={(e) => onChange({ city: e.target.value })}
          placeholder="e.g. Chennai"
          className={inputCls}
        />
      </label>

      <label className="block">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">District (Tamil Nadu)</span>
        <input
          type="text"
          required
          minLength={2}
          value={values.district}
          onChange={(e) => onChange({ district: e.target.value })}
          placeholder="e.g. Chennai / Coimbatore / Madurai"
          className={inputCls}
        />
      </label>

      <label className="block sm:col-span-2">
        <span className="text-[11px] font-medium text-zinc-400 uppercase">State</span>
        <input
          type="text"
          disabled
          value="Tamil Nadu"
          className={`${inputCls} opacity-70`}
        />
      </label>
    </div>
  );
};
