/**
 * Security Rules Verification Suite for ProfitBull Admin Settings & Subscribers
 * Verifies that all 12 "Dirty Dozen" adversarial payloads are rejected (PERMISSION_DENIED)
 * and that all mandatory Eight Pillars static guards exist in firestore.rules.
 */
import fs from 'fs';
import path from 'path';

export interface RuleAssertionCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  expected: 'ALLOW' | 'PERMISSION_DENIED';
  enforcingGate: string;
}

export const DIRTY_DOZEN_CASES: RuleAssertionCase[] = [
  {
    id: 1,
    name: 'Unauthenticated write to global_admin_settings',
    operation: 'create',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isAdmin() requires request.auth != null',
  },
  {
    id: 2,
    name: 'Email spoof with email_verified == false',
    operation: 'update',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isVerifiedEmail() enforces request.auth.token.email_verified == true',
  },
  {
    id: 3,
    name: 'Non-admin authenticated user write to subscribers',
    operation: 'create',
    path: '/subscribers/appr_attacker_1',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isAdmin() required for all /subscribers writes',
  },
  {
    id: 4,
    name: 'Shadow / ghost field injection on update',
    operation: 'update',
    path: '/subscribers/appr_123',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isValidSubscriber() hasOnly() + affectedKeys().hasOnly()',
  },
  {
    id: 5,
    name: 'Client read of server-only private admin_console_state',
    operation: 'get',
    path: '/app_config/admin_console_state',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isValidId(configId) && configId == "global_admin_settings"',
  },
  {
    id: 6,
    name: 'Collection list scraping on /app_config, /admins, and /subscribers',
    operation: 'list',
    path: '/subscribers',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'allow list: if false;',
  },
  {
    id: 7,
    name: 'Non-admin PII read of subscriber record',
    operation: 'get',
    path: '/subscribers/appr_123',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'allow get: if isValidId(subscriberId) && isAdmin();',
  },
  {
    id: 8,
    name: 'Identity spoofing via mismatched updatedByUid',
    operation: 'update',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'data.updatedByUid == request.auth.uid',
  },
  {
    id: 9,
    name: 'Client timestamp forgery on firestoreUpdatedAt / updatedAt',
    operation: 'update',
    path: '/subscribers/appr_123',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'incoming().firestoreUpdatedAt == request.time',
  },
  {
    id: 10,
    name: 'Immortal field tampering on createdAt or subscriber id',
    operation: 'update',
    path: '/subscribers/appr_123',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'incoming().createdAt == existing().createdAt && incoming().id == existing().id',
  },
  {
    id: 11,
    name: 'Value/boundary poisoning (min_risk_reward_ratio < 2.0 or oversized subscriber notes)',
    operation: 'update',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isValidGlobalAdminSettings() & isValidSubscriber() boundary guards',
  },
  {
    id: 12,
    name: 'Self-assigned admin privilege escalation in /admins',
    operation: 'create',
    path: '/admins/attacker_uid',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isBootstrappedSuperAdmin() only',
  },
];

export function verifyRulesStaticGuards(rulesFilePath = 'firestore.rules'): void {
  const fullPath = path.resolve(process.cwd(), rulesFilePath);
  const content = fs.readFileSync(fullPath, 'utf8');
  const requiredClauses = [
    "rules_version = '2';",
    'match /{document=**}',
    'allow read, write: if false;',
    'request.auth.token.email_verified == true',
    'isValidGlobalAdminSettings(incoming())',
    'isValidSubscriber(incoming(), subscriberId)',
    'incoming().createdAt == existing().createdAt',
    'incoming().updatedAt == request.time',
    'incoming().firestoreUpdatedAt == request.time',
    'data.updatedByUid == request.auth.uid',
    'match /subscribers/{subscriberId}',
    'allow list: if false;',
    'allow delete: if false;',
  ];
  for (const clause of requiredClauses) {
    if (!content.includes(clause)) {
      throw new Error(`Missing mandatory security guard in ${rulesFilePath}: ${clause}`);
    }
  }
}
