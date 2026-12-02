-- 013: Automatic Options Qualification, Risk Sizing, Admin Controls, Pre-Live Testing & Execution Logs

ALTER TABLE FO_Strategy_Config ADD COLUMN scanner_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE FO_Strategy_Config ADD COLUMN risk_amount_per_trade_inr REAL NOT NULL DEFAULT 2500.0;
ALTER TABLE FO_Strategy_Config ADD COLUMN max_open_positions INTEGER NOT NULL DEFAULT 2;
ALTER TABLE FO_Strategy_Config ADD COLUMN emergency_stop_active INTEGER NOT NULL DEFAULT 0;
ALTER TABLE FO_Strategy_Config ADD COLUMN emergency_stopped_at TEXT;
ALTER TABLE FO_Strategy_Config ADD COLUMN emergency_stopped_by TEXT;
ALTER TABLE FO_Strategy_Config ADD COLUMN no_recovery_averaging INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS FO_PreLive_Testing_Status (
  id TEXT PRIMARY KEY,
  historical_backtest_passed INTEGER NOT NULL DEFAULT 0,
  paper_trading_passed INTEGER NOT NULL DEFAULT 0,
  ce_pe_execution_passed INTEGER NOT NULL DEFAULT 0,
  partial_reject_api_passed INTEGER NOT NULL DEFAULT 0,
  target_sl_passed INTEGER NOT NULL DEFAULT 0,
  risk_emergency_passed INTEGER NOT NULL DEFAULT 0,
  all_passed INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  last_run_by TEXT,
  summary_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS FO_Order_Execution_Log (
  id TEXT PRIMARY KEY,
  trade_id TEXT,
  subscriber_id TEXT NOT NULL,
  option_symbol TEXT NOT NULL,
  exchange TEXT NOT NULL DEFAULT 'NFO',
  side TEXT NOT NULL,
  requested_qty INTEGER NOT NULL DEFAULT 0,
  executed_qty INTEGER NOT NULL DEFAULT 0,
  average_price REAL NOT NULL DEFAULT 0,
  broker_order_id TEXT,
  order_status TEXT NOT NULL,
  event_type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fo_exec_log_sub_created
  ON FO_Order_Execution_Log(subscriber_id, created_at DESC);
