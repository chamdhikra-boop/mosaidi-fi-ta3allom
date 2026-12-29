import React from 'react';

/**
 * Purely visual, non-interactive storybook SVG motifs (stars, clouds, hearts, flowers,
 * and playful smiling fruits). All containers use aria-hidden="true" and pointer-events-none
 * so they never interfere with reading, tapping, or accessibility.
 */

export const SmilingCloudSvg: React.FC<{ className?: string }> = ({ className = 'h-14 w-20' }) => (
  <svg viewBox="0 0 96 64" className={className} fill="none" aria-hidden="true">
    <path
      d="M25 50h46a14 14 0 0 0 3.2-27.6A20 20 0 0 0 35 17a16 16 0 0 0-10 33z"
      fill="#FFFFFF"
      stroke="#BAE6FD"
      strokeWidth="2.5"
    />
    <circle cx="40" cy="36" r="2" fill="#475569" />
    <circle cx="56" cy="36" r="2" fill="#475569" />
    <circle cx="35.5" cy="39" r="2.2" fill="#FBCFE8" />
    <circle cx="60.5" cy="39" r="2.2" fill="#FBCFE8" />
    <path d="M45 39.5c1.6 2 4.4 2 6 0" stroke="#475569" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

export const SmilingStarSvg: React.FC<{ className?: string }> = ({ className = 'h-12 w-12' }) => (
  <svg viewBox="0 0 56 56" className={className} fill="none" aria-hidden="true">
    <path
      d="M28 5l6.2 13.3 14.6 1.8-10.8 10.1 2.8 14.5L28 37.6l-12.8 7.1 2.8-14.5L7.2 20.1l14.6-1.8z"
      fill="#FDE047"
      stroke="#F59E0B"
      strokeWidth="2.2"
      strokeLinejoin="round"
    />
    <circle cx="23.5" cy="26" r="1.7" fill="#78350F" />
    <circle cx="32.5" cy="26" r="1.7" fill="#78350F" />
    <path d="M25.5 29.5c1.4 1.6 3.6 1.6 5 0" stroke="#78350F" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const CuteHeartSvg: React.FC<{ className?: string; color?: string }> = ({
  className = 'h-8 w-8',
  color = '#F9A8D4',
}) => (
  <svg viewBox="0 0 40 40" className={className} fill="none" aria-hidden="true">
    <path
      d="M20 34s-12.5-7.8-14.5-16C3.8 11.4 9.2 6.5 15 8.5c2.2.8 3.9 2.4 5 4.2 1.1-1.8 2.8-3.4 5-4.2 5.8-2 11.2 2.9 9.5 9.5C32.5 26.2 20 34 20 34z"
      fill={color}
      stroke="#F472B6"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
  </svg>
);

export const DaisyFlowerSvg: React.FC<{ className?: string; petalColor?: string }> = ({
  className = 'h-10 w-10',
  petalColor = '#FBCFE8',
}) => (
  <svg viewBox="0 0 48 48" className={className} fill="none" aria-hidden="true">
    <circle cx="24" cy="11" r="6" fill={petalColor} />
    <circle cx="35" cy="18" r="6" fill={petalColor} />
    <circle cx="31" cy="31" r="6" fill={petalColor} />
    <circle cx="17" cy="31" r="6" fill={petalColor} />
    <circle cx="13" cy="18" r="6" fill={petalColor} />
    <circle cx="24" cy="22" r="6.5" fill="#FDE047" stroke="#F59E0B" strokeWidth="1.5" />
    <circle cx="22" cy="21.5" r="1" fill="#78350F" />
    <circle cx="26" cy="21.5" r="1" fill="#78350F" />
    <path d="M22.5 24c1 1 2 1 3 0" stroke="#78350F" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

export const CuteStrawberrySvg: React.FC<{ className?: string }> = ({ className = 'h-9 w-9' }) => (
  <svg viewBox="0 0 48 48" className={className} fill="none" aria-hidden="true">
    <path
      d="M24 42c-8.5 0-14-10.5-14-19.5C10 15.8 15.8 12 24 12s14 3.8 14 10.5C38 31.5 32.5 42 24 42z"
      fill="#FB7185"
      stroke="#E11D48"
      strokeWidth="2"
    />
    <path
      d="M15 13c2.5-3.5 5.5-5 9-5s6.5 1.5 9 5l-5 2.5L24 12l-4 3.5L15 13z"
      fill="#34D399"
      stroke="#059669"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <circle cx="19.5" cy="24" r="1.4" fill="#4C0519" />
    <circle cx="28.5" cy="24" r="1.4" fill="#4C0519" />
    <path d="M22 27.5c1.2 1.3 2.8 1.3 4 0" stroke="#4C0519" strokeWidth="1.4" strokeLinecap="round" />
    <circle cx="17" cy="31" r="1" fill="#FFE4E6" />
    <circle cx="24" cy="34.5" r="1" fill="#FFE4E6" />
    <circle cx="31" cy="31" r="1" fill="#FFE4E6" />
  </svg>
);

export const CuteAppleSvg: React.FC<{ className?: string }> = ({ className = 'h-9 w-9' }) => (
  <svg viewBox="0 0 48 48" className={className} fill="none" aria-hidden="true">
    <path d="M24 13c0-4 2-6 4.5-7" stroke="#92400E" strokeWidth="2.2" strokeLinecap="round" />
    <path d="M25 11c3.5-3 8-2.5 9 1-4 1.5-7 1-9-1z" fill="#4ADE80" stroke="#16A34A" strokeWidth="1.4" />
    <path
      d="M24 14c-3.5-1.5-11 0-12 9-1.2 10.5 5 18 10 18 1.4 0 2-.8 2-.8s.6.8 2 .8c5 0 11.2-7.5 10-18-1-9-8.5-10.5-12-9z"
      fill="#F87171"
      stroke="#DC2626"
      strokeWidth="2"
    />
    <circle cx="19.5" cy="25" r="1.4" fill="#450A0A" />
    <circle cx="28.5" cy="25" r="1.4" fill="#450A0A" />
    <path d="M22 28.5c1.2 1.2 2.8 1.2 4 0" stroke="#450A0A" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const CuteOrangeSvg: React.FC<{ className?: string }> = ({ className = 'h-9 w-9' }) => (
  <svg viewBox="0 0 48 48" className={className} fill="none" aria-hidden="true">
    <circle cx="24" cy="26" r="14" fill="#FDBA74" stroke="#EA580C" strokeWidth="2" />
    <path d="M24 12c2.5-4 7-4 9-1-3 2-6 2.5-9 1z" fill="#4ADE80" stroke="#16A34A" strokeWidth="1.4" />
    <circle cx="19.5" cy="25.5" r="1.4" fill="#431407" />
    <circle cx="28.5" cy="25.5" r="1.4" fill="#431407" />
    <path d="M22 29c1.2 1.2 2.8 1.2 4 0" stroke="#431407" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const CuteBananaSvg: React.FC<{ className?: string }> = ({ className = 'h-9 w-9' }) => (
  <svg viewBox="0 0 48 48" className={className} fill="none" aria-hidden="true">
    <path
      d="M12 32c7 6 20 5 26-7 2-4 2-9 0-12l-3-2c-1 5-4 12-12 16-5 2.5-9 2-12 1l1 4z"
      fill="#FDE047"
      stroke="#CA8A04"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    <circle cx="24" cy="28.5" r="1.2" fill="#713F12" />
    <circle cx="29.5" cy="25.5" r="1.2" fill="#713F12" />
    <path d="M26 30c1 .8 2.4.5 3-.5" stroke="#713F12" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

export const CuteWatermelonSvg: React.FC<{ className?: string }> = ({ className = 'h-9 w-9' }) => (
  <svg viewBox="0 0 48 48" className={className} fill="none" aria-hidden="true">
    <path
      d="M8 24a16 16 0 0 0 32 0H8z"
      fill="#4ADE80"
      stroke="#15803D"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    <path d="M11.5 24a12.5 12.5 0 0 0 25 0h-25z" fill="#FDA4AF" />
    <circle cx="19" cy="28" r="1.2" fill="#4C0519" />
    <circle cx="29" cy="28" r="1.2" fill="#4C0519" />
    <path d="M22.5 30.5c1 1 2 1 3 0" stroke="#4C0519" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

/**
 * Outer-edge decorative storybook backdrop rendered behind the main workspace.
 */
export const KidBackgroundDecorations: React.FC = () => (
  <div
    aria-hidden="true"
    className="pointer-events-none fixed inset-0 z-0 select-none overflow-hidden"
  >
    {/* Top Left: Smiling Cloud & Twinkling Star */}
    <SmilingCloudSvg className="absolute left-3 top-20 h-12 w-18 opacity-80 sm:left-6 sm:top-24 sm:h-14 sm:w-22" />
    <SmilingStarSvg className="hidden md:block absolute left-10 top-44 h-11 w-11 opacity-75" />

    {/* Top Right: Pastel Daisy & Soft Heart */}
    <DaisyFlowerSvg
      className="absolute right-3 top-20 h-10 w-10 opacity-75 sm:right-8 sm:top-24 sm:h-12 sm:w-12"
      petalColor="#DDD6FE"
    />
    <CuteHeartSvg className="hidden md:block absolute right-14 top-44 h-7 w-7 opacity-75" color="#FBCFE8" />

    {/* Mid Left & Right Edges (Desktop / Tablet wide margins only) */}
    <CuteStrawberrySvg className="hidden xl:block absolute left-8 top-[46%] h-10 w-10 opacity-70" />
    <CuteOrangeSvg className="hidden xl:block absolute right-8 top-[42%] h-10 w-10 opacity-70" />

    {/* Bottom Margins */}
    <CuteBananaSvg className="hidden lg:block absolute left-8 bottom-20 h-10 w-10 opacity-70" />
    <CuteWatermelonSvg className="hidden lg:block absolute right-10 bottom-20 h-10 w-10 opacity-70" />
    <DaisyFlowerSvg
      className="hidden md:block absolute left-20 bottom-8 h-9 w-9 opacity-65"
      petalColor="#BAE6FD"
    />
    <CuteHeartSvg className="hidden md:block absolute right-24 bottom-8 h-7 w-7 opacity-65" color="#FDE68A" />
  </div>
);

/**
 * Subtle decorative row of smiling fruits & flowers used inside decorative card corners/accents.
 */
export const PlayfulFruitGarland: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div aria-hidden="true" className={`flex items-center gap-1.5 ${className}`}>
    <CuteStrawberrySvg className="h-6 w-6" />
    <CuteAppleSvg className="h-6 w-6" />
    <CuteOrangeSvg className="h-6 w-6" />
    <CuteBananaSvg className="h-6 w-6" />
    <CuteWatermelonSvg className="h-6 w-6" />
  </div>
);
