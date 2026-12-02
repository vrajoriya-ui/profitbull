import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Radar,
  Bot,
  ChartCandlestick,
  ChartNoAxesCombined,
  CreditCard,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { PB_ICON_STROKE } from './ui/PremiumIcon';
import { AppTab } from './Header';
import { useSubscriberLanguage } from '../i18n/LanguageContext';

interface AndroidBottomNavProps {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  alertCount: number;
  algoPositionsCount: number;
  isAdminSession: boolean;
  pendingSubscriptionsCount: number;
}

const INDICATOR_POSITION_CLASSES = [
  'translate-x-0',
  'translate-x-full',
  'translate-x-[200%]',
  'translate-x-[300%]',
  'translate-x-[400%]',
  'translate-x-[500%]',
] as const;

const NAV_SWIPE_THRESHOLD_PX = 36;
const SCREEN_SWIPE_THRESHOLD_PX = 64;
const SWIPE_MAX_DURATION_MS = 650;
const MOBILE_BREAKPOINT_PX = 768;

interface TouchTrackingState {
  startX: number;
  startY: number;
  startTime: number;
  source: 'nav' | 'screen';
  lockedAxis: 'horizontal' | 'vertical' | null;
}

function isInsideInteractiveOrHorizontallyScrollable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;

  // Ignore swipes inside modals/dialogs or form controls
  if (
    target.closest(
      '[role="dialog"], [aria-modal="true"], input, textarea, select, [contenteditable="true"]'
    )
  ) {
    return true;
  }

  // Ignore swipes starting inside a horizontally scrollable container (e.g. wide tables or horizontal strips)
  let el: HTMLElement | null = target;
  while (el && el !== document.body && el !== document.documentElement) {
    if (el.scrollWidth > el.clientWidth + 6) {
      const style = window.getComputedStyle(el);
      if (
        style.overflowX === 'auto' ||
        style.overflowX === 'scroll' ||
        style.overflowX === 'overlay'
      ) {
        return true;
      }
    }
    el = el.parentElement;
  }

  return false;
}

function triggerSubtleHaptic() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(10);
    }
  } catch {
    // Ignore unsupported or blocked vibration
  }
}

export const AndroidBottomNav: React.FC<AndroidBottomNavProps> = ({
  activeTab,
  setActiveTab,
  alertCount,
  algoPositionsCount,
  isAdminSession,
  pendingSubscriptionsCount,
}) => {
  const { t } = useSubscriberLanguage();
  const navRef = useRef<HTMLElement | null>(null);
  const touchRef = useRef<TouchTrackingState | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);

  const [swipeDirection, setSwipeDirection] = useState<'prev' | 'next' | null>(null);

  const items: {
    id: AppTab;
    label: string;
    icon: LucideIcon;
    badge?: number;
  }[] = useMemo(
    () => [
      {
        id: 'dashboard',
        label: t.nav.overview,
        icon: LayoutDashboard,
      },
      {
        id: 'alerts',
        label: t.nav.signals,
        icon: Radar,
        badge: alertCount > 0 ? alertCount : undefined,
      },
      {
        id: 'algo',
        label: t.nav.autoBot,
        icon: Bot,
        badge: algoPositionsCount > 0 ? algoPositionsCount : undefined,
      },
      {
        id: 'paper-trading',
        label: 'Paper',
        icon: ChartCandlestick,
      },
      {
        id: 'performance',
        label: t.nav.performance,
        icon: ChartNoAxesCombined,
      },
      isAdminSession
        ? {
            id: 'subscriptions',
            label: 'Admin',
            icon: CreditCard,
            badge: pendingSubscriptionsCount > 0 ? pendingSubscriptionsCount : undefined,
          }
        : {
            id: 'my-subscription',
            label: t.nav.myPlan,
            icon: CreditCard,
          },
    ],
    [
      t.nav.overview,
      t.nav.signals,
      t.nav.autoBot,
      t.nav.performance,
      t.nav.myPlan,
      alertCount,
      algoPositionsCount,
      isAdminSession,
      pendingSubscriptionsCount,
    ]
  );

  const activeIndex = useMemo(() => {
    const idx = items.findIndex((item) => item.id === activeTab);
    return idx >= 0 ? idx : 0;
  }, [items, activeTab]);

  const navigateByDelta = useCallback(
    (delta: -1 | 1) => {
      const nextIndex = activeIndex + delta;
      if (nextIndex < 0 || nextIndex >= items.length) return false;
      setActiveTab(items[nextIndex].id);
      triggerSubtleHaptic();
      try {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } catch {
        // Ignore scroll errors in restricted environments
      }
      return true;
    },
    [activeIndex, items, setActiveTab]
  );

  // Direct swipe on the bottom navigation bar
  const handleNavTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1) {
      touchRef.current = null;
      return;
    }
    const touch = e.touches[0];
    touchRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      startTime: Date.now(),
      source: 'nav',
      lockedAxis: null,
    };
    setSwipeDirection(null);
  };

  const handleNavTouchMove = (e: React.TouchEvent<HTMLElement>) => {
    const state = touchRef.current;
    if (!state || state.source !== 'nav' || e.touches.length !== 1) return;

    const touch = e.touches[0];
    const dx = touch.clientX - state.startX;
    const dy = touch.clientY - state.startY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    if (!state.lockedAxis && (absDx > 10 || absDy > 10)) {
      state.lockedAxis = absDx >= absDy ? 'horizontal' : 'vertical';
    }

    if (state.lockedAxis === 'horizontal' && absDx >= 18) {
      const candidate: 'prev' | 'next' = dx < 0 ? 'next' : 'prev';
      const targetIdx = candidate === 'next' ? activeIndex + 1 : activeIndex - 1;
      setSwipeDirection(targetIdx >= 0 && targetIdx < items.length ? candidate : null);
    } else if (state.lockedAxis === 'vertical') {
      setSwipeDirection(null);
    }
  };

  const handleNavTouchEnd = (e: React.TouchEvent<HTMLElement>) => {
    const state = touchRef.current;
    touchRef.current = null;
    setSwipeDirection(null);

    if (!state || state.source !== 'nav' || e.changedTouches.length === 0) return;

    const touch = e.changedTouches[0];
    const dx = touch.clientX - state.startX;
    const dy = touch.clientY - state.startY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    if (absDx >= NAV_SWIPE_THRESHOLD_PX && absDx > absDy * 1.25) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 250);
      navigateByDelta(dx < 0 ? 1 : -1);
    }
  };

  const handleNavTouchCancel = () => {
    touchRef.current = null;
    setSwipeDirection(null);
  };

  // Conflict-free mobile screen swipe-to-navigate (< 768px viewports)
  useEffect(() => {
    const onTouchStart = (e: TouchEvent) => {
      if (window.innerWidth >= MOBILE_BREAKPOINT_PX) return;
      if (e.touches.length !== 1) {
        touchRef.current = null;
        return;
      }
      if (navRef.current && e.target instanceof Node && navRef.current.contains(e.target)) {
        return;
      }
      if (isInsideInteractiveOrHorizontallyScrollable(e.target)) {
        touchRef.current = null;
        return;
      }

      const touch = e.touches[0];
      // Avoid hijacking OS edge-back gestures (within 18px of screen left/right edge)
      if (touch.clientX < 18 || touch.clientX > window.innerWidth - 18) {
        touchRef.current = null;
        return;
      }

      touchRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        source: 'screen',
        lockedAxis: null,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const state = touchRef.current;
      if (!state || state.source !== 'screen' || e.touches.length !== 1) return;

      const touch = e.touches[0];
      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);

      if (!state.lockedAxis && (absDx > 14 || absDy > 14)) {
        state.lockedAxis = absDx > absDy * 1.35 ? 'horizontal' : 'vertical';
      }

      if (state.lockedAxis === 'horizontal' && absDx >= 34) {
        const candidate: 'prev' | 'next' = dx < 0 ? 'next' : 'prev';
        const targetIdx = candidate === 'next' ? activeIndex + 1 : activeIndex - 1;
        setSwipeDirection(targetIdx >= 0 && targetIdx < items.length ? candidate : null);
      } else if (state.lockedAxis === 'vertical') {
        setSwipeDirection(null);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const state = touchRef.current;
      if (!state || state.source !== 'screen') return;
      touchRef.current = null;
      setSwipeDirection(null);

      if (e.changedTouches.length === 0) return;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);
      const elapsed = Date.now() - state.startTime;
      const velocity = elapsed > 0 ? absDx / elapsed : 0;

      const isHorizontalIntent = absDx > absDy * 1.5;
      const passesDistanceOrVelocity =
        (absDx >= SCREEN_SWIPE_THRESHOLD_PX && elapsed <= SWIPE_MAX_DURATION_MS) ||
        (absDx >= 44 && velocity >= 0.4);

      if (state.lockedAxis === 'horizontal' && isHorizontalIntent && passesDistanceOrVelocity) {
        navigateByDelta(dx < 0 ? 1 : -1);
      }
    };

    const onTouchCancel = () => {
      if (touchRef.current?.source === 'screen') {
        touchRef.current = null;
        setSwipeDirection(null);
      }
    };

    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchmove', onTouchMove, { passive: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true });
    document.addEventListener('touchcancel', onTouchCancel, { passive: true });

    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', onTouchEnd);
      document.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [activeIndex, items.length, navigateByDelta]);

  const previewIndex =
    swipeDirection === 'next'
      ? activeIndex + 1
      : swipeDirection === 'prev'
      ? activeIndex - 1
      : null;
  const previewTab =
    previewIndex !== null && previewIndex >= 0 && previewIndex < items.length
      ? items[previewIndex]
      : null;

  const indicatorIndex = previewTab && previewIndex !== null ? previewIndex : activeIndex;

  return (
    <nav
      ref={navRef}
      aria-label="Android Bottom Navigation"
      onTouchStart={handleNavTouchStart}
      onTouchMove={handleNavTouchMove}
      onTouchEnd={handleNavTouchEnd}
      onTouchCancel={handleNavTouchCancel}
      className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#050914]/95 backdrop-blur-lg border-t border-slate-800/90 pb-[env(safe-area-inset-bottom,0px)] touch-pan-y"
    >
      {/* Live directional swipe preview indicator */}
      {previewTab && (
        <div
          aria-live="polite"
          className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 px-3 py-1 rounded-lg bg-[#0c1426]/95 border border-orange-500/45 shadow-lg text-[11px] font-semibold text-orange-300 flex items-center gap-1.5 whitespace-nowrap"
        >
          {swipeDirection === 'prev' && <ChevronLeft size={13} className="text-orange-400" />}
          <span>{previewTab.label}</span>
          {swipeDirection === 'next' && <ChevronRight size={13} className="text-orange-400" />}
        </div>
      )}

      {/* Sliding active tab highlight track */}
      <div className="relative max-w-lg mx-auto px-1">
        <div className="relative h-0.5 w-full overflow-hidden">
          <div
            className={`h-full w-1/6 bg-orange-400 rounded-full transition-transform duration-200 ease-out ${
              INDICATOR_POSITION_CLASSES[indicatorIndex] || 'translate-x-0'
            }`}
          />
        </div>

        <div className="grid grid-cols-6 h-14">
          {items.map((item, idx) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const isSwipeTarget = previewIndex === idx;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (suppressNextClickRef.current) return;
                  setActiveTab(item.id);
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex flex-col items-center justify-center gap-0.5 rounded-lg my-1 transition-colors cursor-pointer select-none ${
                  isActive
                    ? 'text-orange-400'
                    : isSwipeTarget
                    ? 'text-orange-300 bg-orange-500/10'
                    : 'text-slate-400 active:text-slate-200'
                }`}
              >
                <div
                  className={`relative flex items-center justify-center w-10 h-7 rounded-xl border transition-colors ${
                    isActive
                      ? 'bg-orange-500/15 border-orange-500/30 pb-nav-pop'
                      : isSwipeTarget
                      ? 'bg-orange-500/10 border-orange-500/20'
                      : 'bg-transparent border-transparent'
                  }`}
                >
                  <Icon
                    size={17}
                    strokeWidth={PB_ICON_STROKE}
                    className={
                      isActive
                        ? 'text-orange-400'
                        : isSwipeTarget
                        ? 'text-orange-300'
                        : 'text-slate-400'
                    }
                  />
                  {item.badge !== undefined && (
                    <span className="absolute -top-1 -right-0.5 min-w-[15px] h-3.5 px-1 rounded-md bg-orange-500 text-slate-950 font-mono text-[9px] font-bold flex items-center justify-center leading-none">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </div>
                <span
                  className={`text-[10px] leading-none truncate max-w-[68px] ${
                    isActive
                      ? 'font-bold text-orange-300'
                      : isSwipeTarget
                      ? 'font-semibold text-orange-200'
                      : 'font-medium text-slate-400'
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
};
