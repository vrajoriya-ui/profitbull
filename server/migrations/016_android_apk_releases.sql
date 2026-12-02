-- Profit Bull Official Android APK Release Management
-- Stores uploaded APK metadata, SHA-256 integrity checksums, publish state, and official server download URL settings.

CREATE TABLE IF NOT EXISTS Android_Apk_Releases (
  id TEXT PRIMARY KEY,
  version_name TEXT NOT NULL,
  version_code INTEGER NOT NULL DEFAULT 1,
  file_name TEXT NOT NULL,
  stored_file_name TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL,
  sha256_checksum TEXT NOT NULL,
  release_notes TEXT NOT NULL DEFAULT '',
  is_published INTEGER NOT NULL DEFAULT 0,
  integrity_verified INTEGER NOT NULL DEFAULT 1,
  release_date TEXT NOT NULL,
  published_at TEXT,
  uploaded_by TEXT NOT NULL DEFAULT 'ADMIN',
  download_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_android_apk_published
  ON Android_Apk_Releases(is_published, release_date DESC);

CREATE TABLE IF NOT EXISTS Android_Apk_Settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  official_download_path TEXT NOT NULL DEFAULT '/api/app/android/download',
  custom_download_url TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'SYSTEM'
);
