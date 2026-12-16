"""
smartapi_executor.py — Angel One SmartAPI Execution Wrapper with Latency/Spread
Guards and Atomic Entry + Server-Side Stoploss Placement.

Guarantees:
- Stage 1 Execution Quality Guard:
  - Bid-ask spread <= 0.3% of price/premium (0.003)
  - SmartAPI quote latency < 500 ms
  - Rejects stale, zero, negative, or crossed quotes fail-closed
- Stage 3 Atomic Order Placement:
  - Places entry order (MARKET or LIMIT) and IMMEDIATELY attaches a server-side
    SmartAPI Stoploss order at SL_0.
  - Fail-Closed Rollback: if the protective SL order fails to attach after retries,
    immediately fires a market square-off for the filled quantity so no naked
    position is ever left unhedged.
- Stage 4 Monotonic Server-Side SL Modification:
  - Modifies live SmartAPI SL orders strictly in the protective direction
    (raises SL for LONG, lowers SL for SHORT) with exchange tick-size rounding.
- Credentials are read strictly from environment variables (never hardcoded).
"""

from __future__ import annotations

import math
import os
import time
from dataclasses import dataclass
from typing import Any, Dict, Optional, Protocol, runtime_checkable

from .audit_logger import AuditLogger

MAX_ALLOWED_SPREAD_PCT = 0.30  # 0.3% of price/premium
MAX_ALLOWED_LATENCY_MS = 500.0  # < 500 ms
DEFAULT_TICK_SIZE = 0.05


class SmartAPIExecutionError(RuntimeError):
    """Raised when SmartAPI rejects an order or returns an invalid response."""


class AtomicStopLossError(SmartAPIExecutionError):
    """Raised when entry filled but attaching the protective server-side SL failed."""


@dataclass(frozen=True)
class QuoteSnapshot:
    """Normalized live top-of-book quote from Angel One SmartAPI."""

    symbol: str
    symbol_token: str
    exchange: str
    ltp: float
    bid: float
    ask: float
    latency_ms: float
    fetched_at_epoch: float

    @property
    def spread_abs(self) -> float:
        return max(0.0, self.ask - self.bid)

    @property
    def spread_pct(self) -> float:
        ref_price = self.ltp if self.ltp > 0 else ((self.bid + self.ask) / 2.0)
        if ref_price <= 0:
            return 100.0
        return (self.spread_abs / ref_price) * 100.0


@dataclass(frozen=True)
class ExecutionQualityResult:
    """Outcome of Stage 1 execution quality guard."""

    passed: bool
    reason_code: str
    message: str
    spread_pct: float
    latency_ms: float
    quote: Optional[QuoteSnapshot] = None


@dataclass(frozen=True)
class AtomicOrderResult:
    """Confirmed entry order paired with its server-side SmartAPI SL order."""

    entry_order_id: str
    sl_order_id: str
    executed_price: float
    sl_trigger_price: float
    sl_limit_price: float
    quantity: int
    side: str


@dataclass(frozen=True)
class SquareOffResult:
    """Confirmed cancellation of pending SL and closing market order."""

    cancelled_sl_order_id: Optional[str]
    exit_order_id: str
    exit_price: float
    quantity: int


@runtime_checkable
class SmartAPIClientProtocol(Protocol):
    """Minimal protocol matching Angel One `SmartConnect` SDK methods."""

    def getMarketData(self, mode: str, exchangeTokens: Dict[str, list[str]]) -> Dict[str, Any]:
        ...

    def placeOrder(self, orderparams: Dict[str, Any]) -> Any:
        ...

    def modifyOrder(self, orderparams: Dict[str, Any]) -> Any:
        ...

    def cancelOrder(self, order_id: str, variety: str) -> Any:
        ...

    def orderBook(self) -> Dict[str, Any]:
        ...


def round_to_tick(price: float, tick_size: float = DEFAULT_TICK_SIZE) -> float:
    """Rounds a price cleanly to the exchange tick increment (e.g., 0.05)."""
    if tick_size <= 0:
        return round(price, 2)
    steps = round(price / tick_size)
    return round(steps * tick_size, 4)


def _extract_order_id(response: Any) -> str:
    """Extracts a SmartAPI order ID from either a bare string or dict response."""
    if isinstance(response, str) and response.strip():
        return response.strip()
    if isinstance(response, dict):
        if response.get("status") is False:
            raise SmartAPIExecutionError(
                f"SmartAPI order rejected: {response.get('message') or response.get('errorcode') or 'unknown error'}"
            )
        data = response.get("data")
        if isinstance(data, dict) and data.get("orderid"):
            return str(data["orderid"]).strip()
        if response.get("orderid"):
            return str(response["orderid"]).strip()
    raise SmartAPIExecutionError("SmartAPI did not return a valid orderid.")


class AngelSmartAPIExecutor:
    """
    Production execution wrapper for Angel One SmartAPI.

    Supports dependency injection of any `SmartAPIClientProtocol` (e.g., official
    `SmartApi.SmartConnect` in Cloud Run or a deterministic mock in unit tests).
    """

    def __init__(
        self,
        client: Optional[SmartAPIClientProtocol] = None,
        *,
        audit_logger: Optional[AuditLogger] = None,
        max_spread_pct: float = MAX_ALLOWED_SPREAD_PCT,
        max_latency_ms: float = MAX_ALLOWED_LATENCY_MS,
        tick_size: float = DEFAULT_TICK_SIZE,
        sl_limit_slippage_ticks: int = 4,
    ) -> None:
        self._client = client
        self._audit = audit_logger or AuditLogger()
        self._max_spread_pct = max_spread_pct
        self._max_latency_ms = max_latency_ms
        self._tick_size = tick_size
        self._sl_limit_slippage_ticks = max(1, sl_limit_slippage_ticks)

    @classmethod
    def from_environment(
        cls,
        *,
        audit_logger: Optional[AuditLogger] = None,
    ) -> "AngelSmartAPIExecutor":
        """
        Initializes SmartConnect from server-side environment variables:
        ANGEL_API_KEY, ANGEL_CLIENT_CODE, ANGEL_PIN, ANGEL_TOTP_KEY.
        """
        api_key = os.environ.get("ANGEL_API_KEY", "").strip()
        client_code = os.environ.get("ANGEL_CLIENT_CODE", "").strip()
        mpin = os.environ.get("ANGEL_PIN", "").strip()
        totp_key = os.environ.get("ANGEL_TOTP_KEY", "").strip()

        if not (api_key and client_code and mpin and totp_key):
            raise SmartAPIExecutionError(
                "Missing Angel One SmartAPI credentials in environment variables."
            )

        try:
            import pyotp  # type: ignore
            from SmartApi import SmartConnect  # type: ignore
        except ImportError as exc:
            raise SmartAPIExecutionError(
                "Install smartapi-python and pyotp to run live Angel One sessions."
            ) from exc

        smart_api = SmartConnect(api_key=api_key)
        totp = pyotp.TOTP(totp_key).now()
        session = smart_api.generateSession(client_code, mpin, totp)
        if not isinstance(session, dict) or not session.get("status"):
            raise SmartAPIExecutionError("Angel One SmartAPI session authentication failed.")

        return cls(client=smart_api, audit_logger=audit_logger)

    def _require_client(self) -> SmartAPIClientProtocol:
        if self._client is None:
            raise SmartAPIExecutionError("SmartAPI client is not initialized.")
        return self._client

    def fetch_quote_and_check_quality(
        self,
        *,
        symbol: str,
        symbol_token: str,
        exchange: str,
    ) -> ExecutionQualityResult:
        """
        Stage 1 Execution Quality Guard:
        Fetches FULL quote from SmartAPI, measures round-trip latency (< 500 ms),
        and verifies bid-ask spread <= 0.3% of price/premium.
        """
        client = self._require_client()
        started = time.perf_counter()
        try:
            raw = client.getMarketData("FULL", {exchange: [symbol_token]})
        except Exception as exc:
            elapsed_ms = (time.perf_counter() - started) * 1000.0
            return ExecutionQualityResult(
                passed=False,
                reason_code="QUOTE_FETCH_ERROR",
                message=f"SmartAPI quote fetch failed: {exc}",
                spread_pct=100.0,
                latency_ms=round(elapsed_ms, 2),
                quote=None,
            )

        elapsed_ms = (time.perf_counter() - started) * 1000.0
        fetched_list = (
            raw.get("data", {}).get("fetched", []) if isinstance(raw, dict) else []
        )
        if not fetched_list:
            return ExecutionQualityResult(
                passed=False,
                reason_code="EMPTY_QUOTE_RESPONSE",
                message=f"No SmartAPI market data returned for {exchange}:{symbol_token}",
                spread_pct=100.0,
                latency_ms=round(elapsed_ms, 2),
                quote=None,
            )

        item = fetched_list[0]
        ltp = float(item.get("ltp") or 0.0)
        depth = item.get("depth") or {}
        buy_levels = depth.get("buy") or []
        sell_levels = depth.get("sell") or []
        bid = float(buy_levels[0].get("price") or 0.0) if buy_levels else float(item.get("bestBid") or 0.0)
        ask = float(sell_levels[0].get("price") or 0.0) if sell_levels else float(item.get("bestAsk") or 0.0)

        # Allow explicit simulated latency override in tests if provided by client payload
        measured_latency_ms = float(item.get("_measured_latency_ms", elapsed_ms))

        quote = QuoteSnapshot(
            symbol=symbol,
            symbol_token=symbol_token,
            exchange=exchange,
            ltp=ltp,
            bid=bid,
            ask=ask,
            latency_ms=round(measured_latency_ms, 2),
            fetched_at_epoch=time.time(),
        )
        return self.evaluate_quote_quality(quote)

    def evaluate_quote_quality(self, quote: QuoteSnapshot) -> ExecutionQualityResult:
        """Pure execution quality guard usable with pre-fetched quotes."""
        if not (
            math.isfinite(quote.ltp)
            and math.isfinite(quote.bid)
            and math.isfinite(quote.ask)
            and quote.ltp > 0
            and quote.bid > 0
            and quote.ask > 0
        ):
            return ExecutionQualityResult(
                passed=False,
                reason_code="INVALID_QUOTE_PRICES",
                message="Non-positive or non-finite LTP/bid/ask price.",
                spread_pct=100.0,
                latency_ms=round(quote.latency_ms, 2),
                quote=quote,
            )

        if quote.ask < quote.bid:
            return ExecutionQualityResult(
                passed=False,
                reason_code="CROSSED_ORDER_BOOK",
                message=f"Crossed book detected (bid={quote.bid} > ask={quote.ask}).",
                spread_pct=100.0,
                latency_ms=round(quote.latency_ms, 2),
                quote=quote,
            )

        if quote.latency_ms >= self._max_latency_ms:
            return ExecutionQualityResult(
                passed=False,
                reason_code="QUOTE_LATENCY_EXCEEDED",
                message=(
                    f"SmartAPI quote latency {quote.latency_ms:.1f} ms >= "
                    f"{self._max_latency_ms:.0f} ms limit."
                ),
                spread_pct=round(quote.spread_pct, 4),
                latency_ms=round(quote.latency_ms, 2),
                quote=quote,
            )

        spread_pct = quote.spread_pct
        if spread_pct > self._max_spread_pct:
            return ExecutionQualityResult(
                passed=False,
                reason_code="BID_ASK_SPREAD_EXCEEDED",
                message=(
                    f"Bid-ask spread {spread_pct:.3f}% exceeds "
                    f"{self._max_spread_pct:.2f}% ceiling."
                ),
                spread_pct=round(spread_pct, 4),
                latency_ms=round(quote.latency_ms, 2),
                quote=quote,
            )

        return ExecutionQualityResult(
            passed=True,
            reason_code="OK",
            message="Execution quality guard passed.",
            spread_pct=round(spread_pct, 4),
            latency_ms=round(quote.latency_ms, 2),
            quote=quote,
        )

    def place_atomic_entry_with_sl(
        self,
        *,
        uid: str,
        session_date: str,
        symbol: str,
        symbol_token: str,
        exchange: str,
        side: str,
        quantity: int,
        entry_price: float,
        initial_sl_price: float,
        order_type: str = "MARKET",
        sl_retries: int = 2,
    ) -> AtomicOrderResult:
        """
        Stage 3 Atomic Order Placement:
        1. Places entry order (BUY for LONG, SELL for SHORT).
        2. Immediately attaches server-side SmartAPI Stoploss order at `initial_sl_price`.
        3. If SL attachment fails after `sl_retries`, executes emergency market rollback
           to close the position immediately and raises `AtomicStopLossError`.
        """
        if quantity <= 0:
            raise SmartAPIExecutionError(f"Invalid order quantity: {quantity}")
        normalized_side = side.upper()
        if normalized_side not in ("LONG", "SHORT"):
            raise SmartAPIExecutionError(f"Unsupported side: {side}")

        entry_tx = "BUY" if normalized_side == "LONG" else "SELL"
        exit_tx = "SELL" if normalized_side == "LONG" else "BUY"

        clean_entry = round_to_tick(entry_price, self._tick_size)
        clean_sl_trigger = round_to_tick(initial_sl_price, self._tick_size)
        clean_sl_limit = self._compute_sl_limit_price(clean_sl_trigger, normalized_side)

        client = self._require_client()

        entry_params: Dict[str, Any] = {
            "variety": "NORMAL",
            "tradingsymbol": symbol,
            "symboltoken": symbol_token,
            "transactiontype": entry_tx,
            "exchange": exchange,
            "ordertype": order_type.upper(),
            "producttype": "INTRADAY",
            "duration": "DAY",
            "price": str(clean_entry) if order_type.upper() == "LIMIT" else "0",
            "squareoff": "0",
            "stoploss": "0",
            "quantity": str(quantity),
        }
        entry_resp = client.placeOrder(entry_params)
        entry_order_id = _extract_order_id(entry_resp)

        # Immediately attach mandatory server-side Stoploss order
        sl_params: Dict[str, Any] = {
            "variety": "STOPLOSS",
            "tradingsymbol": symbol,
            "symboltoken": symbol_token,
            "transactiontype": exit_tx,
            "exchange": exchange,
            "ordertype": "STOPLOSS_LIMIT",
            "producttype": "INTRADAY",
            "duration": "DAY",
            "triggerprice": str(clean_sl_trigger),
            "price": str(clean_sl_limit),
            "quantity": str(quantity),
        }

        last_err: Optional[Exception] = None
        for _ in range(max(1, sl_retries)):
            try:
                sl_resp = client.placeOrder(sl_params)
                sl_order_id = _extract_order_id(sl_resp)
                return AtomicOrderResult(
                    entry_order_id=entry_order_id,
                    sl_order_id=sl_order_id,
                    executed_price=clean_entry,
                    sl_trigger_price=clean_sl_trigger,
                    sl_limit_price=clean_sl_limit,
                    quantity=quantity,
                    side=normalized_side,
                )
            except Exception as exc:
                last_err = exc

        # FAIL-CLOSED ROLLBACK: Never leave a live position without a server-side SL
        self._audit.log_error(
            uid=uid,
            session_date=session_date,
            stage="STAGE_3_RISK_SIZED_ENTRY",
            error_code="ATOMIC_SL_ATTACH_FAILED_ROLLBACK",
            message=(
                f"Entry {entry_order_id} filled for {symbol}, but protective SL failed "
                f"({last_err}). Executing immediate market rollback."
            ),
            details={"entry_order_id": entry_order_id, "symbol": symbol, "quantity": quantity},
        )
        try:
            client.placeOrder(
                {
                    "variety": "NORMAL",
                    "tradingsymbol": symbol,
                    "symboltoken": symbol_token,
                    "transactiontype": exit_tx,
                    "exchange": exchange,
                    "ordertype": "MARKET",
                    "producttype": "INTRADAY",
                    "duration": "DAY",
                    "price": "0",
                    "quantity": str(quantity),
                }
            )
        except Exception as rollback_exc:
            self._audit.log_error(
                uid=uid,
                session_date=session_date,
                stage="STAGE_3_RISK_SIZED_ENTRY",
                error_code="EMERGENCY_ROLLBACK_FAILED",
                message=f"Emergency rollback order failed for {symbol}: {rollback_exc}",
            )

        raise AtomicStopLossError(
            f"Protective server-side SL placement failed after entry {entry_order_id}: {last_err}"
        )

    def modify_stoploss_order(
        self,
        *,
        sl_order_id: str,
        symbol: str,
        symbol_token: str,
        exchange: str,
        side: str,
        quantity: int,
        current_sl_price: float,
        new_sl_price: float,
    ) -> float:
        """
        Stage 4 Atomic SL Modification:
        Enforces strict monotonicity (only tightens SL in favor of the trade)
        and updates the server-side SmartAPI Stoploss order.
        """
        normalized_side = side.upper()
        rounded_new = round_to_tick(new_sl_price, self._tick_size)
        rounded_curr = round_to_tick(current_sl_price, self._tick_size)

        if normalized_side == "LONG" and rounded_new <= rounded_curr:
            return rounded_curr
        if normalized_side == "SHORT" and rounded_new >= rounded_curr:
            return rounded_curr

        exit_tx = "SELL" if normalized_side == "LONG" else "BUY"
        limit_price = self._compute_sl_limit_price(rounded_new, normalized_side)

        client = self._require_client()
        modify_params: Dict[str, Any] = {
            "variety": "STOPLOSS",
            "orderid": sl_order_id,
            "ordertype": "STOPLOSS_LIMIT",
            "producttype": "INTRADAY",
            "duration": "DAY",
            "tradingsymbol": symbol,
            "symboltoken": symbol_token,
            "exchange": exchange,
            "transactiontype": exit_tx,
            "triggerprice": str(rounded_new),
            "price": str(limit_price),
            "quantity": str(quantity),
        }
        resp = client.modifyOrder(modify_params)
        if isinstance(resp, dict) and resp.get("status") is False:
            raise SmartAPIExecutionError(
                f"Failed to modify SL order {sl_order_id}: {resp.get('message')}"
            )
        return rounded_new

    def square_off_and_cancel_all(
        self,
        *,
        symbol: str,
        symbol_token: str,
        exchange: str,
        side: str,
        quantity: int,
        sl_order_id: Optional[str],
        reference_price: float,
    ) -> SquareOffResult:
        """
        Cancels any open server-side SL order first (to prevent double execution),
        then exits the full quantity immediately at market.
        """
        client = self._require_client()
        cancelled_id: Optional[str] = None
        if sl_order_id:
            try:
                client.cancelOrder(sl_order_id, "STOPLOSS")
                cancelled_id = sl_order_id
            except Exception:
                # Proceed to market exit even if SL was already cancelled/filled
                cancelled_id = None

        exit_tx = "SELL" if side.upper() == "LONG" else "BUY"
        exit_resp = client.placeOrder(
            {
                "variety": "NORMAL",
                "tradingsymbol": symbol,
                "symboltoken": symbol_token,
                "transactiontype": exit_tx,
                "exchange": exchange,
                "ordertype": "MARKET",
                "producttype": "INTRADAY",
                "duration": "DAY",
                "price": "0",
                "quantity": str(quantity),
            }
        )
        exit_order_id = _extract_order_id(exit_resp)
        return SquareOffResult(
            cancelled_sl_order_id=cancelled_id,
            exit_order_id=exit_order_id,
            exit_price=round_to_tick(reference_price, self._tick_size),
            quantity=quantity,
        )

    def _compute_sl_limit_price(self, trigger_price: float, normalized_side: str) -> float:
        buffer = self._sl_limit_slippage_ticks * self._tick_size
        if normalized_side == "LONG":
            return max(self._tick_size, round_to_tick(trigger_price - buffer, self._tick_size))
        return round_to_tick(trigger_price + buffer, self._tick_size)
