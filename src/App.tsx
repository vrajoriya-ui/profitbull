import React, { Suspense, lazy, useState, useEffect, useCallback, useRef } from 'react';
import {
  ScannerState,
  DailyPerformanceRecord,
  SubscriptionPlanRecord,
  SubscriptionSessionResponse,
} from './types/scanner';
import type { AppTab } from './components/Header';
import { ProfitBullLogo } from './components/ProfitBullLogo';
import { LanguageProvider, useSubscriberLanguage } from './i18n/LanguageContext';
import { alertSoundManager } from './utils/audioAlert';
import {
  authFetch,
  authFetchJsonWithEtag,
  publicFetch,
  safeJsonResponse,
  getStoredAuthToken,
  getStoredAdminSession,
  isAuthTokenPersisted,
  setStoredAuthToken,
  setStoredAdminSession,
  clearClientNetworkCaches,
  saveMarketSnapshot,
  loadMarketSnapshot,
  clearMarketSnapshot,
  getNetworkProfile,
  subscribeNetworkProfile,
  NetworkProfile,
  SESSION_TERMINATED_EVENT,
  subscribeAdminEvents,
  DEFAULT_AUTO_REFRESH_SEC,
  AUTO_REFRESH_UPDATED_EVENT,
} from './utils/authClient';
import { useSubscriptionCountdown } from './utils/subscriptionCountdown';
import { fetchGlobalAdminSettingsFromFirestore } from './services/firebaseConfigService';
import { RefreshCw, AlertTriangle } from 'lucide-react';

// Route-level code splitting so subscribers on 3G never download Admin bundles, login screens, or idle modals
const SubscriberCleanWorkspace = lazy(() =>
  import('./components/SubscriberCleanWorkspace').then((m) => ({
    default: m.SubscriberCleanWorkspace,
  }))
);
const AdminCleanWorkspace = lazy(() =>
  import('./components/admin/AdminCleanWorkspace').then((m) => ({
    default: m.AdminCleanWorkspace,
  }))
);
const SubscriberAccessGate = lazy(() =>
  import('./components/SubscriberAccessGate').then((m) => ({
    default: m.SubscriberAccessGate,
  }))
);
const AdminLoginPage = lazy(() =>
  import('./components/AdminLoginPage').then((m) => ({
    default: m.AdminLoginPage,
  }))
);
const TradingDisclaimerPage = lazy(() =>
  import('./components/TradingDisclaimerPage').then((m) => ({
    default: m.TradingDisclaimerPage,
  }))
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({
    default: m.SettingsModal,
  }))
);
const SubscriptionApprovalModal = lazy(() =>
  import('./components/SubscriptionApprovalModal').then((m) => ({
    default: m.SubscriptionApprovalModal,
  }))
);

export default function App() {
  const [authSession, setAuthSession] = useState<SubscriptionSessionResponse | null>(null);

  return (
    <LanguageProvider
      sessionLanguage={authSession?.preferredLanguage}
      onSessionLanguageSaved={(lang) =>
        setAuthSession((prev) => (prev ? { ...prev, preferredLanguage: lang } : prev))
      }
    >
      <AppWorkspace authSession={authSession} setAuthSession={setAuthSession} />
    </LanguageProvider>
  );
}

interface AppWorkspaceProps {
  authSession: SubscriptionSessionResponse | null;
  setAuthSession: React.Dispatch<React.SetStateAction<SubscriptionSessionResponse | null>>;
}

function isNativeMobileSubscriberApp(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
  };
  const isCapacitorNative = Boolean(win.Capacitor?.isNativePlatform?.());
  const isAndroidTwa =
    typeof document !== 'undefined' &&
    typeof document.referrer === 'string' &&
    document.referrer.startsWith('android-app://');
  return isCapacitorNative || isAndroidTwa;
}

function isAnyAdminPath(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  if (params.has('invite') || params.get('portal')?.toLowerCase() === 'subscriber') {
    return false;
  }
  const pathname = window.location.pathname.replace(/\/+$/, '').toLowerCase();
  const hash = window.location.hash.toLowerCase();
  return (
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/admin-login' ||
    /^#\/?admin(\/|$|\?)/.test(hash)
  );
}

function hasAdminOnlyQueryTab(): boolean {
  if (typeof window === 'undefined') return false;
  const tabParam = new URLSearchParams(window.location.search).get('tab');
  return tabParam === 'subscriptions' || tabParam === 'pipeline';
}

function isAdminOnlyTab(tab: AppTab): boolean {
  return tab === 'subscriptions' || tab === 'pipeline';
}

function AppWorkspace({ authSession, setAuthSession }: AppWorkspaceProps) {
  const { t } = useSubscriberLanguage();
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(
    () => !isNativeMobileSubscriberApp() && isAnyAdminPath()
  );
  const [scannerState, setScannerState] = useState<ScannerState | null>(null);
  const [dailyRecords, setDailyRecords] = useState<DailyPerformanceRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [settingsHydrated, setSettingsHydrated] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [networkProfile, setNetworkProfile] = useState<NetworkProfile>(() => getNetworkProfile());
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(DEFAULT_AUTO_REFRESH_SEC);
  const [activeTab, setActiveTabState] = useState<AppTab>(() => {
    if (typeof window !== 'undefined') {
      const param = new URLSearchParams(window.location.search).get('tab');
      if (
        param === 'dashboard' ||
        param === 'alerts' ||
        param === 'algo' ||
        param === 'paper-trading' ||
        param === 'performance' ||
        param === 'my-subscription'
      ) {
        return param;
      }
    }
    return 'dashboard';
  });

  const isAdminSessionRef = useRef<boolean>(false);

  // Push browser history entries so the Android hardware Back button returns to previous tabs cleanly
  const setActiveTab = useCallback((nextTab: AppTab) => {
    const safeTab =
      !isAdminSessionRef.current && isAdminOnlyTab(nextTab) ? 'dashboard' : nextTab;
    setActiveTabState((prev) => {
      if (prev === safeTab) return prev;
      try {
        window.history.pushState({ pbTab: safeTab }, '');
      } catch {
        // Ignore history restrictions in embedded previews
      }
      return safeTab;
    });
  }, []);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const stateTab = event.state?.pbTab as AppTab | undefined;
      if (stateTab && (isAdminSessionRef.current || !isAdminOnlyTab(stateTab))) {
        setActiveTabState(stateTab);
      } else {
        setActiveTabState('dashboard');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const [plans, setPlans] = useState<SubscriptionPlanRecord[]>([]);
  const [razorpayBaseLink, setRazorpayBaseLink] = useState<string>('https://razorpay.me/@profitbull');
  const [sessionTokenVersion, setSessionTokenVersion] = useState<number>(0);
  const [authError, setAuthError] = useState<string | null>(null);
  const [marketLoadError, setMarketLoadError] = useState<string | null>(null);
  const [lastSubscriberMobile, setLastSubscriberMobile] = useState<string | null>(null);
  const [acknowledgingPopup, setAcknowledgingPopup] = useState<boolean>(false);
  const [pendingSubscriptionsCount, setPendingSubscriptionsCount] = useState<number>(0);

  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [alertMode, setAlertMode] = useState<'LTP_INSTANT' | 'CANDLE_CONFIRMED'>('LTP_INSTANT');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [vibrationEnabled, setVibrationEnabled] = useState<boolean>(true);
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(false);

  const alertedIdsRef = useRef<Set<string>>(new Set());
  const targetHitAlertedIdsRef = useRef<Set<string>>(new Set());
  const syncInFlightRef = useRef<boolean>(false);
  const marketFetchInFlightRef = useRef<boolean>(false);
  const hasScannerStateRef = useRef<boolean>(false);
  const lastFocusSyncAtRef = useRef<number>(0);
  const snapshotScopeRef = useRef<string>('');

  // Keep network profile synchronized across 2G/3G/4G/5G transitions and online/offline events
  useEffect(() => {
    return subscribeNetworkProfile((next) => {
      setNetworkProfile(next);
    });
  }, []);

  const hasFullAccess =
    authSession?.accessLevel === 'ADMIN_FULL' || authSession?.accessLevel === 'ACTIVE_FULL';
  const isAdminSession =
    authSession?.role === 'ADMIN' && authSession?.accessLevel === 'ADMIN_FULL';
  isAdminSessionRef.current = isAdminSession;
  const hasAcceptedDisclaimer = Boolean(isAdminSession || authSession?.disclaimerAccepted !== false);
  const activeSubscriber = !isAdminSession ? authSession?.activeSubscription ?? null : null;
  const subCountdown = useSubscriptionCountdown(activeSubscriber);
  const showRenewalBanner = Boolean(!isAdminSession && activeSubscriber && subCountdown.isExpiringSoon);
  const isCriticalExpiry = subCountdown.urgency === 'CRITICAL';

  // Verify current bearer token & reload latest session access status
  const syncSessionFromServer = useCallback(async (): Promise<SubscriptionSessionResponse | null> => {
    const token = getStoredAuthToken();
    if (!token) {
      const savedAdmin = !isNativeMobileSubscriberApp() && isAnyAdminPath()
        ? getStoredAdminSession()
        : null;
      if (savedAdmin) {
        const restoredAdminSession: SubscriptionSessionResponse = {
          authenticated: true,
          subscriberId: null,
          role: 'ADMIN',
          accessLevel: 'ADMIN_FULL',
          email: savedAdmin.email,
          mobileNumber: null,
          fullName: savedAdmin.fullName,
          approvedStatus: 'APPROVED',
          isMobileActive: true,
          preferredLanguage: 'en',
          activeSubscription: null,
          latestSubscription: null,
          plans: [],
          payments: [],
          razorpayBaseLink: 'https://razorpay.me/@profitbull',
          disclaimerAccepted: true,
          pendingApprovalPopup: null,
          pendingRenewalRequest: null,
        };
        setAuthSession(restoredAdminSession);
        setAuthError(null);
        return restoredAdminSession;
      }
      setAuthSession(null);
      return null;
    }
    if (syncInFlightRef.current) return null;
    syncInFlightRef.current = true;
    try {
      const res = await authFetch('/api/auth/session');
      if (res.status >= 500 || res.status === 429) {
        // Transient server/rate-limit error: preserve active subscriber session instead of logging out
        return null;
      }
      const data = await safeJsonResponse(res);
      if (res.status === 401 || res.status === 403) {
        const storedAdmin = getStoredAdminSession();
        // Keep Admin logged in persistently until Admin manually clicks Logout
        if (storedAdmin && data?.errorCode !== 'ADMIN_MANUAL_LOGOUT') {
          return null;
        }
        setStoredAuthToken(null);
        setStoredAdminSession(null);
        setAuthSession(null);
        setAuthError(data.error || null);
        return null;
      }
      if (!res.ok || !data.success || !data.session) {
        return null;
      }
      if (typeof data.refreshedToken === 'string' && data.refreshedToken.trim()) {
        setStoredAuthToken(data.refreshedToken.trim(), isAuthTokenPersisted());
        setSessionTokenVersion((v) => v + 1);
      }
      const session = data.session as SubscriptionSessionResponse;
      if (session.role === 'ADMIN' && session.accessLevel === 'ADMIN_FULL') {
        setStoredAdminSession({
          authenticated: true,
          isAdmin: true,
          role: 'ADMIN',
          accessLevel: 'ADMIN_FULL',
          email: session.email,
          fullName: session.fullName || 'Administrator',
          loggedInAt: session.sessionStartedAt || new Date().toISOString(),
        });
      } else if (session.mobileNumber) {
        setLastSubscriberMobile(session.mobileNumber);
      }
      if (session.accessLevel === 'APPROVED_EXPIRED' || session.accessLevel === 'APPROVED_NO_SUBSCRIPTION') {
        setStoredAuthToken(null);
        setAuthSession(null);
        setAuthError('Your subscription has expired. Please request a renewal or wait for admin approval.');
        return null;
      }
      if (session.accessLevel === 'UNAPPROVED_DENIED') {
        setStoredAuthToken(null);
        setAuthSession(null);
        setAuthError('Your mobile number is not approved. Please contact the Administrator.');
        return null;
      }
      setAuthSession(session);
      setAuthError(null);
      return session;
    } catch {
      return null;
    } finally {
      syncInFlightRef.current = false;
    }
  }, [setAuthSession]);

  // Fetch complete scanner state from server using ETag 304 conditional requests (0 bytes when unchanged on 3G/4G/5G)
  const fetchMarketData = useCallback(
    async (isManual: boolean = false) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false && !isManual) {
        return;
      }
      if (marketFetchInFlightRef.current && !isManual) return;
      marketFetchInFlightRef.current = true;
      if (isManual) setIsRefreshing(true);

      const attemptLoad = async (): Promise<{
        status: 'ok' | 'not_modified' | 'auth_handled';
        data?: ScannerState;
      }> => {
        if (isManual) {
          const res = await authFetch('/api/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
          });
          if (res.status === 401 || res.status === 403) {
            let errBody: any = null;
            try {
              errBody = await safeJsonResponse(res);
            } catch {
              // Ignore non-JSON failure body
            }
            const verified = await syncSessionFromServer();
            if (!verified && errBody?.error) {
              setAuthError(errBody.error);
            }
            return { status: 'auth_handled' };
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await safeJsonResponse<ScannerState>(res);
          if (!data || typeof data !== 'object' || !data.nifty50) {
            throw new Error('Incomplete market feed payload received.');
          }
          return { status: 'ok', data };
        }

        const result = await authFetchJsonWithEtag<ScannerState>('/api/market-data');
        if (result.status === 401 || result.status === 403) {
          let errBody: any = null;
          try {
            errBody = await safeJsonResponse(result.res);
          } catch {
            // Ignore non-JSON failure body
          }
          const verified = await syncSessionFromServer();
          if (!verified && errBody?.error) {
            setAuthError(errBody.error);
          }
          return { status: 'auth_handled' };
        }
        if (result.notModified) {
          return { status: 'not_modified', data: result.data ?? undefined };
        }
        if (!result.ok) throw new Error(`HTTP ${result.status}`);
        const data = result.data;
        if (!data || typeof data !== 'object' || !data.nifty50) {
          throw new Error('Incomplete market feed payload received.');
        }
        return { status: 'ok', data };
      };

      try {
        let outcome: { status: 'ok' | 'not_modified' | 'auth_handled'; data?: ScannerState };
        try {
          outcome = await attemptLoad();
        } catch {
          // Single automatic retry for transient proxy wake-up / tower handoff / mobile blip
          await new Promise((resolve) =>
            setTimeout(resolve, getNetworkProfile().isSlow ? 1400 : 900)
          );
          outcome = await attemptLoad();
        }

        if (outcome.status === 'not_modified') {
          if (!hasScannerStateRef.current && outcome.data) {
            hasScannerStateRef.current = true;
            setScannerState(outcome.data);
          }
          setMarketLoadError(null);
          return;
        }

        if (outcome.status !== 'ok' || !outcome.data || !outcome.data.nifty50) return;
        const data = outcome.data;
        hasScannerStateRef.current = true;
        setScannerState(data);
        setMarketLoadError(null);
        if (snapshotScopeRef.current) {
          saveMarketSnapshot(snapshotScopeRef.current, data);
        }

        let playedTargetChimeInBatch = false;
        if (data.algoEngine) {
          if (data.algoEngine.tradeHistory && data.algoEngine.tradeHistory.length > 0) {
            data.algoEngine.tradeHistory.forEach((trade) => {
              if (trade.status === 'TARGET_HIT' && !targetHitAlertedIdsRef.current.has(trade.id)) {
                targetHitAlertedIdsRef.current.add(trade.id);
                if (!playedTargetChimeInBatch) {
                  playedTargetChimeInBatch = true;
                  alertSoundManager.playTargetHitHighVolumeSound(trade.symbol, trade.pnl);
                  alertSoundManager.triggerVibration([300, 100, 300, 100, 500]);
                  alertSoundManager.triggerBrowserNotification(
                    `TARGET HIT: ${trade.symbol}`,
                    `Profit Booked: ₹${trade.pnl > 0 ? '+' : ''}${trade.pnl.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
                  );
                }
              }
            });
          }

          if (data.algoEngine.activePositions && data.algoEngine.activePositions.length > 0) {
            data.algoEngine.activePositions.forEach((pos) => {
              const hitTarget =
                (pos.side === 'BUY' && pos.currentPrice >= pos.targetPrice) ||
                (pos.side === 'SELL' && pos.currentPrice <= pos.targetPrice);
              if (hitTarget && !targetHitAlertedIdsRef.current.has(`pos-${pos.id}`)) {
                targetHitAlertedIdsRef.current.add(`pos-${pos.id}`);
                if (!playedTargetChimeInBatch) {
                  playedTargetChimeInBatch = true;
                  alertSoundManager.playTargetHitHighVolumeSound(pos.symbol, pos.pnl);
                  alertSoundManager.triggerVibration([300, 100, 300, 100, 500]);
                  alertSoundManager.triggerBrowserNotification(
                    `TARGET HIT: ${pos.symbol}`,
                    `Target ₹${pos.targetPrice} reached. Profit: ₹+${pos.pnl.toFixed(2)}`
                  );
                }
              }
            });
          }

          if (data.algoEngine.decisionLogs && data.algoEngine.decisionLogs.length > 0) {
            data.algoEngine.decisionLogs.forEach((log) => {
              if (log.action === 'TARGET_REACHED' && !targetHitAlertedIdsRef.current.has(log.id)) {
                targetHitAlertedIdsRef.current.add(log.id);
                if (!playedTargetChimeInBatch) {
                  playedTargetChimeInBatch = true;
                  alertSoundManager.playTargetHitHighVolumeSound(log.symbol);
                }
              }
            });
          }
        }

        let playedAlertChimeInBatch = false;
        if (data.activeAlerts && data.activeAlerts.length > 0) {
          data.activeAlerts.forEach((alert) => {
            if (!alertedIdsRef.current.has(alert.id)) {
              alertedIdsRef.current.add(alert.id);
              if (!playedAlertChimeInBatch) {
                playedAlertChimeInBatch = true;
                if (alert.type === 'BUY CALL BREAKOUT') {
                  alertSoundManager.playBuyCallSound();
                  alertSoundManager.triggerVibration([120, 80, 180]);
                  alertSoundManager.triggerBrowserNotification(
                    `BUY CALL: ${alert.symbol} Breakout`,
                    `LTP ₹${alert.currentLtp} broke above 9:25 High ₹${alert.referenceLevel} (+${alert.changePercent}%)`
                  );
                } else {
                  alertSoundManager.playBuyPutSound();
                  alertSoundManager.triggerVibration([180, 80, 240]);
                  alertSoundManager.triggerBrowserNotification(
                    `BUY PUT: ${alert.symbol} Breakdown`,
                    `LTP ₹${alert.currentLtp} broke below 9:25 Low ₹${alert.referenceLevel} (${alert.changePercent}%)`
                  );
                }
              }
            }
          });
        }
      } catch (err: any) {
        if (!hasScannerStateRef.current) {
          setMarketLoadError(
            err?.message || 'Unable to connect to live market feed right now. Please retry.'
          );
        } else {
          // Keep existing live dashboard intact on transient background polling errors
          console.warn('Market data refresh skipped (will retry):', err?.message || err);
        }
      } finally {
        marketFetchInFlightRef.current = false;
        setLoading(false);
        setIsRefreshing(false);
      }
    },
    [syncSessionFromServer]
  );

  const fetchPerformance = useCallback(async () => {
    try {
      const result = await authFetchJsonWithEtag<{ records?: DailyPerformanceRecord[] }>(
        '/api/performance'
      );
      if (result.ok && !result.notModified && Array.isArray(result.data?.records)) {
        setDailyRecords(result.data.records);
      }
    } catch {
      // Ignore transient performance background fetch error
    }
  }, []);

  // Database-first global Admin Settings hydration:
  // Always reads the single global Firestore document (/app_config/global_admin_settings) first
  // (falling back to /api/system-trading-config?syncCloud=true before first write) on app startup and login.
  const hydrateGlobalSettings = useCallback(async (syncToBackendIfAdmin = false) => {
    try {
      const cloudSnap = await Promise.race([
        fetchGlobalAdminSettingsFromFirestore().catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]);

      let cfg: Record<string, any> | null = cloudSnap?.config ?? null;

      if (!cfg && getStoredAuthToken()) {
        const res = await authFetch('/api/system-trading-config?syncCloud=true', {
          timeoutMs: 4000,
        }).catch(() => null);
        if (res && res.ok) {
          const json = await safeJsonResponse(res).catch(() => null);
          if (json?.config) {
            cfg = json.config;
          }
        }
      }

      if (cfg) {
        const sec = Number(cfg.auto_refresh_interval_sec);
        if (Number.isFinite(sec) && sec >= 5 && sec <= 60) {
          setAutoRefreshSec(Math.round(sec));
        }
        if (typeof cfg.notifications_audio_enabled === 'boolean') {
          setSoundEnabled(cfg.notifications_audio_enabled);
          alertSoundManager.setSoundEnabled(cfg.notifications_audio_enabled);
        }
        if (typeof cfg.notifications_vibration_enabled === 'boolean') {
          setVibrationEnabled(cfg.notifications_vibration_enabled);
        }
        if (typeof cfg.notifications_browser_enabled === 'boolean') {
          setNotificationsEnabled(cfg.notifications_browser_enabled);
        }
      }

      // If an Admin logs in after a server restart and Firestore holds a newer saved config,
      // ensure backend trading engines are synchronized immediately.
      if (syncToBackendIfAdmin && cloudSnap?.config) {
        const serverRes = await authFetch('/api/admin/system-trading-config?syncCloud=true').catch(
          () => null
        );
        if (serverRes && serverRes.ok) {
          const serverJson = await safeJsonResponse(serverRes).catch(() => null);
          const serverCfg = serverJson?.config;
          const serverIsDefault =
            !serverCfg ||
            (Number(serverCfg.version || 1) <= 1 && serverCfg.updatedBy === 'system');
          if (serverIsDefault || cloudSnap.version > Number(serverCfg?.version || 0)) {
            await authFetch('/api/admin/system-trading-config', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...cloudSnap.config,
                version: cloudSnap.version,
              }),
            }).catch(() => {});
          }
        }
      }
    } catch {
      // Non-fatal: keep last hydrated values
    }
  }, []);

  // Eliminate startup serial waterfall: ALWAYS hydrate global settings from Firestore FIRST
  // alongside session verification before initializing UI or trading dashboard
  useEffect(() => {
    let active = true;
    const hasExistingToken = Boolean(getStoredAuthToken());

    const loadPlans = async () => {
      try {
        const res = await publicFetch('/api/subscriptions/plans');
        if (res.ok && active) {
          const data = await safeJsonResponse(res);
          if (Array.isArray(data.plans)) setPlans(data.plans);
          if (typeof data.razorpayBaseLink === 'string' && data.razorpayBaseLink.trim()) {
            setRazorpayBaseLink(data.razorpayBaseLink.trim());
          }
        }
      } catch {
        // Ignore network transient on startup
      }
    };

    (async () => {
      if (hasExistingToken) {
        const [session] = await Promise.all([
          syncSessionFromServer(),
          hydrateGlobalSettings(false),
        ]);
        if (session?.role === 'ADMIN' && session.accessLevel === 'ADMIN_FULL') {
          void hydrateGlobalSettings(true);
        }
        if (active) {
          setSettingsHydrated(true);
          setAuthChecking(false);
        }
        // Only fetch public plans if session could not be restored
        if (!session && active) {
          loadPlans();
        }
      } else {
        await Promise.all([loadPlans(), syncSessionFromServer(), hydrateGlobalSettings(false)]);
        if (active) {
          setSettingsHydrated(true);
          setAuthChecking(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [syncSessionFromServer, hydrateGlobalSettings]);

  // Hydrate last-known snapshot instantly on 3G while live market feed syncs in the background
  useEffect(() => {
    if (!hasFullAccess || !hasAcceptedDisclaimer || !authSession) return;
    const scopeKey = `${authSession.role}:${authSession.subscriberId || authSession.mobileNumber || authSession.email}:${authSession.sessionId || 'default'}`;
    snapshotScopeRef.current = scopeKey;

    if (!hasScannerStateRef.current) {
      const cached = loadMarketSnapshot<ScannerState>(scopeKey);
      if (cached && cached.nifty50) {
        hasScannerStateRef.current = true;
        setScannerState(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
    }

    fetchMarketData(false);
  }, [hasFullAccess, hasAcceptedDisclaimer, authSession?.subscriberId, authSession?.sessionId, fetchMarketData]);

  // Re-hydrate centralized settings from Firestore on login/access grant & listen for live Settings updates
  useEffect(() => {
    if (!hasFullAccess) return;
    void hydrateGlobalSettings(isAdminSession);

    const onIntervalUpdate = (evt: Event) => {
      const custom = evt as CustomEvent<{ intervalSec?: number }>;
      const sec = Number(custom.detail?.intervalSec);
      if (Number.isFinite(sec) && sec >= 5 && sec <= 60) {
        setAutoRefreshSec(Math.round(sec));
      }
    };
    window.addEventListener(AUTO_REFRESH_UPDATED_EVENT, onIntervalUpdate);
    return () => {
      window.removeEventListener(AUTO_REFRESH_UPDATED_EVENT, onIntervalUpdate);
    };
  }, [hasFullAccess, isAdminSession, hydrateGlobalSettings]);

  // Adaptive visibility- and connectivity-aware live market polling (10s default)
  useEffect(() => {
    if (!hasFullAccess || !hasAcceptedDisclaimer) return;
    if (activeTab === 'subscriptions' || activeTab === 'my-subscription') return;
    if (!networkProfile.isOnline) return;

    const configuredMs = Math.max(5_000, Math.min(60_000, (autoRefreshSec || DEFAULT_AUTO_REFRESH_SEC) * 1000));
    const pollMs = networkProfile.isSlow
      ? Math.max(configuredMs, networkProfile.recommendedPollMs)
      : configuredMs;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        fetchMarketData(false);
      }
    }, pollMs);

    const onOnlineOrResume = () => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastFocusSyncAtRef.current < 4000) return;
      lastFocusSyncAtRef.current = now;
      fetchMarketData(false);
    };

    window.addEventListener('online', onOnlineOrResume);
    document.addEventListener('visibilitychange', onOnlineOrResume);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnlineOrResume);
      document.removeEventListener('visibilitychange', onOnlineOrResume);
    };
  }, [
    hasFullAccess,
    hasAcceptedDisclaimer,
    activeTab,
    networkProfile.isOnline,
    networkProfile.isSlow,
    networkProfile.recommendedPollMs,
    autoRefreshSec,
    fetchMarketData,
  ]);

  // Live-sync Admin pending mobile approval counts via shared SSE hub + ETag 304 /api/admin/summary
  useEffect(() => {
    if (!hasFullAccess || !isAdminSession) return;
    let active = true;
    let summaryInFlight = false;

    const refreshAdminCounts = () => {
      if (summaryInFlight || navigator.onLine === false) return;
      summaryInFlight = true;
      authFetchJsonWithEtag<{ summary?: { pendingApprovalCount?: number } }>('/api/admin/summary')
        .then((result) => {
          if (!active || !result.ok || !result.data?.summary) return;
          setPendingSubscriptionsCount(result.data.summary.pendingApprovalCount || 0);
        })
        .catch(() => {})
        .finally(() => {
          summaryInFlight = false;
        });
    };

    refreshAdminCounts();

    const unsubscribe = subscribeAdminEvents((evt) => {
      if (!active) return;
      if (evt.eventType === 'connected' && typeof evt.data?.pendingApprovalCount === 'number') {
        setPendingSubscriptionsCount(evt.data.pendingApprovalCount);
      } else {
        refreshAdminCounts();
      }
    });

    const onVisibilityOrOnline = () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        refreshAdminCounts();
      }
    };
    window.addEventListener('online', onVisibilityOrOnline);
    document.addEventListener('visibilitychange', onVisibilityOrOnline);

    const timer = networkProfile.isOnline
      ? window.setInterval(() => {
          if (document.visibilityState === 'visible' && navigator.onLine !== false) {
            refreshAdminCounts();
          }
        }, Math.max(networkProfile.recommendedAdminPollMs, 30_000))
      : null;

    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('online', onVisibilityOrOnline);
      document.removeEventListener('visibilitychange', onVisibilityOrOnline);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [hasFullAccess, isAdminSession, networkProfile.isOnline, networkProfile.recommendedAdminPollMs]);

  // Real-time session enforcement for single-device login & Admin revocation/termination (single multiplexed SSE stream)
  useEffect(() => {
    if (!hasFullAccess || !authSession) return;
    const token = getStoredAuthToken();
    if (!token) return;

    let sessionEs: EventSource | null = null;

    if (typeof EventSource !== 'undefined') {
      try {
        sessionEs = new EventSource(
          `/api/auth/session-events?token=${encodeURIComponent(token)}`
        );
        sessionEs.addEventListener('terminated', (evt) => {
          let message =
            'Your account has been logged in on another device. Your current session has been terminated.';
          let reason: string | null = null;
          try {
            const payload = JSON.parse((evt as MessageEvent).data);
            if (payload?.error) message = payload.error;
            if (payload?.reason) reason = String(payload.reason);
          } catch {
            // Keep default termination message
          }
          // Admin sessions never auto-logout unless Admin manually clicked Logout
          if (isAdminSessionRef.current && reason !== 'ADMIN_MANUAL_LOGOUT') {
            return;
          }
          setStoredAuthToken(null);
          if (isAdminSessionRef.current) {
            setStoredAdminSession(null);
          }
          setAuthSession(null);
          hasScannerStateRef.current = false;
          setScannerState(null);
          setDailyRecords([]);
          setActiveTab('dashboard');
          setAuthError(reason === 'ADMIN_MANUAL_LOGOUT' ? null : message);
        });
        sessionEs.addEventListener('status', (evt) => {
          try {
            const payload = JSON.parse((evt as MessageEvent).data);
            if (
              payload &&
              (payload.canAccess === false ||
                payload.reason === 'SUBSCRIPTION_UPDATED' ||
                payload.reason === 'APPROVAL_UPDATED')
            ) {
              syncSessionFromServer();
            } else if (payload && payload.approvalPopup) {
              setAuthSession((prev) =>
                prev
                  ? {
                      ...prev,
                      pendingApprovalPopup: payload.approvalPopup,
                    }
                  : prev
              );
            }
          } catch {
            // Ignore transient SSE parse issues
          }
        });
      } catch {
        sessionEs = null;
      }
    }

    const onVisibilityOrOnline = () => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        syncSessionFromServer();
      }
    };
    const onForceTerminated = (evt: Event) => {
      const detail = (evt as CustomEvent<{ errorCode?: string; error?: string | null }>).detail;
      // Admin sessions stay logged in until Admin manually clicks Logout
      if (isAdminSessionRef.current && detail?.errorCode !== 'ADMIN_MANUAL_LOGOUT') {
        return;
      }
      clearClientNetworkCaches();
      clearMarketSnapshot();
      setStoredAuthToken(null);
      if (isAdminSessionRef.current) {
        setStoredAdminSession(null);
      }
      setAuthSession(null);
      hasScannerStateRef.current = false;
      setScannerState(null);
      setDailyRecords([]);
      setIsSettingsOpen(false);
      setActiveTab('dashboard');
      setAuthError(
        detail?.errorCode === 'ADMIN_MANUAL_LOGOUT'
          ? null
          : detail?.error ||
              'Your account has been logged in on another device. Your current session has been terminated.'
      );
    };
    const onPageHide = () => {
      sessionEs?.close();
    };

    window.addEventListener('online', onVisibilityOrOnline);
    document.addEventListener('visibilitychange', onVisibilityOrOnline);
    window.addEventListener(SESSION_TERMINATED_EVENT, onForceTerminated);
    window.addEventListener('pagehide', onPageHide);

    const timer = networkProfile.isOnline
      ? window.setInterval(() => {
          if (document.visibilityState === 'visible' && navigator.onLine !== false) {
            syncSessionFromServer();
          }
        }, networkProfile.recommendedSessionPollMs)
      : null;

    return () => {
      sessionEs?.close();
      window.removeEventListener('online', onVisibilityOrOnline);
      document.removeEventListener('visibilitychange', onVisibilityOrOnline);
      window.removeEventListener(SESSION_TERMINATED_EVENT, onForceTerminated);
      window.removeEventListener('pagehide', onPageHide);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [
    hasFullAccess,
    isAdminSession,
    authSession?.mobileNumber,
    authSession?.sessionId,
    sessionTokenVersion,
    networkProfile.isOnline,
    networkProfile.recommendedSessionPollMs,
    syncSessionFromServer,
  ]);

  // Exact auto-expiry timer: automatically revoke dashboard access when subscription expiryDate is reached
  useEffect(() => {
    if (!hasFullAccess || isAdminSession || !authSession?.activeSubscription?.expiryDate) {
      return;
    }
    const expiryMs = new Date(authSession.activeSubscription.expiryDate).getTime();
    if (Number.isNaN(expiryMs)) return;
    const msUntilExpiry = expiryMs - Date.now();
    if (msUntilExpiry <= 0) {
      syncSessionFromServer();
      return;
    }
    const delay = Math.min(msUntilExpiry + 500, 2147483647);
    const expiryTimer = window.setTimeout(() => {
      syncSessionFromServer();
    }, delay);
    return () => {
      window.clearTimeout(expiryTimer);
    };
  }, [
    hasFullAccess,
    isAdminSession,
    authSession?.activeSubscription?.expiryDate,
    syncSessionFromServer,
  ]);

  // Automatic inactivity logout is disabled for Admin Console sessions:
  // Admin stays logged in persistently until manually clicking the Logout button.
  // Approved subscriber login authorization stays active throughout the approved subscription period until expiry.

  const handleAcknowledgePopup = async () => {
    if (!authSession?.pendingApprovalPopup) return;
    setAcknowledgingPopup(true);
    try {
      await authFetch('/api/subscriptions/acknowledge-approval', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobileNumber:
            authSession.pendingApprovalPopup.mobileNumber || authSession.mobileNumber,
          requestId: authSession.pendingApprovalPopup.requestId,
        }),
      });
    } catch {
      // Clear locally even on transient error so user is not blocked
    } finally {
      setAuthSession((prev) => (prev ? { ...prev, pendingApprovalPopup: null } : prev));
      setAcknowledgingPopup(false);
    }
  };

  // Sync route state on browser navigation and strictly block direct Admin URL access for subscribers & native mobile apps
  useEffect(() => {
    const syncRoute = () => {
      const nativeMobileApp = isNativeMobileSubscriberApp();
      const onAdminPath = isAnyAdminPath();
      const hasAdminTab = hasAdminOnlyQueryTab();

      // 1. Installed native Android TWA / Capacitor mobile app is strictly subscriber-only
      if (nativeMobileApp && (onAdminPath || hasAdminTab)) {
        try {
          window.history.replaceState({}, '', '/');
        } catch {
          // Ignore history restriction
        }
        setIsAdminRoute(false);
        setActiveTabState('dashboard');
        return;
      }

      // 2. Authenticated subscribers can NEVER navigate to any /admin* path, #/admin hash, or admin tab
      if (authSession && !isAdminSession) {
        if (onAdminPath || hasAdminTab) {
          try {
            window.history.replaceState({}, '', '/');
          } catch {
            // Ignore history restriction
          }
          setActiveTabState('dashboard');
        }
        setIsAdminRoute(false);
        return;
      }

      // 3. Unauthenticated web visitors accessing any /admin/* sub-path are redirected to dedicated /admin/login
      if (!authSession && onAdminPath && !nativeMobileApp) {
        const currentPathname = window.location.pathname.replace(/\/+$/, '').toLowerCase();
        if (currentPathname !== '/admin' && currentPathname !== '/admin/login') {
          try {
            window.history.replaceState({}, '', '/admin/login');
          } catch {
            // Ignore history restriction
          }
        } else if (window.location.hash) {
          try {
            window.history.replaceState({}, '', '/admin/login');
          } catch {
            // Ignore history restriction
          }
        }
        setIsAdminRoute(true);
        return;
      }

      // 4. Unauthenticated visitors on subscriber pages cannot keep admin-only ?tab= params
      if (!authSession && hasAdminTab) {
        try {
          window.history.replaceState({}, '', '/');
        } catch {
          // Ignore history restriction
        }
        setActiveTabState('dashboard');
      }

      setIsAdminRoute(!nativeMobileApp && onAdminPath);
    };

    syncRoute();
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => {
      window.removeEventListener('popstate', syncRoute);
      window.removeEventListener('hashchange', syncRoute);
    };
  }, [authSession, isAdminSession]);

  const handleLogout = async () => {
    const wasAdmin = isAdminSession;
    try {
      if (getStoredAuthToken()) {
        await authFetch('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // Proceed with local token removal even if server is unreachable
    } finally {
      // Session-only logout: clear ONLY authentication tokens & transient feed caches.
      // NEVER call localStorage.clear()/sessionStorage.clear(), NEVER sign out Firebase cloud sync,
      // and NEVER reset or overwrite saved Admin Settings in Firestore or the backend.
      clearClientNetworkCaches();
      clearMarketSnapshot();
      setStoredAuthToken(null);
      setStoredAdminSession(null);
      setAuthSession(null);
      hasScannerStateRef.current = false;
      setScannerState(null);
      setDailyRecords([]);
      setAuthError(null);
      setMarketLoadError(null);
      setIsSettingsOpen(false);
      setActiveTabState('dashboard');
      if (wasAdmin && !isNativeMobileSubscriberApp()) {
        try {
          window.history.replaceState({}, '', '/admin/login');
        } catch {
          // Ignore history restriction
        }
        setIsAdminRoute(true);
      } else {
        try {
          window.history.replaceState({}, '', '/');
        } catch {
          // Ignore history restriction
        }
        setIsAdminRoute(false);
      }
    }
  };

  const handleAuthenticated = (session: SubscriptionSessionResponse) => {
    if (session.role !== 'ADMIN' && session.mobileNumber) {
      setLastSubscriberMobile(session.mobileNumber);
    }
    if (session.accessLevel !== 'ADMIN_FULL' && session.accessLevel !== 'ACTIVE_FULL') {
      setStoredAuthToken(null);
      setStoredAdminSession(null);
      setAuthSession(null);
      setAuthError(
        session.accessLevel === 'UNAPPROVED_DENIED'
          ? 'Your mobile number is not approved. Please contact support.'
          : 'Your subscription has expired. Please renew to continue.'
      );
      return;
    }

    setAuthSession(session);
    setAuthError(null);
    // Immediately hydrate latest Admin Settings from Firestore upon login
    void hydrateGlobalSettings(session.role === 'ADMIN' && session.accessLevel === 'ADMIN_FULL');
    if (session.role === 'ADMIN' && session.accessLevel === 'ADMIN_FULL') {
      isAdminSessionRef.current = true;
      setStoredAdminSession({
        authenticated: true,
        isAdmin: true,
        role: 'ADMIN',
        accessLevel: 'ADMIN_FULL',
        email: session.email,
        fullName: session.fullName || 'Administrator',
        loggedInAt: session.sessionStartedAt || new Date().toISOString(),
      });
      try {
        window.history.replaceState({}, '', '/admin');
      } catch {
        // Ignore history restriction
      }
      setIsAdminRoute(true);
      setActiveTabState('subscriptions');

      authFetch('/api/admin/summary')
        .then((res) => (res.ok ? safeJsonResponse(res) : null))
        .then((adminData) => {
          if (!adminData?.summary) return;
          const pendingApprovals = Number(adminData.summary.pendingApprovalCount || 0);
          setPendingSubscriptionsCount(pendingApprovals);
          if (pendingApprovals > 0) {
            setActiveTabState('subscriptions');
          }
        })
        .catch(() => {});
    } else {
      isAdminSessionRef.current = false;
      if (typeof window !== 'undefined' && (isAnyAdminPath() || hasAdminOnlyQueryTab())) {
        try {
          window.history.replaceState({}, '', '/');
        } catch {
          // Ignore history restriction
        }
      }
      setIsAdminRoute(false);
      setActiveTabState('dashboard');
    }
  };

  const handleToggleSound = () => {
    const nextVal = !soundEnabled;
    setSoundEnabled(nextVal);
    alertSoundManager.setSoundEnabled(nextVal);
    if (nextVal) alertSoundManager.playBuyCallSound();
  };

  const handleToggleAlertMode = async (mode: 'LTP_INSTANT' | 'CANDLE_CONFIRMED') => {
    setAlertMode(mode);
    try {
      const res = await authFetch('/api/alert-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      if (res.status === 401 || res.status === 403) await syncSessionFromServer();
    } catch (e) {
      console.error('Failed to update alert mode:', e);
    }
  };

  const handleTriggerTestAlert = async (type: 'BUY_CALL' | 'BUY_PUT') => {
    try {
      const res = await authFetch('/api/trigger-test-alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type }),
      });
      if (res.status === 401 || res.status === 403) {
        await syncSessionFromServer();
        return;
      }
      if (res.ok) {
        const data = await safeJsonResponse(res);
        if (data.alert) {
          alertedIdsRef.current.add(data.alert.id);
          fetchMarketData(false);
        }
      }
    } catch (e) {
      console.error('Failed to trigger test alert:', e);
    }
  };

  const handleClearAlerts = async () => {
    try {
      const res = await authFetch('/api/reset-alerts', { method: 'POST' });
      if (res.status === 401 || res.status === 403) {
        await syncSessionFromServer();
        return;
      }
      alertedIdsRef.current.clear();
      fetchMarketData(false);
    } catch (e) {
      console.error('Failed to reset alerts:', e);
    }
  };

  const handleSetSessionMode = async (mode: 'LIVE' | 'REPLAY', timeMinutes?: number) => {
    try {
      const res = await authFetch('/api/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, replayTimeMinutes: timeMinutes }),
      });
      if (res.status === 401 || res.status === 403) {
        await syncSessionFromServer();
        return;
      }
      if (res.ok) {
        const data = await safeJsonResponse(res);
        if (data.state) setScannerState(data.state);
      }
    } catch (e) {
      console.error('Failed to change session mode:', e);
    }
  };

  if (authChecking || !settingsHydrated) {
    return (
      <div className="min-h-screen bg-[#050914] flex flex-col items-center justify-center gap-4 text-slate-200 px-4">
        <ProfitBullLogo variant="lockup" size="md" subtitle="NSE Options & Intraday Terminal" />
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <RefreshCw size={15} className="animate-spin text-orange-400" />
          <span className="font-medium tracking-wide">{t.common.verifyingSession}</span>
        </div>
      </div>
    );
  }

  const routeFallback = (
    <div className="min-h-screen bg-[#050914] flex flex-col items-center justify-center gap-4 text-slate-300 px-4">
      <ProfitBullLogo variant="lockup" size="md" subtitle="NSE Options & Intraday Terminal" />
      <div className="flex items-center gap-2 text-xs text-slate-400">
        <RefreshCw size={15} className="animate-spin text-emerald-400" />
        <span className="font-medium">{t.common.loadingApp}</span>
      </div>
    </div>
  );

  // Unauthenticated, unapproved, inactive, or expired user -> Strictly separated Admin vs Subscriber portal
  if (!authSession || !hasFullAccess) {
    if (isAdminRoute && !isNativeMobileSubscriberApp()) {
      return (
        <Suspense fallback={routeFallback}>
          <AdminLoginPage
            initialError={authError}
            onAuthenticated={handleAuthenticated}
          />
        </Suspense>
      );
    }
    return (
      <Suspense fallback={routeFallback}>
        <SubscriberAccessGate
          plans={plans}
          razorpayBaseLink={razorpayBaseLink}
          initialError={authError}
          prefillMobile={lastSubscriberMobile}
          onAuthenticated={handleAuthenticated}
        />
      </Suspense>
    );
  }

  // Immediate Approval Congratulations Popup if not yet acknowledged by subscriber
  if (!isAdminSession && hasFullAccess && authSession.pendingApprovalPopup) {
    return (
      <div className="min-h-screen bg-[#060b16]">
        <Suspense fallback={routeFallback}>
          <SubscriptionApprovalModal
            data={authSession.pendingApprovalPopup}
            busy={acknowledgingPopup}
            onContinue={handleAcknowledgePopup}
          />
        </Suspense>
      </div>
    );
  }

  // Mandatory Share Market Trading Disclaimer Gate for subscribers who have not accepted latest version
  if (!isAdminSession && authSession.disclaimerAccepted === false) {
    return (
      <Suspense fallback={routeFallback}>
        <TradingDisclaimerPage
          session={authSession}
          onAccepted={(updatedSession) => {
            setAuthSession(updatedSession);
            setActiveTab('dashboard');
          }}
          onLogout={handleLogout}
        />
      </Suspense>
    );
  }

  // Active Subscriber or Admin loading market feed (with recovery UI if initial fetch fails)
  if ((loading || !scannerState) && activeTab !== 'subscriptions' && activeTab !== 'my-subscription') {
    if (!loading && !scannerState && marketLoadError) {
      return (
        <div className="min-h-screen bg-[#050914] flex items-center justify-center p-4 text-slate-200">
          <div className="max-w-md w-full rounded-2xl bg-[#0B1221] border border-slate-800/90 p-6 space-y-4 text-center pb-fade-in">
            <AlertTriangle size={28} className="text-amber-400 mx-auto" />
            <div className="space-y-1">
              <h2 className="font-display text-lg font-bold text-white">
                Connection Interrupted
              </h2>
              <p className="text-xs sm:text-sm text-slate-400">{marketLoadError}</p>
            </div>
            <div className="flex items-center justify-center gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  setMarketLoadError(null);
                  setLoading(true);
                  fetchMarketData(false);
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <RefreshCw size={14} />
                <span>Retry Connection</span>
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#050914] hover:bg-slate-900 border border-slate-700 text-slate-300 text-xs font-semibold cursor-pointer transition-colors"
              >
                {t.common.signOut}
              </button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="min-h-screen bg-[#050914] flex flex-col items-center justify-center gap-4 text-slate-300 px-4">
        <ProfitBullLogo variant="lockup" size="md" subtitle="Syncing Live NSE Market Feed" />
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <RefreshCw size={15} className="animate-spin text-emerald-400" />
          <span className="font-medium">{t.common.loadingApp}</span>
        </div>
      </div>
    );
  }

  if (!isAdminSession) {
    return (
      <Suspense fallback={routeFallback}>
        <SubscriberCleanWorkspace
          authSession={authSession}
          setAuthSession={setAuthSession}
          activeSubscriber={activeSubscriber}
          scannerState={scannerState}
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          isRefreshing={isRefreshing}
          onRefreshMarket={fetchMarketData}
          onRefreshPerformance={fetchPerformance}
          soundEnabled={soundEnabled}
          onToggleSound={handleToggleSound}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onLogout={handleLogout}
          showRenewalBanner={showRenewalBanner}
          isCriticalExpiry={isCriticalExpiry}
          expiryCountdownText={subCountdown.fullCountdown}
        />

        {scannerState && isSettingsOpen && (
          <Suspense fallback={null}>
            <SettingsModal
              isOpen={isSettingsOpen}
              onClose={() => setIsSettingsOpen(false)}
              soundEnabled={soundEnabled}
              setSoundEnabled={setSoundEnabled}
              vibrationEnabled={vibrationEnabled}
              setVibrationEnabled={setVibrationEnabled}
              notificationsEnabled={notificationsEnabled}
              setNotificationsEnabled={setNotificationsEnabled}
              alertMode={alertMode}
              setAlertMode={handleToggleAlertMode}
              sessionMode={scannerState.mode}
              setSessionMode={handleSetSessionMode}
              dataSource={scannerState.dataSource}
              userEmail={
                authSession.mobileNumber ||
                (authSession.email.endsWith('@mobile.profitbull.local')
                  ? authSession.fullName
                  : authSession.email)
              }
              userRole={authSession.role}
              globalTradingMode={
                scannerState.globalTradingMode ||
                scannerState.algoEngine?.executionMode
              }
              onLogout={handleLogout}
            />
          </Suspense>
        )}

        {hasFullAccess && hasAcceptedDisclaimer && authSession.pendingApprovalPopup && (
          <Suspense fallback={null}>
            <SubscriptionApprovalModal
              data={authSession.pendingApprovalPopup}
              busy={acknowledgingPopup}
              onContinue={handleAcknowledgePopup}
            />
          </Suspense>
        )}
      </Suspense>
    );
  }

  return (
    <Suspense fallback={routeFallback}>
      <AdminCleanWorkspace
        authSession={authSession}
        scannerState={scannerState}
        isRefreshing={isRefreshing}
        autoRefreshSec={autoRefreshSec}
        onRefreshMarket={fetchMarketData}
        onPendingCountChange={setPendingSubscriptionsCount}
        soundEnabled={soundEnabled}
        onToggleSound={handleToggleSound}
        vibrationEnabled={vibrationEnabled}
        setVibrationEnabled={setVibrationEnabled}
        notificationsEnabled={notificationsEnabled}
        setNotificationsEnabled={setNotificationsEnabled}
        onSetSessionMode={handleSetSessionMode}
        onLogout={handleLogout}
      />
    </Suspense>
  );
}
