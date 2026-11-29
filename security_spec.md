# Security Specification & Threat Model — حكايات من نور (Hekayat Men Nour)

## 1. Data Invariants
1. **Identity Integrity**: Every document in `books`, `stories`, `videoProjects`, `posts`, `notifications`, `settings`, and `activityLogs` must have `ownerId == request.auth.uid` on creation, and `ownerId` and `createdAt` are immutable across updates.
2. **Role, Status & Quota Privilege Escalation Prevention**: Users creating their own `/users/{userId}` document may only assign `role: 'creator'`, `accountStatus: 'active'`, `planTier: 'free'`, initial default `quotaLimits`, and zeroed `usageCounters` unless they are the verified admin. Non-admins cannot self-modify `role`, `accountStatus`, `planTier`, `quotaLimits`, or `usageCounters`.
3. **Suspended Account Enforcement**: Accounts with `accountStatus == 'suspended'` are denied create/update/delete access across Firestore operational collections (`isActiveUser()`) and denied all protected Express `/api/*` and `/media/*` routes.
4. **PII Isolation**: User `/users/{userId}` documents are readable ONLY by `isOwner(userId)` or `isAdmin()` (never `isSignedIn()`), and sensitive credentials (`fcmToken`, private email sync) live in `/users/{userId}/private/info`.
5. **Relational Consistency**: A `videoProjects` or `posts` document cannot be created unless its referenced `storyId` exists in `/stories/{storyId}` and belongs to the creator (or admin).
6. **Terminal State & Audit Integrity**: `activityLogs` are append-only (no client update or delete). Published posts (`publishStatus == 'published'`) cannot regress to `draft` by non-admins.
7. **Temporal Integrity**: `createdAt` on create and `updatedAt` on update must equal `request.time`.
8. **Volumetric Bounds**: Every string field enforces `.size() <= MAX` and every list enforces `.size() <= MAX` to prevent Denial-of-Wallet storage exhaustion.

## 2. The "Dirty Dozen" Attack Payloads (+ Multi-Tenant Quota & Suspension Gates)
1. **Self-Assigned Admin Role**: `POST /users/{uid}` with `{ uid, displayName: "Attacker", role: "admin", ... }` by a non-admin user -> `PERMISSION_DENIED`.
2. **Privilege Escalation Update**: `PATCH /users/{uid}` changing `role` from `"creator"` to `"admin"` -> `PERMISSION_DENIED`.
3. **Ghost Field Shadow Injection**: `POST /stories/{id}` adding `{ ..., isOfficialFatwa: true }` -> `PERMISSION_DENIED` (`hasOnly`).
4. **Cross-Tenant Story Spoofing**: `POST /stories/{id}` with `ownerId: "victim_uid"` -> `PERMISSION_DENIED`.
5. **Orphan Video Project**: `POST /videoProjects/{id}` referencing nonexistent `storyId: "nonexistent_123"` -> `PERMISSION_DENIED` (`exists()`).
6. **PII Snooping**: `GET /users/victim_uid/private/info` or `GET /users/victim_uid` by another authenticated user -> `PERMISSION_DENIED`.
7. **Unverified Email Spoofing**: Request claiming admin email with `email_verified: false` -> `PERMISSION_DENIED`.
8. **ID Poisoning**: Document creation with 200-char ID or invalid characters `../etc/passwd` -> `PERMISSION_DENIED` (`isValidId`).
9. **Oversized String Exhaustion**: `POST /stories/{id}` with `title` length > 250 or `originalText` > 50,000 -> `PERMISSION_DENIED`.
10. **Immutable Timestamp Tampering**: `POST /books/{id}` with forged `createdAt` != `request.time` -> `PERMISSION_DENIED`.
11. **Audit Log Tampering**: `DELETE /activityLogs/{id}` or `UPDATE /activityLogs/{id}` by a creator -> `PERMISSION_DENIED`.
12. **Unfiltered List Scraping**: `LIST /stories` without `where('ownerId', '==', uid)` by non-admin -> `PERMISSION_DENIED` (`resource.data.ownerId == request.auth.uid`).
13. **Self-Quota / Plan Tampering**: Creator attempts `PATCH /users/{uid}` changing `quotaLimits.maxBooks`, `usageCounters.booksCount`, `planTier`, or `accountStatus` -> `PERMISSION_DENIED`.
14. **Suspended Tenant Write Attempt**: Account with `accountStatus: 'suspended'` attempts creating or deleting a book/story/video -> `PERMISSION_DENIED` (`isActiveUser()`).
