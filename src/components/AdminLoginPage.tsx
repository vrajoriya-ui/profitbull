import React, { useState, useEffect } from 'react';
import { SubscriptionSessionResponse } from '../types/scanner';
import {
  getDeviceLabel,
  getOrCreateDeviceId,
  publicFetch,
  safeJsonResponse,
  setStoredAdminSession,
  setStoredAuthToken,
} from '../utils/authClient';
import {
  ShieldCheck,
  AlertTriangle,
  ArrowRight,
  Lock,
  RefreshCw,
  Eye,
  EyeOff,
  Mail,
  HelpCircle,
} from 'lucide-react';
import { ProfitBullLogo } from './ProfitBullLogo';

interface AdminLoginPageProps {
  initialError?: string | null;
  onAuthenticated: (session: SubscriptionSessionResponse) => void;
}

const REMEMBERED_ADMIN_EMAIL_KEY = 'pb_remembered_admin_email';
const CLOUD_RUN_ADMIN_LOGIN_URL =
  'https://nse-smart-intraday-scanner-575708052750.asia-south1.run.app/api/admin/login';

function readLocalItem(key: string): string {
  try {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeLocalItem(key: string, value: string): void {
  try {
    if (typeof window === 'undefined') return;
    if (value) {
      window.localStorage.setItem(key, value);
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage restriction
  }
}

function buildNormalizedAdminSession(
  rawSession: Partial<SubscriptionSessionResponse> | undefined,
  email: string,
  fallbackName?: string
): SubscriptionSessionResponse {
  const resolvedEmail = (rawSession?.email || email).trim().toLowerCase();
  const resolvedName =
    rawSession?.fullName?.trim() || fallbackName?.trim() || 'Administrator';
  return {
    authenticated: true,
    subscriberId: rawSession?.subscriberId ?? null,
    role: 'ADMIN',
    accessLevel: 'ADMIN_FULL',
    email: resolvedEmail,
    mobileNumber: rawSession?.mobileNumber ?? null,
    fullName: resolvedName,
    approvedStatus: 'APPROVED',
    isMobileActive: true,
    preferredLanguage: rawSession?.preferredLanguage || 'en',
    sessionId: rawSession?.sessionId ?? null,
    deviceId: rawSession?.deviceId ?? null,
    deviceLabel: rawSession?.deviceLabel ?? null,
    sessionStartedAt: rawSession?.sessionStartedAt ?? new Date().toISOString(),
    sessionExpiresAt: rawSession?.sessionExpiresAt ?? null,
    activeSubscription: rawSession?.activeSubscription ?? null,
    latestSubscription: rawSession?.latestSubscription ?? null,
    plans: Array.isArray(rawSession?.plans) ? rawSession.plans : [],
    payments: Array.isArray(rawSession?.payments) ? rawSession.payments : [],
    razorpayBaseLink: rawSession?.razorpayBaseLink || 'https://razorpay.me/@profitbull',
    brokerApiConfig: rawSession?.brokerApiConfig ?? null,
    disclaimerAccepted: true,
    pendingApprovalPopup: null,
    pendingRenewalRequest: null,
  };
}

export const AdminLoginPage: React.FC<AdminLoginPageProps> = ({
  initialError = null,
  onAuthenticated,
}) => {
  const [adminEmail, setAdminEmail] = useState<string>(() =>
    readLocalItem(REMEMBERED_ADMIN_EMAIL_KEY)
  );
  const [adminPasscode, setAdminPasscode] = useState<string>('');
  const [showAdminPassword, setShowAdminPassword] = useState<boolean>(false);
  const [rememberAdmin, setRememberAdmin] = useState<boolean>(() =>
    Boolean(readLocalItem(REMEMBERED_ADMIN_EMAIL_KEY))
  );
  const [showAdminForgot, setShowAdminForgot] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialError);

  useEffect(() => {
    setErrorMsg(initialError);
  }, [initialError]);

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedEmail = adminEmail.trim().toLowerCase();
    if (!cleanedEmail) {
      setErrorMsg('Please enter your registered Admin ID or Email address.');
      return;
    }
    if (!adminPasscode.trim()) {
      setErrorMsg('Please enter your Administrator password.');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      const deviceId = getOrCreateDeviceId();
      const deviceLabel = getDeviceLabel();
      const payload = {
        email: cleanedEmail,
        username: cleanedEmail,
        password: adminPasscode,
        passcode: adminPasscode,
        deviceId,
        deviceLabel,
      };

      let res: Response;
      let data: any = null;

      try {
        res = await publicFetch('/api/admin/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Device-Id': deviceId,
          },
          body: JSON.stringify(payload),
        });
        if (res.status === 404) {
          throw new Error('LOCAL_ADMIN_LOGIN_NOT_FOUND');
        }
        data = await safeJsonResponse(res);
      } catch {
        // Fallback directly to the Cloud Run /api/admin/login endpoint if same-origin backend is unavailable
        res = await publicFetch(CLOUD_RUN_ADMIN_LOGIN_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: cleanedEmail,
            username: cleanedEmail,
            password: adminPasscode,
            passcode: adminPasscode,
          }),
        });
        data = await safeJsonResponse(res);
      }

      const isAuthorizedAdmin =
        res.ok &&
        Boolean(
          data?.ok === true ||
            data?.isAdmin === true ||
            data?.success === true ||
            data?.session?.role === 'ADMIN' ||
            data?.session?.accessLevel === 'ADMIN_FULL'
        );

      if (!isAuthorizedAdmin) {
        throw new Error(
          data?.error || data?.message || 'Invalid Administrator email or password.'
        );
      }

      if (rememberAdmin) {
        writeLocalItem(REMEMBERED_ADMIN_EMAIL_KEY, cleanedEmail);
      } else {
        writeLocalItem(REMEMBERED_ADMIN_EMAIL_KEY, '');
      }

      const resolvedEmail =
        typeof data?.session?.email === 'string' && data.session.email.trim()
          ? data.session.email.trim().toLowerCase()
          : typeof data?.email === 'string' && data.email.trim()
          ? data.email.trim().toLowerCase()
          : cleanedEmail;

      const normalizedSession = buildNormalizedAdminSession(
        data?.session,
        resolvedEmail,
        typeof data?.fullName === 'string'
          ? data.fullName
          : typeof data?.name === 'string'
          ? data.name
          : undefined
      );

      if (typeof data?.token === 'string' && data.token.trim()) {
        setStoredAuthToken(data.token.trim(), true);
      } else {
        setStoredAuthToken(null);
      }

      setStoredAdminSession({
        authenticated: true,
        isAdmin: true,
        role: 'ADMIN',
        accessLevel: 'ADMIN_FULL',
        email: normalizedSession.email,
        fullName: normalizedSession.fullName,
        loggedInAt: new Date().toISOString(),
      });

      onAuthenticated(normalizedSession);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Administrator sign-in failed. Please verify your credentials.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#050914] text-slate-100 flex flex-col">
      {/* Minimal Top Bar */}
      <header className="bg-[#080E1C]/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <ProfitBullLogo variant="lockup" size="sm" />
          <span className="text-xs font-semibold text-slate-300 tracking-wide whitespace-nowrap">
            Admin Console
          </span>
        </div>
      </header>

      {/* Dedicated Admin Login Container */}
      <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-8 sm:py-12">
        <div className="w-full max-w-[440px] pb-fade-in">
          {/* Brand Lockup */}
          <div className="flex flex-col items-center text-center mb-6">
            <ProfitBullLogo variant="mark" size="lg" className="mb-3.5" />
            <h1 className="font-display text-2xl sm:text-[26px] font-bold tracking-tight text-white">
              PROFIT <span className="text-orange-400">BULL</span>
            </h1>
            <p className="text-sm text-slate-400 mt-1">Administrator Access</p>
          </div>

          {/* Admin Login Card */}
          <div className="bg-[#0B1221] rounded-2xl border border-slate-800/90 shadow-[0_18px_48px_-16px_rgba(0,0,0,0.75)] overflow-hidden">
            <div className="h-1 w-full bg-gradient-to-r from-orange-500 via-orange-400 to-emerald-500" />

            <div className="p-6 sm:p-8">
              <div className="mb-5">
                <h2 className="font-display text-lg font-bold text-white">Admin Login</h2>
                <p className="text-xs sm:text-sm text-slate-400 mt-1">
                  Sign in with your authorized administrator credentials.
                </p>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="mb-4 rounded-xl bg-rose-500/10 border border-rose-500/30 px-3.5 py-3 text-xs sm:text-[13px] text-rose-300 flex items-start gap-2.5"
                >
                  <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
                  <div className="flex-1 leading-relaxed">{errorMsg}</div>
                </div>
              )}

              <form onSubmit={handleAdminLogin} className="space-y-4" noValidate>
                {/* Admin ID / Registered Email */}
                <div>
                  <label
                    htmlFor="dedicated-admin-email"
                    className="block text-xs font-semibold text-slate-300 mb-1.5"
                  >
                    Admin ID / Registered Email
                  </label>
                  <div className="flex items-center rounded-xl border border-slate-700/90 bg-[#070D1A] focus-within:border-orange-500 focus-within:ring-2 focus-within:ring-orange-500/20 transition-all">
                    <Mail
                      size={16}
                      className="text-slate-400 ml-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <input
                      id="dedicated-admin-email"
                      type="email"
                      autoComplete="username"
                      value={adminEmail}
                      onChange={(e) => {
                        setAdminEmail(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="Enter authorized admin email"
                      className="w-full min-h-[46px] px-3 text-sm text-white placeholder:text-slate-500 focus:outline-none bg-transparent"
                      required
                    />
                  </div>
                </div>

                {/* Admin Password with Show/Hide */}
                <div>
                  <label
                    htmlFor="dedicated-admin-password"
                    className="block text-xs font-semibold text-slate-300 mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative flex items-center rounded-xl border border-slate-700/90 bg-[#070D1A] focus-within:border-orange-500 focus-within:ring-2 focus-within:ring-orange-500/20 transition-all">
                    <Lock
                      size={16}
                      className="text-slate-400 ml-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <input
                      id="dedicated-admin-password"
                      type={showAdminPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={adminPasscode}
                      onChange={(e) => {
                        setAdminPasscode(e.target.value);
                        if (errorMsg) setErrorMsg(null);
                      }}
                      placeholder="Enter administrator password"
                      className="w-full min-h-[46px] px-3 pr-11 text-sm text-white placeholder:text-slate-500 focus:outline-none bg-transparent"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowAdminPassword((v) => !v)}
                      aria-label={showAdminPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-0.5 top-1/2 -translate-y-1/2 w-10 h-10 inline-flex items-center justify-center text-slate-400 hover:text-white rounded-lg cursor-pointer transition-colors"
                    >
                      {showAdminPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </div>
                </div>

                {/* Remember Me & Forgot Password */}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <label className="inline-flex items-center gap-2 text-xs sm:text-[13px] text-slate-400 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberAdmin}
                      onChange={(e) => setRememberAdmin(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-700 bg-[#070D1A] text-orange-500 focus:ring-orange-500/30 cursor-pointer accent-orange-500"
                    />
                    <span>Remember me</span>
                  </label>

                  <button
                    type="button"
                    onClick={() => setShowAdminForgot((v) => !v)}
                    className="text-xs sm:text-[13px] font-semibold text-slate-300 hover:text-orange-400 cursor-pointer transition-colors"
                  >
                    Forgot password?
                  </button>
                </div>

                {showAdminForgot && (
                  <div className="rounded-xl bg-[#0F182B] border border-slate-800 px-3.5 py-3 text-xs text-slate-300 leading-relaxed flex items-start gap-2.5">
                    <HelpCircle size={15} className="text-orange-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-semibold text-white">Administrator Recovery:</span>{' '}
                      Admin credentials are managed through the server security configuration.
                      Contact the system owner to reset your administrator passcode.
                    </div>
                  </div>
                )}

                {/* Secure Admin Login Button */}
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-400 active:bg-orange-600 text-slate-950 text-sm font-bold inline-flex items-center justify-center gap-2 shadow-sm cursor-pointer transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {busy ? (
                    <>
                      <RefreshCw size={16} className="animate-spin" />
                      <span>Authenticating...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={16} />
                      <span>Secure Admin Login</span>
                      <ArrowRight size={16} />
                    </>
                  )}
                </button>
              </form>
            </div>
          </div>

          <p className="mt-5 text-center text-xs text-slate-500">
            Restricted to authorized Profit Bull administrators only
          </p>
        </div>
      </main>
    </div>
  );
};
