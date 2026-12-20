import React, { useState, useEffect, useCallback } from 'react';
import {
  SubscriptionPlanCode,
  SubscriptionPlanRecord,
  SubscriptionSessionResponse,
  PublicInviteContext,
  InviteTargetPlan,
  MobileAccessStatusResponse,
  SubscriberApprovalPopupData,
} from '../types/scanner';
import { SubscriptionApprovalModal } from './SubscriptionApprovalModal';
import {
  authFetch,
  getDeviceLabel,
  getNetworkProfile,
  getOrCreateDeviceId,
  getStoredAuthToken,
  publicFetch,
  safeJsonResponse,
  setStoredAuthToken,
} from '../utils/authClient';
import { useSubscriberLanguage } from '../i18n/LanguageContext';
import { LanguageSelector } from './LanguageSelector';
import { ProfitBullLogo } from './ProfitBullLogo';
import {
  Smartphone,
  AlertTriangle,
  CheckCircle2,
  ArrowRight,
  Lock,
  Clock,
  RefreshCw,
  Send,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  User,
} from 'lucide-react';

interface SubscriberAccessGateProps {
  plans: SubscriptionPlanRecord[];
  razorpayBaseLink?: string;
  initialError?: string | null;
  prefillMobile?: string | null;
  onAuthenticated: (session: SubscriptionSessionResponse) => void;
  onAccountDisabled?: (mobileNumber?: string | null) => void;
}

const REQUEST_CONFIRMATION_MSG =
  'Your subscription request has been submitted successfully. Please wait for approval.';
const WATCHED_MOBILE_STORAGE_KEY = 'pb_pending_watch_mobile';
const REMEMBERED_SUBSCRIBER_MOBILE_KEY = 'pb_remembered_subscriber_mobile';
const REMEMBER_SUBSCRIBER_PREF_KEY = 'pb_remember_subscriber_pref';

function readStorageItem(storage: 'local' | 'session', key: string): string {
  try {
    if (typeof window === 'undefined') return '';
    const store = storage === 'local' ? window.localStorage : window.sessionStorage;
    return store.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeStorageItem(storage: 'local' | 'session', key: string, value: string): void {
  try {
    if (typeof window === 'undefined') return;
    const store = storage === 'local' ? window.localStorage : window.sessionStorage;
    if (value) {
      store.setItem(key, value);
    } else {
      store.removeItem(key);
    }
  } catch {
    // Ignore storage restriction
  }
}

function validateIndianMobileClient(raw: string): {
  valid: boolean;
  normalized?: string;
  error?: string;
} {
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  }
  if (!/^[6-9]\d{9}$/.test(digits)) {
    return {
      valid: false,
      error: 'Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.',
    };
  }
  return { valid: true, normalized: `+91${digits}` };
}

function stripCountryPrefixForInput(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('@')) return trimmed;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits.slice(-10) || trimmed;
}

function validateLoginIdentifierClient(raw: string): {
  valid: boolean;
  mode?: 'EMAIL' | 'MOBILE';
  normalized?: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'Please enter your registered Email or 10-digit Mobile Number.',
    };
  }
  if (trimmed.includes('@')) {
    const cleanEmail = trimmed.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return {
        valid: false,
        error: 'Please enter a valid registered Email or 10-digit Mobile Number.',
      };
    }
    return { valid: true, mode: 'EMAIL', normalized: cleanEmail };
  }
  const mobileValidation = validateIndianMobileClient(trimmed);
  if (!mobileValidation.valid || !mobileValidation.normalized) {
    return {
      valid: false,
      error: 'Please enter a valid registered Email or 10-digit Mobile Number.',
    };
  }
  return { valid: true, mode: 'MOBILE', normalized: mobileValidation.normalized };
}

function getInitialSubscriberView(): 'LOGIN' | 'REQUEST' {
  if (typeof window === 'undefined') return 'LOGIN';
  const params = new URLSearchParams(window.location.search);
  const viewParam = (params.get('view') || '').toLowerCase();
  if (params.has('invite') || viewParam === 'request' || viewParam === 'subscribe') {
    return 'REQUEST';
  }
  return 'LOGIN';
}

export const SubscriberAccessGate: React.FC<SubscriberAccessGateProps> = ({
  plans,
  razorpayBaseLink = 'https://razorpay.me/@profitbull',
  initialError = null,
  prefillMobile = null,
  onAuthenticated,
  onAccountDisabled,
}) => {
  const { t, language } = useSubscriberLanguage();
  const [activeView, setActiveView] = useState<'LOGIN' | 'REQUEST'>(() =>
    getInitialSubscriberView()
  );

  // Resilient plans fallback if parent fetch failed or hasn't finished
  const [fallbackPlans, setFallbackPlans] = useState<SubscriptionPlanRecord[]>([]);
  const [effectiveRazorpayLink, setEffectiveRazorpayLink] = useState<string>(razorpayBaseLink);
  const displayedPlans = plans.length > 0 ? plans : fallbackPlans;

  // Invite Link / Deep-link state
  const [inviteContext, setInviteContext] = useState<PublicInviteContext | null>(null);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const [highlightedPlan, setHighlightedPlan] = useState<InviteTargetPlan>('ALL');
  const [selectedPlan, setSelectedPlan] = useState<SubscriptionPlanCode>('MONTHLY');

  // Subscriber login & request state
  const [mobileNumber, setMobileNumber] = useState<string>(() => {
    if (prefillMobile) return stripCountryPrefixForInput(prefillMobile);
    const watched = readStorageItem('session', WATCHED_MOBILE_STORAGE_KEY);
    if (watched) return stripCountryPrefixForInput(watched);
    const remembered = readStorageItem('local', REMEMBERED_SUBSCRIBER_MOBILE_KEY);
    return remembered ? stripCountryPrefixForInput(remembered) : '';
  });
  const [subscriberPassword, setSubscriberPassword] = useState<string>('');
  const [showSubscriberPassword, setShowSubscriberPassword] = useState<boolean>(false);
  const [rememberSubscriber, setRememberSubscriber] = useState<boolean>(() => {
    const savedPref = readStorageItem('local', REMEMBER_SUBSCRIBER_PREF_KEY);
    if (savedPref === '0') return false;
    return true;
  });
  const [showForgotPassword, setShowForgotPassword] = useState<boolean>(false);

  // Real-time subscription status & request state
  const [checkedMobile, setCheckedMobile] = useState<string>(() => {
    if (prefillMobile) return '';
    return readStorageItem('session', WATCHED_MOBILE_STORAGE_KEY);
  });
  const [fullName, setFullName] = useState<string>('');
  const [paymentRef, setPaymentRef] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [requestBusy, setRequestBusy] = useState<boolean>(false);
  const [checkingStatus, setCheckingStatus] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialError);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [requestConfirmedMsg, setRequestConfirmedMsg] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<MobileAccessStatusResponse | null>(null);
  const [approvalPopupData, setApprovalPopupData] = useState<SubscriberApprovalPopupData | null>(
    null
  );
  const [pendingLoginSession, setPendingLoginSession] =
    useState<SubscriptionSessionResponse | null>(null);
  const [acknowledgingPopup, setAcknowledgingPopup] = useState<boolean>(false);

  useEffect(() => {
    setErrorMsg(initialError);
  }, [initialError]);

  useEffect(() => {
    if (razorpayBaseLink) setEffectiveRazorpayLink(razorpayBaseLink);
  }, [razorpayBaseLink]);

  useEffect(() => {
    if (plans.length > 0) return;
    let active = true;
    publicFetch('/api/subscriptions/plans')
      .then((res) => (res.ok ? safeJsonResponse(res) : null))
      .then((data) => {
        if (!active || !data) return;
        if (Array.isArray(data.plans) && data.plans.length > 0) {
          setFallbackPlans(data.plans);
        }
        if (typeof data.razorpayBaseLink === 'string' && data.razorpayBaseLink.trim()) {
          setEffectiveRazorpayLink(data.razorpayBaseLink.trim());
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [plans.length]);

  useEffect(() => {
    if (prefillMobile) {
      setMobileNumber((prev) => prev || stripCountryPrefixForInput(prefillMobile));
    }
  }, [prefillMobile]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const inviteCode = (params.get('invite') || '').trim();
    const portalParam = (params.get('portal') || '').trim().toLowerCase();
    const mobileParam = (params.get('mobile') || '').trim();
    const planParam = (params.get('plan') || '').trim().toUpperCase();

    if (mobileParam) {
      const cleanedParam = stripCountryPrefixForInput(mobileParam);
      setMobileNumber(cleanedParam);
      if (portalParam === 'subscriber') {
        publicFetch('/api/auth/mobile-status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mobileNumber: mobileParam }),
        })
          .then((r) => (r.ok ? safeJsonResponse(r) : null))
          .then((statusData) => {
            if (statusData?.approvalStatus === 'APPROVED' && statusData.isActive === false) {
              onAccountDisabled?.(statusData.mobileNumber || mobileParam);
            }
          })
          .catch(() => {});
      }
    }
    if (planParam === 'MONTHLY' || planParam === 'QUARTERLY') {
      setHighlightedPlan(planParam);
      setSelectedPlan(planParam);
    }

    if (!inviteCode) return;

    setActiveView('REQUEST');
    let active = true;
    (async () => {
      try {
        const res = await publicFetch(`/api/invite/${encodeURIComponent(inviteCode)}`);
        const data = await safeJsonResponse(res);
        if (!active) return;
        if (res.ok && data.success && data.invite) {
          const ctx = data.invite as PublicInviteContext;
          setInviteContext(ctx);
          if (ctx.targetPlan === 'MONTHLY' || ctx.targetPlan === 'QUARTERLY') {
            setHighlightedPlan(ctx.targetPlan);
            setSelectedPlan(ctx.targetPlan);
          }
          if (ctx.targetMobile && !mobileParam) {
            setMobileNumber(stripCountryPrefixForInput(ctx.targetMobile));
          }
        } else {
          setInviteNotice(
            data.error ||
              'This invite link is no longer active. You can still sign in or submit a subscription request below.'
          );
        }
      } catch {
        // Ignore network transient cleanly
      }
    })();

    return () => {
      active = false;
    };
  }, [onAccountDisabled]);

  const fetchMobileStatus = useCallback(async (mobileInput: string) => {
    const res = await publicFetch('/api/auth/mobile-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mobileNumber: mobileInput.trim() }),
    });
    const data = await safeJsonResponse(res);
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Please enter a valid 10-digit mobile number.');
    }
    return data as MobileAccessStatusResponse & { success: boolean };
  }, []);

  // Real-time status watch after a blocked/pending/expired check so subscriber sees activation updates live
  useEffect(() => {
    if (!checkedMobile) return;
    let active = true;

    const applyStatus = (statusData: MobileAccessStatusResponse) => {
      if (!active) return;
      setLiveStatus(statusData);
      if (statusData.canAccess) {
        setErrorMsg(null);
        setRequestConfirmedMsg(null);
        if (statusData.approvalPopup) {
          setApprovalPopupData(statusData.approvalPopup);
        }
        setInfoMsg(
          `Mobile ${statusData.mobileNumber || checkedMobile} is approved with an active ${
            statusData.planName || 'subscription'
          }${
            statusData.expiryDate ? ` (valid till ${statusData.expiryDate.slice(0, 10)})` : ''
          }. Sign in below to enter your dashboard.`
        );
      } else if (statusData.pendingRequest) {
        setInfoMsg(null);
        setErrorMsg(null);
        setApprovalPopupData(null);
        setRequestConfirmedMsg(REQUEST_CONFIRMATION_MSG);
      } else if (statusData.approvalStatus === 'APPROVED' && !statusData.isActive) {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(t.accessGate.disabledMsg);
        onAccountDisabled?.(statusData.mobileNumber || checkedMobile);
      } else if (
        (statusData.subscriptionStatus as string) === 'DEACTIVATED' ||
        statusData.subscriptionStatus === 'SUSPENDED'
      ) {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(t.accessGate.deactivatedMsg);
      } else if (
        statusData.approvalStatus === 'APPROVED' &&
        statusData.isActive &&
        !statusData.hasActiveSubscription
      ) {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(t.accessGate.expiredMsg);
      } else if (statusData.latestRequest?.status === 'REJECTED') {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(
          statusData.latestRequest.rejectionReason
            ? `Subscription request rejected: ${statusData.latestRequest.rejectionReason}`
            : 'Your subscription request was rejected. Please contact support for assistance.'
        );
      } else {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(t.accessGate.notApprovedMsg);
      }
    };

    let statusInFlight = false;
    const syncStatus = async () => {
      if (statusInFlight) return;
      statusInFlight = true;
      try {
        const latest = await fetchMobileStatus(checkedMobile);
        applyStatus(latest);
      } catch {
        // Keep current message on transient error
      } finally {
        statusInFlight = false;
      }
    };

    syncStatus();

    let es: EventSource | null = null;
    if (typeof window !== 'undefined' && typeof EventSource !== 'undefined') {
      try {
        es = new EventSource(
          `/api/auth/mobile-events?mobileNumber=${encodeURIComponent(checkedMobile)}`
        );
        es.addEventListener('status', (evt) => {
          try {
            const payload = JSON.parse((evt as MessageEvent).data) as MobileAccessStatusResponse;
            if (payload?.approvalStatus) {
              applyStatus(payload);
            }
          } catch {
            // Ignore malformed SSE payload
          }
        });
      } catch {
        es = null;
      }
    }

    const onFocus = () => {
      if (navigator.onLine !== false) syncStatus();
    };
    const onPageHide = () => es?.close();
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    window.addEventListener('pagehide', onPageHide);
    const netProfile = getNetworkProfile();
    const pollDelay = es
      ? Math.max(netProfile.recommendedPollMs, 20_000)
      : netProfile.isSlow
      ? 12_000
      : 6_000;
    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        syncStatus();
      }
    }, pollDelay);

    return () => {
      active = false;
      es?.close();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
      window.removeEventListener('pagehide', onPageHide);
      window.clearInterval(pollTimer);
    };
  }, [checkedMobile, fetchMobileStatus, onAccountDisabled, t]);

  const attemptMobileLogin = async (targetIdentifierInput?: string) => {
    const raw = (targetIdentifierInput ?? mobileNumber).trim();
    const idValidation = validateLoginIdentifierClient(raw);
    if (!idValidation.valid || !idValidation.normalized) {
      setErrorMsg(
        idValidation.error || 'Please enter a valid registered Email or 10-digit Mobile Number.'
      );
      return;
    }

    if (!subscriberPassword.trim()) {
      setErrorMsg('Please enter a valid password.');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    setRequestConfirmedMsg(null);
    try {
      const deviceId = getOrCreateDeviceId();
      const deviceLabel = getDeviceLabel();
      const res = await publicFetch('/api/auth/mobile-login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': deviceId,
        },
        body: JSON.stringify({
          identifier: idValidation.normalized,
          email: idValidation.mode === 'EMAIL' ? idValidation.normalized : undefined,
          mobileNumber: idValidation.mode === 'MOBILE' ? idValidation.normalized : undefined,
          password: subscriberPassword,
          fullName: fullName.trim() || undefined,
          inviteCode: inviteContext?.code || undefined,
          deviceId,
          deviceLabel,
          preferredLanguage: language,
        }),
      });
      const data = await safeJsonResponse(res);

      if (res.ok && data.success && data.token && data.session) {
        const sess = data.session as SubscriptionSessionResponse;
        if (sess.role === 'ADMIN' || sess.accessLevel !== 'ACTIVE_FULL') {
          setErrorMsg('Please sign in with an approved subscriber account.');
          return;
        }
        writeStorageItem('local', REMEMBER_SUBSCRIBER_PREF_KEY, rememberSubscriber ? '1' : '0');
        if (rememberSubscriber) {
          writeStorageItem(
            'local',
            REMEMBERED_SUBSCRIBER_MOBILE_KEY,
            stripCountryPrefixForInput(raw)
          );
        } else {
          writeStorageItem('local', REMEMBERED_SUBSCRIBER_MOBILE_KEY, '');
        }
        setStoredAuthToken(data.token, rememberSubscriber);
        writeStorageItem('session', WATCHED_MOBILE_STORAGE_KEY, '');
        if (sess.pendingApprovalPopup) {
          setPendingLoginSession(sess);
          setApprovalPopupData(sess.pendingApprovalPopup);
          return;
        }
        onAuthenticated(sess);
        return;
      }

      // Strictly display credential / password errors without falling through to passwordless status checks
      if (
        res.status === 401 ||
        data.errorCode === 'PASSWORD_REQUIRED' ||
        data.errorCode === 'PASSWORD_NOT_SET' ||
        data.errorCode === 'INVALID_CREDENTIALS' ||
        data.errorCode === 'IDENTIFIER_REQUIRED' ||
        data.errorCode === 'INVALID_IDENTIFIER' ||
        data.errorCode === 'ADMIN_USE_DEDICATED_LOGIN'
      ) {
        setErrorMsg(data.error || 'Invalid credentials.');
        return;
      }

      const resolvedNum =
        data.mobileNumber ||
        (idValidation.mode === 'MOBILE' ? idValidation.normalized : undefined);

      if (resolvedNum) {
        setCheckedMobile(resolvedNum);
        writeStorageItem('session', WATCHED_MOBILE_STORAGE_KEY, resolvedNum);
        try {
          const statusData = await fetchMobileStatus(resolvedNum);
          setLiveStatus(statusData);
        } catch {
          // Ignore if status query fails
        }
      }

      if (data.errorCode === 'PENDING_APPROVAL') {
        setErrorMsg(null);
        setInfoMsg(null);
        setRequestConfirmedMsg(data.error || REQUEST_CONFIRMATION_MSG);
      } else if (
        data.errorCode === 'MOBILE_DISABLED' ||
        data.errorCode === 'MOBILE_INACTIVE' ||
        data.errorCode === 'MOBILE_BLOCKED'
      ) {
        setErrorMsg(
          language !== 'en' ? t.accessGate.disabledMsg : data.error || t.accessGate.disabledMsg
        );
        onAccountDisabled?.(resolvedNum);
      } else if (data.errorCode === 'SUBSCRIPTION_DEACTIVATED') {
        setErrorMsg(
          language !== 'en'
            ? t.accessGate.deactivatedMsg
            : data.error || t.accessGate.deactivatedMsg
        );
      } else if (
        data.errorCode === 'SUBSCRIPTION_EXPIRED' ||
        data.errorCode === 'SUBSCRIPTION_REQUIRED'
      ) {
        setErrorMsg(
          language !== 'en' ? t.accessGate.expiredMsg : data.error || t.accessGate.expiredMsg
        );
      } else if (data.errorCode === 'REQUEST_REJECTED') {
        setErrorMsg(
          data.error || 'Your subscription request was rejected. Please contact support.'
        );
      } else {
        setErrorMsg(data.error || 'Invalid credentials.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to verify subscriber access. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubscriberSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await attemptMobileLogin();
  };

  const handleRequestSubscription = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    setRequestConfirmedMsg(null);
    const validation = validateIndianMobileClient(mobileNumber);
    if (!validation.valid || !validation.normalized) {
      setErrorMsg(validation.error || 'Please enter a valid 10-digit mobile number.');
      return;
    }

    setRequestBusy(true);
    try {
      const res = await publicFetch('/api/subscriptions/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobileNumber: validation.normalized,
          fullName: fullName.trim() || undefined,
          planCode: selectedPlan,
          transactionRef: paymentRef.trim() || undefined,
        }),
      });
      const data = await safeJsonResponse(res);

      if (res.ok && data.success) {
        const resolved = data.request?.mobileNumber || validation.normalized;
        setCheckedMobile(resolved);
        writeStorageItem('session', WATCHED_MOBILE_STORAGE_KEY, resolved);
        setPaymentRef('');
        setRequestConfirmedMsg(data.message || REQUEST_CONFIRMATION_MSG);
        try {
          const statusData = await fetchMobileStatus(resolved);
          setLiveStatus(statusData);
        } catch {
          // Status watch will pick it up
        }
        return;
      }

      if (data.errorCode === 'SUBSCRIPTION_ALREADY_ACTIVE') {
        setActiveView('LOGIN');
        setErrorMsg(null);
        setInfoMsg(
          'Your subscription is already active. Please sign in below with your registered Email/Mobile and Password.'
        );
        return;
      }

      if (data.errorCode === 'DUPLICATE_PENDING_REQUEST') {
        setCheckedMobile(validation.normalized);
        writeStorageItem('session', WATCHED_MOBILE_STORAGE_KEY, validation.normalized);
        setRequestConfirmedMsg(
          data.error ||
            'A subscription request for this mobile number is already pending approval.'
        );
        return;
      }

      setErrorMsg(data.error || 'Unable to submit subscription request. Please try again.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to submit subscription request right now.');
    } finally {
      setRequestBusy(false);
    }
  };

  const handleAcknowledgeAndEnter = async () => {
    if (!approvalPopupData) return;
    setAcknowledgingPopup(true);
    const targetMobile = approvalPopupData.mobileNumber;
    const reqId = approvalPopupData.requestId;
    const cachedSession = pendingLoginSession;
    try {
      const fetcher = getStoredAuthToken() ? authFetch : publicFetch;
      await fetcher('/api/subscriptions/acknowledge-approval', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobileNumber: targetMobile,
          requestId: reqId,
        }),
      });
    } catch {
      // Proceed even if ack retry needed
    } finally {
      writeStorageItem('session', WATCHED_MOBILE_STORAGE_KEY, '');
      setApprovalPopupData(null);
      setPendingLoginSession(null);
      setAcknowledgingPopup(false);
    }
    if (cachedSession) {
      onAuthenticated({ ...cachedSession, pendingApprovalPopup: null });
      return;
    }
    setActiveView('LOGIN');
    setErrorMsg(null);
    setInfoMsg(
      'Your subscription is approved and active. Please enter your registered Email/Mobile and Password below to sign in.'
    );
  };

  const handleManualStatusRefresh = async () => {
    const target = (checkedMobile || mobileNumber).trim();
    if (!target) return;
    setCheckingStatus(true);
    try {
      const statusData = await fetchMobileStatus(target);
      setLiveStatus(statusData);
      if (statusData.canAccess) {
        setErrorMsg(null);
        setRequestConfirmedMsg(null);
        if (statusData.approvalPopup) {
          setApprovalPopupData(statusData.approvalPopup);
        } else {
          setActiveView('LOGIN');
          setInfoMsg(
            'Your subscription is active. Please sign in below with your registered Email/Mobile and Password.'
          );
        }
      } else if (statusData.pendingRequest) {
        setInfoMsg(null);
        setErrorMsg(null);
        setRequestConfirmedMsg(REQUEST_CONFIRMATION_MSG);
      } else if (statusData.approvalStatus === 'APPROVED' && !statusData.isActive) {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(t.accessGate.disabledMsg);
        onAccountDisabled?.(statusData.mobileNumber || target);
      } else if (
        (statusData.subscriptionStatus as string) === 'DEACTIVATED' ||
        statusData.subscriptionStatus === 'SUSPENDED'
      ) {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(t.accessGate.deactivatedMsg);
      } else if (
        statusData.approvalStatus === 'APPROVED' &&
        statusData.isActive &&
        !statusData.hasActiveSubscription
      ) {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(t.accessGate.expiredMsg);
      } else {
        setInfoMsg(null);
        setRequestConfirmedMsg(null);
        setErrorMsg(t.accessGate.notApprovedMsg);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to check status right now.');
    } finally {
      setCheckingStatus(false);
    }
  };

  const handleSwitchView = (nextView: 'LOGIN' | 'REQUEST') => {
    setActiveView(nextView);
    setErrorMsg(null);
    setInfoMsg(null);
    setShowForgotPassword(false);
  };

  const visiblePlans =
    highlightedPlan === 'ALL'
      ? displayedPlans
      : displayedPlans.filter((p) => p.code === highlightedPlan);

  const activePlans = visiblePlans.length > 0 ? visiblePlans : displayedPlans;

  return (
    <div className="min-h-screen bg-[#050914] text-slate-100 flex flex-col">
      {/* Minimal Subscriber Top Bar */}
      <header className="bg-[#080E1C]/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <ProfitBullLogo variant="lockup" size="sm" />

          <div className="flex items-center gap-2 shrink-0">
            <LanguageSelector variant="compact" tone="dark" />
          </div>
        </div>
      </header>

      {/* Main Centered Subscriber Access Workspace */}
      <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-8 sm:py-12">
        <div className="w-full max-w-[460px] pb-fade-in">
          {/* Prominent Profit Bull Branding */}
          <div className="flex flex-col items-center text-center mb-6">
            <ProfitBullLogo variant="mark" size="lg" className="mb-3.5" />
            <h1 className="font-display text-2xl sm:text-[26px] font-bold tracking-tight text-white">
              PROFIT <span className="text-orange-400">BULL</span>
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              NSE ATM Options &amp; Smart Intraday Portal
            </p>
          </div>

          {/* Subscriber Card */}
          <div className="bg-[#0B1221] rounded-2xl border border-slate-800/90 shadow-[0_18px_48px_-16px_rgba(0,0,0,0.75)] overflow-hidden">
            <div className="h-1 w-full bg-gradient-to-r from-orange-500 via-orange-400 to-emerald-500" />

            <div className="p-6 sm:p-8">
              {/* Subscriber-Only Navigation: Subscriber Login & New Subscription Request */}
              <div
                role="tablist"
                aria-label="Subscriber Access Options"
                className="grid grid-cols-2 gap-1.5 bg-[#070D1A] p-1 rounded-xl border border-slate-800 mb-6"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeView === 'LOGIN'}
                  onClick={() => handleSwitchView('LOGIN')}
                  className={`min-h-[44px] px-2.5 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-all duration-150 ${
                    activeView === 'LOGIN'
                      ? 'bg-[#121D34] text-orange-400 border border-slate-700/80'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Smartphone size={15} className="shrink-0" aria-hidden="true" />
                  <span>Subscriber Login</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeView === 'REQUEST'}
                  onClick={() => handleSwitchView('REQUEST')}
                  className={`min-h-[44px] px-2.5 py-2 rounded-lg text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-all duration-150 ${
                    activeView === 'REQUEST'
                      ? 'bg-[#121D34] text-emerald-400 border border-slate-700/80'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Send size={14} className="shrink-0" aria-hidden="true" />
                  <span>New Subscription</span>
                </button>
              </div>

              {/* View Heading */}
              <div className="mb-5">
                <h2 className="font-display text-lg font-bold text-white">
                  {activeView === 'LOGIN' ? 'Subscriber Login' : 'New Subscription Request'}
                </h2>
                <p className="text-xs sm:text-sm text-slate-400 mt-1">
                  {activeView === 'LOGIN'
                    ? 'Sign in with your registered email or mobile number and password to access your trading dashboard.'
                    : 'Choose a subscription plan and submit your mobile number for activation.'}
                </p>
              </div>

              {/* Invite Link Notice */}
              {inviteNotice && (
                <div className="mb-4 rounded-xl bg-amber-500/10 border border-amber-500/30 px-3.5 py-3 text-xs text-amber-300 flex items-start gap-2.5">
                  <AlertTriangle size={15} className="text-amber-400 shrink-0 mt-0.5" />
                  <span>{inviteNotice}</span>
                </div>
              )}

              {/* Validation / Subscription Error Alert */}
              {errorMsg && (
                <div
                  role="alert"
                  className="mb-4 rounded-xl bg-rose-500/10 border border-rose-500/30 px-3.5 py-3 text-xs sm:text-[13px] text-rose-300 flex items-start gap-2.5"
                >
                  <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
                  <div className="flex-1 leading-relaxed">{errorMsg}</div>
                </div>
              )}

              {/* Pending Approval Confirmation Banner */}
              {requestConfirmedMsg && (
                <div
                  role="status"
                  className="mb-4 rounded-xl bg-amber-500/10 border border-amber-500/30 px-3.5 py-3 text-xs sm:text-[13px] text-amber-200 space-y-2.5"
                >
                  <div className="flex items-start gap-2.5">
                    <Clock size={16} className="text-amber-400 shrink-0 mt-0.5" />
                    <div className="flex-1 leading-relaxed">
                      <div className="font-semibold text-amber-300">Pending Approval</div>
                      <p className="mt-0.5 text-amber-200/90">{requestConfirmedMsg}</p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-amber-500/20">
                    <span className="text-[11px] text-amber-300 font-mono font-medium tabular-nums">
                      {checkedMobile || mobileNumber}
                    </span>
                    <button
                      type="button"
                      onClick={handleManualStatusRefresh}
                      disabled={checkingStatus}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-orange-400 hover:text-orange-300 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw size={13} className={checkingStatus ? 'animate-spin' : ''} />
                      <span>{checkingStatus ? 'Checking...' : 'Check Status'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Approved / Info Banner */}
              {infoMsg && (
                <div
                  role="status"
                  className="mb-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-3 text-xs sm:text-[13px] text-emerald-300 flex items-start gap-2.5"
                >
                  <CheckCircle2 size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                  <div className="flex-1 leading-relaxed">{infoMsg}</div>
                </div>
              )}

              {/* VIEW 1: SUBSCRIBER LOGIN */}
              {activeView === 'LOGIN' ? (
                <form onSubmit={handleSubscriberSubmit} className="space-y-4" noValidate>
                  {/* Registered Email or Mobile Number */}
                  <div>
                    <label
                      htmlFor="subscriber-mobile"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Registered Email or Mobile Number <span className="text-rose-400">*</span>
                    </label>
                    <div className="relative flex items-center rounded-xl border border-slate-700/90 bg-[#070D1A] focus-within:border-orange-500 focus-within:ring-2 focus-within:ring-orange-500/20 transition-all">
                      <User
                        size={16}
                        className="text-slate-400 ml-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <input
                        id="subscriber-mobile"
                        type="text"
                        autoComplete="username"
                        value={mobileNumber}
                        onChange={(e) => {
                          setMobileNumber(e.target.value);
                          if (errorMsg) setErrorMsg(null);
                        }}
                        placeholder="Enter registered email or 10-digit mobile"
                        className="w-full min-h-[46px] px-3 text-sm text-white placeholder:text-slate-500 focus:outline-none bg-transparent"
                        required
                      />
                    </div>
                  </div>

                  {/* Required Password with Show/Hide */}
                  <div>
                    <label
                      htmlFor="subscriber-password"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Password <span className="text-rose-400">*</span>
                    </label>
                    <div className="relative flex items-center rounded-xl border border-slate-700/90 bg-[#070D1A] focus-within:border-orange-500 focus-within:ring-2 focus-within:ring-orange-500/20 transition-all">
                      <Lock
                        size={16}
                        className="text-slate-400 ml-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <input
                        id="subscriber-password"
                        type={showSubscriberPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={subscriberPassword}
                        onChange={(e) => {
                          setSubscriberPassword(e.target.value);
                          if (errorMsg) setErrorMsg(null);
                        }}
                        placeholder="Enter your password"
                        className="w-full min-h-[46px] px-3 pr-11 text-sm text-white placeholder:text-slate-500 focus:outline-none bg-transparent"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowSubscriberPassword((v) => !v)}
                        aria-label={showSubscriberPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-0.5 top-1/2 -translate-y-1/2 w-10 h-10 inline-flex items-center justify-center text-slate-400 hover:text-white rounded-lg cursor-pointer transition-colors"
                      >
                        {showSubscriberPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                      </button>
                    </div>
                  </div>

                  {/* Remember Me & Forgot Password */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <label className="inline-flex items-center gap-2 text-xs sm:text-[13px] text-slate-400 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={rememberSubscriber}
                        onChange={(e) => {
                          const next = e.target.checked;
                          setRememberSubscriber(next);
                          writeStorageItem('local', REMEMBER_SUBSCRIBER_PREF_KEY, next ? '1' : '0');
                        }}
                        className="w-4 h-4 rounded border-slate-700 bg-[#070D1A] text-orange-500 focus:ring-orange-500/30 cursor-pointer accent-orange-500"
                      />
                      <span>Remember me</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => setShowForgotPassword((v) => !v)}
                      className="text-xs sm:text-[13px] font-semibold text-slate-300 hover:text-orange-400 cursor-pointer transition-colors"
                    >
                      Forgot Password?
                    </button>
                  </div>

                  {/* Inline Forgot Password Help */}
                  {showForgotPassword && (
                    <div className="rounded-xl bg-[#0F182B] border border-slate-800 px-3.5 py-3 text-xs text-slate-300 leading-relaxed flex items-start gap-2.5">
                      <HelpCircle size={15} className="text-orange-400 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold text-white">Password Help:</span>{' '}
                        Subscriber login strictly requires your registered Email or Mobile Number
                        and your account Password. Please contact the Profit Bull Administrator to
                        set or reset your password.
                      </div>
                    </div>
                  )}

                  {/* Primary Subscriber Login CTA */}
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-400 active:bg-orange-600 text-slate-950 text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    {busy ? (
                      <>
                        <RefreshCw size={16} className="animate-spin" />
                        <span>Signing In...</span>
                      </>
                    ) : (
                      <>
                        <Lock size={15} />
                        <span>Subscriber Login</span>
                        <ArrowRight size={16} />
                      </>
                    )}
                  </button>

                  {/* Live Status Recheck when watching an unapproved/expired mobile */}
                  {checkedMobile && !requestConfirmedMsg && !liveStatus?.canAccess && (
                    <div className="flex items-center justify-between pt-1 text-xs text-slate-400">
                      <span className="font-mono tabular-nums">Checked: {checkedMobile}</span>
                      <button
                        type="button"
                        onClick={handleManualStatusRefresh}
                        disabled={checkingStatus}
                        className="inline-flex items-center gap-1 font-semibold text-orange-400 hover:text-orange-300 cursor-pointer"
                      >
                        <RefreshCw size={12} className={checkingStatus ? 'animate-spin' : ''} />
                        <span>{checkingStatus ? 'Checking...' : 'Recheck Status'}</span>
                      </button>
                    </div>
                  )}

                  {/* Clean Switch to New Subscription Request */}
                  <div className="pt-4 mt-2 border-t border-slate-800/80 text-center text-xs sm:text-[13px] text-slate-400">
                    New to Profit Bull or renewing?{' '}
                    <button
                      type="button"
                      onClick={() => handleSwitchView('REQUEST')}
                      className="font-semibold text-orange-400 hover:text-orange-300 cursor-pointer"
                    >
                      New Subscription Request
                    </button>
                  </div>
                </form>
              ) : (
                /* VIEW 2: NEW SUBSCRIPTION REQUEST */
                <form onSubmit={handleRequestSubscription} className="space-y-4" noValidate>
                  {/* Subscription Plans */}
                  {activePlans.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-slate-300">
                        Select Subscription Plan
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {activePlans.map((plan) => {
                          const isSelected = selectedPlan === plan.code;
                          return (
                            <button
                              key={plan.code}
                              type="button"
                              onClick={() => setSelectedPlan(plan.code)}
                              className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                                isSelected
                                  ? 'border-orange-500 bg-orange-500/10 ring-1 ring-orange-500/30'
                                  : 'border-slate-800 bg-[#070D1A] hover:border-slate-700'
                              }`}
                            >
                              <div className="text-xs font-semibold text-white">
                                {plan.name}
                              </div>
                              <div className="mt-1 flex items-baseline gap-1">
                                <span className="font-mono text-base font-bold text-emerald-400 tabular-nums">
                                  ₹{plan.priceInr.toLocaleString('en-IN')}
                                </span>
                                <span className="text-[11px] text-slate-400">
                                  / {plan.validityMonths}{' '}
                                  {plan.validityMonths === 1 ? 'month' : 'months'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Registered Mobile Number */}
                  <div>
                    <label
                      htmlFor="request-mobile"
                      className="block text-xs font-semibold text-slate-300 mb-1.5"
                    >
                      Registered Mobile Number
                    </label>
                    <div className="flex items-stretch rounded-xl border border-slate-700/90 bg-[#070D1A] focus-within:border-orange-500 focus-within:ring-2 focus-within:ring-orange-500/20 transition-all overflow-hidden">
                      <span className="inline-flex items-center px-3.5 bg-[#0F182B] border-r border-slate-800 text-sm font-mono font-semibold text-slate-200 tabular-nums select-none">
                        +91
                      </span>
                      <input
                        id="request-mobile"
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        maxLength={14}
                        value={mobileNumber}
                        onChange={(e) => {
                          setMobileNumber(e.target.value.replace(/[^\d\s+-]/g, ''));
                          if (errorMsg) setErrorMsg(null);
                        }}
                        placeholder="Enter 10-digit mobile number"
                        className="w-full min-h-[46px] px-3.5 text-sm font-mono text-white placeholder:text-slate-500 placeholder:font-sans tabular-nums focus:outline-none bg-transparent"
                        required
                      />
                    </div>
                  </div>

                  {/* Optional Name & UPI Reference */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="request-fullname"
                        className="block text-xs font-semibold text-slate-300 mb-1.5"
                      >
                        Full Name (Optional)
                      </label>
                      <input
                        id="request-fullname"
                        type="text"
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Your full name"
                        className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-700/90 bg-[#070D1A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="request-payment-ref"
                        className="block text-xs font-semibold text-slate-300 mb-1.5"
                      >
                        Payment Ref / UTR (Optional)
                      </label>
                      <input
                        id="request-payment-ref"
                        type="text"
                        value={paymentRef}
                        onChange={(e) => setPaymentRef(e.target.value)}
                        placeholder="Transaction ID"
                        className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-700/90 bg-[#070D1A] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20"
                      />
                    </div>
                  </div>

                  {/* Submit Subscription Request & Optional Pay Online */}
                  <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                    <button
                      type="submit"
                      disabled={requestBusy}
                      className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-400 active:bg-orange-600 text-slate-950 text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      {requestBusy ? (
                        <>
                          <RefreshCw size={15} className="animate-spin" />
                          <span>Submitting...</span>
                        </>
                      ) : (
                        <>
                          <Send size={15} />
                          <span>Submit Request</span>
                        </>
                      )}
                    </button>

                    {effectiveRazorpayLink && (
                      <a
                        href={effectiveRazorpayLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-700 hover:border-emerald-500/70 bg-[#0F182B] text-slate-100 text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <span>Pay Online</span>
                        <ExternalLink size={14} className="text-emerald-400" />
                      </a>
                    )}
                  </div>

                  {/* Switch back to Subscriber Login */}
                  <div className="pt-4 mt-2 border-t border-slate-800/80 text-center text-xs sm:text-[13px] text-slate-400">
                    Already have an active subscription?{' '}
                    <button
                      type="button"
                      onClick={() => handleSwitchView('LOGIN')}
                      className="font-semibold text-orange-400 hover:text-orange-300 cursor-pointer"
                    >
                      Subscriber Login
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>

          <p className="mt-5 text-center text-xs text-slate-500">
            Secure single-device subscriber access &middot; Profit Bull
          </p>
        </div>
      </main>

      {/* Approval Confirmation Modal */}
      {approvalPopupData && (
        <SubscriptionApprovalModal
          data={approvalPopupData}
          busy={acknowledgingPopup}
          onContinue={handleAcknowledgeAndEnter}
        />
      )}
    </div>
  );
};
