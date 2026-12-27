import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cloud,
  Copy,
  Edit3,
  Globe,
  History,
  Lock,
  Network,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  StaticIpHistoryRecord,
  StaticIpManagementOverview,
  StaticIpTrafficLight,
  StaticIpUpdateResponse,
} from '../../types/scanner';
import { authFetch, safeJsonResponse } from '../../utils/authClient';
import { formatDateTimeShort } from './AdminConsoleShared';

interface AdminStaticIpManagementPanelProps {
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

function validateIpv4Client(raw: string): { valid: boolean; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: false, error: 'Enter a Static External IPv4 address.' };
  const parts = trimmed.split('.');
  if (parts.length !== 4) {
    return {
      valid: false,
      error: 'Invalid IPv4 format. Use four dot-separated octets (e.g., 34.131.42.18).',
    };
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || (part.length > 1 && part.startsWith('0'))) {
      return { valid: false, error: `Invalid octet "${part}" (no leading zeros allowed).` };
    }
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return { valid: false, error: `Octet "${part}" must be between 0 and 255.` };
    }
    octets.push(n);
  }
  const [a, b] = octets;
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  ) {
    return {
      valid: false,
      error: `${trimmed} is a private or reserved IPv4 range. Enter a public Google Cloud Static External IPv4.`,
    };
  }
  return { valid: true, error: null };
}

const StatusSignalText: React.FC<{
  light: StaticIpTrafficLight;
  label: string;
}> = ({ light, label }) => {
  if (light === 'GREEN') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
        <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  if (light === 'YELLOW') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-400">
        <Clock size={14} className="shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-400">
      <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
};

export const AdminStaticIpManagementPanel: React.FC<AdminStaticIpManagementPanelProps> = ({
  onNotify,
}) => {
  const [overview, setOverview] = useState<StaticIpManagementOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [testing, setTesting] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [rollingBack, setRollingBack] = useState<boolean>(false);
  const [copiedIp, setCopiedIp] = useState<boolean>(false);

  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [newStaticIpInput, setNewStaticIpInput] = useState<string>('');
  const [changeReason, setChangeReason] = useState<string>('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const [showUpdateModal, setShowUpdateModal] = useState<boolean>(false);
  const [showRollbackModal, setShowRollbackModal] = useState<boolean>(false);
  const [rollbackReason, setRollbackReason] = useState<string>('');

  const [historyFilter, setHistoryFilter] = useState<'ALL' | 'UPDATES' | 'ROLLBACKS' | 'TESTS'>('ALL');
  const [historySearch, setHistorySearch] = useState<string>('');

  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'warning';
    text: string;
  } | null>(null);

  const emitFeedback = useCallback(
    (type: 'success' | 'error' | 'warning', text: string) => {
      setFeedback({ type, text });
      if (onNotify) {
        onNotify(type === 'success' ? 'success' : 'error', text);
      }
    },
    [onNotify]
  );

  const loadOverview = useCallback(async (forceRefresh = false) => {
    try {
      const url = forceRefresh
        ? '/api/admin/static-ip/overview?refresh=1'
        : '/api/admin/static-ip/overview';
      const res = await authFetch(url);
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to load Static Outbound IP Management status.');
      }
      setOverview(json.overview as StaticIpManagementOverview);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Unable to load Static Outbound IP Management overview.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview(false);
  }, [loadOverview]);

  const handleCopyIp = async (ip: string | null) => {
    if (!ip) return;
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIp(true);
      setTimeout(() => setCopiedIp(false), 1800);
    } catch {
      // Clipboard unavailable in restricted iframe
    }
  };

  const handleOpenEdit = () => {
    if (!overview?.isSuperAdmin) {
      emitFeedback('error', 'Only a Super Admin is authorized to update the Static Outbound IP.');
      return;
    }
    // Never pre-fill with an unverified dynamic IP; only pre-fill existing reserved Static IP if set
    setNewStaticIpInput(overview.currentStaticIp || '');
    setChangeReason('');
    setValidationError(null);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setValidationError(null);
    setChangeReason('');
  };

  const handleRequestSave = () => {
    const check = validateIpv4Client(newStaticIpInput);
    if (!check.valid) {
      setValidationError(check.error);
      return;
    }
    setValidationError(null);
    setShowUpdateModal(true);
  };

  const handleConfirmUpdate = async () => {
    const cleanIp = newStaticIpInput.trim();
    const check = validateIpv4Client(cleanIp);
    if (!check.valid) {
      setValidationError(check.error);
      setShowUpdateModal(false);
      return;
    }

    setSaving(true);
    setShowUpdateModal(false);
    try {
      const res = await authFetch('/api/admin/static-ip/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newStaticIp: cleanIp,
          reason: changeReason.trim() || undefined,
          explicitSuperAdminConfirmation: true,
        }),
      });
      const json = (await safeJsonResponse(res)) as StaticIpUpdateResponse & { error?: string };
      if (json?.overview) {
        setOverview(json.overview);
      }
      if (res.ok && json?.success) {
        setIsEditing(false);
        setChangeReason('');
        emitFeedback(
          json.status === 'SAVED_FIXED_PENDING_EGRESS' ? 'warning' : 'success',
          json.message || `Fixed Static Outbound IP saved permanently as ${cleanIp}.`
        );
      } else if (json?.rolledBack) {
        emitFeedback(
          'warning',
          json.message ||
            'New Static IP failed live outbound verification. Previous working IP was automatically restored.'
        );
      } else {
        emitFeedback(
          'error',
          json?.error || json?.message || 'Static Outbound IP update failed verification.'
        );
      }
    } catch (err: any) {
      emitFeedback('error', err?.message || 'Unable to update Static Outbound IP.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    try {
      const res = await authFetch('/api/admin/static-ip/test-connection', {
        method: 'POST',
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Connection test failed.');
      }
      const next = json.overview as StaticIpManagementOverview;
      setOverview(next);
      if (next.ipConfigLight === 'GREEN') {
        emitFeedback(
          'success',
          `Verified: Backend outbound IP (${next.actualOutgoingIp}) matches configured Static IP (${next.currentStaticIp}) and Angel One SmartAPI is ready.`
        );
      } else {
        emitFeedback(
          'warning',
          `Live outbound IP is ${next.actualOutgoingIp || 'unreachable'}; configured Static IP is ${next.currentStaticIp || 'not set'}. ${next.ipConfigStatusLabel}.`
        );
      }
    } catch (err: any) {
      emitFeedback('error', err?.message || 'Failed to test Static Outbound IP connection.');
    } finally {
      setTesting(false);
    }
  };

  const handleConfirmRollback = async () => {
    setRollingBack(true);
    setShowRollbackModal(false);
    try {
      const res = await authFetch('/api/admin/static-ip/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: rollbackReason.trim() || 'Super Admin manual rollback',
          explicitSuperAdminConfirmation: true,
        }),
      });
      const json = (await safeJsonResponse(res)) as StaticIpUpdateResponse & { error?: string };
      if (json?.overview) {
        setOverview(json.overview);
      }
      setRollbackReason('');
      if (res.ok && json?.success) {
        emitFeedback('success', json.message || 'Rolled back to previous working Static IP and verified.');
      } else {
        emitFeedback(
          'warning',
          json?.message || json?.error || 'Rollback completed with outbound verification warning.'
        );
      }
    } catch (err: any) {
      emitFeedback('error', err?.message || 'Unable to roll back Static Outbound IP.');
    } finally {
      setRollingBack(false);
    }
  };

  const filteredHistory = useMemo(() => {
    const items = overview?.history || [];
    const q = historySearch.trim().toLowerCase();
    return items.filter((row: StaticIpHistoryRecord) => {
      if (historyFilter === 'UPDATES' && row.actionType !== 'UPDATE_IP') return false;
      if (
        historyFilter === 'ROLLBACKS' &&
        row.actionType !== 'ROLLBACK_IP' &&
        row.actionType !== 'AUTO_ROLLBACK'
      ) {
        return false;
      }
      if (historyFilter === 'TESTS' && row.actionType !== 'TEST_CONNECTION') return false;
      if (!q) return true;
      return (
        String(row.previousIp || '').toLowerCase().includes(q) ||
        String(row.requestedIp || '').toLowerCase().includes(q) ||
        String(row.verifiedOutgoingIp || '').toLowerCase().includes(q) ||
        row.actorEmail.toLowerCase().includes(q) ||
        row.detail.toLowerCase().includes(q)
      );
    });
  }, [overview?.history, historyFilter, historySearch]);

  if (loading && !overview) {
    return (
      <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-8 flex items-center justify-center gap-3 text-sm text-slate-400">
        <RefreshCw size={16} className="animate-spin text-emerald-400" />
        <span>Loading Static Outbound IP Management console...</span>
      </div>
    );
  }

  const isSuperAdmin = Boolean(overview?.isSuperAdmin);
  const busy = saving || testing || rollingBack || Boolean(overview?.updateInProgress);

  return (
    <div className="space-y-6">
      {/* Header & Action Bar */}
      <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span>Google Cloud Run</span>
              <span aria-hidden="true">·</span>
              <span>Cloud NAT (MANUAL_ONLY)</span>
              <span aria-hidden="true">·</span>
              <span>Angel One SmartAPI Egress</span>
            </div>
            <h2 className="text-xl font-semibold tracking-tight text-white">
              Static Outbound IP Management
            </h2>
            <p className="text-xs text-slate-400 max-w-2xl">
              Manually update, verify, and roll back the reserved Google Cloud Static External IPv4
              used for all Angel One SmartAPI login, market data, and order execution requests.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={busy}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 border border-slate-700 text-slate-100 hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw size={14} className={testing ? 'animate-spin text-emerald-400' : 'text-emerald-400'} />
              <span>{testing ? 'Testing...' : 'Test Connection'}</span>
            </button>

            <button
              type="button"
              onClick={handleOpenEdit}
              disabled={busy || !isSuperAdmin}
              title={
                isSuperAdmin
                  ? 'Manually update and verify the permanently reserved Static External IPv4'
                  : 'Super Admin role required'
              }
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <Edit3 size={14} />
              <span>Update Static IP</span>
            </button>

            <button
              type="button"
              onClick={() => setShowRollbackModal(true)}
              disabled={busy || !isSuperAdmin || !overview?.canRollback}
              title={
                !isSuperAdmin
                  ? 'Super Admin role required'
                  : overview?.rollbackTargetIp
                  ? `Restore previous working IP (${overview.rollbackTargetIp})`
                  : 'No previous working IP available for rollback'
              }
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-500/15 border border-amber-500/35 text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              <RotateCcw size={14} />
              <span>Rollback IP</span>
            </button>
          </div>
        </div>

        {/* Strict Static IP Protection Alert (No Automatic / Dynamic IP Fallback) */}
        {overview?.actualOutgoingIp && overview.actualOutgoingIp !== overview.currentStaticIp && (
          <div className="mt-4 rounded-xl bg-amber-500/10 border border-amber-500/30 p-4 flex items-start gap-2.5 text-xs text-amber-200">
            <ShieldAlert size={16} className="text-amber-400 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              <span className="font-semibold text-white">Static IP Verification Required:</span>{' '}
              Current backend egress IP{' '}
              <span className="font-mono text-amber-300 font-bold">{overview.actualOutgoingIp}</span>{' '}
              does not match a verified reserved Static Outbound IP ({overview.currentStaticIp || 'not configured'}).
              Dynamic IP fallback is permanently disabled — new Live orders are safely blocked while existing position
              monitoring and risk management remain active. Click <strong className="text-white">Update Static IP</strong>{' '}
              after confirming your reserved Google Cloud Cloud NAT Static IPv4.
            </div>
          </div>
        )}

        {/* Super Admin Authorization Notice */}
        {!isSuperAdmin && (
          <div className="mt-4 pt-4 border-t border-slate-800/80 flex items-center gap-2 text-xs text-amber-300">
            <Lock size={14} className="shrink-0" />
            <span>
              Read-only view: Only a verified Super Admin can edit, replace, or roll back the
              Google Cloud Static Outbound IP.
            </span>
          </div>
        )}

        {/* Operation Feedback Banner */}
        {feedback && (
          <div
            className={`mt-4 rounded-lg px-4 py-3 border text-xs font-medium flex items-start justify-between gap-3 ${
              feedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                : feedback.type === 'warning'
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
            }`}
          >
            <div className="flex items-start gap-2 min-w-0">
              {feedback.type === 'success' ? (
                <CheckCircle2 size={15} className="text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle
                  size={15}
                  className={
                    feedback.type === 'warning'
                      ? 'text-amber-400 shrink-0 mt-0.5'
                      : 'text-rose-400 shrink-0 mt-0.5'
                  }
                />
              )}
              <span className="break-words leading-relaxed">{feedback.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss message"
              className="p-1 rounded hover:bg-white/10 text-slate-300 hover:text-white shrink-0 cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Inline Super Admin IP Editor Panel */}
      {isEditing && isSuperAdmin && (
        <div className="bg-[#0E172B] border border-emerald-500/40 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-white">
                Update Reserved Static External IPv4
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Enter the Google Cloud reserved Static External IPv4 address. Saving validates IPv4
                format, triggers authorized Cloud NAT infrastructure sync (when connected), and
                verifies live outbound egress before committing. If verification fails, your
                previous working IP is restored automatically.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCancelEdit}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Close IP editor"
            >
              <X size={16} />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="pb-new-static-ip"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                New Static External IPv4 Address
              </label>
              <input
                id="pb-new-static-ip"
                type="text"
                inputMode="decimal"
                placeholder="e.g. 34.131.42.18"
                value={newStaticIpInput}
                onChange={(e) => {
                  setNewStaticIpInput(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#070D1A] border border-slate-700 text-sm font-mono tabular-nums text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
              />
              {validationError && (
                <p className="mt-1.5 text-xs text-rose-400">{validationError}</p>
              )}
              {overview?.actualOutgoingIp && (
                <p className="mt-1.5 text-[11px] text-slate-400 font-mono tabular-nums">
                  Current live backend egress IP: {overview.actualOutgoingIp}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="pb-ip-change-reason"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Change Reason / Audit Note (Optional)
              </label>
              <input
                id="pb-ip-change-reason"
                type="text"
                maxLength={200}
                placeholder="e.g. Migrated Cloud NAT static IP in asia-south1 (Mumbai)"
                value={changeReason}
                onChange={(e) => setChangeReason(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#070D1A] border border-slate-700 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
            <div className="text-xs text-slate-400">
              Active trading sessions will not be interrupted during validation.
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleCancelEdit}
                disabled={saving}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRequestSave}
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                <Save size={14} />
                <span>{saving ? 'Updating & Verifying...' : 'Save Changes'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top Static IP Status Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* 1. Current Static Outbound IP */}
        <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Current Static Outbound IP</span>
            <Globe size={14} className="text-slate-500" />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-lg font-semibold font-mono tabular-nums text-white truncate">
              {overview?.currentStaticIp || 'Not configured'}
            </span>
            {overview?.currentStaticIp && (
              <button
                type="button"
                onClick={() => handleCopyIp(overview.currentStaticIp)}
                className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
                title="Copy Current Static Outbound IP"
                aria-label="Copy Current Static Outbound IP"
              >
                {copiedIp ? <CheckCircle2 size={14} className="text-emerald-400" /> : <Copy size={14} />}
              </button>
            )}
          </div>
          <div className="text-[11px] text-slate-400 font-mono tabular-nums">
            Live egress: {overview?.actualOutgoingIp || 'Probing...'}
            {overview?.probeSource ? ` · ${overview.probeSource}` : ''}
          </div>
          {overview?.currentStaticIp && (
            <div className="inline-flex items-center gap-1 text-[11px] text-emerald-400/90 font-medium">
              <Lock size={11} className="shrink-0" />
              <span>Fixed permanently until manually changed</span>
            </div>
          )}
        </div>

        {/* 2. IP Verification Status */}
        <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>IP Verification Status</span>
            <ShieldCheck size={14} className="text-slate-500" />
          </div>
          <div className="pt-0.5">
            <StatusSignalText
              light={overview?.ipConfigLight || 'YELLOW'}
              label={overview?.ipConfigStatusLabel || 'Checking status'}
            />
          </div>
          <div className="text-[11px] text-slate-400">
            {overview?.liveOrdersBlocked
              ? 'New Live orders blocked fail-closed; position monitoring active'
              : 'Exact static IPv4 verified for live Angel One order routing'}
          </div>
        </div>

        {/* 3. Cloud NAT Connection Status */}
        <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Cloud NAT Connection Status</span>
            <Cloud size={14} className="text-slate-500" />
          </div>
          <div className="pt-0.5">
            <StatusSignalText
              light={overview?.cloudNatStatus.cloudNatLight || 'YELLOW'}
              label={overview?.cloudNatStatus.cloudNatStatusLabel || 'Pending check'}
            />
          </div>
          <div className="text-[11px] text-slate-400 font-mono truncate">
            {overview?.cloudNatStatus.routingMode || 'UNCONFIGURED'} ·{' '}
            {overview?.cloudNatStatus.cloudNatAllocationMode || 'UNCONFIGURED'}
          </div>
        </div>

        {/* 4. Last Verified Time */}
        <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Last Verified Time</span>
            <Clock size={14} className="text-slate-500" />
          </div>
          <div className="text-sm font-semibold font-mono tabular-nums text-white">
            {formatDateTimeShort(overview?.lastVerificationAt)}
          </div>
          <div className="text-[11px] text-slate-400 truncate">
            {overview?.lastIpUpdateBy
              ? `Last IP update by ${overview.lastIpUpdateBy}`
              : overview?.previousStaticIp
              ? `Previous IP: ${overview.previousStaticIp}`
              : 'Permanent reserved IP policy active'}
          </div>
        </div>
      </div>

      {/* Infrastructure & Connectivity Row: Cloud NAT | Backend Connection | Angel One API */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* 4. Cloud NAT Status */}
        <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Cloud NAT Status</h3>
            <Cloud size={15} className="text-slate-400" />
          </div>
          <StatusSignalText
            light={overview?.cloudNatStatus.cloudNatLight || 'YELLOW'}
            label={overview?.cloudNatStatus.cloudNatStatusLabel || 'Pending check'}
          />
          <dl className="grid grid-cols-2 gap-y-2 gap-x-3 pt-2 border-t border-slate-800/80 text-xs">
            <div>
              <dt className="text-slate-500">Cloud Run</dt>
              <dd className="text-slate-200 font-mono truncate">
                {overview?.cloudNatStatus.cloudRunService || 'Local / External'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Region</dt>
              <dd className="text-slate-200 font-mono">
                {overview?.cloudNatStatus.region || 'asia-south1'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">VPC Egress</dt>
              <dd className="text-slate-200 font-mono truncate">
                {overview?.cloudNatStatus.routingMode || 'UNCONFIGURED'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">NAT Allocation</dt>
              <dd className="text-slate-200 font-mono">
                {overview?.cloudNatStatus.cloudNatAllocationMode || 'UNCONFIGURED'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Cloud Router</dt>
              <dd className="text-slate-200 font-mono truncate">
                {overview?.cloudNatStatus.cloudRouterName || 'Not bound'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Cloud NAT</dt>
              <dd className="text-slate-200 font-mono truncate">
                {overview?.cloudNatStatus.cloudNatName || 'Not bound'}
              </dd>
            </div>
          </dl>
          <p className="text-[11px] text-slate-400 leading-relaxed pt-1">
            {overview?.cloudNatStatus.infraCheckNote}
          </p>
        </div>

        {/* 5. Backend Connection Status */}
        <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Backend Connection Status</h3>
            <Server size={15} className="text-slate-400" />
          </div>
          <StatusSignalText
            light={overview?.backendConnectionLight || 'YELLOW'}
            label={overview?.backendConnectionLabel || 'Checking backend egress'}
          />
          <dl className="space-y-2 pt-2 border-t border-slate-800/80 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500">Verified Outbound Probe</dt>
              <dd className="text-slate-200 font-mono tabular-nums">
                {overview?.actualOutgoingIp || '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500">Probe Host</dt>
              <dd className="text-slate-200 font-mono">
                {overview?.probeSource || 'api.ipify.org / icanhazip.com'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500">Config Source</dt>
              <dd className="text-slate-200 font-mono">{overview?.ipSource || 'UNCONFIGURED'}</dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500">Last Verified</dt>
              <dd className="text-slate-200 font-mono tabular-nums">
                {formatDateTimeShort(overview?.lastVerificationAt)}
              </dd>
            </div>
          </dl>
          {overview?.ipMismatchErrorDetails && (
            <p className="text-[11px] text-rose-300 leading-relaxed pt-1">
              {overview.ipMismatchErrorDetails}
            </p>
          )}
        </div>

        {/* 6. Angel One API Connectivity Status */}
        <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Angel One API Connectivity</h3>
            <Network size={15} className="text-slate-400" />
          </div>
          <StatusSignalText
            light={overview?.angelApiLight || 'YELLOW'}
            label={overview?.angelApiStatusLabel || 'Checking SmartAPI'}
          />
          <dl className="space-y-2 pt-2 border-t border-slate-800/80 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500">SmartAPI Edge</dt>
              <dd className="text-slate-200 font-mono">
                {overview?.angelApiReachable ? 'apiconnect.angelone.in (OK)' : 'Unverified'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500">Edge Latency</dt>
              <dd className="text-slate-200 font-mono tabular-nums">
                {overview?.angelApiLatencyMs != null ? `${overview.angelApiLatencyMs} ms` : '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500">Broker Session</dt>
              <dd className="text-slate-200 font-mono">
                {overview?.angelApiAuthenticated ? 'Authenticated' : 'Not signed in'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-slate-500">Protected Flows</dt>
              <dd className="text-slate-300 text-right">
                Login · Market Data · Place / Modify / Cancel · Positions
              </dd>
            </div>
          </dl>
          <p className="text-[11px] text-slate-400 leading-relaxed pt-1">
            All Angel One SmartAPI calls route through the verified server outbound IP. Credentials
            and GCP keys remain strictly server-side.
          </p>
        </div>
      </div>

      {/* IP Update History & Audit Log */}
      <div className="bg-[#0B1222] border border-slate-800/90 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2">
            <History size={16} className="text-slate-400" />
            <h3 className="text-sm font-semibold text-white">IP Update History</h3>
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              · {filteredHistory.length} records
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-0.5 rounded-lg bg-[#070D1A] border border-slate-800">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'UPDATES', label: 'Updates' },
                  { id: 'ROLLBACKS', label: 'Rollbacks' },
                  { id: 'TESTS', label: 'Tests' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setHistoryFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                    historyFilter === tab.id
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500"
              />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Filter IP or admin..."
                className="pl-8 pr-3 py-1.5 rounded-lg bg-[#070D1A] border border-slate-800 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-slate-600 w-44"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          {filteredHistory.length === 0 ? (
            <div className="px-6 py-10 text-center space-y-2">
              <p className="text-sm text-slate-300 font-medium">No Static IP audit records yet</p>
              <p className="text-xs text-slate-500">
                Run Test Connection or update the Static Outbound IP to record verifiable history.
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-800/80 text-slate-400 bg-[#080F1E]">
                  <th className="py-2.5 px-4 font-medium">Date &amp; Time</th>
                  <th className="py-2.5 px-4 font-medium">Action</th>
                  <th className="py-2.5 px-4 font-medium">Admin</th>
                  <th className="py-2.5 px-4 font-medium">IP Transition</th>
                  <th className="py-2.5 px-4 font-medium">Verified Egress</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredHistory.map((item) => {
                  const statusColor =
                    item.status === 'VERIFIED'
                      ? 'text-emerald-400'
                      : item.status === 'PENDING'
                      ? 'text-amber-400'
                      : 'text-rose-400';
                  return (
                    <tr key={item.id} className="hover:bg-slate-900/50 transition-colors">
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {formatDateTimeShort(item.createdAt)}
                      </td>
                      <td className="py-2.5 px-4 text-slate-200 font-medium whitespace-nowrap">
                        {item.actionType.replace(/_/g, ' ')}
                      </td>
                      <td className="py-2.5 px-4 text-slate-300 whitespace-nowrap">
                        <div>{item.actorEmail}</div>
                        <div className="text-[10px] text-slate-500">{item.actorRole}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {item.previousIp || '—'} → {item.requestedIp || '—'}
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {item.verifiedOutgoingIp || '—'}
                      </td>
                      <td className={`py-2.5 px-4 font-semibold whitespace-nowrap ${statusColor}`}>
                        {item.status.replace(/_/g, ' ')}
                      </td>
                      <td className="py-2.5 px-4 text-slate-400 max-w-md">
                        <div className="line-clamp-2">{item.detail}</div>
                        {item.reason && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Reason: {item.reason}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Confirmation Popup: Update Static Outbound IP */}
      {showUpdateModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pb-confirm-ip-update-title"
        >
          <div className="w-full max-w-lg rounded-xl bg-[#0D1629] border border-slate-700 p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShieldAlert size={20} className="text-amber-400 shrink-0" />
                <h3 id="pb-confirm-ip-update-title" className="text-base font-semibold text-white">
                  Confirm Static Outbound IP Update
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowUpdateModal(false)}
                className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
                aria-label="Close confirmation dialog"
              >
                <X size={16} />
              </button>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              You are about to update the Profit Bull backend Static Outbound IPv4 configuration and
              trigger an authorized Google Cloud NAT verification pass.
            </p>

            <div className="rounded-lg bg-[#080F1E] border border-slate-800 p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Current Static IP</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {overview?.currentStaticIp || 'Not configured'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">New Static IP</span>
                <span className="font-mono tabular-nums font-semibold text-emerald-400">
                  {newStaticIpInput.trim()}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Safety Guarantee</span>
                <span className="text-slate-200">Auto-rollback if live verification fails</span>
              </div>
            </div>

            <div className="text-[11px] text-slate-400 leading-relaxed">
              Make sure <span className="font-mono text-slate-200">{newStaticIpInput.trim()}</span>{' '}
              is reserved in Google Cloud and whitelisted in your Angel One SmartAPI portal. Profit
              Bull will not report success until actual live outbound traffic is verified on this
              IP.
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowUpdateModal(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmUpdate}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-500 cursor-pointer whitespace-nowrap"
              >
                <ShieldCheck size={14} />
                <span>Confirm &amp; Verify Update</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Popup: Rollback Static Outbound IP */}
      {showRollbackModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pb-confirm-ip-rollback-title"
        >
          <div className="w-full max-w-lg rounded-xl bg-[#0D1629] border border-slate-700 p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <RotateCcw size={18} className="text-amber-400 shrink-0" />
                <h3
                  id="pb-confirm-ip-rollback-title"
                  className="text-base font-semibold text-white"
                >
                  Confirm Rollback to Previous Static IP
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRollbackModal(false)}
                className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
                aria-label="Close rollback dialog"
              >
                <X size={16} />
              </button>
            </div>

            <div className="rounded-lg bg-[#080F1E] border border-slate-800 p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Current IP</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {overview?.currentStaticIp || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Restore Previous Working IP</span>
                <span className="font-mono tabular-nums font-semibold text-amber-300">
                  {overview?.rollbackTargetIp || '—'}
                </span>
              </div>
            </div>

            <div>
              <label
                htmlFor="pb-rollback-reason"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Rollback Reason (Optional)
              </label>
              <input
                id="pb-rollback-reason"
                type="text"
                maxLength={200}
                value={rollbackReason}
                onChange={(e) => setRollbackReason(e.target.value)}
                placeholder="e.g. Restoring verified SmartAPI whitelisted IP"
                className="w-full px-3.5 py-2 rounded-lg bg-[#070D1A] border border-slate-700 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowRollbackModal(false)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-slate-900 border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRollback}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-500 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw size={14} />
                <span>Confirm Rollback</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
