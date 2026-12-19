import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Globe,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { IconBadge, PB_ICON_STROKE } from './ui/PremiumIcon';
import { authFetch, safeJsonResponse } from '../utils/authClient';

interface SubscriberProxyApiResponse {
  success: boolean;
  proxy_host?: string;
  proxy_port?: number | null;
  proxy_user?: string;
  has_password?: boolean;
  proxy_enabled?: boolean;
  proxy_verified_ip?: string | null;
  proxy_updated_at?: string | null;
  message?: string;
  error?: string;
}

interface SubscriberVerifyIpResponse {
  success: boolean;
  outbound_ip?: string;
  proxy_verified_ip?: string | null;
  proxy_updated_at?: string | null;
  error?: string;
}

function formatUpdatedTimestamp(iso: string | null): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  try {
    return new Date(ts).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const SubscriberProxySettingsCard: React.FC = () => {
  const [expanded, setExpanded] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [verifying, setVerifying] = useState<boolean>(false);

  // Saved server state
  const [proxyHost, setProxyHost] = useState<string>('');
  const [proxyPort, setProxyPort] = useState<string>('');
  const [proxyUser, setProxyUser] = useState<string>('');
  const [proxyPass, setProxyPass] = useState<string>('');
  const [showPass, setShowPass] = useState<boolean>(false);
  const [hasPassword, setHasPassword] = useState<boolean>(false);
  const [proxyEnabled, setProxyEnabled] = useState<boolean>(true);
  const [hasExistingRecord, setHasExistingRecord] = useState<boolean>(false);
  const [verifiedIp, setVerifiedIp] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  const [verifyState, setVerifyState] = useState<{
    status: 'IDLE' | 'VERIFIED' | 'FAILED';
    ip?: string | null;
    error?: string | null;
  }>({ status: 'IDLE' });

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const hydrateFromResponse = useCallback((json: SubscriberProxyApiResponse) => {
    const host = typeof json.proxy_host === 'string' ? json.proxy_host : '';
    const port =
      typeof json.proxy_port === 'number' && Number.isFinite(json.proxy_port)
        ? String(json.proxy_port)
        : '';
    const user = typeof json.proxy_user === 'string' ? json.proxy_user : '';
    const savedPass = Boolean(json.has_password);
    const configured = Boolean(host || port || user || savedPass || json.proxy_updated_at);
    const enabled = configured ? Boolean(json.proxy_enabled) : true;
    const vIp = typeof json.proxy_verified_ip === 'string' && json.proxy_verified_ip ? json.proxy_verified_ip : null;

    setProxyHost(host);
    setProxyPort(port);
    setProxyUser(user);
    setHasPassword(savedPass);
    setHasExistingRecord(configured);
    setProxyEnabled(enabled);
    setVerifiedIp(vIp);
    setUpdatedAt(json.proxy_updated_at || null);
    if (vIp) {
      setVerifyState({ status: 'VERIFIED', ip: vIp, error: null });
    } else {
      setVerifyState((prev) => (prev.status === 'FAILED' ? prev : { status: 'IDLE' }));
    }
  }, []);

  const loadProxyConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/subscriber/proxy');
      const json = (await safeJsonResponse(res)) as SubscriberProxyApiResponse | null;
      if (res.ok && json?.success) {
        hydrateFromResponse(json);
      }
    } catch {
      // Non-fatal: keep defaults
    } finally {
      setLoading(false);
    }
  }, [hydrateFromResponse]);

  useEffect(() => {
    void loadProxyConfig();
  }, [loadProxyConfig]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const trimmedHost = proxyHost.trim();
    const trimmedPort = proxyPort.trim();
    const trimmedUser = proxyUser.trim();
    const trimmedPass = proxyPass.trim();

    if (proxyEnabled) {
      if (!trimmedHost) {
        setFeedback({ type: 'error', text: 'Please enter your Proxy Host / Static IP.' });
        return;
      }
      const parsedPort = Number(trimmedPort);
      if (!trimmedPort || !Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        setFeedback({ type: 'error', text: 'Please enter a valid Proxy Port (1–65535).' });
        return;
      }
      if (!trimmedUser) {
        setFeedback({ type: 'error', text: 'Please enter your Proxy Username.' });
        return;
      }
      if (!trimmedPass && !hasPassword) {
        setFeedback({ type: 'error', text: 'Please enter your Proxy Password.' });
        return;
      }
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        proxy_host: trimmedHost,
        proxy_port: trimmedPort ? Number(trimmedPort) : null,
        proxy_user: trimmedUser,
        proxy_enabled: proxyEnabled,
      };
      if (trimmedPass.length > 0) {
        payload.proxy_pass = trimmedPass;
      }

      const res = await authFetch('/api/subscriber/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await safeJsonResponse(res)) as SubscriberProxyApiResponse | null;
      if (!res.ok || !json?.success) {
        setFeedback({
          type: 'error',
          text: json?.error || `Failed to save proxy settings (HTTP ${res.status}).`,
        });
        return;
      }

      // Clear raw password input after successful save
      setProxyPass('');
      setShowPass(false);
      hydrateFromResponse(json);
      if (!json.proxy_verified_ip) {
        setVerifyState({ status: 'IDLE' });
      }
      setFeedback({
        type: 'success',
        text: json.message || 'Your Static IP / Proxy settings have been saved. Click "Test & Verify IP" to confirm.',
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Network error while saving proxy settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestVerifyIp = async () => {
    setFeedback(null);
    setVerifying(true);
    try {
      const res = await authFetch('/api/subscriber/verify-proxy-ip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = (await safeJsonResponse(res)) as SubscriberVerifyIpResponse | null;
      if (res.ok && json?.success && json.outbound_ip) {
        setVerifiedIp(json.outbound_ip);
        if (json.proxy_updated_at) setUpdatedAt(json.proxy_updated_at);
        setVerifyState({
          status: 'VERIFIED',
          ip: json.outbound_ip,
          error: null,
        });
        setFeedback({
          type: 'success',
          text: `Static proxy verified! Outbound IP confirmed as ${json.outbound_ip}.`,
        });
      } else {
        const errText = json?.error || `Proxy verification failed (HTTP ${res.status}).`;
        setVerifyState({
          status: 'FAILED',
          ip: null,
          error: errText,
        });
        setFeedback({
          type: 'error',
          text: errText,
        });
      }
    } catch (err: any) {
      const errText = err?.message || 'Unable to verify proxy IP due to network error.';
      setVerifyState({
        status: 'FAILED',
        ip: null,
        error: errText,
      });
      setFeedback({
        type: 'error',
        text: errText,
      });
    } finally {
      setVerifying(false);
    }
  };

  const headerStatusText = loading
    ? 'Loading...'
    : !hasExistingRecord
    ? 'Not Configured'
    : !proxyEnabled
    ? 'Disabled'
    : verifyState.status === 'FAILED'
    ? 'Verification Failed'
    : verifiedIp
    ? `Verified · ${verifiedIp}`
    : 'Saved · Unverified';

  const headerStatusClass = loading
    ? 'text-slate-400 border-slate-700/80 bg-slate-900/70'
    : !hasExistingRecord || !proxyEnabled
    ? 'text-slate-300 border-slate-700/80 bg-slate-900/70'
    : verifyState.status === 'FAILED'
    ? 'text-rose-300 border-rose-500/40 bg-rose-500/10'
    : verifiedIp
    ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
    : 'text-amber-300 border-amber-500/40 bg-amber-500/10';

  return (
    <section className="rounded-xl bg-[#0D1322] border border-slate-800/80 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="w-full px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-left hover:bg-slate-800/30 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3 min-w-0">
          <IconBadge icon={Globe} tone={verifiedIp && proxyEnabled ? 'green' : 'blue'} size="sm" />
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold text-white">
              My Static IP / Proxy Settings
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Connect your own dedicated static IPv4 proxy (e.g., ProxySeller) for Angel One SmartAPI order routing.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono font-medium whitespace-nowrap ${headerStatusClass}`}
          >
            {verifyState.status === 'FAILED' ? (
              <ShieldAlert size={12} strokeWidth={PB_ICON_STROKE} />
            ) : verifiedIp && proxyEnabled ? (
              <ShieldCheck size={12} strokeWidth={PB_ICON_STROKE} />
            ) : null}
            <span>{headerStatusText}</span>
          </span>
          <span className="text-slate-400">
            {expanded ? (
              <ChevronUp size={16} strokeWidth={PB_ICON_STROKE} />
            ) : (
              <ChevronDown size={16} strokeWidth={PB_ICON_STROKE} />
            )}
          </span>
        </div>
      </button>

      {expanded && (
        <div className="px-5 py-4 border-t border-slate-800/80 space-y-4">
          {/* Live Verification Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#070B14] border border-slate-800/80 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              {verifyState.status === 'VERIFIED' && verifiedIp ? (
                <>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-semibold text-[11px] whitespace-nowrap">
                    <CheckCircle2 size={12} strokeWidth={PB_ICON_STROKE} />
                    Verified
                  </span>
                  <span className="text-slate-300">
                    Outbound Static IP:{' '}
                    <span className="font-mono font-semibold text-emerald-300 tabular-nums">
                      {verifiedIp}
                    </span>
                  </span>
                </>
              ) : verifyState.status === 'FAILED' ? (
                <>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-300 font-semibold text-[11px] whitespace-nowrap">
                    <ShieldAlert size={12} strokeWidth={PB_ICON_STROKE} />
                    Failed
                  </span>
                  <span className="text-rose-300/90 break-words">
                    {verifyState.error || 'Proxy verification failed.'}
                  </span>
                </>
              ) : (
                <span className="text-slate-400">
                  Save your dedicated static IPv4 proxy credentials, then click{' '}
                  <strong className="text-slate-200">Test &amp; Verify IP</strong> to confirm your outbound IP.
                </span>
              )}
            </div>
            {updatedAt && (
              <span className="text-[11px] font-mono text-slate-500 whitespace-nowrap">
                Updated {formatUpdatedTimestamp(updatedAt)}
              </span>
            )}
          </div>

          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1.5">
                  Proxy Host / Static IP
                </label>
                <input
                  type="text"
                  value={proxyHost}
                  onChange={(e) => setProxyHost(e.target.value)}
                  placeholder="e.g., 103.21.58.10"
                  autoComplete="off"
                  className="w-full rounded-lg bg-[#070B14] border border-slate-700/80 px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/60"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1.5">
                  Proxy Port
                </label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  step={1}
                  value={proxyPort}
                  onChange={(e) => setProxyPort(e.target.value)}
                  placeholder="e.g., 50100"
                  autoComplete="off"
                  className="w-full rounded-lg bg-[#070B14] border border-slate-700/80 px-3 py-2 text-xs font-mono tabular-nums text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/60"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-300 mb-1.5">
                  Proxy Username
                </label>
                <input
                  type="text"
                  value={proxyUser}
                  onChange={(e) => setProxyUser(e.target.value)}
                  placeholder="Proxy username"
                  autoComplete="off"
                  className="w-full rounded-lg bg-[#070B14] border border-slate-700/80 px-3 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/60"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[11px] font-medium text-slate-300">
                    Proxy Password
                  </label>
                  {hasPassword && (
                    <span className="text-[10px] font-mono text-emerald-400">Saved</span>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    value={proxyPass}
                    onChange={(e) => setProxyPass(e.target.value)}
                    placeholder={hasPassword ? '•••••••• (saved)' : 'Enter proxy password'}
                    autoComplete="new-password"
                    className="w-full rounded-lg bg-[#070B14] border border-slate-700/80 pl-3 pr-9 py-2 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((prev) => !prev)}
                    aria-label={showPass ? 'Hide proxy password' : 'Show proxy password'}
                    className="absolute inset-y-0 right-2 flex items-center text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    {showPass ? (
                      <EyeOff size={14} strokeWidth={PB_ICON_STROKE} />
                    ) : (
                      <Eye size={14} strokeWidth={PB_ICON_STROKE} />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Enable Static Proxy Toggle + Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                <button
                  type="button"
                  role="switch"
                  aria-checked={proxyEnabled}
                  onClick={() => setProxyEnabled((prev) => !prev)}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                    proxyEnabled
                      ? 'bg-emerald-600 border-emerald-500'
                      : 'bg-slate-800 border-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                      proxyEnabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
                <div>
                  <div className="text-xs font-medium text-white">Enable My Static Proxy</div>
                  <div className="text-[11px] text-slate-400">
                    Fail-closed: when enabled, SmartAPI orders only route via your static proxy and never fall back to the shared server IP.
                  </div>
                </div>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={saving || verifying}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  {saving ? (
                    <RefreshCw size={13} strokeWidth={PB_ICON_STROKE} className="animate-spin" />
                  ) : (
                    <Save size={13} strokeWidth={PB_ICON_STROKE} />
                  )}
                  <span>{saving ? 'Saving...' : 'Save My Proxy'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleTestVerifyIp}
                  disabled={verifying || saving}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-60 text-slate-100 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  {verifying ? (
                    <RefreshCw size={13} strokeWidth={PB_ICON_STROKE} className="animate-spin" />
                  ) : (
                    <ShieldCheck size={13} strokeWidth={PB_ICON_STROKE} />
                  )}
                  <span>{verifying ? 'Verifying IP...' : 'Test & Verify IP'}</span>
                </button>
              </div>
            </div>
          </form>

          {feedback && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                feedback.type === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                  : 'bg-rose-500/10 border-rose-500/35 text-rose-300'
              }`}
            >
              {feedback.text}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
