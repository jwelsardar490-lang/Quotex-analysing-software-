import crypto from 'crypto';
import type {Express, Request, Response} from 'express';
import {
  DEFAULT_EXPERIENCE_PREFERENCES,
  type AdminClientReview,
  type AnimationIntensity,
  type ClientReviewRecord,
  type ClientReviewsSummary,
  type DigitalIdAccountStatus,
  type DigitalIdCardData,
  type ExperiencePreferences,
  type GraphicsQuality,
  type MemberIdentityRecord,
  type PortalTransitionSpeed,
  type PortalTransitionStyle,
  type PublicClientReview,
  type PublicMemberVerificationData,
  type ReviewReportReason,
  type ReviewSortMode,
  type ReviewStatus,
  type StartupSequenceMode,
  type SystemCheckState,
  type SystemInitProviderStatus,
  type SystemInitStatusResponse,
  type WelcomeDurationPreset,
} from '../shared/experienceTypes.ts';
import {
  createRateLimiter,
  ENV_ACCESS_KEY_ID,
  getEnvAdminEmails,
  hasEnvAccessKeys,
  isAdminTokenRevoked,
  isExpiredTimestamp,
  PASSWORD_KEY_PREFIX,
  requireMemberAuth,
  timingSafeEqualString,
  verifySessionToken,
  type AuthenticatedRequest,
  type SessionPayload,
} from './auth.ts';
import {getGeminiCascadeStatus, isGeminiConfigured} from './aiAnalyzer.ts';
import {probeOpenAiConnection} from './openaiAnalyzer.ts';
import {probeClaudeConnection} from './claudeAnalyzer.ts';
import {probeGroqConnection} from './groqAnalyzer.ts';
import {getUnifiedMarketStatus} from './marketRouter.ts';
import {appendAuditLog, readStore, writeStore} from './store.ts';
import type {StoreData, UserAccountRecord} from './types.ts';

const GRAPHICS_QUALITIES = new Set<GraphicsQuality>(['low', 'medium', 'high']);
const ANIMATION_INTENSITIES = new Set<AnimationIntensity>(['subtle', 'balanced', 'cinematic']);
const WELCOME_DURATIONS = new Set<WelcomeDurationPreset>(['short', 'standard', 'extended']);
const PORTAL_STYLES = new Set<PortalTransitionStyle>(['portal', 'fade', 'sweep', 'blur', 'minimal']);
const PORTAL_SPEEDS = new Set<PortalTransitionSpeed>(['fast', 'normal', 'smooth']);
const STARTUP_MODES = new Set<StartupSequenceMode>(['full', 'minimal']);
const REPORT_REASONS = new Set<ReviewReportReason>(['SPAM', 'ABUSIVE', 'MISLEADING', 'OFF_TOPIC', 'OTHER']);
const VERIFY_TOKEN_RE = /^[a-f0-9]{32,64}$/;
const SAFE_AVATAR_RE = /^(https?:\/\/[^\s"'<>]+|data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+)$/i;

const publicVerifyLimiter = createRateLimiter('public-member-verify', 30, 60_000);
const identityMutationLimiter = createRateLimiter('digital-id-mutate', 10, 10 * 60_000);
const prefsMutationLimiter = createRateLimiter('experience-prefs-mutate', 40, 60_000);
const systemInitLimiter = createRateLimiter('system-init-status', 30, 60_000);
const reviewWriteLimiter = createRateLimiter('client-review-write', 12, 10 * 60_000);
const reviewReportLimiter = createRateLimiter('client-review-report', 15, 10 * 60_000);

function sanitizeAvatarUrl(raw: string | undefined | null): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 360_000) return '';
  return SAFE_AVATAR_RE.test(trimmed) ? trimmed : '';
}

function resolveMemberOwnerKey(session: SessionPayload): string {
  if (session.userId && session.userId.trim()) {
    return `user:${session.userId.trim()}`;
  }
  const emailLower = session.email?.trim().toLowerCase() || '';
  if (emailLower) {
    return `email:${emailLower}`;
  }
  return `member:${session.keyId}`;
}

function findUserForSession(store: StoreData, session: SessionPayload): UserAccountRecord | null {
  const users = store.users || [];
  const emailLower = session.email?.trim().toLowerCase() || '';
  const fallbackId = session.userId || (emailLower ? '' : `member:${session.keyId}`);
  return (
    users.find(
      (u) =>
        (session.userId && u.id === session.userId) ||
        (emailLower && u.email.toLowerCase() === emailLower) ||
        (fallbackId && u.id === fallbackId),
    ) || null
  );
}

function isPayloadAdmin(payload: SessionPayload, store: StoreData): boolean {
  if (payload.role === 'admin' && !isAdminTokenRevoked(payload, store)) {
    return true;
  }
  const envEmails = getEnvAdminEmails();
  const configuredEmails =
    envEmails.length > 0 ? envEmails : store.adminEmail ? [store.adminEmail.toLowerCase()] : [];
  if (configuredEmails.length === 0) return false;
  const tokenEmail = payload.email?.trim().toLowerCase() || '';
  return tokenEmail.length > 0 && configuredEmails.includes(tokenEmail);
}

function resolveAdminActor(req: Request, store: StoreData): SessionPayload | null {
  const candidates: string[] = [];
  const adminHeader = req.headers['x-admin-authorization'];
  if (typeof adminHeader === 'string' && adminHeader.startsWith('Bearer ')) {
    candidates.push(adminHeader.slice(7).trim());
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    candidates.push(authHeader.slice(7).trim());
  }
  for (const token of candidates) {
    const payload = verifySessionToken(token);
    if (payload && isPayloadAdmin(payload, store)) {
      return payload;
    }
  }
  return null;
}

function computeLiveAccountStatus(
  params: {
    userRecord: UserAccountRecord | null;
    keyId: string;
    expiresAt: string | null;
    role?: 'member' | 'admin';
  },
  store: StoreData,
): DigitalIdAccountStatus {
  if (params.role === 'admin') return 'ACTIVE';
  const {userRecord, keyId, expiresAt} = params;
  if (userRecord) {
    if (userRecord.status === 'REVOKED') return 'REVOKED';
    if (userRecord.status === 'SUSPENDED') return 'SUSPENDED';
    if (userRecord.status === 'INACTIVE') return 'INACTIVE';
    if (isExpiredTimestamp(userRecord.accessExpiresAt)) return 'EXPIRED';
  }
  if (isExpiredTimestamp(expiresAt)) return 'EXPIRED';

  if (keyId === ENV_ACCESS_KEY_ID) {
    return hasEnvAccessKeys() ? 'ACTIVE' : 'INACTIVE';
  }
  if (keyId.startsWith(PASSWORD_KEY_PREFIX)) {
    const pwdId = keyId.slice(PASSWORD_KEY_PREFIX.length);
    const pwd = (store.accessPasswords || []).find((p) => p.id === pwdId);
    if (!pwd || pwd.revoked) return 'REVOKED';
    if (!pwd.active) return 'INACTIVE';
    if (isExpiredTimestamp(pwd.expiresAt)) return 'EXPIRED';
    return 'ACTIVE';
  }
  const key = (store.keys || []).find((k) => k.id === keyId);
  if (key) {
    if (key.revoked) return 'REVOKED';
    if (!key.active) return 'INACTIVE';
    if (isExpiredTimestamp(key.expiresAt)) return 'EXPIRED';
  }
  return 'ACTIVE';
}

function generateUniqueMemberId(ownerKey: string, existing: MemberIdentityRecord[]): string {
  const taken = new Set(existing.map((item) => item.memberId));
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const seed = attempt === 0 ? `ra-draco-id:v1:${ownerKey}` : `ra-draco-id:v1:${ownerKey}:${attempt}:${crypto.randomBytes(6).toString('hex')}`;
    const hex = crypto.createHash('sha256').update(seed, 'utf-8').digest('hex').slice(0, 8).toUpperCase();
    const candidate = `DRACO-${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
    if (!taken.has(candidate)) return candidate;
  }
  const fallback = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `DRACO-${fallback.slice(0, 4)}-${fallback.slice(4, 8)}`;
}

function getOrSyncMemberIdentity(
  session: SessionPayload,
  rotateToken = false,
): {record: MemberIdentityRecord; userRecord: UserAccountRecord | null; status: DigitalIdAccountStatus; isAdmin: boolean} {
  const store = readStore();
  const identities = store.memberIdentities || [];
  const ownerKey = resolveMemberOwnerKey(session);
  const userRecord = findUserForSession(store, session);
  const isAdmin = isPayloadAdmin(session, store);

  const displayName = userRecord?.name?.trim() || session.label || 'Verified Member';
  const membershipLevel = userRecord?.assignedKeyLabel?.trim() || session.label || (isAdmin ? 'Administrator' : 'Member');
  const registeredAt = userRecord?.registeredAt || null;
  const expiresAt = userRecord?.accessExpiresAt ?? session.expiresAt ?? null;
  const status = computeLiveAccountStatus({userRecord, keyId: session.keyId, expiresAt, role: session.role}, store);
  const nowIso = new Date().toISOString();

  const idx = identities.findIndex((item) => item.ownerKey === ownerKey);
  if (idx !== -1) {
    const prev = identities[idx];
    const next: MemberIdentityRecord = {
      ...prev,
      verificationToken: rotateToken ? crypto.randomBytes(24).toString('hex') : prev.verificationToken,
      displayNameSnapshot: displayName,
      membershipLevelSnapshot: membershipLevel,
      statusSnapshot: status,
      registeredAtSnapshot: registeredAt ?? prev.registeredAtSnapshot,
      expiresAtSnapshot: expiresAt,
      userId: session.userId ?? prev.userId,
      email: session.email?.trim().toLowerCase() ?? prev.email,
      keyId: session.keyId,
      updatedAt: nowIso,
    };
    const changed =
      rotateToken ||
      prev.displayNameSnapshot !== next.displayNameSnapshot ||
      prev.membershipLevelSnapshot !== next.membershipLevelSnapshot ||
      prev.statusSnapshot !== next.statusSnapshot ||
      prev.registeredAtSnapshot !== next.registeredAtSnapshot ||
      prev.expiresAtSnapshot !== next.expiresAtSnapshot;
    if (changed) {
      identities[idx] = next;
      store.memberIdentities = identities;
      writeStore(store);
    }
    return {record: next, userRecord, status, isAdmin};
  }

  const created: MemberIdentityRecord = {
    ownerKey,
    memberId: generateUniqueMemberId(ownerKey, identities),
    verificationToken: crypto.randomBytes(24).toString('hex'),
    displayNameSnapshot: displayName,
    membershipLevelSnapshot: membershipLevel,
    statusSnapshot: status,
    registeredAtSnapshot: registeredAt,
    expiresAtSnapshot: expiresAt,
    userId: session.userId,
    email: session.email?.trim().toLowerCase(),
    keyId: session.keyId,
    issuedAt: nowIso,
    updatedAt: nowIso,
  };
  identities.unshift(created);
  store.memberIdentities = identities;
  writeStore(store);
  return {record: created, userRecord, status, isAdmin};
}

function normalizePreferences(raw: Partial<ExperiencePreferences> | undefined | null): ExperiencePreferences {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    environment3dEnabled:
      typeof src.environment3dEnabled === 'boolean'
        ? src.environment3dEnabled
        : DEFAULT_EXPERIENCE_PREFERENCES.environment3dEnabled,
    graphicsQuality:
      typeof src.graphicsQuality === 'string' && GRAPHICS_QUALITIES.has(src.graphicsQuality as GraphicsQuality)
        ? (src.graphicsQuality as GraphicsQuality)
        : DEFAULT_EXPERIENCE_PREFERENCES.graphicsQuality,
    welcomeEnabled:
      typeof src.welcomeEnabled === 'boolean' ? src.welcomeEnabled : DEFAULT_EXPERIENCE_PREFERENCES.welcomeEnabled,
    animationIntensity:
      typeof src.animationIntensity === 'string' &&
      ANIMATION_INTENSITIES.has(src.animationIntensity as AnimationIntensity)
        ? (src.animationIntensity as AnimationIntensity)
        : DEFAULT_EXPERIENCE_PREFERENCES.animationIntensity,
    welcomeDuration:
      typeof src.welcomeDuration === 'string' &&
      WELCOME_DURATIONS.has(src.welcomeDuration as WelcomeDurationPreset)
        ? (src.welcomeDuration as WelcomeDurationPreset)
        : DEFAULT_EXPERIENCE_PREFERENCES.welcomeDuration,
    portalTransitionsEnabled:
      typeof src.portalTransitionsEnabled === 'boolean'
        ? src.portalTransitionsEnabled
        : DEFAULT_EXPERIENCE_PREFERENCES.portalTransitionsEnabled,
    portalStyle:
      typeof src.portalStyle === 'string' && PORTAL_STYLES.has(src.portalStyle as PortalTransitionStyle)
        ? (src.portalStyle as PortalTransitionStyle)
        : DEFAULT_EXPERIENCE_PREFERENCES.portalStyle,
    portalSpeed:
      typeof src.portalSpeed === 'string' && PORTAL_SPEEDS.has(src.portalSpeed as PortalTransitionSpeed)
        ? (src.portalSpeed as PortalTransitionSpeed)
        : DEFAULT_EXPERIENCE_PREFERENCES.portalSpeed,
    startupEnabled:
      typeof src.startupEnabled === 'boolean' ? src.startupEnabled : DEFAULT_EXPERIENCE_PREFERENCES.startupEnabled,
    startupMode:
      typeof src.startupMode === 'string' && STARTUP_MODES.has(src.startupMode as StartupSequenceMode)
        ? (src.startupMode as StartupSequenceMode)
        : DEFAULT_EXPERIENCE_PREFERENCES.startupMode,
    reducedMotion:
      typeof src.reducedMotion === 'boolean' ? src.reducedMotion : DEFAULT_EXPERIENCE_PREFERENCES.reducedMotion,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : null,
  };
}

function validateReviewText(rawTitle: unknown, rawContent: unknown): {ok: true; title: string; content: string} | {ok: false; error: string} {
  if (typeof rawTitle !== 'string' || typeof rawContent !== 'string') {
    return {ok: false, error: 'Review title and written message are required.'};
  }
  const title = rawTitle.replace(/\s+/g, ' ').trim();
  const content = rawContent.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  if (title.length < 3 || title.length > 80) {
    return {ok: false, error: 'Review title must be between 3 and 80 characters.'};
  }
  if (content.length < 10 || content.length > 800) {
    return {ok: false, error: 'Written review must be between 10 and 800 characters.'};
  }
  const spamRepeatRe = /(.)\1{9,}/u;
  if (spamRepeatRe.test(title) || spamRepeatRe.test(content)) {
    return {ok: false, error: 'Please remove excessive repeated characters from your review.'};
  }
  const urlMatches = `${title} ${content}`.match(/https?:\/\/\S+/gi);
  if (urlMatches && urlMatches.length > 1) {
    return {ok: false, error: 'Reviews may not contain multiple external links.'};
  }
  const alphaNumCount = (content.match(/[\p{L}\p{N}]/gu) || []).length;
  if (alphaNumCount < 6) {
    return {ok: false, error: 'Please write a meaningful review comment.'};
  }
  return {ok: true, title, content};
}

function computeReviewsSummary(records: ClientReviewRecord[]): ClientReviewsSummary {
  const approved = records.filter((r) => r.status === 'APPROVED');
  const distribution: Record<1 | 2 | 3 | 4 | 5, number> = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0};
  let sum = 0;
  for (const r of approved) {
    const star = Math.max(1, Math.min(5, Math.round(r.rating))) as 1 | 2 | 3 | 4 | 5;
    distribution[star] += 1;
    sum += star;
  }
  return {
    totalReviews: approved.length,
    averageRating: approved.length > 0 ? Number((sum / approved.length).toFixed(2)) : null,
    distribution,
  };
}

function toPublicReview(record: ClientReviewRecord, viewerOwnerKey: string, includeStatusForOwner = false): PublicClientReview {
  const isOwner = record.ownerKey === viewerOwnerKey;
  const hasReported = Array.isArray(record.reports) && record.reports.some((rep) => rep.reporterKey === viewerOwnerKey);
  return {
    id: record.id,
    displayName: record.displayName,
    avatar: record.includeAvatar ? sanitizeAvatarUrl(record.avatar) : '',
    membershipLevel: record.membershipLevel,
    rating: record.rating,
    title: record.title,
    content: record.content,
    ...(includeStatusForOwner && isOwner ? {status: record.status} : {}),
    isOwner,
    hasReported,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function toAdminReview(record: ClientReviewRecord, viewerOwnerKey: string): AdminClientReview {
  const reports = Array.isArray(record.reports) ? record.reports : [];
  return {
    ...toPublicReview(record, viewerOwnerKey, true),
    status: record.status,
    reportCount: reports.length,
    reports: reports.map((rep) => ({
      reason: rep.reason,
      note: rep.note,
      createdAt: rep.createdAt,
    })),
  };
}

async function withTimeoutFallback<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function registerExperienceRoutes(app: Express): void {
  // 1. DRACO DIGITAL ID — authenticated private card (caller's own account only)
  app.get('/api/digital-id', requireMemberAuth, (req: AuthenticatedRequest, res: Response) => {
    const session = req.session!;
    const {record, userRecord, status, isAdmin} = getOrSyncMemberIdentity(session, false);
    const emailRaw = userRecord?.email || session.email || '';
    const email = emailRaw.endsWith('@terminal.local') ? '' : emailRaw;

    const card: DigitalIdCardData = {
      memberId: record.memberId,
      displayName: record.displayNameSnapshot,
      avatar: sanitizeAvatarUrl(userRecord?.picture),
      email,
      membershipLevel: record.membershipLevelSnapshot,
      status,
      registeredAt: record.registeredAtSnapshot,
      expiresAt: record.expiresAtSnapshot,
      issuedAt: record.issuedAt,
      verificationToken: record.verificationToken,
      verificationPath: `/?verify=${encodeURIComponent(record.verificationToken)}`,
      isAdmin,
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json({card});
  });

  // Rotate only the authenticated caller's opaque public verification token
  app.post(
    '/api/digital-id/rotate-token',
    requireMemberAuth,
    identityMutationLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      const session = req.session!;
      const {record, userRecord, status, isAdmin} = getOrSyncMemberIdentity(session, true);
      const emailRaw = userRecord?.email || session.email || '';
      const email = emailRaw.endsWith('@terminal.local') ? '' : emailRaw;
      const card: DigitalIdCardData = {
        memberId: record.memberId,
        displayName: record.displayNameSnapshot,
        avatar: sanitizeAvatarUrl(userRecord?.picture),
        email,
        membershipLevel: record.membershipLevelSnapshot,
        status,
        registeredAt: record.registeredAtSnapshot,
        expiresAt: record.expiresAtSnapshot,
        issuedAt: record.issuedAt,
        verificationToken: record.verificationToken,
        verificationPath: `/?verify=${encodeURIComponent(record.verificationToken)}`,
        isAdmin,
      };
      res.setHeader('Cache-Control', 'no-store');
      res.json({card});
    },
  );

  // Public QR token verification — exposes ONLY safe public membership fields
  app.get('/api/public/verify-member/:token', publicVerifyLimiter, (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawToken = typeof req.params.token === 'string' ? req.params.token.trim().toLowerCase() : '';
    if (!VERIFY_TOKEN_RE.test(rawToken)) {
      res.status(400).json({valid: false, error: 'Invalid verification token format.'});
      return;
    }

    const store = readStore();
    const identities = store.memberIdentities || [];
    let matched: MemberIdentityRecord | null = null;
    for (const item of identities) {
      if (item.verificationToken && timingSafeEqualString(rawToken, item.verificationToken)) {
        matched = item;
      }
    }

    if (!matched) {
      res.status(404).json({valid: false, error: 'Member verification record not found or token was rotated.'});
      return;
    }

    const userRecord =
      (store.users || []).find(
        (u) =>
          (matched!.userId && u.id === matched!.userId) ||
          (matched!.email && u.email.toLowerCase() === matched!.email.toLowerCase()),
      ) || null;

    const liveStatus = computeLiveAccountStatus(
      {
        userRecord,
        keyId: matched.keyId,
        expiresAt: userRecord?.accessExpiresAt ?? matched.expiresAtSnapshot,
      },
      store,
    );

    const verification: PublicMemberVerificationData = {
      valid: liveStatus === 'ACTIVE',
      memberId: matched.memberId,
      displayName: userRecord?.name?.trim() || matched.displayNameSnapshot,
      membershipLevel: userRecord?.assignedKeyLabel?.trim() || matched.membershipLevelSnapshot,
      status: liveStatus,
      registeredAt: userRecord?.registeredAt || matched.registeredAtSnapshot,
      expiresAt: userRecord?.accessExpiresAt ?? matched.expiresAtSnapshot,
      issuedAt: matched.issuedAt,
      verifiedAt: new Date().toISOString(),
    };
    res.json({verification});
  });

  // 2. USER EXPERIENCE PREFERENCES (strictly per authenticated account)
  app.get('/api/experience/preferences', requireMemberAuth, (req: AuthenticatedRequest, res: Response) => {
    const ownerKey = resolveMemberOwnerKey(req.session!);
    const store = readStore();
    const prefsMap = store.experiencePreferences || {};
    res.setHeader('Cache-Control', 'no-store');
    res.json({preferences: normalizePreferences(prefsMap[ownerKey])});
  });

  app.patch(
    '/api/experience/preferences',
    requireMemberAuth,
    prefsMutationLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      const ownerKey = resolveMemberOwnerKey(req.session!);
      const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null) as Record<
        string,
        unknown
      > | null;
      if (!body) {
        res.status(400).json({error: 'Invalid preferences payload.'});
        return;
      }

      const store = readStore();
      const prefsMap = store.experiencePreferences || {};
      const current = normalizePreferences(prefsMap[ownerKey]);
      const next: ExperiencePreferences = {...current};

      if (body.environment3dEnabled !== undefined) {
        if (typeof body.environment3dEnabled !== 'boolean') {
          res.status(400).json({error: 'Invalid 3D environment toggle.'});
          return;
        }
        next.environment3dEnabled = body.environment3dEnabled;
      }
      if (body.graphicsQuality !== undefined) {
        if (typeof body.graphicsQuality !== 'string' || !GRAPHICS_QUALITIES.has(body.graphicsQuality as GraphicsQuality)) {
          res.status(400).json({error: 'Graphics quality must be low, medium, or high.'});
          return;
        }
        next.graphicsQuality = body.graphicsQuality as GraphicsQuality;
      }
      if (body.welcomeEnabled !== undefined) {
        if (typeof body.welcomeEnabled !== 'boolean') {
          res.status(400).json({error: 'Invalid welcome toggle.'});
          return;
        }
        next.welcomeEnabled = body.welcomeEnabled;
      }
      if (body.animationIntensity !== undefined) {
        if (
          typeof body.animationIntensity !== 'string' ||
          !ANIMATION_INTENSITIES.has(body.animationIntensity as AnimationIntensity)
        ) {
          res.status(400).json({error: 'Animation intensity must be subtle, balanced, or cinematic.'});
          return;
        }
        next.animationIntensity = body.animationIntensity as AnimationIntensity;
      }
      if (body.welcomeDuration !== undefined) {
        if (
          typeof body.welcomeDuration !== 'string' ||
          !WELCOME_DURATIONS.has(body.welcomeDuration as WelcomeDurationPreset)
        ) {
          res.status(400).json({error: 'Welcome duration must be short, standard, or extended.'});
          return;
        }
        next.welcomeDuration = body.welcomeDuration as WelcomeDurationPreset;
      }
      if (body.portalTransitionsEnabled !== undefined) {
        if (typeof body.portalTransitionsEnabled !== 'boolean') {
          res.status(400).json({error: 'Invalid portal transitions toggle.'});
          return;
        }
        next.portalTransitionsEnabled = body.portalTransitionsEnabled;
      }
      if (body.portalStyle !== undefined) {
        if (typeof body.portalStyle !== 'string' || !PORTAL_STYLES.has(body.portalStyle as PortalTransitionStyle)) {
          res.status(400).json({error: 'Portal transition style must be portal, fade, sweep, blur, or minimal.'});
          return;
        }
        next.portalStyle = body.portalStyle as PortalTransitionStyle;
      }
      if (body.portalSpeed !== undefined) {
        if (typeof body.portalSpeed !== 'string' || !PORTAL_SPEEDS.has(body.portalSpeed as PortalTransitionSpeed)) {
          res.status(400).json({error: 'Portal transition speed must be fast, normal, or smooth.'});
          return;
        }
        next.portalSpeed = body.portalSpeed as PortalTransitionSpeed;
      }
      if (body.startupEnabled !== undefined) {
        if (typeof body.startupEnabled !== 'boolean') {
          res.status(400).json({error: 'Invalid startup animation toggle.'});
          return;
        }
        next.startupEnabled = body.startupEnabled;
      }
      if (body.startupMode !== undefined) {
        if (typeof body.startupMode !== 'string' || !STARTUP_MODES.has(body.startupMode as StartupSequenceMode)) {
          res.status(400).json({error: 'Startup mode must be full or minimal.'});
          return;
        }
        next.startupMode = body.startupMode as StartupSequenceMode;
      }
      if (body.reducedMotion !== undefined) {
        if (typeof body.reducedMotion !== 'boolean') {
          res.status(400).json({error: 'Invalid reduced-motion toggle.'});
          return;
        }
        next.reducedMotion = body.reducedMotion;
      }

      next.updatedAt = new Date().toISOString();
      prefsMap[ownerKey] = next;
      store.experiencePreferences = prefsMap;
      writeStore(store);

      res.setHeader('Cache-Control', 'no-store');
      res.json({preferences: next});
    },
  );

  // 3. SYSTEM INITIALIZATION — truthful backend, auth, AI, and market diagnostics
  app.get(
    '/api/system/init-status',
    requireMemberAuth,
    systemInitLimiter,
    async (req: AuthenticatedRequest, res: Response) => {
      const startedAt = Date.now();
      const session = req.session!;
      const store = readStore();
      const userRecord = findUserForSession(store, session);
      const accountStatus = computeLiveAccountStatus(
        {
          userRecord,
          keyId: session.keyId,
          expiresAt: userRecord?.accessExpiresAt ?? session.expiresAt ?? null,
          role: session.role,
        },
        store,
      );

      const fallbackProbe = {configured: false, connected: false, status: 'UNAVAILABLE'};
      const [openai, claude, groq, market] = await Promise.all([
        withTimeoutFallback(probeOpenAiConnection(false), 3_500, fallbackProbe),
        withTimeoutFallback(probeClaudeConnection(false), 3_500, fallbackProbe),
        withTimeoutFallback(probeGroqConnection(false), 3_500, fallbackProbe),
        withTimeoutFallback(getUnifiedMarketStatus(), 3_500, null),
      ]);

      const geminiConfigured = isGeminiConfigured();
      const cascade = getGeminiCascadeStatus();
      const geminiAvailable = geminiConfigured && cascade.cooldownsCount < cascade.totalModels;

      const providers: SystemInitProviderStatus[] = [
        {
          id: 'gemini',
          label: 'Gemini AI',
          configured: geminiConfigured,
          available: geminiAvailable,
          status: geminiConfigured ? (geminiAvailable ? 'ONLINE' : 'RATE_LIMITED') : 'NOT_CONFIGURED',
        },
        {
          id: 'openai',
          label: 'OpenAI',
          configured: Boolean(openai.configured),
          available: Boolean(openai.configured && openai.connected),
          status: openai.configured ? (openai.connected ? 'ONLINE' : String(openai.status || 'UNAVAILABLE')) : 'NOT_CONFIGURED',
        },
        {
          id: 'claude',
          label: 'Claude',
          configured: Boolean(claude.configured),
          available: Boolean(claude.configured && claude.connected),
          status: claude.configured ? (claude.connected ? 'ONLINE' : String(claude.status || 'UNAVAILABLE')) : 'NOT_CONFIGURED',
        },
        {
          id: 'groq',
          label: 'Groq',
          configured: Boolean(groq.configured),
          available: Boolean(groq.configured && groq.connected),
          status: groq.configured ? (groq.connected ? 'ONLINE' : String(groq.status || 'UNAVAILABLE')) : 'NOT_CONFIGURED',
        },
      ];

      const configuredCount = providers.filter((p) => p.configured).length;
      const availableCount = providers.filter((p) => p.available).length;
      const aiStatus: SystemCheckState =
        configuredCount === 0 ? 'UNCONFIGURED' : availableCount > 0 ? 'ONLINE' : 'DEGRADED';

      const marketConfigured = Boolean(market?.configured);
      const marketConnected = Boolean(market?.connected);
      const marketStatus: SystemCheckState = !market
        ? 'DEGRADED'
        : !marketConfigured
          ? 'UNCONFIGURED'
          : marketConnected
            ? 'ONLINE'
            : 'DEGRADED';

      const nowIso = new Date().toISOString();
      const securityStatus: SystemCheckState = accountStatus === 'ACTIVE' ? 'ONLINE' : 'OFFLINE';
      const overallStatus: SystemCheckState =
        securityStatus !== 'ONLINE'
          ? 'OFFLINE'
          : aiStatus === 'ONLINE' && marketStatus === 'ONLINE'
            ? 'ONLINE'
            : 'DEGRADED';

      const payload: SystemInitStatusResponse = {
        checkedAt: nowIso,
        latencyMs: Math.max(1, Date.now() - startedAt),
        backend: {
          online: true,
          status: 'ONLINE',
          serverTime: nowIso,
          detail: 'Core API server responded normally.',
        },
        security: {
          authenticated: true,
          status: securityStatus,
          role: session.role,
          accountStatus,
          membershipLevel: userRecord?.assignedKeyLabel?.trim() || session.label || 'Member',
          expiresAt: userRecord?.accessExpiresAt ?? session.expiresAt ?? null,
          detail:
            accountStatus === 'ACTIVE'
              ? `Signed session verified (${session.role.toUpperCase()}).`
              : `Account status is ${accountStatus}.`,
        },
        ai: {
          anyConfigured: configuredCount > 0,
          anyAvailable: availableCount > 0,
          availableCount,
          configuredCount,
          status: aiStatus,
          providers,
          detail:
            configuredCount === 0
              ? 'No AI provider keys are currently configured on the server.'
              : availableCount > 0
                ? `${availableCount} of ${configuredCount} configured AI provider${configuredCount === 1 ? '' : 's'} available.`
                : `${configuredCount} AI provider${configuredCount === 1 ? '' : 's'} configured, currently unavailable or rate-limited.`,
        },
        market: {
          configured: marketConfigured,
          connected: marketConnected,
          primarySource: String(market?.primarySource || market?.provider || 'Unavailable'),
          status: marketStatus,
          detail: !market
            ? 'Market status probe did not finish in time.'
            : !marketConfigured
              ? 'No live market feed provider is configured.'
              : marketConnected
                ? `Connected via ${market.primarySource || market.provider}.`
                : market.message || 'Configured market feed is currently unavailable.',
        },
        overall: {
          ready: securityStatus === 'ONLINE',
          status: overallStatus,
          summary:
            overallStatus === 'ONLINE'
              ? 'Core backend, session security, AI services, and market feed verified.'
              : 'Session verified; one or more external services are unconfigured or degraded.',
        },
      };

      res.setHeader('Cache-Control', 'no-store');
      res.json(payload);
    },
  );

  // 4. DRACO CLIENT REVIEWS — authentic persisted member reviews + admin moderation
  app.get('/api/reviews', requireMemberAuth, (req: AuthenticatedRequest, res: Response) => {
    const session = req.session!;
    const ownerKey = resolveMemberOwnerKey(session);
    const store = readStore();
    const all = Array.isArray(store.clientReviews) ? store.clientReviews : [];

    const rawSort = typeof req.query.sort === 'string' ? req.query.sort.toLowerCase() : 'latest';
    const sort: ReviewSortMode = rawSort === 'highest' || rawSort === 'lowest' ? rawSort : 'latest';
    const pageRaw = Number.parseInt(String(req.query.page ?? '1'), 10);
    const limitRaw = Number.parseInt(String(req.query.limit ?? '10'), 10);
    const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, limitRaw)) : 10;

    const approved = all.filter((r) => r.status === 'APPROVED').slice();
    approved.sort((a, b) => {
      if (sort === 'highest') {
        if (b.rating !== a.rating) return b.rating - a.rating;
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      }
      if (sort === 'lowest') {
        if (a.rating !== b.rating) return a.rating - b.rating;
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });

    const start = (page - 1) * limit;
    const slice = approved.slice(start, start + limit).map((r) => toPublicReview(r, ownerKey, true));
    const myRecord = all.find((r) => r.ownerKey === ownerKey) || null;
    const canModerate = Boolean(resolveAdminActor(req, store));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      summary: computeReviewsSummary(all),
      reviews: slice,
      myReview: myRecord ? toPublicReview(myRecord, ownerKey, true) : null,
      page,
      limit,
      totalMatching: approved.length,
      hasMore: start + slice.length < approved.length,
      sort,
      canModerate,
    });
  });

  app.post('/api/reviews', requireMemberAuth, reviewWriteLimiter, (req: AuthenticatedRequest, res: Response) => {
    const session = req.session!;
    const ownerKey = resolveMemberOwnerKey(session);
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      rating?: unknown;
      title?: unknown;
      content?: unknown;
      includeAvatar?: unknown;
    };

    const rating = typeof body.rating === 'number' ? body.rating : Number.NaN;
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      res.status(400).json({error: 'Please choose a star rating between 1 and 5.'});
      return;
    }

    const validated = validateReviewText(body.title, body.content);
    if (!validated.ok) {
      res.status(400).json({error: validated.error});
      return;
    }

    const store = readStore();
    const list = Array.isArray(store.clientReviews) ? store.clientReviews : [];
    const existing = list.find((r) => r.ownerKey === ownerKey);
    if (existing) {
      res.status(409).json({error: 'You have already submitted a review. Please edit your existing review instead.'});
      return;
    }

    const userRecord = findUserForSession(store, session);
    const displayName = userRecord?.name?.trim() || session.label || 'Verified Member';
    const membershipLevel = userRecord?.assignedKeyLabel?.trim() || session.label || 'Member';
    const includeAvatar = body.includeAvatar !== false;
    const avatar = includeAvatar ? sanitizeAvatarUrl(userRecord?.picture) : '';
    const nowIso = new Date().toISOString();

    const record: ClientReviewRecord = {
      id: crypto.randomUUID(),
      ownerKey,
      displayName,
      avatar,
      includeAvatar,
      membershipLevel,
      rating,
      title: validated.title,
      content: validated.content,
      status: 'APPROVED',
      reports: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    list.unshift(record);
    store.clientReviews = list;
    writeStore(store);

    res.status(201).json({
      review: toPublicReview(record, ownerKey, true),
      summary: computeReviewsSummary(list),
    });
  });

  app.patch('/api/reviews/:id', requireMemberAuth, reviewWriteLimiter, (req: AuthenticatedRequest, res: Response) => {
    const session = req.session!;
    const ownerKey = resolveMemberOwnerKey(session);
    const reviewId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!reviewId) {
      res.status(400).json({error: 'Review ID is required.'});
      return;
    }

    const store = readStore();
    const list = Array.isArray(store.clientReviews) ? store.clientReviews : [];
    const idx = list.findIndex((r) => r.id === reviewId);
    if (idx === -1) {
      res.status(404).json({error: 'Review not found.'});
      return;
    }
    const existing = list[idx];
    if (existing.ownerKey !== ownerKey) {
      res.status(403).json({error: 'You can only edit your own review.'});
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      rating?: unknown;
      title?: unknown;
      content?: unknown;
      includeAvatar?: unknown;
    };

    const nextRating = body.rating !== undefined ? body.rating : existing.rating;
    if (typeof nextRating !== 'number' || !Number.isInteger(nextRating) || nextRating < 1 || nextRating > 5) {
      res.status(400).json({error: 'Please choose a star rating between 1 and 5.'});
      return;
    }

    const validated = validateReviewText(
      body.title !== undefined ? body.title : existing.title,
      body.content !== undefined ? body.content : existing.content,
    );
    if (!validated.ok) {
      res.status(400).json({error: validated.error});
      return;
    }

    const userRecord = findUserForSession(store, session);
    const includeAvatar = typeof body.includeAvatar === 'boolean' ? body.includeAvatar : existing.includeAvatar;
    const updated: ClientReviewRecord = {
      ...existing,
      displayName: userRecord?.name?.trim() || existing.displayName,
      membershipLevel: userRecord?.assignedKeyLabel?.trim() || existing.membershipLevel,
      includeAvatar,
      avatar: includeAvatar ? sanitizeAvatarUrl(userRecord?.picture || existing.avatar) : '',
      rating: nextRating,
      title: validated.title,
      content: validated.content,
      updatedAt: new Date().toISOString(),
    };

    list[idx] = updated;
    store.clientReviews = list;
    writeStore(store);

    res.json({
      review: toPublicReview(updated, ownerKey, true),
      summary: computeReviewsSummary(list),
    });
  });

  app.delete('/api/reviews/:id', requireMemberAuth, reviewWriteLimiter, (req: AuthenticatedRequest, res: Response) => {
    const session = req.session!;
    const ownerKey = resolveMemberOwnerKey(session);
    const reviewId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const store = readStore();
    const list = Array.isArray(store.clientReviews) ? store.clientReviews : [];
    const target = list.find((r) => r.id === reviewId);
    if (!target) {
      res.status(404).json({error: 'Review not found.'});
      return;
    }

    const adminActor = resolveAdminActor(req, store);
    if (target.ownerKey !== ownerKey && !adminActor) {
      res.status(403).json({error: 'You can only delete your own review.'});
      return;
    }

    store.clientReviews = list.filter((r) => r.id !== reviewId);
    writeStore(store);

    if (adminActor && target.ownerKey !== ownerKey) {
      appendAuditLog({
        action: 'REVIEW_DELETED',
        actorEmail: adminActor.email || 'admin',
        targetType: 'REVIEW',
        targetId: reviewId,
        summary: `Removed client review "${target.title}" by ${target.displayName}.`,
        ip: req.ip || null,
      });
    }

    res.json({success: true, deletedId: reviewId, summary: computeReviewsSummary(store.clientReviews)});
  });

  app.post(
    '/api/reviews/:id/report',
    requireMemberAuth,
    reviewReportLimiter,
    (req: AuthenticatedRequest, res: Response) => {
      const session = req.session!;
      const reporterKey = resolveMemberOwnerKey(session);
      const reviewId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        reason?: unknown;
        note?: unknown;
      };

      const reason = typeof body.reason === 'string' ? body.reason.trim().toUpperCase() : '';
      if (!REPORT_REASONS.has(reason as ReviewReportReason)) {
        res.status(400).json({error: 'Please select a valid report reason.'});
        return;
      }
      const note = typeof body.note === 'string' ? body.note.replace(/\s+/g, ' ').trim().slice(0, 200) : '';

      const store = readStore();
      const list = Array.isArray(store.clientReviews) ? store.clientReviews : [];
      const idx = list.findIndex((r) => r.id === reviewId && r.status === 'APPROVED');
      if (idx === -1) {
        res.status(404).json({error: 'Review not found.'});
        return;
      }

      const target = list[idx];
      if (target.ownerKey === reporterKey) {
        res.status(400).json({error: 'You cannot report your own review.'});
        return;
      }
      const reports = Array.isArray(target.reports) ? target.reports : [];
      if (reports.some((rep) => rep.reporterKey === reporterKey)) {
        res.status(409).json({error: 'You have already reported this review.'});
        return;
      }

      reports.push({
        reporterKey,
        reason: reason as ReviewReportReason,
        note,
        createdAt: new Date().toISOString(),
      });
      list[idx] = {...target, reports};
      store.clientReviews = list;
      writeStore(store);

      res.json({success: true, message: 'Report submitted for administrator review.'});
    },
  );

  // Admin review moderation routes
  app.get('/api/admin/reviews', (req: Request, res: Response) => {
    const store = readStore();
    const admin = resolveAdminActor(req, store);
    if (!admin) {
      res.status(403).json({error: 'Administrator privileges required to moderate reviews.'});
      return;
    }
    const viewerKey = resolveMemberOwnerKey(admin);
    const list = (Array.isArray(store.clientReviews) ? store.clientReviews : [])
      .slice()
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      reviews: list.map((r) => toAdminReview(r, viewerKey)),
      summary: computeReviewsSummary(list),
    });
  });

  app.patch('/api/admin/reviews/:id', (req: Request, res: Response) => {
    const store = readStore();
    const admin = resolveAdminActor(req, store);
    if (!admin) {
      res.status(403).json({error: 'Administrator privileges required to moderate reviews.'});
      return;
    }
    const reviewId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      status?: unknown;
      clearReports?: unknown;
    };
    const nextStatus = typeof body.status === 'string' ? body.status.trim().toUpperCase() : '';
    if (nextStatus !== 'APPROVED' && nextStatus !== 'HIDDEN') {
      res.status(400).json({error: 'Status must be APPROVED or HIDDEN.'});
      return;
    }

    const list = Array.isArray(store.clientReviews) ? store.clientReviews : [];
    const idx = list.findIndex((r) => r.id === reviewId);
    if (idx === -1) {
      res.status(404).json({error: 'Review not found.'});
      return;
    }

    const prev = list[idx];
    const updated: ClientReviewRecord = {
      ...prev,
      status: nextStatus as ReviewStatus,
      reports: body.clearReports === true ? [] : prev.reports,
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;
    store.clientReviews = list;
    writeStore(store);

    appendAuditLog({
      action: 'REVIEW_MODERATED',
      actorEmail: admin.email || 'admin',
      targetType: 'REVIEW',
      targetId: reviewId,
      summary: `Set client review "${prev.title}" to ${nextStatus}.`,
      ip: req.ip || null,
    });

    res.json({
      review: toAdminReview(updated, resolveMemberOwnerKey(admin)),
      summary: computeReviewsSummary(list),
    });
  });

  app.delete('/api/admin/reviews/:id', (req: Request, res: Response) => {
    const store = readStore();
    const admin = resolveAdminActor(req, store);
    if (!admin) {
      res.status(403).json({error: 'Administrator privileges required to moderate reviews.'});
      return;
    }
    const reviewId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const list = Array.isArray(store.clientReviews) ? store.clientReviews : [];
    const target = list.find((r) => r.id === reviewId);
    if (!target) {
      res.status(404).json({error: 'Review not found.'});
      return;
    }

    store.clientReviews = list.filter((r) => r.id !== reviewId);
    writeStore(store);

    appendAuditLog({
      action: 'REVIEW_DELETED',
      actorEmail: admin.email || 'admin',
      targetType: 'REVIEW',
      targetId: reviewId,
      summary: `Deleted client review "${target.title}" by ${target.displayName}.`,
      ip: req.ip || null,
    });

    res.json({success: true, deletedId: reviewId, summary: computeReviewsSummary(store.clientReviews)});
  });
}
