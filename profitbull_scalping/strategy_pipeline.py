"""
strategy_pipeline.py — Single, Unified, Deterministic Profitbull Scalping Pipeline.

Sequential State Machine (Zero duplicate indicator loops or conflicting rules):
  Stage 1: Session & Market Gate (IST windows, Position/Breaker/Cooldown locks,
           Bid-Ask spread <= 0.3%, SmartAPI quote latency < 500 ms)
  Stage 2: High-Probability Confluence Entry (Score >= 80 / 100 on 3m + 15m)
           + Single-Best-Trade Selection (#1 highest score only)
  Stage 3: Risk-Normalized Position Sizing (0.75% capital risk, tighter of
           1.2x ATR(14) or 3m swing candle) + Atomic Entry & Server-Side SL
  Stage 4: Unified 3-Phase Exit State Machine:
           - Phase 1 (0R to < 1.0R): Stagnation Cut after 6 candles (18 min)
           - Phase 2 (1.0R to < 1.5R): Breakeven Lock (Entry +/- Brokerage & Taxes)
           - Phase 3 (>= 1.5R): Momentum Trail (tighter of 3m 9 EMA or 1.0x ATR(14))
  Stage 5: Persistent Firestore Capital Protection Circuit Breakers
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, time, timedelta, timezone
from enum import Enum
from typing import Dict, List, Optional, Sequence, Tuple

from .audit_logger import AuditLogger
from .risk_and_breakers import (
    DailyScalpingState,
    RiskAndBreakerManager,
    calculate_initial_sl_and_lots,
)
from .smartapi_executor import (
    AngelSmartAPIExecutor,
    DEFAULT_TICK_SIZE,
    QuoteSnapshot,
    round_to_tick,
)

IST = timezone(timedelta(hours=5, minutes=30))

# Stage 1 Session Windows (IST)
NSE_BSE_ENTRY_START = time(9, 25)
NSE_BSE_ENTRY_END = time(15, 0)
NSE_BSE_HARD_EOD = time(15, 15)

MCX_ENTRY_START = time(9, 15)
MCX_ENTRY_END = time(23, 0)
MCX_HARD_EOD = time(23, 15)

# Stage 2 Scoring Thresholds (Max 100 pts)
SCORE_REGIME_VOLATILITY_PTS = 25
SCORE_MTF_TREND_PTS = 35
SCORE_VOLUME_CONFIRM_PTS = 25
SCORE_RR_CLEARANCE_PTS = 15
MIN_ENTRY_CONFLUENCE_SCORE = 80

ADX_MIN_THRESHOLD = 22.0
VOLUME_SURGE_MULTIPLIER = 1.5
MIN_SWING_RR_MULTIPLE = 1.5

# Stage 4 Exit Thresholds
STAGNATION_MAX_CANDLES = 6
STAGNATION_MAX_MINUTES = 18.0
BREAKEVEN_LOCK_R = 1.0
MOMENTUM_TRAIL_R = 1.5
MOMENTUM_ATR_MULTIPLIER = 1.0


class MarketSegment(str, Enum):
    NSE_FO = "NSE_FO"
    BSE_FO = "BSE_FO"
    MCX = "MCX"


class Side(str, Enum):
    LONG = "LONG"
    SHORT = "SHORT"


class ExitPhase(str, Enum):
    PHASE_1_STAGNATION_CUT = "PHASE_1_STAGNATION_CUT"
    PHASE_2_BREAKEVEN_LOCK = "PHASE_2_BREAKEVEN_LOCK"
    PHASE_3_MOMENTUM_TRAIL = "PHASE_3_MOMENTUM_TRAIL"


class ExitAction(str, Enum):
    HOLD = "HOLD"
    MODIFY_SL = "MODIFY_SL"
    EXIT_MARKET = "EXIT_MARKET"
    SL_ALREADY_HIT = "SL_ALREADY_HIT"


@dataclass(frozen=True)
class Candle:
    """OHLCV bar in chronological order."""

    timestamp_utc: datetime
    open: float
    high: float
    low: float
    close: float
    volume: float


@dataclass(frozen=True)
class CandidateInstrument:
    """Market data bundle for a single instrument evaluated at a 3m candle close."""

    symbol: str
    symbol_token: str
    exchange: str  # e.g. "NFO", "BFO", "MCX"
    segment: MarketSegment
    lot_size: int
    candles_3m: Sequence[Candle]
    candles_15m: Sequence[Candle]
    quote: QuoteSnapshot
    tick_size: float = DEFAULT_TICK_SIZE


@dataclass(frozen=True)
class Stage1GateResult:
    passed: bool
    reason_code: str
    message: str


@dataclass(frozen=True)
class ScoreBreakdown:
    """Unified Stage 2 confluence breakdown (0..100 pts) — single pass."""

    symbol: str
    side: Optional[Side]
    total_score: int
    regime_volatility_pts: int
    mtf_trend_pts: int
    volume_pts: int
    rr_clearance_pts: int
    adx_15m: float
    bbw_3m: float
    bbw_3m_sma20: float
    ema9_15m: float
    ema21_15m: float
    ema9_3m: float
    vwap_3m: float
    atr14_3m: float
    volume_ratio: float
    rr_to_swing: float
    initial_sl_points: float
    qualified: bool


@dataclass
class OpenPosition:
    """Active single scalping trade managed by the Stage 4 Exit State Machine."""

    uid: str
    session_date: str
    symbol: str
    symbol_token: str
    exchange: str
    segment: MarketSegment
    side: Side
    entry_price: float
    initial_sl_price: float
    current_sl_price: float
    initial_sl_points: float
    breakeven_offset_points: float
    lots: int
    quantity: int
    entry_order_id: str
    sl_order_id: str
    entered_at_utc: datetime
    entry_score: int
    phase: ExitPhase = ExitPhase.PHASE_1_STAGNATION_CUT
    candles_elapsed: int = 0
    stagnation_timer_disabled: bool = False
    tick_size: float = DEFAULT_TICK_SIZE

    def unrealized_points(self, current_price: float) -> float:
        if self.side == Side.LONG:
            return current_price - self.entry_price
        return self.entry_price - current_price

    def unrealized_pnl_inr(self, current_price: float) -> float:
        return round(self.unrealized_points(current_price) * self.quantity, 2)

    def current_r(self, current_price: float) -> float:
        if self.initial_sl_points <= 0:
            return 0.0
        return self.unrealized_points(current_price) / self.initial_sl_points


@dataclass(frozen=True)
class ExitDecision:
    """Result of one Stage 4 exit state-machine evaluation."""

    action: ExitAction
    from_phase: ExitPhase
    to_phase: ExitPhase
    new_sl_price: float
    current_r: float
    unrealized_pnl_inr: float
    reason_code: str
    message: str


@dataclass(frozen=True)
class PipelineTickResult:
    """Unified output of a single pipeline tick/candle-close cycle."""

    stage_reached: str
    action_taken: str
    message: str
    active_position: Optional[OpenPosition] = None
    selected_score: Optional[ScoreBreakdown] = None
    exit_decision: Optional[ExitDecision] = None
    daily_state: Optional[DailyScalpingState] = None


# ============================================================================
# SINGLE-PASS DETERMINISTIC INDICATOR KERNELS (ZERO DUPLICATE LOOPS)
# ============================================================================


def compute_ema(values: Sequence[float], period: int) -> List[float]:
    if not values or period <= 0:
        return []
    k = 2.0 / (period + 1.0)
    out: List[float] = [float(values[0])]
    for val in values[1:]:
        out.append((float(val) * k) + (out[-1] * (1.0 - k)))
    return out


def compute_sma(values: Sequence[float], period: int) -> float:
    if len(values) < period or period <= 0:
        return 0.0
    window = values[-period:]
    return sum(window) / float(period)


def compute_atr(candles: Sequence[Candle], period: int = 14) -> float:
    """Wilder's ATR(14) computed in one linear pass."""
    if len(candles) < period + 1:
        return 0.0
    trs: List[float] = []
    for idx in range(1, len(candles)):
        curr = candles[idx]
        prev_close = candles[idx - 1].close
        tr = max(
            curr.high - curr.low,
            abs(curr.high - prev_close),
            abs(curr.low - prev_close),
        )
        trs.append(tr)
    atr = sum(trs[:period]) / float(period)
    for tr in trs[period:]:
        atr = ((atr * (period - 1)) + tr) / float(period)
    return atr


def compute_adx(candles: Sequence[Candle], period: int = 14) -> float:
    """Wilder's ADX(14) computed in one clean sequential pass."""
    if len(candles) < (period * 2) + 1:
        return 0.0

    trs: List[float] = []
    plus_dms: List[float] = []
    minus_dms: List[float] = []

    for idx in range(1, len(candles)):
        curr = candles[idx]
        prev = candles[idx - 1]
        up_move = curr.high - prev.high
        down_move = prev.low - curr.low
        plus_dm = up_move if (up_move > down_move and up_move > 0) else 0.0
        minus_dm = down_move if (down_move > up_move and down_move > 0) else 0.0
        tr = max(
            curr.high - curr.low,
            abs(curr.high - prev.close),
            abs(curr.low - prev.close),
        )
        trs.append(tr)
        plus_dms.append(plus_dm)
        minus_dms.append(minus_dm)

    sm_tr = sum(trs[:period])
    sm_plus = sum(plus_dms[:period])
    sm_minus = sum(minus_dms[:period])

    dx_values: List[float] = []
    if sm_tr > 0:
        init_plus_di = 100.0 * (sm_plus / sm_tr)
        init_minus_di = 100.0 * (sm_minus / sm_tr)
        init_di_sum = init_plus_di + init_minus_di
        dx_values.append(
            100.0 * abs(init_plus_di - init_minus_di) / init_di_sum
            if init_di_sum > 0
            else 0.0
        )
    else:
        dx_values.append(0.0)

    for idx in range(period, len(trs)):
        sm_tr = sm_tr - (sm_tr / period) + trs[idx]
        sm_plus = sm_plus - (sm_plus / period) + plus_dms[idx]
        sm_minus = sm_minus - (sm_minus / period) + minus_dms[idx]
        if sm_tr <= 0:
            dx_values.append(0.0)
            continue
        plus_di = 100.0 * (sm_plus / sm_tr)
        minus_di = 100.0 * (sm_minus / sm_tr)
        di_sum = plus_di + minus_di
        dx_values.append(100.0 * abs(plus_di - minus_di) / di_sum if di_sum > 0 else 0.0)

    if len(dx_values) < period:
        return 0.0
    adx = sum(dx_values[:period]) / float(period)
    for dx in dx_values[period:]:
        adx = ((adx * (period - 1)) + dx) / float(period)
    return adx


def compute_bbw_and_sma20(
    candles: Sequence[Candle],
    period: int = 20,
    std_mult: float = 2.0,
) -> Tuple[float, float]:
    """
    Computes current 3m Bollinger Band Width and its 20-period average in one pass.
    BBW = (Upper - Lower) / Middle = (2 * std_mult * stdev) / sma.
    """
    closes = [c.close for c in candles]
    if len(closes) < (period * 2) - 1:
        return 0.0, 0.0

    bbw_series: List[float] = []
    for end_idx in range(period, len(closes) + 1):
        window = closes[end_idx - period : end_idx]
        mean = sum(window) / float(period)
        if mean <= 0:
            bbw_series.append(0.0)
            continue
        variance = sum((x - mean) ** 2 for x in window) / float(period)
        stdev = math.sqrt(variance)
        bbw_series.append((2.0 * std_mult * stdev) / mean)

    if len(bbw_series) < period:
        return 0.0, 0.0
    return bbw_series[-1], sum(bbw_series[-period:]) / float(period)


def compute_intraday_vwap(candles: Sequence[Candle]) -> float:
    """Computes cumulative typical-price VWAP across the current session's 3m bars."""
    if not candles:
        return 0.0
    latest_date = candles[-1].timestamp_utc.astimezone(IST).date()
    cum_pv = 0.0
    cum_vol = 0.0
    for bar in candles:
        if bar.timestamp_utc.astimezone(IST).date() != latest_date:
            continue
        typical = (bar.high + bar.low + bar.close) / 3.0
        vol = max(0.0, bar.volume)
        cum_pv += typical * vol
        cum_vol += vol
    if cum_vol <= 0:
        return candles[-1].close
    return cum_pv / cum_vol


def find_nearest_15m_swing_distance(
    candles_15m: Sequence[Candle],
    side: Side,
    entry_price: float,
    lookback: int = 24,
) -> float:
    """
    Finds distance from `entry_price` to the nearest 15m structural swing high
    (for LONG) or swing low (for SHORT) ahead of price.
    If no prior opposing pivot caps price (fresh breakout), uses recent 15m range
    projection so genuine trend breakouts are not artificially penalized.
    """
    window = candles_15m[-lookback:] if len(candles_15m) > lookback else candles_15m
    if len(window) < 3:
        return 0.0

    pivots: List[float] = []
    for i in range(1, len(window) - 1):
        if side == Side.LONG:
            if window[i].high >= window[i - 1].high and window[i].high >= window[i + 1].high:
                if window[i].high > entry_price:
                    pivots.append(window[i].high)
        else:
            if window[i].low <= window[i - 1].low and window[i].low <= window[i + 1].low:
                if window[i].low < entry_price:
                    pivots.append(window[i].low)

    if pivots:
        nearest = min(pivots) if side == Side.LONG else max(pivots)
        return abs(nearest - entry_price)

    # Clear sky breakout beyond lookback swing: measure distance to session extreme or lookback span
    if side == Side.LONG:
        highest = max(c.high for c in window)
        return (highest - entry_price) if highest > entry_price else (highest - min(c.low for c in window))
    lowest = min(c.low for c in window)
    return (entry_price - lowest) if lowest < entry_price else (max(c.high for c in window) - lowest)


# ============================================================================
# UNIFIED STATE-MACHINE PIPELINE
# ============================================================================


class ProfitbullScalpingPipeline:
    """
    Single, unified, deterministic trading pipeline:
      Session Gate -> Single-Best-Trade Signal -> Risk-Sized Entry -> Dynamic Exit -> Circuit Breaker
    """

    def __init__(
        self,
        *,
        uid: str,
        allocated_capital: float,
        risk_manager: RiskAndBreakerManager,
        executor: AngelSmartAPIExecutor,
        audit_logger: Optional[AuditLogger] = None,
    ) -> None:
        self._uid = uid
        self._allocated_capital = float(allocated_capital)
        self._risk = risk_manager
        self._executor = executor
        self._audit = audit_logger or AuditLogger()
        self._active_position: Optional[OpenPosition] = None

    @property
    def active_position(self) -> Optional[OpenPosition]:
        return self._active_position

    @staticmethod
    def to_ist(now_utc: Optional[datetime] = None) -> datetime:
        dt = now_utc or datetime.now(timezone.utc)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(IST)

    @staticmethod
    def is_hard_eod_time(segment: MarketSegment, now_ist: datetime) -> bool:
        t = now_ist.time()
        if segment == MarketSegment.MCX:
            return t >= MCX_HARD_EOD
        return t >= NSE_BSE_HARD_EOD

    # ------------------------------------------------------------------------
    # STAGE 1: SESSION & MARKET GATE (SINGLE PRE-FILTER)
    # ------------------------------------------------------------------------
    def check_stage1_session_gate(
        self,
        *,
        segment: MarketSegment,
        state: DailyScalpingState,
        quote: QuoteSnapshot,
        now_utc: datetime,
    ) -> Stage1GateResult:
        now_ist = self.to_ist(now_utc)
        session_date = now_ist.strftime("%Y-%m-%d")
        t = now_ist.time()

        # 1. Active IST trading window check
        if segment == MarketSegment.MCX:
            in_window = MCX_ENTRY_START <= t <= MCX_ENTRY_END
            window_label = "09:15-23:00 IST"
        else:
            in_window = NSE_BSE_ENTRY_START <= t <= NSE_BSE_ENTRY_END
            window_label = "09:25-15:00 IST"

        if not in_window:
            msg = (
                f"Outside active {segment.value} entry window ({window_label}); "
                f"current IST time is {t.strftime('%H:%M:%S')}."
            )
            self._audit.log_gate_rejection(
                uid=self._uid,
                session_date=session_date,
                segment=segment.value,
                reason_code="OUTSIDE_TRADING_WINDOW",
                message=msg,
                metrics={"ist_time": t.strftime("%H:%M:%S")},
            )
            return Stage1GateResult(False, "OUTSIDE_TRADING_WINDOW", msg)

        # 2. Account & Position Lock
        if state.active_positions != 0 or self._active_position is not None:
            msg = "Single-position lock active: active_positions != 0."
            self._audit.log_gate_rejection(
                uid=self._uid,
                session_date=session_date,
                segment=segment.value,
                reason_code="ACTIVE_POSITION_EXISTS",
                message=msg,
                metrics={"active_positions": state.active_positions},
            )
            return Stage1GateResult(False, "ACTIVE_POSITION_EXISTS", msg)

        if state.circuit_breaker_locked:
            msg = f"Session locked by circuit breaker ({state.lock_reason})."
            self._audit.log_gate_rejection(
                uid=self._uid,
                session_date=session_date,
                segment=segment.value,
                reason_code="CIRCUIT_BREAKER_LOCKED",
                message=msg,
                metrics={"lock_reason": state.lock_reason},
            )
            return Stage1GateResult(False, "CIRCUIT_BREAKER_LOCKED", msg)

        if state.is_cooldown_active(now_utc):
            msg = f"Consecutive-loss cooldown active until {state.cooldown_until_iso}."
            self._audit.log_gate_rejection(
                uid=self._uid,
                session_date=session_date,
                segment=segment.value,
                reason_code="COOLDOWN_ACTIVE",
                message=msg,
                metrics={"cooldown_until_iso": state.cooldown_until_iso},
            )
            return Stage1GateResult(False, "COOLDOWN_ACTIVE", msg)

        # 3. Execution Quality Guard (Spread <= 0.3%, Latency < 500 ms)
        quality = self._executor.evaluate_quote_quality(quote)
        if not quality.passed:
            self._audit.log_gate_rejection(
                uid=self._uid,
                session_date=session_date,
                segment=segment.value,
                reason_code=quality.reason_code,
                message=quality.message,
                metrics={
                    "symbol": quote.symbol,
                    "spread_pct": quality.spread_pct,
                    "latency_ms": quality.latency_ms,
                },
            )
            return Stage1GateResult(False, quality.reason_code, quality.message)

        return Stage1GateResult(True, "OK", "Stage 1 gate passed.")

    # ------------------------------------------------------------------------
    # STAGE 2: HIGH-PROBABILITY CONFLUENCE ENTRY (UNIFIED 0..100 SCORING)
    # ------------------------------------------------------------------------
    def score_candidate(self, candidate: CandidateInstrument) -> ScoreBreakdown:
        """
        Evaluates all 4 confluence factors in ONE unified deterministic pass:
          1. Regime & Volatility Filter (25 pts): 15m ADX(14) > 22 & 3m BBW > 20-SMA(BBW)
          2. Multi-Timeframe Trend Alignment (35 pts):
             - LONG:  15m EMA(9) > EMA(21) AND 3m close > VWAP & > 3m EMA(9)
             - SHORT: 15m EMA(9) < EMA(21) AND 3m close < VWAP & < 3m EMA(9)
          3. Institutional Volume Confirmation (25 pts): 3m vol >= 1.5x 20-period SMA
          4. Reward-to-Risk Clearance (15 pts): nearest 15m swing >= 1.5x initial SL
        """
        c3 = candidate.candles_3m
        c15 = candidate.candles_15m
        if len(c3) < 40 or len(c15) < 30:
            return ScoreBreakdown(
                symbol=candidate.symbol,
                side=None,
                total_score=0,
                regime_volatility_pts=0,
                mtf_trend_pts=0,
                volume_pts=0,
                rr_clearance_pts=0,
                adx_15m=0.0,
                bbw_3m=0.0,
                bbw_3m_sma20=0.0,
                ema9_15m=0.0,
                ema21_15m=0.0,
                ema9_3m=0.0,
                vwap_3m=0.0,
                atr14_3m=0.0,
                volume_ratio=0.0,
                rr_to_swing=0.0,
                initial_sl_points=0.0,
                qualified=False,
            )

        closes_3m = [bar.close for bar in c3]
        closes_15m = [bar.close for bar in c15]
        volumes_3m = [bar.volume for bar in c3]

        latest_3m = c3[-1]
        entry_price = candidate.quote.ltp if candidate.quote.ltp > 0 else latest_3m.close

        # Indicators computed once
        adx_15m = compute_adx(c15, period=14)
        bbw_3m, bbw_3m_sma20 = compute_bbw_and_sma20(c3, period=20, std_mult=2.0)
        ema9_15m = compute_ema(closes_15m, 9)[-1]
        ema21_15m = compute_ema(closes_15m, 21)[-1]
        ema9_3m = compute_ema(closes_3m, 9)[-1]
        vwap_3m = compute_intraday_vwap(c3)
        atr14_3m = compute_atr(c3, period=14)
        vol_sma20 = compute_sma(volumes_3m[:-1], 20) if len(volumes_3m) > 20 else compute_sma(volumes_3m, 20)
        volume_ratio = (latest_3m.volume / vol_sma20) if vol_sma20 > 0 else 0.0

        # Factor 1: Regime & Volatility Filter (25 pts)
        regime_ok = (adx_15m > ADX_MIN_THRESHOLD) and (bbw_3m > bbw_3m_sma20 > 0)
        regime_pts = SCORE_REGIME_VOLATILITY_PTS if regime_ok else 0

        # Factor 2: Multi-Timeframe Trend Alignment (35 pts)
        long_aligned = (
            ema9_15m > ema21_15m
            and latest_3m.close > vwap_3m
            and latest_3m.close > ema9_3m
        )
        short_aligned = (
            ema9_15m < ema21_15m
            and latest_3m.close < vwap_3m
            and latest_3m.close < ema9_3m
        )
        side: Optional[Side] = None
        mtf_pts = 0
        if long_aligned:
            side = Side.LONG
            mtf_pts = SCORE_MTF_TREND_PTS
        elif short_aligned:
            side = Side.SHORT
            mtf_pts = SCORE_MTF_TREND_PTS

        # Factor 3: Institutional Volume Confirmation (25 pts)
        volume_pts = SCORE_VOLUME_CONFIRM_PTS if volume_ratio >= VOLUME_SURGE_MULTIPLIER else 0

        # Factor 4: Reward-to-Risk Clearance (15 pts)
        rr_pts = 0
        rr_to_swing = 0.0
        sl_points = 0.0
        if side is not None and atr14_3m > 0:
            sizing_preview = calculate_initial_sl_and_lots(
                side=side.value,
                entry_price=entry_price,
                atr_14=atr14_3m,
                signal_candle_low=latest_3m.low,
                signal_candle_high=latest_3m.high,
                allocated_capital=self._allocated_capital,
                lot_size=candidate.lot_size,
                tick_size=candidate.tick_size,
            )
            sl_points = sizing_preview.sl_points
            if sl_points > 0:
                swing_dist = find_nearest_15m_swing_distance(c15, side, entry_price)
                rr_to_swing = swing_dist / sl_points
                if rr_to_swing >= MIN_SWING_RR_MULTIPLE:
                    rr_pts = SCORE_RR_CLEARANCE_PTS

        total_score = regime_pts + mtf_pts + volume_pts + rr_pts
        qualified = (side is not None) and (total_score >= MIN_ENTRY_CONFLUENCE_SCORE)

        return ScoreBreakdown(
            symbol=candidate.symbol,
            side=side,
            total_score=total_score,
            regime_volatility_pts=regime_pts,
            mtf_trend_pts=mtf_pts,
            volume_pts=volume_pts,
            rr_clearance_pts=rr_pts,
            adx_15m=round(adx_15m, 2),
            bbw_3m=round(bbw_3m, 5),
            bbw_3m_sma20=round(bbw_3m_sma20, 5),
            ema9_15m=round(ema9_15m, 2),
            ema21_15m=round(ema21_15m, 2),
            ema9_3m=round(ema9_3m, 2),
            vwap_3m=round(vwap_3m, 2),
            atr14_3m=round(atr14_3m, 2),
            volume_ratio=round(volume_ratio, 2),
            rr_to_swing=round(rr_to_swing, 2),
            initial_sl_points=round(sl_points, 2),
            qualified=qualified,
        )

    # ------------------------------------------------------------------------
    # STAGES 1 -> 2 -> 3: CANDLE-CLOSE ENTRY EVALUATION & SINGLE-BEST EXECUTION
    # ------------------------------------------------------------------------
    def evaluate_entry_cycle(
        self,
        candidates: Sequence[CandidateInstrument],
        *,
        now_utc: Optional[datetime] = None,
        order_type: str = "MARKET",
    ) -> PipelineTickResult:
        """
        Evaluates all candidate instruments on a 3m candle close through:
          Stage 1 (Gate) -> Stage 2 (Score & Single-Best-Trade) -> Stage 3 (Risk-Sized Atomic Entry).
        """
        ref_now = now_utc or datetime.now(timezone.utc)
        now_ist = self.to_ist(ref_now)
        session_date = now_ist.strftime("%Y-%m-%d")

        state = self._risk.get_state(
            uid=self._uid,
            trade_date=session_date,
            daily_starting_capital=self._allocated_capital,
        )

        if not candidates:
            return PipelineTickResult(
                stage_reached="STAGE_1_SESSION_GATE",
                action_taken="NO_CANDIDATES",
                message="No instruments provided for evaluation.",
                active_position=self._active_position,
                daily_state=state,
            )

        # Pass each candidate sequentially through Stage 1 then Stage 2
        qualified_pairs: List[Tuple[CandidateInstrument, ScoreBreakdown]] = []
        scored_all: List[Tuple[CandidateInstrument, ScoreBreakdown]] = []

        for cand in candidates:
            gate = self.check_stage1_session_gate(
                segment=cand.segment,
                state=state,
                quote=cand.quote,
                now_utc=ref_now,
            )
            if not gate.passed:
                # Account-level locks apply globally — short-circuit immediately
                if gate.reason_code in (
                    "ACTIVE_POSITION_EXISTS",
                    "CIRCUIT_BREAKER_LOCKED",
                    "COOLDOWN_ACTIVE",
                ):
                    return PipelineTickResult(
                        stage_reached="STAGE_1_SESSION_GATE",
                        action_taken="GATE_BLOCKED",
                        message=gate.message,
                        active_position=self._active_position,
                        daily_state=state,
                    )
                continue

            breakdown = self.score_candidate(cand)
            scored_all.append((cand, breakdown))
            if breakdown.qualified and breakdown.side is not None:
                qualified_pairs.append((cand, breakdown))

        if not qualified_pairs:
            for _, bd in scored_all:
                self._audit.log_score_breakdown(
                    uid=self._uid,
                    session_date=session_date,
                    symbol=bd.symbol,
                    side=bd.side.value if bd.side else "NONE",
                    total_score=bd.total_score,
                    qualified=False,
                    selected_as_best=False,
                    components=self._score_components_dict(bd),
                )
            return PipelineTickResult(
                stage_reached="STAGE_2_CONFLUENCE_SIGNAL",
                action_taken="NO_QUALIFIED_SETUP",
                message="No instrument met the >= 80/100 confluence threshold.",
                active_position=self._active_position,
                daily_state=state,
            )

        # Single-Best-Trade Selection: rank by score DESC, rr_to_swing DESC, volume_ratio DESC
        qualified_pairs.sort(
            key=lambda pair: (
                pair[1].total_score,
                pair[1].rr_to_swing,
                pair[1].volume_ratio,
            ),
            reverse=True,
        )
        best_candidate, best_score = qualified_pairs[0]

        for _, bd in scored_all:
            self._audit.log_score_breakdown(
                uid=self._uid,
                session_date=session_date,
                symbol=bd.symbol,
                side=bd.side.value if bd.side else "NONE",
                total_score=bd.total_score,
                qualified=bd.qualified,
                selected_as_best=(bd.symbol == best_score.symbol),
                components=self._score_components_dict(bd),
            )

        # Stage 3: Risk-Normalized Position Sizing (0.75% strict risk)
        assert best_score.side is not None
        latest_3m = best_candidate.candles_3m[-1]
        entry_price = (
            best_candidate.quote.ltp if best_candidate.quote.ltp > 0 else latest_3m.close
        )
        sizing = calculate_initial_sl_and_lots(
            side=best_score.side.value,
            entry_price=entry_price,
            atr_14=best_score.atr14_3m,
            signal_candle_low=latest_3m.low,
            signal_candle_high=latest_3m.high,
            allocated_capital=self._allocated_capital,
            lot_size=best_candidate.lot_size,
            tick_size=best_candidate.tick_size,
        )

        if not sizing.approved:
            self._audit.log_gate_rejection(
                uid=self._uid,
                session_date=session_date,
                segment=best_candidate.segment.value,
                reason_code=sizing.reason_code,
                message=sizing.message,
                metrics={
                    "symbol": best_candidate.symbol,
                    "sl_points": sizing.sl_points,
                    "risk_budget_inr": sizing.risk_budget_inr,
                },
            )
            return PipelineTickResult(
                stage_reached="STAGE_3_RISK_SIZED_ENTRY",
                action_taken="ABORTED_RISK_SIZING",
                message=sizing.message,
                selected_score=best_score,
                daily_state=state,
            )

        # Stage 3 Atomic Entry + Immediate Server-Side SL
        order_result = self._executor.place_atomic_entry_with_sl(
            uid=self._uid,
            session_date=session_date,
            symbol=best_candidate.symbol,
            symbol_token=best_candidate.symbol_token,
            exchange=best_candidate.exchange,
            side=best_score.side.value,
            quantity=sizing.quantity,
            entry_price=sizing.entry_price,
            initial_sl_price=sizing.initial_sl_price,
            order_type=order_type,
        )

        updated_state = self._risk.mark_position_opened(
            uid=self._uid,
            trade_date=session_date,
            daily_starting_capital=self._allocated_capital,
        )

        position = OpenPosition(
            uid=self._uid,
            session_date=session_date,
            symbol=best_candidate.symbol,
            symbol_token=best_candidate.symbol_token,
            exchange=best_candidate.exchange,
            segment=best_candidate.segment,
            side=best_score.side,
            entry_price=order_result.executed_price,
            initial_sl_price=order_result.sl_trigger_price,
            current_sl_price=order_result.sl_trigger_price,
            initial_sl_points=sizing.sl_points,
            breakeven_offset_points=sizing.breakeven_offset_points,
            lots=sizing.lots,
            quantity=sizing.quantity,
            entry_order_id=order_result.entry_order_id,
            sl_order_id=order_result.sl_order_id,
            entered_at_utc=ref_now,
            entry_score=best_score.total_score,
            phase=ExitPhase.PHASE_1_STAGNATION_CUT,
            candles_elapsed=0,
            stagnation_timer_disabled=False,
            tick_size=best_candidate.tick_size,
        )
        self._active_position = position

        self._audit.log_trade_entry(
            uid=self._uid,
            session_date=session_date,
            symbol=position.symbol,
            side=position.side.value,
            entry_price=position.entry_price,
            initial_sl=position.initial_sl_price,
            sl_points=position.initial_sl_points,
            lots=position.lots,
            quantity=position.quantity,
            risk_amount_inr=sizing.actual_risk_inr,
            entry_order_id=position.entry_order_id,
            sl_order_id=position.sl_order_id,
            score=best_score.total_score,
        )

        return PipelineTickResult(
            stage_reached="STAGE_3_RISK_SIZED_ENTRY",
            action_taken="TRADE_ENTERED",
            message=(
                f"Entered {position.side.value} {position.symbol} ({position.lots} lots, "
                f"qty {position.quantity}) @ {position.entry_price:.2f} with atomic SL "
                f"@ {position.initial_sl_price:.2f}."
            ),
            active_position=position,
            selected_score=best_score,
            daily_state=updated_state,
        )

    # ------------------------------------------------------------------------
    # STAGE 4 & 5: UNIFIED 3-PHASE EXIT STATE MACHINE + CIRCUIT BREAKERS
    # ------------------------------------------------------------------------
    def manage_open_position(
        self,
        *,
        current_price: float,
        candles_3m: Optional[Sequence[Candle]] = None,
        is_candle_close: bool = False,
        now_utc: Optional[datetime] = None,
    ) -> PipelineTickResult:
        """
        Evaluates the active position on every tick or 3m candle close:
          - Preemptive Hard EOD Square-Off (15:15 IST NSE/BSE, 23:15 IST MCX)
          - Preemptive Stage 5 Circuit Breakers (-2.5% Drawdown, +4.0%/30% Profit Ratchet)
          - Server-Side SL Hit Detection
          - Phase 1 (0R..<1.0R): Stagnation Cut after 6 candles (18 min)
          - Phase 2 (1.0R..<1.5R): Breakeven Lock (Entry +/- Brokerage & Taxes)
          - Phase 3 (>=1.5R): Momentum Trail on every 3m candle close to tighter of
            3m 9 EMA or 1.0x ATR(14) behind price.
        """
        ref_now = now_utc or datetime.now(timezone.utc)
        now_ist = self.to_ist(ref_now)
        session_date = now_ist.strftime("%Y-%m-%d")

        if self._active_position is None:
            state = self._risk.get_state(
                uid=self._uid,
                trade_date=session_date,
                daily_starting_capital=self._allocated_capital,
            )
            return PipelineTickResult(
                stage_reached="STAGE_4_EXIT_STATE_MACHINE",
                action_taken="NO_OPEN_POSITION",
                message="No open position to manage.",
                daily_state=state,
            )

        pos = self._active_position
        if is_candle_close:
            pos.candles_elapsed += 1

        from_phase = pos.phase
        old_sl = pos.current_sl_price
        curr_r = pos.current_r(current_price)
        unrealized_pnl = pos.unrealized_pnl_inr(current_price)

        # 1. Preemptive Hard EOD Square-Off
        if self.is_hard_eod_time(pos.segment, now_ist):
            return self._execute_market_exit(
                pos=pos,
                current_price=current_price,
                curr_r=curr_r,
                reason_code="HARD_EOD_SQUARE_OFF",
                message=(
                    f"Hard EOD square-off triggered for {pos.segment.value} at "
                    f"{now_ist.strftime('%H:%M:%S')} IST."
                ),
                now_utc=ref_now,
            )

        # 2. Preemptive Stage 5 Intraday Circuit Breakers (-2.5% DD / +4.0% Profit Ratchet)
        breaker = self._risk.evaluate_intraday_breakers(
            uid=self._uid,
            trade_date=pos.session_date,
            daily_starting_capital=self._allocated_capital,
            unrealized_pnl=unrealized_pnl,
            now_utc=ref_now,
        )
        if breaker.must_square_off:
            return self._execute_market_exit(
                pos=pos,
                current_price=current_price,
                curr_r=curr_r,
                reason_code=breaker.breaker_code or "CIRCUIT_BREAKER_EXIT",
                message=breaker.message,
                now_utc=ref_now,
            )

        # 3. Check if server-side SL was hit on current tick
        sl_hit = (
            (pos.side == Side.LONG and current_price <= pos.current_sl_price)
            or (pos.side == Side.SHORT and current_price >= pos.current_sl_price)
        )
        if sl_hit:
            round_trip_charges = max(0.0, pos.breakeven_offset_points * pos.quantity)
            realized_pnl = round(
                pos.unrealized_pnl_inr(pos.current_sl_price) - round_trip_charges, 2
            )
            closed_decision = self._risk.record_trade_closed(
                uid=self._uid,
                trade_date=pos.session_date,
                daily_starting_capital=self._allocated_capital,
                realized_trade_pnl=realized_pnl,
                now_utc=ref_now,
            )
            self._audit.log_phase_transition(
                uid=self._uid,
                session_date=pos.session_date,
                symbol=pos.symbol,
                from_phase=from_phase.value,
                to_phase=from_phase.value,
                current_price=pos.current_sl_price,
                current_r=pos.current_r(pos.current_sl_price),
                old_sl=old_sl,
                new_sl=pos.current_sl_price,
                action=ExitAction.SL_ALREADY_HIT.value,
                reason=f"Server-side SmartAPI SL triggered @ {pos.current_sl_price:.2f} (Realized INR {realized_pnl:.2f}).",
            )
            self._active_position = None
            return PipelineTickResult(
                stage_reached="STAGE_4_EXIT_STATE_MACHINE",
                action_taken=ExitAction.SL_ALREADY_HIT.value,
                message=f"Server-side SL hit @ {pos.current_sl_price:.2f}.",
                active_position=None,
                exit_decision=ExitDecision(
                    action=ExitAction.SL_ALREADY_HIT,
                    from_phase=from_phase,
                    to_phase=from_phase,
                    new_sl_price=pos.current_sl_price,
                    current_r=round(pos.current_r(pos.current_sl_price), 3),
                    unrealized_pnl_inr=realized_pnl,
                    reason_code="SERVER_SL_HIT",
                    message="Position closed by server-side SmartAPI SL.",
                ),
                daily_state=closed_decision.state,
            )

        # 4. Mutually Exclusive 3-Phase Exit Transitions
        # Phase promotion is strictly monotonic: Phase 1 -> Phase 2 -> Phase 3
        if curr_r >= MOMENTUM_TRAIL_R and pos.phase != ExitPhase.PHASE_3_MOMENTUM_TRAIL:
            pos.phase = ExitPhase.PHASE_3_MOMENTUM_TRAIL
            pos.stagnation_timer_disabled = True
        elif curr_r >= BREAKEVEN_LOCK_R and pos.phase == ExitPhase.PHASE_1_STAGNATION_CUT:
            pos.phase = ExitPhase.PHASE_2_BREAKEVEN_LOCK

        # --- PHASE 3: MOMENTUM TRAIL (>= 1.5R) ---
        if pos.phase == ExitPhase.PHASE_3_MOMENTUM_TRAIL:
            pos.stagnation_timer_disabled = True
            be_sl = self._compute_breakeven_sl(pos)
            target_sl = pos.current_sl_price

            # Always ensure SL is at least at breakeven when jumping straight from Phase 1 -> Phase 3
            if (pos.side == Side.LONG and be_sl > target_sl) or (
                pos.side == Side.SHORT and be_sl < target_sl
            ):
                target_sl = be_sl

            # Trail on every 3m candle close to tighter of 3m 9 EMA or 1.0x ATR(14)
            if is_candle_close and candles_3m and len(candles_3m) >= 15:
                closes_3m = [b.close for b in candles_3m]
                ema9_3m = compute_ema(closes_3m, 9)[-1]
                atr14_3m = compute_atr(candles_3m, 14)
                ref_close = candles_3m[-1].close
                if pos.side == Side.LONG:
                    atr_trail = ref_close - (MOMENTUM_ATR_MULTIPLIER * atr14_3m)
                    tighter_trail = max(ema9_3m, atr_trail)
                    # Never push SL at or above live price on a trailing update
                    safe_trail = min(tighter_trail, current_price - pos.tick_size)
                    if safe_trail > target_sl:
                        target_sl = round_to_tick(safe_trail, pos.tick_size)
                else:
                    atr_trail = ref_close + (MOMENTUM_ATR_MULTIPLIER * atr14_3m)
                    tighter_trail = min(ema9_3m, atr_trail)
                    safe_trail = max(tighter_trail, current_price + pos.tick_size)
                    if safe_trail < target_sl:
                        target_sl = round_to_tick(safe_trail, pos.tick_size)

            if target_sl != old_sl:
                updated_sl = self._executor.modify_stoploss_order(
                    sl_order_id=pos.sl_order_id,
                    symbol=pos.symbol,
                    symbol_token=pos.symbol_token,
                    exchange=pos.exchange,
                    side=pos.side.value,
                    quantity=pos.quantity,
                    current_sl_price=pos.current_sl_price,
                    new_sl_price=target_sl,
                )
                pos.current_sl_price = updated_sl
                reason = (
                    "Phase 3 Momentum Trail active (>=1.5R): stagnation timer disabled; "
                    f"trailed server-side SL monotonically to {updated_sl:.2f} "
                    "(tighter of 3m 9 EMA or 1.0x ATR(14))."
                )
                self._audit.log_phase_transition(
                    uid=self._uid,
                    session_date=pos.session_date,
                    symbol=pos.symbol,
                    from_phase=from_phase.value,
                    to_phase=pos.phase.value,
                    current_price=current_price,
                    current_r=curr_r,
                    old_sl=old_sl,
                    new_sl=updated_sl,
                    action=ExitAction.MODIFY_SL.value,
                    reason=reason,
                )
                return PipelineTickResult(
                    stage_reached="STAGE_4_EXIT_STATE_MACHINE",
                    action_taken=ExitAction.MODIFY_SL.value,
                    message=reason,
                    active_position=pos,
                    exit_decision=ExitDecision(
                        action=ExitAction.MODIFY_SL,
                        from_phase=from_phase,
                        to_phase=pos.phase,
                        new_sl_price=updated_sl,
                        current_r=round(curr_r, 3),
                        unrealized_pnl_inr=unrealized_pnl,
                        reason_code="PHASE_3_MOMENTUM_TRAIL_UPDATE",
                        message=reason,
                    ),
                    daily_state=breaker.state,
                )

            if from_phase != pos.phase:
                reason = "Entered Phase 3 Momentum Trail (>=1.5R); stagnation timer disabled."
                self._audit.log_phase_transition(
                    uid=self._uid,
                    session_date=pos.session_date,
                    symbol=pos.symbol,
                    from_phase=from_phase.value,
                    to_phase=pos.phase.value,
                    current_price=current_price,
                    current_r=curr_r,
                    old_sl=old_sl,
                    new_sl=pos.current_sl_price,
                    action=ExitAction.HOLD.value,
                    reason=reason,
                )

            return PipelineTickResult(
                stage_reached="STAGE_4_EXIT_STATE_MACHINE",
                action_taken=ExitAction.HOLD.value,
                message="Holding in Phase 3 Momentum Trail.",
                active_position=pos,
                exit_decision=ExitDecision(
                    action=ExitAction.HOLD,
                    from_phase=from_phase,
                    to_phase=pos.phase,
                    new_sl_price=pos.current_sl_price,
                    current_r=round(curr_r, 3),
                    unrealized_pnl_inr=unrealized_pnl,
                    reason_code="PHASE_3_HOLD",
                    message="Holding in Phase 3 Momentum Trail.",
                ),
                daily_state=breaker.state,
            )

        # --- PHASE 2: BREAKEVEN LOCK (1.0R to < 1.5R) ---
        if pos.phase == ExitPhase.PHASE_2_BREAKEVEN_LOCK:
            be_sl = self._compute_breakeven_sl(pos)
            needs_be_move = (
                (pos.side == Side.LONG and be_sl > pos.current_sl_price)
                or (pos.side == Side.SHORT and be_sl < pos.current_sl_price)
            )
            if needs_be_move:
                updated_sl = self._executor.modify_stoploss_order(
                    sl_order_id=pos.sl_order_id,
                    symbol=pos.symbol,
                    symbol_token=pos.symbol_token,
                    exchange=pos.exchange,
                    side=pos.side.value,
                    quantity=pos.quantity,
                    current_sl_price=pos.current_sl_price,
                    new_sl_price=be_sl,
                )
                pos.current_sl_price = updated_sl
                reason = (
                    f"Phase 2 Breakeven Lock triggered at {curr_r:.2f}R: moved server-side SL "
                    f"to {updated_sl:.2f} (Entry +/- Brokerage & Taxes)."
                )
                self._audit.log_phase_transition(
                    uid=self._uid,
                    session_date=pos.session_date,
                    symbol=pos.symbol,
                    from_phase=from_phase.value,
                    to_phase=pos.phase.value,
                    current_price=current_price,
                    current_r=curr_r,
                    old_sl=old_sl,
                    new_sl=updated_sl,
                    action=ExitAction.MODIFY_SL.value,
                    reason=reason,
                )
                return PipelineTickResult(
                    stage_reached="STAGE_4_EXIT_STATE_MACHINE",
                    action_taken=ExitAction.MODIFY_SL.value,
                    message=reason,
                    active_position=pos,
                    exit_decision=ExitDecision(
                        action=ExitAction.MODIFY_SL,
                        from_phase=from_phase,
                        to_phase=pos.phase,
                        new_sl_price=updated_sl,
                        current_r=round(curr_r, 3),
                        unrealized_pnl_inr=unrealized_pnl,
                        reason_code="PHASE_2_BREAKEVEN_LOCKED",
                        message=reason,
                    ),
                    daily_state=breaker.state,
                )

            return PipelineTickResult(
                stage_reached="STAGE_4_EXIT_STATE_MACHINE",
                action_taken=ExitAction.HOLD.value,
                message="Holding in Phase 2 Breakeven Lock.",
                active_position=pos,
                exit_decision=ExitDecision(
                    action=ExitAction.HOLD,
                    from_phase=from_phase,
                    to_phase=pos.phase,
                    new_sl_price=pos.current_sl_price,
                    current_r=round(curr_r, 3),
                    unrealized_pnl_inr=unrealized_pnl,
                    reason_code="PHASE_2_HOLD",
                    message="Holding in Phase 2 Breakeven Lock.",
                ),
                daily_state=breaker.state,
            )

        # --- PHASE 1: STAGNATION CUT (0R to < 1.0R) ---
        elapsed_minutes = (ref_now - pos.entered_at_utc).total_seconds() / 60.0
        stagnated = (not pos.stagnation_timer_disabled) and (
            pos.candles_elapsed >= STAGNATION_MAX_CANDLES
            or elapsed_minutes >= STAGNATION_MAX_MINUTES
        )
        if stagnated:
            return self._execute_market_exit(
                pos=pos,
                current_price=current_price,
                curr_r=curr_r,
                reason_code="PHASE_1_STAGNATION_CUT",
                message=(
                    f"Phase 1 Stagnation Cut: failed to reach 1.0R within "
                    f"{STAGNATION_MAX_CANDLES} candles / {STAGNATION_MAX_MINUTES:.0f} min "
                    f"(elapsed={pos.candles_elapsed} candles, {elapsed_minutes:.1f} min, "
                    f"current={curr_r:.2f}R). Exiting immediately at market."
                ),
                now_utc=ref_now,
            )

        return PipelineTickResult(
            stage_reached="STAGE_4_EXIT_STATE_MACHINE",
            action_taken=ExitAction.HOLD.value,
            message=f"Holding in Phase 1 ({curr_r:.2f}R, {pos.candles_elapsed}/6 candles).",
            active_position=pos,
            exit_decision=ExitDecision(
                action=ExitAction.HOLD,
                from_phase=from_phase,
                to_phase=pos.phase,
                new_sl_price=pos.current_sl_price,
                current_r=round(curr_r, 3),
                unrealized_pnl_inr=unrealized_pnl,
                reason_code="PHASE_1_HOLD",
                message="Holding in Phase 1 waiting for 1.0R.",
            ),
            daily_state=breaker.state,
        )

    def _compute_breakeven_sl(self, pos: OpenPosition) -> float:
        if pos.side == Side.LONG:
            return round_to_tick(
                pos.entry_price + pos.breakeven_offset_points, pos.tick_size
            )
        return round_to_tick(
            pos.entry_price - pos.breakeven_offset_points, pos.tick_size
        )

    def _execute_market_exit(
        self,
        *,
        pos: OpenPosition,
        current_price: float,
        curr_r: float,
        reason_code: str,
        message: str,
        now_utc: datetime,
    ) -> PipelineTickResult:
        sq = self._executor.square_off_and_cancel_all(
            symbol=pos.symbol,
            symbol_token=pos.symbol_token,
            exchange=pos.exchange,
            side=pos.side.value,
            quantity=pos.quantity,
            sl_order_id=pos.sl_order_id,
            reference_price=current_price,
        )
        round_trip_charges = max(0.0, pos.breakeven_offset_points * pos.quantity)
        realized_pnl = round(
            pos.unrealized_pnl_inr(sq.exit_price) - round_trip_charges, 2
        )
        closed_decision = self._risk.record_trade_closed(
            uid=self._uid,
            trade_date=pos.session_date,
            daily_starting_capital=self._allocated_capital,
            realized_trade_pnl=realized_pnl,
            now_utc=now_utc,
        )
        self._audit.log_phase_transition(
            uid=self._uid,
            session_date=pos.session_date,
            symbol=pos.symbol,
            from_phase=pos.phase.value,
            to_phase=pos.phase.value,
            current_price=sq.exit_price,
            current_r=curr_r,
            old_sl=pos.current_sl_price,
            new_sl=sq.exit_price,
            action=ExitAction.EXIT_MARKET.value,
            reason=f"{message} (Exit order {sq.exit_order_id}, Realized INR {realized_pnl:.2f})",
        )
        self._active_position = None
        return PipelineTickResult(
            stage_reached="STAGE_4_EXIT_STATE_MACHINE",
            action_taken=ExitAction.EXIT_MARKET.value,
            message=message,
            active_position=None,
            exit_decision=ExitDecision(
                action=ExitAction.EXIT_MARKET,
                from_phase=pos.phase,
                to_phase=pos.phase,
                new_sl_price=sq.exit_price,
                current_r=round(curr_r, 3),
                unrealized_pnl_inr=realized_pnl,
                reason_code=reason_code,
                message=message,
            ),
            daily_state=closed_decision.state,
        )

    @staticmethod
    def _score_components_dict(bd: ScoreBreakdown) -> Dict[str, object]:
        return {
            "regime_volatility_pts": bd.regime_volatility_pts,
            "mtf_trend_pts": bd.mtf_trend_pts,
            "volume_pts": bd.volume_pts,
            "rr_clearance_pts": bd.rr_clearance_pts,
            "adx_15m": bd.adx_15m,
            "bbw_3m": bd.bbw_3m,
            "bbw_3m_sma20": bd.bbw_3m_sma20,
            "ema9_15m": bd.ema9_15m,
            "ema21_15m": bd.ema21_15m,
            "ema9_3m": bd.ema9_3m,
            "vwap_3m": bd.vwap_3m,
            "atr14_3m": bd.atr14_3m,
            "volume_ratio": bd.volume_ratio,
            "rr_to_swing": bd.rr_to_swing,
            "initial_sl_points": bd.initial_sl_points,
        }
