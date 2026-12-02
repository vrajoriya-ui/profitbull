import React from 'react';
import { SubscriberApprovalPopupData } from '../types/scanner';
import { CheckCircle2, ArrowRight, ShieldCheck } from 'lucide-react';

interface SubscriptionApprovalModalProps {
  data: SubscriberApprovalPopupData;
  busy?: boolean;
  onContinue: () => void;
}

function formatReadableDate(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export const SubscriptionApprovalModal: React.FC<SubscriptionApprovalModalProps> = ({
  data,
  busy = false,
  onContinue,
}) => {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-popup-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-lg bg-[#0c1426] border border-emerald-500/50 rounded-2xl p-6 sm:p-7 space-y-6 shadow-2xl">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center shrink-0">
            <CheckCircle2 size={22} className="text-emerald-400" />
          </div>
          <div className="space-y-1">
            <h2
              id="approval-popup-title"
              className="font-display text-lg sm:text-xl font-bold text-white leading-snug"
            >
              Congratulations! Your Profit Bull Subscription Has Been Approved.
            </h2>
            <p className="text-xs text-slate-400">
              Your account access is now active. Review your subscription details below.
            </p>
          </div>
        </div>

        <div className="bg-[#060b16] border border-slate-800/80 rounded-xl divide-y divide-slate-800/80 text-xs sm:text-sm">
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <span className="text-slate-400">Registered Mobile Number</span>
            <span className="font-mono font-semibold text-white tabular-nums">
              {data.mobileNumber}
            </span>
          </div>

          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <span className="text-slate-400">Assigned Plan</span>
            <span className="font-semibold text-cyan-300">{data.planLabel}</span>
          </div>

          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <span className="text-slate-400">Subscription Start Date</span>
            <span className="font-mono text-slate-200 tabular-nums">
              {formatReadableDate(data.startDate)}
            </span>
          </div>

          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <span className="text-slate-400">Subscription Expiry Date</span>
            <span className="font-mono text-emerald-300 font-semibold tabular-nums">
              {formatReadableDate(data.expiryDate)}
            </span>
          </div>

          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <span className="text-slate-400">Subscription Status</span>
            <span className="font-mono font-bold text-emerald-400 inline-flex items-center gap-1.5">
              <ShieldCheck size={14} />
              <span>Status: Active</span>
            </span>
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={onContinue}
          className="w-full min-h-[44px] py-2.5 px-5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 text-sm font-bold flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
        >
          <span>{busy ? 'Opening Dashboard...' : 'Continue to Dashboard'}</span>
          <ArrowRight size={15} />
        </button>
      </div>
    </div>
  );
};
