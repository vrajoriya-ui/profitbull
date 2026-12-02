import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  FileText,
  Globe,
  Lock,
  OctagonAlert,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  TrendingUp,
  Unlock,
  XCircle,
} from 'lucide-react';
import { AdminFOMonitorOverview } from '../types/scanner';
import { authFetch, safeJsonResponse } from '../utils/authClient';

export const AdminFOMonitorTab: React.FC = () => {
  const [overview, setOverview] = useState<AdminFOMonitorOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Global Strategy Config state (Section 7 Admin Controls)
  const [isAutoEnabled, setIsAutoEnabled] = useState<boolean>(true);
  const [scannerEnabled, setScannerEnabled] = useState<boolean>(true);
  const [executionMode, setExecutionMode] = useState<'PAPER_TRADING' | 'BROKER_LIVE'>('PAPER_TRADING');
  const [niftyEnabled, setNiftyEnabled] = useState<boolean>(true);
  const [bankNiftyEnabled, setBankNiftyEnabled] = useState<boolean>(true);
  const [foStocksEnabled, setFoStocksEnabled] = useState<boolean>(true);
  const [commodityEnabled, setCommodityEnabled] = useState<boolean>(true);
  const [riskRewardRatio, setRiskRewardRatio] = useState<number>(2.0);
  const [fixedLots, setFixedLots] = useState<number>(1);
  const [riskAmountPerTradeInr, setRiskAmountPerTradeInr] = useState<number>(1500);
  const [stopLossPct, setStopLossPct] = useState<number>(15);
  const [dailyLossLimitInr, setDailyLossLimitInr] = useState<number>(5000);
  const [maxNormalTrades, setMaxNormalTrades] = useState<number>(2);
  const [maxOpenPositions, setMaxOpenPositions] = useState<number>(2);
  const [noRecoveryAveraging, setNoRecoveryAveraging] = useState<boolean>(true);
  const [squareOffTime, setSquareOffTime] = useState<string>('15:15');
  const [trailingSlEnabled, setTrailingSlEnabled] = useState<boolean>(false);

  const [savingConfig, setSavingConfig] = useState<boolean>(false);
  const [exportingDailyReport, setExportingDailyReport] = useState<boolean>(false);
  const [confirmEmergencyStop, setConfirmEmergencyStop] = useState<boolean>(false);
  const [emergencyBusy, setEmergencyBusy] = useState<boolean>(false);
  const [runningVerification, setRunningVerification] = useState<boolean>(false);
  const [verifyingStaticIp, setVerifyingStaticIp] = useState<boolean>(false);
  const [runningAutoRecovery, setRunningAutoRecovery] = useState<boolean>(false);
  const [approvingDynamicIp, setApprovingDynamicIp] = useState<boolean>(false);
  const [refreshingReport, setRefreshingReport] = useState<boolean>(false);
  const [copiedReportJson, setCopiedReportJson] = useState<boolean>(false);
  const [reservedIpInput, setReservedIpInput] = useState<string>('');
  const [confirmReservedIpLock, setConfirmReservedIpLock] = useState<boolean>(false);
  const [savingReservedIp, setSavingReservedIp] = useState<boolean>(false);
  const [connectivityLogTab, setConnectivityLogTab] = useState<'IP_HISTORY' | 'API_ERRORS' | 'AUDIT'>('AUDIT');
  const [staticProxyUrlInput, setStaticProxyUrlInput] = useState<string>('');
  const [savingStaticProxy, setSavingStaticProxy] = useState<boolean>(false);
  const [showCloudNatGuide, setShowCloudNatGuide] = useState<boolean>(false);
  const [copiedNatCmd, setCopiedNatCmd] = useState<boolean>(false);
  const [copiedApprovedIp, setCopiedApprovedIp] = useState<string | null>(null);
  const inFlightRef = useRef<boolean>(false);

  const syncFormFromConfig = useCallback((c: AdminFOMonitorOverview['config']) => {
    setIsAutoEnabled(c.isAutoEnabled);
    setScannerEnabled(c.scannerEnabled !== false);
    setExecutionMode(c.executionMode);
    setNiftyEnabled(c.instruments.NIFTY);
    setBankNiftyEnabled(c.instruments.BANKNIFTY);
    setFoStocksEnabled(c.instruments.FO_STOCKS);
    setCommodityEnabled(c.instruments.COMMODITY !== false);
    setRiskRewardRatio(Math.max(2, c.riskRewardRatio || 2));
    setFixedLots(c.fixedLots);
    setRiskAmountPerTradeInr(c.riskAmountPerTradeInr || 1500);
    setStopLossPct(c.stopLossPct);
    setDailyLossLimitInr(c.dailyLossLimitInr);
    setMaxNormalTrades(c.maxNormalTrades);
    setMaxOpenPositions(c.maxOpenPositions || 2);
    setNoRecoveryAveraging(c.noRecoveryAveraging !== false);
    setSquareOffTime(c.squareOffTime);
    setTrailingSlEnabled(c.trailingSlEnabled);
  }, []);

  const loadOverview = useCallback(
    async (syncForm: boolean = false) => {
      if (inFlightRef.current && !syncForm) return;
      inFlightRef.current = true;
      try {
        const res = await authFetch(`/api/admin/fo/overview?_ts=${Date.now()}`, { cache: 'no-store' });
        const json = await safeJsonResponse(res);
        if (res.ok && json?.overview) {
          setOverview(json.overview);
          if (syncForm) {
            syncFormFromConfig(json.overview.config);
          }
        }
      } catch (err: any) {
        setBanner({ type: 'error', text: err?.message || 'Unable to load F&O monitor overview.' });
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    },
    [syncFormFromConfig]
  );

  useEffect(() => {
    loadOverview(true);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) {
        loadOverview(false);
      }
    }, 20_000);
    return () => clearInterval(interval);
  }, [loadOverview]);

  const handleExportDailyReport = async () => {
    setExportingDailyReport(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/performance/export?period=DAILY');
      if (!res.ok) {
        const errJson = await safeJsonResponse(res);
        throw new Error(errJson?.error || 'Failed to export daily report.');
      }
      const csv = await res.text();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `profit_bull_admin_daily_report_${overview?.tradingDate || new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setBanner({ type: 'success', text: 'Daily F&O performance report exported successfully.' });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to export daily report.' });
    } finally {
      setExportingDailyReport(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    setBanner(null);
    const enforcedRR = Math.max(2, Number(riskRewardRatio) || 2);
    try {
      const res = await authFetch('/api/admin/fo/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          isAutoEnabled,
          scannerEnabled,
          executionMode,
          instruments: {
            NIFTY: niftyEnabled,
            BANKNIFTY: bankNiftyEnabled,
            FO_STOCKS: foStocksEnabled,
            COMMODITY: commodityEnabled,
          },
          riskRewardRatio: enforcedRR,
          fixedLots,
          riskAmountPerTradeInr,
          stopLossPct,
          targetPct: Number((stopLossPct * enforcedRR).toFixed(2)),
          dailyLossLimitInr,
          maxNormalTrades,
          maxRecoveryTrades: noRecoveryAveraging ? 0 : 2,
          maxOpenPositions,
          noRecoveryAveraging,
          squareOffTime,
          trailingSlEnabled,
        }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to save strategy settings.');
      }
      if (json.overview) {
        setOverview(json.overview);
        syncFormFromConfig(json.overview.config);
      }
      setBanner({
        type: 'success',
        text: `Strategy saved: ${executionMode} · Auto ${isAutoEnabled ? 'ON' : 'OFF'} · Scanner ${scannerEnabled ? 'ON' : 'OFF'} · Risk ₹${riskAmountPerTradeInr.toLocaleString('en-IN')}/trade · Max ${maxNormalTrades} trades/day · Max ${maxOpenPositions} open · 1:${enforcedRR} R:R.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Error saving settings.' });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleEmergencyStopAll = async () => {
    setEmergencyBusy(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/fo/emergency-stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Emergency stop failed.');
      }
      setConfirmEmergencyStop(false);
      if (json.overview) {
        setOverview(json.overview);
        syncFormFromConfig(json.overview.config);
      }
      const r = json.result;
      setBanner({
        type: 'success',
        text: `EMERGENCY STOP ACTIVATED: Auto Trading & Scanner halted. Squared off ${r?.closedPositionsCount ?? 0} open position(s) and cancelled ${r?.cancelledPendingCount ?? 0} pending order(s).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Emergency stop request failed.' });
    } finally {
      setEmergencyBusy(false);
    }
  };

  const handleClearEmergencyStop = async () => {
    setEmergencyBusy(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/fo/resume-after-stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Failed to clear Emergency Stop.');
      }
      if (json.overview) {
        setOverview(json.overview);
        syncFormFromConfig(json.overview.config);
      }
      setBanner({
        type: 'success',
        text: 'Emergency Stop cleared. Scanner re-enabled while Auto Trading remains OFF until you explicitly turn it ON.',
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to clear Emergency Stop.' });
    } finally {
      setEmergencyBusy(false);
    }
  };

  const handleRunVerificationSuite = async () => {
    setRunningVerification(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/fo/run-verification-suite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Verification suite failed.');
      }
      if (json.overview) {
        setOverview(json.overview);
      }
      const passedCount = (json.preLiveTesting?.checks || []).filter((c: any) => c.passed).length;
      const totalCount = (json.preLiveTesting?.checks || []).length || 6;
      setBanner({
        type: json.preLiveTesting?.allPassed ? 'success' : 'error',
        text: json.preLiveTesting?.allPassed
          ? `Pre-Live Verification Passed (${passedCount}/${totalCount}): Historical backtest, paper trading, CE/PE fills, partial/rejection/API guards, target/SL exits, daily risk limits & emergency stop verified.`
          : `Pre-Live Verification completed with ${passedCount}/${totalCount} checks passed. Review failed items below before enabling Live Trading.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to run verification suite.' });
    } finally {
      setRunningVerification(false);
    }
  };

  const handleVerifyStaticIp = async () => {
    setVerifyingStaticIp(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/angel/deployment-report?refresh=1', {
        method: 'GET',
        cache: 'no-store',
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Static IP verification failed.');
      }
      if (json.overview) {
        setOverview(json.overview);
      }
      const conn = json.connectivity;
      const report = json.report;
      if (report?.verified) {
        setBanner({
          type: 'success',
          text: `Permanent Static IP Verified: Live backend egress IP (${conn?.actualOutgoingIp}) matches reserved Google Cloud Static IPv4 (${conn?.reservedStaticIp}) via Cloud NAT (MANUAL_ONLY / ALL_TRAFFIC).`,
        });
      } else if (conn?.staticIpVerificationStatus === 'VERIFIED' && !conn?.liveOrdersBlocked) {
        setBanner({
          type: 'success',
          text: `Locked Static IP Matched (${conn?.actualOutgoingIp}). Complete Cloud NAT (MANUAL_ONLY + ALL_TRAFFIC) deployment metadata for full Cloud Run verification.`,
        });
      } else {
        setBanner({
          type: 'error',
          text:
            report?.blockReason ||
            conn?.ipMismatchErrorDetails ||
            `Static IP verification failed: active outbound IP (${conn?.actualOutgoingIp || 'unknown'}) does not match reserved Static IP (${conn?.reservedStaticIp || 'unset'}). Live orders remain BLOCKED.`,
        });
      }
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to verify Outbound Static IP.' });
    } finally {
      setVerifyingStaticIp(false);
    }
  };

  const handleSaveReservedStaticIp = async (clear = false) => {
    if (!clear) {
      const trimmed = reservedIpInput.trim();
      if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(trimmed)) {
        setBanner({ type: 'error', text: 'Enter a valid single Google Cloud reserved IPv4 address (e.g., 34.131.xx.xx).' });
        return;
      }
      if (!confirmReservedIpLock) {
        setBanner({ type: 'error', text: 'Check the explicit administrator confirmation box before locking the reserved Static IP.' });
        return;
      }
    }
    setSavingReservedIp(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/angel/static-ip-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          clear
            ? { clearFixedIps: true, explicitAdminAuthorization: true }
            : { reservedStaticIp: reservedIpInput.trim(), explicitAdminAuthorization: true }
        ),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Unable to update permanently reserved Static IP.');
      }
      if (json.overview) {
        setOverview(json.overview);
      }
      setReservedIpInput('');
      setConfirmReservedIpLock(false);
      const conn = json.connectivity;
      setBanner({
        type: conn?.liveOrdersBlocked ? 'error' : 'success',
        text: clear
          ? 'Reserved Static IP cleared by Admin. Live order placement is now BLOCKED fail-closed until a reserved static IP is configured and verified.'
          : conn?.liveOrdersBlocked
          ? `Reserved Static IP locked to ${conn?.reservedStaticIp}. Live backend egress (${conn?.actualOutgoingIp || 'unknown'}) does not match yet — live orders remain BLOCKED.`
          : `Reserved Static IP locked and verified on ${conn?.reservedStaticIp}.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to update reserved Static IP.' });
    } finally {
      setSavingReservedIp(false);
    }
  };

  const handleDownloadDeploymentReport = async () => {
    setRefreshingReport(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/angel/deployment-report?refresh=1', {
        method: 'GET',
        cache: 'no-store',
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success || !json?.report) {
        throw new Error(json?.error || 'Unable to generate deployment verification report.');
      }
      if (json.overview) {
        setOverview(json.overview);
      }
      const blob = new Blob([JSON.stringify(json.report, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `profit-bull-static-ip-report-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setBanner({
        type: json.report.verified ? 'success' : 'error',
        text: json.report.verified
          ? `Downloaded verified deployment report for reserved Static IP ${json.report.reservedStaticIp}.`
          : `Downloaded deployment report (Status: NOT VERIFIED — live orders remain blocked until Cloud NAT verification passes).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to download deployment report.' });
    } finally {
      setRefreshingReport(false);
    }
  };

  const handleRunAutoRecovery = async () => {
    setRunningAutoRecovery(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/angel/auto-recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'SmartAPI connectivity check failed.');
      }
      if (json.overview) {
        setOverview(json.overview);
      }
      const conn = json.connectivity;
      setBanner({
        type: !conn?.liveOrdersBlocked && conn?.autoReconnectStatus === 'RECOVERED' ? 'success' : 'error',
        text:
          conn?.lastAutoReconnectDetail ||
          conn?.ipMismatchErrorDetails ||
          `Connectivity check finished with status: ${conn?.autoReconnectStatus || 'IDLE'}.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to verify SmartAPI connectivity.' });
    } finally {
      setRunningAutoRecovery(false);
    }
  };

  const handleApproveDynamicIp = async () => {
    setApprovingDynamicIp(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/angel/approve-dynamic-ip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Unable to re-verify static IP & SmartAPI.');
      }
      if (json.overview) {
        setOverview(json.overview);
      }
      const conn = json.connectivity;
      const ok = !conn?.liveOrdersBlocked && conn?.autoReconnectStatus !== 'AWAITING_IP_WHITELIST';
      setBanner({
        type: ok ? 'success' : 'error',
        text: ok
          ? `Verified reserved Static IP ${conn?.reservedStaticIp || conn?.actualOutgoingIp || ''} and SmartAPI connectivity.`
          : conn?.lastAutoReconnectDetail ||
            conn?.ipMismatchErrorDetails ||
            'Static IP verification failed — live orders remain strictly blocked.',
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Failed to re-verify static IP.' });
    } finally {
      setApprovingDynamicIp(false);
    }
  };

  const handleSaveStaticProxy = async (clearProxy = false) => {
    setSavingStaticProxy(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/angel/static-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(clearProxy ? { clearProxy: true } : { proxyUrl: staticProxyUrlInput.trim() }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Unable to update Static Egress Proxy.');
      }
      if (json.overview) {
        setOverview(json.overview);
      }
      if (!clearProxy) {
        setStaticProxyUrlInput('');
      }
      const conn = json.connectivity;
      setBanner({
        type: 'success',
        text: clearProxy
          ? `Static Egress Proxy removed. Using direct live outbound IP: ${conn?.actualOutgoingIp || 'Detecting...'}.`
          : `Static Egress Proxy connected with outbound IP ${conn?.actualOutgoingIp} (${conn?.staticProxyMasked || 'active'}). Live Angel One order routing is enabled.`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Unable to configure Static Egress Proxy.' });
    } finally {
      setSavingStaticProxy(false);
    }
  };

  const handleAdminAction = async (
    action: 'FORCE_SQUARE_OFF' | 'VERIFY_BROKER' | 'UNLOCK_DAY' | 'RESOLVE_ALERT',
    target: { subscriberId?: string; alertId?: string },
    label: string
  ) => {
    const key = `${action}-${target.subscriberId || target.alertId}`;
    setBusyKey(key);
    setBanner(null);
    try {
      const res = await authFetch('/api/admin/fo/subscriber-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...target }),
      });
      const json = await safeJsonResponse(res);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Action failed');
      }
      if (json.overview) setOverview(json.overview);
      setBanner({ type: 'success', text: label });
    } catch (err: any) {
      setBanner({ type: 'error', text: err?.message || 'Action failed.' });
    } finally {
      setBusyKey(null);
    }
  };

  if (loading && !overview) {
    return (
      <div className="p-8 text-center text-xs text-slate-400">
        Loading Live F&amp;O Risk &amp; Subscriber Monitor...
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="p-6 text-center space-y-3">
        <div className="text-xs text-rose-300">
          {banner?.text || 'Unable to load Live F&O Risk & Subscriber Monitor.'}
        </div>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setBanner(null);
            loadOverview(true);
          }}
          className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw size={12} />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const isEmergencyActive = Boolean(overview.config.emergencyStopActive);
  const preLive = overview.preLiveTesting;
  const executionLogs = overview.orderExecutionLogs || [];

  return (
    <div className="p-5 space-y-6">
      {banner && (
        <div
          className={`px-4 py-2.5 rounded-xl border text-xs flex items-center gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
              : 'bg-rose-950/45 border-rose-500/40 text-rose-200'
          }`}
        >
          <ShieldCheck size={14} className="shrink-0" />
          <span>{banner.text}</span>
        </div>
      )}

      {/* Active Emergency STOP ALL TRADING Lock Banner */}
      {isEmergencyActive && (
        <div className="rounded-xl bg-rose-950/75 border border-rose-500 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-rose-100">
            <OctagonAlert size={18} className="text-rose-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-white uppercase tracking-wide">
                Emergency STOP ALL TRADING Active
              </div>
              <div className="text-rose-200 mt-0.5">
                All automated order placement and F&amp;O scanning are halted across every account
                {overview.config.emergencyStoppedBy ? ` by ${overview.config.emergencyStoppedBy}` : ''}
                {overview.config.emergencyStoppedAt
                  ? ` (${new Date(overview.config.emergencyStoppedAt).toLocaleTimeString('en-IN')})`
                  : ''}
                .
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClearEmergencyStop}
            disabled={emergencyBusy}
            className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-white hover:bg-slate-200 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Unlock size={13} />
            <span>{emergencyBusy ? 'Clearing...' : 'Clear Emergency Stop'}</span>
          </button>
        </div>
      )}

      {/* Dedicated Section 7: ANGEL ONE SMARTAPI — PERMANENT STATIC OUTBOUND IP & DEPLOYMENT REPORT */}
      {(() => {
        const conn = overview.angelConnectivityStatus;
        const report = conn?.deploymentReport;
        const ipStatus = conn?.staticIpVerificationStatus || 'PENDING';
        const isFullyVerifiedCloudNat = Boolean(report?.verified);
        const isIpVerified = ipStatus === 'VERIFIED' && !conn?.liveOrdersBlocked;
        const isMismatch = ipStatus === 'MISMATCH' || Boolean(conn?.liveOrdersBlocked);
        const statusColor = isFullyVerifiedCloudNat
          ? 'text-emerald-400'
          : isIpVerified
          ? 'text-amber-300'
          : isMismatch
          ? 'text-rose-400'
          : 'text-amber-400';
        const statusLabel = isFullyVerifiedCloudNat
          ? 'Permanent Static IP Verified (Cloud NAT Active)'
          : isIpVerified
          ? 'IP Matched · Cloud NAT Metadata Pending'
          : isMismatch
          ? 'Not Verified — Live Orders Blocked'
          : 'Probing Outbound IP';
        const borderTone = isFullyVerifiedCloudNat
          ? 'border-emerald-500/40'
          : isIpVerified
          ? 'border-amber-500/40'
          : 'border-rose-500/50';
        const formatIst = (iso?: string | null) =>
          iso
            ? new Date(iso).toLocaleString('en-IN', {
                timeZone: 'Asia/Kolkata',
                hour12: true,
                day: '2-digit',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              }) + ' IST'
            : null;
        const lastApiConnectText =
          formatIst(conn?.lastSuccessfulApiConnectionAt) ||
          (conn?.apiConnectionStatus === 'CONNECTED' ? 'Active Session' : 'Not connected yet');
        const lastCheckedText = formatIst(conn?.lastIpVerificationAt) || 'Not checked yet';
        const lastOrderResp = conn?.lastOrderApiResponse;
        const lastOrderSummary =
          lastOrderResp?.received || lastOrderResp?.message
            ? `${lastOrderResp.status === true ? 'OK' : lastOrderResp.errorCode || 'REJECTED'}${
                lastOrderResp.orderId ? ` #${lastOrderResp.orderId}` : ''
              } — ${lastOrderResp.message || 'No detail'}`
            : 'No live order dispatched in this server session';
        const ipHistory = conn?.ipHistoryLog || [];
        const apiErrorLogs = conn?.apiErrorLogs || [];
        const auditLogs = conn?.ipVerificationAuditLog || [];
        const checks = report?.checks || [];
        const passedChecks = checks.filter((c) => c.passed).length;
        const targetRegion = report?.cloudRun.region || conn?.cloudRegion || 'asia-south2';

        return (
          <section
            aria-label="Angel One Permanent Static Outbound IP Status"
            className={`rounded-xl bg-[#080f1f] border ${borderTone} overflow-hidden`}
          >
            {/* Header Bar */}
            <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                <Globe size={15} className={statusColor} />
                <h3 className="font-display text-xs sm:text-sm font-bold tracking-wide text-white">
                  Angel One SmartAPI — Permanent Static Outbound IPv4
                </h3>
                <span className="text-slate-600" aria-hidden="true">·</span>
                <span className={`font-mono text-xs font-bold ${statusColor}`}>
                  {statusLabel}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadDeploymentReport}
                  disabled={refreshingReport || verifyingStaticIp}
                  className="min-h-[34px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
                >
                  <Download size={13} />
                  <span>{refreshingReport ? 'Exporting...' : 'Download Report'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleRunAutoRecovery}
                  disabled={runningAutoRecovery || verifyingStaticIp}
                  className="min-h-[34px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 text-cyan-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
                >
                  <Activity size={13} />
                  <span>{runningAutoRecovery ? 'Checking...' : 'Check SmartAPI Edge'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleVerifyStaticIp}
                  disabled={verifyingStaticIp || runningAutoRecovery}
                  className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw size={13} className={verifyingStaticIp ? 'animate-spin' : ''} />
                  <span>{verifyingStaticIp ? 'Verifying...' : 'Verify Static IP'}</span>
                </button>
              </div>
            </div>

            {/* Fail-Closed Static IP Verification Error Banner */}
            {conn?.liveOrdersBlocked && (
              <div className="mx-4 mt-4 p-3.5 rounded-lg bg-rose-950/60 border border-rose-500/55 text-xs text-rose-100 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <ShieldAlert size={16} className="text-rose-400 shrink-0 mt-0.5" />
                    <div className="space-y-1 min-w-0">
                      <div className="font-bold text-white">
                        Live Order Placement Blocked — Permanent Static IP Verification Failed
                      </div>
                      <div className="text-rose-200 leading-relaxed">
                        {report?.blockReason ||
                          conn.ipMismatchErrorDetails ||
                          'Backend outbound IP does not match a permanently reserved Google Cloud Static External IPv4. Profit Bull will not automatically switch to another IP.'}
                      </div>
                      <div className="font-mono text-[11px] text-amber-200 tabular-nums">
                        Reserved IP: {conn.reservedStaticIp || 'NOT CONFIGURED'} · Live Backend Egress:{' '}
                        {conn.actualOutgoingIp || 'UNVERIFIED'} · Auto-Switch: DISABLED
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <a
                      href="https://smartapi.angelbroking.com/apps"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[34px] px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <span>SmartAPI Portal</span>
                    </a>
                    {conn.reservedStaticIp && conn.actualOutgoingIp === conn.reservedStaticIp && (
                      <button
                        type="button"
                        onClick={handleApproveDynamicIp}
                        disabled={approvingDynamicIp}
                        className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <CheckCircle2 size={13} />
                        <span>{approvingDynamicIp ? 'Re-verifying...' : 'Re-verify & Reconnect'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 4-Column Summary Metrics Strip */}
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-[#060b16] border border-slate-800/80">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] text-slate-400">Reserved Static IPv4</div>
                  {conn?.reservedStaticIp && (
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(conn.reservedStaticIp!).catch(() => {});
                        setCopiedApprovedIp(conn.reservedStaticIp!);
                        setTimeout(() => setCopiedApprovedIp(null), 1800);
                      }}
                      className="text-[10px] font-semibold text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy size={10} />
                      <span>{copiedApprovedIp === conn.reservedStaticIp ? 'Copied' : 'Copy'}</span>
                    </button>
                  )}
                </div>
                <div
                  className={`font-mono font-bold mt-1 tabular-nums select-all ${
                    conn?.reservedStaticIp ? 'text-white' : 'text-rose-400'
                  }`}
                >
                  {conn?.reservedStaticIp || 'Not Configured'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 font-mono">
                  Source: {conn?.reservedStaticIpSource || 'UNCONFIGURED'} · Lock: Permanent
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#060b16] border border-slate-800/80">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] text-slate-400">Verified Live Outbound IP</div>
                  {conn?.actualOutgoingIp && (
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(conn.actualOutgoingIp!).catch(() => {});
                        setCopiedApprovedIp(conn.actualOutgoingIp!);
                        setTimeout(() => setCopiedApprovedIp(null), 1800);
                      }}
                      className="text-[10px] font-semibold text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy size={10} />
                      <span>{copiedApprovedIp === conn.actualOutgoingIp ? 'Copied' : 'Copy'}</span>
                    </button>
                  )}
                </div>
                <div
                  className={`font-mono font-bold mt-1 tabular-nums select-all ${
                    report?.ipExactMatch ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {conn?.actualOutgoingIp || 'Detecting...'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
                  {report?.ipExactMatch ? 'EXACT MATCH' : 'MISMATCH / SHARED POOL'} · {lastCheckedText}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#060b16] border border-slate-800/80">
                <div className="text-[11px] text-slate-400">Cloud NAT &amp; VPC Egress</div>
                <div
                  className={`font-mono font-bold mt-1 ${
                    report?.cloudNat.status === 'ACTIVE_MANUAL_STATIC_IP'
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }`}
                >
                  {report?.cloudNat.allocationMode === 'MANUAL_ONLY'
                    ? `MANUAL_ONLY · ${report.vpc.egressMode}`
                    : 'Not Attached Yet'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 truncate font-mono">
                  Region: {targetRegion} · {report?.vpc.network || 'No VPC'} / {report?.cloudNat.natName || 'No NAT'}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#060b16] border border-slate-800/80">
                <div className="text-[11px] text-slate-400">Angel One Order Gate</div>
                <div
                  className={`font-mono font-bold mt-1 ${
                    conn?.liveOrdersBlocked ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {conn?.liveOrdersBlocked ? 'LIVE ORDERS BLOCKED' : 'LIVE ORDERS ALLOWED'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                  SmartAPI: {conn?.apiConnectionStatus || 'DISCONNECTED'} · Last OK: {lastApiConnectText}
                </div>
              </div>
            </div>

            {/* Live Backend Deployment Verification Report */}
            <div className="mx-4 mb-4 rounded-lg bg-[#060b16] border border-slate-800/90 overflow-hidden">
              <div className="px-3.5 py-2.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <FileText size={14} className={isFullyVerifiedCloudNat ? 'text-emerald-400' : 'text-amber-400'} />
                  <span className="text-xs font-bold text-white">
                    Live Backend Deployment Verification Report
                  </span>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                    {passedChecks}/{checks.length} Checks Passing
                  </span>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span
                    className={`font-mono text-[11px] font-bold ${
                      isFullyVerifiedCloudNat ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {report?.verdict || 'NOT_VERIFIED_ORDERS_BLOCKED'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!report) return;
                    navigator.clipboard?.writeText(JSON.stringify(report, null, 2)).catch(() => {});
                    setCopiedReportJson(true);
                    setTimeout(() => setCopiedReportJson(false), 1800);
                  }}
                  className="text-[11px] font-semibold text-cyan-400 hover:text-cyan-300 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Copy size={11} />
                  <span>{copiedReportJson ? 'Copied JSON' : 'Copy Report JSON'}</span>
                </button>
              </div>

              <div className="divide-y divide-slate-800/60">
                {checks.map((chk) => (
                  <div
                    key={chk.key}
                    className="px-3.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-[11px]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {chk.passed ? (
                        <CheckCircle2 size={13} className="text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle size={13} className="text-rose-400 shrink-0" />
                      )}
                      <span className="font-semibold text-slate-200">{chk.label}</span>
                    </div>
                    <div className="flex items-center gap-2 sm:text-right">
                      <span className="text-slate-400 font-mono text-[10px] break-all">{chk.detail}</span>
                      <span
                        className={`font-mono text-[10px] font-bold shrink-0 ${
                          chk.passed ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {chk.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="px-3.5 py-2 border-t border-slate-800/80 bg-[#050914] flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                <span>
                  Cloud Run: {report?.cloudRun.serviceName || 'Local / Preview'} ({report?.cloudRun.revision || 'dev'}) · Last Order API: {lastOrderSummary}
                </span>
                <span>Server-Side Secrets Only · Zero Auto-IP Switching</span>
              </div>
            </div>

            {/* Explicit Admin Reserved Static IP Lock + Cloud NAT Provisioning Guide */}
            <div className="mx-4 mb-4 p-3.5 rounded-lg bg-[#060b16] border border-slate-800/90 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock size={14} className={conn?.reservedStaticIp ? 'text-emerald-400' : 'text-amber-400'} />
                  <span className="font-bold text-white">
                    Lock Single Reserved Google Cloud Static IPv4 (Explicit Admin Action Only)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCloudNatGuide((prev) => !prev)}
                  className="text-[11px] font-semibold text-cyan-400 hover:text-cyan-300 cursor-pointer whitespace-nowrap"
                >
                  {showCloudNatGuide ? 'Hide Terraform & gcloud Guide' : 'GCP Cloud NAT Guide (asia-south2)'}
                </button>
              </div>

              <p className="text-[11px] text-slate-400 leading-relaxed">
                In production Cloud Run deployments, <span className="font-mono text-slate-200">ANGEL_RESERVED_STATIC_IP</span> is injected automatically by Terraform or <span className="font-mono text-slate-200">infra/setup-cloud-nat.sh</span> so it persists across every redeploy, restart, and scaling event. You may also lock one reserved IPv4 explicitly below (never auto-switched).
              </p>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  autoComplete="off"
                  value={reservedIpInput}
                  onChange={(e) => setReservedIpInput(e.target.value)}
                  disabled={conn?.reservedStaticIpSource === 'ENV'}
                  placeholder={
                    conn?.reservedStaticIpSource === 'ENV'
                      ? `Locked via ENV: ${conn.reservedStaticIp}`
                      : 'Enter reserved GCP Static External IPv4 (e.g. 34.131.xx.xx)'
                  }
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0b1326] border border-slate-700 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 disabled:opacity-60"
                />
                <button
                  type="button"
                  disabled={
                    savingReservedIp ||
                    conn?.reservedStaticIpSource === 'ENV' ||
                    !reservedIpInput.trim() ||
                    !confirmReservedIpLock
                  }
                  onClick={() => handleSaveReservedStaticIp(false)}
                  className="px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Lock size={13} />
                  <span>{savingReservedIp ? 'Locking...' : 'Lock Reserved IP'}</span>
                </button>
                {conn?.reservedStaticIp && conn?.reservedStaticIpSource === 'ADMIN_DB' && (
                  <button
                    type="button"
                    disabled={savingReservedIp}
                    onClick={() => handleSaveReservedStaticIp(true)}
                    className="px-3 py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 font-semibold text-xs inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap disabled:opacity-50"
                  >
                    <Trash2 size={12} />
                    <span>Clear Lock</span>
                  </button>
                )}
              </div>

              {conn?.reservedStaticIpSource !== 'ENV' && (
                <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={confirmReservedIpLock}
                    onChange={(e) => setConfirmReservedIpLock(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-500"
                  />
                  <span>
                    I explicitly authorize locking this single permanent Google Cloud reserved IPv4 (live orders stay blocked until backend outbound IP matches).
                  </span>
                </label>
              )}

              {/* Optional Static Egress Proxy */}
              <div className="pt-2 border-t border-slate-800/80 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-300">
                    Optional Static Egress Proxy Fallback
                  </span>
                  {conn?.staticProxyConfigured && (
                    <span className="font-mono text-[10px] text-emerald-400">
                      Active: {conn.staticProxyMasked} ({conn.staticProxySource})
                    </span>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="password"
                    autoComplete="off"
                    value={staticProxyUrlInput}
                    onChange={(e) => setStaticProxyUrlInput(e.target.value)}
                    placeholder="http://username:password@your-static-proxy-host:8080"
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0b1326] border border-slate-700 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    disabled={savingStaticProxy || !staticProxyUrlInput.trim()}
                    onClick={() => handleSaveStaticProxy(false)}
                    className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-50 text-slate-200 font-semibold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Lock size={12} />
                    <span>{savingStaticProxy ? 'Verifying Proxy...' : 'Verify & Save Proxy'}</span>
                  </button>
                  {conn?.staticProxyConfigured && conn.staticProxySource === 'ADMIN_DB' && (
                    <button
                      type="button"
                      disabled={savingStaticProxy}
                      onClick={() => handleSaveStaticProxy(true)}
                      className="px-3 py-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      <Trash2 size={12} />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>

              {showCloudNatGuide && (() => {
                const natCmd = [
                  '# Option 1 — Automated gcloud Provisioning + Cloud Run Deploy + Verification (asia-south2 Delhi)',
                  'export PROJECT_ID="your-gcp-project-id"',
                  'export REGION="asia-south2"',
                  'export DEPLOY_VERIFY_TOKEN="$(openssl rand -hex 24)"',
                  'bash infra/setup-cloud-nat.sh',
                  '',
                  '# Option 2 — Terraform IaC (with prevent_destroy on the reserved Static IPv4)',
                  'cd infra/terraform && cp terraform.tfvars.example terraform.tfvars',
                  'terraform init && terraform apply',
                  'PROJECT_ID="your-gcp-project-id" REGION="asia-south2" DEPLOY_VERIFY_TOKEN="$DEPLOY_VERIFY_TOKEN" bash ../verify-static-ip.sh',
                ].join('\n');
                return (
                  <div className="p-3 rounded-lg bg-[#050914] border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-cyan-300">
                        Deploy Profit Bull on Cloud Run + Direct VPC Egress (ALL_TRAFFIC) + Cloud NAT (MANUAL_ONLY)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(natCmd).catch(() => {});
                          setCopiedNatCmd(true);
                          setTimeout(() => setCopiedNatCmd(false), 2000);
                        }}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Copy size={11} />
                        <span>{copiedNatCmd ? 'Copied' : 'Copy Commands'}</span>
                      </button>
                    </div>
                    <pre className="text-[10px] font-mono text-slate-300 overflow-x-auto whitespace-pre leading-relaxed">
                      {natCmd}
                    </pre>
                  </div>
                );
              })()}
            </div>

            {/* Tabbed Persistent Logs: Outbound IP History | API Error Logs | Order & IP Audit */}
            <div className="mx-4 mb-4 rounded-lg bg-[#060b16] border border-slate-800/90 overflow-hidden">
              <div className="px-3 py-2 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConnectivityLogTab('IP_HISTORY')}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                      connectivityLogTab === 'IP_HISTORY'
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Outbound IP History ({ipHistory.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setConnectivityLogTab('API_ERRORS')}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                      connectivityLogTab === 'API_ERRORS'
                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    API Error Logs ({apiErrorLogs.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setConnectivityLogTab('AUDIT')}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                      connectivityLogTab === 'AUDIT'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    IP &amp; Order Audit ({auditLogs.length})
                  </button>
                </div>
                <span className="text-[10px] font-mono text-slate-500">
                  Persisted in backend SQLite
                </span>
              </div>

              {connectivityLogTab === 'IP_HISTORY' && (
                ipHistory.length === 0 ? (
                  <div className="px-3 py-3 text-[11px] text-slate-500">
                    No outbound IP transitions logged yet. Click Verify Outbound IP to record current active IP.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-56">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-[#081022] text-[10px] text-slate-400 uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="px-3 py-1.5 font-semibold">Change Time (IST)</th>
                          <th className="px-3 py-1.5 font-semibold">Old IP → New IP</th>
                          <th className="px-3 py-1.5 font-semibold">Connection</th>
                          <th className="px-3 py-1.5 font-semibold">Approval / Recovery</th>
                          <th className="px-3 py-1.5 font-semibold">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {ipHistory.slice(0, 12).map((row) => (
                          <tr key={row.id} className="hover:bg-slate-900/40">
                            <td className="px-3 py-1.5 font-mono text-[10px] text-slate-400 whitespace-nowrap tabular-nums">
                              {formatIst(row.changedAt) || row.changedAt}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[10px] whitespace-nowrap tabular-nums">
                              <span className="text-slate-400">{row.oldIp || 'Initial'}</span>
                              <span className="text-slate-600 mx-1">→</span>
                              <span className="text-cyan-300 font-bold">{row.newIp}</span>
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[10px] font-bold whitespace-nowrap">
                              <span
                                className={
                                  row.connectionStatus === 'CONNECTED'
                                    ? 'text-emerald-400'
                                    : row.connectionStatus === 'AWAITING_WHITELIST' || row.connectionStatus === 'FAILED'
                                    ? 'text-rose-400'
                                    : 'text-amber-300'
                                }
                              >
                                {row.connectionStatus}
                              </span>
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[10px] text-slate-300 whitespace-nowrap">
                              {row.approvalStatus} · {row.recoveryStatus}
                            </td>
                            <td className="px-3 py-1.5 text-slate-300 max-w-md truncate" title={row.detail}>
                              {row.detail}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {connectivityLogTab === 'API_ERRORS' && (
                apiErrorLogs.length === 0 ? (
                  <div className="px-3 py-3 text-[11px] text-emerald-400/80">
                    No Angel One SmartAPI connectivity or IP errors recorded.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-56">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-[#081022] text-[10px] text-slate-400 uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="px-3 py-1.5 font-semibold">Time (IST)</th>
                          <th className="px-3 py-1.5 font-semibold">Operation</th>
                          <th className="px-3 py-1.5 font-semibold">Active IP</th>
                          <th className="px-3 py-1.5 font-semibold">Code</th>
                          <th className="px-3 py-1.5 font-semibold">Message</th>
                          <th className="px-3 py-1.5 font-semibold">Recovery Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {apiErrorLogs.slice(0, 12).map((errRow) => (
                          <tr key={errRow.id} className="hover:bg-slate-900/40">
                            <td className="px-3 py-1.5 font-mono text-[10px] text-slate-400 whitespace-nowrap tabular-nums">
                              {formatIst(errRow.timestamp) || errRow.timestamp}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[10px] text-slate-200 whitespace-nowrap">
                              {errRow.operation}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[10px] text-cyan-300 whitespace-nowrap tabular-nums">
                              {errRow.activeIp || 'N/A'}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[10px] font-bold text-rose-400 whitespace-nowrap">
                              {errRow.errorCode || 'ERROR'}
                            </td>
                            <td className="px-3 py-1.5 text-rose-200 max-w-sm truncate" title={errRow.message}>
                              {errRow.message}
                            </td>
                            <td className="px-3 py-1.5 font-mono text-[10px] text-amber-300 whitespace-nowrap">
                              {errRow.recoveryAction}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {connectivityLogTab === 'AUDIT' && (
                auditLogs.length === 0 ? (
                  <div className="px-3 py-3 text-[11px] text-slate-500">
                    No IP verification or order gate audit events recorded yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-56">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-[#081022] text-[10px] text-slate-400 uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="px-3 py-1.5 font-semibold">Time (IST)</th>
                          <th className="px-3 py-1.5 font-semibold">Event</th>
                          <th className="px-3 py-1.5 font-semibold">Active IP</th>
                          <th className="px-3 py-1.5 font-semibold">Gate Action</th>
                          <th className="px-3 py-1.5 font-semibold">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {auditLogs.slice(0, 12).map((entry) => {
                          const isBlocked = entry.actionTaken === 'BLOCKED' || !entry.matched;
                          return (
                            <tr key={entry.id} className="hover:bg-slate-900/40">
                              <td className="px-3 py-1.5 font-mono text-[10px] text-slate-400 whitespace-nowrap tabular-nums">
                                {formatIst(entry.timestamp) || entry.timestamp}
                              </td>
                              <td className="px-3 py-1.5 font-mono text-[10px] text-slate-200 whitespace-nowrap">
                                {entry.eventType}
                              </td>
                              <td
                                className={`px-3 py-1.5 font-mono text-[10px] font-bold whitespace-nowrap tabular-nums ${
                                  entry.matched ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {entry.activeIp || 'UNKNOWN'}
                              </td>
                              <td className="px-3 py-1.5 font-mono text-[10px] font-bold whitespace-nowrap">
                                <span className={isBlocked ? 'text-rose-400' : 'text-emerald-400'}>
                                  {entry.actionTaken}
                                </span>
                              </td>
                              <td className="px-3 py-1.5 text-slate-300 max-w-md truncate" title={entry.detail}>
                                {entry.detail}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>
          </section>
        );
      })()}

      {/* Live Market API Status & Daily Summary Strip */}
      <div className="rounded-xl bg-[#080f1f] border border-slate-800/80 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold text-white flex items-center gap-1.5">
              <TrendingUp size={14} className="text-cyan-400" />
              <span>Live API &amp; Daily Execution Monitor ({overview.tradingDate})</span>
            </span>
            <span
              className={`font-mono font-bold ${
                overview.apiHealth?.status === 'CONNECTED'
                  ? 'text-emerald-400'
                  : overview.apiHealth?.status === 'DEGRADED'
                  ? 'text-amber-300'
                  : 'text-rose-400'
              }`}
            >
              Market API: {overview.apiHealth?.status || 'CONNECTED'}
            </span>
            <span className="font-mono text-slate-400">
              Broker: {overview.apiHealth?.brokerConnected ? 'SMARTAPI CONNECTED' : 'PAPER / STANDBY'}
            </span>
            <span className="font-mono text-slate-400">
              Scanner: {overview.config.scannerEnabled !== false ? 'ON' : 'OFF'} · Auto:{' '}
              {overview.config.isAutoEnabled && !isEmergencyActive ? 'ON' : 'OFF'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!confirmEmergencyStop ? (
              <button
                type="button"
                onClick={() => setConfirmEmergencyStop(true)}
                disabled={emergencyBusy}
                className="min-h-[32px] px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <OctagonAlert size={13} />
                <span>EMERGENCY STOP ALL TRADING</span>
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 bg-rose-950/90 border border-rose-500 px-2.5 py-1 rounded-lg">
                <span className="text-[11px] font-semibold text-rose-100 whitespace-nowrap">
                  Halt &amp; square-off all open positions?
                </span>
                <button
                  type="button"
                  onClick={handleEmergencyStopAll}
                  disabled={emergencyBusy}
                  className="px-2.5 py-0.5 rounded bg-rose-500 hover:bg-rose-400 text-white text-[11px] font-bold whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  {emergencyBusy ? 'Stopping...' : 'Confirm STOP'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmEmergencyStop(false)}
                  disabled={emergencyBusy}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={handleExportDailyReport}
              disabled={exportingDailyReport}
              className="min-h-[32px] px-3 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Download size={12} />
              <span>{exportingDailyReport ? 'Exporting...' : 'Export Daily Report'}</span>
            </button>
          </div>
        </div>

        {/* Aggregate F&O KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80 font-mono">
          <div className="p-3.5">
            <div className="text-[11px] text-slate-400 font-sans">Monitored Accounts</div>
            <div className="text-lg font-bold text-white tabular-nums mt-0.5">
              {overview.aggregate.activeAccounts}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-slate-400 font-sans">Active Trades</div>
            <div className="text-lg font-bold text-cyan-300 tabular-nums mt-0.5">
              {overview.aggregate.openPositionsTotal}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-slate-400 font-sans">Target-Hit Today</div>
            <div className="text-lg font-bold text-emerald-400 tabular-nums mt-0.5">
              {overview.aggregate.targetHitTradesToday ?? 0}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-slate-400 font-sans">Stop-Loss Today</div>
            <div className="text-lg font-bold text-rose-400 tabular-nums mt-0.5">
              {overview.aggregate.stopLossTradesToday ?? 0}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-slate-400 font-sans">Risk / Trade</div>
            <div className="text-lg font-bold text-amber-300 tabular-nums mt-0.5">
              ₹{(overview.config.riskAmountPerTradeInr || 1500).toLocaleString('en-IN')}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-slate-400 font-sans">Today Volume</div>
            <div className="text-lg font-bold text-slate-200 tabular-nums mt-0.5">
              {((overview.aggregate.totalVolumeToday ?? 0) >= 100000
                ? `${((overview.aggregate.totalVolumeToday ?? 0) / 100000).toFixed(1)}L`
                : Math.round(overview.aggregate.totalVolumeToday ?? 0).toLocaleString('en-IN'))}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-slate-400 font-sans">Aggregate Net P&amp;L</div>
            <div
              className={`text-lg font-bold tabular-nums mt-0.5 ${
                overview.aggregate.totalNetPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {overview.aggregate.totalNetPnl >= 0 ? '+' : ''}₹{overview.aggregate.totalNetPnl.toFixed(2)}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] text-slate-400 font-sans">Unresolved Alerts</div>
            <div
              className={`text-lg font-bold tabular-nums mt-0.5 ${
                overview.aggregate.unresolvedAlertsCount > 0 ? 'text-rose-400' : 'text-emerald-400'
              }`}
            >
              {overview.aggregate.unresolvedAlertsCount}
            </div>
          </div>
        </div>

        {/* Top 2 Live Qualifying Momentum Signals Preview */}
        {overview.top2HighVolumeSignals && overview.top2HighVolumeSignals.length > 0 && (
          <div className="px-4 py-2.5 border-t border-slate-800/80 bg-[#060b16] flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] font-mono">
            <span className="text-slate-400 font-sans font-semibold">Live Top-2 Qualified Options:</span>
            {overview.top2HighVolumeSignals.slice(0, 2).map((sig, i) => (
              <span key={sig.signalId} className="text-slate-200 tabular-nums">
                <strong className="text-cyan-400">#{i + 1}</strong> {sig.optionSymbol}{' '}
                <span className={sig.optionType === 'CE' ? 'text-emerald-400' : 'text-rose-400'}>
                  {sig.tradeSide} {sig.optionType}
                </span>{' '}
                @ ₹{sig.entryPrice.toFixed(1)} · Mom {sig.momentumScore ?? 80}/100 · Liq {sig.liquidityScore ?? 90} ·
                Spread {(sig.bidAskSpreadPct ?? 0.25).toFixed(2)}%
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Critical Unresolved Broker Open Position Alerts */}
      {overview.unresolvedAlerts.length > 0 && (
        <div className="rounded-xl bg-rose-950/40 border border-rose-500/45 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-rose-200">
              <ShieldAlert size={16} className="text-rose-400" />
              <span>CRITICAL: Broker Open Position Verification Alerts ({overview.unresolvedAlerts.length})</span>
            </div>
          </div>
          <div className="divide-y divide-rose-500/20">
            {Array.from(new Map(overview.unresolvedAlerts.map((a) => [a.id, a])).values()).map((alert) => (
              <div key={alert.id} className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="text-rose-100">
                  <strong className="text-white">{alert.subscriberName || alert.subscriberId}</strong> ·{' '}
                  <span className="font-mono text-rose-300">
                    {alert.symbol} ({alert.remainingQty} qty)
                  </span>{' '}
                  — {alert.message}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleAdminAction('RESOLVE_ALERT', { alertId: alert.id }, `Resolved broker alert for ${alert.symbol}.`)
                  }
                  disabled={busyKey === `RESOLVE_ALERT-${alert.id}`}
                  className="px-3 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-semibold shrink-0 cursor-pointer"
                >
                  Mark Resolved
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Section 7: Global Admin Controls & Risk Configuration */}
      <form
        onSubmit={handleSaveConfig}
        className="rounded-xl bg-[#080f1f] border border-slate-800/80 p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Sliders size={15} className="text-emerald-400" />
            <span>Admin Auto-Trading &amp; Risk Controls</span>
          </h3>
          <div className="flex flex-wrap items-center gap-3.5 text-xs">
            <label className="inline-flex items-center gap-1.5 text-emerald-300 font-semibold cursor-pointer">
              <input type="checkbox" checked={isAutoEnabled} onChange={(e) => setIsAutoEnabled(e.target.checked)} />
              <span>Auto Trading ON</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-cyan-300 font-semibold cursor-pointer">
              <input type="checkbox" checked={scannerEnabled} onChange={(e) => setScannerEnabled(e.target.checked)} />
              <span>Scanner ON</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-amber-300 cursor-pointer">
              <input
                type="checkbox"
                checked={noRecoveryAveraging}
                onChange={(e) => setNoRecoveryAveraging(e.target.checked)}
              />
              <span>Strict No Averaging / Recovery</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={trailingSlEnabled} onChange={(e) => setTrailingSlEnabled(e.target.checked)} />
              <span>Trailing SL</span>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-300">
          <span className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">Instruments:</span>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={niftyEnabled} onChange={(e) => setNiftyEnabled(e.target.checked)} />
            <span>NIFTY</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={bankNiftyEnabled} onChange={(e) => setBankNiftyEnabled(e.target.checked)} />
            <span>BANK NIFTY</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={foStocksEnabled} onChange={(e) => setFoStocksEnabled(e.target.checked)} />
            <span>NSE F&amp;O Stocks</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-amber-300 cursor-pointer">
            <input type="checkbox" checked={commodityEnabled} onChange={(e) => setCommodityEnabled(e.target.checked)} />
            <span>MCX Commodity F&amp;O (17:00–21:15 IST)</span>
          </label>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Trading Mode</label>
            <select
              value={executionMode}
              onChange={(e) => setExecutionMode(e.target.value as 'PAPER_TRADING' | 'BROKER_LIVE')}
              className="w-full h-9 px-2 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            >
              <option value="PAPER_TRADING">PAPER_TRADING</option>
              <option value="BROKER_LIVE">BROKER_LIVE</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Risk / Trade (₹)</label>
            <input
              type="number"
              step="250"
              min="250"
              value={riskAmountPerTradeInr}
              onChange={(e) => setRiskAmountPerTradeInr(Math.max(250, Number(e.target.value) || 1500))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Max Daily Loss (₹)</label>
            <input
              type="number"
              step="500"
              min="500"
              value={dailyLossLimitInr}
              onChange={(e) => setDailyLossLimitInr(Math.max(500, Number(e.target.value) || 5000))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Max Trades / Day</label>
            <input
              type="number"
              min="1"
              max="10"
              value={maxNormalTrades}
              onChange={(e) => setMaxNormalTrades(Math.max(1, Math.min(10, Number(e.target.value) || 2)))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Max Open Positions</label>
            <input
              type="number"
              min="1"
              max="5"
              value={maxOpenPositions}
              onChange={(e) => setMaxOpenPositions(Math.max(1, Math.min(5, Number(e.target.value) || 2)))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Stop-Loss (%)</label>
            <input
              type="number"
              step="1"
              min="2"
              max="60"
              value={stopLossPct}
              onChange={(e) => setStopLossPct(Math.max(2, Number(e.target.value) || 15))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Risk:Reward (Min 1:2)</label>
            <input
              type="number"
              step="0.5"
              min="2"
              max="10"
              value={riskRewardRatio}
              onChange={(e) => setRiskRewardRatio(Math.max(2, Number(e.target.value) || 2))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Target % (Auto)</label>
            <input
              type="text"
              readOnly
              value={`+${(stopLossPct * Math.max(2, riskRewardRatio)).toFixed(1)}%`}
              className="w-full h-9 px-2.5 rounded-lg bg-slate-900/70 border border-slate-800 font-mono text-emerald-400"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Base Lot Cap</label>
            <input
              type="number"
              min="1"
              max="50"
              value={fixedLots}
              onChange={(e) => setFixedLots(Math.max(1, Number(e.target.value) || 1))}
              className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">NSE Square-Off (IST)</label>
            <input
              type="time"
              value={squareOffTime}
              onChange={(e) => setSquareOffTime(e.target.value || '15:15')}
              className="w-full h-9 px-2.5 rounded-lg bg-[#060b16] border border-slate-700 font-mono text-white"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1 border-t border-slate-800/70">
          <span className="font-mono text-slate-400">
            Min 1:2 R:R Locked · Order Qty Sized by Risk ₹{riskAmountPerTradeInr.toLocaleString('en-IN')} · Admin-Only Access
          </span>
          <button
            type="submit"
            disabled={savingConfig}
            className="h-9 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold whitespace-nowrap cursor-pointer disabled:opacity-60"
          >
            {savingConfig ? 'Saving...' : 'Save Admin Controls'}
          </button>
        </div>
      </form>

      {/* Section 10: Mandatory Pre-Live Testing & Verification Checklist */}
      <div className="rounded-xl bg-[#080f1f] border border-slate-800/80 p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <ClipboardCheck size={15} className="text-cyan-400" />
              <span>Mandatory Pre-Live Verification Checklist</span>
              <span
                className={`font-mono text-xs font-bold ${
                  preLive?.allPassed ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                · {preLive?.allPassed ? 'ALL 6 CHECKS PASSED' : 'VERIFICATION REQUIRED BEFORE LIVE'}
              </span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Validates historical backtesting, paper trading, CE/PE order fills, partial/rejected/API failure handling, target &amp; stop-loss exits, daily risk limits, and emergency stop.
              {preLive?.lastRunAt
                ? ` Last verified: ${new Date(preLive.lastRunAt).toLocaleString('en-IN')}`
                : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={handleRunVerificationSuite}
            disabled={runningVerification}
            className="min-h-[34px] px-3.5 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {runningVerification ? <RefreshCw size={13} className="animate-spin" /> : <PlayCircle size={13} />}
            <span>{runningVerification ? 'Running 6-Step Suite...' : 'Run Verification Suite'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
          {(preLive?.checks || []).map((check) => (
            <div
              key={check.key}
              className={`p-3 rounded-lg border ${
                check.passed
                  ? 'bg-emerald-950/20 border-emerald-500/35'
                  : 'bg-[#060b16] border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white">{check.label}</span>
                {check.passed ? (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-bold text-emerald-400 shrink-0">
                    <CheckCircle2 size={13} />
                    <span>PASS</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-bold text-amber-300 shrink-0">
                    <XCircle size={13} />
                    <span>PENDING</span>
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">{check.detail}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Live Subscriber F&O Monitor Table */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Activity size={15} className="text-cyan-400" />
            <span>Live Subscriber F&amp;O Accounts ({overview.tradingDate})</span>
          </h3>
          <button
            type="button"
            onClick={() => loadOverview(false)}
            className="px-3 py-1.5 rounded-lg bg-[#080f1f] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw size={12} />
            <span>Refresh Monitor</span>
          </button>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-800/80">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#080f1f] text-[11px] text-slate-400 uppercase border-b border-slate-800">
              <tr>
                <th className="py-2.5 px-3">Account</th>
                <th className="py-2.5 px-3">Daily Status</th>
                <th className="py-2.5 px-3">Trades / Tgt / SL</th>
                <th className="py-2.5 px-3">Remaining</th>
                <th className="py-2.5 px-3">Net P&amp;L (Chg)</th>
                <th className="py-2.5 px-3">Broker Check</th>
                <th className="py-2.5 px-3 text-right">Admin Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 font-mono">
              {Array.from(new Map(overview.subscribers.map((r) => [r.subscriberId, r])).values()).map((row) => {
                const s = row.session;
                const sqBusy = busyKey === `FORCE_SQUARE_OFF-${row.subscriberId}`;
                const unlockBusy = busyKey === `UNLOCK_DAY-${row.subscriberId}`;
                return (
                  <tr key={row.subscriberId} className="hover:bg-slate-800/20">
                    <td className="py-3 px-3 font-sans">
                      <div className="font-semibold text-white">{row.subscriberName}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {row.mobileNumber || row.role} {row.brokerClientCode ? `· ${row.brokerClientCode}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`font-bold ${
                          s.status === 'PROFIT LOCKED' || s.status === 'ACTIVE'
                            ? 'text-emerald-400'
                            : s.status === 'RECOVERY MODE'
                            ? 'text-amber-300'
                            : s.status === 'DAILY LOSS LIMIT'
                            ? 'text-rose-400'
                            : 'text-slate-300'
                        }`}
                      >
                        {s.status}
                      </span>
                      {s.tradingLocked && (
                        <span className="block text-[10px] text-slate-500 font-sans">Locked</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-slate-200 tabular-nums">
                      {s.totalTrades}/{overview.config.maxNormalTrades} ·{' '}
                      <span className="text-emerald-400">{s.targetHits}T</span> /{' '}
                      <span className="text-rose-400">{s.slHits}SL</span>
                    </td>
                    <td className="py-3 px-3 text-cyan-300 tabular-nums">
                      {s.remainingTrades} ({s.lockedLots || overview.config.fixedLots}L)
                    </td>
                    <td className="py-3 px-3 tabular-nums">
                      <span className={s.liveNetPnl >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                        {s.liveNetPnl >= 0 ? '+' : ''}₹{s.liveNetPnl.toFixed(2)}
                      </span>
                      <span className="block text-[10px] text-slate-500">
                        Chg -₹{(s.realizedCharges + s.unrealizedCharges).toFixed(0)}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      {row.unresolvedAlertCount > 0 || s.brokerOpenPositionsRemaining > 0 ? (
                        <span className="inline-flex items-center gap-1 text-rose-400 font-bold">
                          <AlertOctagon size={12} />
                          <span>{s.brokerOpenPositionsRemaining} Open</span>
                        </span>
                      ) : s.squareOffVerified ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400">
                          <CheckCircle2 size={12} />
                          <span>Verified</span>
                        </span>
                      ) : (
                        <span className="text-slate-400 font-sans">Pending</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-sans">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            handleAdminAction(
                              'FORCE_SQUARE_OFF',
                              { subscriberId: row.subscriberId },
                              `Square-off & broker verification completed for ${row.subscriberName}.`
                            )
                          }
                          disabled={sqBusy}
                          className="px-2.5 py-1 rounded-md bg-rose-950/70 hover:bg-rose-900 border border-rose-500/40 text-rose-200 text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {sqBusy ? '...' : 'Square-Off'}
                        </button>
                        {s.tradingLocked && (
                          <button
                            type="button"
                            onClick={() =>
                              handleAdminAction(
                                'UNLOCK_DAY',
                                { subscriberId: row.subscriberId },
                                `Unlocked daily trading session for ${row.subscriberName}.`
                              )
                            }
                            disabled={unlockBusy}
                            className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            {s.tradingLocked ? <Unlock size={11} /> : <Lock size={11} />}
                            <span>Unlock</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 9: Order & Execution Audit Log */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <FileText size={15} className="text-emerald-400" />
            <span>Angel One Order &amp; Execution Audit Log ({executionLogs.length})</span>
          </h3>
          <span className="text-[11px] font-mono text-slate-400">
            Order-book verified fills · Unique Trade IDs · Credentials never logged
          </span>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-800/80">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#080f1f] text-[11px] text-slate-400 uppercase border-b border-slate-800">
              <tr>
                <th className="py-2 px-3">Time</th>
                <th className="py-2 px-3">Contract</th>
                <th className="py-2 px-3">Event</th>
                <th className="py-2 px-3">Qty (Exec/Req)</th>
                <th className="py-2 px-3">Avg Price</th>
                <th className="py-2 px-3">Order ID / Status</th>
                <th className="py-2 px-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 font-mono">
              {executionLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-6 px-3 text-center text-slate-500 font-sans">
                    No order execution log events recorded yet. Live and paper order-book events will appear here automatically.
                  </td>
                </tr>
              ) : (
                executionLogs.slice(0, 25).map((log) => (
                  <tr key={log.id} className="hover:bg-slate-800/20">
                    <td className="py-2 px-3 text-slate-400 tabular-nums whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleTimeString('en-IN')}
                    </td>
                    <td className="py-2 px-3 text-white font-semibold whitespace-nowrap">
                      {log.optionSymbol}
                      <span className="ml-1.5 text-[10px] text-slate-400">{log.exchange}</span>
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span
                        className={
                          log.eventType.includes('REJECT') || log.eventType.includes('STOP')
                            ? 'text-rose-400 font-bold'
                            : log.eventType.includes('EXECUTED') || log.eventType.includes('TARGET')
                            ? 'text-emerald-400 font-bold'
                            : 'text-cyan-300 font-semibold'
                        }
                      >
                        {log.eventType}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-200 tabular-nums">
                      {log.executedQty} / {log.requestedQty}
                    </td>
                    <td className="py-2 px-3 text-slate-200 tabular-nums">
                      {log.averagePrice > 0 ? `₹${log.averagePrice.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      <span className="text-slate-300">{log.brokerOrderId || '—'}</span>
                      <span className="ml-1.5 text-[10px] text-slate-400">· {log.orderStatus}</span>
                    </td>
                    <td className="py-2 px-3 text-slate-400 font-sans max-w-[320px] truncate" title={log.message}>
                      {log.message}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

