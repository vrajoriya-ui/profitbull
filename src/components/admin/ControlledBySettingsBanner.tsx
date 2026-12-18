import React from 'react';
import { Lock, SlidersHorizontal } from 'lucide-react';
import { PB_ICON_STROKE } from '../ui/PremiumIcon';

interface ControlledBySettingsBannerProps {
  moduleName: string;
  moduleEnabled?: boolean;
  summaryText?: string;
}

export const ControlledBySettingsBanner: React.FC<ControlledBySettingsBannerProps> = ({
  moduleName,
  moduleEnabled,
  summaryText,
}) => {
  const handleJumpToSettings = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('profitbull:open-settings-console'));
    }
  };

  return (
    <div className="rounded-xl bg-[#091020] border border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200 whitespace-nowrap">
          <Lock size={13} strokeWidth={PB_ICON_STROKE} className="text-orange-400 shrink-0" />
          <span>Controlled via Settings Console</span>
        </span>
        <span className="text-slate-600 hidden sm:inline">|</span>
        <span className="text-slate-400 truncate">
          {moduleName}
          {summaryText ? ` · ${summaryText}` : ' — read-only monitoring view'}
        </span>
        {typeof moduleEnabled === 'boolean' && (
          <span
            className={`font-mono text-[11px] font-semibold whitespace-nowrap ${
              moduleEnabled ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            ({moduleEnabled ? 'Module ON' : 'Module OFF — Orders Blocked'})
          </span>
        )}
      </div>

      <button
        type="button"
        onClick={handleJumpToSettings}
        className="h-8 px-3 rounded-lg bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors shrink-0"
      >
        <SlidersHorizontal size={12} strokeWidth={PB_ICON_STROKE} />
        <span>Open Settings Console</span>
      </button>
    </div>
  );
};

export default ControlledBySettingsBanner;
