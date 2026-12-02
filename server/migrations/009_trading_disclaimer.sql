-- Mandatory Share Market Trading Disclaimer versions and permanent acceptance audit records

CREATE TABLE IF NOT EXISTS Disclaimer_Versions (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  sections_json TEXT NOT NULL,
  mandatory_checkbox_text TEXT NOT NULL,
  published_by TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_disclaimer_versions_active
  ON Disclaimer_Versions(is_active, created_at DESC);

CREATE TABLE IF NOT EXISTS Disclaimer_Acceptances (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  mobile_number TEXT,
  disclaimer_version_id TEXT NOT NULL,
  disclaimer_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACCEPTED' CHECK (status IN ('ACCEPTED')),
  accepted_at TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (disclaimer_version_id) REFERENCES Disclaimer_Versions(id) ON DELETE CASCADE,
  UNIQUE(user_id, disclaimer_version)
);

CREATE INDEX IF NOT EXISTS idx_disclaimer_accept_user
  ON Disclaimer_Acceptances(user_id, accepted_at DESC);
CREATE INDEX IF NOT EXISTS idx_disclaimer_accept_email
  ON Disclaimer_Acceptances(email, accepted_at DESC);
CREATE INDEX IF NOT EXISTS idx_disclaimer_accept_version
  ON Disclaimer_Acceptances(disclaimer_version, accepted_at DESC);
