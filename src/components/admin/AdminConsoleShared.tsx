import React from 'react';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';

export type AdminNavSection =
  | 'dashboard'
  | 'autonomous-trading'
  | 'subscribers'
  | 'approvals'
  | 'plans'
  | 'live-trading'
  | 'precision-engine'
  | 'qualified'
  | 'directional-momentum'
  | 'high-volume-options'
  | 'sensex-options'
  | 'trade-history'
  | 'api-status'
  | 'static-ip'
  | 'reports'
  | 'notifications'
  | 'settings';

export interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  tone?: 'primary' | 'warning' | 'danger';
  onConfirm: () => Promise<void> | void;
}

export function formatInr(val: number, signed = false): string {
  const num = Number(val || 0);
  const abs = Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (signed) {
    if (num > 0) return `+₹${abs}`;
    if (num < 0) return `-₹${abs}`;
    return `₹${abs}`;
  }
  return `₹${abs}`;
}

export function formatInrCompact(val: number): string {
  const num = Number(val || 0);
  return `₹${num.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

export function formatDateShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export const InlineBanner: React.FC<{
  banner: { type: 'success' | 'error'; text: string } | null;
  onDismiss: () => void;
}> = ({ banner, onDismiss }) => {
  if (!banner) return null;
  const isSuccess = banner.type === 'success';
  return (
    <div
      className={`rounded-xl px-4 py-3 border text-xs font-medium flex items-center justify-between gap-3 pb-fade-in ${
        isSuccess
          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
          : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {isSuccess ? (
          <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
        ) : (
          <AlertTriangle size={15} className="text-rose-400 shrink-0" />
        )}
        <span className="break-words">{banner.text}</span>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="p-1 rounded hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer shrink-0 transition-colors"
      >
        <X size={14} />
      </button>
    </div>
  );
};

export const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}> = ({ checked, onChange, disabled = false, label }) => {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2 select-none cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
    >
      <span
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? 'bg-emerald-600 border-emerald-500/70'
            : 'bg-slate-800 border-slate-700'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </span>
      <span
        className={`text-[11px] font-bold font-mono w-7 text-left ${
          checked ? 'text-emerald-400' : 'text-slate-500'
        }`}
      >
        {checked ? 'ON' : 'OFF'}
      </span>
    </button>
  );
};

export const AdminConfirmDialog: React.FC<{
  dialog: ConfirmDialogState | null;
  busy: boolean;
  onClose: () => void;
}> = ({ dialog, busy, onClose }) => {
  if (!dialog) return null;
  const toneBtn =
    dialog.tone === 'danger'
      ? 'bg-rose-600 hover:bg-rose-500 text-white'
      : dialog.tone === 'warning'
      ? 'bg-orange-500 hover:bg-orange-400 text-white'
      : 'bg-emerald-600 hover:bg-emerald-500 text-white';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 pb-fade-in"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-[#0B1221] border border-slate-800 rounded-2xl max-w-md w-full shadow-2xl shadow-black/70 overflow-hidden">
        <div className="px-5 py-4 bg-[#0F182B] border-b border-slate-800 flex items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-white">{dialog.title}</h3>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1 text-slate-400 hover:text-white cursor-pointer disabled:opacity-40 transition-colors"
          >
            <X size={16} />
          </button>
        </div>
        <div className="px-5 py-4 text-xs text-slate-300 leading-relaxed">{dialog.message}</div>
        <div className="px-5 py-3.5 bg-[#0F182B]/70 border-t border-slate-800 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-slate-700 bg-[#0B1221] hover:bg-slate-800 text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void dialog.onConfirm()}
            className={`min-h-[36px] px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors ${toneBtn}`}
          >
            {busy ? 'Processing...' : dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
