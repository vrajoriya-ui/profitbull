-- 017: Daily Profit Protection Mode with 10-Point Max Trailing Stop-Loss

ALTER TABLE Daily_Trading_Sessions ADD COLUMN profit_protection_active INTEGER NOT NULL DEFAULT 0;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN trailing_sl_status TEXT NOT NULL DEFAULT 'STANDBY';
ALTER TABLE Daily_Trading_Sessions ADD COLUMN max_trailing_sl_points REAL NOT NULL DEFAULT 10.0;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN protected_min_profit_inr REAL NOT NULL DEFAULT 2000.0;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN trailing_peak_net_pnl REAL;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN trailing_triggered_at TEXT;
