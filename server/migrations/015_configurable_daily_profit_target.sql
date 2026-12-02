-- 015: Configurable Daily Profit Target Limit & Audit History (Admin + Subscriber)

ALTER TABLE FO_Strategy_Config ADD COLUMN daily_profit_target_inr REAL NOT NULL DEFAULT 2000.0;

CREATE TABLE IF NOT EXISTS Daily_Profit_Target_History (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  subscriber_id TEXT,
  subscriber_name TEXT,
  previous_target_inr REAL NOT NULL,
  updated_target_inr REAL NOT NULL,
  changed_by_role TEXT NOT NULL,
  changed_by_identifier TEXT NOT NULL,
  change_date TEXT NOT NULL,
  change_time TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dpt_history_created
  ON Daily_Profit_Target_History(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_dpt_history_sub
  ON Daily_Profit_Target_History(subscriber_id, created_at DESC);
