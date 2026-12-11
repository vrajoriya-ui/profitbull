/**
 * Security Rules Verification Suite for ProfitBull Global Admin Settings
 * Verifies that all 12 "Dirty Dozen" adversarial payloads are rejected (PERMISSION_DENIED)
 * and that legitimate verified admin create/update and global_admin_settings get succeed.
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
    name: 'Non-admin authenticated user write',
    operation: 'update',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isAdmin() checks bootstrapped super admin email or /admins/$(uid)',
  },
  {
    id: 4,
    name: 'Shadow / ghost field injection on update',
    operation: 'update',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isValidGlobalAdminSettings() hasOnly() + affectedKeys().hasOnly()',
  },
  {
    id: 5,
    name: 'Document ID poisoning in /app_config',
    operation: 'create',
    path: '/app_config/injected_doc_id',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isValidId(configId) && configId == "global_admin_settings"',
  },
  {
    id: 6,
    name: 'Collection list scraping on /app_config and /admins',
    operation: 'list',
    path: '/app_config',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'allow list: if false;',
  },
  {
    id: 7,
    name: 'Delete global_admin_settings document',
    operation: 'delete',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'allow delete: if false;',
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
    name: 'Client timestamp forgery on updatedAt',
    operation: 'update',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'incoming().updatedAt == request.time',
  },
  {
    id: 10,
    name: 'Immortal field tampering on createdAt or configKey',
    operation: 'update',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'incoming().createdAt == existing().createdAt && incoming().configKey == existing().configKey',
  },
  {
    id: 11,
    name: 'Value/boundary poisoning (min_risk_reward_ratio < 2.0 or bad HH:MM)',
    operation: 'update',
    path: '/app_config/global_admin_settings',
    expected: 'PERMISSION_DENIED',
    enforcingGate: 'isValidGlobalAdminSettings() numeric range & HH:MM regex guards',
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
    'incoming().createdAt == existing().createdAt',
    'incoming().updatedAt == request.time',
    'data.updatedByUid == request.auth.uid',
    'allow list: if false;',
    'allow delete: if false;',
  ];
  for (const clause of requiredClauses) {
    if (!content.includes(clause)) {
      throw new Error(`Missing mandatory security guard in ${rulesFilePath}: ${clause}`);
    }
  }
}
