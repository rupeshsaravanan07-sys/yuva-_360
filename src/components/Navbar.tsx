import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Search, ShoppingBag, User, Menu, X, ArrowRight } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import { BrandLogo } from './BrandLogo';

export const Navbar: React.FC = () => {
  const { totalCount, openDrawer, lastAddedLabel } = useCart();
  const { user } = useAuth();
  const [scrolled, setScrolled] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 36);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    setMobileMenuOpen(false);
    setSearchOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    document.body.style.overflow = mobileMenuOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [mobileMenuOpen]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    navigate(q ? `/shop?q=${encodeURIComponent(q)}` : '/shop');
    setSearchOpen(false);
  };

  const navLinks = [
    { label: 'Home', to: '/' },
    { label: 'Shop', to: '/shop' },
    { label: 'Sports Categories', to: '/#categories' },
    { label: 'New Arrivals', to: '/shop?sort=newest' },
    { label: 'About Us', to: '/#why-choose-us' },
  ];

  const handleAnchorNav = (to: string) => {
    setMobileMenuOpen(false);
    if (to.startsWith('/#')) {
      const id = to.slice(2);
      if (location.pathname !== '/') {
        navigate('/');
        setTimeout(() => {
          document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
        }, 120);
      } else {
        document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
      }
    }
  };

  return (
    <>
      <header
        className={`fixed inset-x-0 top-0 z-50 transition-all duration-300 ${
          scrolled ? 'py-3' : 'py-5'
        }`}
      >
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          {/* Brand Logo */}
          <Link
            to="/"
            className="arena-glass group inline-flex items-center rounded-full border border-slate-300/15 px-4 py-2 shadow-[0_10px_30px_rgba(2,6,23,0.5)] transition hover:border-[#C8FF00]/45"
          >
            <BrandLogo size="sm" />
          </Link>

          {/* Desktop Nav Pill */}
          <nav
            aria-label="Primary"
            className="arena-glass hidden items-center gap-1 rounded-full border border-slate-300/15 px-2 py-1.5 shadow-[0_10px_30px_rgba(2,6,23,0.5)] lg:flex"
          >
            {navLinks.map((item) => {
              const isHash = item.to.startsWith('/#');
              const isActive =
                !isHash &&
                (item.to === '/'
                  ? location.pathname === '/'
                  : location.pathname + location.search === item.to ||
                    (item.to === '/shop' && location.pathname === '/shop' && !location.search));
              return isHash ? (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => handleAnchorNav(item.to)}
                  className="rounded-full px-4 py-1.5 text-xs font-medium tracking-wider text-zinc-300 uppercase transition hover:bg-white/10 hover:text-white"
                >
                  {item.label}
                </button>
              ) : (
                <Link
                  key={item.label}
                  to={item.to}
                  className={`rounded-full px-4 py-1.5 text-xs font-medium tracking-wider uppercase transition ${
                    isActive
                      ? 'bg-[#C8FF00] font-semibold text-black'
                      : 'text-zinc-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          {/* Right Actions */}
          <div className="arena-glass flex items-center gap-1.5 rounded-full border border-slate-300/15 p-1.5 shadow-[0_10px_30px_rgba(2,6,23,0.5)]">
            <button
              type="button"
              onClick={() => setSearchOpen((s) => !s)}
              aria-label="Search products"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white"
            >
              <Search className="h-4 w-4" />
            </button>

            <Link
              to={user ? '/account' : '/login'}
              aria-label={user ? 'Customer account' : 'Customer login'}
              className="hidden h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-zinc-200 transition hover:bg-white/10 hover:text-white sm:inline-flex"
            >
              <User className="h-3.5 w-3.5 text-[#C8FF00]" />
              <span>{user ? user.fullName.split(' ')[0] : 'Login'}</span>
            </Link>

            <button
              type="button"
              onClick={openDrawer}
              aria-label={`Open cart (${totalCount} items)`}
              className="relative inline-flex h-9 items-center gap-2 rounded-full bg-white px-3.5 text-xs font-semibold text-black transition hover:bg-[#C8FF00]"
            >
              <ShoppingBag className="h-3.5 w-3.5" />
              <span className="tabular-nums">{totalCount}</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full text-zinc-200 transition hover:bg-white/10 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Expandable Search Bar */}
        {searchOpen && (
          <div className="mx-auto mt-3 max-w-2xl px-4">
            <form
              onSubmit={handleSearchSubmit}
              className="arena-glass flex items-center gap-3 rounded-full border border-white/15 px-5 py-2.5"
            >
              <Search className="h-4 w-4 shrink-0 text-[#C8FF00]" />
              <input
                type="search"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search English willow bats, carbon runners, footballs..."
                className="w-full bg-transparent text-sm text-white placeholder-zinc-500 outline-none"
              />
              <button
                type="submit"
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#C8FF00] px-4 py-1.5 text-xs font-semibold text-black transition hover:bg-[#d8ff4d]"
              >
                Search <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        )}

        {/* Added-to-cart floating toast */}
        {lastAddedLabel && (
          <div className="pointer-events-none fixed right-4 bottom-6 z-50 sm:right-8">
            <div className="arena-glass pointer-events-auto flex items-center gap-3 rounded-full border border-[#C8FF00]/40 px-4 py-2.5 text-xs text-white shadow-2xl">
              <span className="h-2 w-2 rounded-full bg-[#C8FF00]" />
              <span>
                Added <strong className="font-semibold">{lastAddedLabel}</strong>
              </span>
              <Link to="/cart" className="font-semibold text-[#C8FF00] underline">
                View Cart
              </Link>
            </div>
          </div>
        )}
      </header>

      {/* Mobile Fullscreen Nav Overlay */}
      {mobileMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Mobile Navigation"
          className="fixed inset-0 z-[60] flex flex-col justify-between bg-[#060913]/95 p-6 backdrop-blur-xl lg:hidden"
        >
          <div className="flex items-center justify-between">
            <BrandLogo size="sm" />
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close menu"
              className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/15 text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <nav className="flex flex-col gap-4">
            {navLinks.map((item) => (
              <Link
                key={item.label}
                to={item.to}
                onClick={() => handleAnchorNav(item.to)}
                className="font-display text-4xl font-bold tracking-tight text-white uppercase transition hover:text-[#C8FF00]"
              >
                {item.label}
              </Link>
            ))}
            <Link
              to="/cart"
              onClick={() => setMobileMenuOpen(false)}
              className="font-display text-4xl font-bold tracking-tight text-[#C8FF00] uppercase"
            >
              Cart ({totalCount})
            </Link>
          </nav>

          <div className="flex items-center justify-between border-t border-white/10 pt-5">
            <Link
              to={user ? '/account' : '/login'}
              onClick={() => setMobileMenuOpen(false)}
              className="inline-flex items-center gap-2 rounded-full border border-white/20 px-5 py-2.5 text-sm font-medium text-white"
            >
              <User className="h-4 w-4 text-[#C8FF00]" />
              {user ? user.fullName.split(' ')[0] : 'Customer Login'}
            </Link>
            <span className="font-mono-label text-[11px] tracking-widest text-zinc-500 uppercase">
              Tamil Nadu Delivery
            </span>
          </div>
        </div>
      )}
    </>
  );
};
