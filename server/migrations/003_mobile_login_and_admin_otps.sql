-- Migration 003: Mobile Number Subscriber Login & Admin-Provided OTPs

ALTER TABLE Approved_Emails ADD COLUMN mobile_number TEXT;
ALTER TABLE User_Subscriptions ADD COLUMN mobile_number TEXT;
ALTER TABLE email_otps ADD COLUMN mobile_number TEXT;
ALTER TABLE email_otps ADD COLUMN admin_otp_encrypted TEXT;
ALTER TABLE email_otps ADD COLUMN issued_by TEXT NOT NULL DEFAULT 'USER_REQUEST';

CREATE UNIQUE INDEX IF NOT EXISTS idx_approved_emails_mobile
  ON Approved_Emails(mobile_number)
  WHERE mobile_number IS NOT NULL AND mobile_number != '';

CREATE INDEX IF NOT EXISTS idx_email_otps_mobile ON email_otps(mobile_number);
