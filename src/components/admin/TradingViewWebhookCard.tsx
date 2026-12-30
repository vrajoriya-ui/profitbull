import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Webhook,
} from 'lucide-react';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import {
  subscribeFirebaseAdminAuth,
  subscribeWebhookLogs,
  type RealtimeWebhookLogDoc,
} from '../../services/firebaseConfigService';
import { ToggleSwitch } from './AdminConsoleShared';
import { IconBadge, PB_ICON_STROKE } from '../ui/PremiumIcon';

const TRADINGVIEW_CHART_URL =
  'https://in.tradingview.com/chart/WbRppSW0/?symbol=BSE%3ASENSEX#order';

// PART C.7: Preserve BSE:SENSEX (BFO) and MCX:NATURALGAS1! verbatim; add NSE:BANKNIFTY (NFO) and NSE:NIFTY (NFO)
type TemplateInstrument = 'SENSEX' | 'NATURALGAS' | 'BANKNIFTY' | 'NIFTY' | 'CRUDEOIL';

const TEMPLATES: Record<
  TemplateInstrument,
  { label: string; buy: string; sell: string }
> = {
  SENSEX: {
    label: 'BSE:SENSEX (BFO)',
    buy: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'SENSEX',
      exchange: 'BFO',
      action: 'BUY_CE',
      strategy: 'Jay-Ganesh V3',
      message: 'खरीद लो',
    }),
    sell: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'SENSEX',
      exchange: 'BFO',
      action: 'BUY_PE',
      strategy: 'Jay-Ganesh V3',
      message: 'बेच दो',
    }),
  },
  NATURALGAS: {
    label: 'MCX:NATURALGAS1!',
    buy: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'NATURALGAS1!',
      exchange: 'MCX',
      action: 'BUY_CE',
      strategy: 'Jay-Ganesh V3',
      message: 'खरीद लो',
    }),
    sell: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'NATURALGAS1!',
      exchange: 'MCX',
      action: 'BUY_PE',
      strategy: 'Jay-Ganesh V3',
      message: 'बेच दो',
    }),
  },
  BANKNIFTY: {
    label: 'NSE:BANKNIFTY (NFO)',
    buy: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'BANKNIFTY',
      exchange: 'NFO',
      action: 'BUY_CE',
      strategy: 'Jay-Ganesh V3',
      message: 'खरीद लो',
    }),
    sell: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'BANKNIFTY',
      exchange: 'NFO',
      action: 'BUY_PE',
      strategy: 'Jay-Ganesh V3',
      message: 'बेच दो',
    }),
  },
  NIFTY: {
    label: 'NSE:NIFTY (NFO)',
    buy: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'NIFTY',
      exchange: 'NFO',
      action: 'BUY_CE',
      strategy: 'Jay-Ganesh V3',
      message: 'खरीद लो',
    }),
    sell: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'NIFTY',
      exchange: 'NFO',
      action: 'BUY_PE',
      strategy: 'Jay-Ganesh V3',
      message: 'बेच दो',
    }),
  },
  CRUDEOIL: {
    label: 'MCX:CRUDEOIL1!',
    buy: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'CRUDEOIL1!',
      exchange: 'MCX',
      action: 'BUY_CE',
      strategy: 'Jay-Ganesh V3',
      message: 'CRUDEOIL Buy CE Signal',
      dryRun: false,
    }),
    sell: JSON.stringify({
      secret: '<TV_WEBHOOK_SECRET>',
      symbol: 'CRUDEOIL1!',
      exchange: 'MCX',
      action: 'BUY_PE',
      strategy: 'Jay-Ganesh V3',
      message: 'CRUDEOIL Buy PE Signal',
      dryRun: false,
    }),
  },
};

interface WebhookLogItem {
  id: string;
  timestamp: string;
  timestampIso?: string;
  createdAtMs?: number;
  rawBody?: string;
  signal?: string;
  rawMessage: string;
  message?: string;
  action: string;
  mappedAction: 'CE' | 'PE' | null;
  symbol: string;
  exchange: string;
  strategy: string;
  status?: string;
  executionStatus: string;
  errorReason?: string | null;
  rejectionReason: string | null;
  tradingsymbol: string | null;
  orderId: string | null;
  lots?: number | null;
  quantity?: string | null;
  executionMode?: 'LIVE' | 'PAPER' | 'DRY_RUN' | null;
  isTest?: boolean;
  dryRun?: boolean;
  accountResults?: Array<{
    account: string;
    role: 'ADMIN' | 'SUBSCRIBER';
    clientId?: string | null;
    proxyIpUsed?: string | null;
    orderStatus?: string | null;
    status: 'ORDER_PLACED' | 'ORDER_FAILED';
    orderId: string | null;
    tradingsymbol: string | null;
    quantity: number | null;
    errorCode: string | null;
    message: string | null;
  }>;
}

interface TradingViewStatusResponse {
  success: boolean;
  liveExecutionEnabled: boolean;
  secretConfigured: boolean;
  firestoreSynced: boolean;
  lastFirestoreError?: string | null;
  lockedLots?: number;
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
  const normalized = String(status || '').toUpperCase();
  if (normalized === 'TEST_OK') {
    return 'bg-blue-500/15 border-blue-500/35 text-blue-300';
  }
  if (normalized === 'ORDER_PLACED' || normalized === 'EXECUTED') {
    return 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300';
  }
  if (
    normalized.startsWith('BLOCKED_') ||
    normalized.startsWith('SKIPPED_') ||
    normalized === 'LOG_ONLY' ||
    normalized === 'IGNORED_UNMAPPED'
  ) {
    return 'bg-amber-500/15 border-amber-500/35 text-amber-300';
  }
  if (normalized === 'PAPER_FILLED' || normalized === 'RECEIVED') {
    return 'bg-sky-500/15 border-sky-500/35 text-sky-300';
  }
  // ORDER_FAILED, REJECTED_AUTH, REJECTED_SECRET, ERROR
  return 'bg-rose-500/15 border-rose-500/35 text-rose-300';
}

function formatLogTime(log: WebhookLogItem): string {
  if (log.timestamp && log.timestamp.includes('IST')) {
    return log.timestamp;
  }
  const source = log.timestampIso || log.timestamp;
  if (!source) return '—';
  try {
    const dt = new Date(source);
    if (Number.isNaN(dt.getTime())) return source;
    return `${dt.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })} IST`;
  } catch {
    return source;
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
  const [sendingTest, setSendingTest] = useState(false);
  const [templateInstrument, setTemplateInstrument] =
    useState<TemplateInstrument>('SENSEX');
  const [internalLiveEnabled, setInternalLiveEnabled] = useState(false);
  const [secretConfigured, setSecretConfigured] = useState(false);
  const [firestoreSynced, setFirestoreSynced] = useState(true);
  const [serverFirestoreError, setServerFirestoreError] = useState<string | null>(null);
  const [lockedLots, setLockedLots] = useState<number | null>(null);
  const [webhookUrl, setWebhookUrl] = useState(() =>
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/webhooks/tradingview`
      : '/api/webhooks/tradingview'
  );
  const [apiLogs, setApiLogs] = useState<WebhookLogItem[]>([]);
  const [liveSnapshotLogs, setLiveSnapshotLogs] = useState<RealtimeWebhookLogDoc[]>([]);
  const [snapshotLiveActive, setSnapshotLiveActive] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [firebaseAuthed, setFirebaseAuthed] = useState(false);
  const [testBanner, setTestBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const liveEnabled = isControlled ? Boolean(controlledLiveEnabled) : internalLiveEnabled;
  const effectiveSaving = Boolean(savingToggle || saving);
  const displayError = toggleError || errorMsg;

  const loadStatus = useCallback(
    async (isManual = false) => {
      if (isManual) setRefreshing(true);
      setErrorMsg(null);
      try {
        const res = await authFetch('/api/admin/tradingview/status', { cache: 'no-store' });
        const json = (await safeJsonResponse(res)) as TradingViewStatusResponse | null;
        if (!res.ok || !json?.success) {
          throw new Error((json as any)?.error || 'Unable to load TradingView webhook status.');
        }
        if (!isControlled) {
          setInternalLiveEnabled(Boolean(json.liveExecutionEnabled));
        }
        setSecretConfigured(Boolean(json.secretConfigured));
        setFirestoreSynced(Boolean(json.firestoreSynced));
        setServerFirestoreError(json.lastFirestoreError || null);
        if (typeof json.lockedLots === 'number' && json.lockedLots > 0) {
          setLockedLots(json.lockedLots);
        }
        if (json.webhookUrl) setWebhookUrl(json.webhookUrl);
        setApiLogs(Array.isArray(json.logs) ? json.logs : []);
      } catch (err: any) {
        setErrorMsg(err?.message || 'Failed to load TradingView integration state.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isControlled]
  );

  useEffect(() => {
    loadStatus(false);
  }, [loadStatus]);

  // Track Firebase Admin Auth state so we attach Firestore onSnapshot immediately once signed in
  useEffect(() => {
    return subscribeFirebaseAdminAuth((user) => {
      setFirebaseAuthed(Boolean(user && user.emailVerified));
    });
  }, []);

  // Real-time Firestore `onSnapshot` subscription to `webhook_logs` (zero stale caching)
  useEffect(() => {
    if (!firebaseAuthed) {
      setSnapshotLiveActive(false);
      setSnapshotError(null);
      return;
    }
    const unsubscribe = subscribeWebhookLogs(
      (docs) => {
        setLiveSnapshotLogs(docs);
        setSnapshotLiveActive(true);
        setSnapshotError(null);
        setLoading(false);
      },
      (err) => {
        setSnapshotLiveActive(false);
        setSnapshotError(err.message);
      },
      20
    );
    return unsubscribe;
  }, [firebaseAuthed]);

  // Merge live Firestore onSnapshot docs (highest priority) + server API logs deduplicated by id
  const logs = useMemo<WebhookLogItem[]>(() => {
    const merged = new Map<string, WebhookLogItem>();
    for (const item of liveSnapshotLogs) {
      merged.set(item.id, item);
    }
    for (const item of apiLogs) {
      if (!merged.has(item.id)) {
        merged.set(item.id, item);
      }
    }
    return Array.from(merged.values())
      .sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0))
      .slice(0, 12);
  }, [liveSnapshotLogs, apiLogs]);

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
          ? 'TradingView Live Webhook Execution enabled. Incoming SENSEX & MCX NATURALGAS1! signals will run through SmartAPI safeguards.'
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

  const handleSendTestWebhook = async () => {
    setSendingTest(true);
    setTestBanner(null);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/admin/tradingview/send-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol:
            templateInstrument === 'NATURALGAS'
              ? 'NATURALGAS1!'
              : templateInstrument === 'CRUDEOIL'
              ? 'CRUDEOIL1!'
              : templateInstrument === 'BANKNIFTY'
              ? 'BANKNIFTY'
              : templateInstrument === 'NIFTY'
              ? 'NIFTY'
              : 'SENSEX',
        }),
      });
      const json = await safeJsonResponse(res);

      if (json?.log) {
        setApiLogs((prev) => [
          json.log as WebhookLogItem,
          ...prev.filter((item) => item.id !== json.log.id),
        ]);
      }

      if (json?.firestoreError) {
        setServerFirestoreError(String(json.firestoreError));
      } else if (json?.firestoreWritten) {
        setServerFirestoreError(null);
      }

      if (res.ok && json?.success) {
        const fallbackFsErr =
          json.status === 'ACCEPTED'
            ? 'Async background write queued (no Firestore status returned)'
            : 'Unknown Firestore write error';
        const fsErrText = json.firestoreError || fallbackFsErr;
        const fsNote = json.firestoreWritten
          ? 'Firestore webhook_logs write confirmed.'
          : `Logged on server, but Firestore write reported: ${fsErrText}.`;
        setTestBanner({
          type: json.firestoreWritten ? 'success' : 'warning',
          text: `Test webhook (${json.status || 'TEST_OK'}) completed (HTTP ${res.status}). ${fsNote}`,
        });
        onNotify?.(
          json.firestoreWritten ? 'success' : 'error',
          json.firestoreWritten
            ? 'Test webhook round-trip succeeded and logged to Firestore webhook_logs.'
            : `Test webhook reached server, but Firestore write failed: ${fsErrText}`
        );
      } else {
        const reason =
          json?.errorReason ||
          json?.error ||
          `Test webhook returned HTTP ${res.status} (${json?.status || 'ERROR'}).`;
        setTestBanner({
          type: 'error',
          text: `${json?.status || 'ERROR'}: ${reason}`,
        });
        onNotify?.('error', reason);
      }

      void loadStatus(false);
    } catch (err: any) {
      const msg = err?.message || 'Failed to send dry-run test webhook.';
      setTestBanner({ type: 'error', text: msg });
      onNotify?.('error', msg);
    } finally {
      setSendingTest(false);
    }
  };

  const handleCopy = async (key: string, value: string, label: string) => {
    // Guarantee clean single-line copy with zero accidental newlines
    const cleanValue = value.replace(/[\r\n]+/g, '').trim();
    try {
      await navigator.clipboard.writeText(cleanValue);
      setCopiedKey(key);
      onNotify?.('success', `${label} copied to clipboard.`);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      onNotify?.('error', 'Clipboard copy blocked by browser.');
    }
  };

  const activeTemplates = TEMPLATES[templateInstrument];

  return (
    <section className="rounded-xl bg-[#0B1221] border border-slate-800/90 overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3.5 bg-[#0F182B]/70 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <IconBadge icon={Webhook} tone={liveEnabled ? 'green' : 'orange'} size="sm" />
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-bold text-white flex flex-wrap items-center gap-2">
              <span>TradingView Webhook — Jay-Ganesh Multisignal V3 (SENSEX &amp; NATURALGAS1!)</span>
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
              Routes verified BSE:SENSEX (BFO) &amp; MCX:NATURALGAS1! CE/PE alerts through Angel One SmartAPI
              {lockedLots ? ` · Locked ${lockedLots} Lots` : ''} · duplicate 5m guard · active TSL.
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

        {testBanner && (
          <div
            role="status"
            className={`rounded-lg border px-3 py-2.5 text-[11px] break-words ${
              testBanner.type === 'success'
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-100'
                : testBanner.type === 'warning'
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-100'
                : 'border-rose-500/45 bg-rose-500/15 text-rose-100'
            }`}
          >
            {testBanner.text}
          </div>
        )}

        {(serverFirestoreError || snapshotError) && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 break-words">
            <span className="font-semibold">Firestore Diagnostic: </span>
            {serverFirestoreError || snapshotError}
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
                  ? 'Active (Synced with Trading Rules Control): Valid BUY_CE / BUY_PE alerts execute via BFO & MCX SmartAPI safeguards.'
                  : 'Log-Only Mode (Synced with Trading Rules Control): Alerts are logged to webhook_logs without placing broker orders.'}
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
                    : 'Webhook auth active · SQLite + memory backup'
                  : 'Set TV_WEBHOOK_SECRET in server environment secrets'}
              </div>
            </div>
          </div>
        </div>

        {/* Webhook URL + Copy + Send Test Webhook Button */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-300">
            Webhook URL (HTTP POST · accepts <span className="font-mono text-slate-400">application/json</span> &amp; <span className="font-mono text-slate-400">text/plain</span>)
          </div>
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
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
            <button
              type="button"
              onClick={handleSendTestWebhook}
              disabled={sendingTest}
              className="h-9 px-3 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 border border-orange-500/45 text-orange-100 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50 transition-colors"
              title="Send a harmless dry-run POST (test: true) to /api/webhooks/tradingview and verify webhook_logs write"
            >
              <Send size={13} className={sendingTest ? 'animate-pulse' : ''} />
              <span>{sendingTest ? 'Sending...' : 'Send Test Webhook'}</span>
            </button>
          </div>
        </div>

        {/* Clean Single-Line Copyable JSON Templates */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-300">
              Single-Line Alert JSON Templates (add <span className="font-mono text-blue-300">&quot;dryRun&quot;:true</span> for safe testing)
            </span>
            <div className="inline-flex flex-wrap rounded-lg border border-slate-800 bg-[#050914] p-0.5 text-[10px] font-semibold">
              {(['SENSEX', 'NATURALGAS', 'BANKNIFTY', 'NIFTY', 'CRUDEOIL'] as TemplateInstrument[]).map((inst) => (
                <button
                  key={inst}
                  type="button"
                  onClick={() => setTemplateInstrument(inst)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors whitespace-nowrap ${
                    templateInstrument === inst
                      ? 'bg-orange-500/20 text-orange-200 border border-orange-500/35'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {TEMPLATES[inst].label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="rounded-lg border border-emerald-500/25 bg-[#080E1B] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-emerald-300">
                  {templateInstrument === 'CRUDEOIL'
                    ? `CRUDEOIL-CE · ${activeTemplates.label}`
                    : `Buy Alert (CE) · ${activeTemplates.label}`}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      `buy_${templateInstrument}`,
                      activeTemplates.buy,
                      templateInstrument === 'CRUDEOIL'
                        ? `CRUDEOIL-CE ${activeTemplates.label} JSON`
                        : `Buy Alert (CE) ${activeTemplates.label} JSON`
                    )
                  }
                  className="px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === `buy_${templateInstrument}` ? (
                    <Check size={11} />
                  ) : (
                    <Copy size={11} />
                  )}
                  <span>{copiedKey === `buy_${templateInstrument}` ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-2 rounded bg-[#050914] border border-slate-800 font-mono text-[10px] text-slate-200 overflow-x-auto whitespace-nowrap select-all">
                {activeTemplates.buy}
              </pre>
            </div>

            <div className="rounded-lg border border-rose-500/25 bg-[#080E1B] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-rose-300">
                  {templateInstrument === 'CRUDEOIL'
                    ? `CRUDEOIL-PE · ${activeTemplates.label}`
                    : `Sell Alert (PE) · ${activeTemplates.label}`}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      `sell_${templateInstrument}`,
                      activeTemplates.sell,
                      `Sell Alert (PE) ${activeTemplates.label} JSON`
                    )
                  }
                  className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  {copiedKey === `sell_${templateInstrument}` ? (
                    <Check size={11} />
                  ) : (
                    <Copy size={11} />
                  )}
                  <span>{copiedKey === `sell_${templateInstrument}` ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-2 rounded bg-[#050914] border border-slate-800 font-mono text-[10px] text-slate-200 overflow-x-auto whitespace-nowrap select-all">
                {activeTemplates.sell}
              </pre>
            </div>
          </div>
        </div>

        {/* Real-Time webhook_logs Table */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-semibold text-slate-300">
              Recent Webhook Alerts (<span className="font-mono text-slate-400">webhook_logs</span>)
            </div>
            <div className="text-[10px] font-medium text-slate-400">
              {snapshotLiveActive ? (
                <span className="text-emerald-300">● Real-time Firestore listener active</span>
              ) : (
                <span>Server log feed · Sign in to Google Cloud Sync for live push</span>
              )}
            </div>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-800">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="bg-[#080E1B] border-b border-slate-800 text-slate-400">
                  <th className="py-2 px-3 font-semibold whitespace-nowrap">Time (IST)</th>
                  <th className="py-2 px-3 font-semibold whitespace-nowrap">Signal</th>
                  <th className="py-2 px-3 font-semibold">Message</th>
                  <th className="py-2 px-3 font-semibold whitespace-nowrap">Status</th>
                  <th className="py-2 px-3 font-semibold">Error Reason / Order</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {loading && logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 px-3 text-center text-slate-500">
                      Loading webhook logs...
                    </td>
                  </tr>
                ) : logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 px-3 text-center text-slate-500">
                      No TradingView webhook alerts received yet. Click &ldquo;Send Test Webhook&rdquo; above to verify end-to-end delivery.
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => {
                    const statusVal = log.status || log.executionStatus || 'RECEIVED';
                    const reasonVal = log.errorReason ?? log.rejectionReason;
                    const displayMessage = log.message || log.rawMessage || log.action || '—';
                    const orderSummary = [
                      log.tradingsymbol,
                      log.quantity ||
                        (typeof log.lots === 'number' && log.lots > 0
                          ? `${log.lots} lots`
                          : null),
                      log.orderId ? `#${log.orderId}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ');

                    const acctTooltip =
                      Array.isArray(log.accountResults) && log.accountResults.length > 0
                        ? '\n' +
                          log.accountResults
                            .map(
                              (a) =>
                                `${a.role} [${a.clientId || a.account}] · ip=${
                                  a.proxyIpUsed || (a.role === 'SUBSCRIBER' ? 'blocked' : 'default')
                                } · ${a.orderStatus || a.status}${
                                  a.orderId ? ` · orderid=${a.orderId}` : ''
                                }${a.errorCode ? ` [${a.errorCode}]` : ''}${
                                  a.message ? ` ${a.message}` : ''
                                }`
                            )
                            .join('\n')
                        : '';

                    const acctBadgesInline =
                      Array.isArray(log.accountResults) && log.accountResults.length > 0
                        ? log.accountResults
                            .map(
                              (a) =>
                                `${a.clientId || a.role} (${a.proxyIpUsed || 'blocked'}): ${
                                  a.orderId ? `#${a.orderId}` : a.errorCode || a.status
                                }`
                            )
                            .join(' | ')
                        : '';

                    const displayDetail =
                      statusVal === 'ORDER_PLACED'
                        ? [orderSummary, reasonVal || acctBadgesInline].filter(Boolean).join(' · ')
                        : reasonVal || acctBadgesInline || orderSummary || '—';

                    return (
                      <tr key={log.id} className="hover:bg-[#0F182B]/50">
                        <td className="py-2 px-3 font-mono text-slate-400 whitespace-nowrap">
                          {formatLogTime(log)}
                        </td>
                        <td className="py-2 px-3 font-mono whitespace-nowrap">
                          <span
                            className={`font-bold ${
                              log.mappedAction === 'CE'
                                ? 'text-emerald-400'
                                : log.mappedAction === 'PE'
                                ? 'text-rose-400'
                                : 'text-slate-300'
                            }`}
                          >
                            {log.action || (log.mappedAction ? `BUY_${log.mappedAction}` : 'ALERT')}
                          </span>
                          <span className="text-slate-400 ml-1.5">
                            {log.symbol} ({log.exchange})
                          </span>
                        </td>
                        <td
                          className="py-2 px-3 text-slate-200 max-w-[190px] truncate"
                          title={log.rawBody || displayMessage}
                        >
                          {displayMessage}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap">
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${statusBadgeClass(
                              statusVal
                            )}`}
                          >
                            {statusVal}
                          </span>
                        </td>
                        <td
                          className="py-2 px-3 text-slate-300 max-w-[320px] truncate"
                          title={`${displayDetail}${acctTooltip}`}
                        >
                          {displayDetail}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
};
