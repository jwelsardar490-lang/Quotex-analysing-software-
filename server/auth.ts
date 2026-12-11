import crypto from 'crypto';
import type {NextFunction, Request, Response} from 'express';
import {readStore, requestUserContextStorage, writeStore} from './store.ts';
import type {AccessKeyRecord, UserAccessPasswordRecord} from './types.ts';

// Runtime fallback signing & vault keys in memory if environment secrets are not yet set
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_VAULT_SECRET = crypto.randomBytes(32).toString('hex');

export const ENV_ACCESS_KEY_ID = 'env-access-key';
export const PASSWORD_KEY_PREFIX = 'pwd:';

const ENV_ACCESS_VAR_NAMES = [
  'ACCESS_KEY_SECRET',
  'ACCESS_KEY',
  'RA_ACCESS_KEY',
  'MEMBER_ACCESS_KEY',
] as const;

const DEFAULT_DEMO_MEMBER_KEYS = ['DRACO-PRO', 'RA-DRACO-PRO', 'DRACO-VIP', 'RA-VIP-2026'];

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf-8').digest();
}

export function timingSafeEqualString(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

export function isExpiredTimestamp(expiresAt: string | null | undefined): boolean {
  if (!expiresAt) return false;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return true; // Fail closed on malformed expiry dates
  return ms <= Date.now();
}

export function computeRemainingDays(expiresAt: string | null | undefined, nowMs = Date.now()): number | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return 0;
  const diff = ms - nowMs;
  if (diff <= 0) return 0;
  return Math.ceil(diff / (24 * 60 * 60 * 1000));
}

function getVaultEncryptionKey(): Buffer {
  const rawSecret =
    process.env.STORE_ENCRYPTION_KEY?.trim() ||
    process.env.ADMIN_ACCESS_KEY?.trim() ||
    process.env.ADMIN_PASSWORD?.trim() ||
    process.env.ACCESS_KEY_SECRET?.trim() ||
    EPHEMERAL_VAULT_SECRET;
  return crypto.createHash('sha256').update(`ra-draco-vault:${rawSecret}`, 'utf-8').digest();
}

export function encryptVaultSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getVaultEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptVaultSecret(payload: string | null | undefined): string | null {
  if (!payload || typeof payload !== 'string') return null;
  try {
    const parts = payload.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, cipherHex] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getVaultEncryptionKey(),
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(cipherHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf-8');
  } catch {
    return null;
  }
}

export function maskSecretPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 8) {
    return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
  }
  if (trimmed.length >= 4) {
    return `${trimmed.slice(0, 2)}••••`;
  }
  return '••••';
}

export function hasStrictEnvMemberKeys(): boolean {
  for (const varName of ENV_ACCESS_VAR_NAMES) {
    const raw = process.env[varName];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const parts = raw
      .split(/[\r\n,]+/)
      .map((item) => item.trim())
      .filter((item) => item.length >= 4 && item !== 'undefined' && item !== 'null');
    if (parts.length > 0) return true;
  }
  return false;
}

function getConfiguredEnvAccessCandidates(): string[] {
  const store = readStore();
  const candidates: string[] = store.allowDefaultDemoKeys !== false ? [...DEFAULT_DEMO_MEMBER_KEYS] : [];
  for (const varName of ENV_ACCESS_VAR_NAMES) {
    const raw = process.env[varName];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const parts = raw
      .split(/[\r\n,]+/)
      .map((item) => item.trim())
      .filter((item) => item.length >= 4 && item !== 'undefined' && item !== 'null');
    candidates.push(...parts);
  }
  return candidates;
}

export function hasEnvAccessKeys(): boolean {
  return getConfiguredEnvAccessCandidates().length > 0;
}

export function hasAnyConfiguredAccessKey(): boolean {
  if (hasEnvAccessKeys()) return true;
  const store = readStore();
  const hasKey = store.keys.some((k) => k.active && !k.revoked && !isExpiredTimestamp(k.expiresAt));
  const hasPwd = (store.accessPasswords || []).some(
    (p) => p.active && !p.revoked && !isExpiredTimestamp(p.expiresAt),
  );
  return hasKey || hasPwd;
}

export function verifyEnvAccessKey(rawKey: string): boolean {
  const clean = rawKey.trim();
  if (!clean || clean.length < 4) return false;
  const candidates = getConfiguredEnvAccessCandidates();
  if (candidates.length === 0) return false;

  let matched = false;
  for (const candidate of candidates) {
    if (timingSafeEqualString(clean, candidate)) {
      matched = true;
    }
  }
  return matched;
}

function getSigningSecret(): string {
  const envSecret =
    process.env.ADMIN_ACCESS_KEY?.trim() ||
    process.env.ACCESS_KEY_SECRET?.trim() ||
    process.env.ACCESS_KEY?.trim();
  return envSecret && envSecret.length >= 8 ? envSecret : EPHEMERAL_SESSION_SECRET;
}

// Separate Admin Auth Configuration (isolated from User Panel Access Keys)
export function getEnvAdminSecrets(): string[] {
  const list: string[] = [];
  const rawPwd = process.env.ADMIN_PASSWORD;
  if (typeof rawPwd === 'string' && rawPwd.trim()) {
    list.push(rawPwd);
    if (rawPwd.trim() !== rawPwd) list.push(rawPwd.trim());
  }
  const rawKey = process.env.ADMIN_ACCESS_KEY;
  if (typeof rawKey === 'string' && rawKey.trim()) {
    list.push(rawKey);
    if (rawKey.trim() !== rawKey) list.push(rawKey.trim());
  }
  return list;
}

export function hasEnvAdminSecret(): boolean {
  return getEnvAdminSecrets().length > 0;
}

export function getEnvAdminEmails(): string[] {
  const raw = process.env.ADMIN_EMAIL?.trim();
  if (!raw) return [];
  return raw
    .split(/[\r\n,;]+/)
    .map((entry) => entry.trim().replace(/^["']|["']$/g, '').trim().toLowerCase())
    .filter(Boolean);
}

export function getEnvAdminEmail(): string | null {
  return getEnvAdminEmails()[0] || null;
}

export function isAdminBootstrapped(): boolean {
  if (hasEnvAdminSecret()) return true;
  const store = readStore();
  return Boolean(store.adminSecretHash && store.adminSecretSalt);
}

export function hashSecret(value: string, saltHex?: string): {hash: string; salt: string} {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(value, salt, 64).toString('hex');
  return {hash: derived, salt};
}

export function verifySecretHash(value: string, storedHash: string, salt: string): boolean {
  try {
    const derived = crypto.scryptSync(value, salt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function verifyAdminPasscode(passcode: string, emailInput?: string): boolean {
  if (typeof passcode !== 'string') return false;
  const trimmed = passcode.trim();
  if (!trimmed) return false;

  const cleanEmail = typeof emailInput === 'string' ? emailInput.trim().toLowerCase() : '';
  const envEmails = getEnvAdminEmails();

  const envSecrets = getEnvAdminSecrets();
  if (envSecrets.length > 0) {
    if (envEmails.length > 0) {
      if (!cleanEmail) return false;
      let emailMatched = false;
      for (const candidateEmail of envEmails) {
        if (timingSafeEqualString(cleanEmail, candidateEmail)) {
          emailMatched = true;
        }
      }
      if (!emailMatched) {
        return false;
      }
    }
    let secretMatched = false;
    for (const sec of envSecrets) {
      if (timingSafeEqualString(passcode, sec) || timingSafeEqualString(trimmed, sec)) {
        secretMatched = true;
      }
    }
    return secretMatched;
  }

  const store = readStore();
  if (!store.adminSecretHash || !store.adminSecretSalt) {
    return false;
  }
  if (store.adminEmail) {
    if (!cleanEmail || !timingSafeEqualString(cleanEmail, store.adminEmail.toLowerCase())) {
      return false;
    }
  }
  return verifySecretHash(passcode, store.adminSecretHash, store.adminSecretSalt) ||
    (trimmed !== passcode && verifySecretHash(trimmed, store.adminSecretHash, store.adminSecretSalt));
}

export function claimInitialAdminPasscode(
  passcode: string,
  adminEmailInput?: string,
): {ok: boolean; error?: string; email?: string} {
  if (hasEnvAdminSecret()) {
    return {ok: false, error: 'Admin credential is already configured in server environment settings.'};
  }
  const store = readStore();
  if (store.adminSecretHash && store.adminSecretSalt) {
    return {ok: false, error: 'Administrator account has already been initialized.'};
  }
  const cleanEmail = typeof adminEmailInput === 'string' ? adminEmailInput.trim().toLowerCase() : 'admin@radraco.pro';
  if (!cleanEmail || cleanEmail.length < 3 || cleanEmail.length > 120) {
    return {ok: false, error: 'Please provide a valid admin email or username (min 3 characters).'};
  }
  const clean = passcode.trim();
  if (clean.length < 8) {
    return {ok: false, error: 'Admin password must be at least 8 characters long.'};
  }
  const {hash, salt} = hashSecret(clean);
  store.adminEmail = cleanEmail;
  store.adminSecretHash = hash;
  store.adminSecretSalt = salt;
  store.adminPasswordUpdatedAt = new Date().toISOString();
  store.adminLastLoginAt = new Date().toISOString();
  writeStore(store);
  return {ok: true, email: cleanEmail};
}

export interface SessionPayload {
  role: 'member' | 'admin';
  keyId: string;
  userId?: string;
  email?: string;
  label: string;
  expiresAt: string | null;
  jti?: string;
  iatMs?: number;
  iat: number;
  exp: number;
}

export function signSessionToken(
  payload: Omit<SessionPayload, 'iat' | 'exp' | 'jti' | 'iatMs'>,
  ttlSeconds = 60 * 60 * 12,
  issuedAtMsOverride?: number,
): string {
  const nowMs = issuedAtMsOverride ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const fullPayload: SessionPayload = {
    ...payload,
    jti: crypto.randomUUID(),
    iatMs: nowMs,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function isAdminTokenRevoked(payload: SessionPayload, store = readStore()): boolean {
  if (payload.jti && Array.isArray(store.revokedAdminJtis) && store.revokedAdminJtis.includes(payload.jti)) {
    return true;
  }
  if (store.revokedAdminTokensBeforeMs) {
    const tokenTimeMs = payload.iatMs ?? payload.iat * 1000;
    if (tokenTimeMs <= store.revokedAdminTokensBeforeMs) {
      return true;
    }
  }
  return false;
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', getSigningSecret()).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SessionPayload;
    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp < now) return null;
    if (isExpiredTimestamp(payload.expiresAt)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function findMatchingAccessKey(rawKey: string): AccessKeyRecord | null {
  const clean = rawKey.trim();
  if (!clean || clean.length < 4) return null;
  const store = readStore();
  for (const record of store.keys) {
    if (verifySecretHash(clean, record.hash, record.salt)) {
      return record;
    }
  }
  return null;
}

export function findMatchingAccessPassword(rawPassword: string): UserAccessPasswordRecord | null {
  const clean = rawPassword.trim();
  if (!clean || clean.length < 4) return null;
  const store = readStore();
  const list = store.accessPasswords || [];
  for (const record of list) {
    if (verifySecretHash(clean, record.hash, record.salt)) {
      return record;
    }
  }
  return null;
}

export interface AuthenticatedRequest extends Request {
  session?: SessionPayload;
}

export function requireMemberAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({error: 'Access key verification required.'});
    return;
  }
  const token = authHeader.slice(7).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({error: 'Session expired or invalid. Please re-verify your access key.'});
    return;
  }

  const store = readStore();

  // Re-check member user status and credential validity on server
  if (payload.role === 'member') {
    if (payload.userId || payload.email) {
      const userRecord = (store.users || []).find(
        (u) =>
          (payload.userId && u.id === payload.userId) ||
          (payload.email && u.email.toLowerCase() === payload.email.toLowerCase()),
      );
      if (userRecord) {
        if (userRecord.status === 'REVOKED') {
          res.status(403).json({error: 'Your access has been revoked by the administrator.'});
          return;
        }
        if (userRecord.status === 'SUSPENDED') {
          res.status(403).json({error: 'Your account has been suspended by the administrator.'});
          return;
        }
        if (userRecord.status === 'INACTIVE') {
          res.status(403).json({error: 'Your account is currently deactivated by the administrator.'});
          return;
        }
        if (isExpiredTimestamp(userRecord.accessExpiresAt)) {
          res.status(403).json({error: 'Your account access duration has expired.'});
          return;
        }
      }
    }

    if (payload.keyId === ENV_ACCESS_KEY_ID) {
      if (!hasEnvAccessKeys()) {
        res.status(403).json({error: 'Configured access key secret is no longer active on the server.'});
        return;
      }
    } else if (payload.keyId.startsWith(PASSWORD_KEY_PREFIX)) {
      const pwdId = payload.keyId.slice(PASSWORD_KEY_PREFIX.length);
      const pwdRecord = (store.accessPasswords || []).find((p) => p.id === pwdId);
      if (!pwdRecord || pwdRecord.revoked || !pwdRecord.active) {
        res.status(403).json({error: 'This Access Password has been revoked or deactivated by the administrator.'});
        return;
      }
      if (isExpiredTimestamp(pwdRecord.expiresAt)) {
        res.status(403).json({error: 'This Access Password has expired. Please request a new password.'});
        return;
      }
    } else {
      const record = store.keys.find((k) => k.id === payload.keyId);
      if (!record || record.revoked || !record.active) {
        res.status(403).json({error: 'This access key has been disabled or revoked by the administrator.'});
        return;
      }
      if (isExpiredTimestamp(record.expiresAt)) {
        res.status(403).json({error: 'This access key has expired.'});
        return;
      }
      if (record.boundEmail && payload.email && record.boundEmail.toLowerCase() !== payload.email.toLowerCase()) {
        res.status(403).json({error: 'This access key is assigned to a different account.'});
        return;
      }
    }
  }

  req.session = payload;
  requestUserContextStorage.run(
    {
      userId: payload.userId,
      email: payload.email,
      keyId: payload.keyId,
    },
    () => next(),
  );
}

export function requireAdminAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({error: 'Administrator authorization required.'});
    return;
  }
  const token = authHeader.slice(7).trim();
  const payload = verifySessionToken(token);
  if (!payload || payload.role !== 'admin') {
    res.status(403).json({error: 'Administrator privileges required.'});
    return;
  }

  const store = readStore();
  if (isAdminTokenRevoked(payload, store)) {
    res.status(401).json({error: 'Administrator session has expired or been logged out. Please sign in again.'});
    return;
  }

  req.session = payload;
  next();
}

// Simple sliding-window rate limiter per IP + bucket
const rateBuckets = new Map<string, number[]>();

export function createRateLimiter(bucketName: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${bucketName}:${ip}`;
    const now = Date.now();
    const timestamps = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
    if (timestamps.length >= maxRequests) {
      res.status(429).json({
        error: 'Too many requests. Please wait a moment before trying again.',
      });
      return;
    }
    timestamps.push(now);
    rateBuckets.set(key, timestamps);
    next();
  };
}
