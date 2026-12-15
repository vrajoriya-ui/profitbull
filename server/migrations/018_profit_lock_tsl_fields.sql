-- Migration 018: Configurable Daily Minimum Profit Target & Dynamic Trailing Stop-Loss (TSL)
-- Persists per-subscriber/global TSL parameters, admin override enforcement flag,
-- monotonic activeProfitFloor, peakMTM, isProfitLocked, and atomic isExiting lock.

ALTER TABLE FO_Strategy_Config ADD COLUMN profit_trail_mode TEXT NOT NULL DEFAULT 'STEP_TRAIL';
ALTER TABLE FO_Strategy_Config ADD COLUMN trail_step_trigger_inr REAL NOT NULL DEFAULT 1000.0;
ALTER TABLE FO_Strategy_Config ADD COLUMN trail_step_raise_inr REAL NOT NULL DEFAULT 500.0;
ALTER TABLE FO_Strategy_Config ADD COLUMN trailing_buffer_inr REAL NOT NULL DEFAULT 500.0;
ALTER TABLE FO_Strategy_Config ADD COLUMN slippage_buffer_inr REAL NOT NULL DEFAULT 50.0;
ALTER TABLE FO_Strategy_Config ADD COLUMN admin_target_enforced INTEGER NOT NULL DEFAULT 0;

ALTER TABLE Daily_Trading_Sessions ADD COLUMN is_profit_locked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN peak_mtm_inr REAL;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN active_profit_floor_inr REAL;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN is_exiting INTEGER NOT NULL DEFAULT 0;

-- Backfill existing session rows so new monotonic columns stay in lockstep with legacy columns
UPDATE Daily_Trading_Sessions
SET is_profit_locked = COALESCE(profit_target_achieved, 0),
    peak_mtm_inr = trailing_peak_net_pnl,
    active_profit_floor_inr = COALESCE(protected_min_profit_inr, daily_profit_target_inr, 5000.0),
    is_exiting = CASE WHEN profit_target_squareoff_status = 'IN_PROGRESS' THEN 1 ELSE 0 END;
