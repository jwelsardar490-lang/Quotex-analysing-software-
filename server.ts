import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {
  claimInitialAdminPasscode,
  computeRemainingDays,
  createRateLimiter,
  decryptVaultSecret,
  encryptVaultSecret,
  ENV_ACCESS_KEY_ID,
  findMatchingAccessKey,
  findMatchingAccessPassword,
  getEnvAdminEmail,
  getEnvAdminEmails,
  hasAnyConfiguredAccessKey,
  hasEnvAdminSecret,
  hashSecret,
  isAdminBootstrapped,
  isAdminTokenRevoked,
  isExpiredTimestamp,
  maskSecretPrefix,
  PASSWORD_KEY_PREFIX,
  requireAdminAuth,
  requireMemberAuth,
  signSessionToken,
  verifyAdminPasscode,
  verifyEnvAccessKey,
  verifySecretHash,
  verifySessionToken,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  AiProviderExecutionError,
  analyzeChartScreenshot,
  analyzeRealChartWithAI,
  isGeminiConfigured,
  getGeminiCascadeStatus,
} from './server/aiAnalyzer.ts';
import {
  AnalysisCancelledError,
  AnalysisTimeoutError,
  createAnalysisDeadlineContext,
  DEEP_ANALYSIS_MAX_MS,
  getAnalysisReleaseStatus,
  runFinalSignalRecheckEngine,
  STRICT_SIGNAL_RELEASE_MS,
  type UnifiedAnalysisProgressEvent,
} from './server/analysisOrchestrator.ts';
import {probeOpenAiConnection, runOpenAiConnectionDiagnostic} from './server/openaiAnalyzer.ts';
import {probeClaudeConnection} from './server/claudeAnalyzer.ts';
import {probeGroqConnection} from './server/groqAnalyzer.ts';
import {
  applyStrategyConfig,
  generateCompleteAccuracyReport,
  rollbackStrategyConfig,
  runHistoricalCandleBacktest,
  type StrategyParameterConfig,
} from './server/accuracyEngine.ts';
import {
  fetchLiveMarketBundle,
  fetchUnifiedLiveQuotes,
  getUnifiedMarketStatus,
  isSupportedMarketSymbol,
  resolveRealMarketSymbols,
  USER_DATA_UNAVAILABLE_MESSAGE,
} from './server/marketRouter.ts';
import {confirmSignalOnCandleClose, executeSignalBatchWithDeadline} from './server/pipeline.ts';
import {
  computeSignalHistoryStats,
  normalizeSignalRecordForDisplay,
  resolveSignalResultType,
  settleExpiredPendingSignals,
  settleExpiredSignal,
} from './server/settlement.ts';
import {
  computeTechnicalMetrics,
  createUnavailableSignal,
  generateTechnicalSignal,
  resynchronizeSignalSchedule,
} from './server/signalEngine.ts';
import {getMarketLogoMeta, normalizeDerivSymbol} from './shared/marketLogos.ts';
import {registerExperienceRoutes} from './server/experienceRoutes.ts';
import {
  appendAuditLog,
  clearAllSignals,
  deleteAccessPasswordRecord,
  deleteKeyRecord,
  deleteSignalRecord,
  readStore,
  saveAccessPasswordRecord,
  saveKeyRecord,
  saveSignalRecord,
  updateAccessPasswordRecord,
  updateKeyRecord,
  updateSignalRecord,
  updateUserAccount,
  upsertUserAccount,
  writeStore,
} from './server/store.ts';
import {
  isAllowedTimeframe,
  type AllowedTimeframe,
} from './server/twelveData.ts';
import type {
  AccessKeyRecord,
  AiProviderId,
  Candle,
  DataSourceBadge,
  GeneratedSignalRecord,
  MarketDataApiMode,
  MarketType,
  SignalOutcome,
  SignalResultType,
  UserAccessPasswordRecord,
  UserAccountRecord,
  UserAccountStatus,
} from './server/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({limit: '10mb'}));

// Security headers (iframe-compatible without X-Frame-Options)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Explicit Origin-checked CORS for standalone RA DRACO ADMIN / Android WebView connections (no wildcard *)
function isAllowedAdminOrigin(origin: string, hostHeader?: string): boolean {
  try {
    const parsed = new URL(origin);
    if (hostHeader && parsed.host.toLowerCase() === hostHeader.toLowerCase()) {
      return true;
    }
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.protocol === 'capacitor:' ||
      parsed.protocol === 'app:'
    ) {
      return true;
    }
    const appUrl = process.env.APP_URL?.trim();
    if (appUrl) {
      const appOrigin = new URL(appUrl).origin;
      if (origin === appOrigin) return true;
    }
    const extra = (process.env.ADMIN_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (extra.includes(origin)) return true;
  } catch {
    return false;
  }
  return false;
}

app.use('/api/admin', (req, res, next) => {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const host = typeof req.headers['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host']
    : req.headers.host;

  if (origin && isAllowedAdminOrigin(origin, host)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Member-Authorization');
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

const authLimiter = createRateLimiter('auth', 25, 60_000);
const marketLimiter = createRateLimiter('market', 60, 60_000);
const aiLimiter = createRateLimiter('ai', 15, 60_000);
interface ActiveAnalysisLock<T> {
  promise: Promise<T>;
  startedAt: number;
  releaseAt: number;
  abortController: AbortController;
  subscribers: number;
  listeners: Set<(ev: UnifiedAnalysisProgressEvent) => void>;
  latestEvent: UnifiedAnalysisProgressEvent | null;
}

const activeSignalLocks = new Map<string, ActiveAnalysisLock<unknown>>();
const activeChartLocks = new Map<string, ActiveAnalysisLock<unknown>>();
const activeScreenshotLocks = new Map<string, ActiveAnalysisLock<unknown>>();

function broadcastProgress<T>(lock: ActiveAnalysisLock<T>, ev: UnifiedAnalysisProgressEvent) {
  lock.latestEvent = ev;
  for (const listener of lock.listeners) {
    try {
      listener(ev);
    } catch {
      // Ignore subscriber write errors
    }
  }
}

function isRealSignalServerRecord(sig: GeneratedSignalRecord): boolean {
  const sym = (sig.symbol || '').toUpperCase();
  return (
    sig.marketType !== 'OTC' &&
    sig.venue !== 'QUOTEX_OTC' &&
    sig.dataSource !== 'OTCHARTS' &&
    !sym.includes('OTC')
  );
}

app.get('/api/health', (_req, res) => {
  res.json({status: 'ok', timestamp: new Date().toISOString()});
});

registerExperienceRoutes(app);

app.get('/api/analysis/status/:requestId', requireMemberAuth, (req, res) => {
  const requestId = typeof req.params.requestId === 'string' ? req.params.requestId.trim() : '';
  if (!requestId) {
    res.status(400).json({error: 'Analysis request ID is required.'});
    return;
  }
  const snapshot = getAnalysisReleaseStatus(requestId);
  if (!snapshot) {
    res.status(404).json({error: 'Analysis request session not found.'});
    return;
  }
  res.json(snapshot);
});

type VerifiedTokenPayload = NonNullable<ReturnType<typeof verifySessionToken>>;

function isSessionAdminAuthorized(payload: VerifiedTokenPayload): boolean {
  const store = readStore();
  if (payload.role === 'admin' && !isAdminTokenRevoked(payload, store)) {
    return true;
  }
  const envEmails = getEnvAdminEmails();
  const configuredEmails =
    envEmails.length > 0 ? envEmails : store.adminEmail ? [store.adminEmail.toLowerCase()] : [];
  if (configuredEmails.length === 0) {
    return false;
  }
  const tokenEmail = payload.email?.trim().toLowerCase() || '';
  return tokenEmail.length > 0 && configuredEmails.includes(tokenEmail);
}

// Auth status & current session check
app.get('/api/auth/status', (req, res) => {
  const authHeader = req.headers.authorization;
  let session = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const payload = verifySessionToken(authHeader.slice(7).trim());
    if (payload) {
      session = {
        role: payload.role,
        keyId: payload.keyId,
        label: payload.label,
        email: payload.email,
        isAdmin: isSessionAdminAuthorized(payload),
        expiresAt: payload.expiresAt,
      };
    }
  }
  res.json({
    adminBootstrapped: isAdminBootstrapped(),
    envAdminConfigured: hasEnvAdminSecret(),
    accessConfigured: hasAnyConfiguredAccessKey(),
    session,
  });
});

const PROFILE_NAME_MAX_LEN = 48;
const PROFILE_AVATAR_MAX_BYTES = 350_000;
const PROFILE_AVATAR_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;

function findMemberProfileRecord(session: VerifiedTokenPayload) {
  const store = readStore();
  const users = store.users || [];
  const emailLower = session.email?.trim().toLowerCase() || '';
  const idKey = session.userId || (emailLower ? '' : `member:${session.keyId}`);
  return (
    users.find(
      (u) =>
        (session.userId && u.id === session.userId) ||
        (emailLower && u.email.toLowerCase() === emailLower) ||
        (idKey && u.id === idKey),
    ) || null
  );
}

// Authenticated user profile fetch (name + picture)
app.get('/api/profile', requireMemberAuth, (req: AuthenticatedRequest, res) => {
  const session = req.session!;
  const record = findMemberProfileRecord(session);
  res.json({
    profile: {
      name: record?.name || session.label || 'Verified Member',
      email: record?.email || session.email || '',
      picture: record?.picture || '',
      label: session.label,
      expiresAt: session.expiresAt,
      registeredAt: record?.registeredAt || null,
    },
  });
});

// Authenticated user profile update (display name + resized raster avatar data URL)
app.patch('/api/profile', requireMemberAuth, (req: AuthenticatedRequest, res) => {
  const session = req.session!;
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
    name?: unknown;
    picture?: unknown;
  };

  let nextName: string | undefined;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string') {
      res.status(400).json({error: 'Display name must be valid text.'});
      return;
    }
    const cleaned = body.name.replace(/\s+/g, ' ').trim();
    if (cleaned.length < 1) {
      res.status(400).json({error: 'Please enter a display name.'});
      return;
    }
    if (cleaned.length > PROFILE_NAME_MAX_LEN) {
      res.status(400).json({error: `Display name must be ${PROFILE_NAME_MAX_LEN} characters or fewer.`});
      return;
    }
    nextName = cleaned;
  }

  let nextPicture: string | undefined;
  if (body.picture !== undefined) {
    if (body.picture === null || body.picture === '') {
      nextPicture = '';
    } else if (typeof body.picture === 'string') {
      const trimmedPic = body.picture.trim();
      if (trimmedPic.length > PROFILE_AVATAR_MAX_BYTES) {
        res.status(400).json({error: 'Profile picture is too large. Please choose a smaller image.'});
        return;
      }
      if (!PROFILE_AVATAR_DATA_URL_RE.test(trimmedPic)) {
        res.status(400).json({error: 'Only JPG, PNG, or WebP profile images are supported.'});
        return;
      }
      nextPicture = trimmedPic;
    } else {
      res.status(400).json({error: 'Invalid profile picture format.'});
      return;
    }
  }

  if (nextName === undefined && nextPicture === undefined) {
    res.status(400).json({error: 'No profile changes provided.'});
    return;
  }

  const emailLower = session.email?.trim().toLowerCase() || '';
  const lookupKey = session.userId || emailLower || `member:${session.keyId}`;
  const nowIso = new Date().toISOString();

  let updated = updateUserAccount(lookupKey, (prev) => ({
    ...prev,
    name: nextName !== undefined ? nextName : prev.name,
    picture: nextPicture !== undefined ? nextPicture : prev.picture,
    profileCustomized: true,
    lastActiveAt: nowIso,
  }));

  if (!updated) {
    const fallbackEmail = emailLower || `${session.keyId}@terminal.local`;
    upsertUserAccount({
      id: session.userId || `member:${session.keyId}`,
      email: fallbackEmail,
      name: nextName || session.label || 'Verified Member',
      picture: nextPicture || '',
      assignedKeyId: session.keyId,
      assignedKeyLabel: session.label,
      accessExpiresAt: session.expiresAt,
    });
    updated = updateUserAccount(lookupKey, (prev) => ({
      ...prev,
      name: nextName !== undefined ? nextName : prev.name,
      picture: nextPicture !== undefined ? nextPicture : prev.picture,
      profileCustomized: true,
      lastActiveAt: nowIso,
    }));
  }

  res.json({
    success: true,
    profile: {
      name: updated?.name || nextName || session.label || 'Verified Member',
      email: emailLower || (updated?.email && !updated.email.endsWith('@terminal.local') ? updated.email : ''),
      picture: updated?.picture ?? nextPicture ?? '',
      label: session.label,
      expiresAt: session.expiresAt,
      registeredAt: updated?.registeredAt || null,
    },
  });
});

// Google Authentication Step 1
app.post('/api/auth/google', authLimiter, (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const picture = typeof req.body?.picture === 'string' ? req.body.picture.trim() : '';
  const googleId = typeof req.body?.googleId === 'string' ? req.body.googleId.trim() : '';

  if (!email || !email.includes('@') || !email.includes('.')) {
    res.status(400).json({error: 'Invalid or unverified Google email address.'});
    return;
  }

  const userId = googleId || crypto.createHash('sha256').update(email).digest('hex');
  const userRec = upsertUserAccount({
    id: userId,
    email,
    name: name || email.split('@')[0],
    picture,
  });

  if (userRec.status === 'REVOKED') {
    res.status(403).json({error: 'Your account access has been revoked by the administrator.'});
    return;
  }
  if (userRec.status === 'SUSPENDED') {
    res.status(403).json({error: 'Your account has been suspended by the administrator.'});
    return;
  }
  if (userRec.status === 'INACTIVE') {
    res.status(403).json({error: 'Your account is currently deactivated. Contact administrator.'});
    return;
  }

  res.json({
    verified: true,
    email: userRec.email,
    name: userRec.name,
    picture: userRec.picture || '',
    userId: userRec.id,
  });
});

// Member Access Key / Access Password Verification Step 2 (Google account bound)
app.post('/api/auth/verify-key', authLimiter, (req, res) => {
  const accessKey = typeof req.body?.accessKey === 'string' ? req.body.accessKey.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const userIdInput = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
  const userId = userIdInput || (email ? crypto.createHash('sha256').update(email).digest('hex') : 'default-user');

  if (!accessKey || accessKey.length < 4 || accessKey.length > 128) {
    res.status(400).json({error: 'Please enter a valid Access Key.'});
    return;
  }
  if (!email) {
    res.status(400).json({error: 'Google login required before Access Key verification.'});
    return;
  }

  const preStore = readStore();
  const existingUser = (preStore.users || []).find(
    (u) => u.id === userId || u.email.toLowerCase() === email,
  );
  if (existingUser) {
    if (existingUser.status === 'REVOKED') {
      res.status(403).json({error: 'Your account access has been revoked by the administrator.'});
      return;
    }
    if (existingUser.status === 'SUSPENDED') {
      res.status(403).json({error: 'Your account has been suspended by the administrator.'});
      return;
    }
    if (existingUser.status === 'INACTIVE') {
      res.status(403).json({error: 'Your account has been deactivated by the administrator.'});
      return;
    }
    if (isExpiredTimestamp(existingUser.accessExpiresAt)) {
      res.status(403).json({error: 'Your account access has expired. Please contact administrator.'});
      return;
    }
  }

  // 1. Check store-issued individual/assigned Access Keys
  const matched = findMatchingAccessKey(accessKey);
  if (matched) {
    if (matched.revoked) {
      res.status(403).json({error: 'This Access Key has been revoked by the administrator.'});
      return;
    }
    if (!matched.active) {
      res.status(403).json({error: 'This Access Key is currently disabled.'});
      return;
    }
    if (isExpiredTimestamp(matched.expiresAt)) {
      res.status(403).json({error: 'This Access Key has expired. Please renew your license.'});
      return;
    }
    if (matched.boundEmail && matched.boundEmail.toLowerCase() !== email) {
      res.status(403).json({error: 'This Access Key is already assigned and locked to another Google account.'});
      return;
    }
    if (matched.assignedUserId && existingUser && matched.assignedUserId !== existingUser.id && matched.assignedUserId !== userId) {
      res.status(403).json({error: 'This Access Key is assigned to another user account.'});
      return;
    }

    const effectiveUserId = existingUser?.id || userId;
    const syncedExpiresAt = matched.expiresAt || existingUser?.accessExpiresAt || null;

    updateKeyRecord(matched.id, (rec) => ({
      ...rec,
      boundEmail: rec.boundEmail || email,
      assignedUserId: rec.assignedUserId || effectiveUserId,
      lastUsedAt: new Date().toISOString(),
    }));

    upsertUserAccount({
      id: effectiveUserId,
      email,
      assignedKeyId: matched.id,
      assignedKeyLabel: matched.label,
      accessExpiresAt: syncedExpiresAt,
      touchLogin: true,
    });

    const token = signSessionToken({
      role: 'member',
      keyId: matched.id,
      userId: effectiveUserId,
      email,
      label: matched.label,
      expiresAt: syncedExpiresAt,
    });

    res.json({
      token,
      session: {
        role: 'member',
        keyId: matched.id,
        userId: effectiveUserId,
        email,
        label: matched.label,
        prefix: matched.prefix,
        expiresAt: syncedExpiresAt,
      },
    });
    return;
  }

  // 2. Check Admin-Managed User Panel Access Passwords (with server-side expiration)
  const matchedPassword = findMatchingAccessPassword(accessKey);
  if (matchedPassword) {
    if (matchedPassword.revoked) {
      res.status(403).json({error: 'This Access Password has been revoked by the administrator.'});
      return;
    }
    if (!matchedPassword.active) {
      res.status(403).json({error: 'This Access Password is currently deactivated.'});
      return;
    }
    if (isExpiredTimestamp(matchedPassword.expiresAt)) {
      res.status(403).json({error: 'This Access Password has expired. Please obtain a new password from Admin.'});
      return;
    }

    const effectiveUserId = existingUser?.id || userId;
    const keyRef = `${PASSWORD_KEY_PREFIX}${matchedPassword.id}`;
    const syncedExpiresAt = matchedPassword.expiresAt || existingUser?.accessExpiresAt || null;

    updateAccessPasswordRecord(matchedPassword.id, (rec) => ({
      ...rec,
      lastUsedAt: new Date().toISOString(),
      usageCount: (rec.usageCount || 0) + 1,
    }));

    upsertUserAccount({
      id: effectiveUserId,
      email,
      assignedKeyId: keyRef,
      assignedKeyLabel: matchedPassword.label,
      accessExpiresAt: syncedExpiresAt,
      touchLogin: true,
    });

    const token = signSessionToken({
      role: 'member',
      keyId: keyRef,
      userId: effectiveUserId,
      email,
      label: matchedPassword.label,
      expiresAt: syncedExpiresAt,
    });

    res.json({
      token,
      session: {
        role: 'member',
        keyId: keyRef,
        userId: effectiveUserId,
        email,
        label: matchedPassword.label,
        prefix: matchedPassword.prefix,
        expiresAt: syncedExpiresAt,
      },
    });
    return;
  }

  // 3. Check configured Server Secrets / Default Keys (when enabled)
  if (verifyEnvAccessKey(accessKey)) {
    const effectiveUserId = existingUser?.id || userId;
    const userExpiresAt = existingUser?.accessExpiresAt || null;

    upsertUserAccount({
      id: effectiveUserId,
      email,
      assignedKeyId: existingUser?.assignedKeyId || ENV_ACCESS_KEY_ID,
      assignedKeyLabel: existingUser?.assignedKeyLabel || 'Authorized Member',
      accessExpiresAt: userExpiresAt,
      touchLogin: true,
    });

    const token = signSessionToken({
      role: 'member',
      keyId: ENV_ACCESS_KEY_ID,
      userId: effectiveUserId,
      email,
      label: 'Authorized Member',
      expiresAt: userExpiresAt,
    });

    res.json({
      token,
      session: {
        role: 'member',
        keyId: ENV_ACCESS_KEY_ID,
        userId: effectiveUserId,
        email,
        label: 'Authorized Member',
        prefix: '••••••••',
        expiresAt: userExpiresAt,
      },
    });
    return;
  }

  if (!hasAnyConfiguredAccessKey()) {
    res.status(503).json({
      error:
        'Access verification is not configured on this server yet. Contact the administrator.',
    });
    return;
  }

  res.status(401).json({error: 'Invalid Access Key or Password. Please contact RA DRACO X AI PRO for an active credential.'});
});

// Helper: Resolve dynamic status & remaining days on server clock
function computeCredentialStatus(rec: {active: boolean; revoked?: boolean; expiresAt: string | null}): 'ACTIVE' | 'INACTIVE' | 'EXPIRED' | 'REVOKED' {
  if (rec.revoked) return 'REVOKED';
  if (isExpiredTimestamp(rec.expiresAt)) return 'EXPIRED';
  if (!rec.active) return 'INACTIVE';
  return 'ACTIVE';
}

function computeUserStatus(user: UserAccountRecord): 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' | 'REVOKED' | 'EXPIRED' {
  if (user.status === 'REVOKED') return 'REVOKED';
  if (user.status === 'SUSPENDED') return 'SUSPENDED';
  if (user.status === 'INACTIVE') return 'INACTIVE';
  if (isExpiredTimestamp(user.accessExpiresAt)) return 'EXPIRED';
  return 'ACTIVE';
}

function formatAdminKeyDto(k: AccessKeyRecord) {
  const status = computeCredentialStatus(k);
  const remainingDays = computeRemainingDays(k.expiresAt);
  return {
    id: k.id,
    label: k.label,
    prefix: k.prefix,
    active: k.active,
    revoked: Boolean(k.revoked),
    revokedAt: k.revokedAt ?? null,
    status,
    createdAt: k.createdAt,
    expiresAt: k.expiresAt,
    remainingDays,
    lastUsedAt: k.lastUsedAt,
    boundEmail: k.boundEmail ?? null,
    assignedUserId: k.assignedUserId ?? null,
    canReveal: Boolean(decryptVaultSecret(k.encryptedKey)),
  };
}

function formatAdminPasswordDto(p: UserAccessPasswordRecord) {
  const status = computeCredentialStatus(p);
  const remainingDays = computeRemainingDays(p.expiresAt);
  return {
    id: p.id,
    label: p.label,
    prefix: p.prefix,
    active: p.active,
    revoked: Boolean(p.revoked),
    revokedAt: p.revokedAt ?? null,
    status,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt ?? null,
    expiresAt: p.expiresAt,
    durationDays: p.durationDays ?? null,
    remainingDays,
    lastUsedAt: p.lastUsedAt,
    usageCount: p.usageCount || 0,
    createdBy: p.createdBy ?? null,
    canReveal: Boolean(decryptVaultSecret(p.encryptedValue)),
  };
}

// --- SEPARATE ADMIN PANEL AUTHENTICATION ROUTES ---
const ADMIN_SESSION_TTL_SEC = 60 * 60 * 4; // 4 hours session expiry

app.get('/api/admin/auth/status', (req, res) => {
  const authHeader = req.headers.authorization;
  let session = null;
  const store = readStore();
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const payload = verifySessionToken(authHeader.slice(7).trim());
    if (payload && payload.role === 'admin' && !isAdminTokenRevoked(payload, store)) {
      session = {
        role: payload.role,
        email: payload.email || store.adminEmail || getEnvAdminEmail() || 'Administrator',
        label: payload.label,
        expiresAt: new Date(payload.exp * 1000).toISOString(),
        issuedAt: new Date(payload.iat * 1000).toISOString(),
      };
    }
  }

  const envEmails = getEnvAdminEmails();
  const configuredEmails =
    envEmails.length > 0 ? envEmails : store.adminEmail ? [store.adminEmail.toLowerCase()] : [];
  const requiresEmail = configuredEmails.length > 0;

  let suggestedEmail: string | null = null;
  if (!requiresEmail || configuredEmails.includes('admin@radraco.pro')) {
    suggestedEmail = 'admin@radraco.pro';
  } else {
    const memberHeader = req.headers['x-member-authorization'];
    if (typeof memberHeader === 'string' && memberHeader.startsWith('Bearer ')) {
      const memberPayload = verifySessionToken(memberHeader.slice(7).trim());
      const memberEmailLower = memberPayload?.email?.trim().toLowerCase();
      if (
        memberPayload?.role === 'member' &&
        memberEmailLower &&
        configuredEmails.includes(memberEmailLower)
      ) {
        suggestedEmail = memberEmailLower;
      }
    }
  }

  res.json({
    bootstrapped: isAdminBootstrapped(),
    envConfigured: hasEnvAdminSecret(),
    requiresEmail,
    suggestedEmail,
    session,
    serverTime: new Date().toISOString(),
  });
});

app.post('/api/admin/auth/bootstrap', authLimiter, (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : (typeof req.body?.passcode === 'string' ? req.body.passcode : '');
  const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : password;

  if (password !== confirmPassword) {
    res.status(400).json({error: 'Password and confirm password do not match.'});
    return;
  }

  const result = claimInitialAdminPasscode(password, email);
  if (!result.ok) {
    res.status(400).json({error: result.error});
    return;
  }

  const adminEmail = result.email || email || 'admin@radraco.pro';
  appendAuditLog({
    action: 'ADMIN_BOOTSTRAPPED',
    actorEmail: adminEmail,
    targetType: 'ADMIN',
    summary: `Initial administrator account registered (${adminEmail}).`,
    ip: req.ip || null,
  });

  const store = readStore();
  const nowMs = Math.max(Date.now(), (store.revokedAdminTokensBeforeMs ?? 0) + 2);
  const token = signSessionToken(
    {
      role: 'admin',
      keyId: 'admin-owner',
      email: adminEmail,
      label: 'Owner Admin',
      expiresAt: null,
    },
    ADMIN_SESSION_TTL_SEC,
    nowMs,
  );

  res.json({
    token,
    serverTime: new Date(nowMs).toISOString(),
    session: {
      role: 'admin',
      keyId: 'admin-owner',
      email: adminEmail,
      label: 'Owner Admin',
      expiresAt: new Date(nowMs + ADMIN_SESSION_TTL_SEC * 1000).toISOString(),
    },
  });
});

app.post('/api/admin/auth/login', authLimiter, (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : (typeof req.body?.passcode === 'string' ? req.body.passcode : '');

  if (!isAdminBootstrapped()) {
    res.status(400).json({error: 'Admin account is not initialized yet. Complete first-run Admin Setup.'});
    return;
  }
  const storeBefore = readStore();
  const requiresEmail = getEnvAdminEmails().length > 0 || Boolean(storeBefore.adminEmail);
  if (requiresEmail && !email) {
    res.status(400).json({error: 'Admin email or username is required.'});
    return;
  }
  if (!password) {
    res.status(400).json({error: 'Admin password is required.'});
    return;
  }
  if (!verifyAdminPasscode(password, email)) {
    console.warn(
      `[AdminAuth] Rejected /api/admin/auth/login (envConfigured=${hasEnvAdminSecret()}, envEmailSet=${getEnvAdminEmails().length > 0}, storeHashSet=${Boolean(storeBefore.adminSecretHash)})`,
    );
    appendAuditLog({
      action: 'ADMIN_LOGIN_FAILED',
      actorId: 'unauthenticated',
      actorEmail: email || 'unknown',
      targetType: 'ADMIN',
      summary: `Rejected unauthorized admin login attempt for ${email || 'unknown'}.`,
      status: 'FAILED',
      ip: req.ip || null,
    });
    res.status(401).json({
      error: requiresEmail
        ? 'Invalid administrator credentials. Verify both your Admin Email (ADMIN_EMAIL) and Administrator Password.'
        : 'Invalid administrator password.',
    });
    return;
  }

  const store = readStore();
  const resolvedEmail = email || store.adminEmail || getEnvAdminEmail() || 'admin@radraco.pro';
  store.adminLastLoginAt = new Date().toISOString();
  writeStore(store);

  appendAuditLog({
    action: 'ADMIN_LOGIN',
    actorId: 'admin-owner',
    actorEmail: resolvedEmail,
    targetType: 'ADMIN',
    summary: `Administrator signed in (${resolvedEmail}).`,
    status: 'SUCCESS',
    ip: req.ip || null,
  });

  const nowMs = Math.max(Date.now(), (store.revokedAdminTokensBeforeMs ?? 0) + 2);
  const token = signSessionToken(
    {
      role: 'admin',
      keyId: 'admin-owner',
      email: resolvedEmail,
      label: 'Owner Admin',
      expiresAt: null,
    },
    ADMIN_SESSION_TTL_SEC,
    nowMs,
  );

  res.json({
    token,
    serverTime: new Date(nowMs).toISOString(),
    session: {
      role: 'admin',
      keyId: 'admin-owner',
      email: resolvedEmail,
      label: 'Owner Admin',
      expiresAt: new Date(nowMs + ADMIN_SESSION_TTL_SEC * 1000).toISOString(),
    },
  });
});

app.post('/api/admin/auth/logout', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const store = readStore();
  const jti = req.session?.jti;
  if (jti) {
    const existing = Array.isArray(store.revokedAdminJtis) ? store.revokedAdminJtis : [];
    store.revokedAdminJtis = [jti, ...existing].slice(0, 100);
  }
  store.revokedAdminTokensBeforeMs = Date.now();
  writeStore(store);

  appendAuditLog({
    action: 'ADMIN_LOGOUT',
    actorEmail: req.session?.email || 'admin',
    targetType: 'ADMIN',
    summary: 'Administrator logged out and invalidated active admin session.',
    ip: req.ip || null,
  });

  res.json({success: true, message: 'Logged out securely.'});
});

app.post('/api/admin/auth/change-password', requireAdminAuth, authLimiter, (req: AuthenticatedRequest, res) => {
  if (hasEnvAdminSecret()) {
    res.status(400).json({
      error: 'Administrator password is managed via server environment Secrets (ADMIN_PASSWORD / ADMIN_ACCESS_KEY). Update the Secret in Settings to change it.',
    });
    return;
  }

  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
  const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword.trim() : '';
  const newEmail = typeof req.body?.newEmail === 'string' ? req.body.newEmail.trim().toLowerCase() : '';

  if (!currentPassword || !newPassword || !confirmPassword) {
    res.status(400).json({error: 'All password fields are required.'});
    return;
  }
  if (newPassword.length < 8) {
    res.status(400).json({error: 'New admin password must be at least 8 characters long.'});
    return;
  }
  if (newPassword !== confirmPassword) {
    res.status(400).json({error: 'New password and confirm password do not match.'});
    return;
  }

  const currentEmail = req.session?.email || readStore().adminEmail || '';
  if (!verifyAdminPasscode(currentPassword, currentEmail)) {
    res.status(401).json({error: 'Current administrator password is incorrect.'});
    return;
  }

  const {hash, salt} = hashSecret(newPassword);
  const store = readStore();
  const nextEmail = newEmail && newEmail.length >= 3 ? newEmail : (store.adminEmail || currentEmail);
  const rotateMs = Date.now();
  store.adminEmail = nextEmail;
  store.adminSecretHash = hash;
  store.adminSecretSalt = salt;
  store.adminPasswordUpdatedAt = new Date(rotateMs).toISOString();
  store.revokedAdminTokensBeforeMs = rotateMs;
  writeStore(store);

  appendAuditLog({
    action: 'ADMIN_PASSWORD_CHANGED',
    actorEmail: nextEmail || 'admin',
    targetType: 'ADMIN',
    summary: 'Administrator login password updated; prior admin sessions rotated.',
    ip: req.ip || null,
  });

  const newToken = signSessionToken(
    {
      role: 'admin',
      keyId: 'admin-owner',
      email: nextEmail,
      label: 'Owner Admin',
      expiresAt: null,
    },
    ADMIN_SESSION_TTL_SEC,
    rotateMs + 5,
  );

  res.json({
    success: true,
    message: 'Administrator password updated securely.',
    token: newToken,
    session: {
      role: 'admin',
      keyId: 'admin-owner',
      email: nextEmail,
      label: 'Owner Admin',
      expiresAt: new Date(rotateMs + 5 + ADMIN_SESSION_TTL_SEC * 1000).toISOString(),
    },
  });
});

// Legacy Admin Login & Bootstrap routes (separated from User Panel)
app.post('/api/auth/admin/bootstrap', authLimiter, (req, res) => {
  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
  const email = typeof req.body?.email === 'string' ? req.body.email : 'admin@radraco.pro';
  const result = claimInitialAdminPasscode(passcode, email);
  if (!result.ok) {
    res.status(400).json({error: result.error});
    return;
  }
  const token = signSessionToken({
    role: 'admin',
    keyId: 'admin-owner',
    email: result.email,
    label: 'Owner Admin',
    expiresAt: null,
  });
  res.json({
    token,
    session: {
      role: 'admin',
      keyId: 'admin-owner',
      email: result.email,
      label: 'Owner Admin',
      expiresAt: null,
    },
  });
});

app.post('/api/auth/admin/login', authLimiter, (req, res) => {
  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
  const email = typeof req.body?.email === 'string' ? req.body.email : '';
  if (!isAdminBootstrapped()) {
    res.status(400).json({error: 'Admin passcode is not set up yet. Claim initial admin passcode first.'});
    return;
  }
  if (!verifyAdminPasscode(passcode, email)) {
    res.status(401).json({error: 'Invalid administrator secret.'});
    return;
  }
  const token = signSessionToken({
    role: 'admin',
    keyId: 'admin-owner',
    email: email || readStore().adminEmail || 'admin@radraco.pro',
    label: 'Owner Admin',
    expiresAt: null,
  });
  res.json({
    token,
    session: {
      role: 'admin',
      keyId: 'admin-owner',
      email: email || readStore().adminEmail || 'admin@radraco.pro',
      label: 'Owner Admin',
      expiresAt: null,
    },
  });
});

// Member Change Password (User Panel Tools -> Trader Profile)
app.post('/api/auth/change-password', requireMemberAuth, authLimiter, (req: AuthenticatedRequest, res) => {
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword.trim() : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
  const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword.trim() : '';

  if (!currentPassword || !newPassword || !confirmPassword) {
    res.status(400).json({error: 'All password fields are required.'});
    return;
  }
  if (newPassword.length < 6) {
    res.status(400).json({error: 'New password must be at least 6 characters long.'});
    return;
  }
  if (newPassword !== confirmPassword) {
    res.status(400).json({error: 'New password and confirm password do not match.'});
    return;
  }

  const session = req.session;
  if (!session) {
    res.status(401).json({error: 'Authentication session required.'});
    return;
  }

  if (session.keyId === ENV_ACCESS_KEY_ID) {
    if (!verifyEnvAccessKey(currentPassword)) {
      res.status(401).json({error: 'Current password (Access Key) is incorrect.'});
      return;
    }
    res.status(400).json({
      error: 'Shared server environment keys cannot be modified by individual members. Request a personal key from the Administrator.',
    });
    return;
  }

  if (session.keyId.startsWith(PASSWORD_KEY_PREFIX)) {
    res.status(400).json({
      error: 'Admin-managed access passwords can only be modified from RA DRACO ADMIN.',
    });
    return;
  }

  const store = readStore();
  const record = store.keys.find((k) => k.id === session.keyId);
  if (!record) {
    res.status(404).json({error: 'Member account key record not found.'});
    return;
  }

  if (!verifySecretHash(currentPassword, record.hash, record.salt)) {
    res.status(401).json({error: 'Current password is incorrect.'});
    return;
  }

  const {hash, salt} = hashSecret(newPassword);
  updateKeyRecord(record.id, (rec) => ({
    ...rec,
    hash,
    salt,
    encryptedKey: encryptVaultSecret(newPassword),
    prefix: maskSecretPrefix(newPassword),
  }));

  res.json({success: true, message: 'Password updated successfully!'});
});

// --- RA DRACO ADMIN DASHBOARD & ANALYTICS ---
app.get('/api/admin/dashboard', requireAdminAuth, (_req, res) => {
  const store = readStore();
  const users = store.users || [];
  const keys = store.keys || [];
  const passwords = store.accessPasswords || [];
  const auditLogs = store.auditLogs || [];

  let activeUsers = 0;
  let inactiveUsers = 0;
  let suspendedUsers = 0;
  let revokedUsers = 0;
  let expiredUsers = 0;

  for (const u of users) {
    const st = computeUserStatus(u);
    if (st === 'ACTIVE') activeUsers++;
    else if (st === 'EXPIRED') expiredUsers++;
    else if (st === 'SUSPENDED') suspendedUsers++;
    else if (st === 'REVOKED') revokedUsers++;
    else inactiveUsers++;
  }

  let activeKeys = 0;
  let expiredKeys = 0;
  let revokedKeys = 0;
  let inactiveKeys = 0;

  for (const k of keys) {
    const st = computeCredentialStatus(k);
    if (st === 'ACTIVE') activeKeys++;
    else if (st === 'EXPIRED') expiredKeys++;
    else if (st === 'REVOKED') revokedKeys++;
    else inactiveKeys++;
  }

  let activePasswords = 0;
  let expiredPasswords = 0;
  for (const p of passwords) {
    const st = computeCredentialStatus(p);
    if (st === 'ACTIVE') activePasswords++;
    else if (st === 'EXPIRED') expiredPasswords++;
  }

  const recentUsers = [...users]
    .sort((a, b) => Date.parse(b.registeredAt) - Date.parse(a.registeredAt))
    .slice(0, 8)
    .map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      status: computeUserStatus(u),
      registeredAt: u.registeredAt,
      lastLoginAt: u.lastLoginAt,
      assignedKeyLabel: u.assignedKeyLabel || null,
      accessExpiresAt: u.accessExpiresAt,
      remainingDays: computeRemainingDays(u.accessExpiresAt),
    }));

  const runningKeys = keys.filter((k) => computeCredentialStatus(k) === 'ACTIVE').map(formatAdminKeyDto);
  const runningPasswords = passwords.filter((p) => computeCredentialStatus(p) === 'ACTIVE').map(formatAdminPasswordDto);
  const recentKeyEvents = auditLogs.filter((l) => l.targetType === 'KEY' || l.targetType === 'PASSWORD').slice(0, 8);

  const expiringAccessOverview = [
    ...keys
      .filter((k) => k.expiresAt)
      .map((k) => ({
        type: 'KEY' as const,
        id: k.id,
        label: k.label,
        status: computeCredentialStatus(k),
        expiresAt: k.expiresAt!,
        remainingDays: computeRemainingDays(k.expiresAt),
      })),
    ...passwords
      .filter((p) => p.expiresAt)
      .map((p) => ({
        type: 'PASSWORD' as const,
        id: p.id,
        label: p.label,
        status: computeCredentialStatus(p),
        expiresAt: p.expiresAt!,
        remainingDays: computeRemainingDays(p.expiresAt),
      })),
  ]
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))
    .slice(0, 8);

  res.json({
    serverTime: new Date().toISOString(),
    allowDefaultDemoKeys: store.allowDefaultDemoKeys !== false,
    stats: {
      totalUsers: users.length,
      activeUsers,
      inactiveUsers,
      suspendedUsers,
      revokedUsers,
      expiredUsers,
      totalKeys: keys.length,
      activeKeys,
      expiredKeys,
      revokedKeys,
      inactiveKeys,
      totalPasswords: passwords.length,
      activePasswords,
      expiredPasswords,
      totalSignals: store.signals.length,
    },
    runningKeys,
    runningPasswords,
    recentUsers,
    recentKeyEvents,
    expiringAccessOverview,
    recentAuditLogs: auditLogs.slice(0, 12),
  });
});

app.patch('/api/admin/settings', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const allowDefaultDemoKeys =
    typeof req.body?.allowDefaultDemoKeys === 'boolean' ? req.body.allowDefaultDemoKeys : undefined;
  const store = readStore();
  if (allowDefaultDemoKeys !== undefined) {
    store.allowDefaultDemoKeys = allowDefaultDemoKeys;
    writeStore(store);
    appendAuditLog({
      action: 'SYSTEM_SETTINGS_UPDATED',
      actorId: req.session?.keyId || 'admin-owner',
      actorEmail: req.session?.email || 'admin',
      targetType: 'SYSTEM',
      summary: `Default fallback demo keys ${allowDefaultDemoKeys ? 'ENABLED' : 'DISABLED'}.`,
      status: 'SUCCESS',
      ip: req.ip || null,
    });
  }
  res.json({
    allowDefaultDemoKeys: store.allowDefaultDemoKeys !== false,
  });
});

// --- ADMIN ACCESS KEY MANAGEMENT ROUTES ---
app.get('/api/admin/keys', requireAdminAuth, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
  const store = readStore();
  let safeKeys = store.keys.map(formatAdminKeyDto);
  if (q) {
    safeKeys = safeKeys.filter(
      (k) =>
        k.label.toLowerCase().includes(q) ||
        k.prefix.toLowerCase().includes(q) ||
        (k.boundEmail && k.boundEmail.toLowerCase().includes(q)) ||
        k.id.toLowerCase().includes(q),
    );
  }
  if (statusFilter && statusFilter !== 'ALL') {
    safeKeys = safeKeys.filter((k) => k.status === statusFilter);
  }
  res.json({keys: safeKeys, serverTime: new Date().toISOString()});
});

app.post('/api/admin/keys', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 48) : '';
  const customKey = typeof req.body?.customKey === 'string' ? req.body.customKey.trim() : '';
  const expiresInDays =
    req.body?.expiresInDays !== undefined && req.body?.expiresInDays !== null && req.body?.expiresInDays !== ''
      ? Number(req.body.expiresInDays)
      : null;
  const customExpiresAt =
    typeof req.body?.customExpiresAt === 'string' && req.body.customExpiresAt.trim()
      ? req.body.customExpiresAt.trim()
      : null;
  const assignEmail =
    typeof req.body?.assignEmail === 'string' ? req.body.assignEmail.trim().toLowerCase() : '';
  const assignUserId =
    typeof req.body?.assignUserId === 'string' ? req.body.assignUserId.trim() : '';

  if (!label) {
    res.status(400).json({error: 'Key label / member name is required.'});
    return;
  }

  let rawKey = customKey;
  if (rawKey) {
    if (rawKey.length < 6 || rawKey.length > 64) {
      res.status(400).json({error: 'Custom key must be between 6 and 64 characters.'});
      return;
    }
  } else {
    const seg1 = crypto.randomBytes(2).toString('hex').toUpperCase();
    const seg2 = crypto.randomBytes(2).toString('hex').toUpperCase();
    const seg3 = crypto.randomBytes(2).toString('hex').toUpperCase();
    rawKey = `RA-${seg1}-${seg2}-${seg3}`;
  }

  if (findMatchingAccessKey(rawKey) || findMatchingAccessPassword(rawKey)) {
    res.status(409).json({error: 'An identical access key or password already exists.'});
    return;
  }

  let expiresAt: string | null = null;
  if (customExpiresAt) {
    const parsedMs = Date.parse(customExpiresAt);
    if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
      res.status(400).json({error: 'Custom expiration date must be a valid future date.'});
      return;
    }
    expiresAt = new Date(parsedMs).toISOString();
  } else if (expiresInDays !== null && Number.isFinite(expiresInDays) && expiresInDays > 0) {
    expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();
  }

  const {hash, salt} = hashSecret(rawKey);
  const encryptedKey = encryptVaultSecret(rawKey);
  const prefix = maskSecretPrefix(rawKey);

  const store = readStore();
  let resolvedEmail: string | null = assignEmail || null;
  let resolvedUserId: string | null = assignUserId || null;
  if (resolvedUserId || resolvedEmail) {
    const user = (store.users || []).find(
      (u) =>
        (resolvedUserId && u.id === resolvedUserId) ||
        (resolvedEmail && u.email.toLowerCase() === resolvedEmail),
    );
    if (user) {
      resolvedEmail = user.email;
      resolvedUserId = user.id;
    }
  }

  const record: AccessKeyRecord = {
    id: crypto.randomUUID(),
    label,
    prefix,
    hash,
    salt,
    encryptedKey,
    active: true,
    revoked: false,
    revokedAt: null,
    createdAt: new Date().toISOString(),
    expiresAt,
    lastUsedAt: null,
    boundEmail: resolvedEmail,
    assignedUserId: resolvedUserId,
  };

  saveKeyRecord(record);

  if (resolvedUserId || resolvedEmail) {
    updateUserAccount(resolvedUserId || resolvedEmail!, (u) => ({
      ...u,
      assignedKeyId: record.id,
      assignedKeyLabel: record.label,
      accessExpiresAt: record.expiresAt,
    }));
  }

  appendAuditLog({
    action: 'KEY_CREATED',
    actorEmail: req.session?.email || 'admin',
    targetType: 'KEY',
    targetId: record.id,
    summary: `Created access key "${record.label}" (${record.prefix})${resolvedEmail ? ` assigned to ${resolvedEmail}` : ''}.`,
    ip: req.ip || null,
  });

  res.status(201).json({
    rawKey,
    key: formatAdminKeyDto(record),
  });
});

app.post('/api/admin/keys/:id/reveal', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const store = readStore();
  const record = store.keys.find((k) => k.id === req.params.id);
  if (!record) {
    res.status(404).json({error: 'Access key not found.'});
    return;
  }
  const decrypted = decryptVaultSecret(record.encryptedKey);
  if (!decrypted) {
    res.status(422).json({
      error: 'This key was created before vault encryption or with a rotated server key. Use "Change Key" to set a new revealable key.',
    });
    return;
  }
  appendAuditLog({
    action: 'KEY_REVEALED',
    actorEmail: req.session?.email || 'admin',
    targetType: 'KEY',
    targetId: record.id,
    summary: `Revealed access key "${record.label}" (${record.prefix}).`,
    ip: req.ip || null,
  });
  res.json({id: record.id, rawKey: decrypted});
});

app.patch('/api/admin/keys/:id', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  const active = typeof req.body?.active === 'boolean' ? req.body.active : undefined;
  const revoke = req.body?.revoke === true ? true : req.body?.revoke === false ? false : undefined;
  const label = typeof req.body?.label === 'string' && req.body.label.trim() ? req.body.label.trim().slice(0, 48) : undefined;
  const newKey = typeof req.body?.newKey === 'string' ? req.body.newKey.trim() : '';
  const expiresInDays = req.body?.expiresInDays;
  const customExpiresAt = typeof req.body?.customExpiresAt === 'string' ? req.body.customExpiresAt.trim() : undefined;
  const assignEmail = req.body?.assignEmail !== undefined
    ? (typeof req.body.assignEmail === 'string' ? req.body.assignEmail.trim().toLowerCase() || null : null)
    : undefined;
  const assignUserId = req.body?.assignUserId !== undefined
    ? (typeof req.body.assignUserId === 'string' ? req.body.assignUserId.trim() || null : null)
    : undefined;

  if (newKey && (newKey.length < 6 || newKey.length > 64)) {
    res.status(400).json({error: 'New key must be between 6 and 64 characters.'});
    return;
  }

  let nextHashSalt: {hash: string; salt: string; encryptedKey: string; prefix: string} | null = null;
  if (newKey) {
    const {hash, salt} = hashSecret(newKey);
    nextHashSalt = {
      hash,
      salt,
      encryptedKey: encryptVaultSecret(newKey),
      prefix: maskSecretPrefix(newKey),
    };
  }

  const updated = updateKeyRecord(id, (rec) => {
    let nextExpiresAt = rec.expiresAt;
    if (customExpiresAt === '') {
      nextExpiresAt = null;
    } else if (customExpiresAt) {
      const parsed = Date.parse(customExpiresAt);
      if (Number.isFinite(parsed)) nextExpiresAt = new Date(parsed).toISOString();
    } else if (expiresInDays === null) {
      nextExpiresAt = null;
    } else if (typeof expiresInDays === 'number' && Number.isFinite(expiresInDays) && expiresInDays > 0) {
      nextExpiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();
    }

    const nextRevoked = revoke !== undefined ? revoke : Boolean(rec.revoked);
    const nextActive = nextRevoked ? false : active !== undefined ? active : rec.active;

    return {
      ...rec,
      label: label ?? rec.label,
      hash: nextHashSalt ? nextHashSalt.hash : rec.hash,
      salt: nextHashSalt ? nextHashSalt.salt : rec.salt,
      encryptedKey: nextHashSalt ? nextHashSalt.encryptedKey : rec.encryptedKey,
      prefix: nextHashSalt ? nextHashSalt.prefix : rec.prefix,
      active: nextActive,
      revoked: nextRevoked,
      revokedAt: nextRevoked ? (rec.revokedAt || new Date().toISOString()) : null,
      expiresAt: nextExpiresAt,
      boundEmail: assignEmail !== undefined ? assignEmail : rec.boundEmail,
      assignedUserId: assignUserId !== undefined ? assignUserId : rec.assignedUserId,
    };
  });

  if (!updated) {
    res.status(404).json({error: 'Access key not found.'});
    return;
  }

  if (updated.assignedUserId || updated.boundEmail) {
    updateUserAccount(updated.assignedUserId || updated.boundEmail!, (u) => ({
      ...u,
      assignedKeyId: updated.id,
      assignedKeyLabel: updated.label,
      accessExpiresAt: updated.expiresAt,
    }));
  }

  appendAuditLog({
    action: updated.revoked ? 'KEY_REVOKED' : newKey ? 'KEY_CHANGED' : 'KEY_UPDATED',
    actorEmail: req.session?.email || 'admin',
    targetType: 'KEY',
    targetId: updated.id,
    summary: `${updated.revoked ? 'Revoked' : newKey ? 'Changed secret for' : 'Updated'} access key "${updated.label}" (${updated.prefix}).`,
    ip: req.ip || null,
  });

  res.json({
    rawKey: newKey || undefined,
    key: formatAdminKeyDto(updated),
  });
});

app.delete('/api/admin/keys/:id', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const store = readStore();
  const target = store.keys.find((k) => k.id === req.params.id);
  const ok = deleteKeyRecord(req.params.id);
  if (!ok) {
    res.status(404).json({error: 'Access key not found.'});
    return;
  }
  appendAuditLog({
    action: 'KEY_DELETED',
    actorEmail: req.session?.email || 'admin',
    targetType: 'KEY',
    targetId: req.params.id,
    summary: `Permanently deleted access key "${target?.label || req.params.id}".`,
    ip: req.ip || null,
  });
  res.json({deleted: true});
});

// --- ADMIN USER PANEL PASSWORD & EXPIRATION MANAGEMENT ROUTES ---
app.get('/api/admin/passwords', requireAdminAuth, (_req, res) => {
  const store = readStore();
  const list = (store.accessPasswords || []).map(formatAdminPasswordDto);
  res.json({passwords: list, serverTime: new Date().toISOString()});
});

app.post('/api/admin/passwords', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const label = typeof req.body?.label === 'string' && req.body.label.trim()
    ? req.body.label.trim().slice(0, 64)
    : 'User Panel Access Password';
  const rawPasswordInput = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  const durationDays =
    req.body?.durationDays !== undefined && req.body?.durationDays !== null && req.body?.durationDays !== ''
      ? Number(req.body.durationDays)
      : null;
  const customExpiresAt =
    typeof req.body?.customExpiresAt === 'string' && req.body.customExpiresAt.trim()
      ? req.body.customExpiresAt.trim()
      : null;
  const neverExpires = req.body?.neverExpires === true;
  const replacePrevious = req.body?.replacePrevious === true;

  let rawPassword = rawPasswordInput;
  if (!rawPassword) {
    const p1 = crypto.randomBytes(2).toString('hex').toUpperCase();
    const p2 = crypto.randomBytes(3).toString('hex').toUpperCase();
    rawPassword = `RADRACO-${p1}-${p2}`;
  }
  if (rawPassword.length < 4 || rawPassword.length > 128) {
    res.status(400).json({error: 'Access password must be between 4 and 128 characters.'});
    return;
  }

  if (findMatchingAccessPassword(rawPassword) || findMatchingAccessKey(rawPassword)) {
    res.status(409).json({error: 'An identical access password or key already exists.'});
    return;
  }

  const nowMs = Date.now();
  let expiresAt: string | null = null;
  let storedDurationDays: number | null = null;

  if (!neverExpires) {
    if (customExpiresAt) {
      const parsedMs = Date.parse(customExpiresAt);
      if (!Number.isFinite(parsedMs) || parsedMs <= nowMs) {
        res.status(400).json({error: 'Custom expiration date must be a valid future timestamp.'});
        return;
      }
      expiresAt = new Date(parsedMs).toISOString();
      storedDurationDays = Math.ceil((parsedMs - nowMs) / (24 * 60 * 60 * 1000));
    } else if (durationDays !== null && Number.isFinite(durationDays) && durationDays > 0) {
      expiresAt = new Date(nowMs + durationDays * 24 * 60 * 60 * 1000).toISOString();
      storedDurationDays = durationDays;
    } else {
      // Default to 30 days if neither custom date nor neverExpires specified
      expiresAt = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString();
      storedDurationDays = 30;
    }
  }

  if (replacePrevious) {
    const store = readStore();
    const list = store.accessPasswords || [];
    store.accessPasswords = list.map((p) =>
      p.active && !p.revoked
        ? {...p, active: false, revoked: true, revokedAt: new Date(nowMs).toISOString()}
        : p,
    );
    writeStore(store);
  }

  const {hash, salt} = hashSecret(rawPassword);
  const record: UserAccessPasswordRecord = {
    id: crypto.randomUUID(),
    label,
    prefix: maskSecretPrefix(rawPassword),
    hash,
    salt,
    encryptedValue: encryptVaultSecret(rawPassword),
    active: true,
    revoked: false,
    revokedAt: null,
    createdAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
    expiresAt,
    durationDays: storedDurationDays,
    lastUsedAt: null,
    usageCount: 0,
    createdBy: req.session?.email || 'admin',
  };

  saveAccessPasswordRecord(record);

  appendAuditLog({
    action: 'PASSWORD_CREATED',
    actorEmail: req.session?.email || 'admin',
    targetType: 'PASSWORD',
    targetId: record.id,
    summary: `Created User Panel password "${record.label}" (${storedDurationDays ? `${storedDurationDays}d` : 'Unlimited'}).`,
    ip: req.ip || null,
  });

  res.status(201).json({
    rawPassword,
    password: formatAdminPasswordDto(record),
  });
});

app.post('/api/admin/passwords/:id/reveal', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const store = readStore();
  const record = (store.accessPasswords || []).find((p) => p.id === req.params.id);
  if (!record) {
    res.status(404).json({error: 'Access password not found.'});
    return;
  }
  const decrypted = decryptVaultSecret(record.encryptedValue);
  if (!decrypted) {
    res.status(422).json({
      error: 'Password cannot be decrypted with current server key. Set a replacement password to enable reveal.',
    });
    return;
  }
  appendAuditLog({
    action: 'PASSWORD_REVEALED',
    actorEmail: req.session?.email || 'admin',
    targetType: 'PASSWORD',
    targetId: record.id,
    summary: `Revealed User Panel password "${record.label}".`,
    ip: req.ip || null,
  });
  res.json({id: record.id, rawPassword: decrypted});
});

app.patch('/api/admin/passwords/:id', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  const label = typeof req.body?.label === 'string' && req.body.label.trim() ? req.body.label.trim().slice(0, 64) : undefined;
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
  const active = typeof req.body?.active === 'boolean' ? req.body.active : undefined;
  const revoke = req.body?.revoke === true ? true : req.body?.revoke === false ? false : undefined;
  const durationDays = req.body?.durationDays;
  const customExpiresAt = typeof req.body?.customExpiresAt === 'string' ? req.body.customExpiresAt.trim() : undefined;
  const neverExpires = req.body?.neverExpires === true;

  if (newPassword && (newPassword.length < 4 || newPassword.length > 128)) {
    res.status(400).json({error: 'Password must be between 4 and 128 characters.'});
    return;
  }

  let nextHashSalt: {hash: string; salt: string; encryptedValue: string; prefix: string} | null = null;
  if (newPassword) {
    const {hash, salt} = hashSecret(newPassword);
    nextHashSalt = {
      hash,
      salt,
      encryptedValue: encryptVaultSecret(newPassword),
      prefix: maskSecretPrefix(newPassword),
    };
  }

  const updated = updateAccessPasswordRecord(id, (rec) => {
    const nowMs = Date.now();
    let nextExpiresAt = rec.expiresAt;
    let nextDurationDays = rec.durationDays ?? null;

    if (neverExpires) {
      nextExpiresAt = null;
      nextDurationDays = null;
    } else if (customExpiresAt) {
      const parsedMs = Date.parse(customExpiresAt);
      if (Number.isFinite(parsedMs)) {
        nextExpiresAt = new Date(parsedMs).toISOString();
        nextDurationDays = Math.max(1, Math.ceil((parsedMs - nowMs) / (24 * 60 * 60 * 1000)));
      }
    } else if (typeof durationDays === 'number' && Number.isFinite(durationDays) && durationDays > 0) {
      nextExpiresAt = new Date(nowMs + durationDays * 24 * 60 * 60 * 1000).toISOString();
      nextDurationDays = durationDays;
    }

    const nextRevoked = revoke !== undefined ? revoke : rec.revoked;
    const nextActive = nextRevoked ? false : active !== undefined ? active : rec.active;

    return {
      ...rec,
      label: label ?? rec.label,
      hash: nextHashSalt ? nextHashSalt.hash : rec.hash,
      salt: nextHashSalt ? nextHashSalt.salt : rec.salt,
      encryptedValue: nextHashSalt ? nextHashSalt.encryptedValue : rec.encryptedValue,
      prefix: nextHashSalt ? nextHashSalt.prefix : rec.prefix,
      active: nextActive,
      revoked: nextRevoked,
      revokedAt: nextRevoked ? (rec.revokedAt || new Date().toISOString()) : null,
      expiresAt: nextExpiresAt,
      durationDays: nextDurationDays,
      updatedAt: new Date().toISOString(),
    };
  });

  if (!updated) {
    res.status(404).json({error: 'Access password not found.'});
    return;
  }

  appendAuditLog({
    action: updated.revoked ? 'PASSWORD_REVOKED' : newPassword ? 'PASSWORD_CHANGED' : 'PASSWORD_UPDATED',
    actorEmail: req.session?.email || 'admin',
    targetType: 'PASSWORD',
    targetId: updated.id,
    summary: `${updated.revoked ? 'Revoked' : newPassword ? 'Changed' : 'Updated'} User Panel password "${updated.label}".`,
    ip: req.ip || null,
  });

  res.json({
    rawPassword: newPassword || undefined,
    password: formatAdminPasswordDto(updated),
  });
});

app.delete('/api/admin/passwords/:id', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const store = readStore();
  const target = (store.accessPasswords || []).find((p) => p.id === req.params.id);
  const ok = deleteAccessPasswordRecord(req.params.id);
  if (!ok) {
    res.status(404).json({error: 'Access password not found.'});
    return;
  }
  appendAuditLog({
    action: 'PASSWORD_DELETED',
    actorEmail: req.session?.email || 'admin',
    targetType: 'PASSWORD',
    targetId: req.params.id,
    summary: `Deleted User Panel password "${target?.label || req.params.id}".`,
    ip: req.ip || null,
  });
  res.json({deleted: true});
});

// --- ADMIN USER MANAGEMENT ROUTES ---
app.get('/api/admin/users', requireAdminAuth, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';

  const store = readStore();
  const users = store.users || [];
  const keysById = new Map(store.keys.map((k) => [k.id, k]));
  const pwdsById = new Map((store.accessPasswords || []).map((p) => [p.id, p]));

  const signalCounts = new Map<string, number>();
  for (const sig of store.signals) {
    const owner = sig.userId || sig.email;
    if (owner) {
      signalCounts.set(owner, (signalCounts.get(owner) || 0) + 1);
    }
  }

  let mapped = users.map((u) => {
    const computedStatus = computeUserStatus(u);
    let keyStatus = 'NONE';
    let keyPrefix: string | null = null;
    let keyExpiresAt: string | null = u.accessExpiresAt;

    if (u.assignedKeyId) {
      if (u.assignedKeyId.startsWith(PASSWORD_KEY_PREFIX)) {
        const pwd = pwdsById.get(u.assignedKeyId.slice(PASSWORD_KEY_PREFIX.length));
        if (pwd) {
          keyStatus = computeCredentialStatus(pwd);
          keyPrefix = pwd.prefix;
          keyExpiresAt = pwd.expiresAt || keyExpiresAt;
        } else {
          keyStatus = 'REMOVED';
        }
      } else if (u.assignedKeyId === ENV_ACCESS_KEY_ID) {
        keyStatus = store.allowDefaultDemoKeys !== false ? 'SHARED_ENV' : 'DISABLED';
        keyPrefix = 'SHARED-KEY';
      } else {
        const keyRec = keysById.get(u.assignedKeyId);
        if (keyRec) {
          keyStatus = computeCredentialStatus(keyRec);
          keyPrefix = keyRec.prefix;
          keyExpiresAt = keyRec.expiresAt || keyExpiresAt;
        } else {
          keyStatus = 'REMOVED';
        }
      }
    }

    return {
      id: u.id,
      email: u.email,
      name: u.name,
      picture: u.picture || '',
      status: u.status,
      computedStatus,
      assignedKeyId: u.assignedKeyId,
      assignedKeyLabel: u.assignedKeyLabel || null,
      keyStatus,
      keyPrefix,
      accessExpiresAt: keyExpiresAt,
      remainingDays: computeRemainingDays(keyExpiresAt),
      registeredAt: u.registeredAt,
      lastLoginAt: u.lastLoginAt,
      lastActiveAt: u.lastActiveAt,
      signalCount: (signalCounts.get(u.id) || 0) + (u.email !== u.id ? signalCounts.get(u.email) || 0 : 0),
    };
  });

  if (q) {
    mapped = mapped.filter(
      (u) =>
        u.email.toLowerCase().includes(q) ||
        u.name.toLowerCase().includes(q) ||
        u.id.toLowerCase().includes(q),
    );
  }
  if (statusFilter && statusFilter !== 'ALL') {
    mapped = mapped.filter((u) => u.computedStatus === statusFilter);
  }

  res.json({users: mapped, serverTime: new Date().toISOString()});
});

app.get('/api/admin/users/:id', requireAdminAuth, (req, res) => {
  const store = readStore();
  const user = (store.users || []).find((u) => u.id === req.params.id);
  if (!user) {
    res.status(404).json({error: 'User account not found.'});
    return;
  }
  const signalCount = store.signals.filter((s) => s.userId === user.id || s.email === user.email).length;
  res.json({
    user: {
      ...user,
      computedStatus: computeUserStatus(user),
      remainingDays: computeRemainingDays(user.accessExpiresAt),
      signalCount,
    },
  });
});

app.patch('/api/admin/users/:id', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  const targetId = req.params.id;
  const nextStatusRaw = typeof req.body?.status === 'string' ? req.body.status.trim().toUpperCase() : undefined;
  const expiresInDays = req.body?.expiresInDays;
  const customExpiresAt = typeof req.body?.customExpiresAt === 'string' ? req.body.customExpiresAt.trim() : undefined;
  const assignKeyId = req.body?.assignKeyId !== undefined
    ? (typeof req.body.assignKeyId === 'string' ? req.body.assignKeyId.trim() || null : null)
    : undefined;

  if (
    nextStatusRaw &&
    nextStatusRaw !== 'ACTIVE' &&
    nextStatusRaw !== 'INACTIVE' &&
    nextStatusRaw !== 'SUSPENDED' &&
    nextStatusRaw !== 'REVOKED'
  ) {
    res.status(400).json({error: 'Invalid account status. Use ACTIVE, INACTIVE, SUSPENDED, or REVOKED.'});
    return;
  }

  const store = readStore();
  const prevUser = (store.users || []).find((u) => u.id === targetId || u.email.toLowerCase() === targetId.toLowerCase());
  const prevStatus = prevUser?.status;

  let assignedKeyRecord: AccessKeyRecord | undefined;
  if (assignKeyId) {
    assignedKeyRecord = store.keys.find((k) => k.id === assignKeyId);
    if (!assignedKeyRecord) {
      res.status(404).json({error: 'Selected access key not found.'});
      return;
    }
  }

  const updated = updateUserAccount(targetId, (u) => {
    let nextExpiresAt = u.accessExpiresAt;
    if (customExpiresAt === '') {
      nextExpiresAt = null;
    } else if (customExpiresAt) {
      const parsed = Date.parse(customExpiresAt);
      if (Number.isFinite(parsed)) nextExpiresAt = new Date(parsed).toISOString();
    } else if (expiresInDays === null) {
      nextExpiresAt = null;
    } else if (typeof expiresInDays === 'number' && Number.isFinite(expiresInDays) && expiresInDays > 0) {
      nextExpiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();
    }

    let nextKeyId = u.assignedKeyId;
    let nextKeyLabel = u.assignedKeyLabel ?? null;
    if (assignKeyId === null) {
      nextKeyId = null;
      nextKeyLabel = null;
    } else if (assignedKeyRecord) {
      nextKeyId = assignedKeyRecord.id;
      nextKeyLabel = assignedKeyRecord.label;
      if (assignedKeyRecord.expiresAt && !customExpiresAt && expiresInDays === undefined) {
        nextExpiresAt = assignedKeyRecord.expiresAt;
      }
    }

    return {
      ...u,
      status: (nextStatusRaw as UserAccountStatus) || u.status,
      assignedKeyId: nextKeyId,
      assignedKeyLabel: nextKeyLabel,
      accessExpiresAt: nextExpiresAt,
    };
  });

  if (!updated) {
    res.status(404).json({error: 'User account not found.'});
    return;
  }

  if (assignedKeyRecord) {
    updateKeyRecord(assignedKeyRecord.id, (k) => ({
      ...k,
      boundEmail: updated.email,
      assignedUserId: updated.id,
    }));
  }

  const actionName =
    nextStatusRaw === 'REVOKED'
      ? 'USER_REVOKED'
      : nextStatusRaw === 'SUSPENDED'
      ? 'USER_SUSPENDED'
      : nextStatusRaw === 'INACTIVE'
      ? 'USER_DEACTIVATED'
      : nextStatusRaw === 'ACTIVE' && prevStatus && prevStatus !== 'ACTIVE'
      ? 'USER_RESTORED'
      : 'USER_UPDATED';

  appendAuditLog({
    action: actionName,
    actorId: req.session?.keyId || 'admin-owner',
    actorEmail: req.session?.email || 'admin',
    targetType: 'USER',
    targetId: updated.id,
    summary: `Updated user ${updated.email} -> Status: ${computeUserStatus(updated)}${assignedKeyRecord ? `, Key: ${assignedKeyRecord.label}` : ''}.`,
    status: 'SUCCESS',
    ip: req.ip || null,
  });

  res.json({
    user: {
      ...updated,
      computedStatus: computeUserStatus(updated),
      remainingDays: computeRemainingDays(updated.accessExpiresAt),
    },
  });
});

app.get('/api/admin/audit-logs', requireAdminAuth, (_req, res) => {
  const store = readStore();
  res.json({logs: (store.auditLogs || []).slice(0, 150)});
});

// Market Status & Real-Market Symbols (QUANTEX LIVE primary -> Twelve Data fallback, Zero OTC)
app.get('/api/market/status', requireMemberAuth, marketLimiter, async (_req, res) => {
  const status = await getUnifiedMarketStatus();
  res.json(status);
});

app.get('/api/ai/status', requireMemberAuth, marketLimiter, async (req, res) => {
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const [openai, claude, groq] = await Promise.all([
    probeOpenAiConnection(refresh),
    probeClaudeConnection(refresh),
    probeGroqConnection(refresh),
  ]);
  const geminiConfigured = isGeminiConfigured();
  const cascade = getGeminiCascadeStatus();
  res.json({
    gemini: {
      configured: geminiConfigured,
      connected: geminiConfigured && cascade.cooldownsCount < cascade.totalModels,
      status: geminiConfigured ? (cascade.cooldownsCount < cascade.totalModels ? 'CONNECTED' : 'RATE_LIMITED') : 'KEY_MISSING',
      cascade,
    },
    openai,
    claude,
    groq,
  });
});

app.get('/api/ai/diagnostic', requireMemberAuth, aiLimiter, async (_req, res) => {
  const report = await runOpenAiConnectionDiagnostic();
  res.json(report);
});

app.post('/api/ai/diagnostic', requireMemberAuth, aiLimiter, async (_req, res) => {
  const report = await runOpenAiConnectionDiagnostic();
  res.json(report);
});

app.get('/api/market/symbols', requireMemberAuth, marketLimiter, async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const symbols = await resolveRealMarketSymbols(q);
  res.json({symbols});
});

// OTC routes disabled — Real Market feeds only
app.get('/api/market/otc/symbols', requireMemberAuth, marketLimiter, (_req, res) => {
  res.status(410).json({
    error: 'OTC market feeds are disabled. Real Market feeds only.',
    code: 'OTC_DISABLED',
  });
});

app.get('/api/market/otc/candles', requireMemberAuth, marketLimiter, (_req, res) => {
  res.status(410).json({
    error: 'OTC market feeds are disabled. Real Market feeds only.',
    code: 'OTC_DISABLED',
  });
});

// Batch Real Quotes for Live Market screen
app.get('/api/market/quotes', requireMemberAuth, marketLimiter, async (req, res) => {
  const rawList =
    typeof req.query.symbols === 'string'
      ? req.query.symbols
      : 'EUR/USD,GBP/USD,USD/JPY,XAU/USD,BTC/USD,ETH/USD';
  const requested = rawList
    .split(',')
    .map((s) => normalizeDerivSymbol(s) || s.trim().toUpperCase())
    .filter((s) => isSupportedMarketSymbol(s))
    .slice(0, 8);

  if (requested.length === 0) {
    res.status(400).json({error: 'No valid market symbols requested.'});
    return;
  }

  const payload = await fetchUnifiedLiveQuotes(requested);
  res.json(payload);
});

// Real & Deriv Synthetic Chart Analyzer OHLC Candles + Indicators
app.get('/api/market/candles', requireMemberAuth, marketLimiter, async (req, res) => {
  const rawSym = typeof req.query.symbol === 'string' ? req.query.symbol.trim() : 'EUR/USD';
  const symbol = normalizeDerivSymbol(rawSym) || rawSym.toUpperCase();
  const intervalRaw = typeof req.query.interval === 'string' ? req.query.interval.trim() : '5min';
  const liveRefresh = req.query.live === '1' || req.query.fresh === '1' || req.query.fresh === 'true';

  if (!isSupportedMarketSymbol(symbol)) {
    res.status(400).json({error: 'Invalid or unsupported market symbol.'});
    return;
  }
  if (!isAllowedTimeframe(intervalRaw)) {
    res.status(400).json({error: 'Unsupported candle timeframe.'});
    return;
  }

  const bundle = await fetchLiveMarketBundle(symbol, intervalRaw, {
    bypassCache: liveRefresh,
    includeQuantexSignal: false,
  });

  if (!bundle.ok) {
    res.status(503).json({
      error: bundle.reason || USER_DATA_UNAVAILABLE_MESSAGE,
      dataSourceLabel: bundle.dataSourceLabel,
      errorCode: bundle.errorCode,
      warningBn: 'সতর্কতা: বর্তমানে লাইভ মার্কেট ডেটা সাময়িকভাবে পাওয়া যাচ্ছে না। অনুগ্রহ করে আবার চেষ্টা করুন।',
    });
    return;
  }

  let liveQuote = null;
  try {
    const qRes = await fetchUnifiedLiveQuotes([symbol]);
    liveQuote = qRes.quotes[0]?.quote ?? null;
  } catch {
    liveQuote = null;
  }

  const metrics = computeTechnicalMetrics(bundle.candles, bundle.higherCandles, symbol);
  res.json({
    symbol: bundle.symbol,
    interval: bundle.timeframe,
    candles: bundle.candles,
    livePrice: bundle.livePrice,
    dataTimestamp: bundle.dataTimestamp,
    fetchedAt: new Date().toISOString(),
    dataSource: bundle.dataSource,
    dataSourceLabel: bundle.dataSourceLabel,
    verification: bundle.apiVerification,
    quote: liveQuote,
    metrics,
  });
});

type ChartProgressEvent = UnifiedAnalysisProgressEvent;

function parseRequiredAiProvider(raw: unknown): AiProviderId | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === 'gemini' ||
    normalized === 'chatgpt' ||
    normalized === 'mix' ||
    normalized === 'claude' ||
    normalized === 'groq'
  ) {
    return normalized as AiProviderId;
  }
  return null;
}

function parseOptionalMarketDataApi(raw: unknown): {
  provided: boolean;
  valid: boolean;
  value?: MarketDataApiMode;
} {
  if (raw === undefined || raw === null) {
    return {provided: false, valid: true};
  }
  if (typeof raw !== 'string') {
    return {provided: true, valid: false};
  }
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return {provided: false, valid: true};
  }
  if (normalized === 'quantex' || normalized === 'twelve_data' || normalized === 'mix') {
    return {provided: true, valid: true, value: normalized as MarketDataApiMode};
  }
  return {provided: true, valid: false};
}

export async function runRealChartAnalysisPipeline(params: {
  symbol: string;
  intervalRaw: AllowedTimeframe;
  expiry?: string;
  keyId: string;
  aiProvider: AiProviderId;
  marketDataApi?: MarketDataApiMode;
  maxDurationMs?: number;
  minReleaseMs?: number;
  enforceReleaseLock?: boolean;
  externalSignal?: AbortSignal;
  nowFn?: () => number;
  onProgress?: (ev: ChartProgressEvent) => void;
}) {
  const {
    symbol,
    intervalRaw,
    expiry,
    keyId,
    aiProvider,
    marketDataApi,
    maxDurationMs = DEEP_ANALYSIS_MAX_MS,
    minReleaseMs = STRICT_SIGNAL_RELEASE_MS,
    enforceReleaseLock = true,
    externalSignal,
    nowFn = () => Date.now(),
    onProgress,
  } = params;
  const aiProviderLabel =
    aiProvider === 'mix'
      ? 'GEMINI + CHATGPT MIX'
      : aiProvider === 'chatgpt'
      ? 'CHATGPT AI'
      : aiProvider === 'claude'
      ? 'CLAUDE AI'
      : aiProvider === 'groq'
      ? 'GROQ AI'
      : 'GEMINI AI';
  const aiDisplayName =
    aiProvider === 'mix'
      ? 'Gemini + ChatGPT Mix'
      : aiProvider === 'chatgpt'
      ? 'ChatGPT AI'
      : aiProvider === 'claude'
      ? 'Claude AI'
      : aiProvider === 'groq'
      ? 'Groq AI'
      : 'Gemini AI';

  const ctx = createAnalysisDeadlineContext({
    workflow: 'chart',
    maxDurationMs,
    minReleaseMs: enforceReleaseLock ? minReleaseMs : 0,
    externalSignal,
    nowFn,
  });

  try {
    // STAGE 1 — Market Data Validation (Real Market Only, Zero OTC)
    ctx.assertActive('Market Data Validation');
    ctx.emitStage(onProgress, {
      step: 1,
      progress: 14,
      label: 'MARKET DATA VALIDATION',
      detail: `Verifying live ${symbol} (${intervalRaw}) OHLC candles${
        marketDataApi === 'quantex'
          ? ' via QUANTEX API'
          : marketDataApi === 'twelve_data'
          ? ' via TWELVE DATA'
          : marketDataApi === 'mix'
          ? ' via QUANTEX + TWELVE DATA MIX'
          : ''
      }...`,
    });

    const bundle = await ctx.runWithDeadline(
      fetchLiveMarketBundle(symbol, intervalRaw, {
        bypassCache: Boolean(marketDataApi),
        includeQuantexSignal: marketDataApi !== 'twelve_data',
        includeMtf: true,
        marketDataApi,
      }),
      'Market Data Validation',
    );

    if (!bundle.ok) {
      ctx.markFailed('FAILED');
      ctx.emitStage(onProgress, {
        step: 7,
        progress: 100,
        label: 'DATA UNAVAILABLE',
        detail: bundle.reason || 'Live market providers unavailable — aborting chart analysis.',
        dataSourceLabel: bundle.dataSourceLabel,
      });
      const err = new Error(bundle.reason || USER_DATA_UNAVAILABLE_MESSAGE) as Error & {
        statusCode?: number;
        dataSourceLabel?: DataSourceBadge;
        warningBn?: string;
      };
      err.statusCode = 503;
      err.dataSourceLabel = bundle.dataSourceLabel;
      err.warningBn =
        'সতর্কতা: নির্বাচিত মার্কেট ডেটা API থেকে নির্ভরযোগ্য লাইভ ডেটা পাওয়া যায়নি। তাই কোনো সিগন্যাল তৈরি করা হয়নি।';
      throw err;
    }

    // STAGE 2 — Multi-Timeframe Analysis
    ctx.assertActive('Multi-Timeframe Analysis');
    ctx.emitStage(onProgress, {
      step: 2,
      progress: 28,
      label: 'MULTI-TIMEFRAME ANALYSIS',
      detail: `Evaluating M1 / M5 / M15 / H1 alignment for ${bundle.symbol}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    // STAGE 3 — Technical Indicator Analysis
    ctx.assertActive('Technical Indicator Analysis');
    ctx.emitStage(onProgress, {
      step: 3,
      progress: 42,
      label: 'TECHNICAL INDICATOR ANALYSIS',
      detail: `Computing EMA 9/21/50/200, RSI, MACD, ADX, StochRSI & BB on ${bundle.dataSourceLabel}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const metrics = computeTechnicalMetrics(bundle.candles, bundle.higherCandles, symbol);

    // STAGE 4 — Candlestick & Chart Pattern Analysis
    ctx.assertActive('Candlestick & Chart Patterns');
    ctx.emitStage(onProgress, {
      step: 4,
      progress: 56,
      label: 'CANDLESTICK & CHART PATTERNS',
      detail: `Evaluating candlestick price action, S/R levels & 50+ pattern modules...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const store = readStore();
    const tech = generateTechnicalSignal({
      symbol: bundle.symbol,
      timeframe: intervalRaw,
      requestedExpiry: expiry,
      candles: bundle.candles,
      higherCandles: bundle.higherCandles,
      mtfCandles: bundle.mtfCandles,
      livePrice: bundle.livePrice,
      dataTimestamp: bundle.dataTimestamp,
      dataSource: bundle.dataSource,
      dataSourceLabel: bundle.dataSourceLabel,
      marketDataApi: bundle.marketDataApi,
      mixMarketComparison: bundle.mixMarketComparison,
      apiVerification: bundle.apiVerification,
      sourceTelemetry: bundle.sourceTelemetry,
      providerCrossCheck: bundle.providerCrossCheck,
      historicalSignals: store.signals,
      precomputedMetrics: metrics,
      keyId,
    });

    // STAGE 5 — Market Condition Analysis
    ctx.assertActive('Market Condition Analysis');
    ctx.emitStage(onProgress, {
      step: 5,
      progress: 70,
      label: 'MARKET CONDITION ANALYSIS',
      detail: `Regime: ${tech.advancedAnalysis?.intelligence.marketRegime || metrics.trendStrength} · Volatility: ${metrics.volatilityLevel}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    // STAGE 6 — AI Deep Analysis
    const aiTimeoutMs = ctx.getAiTimeoutMs(2_000);
    let latestStage6Detail = `Running ${aiDisplayName} 7-step technical confluence on ${bundle.symbol}...`;
    let stage6Pct = 86;
    ctx.emitStage(onProgress, {
      step: 6,
      progress: stage6Pct,
      label: `${aiProviderLabel} DEEP ANALYSIS`,
      detail: latestStage6Detail,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const stage6StartedAt = nowFn();
    const stage6Heartbeat = setInterval(() => {
      if (ctx.isAborted() || ctx.isExpired()) return;
      stage6Pct = Math.min(93, stage6Pct + 1);
      const elapsedSec = Math.max(1, Math.round((nowFn() - stage6StartedAt) / 1000));
      ctx.emitStage(onProgress, {
        step: 6,
        progress: stage6Pct,
        label: `${aiProviderLabel} DEEP ANALYSIS`,
        detail: `${latestStage6Detail} (${elapsedSec}s)`,
        dataSourceLabel: bundle.dataSourceLabel,
      });
    }, 2_500);
    stage6Heartbeat.unref?.();

    let analysis: Awaited<ReturnType<typeof analyzeRealChartWithAI>>;
    try {
      analysis = await ctx.runWithDeadline(
        analyzeRealChartWithAI({
          symbol: bundle.symbol,
          timeframe: intervalRaw,
          candles: bundle.candles,
          metrics,
          technicalBias: tech.direction,
          advancedAnalysis: tech.advancedAnalysis,
          adaptiveConfidence: tech.adaptiveConfidence,
          candleConfirmation: tech.candleConfirmation,
          providerCrossCheck: bundle.providerCrossCheck,
          warnings: tech.warnings,
          expiryLabel: tech.expiryLabel,
          dataSourceLabel: bundle.dataSourceLabel,
          marketDataApi: bundle.marketDataApi,
          mixMarketComparison: bundle.mixMarketComparison,
          aiProvider,
          timeoutMs: aiTimeoutMs,
          signal: ctx.signal,
          onStatus: (detail) => {
            latestStage6Detail = detail;
            stage6Pct = Math.min(93, stage6Pct + 1);
            ctx.emitStage(onProgress, {
              step: 6,
              progress: stage6Pct,
              label: `${aiProviderLabel} DEEP ANALYSIS`,
              detail,
              dataSourceLabel: bundle.dataSourceLabel,
            });
          },
        }),
        `${aiDisplayName} Chart Analysis`,
      );
    } finally {
      clearInterval(stage6Heartbeat);
    }

    // STAGE 7 — Final Signal Validation & Stage 7 Recheck Engine
    ctx.assertActive('Final Signal Validation');
    ctx.emitStage(onProgress, {
      step: 7,
      progress: 96,
      label: 'FINAL SIGNAL VALIDATION',
      detail: `Running Stage 7 Recheck Engine & timing synchronization for ${bundle.symbol}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const aiConflicted =
      aiProvider !== 'mix' &&
      (analysis.bias === 'CALL' || analysis.bias === 'PUT') &&
      (tech.direction === 'CALL' || tech.direction === 'PUT') &&
      analysis.bias !== tech.direction;

    const candidateDirection =
      analysis.bias === 'CALL' || analysis.bias === 'PUT' || aiProvider === 'mix'
        ? analysis.bias
        : tech.direction;

    let calibratedChartConfidence = tech.confidence;
    if (typeof analysis.confidence === 'number' && Number.isFinite(analysis.confidence) && analysis.confidence > 0) {
      calibratedChartConfidence =
        analysis.confidence < calibratedChartConfidence
          ? Math.round((calibratedChartConfidence + analysis.confidence) / 2)
          : calibratedChartConfidence;
    }
    if (aiConflicted) {
      calibratedChartConfidence = Math.max(38, Math.min(54, calibratedChartConfidence - 8));
    }

    const syncedTech = resynchronizeSignalSchedule(
      {...tech, direction: candidateDirection, confidence: calibratedChartConfidence},
      bundle.candles,
      nowFn(),
    );
    const recheck = runFinalSignalRecheckEngine({
      symbol: bundle.symbol,
      timeframe: intervalRaw,
      direction: syncedTech.direction,
      entryPrice: syncedTech.entryPrice,
      confidence: syncedTech.confidence,
      candles: bundle.candles,
      dataSource: bundle.dataSource,
      apiVerification: bundle.apiVerification,
      providerCrossCheck: bundle.providerCrossCheck,
      metrics: syncedTech.metrics,
      advancedAnalysis: syncedTech.advancedAnalysis,
      aiProvider,
      aiStatus: analysis.aiStatus || 'VERIFIED',
      mixAnalysis: analysis.mixAnalysis,
      mixMarketComparison: bundle.mixMarketComparison,
      entryTime: syncedTech.entryTime,
      expiresAt: syncedTech.expiresAt,
    });

    const providerPrefix =
      bundle.dataSourceLabel === 'QUANTEX + TWELVE DATA MIX'
        ? 'QUANTEX + TWELVE DATA MIX'
        : bundle.dataSource === 'DERIV'
        ? 'Deriv Synthetic 24/7'
        : bundle.dataSource === 'QUANTEX'
        ? 'QUANTEX'
        : bundle.dataSource === 'BINANCE'
        ? 'Binance Spot'
        : 'Twelve Data';

    const finalDir = recheck.finalDirection;
    const finalConf = recheck.adjustedConfidence;

    const resolvedChartWarningBn =
      analysis.warningBn && /[\u0980-\u09FF]/.test(analysis.warningBn)
        ? analysis.warningBn
        : aiConflicted || finalConf <= 54
        ? 'সতর্কতা: মার্কেট ও ইন্ডিকেটরে অসঙ্গতি থাকায় কনফিডেন্স কমানো হয়েছে — সাবধানে ট্রেড করুন।'
        : syncedTech.warningBn;

    const candidateChartSignal: GeneratedSignalRecord = {
      id: crypto.randomUUID(),
      symbol: bundle.symbol,
      marketLogoId: getMarketLogoMeta(bundle.symbol).logoId,
      timeframe: intervalRaw,
      direction: finalDir,
      entryPrice: syncedTech.entryPrice,
      entryTime: syncedTech.entryTime,
      entryTimeBDT: syncedTech.entryTimeBDT,
      expiresAtBDT: syncedTech.expiresAtBDT,
      confidence: finalConf,
      trendDirection: syncedTech.trendDirection,
      reasons: [...recheck.recheckNotes.slice(0, 1), ...syncedTech.reasons].slice(0, 6),
      aiSummary: analysis.summary,
      indicatorsSummary: syncedTech.indicatorsSummary,
      warningBn: resolvedChartWarningBn,
      warnings: syncedTech.warnings,
      poorMarketCondition: finalDir === 'NO TRADE' || syncedTech.poorMarketCondition || finalConf < 58,
      dataSource: bundle.dataSource,
      dataSourceLabel: bundle.dataSourceLabel,
      marketDataApi: bundle.marketDataApi,
      mixMarketComparison: bundle.mixMarketComparison,
      providerCrossCheck: bundle.providerCrossCheck,
      analysisSource: `${providerPrefix} + ${aiProviderLabel} + Technical Engine`,
      strategyUsed: syncedTech.strategyUsed,
      strategyLabel: syncedTech.strategyLabel,
      adaptiveConfidence: syncedTech.adaptiveConfidence,
      candleConfirmation: syncedTech.candleConfirmation,
      confirmationTimestamp: syncedTech.candleConfirmation?.confirmedAt ?? null,
      geminiStatus: aiProvider === 'gemini' || aiProvider === 'mix' ? 'VERIFIED' : 'SKIPPED',
      geminiMessage:
        aiProvider === 'gemini' || aiProvider === 'mix'
          ? analysis.aiMessage || 'Gemini AI aligned with live backend OHLC evaluation.'
          : `${aiDisplayName} selected for this chart analysis.`,
      aiProvider,
      aiProviderLabel,
      aiStatus: analysis.aiStatus || 'VERIFIED',
      aiMessage: analysis.aiMessage || `${aiDisplayName} aligned with live backend OHLC evaluation.`,
      aiModelUsed: analysis.aiModelUsed ?? null,
      mixAnalysis: analysis.mixAnalysis,
      dataTimestamp: bundle.dataTimestamp,
      createdAt: syncedTech.createdAt,
      expiresAt: syncedTech.expiresAt,
      expiryDurationMs: syncedTech.expiryDurationMs,
      expiryLabel: syncedTech.expiryLabel,
      signalStatus:
        finalDir === 'CALL' || finalDir === 'PUT'
          ? 'VERIFIED LIVE DATA'
          : 'NO SETUP CONFIRMED',
      apiStatus: syncedTech.apiStatus,
      apiVerification: bundle.apiVerification,
      sourceTelemetry: bundle.sourceTelemetry,
      outcome: (finalDir === 'CALL' || finalDir === 'PUT') && syncedTech.entryPrice > 0 ? 'PENDING' : 'NO DATA',
      resultType: (finalDir === 'CALL' || finalDir === 'PUT') && syncedTech.entryPrice > 0 ? 'PENDING' : 'NO_DATA',
      verificationStatus: (finalDir === 'CALL' || finalDir === 'PUT') && syncedTech.entryPrice > 0 ? 'PENDING' : 'NO_DATA',
      verificationLabel:
        (finalDir === 'CALL' || finalDir === 'PUT') && syncedTech.entryPrice > 0 ? 'Pending Expiry' : 'Data Unavailable',
      keyId,
      metrics: syncedTech.metrics,
      recentCandles: bundle.candles.slice(-28),
    };

    // Enforce strict 60-second server release lock before saving or releasing signal
    if (enforceReleaseLock) {
      ctx.markAnalysisCompleted();
      await ctx.awaitReleaseWindow({
        onProgress,
        dataSourceLabel: bundle.dataSourceLabel,
        pairLabel: bundle.symbol,
      });
    } else {
      ctx.markAnalysisCompleted();
    }

    const releaseNowMs = nowFn();
    const resyncedSignal =
      candidateChartSignal.direction === 'NO TRADE'
        ? {...candidateChartSignal, createdAt: new Date(releaseNowMs).toISOString()}
        : {
            ...resynchronizeSignalSchedule(candidateChartSignal, bundle.candles, releaseNowMs),
            createdAt: new Date(releaseNowMs).toISOString(),
          };

    if ((resyncedSignal.direction === 'CALL' || resyncedSignal.direction === 'PUT') && resyncedSignal.entryPrice > 0 && recheck.approved) {
      saveSignalRecord(resyncedSignal);
    }

    ctx.emitStage(onProgress, {
      step: 7,
      progress: 100,
      label: 'FINAL SIGNAL VALIDATED',
      detail: `${bundle.symbol} (${intervalRaw}) -> ${resyncedSignal.direction} (${resyncedSignal.confidence}%)`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    return {
      requestId: ctx.requestId,
      symbol: bundle.symbol,
      interval: intervalRaw,
      latestPrice: bundle.livePrice,
      dataTimestamp: bundle.dataTimestamp,
      dataSource: bundle.dataSource,
      dataSourceLabel: bundle.dataSourceLabel,
      marketDataApi: bundle.marketDataApi,
      mixMarketComparison: bundle.mixMarketComparison,
      candles: bundle.candles,
      verification: bundle.apiVerification,
      metrics,
      signal: resyncedSignal,
      analysis,
    };
  } catch (err) {
    ctx.markFailed(
      err instanceof AnalysisTimeoutError
        ? 'TIMED_OUT'
        : err instanceof AnalysisCancelledError
        ? 'CANCELLED'
        : 'FAILED',
    );
    if (err instanceof AnalysisTimeoutError) {
      ctx.emitStage(onProgress, {
        step: 7,
        progress: 100,
        label: 'DATA UNAVAILABLE',
        detail: err.message,
        dataSourceLabel: 'DATA UNAVAILABLE',
      });
    }
    throw err;
  } finally {
    ctx.dispose();
  }
}

// AI Chart Analysis — Streaming NDJSON Progress (Unified 7-stage 60s Chart Analyzer)
app.post('/api/market/analyze-chart-stream', requireMemberAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
  const intervalRaw = typeof req.body?.interval === 'string' ? req.body.interval.trim() : '5min';
  const expiryRaw = typeof req.body?.expiry === 'string' ? req.body.expiry.trim() : undefined;
  const aiProvider = parseRequiredAiProvider(req.body?.aiProvider);
  const parsedMarketDataApi = parseOptionalMarketDataApi(req.body?.marketDataApi);

  if (!aiProvider) {
    res.status(400).json({error: 'Please select an AI provider before analyzing chart.'});
    return;
  }
  if (!parsedMarketDataApi.valid) {
    res.status(400).json({
      error: 'Invalid Market Data API selection. Choose QUANTEX API, TWELVE DATA, or QUANTEX + TWELVE DATA MIX.',
    });
    return;
  }
  const marketDataApi = parsedMarketDataApi.value;

  if (!isSupportedMarketSymbol(symbol) || !isAllowedTimeframe(intervalRaw)) {
    res.status(400).json({error: 'Valid market symbol and timeframe are required.'});
    return;
  }

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientClosed = false;
  const emitLine = (payload: unknown) => {
    if (clientClosed || res.writableEnded || res.destroyed) return;
    try {
      res.write(`${JSON.stringify(payload)}\n`);
    } catch {
      clientClosed = true;
    }
  };

  const lockKey = `${req.session?.keyId || 'member'}:${symbol}:${intervalRaw}:${expiryRaw || 'auto'}:${aiProvider}:${marketDataApi || 'auto'}`;
  const existingLock = activeChartLocks.get(lockKey);
  if (existingLock && !existingLock.abortController.signal.aborted) {
    existingLock.subscribers += 1;
    const listener = (ev: UnifiedAnalysisProgressEvent) => emitLine(ev);
    existingLock.listeners.add(listener);
    if (existingLock.latestEvent) {
      const now = Date.now();
      emitLine({
        ...existingLock.latestEvent,
        startedAt: existingLock.startedAt,
        deadlineAt: existingLock.releaseAt,
        remainingMs: Math.max(0, existingLock.releaseAt - now),
        serverNow: now,
      });
    }
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        existingLock.listeners.delete(listener);
        existingLock.subscribers = Math.max(0, existingLock.subscribers - 1);
        if (existingLock.subscribers <= 0) {
          existingLock.abortController.abort();
          if (activeChartLocks.get(lockKey) === existingLock) {
            activeChartLocks.delete(lockKey);
          }
        }
      }
    });
    try {
      const existing = await existingLock.promise;
      emitLine({type: 'result', ...(existing as Record<string, unknown>)});
    } catch (err) {
      if (err instanceof AnalysisCancelledError) {
        // Subscriber aborted
      } else if (err instanceof AiProviderExecutionError) {
        emitLine({type: 'error', error: err.message, warningBn: err.warningBn, provider: err.provider, status: err.status});
      } else if (err instanceof AnalysisTimeoutError) {
        emitLine({type: 'error', error: err.message, warningBn: err.warningBn, code: err.code});
      } else {
        const typed = err as Error & {statusCode?: number; warningBn?: string};
        emitLine({
          type: 'error',
          error:
            typed.statusCode === 503 && typed.message
              ? typed.message
              : USER_DATA_UNAVAILABLE_MESSAGE,
          warningBn:
            typed.warningBn ||
            'সতর্কতা: বর্তমানে লাইভ মার্কেট ডেটা সাময়িকভাবে পাওয়া যাচ্ছে না। অনুগ্রহ করে আবার চেষ্টা করুন।',
        });
      }
    } finally {
      existingLock.listeners.delete(listener);
      existingLock.subscribers = Math.max(0, existingLock.subscribers - 1);
      if (!res.writableEnded) res.end();
    }
    return;
  }

  const startedAt = Date.now();
  const reqAbort = new AbortController();
  const lockEntry: ActiveAnalysisLock<unknown> = {
    promise: Promise.resolve(),
    startedAt,
    releaseAt: startedAt + STRICT_SIGNAL_RELEASE_MS,
    abortController: reqAbort,
    subscribers: 1,
    listeners: new Set([(ev) => emitLine(ev)]),
    latestEvent: null,
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      lockEntry.subscribers = Math.max(0, lockEntry.subscribers - 1);
      if (lockEntry.subscribers <= 0) {
        reqAbort.abort();
        if (activeChartLocks.get(lockKey) === lockEntry) {
          activeChartLocks.delete(lockKey);
        }
      }
    }
  });

  const job = runRealChartAnalysisPipeline({
    symbol,
    intervalRaw,
    expiry: expiryRaw,
    keyId: req.session?.keyId || 'member',
    aiProvider,
    marketDataApi,
    externalSignal: reqAbort.signal,
    onProgress: (ev) => broadcastProgress(lockEntry, ev),
  });
  lockEntry.promise = job;
  activeChartLocks.set(lockKey, lockEntry);

  try {
    const result = await job;
    emitLine({type: 'result', ...result});
  } catch (err) {
    if (err instanceof AnalysisCancelledError) {
      // Client disconnected cleanly
    } else if (err instanceof AnalysisTimeoutError) {
      emitLine({
        type: 'error',
        error: err.message,
        warningBn: err.warningBn,
        code: err.code,
      });
    } else if (err instanceof AiProviderExecutionError) {
      console.info(`[ChartAnalyzer] Returned ${err.provider} provider notice to client (HTTP ${err.statusCode}).`);
      emitLine({
        type: 'error',
        error: err.message,
        warningBn: err.warningBn,
        provider: err.provider,
        status: err.status,
      });
    } else {
      const typed = err as Error & {statusCode?: number; warningBn?: string};
      console.error('[ChartAnalyzer] Stream route error:', typed instanceof Error ? typed.message : typed);
      emitLine({
        type: 'error',
        error:
          typed.statusCode === 503 && typed.message
            ? typed.message
            : USER_DATA_UNAVAILABLE_MESSAGE,
        warningBn: typed.warningBn || 'সতর্কতা: বর্তমানে লাইভ মার্কেট ডেটা সাময়িকভাবে পাওয়া যাচ্ছে না। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
    }
  } finally {
    if (activeChartLocks.get(lockKey) === lockEntry) {
      activeChartLocks.delete(lockKey);
    }
    lockEntry.listeners.clear();
    if (!res.writableEnded) res.end();
  }
});

// AI Chart Analysis + Calibrated Technical Signal on Real Market OHLC
app.post('/api/market/analyze-chart', requireMemberAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  const symbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim().toUpperCase() : '';
  const intervalRaw = typeof req.body?.interval === 'string' ? req.body.interval.trim() : '5min';
  const expiryRaw = typeof req.body?.expiry === 'string' ? req.body.expiry.trim() : undefined;
  const aiProvider = parseRequiredAiProvider(req.body?.aiProvider);
  const parsedMarketDataApi = parseOptionalMarketDataApi(req.body?.marketDataApi);

  if (!aiProvider) {
    res.status(400).json({error: 'Please select an AI provider before analyzing chart.'});
    return;
  }
  if (!parsedMarketDataApi.valid) {
    res.status(400).json({
      error: 'Invalid Market Data API selection. Choose QUANTEX API, TWELVE DATA, or QUANTEX + TWELVE DATA MIX.',
    });
    return;
  }
  const marketDataApi = parsedMarketDataApi.value;

  if (!isSupportedMarketSymbol(symbol) || !isAllowedTimeframe(intervalRaw)) {
    res.status(400).json({error: 'Valid market symbol and timeframe are required.'});
    return;
  }

  const reqAbort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) reqAbort.abort();
  });

  try {
    const result = await runRealChartAnalysisPipeline({
      symbol,
      intervalRaw,
      expiry: expiryRaw,
      keyId: req.session?.keyId || 'member',
      aiProvider,
      marketDataApi,
      externalSignal: reqAbort.signal,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof AnalysisCancelledError) {
      return;
    }
    if (err instanceof AnalysisTimeoutError) {
      res.status(504).json({
        error: err.message,
        warningBn: err.warningBn,
        code: err.code,
      });
      return;
    }
    if (err instanceof AiProviderExecutionError) {
      console.info(`[ChartAnalyzer] Returned ${err.provider} provider notice (HTTP ${err.statusCode}).`);
      res.status(err.statusCode).json({
        error: err.message,
        warningBn: err.warningBn,
        provider: err.provider,
        status: err.status,
      });
      return;
    }
    const typed = err as Error & {statusCode?: number; dataSourceLabel?: DataSourceBadge; warningBn?: string};
    console.error('[ChartAnalyzer] Route error:', typed instanceof Error ? typed.message : typed);
    if (typed.statusCode === 503) {
      res.status(503).json({
        error: typed.message || USER_DATA_UNAVAILABLE_MESSAGE,
        dataSourceLabel: typed.dataSourceLabel,
        warningBn: typed.warningBn,
      });
      return;
    }
    res.status(500).json({error: USER_DATA_UNAVAILABLE_MESSAGE});
  }
});

// Future Signal Generator — Streaming NDJSON Progress (Unified 7-stage 60s orchestrator)
app.post('/api/signals/generate-stream', requireMemberAuth, marketLimiter, async (req: AuthenticatedRequest, res) => {
  const intervalRaw = typeof req.body?.timeframe === 'string' ? req.body.timeframe.trim() : '5min';
  const expiryRaw = typeof req.body?.expiry === 'string' ? req.body.expiry.trim() : undefined;
  const marketType: MarketType = 'REAL';
  const aiProvider = parseRequiredAiProvider(req.body?.aiProvider);
  const parsedMarketDataApi = parseOptionalMarketDataApi(req.body?.marketDataApi);
  if (!aiProvider) {
    res.status(400).json({error: 'Please select an AI provider before generating signal.'});
    return;
  }
  if (!parsedMarketDataApi.valid) {
    res.status(400).json({
      error: 'Invalid Market Data API selection. Choose QUANTEX API, TWELVE DATA, or QUANTEX + TWELVE DATA MIX.',
    });
    return;
  }
  const marketDataApi = parsedMarketDataApi.value;

  if (req.body?.marketType === 'OTC') {
    res.status(400).json({
      error: 'Only real-market symbols are supported. OTC markets are disabled.',
      warningBn: 'সতর্কতা: শুধুমাত্র আসল মার্কেট পেয়ার অনুমোদিত।',
    });
    return;
  }

  const rawSymbols: string[] = Array.isArray(req.body?.symbols)
    ? req.body.symbols
        .map((s: unknown) => {
          if (typeof s !== 'string') return '';
          const t = s.trim();
          return normalizeDerivSymbol(t) || t.toUpperCase();
        })
        .filter(Boolean)
    : [
        (() => {
          const t = typeof req.body?.symbol === 'string' ? req.body.symbol.trim() : 'EUR/USD';
          return normalizeDerivSymbol(t) || t.toUpperCase();
        })(),
      ];

  const uniqueSymbols = Array.from(new Set(rawSymbols)).slice(0, 4);
  if (uniqueSymbols.length === 0 || uniqueSymbols.some((s) => !isSupportedMarketSymbol(s))) {
    res.status(400).json({
      error: 'Only verified real-market or Deriv 24/7 synthetic symbols are allowed.',
      warningBn: 'সতর্কতা: শুধুমাত্র রিয়েল মার্কেট বা Deriv 24/7 সিন্থেটিক ইনডেক্স অনুমোদিত।',
    });
    return;
  }
  if (!isAllowedTimeframe(intervalRaw)) {
    res.status(400).json({error: 'Invalid timeframe selected.'});
    return;
  }

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientClosed = false;
  const emitLine = (payload: unknown) => {
    if (clientClosed || res.writableEnded || res.destroyed) return;
    try {
      res.write(`${JSON.stringify(payload)}\n`);
    } catch {
      clientClosed = true;
    }
  };

  const lockKey = `${req.session?.keyId || 'member'}:${marketType}:${uniqueSymbols.join(',')}:${intervalRaw}:${expiryRaw || 'auto'}:${aiProvider}:${marketDataApi || 'auto'}`;
  const existingLock = activeSignalLocks.get(lockKey) as
    | ActiveAnalysisLock<{signal: GeneratedSignalRecord; signals: GeneratedSignalRecord[]; requestId: string}>
    | undefined;

  if (existingLock) {
    existingLock.subscribers += 1;
    const listener = (ev: UnifiedAnalysisProgressEvent) => emitLine(ev);
    existingLock.listeners.add(listener);
    const joinNow = Date.now();
    emitLine(
      existingLock.latestEvent
        ? {
            ...existingLock.latestEvent,
            startedAt: existingLock.startedAt,
            deadlineAt: existingLock.releaseAt,
            remainingMs: Math.max(0, existingLock.releaseAt - joinNow),
            serverNow: joinNow,
          }
        : {
            type: 'progress',
            step: 2,
            totalSteps: 7,
            progress: 28,
            stage: 'STAGE_2',
            label: 'JOINING ACTIVE MARKET SCAN',
            detail: 'Synchronizing with in-progress deep market scan...',
            startedAt: existingLock.startedAt,
            deadlineAt: existingLock.releaseAt,
            remainingMs: Math.max(0, existingLock.releaseAt - joinNow),
            serverNow: joinNow,
          },
    );
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        existingLock.listeners.delete(listener);
        existingLock.subscribers = Math.max(0, existingLock.subscribers - 1);
        if (existingLock.subscribers <= 0) {
          existingLock.abortController.abort();
        }
      }
    });
    try {
      const existingResult = await existingLock.promise;
      emitLine({type: 'result', ...existingResult});
    } catch (err) {
      if (err instanceof AnalysisCancelledError) {
        // Subscriber aborted
      } else if (err instanceof AnalysisTimeoutError) {
        emitLine({
          type: 'error',
          error: err.message,
          warningBn: err.warningBn,
          code: err.code,
        });
      } else if (err instanceof AiProviderExecutionError) {
        emitLine({
          type: 'error',
          error: err.message,
          warningBn: err.warningBn,
          provider: err.provider,
          status: err.status,
        });
      } else {
        const errMsg = err instanceof Error ? err.message : undefined;
        const fallbackSignals = uniqueSymbols.map((sym) =>
          createUnavailableSignal({
            symbol: sym,
            timeframe: intervalRaw,
            requestedExpiry: expiryRaw,
            keyId: req.session?.keyId || 'member',
            marketType,
            reason: errMsg,
          }),
        );
        emitLine({type: 'result', signal: fallbackSignals[0], signals: fallbackSignals});
      }
    } finally {
      existingLock.listeners.delete(listener);
      existingLock.subscribers = Math.max(0, existingLock.subscribers - 1);
      if (!res.writableEnded) res.end();
    }
    return;
  }

  const startedAt = Date.now();
  const reqAbort = new AbortController();
  const lockEntry: ActiveAnalysisLock<{signal: GeneratedSignalRecord; signals: GeneratedSignalRecord[]; requestId: string}> = {
    promise: Promise.resolve({} as {signal: GeneratedSignalRecord; signals: GeneratedSignalRecord[]; requestId: string}),
    startedAt,
    releaseAt: startedAt + STRICT_SIGNAL_RELEASE_MS,
    abortController: reqAbort,
    subscribers: 1,
    listeners: new Set([(ev) => emitLine(ev)]),
    latestEvent: null,
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      lockEntry.subscribers = Math.max(0, lockEntry.subscribers - 1);
      if (lockEntry.subscribers <= 0) {
        reqAbort.abort();
      }
    }
  });

  const job = executeSignalBatchWithDeadline({
    uniqueSymbols,
    marketType,
    timeframe: intervalRaw,
    expiry: expiryRaw,
    keyId: req.session?.keyId || 'member',
    aiProvider,
    marketDataApi,
    externalSignal: reqAbort.signal,
    onProgress: (ev) => broadcastProgress(lockEntry, ev),
  });

  lockEntry.promise = job;
  activeSignalLocks.set(lockKey, lockEntry);
  try {
    const result = await job;
    console.info(
      `[SignalGenerator] Completed ${result.signals.length} signal(s): ${result.signals
        .map((s) => `${s.symbol}=${s.direction}[${s.dataSourceLabel}|${s.aiProviderLabel || s.geminiStatus}](${s.confidence}%)`)
        .join(', ')}`,
    );
    emitLine({type: 'result', ...result});
  } catch (err) {
    if (err instanceof AnalysisCancelledError) {
      // Client disconnected cleanly
    } else if (err instanceof AnalysisTimeoutError) {
      emitLine({
        type: 'error',
        error: err.message,
        warningBn: err.warningBn,
        code: err.code,
      });
    } else if (err instanceof AiProviderExecutionError) {
      console.info(`[SignalGenerator] Returned ${err.provider} provider notice to client (HTTP ${err.statusCode}).`);
      emitLine({
        type: 'error',
        error: err.message,
        warningBn: err.warningBn,
        provider: err.provider,
        status: err.status,
      });
    } else {
      const errMsg = err instanceof Error ? err.message : undefined;
      console.error('[SignalGenerator] Unexpected stream error:', errMsg || err);
      const fallbackSignals = uniqueSymbols.map((sym) =>
        createUnavailableSignal({
          symbol: sym,
          timeframe: intervalRaw,
          requestedExpiry: expiryRaw,
          keyId: req.session?.keyId || 'member',
          marketType,
          reason: errMsg,
        }),
      );
      emitLine({type: 'result', signal: fallbackSignals[0], signals: fallbackSignals});
    }
  } finally {
    activeSignalLocks.delete(lockKey);
    lockEntry.listeners.clear();
    if (!res.writableEnded) res.end();
  }
});

// Future Signal Generator — Standard JSON endpoint (shares exact deduplication & 60s deadline guarantees)
app.post('/api/signals/generate', requireMemberAuth, marketLimiter, async (req: AuthenticatedRequest, res) => {
  const intervalRaw = typeof req.body?.timeframe === 'string' ? req.body.timeframe.trim() : '5min';
  const expiryRaw = typeof req.body?.expiry === 'string' ? req.body.expiry.trim() : undefined;
  const marketType: MarketType = 'REAL';
  const aiProvider = parseRequiredAiProvider(req.body?.aiProvider);
  const parsedMarketDataApi = parseOptionalMarketDataApi(req.body?.marketDataApi);
  if (!aiProvider) {
    res.status(400).json({error: 'Please select an AI provider before generating signal.'});
    return;
  }
  if (!parsedMarketDataApi.valid) {
    res.status(400).json({
      error: 'Invalid Market Data API selection. Choose QUANTEX API, TWELVE DATA, or QUANTEX + TWELVE DATA MIX.',
    });
    return;
  }
  const marketDataApi = parsedMarketDataApi.value;

  if (req.body?.marketType === 'OTC') {
    res.status(400).json({
      error: 'Only real-market symbols are supported. OTC markets are disabled.',
      warningBn: 'সতর্কতা: শুধুমাত্র আসল মার্কেট পেয়ার অনুমোদিত।',
    });
    return;
  }

  const rawSymbols: string[] = Array.isArray(req.body?.symbols)
    ? req.body.symbols
        .map((s: unknown) => {
          if (typeof s !== 'string') return '';
          const t = s.trim();
          return normalizeDerivSymbol(t) || t.toUpperCase();
        })
        .filter(Boolean)
    : [
        (() => {
          const t = typeof req.body?.symbol === 'string' ? req.body.symbol.trim() : 'EUR/USD';
          return normalizeDerivSymbol(t) || t.toUpperCase();
        })(),
      ];

  const uniqueSymbols = Array.from(new Set(rawSymbols)).slice(0, 4);
  if (uniqueSymbols.length === 0 || uniqueSymbols.some((s) => !isSupportedMarketSymbol(s))) {
    res.status(400).json({
      error: 'Only verified real-market or Deriv 24/7 synthetic symbols are allowed.',
      warningBn: 'সতর্কতা: শুধুমাত্র রিয়েল মার্কেট বা Deriv 24/7 সিন্থেটিক ইনডেক্স অনুমোদিত।',
    });
    return;
  }
  if (!isAllowedTimeframe(intervalRaw)) {
    res.status(400).json({error: 'Invalid timeframe selected.'});
    return;
  }

  const lockKey = `${req.session?.keyId || 'member'}:${marketType}:${uniqueSymbols.join(',')}:${intervalRaw}:${expiryRaw || 'auto'}:${aiProvider}:${marketDataApi || 'auto'}`;
  const existingLock = activeSignalLocks.get(lockKey);
  if (existingLock) {
    existingLock.subscribers += 1;
    res.on('close', () => {
      if (!res.writableEnded) {
        existingLock.subscribers = Math.max(0, existingLock.subscribers - 1);
        if (existingLock.subscribers <= 0) {
          existingLock.abortController.abort();
        }
      }
    });
    try {
      const existing = await existingLock.promise;
      res.json(existing);
      return;
    } catch (err) {
      if (err instanceof AnalysisCancelledError) {
        return;
      }
      if (err instanceof AnalysisTimeoutError) {
        res.status(504).json({error: err.message, warningBn: err.warningBn, code: err.code});
        return;
      }
      if (err instanceof AiProviderExecutionError) {
        res.status(err.statusCode).json({
          error: err.message,
          warningBn: err.warningBn,
          provider: err.provider,
          status: err.status,
        });
        return;
      }
    } finally {
      existingLock.subscribers = Math.max(0, existingLock.subscribers - 1);
    }
  }

  const startedAt = Date.now();
  const reqAbort = new AbortController();
  const lockEntry: ActiveAnalysisLock<unknown> = {
    promise: Promise.resolve(),
    startedAt,
    releaseAt: startedAt + STRICT_SIGNAL_RELEASE_MS,
    abortController: reqAbort,
    subscribers: 1,
    listeners: new Set(),
    latestEvent: null,
  };
  res.on('close', () => {
    if (!res.writableEnded) {
      lockEntry.subscribers = Math.max(0, lockEntry.subscribers - 1);
      if (lockEntry.subscribers <= 0) {
        reqAbort.abort();
      }
    }
  });

  const job = executeSignalBatchWithDeadline({
    uniqueSymbols,
    marketType,
    timeframe: intervalRaw,
    expiry: expiryRaw,
    keyId: req.session?.keyId || 'member',
    aiProvider,
    marketDataApi,
    externalSignal: reqAbort.signal,
  });

  lockEntry.promise = job;
  activeSignalLocks.set(lockKey, lockEntry);
  try {
    const result = await job;
    console.info(
      `[SignalGenerator] Completed ${result.signals.length} signal(s): ${result.signals
        .map((s) => `${s.symbol}=${s.direction}[${s.dataSourceLabel}|${s.aiProviderLabel || s.geminiStatus}](${s.confidence}%)`)
        .join(', ')}`,
    );
    res.json(result);
  } catch (err) {
    if (err instanceof AnalysisCancelledError) {
      return;
    }
    if (err instanceof AnalysisTimeoutError) {
      res.status(504).json({
        error: err.message,
        warningBn: err.warningBn,
        code: err.code,
      });
      return;
    }
    if (err instanceof AiProviderExecutionError) {
      console.info(`[SignalGenerator] Returned ${err.provider} provider notice (HTTP ${err.statusCode}).`);
      res.status(err.statusCode).json({
        error: err.message,
        warningBn: err.warningBn,
        provider: err.provider,
        status: err.status,
      });
      return;
    }
    const errMsg = err instanceof Error ? err.message : undefined;
    console.error('[SignalGenerator] Route error:', errMsg || err);
    const fallbackSignals = uniqueSymbols.map((sym) =>
      createUnavailableSignal({
        symbol: sym,
        timeframe: intervalRaw,
        requestedExpiry: expiryRaw,
        keyId: req.session?.keyId || 'member',
        marketType,
        reason: errMsg,
      }),
    );
    res.json({signal: fallbackSignals[0], signals: fallbackSignals});
  } finally {
    activeSignalLocks.delete(lockKey);
  }
});

// Signal History (Strike Section & Dashboard Recent History — strict per-user isolation)
function filterSignalsForMember(list: GeneratedSignalRecord[], req: AuthenticatedRequest): GeneratedSignalRecord[] {
  const userId = req.session?.userId;
  const email = req.session?.email;
  return list.filter((s) => {
    if (!isRealSignalServerRecord(s)) return false;
    if (req.session?.role === 'admin') return true;
    if (userId && s.userId) return s.userId === userId;
    if (email && s.email) return s.email.toLowerCase() === email.toLowerCase();
    // Legacy signals without userId/email fall back to non-shared personal keyId match
    if (!s.userId && !s.email && req.session?.keyId && req.session.keyId !== ENV_ACCESS_KEY_ID && !req.session.keyId.startsWith(PASSWORD_KEY_PREFIX)) {
      return s.keyId === req.session.keyId;
    }
    return false;
  });
}

app.get('/api/signals/history', requireMemberAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const settled = await settleExpiredPendingSignals({maxCheck: 8, budgetMs: 5000});
    const scoped = filterSignalsForMember(settled.signals, req);
    res.json({
      signals: scoped.slice(0, 80),
      stats: computeSignalHistoryStats(scoped),
    });
  } catch {
    const store = readStore();
    const scoped = filterSignalsForMember(store.signals, req).map(normalizeSignalRecordForDisplay);
    res.json({
      signals: scoped.slice(0, 80),
      stats: computeSignalHistoryStats(scoped),
    });
  }
});

// Delete an individual signal record permanently (user-isolated)
app.delete('/api/signals/history/:id', requireMemberAuth, (req: AuthenticatedRequest, res) => {
  const signalId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!signalId) {
    res.status(400).json({error: 'Invalid signal ID.'});
    return;
  }
  const deleted = deleteSignalRecord(signalId, req.session?.userId, req.session?.email);
  if (!deleted) {
    res.status(404).json({error: 'Signal record not found or belongs to another account.'});
    return;
  }
  const store = readStore();
  const scoped = filterSignalsForMember(store.signals, req).map(normalizeSignalRecordForDisplay);
  res.json({
    success: true,
    deletedId: signalId,
    signals: scoped.slice(0, 80),
    stats: computeSignalHistoryStats(scoped),
  });
});

// Clear all signal history permanently for authenticated account (user-isolated)
const handleClearAllSignals = (req: AuthenticatedRequest, res: express.Response) => {
  clearAllSignals(req.session?.userId, req.session?.email);
  const store = readStore();
  const scoped = filterSignalsForMember(store.signals, req).map(normalizeSignalRecordForDisplay);
  res.json({
    success: true,
    message: 'All History Cleared Successfully!',
    signals: scoped.slice(0, 80),
    stats: computeSignalHistoryStats(scoped),
  });
};

app.delete('/api/signals/history', requireMemberAuth, (req: AuthenticatedRequest, res) => handleClearAllSignals(req, res));
app.post('/api/signals/history/clear', requireMemberAuth, (req: AuthenticatedRequest, res) => handleClearAllSignals(req, res));

// Settle all expired PENDING signals against verified QUANTEX / Twelve Data history (user-isolated response)
app.post('/api/signals/settle', requireMemberAuth, marketLimiter, async (req: AuthenticatedRequest, res) => {
  const result = await settleExpiredPendingSignals({
    maxCheck: 18,
    budgetMs: 9000,
    allowRetryUnverified: true,
  });
  const scoped = filterSignalsForMember(result.signals, req);
  res.json({
    ...result,
    signals: scoped.slice(0, 80),
    stats: computeSignalHistoryStats(scoped),
  });
});

// Manual WIN / LOSS / DRAW result update from operator/trader
app.post('/api/signals/:id/result', requireMemberAuth, marketLimiter, async (req: AuthenticatedRequest, res) => {
  const signalId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  const outcomeRaw = typeof req.body?.outcome === 'string' ? req.body.outcome.trim().toUpperCase() : '';
  const resultTypeRaw = typeof req.body?.resultType === 'string' ? req.body.resultType.trim().toUpperCase() : '';
  const manualExitPrice = typeof req.body?.exitPrice === 'number' && Number.isFinite(req.body.exitPrice) && req.body.exitPrice > 0
    ? req.body.exitPrice
    : undefined;

  if (!signalId) {
    res.status(400).json({error: 'Invalid signal ID.'});
    return;
  }

  if (outcomeRaw !== 'WIN' && outcomeRaw !== 'LOSS' && outcomeRaw !== 'DRAW') {
    res.status(400).json({error: 'Invalid outcome. Must be WIN, LOSS, or DRAW.'});
    return;
  }

  const store = readStore();
  const target = store.signals.find((s) => s.id === signalId);
  if (!target) {
    res.status(404).json({error: 'Signal record not found.'});
    return;
  }
  const ownsSignal =
    req.session?.role === 'admin' ||
    (req.session?.userId && target.userId === req.session.userId) ||
    (req.session?.email && target.email?.toLowerCase() === req.session.email.toLowerCase());
  if (!ownsSignal && (target.userId || target.email)) {
    res.status(403).json({error: 'You are not authorized to update another user\'s signal.'});
    return;
  }

  const normalized = normalizeSignalRecordForDisplay(target);
  const expiresMs = Date.parse(normalized.expiresAt);

  // Enforce expiry-time rule: outcome cannot be recorded before expiry has elapsed
  if (Number.isFinite(expiresMs) && Date.now() < expiresMs) {
    res.status(400).json({
      error: `Signal expiry has not elapsed yet. Outcome cannot be recorded until expiry (${normalized.expiresAtBDT || normalized.expiresAt}).`,
    });
    return;
  }

  // Prevent duplicate result submissions if already verified with identical outcome
  const currentRt = resolveSignalResultType(target);
  const targetRt: SignalResultType =
    outcomeRaw === 'WIN'
      ? (resultTypeRaw === 'MTG_WIN' ? 'MTG_WIN' : 'DIRECT_WIN')
      : outcomeRaw === 'LOSS'
      ? 'LOSS'
      : 'DRAW';

  if (currentRt === targetRt && target.exitPrice && (!manualExitPrice || manualExitPrice === target.exitPrice)) {
    const scopedNormalized = filterSignalsForMember(store.signals, req).map(normalizeSignalRecordForDisplay);
    res.json({
      success: true,
      duplicatePrevented: true,
      signal: normalized,
      stats: computeSignalHistoryStats(scopedNormalized),
    });
    return;
  }

  const checkedAtIso = new Date().toISOString();
  const resolvedExitPrice = manualExitPrice ?? target.exitPrice ?? target.verifiedPrice ?? target.entryPrice;

  const updated = updateSignalRecord(signalId, (prev) => {
    return normalizeSignalRecordForDisplay({
      ...prev,
      outcome: outcomeRaw as SignalOutcome,
      resultType: targetRt,
      exitPrice: resolvedExitPrice,
      exitTimestamp: target.exitTimestamp || checkedAtIso,
      verifiedPrice: resolvedExitPrice,
      verifiedAt: target.verifiedAt || checkedAtIso,
      outcomeCheckedAt: checkedAtIso,
      verificationStatus: 'PROVIDER_VERIFIED',
      verificationLabel:
        outcomeRaw === 'WIN'
          ? (targetRt === 'MTG_WIN' ? 'VERIFIED WIN (MTG 1)' : 'VERIFIED WIN (DIRECT)')
          : outcomeRaw === 'LOSS'
          ? 'VERIFIED LOSS'
          : 'VERIFIED DRAW',
      settlementMethod: 'MANUAL_VERIFIED',
      lastVerificationError: undefined,
    });
  });

  const latestStore = readStore();
  const scopedNormalized = filterSignalsForMember(latestStore.signals, req).map(normalizeSignalRecordForDisplay);
  const stats = computeSignalHistoryStats(scopedNormalized);

  res.json({
    success: true,
    signal: updated ?? normalized,
    stats,
  });
});

// Verify Signal Outcome against real QUANTEX / Twelve Data price after expiry
app.post('/api/signals/:id/verify', requireMemberAuth, marketLimiter, async (req: AuthenticatedRequest, res) => {
  const store = readStore();
  const target = store.signals.find((s) => s.id === req.params.id);
  if (!target) {
    res.status(404).json({error: 'Signal record not found.'});
    return;
  }
  const ownsSignal =
    req.session?.role === 'admin' ||
    (req.session?.userId && target.userId === req.session.userId) ||
    (req.session?.email && target.email?.toLowerCase() === req.session.email.toLowerCase());
  if (!ownsSignal && (target.userId || target.email)) {
    res.status(403).json({error: 'You are not authorized to verify another user\'s signal.'});
    return;
  }
  const normalizedTarget = normalizeSignalRecordForDisplay(target);
  if (normalizedTarget.direction === 'NO TRADE' || normalizedTarget.entryPrice <= 0) {
    const scopedNormalized = filterSignalsForMember(store.signals, req).map(normalizeSignalRecordForDisplay);
    res.json({signal: normalizedTarget, stats: computeSignalHistoryStats(scopedNormalized), settled: false});
    return;
  }
  if (Date.now() < new Date(normalizedTarget.expiresAt).getTime()) {
    res.status(400).json({
      error: 'Signal expiry horizon has not completed yet. Outcome cannot be verified early.',
    });
    return;
  }

  const settlement = await settleExpiredSignal(normalizedTarget, {
    markUnverifiedIfUnavailable: true,
    allowRetryUnverified: true,
    nowMs: Date.now(),
  });

  const latestStore = readStore();
  const scopedNormalized = filterSignalsForMember(latestStore.signals, req).map(normalizeSignalRecordForDisplay);
  const stats = computeSignalHistoryStats(scopedNormalized);

  if (!settlement.settled && settlement.error) {
    res.json({
      settled: false,
      notice: settlement.error,
      signal: settlement.signal,
      stats,
    });
    return;
  }

  res.json({
    settled: true,
    signal: settlement.signal,
    stats,
  });
});

// Comprehensive Real-World Accuracy & Intelligence Audit Report
app.get('/api/accuracy/report', requireMemberAuth, async (req: AuthenticatedRequest, res) => {
  try {
    // Settle any pending expired signals before building accuracy analytics
    await settleExpiredPendingSignals({maxCheck: 10, budgetMs: 4000}).catch(() => null);
  } catch {
    // Continue with existing stored records if settlement timeout occurs
  }
  const store = readStore();
  const scopedSignals = filterSignalsForMember(store.signals, req);

  const normalized = scopedSignals.map(normalizeSignalRecordForDisplay);
  const report = generateCompleteAccuracyReport(normalized);
  res.json({success: true, report});
});

// Real Historical OHLC Backtesting Engine (Walk-Forward, Causal, Zero Lookahead)
app.post('/api/accuracy/backtest', requireMemberAuth, marketLimiter, async (req: AuthenticatedRequest, res) => {
  const rawSymbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim() : 'EUR/USD';
  const symbol = normalizeDerivSymbol(rawSymbol) || rawSymbol.toUpperCase();
  const timeframeRaw = typeof req.body?.timeframe === 'string' ? req.body.timeframe.trim() : '5min';
  const strategyFilter = typeof req.body?.strategyFilter === 'string' ? req.body.strategyFilter.trim() : undefined;

  if (!isSupportedMarketSymbol(symbol) || !isAllowedTimeframe(timeframeRaw)) {
    res.status(400).json({error: 'Valid market symbol (e.g. EUR/USD, BTC/USD, R_100) and timeframe are required.'});
    return;
  }

  try {
    const bundle = await fetchLiveMarketBundle(symbol, timeframeRaw as AllowedTimeframe, {
      bypassCache: false,
      includeMtf: false,
    });

    let candles: Candle[] = [];
    if (bundle.ok && bundle.candles && bundle.candles.length >= 25) {
      candles = bundle.candles;
    } else {
      // Fallback to recent candles stored in historical signals for this symbol
      const store = readStore();
      const matched = store.signals.find((s) => s.symbol === symbol && s.recentCandles && s.recentCandles.length >= 25);
      if (matched && matched.recentCandles) {
        candles = matched.recentCandles;
      }
    }

    if (candles.length < 25) {
      res.status(503).json({
        error: `Insufficient historical candles available for ${symbol} (${timeframeRaw}) to run walk-forward simulation. Please try EUR/USD or BTC/USD.`,
      });
      return;
    }

    const backtestResult = await runHistoricalCandleBacktest({
      symbol,
      timeframe: timeframeRaw,
      candles,
      strategyFilter,
    });

    res.json({success: true, result: backtestResult});
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Historical backtesting execution failed.',
    });
  }
});

// Strategy Parameter Rollback
app.post('/api/accuracy/strategy/rollback', requireMemberAuth, (req: AuthenticatedRequest, res) => {
  const version = typeof req.body?.version === 'string' ? req.body.version.trim() : '';
  if (!version) {
    res.status(400).json({error: 'Strategy version identifier is required for rollback.'});
    return;
  }
  const outcome = rollbackStrategyConfig(version);
  if (!outcome.success) {
    res.status(404).json({error: outcome.message});
    return;
  }
  res.json(outcome);
});

// Controlled Strategy Parameter Update
app.post('/api/accuracy/strategy/apply', requireMemberAuth, (req: AuthenticatedRequest, res) => {
  const config = req.body?.config as StrategyParameterConfig | undefined;
  if (!config || typeof config.version !== 'string' || !config.parameters) {
    res.status(400).json({error: 'Invalid strategy parameter configuration payload.'});
    return;
  }
  const outcome = applyStrategyConfig(config);
  res.json(outcome);
});

// Confirm Candle Close Recalculation (when forming candle completes)
app.post('/api/signals/confirm-close', requireMemberAuth, marketLimiter, async (req: AuthenticatedRequest, res) => {
  const signalId = typeof req.body?.signalId === 'string' ? req.body.signalId.trim() : undefined;
  const marketType: MarketType = 'REAL';
  const rawSymbol = typeof req.body?.symbol === 'string' ? req.body.symbol.trim() : '';
  const symbol = normalizeDerivSymbol(rawSymbol) || rawSymbol.toUpperCase();
  const intervalRaw = typeof req.body?.timeframe === 'string' ? req.body.timeframe.trim() : '5min';
  const expiryRaw = typeof req.body?.expiry === 'string' ? req.body.expiry.trim() : undefined;
  const aiProvider = parseRequiredAiProvider(req.body?.aiProvider) ?? undefined;
  const parsedMarketDataApi = parseOptionalMarketDataApi(req.body?.marketDataApi);

  if (!parsedMarketDataApi.valid) {
    res.status(400).json({error: 'Invalid Market Data API selection.'});
    return;
  }

  if (req.body?.marketType === 'OTC' || !isSupportedMarketSymbol(symbol) || !isAllowedTimeframe(intervalRaw)) {
    res.status(400).json({error: 'Valid market symbol and timeframe are required.'});
    return;
  }

  try {
    const confirmedSignal = await confirmSignalOnCandleClose({
      signalId,
      symbol,
      marketType,
      timeframe: intervalRaw,
      expiry: expiryRaw,
      keyId: req.session?.keyId || 'member',
      aiProvider,
      marketDataApi: parsedMarketDataApi.value,
    });
    res.json({signal: confirmedSignal});
  } catch (err) {
    if (err instanceof AnalysisTimeoutError) {
      res.status(504).json({error: err.message, warningBn: err.warningBn, code: err.code});
      return;
    }
    console.error('[ConfirmClose] Route error:', err instanceof Error ? err.message : err);
    res.status(500).json({error: USER_DATA_UNAVAILABLE_MESSAGE});
  }
});

// AI Chart Screenshot Analysis — Streaming NDJSON Progress + Live QUANTEX / Twelve Data Verification
app.post('/api/analyze-screenshot-stream', requireMemberAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  const imageData = typeof req.body?.imageData === 'string' ? req.body.imageData : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : '';
  const aiProvider = parseRequiredAiProvider(req.body?.aiProvider);
  const parsedMarketDataApi = parseOptionalMarketDataApi(req.body?.marketDataApi);
  if (!aiProvider) {
    res.status(400).json({error: 'Please select an AI provider before analyzing screenshot.'});
    return;
  }
  if (!parsedMarketDataApi.valid) {
    res.status(400).json({
      error: 'Invalid Market Data API selection. Choose QUANTEX API, TWELVE DATA, or QUANTEX + TWELVE DATA MIX.',
    });
    return;
  }
  const marketDataApi = parsedMarketDataApi.value;
  const marketType: MarketType =
    typeof req.body?.marketType === 'string' && req.body.marketType.trim().toUpperCase() === 'OTC'
      ? 'OTC'
      : 'REAL';
  const selectedMarket =
    typeof req.body?.selectedMarket === 'string'
      ? req.body.selectedMarket.trim()
      : typeof req.body?.overrideMarket === 'string'
      ? req.body.overrideMarket.trim()
      : undefined;
  const selectedTimeframe =
    typeof req.body?.selectedTimeframe === 'string'
      ? req.body.selectedTimeframe.trim()
      : typeof req.body?.overrideTimeframe === 'string'
      ? req.body.overrideTimeframe.trim()
      : undefined;
  const overrideExpiry = typeof req.body?.overrideExpiry === 'string' ? req.body.overrideExpiry.trim() : undefined;

  if (!imageData || !mimeType) {
    res.status(400).json({error: 'Screenshot image data and MIME type are required.'});
    return;
  }

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientClosed = false;
  const emitLine = (payload: unknown) => {
    if (clientClosed || res.writableEnded || res.destroyed) return;
    try {
      res.write(`${JSON.stringify(payload)}\n`);
    } catch {
      clientClosed = true;
    }
  };

  const imgDigest = crypto.createHash('sha1').update(imageData).digest('hex');
  const lockKey = `${req.session?.keyId || 'member'}:${marketType}:${selectedMarket || 'auto'}:${selectedTimeframe || 'auto'}:${overrideExpiry || 'auto'}:${aiProvider}:${marketDataApi || 'auto'}:${imgDigest}`;
  const existingLock = activeScreenshotLocks.get(lockKey);
  if (existingLock) {
    existingLock.subscribers += 1;
    const listener = (ev: UnifiedAnalysisProgressEvent) => emitLine(ev);
    existingLock.listeners.add(listener);
    if (existingLock.latestEvent) {
      const joinNow = Date.now();
      emitLine({
        ...existingLock.latestEvent,
        startedAt: existingLock.startedAt,
        deadlineAt: existingLock.releaseAt,
        remainingMs: Math.max(0, existingLock.releaseAt - joinNow),
        serverNow: joinNow,
      });
    }
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        existingLock.listeners.delete(listener);
        existingLock.subscribers = Math.max(0, existingLock.subscribers - 1);
        if (existingLock.subscribers <= 0) {
          existingLock.abortController.abort();
        }
      }
    });
    try {
      const existing = await existingLock.promise;
      emitLine({type: 'result', analysis: existing, analyzedAt: new Date().toISOString()});
    } catch (err) {
      if (err instanceof AnalysisCancelledError) {
        // Subscriber aborted
      } else if (err instanceof AnalysisTimeoutError) {
        emitLine({type: 'error', error: err.message, warningBn: err.warningBn, code: err.code});
      } else if (err instanceof AiProviderExecutionError) {
        console.info(`[ScreenshotAnalyzer] Returned ${err.provider} provider notice to subscriber (HTTP ${err.statusCode}).`);
        emitLine({type: 'error', error: err.message, warningBn: err.warningBn, provider: err.provider, status: err.status});
      } else {
        const msg = err instanceof Error ? err.message : USER_DATA_UNAVAILABLE_MESSAGE;
        if (/AUTH_ERROR|RATE_LIMITED|Both OpenAI API keys|OPENAI_API_KEY|GEMINI_API_KEY/i.test(msg)) {
          console.info('[ScreenshotAnalyzer] Returned AI provider notice to subscriber:', msg);
        } else {
          console.error('[ScreenshotAnalyzer] Subscriber stream error:', msg);
        }
        emitLine({
          type: 'error',
          error: msg || USER_DATA_UNAVAILABLE_MESSAGE,
          warningBn: 'সতর্কতা: স্ক্রিনশট বিশ্লেষণ সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
        });
      }
    } finally {
      existingLock.listeners.delete(listener);
      existingLock.subscribers = Math.max(0, existingLock.subscribers - 1);
      if (!res.writableEnded) res.end();
    }
    return;
  }

  const startedAt = Date.now();
  const reqAbort = new AbortController();
  const lockEntry: ActiveAnalysisLock<unknown> = {
    promise: Promise.resolve(),
    startedAt,
    releaseAt: startedAt + STRICT_SIGNAL_RELEASE_MS,
    abortController: reqAbort,
    subscribers: 1,
    listeners: new Set([(ev) => emitLine(ev)]),
    latestEvent: null,
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      lockEntry.subscribers = Math.max(0, lockEntry.subscribers - 1);
      if (lockEntry.subscribers <= 0) {
        reqAbort.abort();
      }
    }
  });

  const job = analyzeChartScreenshot({
    base64Data: imageData,
    mimeType,
    aiProvider,
    marketDataApi,
    marketType,
    keyId: req.session?.keyId || 'member',
    selectedMarket,
    selectedTimeframe,
    overrideExpiry,
    externalSignal: reqAbort.signal,
    onProgress: (ev) => broadcastProgress(lockEntry, ev),
  });
  lockEntry.promise = job;
  activeScreenshotLocks.set(lockKey, lockEntry);

  try {
    const analysis = await job;
    emitLine({
      type: 'result',
      analysis,
      analyzedAt: new Date().toISOString(),
    });
  } catch (err) {
    if (err instanceof AnalysisCancelledError) {
      // Client disconnected cleanly
    } else if (err instanceof AnalysisTimeoutError) {
      emitLine({
        type: 'error',
        error: err.message,
        warningBn: err.warningBn,
        code: err.code,
      });
    } else if (err instanceof AiProviderExecutionError) {
      console.info(`[ScreenshotAnalyzer] Returned ${err.provider} provider notice to client (HTTP ${err.statusCode}).`);
      emitLine({
        type: 'error',
        error: err.message,
        warningBn: err.warningBn,
        provider: err.provider,
        status: err.status,
      });
    } else {
      const msg = err instanceof Error ? err.message : USER_DATA_UNAVAILABLE_MESSAGE;
      if (/AUTH_ERROR|RATE_LIMITED|Both OpenAI API keys|OPENAI_API_KEY|GEMINI_API_KEY/i.test(msg)) {
        console.info('[ScreenshotAnalyzer] Returned AI provider notice to client:', msg);
      } else {
        console.error('[ScreenshotAnalyzer] Stream route error:', msg);
      }
      emitLine({
        type: 'error',
        error: msg || USER_DATA_UNAVAILABLE_MESSAGE,
        warningBn: 'সতর্কতা: স্ক্রিনশট বিশ্লেষণ সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      });
    }
  } finally {
    activeScreenshotLocks.delete(lockKey);
    lockEntry.listeners.clear();
    if (!res.writableEnded) res.end();
  }
});

// AI Chart Screenshot Analysis + Live QUANTEX / Twelve Data Verification (JSON endpoint)
app.post('/api/analyze-screenshot', requireMemberAuth, aiLimiter, async (req: AuthenticatedRequest, res) => {
  const imageData = typeof req.body?.imageData === 'string' ? req.body.imageData : '';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType : '';
  const aiProvider = parseRequiredAiProvider(req.body?.aiProvider);
  const parsedMarketDataApi = parseOptionalMarketDataApi(req.body?.marketDataApi);
  if (!aiProvider) {
    res.status(400).json({error: 'Please select an AI provider before analyzing screenshot.'});
    return;
  }
  if (!parsedMarketDataApi.valid) {
    res.status(400).json({
      error: 'Invalid Market Data API selection. Choose QUANTEX API, TWELVE DATA, or QUANTEX + TWELVE DATA MIX.',
    });
    return;
  }
  const marketDataApi = parsedMarketDataApi.value;
  const marketType: MarketType =
    typeof req.body?.marketType === 'string' && req.body.marketType.trim().toUpperCase() === 'OTC'
      ? 'OTC'
      : 'REAL';
  const selectedMarket =
    typeof req.body?.selectedMarket === 'string'
      ? req.body.selectedMarket.trim()
      : typeof req.body?.overrideMarket === 'string'
      ? req.body.overrideMarket.trim()
      : undefined;
  const selectedTimeframe =
    typeof req.body?.selectedTimeframe === 'string'
      ? req.body.selectedTimeframe.trim()
      : typeof req.body?.overrideTimeframe === 'string'
      ? req.body.overrideTimeframe.trim()
      : undefined;
  const overrideExpiry = typeof req.body?.overrideExpiry === 'string' ? req.body.overrideExpiry.trim() : undefined;

  if (!imageData || !mimeType) {
    res.status(400).json({error: 'Screenshot image data and MIME type are required.'});
    return;
  }

  const reqAbort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) reqAbort.abort();
  });

  try {
    const analysis = await analyzeChartScreenshot({
      base64Data: imageData,
      mimeType,
      aiProvider,
      marketDataApi,
      marketType,
      keyId: req.session?.keyId || 'member',
      selectedMarket,
      selectedTimeframe,
      overrideExpiry,
      externalSignal: reqAbort.signal,
    });
    res.json({
      analysis,
      analyzedAt: new Date().toISOString(),
    });
  } catch (err) {
    if (err instanceof AnalysisCancelledError) {
      return;
    }
    if (err instanceof AnalysisTimeoutError) {
      res.status(504).json({
        error: err.message,
        warningBn: err.warningBn,
        code: err.code,
      });
      return;
    }
    if (err instanceof AiProviderExecutionError) {
      console.info(`[ScreenshotAnalyzer] Returned ${err.provider} provider notice (HTTP ${err.statusCode}).`);
      res.status(err.statusCode).json({
        error: err.message,
        warningBn: err.warningBn,
        provider: err.provider,
        status: err.status,
      });
      return;
    }
    const msg = err instanceof Error ? err.message : USER_DATA_UNAVAILABLE_MESSAGE;
    if (/AUTH_ERROR|RATE_LIMITED|Both OpenAI API keys|OPENAI_API_KEY|GEMINI_API_KEY/i.test(msg)) {
      console.info('[ScreenshotAnalyzer] Returned AI provider notice:', msg);
    } else {
      console.error('[ScreenshotAnalyzer] Route error:', msg);
    }
    res.status(502).json({
      error: msg || USER_DATA_UNAVAILABLE_MESSAGE,
      warningBn: 'সতর্কতা: স্ক্রিনশট বিশ্লেষণ সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
    });
  }
});

// Serve standalone RA DRACO ADMIN single-file HTML independently (not linked in User Panel)
app.get('/ra-draco-admin.html', (_req, res) => {
  const adminHtmlPath = path.resolve(process.cwd(), 'public', 'ra-draco-admin.html');
  if (fs.existsSync(adminHtmlPath)) {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(adminHtmlPath);
  } else {
    res.status(404).send('RA DRACO ADMIN standalone HTML not found.');
  }
});

// Mount Vite in dev or serve static dist in production
async function startServer(): Promise<void> {
  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    const {createServer: createViteServer} = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: {server: httpServer},
        hmr: hmrDisabled ? false : {server: httpServer},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (/[\\/]assets[\\/].+\.(js|css|mjs|woff2?)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (/\.(png|jpe?g|webp|gif|svg|ico|mp4|webm|mp3|wav)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=604800');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      const indexHtml = path.resolve(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Production build not found. Run npm run build first.');
      }
    });
  }

  let outcomeTimer: ReturnType<typeof setInterval> | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;

  const runOutcomeVerificationSweep = async () => {
    try {
      const res = await settleExpiredPendingSignals({maxCheck: 12, budgetMs: 12_000});
      if (res.settledCount > 0) {
        console.info(`[OutcomeTracker] Automatically verified ${res.settledCount} expired signal(s).`);
      }
    } catch (err) {
      console.warn('[OutcomeTracker] Scheduled check warning:', err instanceof Error ? err.message : err);
    }
  };

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`RA DRACO X AI PRO server listening on http://0.0.0.0:${PORT}`);
    startupTimer = setTimeout(() => void runOutcomeVerificationSweep(), 4_000);
    outcomeTimer = setInterval(() => void runOutcomeVerificationSweep(), 20_000);
    outcomeTimer.unref?.();
  });

  const shutdown = () => {
    if (startupTimer) clearTimeout(startupTimer);
    if (outcomeTimer) clearInterval(outcomeTimer);
    httpServer.close(() => process.exit(0));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

export {app};

if (process.env.RA_DISABLE_AUTO_START !== 'true') {
  startServer().catch((err) => {
    console.error('Server failed to start:', err);
    process.exit(1);
  });
}
