-- Migration 019: Hierarchical Daily Minimum Profit Lock-In & Dynamic TSL Tables
-- Mirrors Firestore collections:
--   adminConfig/globalTradingRules           -> Profit_Lock_Global_Rules
--   users/{userId}/tradingConfig/default     -> Subscriber_Profit_Lock_Config
--   users/{userId}/intradayProfitState/{ymd} -> Intraday_Profit_Lock_State

CREATE TABLE IF NOT EXISTS Profit_Lock_Global_Rules (
  id TEXT PRIMARY KEY DEFAULT 'globalTradingRules',
  default_daily_target_amount REAL NOT NULL DEFAULT 5000.0,
  default_slippage_buffer REAL NOT NULL DEFAULT 100.0,
  default_trailing_mode TEXT NOT NULL DEFAULT 'STEP',
  default_step_trigger_increment REAL NOT NULL DEFAULT 1000.0,
  default_step_floor_increment REAL NOT NULL DEFAULT 500.0,
  default_trailing_buffer REAL NOT NULL DEFAULT 1000.0,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Subscriber_Profit_Lock_Config (
  user_id TEXT PRIMARY KEY,
  daily_target_amount REAL NOT NULL DEFAULT 5000.0,
  slippage_buffer REAL NOT NULL DEFAULT 100.0,
  trailing_mode TEXT NOT NULL DEFAULT 'STEP',
  step_trigger_increment REAL NOT NULL DEFAULT 1000.0,
  step_floor_increment REAL NOT NULL DEFAULT 500.0,
  trailing_buffer REAL NOT NULL DEFAULT 1000.0,
  admin_enforced_target INTEGER NOT NULL DEFAULT 0,
  admin_override_target_amount REAL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Intraday_Profit_Lock_State (
  user_id TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  is_profit_locked INTEGER NOT NULL DEFAULT 0,
  peak_mtm REAL NOT NULL DEFAULT 0.0,
  active_profit_floor REAL NOT NULL DEFAULT 0.0,
  session_locked_out INTEGER NOT NULL DEFAULT 0,
  effective_daily_target REAL NOT NULL DEFAULT 5000.0,
  last_net_mtm REAL NOT NULL DEFAULT 0.0,
  last_event_reason TEXT,
  locked_at TEXT,
  squared_off_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, trade_date)
);

CREATE INDEX IF NOT EXISTS idx_intraday_profit_lock_date
  ON Intraday_Profit_Lock_State(trade_date, user_id);
