-- Automated NSE F&O Trading System Schema (NIFTY, BANKNIFTY & F&O Stocks)

CREATE TABLE IF NOT EXISTS FO_Strategy_Config (
  id TEXT PRIMARY KEY,
  is_auto_enabled INTEGER NOT NULL DEFAULT 1,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER_TRADING',
  instruments_json TEXT NOT NULL DEFAULT '{"NIFTY":true,"BANKNIFTY":true,"FO_STOCKS":true}',
  risk_reward_ratio REAL NOT NULL DEFAULT 2.0,
  fixed_lots INTEGER NOT NULL DEFAULT 1,
  stop_loss_pct REAL NOT NULL DEFAULT 15.0,
  target_pct REAL NOT NULL DEFAULT 30.0,
  daily_loss_limit_inr REAL NOT NULL DEFAULT 5000.0,
  max_normal_trades INTEGER NOT NULL DEFAULT 2,
  max_recovery_trades INTEGER NOT NULL DEFAULT 2,
  square_off_time TEXT NOT NULL DEFAULT '15:15',
  trailing_sl_enabled INTEGER NOT NULL DEFAULT 0,
  intraday_only INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Daily_Trading_Sessions (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL,
  trading_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'READY',
  total_trades INTEGER NOT NULL DEFAULT 0,
  target_hits INTEGER NOT NULL DEFAULT 0,
  sl_hits INTEGER NOT NULL DEFAULT 0,
  first_trade_outcome TEXT,
  recovery_mode_active INTEGER NOT NULL DEFAULT 0,
  recovery_trades_used INTEGER NOT NULL DEFAULT 0,
  recovery_target_inr REAL NOT NULL DEFAULT 0,
  locked_lots INTEGER,
  realized_gross_pnl REAL NOT NULL DEFAULT 0,
  realized_charges REAL NOT NULL DEFAULT 0,
  realized_net_pnl REAL NOT NULL DEFAULT 0,
  trading_locked INTEGER NOT NULL DEFAULT 0,
  lock_reason TEXT,
  square_off_verified INTEGER NOT NULL DEFAULT 0,
  square_off_verified_at TEXT,
  broker_open_positions_remaining INTEGER NOT NULL DEFAULT 0,
  admin_alert_sent INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_daily_trading_subscriber_date
  ON Daily_Trading_Sessions(subscriber_id, trading_date);

CREATE TABLE IF NOT EXISTS Broker_Position_Alerts (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL,
  subscriber_name TEXT,
  trading_date TEXT NOT NULL,
  symbol TEXT NOT NULL,
  remaining_qty INTEGER NOT NULL,
  severity TEXT NOT NULL DEFAULT 'CRITICAL',
  message TEXT NOT NULL,
  is_resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_broker_alerts_unresolved
  ON Broker_Position_Alerts(is_resolved, trading_date);

CREATE TABLE IF NOT EXISTS FO_Signal_Execution_Dedup (
  dedup_key TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL,
  trading_date TEXT NOT NULL,
  symbol TEXT NOT NULL,
  option_type TEXT NOT NULL,
  trade_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
