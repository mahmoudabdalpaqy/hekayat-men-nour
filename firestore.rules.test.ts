/**
 * Security Rules Verification Suite (Dirty Dozen + Multi-Tenant Threat Matrix)
 * Validates the security invariants declared in security_spec.md against firestore.rules.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  targetCollection: string;
  attackVector: string;
  expectedResult: 'PERMISSION_DENIED';
  enforcingGate: string;
}

export const dirtyDozenMatrix: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Self-Assigned Admin Role',
    targetCollection: 'users/{userId}',
    attackVector: 'Non-admin user attempts create with role: "admin"',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: "incoming().role == 'creator' || isAdmin()",
  },
  {
    id: 2,
    name: 'Privilege Escalation Update',
    targetCollection: 'users/{userId}',
    attackVector: 'Creator attempts update changing role to "admin"',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate:
      "incoming().role == existing().role && affectedKeys().hasOnly(['displayName', 'photoURL', 'lastActivityAt', 'updatedAt'])",
  },
  {
    id: 3,
    name: 'Ghost Field Shadow Injection',
    targetCollection: 'stories/{storyId}',
    attackVector: 'Payload includes unlisted field isOfficialFatwa: true',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isValidStory -> data.keys().hasOnly([...])',
  },
  {
    id: 4,
    name: 'Cross-Tenant Story Spoofing',
    targetCollection: 'stories/{storyId}',
    attackVector: 'Authenticated user sets ownerId to another user UID',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'incoming().ownerId == request.auth.uid',
  },
  {
    id: 5,
    name: 'Orphan Video Project',
    targetCollection: 'videoProjects/{projectId}',
    attackVector: 'Create video project referencing nonexistent storyId',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'exists(/databases/$(database)/documents/stories/$(incoming().storyId))',
  },
  {
    id: 6,
    name: 'PII Snooping',
    targetCollection: 'users/{userId} & users/{userId}/private/info',
    attackVector: 'Non-owner reads another user profile email or FCM token',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isOwner(userId) || isAdmin()',
  },
  {
    id: 7,
    name: 'Unverified Email Spoofing',
    targetCollection: 'admins / books / stories',
    attackVector: 'Auth token with email_verified: false attempts access',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'request.auth.token.email_verified == true',
  },
  {
    id: 8,
    name: 'ID Poisoning',
    targetCollection: 'books/{bookId}',
    attackVector: 'Document ID exceeding 128 chars or containing slashes/dots',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: "isValidId(bookId) -> id.matches('^[a-zA-Z0-9_\\\\-]+$')",
  },
  {
    id: 9,
    name: 'Oversized String Exhaustion',
    targetCollection: 'stories/{storyId}',
    attackVector: 'Title > 250 chars or originalText > 50,000 chars',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'data.title.size() <= 250 && data.originalText.size() <= 50000',
  },
  {
    id: 10,
    name: 'Immutable Timestamp Tampering',
    targetCollection: 'books/{bookId}',
    attackVector: 'Client submits backdated createdAt != request.time',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'isValidTimestamp(incoming().createdAt) -> val == request.time',
  },
  {
    id: 11,
    name: 'Audit Log Tampering',
    targetCollection: 'activityLogs/{logId}',
    attackVector: 'User attempts to update or delete an existing activity log',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'allow update, delete: if false;',
  },
  {
    id: 12,
    name: 'Unfiltered List Scraping',
    targetCollection: 'stories',
    attackVector: 'Non-admin runs unbounded collection query without ownerId filter',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'allow list: if isSignedIn() && (resource.data.ownerId == request.auth.uid || isAdmin())',
  },
  {
    id: 13,
    name: 'Self-Quota & Status Tampering',
    targetCollection: 'users/{userId}',
    attackVector: 'Creator attempts to raise quotaLimits, reset usageCounters, change planTier, or reactivate accountStatus',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: 'incoming().quotaLimits == existing().quotaLimits && incoming().usageCounters == existing().usageCounters && incoming().accountStatus == existing().accountStatus',
  },
  {
    id: 14,
    name: 'Suspended Account Write Block',
    targetCollection: 'books / stories / videoProjects / posts',
    attackVector: 'User with accountStatus == "suspended" attempts write or delete',
    expectedResult: 'PERMISSION_DENIED',
    enforcingGate: "isActiveUser() -> get(/users/$(uid)).data.get('accountStatus', 'active') == 'active'",
  },
];
