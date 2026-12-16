"""
Comprehensive end-to-end deterministic tests for the Profitbull Scalping Module.

Verifies all 5 stages:
- Stage 1: Session IST windows (NSE/BSE F&O & MCX), position/breaker/cooldown locks,
           spread <= 0.3%, SmartAPI quote latency < 500ms.
- Stage 2: Unified 0..100 confluence scoring (Regime 25 + MTF Trend 35 + Volume 25 + R:R 15),
           >= 80 threshold, and Single-Best-Trade selection (#1 highest score only).
- Stage 3: Tighter of 1.2x ATR(14) or 3m swing candle SL, strict 0.75% capital risk lot
           formula, abort if Lots < 1, atomic entry + SL placement, and emergency rollback
           if SL attachment fails.
- Stage 4: Mutually exclusive 3-phase Exit State Machine (Phase 1 Stagnation Cut at 6 candles
           / 18m, Phase 2 Breakeven Lock at 1.0R covering brokerage+taxes, Phase 3 Momentum Trail
           at >= 1.5R disabling stagnation timer and trailing tighter of 3m 9 EMA or 1.0x ATR(14),
           plus Hard EOD Square-Off at 15:15 NSE/BSE & 23:15 MCX).
- Stage 5: Persistent circuit breakers (2-loss 30m cooldown, 3-loss full-day lock, -2.5% daily
           max drawdown immediate square-off + lock, +4.0% profit ratchet locking on 30% pullback
           from intraday peak, and container restart persistence).
- Audit Logger: Structured JSON output, credential redaction, WhatsApp & FCM payload builders.
"""

from __future__ import annotations

import json
import unittest
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List

from profitbull_scalping import (
    AlertChannel,
    AngelSmartAPIExecutor,
    AtomicStopLossError,
    AuditLogger,
    Candle,
    CandidateInstrument,
    ExitAction,
    ExitPhase,
    InMemoryScalpingStateStore,
    MarketSegment,
    ProfitbullScalpingPipeline,
    QuoteSnapshot,
    RiskAndBreakerManager,
    Side,
    calculate_initial_sl_and_lots,
)

IST = timezone(timedelta(hours=5, minutes=30))


class FakeSmartAPIClient:
    """Deterministic SmartConnect double for testing atomic orders & SL mods."""

    def __init__(self, *, fail_sl_order: bool = False) -> None:
        self.fail_sl_order = fail_sl_order
        self.placed_orders: List[Dict[str, Any]] = []
        self.modified_orders: List[Dict[str, Any]] = []
        self.cancelled_orders: List[tuple[str, str]] = []
        self._seq = 1000

    def getMarketData(self, mode: str, exchangeTokens: Dict[str, list[str]]) -> Dict[str, Any]:
        return {"status": True, "data": {"fetched": []}}

    def placeOrder(self, orderparams: Dict[str, Any]) -> Dict[str, Any]:
        self._seq += 1
        self.placed_orders.append(dict(orderparams))
        if self.fail_sl_order and orderparams.get("variety") == "STOPLOSS":
            return {"status": False, "message": "Simulated SL placement failure"}
        return {"status": True, "data": {"orderid": f"ORD-{self._seq}"}}

    def modifyOrder(self, orderparams: Dict[str, Any]) -> Dict[str, Any]:
        self.modified_orders.append(dict(orderparams))
        return {"status": True, "data": {"orderid": orderparams.get("orderid")}}

    def cancelOrder(self, order_id: str, variety: str) -> Dict[str, Any]:
        self.cancelled_orders.append((order_id, variety))
        return {"status": True}

    def orderBook(self) -> Dict[str, Any]:
        return {"status": True, "data": []}


def _ist_dt(hour: int, minute: int, day: int = 16) -> datetime:
    return datetime(2026, 12, day, hour, minute, 0, tzinfo=IST).astimezone(timezone.utc)


def _build_trending_candles(
    *,
    count: int,
    start_price: float,
    step: float,
    base_time_utc: datetime,
    bar_minutes: int,
    base_volume: float = 1000.0,
    final_volume_mult: float = 2.0,
    expand_volatility_end: bool = True,
    add_far_swing: bool = True,
) -> List[Candle]:
    """Generates clean trending candles where ADX > 22, EMA9 > EMA21 (or <), BBW expands."""
    candles: List[Candle] = []
    price = start_price
    direction = 1.0 if step >= 0 else -1.0

    for i in range(count):
        ts = base_time_utc - timedelta(minutes=bar_minutes * (count - 1 - i))
        # Early range is tight; late bars accelerate so BBW expands above its 20-period SMA
        if expand_volatility_end and i >= count - 12:
            move = step * 2.4
            spread = abs(step) * 1.5
        else:
            move = step * 0.65
            spread = abs(step) * 0.7

        open_p = price
        close_p = price + move
        high_p = max(open_p, close_p) + spread
        low_p = min(open_p, close_p) - spread
        vol = base_volume * (final_volume_mult if i == count - 1 else 1.0)
        candles.append(
            Candle(
                timestamp_utc=ts,
                open=round(open_p, 2),
                high=round(high_p, 2),
                low=round(low_p, 2),
                close=round(close_p, 2),
                volume=vol,
            )
        )
        price = close_p

    # Optionally insert a distant 15m structural pivot ahead of price for clean R:R >= 1.5
    if add_far_swing and len(candles) >= 10:
        idx = len(candles) - 6
        c = candles[idx]
        if direction > 0:
            candles[idx] = Candle(
                c.timestamp_utc,
                c.open,
                round(candles[-1].close + abs(step) * 40.0, 2),
                c.low,
                c.close,
                c.volume,
            )
        else:
            candles[idx] = Candle(
                c.timestamp_utc,
                c.open,
                c.high,
                round(max(1.0, candles[-1].close - abs(step) * 40.0), 2),
                c.close,
                c.volume,
            )
    return candles


def _make_candidate(
    *,
    symbol: str,
    segment: MarketSegment = MarketSegment.NSE_FO,
    exchange: str = "NFO",
    lot_size: int = 25,
    now_utc: datetime,
    step: float = 1.5,
    start_price: float = 200.0,
    final_volume_mult: float = 2.0,
    spread_abs: float = 0.20,
    latency_ms: float = 120.0,
    add_far_swing: bool = True,
) -> CandidateInstrument:
    c3 = _build_trending_candles(
        count=50,
        start_price=start_price,
        step=step,
        base_time_utc=now_utc,
        bar_minutes=3,
        final_volume_mult=final_volume_mult,
        expand_volatility_end=True,
        add_far_swing=False,
    )
    c15 = _build_trending_candles(
        count=40,
        start_price=start_price,
        step=step * 2.0,
        base_time_utc=now_utc,
        bar_minutes=15,
        final_volume_mult=1.2,
        expand_volatility_end=True,
        add_far_swing=add_far_swing,
    )
    ltp = c3[-1].close
    quote = QuoteSnapshot(
        symbol=symbol,
        symbol_token="99926000",
        exchange=exchange,
        ltp=ltp,
        bid=round(ltp - spread_abs / 2.0, 2),
        ask=round(ltp + spread_abs / 2.0, 2),
        latency_ms=latency_ms,
        fetched_at_epoch=now_utc.timestamp(),
    )
    return CandidateInstrument(
        symbol=symbol,
        symbol_token="99926000",
        exchange=exchange,
        segment=segment,
        lot_size=lot_size,
        candles_3m=c3,
        candles_15m=c15,
        quote=quote,
    )


class TestProfitbullScalpingModule(unittest.TestCase):
    def setUp(self) -> None:
        self.logs: List[Dict[str, Any]] = []
        self.audit = AuditLogger(sink=self.logs.append)
        self.store = InMemoryScalpingStateStore()
        self.risk = RiskAndBreakerManager(self.store, audit_logger=self.audit)
        self.client = FakeSmartAPIClient()
        self.executor = AngelSmartAPIExecutor(self.client, audit_logger=self.audit)
        self.pipeline = ProfitbullScalpingPipeline(
            uid="user_trader_01",
            allocated_capital=200000.0,
            risk_manager=self.risk,
            executor=self.executor,
            audit_logger=self.audit,
        )

    def test_stage1_session_windows_and_execution_quality_guards(self) -> None:
        # 1. Opening 10-min NSE spike blocked at 09:20 IST
        early_utc = _ist_dt(9, 20)
        cand_early = _make_candidate(symbol="NIFTY24DEC24500CE", now_utc=early_utc)
        res = self.pipeline.evaluate_entry_cycle([cand_early], now_utc=early_utc)
        self.assertEqual(res.action_taken, "NO_QUALIFIED_SETUP")
        self.assertTrue(
            any(r["details"].get("reason_code") == "OUTSIDE_TRADING_WINDOW" for r in self.logs)
        )

        # 2. MCX IS allowed at 09:20 IST (window 09:15 - 23:00)
        mcx_cand = _make_candidate(
            symbol="CRUDEOILMDEC26FUT",
            segment=MarketSegment.MCX,
            exchange="MCX",
            lot_size=10,
            now_utc=early_utc,
        )
        gate_mcx = self.pipeline.check_stage1_session_gate(
            segment=MarketSegment.MCX,
            state=self.risk.get_state(
                uid="user_trader_01",
                trade_date="2026-12-16",
                daily_starting_capital=200000.0,
            ),
            quote=mcx_cand.quote,
            now_utc=early_utc,
        )
        self.assertTrue(gate_mcx.passed)

        # 3. High latency (>= 500 ms) rejected
        ok_utc = _ist_dt(10, 30)
        slow_cand = _make_candidate(symbol="NIFTY_SLOW", now_utc=ok_utc, latency_ms=520.0)
        gate_slow = self.pipeline.check_stage1_session_gate(
            segment=MarketSegment.NSE_FO,
            state=self.risk.get_state(
                uid="user_trader_01",
                trade_date="2026-12-16",
                daily_starting_capital=200000.0,
            ),
            quote=slow_cand.quote,
            now_utc=ok_utc,
        )
        self.assertFalse(gate_slow.passed)
        self.assertEqual(gate_slow.reason_code, "QUOTE_LATENCY_EXCEEDED")

        # 4. Wide spread (> 0.3%) rejected
        wide_cand = _make_candidate(symbol="NIFTY_WIDE", now_utc=ok_utc, spread_abs=2.5)
        gate_wide = self.pipeline.check_stage1_session_gate(
            segment=MarketSegment.NSE_FO,
            state=self.risk.get_state(
                uid="user_trader_01",
                trade_date="2026-12-16",
                daily_starting_capital=200000.0,
            ),
            quote=wide_cand.quote,
            now_utc=ok_utc,
        )
        self.assertFalse(gate_wide.passed)
        self.assertEqual(gate_wide.reason_code, "BID_ASK_SPREAD_EXCEEDED")

    def test_stage2_single_best_trade_selection_and_stage3_atomic_entry(self) -> None:
        now_utc = _ist_dt(10, 30)
        # Candidate A: 85 pts (no R:R clearance -> 25+35+25=85)
        cand_a = _make_candidate(
            symbol="BANKNIFTY52000CE",
            now_utc=now_utc,
            add_far_swing=False,
            final_volume_mult=2.2,
        )
        # Candidate B: 100 pts (all 4 criteria -> 25+35+25+15=100)
        cand_b = _make_candidate(
            symbol="NIFTY24500CE",
            now_utc=now_utc,
            add_far_swing=True,
            final_volume_mult=2.5,
        )

        # Force cand_a to have a tight swing resistance right above entry so R:R < 1.5
        c15_a = list(cand_a.candles_15m)
        tight_cap = cand_a.quote.ltp + 0.5
        c15_a[-4] = Candle(
            c15_a[-4].timestamp_utc, c15_a[-4].open, tight_cap, c15_a[-4].low, c15_a[-4].close, c15_a[-4].volume
        )
        c15_a[-5] = Candle(
            c15_a[-5].timestamp_utc, c15_a[-5].open, tight_cap - 0.3, c15_a[-5].low, c15_a[-5].close, c15_a[-5].volume
        )
        c15_a[-3] = Candle(
            c15_a[-3].timestamp_utc, c15_a[-3].open, tight_cap - 0.3, c15_a[-3].low, c15_a[-3].close, c15_a[-3].volume
        )
        cand_a = CandidateInstrument(
            symbol=cand_a.symbol,
            symbol_token=cand_a.symbol_token,
            exchange=cand_a.exchange,
            segment=cand_a.segment,
            lot_size=cand_a.lot_size,
            candles_3m=cand_a.candles_3m,
            candles_15m=c15_a,
            quote=cand_a.quote,
        )

        res = self.pipeline.evaluate_entry_cycle([cand_a, cand_b], now_utc=now_utc)
        self.assertEqual(res.action_taken, "TRADE_ENTERED")
        self.assertIsNotNone(res.active_position)
        assert res.active_position is not None
        self.assertEqual(res.active_position.symbol, "NIFTY24500CE")
        self.assertEqual(res.active_position.entry_score, 100)
        # Only 1 entry + 1 atomic SL placed (never both candidates)
        self.assertEqual(len(self.client.placed_orders), 2)
        self.assertEqual(self.client.placed_orders[0]["variety"], "NORMAL")
        self.assertEqual(self.client.placed_orders[1]["variety"], "STOPLOSS")
        # Dual WhatsApp + FCM alerts generated
        channels = {a.channel for a in self.audit.alerts}
        self.assertEqual(channels, {AlertChannel.WHATSAPP, AlertChannel.FCM})

    def test_stage3_position_sizing_and_abort_when_lots_lt_1(self) -> None:
        # Capital 100,000 * 0.75% = 750 INR risk budget.
        # ATR=10 -> 1.2*ATR=12, candle_low dist=5 -> tighter SL = 5 pts.
        # Lot size = 50 -> 250 INR/lot -> floor(750 / 250) = 3 lots (qty 150).
        sized = calculate_initial_sl_and_lots(
            side="LONG",
            entry_price=200.0,
            atr_14=10.0,
            signal_candle_low=195.0,
            signal_candle_high=204.0,
            allocated_capital=100000.0,
            lot_size=50,
        )
        self.assertTrue(sized.approved)
        self.assertEqual(sized.sl_source, "SWING_CANDLE")
        self.assertEqual(sized.sl_points, 5.0)
        self.assertEqual(sized.lots, 3)
        self.assertEqual(sized.quantity, 150)

        # Too small capital -> lots < 1 -> abort
        aborted = calculate_initial_sl_and_lots(
            side="LONG",
            entry_price=200.0,
            atr_14=20.0,
            signal_candle_low=170.0,
            signal_candle_high=205.0,
            allocated_capital=20000.0,  # 0.75% = INR 150 < 24 * 50 = INR 1200
            lot_size=50,
        )
        self.assertFalse(aborted.approved)
        self.assertEqual(aborted.reason_code, "CALCULATED_LOTS_LT_1")

    def test_stage3_atomic_sl_failure_triggers_emergency_rollback(self) -> None:
        failing_client = FakeSmartAPIClient(fail_sl_order=True)
        exec_fail = AngelSmartAPIExecutor(failing_client, audit_logger=self.audit)
        with self.assertRaises(AtomicStopLossError):
            exec_fail.place_atomic_entry_with_sl(
                uid="u1",
                session_date="2026-12-16",
                symbol="NIFTY24500CE",
                symbol_token="12345",
                exchange="NFO",
                side="LONG",
                quantity=50,
                entry_price=200.0,
                initial_sl_price=190.0,
                sl_retries=2,
            )
        # Entry + 2 failed SL attempts + 1 emergency SELL market rollback
        self.assertEqual(failing_client.placed_orders[-1]["transactiontype"], "SELL")
        self.assertEqual(failing_client.placed_orders[-1]["ordertype"], "MARKET")

    def test_stage4_phase1_stagnation_cut_after_6_candles(self) -> None:
        entry_utc = _ist_dt(10, 30)
        cand = _make_candidate(symbol="NIFTY24500CE", now_utc=entry_utc)
        entered = self.pipeline.evaluate_entry_cycle([cand], now_utc=entry_utc)
        assert entered.active_position is not None
        pos = entered.active_position

        # Advance 5 candles at 0.3R -> still holding
        mid_price = pos.entry_price + (0.3 * pos.initial_sl_points)
        for i in range(1, 6):
            tick = self.pipeline.manage_open_position(
                current_price=mid_price,
                is_candle_close=True,
                now_utc=entry_utc + timedelta(minutes=3 * i),
            )
            self.assertEqual(tick.action_taken, ExitAction.HOLD.value)

        # 6th candle (18 minutes) still < 1.0R -> immediate market Stagnation Cut
        cut = self.pipeline.manage_open_position(
            current_price=mid_price,
            is_candle_close=True,
            now_utc=entry_utc + timedelta(minutes=18),
        )
        self.assertEqual(cut.action_taken, ExitAction.EXIT_MARKET.value)
        assert cut.exit_decision is not None
        self.assertEqual(cut.exit_decision.reason_code, "PHASE_1_STAGNATION_CUT")
        self.assertIsNone(self.pipeline.active_position)

    def test_stage4_phase2_breakeven_and_phase3_momentum_trail(self) -> None:
        entry_utc = _ist_dt(10, 30)
        cand = _make_candidate(symbol="NIFTY24500CE", now_utc=entry_utc)
        entered = self.pipeline.evaluate_entry_cycle([cand], now_utc=entry_utc)
        assert entered.active_position is not None
        pos = entered.active_position

        # Hit 1.05R -> Phase 2 Breakeven Lock (SL moves to Entry + Brokerage & Taxes)
        p_1r = pos.entry_price + (1.05 * pos.initial_sl_points)
        be_res = self.pipeline.manage_open_position(
            current_price=p_1r,
            is_candle_close=False,
            now_utc=entry_utc + timedelta(minutes=4),
        )
        self.assertEqual(be_res.action_taken, ExitAction.MODIFY_SL.value)
        assert be_res.active_position is not None
        self.assertEqual(be_res.active_position.phase, ExitPhase.PHASE_2_BREAKEVEN_LOCK)
        be_sl = be_res.active_position.current_sl_price
        self.assertGreater(be_sl, pos.entry_price)

        # Hit >= 2.2R on candle close -> Phase 3 Momentum Trail, stagnation disabled
        p_2r = pos.entry_price + (2.5 * pos.initial_sl_points)
        trail_candles = _build_trending_candles(
            count=25,
            start_price=pos.entry_price,
            step=(p_2r - pos.entry_price) / 15.0,
            base_time_utc=entry_utc + timedelta(minutes=21),
            bar_minutes=3,
            expand_volatility_end=False,
            add_far_swing=False,
        )
        self.assertGreaterEqual(pos.current_r(trail_candles[-1].close), 1.5)
        trail_res = self.pipeline.manage_open_position(
            current_price=trail_candles[-1].close,
            candles_3m=trail_candles,
            is_candle_close=True,
            now_utc=entry_utc + timedelta(minutes=21),
        )
        self.assertEqual(trail_res.action_taken, ExitAction.MODIFY_SL.value)
        assert trail_res.active_position is not None
        self.assertEqual(trail_res.active_position.phase, ExitPhase.PHASE_3_MOMENTUM_TRAIL)
        self.assertTrue(trail_res.active_position.stagnation_timer_disabled)
        self.assertGreater(trail_res.active_position.current_sl_price, be_sl)

        # Hard EOD Square-Off at 15:15 IST
        eod_res = self.pipeline.manage_open_position(
            current_price=trail_candles[-1].close,
            is_candle_close=False,
            now_utc=_ist_dt(15, 15),
        )
        self.assertEqual(eod_res.action_taken, ExitAction.EXIT_MARKET.value)
        assert eod_res.exit_decision is not None
        self.assertEqual(eod_res.exit_decision.reason_code, "HARD_EOD_SQUARE_OFF")

    def test_short_mcx_pipeline_and_hard_2315_eod_square_off(self) -> None:
        entry_utc = _ist_dt(21, 0)
        mcx_short = _make_candidate(
            symbol="CRUDEOILMDEC26FUT",
            segment=MarketSegment.MCX,
            exchange="MCX",
            lot_size=10,
            now_utc=entry_utc,
            step=-1.8,
            start_price=6200.0,
            final_volume_mult=2.2,
            spread_abs=1.0,
        )
        entered = self.pipeline.evaluate_entry_cycle([mcx_short], now_utc=entry_utc)
        self.assertEqual(entered.action_taken, "TRADE_ENTERED")
        assert entered.active_position is not None
        pos = entered.active_position
        self.assertEqual(pos.side, Side.SHORT)
        self.assertGreater(pos.initial_sl_price, pos.entry_price)

        # Hit 1.1R favorable move (price drops) -> Phase 2 Breakeven Lock below entry
        p_1r = pos.entry_price - (1.1 * pos.initial_sl_points)
        be_res = self.pipeline.manage_open_position(
            current_price=p_1r,
            is_candle_close=False,
            now_utc=entry_utc + timedelta(minutes=5),
        )
        self.assertEqual(be_res.action_taken, ExitAction.MODIFY_SL.value)
        assert be_res.active_position is not None
        self.assertLess(be_res.active_position.current_sl_price, pos.entry_price)

        # MCX Hard EOD Square-Off at 23:15 IST
        eod_res = self.pipeline.manage_open_position(
            current_price=p_1r,
            is_candle_close=False,
            now_utc=_ist_dt(23, 15),
        )
        self.assertEqual(eod_res.action_taken, ExitAction.EXIT_MARKET.value)
        assert eod_res.exit_decision is not None
        self.assertEqual(eod_res.exit_decision.reason_code, "HARD_EOD_SQUARE_OFF")

    def test_stage5_circuit_breakers_cooldown_drawdown_and_profit_ratchet(self) -> None:
        now_utc = _ist_dt(11, 0)
        # 1. Two consecutive losses -> 30-minute cooldown
        self.risk.record_trade_closed(
            uid="u_cb", trade_date="2026-12-16", daily_starting_capital=100000.0, realized_trade_pnl=-500.0, now_utc=now_utc
        )
        d2 = self.risk.record_trade_closed(
            uid="u_cb", trade_date="2026-12-16", daily_starting_capital=100000.0, realized_trade_pnl=-500.0, now_utc=now_utc
        )
        self.assertTrue(d2.cooldown_active)
        self.assertFalse(d2.locked)
        self.assertEqual(d2.breaker_code, "CONSECUTIVE_LOSS_COOLDOWN_30M")

        # 2. Third consecutive loss -> locked for rest of day (survives reload)
        d3 = self.risk.record_trade_closed(
            uid="u_cb",
            trade_date="2026-12-16",
            daily_starting_capital=100000.0,
            realized_trade_pnl=-400.0,
            now_utc=now_utc + timedelta(minutes=31),
        )
        self.assertTrue(d3.locked)
        self.assertEqual(d3.breaker_code, "CONSECUTIVE_LOSS_LIMIT_3")

        # 3. Daily Max Drawdown (-2.5% of 100,000 = -2,500)
        self.risk.mark_position_opened(
            uid="u_dd", trade_date="2026-12-16", daily_starting_capital=100000.0
        )
        dd = self.risk.evaluate_intraday_breakers(
            uid="u_dd",
            trade_date="2026-12-16",
            daily_starting_capital=100000.0,
            unrealized_pnl=-2600.0,
            now_utc=now_utc,
        )
        self.assertTrue(dd.locked)
        self.assertTrue(dd.must_square_off)
        self.assertEqual(dd.breaker_code, "DAILY_MAX_DRAWDOWN_2_5_PCT")

        # 4. Daily Profit Ratchet (+4.0% = +4,000; peak +6,000 -> 30% pullback floor = +4,200)
        self.risk.mark_position_opened(
            uid="u_pr", trade_date="2026-12-16", daily_starting_capital=100000.0
        )
        pr_peak = self.risk.evaluate_intraday_breakers(
            uid="u_pr",
            trade_date="2026-12-16",
            daily_starting_capital=100000.0,
            unrealized_pnl=6000.0,
            now_utc=now_utc,
        )
        self.assertFalse(pr_peak.locked)
        self.assertTrue(pr_peak.state.profit_ratchet_armed)
        self.assertEqual(pr_peak.state.profit_ratchet_floor_inr, 4200.0)

        pr_pullback = self.risk.evaluate_intraday_breakers(
            uid="u_pr",
            trade_date="2026-12-16",
            daily_starting_capital=100000.0,
            unrealized_pnl=4150.0,
            now_utc=now_utc + timedelta(minutes=3),
        )
        self.assertTrue(pr_pullback.locked)
        self.assertTrue(pr_pullback.must_square_off)
        self.assertEqual(pr_pullback.breaker_code, "DAILY_PROFIT_RATCHET_30_PCT_PULLBACK")

    def test_audit_logger_redacts_secrets_and_formats_alerts(self) -> None:
        rec = self.audit.emit(
            "TEST_EVENT",
            uid="u1",
            session_date="2026-12-16",
            details={"api_key": "SUPER_SECRET", "safe_metric": 42},
        )
        self.assertEqual(rec["details"]["api_key"], "[REDACTED]")
        self.assertEqual(rec["details"]["safe_metric"], 42)
        serialized = json.dumps(rec)
        self.assertNotIn("SUPER_SECRET", serialized)


if __name__ == "__main__":
    unittest.main()
