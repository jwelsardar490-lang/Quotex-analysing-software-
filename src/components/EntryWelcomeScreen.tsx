import React from 'react';

const LOGO_SRC = '/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg';

export const EntryWelcomeScreen: React.FC = () => {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Welcome to RA DRACO X AI PRO"
      className="ra-entry-welcome-shell ra-fullscreen-viewport fixed inset-0 w-full bg-[#060608] flex flex-col items-center justify-center px-6 py-8 text-center overflow-hidden select-none"
    >
      {/* Subtle radial crimson atmospheric lighting (GPU-cheap, no blur filter) */}
      <div
        aria-hidden="true"
        className="ra-entry-welcome-glow pointer-events-none absolute inset-0"
      />

      {/* Minimal futuristic horizontal scan hairline */}
      <div
        aria-hidden="true"
        className="ra-entry-welcome-scanline pointer-events-none absolute inset-x-0 top-1/2 h-px"
      />

      {/* Center branding emblem & headline */}
      <div className="ra-entry-welcome-core relative z-10 flex flex-col items-center max-w-2xl w-full">
        <div className="relative flex items-center justify-center w-36 h-36 sm:w-44 sm:h-44">
          <div
            aria-hidden="true"
            className="ra-entry-welcome-ring-outer absolute inset-0 rounded-full border border-red-500/20 border-t-red-500/90 border-l-red-600/45"
          />
          <div
            aria-hidden="true"
            className="ra-entry-welcome-ring-inner absolute inset-3 rounded-full border border-dashed border-red-400/45"
          />
          <div
            aria-hidden="true"
            className="ra-entry-welcome-halo absolute inset-4 rounded-full"
          />
          <img
            src={LOGO_SRC}
            alt="RA DRACO X AI PRO"
            loading="eager"
            decoding="sync"
            fetchPriority="high"
            className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-3xl object-contain bg-[#060608] border border-red-500/65 shadow-[0_0_28px_rgba(239,68,68,0.45)]"
          />
        </div>

        <p className="mt-7 font-display text-xs sm:text-sm font-bold uppercase tracking-[0.42em] text-red-400/90">
          WELCOME TO
        </p>

        <h1 className="sr-only">WELCOME TO RA DRACO X AI PRO</h1>

        <p
          aria-hidden="true"
          className="ra-entry-welcome-title mt-1.5 font-display text-4xl sm:text-6xl font-extrabold uppercase tracking-[0.14em] text-white leading-none"
        >
          RA DRACO <span className="text-red-500">X AI</span> PRO
        </p>

        <div
          aria-hidden="true"
          className="relative mt-6 w-44 sm:w-56 h-[2px] rounded-full bg-red-950/80 overflow-hidden"
        >
          <div className="ra-entry-welcome-bar h-full w-full origin-left bg-gradient-to-r from-red-800 via-red-500 to-red-200" />
        </div>
      </div>
    </div>
  );
};
