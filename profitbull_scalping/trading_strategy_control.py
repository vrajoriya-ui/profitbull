"""
trading_strategy_control.py — Centralized Single-Point Admin Strategy Control Panel
Backend Calculation Engine, Fail-Closed Safeguards & Firestore Persistence (`admin_config/trading_strategy`).

Strictly additive Cloud Run Python module; does not modify any existing pipeline,
execution, or broker hooks in `profitbull_scalping`.

Firestore Document Path:
    admin_config/trading_strategy (Database: ai-studio-profitbull-159a3a41-f553-4b3a-bcb5-5cabebffbe0c)

Auto-Calculation Rules (Deterministic, 1:1 with Frontend UI):
    gross_target            = daily_profit_target * (1 + charges_buffer_pct / 100)
    calculated_lots         = max(1, min(floor(gross_target / (avg_target_points * lot_size)), max_allowed_lots))
    max_daily_loss          = daily_profit_target * risk_reward_ratio
    sl_points_per_trade     = round(max_daily_loss / (calculated_lots * lot_size), 2)
    breakeven_trigger_pnl   = daily_profit_target * 0.45
    profit_lock_trigger_pnl = daily_profit_target * 0.75
"""

from __future__ import annotations

import json
import math
import os
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any, Dict, Optional, Tuple

try:
    from google.cloud import firestore  # type: ignore
except ImportError:  # pragma: no cover - optional when running offline unit tests
    firestore = None  # type: ignore

DEFAULT_FIRESTORE_DATABASE_ID = os.getenv(
    "PROFITBULL_FIRESTORE_DB",
    "ai-studio-profitbull-159a3a41-f553-4b3a-bcb5-5cabebffbe0c",
)
ADMIN_STRATEGY_COLLECTION = "admin_config"
ADMIN_STRATEGY_DOC_ID = "trading_strategy"

INSTRUMENT_PRESETS: Dict[str, Dict[str, Any]] = {
    "NIFTY": {"label": "NIFTY 50", "exchange": "NSE F&O", "lot_size": 75, "avg_target_points": 20.0},
    "BANKNIFTY": {"label": "BANKNIFTY", "exchange": "NSE F&O", "lot_size": 30, "avg_target_points": 45.0},
    "SENSEX": {"label": "SENSEX", "exchange": "BSE F&O", "lot_size": 20, "avg_target_points": 60.0},
    "FINNIFTY": {"label": "FINNIFTY", "exchange": "NSE F&O", "lot_size": 65, "avg_target_points": 25.0},
    "MCX_CRUDEOIL": {"label": "MCX Crude Oil", "exchange": "MCX", "lot_size": 100, "avg_target_points": 25.0},
    "MCX_GOLDM": {"label": "MCX Gold Mini", "exchange": "MCX", "lot_size": 10, "avg_target_points": 250.0},
    "MCX_NATURALGAS": {"label": "MCX Natural Gas", "exchange": "MCX", "lot_size": 1250, "avg_target_points": 3.0},
}


class StrategyValidationError(ValueError):
    """Raised when admin strategy inputs violate fail-closed safety bounds."""


@dataclass(frozen=True)
class AdminStrategyInputs:
    daily_profit_target: float = 5000.0
    instrument: str = "NIFTY"
    lot_size: int = 75
    avg_target_points: float = 20.0
    risk_reward_ratio: float = 0.50
    charges_buffer_pct: float = 12.0
    max_allowed_lots: int = 10
    min_signal_score_pct: float = 85.0
    pause_after_target: bool = True
    pause_after_max_loss: bool = True
    monotonic_tsl_enforced: bool = True


@dataclass(frozen=True)
class AutoComputedStrategy:
    gross_target: float
    calculated_lots: int
    total_quantity: int
    max_daily_loss: float
    sl_points_per_trade: float
    breakeven_trigger_pnl: float
    profit_lock_trigger_pnl: float
    max_lots_cap_hit: bool


@dataclass(frozen=True)
class TradingStrategyDocument:
    configKey: str
    admin_inputs: AdminStrategyInputs
    auto_computed: AutoComputedStrategy
    updated_by: str
    updated_by_uid: str
    created_at: Optional[str]
    updated_at: Optional[str]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "configKey": self.configKey,
            "admin_inputs": asdict(self.admin_inputs),
            "auto_computed": asdict(self.auto_computed),
            "updated_by": self.updated_by,
            "updated_by_uid": self.updated_by_uid,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


def _round2(value: float) -> float:
    return round(float(value), 2)


def _require_finite_number(raw: Any, field: str) -> float:
    if isinstance(raw, bool):
        raise StrategyValidationError(f"{field} must be a numeric value.")
    try:
        val = float(raw)
    except (TypeError, ValueError) as exc:
        raise StrategyValidationError(f"{field} must be a valid number.") from exc
    if not math.isfinite(val):
        raise StrategyValidationError(f"{field} must be finite.")
    return val


def validate_and_parse_admin_inputs(payload: Dict[str, Any]) -> AdminStrategyInputs:
    """
    Fail-closed validator rejecting negative/zero targets, lot sizes, avg points,
    unsupported instruments, or out-of-range percentages.
    """
    if not isinstance(payload, dict):
        raise StrategyValidationError("admin_inputs payload must be a JSON object.")

    daily_profit_target = _require_finite_number(
        payload.get("daily_profit_target", 5000.0), "daily_profit_target"
    )
    if daily_profit_target <= 0 or daily_profit_target > 10_000_000:
        raise StrategyValidationError(
            "daily_profit_target must be > 0 and <= 10,000,000 INR."
        )

    instrument = str(payload.get("instrument", "NIFTY")).strip().upper()
    if instrument not in INSTRUMENT_PRESETS:
        raise StrategyValidationError(
            f"Unsupported instrument '{instrument}'. Allowed: {sorted(INSTRUMENT_PRESETS.keys())}"
        )

    lot_size_num = _require_finite_number(
        payload.get("lot_size", INSTRUMENT_PRESETS[instrument]["lot_size"]), "lot_size"
    )
    if lot_size_num <= 0 or not lot_size_num.is_integer() or lot_size_num > 50_000:
        raise StrategyValidationError("lot_size must be a positive integer (1..50000).")
    lot_size = int(lot_size_num)

    avg_target_points = _require_finite_number(
        payload.get("avg_target_points", INSTRUMENT_PRESETS[instrument]["avg_target_points"]),
        "avg_target_points",
    )
    if avg_target_points <= 0 or avg_target_points > 50_000:
        raise StrategyValidationError("avg_target_points must be > 0 and <= 50,000.")

    risk_reward_ratio = _require_finite_number(
        payload.get("risk_reward_ratio", 0.50), "risk_reward_ratio"
    )
    if risk_reward_ratio < 0.05 or risk_reward_ratio > 2.0:
        raise StrategyValidationError("risk_reward_ratio must be between 0.05 and 2.00.")

    charges_buffer_pct = _require_finite_number(
        payload.get("charges_buffer_pct", 12.0), "charges_buffer_pct"
    )
    if charges_buffer_pct < 0 or charges_buffer_pct > 50.0:
        raise StrategyValidationError("charges_buffer_pct must be between 0 and 50.")

    max_lots_num = _require_finite_number(
        payload.get("max_allowed_lots", 10), "max_allowed_lots"
    )
    if max_lots_num < 1 or not max_lots_num.is_integer() or max_lots_num > 500:
        raise StrategyValidationError("max_allowed_lots must be an integer between 1 and 500.")
    max_allowed_lots = int(max_lots_num)

    min_signal_score_pct = _require_finite_number(
        payload.get("min_signal_score_pct", 85.0), "min_signal_score_pct"
    )
    if min_signal_score_pct < 50.0 or min_signal_score_pct > 100.0:
        raise StrategyValidationError("min_signal_score_pct must be between 50 and 100.")

    pause_after_target = bool(payload.get("pause_after_target", True))
    pause_after_max_loss = bool(payload.get("pause_after_max_loss", True))

    return AdminStrategyInputs(
        daily_profit_target=_round2(daily_profit_target),
        instrument=instrument,
        lot_size=lot_size,
        avg_target_points=_round2(avg_target_points),
        risk_reward_ratio=_round2(risk_reward_ratio),
        charges_buffer_pct=_round2(charges_buffer_pct),
        max_allowed_lots=max_allowed_lots,
        min_signal_score_pct=_round2(min_signal_score_pct),
        pause_after_target=pause_after_target,
        pause_after_max_loss=pause_after_max_loss,
        monotonic_tsl_enforced=True,  # Fail-closed invariant
    )


def compute_strategy_parameters(inputs: AdminStrategyInputs) -> AutoComputedStrategy:
    """
    Deterministic strategy auto-calculation matching the exact Profitbull specification.
    """
    gross_target = _round2(
        inputs.daily_profit_target * (1.0 + inputs.charges_buffer_pct / 100.0)
    )
    per_lot_value = inputs.avg_target_points * inputs.lot_size
    if per_lot_value <= 0:
        raise StrategyValidationError("avg_target_points * lot_size must be positive.")

    raw_lots = math.floor(gross_target / per_lot_value)
    calculated_lots = max(1, min(raw_lots, inputs.max_allowed_lots))
    total_quantity = calculated_lots * inputs.lot_size
    max_daily_loss = _round2(inputs.daily_profit_target * inputs.risk_reward_ratio)
    sl_points_per_trade = _round2(max_daily_loss / total_quantity)
    breakeven_trigger_pnl = _round2(inputs.daily_profit_target * 0.45)
    profit_lock_trigger_pnl = _round2(inputs.daily_profit_target * 0.75)
    max_lots_cap_hit = calculated_lots >= inputs.max_allowed_lots

    return AutoComputedStrategy(
        gross_target=gross_target,
        calculated_lots=calculated_lots,
        total_quantity=total_quantity,
        max_daily_loss=max_daily_loss,
        sl_points_per_trade=sl_points_per_trade,
        breakeven_trigger_pnl=breakeven_trigger_pnl,
        profit_lock_trigger_pnl=profit_lock_trigger_pnl,
        max_lots_cap_hit=max_lots_cap_hit,
    )


def enforce_monotonic_trailing_sl(
    side: str, current_sl: float, candidate_sl: float
) -> float:
    """
    Monotonic trailing stop-loss guard:
    - LONG: SL may only ratchet upward (`max(current_sl, candidate_sl)`).
    - SHORT: SL may only ratchet downward (`min(current_sl, candidate_sl)`).
    """
    normalized_side = str(side or "").strip().upper()
    if normalized_side not in ("LONG", "SHORT"):
        raise StrategyValidationError("side must be 'LONG' or 'SHORT'.")
    if not (math.isfinite(current_sl) and math.isfinite(candidate_sl)):
        raise StrategyValidationError("SL prices must be finite numbers.")
    if normalized_side == "LONG":
        return _round2(max(current_sl, candidate_sl))
    return _round2(min(current_sl, candidate_sl))


def _iso_or_none(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.astimezone(timezone.utc).isoformat()
    if hasattr(val, "isoformat"):
        return str(val.isoformat())
    return str(val)


class TradingStrategyFirestoreRepository:
    """
    Firestore repository for the single dedicated document `admin_config/trading_strategy`.
    Supports dependency injection of any Firestore-compatible client for unit testing.
    """

    def __init__(
        self,
        firestore_client: Optional[Any] = None,
        project_id: Optional[str] = None,
        database_id: str = DEFAULT_FIRESTORE_DATABASE_ID,
    ) -> None:
        self._client = firestore_client
        self._project_id = project_id or os.getenv("GOOGLE_CLOUD_PROJECT")
        self._database_id = database_id

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        if firestore is None:
            raise RuntimeError(
                "google-cloud-firestore is required to connect to live Firestore."
            )
        self._client = firestore.Client(
            project=self._project_id,
            database=self._database_id,
        )
        return self._client

    def _doc_ref(self) -> Any:
        return (
            self._get_client()
            .collection(ADMIN_STRATEGY_COLLECTION)
            .document(ADMIN_STRATEGY_DOC_ID)
        )

    def fetch_strategy(self) -> TradingStrategyDocument:
        """
        Hydrates strategy directly from `admin_config/trading_strategy`.
        Falls back to validated defaults if the document has not been created yet.
        """
        snap = self._doc_ref().get()
        if not getattr(snap, "exists", False):
            defaults = AdminStrategyInputs()
            return TradingStrategyDocument(
                configKey=ADMIN_STRATEGY_DOC_ID,
                admin_inputs=defaults,
                auto_computed=compute_strategy_parameters(defaults),
                updated_by="system",
                updated_by_uid="system",
                created_at=None,
                updated_at=None,
            )

        data = snap.to_dict() or {}
        inputs = validate_and_parse_admin_inputs(data.get("admin_inputs") or {})
        computed = compute_strategy_parameters(inputs)
        return TradingStrategyDocument(
            configKey=ADMIN_STRATEGY_DOC_ID,
            admin_inputs=inputs,
            auto_computed=computed,
            updated_by=str(data.get("updated_by") or "Admin")[:160],
            updated_by_uid=str(data.get("updated_by_uid") or "server_admin")[:128],
            created_at=_iso_or_none(data.get("created_at")),
            updated_at=_iso_or_none(data.get("updated_at")),
        )

    def save_strategy(
        self,
        raw_inputs: Dict[str, Any],
        actor_email: str,
        actor_uid: str = "server_admin",
    ) -> TradingStrategyDocument:
        """
        Validates inputs, computes deterministic parameters, and writes both
        `admin_inputs` and `auto_computed` to `admin_config/trading_strategy`.
        """
        inputs = validate_and_parse_admin_inputs(raw_inputs)
        computed = compute_strategy_parameters(inputs)
        now_utc = datetime.now(timezone.utc)
        now_iso = now_utc.isoformat()
        server_ts = getattr(firestore, "SERVER_TIMESTAMP", now_utc) if firestore else now_utc

        doc_ref = self._doc_ref()
        existing = doc_ref.get()
        clean_actor = str(actor_email or "Admin").strip()[:160]
        clean_uid = str(actor_uid or "server_admin").strip()[:128]

        payload: Dict[str, Any] = {
            "configKey": ADMIN_STRATEGY_DOC_ID,
            "admin_inputs": asdict(inputs),
            "auto_computed": asdict(computed),
            "updated_by": clean_actor,
            "updated_by_uid": clean_uid,
            "updated_at": server_ts,
        }

        if getattr(existing, "exists", False):
            existing_data = existing.to_dict() or {}
            created_iso = _iso_or_none(existing_data.get("created_at")) or now_iso
            doc_ref.update(
                {
                    "admin_inputs": payload["admin_inputs"],
                    "auto_computed": payload["auto_computed"],
                    "updated_by": clean_actor,
                    "updated_by_uid": clean_uid,
                    "updated_at": server_ts,
                }
            )
        else:
            created_iso = now_iso
            payload["created_at"] = server_ts
            doc_ref.set(payload)

        return TradingStrategyDocument(
            configKey=ADMIN_STRATEGY_DOC_ID,
            admin_inputs=inputs,
            auto_computed=computed,
            updated_by=clean_actor,
            updated_by_uid=clean_uid,
            created_at=created_iso,
            updated_at=now_iso,
        )


def handle_get_strategy(repo: TradingStrategyFirestoreRepository) -> Tuple[int, Dict[str, Any]]:
    doc = repo.fetch_strategy()
    return 200, {"success": True, "strategy": doc.to_dict()}


def handle_post_strategy(
    repo: TradingStrategyFirestoreRepository,
    body: Dict[str, Any],
    actor_email: str,
    actor_uid: str = "server_admin",
) -> Tuple[int, Dict[str, Any]]:
    try:
        raw_inputs = (
            body.get("admin_inputs")
            if isinstance(body, dict) and isinstance(body.get("admin_inputs"), dict)
            else body
        )
        saved = repo.save_strategy(raw_inputs, actor_email=actor_email, actor_uid=actor_uid)
        return 200, {"success": True, "strategy": saved.to_dict()}
    except StrategyValidationError as exc:
        return 400, {"success": False, "error": str(exc)}


def create_strategy_http_server(
    host: str = "0.0.0.0",
    port: int = 8080,
    repo: Optional[TradingStrategyFirestoreRepository] = None,
) -> HTTPServer:
    """
    Lightweight stdlib HTTP server for standalone Cloud Run deployment exposing:
      - GET  /api/admin/trading-strategy
      - POST /api/admin/trading-strategy
    """
    repository = repo or TradingStrategyFirestoreRepository()
    admin_secret = os.getenv("PROFITBULL_ADMIN_API_TOKEN", "").strip()

    class StrategyRequestHandler(BaseHTTPRequestHandler):
        def _send_json(self, status_code: int, payload: Dict[str, Any]) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _is_authorized(self) -> bool:
            if not admin_secret:
                return False
            auth_header = self.headers.get("Authorization", "")
            return auth_header == f"Bearer {admin_secret}"

        def do_GET(self) -> None:  # noqa: N802
            if self.path != "/api/admin/trading-strategy":
                self._send_json(404, {"success": False, "error": "Not found"})
                return
            if not self._is_authorized():
                self._send_json(401, {"success": False, "error": "Unauthorized"})
                return
            status, payload = handle_get_strategy(repository)
            self._send_json(status, payload)

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/api/admin/trading-strategy":
                self._send_json(404, {"success": False, "error": "Not found"})
                return
            if not self._is_authorized():
                self._send_json(401, {"success": False, "error": "Unauthorized"})
                return
            content_len = int(self.headers.get("Content-Length", "0") or 0)
            if content_len <= 0 or content_len > 65_536:
                self._send_json(400, {"success": False, "error": "Invalid request payload size."})
                return
            try:
                body = json.loads(self.rfile.read(content_len).decode("utf-8"))
            except json.JSONDecodeError:
                self._send_json(400, {"success": False, "error": "Malformed JSON body."})
                return
            actor = self.headers.get("X-Admin-Email", "Admin")
            uid = self.headers.get("X-Admin-Uid", "server_admin")
            status, payload = handle_post_strategy(repository, body, actor_email=actor, actor_uid=uid)
            self._send_json(status, payload)

    return HTTPServer((host, port), StrategyRequestHandler)
