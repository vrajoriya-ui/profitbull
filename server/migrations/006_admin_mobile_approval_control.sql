-- Migration 006: Admin-Controlled Mobile Number Approval (No OTP Approval)
-- Preserves all existing Approved_Emails, Users, User_Subscriptions, Payments, Notifications, Audit_Logs, and Broker APIs.

ALTER TABLE Approved_Emails ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
ALTER TABLE Approved_Emails ADD COLUMN approved_at TEXT;

-- Backfill approval date for existing manually/previously approved records
UPDATE Approved_Emails
SET approved_at = COALESCE(approved_at, updated_at, created_at)
WHERE status = 'APPROVED' AND approved_at IS NULL;

-- Ensure blocked or rejected records default to inactive flag for clarity
UPDATE Approved_Emails
SET is_active = 0
WHERE status IN ('BLOCKED', 'REJECTED');

CREATE INDEX IF NOT EXISTS idx_approved_emails_active ON Approved_Emails(is_active);

-- Update default invite welcome copy to reflect Admin-controlled mobile approval (no OTP)
UPDATE Subscriber_Invite_Links
SET welcome_note = 'Welcome to NSE Smart Intraday Scanner. Enter your registered mobile number to verify Admin approval and access your active subscription.',
    updated_at = datetime('now')
WHERE id = 'inv_default_pb';
