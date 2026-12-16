"""
risk_and_breakers.py — Stage 3 Risk-Normalized Position Sizing & Stage 5
Firestore-Backed Circuit Breakers for the Profitbull Scalping Module.

Stage 3 (Position Sizing & Hard Initial SL):
- Initial SL (`SL_0`): tighter of `1.2x ATR(14)` or 3m signal candle swing low/high.
- Strict 0.75% capital risk per trade:
    Lots = floor((Allocated_Capital * 0.0075) / (SL_0_Points * Lot_Size))
  Aborts cleanly if calculated Lots < 1.

Stage 5 (Persistent Capital Protection — Firestore `users/{uid}/scalping_state/{YYYY-MM-DD}`):
- Consecutive Loss Cooldown:
    2 consecutive losses -> pause new entries for 30 minutes.
    3 consecutive losses -> lock module for the rest of the session.
- Daily Max Drawdown Lock:
    Realized + unrealized daily loss <= -2.5% of daily starting capital ->
    immediately square off open trade, cancel pending orders, and lock for the day.
- Daily Profit Ratchet:
    Once intraday net profit exceeds +4.0% of daily starting capital, lock the
    session immediately if net profit pulls back by 30% from its intraday peak.
"""

from __future__ import annotations

import math
import os
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Protocol, runtime_checkable

from .audit_logger import AuditLogger
from .smartapi_executor import DEFAULT_TICK_SIZE, round_to_tick

DEFAULT_FIRESTORE_PROJECT_ID = "consummate-defender-65gvv"
DEFAULT_FIRESTORE_DATABASE_ID = "ai-studio-profitbull-159a3a41-f553-4b3a-bcb5-5cabebffbe0c"

RISK_PER_TRADE_FRACTION = 0.0075  # 0.75% of allocated capital
ATR_INITIAL_SL_MULTIPLIER = 1.2
CONSECUTIVE_LOSS_COOLDOWN_COUNT = 2
CONSECUTIVE_LOSS_COOLDOWN_MINUTES = 30
CONSECUTIVE_LOSS_LOCK_COUNT = 3
DAILY_MAX_DRAWDOWN_PCT = 2.5  # -2.5% of daily starting capital
DAILY_PROFIT_RATCHET_ARM_PCT = 4.0  # +4.0% of daily starting capital
DAILY_PROFIT_RATCHET_PULLBACK_FRACTION = 0.30  # 30% pullback from intraday peak


@dataclass(frozen=True)
class PositionSizeResult:
    """Output of Stage 3 initial SL and risk-normalized lot sizing."""

    approved: bool
    reason_code: str
    message: str
    side: str
    entry_price: float
    initial_sl_price: float
    sl_points: float
    sl_source: str  # "ATR_1_2X" | "SWING_CANDLE"
    lots: int
    quantity: int
    risk_budget_inr: float
    actual_risk_inr: float
    breakeven_offset_points: float


@dataclass
class DailyScalpingState:
    """
    Persistent per-user daily risk state stored at:
      users/{uid}/scalping_state/{YYYY-MM-DD}
    """

    uid: str
    trade_date: str  # YYYY-MM-DD (IST)
    daily_starting_capital: float
    realized_pnl: float = 0.0
    unrealized_pnl: float = 0.0
    intraday_peak_pnl: float = 0.0
    consecutive_losses: int = 0
    total_trades: int = 0
    winning_trades: int = 0
    losing_trades: int = 0
    active_positions: int = 0
    cooldown_until_iso: Optional[str] = None
    circuit_breaker_locked: bool = False
    lock_reason: Optional[str] = None
    profit_ratchet_armed: bool = False
    profit_ratchet_floor_inr: Optional[float] = None
    created_at_iso: str = ""
    updated_at_iso: str = ""

    @property
    def daily_net_pnl(self) -> float:
        return round(self.realized_pnl + self.unrealized_pnl, 2)

    def is_cooldown_active(self, now_utc: Optional[datetime] = None) -> bool:
        if not self.cooldown_until_iso:
            return False
        ref = now_utc or datetime.now(timezone.utc)
        try:
            until = datetime.fromisoformat(self.cooldown_until_iso)
            if until.tzinfo is None:
                until = until.replace(tzinfo=timezone.utc)
            return ref < until
        except ValueError:
            return False

    def to_firestore_dict(self) -> Dict[str, Any]:
        return {
            "uid": self.uid,
            "tradeDate": self.trade_date,
            "dailyStartingCapital": round(float(self.daily_starting_capital), 2),
            "realizedPnl": round(float(self.realized_pnl), 2),
            "unrealizedPnl": round(float(self.unrealized_pnl), 2),
            "intradayPeakPnl": round(float(self.intraday_peak_pnl), 2),
            "consecutiveLosses": int(self.consecutive_losses),
            "totalTrades": int(self.total_trades),
            "winningTrades": int(self.winning_trades),
            "losingTrades": int(self.losing_trades),
            "activePositions": int(self.active_positions),
            "cooldownUntilIso": self.cooldown_until_iso,
            "circuitBreakerLocked": bool(self.circuit_breaker_locked),
            "lockReason": self.lock_reason,
            "profitRatchetArmed": bool(self.profit_ratchet_armed),
            "profitRatchetFloorInr": (
                round(float(self.profit_ratchet_floor_inr), 2)
                if self.profit_ratchet_floor_inr is not None
                else None
            ),
            "createdAtIso": self.created_at_iso,
            "updatedAtIso": self.updated_at_iso,
        }

    @classmethod
    def from_firestore_dict(
        cls,
        data: Dict[str, Any],
        *,
        uid: str,
        trade_date: str,
        default_capital: float,
    ) -> "DailyScalpingState":
        return cls(
            uid=str(data.get("uid") or uid),
            trade_date=str(data.get("tradeDate") or trade_date),
            daily_starting_capital=float(data.get("dailyStartingCapital") or default_capital),
            realized_pnl=float(data.get("realizedPnl") or 0.0),
            unrealized_pnl=float(data.get("unrealizedPnl") or 0.0),
            intraday_peak_pnl=float(data.get("intradayPeakPnl") or 0.0),
            consecutive_losses=int(data.get("consecutiveLosses") or 0),
            total_trades=int(data.get("totalTrades") or 0),
            winning_trades=int(data.get("winningTrades") or 0),
            losing_trades=int(data.get("losingTrades") or 0),
            active_positions=int(data.get("activePositions") or 0),
            cooldown_until_iso=data.get("cooldownUntilIso"),
            circuit_breaker_locked=bool(data.get("circuitBreakerLocked") or False),
            lock_reason=data.get("lockReason"),
            profit_ratchet_armed=bool(data.get("profitRatchetArmed") or False),
            profit_ratchet_floor_inr=(
                float(data["profitRatchetFloorInr"])
                if data.get("profitRatchetFloorInr") is not None
                else None
            ),
            created_at_iso=str(data.get("createdAtIso") or ""),
            updated_at_iso=str(data.get("updatedAtIso") or ""),
        )


@dataclass(frozen=True)
class CircuitBreakerDecision:
    """Outcome of Stage 5 capital protection evaluation."""

    locked: bool
    cooldown_active: bool
    must_square_off: bool
    breaker_code: Optional[str]
    message: str
    state: DailyScalpingState


@runtime_checkable
class ScalpingStateStore(Protocol):
    """Storage abstraction for `users/{uid}/scalping_state/{YYYY-MM-DD}`."""

    def load_or_create(
        self,
        uid: str,
        trade_date: str,
        daily_starting_capital: float,
    ) -> DailyScalpingState:
        ...

    def save(self, state: DailyScalpingState) -> DailyScalpingState:
        ...


class InMemoryScalpingStateStore:
    """Deterministic in-memory store for unit tests and local dry runs."""

    def __init__(self) -> None:
        self._docs: Dict[str, Dict[str, Any]] = {}

    @staticmethod
    def _key(uid: str, trade_date: str) -> str:
        return f"users/{uid}/scalping_state/{trade_date}"

    def load_or_create(
        self,
        uid: str,
        trade_date: str,
        daily_starting_capital: float,
    ) -> DailyScalpingState:
        key = self._key(uid, trade_date)
        existing = self._docs.get(key)
        if existing is not None:
            return DailyScalpingState.from_firestore_dict(
                existing,
                uid=uid,
                trade_date=trade_date,
                default_capital=daily_starting_capital,
            )
        now_iso = datetime.now(timezone.utc).isoformat()
        state = DailyScalpingState(
            uid=uid,
            trade_date=trade_date,
            daily_starting_capital=round(daily_starting_capital, 2),
            created_at_iso=now_iso,
            updated_at_iso=now_iso,
        )
        self._docs[key] = state.to_firestore_dict()
        return state

    def save(self, state: DailyScalpingState) -> DailyScalpingState:
        now_iso = datetime.now(timezone.utc).isoformat()
        if not state.created_at_iso:
            state.created_at_iso = now_iso
        state.updated_at_iso = now_iso
        self._docs[self._key(state.uid, state.trade_date)] = state.to_firestore_dict()
        return state


class FirestoreScalpingStateStore:
    """
    Production Google Cloud Firestore persistence for Cloud Run.

    Uses Application Default Credentials (Workload Identity on Cloud Run —
    never service account JSON key files) and explicitly targets the named
    Firestore database `ai-studio-profitbull-159a3a41-f553-4b3a-bcb5-5cabebffbe0c`.
    Document path: `users/{uid}/scalping_state/{YYYY-MM-DD}`.
    """

    def __init__(
        self,
        *,
        project_id: Optional[str] = None,
        database_id: Optional[str] = None,
        client: Optional[Any] = None,
    ) -> None:
        self._project_id = (
            project_id
            or os.environ.get("GCP_PROJECT_ID")
            or os.environ.get("GOOGLE_CLOUD_PROJECT")
            or DEFAULT_FIRESTORE_PROJECT_ID
        )
        self._database_id = (
            database_id
            or os.environ.get("FIRESTORE_DATABASE_ID")
            or DEFAULT_FIRESTORE_DATABASE_ID
        )
        if client is not None:
            self._db = client
        else:
            from google.cloud import firestore  # type: ignore

            self._db = firestore.Client(
                project=self._project_id,
                database=self._database_id,
            )

    def _doc_ref(self, uid: str, trade_date: str) -> Any:
        if not uid or "/" in uid or not trade_date or "/" in trade_date:
            raise ValueError("Invalid uid or trade_date for Firestore path.")
        return (
            self._db.collection("users")
            .document(uid)
            .collection("scalping_state")
            .document(trade_date)
        )

    def load_or_create(
        self,
        uid: str,
        trade_date: str,
        daily_starting_capital: float,
    ) -> DailyScalpingState:
        from google.cloud import firestore  # type: ignore

        doc_ref = self._doc_ref(uid, trade_date)
        snap = doc_ref.get()
        if snap.exists:
            return DailyScalpingState.from_firestore_dict(
                snap.to_dict() or {},
                uid=uid,
                trade_date=trade_date,
                default_capital=daily_starting_capital,
            )

        now_iso = datetime.now(timezone.utc).isoformat()
        state = DailyScalpingState(
            uid=uid,
            trade_date=trade_date,
            daily_starting_capital=round(daily_starting_capital, 2),
            created_at_iso=now_iso,
            updated_at_iso=now_iso,
        )
        payload = state.to_firestore_dict()
        payload["createdAt"] = firestore.SERVER_TIMESTAMP
        payload["updatedAt"] = firestore.SERVER_TIMESTAMP
        doc_ref.set(payload, merge=False)
        return state

    def save(self, state: DailyScalpingState) -> DailyScalpingState:
        from google.cloud import firestore  # type: ignore

        now_iso = datetime.now(timezone.utc).isoformat()
        if not state.created_at_iso:
            state.created_at_iso = now_iso
        state.updated_at_iso = now_iso
        doc_ref = self._doc_ref(state.uid, state.trade_date)
        payload = state.to_firestore_dict()
        payload["updatedAt"] = firestore.SERVER_TIMESTAMP
        doc_ref.set(payload, merge=True)
        return state


def estimate_breakeven_offset_points(
    *,
    entry_price: float,
    quantity: int,
    round_trip_brokerage_inr: float = 40.0,
    statutory_charge_pct: float = 0.0010,
    tick_size: float = DEFAULT_TICK_SIZE,
) -> float:
    """
    Computes price-point buffer needed to cover Angel One brokerage (INR 20 x 2)
    plus STT/Exchange/SEBI/GST/Stamp charges on round-trip turnover so Phase 2
    Breakeven Lock protects principal strictly.
    """
    if quantity <= 0 or entry_price <= 0:
        return tick_size
    round_trip_turnover = entry_price * quantity * 2.0
    total_cost_inr = round_trip_brokerage_inr + (round_trip_turnover * statutory_charge_pct)
    raw_points = total_cost_inr / float(quantity)
    # Round UP to the next tick so realized exit never slips below zero net P&L
    ticks = math.ceil(raw_points / tick_size) if tick_size > 0 else raw_points
    return round(ticks * tick_size, 4) if tick_size > 0 else round(raw_points, 2)


def calculate_initial_sl_and_lots(
    *,
    side: str,
    entry_price: float,
    atr_14: float,
    signal_candle_low: float,
    signal_candle_high: float,
    allocated_capital: float,
    lot_size: int,
    risk_fraction: float = RISK_PER_TRADE_FRACTION,
    tick_size: float = DEFAULT_TICK_SIZE,
) -> PositionSizeResult:
    """
    Stage 3 Risk-Normalized Position Sizing & Hard Initial SL:
    - SL_0 = tighter of `1.2 * ATR(14)` or 3m signal candle swing low/high.
    - Lots = floor((allocated_capital * 0.0075) / (sl_points * lot_size)).
    - Aborts cleanly if Lots < 1 or inputs are invalid.
    """
    normalized_side = side.upper()
    if normalized_side not in ("LONG", "SHORT"):
        return PositionSizeResult(
            approved=False,
            reason_code="INVALID_SIDE",
            message=f"Unsupported side '{side}'.",
            side=normalized_side,
            entry_price=entry_price,
            initial_sl_price=0.0,
            sl_points=0.0,
            sl_source="NONE",
            lots=0,
            quantity=0,
            risk_budget_inr=0.0,
            actual_risk_inr=0.0,
            breakeven_offset_points=0.0,
        )

    if allocated_capital <= 0 or lot_size <= 0 or entry_price <= 0 or atr_14 <= 0:
        return PositionSizeResult(
            approved=False,
            reason_code="INVALID_SIZING_INPUTS",
            message="Capital, lot_size, entry_price, and atr_14 must be strictly positive.",
            side=normalized_side,
            entry_price=entry_price,
            initial_sl_price=0.0,
            sl_points=0.0,
            sl_source="NONE",
            lots=0,
            quantity=0,
            risk_budget_inr=0.0,
            actual_risk_inr=0.0,
            breakeven_offset_points=0.0,
        )

    atr_dist = ATR_INITIAL_SL_MULTIPLIER * atr_14
    candle_dist = (
        (entry_price - signal_candle_low)
        if normalized_side == "LONG"
        else (signal_candle_high - entry_price)
    )

    if candle_dist > 0 and candle_dist < atr_dist:
        raw_sl_points = candle_dist
        sl_source = "SWING_CANDLE"
    else:
        raw_sl_points = atr_dist
        sl_source = "ATR_1_2X"

    sl_points = max(tick_size, round_to_tick(raw_sl_points, tick_size))
    initial_sl_price = (
        round_to_tick(entry_price - sl_points, tick_size)
        if normalized_side == "LONG"
        else round_to_tick(entry_price + sl_points, tick_size)
    )
    if initial_sl_price <= 0:
        return PositionSizeResult(
            approved=False,
            reason_code="INVALID_SL_PRICE",
            message="Computed initial SL price is non-positive.",
            side=normalized_side,
            entry_price=entry_price,
            initial_sl_price=initial_sl_price,
            sl_points=sl_points,
            sl_source=sl_source,
            lots=0,
            quantity=0,
            risk_budget_inr=0.0,
            actual_risk_inr=0.0,
            breakeven_offset_points=0.0,
        )

    risk_budget_inr = allocated_capital * risk_fraction
    risk_per_lot = sl_points * lot_size
    lots = math.floor(risk_budget_inr / risk_per_lot) if risk_per_lot > 0 else 0

    if lots < 1:
        return PositionSizeResult(
            approved=False,
            reason_code="CALCULATED_LOTS_LT_1",
            message=(
                f"Risk budget INR {risk_budget_inr:.2f} (0.75% of {allocated_capital:.2f}) "
                f"cannot fund 1 lot with SL {sl_points:.2f} pts x lot size {lot_size} "
                f"(INR {risk_per_lot:.2f}/lot)."
            ),
            side=normalized_side,
            entry_price=round_to_tick(entry_price, tick_size),
            initial_sl_price=initial_sl_price,
            sl_points=sl_points,
            sl_source=sl_source,
            lots=0,
            quantity=0,
            risk_budget_inr=round(risk_budget_inr, 2),
            actual_risk_inr=0.0,
            breakeven_offset_points=0.0,
        )

    quantity = lots * lot_size
    actual_risk_inr = sl_points * quantity
    be_offset = estimate_breakeven_offset_points(
        entry_price=entry_price,
        quantity=quantity,
        tick_size=tick_size,
    )

    return PositionSizeResult(
        approved=True,
        reason_code="OK",
        message="Position sizing approved within strict 0.75% risk cap.",
        side=normalized_side,
        entry_price=round_to_tick(entry_price, tick_size),
        initial_sl_price=initial_sl_price,
        sl_points=sl_points,
        sl_source=sl_source,
        lots=lots,
        quantity=quantity,
        risk_budget_inr=round(risk_budget_inr, 2),
        actual_risk_inr=round(actual_risk_inr, 2),
        breakeven_offset_points=be_offset,
    )


class RiskAndBreakerManager:
    """
    Coordinates Stage 3 sizing and Stage 5 Firestore-persisted circuit breakers.
    """

    def __init__(
        self,
        store: ScalpingStateStore,
        *,
        audit_logger: Optional[AuditLogger] = None,
    ) -> None:
        self._store = store
        self._audit = audit_logger or AuditLogger()

    def get_state(
        self,
        *,
        uid: str,
        trade_date: str,
        daily_starting_capital: float,
    ) -> DailyScalpingState:
        return self._store.load_or_create(uid, trade_date, daily_starting_capital)

    def mark_position_opened(
        self,
        *,
        uid: str,
        trade_date: str,
        daily_starting_capital: float,
    ) -> DailyScalpingState:
        state = self._store.load_or_create(uid, trade_date, daily_starting_capital)
        state.active_positions = 1
        state.total_trades += 1
        return self._store.save(state)

    def evaluate_intraday_breakers(
        self,
        *,
        uid: str,
        trade_date: str,
        daily_starting_capital: float,
        unrealized_pnl: float,
        now_utc: Optional[datetime] = None,
    ) -> CircuitBreakerDecision:
        """
        Evaluates Daily Max Drawdown (-2.5%) and Daily Profit Ratchet (+4.0% arm,
        30% pullback from peak) on every tick / candle close and persists to Firestore.
        """
        ref_now = now_utc or datetime.now(timezone.utc)
        state = self._store.load_or_create(uid, trade_date, daily_starting_capital)
        state.unrealized_pnl = round(float(unrealized_pnl), 2)
        daily_net = state.daily_net_pnl

        if daily_net > state.intraday_peak_pnl:
            state.intraday_peak_pnl = daily_net

        # 1. Daily Max Drawdown Lock: -2.5% of daily starting capital
        drawdown_limit_inr = -round(
            state.daily_starting_capital * (DAILY_MAX_DRAWDOWN_PCT / 100.0), 2
        )
        if daily_net <= drawdown_limit_inr:
            newly_locked = not state.circuit_breaker_locked
            state.circuit_breaker_locked = True
            state.lock_reason = "DAILY_MAX_DRAWDOWN_2_5_PCT"
            self._store.save(state)
            msg = (
                f"Daily net P&L INR {daily_net:.2f} breached -2.5% max drawdown "
                f"(INR {drawdown_limit_inr:.2f}). Squaring off and locking session."
            )
            if newly_locked:
                self._audit.log_circuit_breaker(
                    uid=uid,
                    session_date=trade_date,
                    breaker_code="DAILY_MAX_DRAWDOWN_2_5_PCT",
                    message=msg,
                    state_snapshot=asdict(state),
                )
            return CircuitBreakerDecision(
                locked=True,
                cooldown_active=state.is_cooldown_active(ref_now),
                must_square_off=state.active_positions > 0,
                breaker_code="DAILY_MAX_DRAWDOWN_2_5_PCT",
                message=msg,
                state=state,
            )

        # 2. Daily Profit Ratchet: once daily net profit exceeds +4.0%, lock if
        #    daily net profit pulls back by 30% from intraday peak.
        ratchet_arm_inr = round(
            state.daily_starting_capital * (DAILY_PROFIT_RATCHET_ARM_PCT / 100.0), 2
        )
        if state.intraday_peak_pnl > ratchet_arm_inr:
            state.profit_ratchet_armed = True
            computed_floor = round(
                state.intraday_peak_pnl * (1.0 - DAILY_PROFIT_RATCHET_PULLBACK_FRACTION),
                2,
            )
            if (
                state.profit_ratchet_floor_inr is None
                or computed_floor > state.profit_ratchet_floor_inr
            ):
                state.profit_ratchet_floor_inr = computed_floor

            if (
                state.profit_ratchet_floor_inr is not None
                and daily_net <= state.profit_ratchet_floor_inr
            ):
                newly_locked = not state.circuit_breaker_locked
                state.circuit_breaker_locked = True
                state.lock_reason = "DAILY_PROFIT_RATCHET_30_PCT_PULLBACK"
                self._store.save(state)
                msg = (
                    f"Daily Profit Ratchet triggered: Net P&L INR {daily_net:.2f} pulled back "
                    f">=30% from intraday peak INR {state.intraday_peak_pnl:.2f} "
                    f"(Floor INR {state.profit_ratchet_floor_inr:.2f}). Locking session."
                )
                if newly_locked:
                    self._audit.log_circuit_breaker(
                        uid=uid,
                        session_date=trade_date,
                        breaker_code="DAILY_PROFIT_RATCHET_30_PCT_PULLBACK",
                        message=msg,
                        state_snapshot=asdict(state),
                    )
                return CircuitBreakerDecision(
                    locked=True,
                    cooldown_active=state.is_cooldown_active(ref_now),
                    must_square_off=state.active_positions > 0,
                    breaker_code="DAILY_PROFIT_RATCHET_30_PCT_PULLBACK",
                    message=msg,
                    state=state,
                )

        self._store.save(state)
        return CircuitBreakerDecision(
            locked=state.circuit_breaker_locked,
            cooldown_active=state.is_cooldown_active(ref_now),
            must_square_off=False,
            breaker_code=state.lock_reason if state.circuit_breaker_locked else None,
            message="All capital protection breakers clear.",
            state=state,
        )

    def record_trade_closed(
        self,
        *,
        uid: str,
        trade_date: str,
        daily_starting_capital: float,
        realized_trade_pnl: float,
        now_utc: Optional[datetime] = None,
    ) -> CircuitBreakerDecision:
        """
        Records a completed trade into Firestore, clears active_positions,
        evaluates Consecutive Loss Cooldown (2 losses -> 30m) & Daily Lock
        (3 losses -> full day lock), and re-checks Drawdown + Profit Ratchet.
        """
        ref_now = now_utc or datetime.now(timezone.utc)
        state = self._store.load_or_create(uid, trade_date, daily_starting_capital)
        state.active_positions = 0
        state.realized_pnl = round(state.realized_pnl + float(realized_trade_pnl), 2)
        state.unrealized_pnl = 0.0

        if state.daily_net_pnl > state.intraday_peak_pnl:
            state.intraday_peak_pnl = state.daily_net_pnl

        breaker_code: Optional[str] = None
        breaker_msg = "Trade closed and persisted."

        if realized_trade_pnl < 0:
            state.losing_trades += 1
            state.consecutive_losses += 1
            if state.consecutive_losses >= CONSECUTIVE_LOSS_LOCK_COUNT:
                state.circuit_breaker_locked = True
                state.lock_reason = "CONSECUTIVE_LOSS_LIMIT_3"
                breaker_code = "CONSECUTIVE_LOSS_LIMIT_3"
                breaker_msg = (
                    f"{state.consecutive_losses} consecutive losses reached. "
                    "Scalping module locked for the rest of the session."
                )
            elif state.consecutive_losses == CONSECUTIVE_LOSS_COOLDOWN_COUNT:
                cooldown_until = ref_now + timedelta(
                    minutes=CONSECUTIVE_LOSS_COOLDOWN_MINUTES
                )
                state.cooldown_until_iso = cooldown_until.isoformat()
                breaker_code = "CONSECUTIVE_LOSS_COOLDOWN_30M"
                breaker_msg = (
                    f"2 consecutive losses reached. Pausing new entries for 30 minutes "
                    f"until {state.cooldown_until_iso}."
                )
        else:
            if realized_trade_pnl > 0:
                state.winning_trades += 1
            state.consecutive_losses = 0

        self._store.save(state)

        if breaker_code is not None:
            self._audit.log_circuit_breaker(
                uid=uid,
                session_date=trade_date,
                breaker_code=breaker_code,
                message=breaker_msg,
                state_snapshot=asdict(state),
            )

        # Re-evaluate intraday drawdown & profit ratchet on updated realized P&L
        intraday_decision = self.evaluate_intraday_breakers(
            uid=uid,
            trade_date=trade_date,
            daily_starting_capital=daily_starting_capital,
            unrealized_pnl=0.0,
            now_utc=ref_now,
        )
        if intraday_decision.breaker_code is not None:
            return intraday_decision

        return CircuitBreakerDecision(
            locked=state.circuit_breaker_locked,
            cooldown_active=state.is_cooldown_active(ref_now),
            must_square_off=False,
            breaker_code=breaker_code,
            message=breaker_msg,
            state=intraday_decision.state,
        )
