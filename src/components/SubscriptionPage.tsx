import React, { useState, useEffect } from 'react';
import {
  SubscriptionPlanCode,
  SubscriptionPlanRecord,
  SubscriptionRequestRecord,
  SubscriptionSessionResponse,
  PaymentRecord,
  SubscriberBrokerApiConfig,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { useSubscriberLanguage } from '../i18n/LanguageContext';
import { LanguageSelector } from './LanguageSelector';
import { AngelStaticIpHelper } from './AngelStaticIpHelper';
import {
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  LogOut,
  CreditCard,
  Link2,
  Eye,
  EyeOff,
  Trash2,
  PlugZap,
  Pencil,
  Lock,
  ExternalLink,
  Send,
  Clock,
} from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from './ui/PremiumIcon';

interface SubscriptionPageProps {
  session: SubscriptionSessionResponse;
  onSessionUpdated: (nextSession: SubscriptionSessionResponse) => void;
  onLogout: () => void;
  onOpenScanner?: () => void;
}

const BROKER_OPTIONS = [
  'Angel One SmartAPI',
  'Zerodha Kite',
  'DhanHQ',
  'Fyers API',
] as const;

export const SubscriptionPage: React.FC<SubscriptionPageProps> = ({
  session,
  onSessionUpdated,
  onLogout,
  onOpenScanner,
}) => {
  const { t } = useSubscriberLanguage();

  // Personal Broker API configuration state (per-subscriber isolated vault)
  const [brokerConfig, setBrokerConfig] = useState<SubscriberBrokerApiConfig | null>(
    session.brokerApiConfig ?? null
  );
  const [isEditingBroker, setIsEditingBroker] = useState<boolean>(!session.brokerApiConfig);
  const [brokerName, setBrokerName] = useState<string>(
    session.brokerApiConfig?.brokerName || 'Angel One SmartAPI'
  );
  const [clientCode, setClientCode] = useState<string>(
    session.brokerApiConfig?.clientCode || ''
  );
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [mpinInput, setMpinInput] = useState<string>('');
  const [totpSecretInput, setTotpSecretInput] = useState<string>('');
  const [clearSavedTotpSecret, setClearSavedTotpSecret] = useState<boolean>(false);
  const [oneTimeTotpInput, setOneTimeTotpInput] = useState<string>('');
  const [showApiKey, setShowApiKey] = useState<boolean>(false);
  const [showMpin, setShowMpin] = useState<boolean>(false);
  const [showTotpSecret, setShowTotpSecret] = useState<boolean>(false);
  const [isSavingBroker, setIsSavingBroker] = useState<boolean>(false);
  const [isTestingBroker, setIsTestingBroker] = useState<boolean>(false);
  const [isDeletingBroker, setIsDeletingBroker] = useState<boolean>(false);
  const [confirmRemoveBroker, setConfirmRemoveBroker] = useState<boolean>(false);
  const [brokerFeedback, setBrokerFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Plan Renewal / Upgrade workflow state
  const [selectedRenewalPlan, setSelectedRenewalPlan] = useState<SubscriptionPlanRecord | null>(null);
  const [renewalTxRef, setRenewalTxRef] = useState<string>('');
  const [submittingRenewal, setSubmittingRenewal] = useState<boolean>(false);
  const [pendingRenewal, setPendingRenewal] = useState<SubscriptionRequestRecord | null>(
    session.pendingRenewalRequest ?? null
  );
  const [renewalFeedback, setRenewalFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    setPendingRenewal(session.pendingRenewalRequest ?? null);
  }, [session.pendingRenewalRequest]);

  useEffect(() => {
    if (session.brokerApiConfig !== undefined) {
      setBrokerConfig(session.brokerApiConfig);
      if (session.brokerApiConfig) {
        setBrokerName(session.brokerApiConfig.brokerName);
        setClientCode(session.brokerApiConfig.clientCode);
      } else {
        setIsEditingBroker(true);
      }
    }
  }, [session.brokerApiConfig]);

  useEffect(() => {
    let active = true;
    authFetch('/api/subscriber/broker-api')
      .then((res) => (res.ok ? safeJsonResponse(res) : null))
      .then((data) => {
        if (!active || !data?.success) return;
        setBrokerConfig(data.config || null);
        if (data.config) {
          setBrokerName(data.config.brokerName);
          setClientCode(data.config.clientCode);
          setIsEditingBroker(false);
        } else {
          setIsEditingBroker(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const activeSub = session.activeSubscription;
  const latestSub = session.latestSubscription;
  const isExpired = session.accessLevel === 'APPROVED_EXPIRED';

  const handleSubmitRenewalRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRenewalPlan) return;
    setSubmittingRenewal(true);
    setRenewalFeedback(null);
    try {
      const res = await authFetch('/api/subscriptions/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mobileNumber: session.mobileNumber || undefined,
          fullName: session.fullName || undefined,
          planCode: selectedRenewalPlan.code as SubscriptionPlanCode,
          transactionRef: renewalTxRef.trim() || undefined,
          requestType: activeSub?.planCode !== selectedRenewalPlan.code ? 'UPGRADE' : 'RENEWAL',
        }),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Unable to submit renewal request right now.');
      }
      if (data.request) {
        setPendingRenewal(data.request as SubscriptionRequestRecord);
        onSessionUpdated({
          ...session,
          pendingRenewalRequest: data.request as SubscriptionRequestRecord,
        });
      }
      setRenewalTxRef('');
      setSelectedRenewalPlan(null);
      setRenewalFeedback({
        type: 'success',
        text:
          data.message ||
          `Your ${selectedRenewalPlan.name} request has been submitted to the Administrator for approval.`,
      });
    } catch (err: any) {
      setRenewalFeedback({
        type: 'error',
        text: err?.message || 'Unable to submit renewal request. Please try again.',
      });
    } finally {
      setSubmittingRenewal(false);
    }
  };

  const handleSaveBrokerApi = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingBroker(true);
    setBrokerFeedback(null);
    try {
      const res = await authFetch('/api/subscriber/broker-api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brokerName,
          clientCode: clientCode.trim().toUpperCase(),
          apiKey: apiKeyInput.trim() || undefined,
          mpin: mpinInput.trim() || undefined,
          totpSecret: totpSecretInput.trim() || undefined,
          clearTotpSecret: clearSavedTotpSecret,
        }),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save Broker API details.');
      }
      setBrokerConfig(data.config);
      if (data.session) onSessionUpdated(data.session);
      setApiKeyInput('');
      setMpinInput('');
      setTotpSecretInput('');
      setClearSavedTotpSecret(false);
      setShowApiKey(false);
      setShowMpin(false);
      setShowTotpSecret(false);
      setIsEditingBroker(false);
      setBrokerFeedback({
        type: 'success',
        text: data.message || 'Your Broker API details have been encrypted and saved.',
      });
    } catch (err: any) {
      setBrokerFeedback({
        type: 'error',
        text: err?.message || 'Unable to save Broker API details.',
      });
    } finally {
      setIsSavingBroker(false);
    }
  };

  const handleTestBrokerApi = async () => {
    setIsTestingBroker(true);
    setBrokerFeedback(null);
    try {
      const res = await authFetch('/api/subscriber/broker-api/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          oneTimeTotp: oneTimeTotpInput.replace(/\D/g, '').slice(0, 6) || undefined,
          verifyGateway: true,
        }),
      });
      const data = await safeJsonResponse(res);
      if (!res.ok && !data.config) {
        throw new Error(data.error || 'Verification failed.');
      }
      if (data.config) setBrokerConfig(data.config);
      if (data.session) onSessionUpdated(data.session);
      setOneTimeTotpInput('');
      setBrokerFeedback({
        type: data.success ? 'success' : 'error',
        text: data.message || data.error || 'Verification completed.',
      });
    } catch (err: any) {
      setBrokerFeedback({
        type: 'error',
        text: err?.message || 'Failed to verify Broker API credentials.',
      });
    } finally {
      setIsTestingBroker(false);
    }
  };

  const handleDeleteBrokerApi = async () => {
    setIsDeletingBroker(true);
    setBrokerFeedback(null);
    try {
      const res = await authFetch('/api/subscriber/broker-api', {
        method: 'DELETE',
      });
      const data = await safeJsonResponse(res);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to remove Broker API details.');
      }
      setBrokerConfig(null);
      setClientCode('');
      setApiKeyInput('');
      setMpinInput('');
      setTotpSecretInput('');
      setOneTimeTotpInput('');
      setClearSavedTotpSecret(false);
      setConfirmRemoveBroker(false);
      setIsEditingBroker(true);
      if (data.session) onSessionUpdated(data.session);
      setBrokerFeedback({
        type: 'success',
        text: data.message || 'Your saved Broker API details have been removed.',
      });
    } catch (err: any) {
      setBrokerFeedback({
        type: 'error',
        text: err?.message || 'Unable to remove Broker API details.',
      });
    } finally {
      setIsDeletingBroker(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
      {/* Account & Plan Status Summary */}
      <div className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span
              className={
                activeSub
                  ? 'text-emerald-400 font-semibold'
                  : isExpired
                  ? 'text-rose-400 font-semibold'
                  : 'text-amber-400 font-semibold'
              }
            >
              {activeSub
                ? `${t.subscriptionPage.activeStatus} · ${activeSub.daysRemaining} ${t.toolbar.daysLeft}`
                : isExpired
                ? t.subscriptionPage.expiredStatus
                : t.subscriptionPage.pendingPlanStatus}
            </span>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-300">
              {session.mobileNumber || session.email}
            </span>
          </div>

          <h1 className="font-display text-xl sm:text-2xl font-bold text-white tracking-tight">
            {isExpired
              ? t.subscriptionPage.renewHeading
              : activeSub
              ? `${activeSub.planName} · ${t.subscriptionPage.activePlanHeading}`
              : t.subscriptionPage.choosePlanHeading}
          </h1>

          {activeSub && (
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-slate-400">
              <span>
                {t.subscriptionPage.startedLabel} {activeSub.startDate.slice(0, 10)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-300">
                {t.subscriptionPage.expiresLabel} {activeSub.expiryDate.slice(0, 10)}
              </span>
            </div>
          )}

          {!activeSub && latestSub && (
            <p className="text-xs text-rose-300">
              Previous {latestSub.planName} expired on {latestSub.expiryDate.slice(0, 10)}. Renew below to unlock the scanner.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {activeSub && onOpenScanner && (
            <button
              type="button"
              onClick={onOpenScanner}
              className="min-h-[42px] px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs sm:text-sm font-bold whitespace-nowrap cursor-pointer transition-colors"
            >
              {t.subscriptionPage.openScanner}
            </button>
          )}
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[42px] flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#060b16] hover:bg-slate-900 border border-slate-700 text-xs sm:text-sm font-medium text-slate-200 whitespace-nowrap cursor-pointer transition-colors"
          >
            <LogOut size={14} />
            <span>{t.common.signOut}</span>
          </button>
        </div>
      </div>

      {/* Subscriber Display Language Preference */}
      <div className="bg-[#0c1426] border border-slate-800/80 rounded-2xl p-5 sm:p-6">
        <LanguageSelector variant="card" />
      </div>

      {/* Pending Renewal / Feedback Strip */}
      {renewalFeedback && (
        <div
          role={renewalFeedback.type === 'error' ? 'alert' : 'status'}
          className={`rounded-xl px-4 py-3.5 text-xs sm:text-sm flex items-start gap-2.5 border ${
            renewalFeedback.type === 'success'
              ? 'bg-emerald-950/45 border-emerald-500/45 text-emerald-100'
              : 'bg-rose-950/45 border-rose-500/45 text-rose-100'
          }`}
        >
          {renewalFeedback.type === 'success' ? (
            <CheckCircle2 size={16} className="text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
          )}
          <span className="font-medium leading-relaxed">{renewalFeedback.text}</span>
        </div>
      )}

      {pendingRenewal && (
        <div className="rounded-xl px-4 py-3.5 bg-amber-950/40 border border-amber-500/45 text-amber-100 text-xs sm:text-sm flex items-start gap-2.5">
          <Clock size={16} className="text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-semibold">
              Renewal / Upgrade Request Pending Admin Approval
              {pendingRenewal.selectedPlanName ? ` (${pendingRenewal.selectedPlanName})` : ''}
            </div>
            <div className="text-xs text-amber-200/80 font-mono">
              Requested: {pendingRenewal.requestedAt.slice(0, 16).replace('T', ' ')} UTC
              {pendingRenewal.notes ? ` · ${pendingRenewal.notes}` : ''}
            </div>
          </div>
        </div>
      )}

      {/* Subscription Plans Summary & Renewal / Upgrade Controls */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
        {session.plans.map((plan) => {
          const isCurrentPlan = activeSub?.planCode === plan.code;
          const isQuarterly = plan.code === 'QUARTERLY';
          const isSelectedForRenewal = selectedRenewalPlan?.id === plan.id;

          return (
            <div
              key={plan.id}
              className={`rounded-2xl border p-6 flex flex-col justify-between gap-5 transition-colors ${
                isSelectedForRenewal
                  ? 'bg-[#0c1426] border-cyan-400/70'
                  : isCurrentPlan
                  ? 'bg-[#0c1426] border-emerald-500/55'
                  : 'bg-[#0c1426] border-slate-800/80'
              }`}
            >
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 text-xs font-mono">
                  <span className={isQuarterly ? 'text-emerald-400 font-semibold' : 'text-cyan-400 font-semibold'}>
                    {plan.validityMonths === 1
                      ? t.subscriptionPage.oneMonthLabel
                      : t.subscriptionPage.threeMonthsBestValue}
                  </span>
                  {isCurrentPlan && (
                    <span className="text-emerald-300 font-semibold">
                      {t.subscriptionPage.currentPlan} ({activeSub?.daysRemaining}
                      {t.toolbar.daysLeft})
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  <IconBadge
                    icon={CreditCard}
                    tone={isCurrentPlan ? 'green' : isQuarterly ? 'orange' : 'blue'}
                    size="sm"
                  />
                  <h2 className="font-display text-xl font-bold text-white">
                    {plan.name}
                  </h2>
                </div>
                  <div className="text-3xl font-extrabold text-white mt-2 font-mono tabular-nums">
                    ₹{plan.priceInr.toLocaleString('en-IN')}
                    <span className="text-xs font-sans font-normal text-slate-400 ml-2">
                      for {plan.validityMonths}{' '}
                      {plan.validityMonths === 1 ? 'month' : 'months'}
                    </span>
                  </div>

                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                  {plan.description}
                </p>

                {isCurrentPlan && activeSub && (
                  <div className="pt-4 border-t border-slate-800/80 grid grid-cols-2 gap-4 text-xs font-mono">
                    <div>
                      <div className="text-slate-400 font-sans">{t.subscriptionPage.startDate}</div>
                      <div className="text-slate-100 font-semibold mt-0.5 tabular-nums">
                        {activeSub.startDate.slice(0, 10)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-400 font-sans">{t.subscriptionPage.expiryDate}</div>
                      <div className="text-emerald-300 font-semibold mt-0.5 tabular-nums">
                        {activeSub.expiryDate.slice(0, 10)}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                  <span>
                    {isCurrentPlan
                      ? t.subscriptionPage.managedByAdmin
                      : t.subscriptionPage.contactAdminUpgrade}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={Boolean(pendingRenewal) || submittingRenewal}
                  onClick={() => {
                    setSelectedRenewalPlan(isSelectedForRenewal ? null : plan);
                    setRenewalFeedback(null);
                  }}
                  className={`min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors disabled:opacity-50 ${
                    isSelectedForRenewal
                      ? 'bg-slate-800 text-white border border-slate-600'
                      : isCurrentPlan
                      ? 'bg-[#060b16] hover:bg-slate-800 border border-emerald-500/50 text-emerald-300'
                      : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  }`}
                >
                  {pendingRenewal
                    ? 'Request Pending'
                    : isSelectedForRenewal
                    ? 'Close'
                    : isCurrentPlan
                    ? 'Renew Plan'
                    : isQuarterly
                    ? 'Upgrade to 3 Months'
                    : 'Switch to 1 Month'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Inline Renewal / Upgrade Checkout & Admin Verification Panel */}
      {selectedRenewalPlan && !pendingRenewal && (
        <form
          onSubmit={handleSubmitRenewalRequest}
          className="bg-[#0c1426] border border-cyan-500/45 rounded-2xl p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
            <div>
              <h3 className="font-display text-base font-bold text-white">
                {activeSub?.planCode === selectedRenewalPlan.code ? 'Renew' : 'Upgrade to'}{' '}
                {selectedRenewalPlan.name} (₹{selectedRenewalPlan.priceInr.toLocaleString('en-IN')})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Step 1: Complete payment on Razorpay (optional if already paid). Step 2: Submit your request so Admin can activate your plan immediately.
              </p>
            </div>
            <a
              href={`${session.razorpayBaseLink.replace(/\/+$/, '')}/${selectedRenewalPlan.priceInr}`}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[40px] px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <span>Pay ₹{selectedRenewalPlan.priceInr.toLocaleString('en-IN')} via Razorpay</span>
              <ExternalLink size={13} />
            </a>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-8">
              <label
                htmlFor="renewal-tx-ref"
                className="text-xs font-medium text-slate-300 block mb-1.5"
              >
                Razorpay Payment ID / UTR Reference <span className="text-slate-500">(Optional)</span>
              </label>
              <input
                id="renewal-tx-ref"
                type="text"
                placeholder="e.g. pay_Q123abc456 or UPI UTR number"
                value={renewalTxRef}
                onChange={(e) => setRenewalTxRef(e.target.value)}
                className="w-full h-11 px-4 rounded-xl bg-[#060b16] border border-slate-700 text-sm font-mono text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-4 flex items-center gap-2">
              <button
                type="submit"
                disabled={submittingRenewal}
                className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Send size={14} />
                <span>{submittingRenewal ? 'Submitting...' : 'Submit Request'}</span>
              </button>
              <button
                type="button"
                disabled={submittingRenewal}
                onClick={() => setSelectedRenewalPlan(null)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#060b16] hover:bg-slate-900 border border-slate-700 text-slate-300 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Personal Broker API Details (Subscriber End) */}
      <section className="bg-[#0c1426] border border-slate-800/80 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2.5">
              <IconBadge
                icon={Link2}
                tone={
                  brokerConfig?.connectionStatus === 'CONNECTED'
                    ? 'green'
                    : brokerConfig?.connectionStatus === 'ERROR'
                    ? 'red'
                    : 'orange'
                }
                size="sm"
              />
              <span>{t.subscriptionPage.myBrokerApiTitle}</span>
            </h2>
            <p className="text-xs text-slate-400">
              <span>{brokerConfig ? brokerConfig.brokerName : 'Angel One SmartAPI'}</span>
              <span className="mx-1.5 text-slate-600" aria-hidden="true">·</span>
              <span>{t.subscriptionPage.encryptedStorageNote}</span>
              <span className="mx-1.5 text-slate-600" aria-hidden="true">·</span>
              <span
                className={
                  brokerConfig?.connectionStatus === 'CONNECTED'
                    ? 'text-emerald-400 font-semibold'
                    : brokerConfig?.connectionStatus === 'ERROR'
                    ? 'text-rose-400 font-semibold'
                    : brokerConfig
                    ? 'text-cyan-400 font-semibold'
                    : 'text-amber-400 font-semibold'
                }
              >
                {brokerConfig?.connectionStatus === 'CONNECTED'
                  ? t.subscriptionPage.verifiedReady
                  : brokerConfig?.connectionStatus === 'ERROR'
                  ? t.subscriptionPage.attentionNeeded
                  : brokerConfig
                  ? t.subscriptionPage.savedSecurely
                  : t.subscriptionPage.notConfigured}
              </span>
            </p>
          </div>

          {brokerConfig && !isEditingBroker && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setBrokerFeedback(null);
                  setConfirmRemoveBroker(false);
                  setIsEditingBroker(true);
                }}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#060b16] hover:bg-slate-900 border border-slate-700 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Pencil size={13} />
                <span>{t.subscriptionPage.updateApiDetails}</span>
              </button>
            </div>
          )}
        </div>

        <div className="p-6 space-y-5">
          {brokerFeedback && (
            <div
              className={`p-3.5 rounded-xl border text-xs sm:text-sm flex items-start gap-2.5 ${
                brokerFeedback.type === 'success'
                  ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                  : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
              }`}
            >
              {brokerFeedback.type === 'success' ? (
                <CheckCircle2 size={16} className="text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
              )}
              <span>{brokerFeedback.text}</span>
            </div>
          )}

          {(brokerName === 'Angel One SmartAPI' ||
            brokerConfig?.brokerName === 'Angel One SmartAPI') && (
            <AngelStaticIpHelper
              errorMessage={
                brokerFeedback?.type === 'error'
                  ? brokerFeedback.text
                  : brokerConfig?.lastStatusMessage
              }
              compact
            />
          )}

          {/* Saved Masked API Summary View */}
          {brokerConfig && !isEditingBroker && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pb-5 border-b border-slate-800/80 text-xs">
                <div>
                  <div className="text-slate-400">Broker Platform</div>
                  <div className="text-sm font-semibold text-white mt-1">
                    {brokerConfig.brokerName}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Client Code</div>
                  <div className="text-sm font-mono font-semibold text-white mt-1 tabular-nums">
                    {brokerConfig.clientCode}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">SmartAPI Key</div>
                  <div className="text-sm font-mono font-semibold text-emerald-300 mt-1 tabular-nums">
                    {brokerConfig.apiKeyMasked}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">Saved Secrets</div>
                  <div className="text-sm font-medium text-slate-200 mt-1 flex items-center gap-2">
                    <Lock size={13} className="text-emerald-400 shrink-0" />
                    <span>
                      MPIN {brokerConfig.hasMpin ? 'Saved' : 'Missing'}
                      <span className="mx-1 text-slate-600" aria-hidden="true">·</span>
                      TOTP {brokerConfig.hasTotpSecret ? 'Auto' : 'Manual'}
                    </span>
                  </div>
                </div>
              </div>

              {brokerConfig.lastStatusMessage && (
                <div className="text-xs text-slate-300 flex flex-wrap items-center justify-between gap-2">
                  <span>{brokerConfig.lastStatusMessage}</span>
                  {brokerConfig.lastTestedAt && (
                    <span className="font-mono text-slate-400 tabular-nums">
                      Checked {brokerConfig.lastTestedAt.slice(0, 19).replace('T', ' ')} UTC
                    </span>
                  )}
                </div>
              )}

              {/* Verify / Test Connection + Remove Actions */}
              <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pt-2 border-t border-slate-800/80">
                <div className="flex flex-col sm:flex-row sm:items-end gap-3 flex-1">
                  {!brokerConfig.hasTotpSecret && (
                    <div className="sm:w-52">
                      <label
                        htmlFor="subscriber-test-totp"
                        className="text-xs font-medium text-slate-300 block mb-1.5"
                      >
                        6-Digit Authenticator TOTP (Optional)
                      </label>
                      <input
                        id="subscriber-test-totp"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        placeholder="e.g. 482910"
                        value={oneTimeTotpInput}
                        onChange={(e) =>
                          setOneTimeTotpInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        className="w-full h-10 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-sm font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                      />
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={isTestingBroker}
                    onClick={handleTestBrokerApi}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    {isTestingBroker ? (
                      <RefreshCw size={15} className="animate-spin" />
                    ) : (
                      <PlugZap size={15} />
                    )}
                    <span>{isTestingBroker ? 'Verifying...' : 'Verify Connection'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {confirmRemoveBroker ? (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-rose-300">Remove saved API?</span>
                      <button
                        type="button"
                        disabled={isDeletingBroker}
                        onClick={handleDeleteBrokerApi}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-white text-xs font-bold whitespace-nowrap cursor-pointer transition-colors"
                      >
                        {isDeletingBroker ? 'Removing...' : 'Confirm Remove'}
                      </button>
                      <button
                        type="button"
                        disabled={isDeletingBroker}
                        onClick={() => setConfirmRemoveBroker(false)}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#060b16] hover:bg-slate-900 border border-slate-700 text-xs font-medium text-slate-300 whitespace-nowrap cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveBroker(true)}
                      className="min-h-[42px] px-4 py-2 rounded-xl bg-[#060b16] hover:bg-rose-950/60 border border-rose-500/35 text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                    >
                      <Trash2 size={14} />
                      <span>Remove API Details</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Add / Edit Personal Broker API Form */}
          {isEditingBroker && (
            <form onSubmit={handleSaveBrokerApi} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="subscriber-broker-name"
                    className="text-xs font-medium text-slate-300 block mb-1.5"
                  >
                    Broker Platform
                  </label>
                  <select
                    id="subscriber-broker-name"
                    value={brokerName}
                    onChange={(e) => setBrokerName(e.target.value)}
                    className="w-full h-11 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-400"
                  >
                    {BROKER_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="subscriber-client-code"
                    className="text-xs font-medium text-slate-300 block mb-1.5"
                  >
                    Broker Client Code / User ID <span className="text-rose-400">*</span>
                  </label>
                  <input
                    id="subscriber-client-code"
                    type="text"
                    required
                    placeholder="e.g. A123456"
                    value={clientCode}
                    onChange={(e) => setClientCode(e.target.value.toUpperCase())}
                    className="w-full h-11 px-3.5 rounded-xl bg-[#060b16] border border-slate-700 text-sm font-mono uppercase text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="subscriber-api-key"
                    className="text-xs font-medium text-slate-300 block mb-1.5"
                  >
                    SmartAPI Key{' '}
                    {!brokerConfig && <span className="text-rose-400">*</span>}
                  </label>
                  <div className="relative">
                    <input
                      id="subscriber-api-key"
                      type={showApiKey ? 'text' : 'password'}
                      required={!brokerConfig}
                      autoComplete="off"
                      placeholder={
                        brokerConfig
                          ? `Keep saved (${brokerConfig.apiKeyMasked}) or enter new key`
                          : 'Enter your personal SmartAPI Key'
                      }
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      className="w-full h-11 pl-3.5 pr-11 rounded-xl bg-[#060b16] border border-slate-700 text-sm font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                    />
                    <button
                      type="button"
                      aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                      onClick={() => setShowApiKey((prev) => !prev)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white cursor-pointer"
                    >
                      {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="subscriber-mpin"
                    className="text-xs font-medium text-slate-300 block mb-1.5"
                  >
                    Trading MPIN / PIN{' '}
                    {!brokerConfig && <span className="text-rose-400">*</span>}
                  </label>
                  <div className="relative">
                    <input
                      id="subscriber-mpin"
                      type={showMpin ? 'text' : 'password'}
                      required={!brokerConfig}
                      autoComplete="new-password"
                      maxLength={16}
                      placeholder={
                        brokerConfig
                          ? 'Leave blank to keep saved MPIN'
                          : 'Enter 4-digit trading MPIN'
                      }
                      value={mpinInput}
                      onChange={(e) => setMpinInput(e.target.value)}
                      className="w-full h-11 pl-3.5 pr-11 rounded-xl bg-[#060b16] border border-slate-700 text-sm font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                    />
                    <button
                      type="button"
                      aria-label={showMpin ? 'Hide MPIN' : 'Show MPIN'}
                      onClick={() => setShowMpin((prev) => !prev)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white cursor-pointer"
                    >
                      {showMpin ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="subscriber-totp-secret"
                    className="text-xs font-medium text-slate-300"
                  >
                    TOTP Secret Key (Optional — for automatic 6-digit TOTP verification)
                  </label>
                  {brokerConfig?.hasTotpSecret && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={clearSavedTotpSecret}
                        onChange={(e) => setClearSavedTotpSecret(e.target.checked)}
                        className="rounded border-slate-600 bg-[#060b16] text-emerald-500 focus:ring-0"
                      />
                      <span>Remove saved TOTP secret</span>
                    </label>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="subscriber-totp-secret"
                    type={showTotpSecret ? 'text' : 'password'}
                    autoComplete="off"
                    disabled={clearSavedTotpSecret}
                    placeholder={
                      brokerConfig?.hasTotpSecret
                        ? 'TOTP Secret saved — enter new Base32 secret to replace'
                        : 'e.g. JBSWY3DPEHPK3PXP (Base32 key from broker TOTP setup)'
                    }
                    value={totpSecretInput}
                    onChange={(e) => setTotpSecretInput(e.target.value.trim().toUpperCase())}
                    className="w-full h-11 pl-3.5 pr-11 rounded-xl bg-[#060b16] border border-slate-700 text-sm font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-400 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    aria-label={showTotpSecret ? 'Hide TOTP secret' : 'Show TOTP secret'}
                    onClick={() => setShowTotpSecret((prev) => !prev)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-white cursor-pointer"
                  >
                    {showTotpSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
                <p className="text-[11px] text-slate-400 mt-1.5">
                  Your API Key, MPIN, and TOTP Secret are encrypted with AES-256-GCM before storage and are private to your subscriber account.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-800/80">
                {brokerConfig && (
                  <button
                    type="button"
                    disabled={isSavingBroker}
                    onClick={() => {
                      setIsEditingBroker(false);
                      setApiKeyInput('');
                      setMpinInput('');
                      setTotpSecretInput('');
                      setClearSavedTotpSecret(false);
                      setBrokerName(brokerConfig.brokerName);
                      setClientCode(brokerConfig.clientCode);
                      setBrokerFeedback(null);
                    }}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#060b16] hover:bg-slate-900 border border-slate-700 text-xs sm:text-sm font-medium text-slate-200 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                )}

                <button
                  type="submit"
                  disabled={isSavingBroker}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-xs sm:text-sm font-bold inline-flex items-center gap-2 whitespace-nowrap cursor-pointer transition-colors"
                >
                  {isSavingBroker ? (
                    <RefreshCw size={15} className="animate-spin" />
                  ) : (
                    <Lock size={15} />
                  )}
                  <span>
                    {isSavingBroker
                      ? 'Encrypting & Saving...'
                      : brokerConfig
                      ? 'Update My API Details'
                      : 'Save My API Details'}
                  </span>
                </button>
              </div>
            </form>
          )}
        </div>
      </section>

      {/* Personal Payment & Invoice History */}
      <div className="bg-[#0c1426] border border-slate-800/80 rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-800/80 flex items-center justify-between">
          <h3 className="font-display text-sm sm:text-base font-bold text-white">
            Payment &amp; Invoice History
          </h3>
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            {session.payments.length} {session.payments.length === 1 ? 'record' : 'records'}
          </span>
        </div>

        {session.payments.length === 0 ? (
          <div className="p-8 text-center text-xs sm:text-sm text-slate-400">
            No online gateway invoices recorded yet. Use the Renew or Upgrade buttons above to submit a new plan request.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-slate-800/80 bg-[#080f1f] text-xs font-medium text-slate-400">
                  <th className="py-3 px-6">Invoice</th>
                  <th className="py-3 px-4">Plan</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4">Transaction ID</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-6 text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {session.payments.map((p: PaymentRecord) => (
                  <tr key={p.id} className="hover:bg-slate-900/35">
                    <td className="py-3 px-6 font-mono text-xs text-slate-200">
                      {p.invoiceNumber}
                    </td>
                    <td className="py-3 px-4 font-medium text-white">
                      {p.planCode === 'QUARTERLY' ? 'Quarterly (3M)' : 'Monthly (1M)'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-300">
                      ₹{p.amountInr.toLocaleString('en-IN')}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-400">
                      {p.transactionId || '—'}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-xs font-mono font-semibold ${
                          p.status === 'PAID'
                            ? 'text-emerald-400'
                            : p.status === 'FAILED'
                            ? 'text-rose-400'
                            : 'text-slate-400'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="py-3 px-6 text-right font-mono text-xs tabular-nums text-slate-400">
                      {p.createdAt.slice(0, 10)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
