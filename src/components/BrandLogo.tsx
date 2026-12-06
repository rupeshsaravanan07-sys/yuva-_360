import React from 'react';

interface BrandLogoProps {
  subtitle?: string;
  size?: 'sm' | 'md' | 'lg';
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ subtitle, size = 'md' }) => {
  const badgeClass =
    size === 'sm'
      ? 'h-9 w-9'
      : size === 'lg'
        ? 'h-14 w-14'
        : 'h-11 w-11';
  const textClass =
    size === 'sm'
      ? 'text-lg'
      : size === 'lg'
        ? 'text-2xl sm:text-3xl'
        : 'text-xl';

  return (
    <span className="inline-flex items-center gap-2.5">
      <img
        src="/images/yuva360-logo.jpg"
        alt="Yuva360 Sports Turf Logo"
        className={`${badgeClass} shrink-0 rounded-full object-cover ring-1 ring-[#C8FF00]/40`}
      />
      <span className="flex flex-col leading-none">
        <span className={`font-display font-extrabold tracking-[0.12em] text-white uppercase ${textClass}`}>
          YUVA<span className="text-[#C8FF00]">360</span>{' '}
          <span className="font-semibold tracking-[0.08em] text-zinc-200">SPORTS CLUB</span>
        </span>
        {subtitle && (
          <span className="mt-0.5 font-mono-label text-[9px] tracking-[0.2em] text-zinc-400 uppercase">
            {subtitle}
          </span>
        )}
      </span>
    </span>
  );
};
