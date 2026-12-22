import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Webhook,
} from 'lucide-react';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { ToggleSwitch } from './AdminConsoleShared';
import { IconBadge, PB_ICON_STROKE } from '../ui/PremiumIcon';

const TRADINGVIEW_CHART_URL =
  'https://in.tradingview.com/chart/WbRppSW0/?symbol=BSE%3ASENSEX#order';

const BUY_TEMPLATE = JSON.stringify({
  secret: '<TV_WEBHOOK_SECRET>',
  symbol: 'SENSEX',
  exchange: 'BFO',
  action: 'BUY_CE',
  strategy: 'Jay-Ganesh V3',
  message: 'खरीद लो',
});

const SELL_TEMPLATE = JSON.stringify({
  secret: '<TV_WEBHOOK_SECRET>',
  symbol: 'SENSEX',
  exchange: 'BFO',
  action: 'BUY_PE',
  strategy: 'Jay-Ganesh V3',
  message: 'बेच दो',
});

interface WebhookLogItem {
  id: string;
  timestamp: string;
  rawMessage: string;
  action: string;
  mappedAction: 'CE' | 'PE' | null;
  symbol: string;
  exchange: string;
  strategy: string;
  executionStatus: string;
  rejectionReason: string | null;
  tradingsymbol: string | null;
  orderId: string | null;
}

interface TradingViewStatusResponse {
  success: boolean;
  liveExecutionEnabled: boolean;
  secretConfigured: boolean;
  firestoreSynced: boolean;
  webhookUrl: string;
  chartUrl: string;
  updatedAt: string | null;
  logs: WebhookLogItem[];
}

interface TradingViewWebhookCardProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
  liveExecutionEnabled?: boolean;
  savingToggle?: boolean;
  toggleError?: string | null;
  onToggleLiveExecution?: (next: boolean) => Promise<void> | void;
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'EXECUTED':
      return 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300';
    case 'PAPER_FILLED':
      return 'bg-sky-500/15 border-sky-500/35 text-sky-300';
    case 'LOG_ONLY':
      return 'bg-amber-500/15 border-amber-500/35 text-amber-300';
    case 'BLOCKED_DUPLICATE_CANDLE':
    case 'BLOCKED_POSITION_OPEN':
    case 'IGNORED_UNMAPPED':
      return 'bg-slate-800 border-slate-700 text-slate-300';
    default:
      return 'bg-rose-500/15 border-rose-500/35 text-rose-300';
  }
}

function formatLogTime(iso: string): string {
  if (!iso) return '—';
  try {
    const dt = new Date(iso);
    return dt.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}

export const TradingViewWebhookCard: React.FC<TradingViewWebhookCardProps> = ({
  onNotify,
  liveExecutionEnabled: controlledLiveEnabled,
  savingToggle = false,
  toggleError = null,
  onToggleLiveExecution,
}) => {
  const isControlled = typeof controlledLiveEnabled === 'boolean';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [internalLiveEnabled, setInternalLiveEnabled] = useState(false);
  const [secretConfigured, setSecretConfigured] = useState(false);
  const [firestoreSynced, setFirestoreSynced] = useState(true);
  const [webhookUrl, setWebhookUrl] = useState(() =>
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/webhooks/tradingview`
      : '/api/webhooks/tradingview'
  );
  const [logs, setLogs] = useState<WebhookLogItem[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const liveEnabled = isControlled ? Boolean(controlledLiveEnabled) : internalLiveEnabled;
  const effectiveSaving = Boolean(savingToggle || saving);
  const displayError = toggleError || errorMsg;

  const loadStatus = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/admin/tradingview/status');
      const json = (await safeJsonResponse(res)) as TradingViewStatusResponse | null;
      if (!res.ok || !json?.success) {
        throw new Error((json as any)?.error || 'Unable to load TradingView webhook status.');
      }
      if (!isControlled) {
        setInternalLiveEnabled(Boolean(json.liveExecutionEnabled));
      }
      setSecretConfigured(Boolean(json.secretConfigured));
      setFirestoreSynced(Boolean(json.firestoreSynced));
      if (json.webhookUrl) setWebhookUrl(json.webhookUrl);
      setLogs(Array.isArray(json.logs) ? json.logs.slice(0, 5) : []);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load TradingView integration state.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isControlled]);

  useEffect(() => {
    loadStatus(false);
  }, [loadStatus]);

  const handleToggleLive = async (next: boolean) => {
    if (onToggleLiveExecution) {
      await onToggleLiveExecution(next);
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/admin/tradingview/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ liveExecutionEnabled: next }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Could not update webhook execution mode.');
      }
      setInternalLiveEnabled(Boolean(json.liveExecutionEnabled));
      setFirestoreSynced(Boolean(json.firestoreSynced));
      onNotify?.(
        'success',
        next
          ? 'TradingView Live Webhook Execution enabled. Incoming SENSEX signals will run through BFO risk & Angel One safeguards.'
          : 'TradingView Webhook switched to safe Log-Only Mode (no orders placed).'
      );
    } catch (err: any) {
      const msg = err?.message || 'Failed to update toggle.';
      setErrorMsg(msg);
      onNotify?.('error', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      onNotify?.('success', `${label} copied to clipboard.`);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      onNotify?.('error', 'Clipboard copy blocked by browser.');
    }
  };

  return (
    <section className="rounded-xl bg-[#0B1221] border border-slate-800/90 overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <IconBadge icon={Webhook} tone={liveEnabled ? 'green' : 'orange'} size="sm" />
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-bold text-white flex flex-wrap items-center gap-2">
              <span>TradingView Webhook — Jay-Ganesh Multisignal V3 (BSE:SENSEX)</span>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                  liveEnabled
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-amber-500/20 text-amber-300'
                }`}
              >
                {liveEnabled ? 'Live Execution ON' : 'Log-Only Mode'}
              </span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Routes verified SENSEX CE/PE alerts through Profitbull&apos;s BFO SmartAPI pipeline, strike/delta rules, static IP routing, duplicate 5m guard, and trailing SL.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <a
            href={TRADINGVIEW_CHART_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[34px] px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <ExternalLink size={13} strokeWidth={PB_ICON_STROKE} />
            <span>Open TradingView Chart</span>
          </a>
          <button
            type="button"
            onClick={() => loadStatus(true)}
            disabled={refreshing}
            className="min-h-[34px] px-2.5 rounded-lg bg-[#080E1B] hover:bg-slate-800 border border-slate-700 text-slate-300 inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
            title="Refresh webhook logs"
            aria-label="Refresh webhook logs"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin text-orange-400' : ''} />
          </button>
        </div>
      </div>

      <div className="p-4 space-y-4">
        {displayError && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/45 bg-rose-500/15 px-3 py-2.5 text-[11px] text-rose-100 break-words"
          >
            {displayError}
          </div>
        )}

        {/* Execution Toggle + Secret Readiness */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          <div className="lg:col-span-7 rounded-lg border border-slate-800 bg-[#080E1B] px-3.5 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-white">
                Enable Live Webhook Execution
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {liveEnabled
                  ? 'Active (Synced with Trading Rules Control): Alerts execute via BFO SmartAPI under all existing risk safeguards.'
                  : 'Log-Only Mode (Synced with Trading Rules Control): Alerts are validated and recorded in webhook_logs without placing orders.'}
              </div>
            </div>
            <ToggleSwitch
              checked={liveEnabled}
              disabled={effectiveSaving || (!isControlled && loading)}
              onChange={handleToggleLive}
              label="Enable Live Webhook Execution"
            />
          </div>

          <div className="lg:col-span-5 rounded-lg border border-slate-800 bg-[#080E1B] px-3.5 py-3 flex items-center gap-2.5">
            {secretConfigured ? (
              <ShieldCheck size={16} className="text-emerald-400 shrink-0" />
            ) : (
              <ShieldAlert size={16} className="text-amber-400 shrink-0" />
            )}
            <div className="min-w-0 text-[11px]">
              <div className="font-semibold text-slate-200">
                {secretConfigured
                  ? 'TV_WEBHOOK_SECRET Configured'
                  : 'TV_WEBHOOK_SECRET Not Set'}
              </div>
              <div className="text-slate-400 truncate">
                {secretConfigured
                  ? firestoreSynced
                    ? 'Webhook auth active · Firestore synced'
                    : 'Webhook auth active · Using memory fallback'
                  : 'Set TV_WEBHOOK_SECRET in server environment secrets'}
              </div>
            </div>
          </div>
        </div>

        {/* Webhook URL */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-300">Webhook URL (HTTP POST)</div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={webhookUrl}
              className="flex-1 min-w-0 h-9 px-3 rounded-lg border border-slate-700 bg-[#050914] font-mono text-[11px] text-orange-200 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => handleCopy('url', webhookUrl, 'Webhook URL')}
              className="h-9 px-3 rounded-lg bg-[#0F182B] hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              {copiedKey === 'url' ? (
                <Check size={13} className="text-emerald-400" />
              ) : (
                <Copy size={13} />
              )}
              <span>{copiedKey === 'url' ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>

        {/* Copyable JSON Templates */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="rounded-lg border border-emerald-500/25 bg-[#080E1B] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-emerald-300">Buy Alert (CE)</span>
              <button
                type="button"
                onClick={() => handleCopy('buy', BUY_TEMPLATE, 'Buy Alert (CE) JSON')}
                className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === 'buy' ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedKey === 'buy' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="p-2 rounded bg-[#050914] border border-slate-800 font-mono text-[10px] text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
              {BUY_TEMPLATE}
            </pre>
          </div>

          <div className="rounded-lg border border-rose-500/25 bg-[#080E1B] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-rose-300">Sell Alert (PE)</span>
              <button
                type="button"
                onClick={() => handleCopy('sell', SELL_TEMPLATE, 'Sell Alert (PE) JSON')}
                className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === 'sell' ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedKey === 'sell' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="p-2 rounded bg-[#050914] border border-slate-800 font-mono text-[10px] text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
              {SELL_TEMPLATE}
            </pre>
          </div>
        </div>

        {/* Last 5 webhook_logs Table */}
        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-slate-300">
            Recent Webhook Alerts (Last 5 · <span className="font-mono text-slate-400">webhook_logs</span>)
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="bg-[#080E1B] border-b border-slate-800 text-slate-400">
                  <th className="py-2 px-3 font-semibold whitespace-nowrap">Time (IST)</th>
                  <th className="py-2 px-3 font-semibold whitespace-nowrap">Signal</th>
                  <th className="py-2 px-3 font-semibold">Message</th>
                  <th className="py-2 px-3 font-semibold whitespace-nowrap">Status</th>
                  <th className="py-2 px-3 font-semibold">Reason / Contract</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="py-4 px-3 text-center text-slate-500">
                      Loading webhook logs...
                    </td>
                  </tr>
                ) : logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 px-3 text-center text-slate-500">
                      No TradingView webhook alerts received yet.
                    </td>
                  </tr>
                ) : (
                  logs.slice(0, 5).map((log) => (
                    <tr key={log.id} className="hover:bg-[#0F182B]/50">
                      <td className="py-2 px-3 font-mono text-slate-400 whitespace-nowrap">
                        {formatLogTime(log.timestamp)}
                      </td>
                      <td className="py-2 px-3 font-mono font-bold whitespace-nowrap">
                        {log.mappedAction === 'CE' ? (
                          <span className="text-emerald-400">CE</span>
                        ) : log.mappedAction === 'PE' ? (
                          <span className="text-rose-400">PE</span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-slate-200 max-w-[160px] truncate" title={log.rawMessage}>
                        {log.rawMessage || log.action || '—'}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(
                            log.executionStatus
                          )}`}
                        >
                          {log.executionStatus}
                        </span>
                      </td>
                      <td
                        className="py-2 px-3 text-slate-400 max-w-[260px] truncate"
                        title={log.rejectionReason || log.tradingsymbol || ''}
                      >
                        {log.rejectionReason || log.tradingsymbol || log.orderId || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
};
