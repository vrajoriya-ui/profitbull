import { useState, useEffect } from 'react';
import { UserSubscriptionRecord } from '../types/scanner';

export type RenewalUrgency = 'HEALTHY' | 'EXPIRING_SOON' | 'WARNING' | 'CRITICAL' | 'EXPIRED';

export interface SubscriptionCountdownState {
  isExpiringSoon: boolean;
  urgency: RenewalUrgency;
  daysRemaining: number;
  hours: number;
  minutes: number;
  seconds: number;
  totalSecondsLeft: number;
  fullCountdown: string;
  compactCountdown: string;
}

export function computeSubscriptionCountdown(
  expiryDateIso?: string | null,
  daysRemainingFallback: number = 0,
  nowMs: number = Date.now()
): SubscriptionCountdownState {
  if (!expiryDateIso) {
    return {
      isExpiringSoon: false,
      urgency: 'HEALTHY',
      daysRemaining: daysRemainingFallback,
      hours: 0,
      minutes: 0,
      seconds: 0,
      totalSecondsLeft: 0,
      fullCountdown: '0d 00h 00m 00s',
      compactCountdown: '0d 0h',
    };
  }

  const expiryMs = new Date(expiryDateIso).getTime();
  const diffMs = Math.max(0, expiryMs - nowMs);
  const totalSecondsLeft = Math.floor(diffMs / 1000);

  const wholeDays = Math.floor(diffMs / 86_400_000);
  const ceilDays = diffMs <= 0 ? 0 : Math.ceil(diffMs / 86_400_000);
  const effectiveDays = Number.isFinite(ceilDays) ? ceilDays : daysRemainingFallback;

  const hours = Math.floor((diffMs % 86_400_000) / 3_600_000);
  const minutes = Math.floor((diffMs % 3_600_000) / 60_000);
  const seconds = Math.floor((diffMs % 60_000) / 1_000);

  const pad = (n: number) => String(n).padStart(2, '0');
  const fullCountdown =
    wholeDays > 0
      ? `${wholeDays}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`
      : `${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;

  const compactCountdown =
    wholeDays > 0
      ? `${wholeDays}d ${hours}h`
      : hours > 0
      ? `${hours}h ${pad(minutes)}m`
      : `${minutes}m ${pad(seconds)}s`;

  const isExpiringSoon = effectiveDays <= 7 && diffMs > 0;

  let urgency: RenewalUrgency = 'HEALTHY';
  if (diffMs <= 0) {
    urgency = 'EXPIRED';
  } else if (effectiveDays <= 1) {
    urgency = 'CRITICAL';
  } else if (effectiveDays <= 3) {
    urgency = 'WARNING';
  } else if (effectiveDays <= 7) {
    urgency = 'EXPIRING_SOON';
  }

  return {
    isExpiringSoon,
    urgency,
    daysRemaining: effectiveDays,
    hours,
    minutes,
    seconds,
    totalSecondsLeft,
    fullCountdown,
    compactCountdown,
  };
}

export function useSubscriptionCountdown(
  subscription?: UserSubscriptionRecord | null
): SubscriptionCountdownState {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const expiryIso = subscription?.expiryDate ?? null;
  const fallbackDays = subscription?.daysRemaining ?? 0;

  const current = computeSubscriptionCountdown(expiryIso, fallbackDays, nowMs);

  useEffect(() => {
    if (!expiryIso || !subscription || subscription.status !== 'ACTIVE') return;
    // Tick every second when <= 7 days remaining so the Renew Now countdown stays live
    if (fallbackDays > 7 && !current.isExpiringSoon) return;

    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => clearInterval(timer);
  }, [expiryIso, subscription?.status, fallbackDays, current.isExpiringSoon]);

  return current;
}
