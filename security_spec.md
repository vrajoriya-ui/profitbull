# Firestore Security Specification (ProfitBull Admin Settings & Subscribers)

## 1. Data Invariants
1. Inside `/app_config/{configId}`, only `global_admin_settings` is accessible to client SDKs (`get` for non-PII trading rules, verified `isAdmin()` for create/update). Server-only private documents such as `/app_config/admin_console_state` (encrypted broker vault & internal metadata) are strictly default-denied to all client SDKs.
2. `/app_config/global_admin_settings` contains zero PII and zero broker secrets; it stores only trading strategy rules, risk parameters, lot overrides, trading mode, and polling preferences.
3. Collection listing (`allow list`) is strictly forbidden across `/app_config`, `/admins`, and `/subscribers` for client SDKs to eliminate collection scraping.
4. Only a verified administrator (`request.auth != null && request.auth.token.email_verified == true` AND either bootstrapped super admin `vrajoriya@gmail.com` or present in `/admins/{uid}`) may create or update `/app_config/global_admin_settings` or read/write/delete `/subscribers/{subscriberId}`.
5. Every create and update on `/app_config/global_admin_settings` and `/subscribers/{subscriberId}` must pass its standalone `isValid[Entity]` blueprint helper with strict key allowlists (`hasAll` + `hasOnly`), exact types, bounded string lengths & numeric ranges, immutable `createdAt`, and server-enforced `request.time` timestamps.
6. `/subscribers/{subscriberId}` contains PII (`name`, `email`, `mobileNumber`, `registeredDeviceId`) and is strictly isolated to verified Admins (`isAdmin()`) — never readable by unauthenticated callers or non-admin signed-in users.
7. Users can never self-assign admin roles in `/admins/{adminUid}`; only the bootstrapped verified super admin can manage `/admins`.
8. Inside `/users/{userId}/scalping_state/{tradeDate}`, verified users can only `get` their own daily circuit-breaker state (`request.auth.uid == userId`); client-side writes/resets of circuit breakers are restricted strictly to verified Admins (server-side Cloud Run backend writes via Admin SDK) and `delete`/`list` are forbidden.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Write**: `setDoc('/app_config/global_admin_settings', validData)` with `request.auth == null`.
2. **Unverified Admin Email Spoof**: Write with `email: 'vrajoriya@gmail.com'` and `email_verified: false`.
3. **Non-Admin Authenticated User Write**: Verified user `other@example.com` attempting to update `/app_config/global_admin_settings` or write `/subscribers/sub_1`.
4. **Shadow / Ghost Field Injection**: Admin update adding extra undeclared key `isSuperAdmin: true` to `global_admin_settings` or `subscribers` (blocked by `hasOnly` + `affectedKeys().hasOnly(...)`).
5. **Private Vault Read Attempt**: Client attempting `getDoc('/app_config/admin_console_state')` (blocked by `configId == 'global_admin_settings'`).
6. **Collection Scraping (`list`)**: Client attempting `getDocs(collection(db, 'app_config'))`, `getDocs(collection(db, 'admins'))`, or `getDocs(collection(db, 'subscribers'))`.
7. **PII Blanket Read on `/subscribers`**: Authenticated non-admin user attempting `getDoc('/subscribers/appr_123')`.
8. **Identity Spoofing on `updatedByUid`**: Admin writing `updatedByUid: 'spoofed-other-uid' != request.auth.uid` on `global_admin_settings`.
9. **Client Timestamp Forgery**: Admin sending client-forged `updatedAt` or `firestoreUpdatedAt` instead of `request.time`.
10. **Immortal Field Tampering**: Admin modifying `createdAt`, `configKey`, or subscriber `id` during an update.
11. **Value / Boundary Poisoning**: Admin setting `min_risk_reward_ratio: 0.5`, bad HH:MM `'99:99'`, oversized 2KB subscriber `notes`, or mismatched subscriber doc ID.
12. **Self-Assigned Privilege Escalation & Circuit Breaker Bypass**: Non-admin creating `/admins/{ownUid}` or attempting to reset `circuitBreakerLocked: false` in `/users/{ownUid}/scalping_state/2026-12-16`.
