import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { authFetch } from '../lib/apiClient';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  AccountStatus,
  ActivityLog,
  AdminAlertItem,
  AdminAuditLogItem,
  AdminDashboardData,
  AdminTenantSummary,
  AppNotification,
  IslamicBook,
  OperationalEventItem,
  PlanTemplateConfig,
  PlanTier,
  PublishPost,
  QuotaPercentages,
  StoryRecord,
  TenantQuotaLimits,
  UserProfile,
  UserRole,
  UserSettings,
  VideoProject,
} from '../types/studio';
import { useAuth } from './AuthContext';

export interface CustomerSupportInspection {
  tenant: AdminTenantSummary;
  books: IslamicBook[];
  stories: StoryRecord[];
  videoProjects: VideoProject[];
  quotaPercentages?: QuotaPercentages;
  recentEvents?: OperationalEventItem[];
  serverOverview: {
    diskUsage: NonNullable<AdminTenantSummary['diskUsage']>;
    booksCount: number;
    projectsCount: number;
    storiesCount: number;
  } | null;
}

export interface AdminPlatformContentSnapshot {
  stories: StoryRecord[];
  videoProjects: VideoProject[];
  posts: PublishPost[];
}

interface StudioDataContextValue {
  books: IslamicBook[];
  stories: StoryRecord[];
  videoProjects: VideoProject[];
  posts: PublishPost[];
  notifications: AppNotification[];
  settings: UserSettings | null;
  activityLogs: ActivityLog[];
  allUsers: UserProfile[];
  adminTenants: AdminTenantSummary[];
  adminAuditLogs: AdminAuditLogItem[];
  adminDashboard: AdminDashboardData | null;
  adminAlerts: AdminAlertItem[];
  quarantinedFiles: string[];
  planTemplates: PlanTemplateConfig[];
  dataReady: boolean;
  refreshAdminData: () => Promise<void>;
  fetchAdminDashboard: (range?: 'daily' | 'weekly' | 'monthly') => Promise<AdminDashboardData | null>;
  fetchAdminAlerts: () => Promise<void>;
  fetchPlanTemplates: () => Promise<void>;
  savePlanTemplate: (
    tier: PlanTier,
    payload: {
      nameAr: string;
      descriptionAr: string;
      quotaLimits: TenantQuotaLimits;
      applyToExistingTierTenants?: boolean;
    }
  ) => Promise<{ updatedTenantsCount: number }>;
  fetchAdminPlatformContent: () => Promise<AdminPlatformContentSnapshot>;
  adminModerateStory: (
    storyId: string,
    ownerUid: string,
    decision: 'approved' | 'rejected',
    oldStatus: string
  ) => Promise<void>;
  addBookRecord: (book: Omit<IslamicBook, 'createdAt' | 'updatedAt'>) => Promise<void>;
  deleteBookRecord: (bookId: string) => Promise<void>;
  saveStoryRecord: (story: Omit<StoryRecord, 'createdAt' | 'updatedAt'>, isNew?: boolean) => Promise<void>;
  approveStory: (storyId: string) => Promise<void>;
  deleteStoryRecord: (storyId: string) => Promise<void>;
  saveVideoProject: (project: Omit<VideoProject, 'createdAt' | 'updatedAt'>, isNew?: boolean) => Promise<void>;
  markVideoExported: (projectId: string, exportedVideoUrl: string) => Promise<void>;
  savePostRecord: (post: Omit<PublishPost, 'createdAt' | 'updatedAt'>, isNew?: boolean) => Promise<void>;
  deletePostRecord: (postId: string) => Promise<void>;
  createNotification: (notif: Omit<AppNotification, 'id' | 'ownerId' | 'read' | 'createdAt'>) => Promise<void>;
  markNotificationRead: (notifId: string) => Promise<void>;
  saveUserSettings: (patch: Partial<UserSettings>) => Promise<void>;
  updateUserRole: (uid: string, role: UserRole) => Promise<void>;
  updateUserStatus: (uid: string, accountStatus: AccountStatus) => Promise<void>;
  updateUserQuotas: (uid: string, quotaLimits: Partial<TenantQuotaLimits>, planTier?: PlanTier) => Promise<void>;
  inspectCustomerWorkspace: (targetUid: string) => Promise<CustomerSupportInspection>;
  logActivity: (entry: {
    action: string;
    targetType: ActivityLog['targetType'];
    targetId?: string;
    details?: string;
    aiTokensUsed?: number;
    estimatedCostUsd?: number;
  }) => Promise<void>;
}

const StudioDataContext = createContext<StudioDataContextValue | null>(null);

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

export function StudioDataProvider({ children }: { children: React.ReactNode }) {
  const { user, profile, isAdmin, refreshTenantQuota } = useAuth();

  const [books, setBooks] = useState<IslamicBook[]>([]);
  const [stories, setStories] = useState<StoryRecord[]>([]);
  const [videoProjects, setVideoProjects] = useState<VideoProject[]>([]);
  const [posts, setPosts] = useState<PublishPost[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [adminTenants, setAdminTenants] = useState<AdminTenantSummary[]>([]);
  const [adminAuditLogs, setAdminAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [adminDashboard, setAdminDashboard] = useState<AdminDashboardData | null>(null);
  const [adminAlerts, setAdminAlerts] = useState<AdminAlertItem[]>([]);
  const [quarantinedFiles, setQuarantinedFiles] = useState<string[]>([]);
  const [planTemplates, setPlanTemplates] = useState<PlanTemplateConfig[]>([]);
  const [dataReady, setDataReady] = useState(false);

  const fetchAdminDashboard = useCallback(
    async (range: 'daily' | 'weekly' | 'monthly' = 'daily'): Promise<AdminDashboardData | null> => {
      if (!user || !isAdmin) return null;
      try {
        const res = await authFetch(`/api/admin/dashboard?range=${encodeURIComponent(range)}`);
        if (res.ok) {
          const data = (await res.json()) as AdminDashboardData;
          setAdminDashboard(data);
          return data;
        }
      } catch {
        // ignore offline
      }
      return null;
    },
    [user, isAdmin]
  );

  const fetchAdminAlerts = useCallback(async () => {
    if (!user || !isAdmin) return;
    try {
      const res = await authFetch('/api/admin/alerts');
      if (res.ok) {
        const data = (await res.json()) as {
          alerts?: AdminAlertItem[];
          quarantinedFiles?: string[];
        };
        setAdminAlerts(data.alerts || []);
        setQuarantinedFiles(data.quarantinedFiles || []);
      }
    } catch {
      // ignore offline
    }
  }, [user, isAdmin]);

  const fetchPlanTemplates = useCallback(async () => {
    if (!user || !isAdmin) return;
    try {
      const res = await authFetch('/api/admin/plan-templates');
      if (res.ok) {
        const data = (await res.json()) as { templates?: PlanTemplateConfig[] };
        setPlanTemplates(data.templates || []);
      }
    } catch {
      // ignore offline
    }
  }, [user, isAdmin]);

  const refreshAdminData = useCallback(async () => {
    if (!user || !isAdmin) return;
    try {
      const [tenantsRes, auditRes, dashRes, alertsRes, templatesRes] = await Promise.all([
        authFetch('/api/admin/tenants'),
        authFetch('/api/admin/audit-logs'),
        authFetch('/api/admin/dashboard?range=daily'),
        authFetch('/api/admin/alerts'),
        authFetch('/api/admin/plan-templates'),
      ]);
      if (tenantsRes.ok) {
        const data = (await tenantsRes.json()) as { tenants?: AdminTenantSummary[] };
        setAdminTenants(data.tenants || []);
      }
      if (auditRes.ok) {
        const auditData = (await auditRes.json()) as { logs?: AdminAuditLogItem[] };
        setAdminAuditLogs(auditData.logs || []);
      }
      if (dashRes.ok) {
        const dashData = (await dashRes.json()) as AdminDashboardData;
        setAdminDashboard(dashData);
      }
      if (alertsRes.ok) {
        const alertsData = (await alertsRes.json()) as {
          alerts?: AdminAlertItem[];
          quarantinedFiles?: string[];
        };
        setAdminAlerts(alertsData.alerts || []);
        setQuarantinedFiles(alertsData.quarantinedFiles || []);
      }
      if (templatesRes.ok) {
        const tplData = (await templatesRes.json()) as { templates?: PlanTemplateConfig[] };
        setPlanTemplates(tplData.templates || []);
      }
    } catch {
      // ignore offline
    }
  }, [user, isAdmin]);

  useEffect(() => {
    if (!user) {
      setBooks([]);
      setStories([]);
      setVideoProjects([]);
      setPosts([]);
      setNotifications([]);
      setSettings(null);
      setActivityLogs([]);
      setAllUsers([]);
      setAdminTenants([]);
      setAdminAuditLogs([]);
      setAdminDashboard(null);
      setAdminAlerts([]);
      setQuarantinedFiles([]);
      setPlanTemplates([]);
      setDataReady(false);
      return;
    }

    const uid = user.uid;
    const unsubs: Array<() => void> = [];

    // STRICT PERSONAL WORKSPACE ISOLATION:
    // ALL users (INCLUDING admin) see ONLY their own `ownerId == uid` workspace records here.
    // Admin access to customer data occurs strictly via explicit logged Support Inspection modal!
    const makePersonalOwnerQuery = (colName: string) =>
      query(collection(db, colName), where('ownerId', '==', uid), orderBy('createdAt', 'desc'));

    unsubs.push(
      onSnapshot(
        makePersonalOwnerQuery('books'),
        (snap) => {
          setBooks(snap.docs.map((d) => d.data() as IslamicBook));
          setDataReady(true);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'books')
      )
    );

    unsubs.push(
      onSnapshot(
        makePersonalOwnerQuery('stories'),
        (snap) => setStories(snap.docs.map((d) => d.data() as StoryRecord)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'stories')
      )
    );

    unsubs.push(
      onSnapshot(
        makePersonalOwnerQuery('videoProjects'),
        (snap) => setVideoProjects(snap.docs.map((d) => d.data() as VideoProject)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'videoProjects')
      )
    );

    unsubs.push(
      onSnapshot(
        makePersonalOwnerQuery('posts'),
        (snap) => setPosts(snap.docs.map((d) => d.data() as PublishPost)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'posts')
      )
    );

    unsubs.push(
      onSnapshot(
        makePersonalOwnerQuery('notifications'),
        (snap) => setNotifications(snap.docs.map((d) => d.data() as AppNotification)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'notifications')
      )
    );

    unsubs.push(
      onSnapshot(
        makePersonalOwnerQuery('activityLogs'),
        (snap) => setActivityLogs(snap.docs.map((d) => d.data() as ActivityLog)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'activityLogs')
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'settings', uid),
        (snap) => {
          if (snap.exists()) {
            setSettings(snap.data() as UserSettings);
          } else {
            const defaults: UserSettings = {
              ownerId: uid,
              channelName: 'حكايات من نور',
              defaultVoice: 'Charon',
              defaultAspectRatio: '16:9',
              reminderFrequency: 'daily',
              reminderTimes: ['10:00', '20:00'],
              reminderDays: ['الجمعة', 'الاثنين', 'الخميس'],
              weeklyPostTarget: 3,
              browserNotificationsEnabled: false,
              fcmConfigured: true,
            };
            setSettings(defaults);
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `settings/${uid}`)
      )
    );

    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          collection(db, 'users'),
          (snap) => setAllUsers(snap.docs.map((d) => d.data() as UserProfile)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'users')
        )
      );
      refreshAdminData();
    }

    return () => {
      for (const u of unsubs) u();
    };
  }, [user, isAdmin, refreshAdminData]);

  const logActivity = useCallback(
    async (entry: {
      action: string;
      targetType: ActivityLog['targetType'];
      targetId?: string;
      details?: string;
      aiTokensUsed?: number;
      estimatedCostUsd?: number;
    }) => {
      if (!user) return;
      const logId = sanitizeId(`log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
      try {
        await setDoc(doc(db, 'activityLogs', logId), {
          id: logId,
          ownerId: user.uid,
          actorName: (profile?.displayName || user.displayName || 'مستخدم').slice(0, 120),
          action: entry.action.slice(0, 160),
          targetType: entry.targetType,
          ...(entry.targetId ? { targetId: entry.targetId.slice(0, 128) } : {}),
          ...(entry.details ? { details: entry.details.slice(0, 1000) } : {}),
          aiTokensUsed: Math.max(0, Math.round(entry.aiTokensUsed ?? 0)),
          estimatedCostUsd: Math.max(0, Number(entry.estimatedCostUsd ?? 0)),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `activityLogs/${logId}`);
      }
    },
    [user, profile]
  );

  const addBookRecord = async (book: Omit<IslamicBook, 'createdAt' | 'updatedAt'>) => {
    if (!user) return;
    const id = sanitizeId(book.id);
    try {
      await setDoc(doc(db, 'books', id), {
        id,
        ownerId: user.uid,
        title: book.title.slice(0, 250),
        author: book.author.slice(0, 200),
        category: book.category,
        ...(book.publisher ? { publisher: book.publisher.slice(0, 200) } : {}),
        ...(book.edition ? { edition: book.edition.slice(0, 100) } : {}),
        ...(book.publishYear ? { publishYear: book.publishYear.slice(0, 20) } : {}),
        volumesCount: Math.max(1, Math.min(100, book.volumesCount)),
        language: (book.language || 'العربية').slice(0, 50),
        fileName: book.fileName.slice(0, 255),
        fileType: book.fileType,
        ...(book.fileUrl ? { fileUrl: book.fileUrl.slice(0, 500) } : {}),
        totalPages: Math.max(1, book.totalPages),
        chunksCount: Math.max(0, book.chunksCount),
        ocrUsed: Boolean(book.ocrUsed),
        copyrightConfirmed: Boolean(book.copyrightConfirmed),
        status: book.status,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await refreshTenantQuota();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `books/${id}`);
    }
  };

  const deleteBookRecord = async (bookId: string) => {
    try {
      const res = await authFetch(`/api/library/book/${encodeURIComponent(bookId)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'تعذر حذف ملف الكتاب من الخادم.');
      }
      await deleteDoc(doc(db, 'books', bookId));
      await refreshTenantQuota();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `books/${bookId}`);
    }
  };

  const saveStoryRecord = async (story: Omit<StoryRecord, 'createdAt' | 'updatedAt'>, isNew = false) => {
    if (!user) return;
    const id = sanitizeId(story.id);
    const payload: Record<string, unknown> = {
      id,
      ownerId: user.uid,
      title: story.title.slice(0, 250),
      category: story.category,
      originType: story.originType,
      originalText: story.originalText.slice(0, 50000),
      ...(story.revisedText !== undefined ? { revisedText: story.revisedText.slice(0, 50000) } : {}),
      ...(story.summary !== undefined ? { summary: story.summary.slice(0, 2000) } : {}),
      ...(story.coverImage !== undefined ? { coverImage: story.coverImage.slice(0, 500) } : {}),
      ...(story.targetDurationSec !== undefined ? { targetDurationSec: story.targetDurationSec } : {}),
      updatedAt: serverTimestamp(),
    };

    try {
      if (isNew) {
        // Review/verification/approval fields are server-only. A new story is always a draft.
        payload.createdAt = serverTimestamp();
        payload.reviewStatus = 'draft';
        payload.publishStatus = 'draft';
        payload.verifiedRatio = 0;
        await setDoc(doc(db, 'stories', id), payload);
      } else {
        const updateFields = { ...payload };
        delete updateFields.id;
        delete updateFields.ownerId;
        delete updateFields.originType;
        await updateDoc(doc(db, 'stories', id), updateFields);
      }
      await refreshTenantQuota();
    } catch (err) {
      handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, `stories/${id}`);
    }
  };

  /** Approval is decided by the server (reviewer/admin role check + audit record). The client cannot write it. */
  const approveStory = async (storyId: string) => {
    if (!user) return;
    const res = await authFetch('/api/stories/review-decision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storyId, decision: 'approved' }),
    });
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'تعذر اعتماد القصة. الاعتماد متاح للمراجع أو المدير فقط.');
    }
  };

  const deleteStoryRecord = async (storyId: string) => {
    try {
      await deleteDoc(doc(db, 'stories', storyId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `stories/${storyId}`);
    }
  };

  const saveVideoProject = async (project: Omit<VideoProject, 'createdAt' | 'updatedAt'>, isNew = false) => {
    if (!user) return;
    const id = sanitizeId(project.id);
    const payload: Record<string, unknown> = {
      id,
      ownerId: user.uid,
      storyId: sanitizeId(project.storyId),
      title: project.title.slice(0, 250),
      mode: project.mode,
      aspectRatio: project.aspectRatio,
      durationSec: Math.max(30, Math.min(600, project.durationSec)),
      quality: project.quality,
      fontFamily: project.fontFamily.slice(0, 80),
      themeColor: project.themeColor.slice(0, 30),
      voiceName: project.voiceName.slice(0, 40),
      voiceSpeed: project.voiceSpeed,
      detailLevel: project.detailLevel,
      includeAppLogo: Boolean(project.includeAppLogo),
      ...(project.channelName !== undefined ? { channelName: project.channelName.slice(0, 120) } : {}),
      includeSourcesOutro: Boolean(project.includeSourcesOutro),
      includeBackgroundAudio: Boolean(project.includeBackgroundAudio),
      ...(project.customAudioUrl ? { customAudioUrl: project.customAudioUrl.slice(0, 500) } : {}),
      scenes: project.scenes.slice(0, 24),
      exportStatus: project.exportStatus,
      updatedAt: serverTimestamp(),
    };

    try {
      if (isNew) {
        payload.createdAt = serverTimestamp();
        await setDoc(doc(db, 'videoProjects', id), payload);
      } else {
        const updateFields = { ...payload };
        delete updateFields.id;
        delete updateFields.ownerId;
        delete updateFields.storyId;
        delete updateFields.exportStatus;
        await updateDoc(doc(db, 'videoProjects', id), updateFields);
      }
      await refreshTenantQuota();
    } catch (err) {
      handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, `videoProjects/${id}`);
    }
  };

  const markVideoExported = async (projectId: string, exportedVideoUrl: string) => {
    try {
      await updateDoc(doc(db, 'videoProjects', projectId), {
        exportedVideoUrl: exportedVideoUrl.slice(0, 500),
        exportStatus: 'exported',
        updatedAt: serverTimestamp(),
      });
      await refreshTenantQuota();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `videoProjects/${projectId}`);
    }
  };

  const savePostRecord = async (post: Omit<PublishPost, 'createdAt' | 'updatedAt'>, isNew = false) => {
    if (!user) return;
    const id = sanitizeId(post.id);
    const payload: Record<string, unknown> = {
      id,
      ownerId: user.uid,
      storyId: sanitizeId(post.storyId),
      ...(post.videoProjectId ? { videoProjectId: sanitizeId(post.videoProjectId) } : {}),
      title: post.title.slice(0, 250),
      ...(post.shortDescription !== undefined ? { shortDescription: post.shortDescription.slice(0, 1000) } : {}),
      fullText: post.fullText.slice(0, 50000),
      ...(post.coverImage ? { coverImage: post.coverImage.slice(0, 500) } : {}),
      ...(post.videoUrl ? { videoUrl: post.videoUrl.slice(0, 500) } : {}),
      ...(post.references ? { references: post.references.slice(0, 40) } : {}),
      reviewStatus: post.reviewStatus,
      publishStatus: post.publishStatus,
      ...(post.scheduledFor ? { scheduledFor: post.scheduledFor.slice(0, 64) } : {}),
      ...(post.platforms ? { platforms: post.platforms.slice(0, 10) } : {}),
      ...(post.publishedAt ? { publishedAt: post.publishedAt.slice(0, 64) } : {}),
      updatedAt: serverTimestamp(),
    };

    try {
      if (isNew) {
        payload.createdAt = serverTimestamp();
        await setDoc(doc(db, 'posts', id), payload);
      } else {
        const updateFields = { ...payload };
        delete updateFields.id;
        delete updateFields.ownerId;
        delete updateFields.storyId;
        await updateDoc(doc(db, 'posts', id), updateFields);
      }
    } catch (err) {
      handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, `posts/${id}`);
    }
  };

  const deletePostRecord = async (postId: string) => {
    try {
      await deleteDoc(doc(db, 'posts', postId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `posts/${postId}`);
    }
  };

  const createNotification = async (notif: Omit<AppNotification, 'id' | 'ownerId' | 'read' | 'createdAt'>) => {
    if (!user) return;
    const id = sanitizeId(`notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    try {
      await setDoc(doc(db, 'notifications', id), {
        id,
        ownerId: user.uid,
        type: notif.type,
        title: notif.title.slice(0, 200),
        body: notif.body.slice(0, 1000),
        ...(notif.relatedId ? { relatedId: notif.relatedId.slice(0, 128) } : {}),
        read: false,
        ...(notif.dueAt ? { dueAt: notif.dueAt.slice(0, 64) } : {}),
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `notifications/${id}`);
    }
  };

  const markNotificationRead = async (notifId: string) => {
    try {
      await updateDoc(doc(db, 'notifications', notifId), { read: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `notifications/${notifId}`);
    }
  };

  const saveUserSettings = async (patch: Partial<UserSettings>) => {
    if (!user) return;
    const merged: Record<string, unknown> = {
      ownerId: user.uid,
      channelName: (patch.channelName ?? settings?.channelName ?? 'حكايات من نور').slice(0, 120),
      defaultVoice: (patch.defaultVoice ?? settings?.defaultVoice ?? 'Charon').slice(0, 40),
      defaultAspectRatio: patch.defaultAspectRatio ?? settings?.defaultAspectRatio ?? '16:9',
      reminderFrequency: patch.reminderFrequency ?? settings?.reminderFrequency ?? 'daily',
      reminderTimes: (patch.reminderTimes ?? settings?.reminderTimes ?? ['10:00', '20:00']).slice(0, 5),
      reminderDays: (patch.reminderDays ?? settings?.reminderDays ?? ['الجمعة', 'الاثنين', 'الخميس']).slice(0, 7),
      weeklyPostTarget: Math.max(1, Math.min(30, patch.weeklyPostTarget ?? settings?.weeklyPostTarget ?? 3)),
      browserNotificationsEnabled:
        patch.browserNotificationsEnabled ?? settings?.browserNotificationsEnabled ?? false,
      fcmConfigured: patch.fcmConfigured ?? settings?.fcmConfigured ?? true,
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'settings', user.uid), merged, { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `settings/${user.uid}`);
    }
  };

  const updateUserRole = async (uid: string, role: UserRole) => {
    try {
      const res = await authFetch(`/api/admin/tenants/${encodeURIComponent(uid)}/role`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'فشل تحديث صلاحية العميل على الخادم.');
      }
      await updateDoc(doc(db, 'users', uid), {
        role,
        updatedAt: serverTimestamp(),
      }).catch(() => undefined);
      if (role === 'admin') {
        await setDoc(doc(db, 'admins', uid), { active: true }).catch(() => undefined);
      } else {
        await deleteDoc(doc(db, 'admins', uid)).catch(() => undefined);
      }
      await refreshAdminData();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
  };

  const updateUserStatus = async (uid: string, accountStatus: AccountStatus) => {
    try {
      const res = await authFetch(`/api/admin/tenants/${encodeURIComponent(uid)}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountStatus }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'تعذر تحديث حالة الحساب على الخادم.');
      }
      await updateDoc(doc(db, 'users', uid), {
        accountStatus,
        updatedAt: serverTimestamp(),
      }).catch(() => undefined);
      await refreshAdminData();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
  };

  const updateUserQuotas = async (uid: string, quotaLimits: Partial<TenantQuotaLimits>, planTier?: PlanTier) => {
    try {
      const res = await authFetch(`/api/admin/tenants/${encodeURIComponent(uid)}/quotas`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quotaLimits, planTier }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'تعذر تحديث حدود الاستخدام على الخادم.');
      }
      const data = (await res.json()) as { tenant?: AdminTenantSummary };
      if (data.tenant) {
        await updateDoc(doc(db, 'users', uid), {
          planTier: data.tenant.planTier,
          quotaLimits: data.tenant.quotaLimits,
          updatedAt: serverTimestamp(),
        }).catch(() => undefined);
      }
      await refreshAdminData();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
  };

  const savePlanTemplate = async (
    tier: PlanTier,
    payload: {
      nameAr: string;
      descriptionAr: string;
      quotaLimits: TenantQuotaLimits;
      applyToExistingTierTenants?: boolean;
    }
  ): Promise<{ updatedTenantsCount: number }> => {
    const res = await authFetch(`/api/admin/plan-templates/${encodeURIComponent(tier)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'تعذر حفظ قالب الحصة.');
    }
    const data = (await res.json()) as { updatedTenantsCount?: number };
    await refreshAdminData();
    return { updatedTenantsCount: data.updatedTenantsCount ?? 0 };
  };

  const fetchAdminPlatformContent = async (): Promise<AdminPlatformContentSnapshot> => {
    if (!user || !isAdmin) {
      return { stories: [], videoProjects: [], posts: [] };
    }
    const [storiesSnap, projectsSnap, postsSnap] = await Promise.all([
      getDocs(query(collection(db, 'stories'), orderBy('createdAt', 'desc'))),
      getDocs(query(collection(db, 'videoProjects'), orderBy('createdAt', 'desc'))),
      getDocs(query(collection(db, 'posts'), orderBy('createdAt', 'desc'))),
    ]);
    return {
      stories: storiesSnap.docs.map((d) => d.data() as StoryRecord),
      videoProjects: projectsSnap.docs.map((d) => d.data() as VideoProject),
      posts: postsSnap.docs.map((d) => d.data() as PublishPost),
    };
  };

  const adminModerateStory = async (
    storyId: string,
    ownerUid: string,
    decision: 'approved' | 'rejected',
    oldStatus: string
  ) => {
    if (!user || !isAdmin) {
      throw new Error('هذه العملية متاحة لمدير المنصة فقط.');
    }
    const auditRes = await authFetch('/api/admin/content-audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetType: 'story',
        targetId: storyId,
        ownerUid,
        decision,
        oldStatus,
      }),
    });
    if (!auditRes.ok) {
      const errData = (await auditRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'تعذر تسجيل قرار المراجعة على الخادم.');
    }

    try {
      await refreshAdminData();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `stories/${storyId}`);
    }
  };

  const inspectCustomerWorkspace = async (targetUid: string): Promise<CustomerSupportInspection> => {
    const res = await authFetch(`/api/admin/tenants/${encodeURIComponent(targetUid)}/overview`);
    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || 'تعذر فتح وضع الدعم لمعاينة حساب العميل.');
    }
    const serverData = (await res.json()) as {
      tenant: AdminTenantSummary;
      diskUsage: NonNullable<AdminTenantSummary['diskUsage']>;
      quotaPercentages?: QuotaPercentages;
      recentEvents?: OperationalEventItem[];
      books: Array<unknown>;
      projects: Array<unknown>;
      stories: Array<unknown>;
    };

    const [booksSnap, storiesSnap, projectsSnap] = await Promise.all([
      getDocs(query(collection(db, 'books'), where('ownerId', '==', targetUid))),
      getDocs(query(collection(db, 'stories'), where('ownerId', '==', targetUid))),
      getDocs(query(collection(db, 'videoProjects'), where('ownerId', '==', targetUid))),
    ]);

    await logActivity({
      action: 'معاينة حساب عميل عبر لوحة الدعم الإدارية',
      targetType: 'user',
      targetId: targetUid,
      details: serverData.tenant.email || targetUid,
    });
    await refreshAdminData();

    return {
      tenant: serverData.tenant,
      books: booksSnap.docs.map((d) => d.data() as IslamicBook),
      stories: storiesSnap.docs.map((d) => d.data() as StoryRecord),
      videoProjects: projectsSnap.docs.map((d) => d.data() as VideoProject),
      quotaPercentages: serverData.quotaPercentages,
      recentEvents: serverData.recentEvents,
      serverOverview: {
        diskUsage: serverData.diskUsage,
        booksCount: serverData.books.length,
        projectsCount: serverData.projects.length,
        storiesCount: serverData.stories.length,
      },
    };
  };

  return (
    <StudioDataContext.Provider
      value={{
        books,
        stories,
        videoProjects,
        posts,
        notifications,
        settings,
        activityLogs,
        allUsers,
        adminTenants,
        adminAuditLogs,
        adminDashboard,
        adminAlerts,
        quarantinedFiles,
        planTemplates,
        dataReady,
        refreshAdminData,
        fetchAdminDashboard,
        fetchAdminAlerts,
        fetchPlanTemplates,
        savePlanTemplate,
        fetchAdminPlatformContent,
        adminModerateStory,
        addBookRecord,
        deleteBookRecord,
        saveStoryRecord,
        approveStory,
        deleteStoryRecord,
        saveVideoProject,
        markVideoExported,
        savePostRecord,
        deletePostRecord,
        createNotification,
        markNotificationRead,
        saveUserSettings,
        updateUserRole,
        updateUserStatus,
        updateUserQuotas,
        inspectCustomerWorkspace,
        logActivity,
      }}
    >
      {children}
    </StudioDataContext.Provider>
  );
}

export function useStudioData(): StudioDataContextValue {
  const ctx = useContext(StudioDataContext);
  if (!ctx) throw new Error('useStudioData must be used inside StudioDataProvider');
  return ctx;
}
