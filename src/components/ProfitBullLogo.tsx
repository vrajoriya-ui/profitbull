import React, { useState } from 'react';

interface ProfitBullLogoProps {
  variant?: 'mark' | 'lockup';
  size?: 'xs' | 'sm' | 'md' | 'lg';
  subtitle?: string;
  className?: string;
}

export const PROFIT_BULL_LOGO_SRC =
  '/assets/aistudio/watermarked_img_6900054152650388836_04e82bb0.png';

const SIZE_MAP = {
  xs: { box: 30, title: 'text-sm', sub: 'text-[10px]', radius: 'rounded-lg' },
  sm: { box: 36, title: 'text-base', sub: 'text-[11px]', radius: 'rounded-lg' },
  md: { box: 48, title: 'text-xl', sub: 'text-xs', radius: 'rounded-xl' },
  lg: { box: 72, title: 'text-2xl', sub: 'text-xs', radius: 'rounded-2xl' },
} as const;

export const ProfitBullLogo: React.FC<ProfitBullLogoProps> = ({
  variant = 'lockup',
  size = 'sm',
  subtitle,
  className = '',
}) => {
  const cfg = SIZE_MAP[size];
  const [imgFailed, setImgFailed] = useState(false);

  const mark = (
    <div
      style={{ width: cfg.box, height: cfg.box }}
      className={`relative shrink-0 ${cfg.radius} bg-[#0B0E14] border border-amber-500/35 shadow-[0_6px_18px_-6px_rgba(245,158,11,0.35)] flex items-center justify-center overflow-hidden`}
    >
      {!imgFailed ? (
        <img
          src={PROFIT_BULL_LOGO_SRC}
          alt="Profit Bull logo"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover select-none"
        />
      ) : (
        <span className="font-display font-extrabold text-amber-400 text-xs tracking-tight select-none">
          PB
        </span>
      )}
    </div>
  );

  if (variant === 'mark') {
    return <div className={`inline-flex items-center ${className}`}>{mark}</div>;
  }

  return (
    <div className={`inline-flex items-center gap-2.5 min-w-0 ${className}`}>
      {mark}
      <div className="min-w-0 leading-tight text-left">
        <div
          className={`font-display font-extrabold tracking-tight text-white whitespace-nowrap ${cfg.title}`}
        >
          PROFIT <span className="text-amber-400">BULL</span>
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
