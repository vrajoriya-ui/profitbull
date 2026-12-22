import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.PROFITBULL_DATA_DIR
  ? path.resolve(process.env.PROFITBULL_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(DATA_DIR, 'subscriptions.db');
const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server', 'migrations');

export function getDatabasePath(): string {
  return DB_PATH;
}

export const DEFAULT_ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'vrajoriya@gmail.com').trim().toLowerCase();
const DEFAULT_ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || 'Vinod@11130107';

let dbInstance: DatabaseSync | null = null;

function hashPasscode(passcode: string): string {
  return crypto.createHash('sha256').update(`admin-pass:${passcode}`).digest('hex');
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA cache_size = -16000;');
  db.exec('PRAGMA wal_autocheckpoint = 1000;');

  runMigrations(db);
  ensureSubscriberPasswordColumns(db);
  ensurePerformanceIndexes(db);
  seedDefaults(db);

  dbInstance = db;
  return db;
}

function ensureSubscriberPasswordColumns(db: DatabaseSync): void {
  const alterStatements = [
    `ALTER TABLE Approved_Emails ADD COLUMN password_hash TEXT;`,
    `ALTER TABLE Approved_Emails ADD COLUMN password_updated_at TEXT;`,
    `ALTER TABLE Approved_Emails ADD COLUMN auto_trading_enabled INTEGER NOT NULL DEFAULT 1;`,
    `ALTER TABLE Approved_Emails ADD COLUMN auto_trading_updated_at TEXT;`,
    `ALTER TABLE Approved_Emails ADD COLUMN auto_trading_updated_by TEXT;`,
  ];
  for (const stmt of alterStatements) {
    try {
      db.exec(stmt);
    } catch {
      // Column already exists
    }
  }
}

function ensurePerformanceIndexes(db: DatabaseSync): void {
  const indexStatements = [
    `CREATE INDEX IF NOT EXISTS idx_users_active_session ON Users(active_session_id, session_expires_at);`,
    `CREATE INDEX IF NOT EXISTS idx_user_subs_email_status_exp ON User_Subscriptions(email, status, expiry_date);`,
    `CREATE INDEX IF NOT EXISTS idx_user_subs_status_exp ON User_Subscriptions(status, expiry_date);`,
    `CREATE INDEX IF NOT EXISTS idx_sub_req_mobile_status ON Subscription_Requests(mobile_number, status, requested_at);`,
    `CREATE INDEX IF NOT EXISTS idx_trade_hist_sub_date ON Subscriber_Trade_History(subscriber_id, trade_date, is_archived_pre_reset, instrument_type);`,
    `CREATE INDEX IF NOT EXISTS idx_trade_hist_open ON Subscriber_Trade_History(trade_status, is_archived_pre_reset, instrument_type);`,
    `CREATE INDEX IF NOT EXISTS idx_daily_sess_sub_date ON Daily_Trading_Sessions(subscriber_id, trading_date);`,
    `CREATE INDEX IF NOT EXISTS idx_broker_alerts_sub_resolved ON Broker_Position_Alerts(subscriber_id, is_resolved);`,
  ];
  for (const stmt of indexStatements) {
    try {
      db.exec(stmt);
    } catch {
      // Ignore if table not present yet
    }
  }
}

function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  if (!fs.existsSync(MIGRATIONS_DIR)) {
    throw new Error(`Migrations directory not found at ${MIGRATIONS_DIR}`);
  }

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const checkStmt = db.prepare('SELECT version FROM schema_migrations WHERE version = ?');
  const insertStmt = db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)');

  for (const file of files) {
    const existing = checkStmt.get(file) as { version: string } | undefined;
    if (existing) continue;

    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    db.exec(sql);
    insertStmt.run(file, new Date().toISOString());
    console.log(`[DB Migration] Applied ${file}`);
  }
}

function seedDefaults(db: DatabaseSync): void {
  const now = new Date().toISOString();

  // Seed Monthly (1 Month) and Quarterly (3 Months) plans
  const existingMonthly = db
    .prepare('SELECT id FROM Subscription_Plans WHERE code = ?')
    .get('MONTHLY') as { id: string } | undefined;
  if (!existingMonthly) {
    db.prepare(
      `INSERT INTO Subscription_Plans (id, code, name, validity_months, price_inr, description, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      'plan_monthly_1m',
      'MONTHLY',
      'Monthly Subscription',
      1,
      10000,
      '1 Calendar Month full access to NSE Smart Scanner, ATM Option Signals, P&L Analytics & Angel One Algo Bot',
      now,
      now
    );
  }

  const existingQuarterly = db
    .prepare('SELECT id FROM Subscription_Plans WHERE code = ?')
    .get('QUARTERLY') as { id: string } | undefined;
  if (!existingQuarterly) {
    db.prepare(
      `INSERT INTO Subscription_Plans (id, code, name, validity_months, price_inr, description, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      'plan_quarterly_3m',
      'QUARTERLY',
      'Quarterly Subscription',
      3,
      25000,
      '3 Calendar Months discounted access with Trailing Stop-Loss, SmartAPI Order Routing & Priority Alerts',
      now,
      now
    );
  }

  // Seed Super Admin(s) in Admin_Users (DEFAULT_ADMIN_EMAIL and primary administrator vrajoriya@gmail.com)
  const adminEmailsToEnsure = Array.from(
    new Set([DEFAULT_ADMIN_EMAIL, 'vrajoriya@gmail.com'].map((e) => e.trim().toLowerCase()).filter(Boolean))
  );

  for (const adminEmail of adminEmailsToEnsure) {
    const existingAdmin = db
      .prepare('SELECT id, passcode_hash, is_active FROM Admin_Users WHERE email = ?')
      .get(adminEmail) as { id: string; passcode_hash: string; is_active: number } | undefined;
    if (!existingAdmin) {
      db.prepare(
        `INSERT INTO Admin_Users (id, email, full_name, role, passcode_hash, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'SUPER_ADMIN', ?, 1, ?, ?)`
      ).run(
        `admin_${crypto.randomBytes(4).toString('hex')}`,
        adminEmail,
        'Administrator',
        hashPasscode(DEFAULT_ADMIN_PASSCODE),
        now,
        now
      );
    } else {
      const newHash = hashPasscode(DEFAULT_ADMIN_PASSCODE);
      const hasLegacyDefaultHash = existingAdmin.passcode_hash === hashPasscode('PROFITBULL@ADMIN');
      if (
        (hasLegacyDefaultHash || Boolean(process.env.ADMIN_PASSCODE)) &&
        existingAdmin.passcode_hash !== newHash
      ) {
        db.prepare('UPDATE Admin_Users SET passcode_hash = ?, is_active = 1, updated_at = ? WHERE id = ?').run(
          newHash,
          now,
          existingAdmin.id
        );
      } else if (existingAdmin.is_active !== 1) {
        db.prepare('UPDATE Admin_Users SET is_active = 1, updated_at = ? WHERE id = ?').run(
          now,
          existingAdmin.id
        );
      }
    }

    // Ensure Admin email is also present in Approved_Emails
    const existingApprovedAdmin = db
      .prepare('SELECT id FROM Approved_Emails WHERE email = ?')
      .get(adminEmail) as { id: string } | undefined;
    if (!existingApprovedAdmin) {
      db.prepare(
        `INSERT INTO Approved_Emails (id, email, full_name, status, added_by, notes, created_at, updated_at)
         VALUES (?, ?, ?, 'APPROVED', 'SYSTEM', 'Bootstrapped Administrator Account', ?, ?)`
      ).run(
        `appr_${crypto.randomBytes(4).toString('hex')}`,
        adminEmail,
        'Administrator',
        now,
        now
      );
    }
  }
}

export function verifyAdminPasscode(passcode: string, storedHash: string): boolean {
  const incomingHash = hashPasscode(passcode);
  const a = Buffer.from(incomingHash, 'utf8');
  const b = Buffer.from(String(storedHash || ''), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
