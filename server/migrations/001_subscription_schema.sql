-- Migration 001: Email-Restricted Subscription Management System Schema
-- Entities:
--   1. Approved_Emails
--   2. Users
--   3. Subscription_Plans
--   4. User_Subscriptions
--   5. Payments
--   6. Subscription_Notifications
--   7. Admin_Users
--   8. Audit_Logs
--   Supporting: email_otps, schema_migrations

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Approved_Emails (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('APPROVED', 'BLOCKED', 'PENDING', 'REJECTED')),
  added_by TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_approved_emails_status ON Approved_Emails(status);

CREATE TABLE IF NOT EXISTS Users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone TEXT,
  angel_client_code TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  active_session_id TEXT,
  device_fingerprint TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Admin_Users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN', 'ADMIN')),
  passcode_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Subscription_Plans (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (code IN ('MONTHLY', 'QUARTERLY')),
  name TEXT NOT NULL,
  validity_months INTEGER NOT NULL CHECK (validity_months IN (1, 3)),
  price_inr INTEGER NOT NULL CHECK (price_inr >= 0),
  description TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS Payments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  amount_inr INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  gateway TEXT NOT NULL DEFAULT 'RAZORPAY',
  payment_link TEXT NOT NULL,
  razorpay_order_id TEXT UNIQUE,
  razorpay_payment_id TEXT UNIQUE,
  razorpay_signature TEXT,
  transaction_id TEXT,
  invoice_number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('CREATED', 'PAID', 'FAILED', 'DUPLICATE_IGNORED')),
  failure_reason TEXT,
  raw_payload_encrypted TEXT,
  created_at TEXT NOT NULL,
  verified_at TEXT,
  FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE,
  FOREIGN KEY (plan_id) REFERENCES Subscription_Plans(id)
);

CREATE INDEX IF NOT EXISTS idx_payments_email ON Payments(email);
CREATE INDEX IF NOT EXISTS idx_payments_status ON Payments(status);

CREATE TABLE IF NOT EXISTS User_Subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('MONTHLY', 'QUARTERLY')),
  plan_name TEXT NOT NULL,
  validity_months INTEGER NOT NULL CHECK (validity_months IN (1, 3)),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'EXPIRED', 'SUSPENDED', 'CANCELLED')),
  start_date TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  payment_id TEXT,
  transaction_id TEXT,
  amount_paid INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES Users(id) ON DELETE CASCADE,
  FOREIGN KEY (plan_id) REFERENCES Subscription_Plans(id),
  FOREIGN KEY (payment_id) REFERENCES Payments(id)
);

CREATE INDEX IF NOT EXISTS idx_user_subs_email_status ON User_Subscriptions(email, status);
CREATE INDEX IF NOT EXISTS idx_user_subs_expiry ON User_Subscriptions(expiry_date);

CREATE TABLE IF NOT EXISTS Subscription_Notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  email TEXT NOT NULL,
  subscription_id TEXT,
  notification_type TEXT NOT NULL CHECK (
    notification_type IN (
      'ACTIVATED',
      'EXPIRING_7D',
      'EXPIRING_3D',
      'EXPIRING_1D',
      'EXPIRED',
      'PAYMENT_SUCCESS',
      'PAYMENT_FAILED',
      'RENEWED',
      'OTP'
    )
  ),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('SMTP', 'OUTBOX_LOG')),
  delivery_status TEXT NOT NULL CHECK (delivery_status IN ('SENT', 'LOGGED', 'FAILED')),
  error_message TEXT,
  dedup_key TEXT UNIQUE,
  sent_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_email ON Subscription_Notifications(email);

CREATE TABLE IF NOT EXISTS Audit_Logs (
  id TEXT PRIMARY KEY,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_email TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details_json TEXT NOT NULL,
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON Audit_Logs(created_at DESC);

CREATE TABLE IF NOT EXISTS email_otps (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_otps_email ON email_otps(email);
