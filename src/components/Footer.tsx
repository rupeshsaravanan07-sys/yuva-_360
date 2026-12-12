import React from 'react';
import { Link } from 'react-router-dom';
import { MapPin, Phone, Mail, ShieldCheck, Truck, RefreshCw } from 'lucide-react';
import { useCatalog } from '../context/CatalogContext';
import { BrandLogo } from './BrandLogo';

export const Footer: React.FC = () => {
  const { categories } = useCatalog();
  return (
    <footer className="relative border-t border-slate-300/15 bg-[#050811] pt-16 pb-10 text-zinc-300">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#38BDF8]/45 to-transparent"
      />
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Top Trust Strip */}
        <div className="grid grid-cols-1 gap-6 border-b border-slate-300/15 pb-12 md:grid-cols-3">
          <div className="flex items-start gap-3.5 rounded-2xl border border-slate-300/10 bg-[#0b1020]/70 p-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#C8FF00]/30 bg-[#C8FF00]/12 text-[#C8FF00]">
              <Truck className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">Tamil Nadu Direct Delivery</h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">
                Direct dispatch across Chennai, Coimbatore, Madurai, Trichy, Salem & TN PIN codes with automated email delivery updates.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3.5 rounded-2xl border border-slate-300/10 bg-[#0b1020]/70 p-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#38BDF8]/35 bg-[#38BDF8]/12 text-[#38BDF8]">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">Match-Certified Hardware</h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">
                Grade-1 English willow, thermally bonded balls & calibrated gym iron backed by manufacturer authenticity.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-3.5 rounded-2xl border border-slate-300/10 bg-[#0b1020]/70 p-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#C8FF00]/30 bg-[#C8FF00]/12 text-[#C8FF00]">
              <RefreshCw className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">Refund or Size Exchange</h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">
                Transparent return & exchange portal inside your order account governed by our official policy.
              </p>
            </div>
          </div>
        </div>

        {/* Main Footer Links */}
        <div className="grid grid-cols-1 gap-10 py-12 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <Link to="/">
              <BrandLogo size="md" />
            </Link>
            <p className="mt-3 text-xs leading-relaxed text-zinc-400">
              Yuva360 Sports Club — Built for athletes who demand tournament-spec equipment, transparent PIN-code delivery across Tamil Nadu, and a modern sports shopping experience.
            </p>
          </div>

          <div>
            <h4 className="font-mono-label text-xs font-semibold tracking-[0.18em] text-white uppercase">
              Sports Categories
            </h4>
            <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
              {categories.map((cat) => (
                <li key={cat.id}>
                  <Link
                    to={`/shop?category=${cat.slug}`}
                    className="transition hover:text-[#C8FF00]"
                  >
                    {cat.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h4 className="font-mono-label text-xs font-semibold tracking-[0.18em] text-white uppercase">
              Storefront & Policies
            </h4>
            <ul className="mt-4 space-y-2 text-xs">
              <li>
                <Link to="/shop" className="transition hover:text-white">
                  All Sports Gear
                </Link>
              </li>
              <li>
                <Link to="/shop?sort=newest" className="transition hover:text-white">
                  New Arrivals
                </Link>
              </li>
              <li>
                <Link to="/cart" className="transition hover:text-white">
                  Shopping Cart & Delivery Estimator
                </Link>
              </li>
              <li>
                <span className="text-zinc-400">Tamil Nadu Shipping Policy</span>
              </li>
              <li>
                <span className="text-zinc-400">Returns, Refunds & Exchange Policy</span>
              </li>
            </ul>
          </div>

          <div>
            <h4 className="font-mono-label text-xs font-semibold tracking-[0.18em] text-white uppercase">
              Contact & Dispatch Hub
            </h4>
            <ul className="mt-4 space-y-2.5 text-xs">
              <li className="flex items-start gap-2">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#C8FF00]" />
                <span>Chennai Central Dispatch · Serving All Tamil Nadu Districts</span>
              </li>
              <li className="flex items-center gap-2">
                <Phone className="h-3.5 w-3.5 shrink-0 text-[#C8FF00]" />
                <span>+91 (Client Contact Pending Phase 8)</span>
              </li>
              <li className="flex items-center gap-2">
                <Mail className="h-3.5 w-3.5 shrink-0 text-[#C8FF00]" />
                <span>support@yuva360sports.in</span>
              </li>
            </ul>
          </div>
        </div>

        <div className="flex flex-col items-center justify-between gap-4 border-t border-slate-300/12 pt-8 text-xs text-zinc-400 sm:flex-row">
          <p>© {new Date().getFullYear()} Yuva360 Sports Club. All rights reserved.</p>
          <p className="font-mono-label text-[11px] tracking-widest uppercase">
            Yuva360 Sports Club · Tamil Nadu Exclusive Delivery
          </p>
        </div>
      </div>
    </footer>
  );
};
