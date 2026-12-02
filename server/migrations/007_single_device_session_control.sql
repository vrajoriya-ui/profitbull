-- Migration 007: Single-Device Login Restriction & Real-Time Session Tracking
-- Preserves all existing Users, Approved_Emails, User_Subscriptions, Payments, Notifications, Audit_Logs, and Broker APIs.

ALTER TABLE Users ADD COLUMN active_device_id TEXT;
ALTER TABLE Users ADD COLUMN active_device_label TEXT;
ALTER TABLE Users ADD COLUMN active_token_hash TEXT;
ALTER TABLE Users ADD COLUMN session_started_at TEXT;
ALTER TABLE Users ADD COLUMN session_expires_at TEXT;
ALTER TABLE Users ADD COLUMN session_terminated_reason TEXT;
ALTER TABLE Users ADD COLUMN session_terminated_at TEXT;
ALTER TABLE Users ADD COLUMN last_seen_at TEXT;
ALTER TABLE Users ADD COLUMN last_login_ip TEXT;

CREATE INDEX IF NOT EXISTS idx_users_active_session ON Users(active_session_id);
CREATE INDEX IF NOT EXISTS idx_users_active_device ON Users(active_device_id);
