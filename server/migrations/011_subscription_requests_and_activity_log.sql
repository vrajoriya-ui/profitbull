-- Subscription Request Workflow, Plan Assignment & Full Subscription Activity Log

CREATE TABLE IF NOT EXISTS Subscription_Requests (
  id TEXT PRIMARY KEY,
  mobile_number TEXT NOT NULL,
  subscriber_name TEXT,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  selected_plan_code TEXT,
  selected_plan_name TEXT,
  validity_months INTEGER,
  requested_at TEXT NOT NULL,
  approval_date TEXT,
  start_date TEXT,
  expiry_date TEXT,
  reviewed_by_admin_id TEXT,
  reviewed_by_admin_email TEXT,
  rejection_reason TEXT,
  notes TEXT,
  subscription_id TEXT,
  approval_popup_acknowledged INTEGER NOT NULL DEFAULT 0,
  approval_popup_acknowledged_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_pending_mobile
  ON Subscription_Requests(mobile_number)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_sub_req_status_requested
  ON Subscription_Requests(status, requested_at DESC);

CREATE INDEX IF NOT EXISTS idx_sub_req_mobile
  ON Subscription_Requests(mobile_number, requested_at DESC);

CREATE TABLE IF NOT EXISTS Subscription_Activity_Log (
  id TEXT PRIMARY KEY,
  mobile_number TEXT NOT NULL,
  request_id TEXT,
  subscription_id TEXT,
  action TEXT NOT NULL,
  previous_status TEXT,
  new_status TEXT,
  plan_code TEXT,
  actor_id TEXT,
  actor_email TEXT,
  actor_role TEXT NOT NULL,
  details_json TEXT,
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sub_activity_mobile_created
  ON Subscription_Activity_Log(mobile_number, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sub_activity_created
  ON Subscription_Activity_Log(created_at DESC);

ALTER TABLE User_Subscriptions ADD COLUMN approved_by_admin_id TEXT;
ALTER TABLE User_Subscriptions ADD COLUMN approval_date TEXT;

-- Backfill any pre-existing PENDING rows in Approved_Emails into Subscription_Requests
INSERT OR IGNORE INTO Subscription_Requests (
  id,
  mobile_number,
  subscriber_name,
  email,
  status,
  requested_at,
  notes,
  approval_popup_acknowledged,
  created_at,
  updated_at
)
SELECT
  'req_backfill_' || id,
  COALESCE(mobile_number, email),
  full_name,
  email,
  'PENDING',
  created_at,
  notes,
  0,
  created_at,
  updated_at
FROM Approved_Emails
WHERE status = 'PENDING' AND mobile_number IS NOT NULL AND TRIM(mobile_number) != '';
