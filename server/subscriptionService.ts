import crypto from 'crypto';
import { EventEmitter } from 'events';
import { getDb, DEFAULT_ADMIN_EMAIL, verifyAdminPasscode } from './db';
import {
  signAuthToken,
  verifyAuthToken,
  hashAuthToken,
  hashSubscriberPassword,
  verifySubscriberPassword,
  encryptSensitivePayload,
  decryptSensitivePayload,
  verifyRazorpaySignature,
  computeCheckoutProofSignature,
  verifyCheckoutProofSignature,
  AuthTokenPayload,
} from './security';
import { emailService } from './emailService';
import { angelBrokerService, generateTOTPFromSecret } from './angelBrokerService';
import {
  buildSubscriberSessionAccountKey,
  disablePersistentBrokerSession,
  savePersistentBrokerSession,
} from './persistentBrokerSessionService';
import {
  deleteSubscriberFromFirestore,
  listSubscribersFromFirestore,
  mergeAdminConsoleStateInFirestore,
  readAdminConsoleStateFromFirestore,
  readSubscriberPasswordHashFromFirestore,
  setSubscriberPasswordHashInFirestore,
  upsertSubscriberExecutionStateInFirestore,
  upsertSubscriberInFirestore,
  type FirestoreSubscriberDoc,
} from './firebaseAdminFirestore';
import type {
  ApprovedEmailRecord,
  ApprovedEmailStatus,
  InviteTargetPlan,
  MobileAccessStatusResponse,
  SubscriberInviteLinkRecord,
  PublicInviteContext,
  SubscriberSessionSummary,
  SubscriptionPlanCode,
  SubscriptionPlanRecord,
  UserSubscriptionRecord,
  UserSubscriptionStatus,
  SubscriptionRequestRecord,
  SubscriptionRequestStatus,
  SubscriberApprovalPopupData,
  SubscriptionActivityLogRecord,
  PaymentRecord,
  SubscriptionNotificationRecord,
  AuditLogRecord,
  SubscriptionSessionResponse,
  SubscriberBrokerApiConfig,
  SubscriberBrokerConnectionStatus,
  AngelBrokerStatus,
  AdminDashboardData,
  UserAccessLevel,
  DisclaimerSection,
  DisclaimerVersionRecord,
  DisclaimerAcceptanceRecord,
  SubscriberLanguageCode,
  PersistentSubscriberRecord,
} from '../src/types/scanner';

export const RAZORPAY_BASE_LINK = (process.env.RAZORPAY_ME_LINK || 'https://razorpay.me/@profitbull').replace(/\/+$/, '');
export const UNAUTHORIZED_EMAIL_MSG =
  'Your mobile number is not approved. Please contact the Administrator.';
export const UNAUTHORIZED_MOBILE_MSG =
  'Your mobile number is not approved. Please contact the Administrator.';
export const EXPIRED_SUBSCRIPTION_MSG =
  'Your subscription has expired. Please contact Admin for renewal.';
export const SESSION_REPLACED_MSG =
  'Your account has been logged in on another device. Your current session has been terminated.';
export const SUBSCRIPTION_REQUEST_CONFIRMATION_MSG =
  'Your subscription request has been submitted successfully. Please wait for admin approval.';
export const SUBSCRIBER_SESSION_TTL_SECONDS = 60 * 60 * 24; // Fallback only when no plan expiry is present (subscribers use exact plan expiry_date)

export type SubscriptionRealtimeEventType =
  | 'APPROVAL_REQUESTED'
  | 'APPROVAL_UPDATED'
  | 'SUBSCRIBER_REMOVED'
  | 'SUBSCRIPTION_UPDATED'
  | 'SESSION_STARTED'
  | 'SESSION_TERMINATED';

export interface SubscriptionRealtimeEvent {
  type: SubscriptionRealtimeEventType;
  id?: string;
  email?: string;
  mobileNumber?: string | null;
  fullName?: string | null;
  status?: ApprovedEmailStatus;
  terminatedSessionId?: string | null;
  newSessionId?: string | null;
  deviceId?: string | null;
  reason?: string;
  timestamp: string;
}

export const subscriptionEvents = new EventEmitter();
subscriptionEvents.setMaxListeners(2000);

export const FIXED_PLAN_DURATION_DAYS = {
  '1_month': 30,
  '3_month': 90,
} as const;

export function planCodeToPersistentPlanType(planCode?: string | null, validityMonths?: number | null): '1_month' | '3_month' {
  if (planCode === 'QUARTERLY' || planCode === '3_month' || Number(validityMonths) === 3) {
    return '3_month';
  }
  return '1_month';
}

export function computeFixedPlanExpiryMs(approvedAtMs: number, planType: '1_month' | '3_month'): number {
  const days = planType === '3_month' ? FIXED_PLAN_DURATION_DAYS['3_month'] : FIXED_PLAN_DURATION_DAYS['1_month'];
  return approvedAtMs + days * 24 * 60 * 60 * 1000;
}

/**
 * Exact fixed-day plan expiry calculation:
 * - 1-Month plan (`months === 1`): exact approved_at + 30 days
 * - 3-Month plan (`months === 3`): exact approved_at + 90 days
 */
export function addCalendarMonthsUtc(fromIso: string, months: number): string {
  const baseMs = Date.parse(fromIso);
  const safeBaseMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const normalizedMonths = Math.max(1, Math.round(Number(months) || 1));
  const durationDays =
    normalizedMonths === 3 ? 90 : normalizedMonths === 1 ? 30 : normalizedMonths * 30;
  return new Date(safeBaseMs + durationDays * 24 * 60 * 60 * 1000).toISOString();
}

export function computeDaysRemaining(expiryIso: string): number {
  const msLeft = new Date(expiryIso).getTime() - Date.now();
  return Math.max(0, Math.ceil(msLeft / (1000 * 60 * 60 * 24)));
}

function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

export function normalizeMobileNumber(raw?: string | null): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  let digits = cleaned.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    return `+91${digits}`;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+${digits}`;
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }
  throw new Error('Please enter a valid 10-digit mobile number.');
}

export function validateAndNormalizeSubscriberMobile(raw?: string | null): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned || cleaned.includes('@')) {
    const err: any = new Error('Please enter a valid 10-digit mobile number.');
    err.statusCode = 400;
    err.errorCode = 'INVALID_MOBILE_NUMBER';
    throw err;
  }
  let digits = cleaned.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  }
  if (!/^[6-9]\d{9}$/.test(digits)) {
    const err: any = new Error(
      'Please enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9.'
    );
    err.statusCode = 400;
    err.errorCode = 'INVALID_MOBILE_NUMBER';
    throw err;
  }
  return `+91${digits}`;
}

function syntheticEmailForMobile(mobile: string): string {
  const digits = mobile.replace(/\D/g, '');
  return `${digits}@mobile.profitbull.local`;
}

export function isSyntheticMobileEmail(email: string): boolean {
  return email.endsWith('@mobile.profitbull.local');
}

function maskApiKey(rawKey: string): string {
  const clean = String(rawKey || '').trim();
  if (!clean) return '';
  if (clean.length <= 4) return '•'.repeat(clean.length);
  if (clean.length <= 8) return `${clean.slice(0, 2)}${'•'.repeat(clean.length - 4)}${clean.slice(-2)}`;
  return `${clean.slice(0, 4)}${'•'.repeat(Math.min(10, clean.length - 8))}${clean.slice(-4)}`;
}

const SUPPORTED_LANGUAGES = new Set<SubscriberLanguageCode>(['en', 'hi', 'mr', 'gu', 'ta']);

export function normalizeSubscriberLanguage(raw?: string | null): SubscriberLanguageCode {
  const clean = String(raw || '').trim().toLowerCase() as SubscriberLanguageCode;
  return SUPPORTED_LANGUAGES.has(clean) ? clean : 'en';
}

export const DEFAULT_DISCLAIMER_VERSION = 'v1.0';
export const DEFAULT_DISCLAIMER_TITLE = 'DISCLAIMER – SHARE MARKET TRADING';
export const DEFAULT_DISCLAIMER_SUBTITLE = 'Important Risk Disclosure for Subscribers';
export const DEFAULT_DISCLAIMER_FOOTER = 'TRADE RESPONSIBLY. PROTECT YOUR CAPITAL.';
export const DEFAULT_DISCLAIMER_CHECKBOX_TEXT =
  'I have read, understood, and agree to the Profit Bull Share Market Trading Disclaimer & Risk Disclosure.';

export const DEFAULT_DISCLAIMER_SECTIONS: DisclaimerSection[] = [
  {
    id: 'sec_1',
    number: 1,
    title: 'No Guaranteed Returns',
    content:
      'Share market trading involves market risks. Profit Bull does not guarantee any profit, fixed returns, or successful trades.',
  },
  {
    id: 'sec_2',
    number: 2,
    title: 'Educational and Informational Purpose',
    content:
      'All stock recommendations, trading signals, market analysis, entry prices, stop-loss levels, and target prices are provided strictly for educational and informational purposes.',
  },
  {
    id: 'sec_3',
    number: 3,
    title: 'Investment Risk',
    content:
      'Trading in equity, futures & options (F&O), intraday, and other market instruments involves substantial financial risk. You may lose part or all of your invested capital.',
  },
  {
    id: 'sec_4',
    number: 4,
    title: 'No Financial Advice',
    content:
      'Information provided through this platform should not be considered personalized investment advice. Subscribers should consult a SEBI-registered investment adviser before making investment decisions.',
  },
  {
    id: 'sec_5',
    number: 5,
    title: 'Independent Decisions',
    content:
      'Subscribers are solely responsible for their own trading and investment decisions. Always conduct your own research and assess your risk-taking capacity.',
  },
  {
    id: 'sec_6',
    number: 6,
    title: 'Market Volatility',
    content:
      'Stock prices can change rapidly due to market conditions, news, economic events, and other factors. Actual execution prices and returns may differ from displayed signals.',
  },
  {
    id: 'sec_7',
    number: 7,
    title: 'Limitation of Liability',
    content:
      'Profit Bull, its owners, administrators, employees, and associated persons shall not be responsible for any direct or indirect financial losses arising from the use of information or signals provided on the platform, to the extent permitted by applicable law.',
  },
  {
    id: 'sec_8',
    number: 8,
    title: 'Subscription Charges',
    content:
      'Subscription fees are charges for access to platform features and services. Payment of subscription fees does not guarantee profits or returns.',
  },
  {
    id: 'sec_9',
    number: 9,
    title: 'No Refund Against Trading Losses',
    content:
      'Subscribers cannot claim compensation or refunds for losses incurred through trading activities.',
  },
  {
    id: 'sec_10',
    number: 10,
    title: 'Acceptance of Disclaimer',
    content:
      'By accessing or using the Profit Bull platform, subscribers acknowledge that they have read, understood, and agreed to this disclaimer.',
  },
];

class SubscriptionService {
  private sweepInterval: NodeJS.Timeout | null = null;
  private lastSeenWriteByUser = new Map<string, number>();
  private rotatedTokenGrace = new Map<string, { previousHash: string; expiresAt: number }>();
  private subscriberSessionRestoreInFlight = new Map<string, Promise<boolean>>();
  private subscriberSessionRestoreFailedUntil = new Map<string, number>();

  constructor() {
    getDb();
    this.ensureDefaultInviteLink();
    this.ensureDefaultDisclaimerVersion();
    angelBrokerService.registerSubscriberSessionRestorer((email) =>
      this.ensureSubscriberLiveSession(email)
    );
    const restoreBrokerTimer = setTimeout(() => {
      this.restoreConnectedSubscriberSessionsOnBoot().catch((err) =>
        console.warn('[SubscriptionService] Boot broker session restore error:', err?.message || err)
      );
    }, 4_000);
    restoreBrokerTimer.unref?.();
    const initialSweepTimer = setTimeout(() => {
      this.runExpiryAndNotificationSweep().catch((err) =>
        console.error('[SubscriptionService] Initial sweep error:', err)
      );
    }, 5_000);
    initialSweepTimer.unref?.();
    this.sweepInterval = setInterval(() => {
      this.runExpiryAndNotificationSweep().catch((err) =>
        console.error('[SubscriptionService] Periodic sweep error:', err)
      );
    }, 60_000);
    this.sweepInterval.unref?.();
  }

  private ensureDefaultDisclaimerVersion(): void {
    const db = getDb();
    const existing = db
      .prepare('SELECT id FROM Disclaimer_Versions WHERE is_active = 1 LIMIT 1')
      .get() as { id: string } | undefined;
    if (!existing) {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT OR IGNORE INTO Disclaimer_Versions
         (id, version, title, sections_json, mandatory_checkbox_text, published_by, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'SYSTEM', 1, ?, ?)`
      ).run(
        'disc_v1_0',
        DEFAULT_DISCLAIMER_VERSION,
        DEFAULT_DISCLAIMER_TITLE,
        JSON.stringify(DEFAULT_DISCLAIMER_SECTIONS),
        DEFAULT_DISCLAIMER_CHECKBOX_TEXT,
        nowIso,
        nowIso
      );
    }
  }

  private emitRealtimeEvent(event: Omit<SubscriptionRealtimeEvent, 'timestamp'>): void {
    subscriptionEvents.emit('change', {
      ...event,
      timestamp: new Date().toISOString(),
    } satisfies SubscriptionRealtimeEvent);
  }

  private ensureDefaultInviteLink(): void {
    const db = getDb();
    const existingCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM Subscriber_Invite_Links')
      .get() as { cnt: number } | undefined;
    if (!existingCount || Number(existingCount.cnt || 0) === 0) {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT OR IGNORE INTO Subscriber_Invite_Links
         (id, code, campaign_name, target_plan, target_mobile, welcome_note, is_active, clicks_count, approval_requests_count, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'ALL', NULL, ?, 1, 0, 0, 'SYSTEM', ?, ?)`
      ).run(
        `inv_default_pb`,
        'join-scanner',
        'Target Audience General Access',
        'Welcome to NSE Smart Intraday Scanner. Enter your registered mobile number to verify Admin approval and access your active subscription.',
        nowIso,
        nowIso
      );
    }
  }

  public logAudit(params: {
    actorEmail: string;
    actorRole: string;
    action: string;
    targetEmail?: string | null;
    entityType: string;
    entityId?: string | null;
    details: Record<string, unknown>;
    ipAddress?: string | null;
  }): void {
    const db = getDb();
    db.prepare(
      `INSERT INTO Audit_Logs
       (id, actor_email, actor_role, action, target_email, entity_type, entity_id, details_json, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `audit_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      params.actorEmail,
      params.actorRole,
      params.action,
      params.targetEmail || null,
      params.entityType,
      params.entityId || null,
      JSON.stringify(params.details),
      params.ipAddress || null,
      new Date().toISOString()
    );
  }

  public getPlans(): SubscriptionPlanRecord[] {
    const db = getDb();
    const rows = db
      .prepare('SELECT * FROM Subscription_Plans ORDER BY validity_months ASC')
      .all() as any[];
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      validityMonths: r.validity_months as 1 | 3,
      priceInr: Number(r.price_inr),
      description: r.description,
      isActive: Boolean(r.is_active),
      updatedAt: r.updated_at,
    }));
  }

  public getPlanByCode(code: SubscriptionPlanCode): SubscriptionPlanRecord {
    const plan = this.getPlans().find((p) => p.code === code);
    if (!plan) throw new Error(`Subscription plan ${code} not found.`);
    return plan;
  }

  public async runExpiryAndNotificationSweep(): Promise<void> {
    const db = getDb();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    const activeRows = db
      .prepare(`SELECT * FROM User_Subscriptions WHERE status = 'ACTIVE'`)
      .all() as any[];

    for (const row of activeRows) {
      const expiryMs = new Date(row.expiry_date).getTime();
      if (expiryMs <= now) {
        db.prepare(
          `UPDATE User_Subscriptions SET status = 'EXPIRED', updated_at = ? WHERE id = ?`
        ).run(nowIso, row.id);

        this.logAudit({
          actorEmail: 'SYSTEM',
          actorRole: 'SYSTEM',
          action: 'SUBSCRIPTION_AUTO_EXPIRED',
          targetEmail: row.email,
          entityType: 'User_Subscriptions',
          entityId: row.id,
          details: { planCode: row.plan_code, expiryDate: row.expiry_date },
        });

        this.logSubscriptionActivity({
          mobileNumber: row.mobile_number || row.email,
          subscriptionId: row.id,
          action: 'SUBSCRIPTION_AUTO_EXPIRED',
          previousStatus: 'ACTIVE',
          newStatus: 'EXPIRED',
          planCode: row.plan_code,
          actorEmail: 'SYSTEM',
          actorRole: 'SYSTEM',
          details: { expiryDate: row.expiry_date },
        });

        this.emitRealtimeEvent({
          type: 'SUBSCRIPTION_UPDATED',
          id: row.id,
          email: row.email,
          mobileNumber: row.mobile_number || null,
        });

        await emailService.sendExpiryAlertEmail({
          userId: row.user_id,
          email: row.email,
          subscriptionId: row.id,
          planName: row.plan_name,
          expiryDate: row.expiry_date,
          alertType: 'EXPIRED',
        });
        continue;
      }

      const daysLeft = Math.ceil((expiryMs - now) / (1000 * 60 * 60 * 24));
      if (daysLeft === 1) {
        await emailService.sendExpiryAlertEmail({
          userId: row.user_id,
          email: row.email,
          subscriptionId: row.id,
          planName: row.plan_name,
          expiryDate: row.expiry_date,
          alertType: 'EXPIRING_1D',
        });
      } else if (daysLeft <= 3 && daysLeft > 1) {
        await emailService.sendExpiryAlertEmail({
          userId: row.user_id,
          email: row.email,
          subscriptionId: row.id,
          planName: row.plan_name,
          expiryDate: row.expiry_date,
          alertType: 'EXPIRING_3D',
        });
      } else if (daysLeft <= 7 && daysLeft > 3) {
        await emailService.sendExpiryAlertEmail({
          userId: row.user_id,
          email: row.email,
          subscriptionId: row.id,
          planName: row.plan_name,
          expiryDate: row.expiry_date,
          alertType: 'EXPIRING_7D',
        });
      }
    }
  }

  private syncOverdueSubscriptions(filter?: { email?: string; mobileNumber?: string }): void {
    const db = getDb();
    const nowIso = new Date().toISOString();

    let overdueRows: any[] = [];
    if (filter?.email && filter?.mobileNumber) {
      overdueRows = db
        .prepare(
          `SELECT * FROM User_Subscriptions
           WHERE status = 'ACTIVE' AND expiry_date <= ? AND (email = ? OR mobile_number = ?)`
        )
        .all(nowIso, filter.email, filter.mobileNumber) as any[];
    } else if (filter?.email) {
      overdueRows = db
        .prepare(
          `SELECT * FROM User_Subscriptions
           WHERE status = 'ACTIVE' AND expiry_date <= ? AND email = ?`
        )
        .all(nowIso, filter.email) as any[];
    } else {
      overdueRows = db
        .prepare(
          `SELECT * FROM User_Subscriptions
           WHERE status = 'ACTIVE' AND expiry_date <= ?`
        )
        .all(nowIso) as any[];
    }

    for (const row of overdueRows) {
      const updated = db
        .prepare(
          `UPDATE User_Subscriptions SET status = 'EXPIRED', updated_at = ?
           WHERE id = ? AND status = 'ACTIVE'`
        )
        .run(nowIso, row.id);
      if (!updated.changes) continue;

      this.logAudit({
        actorEmail: 'SYSTEM',
        actorRole: 'SYSTEM',
        action: 'SUBSCRIPTION_AUTO_EXPIRED',
        targetEmail: row.email,
        entityType: 'User_Subscriptions',
        entityId: row.id,
        details: { planCode: row.plan_code, expiryDate: row.expiry_date },
      });

      this.logSubscriptionActivity({
        mobileNumber: row.mobile_number || row.email,
        subscriptionId: row.id,
        action: 'SUBSCRIPTION_AUTO_EXPIRED',
        previousStatus: 'ACTIVE',
        newStatus: 'EXPIRED',
        planCode: row.plan_code,
        actorEmail: 'SYSTEM',
        actorRole: 'SYSTEM',
        details: { expiryDate: row.expiry_date },
      });

      this.syncActiveSubscriberSessionWithPlan({
        email: row.email,
        mobileNumber: row.mobile_number || null,
        expiryIso: row.expiry_date,
        status: 'EXPIRED',
        nowIso,
      });

      this.emitRealtimeEvent({
        type: 'SUBSCRIPTION_UPDATED',
        id: row.id,
        email: row.email,
        mobileNumber: row.mobile_number || null,
      });
    }
  }

  private getMobileLookupVariants(mobileNumber?: string | null): string[] {
    const raw = String(mobileNumber || '').trim();
    if (!raw) return [];
    const variants = new Set<string>([raw]);
    try {
      const normalized = normalizeMobileNumber(raw);
      if (normalized) {
        variants.add(normalized);
        if (normalized.startsWith('+91') && normalized.length === 13) {
          variants.add(normalized.slice(3));
        }
      }
    } catch {
      // Keep raw value only if not a standard phone format
    }
    return Array.from(variants);
  }

  private querySubscriberSubscriptions(email?: string | null, mobileNumber?: string | null): any[] {
    const db = getDb();
    const cleanEmail = email ? normalizeEmail(email) : null;
    const mobileVariants = this.getMobileLookupVariants(mobileNumber);

    if (cleanEmail && mobileVariants.length > 0) {
      const placeholders = mobileVariants.map(() => '?').join(', ');
      return db
        .prepare(
          `SELECT us.*, u.full_name, u.phone
           FROM User_Subscriptions us
           LEFT JOIN Users u ON u.id = us.user_id
           WHERE us.email = ? OR (us.mobile_number IS NOT NULL AND us.mobile_number IN (${placeholders}))
           ORDER BY CASE WHEN us.status = 'ACTIVE' THEN 0 ELSE 1 END, us.expiry_date DESC, us.created_at DESC`
        )
        .all(cleanEmail, ...mobileVariants) as any[];
    }
    if (cleanEmail) {
      return db
        .prepare(
          `SELECT us.*, u.full_name, u.phone
           FROM User_Subscriptions us
           LEFT JOIN Users u ON u.id = us.user_id
           WHERE us.email = ?
           ORDER BY CASE WHEN us.status = 'ACTIVE' THEN 0 ELSE 1 END, us.expiry_date DESC, us.created_at DESC`
        )
        .all(cleanEmail) as any[];
    }
    if (mobileVariants.length > 0) {
      const placeholders = mobileVariants.map(() => '?').join(', ');
      return db
        .prepare(
          `SELECT us.*, u.full_name, u.phone
           FROM User_Subscriptions us
           LEFT JOIN Users u ON u.id = us.user_id
           WHERE us.mobile_number IN (${placeholders})
           ORDER BY CASE WHEN us.status = 'ACTIVE' THEN 0 ELSE 1 END, us.expiry_date DESC, us.created_at DESC`
        )
        .all(...mobileVariants) as any[];
    }
    return [];
  }

  private syncActiveSubscriberSessionWithPlan(params: {
    email?: string | null;
    mobileNumber?: string | null;
    expiryIso: string;
    status: UserSubscriptionStatus;
    nowIso?: string;
  }): void {
    const db = getDb();
    const nowIso = params.nowIso || new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const cleanEmail = params.email ? normalizeEmail(params.email) : null;
    const cleanMobile = params.mobileNumber ? String(params.mobileNumber).trim() : null;
    if (!cleanEmail && !cleanMobile) return;
    if (cleanEmail && this.isAdminEmail(cleanEmail)) return;

    const userRow = (
      cleanEmail && cleanMobile
        ? db
            .prepare(
              `SELECT id, email, phone, active_session_id, active_device_id
               FROM Users
               WHERE email = ? OR (phone IS NOT NULL AND phone = ?)
               LIMIT 1`
            )
            .get(cleanEmail, cleanMobile)
        : cleanEmail
        ? db
            .prepare(
              `SELECT id, email, phone, active_session_id, active_device_id
               FROM Users WHERE email = ? LIMIT 1`
            )
            .get(cleanEmail)
        : db
            .prepare(
              `SELECT id, email, phone, active_session_id, active_device_id
               FROM Users WHERE phone = ? LIMIT 1`
            )
            .get(cleanMobile)
    ) as
      | {
          id: string;
          email: string;
          phone: string | null;
          active_session_id: string | null;
          active_device_id: string | null;
        }
      | undefined;

    if (!userRow) return;

    const expiryMs = Date.parse(params.expiryIso);
    if (params.status === 'ACTIVE' && !Number.isNaN(expiryMs) && expiryMs > nowMs) {
      if (userRow.active_session_id) {
        db.prepare(
          `UPDATE Users
           SET session_expires_at = ?,
               session_terminated_reason = NULL,
               session_terminated_at = NULL,
               updated_at = ?
           WHERE id = ?`
        ).run(params.expiryIso, nowIso, userRow.id);
      }
      return;
    }

    // If subscription is no longer ACTIVE, check whether another active subscription exists before terminating login
    const allSubs = this.querySubscriberSubscriptions(userRow.email, userRow.phone || cleanMobile);
    const remainingActive = allSubs.find(
      (s) => s.status === 'ACTIVE' && new Date(s.expiry_date).getTime() > nowMs
    );

    if (remainingActive) {
      if (userRow.active_session_id) {
        db.prepare(
          `UPDATE Users SET session_expires_at = ?, updated_at = ? WHERE id = ?`
        ).run(remainingActive.expiry_date, nowIso, userRow.id);
      }
      return;
    }

    if (userRow.active_session_id) {
      const terminatedSessionId = userRow.active_session_id;
      db.prepare(
        `UPDATE Users
         SET active_session_id = NULL,
             active_token_hash = NULL,
             session_expires_at = ?,
             session_terminated_reason = 'SUBSCRIPTION_EXPIRED',
             session_terminated_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(params.expiryIso, nowIso, nowIso, userRow.id);

      this.emitRealtimeEvent({
        type: 'SESSION_TERMINATED',
        id: userRow.id,
        email: userRow.email,
        mobileNumber: userRow.phone || cleanMobile,
        terminatedSessionId,
        deviceId: userRow.active_device_id,
        reason: 'SUBSCRIPTION_EXPIRED',
      });
    }
  }

  /**
   * Ensures that once a subscriber has an Admin-approved active unexpired subscription,
   * their Approved_Emails authorization remains APPROVED & active continuously until expiry_date
   * without requiring repeated admin approval. Strictly preserves explicit Admin blocks,
   * rejections, and account disabling (status = BLOCKED / REJECTED or APPROVED with is_active = 0).
   */
  private ensureActiveSubscriptionApprovalRecord(params: {
    email?: string | null;
    mobileNumber?: string | null;
    existingApproved?: ApprovedEmailRecord | null;
    nowMs?: number;
  }): {
    approved: ApprovedEmailRecord | null;
    activeSub: any | null;
    allSubs: any[];
  } {
    const db = getDb();
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cleanEmail = params.email?.trim() ? normalizeEmail(params.email) : null;
    const cleanMobile = params.mobileNumber?.trim()
      ? normalizeMobileNumber(params.mobileNumber)
      : null;

    let approved =
      params.existingApproved !== undefined
        ? params.existingApproved
        : this.getApprovedEmailRecord(cleanMobile || cleanEmail || '');

    const lookupEmail = cleanEmail || approved?.email || null;
    const lookupMobile = cleanMobile || approved?.mobileNumber || null;

    if (lookupEmail || lookupMobile) {
      this.syncOverdueSubscriptions({
        email: lookupEmail || undefined,
        mobileNumber: lookupMobile || undefined,
      });
    }

    const allSubs = this.querySubscriberSubscriptions(lookupEmail, lookupMobile);
    const activeSub =
      allSubs.find((s) => s.status === 'ACTIVE' && new Date(s.expiry_date).getTime() > nowMs) ||
      null;

    // Never override an explicit Admin block, rejection, or account disable
    if (
      approved?.status === 'BLOCKED' ||
      approved?.status === 'REJECTED' ||
      (approved?.status === 'APPROVED' && !approved.isActive)
    ) {
      return { approved, activeSub, allSubs };
    }

    // If an active, unexpired Admin-approved subscription exists, keep login authorization active until expiry
    if (activeSub) {
      const targetEmail = lookupEmail || normalizeEmail(activeSub.email);
      const targetMobile = lookupMobile || activeSub.mobile_number || null;
      const effectiveApprovedAt = activeSub.approval_date || activeSub.start_date || nowIso;

      if (!approved && targetEmail) {
        const apprId = `appr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        db.prepare(
          `INSERT INTO Approved_Emails
           (id, email, mobile_number, full_name, status, is_active, approved_at, added_by, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'APPROVED', 1, ?, 'ACTIVE_SUBSCRIPTION_SYNC', 'Synchronized from active approved subscription', ?, ?)`
        ).run(
          apprId,
          targetEmail,
          targetMobile,
          activeSub.full_name || null,
          effectiveApprovedAt,
          nowIso,
          nowIso
        );
        approved = this.getApprovedEmailRecord(targetMobile || targetEmail);
      } else if (approved && (approved.status !== 'APPROVED' || !approved.isActive)) {
        db.prepare(
          `UPDATE Approved_Emails
           SET status = 'APPROVED',
               is_active = 1,
               approved_at = COALESCE(approved_at, ?),
               mobile_number = COALESCE(mobile_number, ?),
               updated_at = ?
           WHERE id = ?`
        ).run(effectiveApprovedAt, targetMobile, nowIso, approved.id);
        approved = this.getApprovedEmailRecord(targetMobile || approved.email);
      }

      // Mirror active approved status into canonical persistent `subscribers` table
      try {
        const expMs = Date.parse(activeSub.expiry_date);
        const apprMs = Date.parse(effectiveApprovedAt);
        this.upsertPersistentSubscriberRecord({
          userId: String(activeSub.user_id || targetEmail),
          email: targetEmail,
          mobileNumber: targetMobile,
          fullName: activeSub.full_name || approved?.fullName || null,
          planType: planCodeToPersistentPlanType(activeSub.plan_code, activeSub.validity_months),
          status: Number.isFinite(expMs) && expMs > nowMs ? 'approved' : 'expired',
          approvedAtMs: Number.isFinite(apprMs) ? apprMs : nowMs,
          expiresAtMs: Number.isFinite(expMs) ? expMs : null,
        });
      } catch {
        // Non-fatal mirror
      }
    }

    return { approved, activeSub, allSubs };
  }

  private getAdminIdByEmail(email: string): string | null {
    const db = getDb();
    const row = db
      .prepare('SELECT id FROM Admin_Users WHERE email = ?')
      .get(normalizeEmail(email)) as { id: string } | undefined;
    return row?.id || null;
  }

  public logSubscriptionActivity(params: {
    mobileNumber: string;
    requestId?: string | null;
    subscriptionId?: string | null;
    action: string;
    previousStatus?: string | null;
    newStatus?: string | null;
    planCode?: string | null;
    actorId?: string | null;
    actorEmail?: string | null;
    actorRole: string;
    details?: Record<string, unknown>;
    ipAddress?: string | null;
  }): void {
    const db = getDb();
    db.prepare(
      `INSERT INTO Subscription_Activity_Log
       (id, mobile_number, request_id, subscription_id, action, previous_status, new_status, plan_code, actor_id, actor_email, actor_role, details_json, ip_address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `act_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      params.mobileNumber,
      params.requestId || null,
      params.subscriptionId || null,
      params.action,
      params.previousStatus || null,
      params.newStatus || null,
      params.planCode || null,
      params.actorId || null,
      params.actorEmail || null,
      params.actorRole,
      params.details ? JSON.stringify(params.details) : null,
      params.ipAddress || null,
      new Date().toISOString()
    );
  }

  private mapSubscriptionRequestRow(r: any): SubscriptionRequestRecord {
    return {
      id: r.id,
      mobileNumber: r.mobile_number,
      subscriberName: r.subscriber_name || null,
      email: r.email || null,
      status: r.status as SubscriptionRequestStatus,
      selectedPlanCode: (r.selected_plan_code || null) as SubscriptionPlanCode | null,
      selectedPlanName: r.selected_plan_name || null,
      validityMonths:
        r.validity_months === 1 || r.validity_months === 3
          ? (r.validity_months as 1 | 3)
          : null,
      requestedAt: r.requested_at,
      approvalDate: r.approval_date || null,
      startDate: r.start_date || null,
      expiryDate: r.expiry_date || null,
      reviewedByAdminId: r.reviewed_by_admin_id || null,
      reviewedByAdminEmail: r.reviewed_by_admin_email || null,
      rejectionReason: r.rejection_reason || null,
      notes: r.notes || null,
      subscriptionId: r.subscription_id || null,
      approvalPopupAcknowledged: Boolean(r.approval_popup_acknowledged),
      approvalPopupAcknowledgedAt: r.approval_popup_acknowledged_at || null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private mapActivityLogRow(r: any): SubscriptionActivityLogRecord {
    return {
      id: r.id,
      mobileNumber: r.mobile_number,
      requestId: r.request_id || null,
      subscriptionId: r.subscription_id || null,
      action: r.action,
      previousStatus: r.previous_status || null,
      newStatus: r.new_status || null,
      planCode: r.plan_code || null,
      actorId: r.actor_id || null,
      actorEmail: r.actor_email || null,
      actorRole: r.actor_role,
      detailsJson: r.details_json || null,
      ipAddress: r.ip_address || null,
      createdAt: r.created_at,
    };
  }

  private getPendingApprovalPopupForMobile(
    mobileNumber: string | null | undefined
  ): SubscriberApprovalPopupData | null {
    if (!mobileNumber) return null;
    const db = getDb();
    const nowIso = new Date().toISOString();

    const reqRow = db
      .prepare(
        `SELECT * FROM Subscription_Requests
         WHERE mobile_number = ? AND status = 'APPROVED' AND approval_popup_acknowledged = 0
         ORDER BY approval_date DESC, updated_at DESC
         LIMIT 1`
      )
      .get(mobileNumber) as any;

    if (!reqRow) return null;

    const activeSub = reqRow.subscription_id
      ? (db
          .prepare(
            `SELECT * FROM User_Subscriptions
             WHERE id = ? AND status = 'ACTIVE' AND expiry_date > ?
             LIMIT 1`
          )
          .get(reqRow.subscription_id, nowIso) as any)
      : (db
          .prepare(
            `SELECT * FROM User_Subscriptions
             WHERE mobile_number = ? AND status = 'ACTIVE' AND expiry_date > ?
             ORDER BY created_at DESC
             LIMIT 1`
          )
          .get(mobileNumber, nowIso) as any);

    if (!activeSub) return null;

    const planCode: SubscriptionPlanCode =
      (reqRow.selected_plan_code || activeSub.plan_code) === 'QUARTERLY'
        ? 'QUARTERLY'
        : 'MONTHLY';

    return {
      requestId: reqRow.id,
      subscriptionId: activeSub.id,
      mobileNumber: reqRow.mobile_number,
      planCode,
      planLabel: planCode === 'QUARTERLY' ? '3 Months' : '1 Month',
      planName: reqRow.selected_plan_name || activeSub.plan_name,
      startDate: reqRow.start_date || activeSub.start_date,
      expiryDate: reqRow.expiry_date || activeSub.expiry_date,
      approvalDate: reqRow.approval_date || reqRow.updated_at,
      status: 'Active',
    };
  }

  private mapSubscriptionRow(r: any): UserSubscriptionRecord {
    return {
      id: r.id,
      userId: r.user_id,
      email: r.email,
      mobileNumber: r.mobile_number || r.phone || null,
      fullName: r.full_name || undefined,
      planId: r.plan_id,
      planCode: r.plan_code,
      planName: r.plan_name,
      validityMonths: r.validity_months as 1 | 3,
      status: r.status,
      startDate: r.start_date,
      expiryDate: r.expiry_date,
      daysRemaining: r.status === 'ACTIVE' ? computeDaysRemaining(r.expiry_date) : 0,
      paymentId: r.payment_id || null,
      transactionId: r.transaction_id || null,
      amountPaid: Number(r.amount_paid || 0),
      createdBy: r.created_by,
      approvedByAdminId: r.approved_by_admin_id || null,
      approvalDate: r.approval_date || null,
      notes: r.notes || null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private mapPaymentRow(r: any): PaymentRecord {
    return {
      id: r.id,
      userId: r.user_id,
      email: r.email,
      planId: r.plan_id,
      planCode: r.plan_code,
      amountInr: Number(r.amount_inr),
      currency: r.currency,
      gateway: r.gateway,
      paymentLink: r.payment_link,
      razorpayOrderId: r.razorpay_order_id || null,
      razorpayPaymentId: r.razorpay_payment_id || null,
      transactionId: r.transaction_id || null,
      invoiceNumber: r.invoice_number,
      status: r.status,
      failureReason: r.failure_reason || null,
      createdAt: r.created_at,
      verifiedAt: r.verified_at || null,
    };
  }

  private mapApprovedRow(row: any): ApprovedEmailRecord {
    return {
      id: row.id,
      email: row.email,
      mobileNumber: row.mobile_number || null,
      fullName: row.full_name || null,
      status: row.status,
      isActive:
        row.is_active === undefined || row.is_active === null
          ? row.status !== 'BLOCKED' && row.status !== 'REJECTED'
          : Boolean(row.is_active),
      approvedAt: row.approved_at || (row.status === 'APPROVED' ? row.updated_at : null),
      addedBy: row.added_by,
      notes: row.notes || null,
      hasPassword: Boolean(row.password_hash && String(row.password_hash).trim().length > 0),
      passwordUpdatedAt: row.password_updated_at || null,
      autoTradingEnabled:
        row.auto_trading_enabled === undefined || row.auto_trading_enabled === null
          ? true
          : Boolean(row.auto_trading_enabled),
      autoTradingUpdatedAt: row.auto_trading_updated_at || null,
      autoTradingUpdatedBy: row.auto_trading_updated_by || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public getApprovedEmailRecord(emailOrMobile: string): ApprovedEmailRecord | null {
    const db = getDb();
    const raw = String(emailOrMobile || '').trim();
    if (!raw) return null;

    if (raw.includes('@')) {
      const row = db
        .prepare('SELECT * FROM Approved_Emails WHERE email = ?')
        .get(normalizeEmail(raw)) as any;
      return row ? this.mapApprovedRow(row) : null;
    }

    const mobile = normalizeMobileNumber(raw);
    const mobileVariants = this.getMobileLookupVariants(mobile);
    const placeholders = mobileVariants.map(() => '?').join(', ');
    const row = db
      .prepare(
        `SELECT * FROM Approved_Emails
         WHERE mobile_number IN (${placeholders}) OR email = ?
         ORDER BY CASE
           WHEN status = 'BLOCKED' THEN 0
           WHEN status = 'APPROVED' AND is_active = 1 THEN 1
           WHEN status = 'APPROVED' THEN 2
           ELSE 3
         END, updated_at DESC
         LIMIT 1`
      )
      .get(...mobileVariants, syntheticEmailForMobile(mobile)) as any;
    return row ? this.mapApprovedRow(row) : null;
  }

  public isAdminEmail(email: string): boolean {
    const db = getDb();
    const row = db
      .prepare('SELECT id, is_active FROM Admin_Users WHERE email = ?')
      .get(normalizeEmail(email)) as { id: string; is_active: number } | undefined;
    return Boolean(row && row.is_active === 1);
  }

  private ensureUserRecord(
    email: string,
    fullName?: string,
    mobileNumber?: string | null
  ): {
    id: string;
    email: string;
    fullName: string;
    mobileNumber: string | null;
    activeSessionId: string | null;
  } {
    const db = getDb();
    const cleanEmail = normalizeEmail(email);
    const approved = this.getApprovedEmailRecord(cleanEmail);
    const resolvedMobile = mobileNumber || approved?.mobileNumber || null;
    const existing = db.prepare('SELECT * FROM Users WHERE email = ?').get(cleanEmail) as any;

    if (existing) {
      if (resolvedMobile && existing.phone !== resolvedMobile) {
        db.prepare('UPDATE Users SET phone = ?, updated_at = ? WHERE id = ?').run(
          resolvedMobile,
          new Date().toISOString(),
          existing.id
        );
      }
      return {
        id: existing.id,
        email: existing.email,
        fullName: existing.full_name,
        mobileNumber: resolvedMobile || existing.phone || null,
        activeSessionId: existing.active_session_id || null,
      };
    }

    const now = new Date().toISOString();
    const id = `usr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const resolvedName =
      fullName?.trim() ||
      approved?.fullName ||
      (isSyntheticMobileEmail(cleanEmail)
        ? resolvedMobile || 'Subscriber'
        : cleanEmail.split('@')[0].replace(/[._-]+/g, ' '));

    db.prepare(
      `INSERT INTO Users (id, email, full_name, phone, email_verified, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`
    ).run(id, cleanEmail, resolvedName, resolvedMobile, now, now);

    return {
      id,
      email: cleanEmail,
      fullName: resolvedName,
      mobileNumber: resolvedMobile,
      activeSessionId: null,
    };
  }

  private resolveAuthTarget(input: {
    email?: string;
    mobileNumber?: string;
    identifier?: string;
  }): {
    mode: 'MOBILE' | 'EMAIL';
    normalizedMobile: string | null;
    normalizedEmail: string | null;
    approved: ApprovedEmailRecord | null;
    canonicalEmail: string | null;
    isAdmin: boolean;
  } {
    const rawMobile = String(input.mobileNumber || '').trim();
    const rawEmail = String(input.email || '').trim();
    const rawIdentifier = String(input.identifier || '').trim();

    if (rawMobile) {
      const mobile = normalizeMobileNumber(rawMobile);
      const approved = this.getApprovedEmailRecord(mobile);
      return {
        mode: 'MOBILE',
        normalizedMobile: mobile,
        normalizedEmail: approved?.email || null,
        approved,
        canonicalEmail: approved?.email || null,
        isAdmin: approved ? this.isAdminEmail(approved.email) : false,
      };
    }

    const target = rawEmail || rawIdentifier;
    if (target.includes('@')) {
      const cleanEmail = normalizeEmail(target);
      const approved = this.getApprovedEmailRecord(cleanEmail);
      const isAdmin = this.isAdminEmail(cleanEmail);
      return {
        mode: 'EMAIL',
        normalizedMobile: approved?.mobileNumber || null,
        normalizedEmail: cleanEmail,
        approved,
        canonicalEmail: approved?.email || (isAdmin ? cleanEmail : null),
        isAdmin,
      };
    }

    const mobile = normalizeMobileNumber(target);
    const approved = this.getApprovedEmailRecord(mobile);
    return {
      mode: 'MOBILE',
      normalizedMobile: mobile,
      normalizedEmail: approved?.email || null,
      approved,
      canonicalEmail: approved?.email || null,
      isAdmin: approved ? this.isAdminEmail(approved.email) : false,
    };
  }

  // Strict Admin-Controlled Single-Device Subscriber Login (Email or Mobile + Mandatory Password)
  // Strictly requires:
  // 1) Registered Email or 10-digit Mobile Number AND non-empty Password
  // 2) Server-side password hash verification against Firestore `subscribers` document
  // 3) Admin-approved APPROVED & ACTIVE status + Active unexpired subscription
  // Never allows passwordless/auto-login; terminates any prior active device session immediately.
  public async loginSubscriberByMobile(params: {
    email?: string;
    mobileNumber?: string;
    identifier?: string;
    password?: string;
    fullName?: string;
    inviteCode?: string;
    deviceId?: string;
    deviceLabel?: string;
    preferredLanguage?: string;
    ipAddress?: string;
  }): Promise<{
    token: string;
    session: SubscriptionSessionResponse;
    previousDeviceTerminated?: boolean;
  }> {
    const rawIdentifier = String(params.identifier || '').trim();
    const rawEmail = String(params.email || '').trim();
    const rawMobile = String(params.mobileNumber || '').trim();
    const rawInput = rawIdentifier || rawEmail || rawMobile;

    if (!rawInput) {
      const err: any = new Error('Please enter your registered Email or 10-digit Mobile Number.');
      err.statusCode = 400;
      err.errorCode = 'IDENTIFIER_REQUIRED';
      throw err;
    }

    const rawPassword = typeof params.password === 'string' ? params.password : '';
    if (!rawPassword.trim()) {
      const err: any = new Error('Please enter a valid password.');
      err.statusCode = 401;
      err.errorCode = 'PASSWORD_REQUIRED';
      throw err;
    }

    const isEmailMode = rawInput.includes('@');
    let cleanEmailInput: string | null = null;
    let mobileInput: string | null = null;

    if (isEmailMode) {
      cleanEmailInput = normalizeEmail(rawInput);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmailInput)) {
        const err: any = new Error('Please enter a valid registered Email or 10-digit Mobile Number.');
        err.statusCode = 400;
        err.errorCode = 'INVALID_IDENTIFIER';
        throw err;
      }
      if (this.isAdminEmail(cleanEmailInput)) {
        const err: any = new Error(
          'Please use the dedicated Admin Login page to access the Admin Console.'
        );
        err.statusCode = 403;
        err.errorCode = 'ADMIN_USE_DEDICATED_LOGIN';
        throw err;
      }
    } else {
      try {
        mobileInput = normalizeMobileNumber(rawInput);
      } catch {
        const err: any = new Error('Please enter a valid registered Email or 10-digit Mobile Number.');
        err.statusCode = 400;
        err.errorCode = 'INVALID_IDENTIFIER';
        throw err;
      }
    }

    const db = getDb();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cleanInviteCode = String(params.inviteCode || '').trim().toLowerCase();
    if (cleanInviteCode) {
      db.prepare(
        `UPDATE Subscriber_Invite_Links
         SET approval_requests_count = approval_requests_count + 1, updated_at = ?
         WHERE code = ? AND is_active = 1`
      ).run(nowIso, cleanInviteCode);
    }

    const initialApproved = this.getApprovedEmailRecord(
      isEmailMode ? cleanEmailInput! : mobileInput!
    );

    if (initialApproved && this.isAdminEmail(initialApproved.email)) {
      const err: any = new Error(
        'Please use the dedicated Admin Login page to access the Admin Console.'
      );
      err.statusCode = 403;
      err.errorCode = 'ADMIN_USE_DEDICATED_LOGIN';
      throw err;
    }

    const syncedAuth = this.ensureActiveSubscriptionApprovalRecord({
      email: isEmailMode ? cleanEmailInput : initialApproved?.email || null,
      mobileNumber: !isEmailMode ? mobileInput : initialApproved?.mobileNumber || null,
      existingApproved: initialApproved,
      nowMs,
    });
    const approved = syncedAuth.approved;
    const resolvedMobile = mobileInput || approved?.mobileNumber || null;

    if (!approved) {
      const pendingReq = resolvedMobile
        ? (db
            .prepare(
              `SELECT id, requested_at FROM Subscription_Requests
               WHERE mobile_number = ? AND status = 'PENDING'
               ORDER BY requested_at DESC LIMIT 1`
            )
            .get(resolvedMobile) as { id: string; requested_at: string } | undefined)
        : undefined;

      if (pendingReq) {
        this.logAudit({
          actorEmail: cleanEmailInput || resolvedMobile || rawInput,
          actorRole: 'GUEST',
          action: 'SUBSCRIBER_LOGIN_BLOCKED_PENDING',
          targetEmail: cleanEmailInput || resolvedMobile || rawInput,
          entityType: 'Subscription_Requests',
          entityId: pendingReq.id,
          details: {
            mobileNumber: resolvedMobile,
            status: 'PENDING',
          },
          ipAddress: params.ipAddress,
        });

        const err: any = new Error(SUBSCRIPTION_REQUEST_CONFIRMATION_MSG);
        err.statusCode = 403;
        err.errorCode = 'PENDING_APPROVAL';
        err.approvalStatus = 'PENDING';
        err.isActive = false;
        err.mobileNumber = resolvedMobile;
        throw err;
      }

      this.logAudit({
        actorEmail: cleanEmailInput || resolvedMobile || rawInput,
        actorRole: 'GUEST',
        action: 'SUBSCRIBER_LOGIN_INVALID_CREDENTIALS',
        targetEmail: cleanEmailInput || resolvedMobile || rawInput,
        entityType: 'Approved_Emails',
        entityId: null,
        details: {
          mobileNumber: resolvedMobile,
          reason: 'Subscriber record not found',
        },
        ipAddress: params.ipAddress,
      });

      const err: any = new Error('Invalid credentials.');
      err.statusCode = 401;
      err.errorCode = 'INVALID_CREDENTIALS';
      throw err;
    }

    if (this.isAdminEmail(approved.email)) {
      const err: any = new Error(
        'Please use the dedicated Admin Login page to access the Admin Console.'
      );
      err.statusCode = 403;
      err.errorCode = 'ADMIN_USE_DEDICATED_LOGIN';
      throw err;
    }

    // Strict server-side Firestore password hash check BEFORE any session issuance or account details
    const firestorePasswordRecord = await readSubscriberPasswordHashFromFirestore(
      approved.id,
      approved.email
    );

    if (!firestorePasswordRecord.passwordHash) {
      this.logAudit({
        actorEmail: approved.email,
        actorRole: 'GUEST',
        action: 'SUBSCRIBER_LOGIN_BLOCKED_NO_PASSWORD',
        targetEmail: approved.email,
        entityType: 'Approved_Emails',
        entityId: approved.id,
        details: {
          mobileNumber: resolvedMobile,
          reason: 'Password not set in Firestore',
        },
        ipAddress: params.ipAddress,
      });

      const err: any = new Error(
        'Password not set. Please contact Admin to set your password.'
      );
      err.statusCode = 401;
      err.errorCode = 'PASSWORD_NOT_SET';
      throw err;
    }

    const passwordMatches = verifySubscriberPassword(
      rawPassword,
      firestorePasswordRecord.passwordHash
    );
    if (!passwordMatches) {
      this.logAudit({
        actorEmail: approved.email,
        actorRole: 'GUEST',
        action: 'SUBSCRIBER_LOGIN_INVALID_PASSWORD',
        targetEmail: approved.email,
        entityType: 'Approved_Emails',
        entityId: approved.id,
        details: {
          mobileNumber: resolvedMobile,
          reason: 'Password hash mismatch',
        },
        ipAddress: params.ipAddress,
      });

      const err: any = new Error('Invalid credentials.');
      err.statusCode = 401;
      err.errorCode = 'INVALID_CREDENTIALS';
      throw err;
    }

    // Keep local SQLite cache synced with verified Firestore password hash
    db.prepare(
      `UPDATE Approved_Emails
       SET password_hash = ?,
           password_updated_at = COALESCE(?, password_updated_at)
       WHERE id = ?`
    ).run(
      firestorePasswordRecord.passwordHash,
      firestorePasswordRecord.passwordUpdatedAt,
      approved.id
    );

    // Unregistered, pending, rejected, or inactive subscribers CANNOT access the dashboard
    if (approved.status !== 'APPROVED' || !approved.isActive) {
      const pendingReq = resolvedMobile
        ? (db
            .prepare(
              `SELECT id, requested_at FROM Subscription_Requests
               WHERE mobile_number = ? AND status = 'PENDING'
               ORDER BY requested_at DESC LIMIT 1`
            )
            .get(resolvedMobile) as { id: string; requested_at: string } | undefined)
        : undefined;

      const latestRejectedReq =
        !pendingReq && resolvedMobile
          ? (db
              .prepare(
                `SELECT id, rejection_reason FROM Subscription_Requests
                 WHERE mobile_number = ? AND status = 'REJECTED'
                 ORDER BY requested_at DESC LIMIT 1`
              )
              .get(resolvedMobile) as { id: string; rejection_reason: string | null } | undefined)
          : undefined;

      const isPending = Boolean(pendingReq) || approved.status === 'PENDING';

      this.logAudit({
        actorEmail: approved.email,
        actorRole: 'GUEST',
        action:
          approved.status === 'BLOCKED'
            ? 'SUBSCRIBER_LOGIN_BLOCKED'
            : isPending
            ? 'SUBSCRIBER_LOGIN_BLOCKED_PENDING'
            : 'SUBSCRIBER_LOGIN_BLOCKED_UNAPPROVED',
        targetEmail: approved.email,
        entityType: 'Approved_Emails',
        entityId: approved.id || pendingReq?.id || null,
        details: {
          mobileNumber: resolvedMobile,
          registered: true,
          status: isPending ? 'PENDING' : approved.status,
          isActive: approved.isActive,
        },
        ipAddress: params.ipAddress,
      });

      const message = isPending
        ? SUBSCRIPTION_REQUEST_CONFIRMATION_MSG
        : latestRejectedReq && approved.status === 'REJECTED'
        ? latestRejectedReq.rejection_reason
          ? `Subscription request rejected: ${latestRejectedReq.rejection_reason}`
          : 'Your subscription request was rejected. Please submit a new request or contact the Administrator.'
        : UNAUTHORIZED_MOBILE_MSG;

      const err: any = new Error(message);
      err.statusCode = 403;
      err.errorCode = isPending
        ? 'PENDING_APPROVAL'
        : approved.status === 'BLOCKED'
        ? 'MOBILE_BLOCKED'
        : approved.status === 'REJECTED'
        ? 'REQUEST_REJECTED'
        : !approved.isActive
        ? 'MOBILE_INACTIVE'
        : 'MOBILE_NOT_APPROVED';
      err.approvalStatus = isPending ? 'PENDING' : approved.status;
      err.isActive = approved.isActive;
      err.mobileNumber = resolvedMobile;
      throw err;
    }

    const subRows =
      syncedAuth.allSubs.length > 0
        ? syncedAuth.allSubs
        : this.querySubscriberSubscriptions(approved.email, resolvedMobile);

    const activeSub =
      syncedAuth.activeSub ||
      subRows.find((s) => s.status === 'ACTIVE' && new Date(s.expiry_date).getTime() > nowMs);
    const latestSub = subRows[0] || null;

    if (!activeSub) {
      const pendingRenewalReq = resolvedMobile
        ? (db
            .prepare(
              `SELECT id, requested_at FROM Subscription_Requests
               WHERE mobile_number = ? AND status = 'PENDING'
               ORDER BY requested_at DESC LIMIT 1`
            )
            .get(resolvedMobile) as { id: string; requested_at: string } | undefined)
        : undefined;

      if (pendingRenewalReq) {
        this.logAudit({
          actorEmail: approved.email,
          actorRole: 'GUEST',
          action: 'SUBSCRIBER_LOGIN_BLOCKED_PENDING_RENEWAL',
          targetEmail: approved.email,
          entityType: 'Subscription_Requests',
          entityId: pendingRenewalReq.id,
          details: {
            mobileNumber: resolvedMobile,
            latestSubscriptionStatus: latestSub?.status || 'NONE',
          },
          ipAddress: params.ipAddress,
        });

        const err: any = new Error(SUBSCRIPTION_REQUEST_CONFIRMATION_MSG);
        err.statusCode = 403;
        err.errorCode = 'PENDING_APPROVAL';
        err.approvalStatus = 'PENDING';
        err.isActive = true;
        err.subscriptionStatus = latestSub?.status || 'NONE';
        err.mobileNumber = resolvedMobile;
        throw err;
      }

      const isDeactivated =
        latestSub &&
        (latestSub.status === 'SUSPENDED' ||
          latestSub.status === 'DEACTIVATED' ||
          latestSub.status === 'CANCELLED');

      this.logAudit({
        actorEmail: approved.email,
        actorRole: 'GUEST',
        action: 'SUBSCRIBER_LOGIN_BLOCKED_SUBSCRIPTION',
        targetEmail: approved.email,
        entityType: 'User_Subscriptions',
        entityId: latestSub?.id || null,
        details: {
          mobileNumber: resolvedMobile,
          latestSubscriptionStatus: latestSub?.status || 'NONE',
          expiryDate: latestSub?.expiry_date || null,
        },
        ipAddress: params.ipAddress,
      });

      const err: any = new Error(
        isDeactivated
          ? 'Your subscription has been deactivated by the Administrator. Please contact Admin.'
          : EXPIRED_SUBSCRIPTION_MSG
      );
      err.statusCode = 403;
      err.errorCode = isDeactivated
        ? 'SUBSCRIPTION_DEACTIVATED'
        : latestSub
        ? 'SUBSCRIPTION_EXPIRED'
        : 'SUBSCRIPTION_REQUIRED';
      err.approvalStatus = approved.status;
      err.isActive = true;
      err.subscriptionStatus = latestSub?.status || 'NONE';
      err.mobileNumber = resolvedMobile;
      throw err;
    }

    // Approved + Active + Password Verified + Active Subscription -> Enforce One-Subscriber One-Device One-Active-Session
    const user = this.ensureUserRecord(
      approved.email,
      params.fullName?.trim() || approved.fullName || undefined,
      resolvedMobile
    );

    const existingUserRow = db
      .prepare(
        `SELECT active_session_id, active_device_id, active_device_label, session_expires_at
         FROM Users WHERE id = ?`
      )
      .get(user.id) as
      | {
          active_session_id: string | null;
          active_device_id: string | null;
          active_device_label: string | null;
          session_expires_at: string | null;
        }
      | undefined;

    const rawDeviceId = String(params.deviceId || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 64);
    const deviceId = rawDeviceId.length >= 6 ? rawDeviceId : `dev_${crypto.randomBytes(8).toString('hex')}`;
    const deviceLabel =
      String(params.deviceLabel || '').trim().slice(0, 80) || 'Web / Mobile Browser';
    const sessionId = `sess_${crypto.randomBytes(16).toString('hex')}`;
    const planExpiryMs = new Date(activeSub.expiry_date).getTime();
    const sessionTtlSeconds =
      !Number.isNaN(planExpiryMs) && planExpiryMs > nowMs
        ? Math.max(60, Math.floor((planExpiryMs - nowMs) / 1000))
        : SUBSCRIBER_SESSION_TTL_SECONDS;
    const sessionExpiresIso =
      !Number.isNaN(planExpiryMs) && planExpiryMs > nowMs
        ? activeSub.expiry_date
        : new Date(nowMs + SUBSCRIBER_SESSION_TTL_SECONDS * 1000).toISOString();
    const resolvedName =
      approved.fullName || user.fullName || params.fullName?.trim() || resolvedMobile || approved.email;
    const role: 'ADMIN' | 'SUBSCRIBER' = 'SUBSCRIBER';

    const previousSessionId = existingUserRow?.active_session_id || null;
    const previousDeviceId = existingUserRow?.active_device_id || null;
    const previousDeviceLabel = existingUserRow?.active_device_label || null;
    const hadPreviousActiveSession = Boolean(
      previousSessionId &&
        (!existingUserRow?.session_expires_at ||
          new Date(existingUserRow.session_expires_at).getTime() > nowMs)
    );

    const token = signAuthToken(
      {
        uid: user.id,
        email: approved.email,
        role,
        sessionId,
        deviceId,
      },
      sessionTtlSeconds
    );
    const tokenHash = hashAuthToken(token);

    const incomingLangRaw = String(params.preferredLanguage || '').trim().toLowerCase() as SubscriberLanguageCode;
    const resolvedIncomingLang = SUPPORTED_LANGUAGES.has(incomingLangRaw) ? incomingLangRaw : null;

    db.prepare(
      `UPDATE Users
       SET email_verified = 1,
           full_name = ?,
           phone = COALESCE(?, phone),
           preferred_language = COALESCE(?, preferred_language),
           active_session_id = ?,
           active_device_id = ?,
           active_device_label = ?,
           active_token_hash = ?,
           device_fingerprint = ?,
           session_started_at = ?,
           session_expires_at = ?,
           session_terminated_reason = NULL,
           session_terminated_at = NULL,
           last_login_at = ?,
           last_seen_at = ?,
           last_login_ip = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      resolvedName,
      resolvedMobile,
      resolvedIncomingLang,
      sessionId,
      deviceId,
      deviceLabel,
      tokenHash,
      `${deviceId}|${deviceLabel}`,
      nowIso,
      sessionExpiresIso,
      nowIso,
      nowIso,
      params.ipAddress || null,
      nowIso,
      user.id
    );

    if (previousSessionId) {
      this.logAudit({
        actorEmail: approved.email,
        actorRole: role,
        action: 'PREVIOUS_DEVICE_SESSION_TERMINATED',
        targetEmail: approved.email,
        entityType: 'Users',
        entityId: user.id,
        details: {
          mobileNumber: resolvedMobile,
          reason: 'REPLACED_BY_NEW_DEVICE',
          terminatedSessionId: previousSessionId,
          previousDeviceId,
          previousDeviceLabel,
          newSessionId: sessionId,
          newDeviceId: deviceId,
          newDeviceLabel: deviceLabel,
        },
        ipAddress: params.ipAddress,
      });

      this.emitRealtimeEvent({
        type: 'SESSION_TERMINATED',
        id: user.id,
        email: approved.email,
        mobileNumber: resolvedMobile,
        terminatedSessionId: previousSessionId,
        newSessionId: sessionId,
        deviceId: previousDeviceId,
        reason: 'REPLACED_BY_NEW_DEVICE',
      });
    }

    this.logAudit({
      actorEmail: approved.email,
      actorRole: role,
      action: 'SUBSCRIBER_PASSWORD_LOGIN',
      targetEmail: approved.email,
      entityType: 'Users',
      entityId: user.id,
      details: {
        sessionId,
        deviceId,
        deviceLabel,
        mobileNumber: resolvedMobile,
        loginMode: isEmailMode ? 'EMAIL' : 'MOBILE',
        replacedPreviousSession: hadPreviousActiveSession,
        subscriptionId: activeSub.id,
        planCode: activeSub.plan_code,
        expiryDate: activeSub.expiry_date,
      },
      ipAddress: params.ipAddress,
    });

    this.emitRealtimeEvent({
      type: 'SESSION_STARTED',
      id: user.id,
      email: approved.email,
      mobileNumber: resolvedMobile,
      newSessionId: sessionId,
      deviceId,
    });

    return {
      token,
      session: this.buildSessionResponse(approved.email, role),
      previousDeviceTerminated: hadPreviousActiveSession,
    };
  }

  // Admin Set or Reset Subscriber Password (strictly stored as salted scrypt hash in Firestore + SQLite cache)
  public async setSubscriberPasswordByAdmin(params: {
    actorEmail: string;
    approvedId: string;
    password: string;
    ipAddress?: string;
  }): Promise<ApprovedEmailRecord> {
    const rawPassword = typeof params.password === 'string' ? params.password : '';
    if (rawPassword.trim().length < 6) {
      const err: any = new Error('Password must be at least 6 characters long.');
      err.statusCode = 400;
      err.errorCode = 'WEAK_PASSWORD';
      throw err;
    }
    if (rawPassword.length > 128) {
      const err: any = new Error('Password must be 128 characters or fewer.');
      err.statusCode = 400;
      err.errorCode = 'PASSWORD_TOO_LONG';
      throw err;
    }

    const db = getDb();
    const targetId = String(params.approvedId || '').trim();
    const row = db
      .prepare('SELECT * FROM Approved_Emails WHERE id = ? LIMIT 1')
      .get(targetId) as any;

    if (!row) {
      const err: any = new Error('Subscriber record not found.');
      err.statusCode = 404;
      err.errorCode = 'SUBSCRIBER_NOT_FOUND';
      throw err;
    }

    if (normalizeEmail(row.email) === DEFAULT_ADMIN_EMAIL || this.isAdminEmail(row.email)) {
      const err: any = new Error(
        'Admin credentials cannot be modified through subscriber password management.'
      );
      err.statusCode = 403;
      err.errorCode = 'ADMIN_PROTECTED';
      throw err;
    }

    const nowIso = new Date().toISOString();
    const passwordHash = hashSubscriberPassword(rawPassword);

    // Persist hash directly to Firestore first so Firestore remains authoritative
    const docPayload = this.buildFirestoreSubscriberDoc(row.id);
    if (docPayload) {
      await upsertSubscriberInFirestore({
        ...docPayload,
        passwordHash,
        passwordUpdatedAt: nowIso,
        updatedAt: nowIso,
      });
    } else {
      await setSubscriberPasswordHashInFirestore({
        id: row.id,
        passwordHash,
        passwordUpdatedAt: nowIso,
      });
    }

    db.prepare(
      `UPDATE Approved_Emails
       SET password_hash = ?,
           password_updated_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(passwordHash, nowIso, nowIso, row.id);

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_SET_SUBSCRIBER_PASSWORD',
      targetEmail: row.email,
      entityType: 'Approved_Emails',
      entityId: row.id,
      details: {
        mobileNumber: row.mobile_number || null,
        passwordUpdatedAt: nowIso,
      },
      ipAddress: params.ipAddress,
    });

    const updated = db
      .prepare('SELECT * FROM Approved_Emails WHERE id = ? LIMIT 1')
      .get(row.id) as any;
    return this.mapApprovedRow(updated);
  }

  /**
   * Admin-only update of a subscriber's Auto-Trading permission.
   * Persists to SQLite Approved_Emails, resolves subscriberId, and syncs both
   * `subscribers/{approvedId}` and `subscriber_execution_state/{subscriberId}` in Firestore.
   */
  public async setSubscriberAutoTradingByAdmin(params: {
    actorEmail: string;
    approvedId: string;
    enabled: boolean;
    globalAutoTradingEnabled: boolean;
    executionMode: 'PAPER' | 'LIVE';
    ipAddress?: string;
  }): Promise<{
    record: ApprovedEmailRecord;
    subscriberId: string | null;
    firestoreSynced: boolean;
    firestoreError?: string;
  }> {
    const db = getDb();
    const targetId = String(params.approvedId || '').trim();
    const row = db
      .prepare('SELECT * FROM Approved_Emails WHERE id = ? LIMIT 1')
      .get(targetId) as any;

    if (!row) {
      const err: any = new Error('Subscriber record not found.');
      err.statusCode = 404;
      err.errorCode = 'SUBSCRIBER_NOT_FOUND';
      throw err;
    }

    if (normalizeEmail(row.email) === DEFAULT_ADMIN_EMAIL || this.isAdminEmail(row.email)) {
      const err: any = new Error(
        'Admin account auto-trading is controlled via Global Settings, not subscriber rows.'
      );
      err.statusCode = 403;
      err.errorCode = 'ADMIN_PROTECTED';
      throw err;
    }

    const nowIso = new Date().toISOString();
    const enabledInt = params.enabled ? 1 : 0;

    db.prepare(
      `UPDATE Approved_Emails
       SET auto_trading_enabled = ?,
           auto_trading_updated_at = ?,
           auto_trading_updated_by = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(enabledInt, nowIso, params.actorEmail, nowIso, row.id);

    const userRow = db
      .prepare(
        `SELECT id FROM Users
         WHERE LOWER(email) = LOWER(?) OR (phone IS NOT NULL AND phone = ?)
         LIMIT 1`
      )
      .get(row.email, row.mobile_number || '__NONE__') as { id?: string } | undefined;
    const resolvedSubscriberId = userRow?.id || null;

    let firestoreSynced = false;
    let firestoreError: string | undefined;
    try {
      const docPayload = this.buildFirestoreSubscriberDoc(row.id);
      if (docPayload) {
        await upsertSubscriberInFirestore({
          ...docPayload,
          autoTradingEnabled: Boolean(params.enabled),
          autoTradingUpdatedAt: nowIso,
          autoTradingUpdatedBy: params.actorEmail,
          updatedAt: nowIso,
        });
      }
      const brokerRow = db
        .prepare('SELECT client_code FROM Subscriber_Broker_APIs WHERE LOWER(email) = LOWER(?) LIMIT 1')
        .get(row.email) as { client_code?: string | null } | undefined;
      const clientCodeId = brokerRow?.client_code
        ? String(brokerRow.client_code).trim().toUpperCase()
        : null;
      const targetDocIds = Array.from(
        new Set(
          [resolvedSubscriberId, row.id, clientCodeId].filter(
            (v): v is string => Boolean(v && v.trim())
          )
        )
      );
      for (const docId of targetDocIds) {
        await upsertSubscriberExecutionStateInFirestore({
          subscriberId: docId,
          autoTradingEnabled: Boolean(params.enabled),
          globalAutoTradingEnabled: Boolean(params.globalAutoTradingEnabled),
          executionMode: params.executionMode === 'LIVE' ? 'LIVE' : 'PAPER',
          updatedBy: params.actorEmail,
          updatedAt: nowIso,
        });
      }
      firestoreSynced = true;
    } catch (err: any) {
      firestoreError = err?.message || 'Firestore sync deferred';
    }

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_SET_SUBSCRIBER_AUTO_TRADING',
      targetEmail: row.email,
      entityType: 'Approved_Emails',
      entityId: row.id,
      details: {
        subscriberId: resolvedSubscriberId,
        autoTradingEnabled: Boolean(params.enabled),
        globalAutoTradingEnabled: Boolean(params.globalAutoTradingEnabled),
        firestoreSynced,
      },
      ipAddress: params.ipAddress,
    });

    const updated = db
      .prepare('SELECT * FROM Approved_Emails WHERE id = ? LIMIT 1')
      .get(row.id) as any;

    return {
      record: {
        ...this.mapApprovedRow(updated),
        subscriberId: resolvedSubscriberId,
      },
      subscriberId: resolvedSubscriberId,
      firestoreSynced,
      firestoreError,
    };
  }

  /**
   * Synchronizes every subscriber's non-PII execution state document in Firestore
   * (`subscriber_execution_state/{subscriberId}`) when Admin updates global settings.
   */
  public async syncAllSubscriberExecutionStatesToFirestore(params: {
    globalAutoTradingEnabled: boolean;
    executionMode: 'PAPER' | 'LIVE';
    actorEmail: string;
  }): Promise<number> {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT a.id, a.email, a.mobile_number, a.auto_trading_enabled,
                u.id AS user_id, b.client_code AS client_code
         FROM Approved_Emails a
         LEFT JOIN Users u ON (LOWER(u.email) = LOWER(a.email) OR (a.mobile_number IS NOT NULL AND a.mobile_number != '' AND u.phone = a.mobile_number))
         LEFT JOIN Subscriber_Broker_APIs b ON LOWER(b.email) = LOWER(a.email)
         WHERE LOWER(a.email) != LOWER(?)`
      )
      .all(DEFAULT_ADMIN_EMAIL) as Array<{
      id: string;
      email: string;
      mobile_number?: string | null;
      auto_trading_enabled?: number | null;
      user_id?: string | null;
      client_code?: string | null;
    }>;

    const nowIso = new Date().toISOString();
    let count = 0;
    for (const r of rows) {
      const subAllowed =
        r.auto_trading_enabled === undefined || r.auto_trading_enabled === null
          ? true
          : Boolean(r.auto_trading_enabled);
      const clientCodeId = r.client_code ? String(r.client_code).trim().toUpperCase() : null;
      const docIds = Array.from(
        new Set(
          [r.user_id, r.id, clientCodeId].filter((v): v is string => Boolean(v && v.trim()))
        )
      );
      for (const docId of docIds) {
        await upsertSubscriberExecutionStateInFirestore({
          subscriberId: docId,
          autoTradingEnabled: subAllowed,
          globalAutoTradingEnabled: Boolean(params.globalAutoTradingEnabled),
          executionMode: params.executionMode === 'LIVE' ? 'LIVE' : 'PAPER',
          updatedBy: params.actorEmail,
          updatedAt: nowIso,
        });
        count += 1;
      }
    }
    return count;
  }

  // Admin Passcode Login (Role-based access for Admin_Users)
  public loginAdminWithPasscode(
    emailRaw: string,
    passcode: string,
    ipAddress?: string,
    deviceMeta?: { deviceId?: string; deviceLabel?: string }
  ): {
    token: string;
    session: SubscriptionSessionResponse;
  } {
    const cleanEmail = normalizeEmail(emailRaw);
    const db = getDb();
    const adminRow = db
      .prepare('SELECT * FROM Admin_Users WHERE email = ? AND is_active = 1')
      .get(cleanEmail) as any;

    const passValid =
      Boolean(adminRow) &&
      (verifyAdminPasscode(passcode, adminRow.passcode_hash) ||
        verifyAdminPasscode(String(passcode || '').trim(), adminRow.passcode_hash));

    if (!adminRow || !passValid) {
      this.logAudit({
        actorEmail: cleanEmail || 'unknown',
        actorRole: 'GUEST',
        action: 'ADMIN_LOGIN_FAILED',
        targetEmail: cleanEmail,
        entityType: 'Admin_Users',
        details: { reason: 'Invalid email or passcode' },
        ipAddress,
      });
      const err: any = new Error('Invalid Administrator email or passcode.');
      err.statusCode = 401;
      throw err;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const user = this.ensureUserRecord(cleanEmail, adminRow.full_name);
    const sessionId = `adm_${crypto.randomBytes(16).toString('hex')}`;
    const rawDev = String(deviceMeta?.deviceId || '').trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 64);
    const deviceId = rawDev.length >= 6 ? rawDev : `dev_${crypto.randomBytes(8).toString('hex')}`;
    const deviceLabel =
      String(deviceMeta?.deviceLabel || '').trim().slice(0, 80) || 'Admin Console Browser';
    const sessionExpiresIso: string | null = null;

    const token = signAuthToken({
      uid: user.id,
      email: cleanEmail,
      role: 'ADMIN',
      sessionId,
      deviceId,
      noExpiry: true,
    });
    const tokenHash = hashAuthToken(token);

    db.prepare(
      `UPDATE Users
       SET email_verified = 1,
           active_session_id = ?,
           active_device_id = ?,
           active_device_label = ?,
           active_token_hash = ?,
           session_started_at = ?,
           session_expires_at = ?,
           session_terminated_reason = NULL,
           session_terminated_at = NULL,
           last_login_at = ?,
           last_seen_at = ?,
           last_login_ip = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      sessionId,
      deviceId,
      deviceLabel,
      tokenHash,
      nowIso,
      sessionExpiresIso,
      nowIso,
      nowIso,
      ipAddress || null,
      nowIso,
      user.id
    );

    db.prepare('UPDATE Admin_Users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(
      nowIso,
      nowIso,
      adminRow.id
    );

    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_PASSCODE_LOGIN',
      targetEmail: cleanEmail,
      entityType: 'Admin_Users',
      entityId: adminRow.id,
      details: { sessionId, deviceId, deviceLabel },
      ipAddress,
    });

    return {
      token,
      session: this.buildSessionResponse(cleanEmail, 'ADMIN'),
    };
  }

  // Issue a signed local Admin session after server-side credential verification succeeds
  // against an authorized upstream admin login endpoint (returns ok: true or isAdmin: true).
  public issueVerifiedAdminSession(
    emailRaw: string,
    ipAddress?: string,
    deviceMeta?: {
      deviceId?: string;
      deviceLabel?: string;
      fullName?: string;
      authSource?: string;
    }
  ): {
    token: string;
    session: SubscriptionSessionResponse;
  } {
    const cleanEmail = normalizeEmail(emailRaw);
    if (!cleanEmail) {
      const err: any = new Error('Administrator email is required.');
      err.statusCode = 400;
      throw err;
    }

    const db = getDb();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const resolvedFullName = String(deviceMeta?.fullName || '').trim() || 'Administrator';

    let adminRow = db
      .prepare('SELECT * FROM Admin_Users WHERE email = ?')
      .get(cleanEmail) as any;

    if (!adminRow) {
      const adminId = `admin_${crypto.randomBytes(4).toString('hex')}`;
      const placeholderHash = crypto
        .createHash('sha256')
        .update(`remote-admin:${crypto.randomBytes(24).toString('hex')}`)
        .digest('hex');
      db.prepare(
        `INSERT INTO Admin_Users (id, email, full_name, role, passcode_hash, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'SUPER_ADMIN', ?, 1, ?, ?)`
      ).run(adminId, cleanEmail, resolvedFullName, placeholderHash, nowIso, nowIso);
      adminRow = db.prepare('SELECT * FROM Admin_Users WHERE id = ?').get(adminId) as any;
    } else if (adminRow.is_active !== 1) {
      db.prepare('UPDATE Admin_Users SET is_active = 1, updated_at = ? WHERE id = ?').run(
        nowIso,
        adminRow.id
      );
    }

    const existingApproved = db
      .prepare('SELECT id FROM Approved_Emails WHERE email = ?')
      .get(cleanEmail) as { id: string } | undefined;
    if (!existingApproved) {
      db.prepare(
        `INSERT INTO Approved_Emails (id, email, full_name, status, added_by, notes, created_at, updated_at)
         VALUES (?, ?, ?, 'APPROVED', 'SYSTEM', 'Verified Administrator Account', ?, ?)`
      ).run(
        `appr_${crypto.randomBytes(4).toString('hex')}`,
        cleanEmail,
        resolvedFullName,
        nowIso,
        nowIso
      );
    }

    const user = this.ensureUserRecord(cleanEmail, adminRow?.full_name || resolvedFullName);
    const sessionId = `adm_${crypto.randomBytes(16).toString('hex')}`;
    const rawDev = String(deviceMeta?.deviceId || '')
      .trim()
      .replace(/[^a-zA-Z0-9._:-]/g, '')
      .slice(0, 64);
    const deviceId = rawDev.length >= 6 ? rawDev : `dev_${crypto.randomBytes(8).toString('hex')}`;
    const deviceLabel =
      String(deviceMeta?.deviceLabel || '').trim().slice(0, 80) || 'Admin Console Browser';
    const sessionExpiresIso: string | null = null;

    const token = signAuthToken({
      uid: user.id,
      email: cleanEmail,
      role: 'ADMIN',
      sessionId,
      deviceId,
      noExpiry: true,
    });
    const tokenHash = hashAuthToken(token);

    db.prepare(
      `UPDATE Users
       SET email_verified = 1,
           active_session_id = ?,
           active_device_id = ?,
           active_device_label = ?,
           active_token_hash = ?,
           session_started_at = ?,
           session_expires_at = ?,
           session_terminated_reason = NULL,
           session_terminated_at = NULL,
           last_login_at = ?,
           last_seen_at = ?,
           last_login_ip = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      sessionId,
      deviceId,
      deviceLabel,
      tokenHash,
      nowIso,
      sessionExpiresIso,
      nowIso,
      nowIso,
      ipAddress || null,
      nowIso,
      user.id
    );

    if (adminRow?.id) {
      db.prepare('UPDATE Admin_Users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(
        nowIso,
        nowIso,
        adminRow.id
      );
    }

    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_REMOTE_VERIFIED_LOGIN',
      targetEmail: cleanEmail,
      entityType: 'Admin_Users',
      entityId: adminRow?.id || undefined,
      details: {
        sessionId,
        deviceId,
        deviceLabel,
        authSource: deviceMeta?.authSource || 'UPSTREAM_ADMIN_LOGIN',
      },
      ipAddress,
    });

    return {
      token,
      session: this.buildSessionResponse(cleanEmail, 'ADMIN'),
    };
  }

  public logoutSession(params: {
    email: string;
    role: 'ADMIN' | 'SUBSCRIBER';
    ipAddress?: string;
  }): void {
    const cleanEmail = normalizeEmail(params.email);
    const db = getDb();
    const nowIso = new Date().toISOString();
    const existingUser = db
      .prepare('SELECT id, active_session_id, active_device_id, phone FROM Users WHERE email = ?')
      .get(cleanEmail) as
      | { id: string; active_session_id: string | null; active_device_id: string | null; phone: string | null }
      | undefined;

    const logoutReason = params.role === 'ADMIN' ? 'ADMIN_MANUAL_LOGOUT' : 'SUBSCRIBER_LOGOUT';
    db.prepare(
      `UPDATE Users
       SET active_session_id = NULL,
           active_token_hash = NULL,
           session_terminated_reason = ?,
           session_terminated_at = ?,
           updated_at = ?
       WHERE email = ?`
    ).run(logoutReason, nowIso, nowIso, cleanEmail);

    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: params.role,
      action: 'SESSION_LOGOUT',
      targetEmail: cleanEmail,
      entityType: 'Users',
      entityId: existingUser?.id || null,
      details: {
        terminatedSessionId: existingUser?.active_session_id || null,
        deviceId: existingUser?.active_device_id || null,
        reason: logoutReason,
      },
      ipAddress: params.ipAddress,
    });

    if (existingUser?.active_session_id) {
      this.emitRealtimeEvent({
        type: 'SESSION_TERMINATED',
        id: existingUser.id,
        email: cleanEmail,
        mobileNumber: existingUser.phone || null,
        terminatedSessionId: existingUser.active_session_id,
        deviceId: existingUser.active_device_id || null,
        reason: logoutReason,
      });
    }
  }

  public forceLogoutSubscriber(params: {
    actorEmail: string;
    targetEmail?: string;
    approvedId?: string;
    mobileNumber?: string;
    ipAddress?: string;
  }): { loggedOutCount: number; targetEmail: string } {
    const db = getDb();
    let cleanTarget = params.targetEmail ? normalizeEmail(params.targetEmail) : '';
    if (!cleanTarget && params.approvedId) {
      const row = db
        .prepare('SELECT email FROM Approved_Emails WHERE id = ?')
        .get(params.approvedId) as { email: string } | undefined;
      if (row) cleanTarget = normalizeEmail(row.email);
    }
    if (!cleanTarget && params.mobileNumber) {
      const rec = this.getApprovedEmailRecord(params.mobileNumber);
      if (rec) cleanTarget = rec.email;
    }

    if (!cleanTarget || !cleanTarget.includes('@')) {
      throw new Error('Valid subscriber account is required.');
    }

    const existingUser = db
      .prepare('SELECT id, active_session_id, active_device_id, phone FROM Users WHERE email = ?')
      .get(cleanTarget) as
      | { id: string; active_session_id: string | null; active_device_id: string | null; phone: string | null }
      | undefined;

    const nowIso = new Date().toISOString();
    const res = db
      .prepare(
        `UPDATE Users
         SET active_session_id = NULL,
             active_token_hash = NULL,
             session_terminated_reason = 'ADMIN_FORCED_LOGOUT',
             session_terminated_at = ?,
             updated_at = ?
         WHERE email = ? AND (active_session_id IS NOT NULL OR active_token_hash IS NOT NULL)`
      )
      .run(nowIso, nowIso, cleanTarget);

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_FORCE_LOGOUT_USER',
      targetEmail: cleanTarget,
      entityType: 'Users',
      entityId: existingUser?.id || null,
      details: {
        loggedOutCount: Number(res.changes || 0),
        terminatedSessionId: existingUser?.active_session_id || null,
        deviceId: existingUser?.active_device_id || null,
      },
      ipAddress: params.ipAddress,
    });

    if (existingUser) {
      this.emitRealtimeEvent({
        type: 'SESSION_TERMINATED',
        id: existingUser.id,
        email: cleanTarget,
        mobileNumber: existingUser.phone || null,
        terminatedSessionId: existingUser.active_session_id || null,
        deviceId: existingUser.active_device_id || null,
        reason: 'ADMIN_FORCED_LOGOUT',
      });
    }

    return { loggedOutCount: Number(res.changes || 0), targetEmail: cleanTarget };
  }

  public forceLogoutAllSubscribers(params: {
    actorEmail: string;
    ipAddress?: string;
  }): { loggedOutCount: number } {
    const db = getDb();
    const nowIso = new Date().toISOString();

    const activeUsers = db
      .prepare(
        `SELECT id, email, phone, active_session_id, active_device_id
         FROM Users
         WHERE (active_session_id IS NOT NULL OR active_token_hash IS NOT NULL) AND email != ?`
      )
      .all(DEFAULT_ADMIN_EMAIL) as Array<{
      id: string;
      email: string;
      phone: string | null;
      active_session_id: string | null;
      active_device_id: string | null;
    }>;

    const res = db
      .prepare(
        `UPDATE Users
         SET active_session_id = NULL,
             active_token_hash = NULL,
             session_terminated_reason = 'ADMIN_FORCED_LOGOUT',
             session_terminated_at = ?,
             updated_at = ?
         WHERE (active_session_id IS NOT NULL OR active_token_hash IS NOT NULL) AND email != ?`
      )
      .run(nowIso, nowIso, DEFAULT_ADMIN_EMAIL);

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_FORCE_LOGOUT_ALL_SUBSCRIBERS',
      targetEmail: null,
      entityType: 'Users',
      details: {
        loggedOutCount: Number(res.changes || 0),
        affectedEmails: activeUsers.map((u) => u.email),
      },
      ipAddress: params.ipAddress,
    });

    for (const u of activeUsers) {
      this.emitRealtimeEvent({
        type: 'SESSION_TERMINATED',
        id: u.id,
        email: u.email,
        mobileNumber: u.phone || null,
        terminatedSessionId: u.active_session_id || null,
        deviceId: u.active_device_id || null,
        reason: 'ADMIN_FORCED_LOGOUT',
      });
    }

    return { loggedOutCount: Number(res.changes || 0) };
  }

  // Strictly validate bearer token + enforce single active session + matching hashed token + device ID + Admin approval status
  public authenticateToken(token: string | null, expectedDeviceId?: string | null): {
    valid: boolean;
    payload?: AuthTokenPayload;
    session?: SubscriptionSessionResponse;
    errorCode?:
      | 'TOKEN_MISSING'
      | 'TOKEN_INVALID'
      | 'SESSION_REPLACED'
      | 'SESSION_TERMINATED'
      | 'ADMIN_MANUAL_LOGOUT'
      | 'EMAIL_NOT_APPROVED';
    errorMessage?: string;
  } {
    if (!token) {
      return {
        valid: false,
        errorCode: 'TOKEN_MISSING',
        errorMessage: 'Authentication required. Please log in with your approved mobile number.',
      };
    }

    const payload = verifyAuthToken(token);
    if (!payload) {
      return {
        valid: false,
        errorCode: 'TOKEN_INVALID',
        errorMessage: 'Your session token is invalid or expired. Please sign in again.',
      };
    }

    const db = getDb();
    const userRow = db
      .prepare(
        `SELECT id, phone, active_session_id, active_device_id, active_token_hash,
                session_expires_at, session_terminated_reason, email_verified
         FROM Users WHERE email = ?`
      )
      .get(payload.email) as
      | {
          id: string;
          phone: string | null;
          active_session_id: string | null;
          active_device_id: string | null;
          active_token_hash: string | null;
          session_expires_at: string | null;
          session_terminated_reason: string | null;
          email_verified: number;
        }
      | undefined;

    if (!userRow || !userRow.email_verified) {
      return {
        valid: false,
        errorCode: 'TOKEN_INVALID',
        errorMessage: 'Authentication verification is required before accessing the application.',
      };
    }

    // Check DB-backed session expiration; for approved subscribers whose plan was extended/renewed,
    // automatically extend session_expires_at to the active subscription expiry_date instead of logging them out.
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const isAdmin = this.isAdminEmail(payload.email);
    const syncedSubscriberAuth = !isAdmin
      ? this.ensureActiveSubscriptionApprovalRecord({
          email: payload.email,
          mobileNumber: userRow.phone,
          nowMs,
        })
      : null;

    // Admin sessions stay logged in persistently until explicit manual logout (clear any legacy expiry timestamp).
    if (isAdmin && userRow.session_expires_at) {
      db.prepare(
        `UPDATE Users
         SET session_expires_at = NULL,
             updated_at = ?
         WHERE id = ?`
      ).run(nowIso, userRow.id);
      userRow.session_expires_at = null;
    }

    if (!isAdmin && userRow.session_expires_at && new Date(userRow.session_expires_at).getTime() <= nowMs) {
      const hasValidActivePlan = Boolean(
        syncedSubscriberAuth?.approved?.status === 'APPROVED' &&
          syncedSubscriberAuth?.approved?.isActive &&
          syncedSubscriberAuth?.activeSub &&
          new Date(syncedSubscriberAuth.activeSub.expiry_date).getTime() > nowMs
      );
      if (hasValidActivePlan && syncedSubscriberAuth?.activeSub) {
        const alignedExpiryIso = syncedSubscriberAuth.activeSub.expiry_date;
        db.prepare(
          `UPDATE Users
           SET session_expires_at = ?,
               session_terminated_reason = NULL,
               session_terminated_at = NULL,
               updated_at = ?
           WHERE id = ?`
        ).run(alignedExpiryIso, nowIso, userRow.id);
        userRow.session_expires_at = alignedExpiryIso;
      } else {
        db.prepare(
          `UPDATE Users
           SET active_session_id = NULL,
               active_token_hash = NULL,
               session_terminated_reason = 'SESSION_EXPIRED',
               session_terminated_at = ?,
               updated_at = ?
           WHERE id = ?`
        ).run(nowIso, nowIso, userRow.id);
        return {
          valid: false,
          errorCode: 'TOKEN_INVALID',
          errorMessage: 'Your session has expired. Please sign in again.',
        };
      }
    }

    const incomingTokenHash = hashAuthToken(token);

    if (!userRow.active_session_id || !userRow.active_token_hash) {
      if (isAdmin && userRow.session_terminated_reason === 'ADMIN_MANUAL_LOGOUT') {
        return {
          valid: false,
          errorCode: 'ADMIN_MANUAL_LOGOUT',
          errorMessage: 'You have logged out of the Admin Console. Please sign in again.',
        };
      }
      if (userRow.session_terminated_reason === 'REPLACED_BY_NEW_DEVICE') {
        return {
          valid: false,
          errorCode: 'SESSION_REPLACED',
          errorMessage: SESSION_REPLACED_MSG,
        };
      }
      if (userRow.session_terminated_reason === 'ADMIN_FORCED_LOGOUT') {
        return {
          valid: false,
          errorCode: 'SESSION_TERMINATED',
          errorMessage: 'Your active session was terminated by the Administrator. Please sign in again.',
        };
      }
      if (
        userRow.session_terminated_reason === 'ACCOUNT_BLOCKED' ||
        userRow.session_terminated_reason === 'ACCOUNT_DEACTIVATED'
      ) {
        return {
          valid: false,
          errorCode: 'EMAIL_NOT_APPROVED',
          errorMessage: UNAUTHORIZED_MOBILE_MSG,
        };
      }
      return {
        valid: false,
        errorCode: 'SESSION_TERMINATED',
        errorMessage: 'Your session has been terminated. Please sign in again.',
      };
    }

    const sessionIdMismatch = userRow.active_session_id !== payload.sessionId;
    const graceEntry = this.rotatedTokenGrace.get(payload.sessionId);
    const matchesGraceHash =
      Boolean(graceEntry) &&
      graceEntry!.expiresAt > nowMs &&
      graceEntry!.previousHash === incomingTokenHash;
    if (graceEntry && graceEntry.expiresAt <= nowMs) {
      this.rotatedTokenGrace.delete(payload.sessionId);
    }
    const tokenHashMismatch = userRow.active_token_hash !== incomingTokenHash && !matchesGraceHash;
    const tokenDeviceMismatch =
      !isAdmin &&
      Boolean(payload.deviceId) &&
      Boolean(userRow.active_device_id) &&
      payload.deviceId !== userRow.active_device_id;
    const cleanHeaderDevice = String(expectedDeviceId || '').trim();
    const headerDeviceMismatch =
      !isAdmin &&
      Boolean(cleanHeaderDevice) &&
      Boolean(userRow.active_device_id) &&
      cleanHeaderDevice !== userRow.active_device_id;

    if (sessionIdMismatch || tokenHashMismatch || tokenDeviceMismatch || headerDeviceMismatch) {
      return {
        valid: false,
        errorCode: 'SESSION_REPLACED',
        errorMessage: SESSION_REPLACED_MSG,
      };
    }

    const approved = isAdmin
      ? this.getApprovedEmailRecord(payload.email)
      : syncedSubscriberAuth?.approved ?? this.getApprovedEmailRecord(payload.email);
    if (!isAdmin && (!approved || approved.status !== 'APPROVED' || !approved.isActive)) {
      return {
        valid: false,
        errorCode: 'EMAIL_NOT_APPROVED',
        errorMessage: UNAUTHORIZED_MOBILE_MSG,
      };
    }

    // Update last seen timestamp cleanly (throttled per user to avoid SQLite write amplification on polling)
    const nowMsForSeen = Date.now();
    const prevSeenWrite = this.lastSeenWriteByUser.get(userRow.id) || 0;
    if (nowMsForSeen - prevSeenWrite >= 45_000) {
      this.lastSeenWriteByUser.set(userRow.id, nowMsForSeen);
      db.prepare(`UPDATE Users SET last_seen_at = ? WHERE id = ?`).run(nowIso, userRow.id);
    }

    const role: 'ADMIN' | 'SUBSCRIBER' = isAdmin ? 'ADMIN' : 'SUBSCRIBER';
    const session = this.buildSessionResponse(payload.email, role);

    // Enforce subscriber login validity strictly up to active plan expiry_date
    if (!isAdmin) {
      if (!session.activeSubscription || new Date(session.activeSubscription.expiryDate).getTime() <= nowMs) {
        db.prepare(
          `UPDATE Users
           SET active_session_id = NULL,
               active_token_hash = NULL,
               session_terminated_reason = 'SUBSCRIPTION_EXPIRED',
               session_terminated_at = ?,
               updated_at = ?
           WHERE id = ?`
        ).run(nowIso, nowIso, userRow.id);
        return {
          valid: false,
          errorCode: 'SESSION_TERMINATED',
          errorMessage: EXPIRED_SUBSCRIPTION_MSG,
        };
      }
      // Keep DB session_expires_at aligned with latest active plan expiry_date
      if (userRow.session_expires_at !== session.activeSubscription.expiryDate) {
        db.prepare(`UPDATE Users SET session_expires_at = ?, updated_at = ? WHERE id = ?`).run(
          session.activeSubscription.expiryDate,
          nowIso,
          userRow.id
        );
        session.sessionExpiresAt = session.activeSubscription.expiryDate;
      }
    }

    return { valid: true, payload, session };
  }

  // Silently re-sign an active subscriber's JWT if their approved plan expiry_date was extended/updated
  public refreshSubscriberTokenToPlanExpiry(
    payload: AuthTokenPayload,
    session: SubscriptionSessionResponse
  ): string | null {
    if (session.role === 'ADMIN' || !session.activeSubscription || !session.sessionId) {
      return null;
    }
    const planExpiryIso = session.activeSubscription.expiryDate;
    const planExpiryMs = Date.parse(planExpiryIso);
    const nowMs = Date.now();
    if (Number.isNaN(planExpiryMs) || planExpiryMs <= nowMs) {
      return null;
    }

    const planExpSec = Math.floor(planExpiryMs / 1000);
    // Refresh only when token expiry drifts from plan expiry by more than 60 seconds
    if (Math.abs(planExpSec - payload.exp) <= 60) {
      return null;
    }

    const ttlSeconds = Math.max(60, Math.floor((planExpiryMs - nowMs) / 1000));
    const refreshedToken = signAuthToken(
      {
        uid: payload.uid,
        email: payload.email,
        role: payload.role,
        sessionId: payload.sessionId,
        deviceId: payload.deviceId,
      },
      ttlSeconds
    );
    const refreshedHash = hashAuthToken(refreshedToken);
    const nowIso = new Date(nowMs).toISOString();
    const db = getDb();
    const prevRow = db
      .prepare(`SELECT active_token_hash FROM Users WHERE id = ? AND active_session_id = ?`)
      .get(payload.uid, payload.sessionId) as { active_token_hash: string | null } | undefined;
    if (prevRow?.active_token_hash && prevRow.active_token_hash !== refreshedHash) {
      this.rotatedTokenGrace.set(payload.sessionId, {
        previousHash: prevRow.active_token_hash,
        expiresAt: nowMs + 90_000,
      });
    }
    db.prepare(
      `UPDATE Users
       SET active_token_hash = ?,
           session_expires_at = ?,
           updated_at = ?
       WHERE id = ? AND active_session_id = ?`
    ).run(refreshedHash, planExpiryIso, nowIso, payload.uid, payload.sessionId);

    session.sessionExpiresAt = planExpiryIso;
    return refreshedToken;
  }

  public buildSessionResponse(emailRaw: string, roleOverride?: 'ADMIN' | 'SUBSCRIBER'): SubscriptionSessionResponse {
    const cleanEmail = normalizeEmail(emailRaw);
    const db = getDb();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    const rawApproved = this.getApprovedEmailRecord(cleanEmail);
    const isAdmin = roleOverride === 'ADMIN' || this.isAdminEmail(cleanEmail);
    let userRow = db.prepare('SELECT * FROM Users WHERE email = ?').get(cleanEmail) as any;
    if (!userRow) {
      this.ensureUserRecord(cleanEmail, rawApproved?.fullName || undefined, rawApproved?.mobileNumber || null);
      userRow = db.prepare('SELECT * FROM Users WHERE email = ?').get(cleanEmail) as any;
    }

    const resolvedLookupMobile = userRow?.phone || rawApproved?.mobileNumber || null;
    const syncedSessionAuth = !isAdmin
      ? this.ensureActiveSubscriptionApprovalRecord({
          email: cleanEmail,
          mobileNumber: resolvedLookupMobile,
          existingApproved: rawApproved,
          nowMs: now,
        })
      : null;
    const approved = isAdmin ? rawApproved : syncedSessionAuth?.approved || null;

    if (isAdmin) {
      this.syncOverdueSubscriptions({
        email: cleanEmail,
        mobileNumber: resolvedLookupMobile || undefined,
      });
    }

    const subRows =
      syncedSessionAuth?.allSubs && syncedSessionAuth.allSubs.length > 0
        ? syncedSessionAuth.allSubs
        : this.querySubscriberSubscriptions(cleanEmail, resolvedLookupMobile);

    const hydratedSubs = subRows.map((r) => this.mapSubscriptionRow(r));
    const activeSubscription =
      hydratedSubs.find((s) => s.status === 'ACTIVE' && new Date(s.expiryDate).getTime() > now) || null;
    const latestSubscription = hydratedSubs[0] || null;

    let accessLevel: UserAccessLevel = 'UNAPPROVED_DENIED';
    if (isAdmin) {
      accessLevel = 'ADMIN_FULL';
    } else if (!approved || approved.status !== 'APPROVED' || !approved.isActive) {
      accessLevel = 'UNAPPROVED_DENIED';
    } else if (activeSubscription) {
      accessLevel = 'ACTIVE_FULL';
    } else if (latestSubscription) {
      accessLevel = 'APPROVED_EXPIRED';
    } else {
      accessLevel = 'APPROVED_NO_SUBSCRIPTION';
    }

    const paymentRows = db
      .prepare('SELECT * FROM Payments WHERE email = ? ORDER BY created_at DESC LIMIT 25')
      .all(cleanEmail) as any[];

    const resolvedMobile = userRow?.phone || approved?.mobileNumber || null;
    const activeDisclaimer = this.getActiveDisclaimerVersion();
    const latestAcceptance = userRow?.id
      ? (db
          .prepare(
            `SELECT * FROM Disclaimer_Acceptances
             WHERE user_id = ?
             ORDER BY accepted_at DESC LIMIT 1`
          )
          .get(userRow.id) as any)
      : null;
    const matchingVersionAcceptance =
      userRow?.id && activeDisclaimer
        ? (db
            .prepare(
              `SELECT * FROM Disclaimer_Acceptances
               WHERE user_id = ? AND disclaimer_version = ?
               LIMIT 1`
            )
            .get(userRow.id, activeDisclaimer.version) as any)
        : null;

    const disclaimerAccepted = isAdmin ? true : Boolean(matchingVersionAcceptance);

    const pendingRenewalRow =
      !isAdmin && resolvedMobile
        ? (db
            .prepare(
              `SELECT * FROM Subscription_Requests
               WHERE mobile_number = ? AND status = 'PENDING'
               ORDER BY requested_at DESC LIMIT 1`
            )
            .get(resolvedMobile) as any)
        : null;

    const brokerApiConfig = this.getSubscriberBrokerApi(cleanEmail);

    return {
      authenticated: true,
      subscriberId: userRow?.id || null,
      approvedId: approved?.id || null,
      brokerClientCode: brokerApiConfig?.clientCode
        ? String(brokerApiConfig.clientCode).trim().toUpperCase()
        : null,
      role: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
      accessLevel,
      email: cleanEmail,
      mobileNumber: resolvedMobile,
      fullName:
        userRow?.full_name ||
        approved?.fullName ||
        (isSyntheticMobileEmail(cleanEmail)
          ? resolvedMobile || 'Subscriber'
          : cleanEmail.split('@')[0]),
      approvedStatus: approved?.status || 'NONE',
      isMobileActive: isAdmin ? true : Boolean(approved?.isActive),
      preferredLanguage: normalizeSubscriberLanguage(userRow?.preferred_language),
      sessionId: userRow?.active_session_id || null,
      deviceId: userRow?.active_device_id || null,
      deviceLabel: userRow?.active_device_label || null,
      sessionStartedAt: userRow?.session_started_at || null,
      sessionExpiresAt: userRow?.session_expires_at || null,
      activeSubscription,
      latestSubscription,
      plans: this.getPlans(),
      payments: paymentRows.map((p) => this.mapPaymentRow(p)),
      razorpayBaseLink: RAZORPAY_BASE_LINK,
      brokerApiConfig,
      latestDisclaimerVersion: activeDisclaimer.version,
      acceptedDisclaimerVersion: matchingVersionAcceptance
        ? String(matchingVersionAcceptance.disclaimer_version)
        : latestAcceptance
        ? String(latestAcceptance.disclaimer_version)
        : null,
      disclaimerAccepted,
      disclaimerAcceptedAt: matchingVersionAcceptance?.accepted_at || null,
      activeDisclaimer,
      pendingApprovalPopup: isAdmin ? null : this.getPendingApprovalPopupForMobile(resolvedMobile),
      pendingRenewalRequest: pendingRenewalRow ? this.mapSubscriptionRequestRow(pendingRenewalRow) : null,
    };
  }

  public checkMobileApprovalStatus(
    inputRaw: string | { email?: string; mobileNumber?: string; identifier?: string }
  ): MobileAccessStatusResponse {
    const input =
      typeof inputRaw === 'string'
        ? inputRaw.includes('@')
          ? { email: inputRaw }
          : { mobileNumber: inputRaw }
        : inputRaw;

    const target = this.resolveAuthTarget(input);
    const db = getDb();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const resolvedMobile = target.normalizedMobile || target.approved?.mobileNumber || null;

    const syncedStatusAuth = !target.isAdmin
      ? this.ensureActiveSubscriptionApprovalRecord({
          email: target.canonicalEmail,
          mobileNumber: resolvedMobile,
          existingApproved: target.approved,
          nowMs,
        })
      : null;
    const effectiveApproved = target.isAdmin ? target.approved : syncedStatusAuth?.approved || null;

    const approvalStatus: ApprovedEmailStatus | 'NOT_LISTED' = target.isAdmin
      ? 'APPROVED'
      : effectiveApproved?.status || 'NOT_LISTED';
    const isActive = target.isAdmin ? true : Boolean(effectiveApproved?.isActive);
    const approvedAt = effectiveApproved?.approvedAt || null;

    let subscriptionStatus: UserSubscriptionStatus | 'NONE' = 'NONE';
    let planCode: SubscriptionPlanCode | null = null;
    let planName: string | null = null;
    let startDate: string | null = null;
    let expiryDate: string | null = null;
    let daysRemaining = 0;
    let hasActiveSubscription = false;

    if (target.canonicalEmail || resolvedMobile) {
      const subRows =
        syncedStatusAuth?.allSubs && syncedStatusAuth.allSubs.length > 0
          ? syncedStatusAuth.allSubs
          : this.querySubscriberSubscriptions(target.canonicalEmail, resolvedMobile);

      const activeRow =
        syncedStatusAuth?.activeSub ||
        subRows.find((s) => s.status === 'ACTIVE' && new Date(s.expiry_date).getTime() > nowMs);
      const displayRow = activeRow || subRows[0] || null;

      if (displayRow) {
        subscriptionStatus = displayRow.status as UserSubscriptionStatus;
        planCode = displayRow.plan_code as SubscriptionPlanCode;
        planName = displayRow.plan_name;
        startDate = displayRow.start_date;
        expiryDate = displayRow.expiry_date;
        daysRemaining = activeRow ? computeDaysRemaining(displayRow.expiry_date) : 0;
        hasActiveSubscription = Boolean(activeRow);
      }
    }

    const canAccess = approvalStatus === 'APPROVED' && isActive && hasActiveSubscription;

    let pendingRequest: SubscriptionRequestRecord | null = null;
    let latestRequest: SubscriptionRequestRecord | null = null;
    if (resolvedMobile) {
      if (!canAccess) {
        const pendingRow = db
          .prepare(
            `SELECT * FROM Subscription_Requests
             WHERE mobile_number = ? AND status = 'PENDING'
             ORDER BY requested_at DESC LIMIT 1`
          )
          .get(resolvedMobile) as any;
        if (pendingRow) {
          pendingRequest = this.mapSubscriptionRequestRow(pendingRow);
        }
      }

      const latestRow = db
        .prepare(
          `SELECT * FROM Subscription_Requests
           WHERE mobile_number = ?
           ORDER BY requested_at DESC LIMIT 1`
        )
        .get(resolvedMobile) as any;
      if (latestRow) {
        latestRequest = this.mapSubscriptionRequestRow(latestRow);
      }
    }

    const approvalPopup = canAccess
      ? this.getPendingApprovalPopupForMobile(resolvedMobile)
      : null;

    let accessMessage = UNAUTHORIZED_MOBILE_MSG;
    if (canAccess) {
      accessMessage = 'Approved mobile number with active subscription.';
    } else if (pendingRequest) {
      accessMessage = SUBSCRIPTION_REQUEST_CONFIRMATION_MSG;
    } else if (approvalStatus === 'APPROVED' && isActive) {
      accessMessage = EXPIRED_SUBSCRIPTION_MSG;
    }

    return {
      mobileNumber: resolvedMobile,
      approvalStatus,
      isActive,
      fullName: effectiveApproved?.fullName || latestRequest?.subscriberName || null,
      approvedAt,
      subscriptionStatus,
      planCode,
      planName,
      startDate,
      expiryDate,
      daysRemaining,
      hasActiveSubscription,
      canAccess,
      accessMessage,
      pendingRequest,
      latestRequest,
      approvalPopup,
    };
  }

  // Subscriber self-registration and self-approval are strictly disabled under Admin-only control
  public submitApprovalRequest(
    inputOrEmail:
      | string
      | { email?: string; mobileNumber?: string; identifier?: string; inviteCode?: string },
    _fullName?: string,
    _inviteCodeArg?: string,
    ipAddress?: string
  ): ApprovedEmailRecord {
    const opts =
      typeof inputOrEmail === 'string'
        ? inputOrEmail.includes('@')
          ? { email: inputOrEmail }
          : { mobileNumber: inputOrEmail }
        : inputOrEmail;

    const identifier = String(
      opts.mobileNumber || opts.identifier || opts.email || 'unknown'
    ).trim();

    this.logAudit({
      actorEmail: identifier || 'unknown',
      actorRole: 'GUEST',
      action: 'SELF_REGISTRATION_ATTEMPT_BLOCKED',
      targetEmail: identifier || null,
      entityType: 'Approved_Emails',
      details: {
        identifier,
        reason: 'Subscriber self-registration and self-approval are disabled',
      },
      ipAddress,
    });

    const err: any = new Error(UNAUTHORIZED_MOBILE_MSG);
    err.statusCode = 403;
    err.errorCode = 'SELF_REGISTRATION_DISABLED';
    throw err;
  }

  public submitSubscriptionRequest(params: {
    mobileNumber?: string;
    identifier?: string;
    fullName?: string;
    email?: string;
    notes?: string;
    planCode?: SubscriptionPlanCode;
    transactionRef?: string;
    allowEarlyRenewal?: boolean;
    ipAddress?: string;
  }): {
    request: SubscriptionRequestRecord;
    message: string;
  } {
    const mobile = validateAndNormalizeSubscriberMobile(
      params.mobileNumber || params.identifier
    );
    const db = getDb();
    const nowIso = new Date().toISOString();

    const existingApproved = this.getApprovedEmailRecord(mobile);
    if (existingApproved?.status === 'BLOCKED') {
      const err: any = new Error(
        'This mobile number is blocked. Please contact the Administrator.'
      );
      err.statusCode = 403;
      err.errorCode = 'MOBILE_BLOCKED';
      throw err;
    }

    let requestedEmail: string | null = null;
    if (params.email?.trim() && params.email.includes('@')) {
      requestedEmail = normalizeEmail(params.email);
      const emailOwner = db
        .prepare('SELECT id, mobile_number FROM Approved_Emails WHERE email = ?')
        .get(requestedEmail) as { id: string; mobile_number: string | null } | undefined;
      if (emailOwner && emailOwner.id !== existingApproved?.id) {
        const err: any = new Error(
          'This email address is already registered with another account. Leave email blank or use your own email.'
        );
        err.statusCode = 409;
        err.errorCode = 'EMAIL_ALREADY_LINKED';
        throw err;
      }
    }

    const targetEmail =
      existingApproved?.email || requestedEmail || syntheticEmailForMobile(mobile);

    // Resolve optional requested plan (1 Month or 3 Months)
    let selectedPlan: SubscriptionPlanRecord | null = null;
    if (params.planCode === 'MONTHLY' || params.planCode === 'QUARTERLY') {
      try {
        selectedPlan = this.getPlanByCode(params.planCode);
      } catch {
        selectedPlan = null;
      }
    }

    const syncedReqAuth = this.ensureActiveSubscriptionApprovalRecord({
      email: targetEmail,
      mobileNumber: mobile,
      existingApproved,
    });
    const resolvedApproved = syncedReqAuth.approved;
    const activeSub = syncedReqAuth.activeSub;

    if (
      resolvedApproved?.status === 'APPROVED' &&
      resolvedApproved.isActive &&
      activeSub &&
      !params.allowEarlyRenewal
    ) {
      const err: any = new Error(
        'Your mobile number already has an active subscription. Please sign in directly.'
      );
      err.statusCode = 409;
      err.errorCode = 'SUBSCRIPTION_ALREADY_ACTIVE';
      throw err;
    }

    const existingPending = db
      .prepare(
        `SELECT * FROM Subscription_Requests
         WHERE mobile_number = ? AND status = 'PENDING'
         LIMIT 1`
      )
      .get(mobile) as any;

    if (existingPending) {
      const err: any = new Error(
        'A pending subscription request already exists for this mobile number. Please wait for admin approval.'
      );
      err.statusCode = 409;
      err.errorCode = 'DUPLICATE_PENDING_REQUEST';
      throw err;
    }

    const resolvedName =
      params.fullName?.trim() || existingApproved?.fullName || null;
    const reqId = `subreq_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const cleanTxRef = params.transactionRef?.trim().slice(0, 80) || '';
    const baseNote =
      params.notes?.trim() ||
      (params.allowEarlyRenewal && activeSub
        ? `Subscriber requested ${selectedPlan ? selectedPlan.name : 'plan'} renewal/upgrade`
        : selectedPlan
        ? `Subscriber requested ${selectedPlan.name}`
        : 'Subscriber requested subscription');
    const resolvedNotes = cleanTxRef
      ? `${baseNote} · Payment Ref: ${cleanTxRef}`
      : baseNote;

    try {
      db.prepare(
        `INSERT INTO Subscription_Requests
         (id, mobile_number, subscriber_name, email, status, selected_plan_code, selected_plan_name, validity_months, requested_at, notes, approval_popup_acknowledged, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        reqId,
        mobile,
        resolvedName,
        targetEmail,
        selectedPlan?.code || null,
        selectedPlan?.name || null,
        selectedPlan?.validityMonths || null,
        nowIso,
        resolvedNotes,
        nowIso,
        nowIso
      );
    } catch (insertErr: any) {
      if (String(insertErr?.message || '').includes('UNIQUE constraint failed')) {
        const err: any = new Error(
          'A pending subscription request already exists for this mobile number. Please wait for admin approval.'
        );
        err.statusCode = 409;
        err.errorCode = 'DUPLICATE_PENDING_REQUEST';
        throw err;
      }
      throw insertErr;
    }

    if (!existingApproved) {
      const apprId = `appr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      db.prepare(
        `INSERT INTO Approved_Emails
         (id, email, mobile_number, full_name, status, is_active, approved_at, added_by, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'PENDING', 0, NULL, 'SUBSCRIBER_REQUEST', ?, ?, ?)`
      ).run(
        apprId,
        targetEmail,
        mobile,
        resolvedName,
        resolvedNotes,
        nowIso,
        nowIso
      );
    } else if (existingApproved.status !== 'APPROVED') {
      db.prepare(
        `UPDATE Approved_Emails
         SET status = 'PENDING',
             is_active = 0,
             approved_at = NULL,
             full_name = COALESCE(?, full_name),
             notes = COALESCE(?, notes),
             updated_at = ?
         WHERE id = ?`
      ).run(
        resolvedName,
        resolvedNotes,
        nowIso,
        existingApproved.id
      );
    }

    const createdUser = this.ensureUserRecord(targetEmail, resolvedName || undefined, mobile);

    // Record pending subscriber lifecycle state in persistent `subscribers` table
    // (upsertPersistentSubscriberRecord never downgrades an already unexpired 'approved' subscriber back to 'pending')
    this.upsertPersistentSubscriberRecord({
      userId: createdUser.id,
      email: targetEmail,
      mobileNumber: mobile,
      fullName: resolvedName,
      planType: planCodeToPersistentPlanType(selectedPlan?.code, selectedPlan?.validityMonths),
      status: 'pending',
      approvedAtMs: null,
      expiresAtMs: null,
    });

    this.logSubscriptionActivity({
      mobileNumber: mobile,
      requestId: reqId,
      action: params.allowEarlyRenewal && activeSub ? 'RENEWAL_REQUEST_SUBMITTED' : 'REQUEST_SUBMITTED',
      previousStatus: existingApproved?.status || null,
      newStatus: 'PENDING',
      planCode: selectedPlan?.code || null,
      actorEmail: targetEmail,
      actorRole: 'SUBSCRIBER',
      details: {
        subscriberName: resolvedName,
        selectedPlanCode: selectedPlan?.code || null,
        transactionRef: cleanTxRef || null,
        notes: resolvedNotes,
      },
      ipAddress: params.ipAddress,
    });

    this.logAudit({
      actorEmail: mobile,
      actorRole: 'SUBSCRIBER',
      action: 'SUBSCRIPTION_REQUEST_SUBMITTED',
      targetEmail,
      entityType: 'Subscription_Requests',
      entityId: reqId,
      details: {
        mobileNumber: mobile,
        fullName: resolvedName,
        selectedPlanCode: selectedPlan?.code || null,
        transactionRef: cleanTxRef || null,
      },
      ipAddress: params.ipAddress,
    });

    this.emitRealtimeEvent({
      type: 'APPROVAL_REQUESTED',
      id: reqId,
      email: targetEmail,
      mobileNumber: mobile,
      fullName: resolvedName,
      status: 'PENDING',
    });

    const created = db
      .prepare('SELECT * FROM Subscription_Requests WHERE id = ?')
      .get(reqId);

    return {
      request: this.mapSubscriptionRequestRow(created),
      message: SUBSCRIPTION_REQUEST_CONFIRMATION_MSG,
    };
  }

  public listSubscriptionRequests(
    statusFilter?: SubscriptionRequestStatus
  ): SubscriptionRequestRecord[] {
    const db = getDb();
    const rows = statusFilter
      ? (db
          .prepare(
            `SELECT * FROM Subscription_Requests
             WHERE status = ?
             ORDER BY requested_at DESC`
          )
          .all(statusFilter) as any[])
      : (db
          .prepare(
            `SELECT * FROM Subscription_Requests
             ORDER BY CASE WHEN status = 'PENDING' THEN 0 ELSE 1 END, requested_at DESC`
          )
          .all() as any[]);
    return rows.map((r) => this.mapSubscriptionRequestRow(r));
  }

  public async approveSubscriptionRequest(params: {
    requestId: string;
    planCode: SubscriptionPlanCode;
    startDate?: string;
    notes?: string;
    actorEmail: string;
    ipAddress?: string;
  }): Promise<{
    request: SubscriptionRequestRecord;
    subscription: UserSubscriptionRecord;
    adminId: string;
  }> {
    if (params.planCode !== 'MONTHLY' && params.planCode !== 'QUARTERLY') {
      const err: any = new Error('Please select either 1 Month or 3 Months subscription plan.');
      err.statusCode = 400;
      throw err;
    }

    const db = getDb();
    const reqRow = db
      .prepare('SELECT * FROM Subscription_Requests WHERE id = ?')
      .get(params.requestId) as any;

    if (!reqRow) {
      const err: any = new Error('Subscription request not found.');
      err.statusCode = 404;
      throw err;
    }

    if (reqRow.status !== 'PENDING') {
      const err: any = new Error(
        `Subscription request has already been ${String(reqRow.status).toLowerCase()}.`
      );
      err.statusCode = 409;
      err.errorCode = 'REQUEST_ALREADY_PROCESSED';
      throw err;
    }

    const mobile = reqRow.mobile_number;
    const plan = this.getPlanByCode(params.planCode);
    const adminId = this.getAdminIdByEmail(params.actorEmail) || params.actorEmail;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const approvalDate = nowIso;
    const startIso =
      params.startDate && !Number.isNaN(Date.parse(params.startDate))
        ? new Date(params.startDate).toISOString()
        : nowIso;
    const expiryIso = addCalendarMonthsUtc(startIso, plan.validityMonths);
    const subStatus: UserSubscriptionStatus =
      new Date(expiryIso).getTime() <= nowMs ? 'EXPIRED' : 'ACTIVE';

    let approved = this.getApprovedEmailRecord(mobile);
    const targetEmail = approved?.email || reqRow.email || syntheticEmailForMobile(mobile);

    if (!approved) {
      const apprId = `appr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      db.prepare(
        `INSERT INTO Approved_Emails
         (id, email, mobile_number, full_name, status, is_active, approved_at, added_by, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'APPROVED', 1, ?, ?, ?, ?, ?)`
      ).run(
        apprId,
        targetEmail,
        mobile,
        reqRow.subscriber_name || null,
        approvalDate,
        params.actorEmail,
        params.notes?.trim() || reqRow.notes || null,
        nowIso,
        nowIso
      );
      approved = this.getApprovedEmailRecord(mobile)!;
    } else {
      db.prepare(
        `UPDATE Approved_Emails
         SET status = 'APPROVED',
             is_active = 1,
             approved_at = ?,
             full_name = COALESCE(?, full_name),
             notes = COALESCE(?, notes),
             updated_at = ?
         WHERE id = ?`
      ).run(
        approvalDate,
        reqRow.subscriber_name || null,
        params.notes?.trim() || null,
        nowIso,
        approved.id
      );
    }

    const user = this.ensureUserRecord(
      targetEmail,
      reqRow.subscriber_name || approved.fullName || undefined,
      mobile
    );

    // Close any prior active subscription cleanly while keeping history intact
    db.prepare(
      `UPDATE User_Subscriptions SET status = 'EXPIRED', updated_at = ?
       WHERE (email = ? OR mobile_number = ?) AND status = 'ACTIVE'`
    ).run(nowIso, targetEmail, mobile);

    const subId = `sub_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const txId = `ADMIN-APPR-${Date.now()}`;

    db.prepare(
      `INSERT INTO User_Subscriptions
       (id, user_id, email, mobile_number, plan_id, plan_code, plan_name, validity_months, status, start_date, expiry_date, payment_id, transaction_id, amount_paid, created_by, approved_by_admin_id, approval_date, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      subId,
      user.id,
      targetEmail,
      mobile,
      plan.id,
      plan.code,
      plan.name,
      plan.validityMonths,
      subStatus,
      startIso,
      expiryIso,
      txId,
      plan.priceInr,
      params.actorEmail,
      adminId,
      approvalDate,
      params.notes?.trim() || `Approved by Admin (${plan.validityMonths === 3 ? '3 Months' : '1 Month'})`,
      nowIso,
      nowIso
    );

    db.prepare(
      `UPDATE Subscription_Requests
       SET status = 'APPROVED',
           selected_plan_code = ?,
           selected_plan_name = ?,
           validity_months = ?,
           approval_date = ?,
           start_date = ?,
           expiry_date = ?,
           reviewed_by_admin_id = ?,
           reviewed_by_admin_email = ?,
           notes = COALESCE(?, notes),
           subscription_id = ?,
           approval_popup_acknowledged = 0,
           approval_popup_acknowledged_at = NULL,
           updated_at = ?
       WHERE id = ?`
    ).run(
      plan.code,
      plan.name,
      plan.validityMonths,
      approvalDate,
      startIso,
      expiryIso,
      adminId,
      params.actorEmail,
      params.notes?.trim() || null,
      subId,
      nowIso,
      reqRow.id
    );

    // Clear any other stale PENDING request rows for this mobile number so subscriber is never prompted again
    db.prepare(
      `UPDATE Subscription_Requests
       SET status = 'APPROVED',
           selected_plan_code = COALESCE(selected_plan_code, ?),
           selected_plan_name = COALESCE(selected_plan_name, ?),
           validity_months = COALESCE(validity_months, ?),
           approval_date = ?,
           start_date = ?,
           expiry_date = ?,
           reviewed_by_admin_id = ?,
           reviewed_by_admin_email = ?,
           subscription_id = ?,
           approval_popup_acknowledged = 1,
           approval_popup_acknowledged_at = ?,
           updated_at = ?
       WHERE mobile_number = ? AND status = 'PENDING' AND id != ?`
    ).run(
      plan.code,
      plan.name,
      plan.validityMonths,
      approvalDate,
      startIso,
      expiryIso,
      adminId,
      params.actorEmail,
      subId,
      nowIso,
      nowIso,
      mobile,
      reqRow.id
    );

    // Sync respective subscriber's active login session validity directly to the approved plan expiry_date
    this.syncActiveSubscriberSessionWithPlan({
      email: targetEmail,
      mobileNumber: mobile,
      expiryIso,
      status: subStatus,
      nowIso,
    });

    // Persist canonical fixed-expiry approval record into `subscribers` table
    const approvedAtMs = Date.parse(approvalDate);
    const expiresAtMs = Date.parse(expiryIso);
    this.upsertPersistentSubscriberRecord({
      userId: user.id,
      email: targetEmail,
      mobileNumber: mobile,
      fullName: reqRow.subscriber_name || approved.fullName || null,
      planType: planCodeToPersistentPlanType(plan.code, plan.validityMonths),
      status: subStatus === 'ACTIVE' && expiresAtMs > nowMs ? 'approved' : 'expired',
      approvedAtMs: Number.isFinite(approvedAtMs) ? approvedAtMs : nowMs,
      expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : computeFixedPlanExpiryMs(nowMs, planCodeToPersistentPlanType(plan.code, plan.validityMonths)),
    });

    if (subStatus === 'ACTIVE') {
      try {
        await emailService.sendActivationEmail({
          userId: user.id,
          email: targetEmail,
          subscriptionId: subId,
          planName: plan.name,
          startDate: startIso,
          expiryDate: expiryIso,
          transactionId: txId,
          isRenewal: false,
        });
      } catch {
        // Non-blocking notification outbox fallback
      }
    }

    this.logSubscriptionActivity({
      mobileNumber: mobile,
      requestId: reqRow.id,
      subscriptionId: subId,
      action: 'REQUEST_APPROVED',
      previousStatus: 'PENDING',
      newStatus: 'APPROVED',
      planCode: plan.code,
      actorId: adminId,
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      details: {
        planName: plan.name,
        validityMonths: plan.validityMonths,
        approvalDate,
        startDate: startIso,
        expiryDate: expiryIso,
        subscriptionStatus: subStatus,
      },
      ipAddress: params.ipAddress,
    });

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_SUBSCRIPTION_REQUEST_APPROVED',
      targetEmail,
      entityType: 'Subscription_Requests',
      entityId: reqRow.id,
      details: {
        mobileNumber: mobile,
        planCode: plan.code,
        subscriptionId: subId,
        adminId,
        approvalDate,
        startDate: startIso,
        expiryDate: expiryIso,
      },
      ipAddress: params.ipAddress,
    });

    this.emitRealtimeEvent({
      type: 'APPROVAL_UPDATED',
      id: reqRow.id,
      email: targetEmail,
      mobileNumber: mobile,
      fullName: reqRow.subscriber_name || null,
      status: 'APPROVED',
    });

    this.emitRealtimeEvent({
      type: 'SUBSCRIPTION_UPDATED',
      id: subId,
      email: targetEmail,
      mobileNumber: mobile,
    });

    const updatedReq = db
      .prepare('SELECT * FROM Subscription_Requests WHERE id = ?')
      .get(reqRow.id);
    const updatedSub = db
      .prepare(
        `SELECT us.*, u.full_name, u.phone
         FROM User_Subscriptions us
         LEFT JOIN Users u ON u.id = us.user_id
         WHERE us.id = ?`
      )
      .get(subId);

    return {
      request: this.mapSubscriptionRequestRow(updatedReq),
      subscription: this.mapSubscriptionRow(updatedSub),
      adminId,
    };
  }

  private ensurePendingSubscriptionRequestRecord(params: {
    mobileNumber: string | null | undefined;
    email: string;
    fullName?: string | null;
    notes?: string | null;
    actorEmail: string;
    actorRole: 'ADMIN' | 'SUBSCRIBER' | 'SYSTEM';
    actorId?: string | null;
    ipAddress?: string;
    nowIso: string;
  }): string | null {
    if (!params.mobileNumber) return null;
    const db = getDb();
    const existingPending = db
      .prepare(
        `SELECT id FROM Subscription_Requests
         WHERE mobile_number = ? AND status = 'PENDING'
         LIMIT 1`
      )
      .get(params.mobileNumber) as { id: string } | undefined;
    if (existingPending) return existingPending.id;

    const reqId = `subreq_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    db.prepare(
      `INSERT INTO Subscription_Requests
       (id, mobile_number, subscriber_name, email, status, requested_at, notes, approval_popup_acknowledged, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'PENDING', ?, ?, 0, ?, ?)`
    ).run(
      reqId,
      params.mobileNumber,
      params.fullName || null,
      params.email,
      params.nowIso,
      params.notes || 'Pending admin approval',
      params.nowIso,
      params.nowIso
    );

    this.logSubscriptionActivity({
      mobileNumber: params.mobileNumber,
      requestId: reqId,
      action: 'REQUEST_SUBMITTED',
      previousStatus: null,
      newStatus: 'PENDING',
      actorId: params.actorId || null,
      actorEmail: params.actorEmail,
      actorRole: params.actorRole,
      details: { subscriberName: params.fullName || null, source: 'ADMIN_PENDING_SYNC' },
      ipAddress: params.ipAddress,
    });

    return reqId;
  }

  private syncApprovedSubscriptionRequestRecord(params: {
    mobileNumber: string | null | undefined;
    email: string;
    fullName?: string | null;
    planCode: SubscriptionPlanCode;
    planName: string;
    validityMonths: 1 | 3;
    startIso: string;
    expiryIso: string;
    subscriptionId: string;
    subscriptionStatus: UserSubscriptionStatus;
    adminId: string;
    actorEmail: string;
    notes?: string | null;
    nowIso: string;
  }): string | null {
    if (!params.mobileNumber) return null;
    const db = getDb();
    const pendingRow = db
      .prepare(
        `SELECT id FROM Subscription_Requests
         WHERE mobile_number = ? AND status = 'PENDING'
         ORDER BY requested_at DESC LIMIT 1`
      )
      .get(params.mobileNumber) as { id: string } | undefined;

    if (pendingRow) {
      db.prepare(
        `UPDATE Subscription_Requests
         SET status = 'APPROVED',
             selected_plan_code = ?,
             selected_plan_name = ?,
             validity_months = ?,
             approval_date = ?,
             start_date = ?,
             expiry_date = ?,
             reviewed_by_admin_id = ?,
             reviewed_by_admin_email = ?,
             notes = COALESCE(?, notes),
             subscription_id = ?,
             approval_popup_acknowledged = 0,
             approval_popup_acknowledged_at = NULL,
             updated_at = ?
         WHERE id = ?`
      ).run(
        params.planCode,
        params.planName,
        params.validityMonths,
        params.nowIso,
        params.startIso,
        params.expiryIso,
        params.adminId,
        params.actorEmail,
        params.notes || null,
        params.subscriptionId,
        params.nowIso,
        pendingRow.id
      );
      // Clear any remaining duplicate PENDING rows for the same mobile number
      db.prepare(
        `UPDATE Subscription_Requests
         SET status = 'APPROVED',
             selected_plan_code = COALESCE(selected_plan_code, ?),
             selected_plan_name = COALESCE(selected_plan_name, ?),
             validity_months = COALESCE(validity_months, ?),
             approval_date = ?,
             start_date = ?,
             expiry_date = ?,
             reviewed_by_admin_id = ?,
             reviewed_by_admin_email = ?,
             subscription_id = ?,
             approval_popup_acknowledged = 1,
             approval_popup_acknowledged_at = ?,
             updated_at = ?
         WHERE mobile_number = ? AND status = 'PENDING' AND id != ?`
      ).run(
        params.planCode,
        params.planName,
        params.validityMonths,
        params.nowIso,
        params.startIso,
        params.expiryIso,
        params.adminId,
        params.actorEmail,
        params.subscriptionId,
        params.nowIso,
        params.nowIso,
        params.mobileNumber,
        pendingRow.id
      );
      return pendingRow.id;
    }

    if (params.subscriptionStatus !== 'ACTIVE') {
      return null;
    }

    // Create an approved record so the respective subscriber immediately sees the Approval Popup
    const reqId = `subreq_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    db.prepare(
      `INSERT INTO Subscription_Requests
       (id, mobile_number, subscriber_name, email, status, requested_at, selected_plan_code, selected_plan_name, validity_months, approval_date, start_date, expiry_date, reviewed_by_admin_id, reviewed_by_admin_email, notes, subscription_id, approval_popup_acknowledged, approval_popup_acknowledged_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'APPROVED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`
    ).run(
      reqId,
      params.mobileNumber,
      params.fullName || null,
      params.email,
      params.nowIso,
      params.planCode,
      params.planName,
      params.validityMonths,
      params.nowIso,
      params.startIso,
      params.expiryIso,
      params.adminId,
      params.actorEmail,
      params.notes || `Approved by Admin (${params.validityMonths === 3 ? '3 Months' : '1 Month'})`,
      params.subscriptionId,
      params.nowIso,
      params.nowIso
    );
    return reqId;
  }

  public async approveSubscriberWithPlanByAdmin(params: {
    subscriberRecordId: string;
    planCode: SubscriptionPlanCode;
    startDate?: string;
    notes?: string;
    actorEmail: string;
    ipAddress?: string;
  }): Promise<{
    request: SubscriptionRequestRecord | null;
    subscription: UserSubscriptionRecord;
    adminId: string;
  }> {
    if (params.planCode !== 'MONTHLY' && params.planCode !== 'QUARTERLY') {
      const err: any = new Error('Please select either 1 Month or 3 Months subscription plan.');
      err.statusCode = 400;
      throw err;
    }
    const db = getDb();
    const recRow = db
      .prepare('SELECT * FROM Approved_Emails WHERE id = ?')
      .get(params.subscriberRecordId) as any;
    if (!recRow) {
      const err: any = new Error('Subscriber record not found.');
      err.statusCode = 404;
      throw err;
    }

    const mobile = recRow.mobile_number ? normalizeMobileNumber(recRow.mobile_number) : null;
    if (mobile) {
      const pendingReq = db
        .prepare(
          `SELECT id FROM Subscription_Requests
           WHERE mobile_number = ? AND status = 'PENDING'
           ORDER BY requested_at DESC LIMIT 1`
        )
        .get(mobile) as { id: string } | undefined;
      if (pendingReq) {
        return this.approveSubscriptionRequest({
          requestId: pendingReq.id,
          planCode: params.planCode,
          startDate: params.startDate,
          notes: params.notes,
          actorEmail: params.actorEmail,
          ipAddress: params.ipAddress,
        });
      }
    }

    // Approve & activate subscriber record, then assign the selected 1M / 3M plan via unified pipeline
    this.updateApprovedSubscriberByAdmin({
      actorEmail: params.actorEmail,
      id: recRow.id,
      status: 'APPROVED',
      isActive: true,
      notes: params.notes,
      ipAddress: params.ipAddress,
    });

    const subscription = await this.assignSubscriptionManually({
      actorEmail: params.actorEmail,
      email: recRow.email,
      mobileNumber: mobile || undefined,
      fullName: recRow.full_name || undefined,
      planCode: params.planCode,
      startDate: params.startDate,
      notes: params.notes,
      ipAddress: params.ipAddress,
    });

    const latestReqRow = mobile
      ? db
          .prepare(
            `SELECT * FROM Subscription_Requests
             WHERE mobile_number = ? AND subscription_id = ?
             ORDER BY created_at DESC LIMIT 1`
          )
          .get(mobile, subscription.id)
      : null;

    const adminId = this.getAdminIdByEmail(params.actorEmail) || params.actorEmail;
    return {
      request: latestReqRow ? this.mapSubscriptionRequestRow(latestReqRow) : null,
      subscription,
      adminId,
    };
  }

  public rejectSubscriptionRequest(params: {
    requestId: string;
    reason?: string;
    actorEmail: string;
    ipAddress?: string;
  }): SubscriptionRequestRecord {
    const db = getDb();
    const reqRow = db
      .prepare('SELECT * FROM Subscription_Requests WHERE id = ?')
      .get(params.requestId) as any;

    if (!reqRow) {
      const err: any = new Error('Subscription request not found.');
      err.statusCode = 404;
      throw err;
    }

    if (reqRow.status !== 'PENDING') {
      const err: any = new Error(
        `Subscription request has already been ${String(reqRow.status).toLowerCase()}.`
      );
      err.statusCode = 409;
      err.errorCode = 'REQUEST_ALREADY_PROCESSED';
      throw err;
    }

    const nowIso = new Date().toISOString();
    const adminId = this.getAdminIdByEmail(params.actorEmail) || params.actorEmail;
    const reason = params.reason?.trim() || 'Rejected by Administrator';
    const mobile = reqRow.mobile_number;
    const approved = this.getApprovedEmailRecord(mobile);
    const targetEmail = approved?.email || reqRow.email || syntheticEmailForMobile(mobile);

    db.prepare(
      `UPDATE Subscription_Requests
       SET status = 'REJECTED',
           reviewed_by_admin_id = ?,
           reviewed_by_admin_email = ?,
           rejection_reason = ?,
           approval_date = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(adminId, params.actorEmail, reason, nowIso, nowIso, reqRow.id);

    const hasCurrentActiveSub = Boolean(
      db
        .prepare(
          `SELECT id FROM User_Subscriptions
           WHERE (email = ? OR mobile_number = ?) AND status = 'ACTIVE' AND expiry_date > ?
           LIMIT 1`
        )
        .get(targetEmail, mobile, nowIso)
    );

    if (approved && approved.status !== 'BLOCKED' && !hasCurrentActiveSub) {
      db.prepare(
        `UPDATE Approved_Emails
         SET status = 'REJECTED', is_active = 0, approved_at = NULL, notes = ?, updated_at = ?
         WHERE id = ?`
      ).run(reason, nowIso, approved.id);
    }

    const prevUser = !hasCurrentActiveSub
      ? (db
          .prepare('SELECT id, active_session_id, active_device_id FROM Users WHERE email = ? OR phone = ?')
          .get(targetEmail, mobile) as
          | { id: string; active_session_id: string | null; active_device_id: string | null }
          | undefined)
      : undefined;

    if (prevUser?.active_session_id) {
      db.prepare(
        `UPDATE Users
         SET active_session_id = NULL,
             active_token_hash = NULL,
             session_terminated_reason = 'ACCOUNT_REJECTED',
             session_terminated_at = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(nowIso, nowIso, prevUser.id);

      this.emitRealtimeEvent({
        type: 'SESSION_TERMINATED',
        id: prevUser.id,
        email: targetEmail,
        mobileNumber: mobile,
        terminatedSessionId: prevUser.active_session_id,
        deviceId: prevUser.active_device_id || null,
        reason: 'ACCOUNT_REJECTED',
      });
    }

    this.logSubscriptionActivity({
      mobileNumber: mobile,
      requestId: reqRow.id,
      action: 'REQUEST_REJECTED',
      previousStatus: 'PENDING',
      newStatus: 'REJECTED',
      actorId: adminId,
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      details: { reason },
      ipAddress: params.ipAddress,
    });

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_SUBSCRIPTION_REQUEST_REJECTED',
      targetEmail,
      entityType: 'Subscription_Requests',
      entityId: reqRow.id,
      details: { mobileNumber: mobile, adminId, reason },
      ipAddress: params.ipAddress,
    });

    this.emitRealtimeEvent({
      type: 'APPROVAL_UPDATED',
      id: reqRow.id,
      email: targetEmail,
      mobileNumber: mobile,
      fullName: reqRow.subscriber_name || null,
      status: 'REJECTED',
    });

    const updated = db
      .prepare('SELECT * FROM Subscription_Requests WHERE id = ?')
      .get(reqRow.id);
    return this.mapSubscriptionRequestRow(updated);
  }

  public acknowledgeApprovalPopup(params: {
    mobileNumber?: string;
    requestId?: string;
    email?: string;
    ipAddress?: string;
  }): { acknowledged: boolean; requestId: string | null } {
    const db = getDb();
    let mobile = params.mobileNumber?.trim()
      ? normalizeMobileNumber(params.mobileNumber)
      : '';

    if (!mobile && params.email) {
      const approved = this.getApprovedEmailRecord(params.email);
      mobile = approved?.mobileNumber || '';
    }

    if (!mobile) {
      const err: any = new Error('Registered mobile number is required to acknowledge approval.');
      err.statusCode = 400;
      throw err;
    }

    let reqRow: any = null;
    if (params.requestId) {
      reqRow = db
        .prepare('SELECT * FROM Subscription_Requests WHERE id = ?')
        .get(params.requestId);
      if (reqRow && reqRow.mobile_number !== mobile) {
        const err: any = new Error('Approval notification does not belong to this subscriber.');
        err.statusCode = 403;
        throw err;
      }
    } else {
      reqRow = db
        .prepare(
          `SELECT * FROM Subscription_Requests
           WHERE mobile_number = ? AND status = 'APPROVED' AND approval_popup_acknowledged = 0
           ORDER BY approval_date DESC, updated_at DESC LIMIT 1`
        )
        .get(mobile);
    }

    if (!reqRow) {
      return { acknowledged: false, requestId: null };
    }

    const nowIso = new Date().toISOString();
    // Mark all approved approval popups for this mobile number as acknowledged
    // so the subscriber is not repeatedly prompted during their active subscription
    db.prepare(
      `UPDATE Subscription_Requests
       SET approval_popup_acknowledged = 1,
           approval_popup_acknowledged_at = ?,
           updated_at = ?
       WHERE mobile_number = ? AND status = 'APPROVED' AND approval_popup_acknowledged = 0`
    ).run(nowIso, nowIso, reqRow.mobile_number);

    this.logSubscriptionActivity({
      mobileNumber: reqRow.mobile_number,
      requestId: reqRow.id,
      subscriptionId: reqRow.subscription_id || null,
      action: 'APPROVAL_POPUP_ACKNOWLEDGED',
      previousStatus: 'APPROVED',
      newStatus: 'APPROVED',
      planCode: reqRow.selected_plan_code || null,
      actorEmail: reqRow.email || reqRow.mobile_number,
      actorRole: 'SUBSCRIBER',
      details: { acknowledgedAt: nowIso },
      ipAddress: params.ipAddress,
    });

    return { acknowledged: true, requestId: reqRow.id };
  }

  // Payment Gateway: Create Razorpay Order / Checkout Session (Approved & verified user only)
  public async createPaymentOrder(params: {
    email: string;
    planCode: SubscriptionPlanCode;
    ipAddress?: string;
  }): Promise<{
    orderId: string;
    paymentId: string;
    invoiceNumber: string;
    amountInr: number;
    currency: string;
    plan: SubscriptionPlanRecord;
    razorpayLink: string;
    razorpayKeyId: string | null;
    checkoutProofSignature: string;
    projectedStartDate: string;
    projectedExpiryDate: string;
  }> {
    const cleanEmail = normalizeEmail(params.email);
    const isAdmin = this.isAdminEmail(cleanEmail);
    const approved = this.getApprovedEmailRecord(cleanEmail);

    if (!isAdmin && (!approved || approved.status !== 'APPROVED')) {
      const err: any = new Error(UNAUTHORIZED_EMAIL_MSG);
      err.statusCode = 403;
      throw err;
    }

    const db = getDb();
    const user = this.ensureUserRecord(cleanEmail);
    const plan = this.getPlanByCode(params.planCode);
    const nowIso = new Date().toISOString();

    const activeSub = db
      .prepare(
        `SELECT expiry_date FROM User_Subscriptions WHERE email = ? AND status = 'ACTIVE' AND expiry_date > ? ORDER BY expiry_date DESC LIMIT 1`
      )
      .get(cleanEmail, nowIso) as { expiry_date: string } | undefined;

    const projectedStartDate = activeSub ? activeSub.expiry_date : nowIso;
    const projectedExpiryDate = addCalendarMonthsUtc(projectedStartDate, plan.validityMonths);

    let razorpayOrderId = `order_pb_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const rzpKeyId = process.env.RAZORPAY_KEY_ID || null;
    const rzpKeySecret = process.env.RAZORPAY_KEY_SECRET || null;

    if (rzpKeyId && rzpKeySecret) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4500);
      try {
        const auth = Buffer.from(`${rzpKeyId}:${rzpKeySecret}`).toString('base64');
        const res = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount: plan.priceInr * 100,
            currency: 'INR',
            receipt: `rcpt_${Date.now()}`,
            notes: { email: cleanEmail, planCode: plan.code },
          }),
          signal: controller.signal,
        });
        if (res.ok) {
          const rzpOrder = (await res.json()) as { id?: string };
          if (rzpOrder.id) razorpayOrderId = rzpOrder.id;
        }
      } catch (err) {
        console.warn('[Razorpay] Order API unreachable, falling back to razorpay.me link order:', err);
      } finally {
        clearTimeout(timeoutId);
      }
    }

    const paymentId = `payrec_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const invoiceNumber = `INV-PB-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}`;
    const paymentLink = `${RAZORPAY_BASE_LINK}/${plan.priceInr}`;

    db.prepare(
      `INSERT INTO Payments
       (id, user_id, email, plan_id, plan_code, amount_inr, currency, gateway, payment_link, razorpay_order_id, invoice_number, status, raw_payload_encrypted, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'INR', 'RAZORPAY', ?, ?, ?, 'CREATED', ?, ?)`
    ).run(
      paymentId,
      user.id,
      cleanEmail,
      plan.id,
      plan.code,
      plan.priceInr,
      paymentLink,
      razorpayOrderId,
      invoiceNumber,
      encryptSensitivePayload({ email: cleanEmail, planCode: plan.code, amountInr: plan.priceInr, orderId: razorpayOrderId }),
      nowIso
    );

    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
      action: 'PAYMENT_ORDER_CREATED',
      targetEmail: cleanEmail,
      entityType: 'Payments',
      entityId: paymentId,
      details: { orderId: razorpayOrderId, planCode: plan.code, amountInr: plan.priceInr, invoiceNumber },
      ipAddress: params.ipAddress,
    });

    return {
      orderId: razorpayOrderId,
      paymentId,
      invoiceNumber,
      amountInr: plan.priceInr,
      currency: 'INR',
      plan,
      razorpayLink: paymentLink,
      razorpayKeyId: rzpKeyId,
      checkoutProofSignature: computeCheckoutProofSignature(razorpayOrderId, cleanEmail, plan.priceInr),
      projectedStartDate,
      projectedExpiryDate,
    };
  }

  // Verify Payment Signature & Activate/Renew Subscription (Idempotent + Handles Failure)
  public async verifyAndActivatePayment(params: {
    authenticatedEmail: string;
    orderId: string;
    transactionId: string;
    razorpaySignature?: string;
    checkoutProofSignature?: string;
    simulateStatus?: 'SUCCESS' | 'FAILED';
    failureReason?: string;
    ipAddress?: string;
  }): Promise<{
    success: boolean;
    duplicateIgnored?: boolean;
    payment: PaymentRecord;
    subscription?: UserSubscriptionRecord;
    session: SubscriptionSessionResponse;
  }> {
    const cleanEmail = normalizeEmail(params.authenticatedEmail);
    const isAdmin = this.isAdminEmail(cleanEmail);
    const approved = this.getApprovedEmailRecord(cleanEmail);

    if (!isAdmin && (!approved || approved.status !== 'APPROVED')) {
      const err: any = new Error(UNAUTHORIZED_EMAIL_MSG);
      err.statusCode = 403;
      throw err;
    }

    const db = getDb();
    const orderRow = db
      .prepare('SELECT * FROM Payments WHERE razorpay_order_id = ? AND email = ?')
      .get(params.orderId, cleanEmail) as any;

    if (!orderRow) {
      throw new Error('Payment order not found for your verified email.');
    }

    const nowIso = new Date().toISOString();

    // Idempotent duplicate callback handling
    if (orderRow.status === 'PAID') {
      const existingSub = db
        .prepare(
          `SELECT us.*, u.full_name, u.phone
           FROM User_Subscriptions us
           LEFT JOIN Users u ON u.id = us.user_id
           WHERE us.payment_id = ? LIMIT 1`
        )
        .get(orderRow.id) as any;
      return {
        success: true,
        duplicateIgnored: true,
        payment: this.mapPaymentRow(orderRow),
        subscription: existingSub ? this.mapSubscriptionRow(existingSub) : undefined,
        session: this.buildSessionResponse(cleanEmail),
      };
    }

    const cleanTxId = String(params.transactionId || '').trim();
    if (cleanTxId) {
      const duplicateTx = db
        .prepare(`SELECT id FROM Payments WHERE razorpay_payment_id = ? AND id != ? AND status = 'PAID'`)
        .get(cleanTxId, orderRow.id) as { id: string } | undefined;
      if (duplicateTx) {
        this.logAudit({
          actorEmail: cleanEmail,
          actorRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
          action: 'DUPLICATE_PAYMENT_CALLBACK_IGNORED',
          targetEmail: cleanEmail,
          entityType: 'Payments',
          entityId: orderRow.id,
          details: { transactionId: cleanTxId },
          ipAddress: params.ipAddress,
        });
        const err: any = new Error('Duplicate transaction ID detected. This payment has already been processed.');
        err.statusCode = 409;
        throw err;
      }
    }

    const plan = this.getPlanByCode(orderRow.plan_code);

    // Handle explicit payment failure -> No activation!
    if (params.simulateStatus === 'FAILED') {
      const reason = params.failureReason || 'Payment declined or cancelled at gateway.';
      db.prepare(
        `UPDATE Payments SET status = 'FAILED', failure_reason = ?, transaction_id = ?, verified_at = ? WHERE id = ?`
      ).run(reason, cleanTxId || null, nowIso, orderRow.id);

      await emailService.sendPaymentReceiptEmail({
        userId: orderRow.user_id,
        email: cleanEmail,
        planName: plan.name,
        amountInr: orderRow.amount_inr,
        transactionId: cleanTxId || orderRow.razorpay_order_id,
        invoiceNumber: orderRow.invoice_number,
        success: false,
        reason,
      });

      this.logAudit({
        actorEmail: cleanEmail,
        actorRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
        action: 'PAYMENT_FAILED_NO_ACTIVATION',
        targetEmail: cleanEmail,
        entityType: 'Payments',
        entityId: orderRow.id,
        details: { orderId: params.orderId, reason },
        ipAddress: params.ipAddress,
      });

      return {
        success: false,
        payment: this.mapPaymentRow(db.prepare('SELECT * FROM Payments WHERE id = ?').get(orderRow.id)),
        session: this.buildSessionResponse(cleanEmail),
      };
    }

    // Verify backend signature
    const hasRazorpaySecret = Boolean(process.env.RAZORPAY_KEY_SECRET);
    const validRzpSig = hasRazorpaySecret
      ? verifyRazorpaySignature(params.orderId, cleanTxId, params.razorpaySignature || '')
      : false;
    const validCheckoutProof =
      !hasRazorpaySecret &&
      Boolean(params.checkoutProofSignature) &&
      verifyCheckoutProofSignature(params.orderId, cleanEmail, Number(orderRow.amount_inr), params.checkoutProofSignature!);

    if (!cleanTxId || cleanTxId.length < 6 || (!validRzpSig && !validCheckoutProof)) {
      const reason = !cleanTxId || cleanTxId.length < 6
        ? 'Valid Razorpay Payment ID / UTR reference (min 6 chars) is required.'
        : 'Invalid backend payment signature.';

      db.prepare(
        `UPDATE Payments SET status = 'FAILED', failure_reason = ?, verified_at = ? WHERE id = ?`
      ).run(reason, nowIso, orderRow.id);

      await emailService.sendPaymentReceiptEmail({
        userId: orderRow.user_id,
        email: cleanEmail,
        planName: plan.name,
        amountInr: orderRow.amount_inr,
        transactionId: cleanTxId || 'INVALID',
        invoiceNumber: orderRow.invoice_number,
        success: false,
        reason,
      });

      this.logAudit({
        actorEmail: cleanEmail,
        actorRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
        action: 'PAYMENT_SIGNATURE_INVALID',
        targetEmail: cleanEmail,
        entityType: 'Payments',
        entityId: orderRow.id,
        details: { orderId: params.orderId, reason },
        ipAddress: params.ipAddress,
      });

      const err: any = new Error(reason);
      err.statusCode = 400;
      throw err;
    }

    // Payment verified! Mark PAID and activate/extend subscription atomically
    db.prepare(
      `UPDATE Payments
       SET status = 'PAID', razorpay_payment_id = ?, razorpay_signature = ?, transaction_id = ?,
           raw_payload_encrypted = ?, verified_at = ?
       WHERE id = ?`
    ).run(
      cleanTxId,
      params.razorpaySignature || params.checkoutProofSignature || '',
      cleanTxId,
      encryptSensitivePayload({
        orderId: params.orderId,
        paymentId: cleanTxId,
        amountInr: orderRow.amount_inr,
        email: cleanEmail,
        verifiedAt: nowIso,
      }),
      nowIso,
      orderRow.id
    );

    const existingActive = db
      .prepare(
        `SELECT * FROM User_Subscriptions WHERE email = ? AND status = 'ACTIVE' AND expiry_date > ? ORDER BY expiry_date DESC LIMIT 1`
      )
      .get(cleanEmail, nowIso) as any;

    const priorAnySub = db
      .prepare(`SELECT id FROM User_Subscriptions WHERE email = ? LIMIT 1`)
      .get(cleanEmail) as { id: string } | undefined;

    let subId: string;
    let startDate: string;
    let expiryDate: string;
    const isRenewal = Boolean(priorAnySub);

    const userPhoneRow = db.prepare('SELECT phone FROM Users WHERE id = ?').get(orderRow.user_id) as
      | { phone: string | null }
      | undefined;
    const subscriberMobile = approved?.mobileNumber || userPhoneRow?.phone || null;

    if (existingActive) {
      // Renewing active subscription: extend from current expiry_date using calendar months
      subId = existingActive.id;
      startDate = existingActive.start_date;
      expiryDate = addCalendarMonthsUtc(existingActive.expiry_date, plan.validityMonths);
      db.prepare(
        `UPDATE User_Subscriptions
         SET mobile_number = COALESCE(mobile_number, ?),
             plan_id = ?, plan_code = ?, plan_name = ?, validity_months = ?,
             expiry_date = ?, payment_id = ?, transaction_id = ?, amount_paid = amount_paid + ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        subscriberMobile,
        plan.id,
        plan.code,
        plan.name,
        plan.validityMonths,
        expiryDate,
        orderRow.id,
        cleanTxId,
        orderRow.amount_inr,
        nowIso,
        subId
      );
    } else {
      // Fresh activation (keeps expired history intact in User_Subscriptions!)
      subId = `sub_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      startDate = nowIso;
      expiryDate = addCalendarMonthsUtc(startDate, plan.validityMonths);
      db.prepare(
        `INSERT INTO User_Subscriptions
         (id, user_id, email, mobile_number, plan_id, plan_code, plan_name, validity_months, status, start_date, expiry_date, payment_id, transaction_id, amount_paid, created_by, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        subId,
        orderRow.user_id,
        cleanEmail,
        subscriberMobile,
        plan.id,
        plan.code,
        plan.name,
        plan.validityMonths,
        startDate,
        expiryDate,
        orderRow.id,
        cleanTxId,
        orderRow.amount_inr,
        cleanEmail,
        `Activated via Razorpay (${orderRow.invoice_number})`,
        nowIso,
        nowIso
      );
    }

    this.syncActiveSubscriberSessionWithPlan({
      email: cleanEmail,
      mobileNumber: subscriberMobile,
      expiryIso: expiryDate,
      status: 'ACTIVE',
      nowIso,
    });

    this.upsertPersistentSubscriberRecord({
      userId: orderRow.user_id,
      email: cleanEmail,
      mobileNumber: subscriberMobile,
      fullName: approved?.fullName || null,
      planType: planCodeToPersistentPlanType(plan.code, plan.validityMonths),
      status: 'approved',
      approvedAtMs: Date.parse(startDate) || Date.now(),
      expiresAtMs: Date.parse(expiryDate) || computeFixedPlanExpiryMs(Date.now(), planCodeToPersistentPlanType(plan.code, plan.validityMonths)),
    });

    await emailService.sendPaymentReceiptEmail({
      userId: orderRow.user_id,
      email: cleanEmail,
      planName: plan.name,
      amountInr: orderRow.amount_inr,
      transactionId: cleanTxId,
      invoiceNumber: orderRow.invoice_number,
      success: true,
    });

    await emailService.sendActivationEmail({
      userId: orderRow.user_id,
      email: cleanEmail,
      subscriptionId: subId,
      planName: plan.name,
      startDate,
      expiryDate,
      transactionId: cleanTxId,
      isRenewal,
    });

    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: isAdmin ? 'ADMIN' : 'SUBSCRIBER',
      action: isRenewal ? 'SUBSCRIPTION_RENEWED_VIA_PAYMENT' : 'SUBSCRIPTION_ACTIVATED_VIA_PAYMENT',
      targetEmail: cleanEmail,
      entityType: 'User_Subscriptions',
      entityId: subId,
      details: { planCode: plan.code, transactionId: cleanTxId, invoiceNumber: orderRow.invoice_number, expiryDate },
      ipAddress: params.ipAddress,
    });

    this.emitRealtimeEvent({
      type: 'SUBSCRIPTION_UPDATED',
      id: subId,
      email: cleanEmail,
      mobileNumber: subscriberMobile,
    });

    const subRow = db
      .prepare(
        `SELECT us.*, u.full_name, u.phone
         FROM User_Subscriptions us
         LEFT JOIN Users u ON u.id = us.user_id
         WHERE us.id = ?`
      )
      .get(subId);
    const payRow = db.prepare('SELECT * FROM Payments WHERE id = ?').get(orderRow.id);

    return {
      success: true,
      payment: this.mapPaymentRow(payRow),
      subscription: this.mapSubscriptionRow(subRow),
      session: this.buildSessionResponse(cleanEmail),
    };
  }

  // Lightweight Admin summary counts for badge polling & SSE initial handshake
  public getAdminSummaryCounts(): {
    pendingApprovalCount: number;
    pendingSubscriptionRequestsCount: number;
    approvedCount: number;
    activeSubscriptionsCount: number;
    expiredSubscriptionsCount: number;
    rejectedRequestsCount: number;
    timestamp: string;
  } {
    const db = getDb();
    const nowIso = new Date().toISOString();
    const pendingReq =
      (db.prepare(`SELECT COUNT(*) AS cnt FROM Subscription_Requests WHERE status = 'PENDING'`).get() as { cnt: number } | undefined)
        ?.cnt || 0;
    const pendingEmails =
      (db.prepare(`SELECT COUNT(*) AS cnt FROM Approved_Emails WHERE status = 'PENDING'`).get() as { cnt: number } | undefined)
        ?.cnt || 0;
    const approvedCount =
      (db.prepare(`SELECT COUNT(*) AS cnt FROM Approved_Emails WHERE status = 'APPROVED'`).get() as { cnt: number } | undefined)
        ?.cnt || 0;
    const activeSubs =
      (db
        .prepare(`SELECT COUNT(*) AS cnt FROM User_Subscriptions WHERE status = 'ACTIVE' AND expiry_date > ?`)
        .get(nowIso) as { cnt: number } | undefined)?.cnt || 0;
    const expiredSubs =
      (db
        .prepare(`SELECT COUNT(*) AS cnt FROM User_Subscriptions WHERE status = 'EXPIRED' OR (status = 'ACTIVE' AND expiry_date <= ?)`)
        .get(nowIso) as { cnt: number } | undefined)?.cnt || 0;
    const rejectedReqs =
      (db.prepare(`SELECT COUNT(*) AS cnt FROM Subscription_Requests WHERE status = 'REJECTED'`).get() as { cnt: number } | undefined)
        ?.cnt || 0;

    return {
      pendingApprovalCount: Math.max(Number(pendingReq), Number(pendingEmails)),
      pendingSubscriptionRequestsCount: Number(pendingReq),
      approvedCount: Number(approvedCount),
      activeSubscriptionsCount: Number(activeSubs),
      expiredSubscriptionsCount: Number(expiredSubs),
      rejectedRequestsCount: Number(rejectedReqs),
      timestamp: nowIso,
    };
  }

  // Admin Operations
  public getAdminDashboardData(): AdminDashboardData {
    const db = getDb();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    this.syncOverdueSubscriptions();

    // First keep active subscriber session_expires_at aligned with any extended/renewed active plan expiry_date
    db.prepare(
      `UPDATE Users
       SET session_expires_at = (
         SELECT MAX(us.expiry_date)
         FROM User_Subscriptions us
         WHERE (us.email = Users.email OR (Users.phone IS NOT NULL AND us.mobile_number = Users.phone))
           AND us.status = 'ACTIVE'
           AND us.expiry_date > ?
       ),
       updated_at = ?
       WHERE active_session_id IS NOT NULL
         AND EXISTS (
           SELECT 1
           FROM User_Subscriptions us
           WHERE (us.email = Users.email OR (Users.phone IS NOT NULL AND us.mobile_number = Users.phone))
             AND us.status = 'ACTIVE'
             AND us.expiry_date > ?
         )
         AND (
           session_expires_at IS NULL
           OR session_expires_at < (
             SELECT MAX(us.expiry_date)
             FROM User_Subscriptions us
             WHERE (us.email = Users.email OR (Users.phone IS NOT NULL AND us.mobile_number = Users.phone))
               AND us.status = 'ACTIVE'
               AND us.expiry_date > ?
           )
         )`
    ).run(nowIso, nowIso, nowIso, nowIso);

    // Expire only truly stale non-Admin subscriber sessions that do not have an active unexpired subscription
    db.prepare(
      `UPDATE Users
       SET active_session_id = NULL,
           active_token_hash = NULL,
           session_terminated_reason = COALESCE(session_terminated_reason, 'SESSION_EXPIRED'),
           session_terminated_at = COALESCE(session_terminated_at, ?),
           updated_at = ?
       WHERE active_session_id IS NOT NULL
         AND session_expires_at IS NOT NULL
         AND session_expires_at <= ?
         AND NOT EXISTS (
           SELECT 1 FROM Admin_Users au WHERE au.email = Users.email AND au.is_active = 1
         )
         AND NOT EXISTS (
           SELECT 1
           FROM User_Subscriptions us
           WHERE (us.email = Users.email OR (Users.phone IS NOT NULL AND us.mobile_number = Users.phone))
             AND us.status = 'ACTIVE'
             AND us.expiry_date > ?
         )`
    ).run(nowIso, nowIso, nowIso, nowIso);

    const plans = this.getPlans();
    const approvedRows = db
      .prepare(
        `SELECT * FROM Approved_Emails
         ORDER BY CASE WHEN status = 'PENDING' THEN 0 ELSE 1 END, updated_at DESC`
      )
      .all() as any[];

    const userRows = db
      .prepare(
        `SELECT id, email, phone, active_session_id, active_device_id, active_device_label,
                session_started_at, session_expires_at, session_terminated_reason, session_terminated_at,
                last_login_at, last_seen_at, last_login_ip
         FROM Users`
      )
      .all() as any[];
    const userByEmail = new Map<string, any>();
    for (const u of userRows) {
      userByEmail.set(normalizeEmail(u.email), u);
    }

    const subRows = db
      .prepare(
        `SELECT us.*, u.full_name, u.phone
         FROM User_Subscriptions us
         LEFT JOIN Users u ON u.id = us.user_id
         ORDER BY us.created_at DESC`
      )
      .all() as any[];
    const subscriptions = subRows.map((r) => this.mapSubscriptionRow(r));

    const latestSubByEmail = new Map<string, UserSubscriptionRecord>();
    for (const sub of subscriptions) {
      if (!latestSubByEmail.has(sub.email)) {
        latestSubByEmail.set(sub.email, sub);
      } else if (
        sub.status === 'ACTIVE' &&
        latestSubByEmail.get(sub.email)?.status !== 'ACTIVE'
      ) {
        latestSubByEmail.set(sub.email, sub);
      }
    }

    const approvedEmails: ApprovedEmailRecord[] = approvedRows.map((r) => {
      const base = this.mapApprovedRow(r);
      const latest = latestSubByEmail.get(base.email) || null;
      let u = userByEmail.get(base.email);
      if (!u) {
        const ensured = this.ensureUserRecord(
          base.email,
          base.fullName || undefined,
          base.mobileNumber || null
        );
        u = { id: ensured.id };
      }
      const isSessionUnexpired =
        !u?.session_expires_at || new Date(u.session_expires_at).getTime() > now;
      const isOnline = Boolean(u?.active_session_id && isSessionUnexpired);
      const sessionInfo: SubscriberSessionSummary = {
        isOnline,
        activeSessionId: isOnline ? u.active_session_id : null,
        activeDeviceId: u?.active_device_id || null,
        activeDeviceLabel: u?.active_device_label || null,
        sessionStartedAt: isOnline ? u?.session_started_at || null : null,
        sessionExpiresAt: isOnline ? u?.session_expires_at || null : null,
        lastLoginAt: u?.last_login_at || null,
        lastSeenAt: u?.last_seen_at || null,
        lastLoginIp: u?.last_login_ip || null,
        lastTerminatedReason: u?.session_terminated_reason || null,
        lastTerminatedAt: u?.session_terminated_at || null,
      };
      return {
        ...base,
        subscriberId: u?.id || null,
        latestSubscription: latest
          ? {
              id: latest.id,
              planCode: latest.planCode,
              planName: latest.planName,
              validityMonths: latest.validityMonths,
              status: latest.status,
              startDate: latest.startDate,
              expiryDate: latest.expiryDate,
              daysRemaining: latest.daysRemaining,
            }
          : null,
        sessionInfo,
      };
    });

    const paymentRows = db.prepare('SELECT * FROM Payments ORDER BY created_at DESC LIMIT 200').all() as any[];
    const payments = paymentRows.map((r) => this.mapPaymentRow(r));

    const notifRows = db
      .prepare('SELECT * FROM Subscription_Notifications ORDER BY sent_at DESC LIMIT 150')
      .all() as any[];
    const notifications: SubscriptionNotificationRecord[] = notifRows.map((r) => ({
      id: r.id,
      userId: r.user_id || null,
      email: r.email,
      subscriptionId: r.subscription_id || null,
      notificationType: r.notification_type,
      subject: r.subject,
      body: r.body,
      channel: r.channel,
      deliveryStatus: r.delivery_status,
      errorMessage: r.error_message || null,
      sentAt: r.sent_at,
    }));

    const auditRows = db.prepare('SELECT * FROM Audit_Logs ORDER BY created_at DESC LIMIT 150').all() as any[];
    const auditLogs: AuditLogRecord[] = auditRows.map((r) => ({
      id: r.id,
      actorEmail: r.actor_email,
      actorRole: r.actor_role,
      action: r.action,
      targetEmail: r.target_email || null,
      entityType: r.entity_type,
      entityId: r.entity_id || null,
      detailsJson: r.details_json,
      ipAddress: r.ip_address || null,
      createdAt: r.created_at,
    }));

    const inviteRows = db
      .prepare('SELECT * FROM Subscriber_Invite_Links ORDER BY created_at DESC LIMIT 100')
      .all() as any[];
    const inviteLinks: SubscriberInviteLinkRecord[] = inviteRows.map((r) => this.mapInviteLinkRow(r));

    const requestRows = db
      .prepare(
        `SELECT * FROM Subscription_Requests
         ORDER BY CASE WHEN status = 'PENDING' THEN 0 ELSE 1 END, requested_at DESC
         LIMIT 500`
      )
      .all() as any[];
    const subscriptionRequests: SubscriptionRequestRecord[] = requestRows.map((r) =>
      this.mapSubscriptionRequestRow(r)
    );

    const activityRows = db
      .prepare('SELECT * FROM Subscription_Activity_Log ORDER BY created_at DESC LIMIT 300')
      .all() as any[];
    const subscriptionActivityLog: SubscriptionActivityLogRecord[] = activityRows.map((r) =>
      this.mapActivityLogRow(r)
    );

    const activeSubs = subscriptions.filter((s) => s.status === 'ACTIVE');
    const paidPayments = payments.filter((p) => p.status === 'PAID');
    const manualRevenue = subscriptions
      .filter((s) => !s.paymentId)
      .reduce((acc, s) => acc + (s.amountPaid || 0), 0);

    const subscriberEntries = approvedEmails.filter((e) => e.email !== DEFAULT_ADMIN_EMAIL);
    const pendingRequestsCount = subscriptionRequests.filter((r) => r.status === 'PENDING').length;
    const rejectedRequestsCount = subscriptionRequests.filter((r) => r.status === 'REJECTED').length;

    return {
      adminEmail: DEFAULT_ADMIN_EMAIL,
      razorpayBaseLink: RAZORPAY_BASE_LINK,
      smtpConfigured: emailService.isSmtpConfigured(),
      razorpayKeysConfigured: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
      plans,
      approvedEmails,
      inviteLinks,
      subscriptions,
      subscriptionRequests,
      subscriptionActivityLog,
      payments,
      notifications,
      auditLogs,
      summary: {
        totalApprovedEmails: subscriberEntries.filter((e) => e.status === 'APPROVED').length,
        pendingApprovalCount: Math.max(
          subscriberEntries.filter((e) => e.status === 'PENDING').length,
          pendingRequestsCount
        ),
        blockedEmailCount: subscriberEntries.filter(
          (e) => e.status === 'BLOCKED' || e.status === 'REJECTED'
        ).length,
        rejectedCount: subscriberEntries.filter((e) => e.status === 'REJECTED').length,
        activeMobileCount: subscriberEntries.filter(
          (e) => e.status === 'APPROVED' && e.isActive
        ).length,
        inactiveMobileCount: subscriberEntries.filter(
          (e) => !e.isActive || e.status === 'BLOCKED'
        ).length,
        activeSessionCount: subscriberEntries.filter((e) => e.sessionInfo?.isOnline).length,
        activeSubscriptionsCount: activeSubs.length,
        monthlyActiveCount: activeSubs.filter((s) => s.planCode === 'MONTHLY').length,
        quarterlyActiveCount: activeSubs.filter((s) => s.planCode === 'QUARTERLY').length,
        expiringSoonCount: activeSubs.filter((s) => s.daysRemaining <= 7).length,
        expiredSubscriptionsCount: subscriptions.filter((s) => s.status === 'EXPIRED').length,
        suspendedOrCancelledCount: subscriptions.filter(
          (s) => s.status === 'SUSPENDED' || s.status === 'CANCELLED'
        ).length,
        totalRevenueInr:
          paidPayments.reduce((sum, p) => sum + p.amountInr, 0) + manualRevenue,
        failedPaymentsCount: payments.filter((p) => p.status === 'FAILED').length,
        pendingRequestsCount,
        rejectedRequestsCount,
      },
    };
  }

  private mapInviteLinkRow(r: any): SubscriberInviteLinkRecord {
    return {
      id: r.id,
      code: r.code,
      campaignName: r.campaign_name,
      targetPlan: (r.target_plan || 'ALL') as InviteTargetPlan,
      targetMobile: r.target_mobile || null,
      welcomeNote: r.welcome_note || null,
      isActive: Boolean(r.is_active),
      clicksCount: Number(r.clicks_count || 0),
      approvalRequestsCount: Number(r.approval_requests_count || 0),
      createdBy: r.created_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  public createInviteLink(params: {
    actorEmail: string;
    campaignName?: string;
    targetPlan?: InviteTargetPlan;
    targetMobile?: string;
    welcomeNote?: string;
    customCode?: string;
    ipAddress?: string;
  }): SubscriberInviteLinkRecord {
    const db = getDb();
    const nowIso = new Date().toISOString();
    const campaignName =
      String(params.campaignName || '').trim() || `Target Audience ${nowIso.slice(0, 10)}`;
    const targetPlan: InviteTargetPlan =
      params.targetPlan === 'MONTHLY' || params.targetPlan === 'QUARTERLY'
        ? params.targetPlan
        : 'ALL';
    const targetMobile = params.targetMobile?.trim()
      ? normalizeMobileNumber(params.targetMobile)
      : null;
    const welcomeNote = params.welcomeNote?.trim() || null;

    const rawSlug = params.customCode?.trim() || campaignName;
    const baseSlug = rawSlug
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    let code = baseSlug || `pb-${crypto.randomBytes(3).toString('hex')}`;

    const existing = db
      .prepare('SELECT id FROM Subscriber_Invite_Links WHERE code = ?')
      .get(code) as { id: string } | undefined;
    if (existing) {
      code = `${baseSlug || 'pb'}-${crypto.randomBytes(2).toString('hex')}`;
    }

    const id = `inv_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    db.prepare(
      `INSERT INTO Subscriber_Invite_Links
       (id, code, campaign_name, target_plan, target_mobile, welcome_note, is_active, clicks_count, approval_requests_count, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?, ?)`
    ).run(id, code, campaignName, targetPlan, targetMobile, welcomeNote, params.actorEmail, nowIso, nowIso);

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_CREATED_INVITE_LINK',
      targetEmail: targetMobile || code,
      entityType: 'Subscriber_Invite_Links',
      entityId: id,
      details: { code, campaignName, targetPlan, targetMobile },
      ipAddress: params.ipAddress,
    });

    const row = db.prepare('SELECT * FROM Subscriber_Invite_Links WHERE id = ?').get(id);
    return this.mapInviteLinkRow(row);
  }

  public toggleInviteLinkStatus(params: {
    actorEmail: string;
    id: string;
    isActive: boolean;
    ipAddress?: string;
  }): SubscriberInviteLinkRecord {
    const db = getDb();
    const row = db.prepare('SELECT * FROM Subscriber_Invite_Links WHERE id = ?').get(params.id) as any;
    if (!row) throw new Error('Subscriber link not found.');
    const nowIso = new Date().toISOString();

    db.prepare('UPDATE Subscriber_Invite_Links SET is_active = ?, updated_at = ? WHERE id = ?').run(
      params.isActive ? 1 : 0,
      nowIso,
      params.id
    );

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: params.isActive ? 'ADMIN_ACTIVATED_INVITE_LINK' : 'ADMIN_PAUSED_INVITE_LINK',
      targetEmail: row.code,
      entityType: 'Subscriber_Invite_Links',
      entityId: params.id,
      details: { code: row.code, isActive: params.isActive },
      ipAddress: params.ipAddress,
    });

    return this.mapInviteLinkRow(
      db.prepare('SELECT * FROM Subscriber_Invite_Links WHERE id = ?').get(params.id)
    );
  }

  public deleteInviteLink(actorEmail: string, id: string, ipAddress?: string): boolean {
    const db = getDb();
    const row = db.prepare('SELECT * FROM Subscriber_Invite_Links WHERE id = ?').get(id) as any;
    if (!row) return false;
    db.prepare('DELETE FROM Subscriber_Invite_Links WHERE id = ?').run(id);
    this.logAudit({
      actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_DELETED_INVITE_LINK',
      targetEmail: row.code,
      entityType: 'Subscriber_Invite_Links',
      entityId: id,
      details: { code: row.code, campaignName: row.campaign_name },
      ipAddress,
    });
    return true;
  }

  public resolvePublicInviteLink(
    codeRaw: string,
    trackClick: boolean = true
  ): PublicInviteContext | null {
    const cleanCode = String(codeRaw || '').trim().toLowerCase();
    if (!cleanCode) return null;
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Subscriber_Invite_Links WHERE code = ? AND is_active = 1')
      .get(cleanCode) as any;
    if (!row) return null;

    if (trackClick) {
      db.prepare(
        'UPDATE Subscriber_Invite_Links SET clicks_count = clicks_count + 1 WHERE id = ?'
      ).run(row.id);
    }

    return {
      code: row.code,
      campaignName: row.campaign_name,
      targetPlan: (row.target_plan || 'ALL') as InviteTargetPlan,
      targetMobile: row.target_mobile || null,
      welcomeNote: row.welcome_note || null,
    };
  }

  public upsertApprovedEmail(params: {
    actorEmail: string;
    email?: string;
    mobileNumber?: string;
    fullName?: string;
    status?: ApprovedEmailStatus;
    isActive?: boolean;
    notes?: string;
    ipAddress?: string;
  }): ApprovedEmailRecord {
    const cleanMobile = params.mobileNumber?.trim()
      ? normalizeMobileNumber(params.mobileNumber)
      : null;
    const rawEmail = params.email?.trim() ? normalizeEmail(params.email) : '';
    if (rawEmail && !rawEmail.includes('@')) {
      throw new Error('Please enter a valid email address.');
    }
    if (!cleanMobile && !rawEmail) {
      throw new Error('Please provide a valid Mobile Number or Email ID.');
    }

    const db = getDb();
    const nowIso = new Date().toISOString();
    const status: ApprovedEmailStatus = params.status || 'APPROVED';

    const existing =
      (cleanMobile ? this.getApprovedEmailRecord(cleanMobile) : null) ||
      (rawEmail ? this.getApprovedEmailRecord(rawEmail) : null);

    if (existing) {
      const nextEmail =
        rawEmail && isSyntheticMobileEmail(existing.email) ? rawEmail : existing.email;
      const nextIsActive =
        typeof params.isActive === 'boolean'
          ? params.isActive
          : status === 'BLOCKED' || status === 'REJECTED'
          ? false
          : status === 'APPROVED' && existing.status !== 'APPROVED'
          ? true
          : existing.isActive;
      const nextApprovedAt =
        status === 'APPROVED'
          ? existing.approvedAt || nowIso
          : status === 'REJECTED' || status === 'BLOCKED' || status === 'PENDING'
          ? null
          : existing.approvedAt;

      db.prepare(
        `UPDATE Approved_Emails
         SET status = ?,
             is_active = ?,
             approved_at = ?,
             email = ?,
             mobile_number = COALESCE(?, mobile_number),
             full_name = COALESCE(?, full_name),
             notes = COALESCE(?, notes),
             updated_at = ?
         WHERE id = ?`
      ).run(
        status,
        nextIsActive ? 1 : 0,
        nextApprovedAt,
        nextEmail,
        cleanMobile,
        params.fullName?.trim() || null,
        params.notes?.trim() || null,
        nowIso,
        existing.id
      );

      if (cleanMobile) {
        db.prepare('UPDATE Users SET phone = ?, updated_at = ? WHERE email = ?').run(
          cleanMobile,
          nowIso,
          existing.email
        );
      }

      // If blocked/rejected/deactivated, revoke active session & hashed token immediately
      if (status === 'BLOCKED' || status === 'REJECTED' || !nextIsActive) {
        const termReason =
          status === 'BLOCKED'
            ? 'ACCOUNT_BLOCKED'
            : status === 'REJECTED'
            ? 'ACCOUNT_REJECTED'
            : 'ACCOUNT_DEACTIVATED';
        const prevUser = db
          .prepare('SELECT id, active_session_id, active_device_id FROM Users WHERE email = ?')
          .get(nextEmail) as
          | { id: string; active_session_id: string | null; active_device_id: string | null }
          | undefined;

        db.prepare(
          `UPDATE Users
           SET active_session_id = NULL,
               active_token_hash = NULL,
               session_terminated_reason = ?,
               session_terminated_at = ?,
               updated_at = ?
           WHERE email = ?`
        ).run(termReason, nowIso, nowIso, nextEmail);

        if (prevUser?.active_session_id) {
          this.emitRealtimeEvent({
            type: 'SESSION_TERMINATED',
            id: prevUser.id,
            email: nextEmail,
            mobileNumber: cleanMobile || existing.mobileNumber || null,
            terminatedSessionId: prevUser.active_session_id,
            deviceId: prevUser.active_device_id || null,
            reason: termReason,
          });
        }
      }

      this.logAudit({
        actorEmail: params.actorEmail,
        actorRole: 'ADMIN',
        action: `APPROVED_EMAIL_${status}`,
        targetEmail: nextEmail,
        entityType: 'Approved_Emails',
        entityId: existing.id,
        details: {
          status,
          isActive: nextIsActive,
          approvedAt: nextApprovedAt,
          mobileNumber: cleanMobile || existing.mobileNumber || null,
          notes: params.notes || null,
        },
        ipAddress: params.ipAddress,
      });

      const updatedRec = this.getApprovedEmailRecord(cleanMobile || nextEmail)!;
      if (status === 'PENDING' && updatedRec.mobileNumber) {
        this.ensurePendingSubscriptionRequestRecord({
          mobileNumber: updatedRec.mobileNumber,
          email: updatedRec.email,
          fullName: updatedRec.fullName,
          notes: params.notes || null,
          actorEmail: params.actorEmail,
          actorRole: 'ADMIN',
          actorId: this.getAdminIdByEmail(params.actorEmail) || params.actorEmail,
          ipAddress: params.ipAddress,
          nowIso,
        });
      }
      this.emitRealtimeEvent({
        type: status === 'PENDING' ? 'APPROVAL_REQUESTED' : 'APPROVAL_UPDATED',
        id: updatedRec.id,
        email: updatedRec.email,
        mobileNumber: updatedRec.mobileNumber,
        fullName: updatedRec.fullName,
        status,
      });

      return updatedRec;
    }

    const targetEmail = rawEmail || syntheticEmailForMobile(cleanMobile!);
    const isActive =
      typeof params.isActive === 'boolean'
        ? params.isActive
        : status !== 'BLOCKED' && status !== 'REJECTED';
    const approvedAt = status === 'APPROVED' ? nowIso : null;
    const id = `appr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    db.prepare(
      `INSERT INTO Approved_Emails (id, email, mobile_number, full_name, status, is_active, approved_at, added_by, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      targetEmail,
      cleanMobile,
      params.fullName?.trim() || null,
      status,
      isActive ? 1 : 0,
      approvedAt,
      params.actorEmail,
      params.notes?.trim() || null,
      nowIso,
      nowIso
    );

    this.ensureUserRecord(targetEmail, params.fullName?.trim() || undefined, cleanMobile);

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: status === 'APPROVED' ? 'ADMIN_SUBSCRIBER_ADDED_AND_APPROVED' : 'APPROVED_EMAIL_ADDED',
      targetEmail,
      entityType: 'Approved_Emails',
      entityId: id,
      details: { status, isActive, approvedAt, mobileNumber: cleanMobile, fullName: params.fullName || null },
      ipAddress: params.ipAddress,
    });

    const createdRec = this.getApprovedEmailRecord(cleanMobile || targetEmail)!;
    if (status === 'PENDING' && createdRec.mobileNumber) {
      this.ensurePendingSubscriptionRequestRecord({
        mobileNumber: createdRec.mobileNumber,
        email: createdRec.email,
        fullName: createdRec.fullName,
        notes: params.notes || null,
        actorEmail: params.actorEmail,
        actorRole: 'ADMIN',
        actorId: this.getAdminIdByEmail(params.actorEmail) || params.actorEmail,
        ipAddress: params.ipAddress,
        nowIso,
      });
    }
    this.emitRealtimeEvent({
      type: status === 'PENDING' ? 'APPROVAL_REQUESTED' : 'APPROVAL_UPDATED',
      id: createdRec.id,
      email: createdRec.email,
      mobileNumber: createdRec.mobileNumber,
      fullName: createdRec.fullName,
      status,
    });

    return createdRec;
  }

  public updateApprovedSubscriberByAdmin(params: {
    actorEmail: string;
    id: string;
    mobileNumber?: string;
    fullName?: string | null;
    email?: string;
    notes?: string | null;
    status?: ApprovedEmailStatus;
    isActive?: boolean;
    ipAddress?: string;
  }): ApprovedEmailRecord {
    const db = getDb();
    const existingRow = db
      .prepare('SELECT * FROM Approved_Emails WHERE id = ?')
      .get(params.id) as any;

    if (!existingRow) {
      throw new Error('Subscriber record not found.');
    }

    const existing = this.mapApprovedRow(existingRow);
    const nowIso = new Date().toISOString();

    const nextMobile =
      params.mobileNumber !== undefined && params.mobileNumber.trim()
        ? normalizeMobileNumber(params.mobileNumber)
        : existing.mobileNumber || null;

    let nextEmail = existing.email;
    if (params.email !== undefined) {
      const cleaned = params.email.trim().toLowerCase();
      if (cleaned) {
        if (!cleaned.includes('@')) {
          throw new Error('Please enter a valid email address.');
        }
        nextEmail = cleaned;
      } else if (nextMobile && !isSyntheticMobileEmail(existing.email)) {
        nextEmail = syntheticEmailForMobile(nextMobile);
      }
    } else if (nextMobile && isSyntheticMobileEmail(existing.email)) {
      nextEmail = syntheticEmailForMobile(nextMobile);
    }

    if (nextEmail !== existing.email && normalizeEmail(existing.email) === DEFAULT_ADMIN_EMAIL) {
      throw new Error('Cannot alter the primary Administrator email.');
    }

    const nextStatus: ApprovedEmailStatus = params.status || existing.status;
    let nextIsActive =
      typeof params.isActive === 'boolean' ? params.isActive : existing.isActive;

    // Auto-enable when Admin approves/unblocks a previously pending/blocked/rejected request unless explicitly disabled
    if (
      params.status === 'APPROVED' &&
      existing.status !== 'APPROVED' &&
      params.isActive === undefined
    ) {
      nextIsActive = true;
    }
    if (params.status === 'REJECTED' || params.status === 'BLOCKED') {
      nextIsActive = false;
    }

    const nextApprovedAt =
      nextStatus === 'APPROVED'
        ? existing.approvedAt || nowIso
        : nextStatus === 'REJECTED' || nextStatus === 'BLOCKED' || nextStatus === 'PENDING'
        ? null
        : existing.approvedAt;

    const nextFullName =
      params.fullName !== undefined ? params.fullName?.trim() || null : existing.fullName;
    const nextNotes =
      params.notes !== undefined ? params.notes?.trim() || null : existing.notes;

    db.prepare(
      `UPDATE Approved_Emails
       SET email = ?,
           mobile_number = ?,
           full_name = ?,
           status = ?,
           is_active = ?,
           approved_at = ?,
           notes = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      nextEmail,
      nextMobile,
      nextFullName,
      nextStatus,
      nextIsActive ? 1 : 0,
      nextApprovedAt,
      nextNotes,
      nowIso,
      existing.id
    );

    if (nextEmail !== existing.email) {
      db.prepare('UPDATE Users SET email = ?, phone = ?, full_name = COALESCE(?, full_name), updated_at = ? WHERE email = ?').run(
        nextEmail,
        nextMobile,
        nextFullName,
        nowIso,
        existing.email
      );
      db.prepare('UPDATE User_Subscriptions SET email = ?, mobile_number = ?, updated_at = ? WHERE email = ?').run(
        nextEmail,
        nextMobile,
        nowIso,
        existing.email
      );
      db.prepare('UPDATE Payments SET email = ? WHERE email = ?').run(nextEmail, existing.email);
      db.prepare('UPDATE Subscriber_Broker_APIs SET email = ?, mobile_number = ?, updated_at = ? WHERE email = ?').run(
        nextEmail,
        nextMobile,
        nowIso,
        existing.email
      );
      db.prepare(
        'UPDATE Subscriber_Trade_History SET subscriber_email = ?, subscriber_mobile = COALESCE(?, subscriber_mobile), subscriber_name = COALESCE(?, subscriber_name), updated_at = ? WHERE subscriber_email = ?'
      ).run(nextEmail, nextMobile, nextFullName, nowIso, existing.email);
    } else if (nextMobile || nextFullName !== existing.fullName) {
      db.prepare(
        'UPDATE Users SET phone = COALESCE(?, phone), full_name = COALESCE(?, full_name), updated_at = ? WHERE email = ?'
      ).run(nextMobile, nextFullName, nowIso, nextEmail);
      if (nextMobile) {
        db.prepare('UPDATE User_Subscriptions SET mobile_number = ?, updated_at = ? WHERE email = ?').run(
          nextMobile,
          nowIso,
          nextEmail
        );
      }
      db.prepare(
        'UPDATE Subscriber_Trade_History SET subscriber_mobile = COALESCE(?, subscriber_mobile), subscriber_name = COALESCE(?, subscriber_name), updated_at = ? WHERE subscriber_email = ?'
      ).run(nextMobile, nextFullName, nowIso, nextEmail);
    }

    if (nextStatus === 'REJECTED' || nextStatus === 'BLOCKED' || !nextIsActive) {
      const termReason =
        nextStatus === 'BLOCKED'
          ? 'ACCOUNT_BLOCKED'
          : nextStatus === 'REJECTED'
          ? 'ACCOUNT_REJECTED'
          : 'ACCOUNT_DEACTIVATED';
      const prevUser = db
        .prepare('SELECT id, active_session_id, active_device_id FROM Users WHERE email = ?')
        .get(nextEmail) as
        | { id: string; active_session_id: string | null; active_device_id: string | null }
        | undefined;

      db.prepare(
        `UPDATE Users
         SET active_session_id = NULL,
             active_token_hash = NULL,
             session_terminated_reason = ?,
             session_terminated_at = ?,
             updated_at = ?
         WHERE email = ?`
      ).run(termReason, nowIso, nowIso, nextEmail);

      if (prevUser?.active_session_id) {
        this.emitRealtimeEvent({
          type: 'SESSION_TERMINATED',
          id: prevUser.id,
          email: nextEmail,
          mobileNumber: nextMobile,
          terminatedSessionId: prevUser.active_session_id,
          deviceId: prevUser.active_device_id || null,
          reason: termReason,
        });
      }
    }

    const auditAction =
      params.isActive !== undefined && params.isActive !== existing.isActive && params.status === undefined
        ? nextIsActive
          ? 'ADMIN_MOBILE_ACTIVATED'
          : 'ADMIN_MOBILE_DEACTIVATED'
        : params.status === 'BLOCKED'
        ? 'ADMIN_MOBILE_BLOCKED'
        : params.status === 'APPROVED' && existing.status === 'BLOCKED'
        ? 'ADMIN_MOBILE_UNBLOCKED'
        : params.status === 'APPROVED' && existing.status !== 'APPROVED'
        ? 'ADMIN_MOBILE_APPROVED'
        : params.status === 'REJECTED'
        ? 'ADMIN_MOBILE_REJECTED'
        : 'ADMIN_SUBSCRIBER_EDITED';

    if (nextStatus === 'REJECTED' || nextStatus === 'BLOCKED') {
      const adminId = this.getAdminIdByEmail(params.actorEmail) || params.actorEmail;
      if (nextMobile) {
        const rejUpdate = db
          .prepare(
            `UPDATE Subscription_Requests
             SET status = 'REJECTED',
                 reviewed_by_admin_id = ?,
                 reviewed_by_admin_email = ?,
                 rejection_reason = COALESCE(?, 'Rejected by Administrator'),
                 approval_date = ?,
                 updated_at = ?
             WHERE mobile_number = ? AND status = 'PENDING'`
          )
          .run(adminId, params.actorEmail, nextNotes, nowIso, nowIso, nextMobile);
        if (rejUpdate.changes > 0) {
          this.logSubscriptionActivity({
            mobileNumber: nextMobile,
            action: 'REQUEST_REJECTED',
            previousStatus: 'PENDING',
            newStatus: 'REJECTED',
            actorId: adminId,
            actorEmail: params.actorEmail,
            actorRole: 'ADMIN',
            details: { reason: nextNotes || 'Rejected by Administrator' },
            ipAddress: params.ipAddress,
          });
        }
      }
    } else if (nextStatus === 'PENDING' && nextMobile) {
      this.ensurePendingSubscriptionRequestRecord({
        mobileNumber: nextMobile,
        email: nextEmail,
        fullName: nextFullName,
        notes: nextNotes,
        actorEmail: params.actorEmail,
        actorRole: 'ADMIN',
        actorId: this.getAdminIdByEmail(params.actorEmail) || params.actorEmail,
        ipAddress: params.ipAddress,
        nowIso,
      });
    }

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: auditAction,
      targetEmail: nextEmail,
      entityType: 'Approved_Emails',
      entityId: existing.id,
      details: {
        previousStatus: existing.status,
        nextStatus,
        previousActive: existing.isActive,
        nextIsActive,
        mobileNumber: nextMobile,
        fullName: nextFullName,
      },
      ipAddress: params.ipAddress,
    });

    if (nextMobile) {
      this.logSubscriptionActivity({
        mobileNumber: nextMobile,
        action: auditAction,
        previousStatus: existing.status,
        newStatus: nextStatus,
        actorId: this.getAdminIdByEmail(params.actorEmail) || params.actorEmail,
        actorEmail: params.actorEmail,
        actorRole: 'ADMIN',
        details: { previousActive: existing.isActive, nextIsActive },
        ipAddress: params.ipAddress,
      });
    }

    const updatedRec = this.mapApprovedRow(
      db.prepare('SELECT * FROM Approved_Emails WHERE id = ?').get(existing.id)
    );

    this.emitRealtimeEvent({
      type: nextStatus === 'PENDING' ? 'APPROVAL_REQUESTED' : 'APPROVAL_UPDATED',
      id: updatedRec.id,
      email: updatedRec.email,
      mobileNumber: updatedRec.mobileNumber,
      fullName: updatedRec.fullName,
      status: updatedRec.status,
    });

    return updatedRec;
  }

  public removeApprovedEmail(actorEmail: string, id: string, ipAddress?: string): boolean {
    const db = getDb();
    const row = db.prepare('SELECT * FROM Approved_Emails WHERE id = ?').get(id) as any;
    if (!row) return false;
    if (normalizeEmail(row.email) === DEFAULT_ADMIN_EMAIL) {
      throw new Error('Cannot remove the primary Administrator email.');
    }

    const nowIso = new Date().toISOString();
    const prevUser = db
      .prepare('SELECT id, active_session_id, active_device_id FROM Users WHERE email = ?')
      .get(row.email) as
      | { id: string; active_session_id: string | null; active_device_id: string | null }
      | undefined;

    db.prepare(
      `UPDATE Users
       SET active_session_id = NULL,
           active_token_hash = NULL,
           session_terminated_reason = 'ACCOUNT_REMOVED',
           session_terminated_at = ?,
           updated_at = ?
       WHERE email = ?`
    ).run(nowIso, nowIso, row.email);
    db.prepare(
      `UPDATE User_Subscriptions SET status = 'CANCELLED', updated_at = ? WHERE email = ? AND status = 'ACTIVE'`
    ).run(nowIso, row.email);
    db.prepare(
      `UPDATE email_otps SET consumed_at = ? WHERE (email = ? OR (mobile_number IS NOT NULL AND mobile_number = ?)) AND consumed_at IS NULL`
    ).run(nowIso, row.email, row.mobile_number || '__NONE__');
    db.prepare('DELETE FROM Approved_Emails WHERE id = ?').run(id);

    this.logAudit({
      actorEmail,
      actorRole: 'ADMIN',
      action: 'APPROVED_EMAIL_REMOVED',
      targetEmail: row.email,
      entityType: 'Approved_Emails',
      entityId: id,
      details: { removedEmail: row.email, removedMobile: row.mobile_number || null },
      ipAddress,
    });

    if (prevUser?.active_session_id) {
      this.emitRealtimeEvent({
        type: 'SESSION_TERMINATED',
        id: prevUser.id,
        email: row.email,
        mobileNumber: row.mobile_number || null,
        terminatedSessionId: prevUser.active_session_id,
        deviceId: prevUser.active_device_id || null,
        reason: 'ACCOUNT_REMOVED',
      });
    }

    this.emitRealtimeEvent({
      type: 'SUBSCRIBER_REMOVED',
      id,
      email: row.email,
      mobileNumber: row.mobile_number || null,
    });

    return true;
  }

  public async assignSubscriptionManually(params: {
    actorEmail: string;
    email?: string;
    mobileNumber?: string;
    identifier?: string;
    fullName?: string;
    planCode: SubscriptionPlanCode;
    amountPaid?: number;
    transactionId?: string;
    startDate?: string;
    notes?: string;
    ipAddress?: string;
  }): Promise<UserSubscriptionRecord> {
    const lookupKey = params.mobileNumber?.trim() || params.identifier?.trim() || params.email?.trim() || '';
    const approved = this.getApprovedEmailRecord(lookupKey);
    if (!approved || approved.status !== 'APPROVED' || !approved.isActive) {
      throw new Error(
        'Only APPROVED and ACTIVE subscribers can be assigned a subscription. Approve and activate this mobile number first.'
      );
    }

    const cleanEmail = approved.email;
    const db = getDb();
    const user = this.ensureUserRecord(
      cleanEmail,
      params.fullName || approved.fullName || undefined,
      approved.mobileNumber || null
    );
    const plan = this.getPlanByCode(params.planCode);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const startIso =
      params.startDate && !Number.isNaN(Date.parse(params.startDate))
        ? new Date(params.startDate).toISOString()
        : nowIso;
    const expiryIso = addCalendarMonthsUtc(startIso, plan.validityMonths);
    const initialStatus: UserSubscriptionStatus =
      new Date(expiryIso).getTime() <= nowMs ? 'EXPIRED' : 'ACTIVE';
    const amountPaid =
      typeof params.amountPaid === 'number' && !Number.isNaN(params.amountPaid)
        ? Math.max(0, Math.round(params.amountPaid))
        : plan.priceInr;
    const txId = params.transactionId?.trim() || `MANUAL-${Date.now()}`;

    // Close previous active subscription row while preserving history
    db.prepare(
      `UPDATE User_Subscriptions SET status = 'EXPIRED', updated_at = ? WHERE email = ? AND status = 'ACTIVE'`
    ).run(nowIso, cleanEmail);

    const subId = `sub_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const adminId = this.getAdminIdByEmail(params.actorEmail) || params.actorEmail;
    db.prepare(
      `INSERT INTO User_Subscriptions
       (id, user_id, email, mobile_number, plan_id, plan_code, plan_name, validity_months, status, start_date, expiry_date, payment_id, transaction_id, amount_paid, created_by, approved_by_admin_id, approval_date, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      subId,
      user.id,
      cleanEmail,
      approved.mobileNumber || null,
      plan.id,
      plan.code,
      plan.name,
      plan.validityMonths,
      initialStatus,
      startIso,
      expiryIso,
      txId,
      amountPaid,
      params.actorEmail,
      adminId,
      nowIso,
      params.notes?.trim() || 'Assigned manually by Admin',
      nowIso,
      nowIso
    );

    // Sync or create approved Subscription_Requests record so respective subscriber receives Approval Popup
    const syncedReqId = this.syncApprovedSubscriptionRequestRecord({
      mobileNumber: approved.mobileNumber || null,
      email: cleanEmail,
      fullName: params.fullName || approved.fullName || null,
      planCode: plan.code,
      planName: plan.name,
      validityMonths: plan.validityMonths,
      startIso,
      expiryIso,
      subscriptionId: subId,
      subscriptionStatus: initialStatus,
      adminId,
      actorEmail: params.actorEmail,
      notes: params.notes?.trim() || null,
      nowIso,
    });

    this.syncActiveSubscriberSessionWithPlan({
      email: cleanEmail,
      mobileNumber: approved.mobileNumber || null,
      expiryIso,
      status: initialStatus,
      nowIso,
    });

    this.upsertPersistentSubscriberRecord({
      userId: user.id,
      email: cleanEmail,
      mobileNumber: approved.mobileNumber || null,
      fullName: params.fullName || approved.fullName || null,
      planType: planCodeToPersistentPlanType(plan.code, plan.validityMonths),
      status: initialStatus === 'ACTIVE' ? 'approved' : 'expired',
      approvedAtMs: Date.parse(startIso) || nowMs,
      expiresAtMs: Date.parse(expiryIso) || computeFixedPlanExpiryMs(nowMs, planCodeToPersistentPlanType(plan.code, plan.validityMonths)),
    });

    if (initialStatus === 'ACTIVE') {
      await emailService.sendActivationEmail({
        userId: user.id,
        email: cleanEmail,
        subscriptionId: subId,
        planName: plan.name,
        startDate: startIso,
        expiryDate: expiryIso,
        transactionId: txId,
        isRenewal: false,
      });
    }

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'SUBSCRIPTION_MANUALLY_ASSIGNED',
      targetEmail: cleanEmail,
      entityType: 'User_Subscriptions',
      entityId: subId,
      details: {
        mobileNumber: approved.mobileNumber || null,
        planCode: plan.code,
        status: initialStatus,
        startDate: startIso,
        expiryDate: expiryIso,
        amountPaid,
        txId,
        adminId,
      },
      ipAddress: params.ipAddress,
    });

    this.logSubscriptionActivity({
      mobileNumber: approved.mobileNumber || cleanEmail,
      requestId: syncedReqId,
      subscriptionId: subId,
      action: 'REQUEST_APPROVED',
      previousStatus: 'PENDING',
      newStatus: initialStatus === 'ACTIVE' ? 'APPROVED' : initialStatus,
      planCode: plan.code,
      actorId: adminId,
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      details: { startDate: startIso, expiryDate: expiryIso, amountPaid, txId },
      ipAddress: params.ipAddress,
    });

    this.emitRealtimeEvent({
      type: 'APPROVAL_UPDATED',
      id: syncedReqId || subId,
      email: cleanEmail,
      mobileNumber: approved.mobileNumber || null,
      fullName: approved.fullName || null,
      status: 'APPROVED',
    });

    this.emitRealtimeEvent({
      type: 'SUBSCRIPTION_UPDATED',
      id: subId,
      email: cleanEmail,
      mobileNumber: approved.mobileNumber || null,
    });

    const row = db
      .prepare(`SELECT us.*, u.full_name, u.phone FROM User_Subscriptions us LEFT JOIN Users u ON u.id = us.user_id WHERE us.id = ?`)
      .get(subId);
    return this.mapSubscriptionRow(row);
  }

  public async updateSubscriptionByAdmin(params: {
    actorEmail: string;
    subscriptionId: string;
    action: 'EXTEND_1M' | 'EXTEND_3M' | 'RENEW_1M' | 'RENEW_3M' | 'SUSPEND' | 'CANCEL' | 'ACTIVATE' | 'UPDATE_DATES';
    startDate?: string;
    planCode?: SubscriptionPlanCode;
    ipAddress?: string;
  }): Promise<UserSubscriptionRecord> {
    const db = getDb();
    const row = db
      .prepare(`SELECT us.*, u.full_name, u.phone FROM User_Subscriptions us LEFT JOIN Users u ON u.id = us.user_id WHERE us.id = ?`)
      .get(params.subscriptionId) as any;

    if (!row) {
      throw new Error('Subscription record not found.');
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (params.action === 'EXTEND_1M' || params.action === 'EXTEND_3M') {
      const months = params.action === 'EXTEND_1M' ? 1 : 3;
      const baseIso = new Date(row.expiry_date).getTime() > nowMs ? row.expiry_date : nowIso;
      const newExpiry = addCalendarMonthsUtc(baseIso, months);
      db.prepare(
        `UPDATE User_Subscriptions SET status = 'ACTIVE', expiry_date = ?, updated_at = ? WHERE id = ?`
      ).run(newExpiry, nowIso, row.id);

      await emailService.sendActivationEmail({
        userId: row.user_id,
        email: row.email,
        subscriptionId: row.id,
        planName: row.plan_name,
        startDate: row.start_date,
        expiryDate: newExpiry,
        transactionId: row.transaction_id || 'ADMIN-EXTEND',
        isRenewal: true,
      });
    } else if (params.action === 'RENEW_1M' || params.action === 'RENEW_3M') {
      const planCode: SubscriptionPlanCode = params.action === 'RENEW_1M' ? 'MONTHLY' : 'QUARTERLY';
      const plan = this.getPlanByCode(planCode);
      const startIso =
        params.startDate && !Number.isNaN(Date.parse(params.startDate))
          ? new Date(params.startDate).toISOString()
          : nowIso;
      const newExpiry = addCalendarMonthsUtc(startIso, plan.validityMonths);
      const nextStatus: UserSubscriptionStatus =
        new Date(newExpiry).getTime() <= nowMs ? 'EXPIRED' : 'ACTIVE';

      const adminIdForRenew = this.getAdminIdByEmail(params.actorEmail) || params.actorEmail;
      db.prepare(
        `UPDATE User_Subscriptions
         SET plan_id = ?, plan_code = ?, plan_name = ?, validity_months = ?, status = ?, start_date = ?, expiry_date = ?, approved_by_admin_id = ?, approval_date = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        plan.id,
        plan.code,
        plan.name,
        plan.validityMonths,
        nextStatus,
        startIso,
        newExpiry,
        adminIdForRenew,
        nowIso,
        nowIso,
        row.id
      );

      this.syncApprovedSubscriptionRequestRecord({
        mobileNumber: row.mobile_number || row.phone || null,
        email: row.email,
        fullName: row.full_name || null,
        planCode: plan.code,
        planName: plan.name,
        validityMonths: plan.validityMonths,
        startIso,
        expiryIso: newExpiry,
        subscriptionId: row.id,
        subscriptionStatus: nextStatus,
        adminId: adminIdForRenew,
        actorEmail: params.actorEmail,
        notes: `Renewed by Admin (${plan.validityMonths === 3 ? '3 Months' : '1 Month'})`,
        nowIso,
      });

      if (nextStatus === 'ACTIVE') {
        await emailService.sendActivationEmail({
          userId: row.user_id,
          email: row.email,
          subscriptionId: row.id,
          planName: plan.name,
          startDate: startIso,
          expiryDate: newExpiry,
          transactionId: row.transaction_id || 'ADMIN-RENEW',
          isRenewal: true,
        });
      }
    } else if (params.action === 'UPDATE_DATES') {
      const plan = this.getPlanByCode(params.planCode || row.plan_code);
      const startIso =
        params.startDate && !Number.isNaN(Date.parse(params.startDate))
          ? new Date(params.startDate).toISOString()
          : row.start_date;
      const newExpiry = addCalendarMonthsUtc(startIso, plan.validityMonths);
      const nextStatus: UserSubscriptionStatus =
        new Date(newExpiry).getTime() <= nowMs ? 'EXPIRED' : 'ACTIVE';
      db.prepare(
        `UPDATE User_Subscriptions
         SET plan_id = ?, plan_code = ?, plan_name = ?, validity_months = ?, status = ?, start_date = ?, expiry_date = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        plan.id,
        plan.code,
        plan.name,
        plan.validityMonths,
        nextStatus,
        startIso,
        newExpiry,
        nowIso,
        row.id
      );
    } else if (params.action === 'SUSPEND') {
      db.prepare(`UPDATE User_Subscriptions SET status = 'SUSPENDED', updated_at = ? WHERE id = ?`).run(
        nowIso,
        row.id
      );
      db.prepare(
        `UPDATE Users
         SET active_session_id = NULL,
             active_token_hash = NULL,
             session_terminated_reason = 'SUBSCRIPTION_SUSPENDED',
             session_terminated_at = ?,
             updated_at = ?
         WHERE email = ?`
      ).run(nowIso, nowIso, row.email);
    } else if (params.action === 'CANCEL') {
      db.prepare(`UPDATE User_Subscriptions SET status = 'CANCELLED', updated_at = ? WHERE id = ?`).run(
        nowIso,
        row.id
      );
      db.prepare(
        `UPDATE Users
         SET active_session_id = NULL,
             active_token_hash = NULL,
             session_terminated_reason = 'SUBSCRIPTION_CANCELLED',
             session_terminated_at = ?,
             updated_at = ?
         WHERE email = ?`
      ).run(nowIso, nowIso, row.email);
    } else if (params.action === 'ACTIVATE') {
      const newExpiry =
        new Date(row.expiry_date).getTime() > nowMs
          ? row.expiry_date
          : addCalendarMonthsUtc(nowIso, row.validity_months);
      const adminIdForActivate = this.getAdminIdByEmail(params.actorEmail) || params.actorEmail;
      db.prepare(
        `UPDATE User_Subscriptions SET status = 'ACTIVE', expiry_date = ?, approved_by_admin_id = ?, approval_date = ?, updated_at = ? WHERE id = ?`
      ).run(newExpiry, adminIdForActivate, nowIso, nowIso, row.id);

      this.syncApprovedSubscriptionRequestRecord({
        mobileNumber: row.mobile_number || row.phone || null,
        email: row.email,
        fullName: row.full_name || null,
        planCode: row.plan_code === 'QUARTERLY' ? 'QUARTERLY' : 'MONTHLY',
        planName: row.plan_name,
        validityMonths: row.validity_months === 3 ? 3 : 1,
        startIso: row.start_date,
        expiryIso: newExpiry,
        subscriptionId: row.id,
        subscriptionStatus: 'ACTIVE',
        adminId: adminIdForActivate,
        actorEmail: params.actorEmail,
        notes: 'Activated by Admin',
        nowIso,
      });
    }

    // Keep respective subscriber's approval & active login session validity aligned with the updated plan expiry_date
    const updatedRowAfterAction = db
      .prepare(`SELECT status, expiry_date FROM User_Subscriptions WHERE id = ?`)
      .get(row.id) as { status: UserSubscriptionStatus; expiry_date: string } | undefined;
    if (updatedRowAfterAction) {
      if (
        updatedRowAfterAction.status === 'ACTIVE' &&
        new Date(updatedRowAfterAction.expiry_date).getTime() > nowMs
      ) {
        const subMobile = row.mobile_number || row.phone || null;
        const existingApproval = this.getApprovedEmailRecord(subMobile || row.email);
        if (existingApproval && existingApproval.status !== 'BLOCKED') {
          if (existingApproval.status !== 'APPROVED' || !existingApproval.isActive) {
            db.prepare(
              `UPDATE Approved_Emails
               SET status = 'APPROVED',
                   is_active = 1,
                   approved_at = COALESCE(approved_at, ?),
                   updated_at = ?
               WHERE id = ?`
            ).run(nowIso, nowIso, existingApproval.id);
          }
        } else if (!existingApproval) {
          const apprId = `appr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
          db.prepare(
            `INSERT INTO Approved_Emails
             (id, email, mobile_number, full_name, status, is_active, approved_at, added_by, notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'APPROVED', 1, ?, ?, ?, ?, ?)`
          ).run(
            apprId,
            row.email,
            subMobile,
            row.full_name || null,
            nowIso,
            params.actorEmail,
            `Authorized via Admin subscription ${params.action}`,
            nowIso,
            nowIso
          );
        }
      }

      this.syncActiveSubscriberSessionWithPlan({
        email: row.email,
        mobileNumber: row.mobile_number || row.phone || null,
        expiryIso: updatedRowAfterAction.expiry_date,
        status: updatedRowAfterAction.status,
        nowIso,
      });

      const expMsAfterAction = Date.parse(updatedRowAfterAction.expiry_date);
      const isApprovedAfterAction =
        updatedRowAfterAction.status === 'ACTIVE' &&
        Number.isFinite(expMsAfterAction) &&
        expMsAfterAction > nowMs;
      this.upsertPersistentSubscriberRecord({
        userId: String(row.user_id || row.email),
        email: row.email,
        mobileNumber: row.mobile_number || row.phone || null,
        fullName: row.full_name || null,
        planType: planCodeToPersistentPlanType(row.plan_code, row.validity_months),
        status: isApprovedAfterAction ? 'approved' : 'expired',
        approvedAtMs: Date.parse(row.approval_date || row.start_date || nowIso) || nowMs,
        expiresAtMs: Number.isFinite(expMsAfterAction) ? expMsAfterAction : null,
      });
    }

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: `ADMIN_SUBSCRIPTION_${params.action}`,
      targetEmail: row.email,
      entityType: 'User_Subscriptions',
      entityId: row.id,
      details: {
        previousStatus: row.status,
        startDate: params.startDate || row.start_date,
        planCode: params.planCode || row.plan_code,
      },
      ipAddress: params.ipAddress,
    });

    this.logSubscriptionActivity({
      mobileNumber: row.mobile_number || row.email,
      subscriptionId: row.id,
      action: `ADMIN_SUBSCRIPTION_${params.action}`,
      previousStatus: row.status,
      newStatus: updatedRowAfterAction?.status || null,
      planCode: params.planCode || row.plan_code,
      actorId: this.getAdminIdByEmail(params.actorEmail) || params.actorEmail,
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      details: { startDate: params.startDate || row.start_date },
      ipAddress: params.ipAddress,
    });

    this.emitRealtimeEvent({
      type: 'SUBSCRIPTION_UPDATED',
      id: row.id,
      email: row.email,
      mobileNumber: row.mobile_number || null,
    });

    const updated = db
      .prepare(`SELECT us.*, u.full_name, u.phone FROM User_Subscriptions us LEFT JOIN Users u ON u.id = us.user_id WHERE us.id = ?`)
      .get(row.id);
    return this.mapSubscriptionRow(updated);
  }

  public updatePlanPricing(params: {
    actorEmail: string;
    monthlyPrice: number;
    quarterlyPrice: number;
    monthlyDescription?: string;
    quarterlyDescription?: string;
    ipAddress?: string;
  }): SubscriptionPlanRecord[] {
    const db = getDb();
    const nowIso = new Date().toISOString();

    if (Number.isFinite(params.monthlyPrice) && params.monthlyPrice >= 0) {
      db.prepare(
        `UPDATE Subscription_Plans
         SET price_inr = ?, description = COALESCE(?, description), updated_at = ?
         WHERE code = 'MONTHLY'`
      ).run(Math.round(params.monthlyPrice), params.monthlyDescription?.trim() || null, nowIso);
    }

    if (Number.isFinite(params.quarterlyPrice) && params.quarterlyPrice >= 0) {
      db.prepare(
        `UPDATE Subscription_Plans
         SET price_inr = ?, description = COALESCE(?, description), updated_at = ?
         WHERE code = 'QUARTERLY'`
      ).run(Math.round(params.quarterlyPrice), params.quarterlyDescription?.trim() || null, nowIso);
    }

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'PLAN_PRICING_UPDATED',
      targetEmail: null,
      entityType: 'Subscription_Plans',
      details: {
        monthlyPrice: Math.round(params.monthlyPrice),
        quarterlyPrice: Math.round(params.quarterlyPrice),
      },
      ipAddress: params.ipAddress,
    });

    return this.getPlans();
  }

  public exportSubscriptionsCsv(): string {
    const { subscriptions } = this.getAdminDashboardData();
    const header = [
      'Subscription ID',
      'Mobile Number',
      'Email',
      'Full Name',
      'Plan',
      'Validity (Months)',
      'Status',
      'Start Date (UTC)',
      'Expiry Date (UTC)',
      'Days Remaining',
      'Amount Paid (INR)',
      'Transaction ID',
      'Created By',
      'Notes',
    ];

    const escapeCsv = (val: unknown) => {
      const str = String(val ?? '');
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const lines = [
      header.join(','),
      ...subscriptions.map((s) =>
        [
          s.id,
          s.mobileNumber || '',
          s.email,
          s.fullName || '',
          s.planName,
          s.validityMonths,
          s.status,
          s.startDate,
          s.expiryDate,
          s.daysRemaining,
          s.amountPaid,
          s.transactionId || '',
          s.createdBy,
          s.notes || '',
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ];

    return lines.join('\r\n');
  }

  private mapBrokerApiRow(row: any): SubscriberBrokerApiConfig {
    return {
      id: row.id,
      brokerName: row.broker_name || 'Angel One SmartAPI',
      clientCode: row.client_code,
      apiKeyMasked: row.api_key_masked,
      hasMpin: Boolean(row.has_mpin),
      hasTotpSecret: Boolean(row.has_totp_secret),
      connectionStatus: (row.connection_status || 'SAVED') as SubscriberBrokerConnectionStatus,
      lastStatusMessage: row.last_status_message || null,
      lastTestedAt: row.last_tested_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public getSubscriberBrokerApi(emailRaw: string): SubscriberBrokerApiConfig | null {
    const cleanEmail = normalizeEmail(emailRaw);
    if (!cleanEmail) return null;
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Subscriber_Broker_APIs WHERE email = ?')
      .get(cleanEmail) as any;
    return row ? this.mapBrokerApiRow(row) : null;
  }

  public getBrokerStatusForSubscriber(emailRaw: string): AngelBrokerStatus {
    const cfg = this.getSubscriberBrokerApi(emailRaw);
    const liveSess = angelBrokerService.getSubscriberSession(emailRaw);
    const liveVerified = angelBrokerService.hasVerifiedSubscriberSession(emailRaw);

    if (!cfg && !liveSess) {
      const ipInfo = angelBrokerService.getOutboundIpInfo();
      return {
        brokerName: 'Angel One SmartAPI',
        apiKeyMasked: 'Not Configured',
        isConnected: false,
        isRealSessionAuthenticated: false,
        clientCode: '',
        accountName: 'Personal Broker API Not Added',
        availableMargin: 0,
        availableCash: 0,
        collateral: 0,
        marginUsed: 0,
        isRealMoneyActive: false,
        feedStatus: 'DISCONNECTED',
        message: 'Connect your personal Angel One SmartAPI credentials to enable live trading & Angel Order Book.',
        serverOutboundIp: ipInfo.publicIp,
        lastRejectedIp: ipInfo.lastRejectedIp,
        usingStaticProxy: ipInfo.usingStaticProxy,
      };
    }

    const isConnected = liveVerified;
    const ipInfo = angelBrokerService.getOutboundIpInfo();
    return {
      brokerName: liveSess?.brokerName || cfg?.brokerName || 'Angel One SmartAPI',
      apiKeyMasked: liveSess?.apiKeyMasked || cfg?.apiKeyMasked || 'Not Configured',
      isConnected,
      isRealSessionAuthenticated: liveVerified,
      lastAuthError: isConnected
        ? null
        : cfg?.lastStatusMessage || 'Re-authenticate with 6-digit TOTP to activate live session.',
      scripMasterLoaded: angelBrokerService.isScripMasterLoaded(),
      clientCode: liveSess?.clientCode || cfg?.clientCode || '',
      accountName: liveSess?.accountName || `${cfg?.brokerName || 'Angel One'} (${cfg?.clientCode || ''})`,
      lastLoginTime: liveSess?.lastLoginTime || cfg?.lastTestedAt || cfg?.updatedAt,
      availableMargin: liveVerified ? liveSess?.availableMargin ?? 0 : 0,
      availableCash: liveVerified ? liveSess?.availableCash ?? 0 : 0,
      collateral: liveVerified ? liveSess?.collateral ?? 0 : 0,
      marginUsed: liveVerified ? liveSess?.marginUsed ?? 0 : 0,
      isRealMoneyActive: liveVerified,
      lastFundsSyncTime: liveSess?.lastFundsSyncTime || undefined,
      feedStatus: isConnected ? 'CONNECTED' : 'DISCONNECTED',
      message: isConnected
        ? `Authenticated with Angel One SmartAPI (${liveSess?.clientCode}) • Live JWT & Angel Book Ready`
        : cfg?.lastStatusMessage || 'Credentials saved. Verify with 6-digit TOTP to activate live session.',
      serverOutboundIp: ipInfo.publicIp,
      lastRejectedIp: ipInfo.lastRejectedIp,
      usingStaticProxy: ipInfo.usingStaticProxy,
    };
  }

  public saveSubscriberBrokerApi(params: {
    email: string;
    mobileNumber?: string | null;
    brokerName?: string;
    clientCode: string;
    apiKey?: string;
    mpin?: string;
    totpSecret?: string;
    clearTotpSecret?: boolean;
    ipAddress?: string;
  }): SubscriberBrokerApiConfig {
    const cleanEmail = normalizeEmail(params.email);
    if (!cleanEmail) {
      throw new Error('Authenticated account email is required.');
    }

    const cleanBrokerName = String(params.brokerName || 'Angel One SmartAPI').trim().slice(0, 48) || 'Angel One SmartAPI';
    const cleanClientCode = String(params.clientCode || '').trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,24}$/.test(cleanClientCode)) {
      throw new Error('Please enter a valid Broker Client Code (3–24 letters or digits).');
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT * FROM Subscriber_Broker_APIs WHERE email = ?')
      .get(cleanEmail) as any;

    const rawApiKey = String(params.apiKey || '').trim();
    let apiKeyEncrypted = existing?.api_key_encrypted || '';
    let apiKeyMasked = existing?.api_key_masked || '';
    if (rawApiKey) {
      if (rawApiKey.length < 6 || rawApiKey.length > 128) {
        throw new Error('SmartAPI Key must be between 6 and 128 characters.');
      }
      apiKeyEncrypted = encryptSensitivePayload(rawApiKey);
      apiKeyMasked = maskApiKey(rawApiKey);
    } else if (!existing) {
      throw new Error('SmartAPI Key is required.');
    }

    const rawMpin = String(params.mpin || '').trim();
    let mpinEncrypted = existing?.mpin_encrypted || '';
    if (rawMpin) {
      if (rawMpin.length < 4 || rawMpin.length > 16) {
        throw new Error('Trading MPIN / Password must be between 4 and 16 characters.');
      }
      mpinEncrypted = encryptSensitivePayload(rawMpin);
    } else if (!existing) {
      throw new Error('Trading MPIN / Password is required.');
    }

    const rawTotpSecret = String(params.totpSecret || '').trim();
    let totpSecretEncrypted: string | null = existing?.totp_secret_encrypted || null;
    let hasTotpSecret = Boolean(existing?.has_totp_secret);
    if (params.clearTotpSecret) {
      totpSecretEncrypted = null;
      hasTotpSecret = false;
    } else if (rawTotpSecret) {
      const cleanBase32 = rawTotpSecret.toUpperCase().replace(/[^A-Z2-7]/g, '');
      if (cleanBase32.length < 8) {
        throw new Error('TOTP Secret Key must be a valid Base32 secret (at least 8 characters).');
      }
      totpSecretEncrypted = encryptSensitivePayload(rawTotpSecret);
      hasTotpSecret = true;
    }

    const nowIso = new Date().toISOString();
    const statusMessage = 'API details encrypted and saved to your personal subscriber vault.';

    if (existing) {
      db.prepare(
        `UPDATE Subscriber_Broker_APIs
         SET broker_name = ?,
             client_code = ?,
             api_key_encrypted = ?,
             api_key_masked = ?,
             mpin_encrypted = ?,
             has_mpin = 1,
             totp_secret_encrypted = ?,
             has_totp_secret = ?,
             connection_status = 'SAVED',
             last_status_message = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        cleanBrokerName,
        cleanClientCode,
        apiKeyEncrypted,
        apiKeyMasked,
        mpinEncrypted,
        totpSecretEncrypted,
        hasTotpSecret ? 1 : 0,
        statusMessage,
        nowIso,
        existing.id
      );
    } else {
      const id = `sbapi_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      db.prepare(
        `INSERT INTO Subscriber_Broker_APIs
         (id, email, mobile_number, broker_name, client_code, api_key_encrypted, api_key_masked, mpin_encrypted, has_mpin, totp_secret_encrypted, has_totp_secret, connection_status, last_status_message, last_tested_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'SAVED', ?, NULL, ?, ?)`
      ).run(
        id,
        cleanEmail,
        params.mobileNumber || null,
        cleanBrokerName,
        cleanClientCode,
        apiKeyEncrypted,
        apiKeyMasked,
        mpinEncrypted,
        totpSecretEncrypted,
        hasTotpSecret ? 1 : 0,
        statusMessage,
        nowIso,
        nowIso
      );
    }

    const saved = this.getSubscriberBrokerApi(cleanEmail)!;
    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: 'SUBSCRIBER',
      action: existing ? 'SUBSCRIBER_BROKER_API_UPDATED' : 'SUBSCRIBER_BROKER_API_SAVED',
      targetEmail: cleanEmail,
      entityType: 'Subscriber_Broker_APIs',
      entityId: saved.id,
      details: {
        brokerName: saved.brokerName,
        clientCode: saved.clientCode,
        apiKeyMasked: saved.apiKeyMasked,
        hasTotpSecret: saved.hasTotpSecret,
      },
      ipAddress: params.ipAddress,
    });

    return saved;
  }

  public async testSubscriberBrokerApi(params: {
    email: string;
    oneTimeTotp?: string;
    verifyGateway?: boolean;
    ipAddress?: string;
  }): Promise<{ success: boolean; message: string; config: SubscriberBrokerApiConfig }> {
    const cleanEmail = normalizeEmail(params.email);
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM Subscriber_Broker_APIs WHERE email = ?')
      .get(cleanEmail) as any;

    if (!row) {
      const err: any = new Error('No saved Broker API details found. Please save your API details first.');
      err.statusCode = 404;
      throw err;
    }

    const apiKey = decryptSensitivePayload(row.api_key_encrypted);
    const mpin = decryptSensitivePayload(row.mpin_encrypted);
    const totpSecret = row.totp_secret_encrypted
      ? decryptSensitivePayload(row.totp_secret_encrypted)
      : '';

    let otpCode = String(params.oneTimeTotp || '').replace(/\D/g, '').slice(0, 6);
    if (!otpCode && totpSecret) {
      otpCode = generateTOTPFromSecret(totpSecret);
    }

    const nowIso = new Date().toISOString();
    let status: SubscriberBrokerConnectionStatus = 'DISCONNECTED';
    let message = 'Live Angel One SmartAPI authentication has not been verified yet.';

    if (
      params.verifyGateway &&
      row.broker_name === 'Angel One SmartAPI' &&
      otpCode.length === 6
    ) {
      try {
        const loginRes = await angelBrokerService.performSmartApiLogin({
          apiKey,
          clientCode: row.client_code,
          mpin,
          totp: otpCode,
          timeoutMs: 6500,
          subscriberEmail: cleanEmail,
        });

        const json = loginRes.json;

        if (json?.status === true && typeof json?.data?.jwtToken === 'string' && json.data.jwtToken.length > 20) {
          status = 'CONNECTED';
          angelBrokerService.setSubscriberSession({
            email: cleanEmail,
            brokerName: row.broker_name || 'Angel One SmartAPI',
            apiKey,
            apiKeyMasked: row.api_key_masked || maskApiKey(apiKey),
            clientCode: row.client_code,
            accountName: json?.data?.name || `Angel One (${row.client_code})`,
            jwtToken: json.data.jwtToken,
            refreshToken: json.data.refreshToken || null,
            feedToken: json.data.feedToken || null,
          });
          const nowIso = new Date().toISOString();
          void savePersistentBrokerSession({
            accountKey: buildSubscriberSessionAccountKey(cleanEmail),
            role: 'SUBSCRIBER',
            email: cleanEmail,
            clientCode: row.client_code,
            brokerName: row.broker_name || 'Angel One SmartAPI',
            apiKey,
            mpin,
            totpSecret: row.totp_secret_encrypted ? decryptSensitivePayload(row.totp_secret_encrypted) : null,
            jwtToken: json.data.jwtToken,
            refreshToken: json.data.refreshToken || null,
            feedToken: json.data.feedToken || null,
            keepAliveOnLogout: true,
            isConnected: true,
            accountName: json?.data?.name || `Angel One (${row.client_code})`,
            lastLoginAt: nowIso,
            lastRefreshAt: nowIso,
            lastVerifiedAt: nowIso,
            lastError: null,
          });
          // Fetch live RMS margin balance immediately for this subscriber's session
          await angelBrokerService.fetchRMSBalance({
            subscriberEmail: cleanEmail,
            role: 'SUBSCRIBER',
          });
          message = `Live Angel One SmartAPI JWT authentication succeeded for ${row.client_code}. Live Angel Order Book & RMS margin synced.`;
        } else {
          angelBrokerService.clearSubscriberSession(cleanEmail);
          status = 'ERROR';
          const code = json?.errorcode ? ` [${json.errorcode}]` : '';
          if (loginRes.formattedError) {
            message = `${loginRes.formattedError}${code}`;
          } else {
            message = json?.message
              ? `Angel One gateway rejected login: ${json.message}${code}`
              : `Angel One gateway did not return a valid JWT session (HTTP ${loginRes.status}).`;
          }
        }
      } catch (err: any) {
        angelBrokerService.clearSubscriberSession(cleanEmail);
        status = 'ERROR';
        message = `Angel One SmartAPI gateway request failed for ${row.client_code}: ${err?.message || 'Network timeout'}.`;
      }
    } else if (otpCode.length !== 6) {
      status = 'ERROR';
      message = `Valid 6-digit TOTP or Base32 TOTP Secret is required to verify live Angel One SmartAPI login for ${row.client_code}.`;
    } else {
      status = 'SAVED';
      message = `Credentials saved for ${row.client_code}. Enable live gateway verification with 6-digit TOTP to authenticate.`;
    }

    db.prepare(
      `UPDATE Subscriber_Broker_APIs
       SET connection_status = ?, last_status_message = ?, last_tested_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(status, message, nowIso, nowIso, row.id);

    const updated = this.getSubscriberBrokerApi(cleanEmail)!;
    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: 'SUBSCRIBER',
      action: status === 'CONNECTED' ? 'SUBSCRIBER_BROKER_API_VERIFIED' : 'SUBSCRIBER_BROKER_API_TEST_ERROR',
      targetEmail: cleanEmail,
      entityType: 'Subscriber_Broker_APIs',
      entityId: updated.id,
      details: {
        brokerName: updated.brokerName,
        clientCode: updated.clientCode,
        connectionStatus: status,
      },
      ipAddress: params.ipAddress,
    });

    return {
      success: status === 'CONNECTED',
      message,
      config: updated,
    };
  }

  /**
   * Re-authenticates a subscriber's saved Angel One SmartAPI session in RAM after server restart / cold start
   * using their encrypted API Key, MPIN, and Base32 TOTP Secret.
   */
  public async ensureSubscriberLiveSession(emailRaw: string): Promise<boolean> {
    const cleanEmail = normalizeEmail(emailRaw);
    if (!cleanEmail) return false;
    if (angelBrokerService.hasVerifiedSubscriberSession(cleanEmail)) return true;

    const failedUntil = this.subscriberSessionRestoreFailedUntil.get(cleanEmail) || 0;
    if (Date.now() < failedUntil) return false;

    const existingPromise = this.subscriberSessionRestoreInFlight.get(cleanEmail);
    if (existingPromise) return existingPromise;

    const restoreTask = (async (): Promise<boolean> => {
      try {
        const db = getDb();
        const row = db
          .prepare(
            `SELECT * FROM Subscriber_Broker_APIs
             WHERE LOWER(email) = LOWER(?) AND connection_status = 'CONNECTED'
             LIMIT 1`
          )
          .get(cleanEmail) as any;

        if (!row || !row.api_key_encrypted || !row.mpin_encrypted || !row.totp_secret_encrypted) {
          return false;
        }
        if (row.broker_name && row.broker_name !== 'Angel One SmartAPI') {
          return false;
        }

        const apiKey = decryptSensitivePayload(row.api_key_encrypted);
        const mpin = decryptSensitivePayload(row.mpin_encrypted);
        const totpSecret = decryptSensitivePayload(row.totp_secret_encrypted);
        if (!apiKey || !mpin || !totpSecret) return false;

        const otpCode = generateTOTPFromSecret(totpSecret);
        if (otpCode.length !== 6) return false;

        const loginRes = await angelBrokerService.performSmartApiLogin({
          apiKey,
          clientCode: row.client_code,
          mpin,
          totp: otpCode,
          timeoutMs: 6500,
          subscriberEmail: cleanEmail,
        });
        const json = loginRes.json;
        if (
          json?.status === true &&
          typeof json?.data?.jwtToken === 'string' &&
          json.data.jwtToken.length > 20
        ) {
          angelBrokerService.setSubscriberSession({
            email: cleanEmail,
            brokerName: row.broker_name || 'Angel One SmartAPI',
            apiKey,
            apiKeyMasked: row.api_key_masked || maskApiKey(apiKey),
            clientCode: row.client_code,
            accountName: json?.data?.name || `Angel One (${row.client_code})`,
            jwtToken: json.data.jwtToken,
            refreshToken: json.data.refreshToken || null,
            feedToken: json.data.feedToken || null,
          });
          this.subscriberSessionRestoreFailedUntil.delete(cleanEmail);
          const nowIso = new Date().toISOString();
          void savePersistentBrokerSession({
            accountKey: buildSubscriberSessionAccountKey(cleanEmail),
            role: 'SUBSCRIBER',
            email: cleanEmail,
            clientCode: row.client_code,
            brokerName: row.broker_name || 'Angel One SmartAPI',
            apiKey,
            mpin,
            totpSecret,
            jwtToken: json.data.jwtToken,
            refreshToken: json.data.refreshToken || null,
            feedToken: json.data.feedToken || null,
            keepAliveOnLogout: true,
            isConnected: true,
            accountName: json?.data?.name || `Angel One (${row.client_code})`,
            lastRefreshAt: nowIso,
            lastVerifiedAt: nowIso,
            lastError: null,
          });
          angelBrokerService
            .fetchRMSBalance({ subscriberEmail: cleanEmail, role: 'SUBSCRIBER' })
            .catch(() => {});
          console.log(
            `[SESSION_PERSIST][AUTO_RELOGIN] role=SUBSCRIBER clientCode=${row.client_code} proxyIpUsed=${loginRes.proxyIpUsed || 'default'}`
          );
          return true;
        }

        const loginErrMsg = String(json?.message || loginRes.formattedError || `HTTP ${loginRes.status}`).slice(0, 260);
        console.warn(
          `[SESSION_PERSIST][FAILED] role=SUBSCRIBER clientCode=${row.client_code} proxyIpUsed=${loginRes.proxyIpUsed || 'none'} reason=${loginErrMsg}`
        );
        this.subscriberSessionRestoreFailedUntil.set(cleanEmail, Date.now() + 30_000);
        return false;
      } catch (err: any) {
        const errCode = err?.errorCode ? `[${err.errorCode}] ` : '';
        const errMsg = String(err?.message || err || 'Unknown session restore error').slice(0, 300);
        console.error(
          `[SESSION_PERSIST][FAILED] role=SUBSCRIBER email=${cleanEmail} reason=${errCode}${errMsg}`
        );
        this.subscriberSessionRestoreFailedUntil.set(cleanEmail, Date.now() + 30_000);
        return false;
      }
    })().finally(() => {
      this.subscriberSessionRestoreInFlight.delete(cleanEmail);
    });

    this.subscriberSessionRestoreInFlight.set(cleanEmail, restoreTask);
    return restoreTask;
  }

  public async restoreConnectedSubscriberSessionsOnBoot(): Promise<number> {
    try {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT email FROM Subscriber_Broker_APIs
           WHERE connection_status = 'CONNECTED'
             AND totp_secret_encrypted IS NOT NULL
             AND totp_secret_encrypted != ''`
        )
        .all() as Array<{ email: string }>;

      let restored = 0;
      for (const r of rows) {
        if (r?.email) {
          const ok = await this.ensureSubscriberLiveSession(r.email);
          if (ok) restored++;
        }
      }
      return restored;
    } catch {
      return 0;
    }
  }

  public deleteSubscriberBrokerApi(emailRaw: string, ipAddress?: string): boolean {
    const cleanEmail = normalizeEmail(emailRaw);
    if (!cleanEmail) return false;
    const db = getDb();
    const existing = db
      .prepare('SELECT id, broker_name, client_code FROM Subscriber_Broker_APIs WHERE email = ?')
      .get(cleanEmail) as any;
    if (!existing) return false;

    db.prepare('DELETE FROM Subscriber_Broker_APIs WHERE id = ?').run(existing.id);
    angelBrokerService.clearSubscriberSession(cleanEmail);
    void disablePersistentBrokerSession(
      buildSubscriberSessionAccountKey(cleanEmail),
      'SUBSCRIBER_MANUAL_DISCONNECT'
    );

    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: 'SUBSCRIBER',
      action: 'SUBSCRIBER_BROKER_API_REMOVED',
      targetEmail: cleanEmail,
      entityType: 'Subscriber_Broker_APIs',
      entityId: existing.id,
      details: {
        brokerName: existing.broker_name,
        clientCode: existing.client_code,
      },
      ipAddress,
    });

    return true;
  }

  private mapDisclaimerVersionRow(row: any): DisclaimerVersionRecord {
    let sections: DisclaimerSection[] = DEFAULT_DISCLAIMER_SECTIONS;
    try {
      const parsed = JSON.parse(String(row.sections_json || '[]'));
      if (Array.isArray(parsed) && parsed.length > 0) {
        sections = parsed;
      }
    } catch {
      sections = DEFAULT_DISCLAIMER_SECTIONS;
    }

    return {
      id: row.id,
      version: row.version,
      title: row.title || DEFAULT_DISCLAIMER_TITLE,
      subtitle: DEFAULT_DISCLAIMER_SUBTITLE,
      sections,
      footerNote: DEFAULT_DISCLAIMER_FOOTER,
      mandatoryCheckboxText: row.mandatory_checkbox_text || DEFAULT_DISCLAIMER_CHECKBOX_TEXT,
      publishedBy: row.published_by || 'SYSTEM',
      isActive: Boolean(row.is_active),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public getActiveDisclaimerVersion(): DisclaimerVersionRecord {
    this.ensureDefaultDisclaimerVersion();
    const db = getDb();
    const row = db
      .prepare(
        `SELECT * FROM Disclaimer_Versions
         WHERE is_active = 1
         ORDER BY created_at DESC LIMIT 1`
      )
      .get() as any;

    if (row) {
      return this.mapDisclaimerVersionRow(row);
    }

    const nowIso = new Date().toISOString();
    return {
      id: 'disc_v1_0',
      version: DEFAULT_DISCLAIMER_VERSION,
      title: DEFAULT_DISCLAIMER_TITLE,
      subtitle: DEFAULT_DISCLAIMER_SUBTITLE,
      sections: DEFAULT_DISCLAIMER_SECTIONS,
      footerNote: DEFAULT_DISCLAIMER_FOOTER,
      mandatoryCheckboxText: DEFAULT_DISCLAIMER_CHECKBOX_TEXT,
      publishedBy: 'SYSTEM',
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  public acceptDisclaimerVersion(params: {
    email: string;
    version: string;
    agreed: boolean;
    ipAddress?: string;
    userAgent?: string;
  }): {
    acceptance: DisclaimerAcceptanceRecord;
    session: SubscriptionSessionResponse;
  } {
    if (params.agreed !== true) {
      const err: any = new Error('You must agree to the disclaimer before proceeding.');
      err.statusCode = 400;
      err.errorCode = 'DISCLAIMER_AGREEMENT_REQUIRED';
      throw err;
    }

    const cleanEmail = normalizeEmail(params.email);
    const active = this.getActiveDisclaimerVersion();
    const requestedVersion = String(params.version || '').trim();

    if (!requestedVersion || requestedVersion !== active.version) {
      const err: any = new Error(
        `Disclaimer version changed to ${active.version}. Please review and accept the latest disclaimer.`
      );
      err.statusCode = 409;
      err.errorCode = 'DISCLAIMER_VERSION_CHANGED';
      throw err;
    }

    const db = getDb();
    const approved = this.getApprovedEmailRecord(cleanEmail);
    const user = this.ensureUserRecord(
      cleanEmail,
      approved?.fullName || undefined,
      approved?.mobileNumber || null
    );
    const nowIso = new Date().toISOString();

    const existing = db
      .prepare(
        `SELECT * FROM Disclaimer_Acceptances
         WHERE user_id = ? AND disclaimer_version = ? LIMIT 1`
      )
      .get(user.id, active.version) as any;

    let acceptanceId = existing?.id as string | undefined;
    if (!existing) {
      acceptanceId = `disc_acc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      db.prepare(
        `INSERT INTO Disclaimer_Acceptances
         (id, subscriber_id, user_id, email, mobile_number, disclaimer_version_id, disclaimer_version, status, accepted_at, ip_address, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ACCEPTED', ?, ?, ?, ?)`
      ).run(
        acceptanceId,
        user.id,
        user.id,
        cleanEmail,
        user.mobileNumber || approved?.mobileNumber || null,
        active.id,
        active.version,
        nowIso,
        params.ipAddress || null,
        params.userAgent ? params.userAgent.slice(0, 240) : null,
        nowIso
      );

      this.logAudit({
        actorEmail: cleanEmail,
        actorRole: this.isAdminEmail(cleanEmail) ? 'ADMIN' : 'SUBSCRIBER',
        action: 'DISCLAIMER_ACCEPTED',
        targetEmail: cleanEmail,
        entityType: 'Disclaimer_Acceptances',
        entityId: acceptanceId,
        details: {
          subscriberId: user.id,
          mobileNumber: user.mobileNumber || approved?.mobileNumber || null,
          disclaimerVersion: active.version,
          disclaimerVersionId: active.id,
        },
        ipAddress: params.ipAddress,
      });
    }

    const saved = db
      .prepare('SELECT * FROM Disclaimer_Acceptances WHERE id = ?')
      .get(acceptanceId!) as any;

    return {
      acceptance: {
        id: saved.id,
        subscriberId: saved.subscriber_id || saved.user_id,
        userId: saved.user_id,
        email: saved.email,
        mobileNumber: saved.mobile_number || null,
        subscriberName: user.fullName || null,
        disclaimerVersionId: saved.disclaimer_version_id,
        disclaimerVersion: saved.disclaimer_version,
        status: 'ACCEPTED',
        acceptedAt: saved.accepted_at,
        ipAddress: saved.ip_address || null,
        userAgent: saved.user_agent || null,
        createdAt: saved.created_at,
      },
      session: this.buildSessionResponse(cleanEmail),
    };
  }

  public getAdminDisclaimerOverview(): {
    activeDisclaimer: DisclaimerVersionRecord;
    versions: DisclaimerVersionRecord[];
    acceptances: DisclaimerAcceptanceRecord[];
  } {
    const activeDisclaimer = this.getActiveDisclaimerVersion();
    const db = getDb();
    const versionRows = db
      .prepare('SELECT * FROM Disclaimer_Versions ORDER BY created_at DESC')
      .all() as any[];

    const acceptanceRows = db
      .prepare(
        `SELECT da.*, u.full_name AS subscriber_name
         FROM Disclaimer_Acceptances da
         LEFT JOIN Users u ON u.id = da.user_id
         ORDER BY da.accepted_at DESC
         LIMIT 500`
      )
      .all() as any[];

    return {
      activeDisclaimer,
      versions: versionRows.map((r) => this.mapDisclaimerVersionRow(r)),
      acceptances: acceptanceRows.map((r) => ({
        id: r.id,
        subscriberId: r.subscriber_id || r.user_id,
        userId: r.user_id,
        email: r.email,
        mobileNumber: r.mobile_number || null,
        subscriberName: r.subscriber_name || null,
        disclaimerVersionId: r.disclaimer_version_id,
        disclaimerVersion: r.disclaimer_version,
        status: 'ACCEPTED',
        acceptedAt: r.accepted_at,
        ipAddress: r.ip_address || null,
        userAgent: r.user_agent || null,
        createdAt: r.created_at,
      })),
    };
  }

  public publishDisclaimerVersion(params: {
    actorEmail: string;
    version: string;
    title?: string;
    sections?: DisclaimerSection[];
    mandatoryCheckboxText?: string;
    ipAddress?: string;
  }): DisclaimerVersionRecord {
    const cleanVersion = String(params.version || '').trim();
    if (!cleanVersion || cleanVersion.length > 32) {
      throw new Error('A valid disclaimer version identifier (e.g. v1.1) is required.');
    }

    const db = getDb();
    const existingSame = db
      .prepare('SELECT id FROM Disclaimer_Versions WHERE version = ?')
      .get(cleanVersion) as { id: string } | undefined;
    if (existingSame) {
      throw new Error(`Disclaimer version ${cleanVersion} already exists.`);
    }

    const nowIso = new Date().toISOString();
    const id = `disc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const sections =
      Array.isArray(params.sections) && params.sections.length > 0
        ? params.sections
        : DEFAULT_DISCLAIMER_SECTIONS;

    db.prepare('UPDATE Disclaimer_Versions SET is_active = 0, updated_at = ? WHERE is_active = 1').run(
      nowIso
    );
    db.prepare(
      `INSERT INTO Disclaimer_Versions
       (id, version, title, sections_json, mandatory_checkbox_text, published_by, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      cleanVersion,
      params.title?.trim() || DEFAULT_DISCLAIMER_TITLE,
      JSON.stringify(sections),
      params.mandatoryCheckboxText?.trim() || DEFAULT_DISCLAIMER_CHECKBOX_TEXT,
      params.actorEmail,
      nowIso,
      nowIso
    );

    this.logAudit({
      actorEmail: params.actorEmail,
      actorRole: 'ADMIN',
      action: 'ADMIN_DISCLAIMER_PUBLISHED',
      targetEmail: null,
      entityType: 'Disclaimer_Versions',
      entityId: id,
      details: { version: cleanVersion },
      ipAddress: params.ipAddress,
    });

    const created = db.prepare('SELECT * FROM Disclaimer_Versions WHERE id = ?').get(id) as any;
    return this.mapDisclaimerVersionRow(created);
  }

  public updateSubscriberLanguage(params: {
    email: string;
    language: string;
    ipAddress?: string;
  }): {
    preferredLanguage: SubscriberLanguageCode;
    session: SubscriptionSessionResponse;
  } {
    const cleanInput = String(params.language || '').trim().toLowerCase() as SubscriberLanguageCode;
    if (!SUPPORTED_LANGUAGES.has(cleanInput)) {
      const err: any = new Error('Unsupported language selection.');
      err.statusCode = 400;
      throw err;
    }

    const cleanEmail = normalizeEmail(params.email);
    const db = getDb();
    const nowIso = new Date().toISOString();
    const approved = this.getApprovedEmailRecord(cleanEmail);
    const user = this.ensureUserRecord(
      cleanEmail,
      approved?.fullName || undefined,
      approved?.mobileNumber || null
    );

    db.prepare('UPDATE Users SET preferred_language = ?, updated_at = ? WHERE id = ?').run(
      cleanInput,
      nowIso,
      user.id
    );

    this.logAudit({
      actorEmail: cleanEmail,
      actorRole: this.isAdminEmail(cleanEmail) ? 'ADMIN' : 'SUBSCRIBER',
      action: 'SUBSCRIBER_LANGUAGE_UPDATED',
      targetEmail: cleanEmail,
      entityType: 'Users',
      entityId: user.id,
      details: { preferredLanguage: cleanInput },
      ipAddress: params.ipAddress,
    });

    return {
      preferredLanguage: cleanInput,
      session: this.buildSessionResponse(cleanEmail),
    };
  }

  // ============================================================================
  // CANONICAL PERSISTENT `subscribers` LIFECYCLE TABLE
  // Preserves `status = 'approved'` continuously across logouts, logins, page
  // refreshes, and server restarts until `Date.now() > expires_at`.
  // ============================================================================

  private subscribersTableReady = false;

  public ensurePersistentSubscribersTable(): void {
    if (this.subscribersTableReady) return;
    const db = getDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS subscribers (
        user_id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        mobile_number TEXT,
        full_name TEXT,
        plan_type TEXT NOT NULL CHECK (plan_type IN ('1_month', '3_month')),
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'expired')),
        approved_at INTEGER,
        expires_at INTEGER,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_subscribers_email ON subscribers(email);
      CREATE INDEX IF NOT EXISTS idx_subscribers_mobile ON subscribers(mobile_number);
      CREATE INDEX IF NOT EXISTS idx_subscribers_status ON subscribers(status);
    `);
    this.subscribersTableReady = true;
  }

  public upsertPersistentSubscriberRecord(params: {
    userId: string;
    email: string;
    mobileNumber?: string | null;
    fullName?: string | null;
    planType: '1_month' | '3_month';
    status: 'pending' | 'approved' | 'expired';
    approvedAtMs: number | null;
    expiresAtMs: number | null;
  }): void {
    this.ensurePersistentSubscribersTable();
    const db = getDb();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cleanEmail = normalizeEmail(params.email);
    const cleanUserId = String(params.userId || cleanEmail).trim();

    // Never revert an active unexpired 'approved' subscriber back to 'pending'
    const existing = db
      .prepare(`SELECT status, approved_at, expires_at, plan_type FROM subscribers WHERE user_id = ? LIMIT 1`)
      .get(cleanUserId) as
      | { status: string; approved_at: number | null; expires_at: number | null; plan_type: string }
      | undefined;

    if (
      existing &&
      existing.status === 'approved' &&
      typeof existing.expires_at === 'number' &&
      existing.expires_at > nowMs &&
      params.status === 'pending'
    ) {
      return;
    }

    let finalStatus = params.status;
    if (
      finalStatus === 'approved' &&
      typeof params.expiresAtMs === 'number' &&
      nowMs > params.expiresAtMs
    ) {
      finalStatus = 'expired';
    }

    db.prepare(
      `INSERT INTO subscribers
         (user_id, email, mobile_number, full_name, plan_type, status, approved_at, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         email = excluded.email,
         mobile_number = COALESCE(excluded.mobile_number, subscribers.mobile_number),
         full_name = COALESCE(excluded.full_name, subscribers.full_name),
         plan_type = excluded.plan_type,
         status = excluded.status,
         approved_at = COALESCE(excluded.approved_at, subscribers.approved_at),
         expires_at = COALESCE(excluded.expires_at, subscribers.expires_at),
         updated_at = excluded.updated_at`
    ).run(
      cleanUserId,
      cleanEmail,
      params.mobileNumber || null,
      params.fullName || null,
      params.planType,
      finalStatus,
      params.approvedAtMs,
      params.expiresAtMs,
      nowIso
    );
  }

  public ensurePersistentSubscribersTableAndSync(): number {
    this.ensurePersistentSubscribersTable();
    const db = getDb();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // 1. Auto-expire any approved subscriber strictly past `expires_at`
    db.prepare(
      `UPDATE subscribers
       SET status = 'expired', updated_at = ?
       WHERE status = 'approved' AND expires_at IS NOT NULL AND expires_at < ?`
    ).run(nowIso, nowMs);

    // 2. Backfill / reconcile from User_Subscriptions (latest per user_id)
    const subRows = db
      .prepare(
        `SELECT us.user_id, us.email, us.mobile_number, us.plan_code, us.validity_months,
                us.status, us.approval_date, us.start_date, us.expiry_date, u.full_name
         FROM User_Subscriptions us
         LEFT JOIN Users u ON u.id = us.user_id
         ORDER BY us.expiry_date DESC, us.created_at DESC`
      )
      .all() as any[];

    const seenUsers = new Set<string>();
    for (const r of subRows) {
      const uid = String(r.user_id || r.email || '').trim();
      if (!uid || seenUsers.has(uid)) continue;
      seenUsers.add(uid);
      const expMs = Date.parse(r.expiry_date);
      const apprMs = Date.parse(r.approval_date || r.start_date || nowIso);
      const isApproved = r.status === 'ACTIVE' && Number.isFinite(expMs) && expMs > nowMs;
      this.upsertPersistentSubscriberRecord({
        userId: uid,
        email: String(r.email || ''),
        mobileNumber: r.mobile_number || null,
        fullName: r.full_name || null,
        planType: planCodeToPersistentPlanType(r.plan_code, r.validity_months),
        status: isApproved ? 'approved' : 'expired',
        approvedAtMs: Number.isFinite(apprMs) ? apprMs : null,
        expiresAtMs: Number.isFinite(expMs) ? expMs : null,
      });
    }

    // 3. Backfill any pending requests that do not have an unexpired approved row
    const pendingReqs = db
      .prepare(
        `SELECT sr.email, sr.mobile_number, sr.subscriber_name, sr.selected_plan_code, sr.validity_months, u.id AS user_id
         FROM Subscription_Requests sr
         LEFT JOIN Users u ON u.email = sr.email OR u.phone = sr.mobile_number
         WHERE sr.status = 'PENDING'`
      )
      .all() as any[];

    for (const pr of pendingReqs) {
      const email = String(pr.email || '').trim();
      const uid = String(pr.user_id || email || pr.mobile_number || '').trim();
      if (!uid || !email) continue;
      this.upsertPersistentSubscriberRecord({
        userId: uid,
        email,
        mobileNumber: pr.mobile_number || null,
        fullName: pr.subscriber_name || null,
        planType: planCodeToPersistentPlanType(pr.selected_plan_code, pr.validity_months),
        status: 'pending',
        approvedAtMs: null,
        expiresAtMs: null,
      });
    }

    const total = db.prepare(`SELECT COUNT(*) AS cnt FROM subscribers`).get() as { cnt: number };
    return Number(total?.cnt || 0);
  }

  public getPersistentSubscribersList(): PersistentSubscriberRecord[] {
    this.ensurePersistentSubscribersTable();
    const db = getDb();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    db.prepare(
      `UPDATE subscribers
       SET status = 'expired', updated_at = ?
       WHERE status = 'approved' AND expires_at IS NOT NULL AND expires_at < ?`
    ).run(nowIso, nowMs);

    const rows = db
      .prepare(
        `SELECT user_id, email, mobile_number, full_name, plan_type, status, approved_at, expires_at, updated_at
         FROM subscribers
         ORDER BY CASE status WHEN 'approved' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, updated_at DESC`
      )
      .all() as any[];

    return rows.map((r) => {
      const expMs = typeof r.expires_at === 'number' ? r.expires_at : null;
      const daysRemaining =
        expMs && expMs > nowMs ? Math.max(0, Math.ceil((expMs - nowMs) / (24 * 60 * 60 * 1000))) : 0;
      return {
        user_id: String(r.user_id),
        email: String(r.email),
        mobile_number: r.mobile_number ? String(r.mobile_number) : null,
        full_name: r.full_name ? String(r.full_name) : null,
        plan_type: r.plan_type === '3_month' ? '3_month' : '1_month',
        status: r.status === 'approved' ? 'approved' : r.status === 'pending' ? 'pending' : 'expired',
        approved_at: typeof r.approved_at === 'number' ? r.approved_at : null,
        expires_at: expMs,
        days_remaining: daysRemaining,
        updated_at: String(r.updated_at),
      };
    });
  }

  // ==========================================================================
  // DEDICATED FIRESTORE `subscribers` COLLECTION PERSISTENCE (CLOUD RUN SAFE)
  // Persists all subscriber details (name, email/ID, plan, start/expiry dates,
  // active/blocked status, registered device ID) directly in Google Cloud Firestore.
  // ==========================================================================

  public buildFirestoreSubscriberDoc(approvedIdOrEmailOrMobile: string): FirestoreSubscriberDoc | null {
    const db = getDb();
    const raw = String(approvedIdOrEmailOrMobile || '').trim();
    if (!raw) return null;

    let row = db
      .prepare('SELECT * FROM Approved_Emails WHERE id = ? LIMIT 1')
      .get(raw) as any;

    if (!row) {
      const rec = this.getApprovedEmailRecord(raw);
      if (rec) {
        row = db.prepare('SELECT * FROM Approved_Emails WHERE id = ? LIMIT 1').get(rec.id) as any;
      }
    }
    if (!row) return null;

    const cleanEmail = normalizeEmail(row.email);
    if (cleanEmail === DEFAULT_ADMIN_EMAIL) {
      return null;
    }

    const approved = this.mapApprovedRow(row);
    const userRow = db
      .prepare(
        `SELECT id, email, full_name, phone, active_device_id, active_device_label
         FROM Users
         WHERE email = ? OR (phone IS NOT NULL AND phone = ?)
         LIMIT 1`
      )
      .get(cleanEmail, approved.mobileNumber || '__NONE__') as any;

    const subs = this.querySubscriberSubscriptions(cleanEmail, approved.mobileNumber);
    const latestSub = subs[0] || null;
    const nowMs = Date.now();

    let status: FirestoreSubscriberDoc['status'] = 'PENDING';
    if (approved.status === 'BLOCKED' || !approved.isActive) {
      status = 'BLOCKED';
    } else if (approved.status === 'REJECTED') {
      status = 'REJECTED';
    } else if (approved.status === 'APPROVED') {
      if (latestSub && latestSub.status === 'EXPIRED') {
        status = 'EXPIRED';
      } else if (
        latestSub &&
        latestSub.expiry_date &&
        Date.parse(latestSub.expiry_date) <= nowMs
      ) {
        status = 'EXPIRED';
      } else {
        status = 'ACTIVE';
      }
    }

    const planCode: 'MONTHLY' | 'QUARTERLY' | null =
      latestSub?.plan_code === 'QUARTERLY'
        ? 'QUARTERLY'
        : latestSub?.plan_code === 'MONTHLY'
        ? 'MONTHLY'
        : null;

    const validityMonths: 1 | 3 | null =
      latestSub?.validity_months === 3
        ? 3
        : latestSub?.validity_months === 1
        ? 1
        : planCode === 'QUARTERLY'
        ? 3
        : planCode === 'MONTHLY'
        ? 1
        : null;

    const subStatus: FirestoreSubscriberDoc['subscriptionStatus'] =
      latestSub?.status === 'ACTIVE' ||
      latestSub?.status === 'EXPIRED' ||
      latestSub?.status === 'SUSPENDED' ||
      latestSub?.status === 'CANCELLED'
        ? latestSub.status
        : null;

    return {
      id: approved.id,
      subscriberId: userRow?.id || null,
      name: approved.fullName || userRow?.full_name || null,
      email: cleanEmail,
      mobileNumber: approved.mobileNumber || userRow?.phone || null,
      subscriptionPlan: planCode,
      subscriptionPlanName: latestSub?.plan_name || null,
      validityMonths,
      subscriptionId: latestSub?.id || null,
      subscriptionStatus: subStatus,
      startDate: latestSub?.start_date || null,
      expiryDate: latestSub?.expiry_date || null,
      approvalStatus: approved.status,
      isActive: approved.isActive,
      status,
      registeredDeviceId: userRow?.active_device_id || null,
      registeredDeviceLabel: userRow?.active_device_label || null,
      approvedAt: approved.approvedAt || null,
      addedBy: approved.addedBy || 'admin',
      notes: approved.notes || null,
      amountPaid: Number(latestSub?.amount_paid || 0),
      transactionId: latestSub?.transaction_id || null,
      ...(row.password_hash ? { passwordHash: String(row.password_hash) } : {}),
      ...(row.password_updated_at ? { passwordUpdatedAt: String(row.password_updated_at) } : {}),
      autoTradingEnabled:
        row.auto_trading_enabled === undefined || row.auto_trading_enabled === null
          ? true
          : Boolean(row.auto_trading_enabled),
      autoTradingUpdatedAt: row.auto_trading_updated_at ? String(row.auto_trading_updated_at) : null,
      autoTradingUpdatedBy: row.auto_trading_updated_by ? String(row.auto_trading_updated_by) : null,
      createdAt: approved.createdAt,
      updatedAt: approved.updatedAt || new Date().toISOString(),
    };
  }

  public async persistSubscriberToFirestoreStrict(
    approvedIdOrEmailOrMobile: string,
    actorEmail = 'admin'
  ): Promise<FirestoreSubscriberDoc | null> {
    const docPayload = this.buildFirestoreSubscriberDoc(approvedIdOrEmailOrMobile);
    if (!docPayload) return null;
    const saved = await upsertSubscriberInFirestore(docPayload);
    await mergeAdminConsoleStateInFirestore({ subscribersInitialized: true }, actorEmail).catch(
      () => {}
    );
    return saved;
  }

  public async persistAllSubscribersToFirestoreStrict(actorEmail = 'admin'): Promise<number> {
    const db = getDb();
    const rows = db
      .prepare('SELECT id FROM Approved_Emails WHERE email != ?')
      .all(DEFAULT_ADMIN_EMAIL) as Array<{ id: string }>;
    let count = 0;
    for (const r of rows) {
      const docPayload = this.buildFirestoreSubscriberDoc(r.id);
      if (!docPayload) continue;
      await upsertSubscriberInFirestore(docPayload);
      count += 1;
    }
    await mergeAdminConsoleStateInFirestore({ subscribersInitialized: true }, actorEmail);
    return count;
  }

  public async deleteSubscriberRecordFromFirestoreStrict(
    approvedId: string,
    actorEmail = 'admin'
  ): Promise<void> {
    await deleteSubscriberFromFirestore(approvedId);
    await mergeAdminConsoleStateInFirestore({ subscribersInitialized: true }, actorEmail).catch(
      () => {}
    );
  }

  /**
   * Reads the latest subscribers directly from the dedicated Firestore `subscribers`
   * collection and reconciles local SQLite cache tables (`Approved_Emails`, `Users`,
   * `User_Subscriptions`, `subscribers`). Throws `FirestorePersistenceError` (HTTP 503/500)
   * on Firestore read failure instead of silently returning empty defaults.
   */
  public async syncSubscribersFromFirestoreStrict(actorEmail = 'firestore-sync'): Promise<number> {
    const [remoteSubscribers, consoleState] = await Promise.all([
      listSubscribersFromFirestore(),
      readAdminConsoleStateFromFirestore(),
    ]);

    const db = getDb();
    const isInitialized = Boolean(consoleState.data?.subscribersInitialized);

    // One-time migration if Firestore `subscribers` has never been initialized yet
    if (remoteSubscribers.length === 0 && !isInitialized) {
      const localNonAdminRows = db
        .prepare('SELECT id FROM Approved_Emails WHERE email != ?')
        .all(DEFAULT_ADMIN_EMAIL) as Array<{ id: string }>;
      if (localNonAdminRows.length > 0) {
        return this.persistAllSubscribersToFirestoreStrict(actorEmail);
      }
      await mergeAdminConsoleStateInFirestore({ subscribersInitialized: true }, actorEmail);
      return 0;
    }

    const nowIso = new Date().toISOString();
    const plansByCode = new Map(this.getPlans().map((p) => [p.code, p]));
    const remoteIds = new Set<string>();

    for (const sub of remoteSubscribers) {
      const cleanEmail = normalizeEmail(sub.email);
      if (!cleanEmail || cleanEmail === DEFAULT_ADMIN_EMAIL) continue;
      remoteIds.add(sub.id);

      const effectiveApprovalStatus: ApprovedEmailStatus =
        sub.approvalStatus === 'APPROVED' ||
        sub.approvalStatus === 'BLOCKED' ||
        sub.approvalStatus === 'REJECTED'
          ? sub.approvalStatus
          : 'PENDING';
      const effectiveIsActive =
        effectiveApprovalStatus === 'BLOCKED' || effectiveApprovalStatus === 'REJECTED'
          ? 0
          : sub.isActive
          ? 1
          : 0;

      // 1. Upsert Approved_Emails by id (handling any conflicting email row cleanly)
      const existingByEmail = db
        .prepare('SELECT id FROM Approved_Emails WHERE email = ? LIMIT 1')
        .get(cleanEmail) as { id: string } | undefined;
      if (existingByEmail && existingByEmail.id !== sub.id) {
        db.prepare('DELETE FROM Approved_Emails WHERE id = ?').run(existingByEmail.id);
      }

      db.prepare(
        `INSERT INTO Approved_Emails
         (id, email, mobile_number, full_name, status, is_active, approved_at, added_by, notes, password_hash, password_updated_at, auto_trading_enabled, auto_trading_updated_at, auto_trading_updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           email = excluded.email,
           mobile_number = excluded.mobile_number,
           full_name = excluded.full_name,
           status = excluded.status,
           is_active = excluded.is_active,
           approved_at = excluded.approved_at,
           added_by = excluded.added_by,
           notes = excluded.notes,
           password_hash = excluded.password_hash,
           password_updated_at = excluded.password_updated_at,
           auto_trading_enabled = excluded.auto_trading_enabled,
           auto_trading_updated_at = excluded.auto_trading_updated_at,
           auto_trading_updated_by = excluded.auto_trading_updated_by,
           updated_at = excluded.updated_at`
      ).run(
        sub.id,
        cleanEmail,
        sub.mobileNumber || null,
        sub.name || null,
        effectiveApprovalStatus,
        effectiveIsActive,
        sub.approvedAt || null,
        sub.addedBy || 'admin',
        sub.notes || null,
        sub.passwordHash || null,
        sub.passwordUpdatedAt || null,
        sub.autoTradingEnabled === false ? 0 : 1,
        sub.autoTradingUpdatedAt || null,
        sub.autoTradingUpdatedBy || null,
        sub.createdAt || nowIso,
        sub.updatedAt || nowIso
      );

      // 2. Upsert Users record & registered device ID
      const existingUser = db
        .prepare('SELECT id, active_device_id, active_device_label FROM Users WHERE email = ? LIMIT 1')
        .get(cleanEmail) as
        | { id: string; active_device_id: string | null; active_device_label: string | null }
        | undefined;
      const resolvedUserId = existingUser?.id || sub.subscriberId || `usr_${sub.id}`;

      if (existingUser) {
        db.prepare(
          `UPDATE Users
           SET full_name = COALESCE(?, full_name),
               phone = COALESCE(?, phone),
               active_device_id = COALESCE(?, active_device_id),
               active_device_label = COALESCE(?, active_device_label),
               updated_at = ?
           WHERE id = ?`
        ).run(
          sub.name || null,
          sub.mobileNumber || null,
          sub.registeredDeviceId || null,
          sub.registeredDeviceLabel || null,
          sub.updatedAt || nowIso,
          existingUser.id
        );
      } else {
        const displayName =
          sub.name ||
          (isSyntheticMobileEmail(cleanEmail)
            ? sub.mobileNumber || 'Subscriber'
            : cleanEmail.split('@')[0]);
        db.prepare(
          `INSERT INTO Users
           (id, email, full_name, phone, email_verified, active_device_id, active_device_label, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`
        ).run(
          resolvedUserId,
          cleanEmail,
          displayName,
          sub.mobileNumber || null,
          sub.registeredDeviceId || null,
          sub.registeredDeviceLabel || null,
          sub.createdAt || nowIso,
          sub.updatedAt || nowIso
        );
      }

      // 3. Upsert latest User_Subscriptions record if a plan is assigned
      if (sub.subscriptionPlan && sub.startDate && sub.expiryDate) {
        const planMeta = plansByCode.get(sub.subscriptionPlan);
        const subRowId = sub.subscriptionId || `sub_fs_${sub.id}`;
        const validityMonths = sub.validityMonths || (sub.subscriptionPlan === 'QUARTERLY' ? 3 : 1);
        const planName =
          sub.subscriptionPlanName ||
          planMeta?.name ||
          (sub.subscriptionPlan === 'QUARTERLY' ? '3 Months Plan' : '1 Month Plan');
        const planId = planMeta?.id || (sub.subscriptionPlan === 'QUARTERLY' ? 'plan_quarterly' : 'plan_monthly');
        const effectiveSubStatus: UserSubscriptionStatus =
          sub.subscriptionStatus ||
          (Date.parse(sub.expiryDate) > Date.now() ? 'ACTIVE' : 'EXPIRED');

        db.prepare(
          `INSERT INTO User_Subscriptions
           (id, user_id, email, mobile_number, plan_id, plan_code, plan_name, validity_months, status,
            start_date, expiry_date, amount_paid, transaction_id, created_by, approval_date, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             user_id = excluded.user_id,
             email = excluded.email,
             mobile_number = excluded.mobile_number,
             plan_id = excluded.plan_id,
             plan_code = excluded.plan_code,
             plan_name = excluded.plan_name,
             validity_months = excluded.validity_months,
             status = excluded.status,
             start_date = excluded.start_date,
             expiry_date = excluded.expiry_date,
             amount_paid = excluded.amount_paid,
             transaction_id = excluded.transaction_id,
             approval_date = excluded.approval_date,
             notes = excluded.notes,
             updated_at = excluded.updated_at`
        ).run(
          subRowId,
          resolvedUserId,
          cleanEmail,
          sub.mobileNumber || null,
          planId,
          sub.subscriptionPlan,
          planName,
          validityMonths,
          effectiveSubStatus,
          sub.startDate,
          sub.expiryDate,
          Number(sub.amountPaid || 0),
          sub.transactionId || null,
          sub.addedBy || 'admin',
          sub.approvedAt || sub.startDate,
          sub.notes || null,
          sub.createdAt || nowIso,
          sub.updatedAt || nowIso
        );

        const expMs = Date.parse(sub.expiryDate);
        const apprMs = Date.parse(sub.approvedAt || sub.startDate);
        this.upsertPersistentSubscriberRecord({
          userId: resolvedUserId,
          email: cleanEmail,
          mobileNumber: sub.mobileNumber || null,
          fullName: sub.name || null,
          planType: planCodeToPersistentPlanType(sub.subscriptionPlan, validityMonths),
          status:
            effectiveSubStatus === 'ACTIVE' && Number.isFinite(expMs) && expMs > Date.now()
              ? 'approved'
              : 'expired',
          approvedAtMs: Number.isFinite(apprMs) ? apprMs : null,
          expiresAtMs: Number.isFinite(expMs) ? expMs : null,
        });
      }
    }

    // 4. Remove local non-admin subscriber entries deleted in Firestore
    const localRows = db
      .prepare('SELECT id, email FROM Approved_Emails WHERE email != ?')
      .all(DEFAULT_ADMIN_EMAIL) as Array<{ id: string; email: string }>;
    for (const local of localRows) {
      if (!remoteIds.has(local.id)) {
        db.prepare('DELETE FROM Approved_Emails WHERE id = ?').run(local.id);
      }
    }

    return remoteSubscribers.length;
  }

  public async getAdminDashboardDataFromFirestoreStrict(): Promise<AdminDashboardData> {
    await this.syncSubscribersFromFirestoreStrict('admin-dashboard-fetch');
    return this.getAdminDashboardData();
  }

  public async getAdminSummaryCountsFromFirestoreStrict() {
    await this.syncSubscribersFromFirestoreStrict('admin-summary-fetch');
    return this.getAdminSummaryCounts();
  }
}

export const subscriptionService = new SubscriptionService();
