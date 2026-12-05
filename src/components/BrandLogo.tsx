import React from 'react';

interface BrandLogoProps {
  subtitle?: string;
  size?: 'sm' | 'md' | 'lg';
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ subtitle, size = 'md' }) => {
  const iconSize = size === 'sm' ? 20 : size === 'lg' ? 30 : 24;
  const textClass =
    size === 'sm'
      ? 'text-lg'
      : size === 'lg'
        ? 'text-2xl sm:text-3xl'
        : 'text-xl';

  return (
    <span className="inline-flex items-center gap-2.5">
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 32 32"
        fill="none"
        aria-hidden="true"
        className="shrink-0 text-[#C8FF00]"
      >
        <circle cx="16" cy="16" r="14" stroke="currentColor" strokeWidth="2.4" strokeDasharray="68 12" />
        <path
          d="M10.5 9.5L16 17.2L21.5 9.5H24.8L17.4 19.6V24.5H14.6V19.6L7.2 9.5H10.5Z"
          fill="#FFFFFF"
        />
        <circle cx="24.5" cy="7.5" r="2.2" fill="currentColor" />
      </svg>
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
