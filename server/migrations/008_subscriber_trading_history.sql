-- Migration 008: Subscriber-Wise Private Trading History & Archived Pre-Reset Records
CREATE TABLE IF NOT EXISTS Subscriber_Trade_History (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL,
  subscriber_name TEXT NOT NULL,
  subscriber_email TEXT,
  subscriber_mobile TEXT,
  symbol TEXT NOT NULL,
  stock_name TEXT NOT NULL,
  option_symbol TEXT,
  trade_type TEXT NOT NULL CHECK (trade_type IN ('BUY', 'SELL')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  entry_price REAL NOT NULL,
  exit_price REAL,
  pnl REAL NOT NULL DEFAULT 0,
  pnl_percent REAL NOT NULL DEFAULT 0,
  trade_date TEXT NOT NULL,
  trade_time TEXT NOT NULL,
  trade_status TEXT NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER_TRADING',
  broker_order_id TEXT,
  instrument_type TEXT,
  option_type TEXT,
  is_archived_pre_reset INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sth_subscriber_id ON Subscriber_Trade_History(subscriber_id);
CREATE INDEX IF NOT EXISTS idx_sth_archived ON Subscriber_Trade_History(is_archived_pre_reset);
CREATE INDEX IF NOT EXISTS idx_sth_symbol ON Subscriber_Trade_History(symbol);
CREATE INDEX IF NOT EXISTS idx_sth_trade_date ON Subscriber_Trade_History(trade_date);
CREATE INDEX IF NOT EXISTS idx_sth_trade_type ON Subscriber_Trade_History(trade_type);
CREATE INDEX IF NOT EXISTS idx_sth_trade_status ON Subscriber_Trade_History(trade_status);
CREATE INDEX IF NOT EXISTS idx_sth_created_at ON Subscriber_Trade_History(created_at);
