import React, { useState, useEffect } from 'react';
import {
  DisclaimerSection,
  DisclaimerVersionRecord,
  SubscriptionSessionResponse,
} from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';
import { useSubscriberLanguage } from '../i18n/LanguageContext';
import { LanguageSelector } from './LanguageSelector';
import {
  ShieldAlert,
  TrendingUp,
  LogOut,
  CheckSquare,
  Square,
  ArrowRight,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';

interface TradingDisclaimerPageProps {
  session: SubscriptionSessionResponse;
  onAccepted: (updatedSession: SubscriptionSessionResponse) => void;
  onLogout: () => void;
}

export const TradingDisclaimerPage: React.FC<TradingDisclaimerPageProps> = ({
  session,
  onAccepted,
  onLogout,
}) => {
  const { t, language } = useSubscriberLanguage();
  const [disclaimer, setDisclaimer] = useState<DisclaimerVersionRecord | null>(
    session.activeDisclaimer || null
  );
  const [loadingDoc, setLoadingDoc] = useState<boolean>(!session.activeDisclaimer);
  const [agreed, setAgreed] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadCurrentDisclaimer = async () => {
    setLoadingDoc(true);
    try {
      const res = await authFetch('/api/disclaimer/current');
      const data = await safeJsonResponse(res);
      if (res.ok && data?.disclaimer) {
        setDisclaimer(data.disclaimer as DisclaimerVersionRecord);
      }
    } catch {
      // Fallback to translated default disclaimer if offline
    } finally {
      setLoadingDoc(false);
    }
  };

  useEffect(() => {
    if (!session.activeDisclaimer) {
      loadCurrentDisclaimer();
    }
  }, [session.activeDisclaimer]);

  const activeVersion = disclaimer?.version || session.latestDisclaimerVersion || 'v1.0';
  const isDefaultVersion = activeVersion === 'v1.0';

  const activeTitle =
    isDefaultVersion || language !== 'en'
      ? t.disclaimer.title
      : disclaimer?.title || t.disclaimer.title;
  const activeSubtitle =
    isDefaultVersion || language !== 'en'
      ? t.disclaimer.subtitle
      : disclaimer?.subtitle || t.disclaimer.subtitle;
  const activeFooterNote =
    isDefaultVersion || language !== 'en'
      ? t.disclaimer.footerNote
      : disclaimer?.footerNote || t.disclaimer.footerNote;

  const activeSections: DisclaimerSection[] =
    isDefaultVersion
      ? t.disclaimer.sections.map((s) => ({
          id: `sec_${s.number}`,
          number: s.number,
          title: s.title,
          content: s.content,
        }))
      : disclaimer?.sections && disclaimer.sections.length > 0
      ? disclaimer.sections
      : t.disclaimer.sections.map((s) => ({
          id: `sec_${s.number}`,
          number: s.number,
          title: s.title,
          content: s.content,
        }));

  const subscriberLabel = session.mobileNumber || session.fullName || session.email;

  const handleAcceptSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agreed || submitting) return;

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/disclaimer/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: activeVersion,
          agreed: true,
        }),
      });
      const data = await safeJsonResponse(res);

      if (res.status === 409 && data?.errorCode === 'DISCLAIMER_VERSION_CHANGED') {
        setAgreed(false);
        setErrorMsg(
          data?.error ||
            'A newer version of the disclaimer was published. Please review and accept the updated terms.'
        );
        await loadCurrentDisclaimer();
        return;
      }

      if (!res.ok || !data?.success || !data?.session) {
        setErrorMsg(data?.error || 'Could not record disclaimer acceptance. Please try again.');
        return;
      }

      onAccepted(data.session as SubscriptionSessionResponse);
    } catch {
      setErrorMsg(t.disclaimer.networkError);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#060b16] text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-[#080f1f]/95 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
              <TrendingUp size={18} className="text-emerald-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-white tracking-tight truncate">
                Profit Bull · NSE Smart Intraday Scanner
              </div>
              <div className="text-xs text-slate-400 font-mono truncate">
                {t.disclaimer.subscriberLabel}: <span className="text-slate-200">{subscriberLabel}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <LanguageSelector variant="compact" />
            <button
              type="button"
              onClick={onLogout}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-700 bg-[#0c1426] hover:bg-slate-800 text-slate-300 hover:text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <LogOut size={14} />
              <span className="hidden sm:inline">{t.disclaimer.signOut}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Disclosure Document */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        <section
          aria-labelledby="trading-disclaimer-heading"
          className="rounded-2xl bg-[#0c1426] border border-slate-800/80 shadow-2xl overflow-hidden"
        >
          {/* Document Header */}
          <div className="px-5 sm:px-8 py-6 border-b border-slate-800/80 bg-[#080f1f]">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0 mt-0.5">
                  <ShieldAlert size={20} className="text-amber-400" />
                </div>
                <div>
                  <h1
                    id="trading-disclaimer-heading"
                    className="text-lg sm:text-xl font-bold text-white tracking-tight"
                  >
                    {activeTitle}
                  </h1>
                  <p className="text-sm text-amber-300/90 font-medium mt-1">
                    {activeSubtitle}
                  </p>
                </div>
              </div>
              <div className="text-xs text-slate-400 sm:text-right shrink-0">
                <div>{t.disclaimer.mandatoryAcceptance}</div>
                <div className="font-mono text-slate-200 font-semibold tabular-nums mt-0.5">
                  {t.disclaimer.versionLabel} {activeVersion}
                </div>
              </div>
            </div>
          </div>

          {/* 10 Numbered Risk Disclosure Clauses */}
          {loadingDoc ? (
            <div className="px-6 py-16 flex flex-col items-center justify-center text-slate-400">
              <RefreshCw size={22} className="animate-spin text-amber-400 mb-3" />
              <div className="text-sm">{t.disclaimer.loadingText}</div>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {activeSections.map((sec, idx) => {
                const num = sec.number ?? idx + 1;
                const paddedNum = String(num).padStart(2, '0');
                return (
                  <article
                    key={sec.id || `sec_${num}`}
                    className="px-5 sm:px-8 py-4 sm:py-5 flex items-start gap-4"
                  >
                    <span className="font-mono text-sm font-bold text-amber-400 tabular-nums shrink-0 pt-0.5 select-none">
                      {paddedNum}.
                    </span>
                    <div className="min-w-0 space-y-1">
                      <h2 className="text-sm sm:text-base font-semibold text-white">
                        {num}. {sec.title}:
                      </h2>
                      <p className="text-sm sm:text-[15px] leading-relaxed text-slate-300">
                        {sec.content}
                      </p>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* Closing Responsibility Statement */}
          <div className="px-5 sm:px-8 py-4 bg-[#080f1f] border-t border-slate-800/80 text-center">
            <p className="text-xs sm:text-sm font-bold tracking-wider uppercase text-amber-300">
              {activeFooterNote}
            </p>
          </div>

          {/* Mandatory Agreement & Submission Footer */}
          <form
            onSubmit={handleAcceptSubmit}
            className="px-5 sm:px-8 py-6 bg-[#0a1222] border-t border-slate-800 space-y-4"
          >
            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl px-4 py-3 bg-rose-950/50 border border-rose-500/50 text-rose-200 text-xs sm:text-sm flex items-start gap-2.5"
              >
                <AlertTriangle size={16} className="text-rose-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="button"
              role="checkbox"
              aria-checked={agreed}
              onClick={() => {
                setAgreed((prev) => !prev);
                if (errorMsg) setErrorMsg(null);
              }}
              className={`w-full min-h-[48px] text-left rounded-xl p-4 border flex items-start gap-3 cursor-pointer transition-colors ${
                agreed
                  ? 'bg-emerald-950/35 border-emerald-500/50 text-slate-100'
                  : 'bg-[#060b16] border-slate-700/80 hover:border-slate-600 text-slate-300'
              }`}
            >
              <span className="mt-0.5 shrink-0">
                {agreed ? (
                  <CheckSquare size={20} className="text-emerald-400" />
                ) : (
                  <Square size={20} className="text-slate-500" />
                )}
              </span>
              <span className="text-sm font-medium leading-snug">
                {t.disclaimer.checkboxText}
              </span>
            </button>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <p className="text-xs text-slate-400">
                {t.disclaimer.futureLoginNote}{' '}
                <span className="font-mono text-slate-300">({activeVersion})</span>
              </p>

              <button
                type="submit"
                disabled={!agreed || submitting || loadingDoc}
                className="min-h-[44px] px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-slate-950 text-sm font-bold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                {submitting ? (
                  <>
                    <RefreshCw size={16} className="animate-spin" />
                    <span>{t.disclaimer.savingAcceptance}</span>
                  </>
                ) : (
                  <>
                    <span>{t.disclaimer.agreeAndContinue}</span>
                    <ArrowRight size={16} />
                  </>
                )}
              </button>
            </div>
          </form>
        </section>
      </main>
    </div>
  );
};
