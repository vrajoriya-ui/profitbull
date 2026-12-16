"""
Profitbull Scalping Module — Cloud Run Ready Python Package.

Implements a single, unified, deterministic trading pipeline for Indian markets
(NSE/BSE F&O and MCX Commodities) using Angel One SmartAPI and Google Cloud Firestore:

  Stage 1: Session & Market Gate
  Stage 2: High-Probability Confluence Entry (Score >= 80/100, Single-Best-Trade)
  Stage 3: Risk-Normalized Position Sizing (0.75% Risk) & Atomic Initial SL
  Stage 4: Unified 3-Phase Exit State Machine (Stagnation Cut -> Breakeven -> Momentum Trail)
  Stage 5: Persistent Capital Protection (Firestore Circuit Breakers)
"""

from .audit_logger import AlertChannel, AlertPayload, AuditLogger
from .risk_and_breakers import (
    CircuitBreakerDecision,
    DailyScalpingState,
    FirestoreScalpingStateStore,
    InMemoryScalpingStateStore,
    PositionSizeResult,
    RiskAndBreakerManager,
    ScalpingStateStore,
    calculate_initial_sl_and_lots,
    estimate_breakeven_offset_points,
)
from .smartapi_executor import (
    AngelSmartAPIExecutor,
    AtomicOrderResult,
    AtomicStopLossError,
    ExecutionQualityResult,
    QuoteSnapshot,
    SmartAPIClientProtocol,
    SmartAPIExecutionError,
    SquareOffResult,
)
from .strategy_pipeline import (
    Candle,
    CandidateInstrument,
    ExitAction,
    ExitDecision,
    ExitPhase,
    MarketSegment,
    OpenPosition,
    PipelineTickResult,
    ProfitbullScalpingPipeline,
    ScoreBreakdown,
    Side,
    Stage1GateResult,
)

__all__ = [
    "AlertChannel",
    "AlertPayload",
    "AngelSmartAPIExecutor",
    "AtomicOrderResult",
    "AtomicStopLossError",
    "AuditLogger",
    "Candle",
    "CandidateInstrument",
    "CircuitBreakerDecision",
    "DailyScalpingState",
    "ExecutionQualityResult",
    "ExitAction",
    "ExitDecision",
    "ExitPhase",
    "FirestoreScalpingStateStore",
    "InMemoryScalpingStateStore",
    "MarketSegment",
    "OpenPosition",
    "PipelineTickResult",
    "PositionSizeResult",
    "ProfitbullScalpingPipeline",
    "QuoteSnapshot",
    "RiskAndBreakerManager",
    "ScalpingStateStore",
    "ScoreBreakdown",
    "Side",
    "SmartAPIClientProtocol",
    "SmartAPIExecutionError",
    "SquareOffResult",
    "Stage1GateResult",
    "calculate_initial_sl_and_lots",
    "estimate_breakeven_offset_points",
]
