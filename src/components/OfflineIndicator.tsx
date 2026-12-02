import React, { useEffect, useRef, useState } from 'react';
import { WifiOff, Wifi } from 'lucide-react';
import { PB_ICON_STROKE } from './ui/PremiumIcon';
import { getNetworkProfile, subscribeNetworkProfile, NetworkProfile } from '../utils/authClient';

export const OfflineIndicator: React.FC = () => {
  const [profile, setProfile] = useState<NetworkProfile>(() => getNetworkProfile());
  const [justReconnected, setJustReconnected] = useState<boolean>(false);
  const wasOfflineRef = useRef<boolean>(!profile.isOnline);

  useEffect(() => {
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeNetworkProfile((next) => {
      if (wasOfflineRef.current && next.isOnline) {
        setJustReconnected(true);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => setJustReconnected(false), 3500);
      }
      wasOfflineRef.current = !next.isOnline;
      setProfile(next);
    });

    return () => {
      unsubscribe();
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, []);

  if (!profile.isOnline) {
    return (
      <div
        role="status"
        aria-live="assertive"
        className="bg-amber-950/90 border-b border-amber-500/40 text-amber-100 px-4 py-2 text-xs font-medium flex items-center justify-center gap-2"
      >
        <WifiOff size={14} strokeWidth={PB_ICON_STROKE} className="text-amber-400 shrink-0" />
        <span>
          You are offline. Showing last saved view — live sync resumes automatically when reconnected.
        </span>
      </div>
    );
  }

  if (justReconnected) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="bg-emerald-950/90 border-b border-emerald-500/40 text-emerald-100 px-4 py-2 text-xs font-medium flex items-center justify-center gap-2"
      >
        <Wifi size={14} strokeWidth={PB_ICON_STROKE} className="text-emerald-400 shrink-0" />
        <span>Back online — syncing live market data...</span>
      </div>
    );
  }

  return null;
};
