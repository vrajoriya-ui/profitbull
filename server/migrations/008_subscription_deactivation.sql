-- Migration 008: Subscription Deactivation & Activation History Control
-- Preserves all existing Users, Approved_Emails, User_Subscriptions, Payments, Notifications, Audit_Logs, and Broker APIs.

PRAGMA foreign_keys = OFF;

CREATE TABLE User_Subscriptions_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  mobile_number TEXT,
  plan_id TEXT NOT NULL,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('MONTHLY', 'QUARTERLY')),
  plan_name TEXT NOT NULL,
  validity_months INTEGER NOT NULL CHECK (validity_months IN (1, 3)),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'EXPIRED', 'DEACTIVATED', 'SUSPENDED', 'CANCELLED')),
  start_date TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  payment_id TEXT,
  transaction_id TEXT,
  amount_paid INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  notes TEXT,
  activated_at TEXT,
  activated_by TEXT,
  deactivated_at TEXT,
  deactivated_by TEXT,
  deactivation_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE,
  FOREIGN KEY (plan_id) REFERENCES Subscription_Plans(id),
  FOREIGN KEY (payment_id) REFERENCES Payments(id)
);

INSERT INTO User_Subscriptions_new (
  id, user_id, email, mobile_number, plan_id, plan_code, plan_name, validity_months,
  status, start_date, expiry_date, payment_id, transaction_id, amount_paid, created_by,
  notes, activated_at, activated_by, deactivated_at, deactivated_by, deactivation_reason,
  created_at, updated_at
)
SELECT
  id,
  user_id,
  email,
  mobile_number,
  plan_id,
  plan_code,
  plan_name,
  validity_months,
  CASE WHEN status = 'SUSPENDED' THEN 'DEACTIVATED' ELSE status END,
  start_date,
  expiry_date,
  payment_id,
  transaction_id,
  amount_paid,
  created_by,
  notes,
  CASE WHEN status = 'ACTIVE' THEN start_date ELSE NULL END,
  CASE WHEN status = 'ACTIVE' THEN created_by ELSE NULL END,
  CASE WHEN status = 'SUSPENDED' THEN updated_at ELSE NULL END,
  NULL,
  CASE WHEN status = 'SUSPENDED' THEN 'Deactivated by administrator' ELSE NULL END,
  created_at,
  updated_at
FROM User_Subscriptions;

DROP TABLE User_Subscriptions;
ALTER TABLE User_Subscriptions_new RENAME TO User_Subscriptions;

CREATE INDEX IF NOT EXISTS idx_user_subs_email_status ON User_Subscriptions(email, status);
CREATE INDEX IF NOT EXISTS idx_user_subs_expiry ON User_Subscriptions(expiry_date);

CREATE TABLE IF NOT EXISTS Subscription_Status_History (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  mobile_number TEXT,
  action TEXT NOT NULL,
  previous_status TEXT,
  next_status TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sub_history_email ON Subscription_Status_History(email);
CREATE INDEX IF NOT EXISTS idx_sub_history_created ON Subscription_Status_History(created_at DESC);

PRAGMA foreign_keys = ON;
