import React from 'react';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';

export type AdminNavSection =
  | 'autonomous-trading'
  | 'gamma-blast'
  | 'subscribers'
  | 'plans'
  | 'live-trading'
  | 'trade-history'
  | 'settings';

export interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  tone?: 'primary' | 'warning' | 'danger';
  onConfirm: () => Promise<void> | void;
}

export function formatInr(val: number, signed = false): string {
  const raw = Number(val);
  const num = Number.isFinite(raw) ? raw : 0;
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
  const raw = Number(val);
  const num = Number.isFinite(raw) ? raw : 0;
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
          ? 'bg-[#10B981]/12 border-[#10B981]/40 text-emerald-200'
          : 'bg-[#EF4444]/12 border-[#EF4444]/40 text-red-200'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {isSuccess ? (
          <CheckCircle2 size={15} className="text-[#10B981] shrink-0" />
        ) : (
          <AlertTriangle size={15} className="text-[#EF4444] shrink-0" />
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
      className="inline-flex items-center gap-2.5 min-h-[32px] select-none cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
    >
      <span
        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? 'bg-[#10B981] border-[#10B981]'
            : 'bg-[#1E293B] border-slate-600'
        }`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </span>
      <span
        className={`text-xs font-bold font-mono w-7 text-left tabular-nums ${
          checked ? 'text-[#10B981]' : 'text-slate-400'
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
      ? 'bg-[#EF4444] hover:bg-red-500 text-white'
      : dialog.tone === 'warning'
      ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
      : 'bg-[#10B981] hover:bg-emerald-500 text-slate-950';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 pb-fade-in"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-[#131A26] border border-[#1E293B] rounded-2xl max-w-md w-full shadow-2xl shadow-black/70 overflow-hidden">
        <div className="px-5 py-4 bg-[#0B0F19] border-b border-[#1E293B] flex items-center justify-between gap-3">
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
        <div className="px-5 py-3.5 bg-[#0B0F19]/80 border-t border-[#1E293B] flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-[#1E293B] bg-[#131A26] hover:bg-[#1E293B] text-xs font-semibold text-slate-200 cursor-pointer disabled:opacity-50 transition-colors"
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
