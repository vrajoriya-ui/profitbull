-- 014: Fixed Daily Net Profit Target (₹2,000) & Automatic All-Position Square-Off Rule

ALTER TABLE Daily_Trading_Sessions ADD COLUMN daily_profit_target_inr REAL NOT NULL DEFAULT 2000.0;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN profit_target_achieved INTEGER NOT NULL DEFAULT 0;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN profit_target_achieved_at TEXT;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN actual_profit_achieved REAL;
ALTER TABLE Daily_Trading_Sessions ADD COLUMN profit_target_squareoff_status TEXT NOT NULL DEFAULT 'IDLE';
ALTER TABLE Daily_Trading_Sessions ADD COLUMN profit_target_squareoff_time TEXT;
