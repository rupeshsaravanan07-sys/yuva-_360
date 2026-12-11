import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { getProductFallbackImage, handleProductImageError } from '../utils/productImages';

interface ProductPhotoStageProps {
  images: string[];
  productName: string;
  categorySlug?: string;
  badgeText?: string;
  className?: string;
}

/**
 * Interactive studio photo stage for owner-uploaded product photography.
 * Supports multi-image switching, subtle 3D perspective depth on hover,
 * and cursor/toggle zoom without requiring 3D model files.
 */
export const ProductPhotoStage: React.FC<ProductPhotoStageProps> = ({
  images,
  productName,
  categorySlug,
  badgeText = 'Studio Gallery',
  className = '',
}) => {
  const safeImages =
    images.length > 0 ? images : [getProductFallbackImage(categorySlug)];
  const [activeIdx, setActiveIdx] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [cursor, setCursor] = useState({ x: 50, y: 50 });
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });

  const currentSrc = safeImages[Math.min(activeIdx, safeImages.length - 1)];

  useEffect(() => {
    setActiveIdx(0);
  }, [images]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * 100;
    const py = ((e.clientY - rect.top) / rect.height) * 100;
    setCursor({ x: px, y: py });

    if (!zoomed) {
      const ry = ((px - 50) / 50) * 5;
      const rx = -((py - 50) / 50) * 5;
      setTilt({ rx, ry });
    }
  };

  const handleMouseLeave = () => {
    setTilt({ rx: 0, ry: 0 });
    setZoomed(false);
  };

  const prev = () =>
    setActiveIdx((i) => (i - 1 + safeImages.length) % safeImages.length);
  const next = () => setActiveIdx((i) => (i + 1) % safeImages.length);

  return (
    <div className="space-y-3">
      <div
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        onClick={() => setZoomed((z) => !z)}
        role="region"
        aria-label={`${productName} photo gallery`}
        className={`group relative overflow-hidden rounded-3xl border border-white/10 bg-[#08080c] select-none ${
          zoomed ? 'cursor-zoom-out' : 'cursor-zoom-in'
        } ${className}`}
        style={{ perspective: '1000px' }}
      >
        {/* Subtle studio radial spotlight following cursor */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 opacity-75 transition-opacity duration-300"
          style={{
            background: `radial-gradient(480px circle at ${cursor.x}% ${cursor.y}%, rgba(200,255,0,0.08), transparent 60%)`,
          }}
        />

        <div
          className="h-full w-full transition-transform duration-300 ease-out"
          style={
            zoomed
              ? {
                  transform: 'scale(1.8)',
                  transformOrigin: `${cursor.x}% ${cursor.y}%`,
                }
              : {
                  transform: `rotateX(${tilt.rx.toFixed(2)}deg) rotateY(${tilt.ry.toFixed(2)}deg) scale(1.02)`,
                }
          }
        >
          <img
            key={currentSrc}
            src={currentSrc}
            alt={`${productName} — image ${activeIdx + 1}`}
            onError={(e) => handleProductImageError(e, categorySlug)}
            className="h-full w-full object-cover"
          />
        </div>

        {/* Top-left label */}
        <div className="pointer-events-none absolute top-4 left-4 z-20 flex items-center gap-2 rounded-full border border-white/10 bg-black/60 px-3 py-1.5 backdrop-blur-md">
          <span className="h-1.5 w-1.5 rounded-full bg-[#C8FF00]" />
          <span className="font-mono-label text-[10px] tracking-[0.18em] text-zinc-200 uppercase">
            {badgeText}
          </span>
        </div>

        {/* Zoom toggle button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setZoomed((z) => !z);
          }}
          aria-label={zoomed ? 'Zoom out image' : 'Zoom in image'}
          className="absolute right-4 bottom-4 z-20 inline-flex h-9 items-center gap-1.5 rounded-full border border-white/15 bg-black/65 px-3 text-xs font-medium text-zinc-200 backdrop-blur-md transition hover:border-[#C8FF00]/60 hover:text-white"
        >
          {zoomed ? <ZoomOut className="h-3.5 w-3.5" /> : <ZoomIn className="h-3.5 w-3.5" />}
          <span>{zoomed ? 'Reset' : 'Zoom'}</span>
        </button>

        {/* Prev/Next Arrows when multiple photos */}
        {safeImages.length > 1 && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                prev();
              }}
              aria-label="Previous product photo"
              className="absolute top-1/2 left-3 z-20 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/60 text-white backdrop-blur-md transition hover:border-[#C8FF00] hover:text-[#C8FF00]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                next();
              }}
              aria-label="Next product photo"
              className="absolute top-1/2 right-3 z-20 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/60 text-white backdrop-blur-md transition hover:border-[#C8FF00] hover:text-[#C8FF00]"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </>
        )}
      </div>

      {/* Thumbnail Strip */}
      {safeImages.length > 1 && (
        <div className="flex gap-3">
          {safeImages.map((img, i) => (
            <button
              key={`${img}-${i}`}
              type="button"
              onClick={() => {
                setActiveIdx(i);
                setZoomed(false);
              }}
              className={`h-20 w-24 overflow-hidden rounded-2xl border transition ${
                activeIdx === i
                  ? 'border-[#C8FF00]'
                  : 'border-white/10 opacity-65 hover:opacity-100'
              }`}
            >
              <img
                src={img}
                alt={`${productName} thumbnail ${i + 1}`}
                onError={(e) => handleProductImageError(e, categorySlug)}
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
