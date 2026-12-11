export type GraphicsQuality = 'low' | 'medium' | 'high';
export type AnimationIntensity = 'subtle' | 'balanced' | 'cinematic';
export type WelcomeDurationPreset = 'short' | 'standard' | 'extended';
export type PortalTransitionStyle = 'portal' | 'fade' | 'sweep' | 'blur' | 'minimal';
export type PortalTransitionSpeed = 'fast' | 'normal' | 'smooth';
export type StartupSequenceMode = 'full' | 'minimal';

export interface ExperiencePreferences {
  environment3dEnabled: boolean;
  graphicsQuality: GraphicsQuality;
  welcomeEnabled: boolean;
  animationIntensity: AnimationIntensity;
  welcomeDuration: WelcomeDurationPreset;
  portalTransitionsEnabled: boolean;
  portalStyle: PortalTransitionStyle;
  portalSpeed: PortalTransitionSpeed;
  startupEnabled: boolean;
  startupMode: StartupSequenceMode;
  reducedMotion: boolean;
  updatedAt?: string | null;
}

export const DEFAULT_EXPERIENCE_PREFERENCES: ExperiencePreferences = {
  environment3dEnabled: false,
  graphicsQuality: 'medium',
  welcomeEnabled: true,
  animationIntensity: 'balanced',
  welcomeDuration: 'short',
  portalTransitionsEnabled: true,
  portalStyle: 'portal',
  portalSpeed: 'normal',
  startupEnabled: false,
  startupMode: 'minimal',
  reducedMotion: false,
  updatedAt: null,
};

export type DigitalIdAccountStatus = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED';

export interface DigitalIdCardData {
  memberId: string;
  displayName: string;
  avatar: string;
  email: string;
  membershipLevel: string;
  status: DigitalIdAccountStatus;
  registeredAt: string | null;
  expiresAt: string | null;
  issuedAt: string;
  verificationToken: string;
  verificationPath: string;
  isAdmin: boolean;
}

export interface PublicMemberVerificationData {
  valid: boolean;
  memberId: string;
  displayName: string;
  membershipLevel: string;
  status: DigitalIdAccountStatus;
  registeredAt: string | null;
  expiresAt: string | null;
  issuedAt: string;
  verifiedAt: string;
}

export interface MemberIdentityRecord {
  ownerKey: string;
  memberId: string;
  verificationToken: string;
  displayNameSnapshot: string;
  membershipLevelSnapshot: string;
  statusSnapshot: DigitalIdAccountStatus;
  registeredAtSnapshot: string | null;
  expiresAtSnapshot: string | null;
  userId?: string;
  email?: string;
  keyId: string;
  issuedAt: string;
  updatedAt: string;
}

export type SystemCheckState = 'ONLINE' | 'DEGRADED' | 'OFFLINE' | 'UNCONFIGURED';

export interface SystemInitProviderStatus {
  id: 'gemini' | 'openai' | 'claude' | 'groq';
  label: string;
  configured: boolean;
  available: boolean;
  status: string;
}

export interface SystemInitStatusResponse {
  checkedAt: string;
  latencyMs: number;
  backend: {
    online: boolean;
    status: SystemCheckState;
    serverTime: string;
    detail: string;
  };
  security: {
    authenticated: boolean;
    status: SystemCheckState;
    role: 'member' | 'admin';
    accountStatus: DigitalIdAccountStatus;
    membershipLevel: string;
    expiresAt: string | null;
    detail: string;
  };
  ai: {
    anyConfigured: boolean;
    anyAvailable: boolean;
    availableCount: number;
    configuredCount: number;
    status: SystemCheckState;
    providers: SystemInitProviderStatus[];
    detail: string;
  };
  market: {
    configured: boolean;
    connected: boolean;
    primarySource: string;
    status: SystemCheckState;
    detail: string;
  };
  overall: {
    ready: boolean;
    status: SystemCheckState;
    summary: string;
  };
}

export type ReviewStatus = 'APPROVED' | 'HIDDEN';
export type ReviewSortMode = 'latest' | 'highest' | 'lowest';
export type ReviewReportReason = 'SPAM' | 'ABUSIVE' | 'MISLEADING' | 'OFF_TOPIC' | 'OTHER';

export interface ReviewReportRecord {
  reporterKey: string;
  reason: ReviewReportReason;
  note: string;
  createdAt: string;
}

export interface ClientReviewRecord {
  id: string;
  ownerKey: string;
  displayName: string;
  avatar: string;
  includeAvatar: boolean;
  membershipLevel: string;
  rating: number;
  title: string;
  content: string;
  status: ReviewStatus;
  reports: ReviewReportRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface PublicClientReview {
  id: string;
  displayName: string;
  avatar: string;
  membershipLevel: string;
  rating: number;
  title: string;
  content: string;
  status?: ReviewStatus;
  isOwner: boolean;
  hasReported: boolean;
  reportCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminClientReview extends PublicClientReview {
  status: ReviewStatus;
  reportCount: number;
  reports: Array<{
    reason: ReviewReportReason;
    note: string;
    createdAt: string;
  }>;
}

export interface ClientReviewsSummary {
  totalReviews: number;
  averageRating: number | null;
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
}

export interface ClientReviewsResponse {
  summary: ClientReviewsSummary;
  reviews: PublicClientReview[];
  myReview: PublicClientReview | null;
  page: number;
  limit: number;
  totalMatching: number;
  hasMore: boolean;
  sort: ReviewSortMode;
  canModerate: boolean;
}
