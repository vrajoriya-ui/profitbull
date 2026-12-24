import { getDb } from './db';

// ============================================================================
// PART A & PART D — Global Risk Protection, Dynamic TSL, Breakeven Auto-Lock,
// Daily Hard Square-Off (15:15 IST), No-Trade Zones, Trend Confirmation,
// Daily Max Loss Kill Switch (2%), Engine Cooldown, & Options Slippage Guard.
// ============================================================================

export interface GlobalRiskProtectionConfig {
  // PART A.1: Universal Dynamic Trailing Stop Loss
  tslAtrMultiplier: number; // Default 1.5x ATR
  tslFallbackPct: number; // Default 1.0% when ATR unavailable
  tslFallbackPoints: number; // Default 20 pts when ATR unavailable
  // PART A.2: Uncapped winners (disables fixed Take-Profit auto-exits)
  uncappedWinnersEnabled: boolean; // Default true
  // PART A.3: Mandatory Daily Hard Square-Off time (IST HH:mm)
  hardSquareOffTimeIst: string; // Default '15:15'
  // PART D.8: Cost-to-Cost (Breakeven) Auto-Lock
  breakevenTriggerPct: number; // Default 0.5% unrealized profit
  breakevenChargesBufferPct: number; // Default 0.12% brokerage/STT/charges buffer
  // PART D.9: Time-of-Day & Sideways Market Filter
  blockOpeningStartIst: string; // Default '09:15'
  blockOpeningEndIst: string; // Default '09:25'
  blockLunchChopEnabled: boolean; // Default true
  blockLunchStartIst: string; // Default '12:00'
  blockLunchEndIst: string; // Default '13:15'
  requireTrendConfirmation: boolean; // Default true (ADX > 20 or VWAP alignment when metadata present)
  // PART D.10: Daily Max Loss Kill Switch & Consecutive Loss Cooldown
  dailyMaxLossKillSwitchPct: number; // Default 2.0% of configured capital
  defaultCapitalInr: number; // Default 100000 INR fallback if not configured elsewhere
  consecutiveLossCooldownCount: number; // Default 2 consecutive stop-losses
  consecutiveLossCooldownMin: number; // Default 20 minutes
  // PART D.11: Options Slippage & Spread Guard
  slippageGuardPct: number; // Default 0.3%
  // PART B.5: Auto-Pause Weak Engines (default ON)
  autoPauseWeakEngines: boolean;
  updatedBy: string;
  updatedAt: string;
}

export const DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG: GlobalRiskProtectionConfig = {
  tslAtrMultiplier: 1.5,
  tslFallbackPct: 1.0,
  tslFallbackPoints: 20,
  uncappedWinnersEnabled: true,
  hardSquareOffTimeIst: '15:15',
  breakevenTriggerPct: 0.5,
  breakevenChargesBufferPct: 0.12,
  blockOpeningStartIst: '09:15',
  blockOpeningEndIst: '09:25',
  blockLunchChopEnabled: true,
  blockLunchStartIst: '12:00',
  blockLunchEndIst: '13:15',
  requireTrendConfirmation: true,
  dailyMaxLossKillSwitchPct: 2.0,
  defaultCapitalInr: 100000,
  consecutiveLossCooldownCount: 2,
  consecutiveLossCooldownMin: 20,
  slippageGuardPct: 0.3,
  autoPauseWeakEngines: true,
  updatedBy: 'system',
  updatedAt: new Date(0).toISOString(),
};

export interface UniversalTslEvaluationInput {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  currentPrice: number;
  highWaterMark: number;
  currentStopLoss: number;
  atr?: number | null;
  chargesBufferInr?: number | null;
  quantity?: number | null;
}

export interface UniversalTslEvaluationResult {
  nextHighWaterMark: number;
  nextStopLoss: number;
  breakevenFloor: number;
  breakevenLocked: boolean;
  trailDistance: number;
  trailSource: 'ATR_1.5X' | 'FALLBACK_PCT_OR_PTS';
  triggered: boolean;
  triggerReason: 'BREAKEVEN_SL_HIT' | 'TRAILING_SL_HIT' | 'SL_HIT' | null;
}

export interface EngineCooldownState {
  engineKey: string;
  consecutiveLosses: number;
  cooldownUntilMs: number;
  isCoolingDown: boolean;
  remainingMinutes: number;
  lastOutcomeAt: string | null;
}

let tablesReady = false;

function ensureRiskProtectionTables(): void {
  if (tablesReady) return;
  try {
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS Global_Risk_Protection_Config (
        id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_by TEXT NOT NULL DEFAULT 'system',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS Engine_Loss_Cooldowns (
        engine_key TEXT PRIMARY KEY,
        consecutive_losses INTEGER NOT NULL DEFAULT 0,
        cooldown_until_ms INTEGER NOT NULL DEFAULT 0,
        last_outcome_at TEXT
      );
    `);
    tablesReady = true;
  } catch (err: any) {
    console.error(`[RISK_PROTECTION][SQLITE_INIT] ${err?.message || err}`);
  }
}

function clampNum(raw: unknown, min: number, max: number, fallback: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Number(Math.min(max, Math.max(min, num)).toFixed(4));
}

function sanitizeHhMm(raw: unknown, fallback: string): string {
  const s = String(raw ?? '').trim();
  return /^\d{2}:\d{2}$/.test(s) ? s : fallback;
}

function parseHhMmToMinutes(hhmm: string, fallbackMinutes: number): number {
  const match = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackMinutes;
  }
  return h * 60 + m;
}

function roundToTick(price: number, tick = 0.05): number {
  const safeTick = tick >= 0.01 ? tick : 0.05;
  return Number(Math.max(safeTick, Math.round(price / safeTick) * safeTick).toFixed(2));
}

export function getIstClockParts(date = new Date()): {
  dateStr: string;
  dayOfWeek: number; // 0=Sun..6=Sat
  isWeekday: boolean;
  minutesOfDay: number;
  hhmm: string;
} {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = ist.getUTCHours();
  const min = ist.getUTCMinutes();
  return {
    dateStr: `${yyyy}-${mm}-${dd}`,
    dayOfWeek: ist.getUTCDay(),
    isWeekday: ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5,
    minutesOfDay: hh * 60 + min,
    hhmm: `${String(hh).padStart(2, '0')}:${String(min).padStart(2, '0')}`,
  };
}

export function getGlobalRiskProtectionConfig(): GlobalRiskProtectionConfig {
  ensureRiskProtectionTables();
  try {
    const db = getDb();
    const row = db
      .prepare(`SELECT payload_json, updated_by, updated_at FROM Global_Risk_Protection_Config WHERE id = 'global' LIMIT 1`)
      .get() as { payload_json?: string; updated_by?: string; updated_at?: string } | undefined;
    if (row?.payload_json) {
      const parsed = JSON.parse(row.payload_json) as Partial<GlobalRiskProtectionConfig>;
      return {
        ...DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG,
        ...parsed,
        tslAtrMultiplier: clampNum(
          parsed.tslAtrMultiplier,
          0.5,
          5.0,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.tslAtrMultiplier
        ),
        tslFallbackPct: clampNum(
          parsed.tslFallbackPct,
          0.1,
          10.0,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.tslFallbackPct
        ),
        tslFallbackPoints: clampNum(
          parsed.tslFallbackPoints,
          1,
          500,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.tslFallbackPoints
        ),
        uncappedWinnersEnabled:
          typeof parsed.uncappedWinnersEnabled === 'boolean'
            ? parsed.uncappedWinnersEnabled
            : DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.uncappedWinnersEnabled,
        hardSquareOffTimeIst: sanitizeHhMm(
          parsed.hardSquareOffTimeIst,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.hardSquareOffTimeIst
        ),
        breakevenTriggerPct: clampNum(
          parsed.breakevenTriggerPct,
          0.1,
          10.0,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.breakevenTriggerPct
        ),
        breakevenChargesBufferPct: clampNum(
          parsed.breakevenChargesBufferPct,
          0.0,
          1.5,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.breakevenChargesBufferPct
        ),
        blockOpeningStartIst: sanitizeHhMm(
          parsed.blockOpeningStartIst,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.blockOpeningStartIst
        ),
        blockOpeningEndIst: sanitizeHhMm(
          parsed.blockOpeningEndIst,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.blockOpeningEndIst
        ),
        blockLunchChopEnabled:
          typeof parsed.blockLunchChopEnabled === 'boolean'
            ? parsed.blockLunchChopEnabled
            : DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.blockLunchChopEnabled,
        blockLunchStartIst: sanitizeHhMm(
          parsed.blockLunchStartIst,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.blockLunchStartIst
        ),
        blockLunchEndIst: sanitizeHhMm(
          parsed.blockLunchEndIst,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.blockLunchEndIst
        ),
        requireTrendConfirmation:
          typeof parsed.requireTrendConfirmation === 'boolean'
            ? parsed.requireTrendConfirmation
            : DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.requireTrendConfirmation,
        dailyMaxLossKillSwitchPct: clampNum(
          parsed.dailyMaxLossKillSwitchPct,
          0.25,
          15.0,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.dailyMaxLossKillSwitchPct
        ),
        defaultCapitalInr: clampNum(
          parsed.defaultCapitalInr,
          1000,
          50000000,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.defaultCapitalInr
        ),
        consecutiveLossCooldownCount: Math.floor(
          clampNum(
            parsed.consecutiveLossCooldownCount,
            1,
            10,
            DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.consecutiveLossCooldownCount
          )
        ),
        consecutiveLossCooldownMin: Math.floor(
          clampNum(
            parsed.consecutiveLossCooldownMin,
            1,
            240,
            DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.consecutiveLossCooldownMin
          )
        ),
        slippageGuardPct: clampNum(
          parsed.slippageGuardPct,
          0.05,
          5.0,
          DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.slippageGuardPct
        ),
        autoPauseWeakEngines:
          typeof parsed.autoPauseWeakEngines === 'boolean'
            ? parsed.autoPauseWeakEngines
            : DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG.autoPauseWeakEngines,
        updatedBy: row.updated_by || parsed.updatedBy || 'system',
        updatedAt: row.updated_at || parsed.updatedAt || new Date().toISOString(),
      };
    }
  } catch (err: any) {
    console.error(`[RISK_PROTECTION][READ_ERR] ${err?.message || err}`);
  }
  return { ...DEFAULT_GLOBAL_RISK_PROTECTION_CONFIG };
}

export function updateGlobalRiskProtectionConfig(
  patch: Partial<GlobalRiskProtectionConfig>,
  updatedBy = 'admin'
): GlobalRiskProtectionConfig {
  ensureRiskProtectionTables();
  const current = getGlobalRiskProtectionConfig();
  const nowIso = new Date().toISOString();
  const next: GlobalRiskProtectionConfig = {
    tslAtrMultiplier: clampNum(patch.tslAtrMultiplier, 0.5, 5.0, current.tslAtrMultiplier),
    tslFallbackPct: clampNum(patch.tslFallbackPct, 0.1, 10.0, current.tslFallbackPct),
    tslFallbackPoints: clampNum(patch.tslFallbackPoints, 1, 500, current.tslFallbackPoints),
    uncappedWinnersEnabled:
      typeof patch.uncappedWinnersEnabled === 'boolean'
        ? patch.uncappedWinnersEnabled
        : current.uncappedWinnersEnabled,
    hardSquareOffTimeIst: sanitizeHhMm(
      patch.hardSquareOffTimeIst,
      current.hardSquareOffTimeIst
    ),
    breakevenTriggerPct: clampNum(
      patch.breakevenTriggerPct,
      0.1,
      10.0,
      current.breakevenTriggerPct
    ),
    breakevenChargesBufferPct: clampNum(
      patch.breakevenChargesBufferPct,
      0.0,
      1.5,
      current.breakevenChargesBufferPct
    ),
    blockOpeningStartIst: sanitizeHhMm(
      patch.blockOpeningStartIst,
      current.blockOpeningStartIst
    ),
    blockOpeningEndIst: sanitizeHhMm(patch.blockOpeningEndIst, current.blockOpeningEndIst),
    blockLunchChopEnabled:
      typeof patch.blockLunchChopEnabled === 'boolean'
        ? patch.blockLunchChopEnabled
        : current.blockLunchChopEnabled,
    blockLunchStartIst: sanitizeHhMm(patch.blockLunchStartIst, current.blockLunchStartIst),
    blockLunchEndIst: sanitizeHhMm(patch.blockLunchEndIst, current.blockLunchEndIst),
    requireTrendConfirmation:
      typeof patch.requireTrendConfirmation === 'boolean'
        ? patch.requireTrendConfirmation
        : current.requireTrendConfirmation,
    dailyMaxLossKillSwitchPct: clampNum(
      patch.dailyMaxLossKillSwitchPct,
      0.25,
      15.0,
      current.dailyMaxLossKillSwitchPct
    ),
    defaultCapitalInr: clampNum(
      patch.defaultCapitalInr,
      1000,
      50000000,
      current.defaultCapitalInr
    ),
    consecutiveLossCooldownCount: Math.floor(
      clampNum(
        patch.consecutiveLossCooldownCount,
        1,
        10,
        current.consecutiveLossCooldownCount
      )
    ),
    consecutiveLossCooldownMin: Math.floor(
      clampNum(
        patch.consecutiveLossCooldownMin,
        1,
        240,
        current.consecutiveLossCooldownMin
      )
    ),
    slippageGuardPct: clampNum(patch.slippageGuardPct, 0.05, 5.0, current.slippageGuardPct),
    autoPauseWeakEngines:
      typeof patch.autoPauseWeakEngines === 'boolean'
        ? patch.autoPauseWeakEngines
        : current.autoPauseWeakEngines,
    updatedBy,
    updatedAt: nowIso,
  };

  try {
    const db = getDb();
    db.prepare(
      `INSERT INTO Global_Risk_Protection_Config (id, payload_json, updated_by, updated_at)
       VALUES ('global', ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).run(JSON.stringify(next), updatedBy, nowIso);
  } catch (err: any) {
    console.error(`[RISK_PROTECTION][WRITE_ERR] ${err?.message || err}`);
  }

  return next;
}

/**
 * PART A.1 (Universal Monotonic Dynamic TSL) + PART D.8 (Cost-to-Cost Breakeven Auto-Lock).
 * - Uses 1.5x ATR when ATR > 0; otherwise falls back to max(1% of price, min(20 pts, 20% of entry)).
 * - When unrealized profit reaches +0.5% (configurable), shifts SL strictly to Entry + brokerage buffer.
 * - Strictly monotonic: LONG SL can ONLY move up; SHORT SL can ONLY move down.
 */
export function evaluateUniversalMonotonicTslAndBreakeven(
  input: UniversalTslEvaluationInput,
  cfgOverride?: GlobalRiskProtectionConfig
): UniversalTslEvaluationResult {
  const cfg = cfgOverride || getGlobalRiskProtectionConfig();
  const entry = Math.max(0.05, Number(input.entryPrice) || 0.05);
  const current = Math.max(0.05, Number(input.currentPrice) || entry);
  const prevSl = Number.isFinite(Number(input.currentStopLoss))
    ? Number(input.currentStopLoss)
    : input.side === 'LONG'
    ? entry * 0.99
    : entry * 1.01;
  const hasAtr = typeof input.atr === 'number' && Number.isFinite(input.atr) && input.atr > 0;

  // Fallback distance: 1% or 20 points (capped safely for low-premium options so SL never jumps above entry)
  const pctDist = Math.max(entry, current) * (cfg.tslFallbackPct / 100);
  const ptsDist = Math.min(cfg.tslFallbackPoints, Math.max(entry, current) * 0.25);
  const trailDistance = hasAtr
    ? Math.max(0.25, Number(input.atr) * cfg.tslAtrMultiplier)
    : Math.max(0.25, Math.max(pctDist, ptsDist));
  const trailSource = hasAtr ? 'ATR_1.5X' : 'FALLBACK_PCT_OR_PTS';

  // Cost-to-cost charges buffer per unit
  const pctBuffer = entry * (cfg.breakevenChargesBufferPct / 100);
  const explicitBuffer =
    typeof input.chargesBufferInr === 'number' &&
    input.chargesBufferInr > 0 &&
    typeof input.quantity === 'number' &&
    input.quantity > 0
      ? input.chargesBufferInr / input.quantity
      : 0;
  const unitBuffer = Math.max(pctBuffer, explicitBuffer, 0.05);

  if (input.side === 'LONG') {
    const prevPeak = Math.max(
      entry,
      Number.isFinite(Number(input.highWaterMark)) ? Number(input.highWaterMark) : entry
    );
    const nextHighWaterMark = Math.max(prevPeak, current);
    const unrealizedGainPct = ((nextHighWaterMark - entry) / entry) * 100;
    const breakevenFloor = roundToTick(entry + unitBuffer);

    let nextStopLoss = prevSl;
    let breakevenLocked = prevSl >= breakevenFloor;

    // PART D.8: Auto-lock Breakeven once +0.5% unrealized profit reached
    if (unrealizedGainPct >= cfg.breakevenTriggerPct) {
      nextStopLoss = Math.max(nextStopLoss, breakevenFloor);
      breakevenLocked = true;
    }

    // PART A.1: Dynamic trailing stop strictly moves UP only after entry is surpassed
    if (unrealizedGainPct >= cfg.breakevenTriggerPct) {
      const candidateTrailSl = roundToTick(nextHighWaterMark - trailDistance);
      // Only tighten monotonically (never loosen/widen)
      nextStopLoss = Math.max(nextStopLoss, candidateTrailSl);
    }

    nextStopLoss = roundToTick(Math.max(prevSl, nextStopLoss));
    const triggered = current <= nextStopLoss;
    const triggerReason = triggered
      ? nextStopLoss > breakevenFloor + 0.05
        ? 'TRAILING_SL_HIT'
        : breakevenLocked
        ? 'BREAKEVEN_SL_HIT'
        : 'SL_HIT'
      : null;

    return {
      nextHighWaterMark: roundToTick(nextHighWaterMark),
      nextStopLoss,
      breakevenFloor,
      breakevenLocked,
      trailDistance: Number(trailDistance.toFixed(2)),
      trailSource,
      triggered,
      triggerReason,
    };
  }

  // SHORT side (monotonic downward SL)
  const prevTrough = Math.min(
    entry,
    Number.isFinite(Number(input.highWaterMark)) && Number(input.highWaterMark) > 0
      ? Number(input.highWaterMark)
      : entry
  );
  const nextHighWaterMark = Math.min(prevTrough, current);
  const unrealizedGainPct = ((entry - nextHighWaterMark) / entry) * 100;
  const breakevenFloor = roundToTick(Math.max(0.05, entry - unitBuffer));

  let nextStopLoss = prevSl;
  let breakevenLocked = prevSl <= breakevenFloor;

  if (unrealizedGainPct >= cfg.breakevenTriggerPct) {
    nextStopLoss = Math.min(nextStopLoss, breakevenFloor);
    breakevenLocked = true;
    const candidateTrailSl = roundToTick(nextHighWaterMark + trailDistance);
    nextStopLoss = Math.min(nextStopLoss, candidateTrailSl);
  }

  nextStopLoss = roundToTick(Math.min(prevSl, nextStopLoss));
  const triggered = current >= nextStopLoss;
  const triggerReason = triggered
    ? nextStopLoss < breakevenFloor - 0.05
      ? 'TRAILING_SL_HIT'
      : breakevenLocked
      ? 'BREAKEVEN_SL_HIT'
      : 'SL_HIT'
    : null;

  return {
    nextHighWaterMark: roundToTick(nextHighWaterMark),
    nextStopLoss,
    breakevenFloor,
    breakevenLocked,
    trailDistance: Number(trailDistance.toFixed(2)),
    trailSource,
    triggered,
    triggerReason,
  };
}

/**
 * PART A.3: Mandatory Daily Hard Square-Off check (default 15:15 IST Mon–Fri).
 * Closes ALL open positions (including profitable trades) and blocks new entries after cutoff.
 */
export function isPostHardSquareOffBlockedIst(
  now = new Date(),
  cfgOverride?: GlobalRiskProtectionConfig
): { blocked: boolean; cutoffTimeIst: string; currentTimeIst: string } {
  const cfg = cfgOverride || getGlobalRiskProtectionConfig();
  const ist = getIstClockParts(now);
  const cutoffMins = parseHhMmToMinutes(cfg.hardSquareOffTimeIst, 15 * 60 + 15);
  return {
    blocked: ist.isWeekday && ist.minutesOfDay >= cutoffMins,
    cutoffTimeIst: cfg.hardSquareOffTimeIst,
    currentTimeIst: ist.hhmm,
  };
}

/**
 * PART D.9: Time-of-Day No-Trade Zones (09:15–09:25 IST & optional 12:00–13:15 IST lunch chop)
 * plus optional ADX > 20 / VWAP trend confirmation when indicator metadata is supplied.
 */
export function checkWebhookNoTradeZoneAndTrend(params: {
  now?: Date;
  exchange: string;
  mappedAction: 'CE' | 'PE';
  adx?: number | null;
  vwap?: number | null;
  signalPrice?: number | null;
  trend?: string | null;
}): { allowed: boolean; status?: 'BLOCKED_NO_TRADE_ZONE' | 'BLOCKED_TREND_FILTER'; reason?: string } {
  const cfg = getGlobalRiskProtectionConfig();
  const now = params.now || new Date();
  const ist = getIstClockParts(now);
  const exch = params.exchange.toUpperCase();

  // Apply Indian equity/index no-trade zones to NSE/NFO/BSE/BFO
  if (exch === 'NFO' || exch === 'NSE' || exch === 'BFO' || exch === 'BSE') {
    const openStart = parseHhMmToMinutes(cfg.blockOpeningStartIst, 9 * 60 + 15);
    const openEnd = parseHhMmToMinutes(cfg.blockOpeningEndIst, 9 * 60 + 25);
    if (ist.isWeekday && ist.minutesOfDay >= openStart && ist.minutesOfDay < openEnd) {
      return {
        allowed: false,
        status: 'BLOCKED_NO_TRADE_ZONE',
        reason: `Opening whipsaw filter active (${cfg.blockOpeningStartIst}–${cfg.blockOpeningEndIst} IST). Current time: ${ist.hhmm} IST.`,
      };
    }

    if (cfg.blockLunchChopEnabled) {
      const lunchStart = parseHhMmToMinutes(cfg.blockLunchStartIst, 12 * 60);
      const lunchEnd = parseHhMmToMinutes(cfg.blockLunchEndIst, 13 * 60 + 15);
      if (ist.isWeekday && ist.minutesOfDay >= lunchStart && ist.minutesOfDay < lunchEnd) {
        return {
          allowed: false,
          status: 'BLOCKED_NO_TRADE_ZONE',
          reason: `Lunch-hour sideways chop filter active (${cfg.blockLunchStartIst}–${cfg.blockLunchEndIst} IST). Current time: ${ist.hhmm} IST.`,
        };
      }
    }
  }

  // PART D.9: Require trend confirmation ONLY when indicator metadata is supplied in payload
  if (cfg.requireTrendConfirmation) {
    const hasAdx = typeof params.adx === 'number' && Number.isFinite(params.adx);
    const hasVwap =
      typeof params.vwap === 'number' &&
      Number.isFinite(params.vwap) &&
      typeof params.signalPrice === 'number' &&
      Number.isFinite(params.signalPrice);
    const cleanTrend = String(params.trend || '').trim().toUpperCase();
    const hasTrend = cleanTrend === 'BULLISH' || cleanTrend === 'BEARISH' || cleanTrend === 'SIDEWAYS';

    if (hasAdx || hasVwap || hasTrend) {
      const adxOk = hasAdx && Number(params.adx) > 20;
      const vwapOk =
        hasVwap &&
        (params.mappedAction === 'CE'
          ? Number(params.signalPrice) >= Number(params.vwap)
          : Number(params.signalPrice) <= Number(params.vwap));
      const trendOk =
        hasTrend &&
        ((params.mappedAction === 'CE' && cleanTrend === 'BULLISH') ||
          (params.mappedAction === 'PE' && cleanTrend === 'BEARISH'));

      if (cleanTrend === 'SIDEWAYS' && !adxOk) {
        return {
          allowed: false,
          status: 'BLOCKED_TREND_FILTER',
          reason: `Sideways market detected (trend=SIDEWAYS${hasAdx ? `, ADX=${params.adx}` : ''}). Entry blocked to prevent chop loss.`,
        };
      }

      if (!adxOk && !vwapOk && !trendOk) {
        const parts: string[] = [];
        if (hasAdx) parts.push(`ADX=${params.adx} (req > 20)`);
        if (hasVwap) parts.push(`price=${params.signalPrice} vs VWAP=${params.vwap}`);
        if (hasTrend) parts.push(`trend=${cleanTrend}`);
        return {
          allowed: false,
          status: 'BLOCKED_TREND_FILTER',
          reason: `Trend confirmation failed for BUY_${params.mappedAction} (${parts.join(', ')}).`,
        };
      }
    }
  }

  return { allowed: true };
}

/**
 * PART D.10: Daily Max Loss Kill Switch (default 2% of configured capital).
 */
export function checkDailyMaxLossKillSwitch(params: {
  realizedDailyPnl: number;
  capitalInr?: number | null;
}): { breached: boolean; maxLossInr: number; pct: number; capitalInr: number } {
  const cfg = getGlobalRiskProtectionConfig();
  const capitalInr =
    typeof params.capitalInr === 'number' && params.capitalInr > 0
      ? params.capitalInr
      : cfg.defaultCapitalInr;
  const maxLossInr = Number(((capitalInr * cfg.dailyMaxLossKillSwitchPct) / 100).toFixed(2));
  return {
    breached: params.realizedDailyPnl <= -Math.abs(maxLossInr),
    maxLossInr,
    pct: cfg.dailyMaxLossKillSwitchPct,
    capitalInr,
  };
}

/**
 * PART D.10: Record trade close outcome for per-engine consecutive SL cooldown.
 * 2 consecutive stop-losses -> 20-minute cooldown before next new entry.
 */
export function recordEngineTradeOutcome(
  engineKey: string,
  pnl: number,
  isStopLoss: boolean
): EngineCooldownState {
  ensureRiskProtectionTables();
  const cfg = getGlobalRiskProtectionConfig();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const db = getDb();

  let prevConsecutive = 0;
  let prevCooldownUntil = 0;
  try {
    const existing = db
      .prepare(
        `SELECT consecutive_losses, cooldown_until_ms FROM Engine_Loss_Cooldowns WHERE engine_key = ? LIMIT 1`
      )
      .get(engineKey) as { consecutive_losses?: number; cooldown_until_ms?: number } | undefined;
    prevConsecutive = Number(existing?.consecutive_losses || 0);
    prevCooldownUntil = Number(existing?.cooldown_until_ms || 0);
  } catch {
    // Ignore read error
  }

  let nextConsecutive = prevConsecutive;
  let nextCooldownUntil = prevCooldownUntil;

  if (pnl < 0 && isStopLoss) {
    nextConsecutive = prevConsecutive + 1;
    if (nextConsecutive >= cfg.consecutiveLossCooldownCount) {
      nextCooldownUntil = nowMs + cfg.consecutiveLossCooldownMin * 60 * 1000;
    }
  } else if (pnl > 0) {
    nextConsecutive = 0;
    if (nowMs >= prevCooldownUntil) {
      nextCooldownUntil = 0;
    }
  }

  try {
    db.prepare(
      `INSERT INTO Engine_Loss_Cooldowns (engine_key, consecutive_losses, cooldown_until_ms, last_outcome_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(engine_key) DO UPDATE SET
         consecutive_losses = excluded.consecutive_losses,
         cooldown_until_ms = excluded.cooldown_until_ms,
         last_outcome_at = excluded.last_outcome_at`
    ).run(engineKey, nextConsecutive, nextCooldownUntil, nowIso);
  } catch (err: any) {
    console.error(`[RISK_PROTECTION][COOLDOWN_WRITE_ERR] ${err?.message || err}`);
  }

  const remainingMs = Math.max(0, nextCooldownUntil - nowMs);
  return {
    engineKey,
    consecutiveLosses: nextConsecutive,
    cooldownUntilMs: nextCooldownUntil,
    isCoolingDown: remainingMs > 0,
    remainingMinutes: Math.ceil(remainingMs / 60000),
    lastOutcomeAt: nowIso,
  };
}

export function getEngineCooldownStatus(engineKey: string): EngineCooldownState {
  ensureRiskProtectionTables();
  const nowMs = Date.now();
  try {
    const db = getDb();
    const row = db
      .prepare(
        `SELECT consecutive_losses, cooldown_until_ms, last_outcome_at FROM Engine_Loss_Cooldowns WHERE engine_key = ? LIMIT 1`
      )
      .get(engineKey) as
      | { consecutive_losses?: number; cooldown_until_ms?: number; last_outcome_at?: string }
      | undefined;
    const cooldownUntilMs = Number(row?.cooldown_until_ms || 0);
    const remainingMs = Math.max(0, cooldownUntilMs - nowMs);
    return {
      engineKey,
      consecutiveLosses: Number(row?.consecutive_losses || 0),
      cooldownUntilMs,
      isCoolingDown: remainingMs > 0,
      remainingMinutes: Math.ceil(remainingMs / 60000),
      lastOutcomeAt: row?.last_outcome_at || null,
    };
  } catch {
    return {
      engineKey,
      consecutiveLosses: 0,
      cooldownUntilMs: 0,
      isCoolingDown: false,
      remainingMinutes: 0,
      lastOutcomeAt: null,
    };
  }
}

export function clearEngineCooldown(engineKey: string): void {
  ensureRiskProtectionTables();
  try {
    getDb()
      .prepare(
        `UPDATE Engine_Loss_Cooldowns SET consecutive_losses = 0, cooldown_until_ms = 0 WHERE engine_key = ?`
      )
      .run(engineKey);
  } catch {
    // Non-fatal
  }
}

/**
 * PART D.11: Options Slippage & Spread Guard.
 * Compares incoming TradingView signal price with live option/underlying LTP.
 * Rejects order with `SKIPPED_HIGH_SLIPPAGE` if deviation exceeds threshold (default 0.3%).
 */
export function checkOptionSlippageGuard(params: {
  signalPrice: number | null | undefined;
  liveLtp: number | null | undefined;
}): {
  ok: boolean;
  deviationPct: number | null;
  thresholdPct: number;
  reason?: string;
} {
  const cfg = getGlobalRiskProtectionConfig();
  const sig = Number(params.signalPrice);
  const ltp = Number(params.liveLtp);
  if (!Number.isFinite(sig) || sig <= 0 || !Number.isFinite(ltp) || ltp <= 0) {
    return { ok: true, deviationPct: null, thresholdPct: cfg.slippageGuardPct };
  }
  const deviationPct = Number(((Math.abs(ltp - sig) / sig) * 100).toFixed(3));
  if (deviationPct > cfg.slippageGuardPct) {
    return {
      ok: false,
      deviationPct,
      thresholdPct: cfg.slippageGuardPct,
      reason: `Slippage guard triggered: signalPrice=₹${sig.toFixed(2)}, liveLTP=₹${ltp.toFixed(2)}, deviation=${deviationPct}% > max ${cfg.slippageGuardPct}%.`,
    };
  }
  return { ok: true, deviationPct, thresholdPct: cfg.slippageGuardPct };
}
