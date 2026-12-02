import React from 'react';
import {
  Activity,
  Bot,
  ChartCandlestick,
  ChartNoAxesCombined,
  CreditCard,
  LayoutDashboard,
  LogOut,
  Radar,
  ShieldCheck,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { PB_ICON_STROKE } from './ui/PremiumIcon';
import { UserSubscriptionRecord } from '../types/scanner';
import { useSubscriptionCountdown } from '../utils/subscriptionCountdown';
import { useSubscriberLanguage } from '../i18n/LanguageContext';

export type AppTab =
  | 'dashboard'
  | 'pipeline'
  | 'alerts'
  | 'performance'
  | 'algo'
  | 'paper-trading'
  | 'subscriptions'
  | 'my-subscription';

interface HeaderProps {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  alertCount: number;
  algoPositionsCount?: number;
  isAdminSession?: boolean;
  pendingSubscriptionsCount?: number;
  activeSubscriber?: UserSubscriptionRecord | null;
  onExitSubscriberView?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  setActiveTab,
  alertCount,
  algoPositionsCount = 0,
  isAdminSession = false,
  pendingSubscriptionsCount = 0,
  activeSubscriber = null,
  onExitSubscriberView,
}) => {
  const { t } = useSubscriberLanguage();
  const countdown = useSubscriptionCountdown(!isAdminSession ? activeSubscriber : null);
  const showRenewBadge = Boolean(!isAdminSession && activeSubscriber && countdown.isExpiringSoon);
  const isCriticalUrgency = countdown.urgency === 'CRITICAL';

  const navItems: { id: AppTab; label: string; icon: LucideIcon; count?: number }[] = [
    { id: 'dashboard', label: t.nav.overview, icon: LayoutDashboard },
    { id: 'alerts', label: t.nav.signals, icon: Radar, count: alertCount > 0 ? alertCount : undefined },
    { id: 'algo', label: t.nav.autoBot, icon: Bot, count: algoPositionsCount > 0 ? algoPositionsCount : undefined },
    { id: 'paper-trading', label: t.nav.paperTrading, icon: ChartCandlestick },
    { id: 'performance', label: t.nav.performance, icon: ChartNoAxesCombined },
    ...(isAdminSession ? [{ id: 'pipeline' as AppTab, label: t.nav.pipeline, icon: Activity }] : []),
  ];

  return (
    <header className="sticky top-0 z-40 bg-[#050914]/95 backdrop-blur-md border-b border-slate-800/80">
      <div className="max-w-7xl mx-auto px-3 sm:px-5 h-12 sm:h-13 flex items-center justify-between gap-6">
        {/* Zone 1: Compact Single-Line Brand Wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab('dashboard')}
          className="font-display text-sm sm:text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer hover:text-orange-400 transition-colors duration-150 inline-flex items-center gap-2"
        >
          <img
            src="/pwa-192x192.png"
            alt="Profit Bull"
            className="w-6 h-6 rounded-md border border-orange-500/35 object-cover"
          />
          <span>
            Profit <span className="text-orange-400">Bull</span>
          </span>
        </button>

        {/* Zone 2: Clean Single-Line Navigation Links (Desktop) */}
        <nav
          aria-label="Primary Navigation"
          className="hidden md:flex items-center gap-5 h-full"
        >
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative h-full inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer pb-icon-press transition-colors duration-150 ${
                  isActive
                    ? 'text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <Icon
                  size={15}
                  strokeWidth={PB_ICON_STROKE}
                  className={isActive ? 'text-emerald-400' : 'text-slate-500'}
                />
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span className="font-mono text-[11px] tabular-nums text-orange-400 font-semibold">
                    ({item.count})
                  </span>
                )}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-orange-500 rounded-t-full"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Compact Primary Account Action + Logout */}
        <div className="flex items-center gap-2 shrink-0">
          {isAdminSession ? (
            <button
              type="button"
              onClick={() => setActiveTab('subscriptions')}
              className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer transition-colors duration-150 ${
                activeTab === 'subscriptions'
                  ? 'bg-orange-500 text-slate-950'
                  : 'bg-[#0b1120] hover:bg-slate-800 text-slate-100 border border-slate-800'
              }`}
            >
              <ShieldCheck
                size={14}
                strokeWidth={PB_ICON_STROKE}
                className={activeTab === 'subscriptions' ? 'text-slate-950' : 'text-emerald-400'}
              />
              <span>{t.nav.adminConsole}</span>
              {pendingSubscriptionsCount > 0 && (
                <span className="font-mono tabular-nums text-[11px] opacity-90">
                  ({pendingSubscriptionsCount})
                </span>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab('my-subscription')}
              className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer pb-icon-press transition-colors duration-150 ${
                activeTab === 'my-subscription'
                  ? 'bg-orange-500 text-slate-950'
                  : showRenewBadge
                  ? isCriticalUrgency
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-amber-400 hover:bg-amber-300 text-slate-950'
                  : 'bg-[#0b1120] hover:bg-slate-800 text-slate-100 border border-slate-800'
              }`}
            >
              <CreditCard
                size={14}
                strokeWidth={PB_ICON_STROKE}
                className={
                  activeTab === 'my-subscription' || (showRenewBadge && !isCriticalUrgency)
                    ? 'text-slate-950'
                    : showRenewBadge && isCriticalUrgency
                    ? 'text-white'
                    : 'text-emerald-400'
                }
              />
              <span>
                {showRenewBadge ? `${t.nav.renew} · ${countdown.compactCountdown}` : t.nav.myPlan}
              </span>
            </button>
          )}

          {onExitSubscriberView && (
            <button
              type="button"
              onClick={onExitSubscriberView}
              aria-label={t.common.logout}
              title={t.common.logout}
              className="min-h-[34px] px-2.5 py-1.5 rounded-lg border border-slate-800 bg-[#0b1120] hover:bg-rose-950/50 hover:border-rose-500/40 text-slate-300 hover:text-rose-200 text-xs font-medium whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 cursor-pointer pb-icon-press transition-colors duration-150"
            >
              <LogOut size={14} strokeWidth={PB_ICON_STROKE} />
              <span className="hidden sm:inline">{t.common.logout}</span>
            </button>
          )}
        </div>
      </div>

      {/* Mobile Admin Secondary Pipeline Strip */}
      {isAdminSession && (
        <div className="md:hidden border-t border-slate-800/70 px-3 py-1 flex items-center justify-between gap-2 text-[11px] bg-[#080d1a]">
          <span className="text-slate-400 font-medium">Admin Tools</span>
          <button
            type="button"
            onClick={() => setActiveTab('pipeline')}
            className={`px-2.5 py-0.5 rounded-md font-semibold cursor-pointer transition-colors ${
              activeTab === 'pipeline'
                ? 'bg-orange-500 text-slate-950'
                : 'bg-slate-800/80 text-slate-300 hover:text-white'
            }`}
          >
            {t.nav.pipeline}
          </button>
        </div>
      )}
    </header>
  );
};
