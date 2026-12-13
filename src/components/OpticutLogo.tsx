import React from 'react';

interface OpticutLogoProps {
  isDark: boolean;
  variant?: 'emblem' | 'full';
}

export const OpticutLogo: React.FC<OpticutLogoProps> = ({ isDark, variant = 'full' }) => {
  const primary = isDark ? '#38BDF8' : '#0F4C81';
  const secondary = isDark ? '#E2E8F0' : '#0F172A';
  const kerfAccent = isDark ? '#FB923C' : '#EA580C';
  const frameStroke = isDark ? '#334155' : '#CBD5E1';
  const frameBg = isDark ? '#14181E' : '#F8FAFC';

  const emblemSvg = (
    <svg
      viewBox="0 0 40 40"
      className={variant === 'emblem' ? 'w-9 h-9 shrink-0' : 'w-10 h-10 shrink-0'}
      aria-label="OPTICUT mark"
      fill="none"
    >
      <rect
        x="1.5"
        y="1.5"
        width="37"
        height="37"
        rx="8"
        fill={frameBg}
        stroke={frameStroke}
        strokeWidth="1.25"
      />
      {/* Precision nested slab block (top-left cut polygon) */}
      <path
        d="M8.5 11.5H23.5L16.5 22.5H8.5V11.5Z"
        fill={primary}
        fillOpacity={isDark ? 0.22 : 0.14}
        stroke={primary}
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      {/* Interlocking complementary remnant wedge */}
      <path
        d="M27.5 11.5H31.5V28.5H13.5L19.5 19.5L27.5 11.5Z"
        fill={secondary}
        fillOpacity={isDark ? 0.12 : 0.08}
        stroke={secondary}
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      {/* Precision laser/saw kerf diagonal line + target notch */}
      <line
        x1="10"
        y1="30.5"
        x2="30"
        y2="9.5"
        stroke={kerfAccent}
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="30" cy="9.5" r="2.2" fill={kerfAccent} />
    </svg>
  );

  if (variant === 'emblem') {
    return emblemSvg;
  }

  return (
    <div className="inline-flex items-center gap-3 select-none">
      {emblemSvg}
      <div className="flex flex-col leading-none">
        <span className="text-[15px] font-bold tracking-[0.12em] text-slate-900 dark:text-[#F0F3F7] font-display">
          OPTICUT
        </span>
        <span className="text-[10px] font-medium tracking-[0.14em] uppercase text-slate-500 dark:text-[#9CA3AF] mt-1">
          BY VINISIYA
        </span>
      </div>
    </div>
  );
};
