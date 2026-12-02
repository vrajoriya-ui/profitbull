import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  Lock,
  RefreshCw,
} from 'lucide-react';
import { authFetch, safeJsonResponse } from '../utils/authClient';

interface AngelStaticIpHelperProps {
  initialIp?: string | null;
  lastRejectedIp?: string | null;
  usingStaticProxy?: boolean;
  errorMessage?: string | null;
  compact?: boolean;
}

const SMARTAPI_APPS_URL = 'https://smartapi.angelbroking.com/apps';

function extractIpFromError(msg?: string | null): string | null {
  if (!msg) return null;
  const match = msg.match(/\b((?:\d{1,3}\.){3}\d{1,3})\b/);
  return match ? match[1] : null;
}

function isIpRegistrationError(msg?: string | null): boolean {
  if (!msg) return false;
  return /not\s+a\s+registered\s+ip|check\s+your\s+registered\s+ip|rejected\s+(?:outbound|cloud\s+container\s+egress|static)\s+ip|unregistered\s+ip/i.test(
    msg
  );
}

export const AngelStaticIpHelper: React.FC<AngelStaticIpHelperProps> = ({
  initialIp,
  lastRejectedIp,
  usingStaticProxy = false,
  errorMessage,
  compact = false,
}) => {
  const [liveIp, setLiveIp] = useState<string>(initialIp || '');
  const [serverRejectedIp, setServerRejectedIp] = useState<string | null>(lastRejectedIp || null);
  const [proxyActive, setProxyActive] = useState<boolean>(usingStaticProxy);
  const [copiedIp, setCopiedIp] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  const errorHasIpIssue = isIpRegistrationError(errorMessage) || Boolean(serverRejectedIp);
  const rejectedIpFromMsg =
    (isIpRegistrationError(errorMessage) ? extractIpFromError(errorMessage) : null) ||
    serverRejectedIp ||
    lastRejectedIp ||
    null;

  const activeIp = liveIp || rejectedIpFromMsg || '';

  useEffect(() => {
    if (initialIp) {
      setLiveIp(initialIp);
    }
  }, [initialIp]);

  useEffect(() => {
    if (lastRejectedIp) {
      setServerRejectedIp(lastRejectedIp);
    }
  }, [lastRejectedIp]);

  const fetchLiveEgressIp = useCallback(async (forceRefresh = false) => {
    setRefreshing(true);
    try {
      const url = forceRefresh
        ? '/api/algo/angel/egress-ip?refresh=1'
        : '/api/algo/angel/egress-ip';
      const res = await authFetch(url);
      const data = await safeJsonResponse(res);
      if (!res.ok || !data?.success) return;
      const detected = data.actualOutgoingIp || data.detectedIp || data.publicIp;
      if (detected) setLiveIp(String(detected));
      if (data.lastRejectedIp) {
        setServerRejectedIp(String(data.lastRejectedIp));
      } else if (forceRefresh) {
        setServerRejectedIp(null);
      }
      if (typeof data.usingStaticProxy === 'boolean') {
        setProxyActive(data.usingStaticProxy);
      }
    } catch {
      // Keep last detected IP
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchLiveEgressIp(false);
  }, [fetchLiveEgressIp]);

  const handleCopyIp = (ipToCopy?: string | null) => {
    const target = ipToCopy || activeIp;
    if (!target) return;
    navigator.clipboard?.writeText(target).catch(() => {});
    setCopiedIp(target);
    setTimeout(() => setCopiedIp(null), 2000);
  };

  return (
    <div
      className={`rounded-xl border text-xs ${
        errorHasIpIssue
          ? 'bg-amber-950/35 border-amber-500/45 text-amber-100'
          : 'bg-[#080f1f] border-slate-800 text-slate-300'
      } ${compact ? 'p-3' : 'p-3.5'} space-y-2.5`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {errorHasIpIssue ? (
            <AlertTriangle size={14} className="text-amber-400 shrink-0" />
          ) : (
            <Globe size={14} className="text-cyan-400 shrink-0" />
          )}
          <span className="font-semibold text-white">
            {errorHasIpIssue
              ? 'Angel One SmartAPI Static IP Whitelist Required'
              : 'Live Server Outgoing IP'}
          </span>
          <span className="inline-flex items-center gap-1 text-emerald-400 font-mono text-[10px] font-semibold">
            <Lock size={10} />
            {proxyActive ? 'STATIC PROXY' : 'DYNAMIC EGRESS'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 font-mono">
          <span className="px-2.5 py-1 rounded-lg bg-[#050a14] border border-slate-700 text-cyan-300 font-bold tracking-wide select-all">
            {activeIp || 'Detecting...'}
          </span>
          <button
            type="button"
            onClick={() => handleCopyIp(activeIp)}
            disabled={!activeIp}
            title="Copy Live Server Outgoing IP"
            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 border border-slate-700 inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            {copiedIp === activeIp && activeIp ? (
              <>
                <CheckCircle2 size={12} className="text-emerald-400" />
                <span className="text-emerald-300 font-sans text-[11px]">Copied</span>
              </>
            ) : (
              <>
                <Copy size={12} />
                <span className="font-sans text-[11px]">Copy IP</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => fetchLiveEgressIp(true)}
            disabled={refreshing}
            title="Re-detect live server outgoing IP"
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-300 border border-slate-700 inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {errorHasIpIssue ? (
        <div className="space-y-2 text-[11px] leading-relaxed text-amber-200/90 font-sans">
          <p>
            Angel One SmartAPI requires the server&apos;s actual outgoing IP{' '}
            <strong className="font-mono text-white">{activeIp || 'shown above'}</strong> to be registered in your SmartAPI Trading App.
            {rejectedIpFromMsg && activeIp && rejectedIpFromMsg !== activeIp ? (
              <>
                {' '}
                (Previous error referenced{' '}
                <strong className="font-mono text-amber-300">{rejectedIpFromMsg}</strong>; current live IP is{' '}
                <strong className="font-mono text-white">{activeIp}</strong>.)
              </>
            ) : null}
          </p>
          <ol className="list-decimal list-inside space-y-1 text-amber-100/95">
            <li>
              Open{' '}
              <a
                href={SMARTAPI_APPS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-0.5 font-semibold"
              >
                Angel One SmartAPI My Apps Portal
                <ExternalLink size={11} />
              </a>{' '}
              → Edit your Trading App.
            </li>
            <li>
              Paste <strong className="font-mono text-white">{activeIp || 'the live IP above'}</strong> into{' '}
              <strong>Primary Static IP</strong> (or <strong>Secondary Static IP</strong>), save, wait 1–2 minutes, and reconnect.
            </li>
          </ol>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 font-sans">
          <span>
            Register <strong className="font-mono text-slate-200">{activeIp || 'this live server IP'}</strong> as Primary or Secondary Static IP in your Angel One SmartAPI App.
          </span>
          <a
            href={SMARTAPI_APPS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-cyan-400 hover:text-cyan-300 font-semibold inline-flex items-center gap-1 whitespace-nowrap"
          >
            <span>Open SmartAPI Portal</span>
            <ExternalLink size={11} />
          </a>
        </div>
      )}
    </div>
  );
};
