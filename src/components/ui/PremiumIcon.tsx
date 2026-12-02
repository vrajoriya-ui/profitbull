import React from 'react';
import type { LucideIcon } from 'lucide-react';

export const PB_ICON_STROKE = 1.75;

export type IconTone = 'navy' | 'green' | 'red' | 'orange' | 'blue';
export type IconBadgeSize = 'xs' | 'sm' | 'md' | 'lg';

const TONE_CLASSES: Record<IconTone, string> = {
  navy: 'bg-[#111B30] border-slate-700/70 text-slate-200',
  green: 'bg-emerald-500/12 border-emerald-500/25 text-emerald-400',
  red: 'bg-rose-500/12 border-rose-500/25 text-rose-400',
  orange: 'bg-orange-500/12 border-orange-500/25 text-orange-400',
  blue: 'bg-sky-500/12 border-sky-500/25 text-sky-400',
};

const SIZE_CLASSES: Record<IconBadgeSize, { box: string; icon: number }> = {
  xs: { box: 'w-6 h-6 rounded-md', icon: 13 },
  sm: { box: 'w-7 h-7 rounded-lg', icon: 14 },
  md: { box: 'w-8 h-8 rounded-lg', icon: 16 },
  lg: { box: 'w-9 h-9 rounded-xl', icon: 18 },
};

interface IconBadgeProps {
  icon: LucideIcon;
  tone?: IconTone;
  size?: IconBadgeSize;
  strokeWidth?: number;
  className?: string;
  iconClassName?: string;
  interactive?: boolean;
}

/**
 * Modern thin-line Lucide icon inside a subtle rounded-square container.
 * Uses consistent stroke width, crisp contrast on navy surfaces, and optional tap animation.
 */
export const IconBadge: React.FC<IconBadgeProps> = ({
  icon: Icon,
  tone = 'navy',
  size = 'md',
  strokeWidth = PB_ICON_STROKE,
  className = '',
  iconClassName = '',
  interactive = false,
}) => {
  const { box, icon: iconSize } = SIZE_CLASSES[size];
  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center border shrink-0 transition-transform duration-150 ${box} ${TONE_CLASSES[tone]} ${
        interactive ? 'pb-icon-press' : ''
      } ${className}`}
    >
      <Icon size={iconSize} strokeWidth={strokeWidth} className={iconClassName} />
    </span>
  );
};
