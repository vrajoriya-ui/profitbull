import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Filter,
  Radar,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  AdminFOMonitorOverview,
  AlgoTradeOrder,
  FOOrderExecutionLogEntry,
  FOSignal,
  ScannerState,
  SubscriberTradeRecord,
} from '../types/scanner';
import {
  RealtimeWebhookLogDoc,
  subscribeFirebaseAdminAuth,
  subscribeWebhookLogs,
} from '../services/firebaseConfigService';

export type MilestoneStage = 0 | 20 | 40 | 60 | 80 | 100;

type RowOutcome = 'IDLE' | 'PROCESSING' | 'BLOCKED' | 'PLACED';

interface PipelineRow {
  id: string;
  instrument: string;
  side: 'BUY' | 'SELL';
  strategy: string;
  subscriberId: string;
  subscriberLabel: string;
  stage: MilestoneStage;
  outcome: RowOutcome;
  stageLabel: string;
  statusMessage: string;
  orderId?: string | null;
  quantity?: string | number | null;
  latencyMs?: number | null;
  timestampIso?: string | null;
  timestampMs: number;
  sourceTag?: string;
}

export interface TradeInitiationMonitorProps {
  role: 'ADMIN' | 'SUBSCRIBER';
  scannerState?: ScannerState | null;
  foOverview?: AdminFOMonitorOverview | null;
  // Strictly scoped props for Subscriber view (never reads webhook_logs)
  subscriberId?: string | null;
  subscriberName?: string | null;
  subscriberOpenPositions?: AlgoTradeOrder[];
  subscriberTodayTrades?: SubscriberTradeRecord[];
  subscriberOrderLogs?: FOOrderExecutionLogEntry[];
  subscriberSignals?: FOSignal[];
  subscriberAutoTradingOn?: boolean;
  subscriberMasterAutoOn?: boolean;
  subscriberEmergencyStop?: boolean;
  subscriberBrokerConnected?: boolean;
  subscriberTradingLocked?: boolean;
  subscriberLockReason?: string | null;
  subscriberFailClosedReason?: string | null;
  subscriberStaticIp?: string | null;
  masterAutoOnOverride?: boolean;
}

const MILESTONES: ReadonlyArray<{
  stage: MilestoneStage;
  shortLabel: string;
  fullLabel: string;
  dotColor: string;
  badgeClass: string;
  barColor: string;
}> = [
  {
    stage: 0,
    shortLabel: 'Scanning',
    fullLabel: '0% Scanning',
    dotColor: 'bg-slate-500',
    badgeClass: 'bg-slate-800/90 text-slate-300 border-slate-600/70',
    barColor: 'bg-slate-500',
  },
  {
    stage: 20,
    shortLabel: 'Signal Received',
    fullLabel: '20% Signal Received',
    dotColor: 'bg-sky-500',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
    barColor: 'bg-sky-500',
  },
  {
    stage: 40,
    shortLabel: 'Trend & Indicator Match',
    fullLabel: '40% Trend & Indicator Match',
    dotColor: 'bg-blue-500',
    badgeClass: 'bg-blue-500/15 text-blue-300 border-blue-500/40',
    barColor: 'bg-blue-500',
  },
  {
    stage: 60,
    shortLabel: 'Risk & Rules Passed',
    fullLabel: '60% Risk & Rules Passed',
    dotColor: 'bg-amber-400',
    badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
    barColor: 'bg-amber-400',
  },
  {
    stage: 80,
    shortLabel: 'Broker Pre-Flight',
    fullLabel: '80% Broker Pre-Flight',
    dotColor: 'bg-orange-500',
    badgeClass: 'bg-orange-500/15 text-orange-300 border-orange-500/40',
    barColor: 'bg-orange-500',
  },
  {
    stage: 100,
    shortLabel: 'Placed to Angel One',
    fullLabel: '100% Placed to Angel One',
    dotColor: 'bg-emerald-500',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    barColor: 'bg-emerald-500',
  },
];

function getMilestoneMeta(stage: MilestoneStage) {
  return MILESTONES.find((m) => m.stage === stage) || MILESTONES[0];
}

function parseTimestampMs(raw?: string | null): number {
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatIstTime(timestampMs: number, fallbackIso?: string | null): string {
  const target = timestampMs > 0 ? new Date(timestampMs) : fallbackIso ? new Date(fallbackIso) : null;
  if (!target || Number.isNaN(target.getTime())) return '—';
  try {
    return (
      target.toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }) + ' IST'
    );
  } catch {
    return '—';
  }
}

function formatElapsed(timestampMs: number, nowMs: number): string {
  if (!timestampMs || timestampMs <= 0) return 'Live';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return `${diffSec}s elapsed`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ${diffSec % 60}s elapsed`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

function inferSideFromText(raw?: string | null, fallback: 'BUY' | 'SELL' = 'BUY'): 'BUY' | 'SELL' {
  const u = String(raw || '').toUpperCase();
  if (u.includes('SELL') || u.includes('SHORT') || u.includes('EXIT_LONG')) return 'SELL';
  return fallback;
}

/**
 * Strictly maps existing backend rejection/block strings to the exact fail-closed milestone
 * where execution stopped. Purely visual classification — never alters execution rules.
 */
function classifyBlockingStage(reasonRaw: string, statusRaw = ''): MilestoneStage {
  const combined = `${statusRaw} ${reasonRaw}`.toUpperCase();

  // 20%: Signal Reception / Authentication
  if (
    combined.includes('REJECTED_AUTH') ||
    combined.includes('INVALID SECRET') ||
    combined.includes('INVALID_SECRET') ||
    combined.includes('UNAUTHORIZED') ||
    combined.includes('BAD SECRET') ||
    combined.includes('MISSING SECRET') ||
    combined.includes('SECRET MISMATCH') ||
    combined.includes('SIGNATURE') ||
    combined.includes('PAYLOAD')
  ) {
    return 20;
  }

  // 80%: Broker Pre-Flight / SmartAPI / Static IP / Margin / Scrip Master
  if (
    combined.includes('ORDER_FAILED') ||
    combined.includes('SMARTAPI') ||
    combined.includes('TOKEN EXPIRED') ||
    combined.includes('TOKEN_EXPIRED') ||
    combined.includes('SESSION EXPIRED') ||
    combined.includes('TOKEN_MISSING') ||
    combined.includes('SCRIP MASTER') ||
    combined.includes('SCRIP_MASTER') ||
    combined.includes('MARGIN') ||
    combined.includes('INSUFFICIENT FUND') ||
    combined.includes('PROXY') ||
    combined.includes('STATIC IP') ||
    combined.includes('IP MISMATCH') ||
    combined.includes('IP_MISMATCH') ||
    combined.includes('OUTBOUND IP') ||
    combined.includes('BROKER') ||
    combined.includes('API_DISCONNECTED') ||
    combined.includes('API_REJECTED') ||
    combined.includes('HTTP 403') ||
    combined.includes('AB10') ||
    combined.includes('AG8') ||
    combined.includes('ANGEL ONE')
  ) {
    return 80;
  }

  // 40%: Trend / Indicator / Symbol Qualification / Spread / Slippage / No-Trade Zone
  if (
    combined.includes('UNSUPPORTED') ||
    combined.includes('TREND') ||
    combined.includes('INDICATOR') ||
    combined.includes('SIDEWAYS') ||
    combined.includes('ADX') ||
    combined.includes('VWAP') ||
    combined.includes('RSI') ||
    combined.includes('SPREAD') ||
    combined.includes('SLIPPAGE') ||
    combined.includes('LOW SCORE') ||
    combined.includes('LOW_SCORE') ||
    combined.includes('VOLUME') ||
    combined.includes('MOMENTUM') ||
    combined.includes('CHOP') ||
    combined.includes('NOT_QUALIFIED') ||
    combined.includes('NO_TRADE') ||
    combined.includes('BREAKOUT') ||
    combined.includes('SPIKE') ||
    combined.includes('LUNCH') ||
    combined.includes('NO-TRADE ZONE')
  ) {
    return 40;
  }

  // 60%: Risk, Auto-Trading Toggle, Kill Switch, Cooldown, Limits, Market Closed
  return 60;
}

function cleanReasonText(reason: string): string {
  const trimmed = reason.trim();
  if (!trimmed) return 'Blocked by safety rule';
  return trimmed.length > 140 ? `${trimmed.slice(0, 137)}...` : trimmed;
}

export const TradeInitiationMonitor: React.FC<TradeInitiationMonitorProps> = ({
  role,
  scannerState = null,
  foOverview = null,
  subscriberId = null,
  subscriberName = null,
  subscriberOpenPositions = [],
  subscriberTodayTrades = [],
  subscriberOrderLogs = [],
  subscriberSignals = [],
  subscriberAutoTradingOn = false,
  subscriberMasterAutoOn = false,
  subscriberEmergencyStop = false,
  subscriberBrokerConnected = false,
  subscriberTradingLocked = false,
  subscriberLockReason = null,
  subscriberFailClosedReason = null,
  subscriberStaticIp = null,
  masterAutoOnOverride,
}) => {
  const [selectedSubscriberId, setSelectedSubscriberId] = useState<string>('ALL');
  const [webhookLogs, setWebhookLogs] = useState<RealtimeWebhookLogDoc[]>([]);
  const [hasAdminFirebaseAuth, setHasAdminFirebaseAuth] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Tick every 5s strictly to keep "elapsed" labels fresh for in-flight rows
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  // ADMIN ONLY: Guard `webhook_logs` listener behind verified Admin Firebase Auth.
  // Subscriber view MUST NEVER attach to `webhook_logs` (enforced by firestore.rules).
  useEffect(() => {
    if (role !== 'ADMIN') {
      setHasAdminFirebaseAuth(false);
      setWebhookLogs([]);
      return;
    }
    return subscribeFirebaseAdminAuth((user) => {
      setHasAdminFirebaseAuth(Boolean(user));
    });
  }, [role]);

  useEffect(() => {
    if (role !== 'ADMIN' || !hasAdminFirebaseAuth) return;
    const unsubscribe = subscribeWebhookLogs(
      (logs) => setWebhookLogs(logs),
      () => {
        // Keep UI calm and fall back to live foOverview rows if Firestore listener errors
      },
      20
    );
    return () => unsubscribe();
  }, [role, hasAdminFirebaseAuth]);

  const isMarketOpen = scannerState?.marketStatus === 'OPEN';

  // Read-only system status pills
  const masterAutoOn =
    role === 'ADMIN'
      ? masterAutoOnOverride !== undefined
        ? Boolean(masterAutoOnOverride)
        : Boolean(foOverview?.config?.isAutoEnabled) && !foOverview?.config?.emergencyStopActive
      : Boolean(subscriberMasterAutoOn) && !subscriberEmergencyStop;

  const emergencyStopActive =
    role === 'ADMIN'
      ? Boolean(foOverview?.config?.emergencyStopActive)
      : Boolean(subscriberEmergencyStop);

  const angelConnectivity = foOverview?.angelConnectivityStatus;
  const angelConnected =
    role === 'ADMIN'
      ? angelConnectivity
        ? angelConnectivity.apiConnectionStatus === 'CONNECTED'
        : Boolean(foOverview?.apiHealth?.brokerConnected)
      : Boolean(subscriberBrokerConnected);

  const staticIpLabel =
    role === 'ADMIN'
      ? angelConnectivity?.reservedStaticIp ||
        angelConnectivity?.registeredStaticIp ||
        angelConnectivity?.actualOutgoingIp ||
        '82.38.233.67'
      : subscriberStaticIp || 'Dedicated Route';

  // Admin subscriber lookup map for readable labels + filter dropdown
  const subscriberOptions = useMemo(() => {
    if (role !== 'ADMIN') return [];
    const seen = new Set<string>();
    const options: Array<{ id: string; label: string }> = [];
    for (const sub of foOverview?.subscribers || []) {
      const id = String(sub.subscriberId || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label =
        sub.role === 'ADMIN'
          ? `Admin${sub.brokerClientCode ? ` (${sub.brokerClientCode})` : ''}`
          : `${sub.subscriberName || id}${sub.brokerClientCode ? ` (${sub.brokerClientCode})` : ''}`;
      options.push({ id, label });
    }
    return options;
  }, [role, foOverview?.subscribers]);

  const resolveSubscriberLabel = useMemo(() => {
    const map = new Map<string, string>();
    for (const sub of foOverview?.subscribers || []) {
      const label =
        sub.role === 'ADMIN'
          ? 'Admin'
          : sub.subscriberName || sub.brokerClientCode || sub.subscriberId;
      map.set(sub.subscriberId, label);
      if (sub.brokerClientCode) map.set(sub.brokerClientCode.toUpperCase(), label);
    }
    return (rawId?: string | null, fallbackName?: string | null) => {
      if (fallbackName) return fallbackName;
      if (!rawId) return 'Admin';
      return map.get(rawId) || map.get(rawId.toUpperCase()) || rawId;
    };
  }, [foOverview?.subscribers]);

  // Build strictly read-only pipeline rows for current role
  const allRows = useMemo<PipelineRow[]>(() => {
    const rows: PipelineRow[] = [];
    const seenKeys = new Set<string>();

    const pushRow = (row: PipelineRow) => {
      if (seenKeys.has(row.id)) return;
      seenKeys.add(row.id);
      rows.push(row);
    };

    if (role === 'ADMIN') {
      // 1) Active Open Positions (100% Placed to Angel One)
      const activePositions = scannerState?.algoEngine?.activePositions || [];
      for (const pos of activePositions) {
        const ts = parseTimestampMs(pos.entryTime) || parseTimestampMs(pos.priceUpdatedAt) || nowMs;
        const symbol = pos.optionSymbol || pos.symbol;
        const orderId = pos.brokerOrderId || null;
        pushRow({
          id: `pos-${pos.id}`,
          instrument: symbol,
          side: pos.side || 'BUY',
          strategy:
            pos.underlyingCategory === 'COMMODITY'
              ? 'MCX Auto Engine'
              : pos.matchedCriteria?.[0] || 'Jay-Ganesh Multisignal V3',
          subscriberId: 'ADMIN',
          subscriberLabel: 'Admin',
          stage: 100,
          outcome: 'PLACED',
          stageLabel: '100% [COMPLETED]',
          statusMessage: orderId
            ? `Order placed on Angel One (${pos.executionMode === 'BROKER_LIVE' ? 'LIVE' : 'PAPER'})`
            : 'Active position open in execution engine',
          orderId,
          quantity: pos.quantity || (pos.lotSize && pos.numberOfLots ? pos.lotSize * pos.numberOfLots : null),
          timestampIso: pos.entryTime,
          timestampMs: ts,
          sourceTag: 'POSITION',
        });
      }

      // 2) Live Webhook Logs (Admin-only real-time Firestore listener)
      for (const log of webhookLogs) {
        const ts = log.createdAtMs || parseTimestampMs(log.timestampIso || log.timestamp);
        const side = inferSideFromText(log.action || log.mappedAction || log.signal, 'BUY');
        const instrument = log.tradingsymbol || `${log.symbol}${log.mappedAction ? ` ${log.mappedAction}` : ''}`;
        const upperStatus = String(log.status || log.executionStatus || '').toUpperCase();
        const reason = log.errorReason || log.rejectionReason || '';

        if (Array.isArray(log.accountResults) && log.accountResults.length > 0) {
          for (const acct of log.accountResults) {
            const subId = acct.clientId || acct.account || 'ADMIN';
            const subLabel = resolveSubscriberLabel(acct.clientId, acct.account);
            const isPlaced = acct.status === 'ORDER_PLACED' && Boolean(acct.orderId);
            if (isPlaced) {
              pushRow({
                id: `wh-${log.id}-${subId}`,
                instrument: acct.tradingsymbol || instrument,
                side,
                strategy: log.strategy || 'Jay-Ganesh V3',
                subscriberId: subId,
                subscriberLabel: subLabel,
                stage: 100,
                outcome: 'PLACED',
                stageLabel: '100% [COMPLETED]',
                statusMessage: `Placed via ${acct.proxyIpUsed ? `Static IP ${acct.proxyIpUsed}` : 'Angel One SmartAPI'}`,
                orderId: acct.orderId,
                quantity: acct.quantity ?? log.quantity ?? null,
                timestampIso: log.timestampIso || log.timestamp,
                timestampMs: ts,
                sourceTag: 'WEBHOOK',
              });
            } else {
              const blockMsg = acct.message || reason || acct.errorCode || 'Order rejected at broker pre-flight';
              const failStage = classifyBlockingStage(blockMsg, acct.errorCode || acct.status);
              pushRow({
                id: `wh-${log.id}-${subId}`,
                instrument: acct.tradingsymbol || instrument,
                side,
                strategy: log.strategy || 'Jay-Ganesh V3',
                subscriberId: subId,
                subscriberLabel: subLabel,
                stage: failStage,
                outcome: 'BLOCKED',
                stageLabel: `Blocked at ${failStage}%`,
                statusMessage: `BLOCKED: ${cleanReasonText(blockMsg)}`,
                orderId: acct.orderId || null,
                quantity: acct.quantity ?? log.quantity ?? null,
                timestampIso: log.timestampIso || log.timestamp,
                timestampMs: ts,
                sourceTag: 'WEBHOOK',
              });
            }
          }
          continue;
        }

        const isPlaced =
          Boolean(log.orderId) ||
          upperStatus === 'ORDER_PLACED' ||
          upperStatus === 'EXECUTED' ||
          upperStatus === 'FILLED' ||
          upperStatus === 'COMPLETE';
        const isDryRunOk =
          log.dryRun && (upperStatus === 'DRY_RUN_OK' || upperStatus === 'SIMULATED' || upperStatus === 'RECEIVED');
        const isRejected =
          upperStatus.includes('REJECT') ||
          upperStatus.includes('FAIL') ||
          upperStatus.includes('BLOCK') ||
          upperStatus.includes('SKIP') ||
          upperStatus.includes('ERROR') ||
          Boolean(reason);

        if (isPlaced && !isRejected) {
          pushRow({
            id: `wh-${log.id}`,
            instrument,
            side,
            strategy: log.strategy || 'Jay-Ganesh V3',
            subscriberId: 'ADMIN',
            subscriberLabel: 'All Accounts',
            stage: 100,
            outcome: 'PLACED',
            stageLabel: '100% [COMPLETED]',
            statusMessage: `Automated order placed to Angel One${log.executionMode ? ` (${log.executionMode})` : ''}`,
            orderId: log.orderId,
            quantity: log.quantity || log.lots,
            timestampIso: log.timestampIso || log.timestamp,
            timestampMs: ts,
            sourceTag: 'WEBHOOK',
          });
        } else if (isDryRunOk && !reason) {
          pushRow({
            id: `wh-${log.id}`,
            instrument,
            side,
            strategy: log.strategy || 'Jay-Ganesh V3',
            subscriberId: 'ADMIN',
            subscriberLabel: 'Dry Run Check',
            stage: 60,
            outcome: 'PROCESSING',
            stageLabel: 'Risk & Rules Verified (Dry Run)',
            statusMessage: 'Authenticated dry-run webhook passed pre-checks (no live order sent)',
            quantity: log.quantity || log.lots,
            timestampIso: log.timestampIso || log.timestamp,
            timestampMs: ts,
            sourceTag: 'WEBHOOK',
          });
        } else if (isRejected) {
          const failStage = classifyBlockingStage(reason, upperStatus);
          pushRow({
            id: `wh-${log.id}`,
            instrument,
            side,
            strategy: log.strategy || 'Jay-Ganesh V3',
            subscriberId: 'ADMIN',
            subscriberLabel: 'All Accounts',
            stage: failStage,
            outcome: 'BLOCKED',
            stageLabel: `Blocked at ${failStage}%`,
            statusMessage: `BLOCKED: ${cleanReasonText(reason || upperStatus)}`,
            quantity: log.quantity || log.lots,
            timestampIso: log.timestampIso || log.timestamp,
            timestampMs: ts,
            sourceTag: 'WEBHOOK',
          });
        } else {
          pushRow({
            id: `wh-${log.id}`,
            instrument,
            side,
            strategy: log.strategy || 'Jay-Ganesh V3',
            subscriberId: 'ADMIN',
            subscriberLabel: 'All Accounts',
            stage: 20,
            outcome: 'PROCESSING',
            stageLabel: 'Signal Received & Authenticated',
            statusMessage: `Webhook logged (${upperStatus || 'RECEIVED'}) · awaiting downstream check`,
            quantity: log.quantity || log.lots,
            timestampIso: log.timestampIso || log.timestamp,
            timestampMs: ts,
            sourceTag: 'WEBHOOK',
          });
        }
      }

      // 3) Admin Order Execution Logs across subscribers
      for (const entry of foOverview?.orderExecutionLogs || []) {
        const ts = parseTimestampMs(entry.createdAt);
        const upperStatus = String(entry.orderStatus || '').toUpperCase();
        const upperEvent = String(entry.eventType || '').toUpperCase();
        const subLabel = resolveSubscriberLabel(entry.subscriberId);
        const placed =
          Boolean(entry.brokerOrderId) &&
          (upperStatus.includes('COMPLETE') ||
            upperStatus.includes('OPEN') ||
            upperStatus.includes('PLACED') ||
            upperStatus.includes('FILLED') ||
            upperEvent.includes('PLACED') ||
            upperEvent.includes('ENTRY'));
        const failed =
          upperStatus.includes('REJECT') ||
          upperStatus.includes('FAIL') ||
          upperStatus.includes('ERROR') ||
          upperEvent.includes('FAIL') ||
          upperEvent.includes('BLOCK');

        if (placed && !failed) {
          pushRow({
            id: `exec-${entry.id}`,
            instrument: entry.optionSymbol,
            side: inferSideFromText(entry.side, 'BUY'),
            strategy: entry.exchange ? `${entry.exchange} Auto Engine` : 'SmartAPI Order Router',
            subscriberId: entry.subscriberId,
            subscriberLabel: subLabel,
            stage: 100,
            outcome: 'PLACED',
            stageLabel: '100% [COMPLETED]',
            statusMessage: entry.message || 'Order accepted by Angel One SmartAPI',
            orderId: entry.brokerOrderId,
            quantity: entry.executedQty || entry.requestedQty || null,
            timestampIso: entry.createdAt,
            timestampMs: ts,
            sourceTag: 'ORDER_LOG',
          });
        } else if (failed) {
          const failStage = classifyBlockingStage(entry.message || '', `${upperStatus} ${upperEvent}`);
          pushRow({
            id: `exec-${entry.id}`,
            instrument: entry.optionSymbol,
            side: inferSideFromText(entry.side, 'BUY'),
            strategy: entry.exchange ? `${entry.exchange} Auto Engine` : 'SmartAPI Order Router',
            subscriberId: entry.subscriberId,
            subscriberLabel: subLabel,
            stage: failStage,
            outcome: 'BLOCKED',
            stageLabel: `Blocked at ${failStage}%`,
            statusMessage: `BLOCKED: ${cleanReasonText(entry.message || upperStatus)}`,
            orderId: entry.brokerOrderId || null,
            quantity: entry.requestedQty || null,
            timestampIso: entry.createdAt,
            timestampMs: ts,
            sourceTag: 'ORDER_LOG',
          });
        } else {
          pushRow({
            id: `exec-${entry.id}`,
            instrument: entry.optionSymbol,
            side: inferSideFromText(entry.side, 'BUY'),
            strategy: entry.exchange ? `${entry.exchange} Auto Engine` : 'SmartAPI Order Router',
            subscriberId: entry.subscriberId,
            subscriberLabel: subLabel,
            stage: 80,
            outcome: 'PROCESSING',
            stageLabel: 'Broker Pre-Flight (Margin & Token OK)',
            statusMessage: entry.message || 'Submitting order to Angel One SmartAPI',
            orderId: entry.brokerOrderId || null,
            quantity: entry.requestedQty || null,
            timestampIso: entry.createdAt,
            timestampMs: ts,
            sourceTag: 'ORDER_LOG',
          });
        }
      }

      // 4) Live Scanner Signals (evaluating against Admin master gates)
      const signals =
        foOverview?.top2HighVolumeSignals && foOverview.top2HighVolumeSignals.length > 0
          ? foOverview.top2HighVolumeSignals
          : foOverview?.signals || [];
      for (const sig of signals.slice(0, 6)) {
        const ts = parseTimestampMs(sig.generatedAt);
        const instrument = sig.optionSymbol || `${sig.symbol} ${sig.strikePrice} ${sig.optionType}`;
        if (!sig.isValidSignal) {
          pushRow({
            id: `sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: 'ADMIN',
            subscriberLabel: 'Scanner Pipeline',
            stage: 40,
            outcome: 'BLOCKED',
            stageLabel: 'Blocked at 40%',
            statusMessage: `BLOCKED: ${cleanReasonText(sig.reason || 'Trend / indicator qualification not met')}`,
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else if (sig.orderExecutionStatus === 'EXECUTED' || sig.orderExecutionStatus === 'OPEN') {
          pushRow({
            id: `sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: 'ADMIN',
            subscriberLabel: 'Admin',
            stage: 100,
            outcome: 'PLACED',
            stageLabel: '100% [COMPLETED]',
            statusMessage: 'Signal passed all gates and placed to Angel One',
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else if (emergencyStopActive) {
          pushRow({
            id: `sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: 'ADMIN',
            subscriberLabel: 'All Accounts',
            stage: 60,
            outcome: 'BLOCKED',
            stageLabel: 'Blocked at 60%',
            statusMessage: 'BLOCKED: Emergency Stop Active (Admin Control)',
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else if (!masterAutoOn) {
          pushRow({
            id: `sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: 'ADMIN',
            subscriberLabel: 'All Accounts',
            stage: 60,
            outcome: 'BLOCKED',
            stageLabel: 'Blocked at 60%',
            statusMessage: 'Blocked at 60%: Master Auto-Trading OFF (Admin Controlled)',
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else if (!angelConnected || foOverview?.apiHealth?.newTradesBlocked) {
          pushRow({
            id: `sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: 'ADMIN',
            subscriberLabel: 'All Accounts',
            stage: 80,
            outcome: 'BLOCKED',
            stageLabel: 'Blocked at 80%',
            statusMessage: `Blocked at 80%: ${cleanReasonText(
              foOverview?.apiHealth?.reason || 'Angel One SmartAPI session disconnected'
            )}`,
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else {
          pushRow({
            id: `sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: 'ADMIN',
            subscriberLabel: 'All Accounts',
            stage: 80,
            outcome: 'PROCESSING',
            stageLabel: 'Broker Pre-Flight (Margin & Token OK)',
            statusMessage: isMarketOpen
              ? 'Qualified signal awaiting broker order placement'
              : 'Signal armed — waiting for market session open',
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        }
      }
    } else {
      // STRICT SUBSCRIBER VIEW: Only logged-in subscriber's own state. Never touches webhook_logs.
      const myId = subscriberId || 'SUBSCRIBER';
      const myLabel = subscriberName || 'My Account';

      for (const pos of subscriberOpenPositions) {
        const ts = parseTimestampMs(pos.entryTime) || parseTimestampMs(pos.priceUpdatedAt) || nowMs;
        pushRow({
          id: `sub-pos-${pos.id}`,
          instrument: pos.optionSymbol || pos.symbol,
          side: pos.side || 'BUY',
          strategy:
            pos.underlyingCategory === 'COMMODITY'
              ? 'MCX Auto Engine'
              : pos.matchedCriteria?.[0] || 'Jay-Ganesh Multisignal V3',
          subscriberId: myId,
          subscriberLabel: myLabel,
          stage: 100,
          outcome: 'PLACED',
          stageLabel: '100% [COMPLETED]',
          statusMessage: pos.brokerOrderId
            ? `Order placed on Angel One (${pos.executionMode === 'BROKER_LIVE' ? 'LIVE' : 'PAPER'})`
            : 'Active open position',
          orderId: pos.brokerOrderId || null,
          quantity: pos.quantity || (pos.lotSize && pos.numberOfLots ? pos.lotSize * pos.numberOfLots : null),
          timestampIso: pos.entryTime,
          timestampMs: ts,
          sourceTag: 'POSITION',
        });
      }

      for (const log of subscriberOrderLogs.slice(0, 10)) {
        const ts = parseTimestampMs(log.createdAt);
        const upperStatus = String(log.orderStatus || '').toUpperCase();
        const upperEvent = String(log.eventType || '').toUpperCase();
        const placed =
          Boolean(log.brokerOrderId) &&
          (upperStatus.includes('COMPLETE') ||
            upperStatus.includes('OPEN') ||
            upperStatus.includes('PLACED') ||
            upperStatus.includes('FILLED') ||
            upperEvent.includes('PLACED') ||
            upperEvent.includes('ENTRY'));
        const failed =
          upperStatus.includes('REJECT') ||
          upperStatus.includes('FAIL') ||
          upperStatus.includes('ERROR') ||
          upperEvent.includes('FAIL') ||
          upperEvent.includes('BLOCK');

        if (placed && !failed) {
          pushRow({
            id: `sub-exec-${log.id}`,
            instrument: log.optionSymbol,
            side: inferSideFromText(log.side, 'BUY'),
            strategy: log.exchange ? `${log.exchange} Auto Engine` : 'SmartAPI Order Router',
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: 100,
            outcome: 'PLACED',
            stageLabel: '100% [COMPLETED]',
            statusMessage: log.message || 'Automated order placed to Angel One',
            orderId: log.brokerOrderId,
            quantity: log.executedQty || log.requestedQty || null,
            timestampIso: log.createdAt,
            timestampMs: ts,
            sourceTag: 'ORDER_LOG',
          });
        } else if (failed) {
          const failStage = classifyBlockingStage(log.message || '', `${upperStatus} ${upperEvent}`);
          pushRow({
            id: `sub-exec-${log.id}`,
            instrument: log.optionSymbol,
            side: inferSideFromText(log.side, 'BUY'),
            strategy: log.exchange ? `${log.exchange} Auto Engine` : 'SmartAPI Order Router',
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: failStage,
            outcome: 'BLOCKED',
            stageLabel: `Blocked at ${failStage}%`,
            statusMessage: `BLOCKED: ${cleanReasonText(log.message || upperStatus)}`,
            orderId: log.brokerOrderId || null,
            quantity: log.requestedQty || null,
            timestampIso: log.createdAt,
            timestampMs: ts,
            sourceTag: 'ORDER_LOG',
          });
        } else {
          pushRow({
            id: `sub-exec-${log.id}`,
            instrument: log.optionSymbol,
            side: inferSideFromText(log.side, 'BUY'),
            strategy: log.exchange ? `${log.exchange} Auto Engine` : 'SmartAPI Order Router',
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: 80,
            outcome: 'PROCESSING',
            stageLabel: 'Broker Pre-Flight (Margin & Token OK)',
            statusMessage: log.message || 'Verifying Angel One SmartAPI order placement',
            orderId: log.brokerOrderId || null,
            quantity: log.requestedQty || null,
            timestampIso: log.createdAt,
            timestampMs: ts,
            sourceTag: 'ORDER_LOG',
          });
        }
      }

      for (const tr of subscriberTodayTrades.slice(0, 6)) {
        const ts = parseTimestampMs(tr.createdAt);
        pushRow({
          id: `sub-trade-${tr.id}`,
          instrument: tr.optionSymbol || tr.symbol,
          side: inferSideFromText(tr.tradeType, 'BUY'),
          strategy: tr.stockName || 'Auto Strategy',
          subscriberId: myId,
          subscriberLabel: myLabel,
          stage: 100,
          outcome: 'PLACED',
          stageLabel: '100% [COMPLETED]',
          statusMessage: `Trade status: ${tr.tradeStatus || 'EXECUTED'} (${tr.executionMode})`,
          orderId: tr.brokerOrderId || null,
          quantity: tr.quantity || null,
          timestampIso: tr.createdAt,
          timestampMs: ts,
          sourceTag: 'TRADE',
        });
      }

      for (const sig of subscriberSignals.slice(0, 4)) {
        const ts = parseTimestampMs(sig.generatedAt);
        const instrument = sig.optionSymbol || `${sig.symbol} ${sig.strikePrice} ${sig.optionType}`;
        if (!sig.isValidSignal) {
          pushRow({
            id: `sub-sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: 40,
            outcome: 'BLOCKED',
            stageLabel: 'Blocked at 40%',
            statusMessage: `BLOCKED: ${cleanReasonText(sig.reason || 'Trend / indicator check not met')}`,
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else if (subscriberEmergencyStop) {
          pushRow({
            id: `sub-sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: 60,
            outcome: 'BLOCKED',
            stageLabel: 'Blocked at 60%',
            statusMessage: 'Blocked at 60%: Emergency Stop Active (Admin Controlled)',
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else if (!subscriberAutoTradingOn) {
          pushRow({
            id: `sub-sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: 60,
            outcome: 'BLOCKED',
            stageLabel: 'Blocked at 60%',
            statusMessage: 'Blocked at 60%: Auto-Trading OFF (Admin Controlled)',
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else if (subscriberTradingLocked && subscriberLockReason) {
          const failStage = classifyBlockingStage(subscriberLockReason);
          pushRow({
            id: `sub-sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: failStage,
            outcome: 'BLOCKED',
            stageLabel: `Blocked at ${failStage}%`,
            statusMessage: `BLOCKED: ${cleanReasonText(subscriberLockReason)}`,
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else if (!subscriberBrokerConnected || subscriberFailClosedReason) {
          pushRow({
            id: `sub-sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: 80,
            outcome: 'BLOCKED',
            stageLabel: 'Blocked at 80%',
            statusMessage: `Blocked at 80%: ${cleanReasonText(
              subscriberFailClosedReason || 'SmartAPI session disconnected'
            )}`,
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        } else {
          pushRow({
            id: `sub-sig-${sig.signalId}`,
            instrument,
            side: sig.tradeSide || 'BUY',
            strategy: `${sig.category} Scanner`,
            subscriberId: myId,
            subscriberLabel: myLabel,
            stage: 80,
            outcome: 'PROCESSING',
            stageLabel: 'Broker Pre-Flight (Margin & Token OK)',
            statusMessage: isMarketOpen
              ? 'Evaluating broker pre-flight & order submission'
              : 'Armed — awaiting market open',
            quantity: sig.quantity || null,
            timestampIso: sig.generatedAt,
            timestampMs: ts,
            sourceTag: 'SIGNAL',
          });
        }
      }
    }

    // Sort: newest activity first, cap at 12 clean rows for fast scanning
    return rows.sort((a, b) => b.timestampMs - a.timestampMs).slice(0, 12);
  }, [
    role,
    scannerState?.algoEngine?.activePositions,
    webhookLogs,
    foOverview?.orderExecutionLogs,
    foOverview?.top2HighVolumeSignals,
    foOverview?.signals,
    foOverview?.apiHealth?.newTradesBlocked,
    foOverview?.apiHealth?.reason,
    resolveSubscriberLabel,
    emergencyStopActive,
    masterAutoOn,
    angelConnected,
    isMarketOpen,
    nowMs,
    subscriberId,
    subscriberName,
    subscriberOpenPositions,
    subscriberOrderLogs,
    subscriberTodayTrades,
    subscriberSignals,
    subscriberEmergencyStop,
    subscriberAutoTradingOn,
    subscriberTradingLocked,
    subscriberLockReason,
    subscriberFailClosedReason,
    subscriberBrokerConnected,
  ]);

  // Apply Admin subscriber dropdown filter
  const visibleRows = useMemo<PipelineRow[]>(() => {
    if (role !== 'ADMIN' || selectedSubscriberId === 'ALL') return allRows;
    const matchTarget = selectedSubscriberId.toUpperCase();
    const matchedSub = foOverview?.subscribers?.find((s) => s.subscriberId === selectedSubscriberId);
    const clientCode = matchedSub?.brokerClientCode?.toUpperCase() || '';
    return allRows.filter((row) => {
      const idUpper = row.subscriberId.toUpperCase();
      return idUpper === matchTarget || (clientCode && idUpper === clientCode);
    });
  }, [role, allRows, selectedSubscriberId, foOverview?.subscribers]);

  // Fallback 0% Scanning row when no active records exist
  const displayRows: PipelineRow[] =
    visibleRows.length > 0
      ? visibleRows
      : [
          {
            id: 'idle-scanning',
            instrument: 'NIFTY / BANKNIFTY / SENSEX / NATURALGAS',
            side: 'BUY',
            strategy: 'All Active Engines',
            subscriberId: role === 'ADMIN' ? 'ALL' : subscriberId || 'SUBSCRIBER',
            subscriberLabel: role === 'ADMIN' ? 'Live Scanner' : subscriberName || 'My Account',
            stage: 0,
            outcome: 'IDLE',
            stageLabel: isMarketOpen ? 'Scanning Market Feed' : 'Idle · Market Closed',
            statusMessage: emergencyStopActive
              ? 'BLOCKED: Emergency Stop Active (Admin Controlled)'
              : !masterAutoOn && role === 'ADMIN'
              ? 'Master Auto-Trading is OFF — scanner monitoring in standby mode'
              : !subscriberAutoTradingOn && role === 'SUBSCRIBER'
              ? 'Auto-Trading OFF (Admin Controlled) — monitoring in read-only standby'
              : isMarketOpen
              ? 'Listening for authenticated TradingView webhooks & multi-indicator breakouts'
              : 'Market closed — armed and standing by for next session open',
            timestampMs: nowMs,
          },
        ];

  // Live footer summary counts (exclude synthetic idle placeholder)
  const summaryCounts = useMemo(() => {
    let placed = 0;
    let processing = 0;
    let blocked = 0;
    for (const row of visibleRows) {
      if (row.outcome === 'PLACED') placed += 1;
      else if (row.outcome === 'BLOCKED') blocked += 1;
      else if (row.outcome === 'PROCESSING') processing += 1;
    }
    return { placed, processing, blocked };
  }, [visibleRows]);

  return (
    <section className="rounded-xl bg-[#131A26] border border-[#1E293B] overflow-hidden shadow-[0_8px_28px_-12px_rgba(0,0,0,0.65)]">
      {/* 1. HEADER SECTION */}
      <div className="px-4 sm:px-5 py-4 bg-[#0B0F19]/80 border-b border-[#1E293B]">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 shrink-0">
                <Activity className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="font-display text-sm sm:text-[15px] font-bold tracking-wide text-white uppercase">
                  Trade Initiation Monitor (Real-Time)
                </h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  100% = Automated Order Placed to Angel One SmartAPI
                </p>
              </div>
            </div>
          </div>

          {/* Right Status Pills + Admin Subscriber Filter */}
          <div className="flex flex-wrap items-center gap-2">
            {role === 'ADMIN' && (
              <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#131A26] border border-[#1E293B] px-2.5 py-1.5 text-[11px]">
                <Filter className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <label htmlFor="tim-sub-filter" className="sr-only">
                  Filter by subscriber
                </label>
                <select
                  id="tim-sub-filter"
                  value={selectedSubscriberId}
                  onChange={(e) => setSelectedSubscriberId(e.target.value)}
                  className="bg-transparent text-slate-200 font-medium focus:outline-none cursor-pointer pr-1"
                >
                  <option value="ALL" className="bg-[#0B0F19] text-slate-200">
                    All Subscribers
                  </option>
                  {subscriberOptions.map((opt) => (
                    <option key={opt.id} value={opt.id} className="bg-[#0B0F19] text-slate-200">
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tabular-nums ${
                angelConnected
                  ? 'bg-[#10B981]/12 border-[#10B981]/40 text-emerald-300'
                  : 'bg-[#EF4444]/12 border-[#EF4444]/40 text-rose-300'
              }`}
            >
              {angelConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
              SmartAPI: {angelConnected ? 'CONNECTED' : 'DISCONNECTED'}
            </span>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                emergencyStopActive
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/50 text-rose-300'
                  : masterAutoOn
                  ? 'bg-[#10B981]/12 border-[#10B981]/40 text-emerald-300'
                  : 'bg-[#EF4444]/12 border-[#EF4444]/40 text-rose-300'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  masterAutoOn && !emergencyStopActive ? 'bg-[#10B981] animate-pulse' : 'bg-[#EF4444]'
                }`}
              />
              {emergencyStopActive
                ? 'Master Auto: E-STOP'
                : `Master Auto: ${masterAutoOn ? 'ON' : 'OFF'}`}
            </span>
          </div>
        </div>

        {/* Compact 6-Milestone Legend Bar */}
        <div className="mt-3.5 pt-3 border-t border-[#1E293B]/80 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
          {MILESTONES.map((m) => (
            <div key={m.stage} className="inline-flex items-center gap-1.5 text-slate-300">
              <span className={`h-2 w-2 rounded-full ${m.dotColor}`} />
              <span className="tabular-nums font-medium">{m.fullLabel}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 2. COLUMN HEADERS (Desktop) */}
      <div className="hidden lg:grid lg:grid-cols-[240px_104px_minmax(280px,1.2fr)_minmax(240px,1fr)] gap-4 px-5 py-2.5 bg-[#0B0F19]/45 border-b border-[#1E293B] text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        <div>Instrument</div>
        <div className="text-center">Percentage</div>
        <div>Progress</div>
        <div>Status</div>
      </div>

      {/* 3. TRADE PROGRESS ROWS */}
      <div className="divide-y divide-[#1E293B]">
        {displayRows.map((row) => {
          const isBlocked = row.outcome === 'BLOCKED';
          const isPlaced = row.outcome === 'PLACED';
          const isIdle = row.outcome === 'IDLE';
          const meta = getMilestoneMeta(row.stage);

          const rowSurface = isBlocked
            ? 'bg-[#EF4444]/[0.05] ring-1 ring-inset ring-[#EF4444]/55'
            : isPlaced
            ? 'bg-[#10B981]/[0.03]'
            : 'bg-transparent';

          const badgeClasses = isBlocked
            ? 'bg-[#EF4444]/15 text-rose-300 border-[#EF4444]/50'
            : meta.badgeClass;

          const activeBarColor = isBlocked ? 'bg-[#EF4444]' : meta.barColor;

          return (
            <div
              key={row.id}
              className={`grid grid-cols-1 lg:grid-cols-[240px_104px_minmax(280px,1.2fr)_minmax(240px,1fr)] gap-3 lg:gap-4 items-center px-4 sm:px-5 py-3.5 transition-colors ${rowSurface}`}
            >
              {/* Instrument Column */}
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-[13px] font-semibold text-white truncate">
                    {row.instrument}
                  </span>
                  {!isIdle && (
                    <span
                      className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold tracking-wide border ${
                        row.side === 'SELL'
                          ? 'bg-[#EF4444]/15 text-rose-300 border-[#EF4444]/40'
                          : 'bg-[#10B981]/15 text-emerald-300 border-[#10B981]/40'
                      }`}
                    >
                      {row.side}
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400 truncate">
                  <span className="truncate">{row.strategy}</span>
                  {role === 'ADMIN' && (
                    <>
                      <span className="text-slate-600">•</span>
                      <span className="text-slate-300 font-medium shrink-0">
                        {row.subscriberLabel}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Percentage Column */}
              <div className="flex lg:flex-col items-center lg:justify-center gap-1.5">
                <span
                  className={`inline-flex items-center justify-center min-w-[62px] rounded-full border px-2.5 py-1 text-xs font-bold tabular-nums ${badgeClasses}`}
                >
                  {row.stage}%
                </span>
                {isBlocked && (
                  <span className="text-[9px] font-bold tracking-wider uppercase text-rose-400">
                    Blocked
                  </span>
                )}
              </div>

              {/* Progress Column: Stepped 0%–100% horizontal bar with 6 milestone nodes */}
              <div className="min-w-0">
                <div className="relative pt-1 pb-2">
                  {/* Track */}
                  <div className="h-2 w-full rounded-full bg-[#0B0F19] border border-[#1E293B] overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${activeBarColor}`}
                      style={{ width: `${row.stage}%` }}
                    />
                  </div>
                  {/* 6 Milestone Nodes */}
                  <div className="mt-1.5 flex items-center justify-between">
                    {MILESTONES.map((node) => {
                      const reached = row.stage >= node.stage;
                      const isCurrent = row.stage === node.stage;
                      let nodeClass = 'bg-slate-800 border-slate-600';
                      if (reached) {
                        nodeClass = isBlocked && isCurrent
                          ? 'bg-[#EF4444] border-rose-300 shadow-[0_0_8px_rgba(239,68,68,0.65)]'
                          : isBlocked
                          ? 'bg-[#EF4444]/80 border-[#EF4444]'
                          : `${node.dotColor} ${isCurrent ? 'border-white ring-2 ring-white/20' : 'border-transparent'}`;
                      }
                      return (
                        <div key={node.stage} className="flex flex-col items-center gap-0.5">
                          <span className={`h-2.5 w-2.5 rounded-full border ${nodeClass}`} />
                          <span
                            className={`text-[9px] tabular-nums leading-none ${
                              isCurrent
                                ? isBlocked
                                  ? 'text-rose-300 font-bold'
                                  : 'text-white font-bold'
                                : reached
                                ? 'text-slate-300'
                                : 'text-slate-500'
                            }`}
                          >
                            {node.stage}%
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
                <div
                  className={`text-[11px] font-medium truncate ${
                    isBlocked
                      ? 'text-rose-300'
                      : isPlaced
                      ? 'text-emerald-300'
                      : isIdle
                      ? 'text-slate-400'
                      : 'text-sky-300'
                  }`}
                >
                  {row.stageLabel}
                </div>
              </div>

              {/* Status Column */}
              <div className="min-w-0 text-[11px]">
                <div className="flex items-start gap-1.5">
                  {isPlaced ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                  ) : isBlocked ? (
                    <ShieldAlert className="h-3.5 w-3.5 text-rose-400 shrink-0 mt-0.5" />
                  ) : isIdle ? (
                    <Radar className="h-3.5 w-3.5 text-slate-400 shrink-0 mt-0.5" />
                  ) : (
                    <Clock className="h-3.5 w-3.5 text-sky-400 shrink-0 mt-0.5" />
                  )}
                  <span
                    className={`leading-snug ${
                      isBlocked ? 'text-rose-200 font-medium' : isPlaced ? 'text-emerald-200' : 'text-slate-300'
                    }`}
                  >
                    {row.statusMessage}
                  </span>
                </div>

                {/* Metadata sub-line */}
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-400 tabular-nums pl-5">
                  {row.orderId && (
                    <span className="font-mono text-emerald-300/90">ID: {row.orderId}</span>
                  )}
                  {row.quantity !== null && row.quantity !== undefined && String(row.quantity) !== '' && (
                    <span>Qty: {row.quantity}</span>
                  )}
                  {typeof row.latencyMs === 'number' && row.latencyMs > 0 && (
                    <span>{row.latencyMs}ms</span>
                  )}
                  {isPlaced && row.timestampMs > 0 && (
                    <span>{formatIstTime(row.timestampMs, row.timestampIso)}</span>
                  )}
                  {row.outcome === 'PROCESSING' && (
                    <span className="text-sky-300/90">{formatElapsed(row.timestampMs, nowMs)}</span>
                  )}
                  {isBlocked && row.timestampMs > 0 && (
                    <span>{formatIstTime(row.timestampMs, row.timestampIso)}</span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 4. FOOTER SUMMARY BAR */}
      <div className="px-4 sm:px-5 py-2.5 bg-[#0B0F19]/85 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 tabular-nums">
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <span className="h-2 w-2 rounded-full bg-[#10B981]" />
            Placed (100%): <strong className="text-emerald-300">{summaryCounts.placed}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <span className="h-2 w-2 rounded-full bg-sky-400" />
            Processing: <strong className="text-sky-300">{summaryCounts.processing}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <span className="h-2 w-2 rounded-full bg-[#EF4444]" />
            Blocked: <strong className="text-rose-300">{summaryCounts.blocked}</strong>
          </span>
        </div>

        <div className="inline-flex items-center gap-1.5 text-slate-400 tabular-nums">
          {angelConnected ? (
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
          )}
          <span>
            Angel One API Static IP:{' '}
            <strong className={angelConnected ? 'text-slate-200 font-mono' : 'text-rose-300 font-mono'}>
              {staticIpLabel}
            </strong>
            {' · '}
            <span className={angelConnected ? 'text-emerald-400 font-medium' : 'text-rose-400 font-medium'}>
              {angelConnected ? 'Active' : 'Offline'}
            </span>
          </span>
        </div>
      </div>
    </section>
  );
};
