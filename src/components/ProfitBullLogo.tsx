import React from 'react';

interface ProfitBullLogoProps {
  variant?: 'mark' | 'lockup';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  subtitle?: string;
  className?: string;
}

const SIZE_MAP = {
  xs: { box: 28, title: 'text-sm', sub: 'text-[10px]' },
  sm: { box: 34, title: 'text-base', sub: 'text-[11px]' },
  md: { box: 42, title: 'text-xl', sub: 'text-xs' },
  lg: { box: 52, title: 'text-2xl', sub: 'text-xs' },
} as const;

export const ProfitBullLogo: React.FC<ProfitBullLogoProps> = ({
  variant = 'lockup',
  size = 'sm',
  subtitle,
  className = '',
}) => {
  const cfg = SIZE_MAP[size];

  const mark = (
    <div
      style={{ width: cfg.box, height: cfg.box }}
      className="relative shrink-0 rounded-xl bg-gradient-to-br from-[#0F1B33] via-[#0B1325] to-[#060B16] border border-slate-700/80 shadow-[0_6px_18px_-6px_rgba(249,115,22,0.35)] flex items-center justify-center overflow-hidden"
    >
      <svg
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-[78%] h-[78%]"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="pbHornGrad" x1="6" y1="8" x2="42" y2="34" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FB923C" />
            <stop offset="55%" stopColor="#F97316" />
            <stop offset="100%" stopColor="#EA580C" />
          </linearGradient>
          <linearGradient id="pbCandleGrad" x1="12" y1="40" x2="40" y2="14" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#059669" />
            <stop offset="100%" stopColor="#34D399" />
          </linearGradient>
        </defs>

        {/* Geometric Bull Horns */}
        <path
          d="M8 13C10.5 18.5 14.5 21.5 20.5 22H27.5C33.5 21.5 37.5 18.5 40 13C38.8 19.6 34.5 24.4 29.2 25.8L24 33.5L18.8 25.8C13.5 24.4 9.2 19.6 8 13Z"
          fill="url(#pbHornGrad)"
        />

        {/* Inner Shield Brow */}
        <path
          d="M17.5 23.5L24 30.2L30.5 23.5L27.2 22.8H20.8L17.5 23.5Z"
          fill="#0B1325"
          fillOpacity="0.45"
        />

        {/* Rising Momentum Bars / Bullish Pulse */}
        <rect x="13" y="34" width="4" height="7" rx="1.5" fill="#10B981" fillOpacity="0.55" />
        <rect x="22" y="32" width="4" height="9" rx="1.5" fill="#10B981" fillOpacity="0.82" />
        <rect x="31" y="27.5" width="4" height="13.5" rx="1.5" fill="url(#pbCandleGrad)" />

        {/* Subtle Breakout Arrow */}
        <path
          d="M30 27L35.5 21.5M35.5 21.5H31.5M35.5 21.5V25.5"
          stroke="#34D399"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );

  if (variant === 'mark') {
    return <div className={`inline-flex items-center ${className}`}>{mark}</div>;
  }

  return (
    <div className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      {mark}
      <div className="min-w-0 leading-tight text-left">
        <div className={`font-display font-extrabold tracking-tight text-white whitespace-nowrap ${cfg.title}`}>
          PROFIT <span className="text-orange-400">BULL</span>
        </div>
        {subtitle && (
          <div className={`text-slate-400 font-medium truncate ${cfg.sub}`}>
            {subtitle}
          </div>
        )}
      </div>
    </div>
  );
};
