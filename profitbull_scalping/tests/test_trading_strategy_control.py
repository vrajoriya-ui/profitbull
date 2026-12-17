"""Unit tests for profitbull_scalping.trading_strategy_control."""

from __future__ import annotations

import copy
import unittest
from typing import Any, Dict, Optional

from profitbull_scalping.trading_strategy_control import (
    AdminStrategyInputs,
    StrategyValidationError,
    TradingStrategyFirestoreRepository,
    compute_strategy_parameters,
    enforce_monotonic_trailing_sl,
    handle_get_strategy,
    handle_post_strategy,
    validate_and_parse_admin_inputs,
)


class _FakeSnapshot:
    def __init__(self, data: Optional[Dict[str, Any]]) -> None:
        self._data = copy.deepcopy(data) if data is not None else None
        self.exists = self._data is not None

    def to_dict(self) -> Optional[Dict[str, Any]]:
        return copy.deepcopy(self._data)


class _FakeDocumentRef:
    def __init__(self, store: Dict[str, Dict[str, Any]], key: str) -> None:
        self._store = store
        self._key = key

    def get(self) -> _FakeSnapshot:
        return _FakeSnapshot(self._store.get(self._key))

    def set(self, data: Dict[str, Any]) -> None:
        self._store[self._key] = copy.deepcopy(data)

    def update(self, data: Dict[str, Any]) -> None:
        if self._key not in self._store:
            raise KeyError("Document does not exist")
        self._store[self._key].update(copy.deepcopy(data))


class _FakeCollectionRef:
    def __init__(self, store: Dict[str, Dict[str, Any]], name: str) -> None:
        self._store = store
        self._name = name

    def document(self, doc_id: str) -> _FakeDocumentRef:
        return _FakeDocumentRef(self._store, f"{self._name}/{doc_id}")


class _FakeFirestoreClient:
    def __init__(self) -> None:
        self.store: Dict[str, Dict[str, Any]] = {}

    def collection(self, name: str) -> _FakeCollectionRef:
        return _FakeCollectionRef(self.store, name)


class TestTradingStrategyControl(unittest.TestCase):
    def test_exact_auto_calculation_defaults(self) -> None:
        inputs = AdminStrategyInputs(
            daily_profit_target=5000,
            instrument="NIFTY",
            lot_size=75,
            avg_target_points=20,
            risk_reward_ratio=0.50,
            charges_buffer_pct=12,
            max_allowed_lots=10,
            min_signal_score_pct=85,
        )
        computed = compute_strategy_parameters(inputs)
        # gross_target = 5000 * 1.12 = 5600
        self.assertEqual(computed.gross_target, 5600.0)
        # calculated_lots = floor(5600 / (20 * 75)) = floor(5600 / 1500) = 3
        self.assertEqual(computed.calculated_lots, 3)
        self.assertEqual(computed.total_quantity, 225)
        # max_daily_loss = 5000 * 0.50 = 2500
        self.assertEqual(computed.max_daily_loss, 2500.0)
        # sl_points_per_trade = round(2500 / 225, 2) = 11.11
        self.assertEqual(computed.sl_points_per_trade, 11.11)
        # breakeven = 5000 * 0.45 = 2250, profit_lock = 5000 * 0.75 = 3750
        self.assertEqual(computed.breakeven_trigger_pnl, 2250.0)
        self.assertEqual(computed.profit_lock_trigger_pnl, 3750.0)
        self.assertFalse(computed.max_lots_cap_hit)

    def test_max_allowed_lots_cap_warning_triggered(self) -> None:
        inputs = validate_and_parse_admin_inputs(
            {
                "daily_profit_target": 50000,
                "instrument": "NIFTY",
                "lot_size": 75,
                "avg_target_points": 20,
                "risk_reward_ratio": 0.50,
                "charges_buffer_pct": 12,
                "max_allowed_lots": 10,
                "min_signal_score_pct": 85,
            }
        )
        computed = compute_strategy_parameters(inputs)
        self.assertEqual(computed.calculated_lots, 10)
        self.assertTrue(computed.max_lots_cap_hit)

    def test_fail_closed_validation_blocks_zero_and_negative(self) -> None:
        with self.assertRaises(StrategyValidationError):
            validate_and_parse_admin_inputs({"daily_profit_target": 0})
        with self.assertRaises(StrategyValidationError):
            validate_and_parse_admin_inputs({"daily_profit_target": -1000})
        with self.assertRaises(StrategyValidationError):
            validate_and_parse_admin_inputs({"lot_size": 0})
        with self.assertRaises(StrategyValidationError):
            validate_and_parse_admin_inputs({"avg_target_points": -5})
        with self.assertRaises(StrategyValidationError):
            validate_and_parse_admin_inputs({"max_allowed_lots": 0})

    def test_monotonic_trailing_sl_never_moves_backward(self) -> None:
        self.assertEqual(enforce_monotonic_trailing_sl("LONG", 120.0, 132.5), 132.5)
        self.assertEqual(enforce_monotonic_trailing_sl("LONG", 132.5, 128.0), 132.5)
        self.assertEqual(enforce_monotonic_trailing_sl("SHORT", 120.0, 110.0), 110.0)
        self.assertEqual(enforce_monotonic_trailing_sl("SHORT", 110.0, 118.0), 110.0)

    def test_firestore_save_and_hydrate_roundtrip(self) -> None:
        fake_db = _FakeFirestoreClient()
        repo = TradingStrategyFirestoreRepository(firestore_client=fake_db)

        # Initial fetch returns validated defaults
        status, initial = handle_get_strategy(repo)
        self.assertEqual(status, 200)
        self.assertEqual(initial["strategy"]["admin_inputs"]["daily_profit_target"], 5000.0)

        # Save custom strategy to admin_config/trading_strategy
        post_status, saved = handle_post_strategy(
            repo,
            {
                "admin_inputs": {
                    "daily_profit_target": 10000,
                    "instrument": "BANKNIFTY",
                    "lot_size": 30,
                    "avg_target_points": 45,
                    "risk_reward_ratio": 0.50,
                    "charges_buffer_pct": 12,
                    "max_allowed_lots": 10,
                    "min_signal_score_pct": 88,
                }
            },
            actor_email="vrajoriya@gmail.com",
            actor_uid="admin_uid_1",
        )
        self.assertEqual(post_status, 200)
        self.assertIn("admin_config/trading_strategy", fake_db.store)
        self.assertEqual(saved["strategy"]["auto_computed"]["gross_target"], 11200.0)
        self.assertEqual(saved["strategy"]["auto_computed"]["calculated_lots"], 8)

        # Hydrate back after restart using a new repository instance pointing at same Firestore
        repo2 = TradingStrategyFirestoreRepository(firestore_client=fake_db)
        hydrated = repo2.fetch_strategy()
        self.assertEqual(hydrated.admin_inputs.instrument, "BANKNIFTY")
        self.assertEqual(hydrated.admin_inputs.daily_profit_target, 10000.0)
        self.assertEqual(hydrated.auto_computed.calculated_lots, 8)
        self.assertEqual(hydrated.auto_computed.breakeven_trigger_pnl, 4500.0)
        self.assertEqual(hydrated.auto_computed.profit_lock_trigger_pnl, 7500.0)


if __name__ == "__main__":
    unittest.main()
