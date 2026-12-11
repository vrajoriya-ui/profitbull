# Firestore Security Specification (ProfitBull Global Admin Settings)

## 1. Data Invariants
1. Only one configuration document ID (`global_admin_settings`) is permitted inside `/app_config/{configId}`.
2. `/app_config/global_admin_settings` contains zero PII and zero broker secrets; it stores only trading strategy rules, risk parameters, lot overrides, trading mode, and polling preferences.
3. Collection listing (`allow list`) and document deletion (`allow delete`) are strictly forbidden on `/app_config` and `/admins`.
4. Only a verified administrator (`request.auth != null && request.auth.token.email_verified == true` AND either bootstrapped super admin `vrajoriya@gmail.com` or present in `/admins/{uid}`) may create or update `/app_config/global_admin_settings`.
5. Every create and update must pass the full `isValidGlobalAdminSettings(incoming())` validation blueprint with strict key allowlists (`hasAll` + `hasOnly`), exact types, bounded numeric ranges, HH:MM regex patterns, immutable `createdAt`, server-enforced `request.time` timestamps, and `updatedByUid == request.auth.uid`.
6. Users can never self-assign admin roles in `/admins/{adminUid}`; only the bootstrapped verified super admin can manage `/admins`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Write**: `setDoc('/app_config/global_admin_settings', validData)` with `request.auth == null`.
2. **Unverified Admin Email Spoof**: Write with `email: 'vrajoriya@gmail.com'` and `email_verified: false`.
3. **Non-Admin Authenticated User Write**: Verified user `other@example.com` attempting to update `/app_config/global_admin_settings`.
4. **Shadow / Ghost Field Injection**: Admin update adding extra undeclared key `isSuperAdmin: true` (blocked by `hasOnly` + `affectedKeys().hasOnly(...)`).
5. **Document ID Poisoning**: Admin creating `/app_config/other_config_doc` or a 1.5KB junk ID (blocked by `configId == 'global_admin_settings'` and `isValidId`).
6. **Collection Scraping (`list`)**: Attempting `getDocs(collection(db, 'app_config'))` or `getDocs(collection(db, 'admins'))`.
7. **Delete Destruction**: Admin or non-admin attempting `deleteDoc('/app_config/global_admin_settings')`.
8. **Identity Spoofing on `updatedByUid`**: Admin writing `updatedByUid: 'spoofed-other-uid' != request.auth.uid`.
9. **Client Timestamp Forgery**: Admin sending `updatedAt: Timestamp(2020-01-01)` instead of `request.time`.
10. **Immortal Field Tampering**: Admin modifying `createdAt` or `configKey` during an update.
11. **Value / Boundary Poisoning**: Admin setting `auto_refresh_interval_sec: 1` (below min 5) or `min_risk_reward_ratio: 0.5` (below min 2.0) or `nse_last_entry_time_ist: '99:99'` (invalid HH:MM) or injecting an extra key inside `enabled_segments`.
12. **Self-Assigned Privilege Escalation**: Non-admin creating `/admins/{ownUid}` with `{ uid: ownUid, role: 'ADMIN', createdAt: request.time }`.
