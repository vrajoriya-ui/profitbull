import { getAdminFirestore } from './firebaseAdminFirestore.ts';
import { getDb } from './db.ts';
import { angelBrokerService, roundToTick } from './angelBrokerService.ts';
import { isEnginePausedToPaper, notifyEngineTradeClosed } from './enginePerformanceService.ts';
import {
  isTradeDateExpiryDay,
  toIstClockString,
  writeClosedTradeToFirestore,
} from './tradeHistoryFirestoreStore.ts';
import {
  DEFAULT_GAMMA_BLAST_CONFIG,
  DEFAULT_GAMMA_BLAST_SYMBOLS,
  GAMMA_BLAST_ALL_INDICES,
  GAMMA_BLAST_INDEX_META,
  type GammaBlastCandle,
  type GammaBlastConfig,
  type GammaBlastExpiryCycle,
  type GammaBlastExpiryInfo,
  type GammaBlastIndexSymbol,
  type GammaBlastPosition,
  type GammaBlastScanSnapshot,
  type GammaBlastStatusResponse,
  type GammaBlastSymbolsConfig,
} from '../src/types/gammaBlast.ts';

// ============================================================================
// ISOLATED GAMMA BLAST EXECUTION ENGINE
// Strictly independent from TradingView webhooks and server/webhookAtrSlWatcher.ts.
// Manages ONLY orders/positions tagged with strategyTag === "GAMMA_BLAST".
// Supports all 8 NSE (NFO) and BSE (BFO) indices with auto nearest-expiry selection.
// Fails closed on startup (enabled: false), stale sessions, or API errors.
// ============================================================================

const CONFIG_COLLECTION = 'admin_config';
const CONFIG_DOC_ID = 'gamma_blast_engine';
const POSITIONS_COLLECTION = 'gamma_blast_positions';
const MAX_LOGS = 50;
const TICK_INTERVAL_MS = 15_000;
const SQUEEZE_THRESHOLD_RATIO = 3.5;

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function getIstParts(nowMs = Date.now()): { date: string; hhmm: string; minutesOfDay: number; timeStr: string } {
  const istMs = nowMs + 5.5 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = d.getUTCHours();
  const min = d.getUTCMinutes();
  const sec = d.getUTCSeconds();
  const hhStr = String(hh).padStart(2, '0');
  const minStr = String(min).padStart(2, '0');
  const secStr = String(sec).padStart(2, '0');
  return {
    date: `${yyyy}-${mm}-${dd}`,
    hhmm: `${hhStr}:${minStr}`,
    minutesOfDay: hh * 60 + min,
    timeStr: `${hhStr}:${minStr}:${secStr}`,
  };
}

function parseHhmmToMinutes(val: string, fallback: number): number {
  if (!HHMM_RE.test(val)) return fallback;
  const [hh, mm] = val.split(':').map(Number);
  return hh * 60 + mm;
}

function formatAngelDateTime(ms: number): string {
  const istMs = ms + 5.5 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function toIsoDateIst(ms: number): string {
  const istMs = ms + 5.5 * 60 * 60 * 1000;
  const d = new Date(istMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function isLastWeekdayOfMonthIst(year: number, monthIdx: number, day: number, targetWeekday: number): boolean {
  const d = new Date(Date.UTC(year, monthIdx, day));
  if (d.getUTCDay() !== targetWeekday) return false;
  const nextWeek = new Date(Date.UTC(year, monthIdx, day + 7));
  return nextWeek.getUTCMonth() !== monthIdx;
}

function getLastWeekdayOfMonthUtc(year: number, monthIdx: number, targetWeekday: number): Date {
  const lastDay = new Date(Date.UTC(year, monthIdx + 1, 0));
  const diff = (lastDay.getUTCDay() - targetWeekday + 7) % 7;
  return new Date(Date.UTC(year, monthIdx, lastDay.getUTCDate() - diff));
}

function computeFallbackScheduleExpiry(indexSymbol: GammaBlastIndexSymbol): {
  expiryIso: string;
  expiryMs: number;
  dte: number;
  isTodayExpiry: boolean;
  expiryCycle: GammaBlastExpiryCycle;
} {
  const meta = GAMMA_BLAST_INDEX_META[indexSymbol];
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const nowIst = new Date(Date.now() + istOffsetMs);
  const y = nowIst.getUTCFullYear();
  const m = nowIst.getUTCMonth();
  const day = nowIst.getUTCDate();
  const todayUtc = Date.UTC(y, m, day);

  let targetDateUtc: Date;
  if (meta.hasWeekly) {
    const dow = nowIst.getUTCDay();
    const delta = (meta.expiryWeekday - dow + 7) % 7;
    targetDateUtc = new Date(Date.UTC(y, m, day + delta));
  } else {
    let candidate = getLastWeekdayOfMonthUtc(y, m, meta.expiryWeekday);
    if (candidate.getTime() < todayUtc) {
      candidate = getLastWeekdayOfMonthUtc(y, m + 1, meta.expiryWeekday);
    }
    targetDateUtc = candidate;
  }

  const expiryMs = targetDateUtc.getTime() + (15 * 60 + 30) * 60 * 1000 - istOffsetMs;
  const dte = Math.max(0, Math.round((targetDateUtc.getTime() - todayUtc) / (24 * 60 * 60 * 1000)));
  const isMonthly = isLastWeekdayOfMonthIst(
    targetDateUtc.getUTCFullYear(),
    targetDateUtc.getUTCMonth(),
    targetDateUtc.getUTCDate(),
    meta.expiryWeekday
  );
  const yyyy = targetDateUtc.getUTCFullYear();
  const mm = String(targetDateUtc.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(targetDateUtc.getUTCDate()).padStart(2, '0');
  return {
    expiryIso: `${yyyy}-${mm}-${dd}`,
    expiryMs,
    dte,
    isTodayExpiry: dte === 0,
    expiryCycle: meta.hasWeekly ? (isMonthly ? 'MONTHLY' : 'WEEKLY') : 'MONTHLY',
  };
}

function classifyExpiryCycle(indexSymbol: GammaBlastIndexSymbol, expiryMs: number): GammaBlastExpiryCycle {
  const meta = GAMMA_BLAST_INDEX_META[indexSymbol];
  if (!meta.hasWeekly) return 'MONTHLY';
  const expIst = new Date(expiryMs + 5.5 * 60 * 60 * 1000);
  const isLast = isLastWeekdayOfMonthIst(
    expIst.getUTCFullYear(),
    expIst.getUTCMonth(),
    expIst.getUTCDate(),
    meta.expiryWeekday
  );
  return isLast ? 'MONTHLY' : 'WEEKLY';
}

function formatExpiryBadge(dte: number, expiryCycle: GammaBlastExpiryCycle, hasWeekly: boolean): string {
  if (dte === 0) return "0 DTE • TODAY'S EXPIRY";
  if (!hasWeekly || expiryCycle === 'MONTHLY') return `${dte} DTE • Monthly`;
  return `${dte} DTE`;
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSymbols(
  rawSymbols: Partial<GammaBlastSymbolsConfig> | undefined,
  baseSymbols: GammaBlastSymbolsConfig
): GammaBlastSymbolsConfig {
  const src = rawSymbols && typeof rawSymbols === 'object' ? rawSymbols : {};
  const next = { ...DEFAULT_GAMMA_BLAST_SYMBOLS };
  for (const sym of GAMMA_BLAST_ALL_INDICES) {
    next[sym] = typeof src[sym] === 'boolean' ? Boolean(src[sym]) : Boolean(baseSymbols[sym]);
  }
  return next;
}

function sanitizeConfig(
  raw: Partial<GammaBlastConfig> | null | undefined,
  base: GammaBlastConfig = DEFAULT_GAMMA_BLAST_CONFIG
): GammaBlastConfig {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : base.enabled,
    symbols: sanitizeSymbols(src.symbols, base.symbols),
    autoSelectNearestExpiry:
      typeof src.autoSelectNearestExpiry === 'boolean'
        ? src.autoSelectNearestExpiry
        : base.autoSelectNearestExpiry,
    activeTargetIndex:
      typeof src.activeTargetIndex === 'string' && src.activeTargetIndex.trim()
        ? src.activeTargetIndex.trim().slice(0, 32)
        : base.activeTargetIndex,
    activeTargetExpiry:
      typeof src.activeTargetExpiry === 'string'
        ? src.activeTargetExpiry.trim().slice(0, 16)
        : base.activeTargetExpiry,
    lots: Math.round(clampNumber(src.lots, 1, 500, base.lots)),
    maxDailyAttempts: Math.round(clampNumber(src.maxDailyAttempts, 1, 20, base.maxDailyAttempts)),
    dailyAttemptsUsed: Math.round(clampNumber(src.dailyAttemptsUsed, 0, 100, base.dailyAttemptsUsed)),
    lastResetIstDate:
      typeof src.lastResetIstDate === 'string' ? src.lastResetIstDate.slice(0, 16) : base.lastResetIstDate,
    timeWindowStart:
      typeof src.timeWindowStart === 'string' && HHMM_RE.test(src.timeWindowStart)
        ? src.timeWindowStart
        : base.timeWindowStart,
    timeWindowEnd:
      typeof src.timeWindowEnd === 'string' && HHMM_RE.test(src.timeWindowEnd)
        ? src.timeWindowEnd
        : base.timeWindowEnd,
    hardSquareOffTime:
      typeof src.hardSquareOffTime === 'string' && HHMM_RE.test(src.hardSquareOffTime)
        ? src.hardSquareOffTime
        : base.hardSquareOffTime,
    squeezeLookbackCandles: Math.round(
      clampNumber(src.squeezeLookbackCandles, 2, 30, base.squeezeLookbackCandles)
    ),
    volumeSpikeMultiplier: Number(
      clampNumber(src.volumeSpikeMultiplier, 1, 10, base.volumeSpikeMultiplier).toFixed(2)
    ),
    entryBufferPercent: Number(
      clampNumber(src.entryBufferPercent, 0, 10, base.entryBufferPercent).toFixed(2)
    ),
    gammaInitialSlPercent: Number(
      clampNumber(src.gammaInitialSlPercent, 1, 90, base.gammaInitialSlPercent).toFixed(2)
    ),
    gammaBreakevenTriggerPercent: Number(
      clampNumber(src.gammaBreakevenTriggerPercent, 1, 500, base.gammaBreakevenTriggerPercent).toFixed(2)
    ),
    gammaTrailStartPercent: Number(
      clampNumber(src.gammaTrailStartPercent, 1, 500, base.gammaTrailStartPercent).toFixed(2)
    ),
    gammaTrailGapPercent: Number(
      clampNumber(src.gammaTrailGapPercent, 1, 90, base.gammaTrailGapPercent).toFixed(2)
    ),
    statusMessage:
      typeof src.statusMessage === 'string' ? src.statusMessage.slice(0, 500) : base.statusMessage,
    liveLogs: Array.isArray(src.liveLogs)
      ? src.liveLogs.map((l) => String(l)).slice(-MAX_LOGS)
      : base.liveLogs.slice(-MAX_LOGS),
    updatedBy: typeof src.updatedBy === 'string' ? src.updatedBy.slice(0, 160) : base.updatedBy,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : base.updatedAt,
  };
}

function buildEmptyExpiryInfo(indexSymbol: GammaBlastIndexSymbol): GammaBlastExpiryInfo {
  const meta = GAMMA_BLAST_INDEX_META[indexSymbol];
  const fb = computeFallbackScheduleExpiry(indexSymbol);
  return {
    indexSymbol,
    exchange: meta.optionExchange,
    expiryRaw: null,
    expiryIso: fb.expiryIso,
    expiryMs: fb.expiryMs,
    dte: fb.dte,
    isTodayExpiry: fb.isTodayExpiry,
    expiryCycle: fb.expiryCycle,
    source: 'SCHEDULE_FALLBACK',
    strikeStep: meta.strikeStep,
    lotSize: meta.defaultLotSize,
    badgeText: formatExpiryBadge(fb.dte, fb.expiryCycle, meta.hasWeekly),
  };
}

function buildEmptySnapshot(indexSymbol: GammaBlastIndexSymbol): GammaBlastScanSnapshot {
  const expiryInfo = buildEmptyExpiryInfo(indexSymbol);
  return {
    indexSymbol,
    exchange: expiryInfo.exchange,
    expiryInfo,
    spotLtp: null,
    candidateSymbol: null,
    candidateOptionType: null,
    candidateStrike: null,
    squeezeLookback: DEFAULT_GAMMA_BLAST_CONFIG.squeezeLookbackCandles,
    squeezeRange: 0,
    avgRange20: 0,
    rangeRatio: 0,
    squeezeThresholdRatio: SQUEEZE_THRESHOLD_RATIO,
    isSqueezed: false,
    volumeCurrent: 0,
    avgVolume20: 0,
    volumeMultiplier: 0,
    hasVolumeSpike: false,
    rangeHigh: 0,
    rangeLow: 0,
    lastClose: 0,
    breakoutState: 'NONE',
    candles: [],
    updatedAt: new Date().toISOString(),
  };
}

function createInitialSnapshots(): Record<GammaBlastIndexSymbol, GammaBlastScanSnapshot> {
  const out = {} as Record<GammaBlastIndexSymbol, GammaBlastScanSnapshot>;
  for (const sym of GAMMA_BLAST_ALL_INDICES) {
    out[sym] = buildEmptySnapshot(sym);
  }
  return out;
}

class GammaBlastEngine {
  private config: GammaBlastConfig = {
    ...DEFAULT_GAMMA_BLAST_CONFIG,
    symbols: { ...DEFAULT_GAMMA_BLAST_SYMBOLS },
    liveLogs: [],
  };
  private positions: Map<string, GammaBlastPosition> = new Map();
  private snapshots: Record<GammaBlastIndexSymbol, GammaBlastScanSnapshot> = createInitialSnapshots();
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  private isEntering = false;
  private started = false;
  private lastTickAt: string | null = null;
  private lastError: string | null = null;
  private lastTargetPersistedKey = '';

  private ensureSqliteTables(): void {
    try {
      const db = getDb();
      db.exec(`
        CREATE TABLE IF NOT EXISTS gamma_blast_state (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS Gamma_Blast_Closed_Trades (
          id TEXT PRIMARY KEY,
          engine_id TEXT NOT NULL,
          segment TEXT NOT NULL,
          symbol TEXT NOT NULL,
          entry_time TEXT NOT NULL,
          exit_time TEXT NOT NULL,
          closed_at TEXT NOT NULL,
          is_expiry_day INTEGER NOT NULL DEFAULT 0,
          realized_pnl REAL NOT NULL,
          mfe REAL,
          mae REAL,
          exit_reason TEXT,
          order_id TEXT
        );
      `);
    } catch {
      // Non-fatal fallback
    }
  }

  private saveLocalMirror(key: string, value: unknown): void {
    try {
      this.ensureSqliteTables();
      const db = getDb();
      db.prepare(
        `INSERT INTO gamma_blast_state (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).run(key, JSON.stringify(value), new Date().toISOString());
    } catch {
      // Non-fatal fallback
    }
  }

  private readLocalMirror<T>(key: string): T | null {
    try {
      this.ensureSqliteTables();
      const db = getDb();
      const row = db
        .prepare(`SELECT value FROM gamma_blast_state WHERE key = ? LIMIT 1`)
        .get(key) as { value?: string } | undefined;
      if (!row?.value) return null;
      return JSON.parse(row.value) as T;
    } catch {
      return null;
    }
  }

  private appendLog(message: string): void {
    const { timeStr } = getIstParts();
    const entry = `[${timeStr} IST] ${message}`;
    const nextLogs = [...this.config.liveLogs, entry];
    this.config.liveLogs =
      nextLogs.length > MAX_LOGS ? nextLogs.slice(nextLogs.length - MAX_LOGS) : nextLogs;
    console.log(`[GAMMA_BLAST] ${entry}`);
  }

  private async persistConfig(): Promise<void> {
    const payload: GammaBlastConfig = {
      ...this.config,
      symbols: sanitizeSymbols(this.config.symbols, DEFAULT_GAMMA_BLAST_SYMBOLS),
      updatedAt: new Date().toISOString(),
    };
    this.config = payload;
    this.saveLocalMirror('config', payload);
    try {
      const db = getAdminFirestore();
      await db.collection(CONFIG_COLLECTION).doc(CONFIG_DOC_ID).set(payload, { merge: true });
    } catch (err: any) {
      this.lastError = `Firestore config save failed: ${err?.message || err}`;
    }
  }

  private async persistPosition(pos: GammaBlastPosition): Promise<void> {
    if (pos.strategyTag !== 'GAMMA_BLAST') return;
    pos.updatedAt = new Date().toISOString();
    this.positions.set(pos.id, pos);
    this.saveLocalMirror('positions', Array.from(this.positions.values()).slice(-50));
    try {
      const db = getAdminFirestore();
      await db.collection(POSITIONS_COLLECTION).doc(pos.id).set(pos, { merge: true });
    } catch (err: any) {
      this.lastError = `Firestore position save failed: ${err?.message || err}`;
    }
  }

  private async refreshLiveExpiries(reason: string): Promise<void> {
    try {
      await angelBrokerService.ensureScripMasterLoaded(false);
    } catch (err: any) {
      this.lastError = `Scrip Master refresh warning: ${err?.message || err}`;
    }
    const expiryMap = this.getExpiryMap();
    const selection = this.resolveTargetIndices(expiryMap);
    const prevIdx = this.config.activeTargetIndex;
    const prevExp = this.config.activeTargetExpiry;
    this.config.activeTargetIndex = selection.primaryIndex;
    this.config.activeTargetExpiry = selection.activeTargetExpiry;
    this.lastTargetPersistedKey = `${selection.primaryIndex}|${selection.activeTargetExpiry}`;
    const tiedLabel =
      selection.tiedIndices.length > 1 ? ` (tied: ${selection.tiedIndices.join(', ')})` : '';
    const sourceTag = expiryMap[selection.primaryIndex]?.source || 'SCHEDULE_FALLBACK';
    if (reason === 'boot' || reason === 'daily-reset' || prevIdx !== selection.primaryIndex || prevExp !== selection.activeTargetExpiry) {
      this.appendLog(
        `Nearest expiry resolved (${reason}) -> ${selection.primaryIndex}${tiedLabel} expiring ${selection.activeTargetExpiry || 'N/A'} (${expiryMap[selection.primaryIndex]?.badgeText || 'N/A'}, source=${sourceTag}).`
      );
      await this.persistConfig();
    }
  }

  private async hydrate(): Promise<void> {
    // 1. Hydrate config from Firestore (fallback to SQLite mirror, always fail-closed default if missing)
    const localCfg = this.readLocalMirror<GammaBlastConfig>('config');
    if (localCfg) {
      this.config = sanitizeConfig(localCfg, DEFAULT_GAMMA_BLAST_CONFIG);
    }

    let migratedSymbols = false;
    try {
      const db = getAdminFirestore();
      const snap = await db.collection(CONFIG_COLLECTION).doc(CONFIG_DOC_ID).get();
      if (snap.exists) {
        const raw = snap.data() as Partial<GammaBlastConfig>;
        const existingSymKeys = raw?.symbols && typeof raw.symbols === 'object' ? Object.keys(raw.symbols) : [];
        migratedSymbols = existingSymKeys.length < GAMMA_BLAST_ALL_INDICES.length;
        this.config = sanitizeConfig(raw, DEFAULT_GAMMA_BLAST_CONFIG);
      } else {
        this.config = {
          ...DEFAULT_GAMMA_BLAST_CONFIG,
          symbols: { ...DEFAULT_GAMMA_BLAST_SYMBOLS },
          lastResetIstDate: getIstParts().date,
          statusMessage: 'STOPPED — Engine disabled (fail-closed default).',
          liveLogs: [],
        };
        this.appendLog('Initialized isolated Gamma Blast config for 8 NSE/BSE indices (enabled: false).');
        await this.persistConfig();
      }
    } catch (err: any) {
      this.lastError = `Firestore hydration warning: ${err?.message || err}`;
    }

    if (migratedSymbols) {
      this.appendLog('Migrated Gamma Blast symbols map to all 8 NSE/BSE indices.');
      await this.persistConfig();
    }

    // 2. Hydrate positions strictly filtered to strategyTag === 'GAMMA_BLAST'
    const localPositions = this.readLocalMirror<GammaBlastPosition[]>('positions');
    if (Array.isArray(localPositions)) {
      for (const p of localPositions) {
        if (p && p.id && p.strategyTag === 'GAMMA_BLAST') {
          this.positions.set(p.id, p);
        }
      }
    }

    try {
      const db = getAdminFirestore();
      const posSnap = await db
        .collection(POSITIONS_COLLECTION)
        .where('strategyTag', '==', 'GAMMA_BLAST')
        .limit(50)
        .get();
      posSnap.forEach((docSnap) => {
        const data = docSnap.data() as GammaBlastPosition;
        if (data && data.id && data.strategyTag === 'GAMMA_BLAST') {
          this.positions.set(data.id, data);
        }
      });
    } catch {
      // Non-fatal; local mirror retained
    }

    await this.refreshLiveExpiries('boot');
    await this.checkDailyAttemptReset();
  }

  private async checkDailyAttemptReset(): Promise<void> {
    const { date, minutesOfDay } = getIstParts();
    // Auto-reset daily at 09:00 IST and re-fetch live expiries from Angel One Scrip Master
    if (this.config.lastResetIstDate !== date && minutesOfDay >= 9 * 60) {
      this.config.dailyAttemptsUsed = 0;
      this.config.lastResetIstDate = date;
      this.appendLog(`Daily attempts counter auto-reset to 0 for ${date} (09:00 IST reset).`);
      await this.refreshLiveExpiries('daily-reset');
      await this.persistConfig();
    }
  }

  public start(): void {
    if (this.started) return;
    this.started = true;
    void this.hydrate().then(() => {
      void this.tick();
    });
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_INTERVAL_MS);
    if (this.timer && typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
    console.log('[GAMMA_BLAST] Isolated background engine scheduler started (8 NSE/BSE indices).');
  }

  private getExpiryMap(): Record<GammaBlastIndexSymbol, GammaBlastExpiryInfo> {
    const out = {} as Record<GammaBlastIndexSymbol, GammaBlastExpiryInfo>;
    for (const sym of GAMMA_BLAST_ALL_INDICES) {
      const meta = GAMMA_BLAST_INDEX_META[sym];
      const live = angelBrokerService.getNearestIndexExpirySummary(sym);

      if (live.dte !== null && live.expiryMs !== null) {
        const expiryIso = live.expiryIso || toIsoDateIst(live.expiryMs);
        const expiryCycle = classifyExpiryCycle(sym, live.expiryMs);
        out[sym] = {
          indexSymbol: sym,
          exchange: live.exchange,
          expiryRaw: live.expiryRaw,
          expiryIso,
          expiryMs: live.expiryMs,
          dte: live.dte,
          isTodayExpiry: live.isTodayExpiry,
          expiryCycle,
          source: 'SCRIP_MASTER',
          strikeStep: live.strikeStep,
          lotSize: live.lotSize,
          badgeText: formatExpiryBadge(live.dte, expiryCycle, meta.hasWeekly),
        };
      } else {
        // Fallback reference schedule (Tue for NSE, Thu for BSE) when Scrip Master not yet loaded
        const fb = computeFallbackScheduleExpiry(sym);
        out[sym] = {
          indexSymbol: sym,
          exchange: meta.optionExchange,
          expiryRaw: null,
          expiryIso: fb.expiryIso,
          expiryMs: fb.expiryMs,
          dte: fb.dte,
          isTodayExpiry: fb.isTodayExpiry,
          expiryCycle: fb.expiryCycle,
          source: 'SCHEDULE_FALLBACK',
          strikeStep: meta.strikeStep,
          lotSize: meta.defaultLotSize,
          badgeText: formatExpiryBadge(fb.dte, fb.expiryCycle, meta.hasWeekly),
        };
      }
    }
    return out;
  }

  private sortByExpiryAndLiquidity(
    indices: GammaBlastIndexSymbol[],
    expiryMap: Record<GammaBlastIndexSymbol, GammaBlastExpiryInfo>
  ): GammaBlastIndexSymbol[] {
    return [...indices].sort((a, b) => {
      const expA = expiryMap[a];
      const expB = expiryMap[b];
      const dteA = expA.dte ?? 999;
      const dteB = expB.dte ?? 999;
      if (dteA !== dteB) return dteA - dteB;

      // Exact same DTE / expiry date: prioritize higher liquidity
      // (NIFTY > BANKNIFTY > FINNIFTY > MIDCPNIFTY > NIFTYNXT50 on NSE;
      //  SENSEX > BANKEX > SENSEX50 on BSE)
      const rankA = GAMMA_BLAST_INDEX_META[a].liquidityRank;
      const rankB = GAMMA_BLAST_INDEX_META[b].liquidityRank;
      if (rankA !== rankB) return rankA - rankB;

      // Cross-exchange exact tie: prefer NSE liquidity first (NIFTY before SENSEX)
      const grpA = GAMMA_BLAST_INDEX_META[a].exchangeGroup === 'NSE' ? 0 : 1;
      const grpB = GAMMA_BLAST_INDEX_META[b].exchangeGroup === 'NSE' ? 0 : 1;
      return grpA - grpB;
    });
  }

  private resolveTargetIndices(expiryMap: Record<GammaBlastIndexSymbol, GammaBlastExpiryInfo>): {
    enabledSorted: GammaBlastIndexSymbol[];
    tiedIndices: GammaBlastIndexSymbol[];
    primaryIndex: GammaBlastIndexSymbol;
    activeTargetExpiry: string;
  } {
    const enabled = GAMMA_BLAST_ALL_INDICES.filter((sym) => Boolean(this.config.symbols[sym]));
    const enabledSorted = this.sortByExpiryAndLiquidity(enabled, expiryMap);

    if (enabledSorted.length === 0) {
      const fallbackSym: GammaBlastIndexSymbol = 'NIFTY';
      return {
        enabledSorted: [],
        tiedIndices: [],
        primaryIndex: fallbackSym,
        activeTargetExpiry: expiryMap[fallbackSym]?.expiryIso || '',
      };
    }

    if (!this.config.autoSelectNearestExpiry) {
      const chosen = enabled.includes(this.config.activeTargetIndex as GammaBlastIndexSymbol)
        ? (this.config.activeTargetIndex as GammaBlastIndexSymbol)
        : enabledSorted[0];
      return {
        enabledSorted,
        tiedIndices: enabledSorted,
        primaryIndex: chosen,
        activeTargetExpiry: expiryMap[chosen]?.expiryIso || '',
      };
    }

    const nearest = enabledSorted[0];
    const nearestIso = expiryMap[nearest]?.expiryIso || '';
    const nearestDte = expiryMap[nearest]?.dte;
    // All enabled indices sharing the exact same nearest expiry date (e.g., Last Tuesday / Last Thursday)
    const tiedIndices = enabledSorted.filter((sym) => {
      const info = expiryMap[sym];
      if (nearestIso && info.expiryIso) return info.expiryIso === nearestIso;
      return info.dte === nearestDte;
    });

    return {
      enabledSorted,
      tiedIndices,
      primaryIndex: tiedIndices[0] || nearest,
      activeTargetExpiry: nearestIso,
    };
  }

  private isWithinScanWindow(): boolean {
    const { minutesOfDay } = getIstParts();
    const start = parseHhmmToMinutes(this.config.timeWindowStart, 13 * 60 + 15);
    const end = parseHhmmToMinutes(this.config.timeWindowEnd, 14 * 60 + 45);
    return minutesOfDay >= start && minutesOfDay <= end;
  }

  private isPastHardSquareOff(): boolean {
    const { minutesOfDay } = getIstParts();
    const cutoff = parseHhmmToMinutes(this.config.hardSquareOffTime, 15 * 60 + 12);
    return minutesOfDay >= cutoff;
  }

  public getOpenPositions(): GammaBlastPosition[] {
    return Array.from(this.positions.values()).filter(
      (p) => p.strategyTag === 'GAMMA_BLAST' && (p.status === 'OPEN' || p.status === 'CLOSING')
    );
  }

  public getRecentClosedPositions(): GammaBlastPosition[] {
    return Array.from(this.positions.values())
      .filter((p) => p.strategyTag === 'GAMMA_BLAST' && p.status === 'CLOSED')
      .sort((a, b) => String(b.closedAt || b.updatedAt).localeCompare(String(a.closedAt || a.updatedAt)))
      .slice(0, 10);
  }

  public async updateConfig(patch: Partial<GammaBlastConfig>, actor: string): Promise<GammaBlastConfig> {
    const prevEnabled = this.config.enabled;
    const next = sanitizeConfig(
      {
        ...this.config,
        ...patch,
        symbols: patch.symbols
          ? sanitizeSymbols(patch.symbols, this.config.symbols)
          : this.config.symbols,
        liveLogs:
          Array.isArray(patch.liveLogs) && patch.liveLogs.length > 0
            ? patch.liveLogs
            : this.config.liveLogs,
        dailyAttemptsUsed:
          typeof patch.dailyAttemptsUsed === 'number'
            ? patch.dailyAttemptsUsed
            : this.config.dailyAttemptsUsed,
        updatedBy: actor,
      },
      this.config
    );
    this.config = next;

    // Recompute nearest-expiry target immediately upon config update
    const expiryMap = this.getExpiryMap();
    const selection = this.resolveTargetIndices(expiryMap);
    this.config.activeTargetIndex = selection.primaryIndex;
    this.config.activeTargetExpiry = selection.activeTargetExpiry;
    this.lastTargetPersistedKey = `${selection.primaryIndex}|${selection.activeTargetExpiry}`;

    if (prevEnabled !== next.enabled) {
      this.appendLog(
        next.enabled
          ? `Master switch turned ON by ${actor}. Targeting ${selection.tiedIndices.join(', ') || selection.primaryIndex} (${selection.activeTargetExpiry || 'N/A'}).`
          : `Master switch turned OFF by ${actor}. Scanner halted (open Gamma positions remain protected).`
      );
      this.config.statusMessage = next.enabled
        ? `ACTIVE — Armed for ${next.timeWindowStart}-${next.timeWindowEnd} IST (${selection.primaryIndex})`
        : 'STOPPED — Engine disabled by Admin.';
    }
    await this.persistConfig();
    if (next.enabled) {
      void this.tick();
    }
    return this.config;
  }

  public async forceStop(actor: string): Promise<GammaBlastConfig> {
    this.config.enabled = false;
    this.config.statusMessage = `STOPPED — Force stopped by ${actor}.`;
    this.appendLog(`Force Stop executed by ${actor}. Scanner stopped immediately.`);
    await this.persistConfig();
    return this.config;
  }

  public async squareOffAllGammaPositions(
    reason: string,
    actor: string
  ): Promise<{ closedCount: number; failedCount: number; details: string[] }> {
    const open = this.getOpenPositions();
    if (open.length === 0) {
      this.appendLog(`Square-off requested (${reason}) by ${actor} — no open GAMMA_BLAST positions.`);
      await this.persistConfig();
      return { closedCount: 0, failedCount: 0, details: ['No open GAMMA_BLAST positions to close.'] };
    }

    let closedCount = 0;
    let failedCount = 0;
    const details: string[] = [];

    for (const pos of open) {
      const ok = await this.exitPosition(pos, `${reason} (${actor})`);
      if (ok) {
        closedCount++;
        details.push(`Closed ${pos.tradingsymbol} (${pos.quantity} qty)`);
      } else {
        failedCount++;
        details.push(`Failed closing ${pos.tradingsymbol} — check broker/logs`);
      }
    }
    await this.persistConfig();
    return { closedCount, failedCount, details };
  }

  private async exitPosition(pos: GammaBlastPosition, reason: string): Promise<boolean> {
    if (pos.strategyTag !== 'GAMMA_BLAST') return false;
    if (pos.status === 'CLOSED') return true;

    pos.status = 'CLOSING';
    await this.persistPosition(pos);

    const exitRes = await angelBrokerService.placeOrderLive({
      symbol: pos.tradingsymbol,
      symboltoken: pos.symboltoken,
      exchange: pos.exchange,
      side: 'SELL',
      quantity: pos.quantity,
      ordertype: 'MARKET',
      producttype: 'INTRADAY',
      variety: 'NORMAL',
      duration: 'DAY',
      orderPurpose: reason.toUpperCase().includes('SQUARE') ? 'SQUARE_OFF' : 'SL_EXIT',
      entryGuardApplied: true,
    });

    if (!exitRes.success) {
      pos.status = 'OPEN';
      this.lastError = `Exit failed for ${pos.tradingsymbol}: ${exitRes.message}`;
      this.appendLog(`EXIT FAIL ${pos.tradingsymbol} | reason=${reason} | error=${exitRes.message}`);
      await this.persistPosition(pos);
      return false;
    }

    const exitPrice = Number(
      exitRes.executionPrice > 0 ? exitRes.executionPrice : pos.currentLtp || pos.entryPrice
    );
    const realizedPnl = Number(((exitPrice - pos.entryPrice) * pos.quantity).toFixed(2));
    pos.currentLtp = exitPrice;
    pos.exitPrice = exitPrice;
    pos.pnl = realizedPnl;
    pos.pnlPercent =
      pos.entryPrice > 0
        ? Number((((exitPrice - pos.entryPrice) / pos.entryPrice) * 100).toFixed(2))
        : 0;
    pos.status = 'CLOSED';
    pos.exitReason = reason;
    pos.exitOrderId = exitRes.orderId || null;
    pos.closedAt = new Date().toISOString();

    const openedMs = Date.parse(pos.openedAt) || Date.now();
    const closedMs = Date.parse(pos.closedAt) || Date.now();
    const entryTimeIst = `${pos.istDate} ${toIstClockString(openedMs)}`;
    const exitTimeIst = `${getIstParts(closedMs).date} ${toIstClockString(closedMs)}`;
    const isExpiryDay = pos.dte === 0 || isTradeDateExpiryDay(pos.istDate, pos.expiryRaw);
    const mfeVal = typeof pos.mfe === 'number' && Number.isFinite(pos.mfe) ? Number(pos.mfe.toFixed(2)) : null;
    const maeVal = typeof pos.mae === 'number' && Number.isFinite(pos.mae) ? Number(pos.mae.toFixed(2)) : null;

    // 1. Persist closed trade row into SQLite for Engine Performance & Weekly Analysis sync
    try {
      this.ensureSqliteTables();
      const db = getDb();
      db.prepare(
        `INSERT OR REPLACE INTO Gamma_Blast_Closed_Trades
         (id, engine_id, segment, symbol, entry_time, exit_time, closed_at, is_expiry_day, realized_pnl, mfe, mae, exit_reason, order_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        pos.id,
        'gamma_blast_engine',
        pos.exchange,
        pos.tradingsymbol,
        entryTimeIst,
        exitTimeIst,
        pos.closedAt,
        isExpiryDay ? 1 : 0,
        realizedPnl,
        mfeVal,
        maeVal,
        reason,
        pos.exitOrderId || pos.orderId || null
      );
    } catch (err: any) {
      this.lastError = `SQLite closed trade save failed: ${err?.message || err}`;
    }

    // 2. Persist closed trade into canonical Firestore `trade_history` collection
    void writeClosedTradeToFirestore({
      tradeId: pos.id,
      subscriberId: 'ADMIN',
      symbol: pos.tradingsymbol,
      exchange: pos.exchange,
      segment: pos.exchange,
      engine: 'gamma_blast_engine',
      engine_id: 'gamma_blast_engine',
      strategy: 'GAMMA_BLAST',
      side: 'BUY',
      quantity: pos.quantity,
      lots: pos.lots,
      entryPrice: pos.entryPrice,
      exitPrice,
      realizedPnl,
      realized_pnl: realizedPnl,
      exitReason: reason,
      exitOrderId: pos.exitOrderId,
      entryOrderId: pos.orderId,
      executionMode: 'BROKER_LIVE',
      originalStatus: 'CLOSED',
      openedAt: pos.openedAt,
      closedAt: pos.closedAt,
      entry_time: entryTimeIst,
      exit_time: exitTimeIst,
      is_expiry_day: isExpiryDay,
      mfe: mfeVal,
      mae: maeVal,
    });

    // 3. Notify auto-correction / weak-engine pause & cooldown tracker
    const isStopLoss = reason.toUpperCase().includes('SL');
    notifyEngineTradeClosed('gamma_blast_engine', realizedPnl, isStopLoss);

    this.appendLog(
      `EXITED ${pos.tradingsymbol} @ ₹${exitPrice.toFixed(2)} | P&L ₹${realizedPnl >= 0 ? '+' : ''}${realizedPnl.toFixed(2)} | reason=${reason}`
    );
    await this.persistPosition(pos);
    return true;
  }

  private async manageOpenPositions(): Promise<void> {
    const open = this.getOpenPositions();
    if (open.length === 0) return;

    const pastCutoff = this.isPastHardSquareOff();

    for (const pos of open) {
      // Strictly isolated to GAMMA_BLAST positions
      if (pos.strategyTag !== 'GAMMA_BLAST') continue;

      if (pastCutoff) {
        this.appendLog(
          `Hard square-off (${this.config.hardSquareOffTime} IST) triggered for ${pos.tradingsymbol}.`
        );
        await this.exitPosition(pos, `Hard Square-Off ${this.config.hardSquareOffTime} IST`);
        continue;
      }

      if (!angelBrokerService.hasVerifiedLiveSession()) {
        this.config.statusMessage =
          'HALTED — Stale broker session while managing open Gamma position.';
        this.lastError = 'Broker session stale during active Gamma Blast position management.';
        continue;
      }

      const ltp = await angelBrokerService.fetchLiveLtp(pos.exchange, pos.tradingsymbol, pos.symboltoken);
      if (ltp === null || !Number.isFinite(ltp) || ltp <= 0) {
        this.lastError = `LTP unavailable for ${pos.tradingsymbol}`;
        continue;
      }

      const tickSize = 0.05;
      const pnl = Number(((ltp - pos.entryPrice) * pos.quantity).toFixed(2));
      const pnlPercent =
        pos.entryPrice > 0
          ? Number((((ltp - pos.entryPrice) / pos.entryPrice) * 100).toFixed(2))
          : 0;

      pos.currentLtp = Number(ltp.toFixed(2));
      pos.pnl = pnl;
      pos.pnlPercent = pnlPercent;
      if (pnl > pos.peakProfit) pos.peakProfit = pnl;
      if (pnlPercent > pos.peakProfitPercent) pos.peakProfitPercent = pnlPercent;
      pos.mfe = pos.mfe === undefined || pos.mfe === null ? pnl : Math.max(pos.mfe, pnl);
      pos.mae = pos.mae === undefined || pos.mae === null ? pnl : Math.min(pos.mae, pnl);

      let slRatcheted = false;
      const prevSl = pos.currentSl;
      const prevStage = pos.trailingStage;

      // Stage 1: Breakeven lock (Entry + ₹2)
      if (
        pos.peakProfitPercent >= this.config.gammaBreakevenTriggerPercent &&
        pos.trailingStage === 'INITIAL_SL'
      ) {
        const breakevenSl = roundToTick(pos.entryPrice + 2, tickSize);
        if (breakevenSl > pos.currentSl) {
          pos.currentSl = breakevenSl;
          slRatcheted = true;
        }
        const breakevenFloor = Number((2 * pos.quantity).toFixed(2));
        if (pos.floorProfit === null || breakevenFloor > pos.floorProfit) {
          pos.floorProfit = breakevenFloor;
        }
        pos.trailingStage = 'BREAKEVEN';
      }

      // Stage 2: Trailing runner (at +trailStart%, lock +25% floor, then upward-only peak - trailGap%)
      if (pos.peakProfitPercent >= this.config.gammaTrailStartPercent) {
        const baseLockPct = Math.min(25, pos.peakProfitPercent);
        const peakMinusGapPct = pos.peakProfitPercent - this.config.gammaTrailGapPercent;
        const effectiveFloorPct = Math.max(baseLockPct, peakMinusGapPct);
        const candidateSl = roundToTick(pos.entryPrice * (1 + effectiveFloorPct / 100), tickSize);
        const candidateFloorProfit = Number(((candidateSl - pos.entryPrice) * pos.quantity).toFixed(2));

        // Strictly upward-only ratchet — never lower SL or profit floor
        if (candidateSl > pos.currentSl) {
          pos.currentSl = candidateSl;
          slRatcheted = true;
        }
        if (pos.floorProfit === null || candidateFloorProfit > pos.floorProfit) {
          pos.floorProfit = candidateFloorProfit;
        }
        pos.trailingStage = 'TRAILING';
      }

      if (slRatcheted || prevStage !== pos.trailingStage) {
        this.appendLog(
          `RATCHET ${pos.tradingsymbol} | stage=${pos.trailingStage} | SL ₹${prevSl.toFixed(2)} -> ₹${pos.currentSl.toFixed(2)} | floor=₹${pos.floorProfit?.toFixed(2) ?? 'N/A'} | peak=₹${pos.peakProfit.toFixed(2)}`
        );
      }

      await this.persistPosition(pos);

      const hitSl = ltp <= pos.currentSl;
      const hitFloor = pos.floorProfit !== null && pnl <= pos.floorProfit;
      if (hitSl || hitFloor) {
        const reason =
          pos.trailingStage === 'TRAILING'
            ? `Trailing SL Hit (₹${pos.currentSl.toFixed(2)})`
            : pos.trailingStage === 'BREAKEVEN'
            ? `Breakeven SL Hit (₹${pos.currentSl.toFixed(2)})`
            : `Initial SL Hit (₹${pos.currentSl.toFixed(2)})`;
        await this.exitPosition(pos, reason);
      }
    }
  }

  private async evaluateIndexScan(
    indexSymbol: GammaBlastIndexSymbol,
    expiryInfo: GammaBlastExpiryInfo
  ): Promise<GammaBlastScanSnapshot> {
    const meta = GAMMA_BLAST_INDEX_META[indexSymbol];
    const nowMs = Date.now();
    const lookback = this.config.squeezeLookbackCandles;
    const fromDate = formatAngelDateTime(nowMs - 4 * 60 * 60 * 1000);
    const toDate = formatAngelDateTime(nowMs);

    const prevSnap = this.snapshots[indexSymbol] || buildEmptySnapshot(indexSymbol);
    const baseSnap: GammaBlastScanSnapshot = {
      ...prevSnap,
      indexSymbol,
      exchange: meta.optionExchange,
      expiryInfo,
      squeezeLookback: lookback,
      squeezeThresholdRatio: SQUEEZE_THRESHOLD_RATIO,
      updatedAt: new Date().toISOString(),
    };

    try {
      const candlesRaw = await angelBrokerService.fetchHistoricalCandles(
        meta.spotExchange,
        meta.spotToken,
        'FIVE_MINUTE',
        fromDate,
        toDate
      );
      if (!candlesRaw || candlesRaw.length < Math.max(lookback + 1, 8)) {
        return baseSnap;
      }

      const candles: GammaBlastCandle[] = candlesRaw.slice(-30);
      const last = candles[candles.length - 1];
      const spotLtp = last.close;
      const atmStrike = Math.round(spotLtp / meta.strikeStep) * meta.strikeStep;

      const squeezeSlice = candles.slice(-(lookback + 1), -1);
      const rangeHigh = squeezeSlice.reduce((m, c) => Math.max(m, c.high), -Infinity);
      const rangeLow = squeezeSlice.reduce((m, c) => Math.min(m, c.low), Infinity);
      const squeezeRange = Number(Math.max(0, rangeHigh - rangeLow).toFixed(2));

      const avgSlice = candles.slice(-21, -1);
      const avgRange20 =
        avgSlice.length > 0
          ? Number(
              (avgSlice.reduce((acc, c) => acc + Math.max(0, c.high - c.low), 0) / avgSlice.length).toFixed(2)
            )
          : 0;
      const rangeRatio = avgRange20 > 0 ? Number((squeezeRange / avgRange20).toFixed(2)) : 0;
      const isSqueezed = avgRange20 > 0 && squeezeRange < SQUEEZE_THRESHOLD_RATIO * avgRange20;

      let volumeCurrent = Math.max(0, Number(last.volume || 0));
      let avgVolume20 =
        avgSlice.length > 0
          ? Math.max(
              0,
              Math.round(avgSlice.reduce((acc, c) => acc + Math.max(0, Number(c.volume || 0)), 0) / avgSlice.length)
            )
          : 0;

      let breakoutState: 'NONE' | 'BULLISH_CE' | 'BEARISH_PE' = 'NONE';
      if (last.close > rangeHigh && rangeHigh > 0) breakoutState = 'BULLISH_CE';
      else if (last.close < rangeLow && rangeLow > 0) breakoutState = 'BEARISH_PE';

      const optType: 'CE' | 'PE' = breakoutState === 'BEARISH_PE' ? 'PE' : 'CE';
      const optContract = angelBrokerService.findNearestIndexOptionContract(
        indexSymbol,
        optType,
        atmStrike
      );

      // Index spots often report 0 volume on NSE/BSE — fallback to real ATM option 5m candle volume
      if ((volumeCurrent === 0 || avgVolume20 === 0) && optContract) {
        const optCandles = await angelBrokerService.fetchHistoricalCandles(
          optContract.exchange,
          optContract.symboltoken,
          'FIVE_MINUTE',
          fromDate,
          toDate
        );
        if (optCandles.length >= 6) {
          const optLast = optCandles[optCandles.length - 1];
          const optAvgSlice = optCandles.slice(-21, -1);
          volumeCurrent = Math.max(0, Number(optLast.volume || 0));
          avgVolume20 =
            optAvgSlice.length > 0
              ? Math.max(
                  0,
                  Math.round(
                    optAvgSlice.reduce((acc, c) => acc + Math.max(0, Number(c.volume || 0)), 0) /
                      optAvgSlice.length
                  )
                )
              : 0;
        }
      }

      const volumeMultiplier = avgVolume20 > 0 ? Number((volumeCurrent / avgVolume20).toFixed(2)) : 0;
      const hasVolumeSpike = volumeMultiplier >= this.config.volumeSpikeMultiplier;

      return {
        ...baseSnap,
        spotLtp,
        candidateSymbol: optContract?.tradingsymbol || null,
        candidateOptionType: optContract ? optType : null,
        candidateStrike: optContract?.strike || atmStrike,
        squeezeRange,
        avgRange20,
        rangeRatio,
        isSqueezed,
        volumeCurrent,
        avgVolume20,
        volumeMultiplier,
        hasVolumeSpike,
        rangeHigh: Number.isFinite(rangeHigh) ? Number(rangeHigh.toFixed(2)) : 0,
        rangeLow: Number.isFinite(rangeLow) ? Number(rangeLow.toFixed(2)) : 0,
        lastClose: Number(last.close.toFixed(2)),
        breakoutState,
        candles,
        updatedAt: new Date().toISOString(),
      };
    } catch (err: any) {
      this.lastError = `Candle scan failed for ${indexSymbol}: ${err?.message || err}`;
      return baseSnap;
    }
  }

  private async attemptGammaEntry(snap: GammaBlastScanSnapshot): Promise<void> {
    if (this.isEntering) return;
    if (snap.breakoutState === 'NONE' || !snap.isSqueezed || !snap.hasVolumeSpike) return;
    if (this.getOpenPositions().length > 0) return;
    if (this.config.dailyAttemptsUsed >= this.config.maxDailyAttempts) {
      this.config.statusMessage = `HALTED — Daily attempts reached (${this.config.dailyAttemptsUsed}/${this.config.maxDailyAttempts}).`;
      return;
    }
    if (isEnginePausedToPaper('gamma_blast_engine')) {
      this.config.statusMessage =
        'HALTED — Gamma Blast Engine is paused to PAPER mode (Engine Performance / Auto-Pause guard).';
      return;
    }

    const optType: 'CE' | 'PE' = snap.breakoutState === 'BULLISH_CE' ? 'CE' : 'PE';
    const contract = angelBrokerService.findNearestIndexOptionContract(
      snap.indexSymbol,
      optType,
      snap.candidateStrike
    );
    if (!contract) {
      this.appendLog(
        `Entry skipped: no active nearest-expiry ${snap.indexSymbol} ${optType} contract found.`
      );
      return;
    }

    this.isEntering = true;
    try {
      const quote = await angelBrokerService.fetchEntryDepthQuote(
        contract.exchange,
        contract.symboltoken
      );
      if (!quote.ok || quote.ltp <= 0) {
        this.appendLog(
          `Entry fail-closed (${contract.tradingsymbol}): ${quote.reason || 'Live quote unavailable'}`
        );
        return;
      }

      const tickSize = contract.tickSize > 0 ? contract.tickSize : 0.05;
      const limitPrice = roundToTick(quote.ltp * (1 + this.config.entryBufferPercent / 100), tickSize);
      // STRICT ISOLATION: Use ONLY Gamma Blast config.lots (ignores global lot settings!)
      const lots = Math.max(1, Math.round(this.config.lots));
      const quantity = lots * contract.lotsize;

      // Count attempt before order submission (fail-closed)
      this.config.dailyAttemptsUsed += 1;
      await this.persistConfig();

      this.appendLog(
        `ENTRY SIGNAL ${contract.tradingsymbol} (${snap.indexSymbol} • ${contract.expiryIso}) | ${lots} lot(s) (${quantity} qty) | LTP ₹${quote.ltp.toFixed(2)} | Buffered LIMIT ₹${limitPrice.toFixed(2)} (+${this.config.entryBufferPercent}%) | vol=${snap.volumeMultiplier.toFixed(2)}x`
      );

      const orderRes = await angelBrokerService.placeOrderLive({
        symbol: contract.tradingsymbol,
        symboltoken: contract.symboltoken,
        exchange: contract.exchange,
        side: 'BUY',
        quantity,
        lots,
        price: limitPrice,
        ordertype: 'LIMIT',
        producttype: 'INTRADAY',
        variety: 'NORMAL',
        duration: 'DAY',
        orderPurpose: 'ENTRY',
        entryGuardApplied: true,
      });

      if (!orderRes.success || !orderRes.orderId) {
        this.config.statusMessage = `HALTED — Order rejected: ${orderRes.message}`;
        this.appendLog(`ORDER BLOCKED/REJECTED ${contract.tradingsymbol}: ${orderRes.message}`);
        await this.persistConfig();
        return;
      }

      const fillRes = await angelBrokerService.pollAndAutoCancelLimitEntry(
        orderRes.orderId,
        5,
        'NORMAL',
        undefined,
        {
          symbol: contract.tradingsymbol,
          expectedLtp: quote.ltp,
          limitPrice,
        }
      );

      if (!fillRes.filled) {
        this.appendLog(
          `ENTRY CANCELLED ${contract.tradingsymbol}: ${fillRes.reason || 'Unfilled LIMIT timeout'}`
        );
        await this.persistConfig();
        return;
      }

      const filledPrice = Number((fillRes.averagePrice > 0 ? fillRes.averagePrice : limitPrice).toFixed(2));
      const filledQty = fillRes.filledShares > 0 ? fillRes.filledShares : quantity;
      const initialSl = roundToTick(filledPrice * (1 - this.config.gammaInitialSlPercent / 100), tickSize);
      const posId = `gb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const position: GammaBlastPosition = {
        id: posId,
        strategyTag: 'GAMMA_BLAST',
        engineSource: 'GAMMA_BLAST_ENGINE',
        indexSymbol: snap.indexSymbol,
        exchange: contract.exchange,
        tradingsymbol: contract.tradingsymbol,
        symboltoken: contract.symboltoken,
        optionType: optType,
        strike: contract.strike,
        expiryRaw: contract.expiryRaw,
        dte: contract.dte,
        lots,
        lotSize: contract.lotsize,
        quantity: filledQty,
        entryPrice: filledPrice,
        currentLtp: filledPrice,
        pnl: 0,
        pnlPercent: 0,
        initialSl,
        currentSl: initialSl,
        peakProfit: 0,
        peakProfitPercent: 0,
        floorProfit: null,
        trailingStage: 'INITIAL_SL',
        status: 'OPEN',
        exitPrice: null,
        exitReason: null,
        orderId: orderRes.orderId,
        exitOrderId: null,
        slippageInr: fillRes.slippageInr,
        mfe: 0,
        mae: 0,
        istDate: getIstParts().date,
        openedAt: new Date().toISOString(),
        closedAt: null,
        updatedAt: new Date().toISOString(),
      };

      await this.persistPosition(position);
      this.config.statusMessage = `POSITION OPEN — ${contract.tradingsymbol} (${lots} lot) @ ₹${filledPrice.toFixed(2)} | Initial SL ₹${initialSl.toFixed(2)}`;
      this.appendLog(
        `FILLED ${contract.tradingsymbol} @ ₹${filledPrice.toFixed(2)} (${filledQty} qty) | Initial SL ₹${initialSl.toFixed(2)} (-${this.config.gammaInitialSlPercent}%)`
      );
      await this.persistConfig();
    } catch (err: any) {
      this.lastError = err?.message || 'Gamma Blast entry exception';
      this.appendLog(`ENTRY ERROR: ${this.lastError}`);
      await this.persistConfig();
    } finally {
      this.isEntering = false;
    }
  }

  public async tick(): Promise<void> {
    if (this.isTicking) return;
    this.isTicking = true;
    try {
      this.lastTickAt = new Date().toISOString();
      await this.checkDailyAttemptReset();

      // Always protect existing open GAMMA_BLAST positions even if scanner toggle is OFF
      await this.manageOpenPositions();

      const expiryMap = this.getExpiryMap();
      const selection = this.resolveTargetIndices(expiryMap);

      // Update computed active target index/expiry in Firestore ONLY when changed
      const targetKey = `${selection.primaryIndex}|${selection.activeTargetExpiry}`;
      this.config.activeTargetIndex = selection.primaryIndex;
      this.config.activeTargetExpiry = selection.activeTargetExpiry;
      if (targetKey !== this.lastTargetPersistedKey) {
        this.lastTargetPersistedKey = targetKey;
        await this.persistConfig();
      }

      if (!this.config.enabled) {
        if (this.getOpenPositions().length === 0) {
          this.config.statusMessage = 'STOPPED — Engine disabled (fail-closed default).';
        }
        return;
      }

      if (this.config.dailyAttemptsUsed >= this.config.maxDailyAttempts) {
        this.config.statusMessage = `HALTED — Max daily attempts reached (${this.config.dailyAttemptsUsed}/${this.config.maxDailyAttempts}).`;
        return;
      }

      if (!angelBrokerService.hasVerifiedLiveSession()) {
        this.config.statusMessage =
          'HALTED — Angel One SmartAPI session stale or disconnected (fail-closed).';
        return;
      }

      const withinWindow = this.isWithinScanWindow();
      if (!withinWindow) {
        const targetLabel =
          selection.tiedIndices.length > 1
            ? `${selection.primaryIndex} +${selection.tiedIndices.length - 1} tied`
            : selection.primaryIndex;
        this.config.statusMessage = `ARMED — Waiting for ${this.config.timeWindowStart}-${this.config.timeWindowEnd} IST (${targetLabel} • ${selection.activeTargetExpiry || 'N/A'})`;
        for (const sym of GAMMA_BLAST_ALL_INDICES) {
          this.snapshots[sym] = {
            ...this.snapshots[sym],
            expiryInfo: expiryMap[sym],
            updatedAt: new Date().toISOString(),
          };
        }
        return;
      }

      if (selection.enabledSorted.length === 0) {
        this.config.statusMessage = 'HALTED — No index symbols enabled for Gamma Blast.';
        return;
      }

      if (this.getOpenPositions().length > 0) {
        const active = this.getOpenPositions()[0];
        this.config.statusMessage = `POSITION OPEN — Managing ${active.tradingsymbol} (${active.trailingStage}) | SL ₹${active.currentSl.toFixed(2)}`;
        return;
      }

      // Scan ALL tied enabled indices sharing the nearest expiry date, sorted by liquidity priority
      const scanTargets =
        this.config.autoSelectNearestExpiry && selection.tiedIndices.length > 0
          ? selection.tiedIndices
          : selection.enabledSorted;

      this.config.statusMessage = `SCANNING — ${scanTargets.join(', ')} (${selection.activeTargetExpiry || expiryMap[selection.primaryIndex].badgeText})`;

      for (const sym of scanTargets) {
        const snap = await this.evaluateIndexScan(sym, expiryMap[sym]);
        this.snapshots[sym] = snap;
        if (snap.isSqueezed && snap.hasVolumeSpike && snap.breakoutState !== 'NONE') {
          await this.attemptGammaEntry(snap);
          break;
        }
      }
    } catch (err: any) {
      this.lastError = err?.message || 'Gamma Blast tick error';
      this.config.statusMessage = `HALTED — Error: ${this.lastError}`;
    } finally {
      this.isTicking = false;
    }
  }

  public getStatus(): GammaBlastStatusResponse {
    const expiryMap = this.getExpiryMap();
    const selection = this.resolveTargetIndices(expiryMap);
    const openPositions = this.getOpenPositions();
    const activePosition = openPositions[0] || null;
    const isWithinWindow = this.isWithinScanWindow();
    const sessionReady = angelBrokerService.hasVerifiedLiveSession();
    const ist = getIstParts();

    let engineState: GammaBlastStatusResponse['engineState'] = 'STOPPED';
    if (activePosition) {
      engineState = 'POSITION_OPEN';
    } else if (!this.config.enabled) {
      engineState = 'STOPPED';
    } else if (
      this.config.dailyAttemptsUsed >= this.config.maxDailyAttempts ||
      !sessionReady ||
      selection.enabledSorted.length === 0
    ) {
      engineState = 'HALTED';
    } else if (!isWithinWindow) {
      engineState = 'WAITING_WINDOW';
    } else {
      engineState = 'SCANNING';
    }

    for (const sym of GAMMA_BLAST_ALL_INDICES) {
      this.snapshots[sym] = {
        ...this.snapshots[sym],
        expiryInfo: expiryMap[sym],
      };
    }

    return {
      success: true,
      config: {
        ...this.config,
        symbols: { ...this.config.symbols },
        activeTargetIndex: selection.primaryIndex,
        activeTargetExpiry: selection.activeTargetExpiry,
        liveLogs: [...this.config.liveLogs],
      },
      engineState,
      isWithinWindow,
      istTime: ist.timeStr,
      istDate: ist.date,
      activePosition,
      positions: openPositions,
      recentClosedPositions: this.getRecentClosedPositions(),
      expiryMap,
      snapshots: { ...this.snapshots },
      selectedScanIndex: selection.primaryIndex,
      activeTargetExpiry: selection.activeTargetExpiry,
      tiedTargetIndices: selection.tiedIndices,
      sessionReady,
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
    };
  }
}

export const gammaBlastEngine = new GammaBlastEngine();
