CREATE TABLE IF NOT EXISTS Android_Release_Config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  package_name TEXT NOT NULL DEFAULT 'com.profitbull.app',
  app_name TEXT NOT NULL DEFAULT 'Profit Bull',
  short_name TEXT NOT NULL DEFAULT 'Profit Bull',
  host_domain TEXT NOT NULL DEFAULT '',
  version_name TEXT NOT NULL DEFAULT '1.0.0',
  version_code INTEGER NOT NULL DEFAULT 1,
  sha256_fingerprints_json TEXT NOT NULL DEFAULT '[]',
  support_email TEXT NOT NULL DEFAULT 'support@profitbull.in',
  privacy_contact_name TEXT NOT NULL DEFAULT 'Profit Bull Support Team',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'SYSTEM'
);
