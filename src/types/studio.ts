export type UserRole = 'admin' | 'reviewer' | 'creator';
export type AccountStatus = 'active' | 'suspended';
export type PlanTier = 'free' | 'future';

export interface TenantQuotaLimits {
  maxBooks: number;
  maxStorageBytes: number;
  maxStories: number;
  maxVerifications: number;
  maxVideoProjects: number;
  maxExports: number;
}

export interface TenantUsageCounters {
  booksCount: number;
  storageBytes: number;
  storiesCount: number;
  verificationsCount: number;
  videoProjectsCount: number;
  exportsCount: number;
}

export const DEFAULT_FREE_QUOTAS: TenantQuotaLimits = {
  maxBooks: 10,
  maxStorageBytes: 50 * 1024 * 1024,
  maxStories: 25,
  maxVerifications: 50,
  maxVideoProjects: 15,
  maxExports: 20,
};

export const ZERO_USAGE_COUNTERS: TenantUsageCounters = {
  booksCount: 0,
  storageBytes: 0,
  storiesCount: 0,
  verificationsCount: 0,
  videoProjectsCount: 0,
  exportsCount: 0,
};

export const BOOK_CATEGORIES = [
  'القرآن الكريم وعلومه',
  'كتب التفسير',
  'كتب الحديث',
  'السيرة النبوية',
  'قصص الأنبياء',
  'سير الصحابة',
  'التاريخ الإسلامي',
  'الفقه',
  'العقيدة',
  'كتب التراجم والرجال',
  'كتب أخرى',
] as const;

export const STORY_CATEGORIES = [
  'السيرة النبوية',
  'قصص الصحابة',
  'قصص التابعين',
  'قصص الأنبياء',
  'التاريخ الإسلامي',
] as const;

export type BookCategory = (typeof BOOK_CATEGORIES)[number];
export type StoryCategory = (typeof STORY_CATEGORIES)[number];

export interface UserProfile {
  uid: string;
  email?: string;
  displayName: string;
  photoURL?: string;
  role: UserRole;
  accountStatus: AccountStatus;
  planTier: PlanTier;
  quotaLimits: TenantQuotaLimits;
  usageCounters: TenantUsageCounters;
  lastActivityAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface QuotaPercentages {
  books: number;
  storage: number;
  stories: number;
  verifications: number;
  videoProjects: number;
  exports: number;
  maxPct: number;
  statusLevel: 'normal' | 'warning80' | 'critical90' | 'exceeded100';
}

export interface AdminTenantSummary {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  accountStatus: AccountStatus;
  planTier: PlanTier;
  quotaLimits: TenantQuotaLimits;
  usageCounters: TenantUsageCounters;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  quotaPercentages?: QuotaPercentages;
  recentFailuresCount?: number;
  diskUsage?: {
    booksBytes: number;
    audioBytes: number;
    videosBytes: number;
    imagesBytes: number;
    exportsBytes: number;
    indexBytes: number;
    totalBytes: number;
    indexedBooksCount: number;
    indexedChunksCount: number;
  };
}

export interface OperationalEventItem {
  id: string;
  uid: string;
  type:
    | 'tenant_created'
    | 'book_uploaded'
    | 'story_created'
    | 'story_verified'
    | 'video_project_created'
    | 'export_succeeded'
    | 'upload_failed'
    | 'export_failed'
    | 'operation_error';
  details?: string;
  createdAt: string;
}

export interface PlanTemplateConfig {
  tier: PlanTier;
  nameAr: string;
  descriptionAr: string;
  quotaLimits: TenantQuotaLimits;
  updatedAt: string;
  updatedBy?: string;
}

export interface AdminAlertItem {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  category:
    | 'quota_exceeded'
    | 'quota_warning'
    | 'repeated_failures'
    | 'high_storage'
    | 'quarantined_files'
    | 'operational_error';
  title: string;
  description: string;
  tenantUid?: string;
  tenantName?: string;
  tenantEmail?: string;
  metricValue?: string;
  createdAt: string;
}

export interface DashboardTimeSeriesPoint {
  key: string;
  label: string;
  newClients: number;
  booksUploaded: number;
  storiesCreated: number;
  verificationsRun: number;
  exportsCompleted: number;
  failures: number;
}

export interface AdminDashboardData {
  range: 'daily' | 'weekly' | 'monthly';
  totals: {
    totalTenants: number;
    activeTenants: number;
    suspendedTenants: number;
    newTenantsLast7Days: number;
    newTenantsLast30Days: number;
    totalBooks: number;
    totalStories: number;
    totalVerifications: number;
    totalVideoProjects: number;
    totalExports: number;
    totalStorageBytes: number;
    nearLimitCount: number;
    atLimitCount: number;
  };
  nearLimitTenants: Array<{
    uid: string;
    displayName: string;
    email: string;
    planTier: PlanTier;
    accountStatus: AccountStatus;
    percentages: QuotaPercentages;
  }>;
  timeSeries: DashboardTimeSeriesPoint[];
}

export interface AdminAuditLogItem {
  id: string;
  adminUid: string;
  adminEmail: string;
  actorName?: string;
  action: string;
  targetTenantUid: string;
  targetTenantEmail?: string;
  oldValue?: unknown;
  newValue?: unknown;
  details?: string;
  createdAt: string;
}

export interface IslamicBook {
  id: string;
  ownerId: string;
  title: string;
  author: string;
  category: BookCategory;
  publisher?: string;
  edition?: string;
  publishYear?: string;
  volumesCount: number;
  language: string;
  fileName: string;
  fileType: 'pdf' | 'docx' | 'txt';
  fileUrl?: string;
  totalPages: number;
  chunksCount: number;
  ocrUsed: boolean;
  copyrightConfirmed: boolean;
  status: 'indexing' | 'ready' | 'error';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VerificationEventItem {
  event: string;
  classification:
    | 'ثابتة بدليل موثوق'
    | 'صحيحة أو مقبولة وفق المصدر المعتمد'
    | 'ضعيفة الرواية'
    | 'مختلف فيها بين العلماء'
    | 'غير مثبتة في المصادر المتاحة'
    | 'مخالفة لمصدر موثوق';
  sourceBook: string;
  author: string;
  edition: string;
  volume: string;
  printedPage: string;
  pdfPage: number | null;
  bookId: string | null;
  originalExcerpt: string;
  notes: string;
}

export interface StoryReferenceItem {
  bookId: string | null;
  bookTitle: string;
  author: string;
  edition: string;
  volume: string;
  printedPage: string;
  pdfPage: number | null;
}

export interface StoryRecord {
  id: string;
  ownerId: string;
  title: string;
  category: StoryCategory;
  originType: 'user_submitted' | 'ai_generated';
  originalText: string;
  revisedText?: string;
  summary?: string;
  coverImage?: string;
  targetDurationSec?: number;
  reviewStatus: 'draft' | 'under_review' | 'verified' | 'approved' | 'rejected';
  publishStatus: 'draft' | 'under_review' | 'approved' | 'scheduled' | 'published';
  verifiedRatio: number;
  verificationEvents?: VerificationEventItem[];
  needsCorrectionEvents?: string[];
  unverifiedEvents?: string[];
  suggestions?: string[];
  references?: StoryReferenceItem[];
  narrationsDifferNote?: string;
  approvedBy?: string;
  approvedAt?: string;
  scheduledAt?: string;
  publishedAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StudioScene {
  sceneId: string;
  order: number;
  title: string;
  narrationText: string;
  subtitleText: string;
  visualPrompt: string;
  visualMotif:
    | 'mosque_arch'
    | 'manuscript_scroll'
    | 'desert_horizon'
    | 'crescent_lantern'
    | 'caravan_map'
    | 'justice_scale'
    | 'palm_courtyard'
    | 'timeline_milestone';
  statHighlight?: string;
  timelineYear?: string;
  sourceCitation: string;
  durationSec: number;
  backdropImage?: string;
  /** Credit line for a Wikimedia Commons image (license + author); drawn on the slide. */
  imageCredit?: string;
  audioUrl?: string;
}

export interface VideoProject {
  id: string;
  ownerId: string;
  storyId: string;
  title: string;
  mode: 'whiteboard' | 'infographic' | 'storytelling';
  aspectRatio: '16:9' | '9:16' | '1:1';
  durationSec: number;
  quality: '480p' | '720p' | '1080p';
  fontFamily: string;
  themeColor: string;
  voiceName: string;
  voiceSpeed: number;
  detailLevel: 'concise' | 'balanced' | 'detailed';
  includeAppLogo: boolean;
  channelName?: string;
  includeSourcesOutro: boolean;
  includeBackgroundAudio: boolean;
  customAudioUrl?: string;
  scenes: StudioScene[];
  exportedVideoUrl?: string;
  exportStatus: 'draft' | 'rendering' | 'exported';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PublishPost {
  id: string;
  ownerId: string;
  storyId: string;
  videoProjectId?: string;
  title: string;
  shortDescription?: string;
  fullText: string;
  coverImage?: string;
  videoUrl?: string;
  references?: StoryReferenceItem[];
  reviewStatus: 'draft' | 'under_review' | 'verified' | 'approved';
  publishStatus: 'draft' | 'under_review' | 'approved' | 'scheduled' | 'published';
  scheduledFor?: string;
  platforms?: string[];
  publishedAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AppNotification {
  id: string;
  ownerId: string;
  type: 'publish_reminder' | 'unreviewed_story' | 'unexported_video' | 'scheduled_post' | 'system';
  title: string;
  body: string;
  relatedId?: string;
  read: boolean;
  dueAt?: string;
  createdAt?: unknown;
}

export interface UserSettings {
  ownerId: string;
  channelName?: string;
  defaultVoice: string;
  defaultAspectRatio: '16:9' | '9:16' | '1:1';
  reminderFrequency: 'daily' | 'three_times_weekly' | 'custom_days';
  reminderTimes?: string[];
  reminderDays?: string[];
  weeklyPostTarget: number;
  browserNotificationsEnabled: boolean;
  fcmConfigured: boolean;
  updatedAt?: unknown;
}

export interface ActivityLog {
  id: string;
  ownerId: string;
  actorName: string;
  action: string;
  targetType: 'book' | 'story' | 'video' | 'post' | 'user' | 'settings';
  targetId?: string;
  details?: string;
  aiTokensUsed: number;
  estimatedCostUsd: number;
  createdAt?: unknown;
}

export type ActiveNavSection =
  | 'dashboard'
  | 'library'
  | 'quran'
  | 'verify'
  | 'generate'
  | 'video-studio'
  | 'infographic'
  | 'video-library'
  | 'publishing'
  | 'notifications'
  | 'settings'
  | 'admin-dashboard'
  | 'admin-customers'
  | 'admin-quotas'
  | 'admin-audit'
  | 'admin-alerts'
  | 'admin-content';
