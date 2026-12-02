CREATE TABLE IF NOT EXISTS Subscriber_Invite_Links (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  campaign_name TEXT NOT NULL,
  target_plan TEXT NOT NULL DEFAULT 'ALL' CHECK (target_plan IN ('ALL', 'MONTHLY', 'QUARTERLY')),
  target_mobile TEXT,
  welcome_note TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  clicks_count INTEGER NOT NULL DEFAULT 0,
  approval_requests_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invite_links_code ON Subscriber_Invite_Links(code);
CREATE INDEX IF NOT EXISTS idx_invite_links_active ON Subscriber_Invite_Links(is_active);
