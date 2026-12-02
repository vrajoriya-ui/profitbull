CREATE TABLE IF NOT EXISTS Subscriber_Broker_APIs (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  mobile_number TEXT,
  broker_name TEXT NOT NULL DEFAULT 'Angel One SmartAPI',
  client_code TEXT NOT NULL,
  api_key_encrypted TEXT NOT NULL,
  api_key_masked TEXT NOT NULL,
  mpin_encrypted TEXT NOT NULL,
  has_mpin INTEGER NOT NULL DEFAULT 1,
  totp_secret_encrypted TEXT,
  has_totp_secret INTEGER NOT NULL DEFAULT 0,
  connection_status TEXT NOT NULL DEFAULT 'SAVED' CHECK (connection_status IN ('SAVED', 'CONNECTED', 'DISCONNECTED', 'ERROR')),
  last_status_message TEXT,
  last_tested_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sub_broker_api_email ON Subscriber_Broker_APIs(email);
CREATE INDEX IF NOT EXISTS idx_sub_broker_api_mobile ON Subscriber_Broker_APIs(mobile_number);
