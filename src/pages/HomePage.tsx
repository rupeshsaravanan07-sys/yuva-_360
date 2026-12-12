import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  ArrowRight,
  ArrowUpRight,
  Star,
  Shield,
  Truck,
  Zap,
  Award,
  CheckCircle2,
  Sparkles,
  ShoppingBag,
} from 'lucide-react';
import { ArenaHeroCanvas } from '../components/three/ArenaHeroCanvas';
import { ProductPhotoStage } from '../components/ProductPhotoStage';
import { ProductCard } from '../components/ProductCard';
import { TOP_BRANDS } from '../data/products';
import { SAMPLE_REVIEWS } from '../data/reviews';
import { formatINR, getDiscountPercent } from '../utils/format';
import { useCart } from '../context/CartContext';
import { useCatalog } from '../context/CatalogContext';

gsap.registerPlugin(ScrollTrigger);

type FeaturedTab = 'best' | 'new' | 'trending' | 'recommended' | 'offers';

const FEATURED_TABS: Array<{ id: FeaturedTab; label: string }> = [
  { id: 'best', label: 'Best Sellers' },
  { id: 'new', label: 'New Arrivals' },
  { id: 'trending', label: 'Trending' },
  { id: 'recommended', label: 'Recommended' },
  { id: 'offers', label: 'Special Offers' },
];

export const HomePage: React.FC = () => {
  const heroRef = useRef<HTMLElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  const { categories, products } = useCatalog();
  const [heroScroll, setHeroScroll] = useState(0);
  const [showroomProductId, setShowroomProductId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<FeaturedTab>('best');
  const [newsletterEmail, setNewsletterEmail] = useState('');
  const [newsletterStatus, setNewsletterStatus] = useState<'idle' | 'success' | 'error'>('idle');

  const { addItem } = useCart();
  const navigate = useNavigate();

  const showroomProduct =
    products.find((p) => p.id === showroomProductId) ?? products[0] ?? null;
  const showroomDiscount = showroomProduct
    ? getDiscountPercent(showroomProduct.price, showroomProduct.originalPrice)
    : 0;

  const featuredProducts = products.filter((p) => {
    switch (activeTab) {
      case 'best':
        return p.isBestSeller;
      case 'new':
        return p.isNewArrival;
      case 'trending':
        return p.isTrending;
      case 'recommended':
        return p.isRecommended;
      case 'offers':
        return p.isSpecialOffer;
    }
  });

  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) return;

    const ctx = gsap.context(() => {
      // Hero entrance choreography
      gsap.from('.hero-stagger', {
        y: 28,
        opacity: 0,
        duration: 0.85,
        stagger: 0.12,
        ease: 'power3.out',
        clearProps: 'transform,opacity',
      });

      // Scroll-linked hero camera travel
      if (heroRef.current) {
        ScrollTrigger.create({
          trigger: heroRef.current,
          start: 'top top',
          end: 'bottom top',
          scrub: true,
          onUpdate: (self) => setHeroScroll(self.progress),
        });
      }

      // Section scroll reveals (subtle, fast reveal so content is never dimmed mid-scroll)
      gsap.utils.toArray<HTMLElement>('.reveal-section').forEach((sec) => {
        gsap.from(sec, {
          y: 20,
          opacity: 0.35,
          duration: 0.5,
          ease: 'power2.out',
          clearProps: 'transform,opacity',
          scrollTrigger: {
            trigger: sec,
            start: 'top 95%',
            once: true,
          },
        });
      });

      // Parallax drift on cinematic collection image
      gsap.to('.collection-parallax', {
        yPercent: -10,
        ease: 'none',
        scrollTrigger: {
          trigger: '.collection-stage',
          start: 'top bottom',
          end: 'bottom top',
          scrub: true,
        },
      });
    }, pageRef);

    return () => ctx.revert();
  }, []);

  const handleNewsletter = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newsletterEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setNewsletterStatus('error');
      return;
    }
    setNewsletterStatus('success');
    setNewsletterEmail('');
  };

  return (
    <div ref={pageRef} className="relative bg-transparent text-white">
      {/* 1. FULL-SCREEN 3D HERO ARENA */}
      <section
        ref={heroRef}
        className="relative flex min-h-screen min-h-[100dvh] flex-col justify-center overflow-hidden px-4 pt-20 pb-8 sm:px-6 sm:pt-28 sm:pb-14 lg:px-8"
      >
        <ArenaHeroCanvas scrollProgress={heroScroll} />
        <div className="arena-grain pointer-events-none absolute inset-0 z-10" aria-hidden="true" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 bg-[radial-gradient(ellipse_at_center,rgba(6,9,19,0.58)_0%,rgba(6,9,19,0.2)_55%,transparent_80%)]"
        />

        <div className="relative z-20 mx-auto flex max-w-5xl flex-col items-center text-center">
          <div className="hero-stagger arena-glass inline-flex items-center gap-2 rounded-full border border-[#38BDF8]/30 px-3.5 py-1.5 sm:px-4">
            <span className="h-2 w-2 rounded-full bg-[#C8FF00] shadow-[0_0_10px_#C8FF00]" />
            <span className="font-mono-label text-[10px] tracking-[0.2em] text-slate-100 uppercase sm:text-[11px] sm:tracking-[0.22em]">
              Stadium-Grade Equipment · Yuva360 Sports Club
            </span>
          </div>

          <h1 className="hero-stagger mt-4 font-display text-[clamp(3.2rem,11vw,8.5rem)] leading-[0.86] font-extrabold tracking-[-0.03em] text-white uppercase drop-shadow-[0_16px_38px_rgba(0,0,0,0.65)] sm:mt-6">
            BUILT FOR <span className="text-[#C8FF00]">THE GAME.</span>
          </h1>

          <p className="hero-stagger mt-3.5 max-w-xl text-sm leading-relaxed text-zinc-200 drop-shadow-[0_2px_18px_rgba(0,0,0,0.8)] sm:mt-5 sm:text-lg sm:text-zinc-300">
            Yuva360 Sports Club — Discover tournament-grade gear built to elevate every match and training session.
          </p>

          <div className="hero-stagger mt-6 flex flex-wrap items-center justify-center gap-3 sm:mt-9 sm:gap-4">
            <a
              href="#showroom"
              className="group inline-flex items-center gap-2 rounded-full bg-[#C8FF00] px-6 py-3.5 text-xs font-extrabold tracking-[0.14em] text-black uppercase transition hover:bg-[#daff4d] active:scale-[0.98] sm:gap-2.5 sm:px-8 sm:py-4 sm:tracking-[0.16em]"
            >
              EXPLORE COLLECTION
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </a>
            <Link
              to="/shop"
              className="arena-glass inline-flex items-center gap-2 rounded-full border border-white/25 px-6 py-3.5 text-xs font-bold tracking-[0.14em] text-white uppercase transition hover:border-[#C8FF00]/60 hover:text-[#C8FF00] active:scale-[0.98] sm:gap-2.5 sm:px-8 sm:py-4 sm:tracking-[0.16em]"
            >
              SHOP NOW
              <ArrowUpRight className="h-4 w-4" />
            </Link>
          </div>
        </div>

        {/* Bottom Telemetry Strip */}
        <div className="hero-stagger relative z-20 mx-auto mt-8 grid w-full max-w-4xl grid-cols-2 gap-3 border-t border-slate-300/20 pt-5 sm:mt-14 sm:grid-cols-4 sm:gap-4 sm:pt-6">
          {[
            { value: '8', label: 'Sports Categories' },
            { value: 'TN', label: 'Tamil Nadu Exclusive' },
            { value: 'DIRECT', label: 'Tamil Nadu Dispatch' },
            { value: 'COD + UPI', label: 'Razorpay & Cash Ready' },
          ].map((stat, idx) => (
            <div
              key={stat.label}
              className="rounded-2xl border border-slate-300/12 bg-[#0a1224]/60 px-3 py-2.5 text-center backdrop-blur-md"
            >
              <div
                className={`font-display text-2xl font-bold tracking-tight sm:text-3xl ${
                  idx % 2 === 0 ? 'text-white' : 'text-[#7DD3FC]'
                }`}
              >
                {stat.value}
              </div>
              <div className="font-mono-label mt-0.5 text-[10px] tracking-[0.18em] text-slate-300 uppercase">
                {stat.label}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 2. INTERACTIVE PRODUCT SPOTLIGHT */}
      <section
        id="showroom"
        className="reveal-section arena-section-alt relative border-t border-[#38BDF8]/20 py-20 sm:py-28"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
            <div>
              <span className="font-mono-label text-xs tracking-[0.24em] text-[#38BDF8] uppercase">
                // 01 · Flagship Gear Spotlight
              </span>
              <h2 className="mt-2 font-display text-4xl font-extrabold tracking-tight text-white uppercase sm:text-6xl">
                Built For Match Day
              </h2>
            </div>
            <p className="max-w-md text-sm leading-relaxed text-slate-300">
              Switch between featured gear, zoom into studio product photos, and inspect pricing and specs before adding to your kit.
            </p>
          </div>

          {showroomProduct ? (
            <>
              {/* Product Selector Pills */}
              <div className="mt-8 flex gap-2 overflow-x-auto pb-2">
                {products.slice(0, 6).map((p) => {
                  const selected = p.id === showroomProduct.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setShowroomProductId(p.id)}
                      className={`shrink-0 rounded-full px-4 py-2 text-xs font-semibold tracking-wider uppercase transition ${
                        selected
                          ? 'bg-[#C8FF00] text-black'
                          : 'border border-white/15 bg-white/5 text-zinc-300 hover:border-white/35 hover:text-white'
                      }`}
                    >
                      {p.categoryName} · {p.brand}
                    </button>
                  );
                })}
              </div>

              {/* Interactive Photo Stage + Live Spec Panel */}
              <div className="mt-8 grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start">
                <div className="lg:col-span-7">
                  <ProductPhotoStage
                    key={showroomProduct.id}
                    images={showroomProduct.images}
                    productName={showroomProduct.name}
                    badgeText={`${showroomProduct.brand} · Click or Hover to Zoom`}
                    className="h-[380px] sm:h-[460px]"
                  />
                </div>

                <div className="arena-card flex flex-col justify-between rounded-3xl p-6 sm:p-8 lg:col-span-5">
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="font-mono-label text-[11px] tracking-[0.2em] text-[#C8FF00] uppercase">
                        {showroomProduct.brand} · {showroomProduct.categoryName}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-2.5 py-1 text-xs text-zinc-200">
                        <Star className="h-3.5 w-3.5 fill-[#C8FF00] text-[#C8FF00]" />
                        {showroomProduct.rating.toFixed(1)} ({showroomProduct.reviewCount})
                      </span>
                    </div>

                    <h3 className="mt-3 font-display text-3xl leading-tight font-bold text-white uppercase sm:text-4xl">
                      {showroomProduct.name}
                    </h3>

                    <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                      {showroomProduct.description}
                    </p>

                    <div className="mt-6 flex items-baseline gap-3">
                      <span className="text-3xl font-extrabold tabular-nums text-white">
                        {formatINR(showroomProduct.price)}
                      </span>
                      {showroomProduct.originalPrice > showroomProduct.price && (
                        <>
                          <span className="text-base tabular-nums text-zinc-500 line-through">
                            {formatINR(showroomProduct.originalPrice)}
                          </span>
                          <span className="rounded-full bg-[#C8FF00]/15 px-2.5 py-0.5 font-mono-label text-[11px] font-semibold text-[#C8FF00]">
                            SAVE {showroomDiscount}%
                          </span>
                        </>
                      )}
                    </div>

                    <div className="mt-5 grid grid-cols-2 gap-3 border-y border-white/10 py-4 text-xs">
                      {showroomProduct.specs.slice(0, 4).map((sp) => (
                        <div key={sp.label}>
                          <div className="text-zinc-500">{sp.label}</div>
                          <div className="mt-0.5 font-medium text-zinc-200">{sp.value}</div>
                        </div>
                      ))}
                    </div>

                    <div className="mt-4 flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 text-emerald-400">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                        {showroomProduct.stock} units ready in Chennai hub
                      </span>
                      <Link
                        to={`/product/${showroomProduct.slug}`}
                        className="font-semibold text-zinc-300 underline decoration-white/30 underline-offset-4 hover:text-[#C8FF00]"
                      >
                        Full Specs & PIN Check
                      </Link>
                    </div>
                  </div>

                  <div className="mt-7 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() =>
                        addItem(showroomProduct.id, showroomProduct.variants[0]?.id, 1, true)
                      }
                      className="inline-flex items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-3.5 text-xs font-bold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d]"
                    >
                      <ShoppingBag className="h-4 w-4" /> Add to Cart
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        addItem(showroomProduct.id, showroomProduct.variants[0]?.id, 1, false);
                        navigate('/cart');
                      }}
                      className="inline-flex items-center justify-center gap-2 rounded-full border border-white/20 bg-white/5 px-6 py-3.5 text-xs font-bold tracking-wider text-white uppercase transition hover:border-[#C8FF00]/60 hover:text-[#C8FF00]"
                    >
                      Buy Now <ArrowRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="arena-card mt-10 flex flex-col items-center justify-center rounded-3xl p-12 text-center">
              <span className="font-mono-label rounded-full border border-[#38BDF8]/35 bg-[#38BDF8]/12 px-3.5 py-1 text-[10px] tracking-[0.2em] text-[#7DD3FC] uppercase">
                Catalogue Ready
              </span>
              <h3 className="mt-4 font-display text-3xl font-bold text-white uppercase">
                No Products Added Yet
              </h3>
              <p className="mt-2 max-w-md text-sm text-slate-300">
                Product photos, prices, variants, and descriptions added by the website owner through the Admin Portal will appear here.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* 3. SPORTS CATEGORIES UNIVERSE */}
      <section
        id="categories"
        className="reveal-section relative border-t border-slate-300/15 bg-transparent py-20 sm:py-28"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
            <div>
              <span className="font-mono-label text-xs tracking-[0.24em] text-[#38BDF8] uppercase">
                // 02 · Sports Arenas
              </span>
              <h2 className="mt-2 font-display text-4xl font-extrabold tracking-tight text-white uppercase sm:text-6xl">
                Choose Your Arena
              </h2>
            </div>
            <Link
              to="/shop"
              className="inline-flex items-center gap-2 text-xs font-bold tracking-wider text-slate-200 uppercase transition hover:text-[#C8FF00]"
            >
              View All Categories <ArrowUpRight className="h-4 w-4" />
            </Link>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {categories.map((cat, idx) => (
              <Link
                key={cat.id}
                to={`/shop?category=${cat.slug}`}
                className="group relative flex h-80 flex-col justify-between overflow-hidden rounded-3xl border border-slate-300/20 bg-[#0b1224] p-6 shadow-[0_18px_40px_rgba(2,6,23,0.45)] transition-all duration-500 hover:-translate-y-1.5 hover:border-[#C8FF00]/50"
              >
                <img
                  src={cat.image}
                  alt={cat.name}
                  loading="lazy"
                  className="absolute inset-0 h-full w-full object-cover opacity-55 transition-transform duration-700 ease-out group-hover:scale-110 group-hover:opacity-75"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#060913] via-[#060913]/55 to-[#060913]/30"
                />

                <div className="relative z-10 flex items-center justify-between">
                  <span className="font-mono-label text-[10px] tracking-[0.2em] text-[#7DD3FC] uppercase">
                    0{idx + 1} · {cat.environmentLabel}
                  </span>
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/25 bg-[#060913]/65 text-white transition group-hover:border-[#C8FF00] group-hover:bg-[#C8FF00] group-hover:text-black">
                    <ArrowUpRight className="h-4 w-4" />
                  </span>
                </div>

                <div className="relative z-10">
                  <h3 className="font-display text-3xl font-extrabold tracking-tight text-white uppercase group-hover:text-[#C8FF00]">
                    {cat.name}
                  </h3>
                  <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-200">
                    {cat.tagline}
                  </p>
                  <div className="font-mono-label mt-3 text-[10px] tracking-widest text-slate-300 uppercase">
                    {products.filter((p) => p.categorySlug === cat.slug).length} Products →
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* 4. FEATURED PRODUCTS (TABBED) */}
      <section className="reveal-section arena-section-alt border-t border-[#38BDF8]/20 py-20 sm:py-28">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
            <div>
              <span className="font-mono-label text-xs tracking-[0.24em] text-[#38BDF8] uppercase">
                // 03 · Pro Drop Showcase
              </span>
              <h2 className="mt-2 font-display text-4xl font-extrabold tracking-tight text-white uppercase sm:text-6xl">
                Featured Equipment
              </h2>
            </div>

            <div className="flex flex-wrap gap-2">
              {FEATURED_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-full px-4 py-2 text-xs font-semibold tracking-wider uppercase transition ${
                    activeTab === tab.id
                      ? 'bg-[#C8FF00] text-black'
                      : 'border border-white/15 bg-white/5 text-zinc-300 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {featuredProducts.length > 0 ? (
            <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {featuredProducts.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          ) : (
            <div className="arena-card mt-10 rounded-3xl p-12 text-center">
              <p className="font-display text-2xl font-bold text-white uppercase">
                No Featured Products Yet
              </p>
              <p className="mt-2 text-sm text-slate-300">
                Products added and published from the Admin Portal will populate here automatically.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* 5. CINEMATIC COLLECTION STAGE + WHY CHOOSE US */}
      <section
        id="why-choose-us"
        className="collection-stage reveal-section relative overflow-hidden border-t border-slate-300/15 bg-transparent py-20 sm:py-28"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12">
            <div className="relative overflow-hidden rounded-3xl border border-[#38BDF8]/25 shadow-[0_24px_60px_rgba(2,6,23,0.65)] lg:col-span-6">
              <img
                src="/images/hero-arena.jpg"
                alt="Yuva360 Sports Club Stadium Engineering"
                className="collection-parallax h-[420px] w-full scale-110 object-cover sm:h-[520px]"
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#060913] via-transparent to-transparent" />
              <div className="arena-glass absolute right-5 bottom-5 left-5 rounded-2xl border border-[#38BDF8]/25 p-5">
                <div className="font-mono-label text-[10px] tracking-[0.2em] text-[#C8FF00] uppercase">
                  OUR COLLECTION · MATCH CALIBRATED
                </div>
                <p className="mt-1.5 text-sm font-medium text-white">
                  Every bat, ball, carbon frame, and iron dumbbell is weight-checked at the Yuva360 Sports Club hub prior to dispatch.
                </p>
              </div>
            </div>

            <div className="lg:col-span-6">
              <span className="font-mono-label text-xs tracking-[0.24em] text-[#38BDF8] uppercase">
                // 04 · Why Choose Us
              </span>
              <h2 className="mt-2 font-display text-4xl font-extrabold tracking-tight text-white uppercase sm:text-6xl">
                Built Around Real Athletes
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-slate-300">
                Yuva360 Sports Club pairs championship sports hardware with reliable Tamil Nadu PIN-code delivery and transparent tracking.
              </p>

              <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {[
                  {
                    icon: Truck,
                    title: 'Own Delivery Team',
                    desc: 'Direct PIN-code delivery across Tamil Nadu with proactive 1-day-prior and day-of reminders.',
                  },
                  {
                    icon: Shield,
                    title: 'Zero Fake Specs',
                    desc: 'Exact willow grades, verified gram weights, and transparent stock counts per variant.',
                  },
                  {
                    icon: Zap,
                    title: 'Live Stock & Pricing',
                    desc: 'Real-time owner-managed pricing, variant stock counts, and multi-photo zoom inspection.',
                  },
                  {
                    icon: Award,
                    title: 'Easy Refund & Exchange',
                    desc: 'Need another shoe size or bat weight? Instant policy-backed exchange portal.',
                  },
                ].map(({ icon: Icon, title, desc }, i) => (
                  <div
                    key={title}
                    className="arena-card rounded-2xl p-5 hover:border-[#C8FF00]/45"
                  >
                    <Icon className={`h-5 w-5 ${i % 2 === 0 ? 'text-[#C8FF00]' : 'text-[#38BDF8]'}`} />
                    <h3 className="mt-3 text-sm font-bold tracking-wide text-white uppercase">
                      {title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 6. TOP SPORTS BRANDS MARQUEE */}
      {TOP_BRANDS.length > 0 && (
        <section className="arena-section-alt overflow-hidden border-y border-[#38BDF8]/20 py-10">
          <div className="mx-auto mb-5 max-w-7xl px-4 text-center sm:px-6 lg:px-8">
            <span className="font-mono-label text-[11px] tracking-[0.26em] text-[#7DD3FC] uppercase">
              TOP SPORTS BRANDS IN OUR ARENA
            </span>
          </div>
          <div className="flex w-max animate-marquee items-center gap-14 whitespace-nowrap">
            {[...TOP_BRANDS, ...TOP_BRANDS, ...TOP_BRANDS].map((brand, i) => (
              <span
                key={`${brand}-${i}`}
                className="font-display text-3xl font-extrabold tracking-[0.14em] text-slate-400 uppercase transition hover:text-[#C8FF00] sm:text-4xl"
              >
                {brand}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* 7. CUSTOMER REVIEWS */}
      <section className="reveal-section bg-transparent py-20 sm:py-28">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div>
              <span className="font-mono-label text-xs tracking-[0.24em] text-[#38BDF8] uppercase">
                // 05 · Field Tested
              </span>
              <h2 className="mt-2 font-display text-4xl font-extrabold tracking-tight text-white uppercase sm:text-6xl">
                Customer Reviews
              </h2>
            </div>
            {SAMPLE_REVIEWS.length > 0 && (
              <div className="flex items-center gap-2 text-sm text-zinc-300">
                <div className="flex text-[#C8FF00]">
                  {[1, 2, 3, 4, 5].map((s) => (
                    <Star key={s} className="h-4 w-4 fill-current" />
                  ))}
                </div>
                <span className="font-semibold text-white">4.9 / 5</span>
                <span className="text-zinc-500">across Tamil Nadu</span>
              </div>
            )}
          </div>

          {SAMPLE_REVIEWS.length > 0 ? (
            <div className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-4">
              {SAMPLE_REVIEWS.map((rev) => (
                <blockquote
                  key={rev.id}
                  className="arena-card flex flex-col justify-between rounded-3xl p-6"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <div className="flex gap-0.5 text-[#C8FF00]">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <Star key={n} className="h-3.5 w-3.5 fill-current" />
                        ))}
                      </div>
                      <span className="font-mono-label text-[10px] tracking-wider text-zinc-400 uppercase">
                        {rev.city}
                      </span>
                    </div>
                    <h3 className="mt-4 text-sm font-bold text-white">{rev.title}</h3>
                    <p className="mt-2 text-xs leading-relaxed text-zinc-400">“{rev.comment}”</p>
                  </div>

                  <footer className="mt-5 flex items-center justify-between border-t border-white/10 pt-3.5 text-xs">
                    <div>
                      <div className="font-semibold text-zinc-200">{rev.author}</div>
                      <div className="text-[11px] text-zinc-400">{rev.sport}</div>
                    </div>
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  </footer>
                </blockquote>
              ))}
            </div>
          ) : (
            <div className="arena-card mt-10 rounded-3xl p-10 text-center">
              <p className="font-display text-2xl font-bold text-white uppercase">
                No Customer Reviews Yet
              </p>
              <p className="mt-2 text-sm text-zinc-400">
                Verified athlete feedback will appear here once customers receive their orders.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* 8. SPECIAL OFFERS & NEWSLETTER */}
      <section className="reveal-section arena-section-alt border-t border-[#38BDF8]/20 py-20 sm:py-28">
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-8 px-4 sm:px-6 lg:grid-cols-12 lg:px-8">
          {/* Special Offer Banner */}
          <div className="relative flex flex-col justify-between overflow-hidden rounded-3xl border border-[#C8FF00]/40 bg-gradient-to-br from-[#17230d] via-[#0c162e] to-[#081124] p-8 shadow-[inset_0_1px_0_rgba(200,255,0,0.16),0_22px_50px_rgba(2,6,23,0.55)] sm:p-10 lg:col-span-7">
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#C8FF00] px-3 py-1 font-mono-label text-[10px] font-bold tracking-widest text-black uppercase">
                <Sparkles className="h-3 w-3" /> Special Season Offers
              </span>
              <h2 className="mt-5 font-display text-4xl leading-[0.92] font-extrabold text-white uppercase sm:text-5xl">
                Owner-Curated Deals & Bundles
              </h2>
              <p className="mt-3 max-w-md text-sm leading-relaxed text-slate-200">
                Discounts and special match-day bundles set in the Admin Portal will appear here with direct Tamil Nadu delivery.
              </p>
            </div>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                to="/shop?offers=true"
                className="inline-flex items-center gap-2 rounded-full bg-[#C8FF00] px-7 py-3.5 text-xs font-bold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d]"
              >
                Shop Special Offers <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>

          {/* Newsletter Subscription */}
          <div className="arena-card flex flex-col justify-between rounded-3xl p-8 sm:p-10 lg:col-span-5">
            <div>
              <span className="font-mono-label text-xs tracking-[0.22em] text-[#38BDF8] uppercase">
                // Locker Dispatch
              </span>
              <h3 className="mt-3 font-display text-3xl font-extrabold text-white uppercase sm:text-4xl">
                Join The Arena List
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-300">
                Early access to limited-run willow clefts, marathon shoe drops, and district tournament promos.
              </p>
            </div>

            <form onSubmit={handleNewsletter} className="mt-7 space-y-3">
              <div className="flex flex-col gap-2.5 sm:flex-row">
                <input
                  type="email"
                  value={newsletterEmail}
                  onChange={(e) => {
                    setNewsletterEmail(e.target.value);
                    if (newsletterStatus !== 'idle') setNewsletterStatus('idle');
                  }}
                  placeholder="athlete@domain.com"
                  aria-label="Email address for newsletter"
                  className="w-full rounded-full border border-white/15 bg-black/60 px-5 py-3 text-sm text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                />
                <button
                  type="submit"
                  className="shrink-0 rounded-full bg-white px-6 py-3 text-xs font-bold tracking-wider text-black uppercase transition hover:bg-[#C8FF00]"
                >
                  Subscribe
                </button>
              </div>
              {newsletterStatus === 'success' && (
                <p className="text-xs font-medium text-emerald-400">
                  Subscribed! You're on the early-drop list.
                </p>
              )}
              {newsletterStatus === 'error' && (
                <p className="text-xs font-medium text-red-400">
                  Please enter a valid email address.
                </p>
              )}
            </form>
          </div>
        </div>
      </section>
    </div>
  );
};
