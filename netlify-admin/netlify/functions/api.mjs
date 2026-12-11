import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ADMIN_SESSION_TTL_SEC = 60 * 60 * 4; // 4 hours
const MEMBER_SESSION_TTL_SEC = 60 * 60 * 12; // 12 hours
const ENV_ACCESS_KEY_ID = 'env-access-key';
const PASSWORD_KEY_PREFIX = 'pwd:';
const ENV_ACCESS_VAR_NAMES = ['ACCESS_KEY_SECRET', 'ACCESS_KEY', 'RA_ACCESS_KEY', 'MEMBER_ACCESS_KEY'];
const DEFAULT_DEMO_MEMBER_KEYS = ['DRACO-PRO', 'RA-DRACO-PRO', 'DRACO-VIP', 'RA-VIP-2026'];

const DEFAULT_STORE = {
  adminEmail: null,
  adminSecretHash: null,
  adminSecretSalt: null,
  adminLastLoginAt: null,
  adminPasswordUpdatedAt: null,
  revokedAdminTokensBeforeMs: null,
  revokedAdminJtis: [],
  allowDefaultDemoKeys: true,
  signingSecret: null,
  vaultSecret: null,
  keys: [],
  accessPasswords: [],
  users: [],
  auditLogs: [],
  signals: [],
};

// Warm token cache for Google Service Account OAuth2 (Firestore REST)
let cachedGoogleAccessToken = null;
let cachedGoogleTokenExpiresAtMs = 0;

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(String(value), 'utf-8').digest();
}

function timingSafeEqualString(a, b) {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function isExpiredTimestamp(expiresAt) {
  if (!expiresAt) return false;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return true;
  return ms <= Date.now();
}

function computeRemainingDays(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return 0;
  const diff = ms - nowMs;
  if (diff <= 0) return 0;
  return Math.ceil(diff / (24 * 60 * 60 * 1000));
}

function maskSecretPrefix(raw) {
  const trimmed = String(raw || '').trim();
  if (trimmed.length > 8) return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
  if (trimmed.length >= 4) return `${trimmed.slice(0, 2)}••••`;
  return '••••';
}

function hashSecret(value, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(value, salt, 64).toString('hex');
  return {hash: derived, salt};
}

function verifySecretHash(value, storedHash, salt) {
  try {
    const derived = crypto.scryptSync(value, salt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function normalizeStore(parsed) {
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  return {
    adminEmail: typeof src.adminEmail === 'string' ? src.adminEmail : null,
    adminSecretHash: typeof src.adminSecretHash === 'string' ? src.adminSecretHash : null,
    adminSecretSalt: typeof src.adminSecretSalt === 'string' ? src.adminSecretSalt : null,
    adminLastLoginAt: typeof src.adminLastLoginAt === 'string' ? src.adminLastLoginAt : null,
    adminPasswordUpdatedAt: typeof src.adminPasswordUpdatedAt === 'string' ? src.adminPasswordUpdatedAt : null,
    revokedAdminTokensBeforeMs:
      typeof src.revokedAdminTokensBeforeMs === 'number' ? src.revokedAdminTokensBeforeMs : null,
    revokedAdminJtis: Array.isArray(src.revokedAdminJtis) ? src.revokedAdminJtis : [],
    allowDefaultDemoKeys: typeof src.allowDefaultDemoKeys === 'boolean' ? src.allowDefaultDemoKeys : true,
    signingSecret: typeof src.signingSecret === 'string' ? src.signingSecret : null,
    vaultSecret: typeof src.vaultSecret === 'string' ? src.vaultSecret : null,
    keys: Array.isArray(src.keys) ? src.keys : [],
    accessPasswords: Array.isArray(src.accessPasswords) ? src.accessPasswords : [],
    users: Array.isArray(src.users) ? src.users : [],
    auditLogs: Array.isArray(src.auditLogs) ? src.auditLogs : [],
    signals: Array.isArray(src.signals) ? src.signals : [],
  };
}

// ==================== STORAGE PROVIDERS ====================

function getFirebaseServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && parsed.project_id && parsed.client_email && parsed.private_key) {
      return parsed;
    }
  } catch {
    // ignore malformed JSON
  }
  return null;
}

async function getGoogleAccessToken(sa) {
  if (cachedGoogleAccessToken && Date.now() < cachedGoogleTokenExpiresAtMs - 60_000) {
    return cachedGoogleAccessToken;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({alg: 'RS256', typ: 'JWT'})).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  ).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(sa.private_key, 'base64url');
  const assertion = `${header}.${claim}.${signature}`;

  const tokenRes = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });
  const tokenJson = await tokenRes.json();
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(tokenJson.error_description || tokenJson.error || 'Failed to authenticate Firebase Service Account.');
  }
  cachedGoogleAccessToken = tokenJson.access_token;
  cachedGoogleTokenExpiresAtMs = Date.now() + (Number(tokenJson.expires_in) || 3600) * 1000;
  return cachedGoogleAccessToken;
}

function getLocalStorePath() {
  const override = process.env.RA_STORE_PATH?.trim();
  if (override) return path.resolve(override);
  return '/tmp/ra_draco_admin_store.json';
}

function detectStorageBackend() {
  if (getFirebaseServiceAccount()) return 'FIRESTORE';
  if (process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim()) {
    return 'UPSTASH_REDIS';
  }
  return 'EPHEMERAL_TMP';
}

async function readStore() {
  const sa = getFirebaseServiceAccount();
  if (sa) {
    const token = await getGoogleAccessToken(sa);
    const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/databases/(default)/documents/ra_draco_admin/store`;
    const res = await fetch(docUrl, {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (res.status === 404) {
      const fresh = normalizeStore(DEFAULT_STORE);
      await writeStore(fresh);
      return fresh;
    }
    if (!res.ok) {
      throw new Error(`Firestore read failed (HTTP ${res.status}).`);
    }
    const doc = await res.json();
    const rawJson = doc?.fields?.payload?.stringValue;
    if (!rawJson) return normalizeStore(DEFAULT_STORE);
    return normalizeStore(JSON.parse(rawJson));
  }

  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (upstashUrl && upstashToken) {
    const res = await fetch(`${upstashUrl.replace(/\/+$/, '')}/get/ra_draco_admin_store`, {
      headers: {Authorization: `Bearer ${upstashToken}`},
    });
    if (!res.ok) throw new Error(`Upstash Redis read failed (HTTP ${res.status}).`);
    const data = await res.json();
    if (!data?.result) return normalizeStore(DEFAULT_STORE);
    return normalizeStore(JSON.parse(data.result));
  }

  const filePath = getLocalStorePath();
  if (!fs.existsSync(filePath)) {
    const fresh = normalizeStore(DEFAULT_STORE);
    await writeStore(fresh);
    return fresh;
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return normalizeStore(JSON.parse(raw));
  } catch {
    return normalizeStore(DEFAULT_STORE);
  }
}

async function writeStore(store) {
  const clean = normalizeStore(store);
  const serialized = JSON.stringify(clean, null, 2);

  const sa = getFirebaseServiceAccount();
  if (sa) {
    const token = await getGoogleAccessToken(sa);
    const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/databases/(default)/documents/ra_draco_admin/store`;
    const res = await fetch(docUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          payload: {stringValue: serialized},
          updatedAt: {stringValue: new Date().toISOString()},
        },
      }),
    });
    if (!res.ok) {
      throw new Error(`Firestore write failed (HTTP ${res.status}).`);
    }
    return;
  }

  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (upstashUrl && upstashToken) {
    const res = await fetch(`${upstashUrl.replace(/\/+$/, '')}/set/ra_draco_admin_store`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${upstashToken}`,
        'Content-Type': 'application/json',
      },
      body: serialized,
    });
    if (!res.ok) throw new Error(`Upstash Redis write failed (HTTP ${res.status}).`);
    return;
  }

  const filePath = getLocalStorePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, {recursive: true});
  const tmp = path.resolve(dir, `${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, serialized, 'utf-8');
  fs.renameSync(tmp, filePath);
}

// ==================== SIGNING, VAULT & AUTH HELPERS ====================

async function ensureStoreSecrets(store) {
  let dirty = false;
  if (!store.signingSecret && !getEnvSigningSecret()) {
    store.signingSecret = crypto.randomBytes(32).toString('hex');
    dirty = true;
  }
  if (!store.vaultSecret && !getEnvVaultRawSecret()) {
    store.vaultSecret = crypto.randomBytes(32).toString('hex');
    dirty = true;
  }
  if (dirty) await writeStore(store);
}

function getEnvSigningSecret() {
  const candidates = [
    process.env.ADMIN_JWT_SECRET,
    process.env.ADMIN_ACCESS_KEY,
    process.env.ADMIN_PASSWORD,
    process.env.ACCESS_KEY_SECRET,
    process.env.ACCESS_KEY,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length >= 8) return c.trim();
  }
  return null;
}

function getSigningSecret(store) {
  const env = getEnvSigningSecret();
  if (env) return env;
  if (store?.signingSecret) return store.signingSecret;
  return crypto
    .createHash('sha256')
    .update(`ra-draco-fallback:${process.env.SITE_ID || process.env.URL || 'local'}`)
    .digest('hex');
}

function getEnvVaultRawSecret() {
  const candidates = [
    process.env.STORE_ENCRYPTION_KEY,
    process.env.ADMIN_JWT_SECRET,
    process.env.ADMIN_ACCESS_KEY,
    process.env.ADMIN_PASSWORD,
    process.env.ACCESS_KEY_SECRET,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length >= 8) return c.trim();
  }
  return null;
}

function getVaultEncryptionKey(store) {
  const rawSecret = getEnvVaultRawSecret() || store?.vaultSecret || getSigningSecret(store);
  return crypto.createHash('sha256').update(`ra-draco-vault:${rawSecret}`, 'utf-8').digest();
}

function encryptVaultSecret(plaintext, store) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getVaultEncryptionKey(store), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptVaultSecret(payload, store) {
  if (!payload || typeof payload !== 'string') return null;
  try {
    const [ivHex, tagHex, cipherHex] = payload.split(':');
    if (!ivHex || !tagHex || !cipherHex) return null;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getVaultEncryptionKey(store),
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

function signSessionToken(payload, store, ttlSeconds = ADMIN_SESSION_TTL_SEC, issuedAtMsOverride) {
  const nowMs = issuedAtMsOverride ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const fullPayload = {
    ...payload,
    jti: crypto.randomUUID(),
    iatMs: nowMs,
    iat: nowSec,
    exp: nowSec + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret(store)).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token, store) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto.createHmac('sha256', getSigningSecret(store)).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'));
    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp < now) return null;
    if (isExpiredTimestamp(payload.expiresAt)) return null;
    return payload;
  } catch {
    return null;
  }
}

function isAdminTokenRevoked(payload, store) {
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

function getEnvAdminSecrets() {
  const list = [];
  if (process.env.ADMIN_PASSWORD?.trim()) list.push(process.env.ADMIN_PASSWORD.trim());
  if (process.env.ADMIN_ACCESS_KEY?.trim()) list.push(process.env.ADMIN_ACCESS_KEY.trim());
  return list;
}

function hasEnvAdminSecret() {
  return getEnvAdminSecrets().length > 0;
}

function getEnvAdminEmail() {
  const raw = process.env.ADMIN_EMAIL?.trim();
  return raw ? raw.toLowerCase() : null;
}

function isAdminBootstrapped(store) {
  if (hasEnvAdminSecret()) return true;
  return Boolean(store.adminSecretHash && store.adminSecretSalt);
}

function verifyAdminPasscode(passcode, emailInput, store) {
  const trimmed = String(passcode || '').trim();
  if (!trimmed) return false;

  const cleanEmail = typeof emailInput === 'string' ? emailInput.trim().toLowerCase() : '';
  const envEmail = getEnvAdminEmail();

  const envSecrets = getEnvAdminSecrets();
  if (envSecrets.length > 0) {
    if (envEmail && cleanEmail && !timingSafeEqualString(cleanEmail, envEmail)) return false;
    if (envEmail && !cleanEmail) return false;
    return envSecrets.some((sec) => timingSafeEqualString(trimmed, sec));
  }

  if (!store.adminSecretHash || !store.adminSecretSalt) return false;
  if (store.adminEmail) {
    if (!cleanEmail || !timingSafeEqualString(cleanEmail, store.adminEmail.toLowerCase())) return false;
  }
  return verifySecretHash(trimmed, store.adminSecretHash, store.adminSecretSalt);
}

function appendAudit(store, entry) {
  const record = {
    id: crypto.randomUUID(),
    action: entry.action,
    actorEmail: entry.actorEmail || 'admin',
    targetType: entry.targetType || 'SYSTEM',
    targetId: entry.targetId ?? null,
    summary: entry.summary,
    createdAt: new Date().toISOString(),
    ip: entry.ip ?? null,
  };
  store.auditLogs = [record, ...(store.auditLogs || [])].slice(0, 500);
  return record;
}

function computeCredentialStatus(rec) {
  if (rec.revoked) return 'REVOKED';
  if (isExpiredTimestamp(rec.expiresAt)) return 'EXPIRED';
  if (!rec.active) return 'INACTIVE';
  return 'ACTIVE';
}

function computeUserStatus(user) {
  if (user.status === 'REVOKED') return 'REVOKED';
  if (user.status === 'INACTIVE') return 'INACTIVE';
  if (isExpiredTimestamp(user.accessExpiresAt)) return 'EXPIRED';
  return 'ACTIVE';
}

function formatAdminKeyDto(k, store) {
  return {
    id: k.id,
    label: k.label,
    prefix: k.prefix,
    active: k.active,
    revoked: Boolean(k.revoked),
    revokedAt: k.revokedAt ?? null,
    status: computeCredentialStatus(k),
    createdAt: k.createdAt,
    expiresAt: k.expiresAt,
    remainingDays: computeRemainingDays(k.expiresAt),
    lastUsedAt: k.lastUsedAt,
    boundEmail: k.boundEmail ?? null,
    assignedUserId: k.assignedUserId ?? null,
    canReveal: Boolean(decryptVaultSecret(k.encryptedKey, store)),
  };
}

function formatAdminPasswordDto(p, store) {
  return {
    id: p.id,
    label: p.label,
    prefix: p.prefix,
    active: p.active,
    revoked: Boolean(p.revoked),
    revokedAt: p.revokedAt ?? null,
    status: computeCredentialStatus(p),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt ?? null,
    expiresAt: p.expiresAt,
    durationDays: p.durationDays ?? null,
    remainingDays: computeRemainingDays(p.expiresAt),
    lastUsedAt: p.lastUsedAt,
    usageCount: p.usageCount || 0,
    createdBy: p.createdBy ?? null,
    canReveal: Boolean(decryptVaultSecret(p.encryptedValue, store)),
  };
}

function getConfiguredEnvAccessCandidates(store) {
  const candidates = store.allowDefaultDemoKeys !== false ? [...DEFAULT_DEMO_MEMBER_KEYS] : [];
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

function findMatchingAccessKey(rawKey, store) {
  const clean = String(rawKey || '').trim();
  if (clean.length < 4) return null;
  return store.keys.find((rec) => verifySecretHash(clean, rec.hash, rec.salt)) || null;
}

function findMatchingAccessPassword(rawPwd, store) {
  const clean = String(rawPwd || '').trim();
  if (clean.length < 4) return null;
  return (store.accessPasswords || []).find((rec) => verifySecretHash(clean, rec.hash, rec.salt)) || null;
}

// ==================== CORS & HTTP RESPONSE HELPERS ====================

function isAllowedOrigin(origin, hostHeader) {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (hostHeader && parsed.host.toLowerCase() === hostHeader.toLowerCase()) return true;
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.protocol === 'capacitor:' ||
      parsed.protocol === 'app:'
    ) {
      return true;
    }
    const netlifyUrl = process.env.URL || process.env.DEPLOY_PRIME_URL;
    if (netlifyUrl) {
      try {
        if (new URL(netlifyUrl).origin === origin) return true;
      } catch {
        // ignore
      }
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

function buildCorsHeaders(event) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': 'no-store',
  };
  const origin = event.headers?.origin || event.headers?.Origin || '';
  const host = event.headers?.['x-forwarded-host'] || event.headers?.host || event.headers?.Host || '';
  if (origin && isAllowedOrigin(origin, host)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = 'Origin';
    headers['Access-Control-Allow-Methods'] = 'GET,POST,PATCH,DELETE,OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type,Authorization';
  }
  return headers;
}

function jsonResponse(event, statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildCorsHeaders(event),
    },
    body: JSON.stringify(body),
  };
}

function parseBody(event) {
  if (!event.body) return {};
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf-8')
      : event.body;
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getHeader(event, name) {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(event.headers || {})) {
    if (k.toLowerCase() === target && typeof v === 'string') return v;
  }
  return '';
}

function getClientIp(event) {
  return (
    getHeader(event, 'x-nf-client-connection-ip') ||
    getHeader(event, 'x-forwarded-for').split(',')[0].trim() ||
    null
  );
}

function extractApiRoute(event) {
  let rawPath = event.path || '/';
  if (event.rawUrl) {
    try {
      rawPath = new URL(event.rawUrl).pathname;
    } catch {
      // fallback to event.path
    }
  }
  let normalized = rawPath
    .replace(/^\/\.netlify\/functions\/api/, '')
    .replace(/^\/api/, '');
  if (!normalized.startsWith('/')) normalized = '/' + normalized;
  if (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function requireAdminSession(event, store) {
  const authHeader = getHeader(event, 'authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {ok: false, statusCode: 401, error: 'Administrator authorization required.'};
  }
  const token = authHeader.slice(7).trim();
  const payload = verifySessionToken(token, store);
  if (!payload || payload.role !== 'admin') {
    return {ok: false, statusCode: 403, error: 'Administrator privileges required.'};
  }
  if (isAdminTokenRevoked(payload, store)) {
    return {ok: false, statusCode: 401, error: 'Administrator session expired or logged out. Sign in again.'};
  }
  return {ok: true, session: payload};
}

// ==================== UPSTREAM USER PANEL BRIDGE (WHEN RA_BACKEND_URL IS SET) ====================

async function tryProxyToUserPanelBackend(event, apiRoute) {
  const rawUpstream = (process.env.RA_BACKEND_URL || process.env.USER_PANEL_API_URL || '').trim().replace(/\/+$/, '');
  if (!rawUpstream || !/^https?:\/\//i.test(rawUpstream)) return null;

  const qs = event.rawQuery ? `?${event.rawQuery}` : '';
  const targetUrl = `${rawUpstream}/api${apiRoute}${qs}`;
  const fwdHeaders = {'Content-Type': 'application/json'};
  const auth = getHeader(event, 'authorization');
  if (auth) fwdHeaders['Authorization'] = auth;
  const ip = getClientIp(event);
  if (ip) fwdHeaders['X-Forwarded-For'] = ip;

  const method = (event.httpMethod || 'GET').toUpperCase();
  const body =
    method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
      ? undefined
      : event.isBase64Encoded && event.body
        ? Buffer.from(event.body, 'base64').toString('utf-8')
        : event.body;

  const res = await fetch(targetUrl, {
    method,
    headers: fwdHeaders,
    body,
  });

  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();

  // Only pass through genuine API JSON responses; an HTML 404 means the upstream Cloud Run deployment
  // has not been republished with /api/admin/* endpoints yet.
  if (contentType.includes('application/json')) {
    return {
      statusCode: res.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...buildCorsHeaders(event),
      },
      body: text,
    };
  }

  return {
    bridgeMismatch: true,
    statusCode: res.status,
    rawUpstream,
  };
}

// ==================== NETLIFY FUNCTION HANDLER ====================

export async function handler(event) {
  const method = (event.httpMethod || 'GET').toUpperCase();
  const route = extractApiRoute(event);

  if (method === 'OPTIONS') {
    return {
      statusCode: 204,
      headers: buildCorsHeaders(event),
      body: '',
    };
  }

  try {
    // 1. Bridge to live RA DRACO X AI PRO User Panel backend when RA_BACKEND_URL is configured
    const bridged = await tryProxyToUserPanelBackend(event, route);
    if (bridged && !bridged.bridgeMismatch) {
      return bridged;
    }
    if (bridged && bridged.bridgeMismatch && !getFirebaseServiceAccount() && !process.env.UPSTASH_REDIS_REST_URL) {
      return jsonResponse(event, 502, {
        error: `Connected RA_BACKEND_URL (${bridged.rawUpstream}) returned HTTP ${bridged.statusCode} instead of Admin JSON. Republish RA DRACO X AI PRO or set FIREBASE_SERVICE_ACCOUNT_JSON.`,
      });
    }

    // 2. Native Serverless Admin Backend (Firestore / Upstash / Store)
    const store = await readStore();
    await ensureStoreSecrets(store);
    const body = parseBody(event);
    const ip = getClientIp(event);

    // Health check
    if (method === 'GET' && route === '/health') {
      return jsonResponse(event, 200, {
        status: 'ok',
        runtime: 'netlify-function',
        storageMode: detectStorageBackend(),
        timestamp: new Date().toISOString(),
      });
    }

    // --- ADMIN AUTH ---
    if (method === 'GET' && route === '/admin/auth/status') {
      const authHeader = getHeader(event, 'authorization');
      let session = null;
      if (authHeader.startsWith('Bearer ')) {
        const payload = verifySessionToken(authHeader.slice(7).trim(), store);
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
      const storageMode = detectStorageBackend();
      return jsonResponse(event, 200, {
        bootstrapped: isAdminBootstrapped(store),
        envConfigured: hasEnvAdminSecret(),
        requiresEmail: Boolean(getEnvAdminEmail() || store.adminEmail),
        storageMode,
        durablePersistence: storageMode !== 'EPHEMERAL_TMP',
        session,
        serverTime: new Date().toISOString(),
      });
    }

    if (method === 'POST' && route === '/admin/auth/bootstrap') {
      if (hasEnvAdminSecret()) {
        return jsonResponse(event, 400, {
          error: 'Admin credential is already configured in Netlify Environment Variables.',
        });
      }
      if (store.adminSecretHash && store.adminSecretSalt) {
        return jsonResponse(event, 400, {error: 'Administrator account has already been initialized.'});
      }
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : 'admin@radraco.pro';
      const password = typeof body.password === 'string' ? body.password.trim() : '';
      const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword.trim() : password;

      if (!email || email.length < 3 || email.length > 120) {
        return jsonResponse(event, 400, {error: 'Provide a valid admin email or username (min 3 characters).'});
      }
      if (password.length < 8) {
        return jsonResponse(event, 400, {error: 'Admin password must be at least 8 characters long.'});
      }
      if (password !== confirmPassword) {
        return jsonResponse(event, 400, {error: 'Password and confirm password do not match.'});
      }

      const {hash, salt} = hashSecret(password);
      const nowMs = Date.now();
      store.adminEmail = email;
      store.adminSecretHash = hash;
      store.adminSecretSalt = salt;
      store.adminPasswordUpdatedAt = new Date(nowMs).toISOString();
      store.adminLastLoginAt = new Date(nowMs).toISOString();
      appendAudit(store, {
        action: 'ADMIN_BOOTSTRAPPED',
        actorEmail: email,
        targetType: 'ADMIN',
        summary: `Initial administrator account registered (${email}).`,
        ip,
      });
      await writeStore(store);

      const token = signSessionToken(
        {role: 'admin', keyId: 'admin-owner', email, label: 'Owner Admin', expiresAt: null},
        store,
        ADMIN_SESSION_TTL_SEC,
        nowMs,
      );
      return jsonResponse(event, 200, {
        token,
        session: {
          role: 'admin',
          keyId: 'admin-owner',
          email,
          label: 'Owner Admin',
          expiresAt: new Date(nowMs + ADMIN_SESSION_TTL_SEC * 1000).toISOString(),
        },
      });
    }

    if (method === 'POST' && route === '/admin/auth/login') {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : (typeof body.passcode === 'string' ? body.passcode : '');

      if (!isAdminBootstrapped(store)) {
        return jsonResponse(event, 400, {error: 'Admin account is not initialized yet. Complete first-run setup.'});
      }
      if (!email) {
        return jsonResponse(event, 400, {error: 'Admin email or username is required.'});
      }
      if (!password) {
        return jsonResponse(event, 400, {error: 'Admin password is required.'});
      }
      if (!verifyAdminPasscode(password, email, store)) {
        appendAudit(store, {
          action: 'ADMIN_LOGIN_FAILED',
          actorEmail: email,
          targetType: 'ADMIN',
          summary: `Rejected unauthorized admin login attempt for ${email}.`,
          ip,
        });
        await writeStore(store);
        return jsonResponse(event, 401, {error: 'Invalid administrator credentials.'});
      }

      const nowMs = Date.now();
      const resolvedEmail = email || store.adminEmail || getEnvAdminEmail() || 'admin@radraco.pro';
      store.adminLastLoginAt = new Date(nowMs).toISOString();
      appendAudit(store, {
        action: 'ADMIN_LOGIN',
        actorEmail: resolvedEmail,
        targetType: 'ADMIN',
        summary: `Administrator signed in (${resolvedEmail}).`,
        ip,
      });
      await writeStore(store);

      const token = signSessionToken(
        {role: 'admin', keyId: 'admin-owner', email: resolvedEmail, label: 'Owner Admin', expiresAt: null},
        store,
        ADMIN_SESSION_TTL_SEC,
        nowMs,
      );
      return jsonResponse(event, 200, {
        token,
        session: {
          role: 'admin',
          keyId: 'admin-owner',
          email: resolvedEmail,
          label: 'Owner Admin',
          expiresAt: new Date(nowMs + ADMIN_SESSION_TTL_SEC * 1000).toISOString(),
        },
      });
    }

    if (method === 'POST' && route === '/admin/auth/logout') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const jti = authCheck.session.jti;
      if (jti) {
        store.revokedAdminJtis = [jti, ...(store.revokedAdminJtis || [])].slice(0, 100);
      }
      store.revokedAdminTokensBeforeMs = Date.now();
      appendAudit(store, {
        action: 'ADMIN_LOGOUT',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'ADMIN',
        summary: 'Administrator logged out and invalidated active admin session.',
        ip,
      });
      await writeStore(store);
      return jsonResponse(event, 200, {success: true, message: 'Logged out securely.'});
    }

    if (method === 'POST' && route === '/admin/auth/change-password') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      if (hasEnvAdminSecret()) {
        return jsonResponse(event, 400, {
          error: 'Administrator password is managed via Netlify Environment Variables (ADMIN_PASSWORD). Update it in Netlify Site Settings.',
        });
      }
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword.trim() : '';
      const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword.trim() : '';
      const newEmail = typeof body.newEmail === 'string' ? body.newEmail.trim().toLowerCase() : '';

      if (!currentPassword || !newPassword || !confirmPassword) {
        return jsonResponse(event, 400, {error: 'All password fields are required.'});
      }
      if (newPassword.length < 8) {
        return jsonResponse(event, 400, {error: 'New admin password must be at least 8 characters long.'});
      }
      if (newPassword !== confirmPassword) {
        return jsonResponse(event, 400, {error: 'New password and confirm password do not match.'});
      }
      const currentEmail = authCheck.session.email || store.adminEmail || '';
      if (!verifyAdminPasscode(currentPassword, currentEmail, store)) {
        return jsonResponse(event, 401, {error: 'Current administrator password is incorrect.'});
      }

      const {hash, salt} = hashSecret(newPassword);
      const nextEmail = newEmail && newEmail.length >= 3 ? newEmail : store.adminEmail || currentEmail;
      const rotateMs = Date.now();
      store.adminEmail = nextEmail;
      store.adminSecretHash = hash;
      store.adminSecretSalt = salt;
      store.adminPasswordUpdatedAt = new Date(rotateMs).toISOString();
      store.revokedAdminTokensBeforeMs = rotateMs;
      appendAudit(store, {
        action: 'ADMIN_PASSWORD_CHANGED',
        actorEmail: nextEmail || 'admin',
        targetType: 'ADMIN',
        summary: 'Administrator login password updated; prior admin sessions rotated.',
        ip,
      });
      await writeStore(store);

      const newToken = signSessionToken(
        {role: 'admin', keyId: 'admin-owner', email: nextEmail, label: 'Owner Admin', expiresAt: null},
        store,
        ADMIN_SESSION_TTL_SEC,
        rotateMs + 5,
      );
      return jsonResponse(event, 200, {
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
    }

    // --- DASHBOARD & SETTINGS ---
    if (method === 'GET' && route === '/admin/dashboard') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});

      const users = store.users || [];
      const keys = store.keys || [];
      const passwords = store.accessPasswords || [];

      let activeUsers = 0;
      let inactiveUsers = 0;
      let expiredUsers = 0;
      for (const u of users) {
        const st = computeUserStatus(u);
        if (st === 'ACTIVE') activeUsers++;
        else if (st === 'EXPIRED') expiredUsers++;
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
        }));

      return jsonResponse(event, 200, {
        serverTime: new Date().toISOString(),
        storageMode: detectStorageBackend(),
        allowDefaultDemoKeys: store.allowDefaultDemoKeys !== false,
        stats: {
          totalUsers: users.length,
          activeUsers,
          inactiveUsers,
          expiredUsers,
          totalKeys: keys.length,
          activeKeys,
          expiredKeys,
          revokedKeys,
          inactiveKeys,
          totalPasswords: passwords.length,
          activePasswords,
          expiredPasswords,
          totalSignals: (store.signals || []).length,
        },
        runningKeys: keys.filter((k) => computeCredentialStatus(k) === 'ACTIVE').map((k) => formatAdminKeyDto(k, store)),
        runningPasswords: passwords
          .filter((p) => computeCredentialStatus(p) === 'ACTIVE')
          .map((p) => formatAdminPasswordDto(p, store)),
        recentUsers,
        recentAuditLogs: (store.auditLogs || []).slice(0, 12),
      });
    }

    if (method === 'PATCH' && route === '/admin/settings') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      if (typeof body.allowDefaultDemoKeys === 'boolean') {
        store.allowDefaultDemoKeys = body.allowDefaultDemoKeys;
        appendAudit(store, {
          action: 'SYSTEM_SETTINGS_UPDATED',
          actorEmail: authCheck.session.email || 'admin',
          targetType: 'SYSTEM',
          summary: `Default fallback demo keys ${body.allowDefaultDemoKeys ? 'ENABLED' : 'DISABLED'}.`,
          ip,
        });
        await writeStore(store);
      }
      return jsonResponse(event, 200, {allowDefaultDemoKeys: store.allowDefaultDemoKeys !== false});
    }

    // --- ACCESS KEYS MANAGEMENT ---
    if (method === 'GET' && route === '/admin/keys') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      return jsonResponse(event, 200, {
        keys: store.keys.map((k) => formatAdminKeyDto(k, store)),
        serverTime: new Date().toISOString(),
      });
    }

    if (method === 'POST' && route === '/admin/keys') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});

      const label = typeof body.label === 'string' ? body.label.trim().slice(0, 48) : '';
      const customKey = typeof body.customKey === 'string' ? body.customKey.trim() : '';
      const expiresInDays =
        body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== ''
          ? Number(body.expiresInDays)
          : null;
      const customExpiresAt =
        typeof body.customExpiresAt === 'string' && body.customExpiresAt.trim()
          ? body.customExpiresAt.trim()
          : null;
      const assignEmail = typeof body.assignEmail === 'string' ? body.assignEmail.trim().toLowerCase() : '';
      const assignUserId = typeof body.assignUserId === 'string' ? body.assignUserId.trim() : '';

      if (!label) return jsonResponse(event, 400, {error: 'Key label / member name is required.'});

      let rawKey = customKey;
      if (rawKey) {
        if (rawKey.length < 6 || rawKey.length > 64) {
          return jsonResponse(event, 400, {error: 'Custom key must be between 6 and 64 characters.'});
        }
      } else {
        const s1 = crypto.randomBytes(2).toString('hex').toUpperCase();
        const s2 = crypto.randomBytes(2).toString('hex').toUpperCase();
        const s3 = crypto.randomBytes(2).toString('hex').toUpperCase();
        rawKey = `RA-${s1}-${s2}-${s3}`;
      }

      if (findMatchingAccessKey(rawKey, store) || findMatchingAccessPassword(rawKey, store)) {
        return jsonResponse(event, 409, {error: 'An identical access key or password already exists.'});
      }

      let expiresAt = null;
      if (customExpiresAt) {
        const parsedMs = Date.parse(customExpiresAt);
        if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
          return jsonResponse(event, 400, {error: 'Custom expiration date must be a valid future date.'});
        }
        expiresAt = new Date(parsedMs).toISOString();
      } else if (expiresInDays !== null && Number.isFinite(expiresInDays) && expiresInDays > 0) {
        expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();
      }

      let resolvedEmail = assignEmail || null;
      let resolvedUserId = assignUserId || null;
      if (resolvedUserId || resolvedEmail) {
        const foundUser = store.users.find(
          (u) =>
            (resolvedUserId && u.id === resolvedUserId) ||
            (resolvedEmail && u.email.toLowerCase() === resolvedEmail),
        );
        if (foundUser) {
          resolvedEmail = foundUser.email;
          resolvedUserId = foundUser.id;
        }
      }

      const {hash, salt} = hashSecret(rawKey);
      const record = {
        id: crypto.randomUUID(),
        label,
        prefix: maskSecretPrefix(rawKey),
        hash,
        salt,
        encryptedKey: encryptVaultSecret(rawKey, store),
        active: true,
        revoked: false,
        revokedAt: null,
        createdAt: new Date().toISOString(),
        expiresAt,
        lastUsedAt: null,
        boundEmail: resolvedEmail,
        assignedUserId: resolvedUserId,
      };
      store.keys.unshift(record);

      if (resolvedUserId || resolvedEmail) {
        store.users = store.users.map((u) =>
          (resolvedUserId && u.id === resolvedUserId) ||
          (resolvedEmail && u.email.toLowerCase() === resolvedEmail)
            ? {...u, assignedKeyId: record.id, assignedKeyLabel: record.label, accessExpiresAt: record.expiresAt}
            : u,
        );
      }

      appendAudit(store, {
        action: 'KEY_CREATED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'KEY',
        targetId: record.id,
        summary: `Created access key "${record.label}" (${record.prefix})${resolvedEmail ? ` assigned to ${resolvedEmail}` : ''}.`,
        ip,
      });
      await writeStore(store);

      return jsonResponse(event, 201, {
        rawKey,
        key: formatAdminKeyDto(record, store),
      });
    }

    const revealKeyMatch = route.match(/^\/admin\/keys\/([^/]+)\/reveal$/);
    if (method === 'POST' && revealKeyMatch) {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const id = decodeURIComponent(revealKeyMatch[1]);
      const record = store.keys.find((k) => k.id === id);
      if (!record) return jsonResponse(event, 404, {error: 'Access key not found.'});
      const decrypted = decryptVaultSecret(record.encryptedKey, store);
      if (!decrypted) {
        return jsonResponse(event, 422, {error: 'Key cannot be decrypted with current key. Use Change Key.'});
      }
      appendAudit(store, {
        action: 'KEY_REVEALED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'KEY',
        targetId: record.id,
        summary: `Revealed access key "${record.label}" (${record.prefix}).`,
        ip,
      });
      await writeStore(store);
      return jsonResponse(event, 200, {id: record.id, rawKey: decrypted});
    }

    const singleKeyMatch = route.match(/^\/admin\/keys\/([^/]+)$/);
    if (singleKeyMatch && method === 'PATCH') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const id = decodeURIComponent(singleKeyMatch[1]);
      const idx = store.keys.findIndex((k) => k.id === id);
      if (idx === -1) return jsonResponse(event, 404, {error: 'Access key not found.'});

      const active = typeof body.active === 'boolean' ? body.active : undefined;
      const revoke = body.revoke === true ? true : body.revoke === false ? false : undefined;
      const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 48) : undefined;
      const newKey = typeof body.newKey === 'string' ? body.newKey.trim() : '';
      const expiresInDays = body.expiresInDays;
      const customExpiresAt = typeof body.customExpiresAt === 'string' ? body.customExpiresAt.trim() : undefined;
      const assignEmail = body.assignEmail !== undefined
        ? (typeof body.assignEmail === 'string' ? body.assignEmail.trim().toLowerCase() || null : null)
        : undefined;

      if (newKey && (newKey.length < 6 || newKey.length > 64)) {
        return jsonResponse(event, 400, {error: 'New key must be between 6 and 64 characters.'});
      }

      const rec = store.keys[idx];
      let nextHash = rec.hash;
      let nextSalt = rec.salt;
      let nextEnc = rec.encryptedKey;
      let nextPrefix = rec.prefix;
      if (newKey) {
        const hs = hashSecret(newKey);
        nextHash = hs.hash;
        nextSalt = hs.salt;
        nextEnc = encryptVaultSecret(newKey, store);
        nextPrefix = maskSecretPrefix(newKey);
      }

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
      const updated = {
        ...rec,
        label: label ?? rec.label,
        hash: nextHash,
        salt: nextSalt,
        encryptedKey: nextEnc,
        prefix: nextPrefix,
        active: nextActive,
        revoked: nextRevoked,
        revokedAt: nextRevoked ? rec.revokedAt || new Date().toISOString() : null,
        expiresAt: nextExpiresAt,
        boundEmail: assignEmail !== undefined ? assignEmail : rec.boundEmail,
      };
      store.keys[idx] = updated;

      if (updated.assignedUserId || updated.boundEmail) {
        store.users = store.users.map((u) =>
          (updated.assignedUserId && u.id === updated.assignedUserId) ||
          (updated.boundEmail && u.email.toLowerCase() === updated.boundEmail.toLowerCase())
            ? {...u, assignedKeyId: updated.id, assignedKeyLabel: updated.label, accessExpiresAt: updated.expiresAt}
            : u,
        );
      }

      appendAudit(store, {
        action: updated.revoked ? 'KEY_REVOKED' : newKey ? 'KEY_CHANGED' : 'KEY_UPDATED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'KEY',
        targetId: updated.id,
        summary: `${updated.revoked ? 'Revoked' : newKey ? 'Changed secret for' : 'Updated'} access key "${updated.label}" (${updated.prefix}).`,
        ip,
      });
      await writeStore(store);

      return jsonResponse(event, 200, {
        rawKey: newKey || undefined,
        key: formatAdminKeyDto(updated, store),
      });
    }

    if (singleKeyMatch && method === 'DELETE') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const id = decodeURIComponent(singleKeyMatch[1]);
      const target = store.keys.find((k) => k.id === id);
      if (!target) return jsonResponse(event, 404, {error: 'Access key not found.'});

      store.keys = store.keys.filter((k) => k.id !== id);
      store.users = store.users.map((u) =>
        u.assignedKeyId === id ? {...u, assignedKeyId: null, assignedKeyLabel: null} : u,
      );
      appendAudit(store, {
        action: 'KEY_DELETED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'KEY',
        targetId: id,
        summary: `Permanently deleted access key "${target.label}".`,
        ip,
      });
      await writeStore(store);
      return jsonResponse(event, 200, {deleted: true});
    }

    // --- USER PANEL PASSWORDS & EXPIRATION ---
    if (method === 'GET' && route === '/admin/passwords') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      return jsonResponse(event, 200, {
        passwords: (store.accessPasswords || []).map((p) => formatAdminPasswordDto(p, store)),
        serverTime: new Date().toISOString(),
      });
    }

    if (method === 'POST' && route === '/admin/passwords') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});

      const label = typeof body.label === 'string' && body.label.trim()
        ? body.label.trim().slice(0, 64)
        : 'User Panel Access Password';
      const rawInput = typeof body.password === 'string' ? body.password.trim() : '';
      const durationDays =
        body.durationDays !== undefined && body.durationDays !== null && body.durationDays !== ''
          ? Number(body.durationDays)
          : null;
      const customExpiresAt =
        typeof body.customExpiresAt === 'string' && body.customExpiresAt.trim()
          ? body.customExpiresAt.trim()
          : null;
      const neverExpires = body.neverExpires === true;
      const replacePrevious = body.replacePrevious === true;

      let rawPassword = rawInput;
      if (!rawPassword) {
        const p1 = crypto.randomBytes(2).toString('hex').toUpperCase();
        const p2 = crypto.randomBytes(3).toString('hex').toUpperCase();
        rawPassword = `RADRACO-${p1}-${p2}`;
      }
      if (rawPassword.length < 4 || rawPassword.length > 128) {
        return jsonResponse(event, 400, {error: 'Access password must be between 4 and 128 characters.'});
      }
      if (findMatchingAccessPassword(rawPassword, store) || findMatchingAccessKey(rawPassword, store)) {
        return jsonResponse(event, 409, {error: 'An identical access password or key already exists.'});
      }

      const nowMs = Date.now();
      let expiresAt = null;
      let storedDurationDays = null;
      if (!neverExpires) {
        if (customExpiresAt) {
          const parsedMs = Date.parse(customExpiresAt);
          if (!Number.isFinite(parsedMs) || parsedMs <= nowMs) {
            return jsonResponse(event, 400, {error: 'Custom expiration date must be a valid future timestamp.'});
          }
          expiresAt = new Date(parsedMs).toISOString();
          storedDurationDays = Math.ceil((parsedMs - nowMs) / (24 * 60 * 60 * 1000));
        } else if (durationDays !== null && Number.isFinite(durationDays) && durationDays > 0) {
          expiresAt = new Date(nowMs + durationDays * 24 * 60 * 60 * 1000).toISOString();
          storedDurationDays = durationDays;
        } else {
          expiresAt = new Date(nowMs + 30 * 24 * 60 * 60 * 1000).toISOString();
          storedDurationDays = 30;
        }
      }

      if (replacePrevious) {
        store.accessPasswords = (store.accessPasswords || []).map((p) =>
          p.active && !p.revoked
            ? {...p, active: false, revoked: true, revokedAt: new Date(nowMs).toISOString()}
            : p,
        );
      }

      const {hash, salt} = hashSecret(rawPassword);
      const record = {
        id: crypto.randomUUID(),
        label,
        prefix: maskSecretPrefix(rawPassword),
        hash,
        salt,
        encryptedValue: encryptVaultSecret(rawPassword, store),
        active: true,
        revoked: false,
        revokedAt: null,
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
        expiresAt,
        durationDays: storedDurationDays,
        lastUsedAt: null,
        usageCount: 0,
        createdBy: authCheck.session.email || 'admin',
      };
      store.accessPasswords = [record, ...(store.accessPasswords || [])];
      appendAudit(store, {
        action: 'PASSWORD_CREATED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'PASSWORD',
        targetId: record.id,
        summary: `Created User Panel password "${record.label}" (${storedDurationDays ? `${storedDurationDays}d` : 'Unlimited'}).`,
        ip,
      });
      await writeStore(store);

      return jsonResponse(event, 201, {
        rawPassword,
        password: formatAdminPasswordDto(record, store),
      });
    }

    const revealPwdMatch = route.match(/^\/admin\/passwords\/([^/]+)\/reveal$/);
    if (method === 'POST' && revealPwdMatch) {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const id = decodeURIComponent(revealPwdMatch[1]);
      const record = (store.accessPasswords || []).find((p) => p.id === id);
      if (!record) return jsonResponse(event, 404, {error: 'Access password not found.'});
      const decrypted = decryptVaultSecret(record.encryptedValue, store);
      if (!decrypted) {
        return jsonResponse(event, 422, {error: 'Password cannot be decrypted with current key.'});
      }
      appendAudit(store, {
        action: 'PASSWORD_REVEALED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'PASSWORD',
        targetId: record.id,
        summary: `Revealed User Panel password "${record.label}".`,
        ip,
      });
      await writeStore(store);
      return jsonResponse(event, 200, {id: record.id, rawPassword: decrypted});
    }

    const singlePwdMatch = route.match(/^\/admin\/passwords\/([^/]+)$/);
    if (singlePwdMatch && method === 'PATCH') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const id = decodeURIComponent(singlePwdMatch[1]);
      const list = store.accessPasswords || [];
      const idx = list.findIndex((p) => p.id === id);
      if (idx === -1) return jsonResponse(event, 404, {error: 'Access password not found.'});

      const rec = list[idx];
      const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 64) : undefined;
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword.trim() : '';
      const active = typeof body.active === 'boolean' ? body.active : undefined;
      const revoke = body.revoke === true ? true : body.revoke === false ? false : undefined;
      const durationDays = body.durationDays;
      const customExpiresAt = typeof body.customExpiresAt === 'string' ? body.customExpiresAt.trim() : undefined;
      const neverExpires = body.neverExpires === true;

      if (newPassword && (newPassword.length < 4 || newPassword.length > 128)) {
        return jsonResponse(event, 400, {error: 'Password must be between 4 and 128 characters.'});
      }

      let nextHash = rec.hash;
      let nextSalt = rec.salt;
      let nextEnc = rec.encryptedValue;
      let nextPrefix = rec.prefix;
      if (newPassword) {
        const hs = hashSecret(newPassword);
        nextHash = hs.hash;
        nextSalt = hs.salt;
        nextEnc = encryptVaultSecret(newPassword, store);
        nextPrefix = maskSecretPrefix(newPassword);
      }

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

      const updated = {
        ...rec,
        label: label ?? rec.label,
        hash: nextHash,
        salt: nextSalt,
        encryptedValue: nextEnc,
        prefix: nextPrefix,
        active: nextActive,
        revoked: nextRevoked,
        revokedAt: nextRevoked ? rec.revokedAt || new Date().toISOString() : null,
        expiresAt: nextExpiresAt,
        durationDays: nextDurationDays,
        updatedAt: new Date().toISOString(),
      };
      list[idx] = updated;
      store.accessPasswords = list;

      appendAudit(store, {
        action: updated.revoked ? 'PASSWORD_REVOKED' : newPassword ? 'PASSWORD_CHANGED' : 'PASSWORD_UPDATED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'PASSWORD',
        targetId: updated.id,
        summary: `${updated.revoked ? 'Revoked' : newPassword ? 'Changed' : 'Updated'} User Panel password "${updated.label}".`,
        ip,
      });
      await writeStore(store);

      return jsonResponse(event, 200, {
        rawPassword: newPassword || undefined,
        password: formatAdminPasswordDto(updated, store),
      });
    }

    if (singlePwdMatch && method === 'DELETE') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const id = decodeURIComponent(singlePwdMatch[1]);
      const target = (store.accessPasswords || []).find((p) => p.id === id);
      if (!target) return jsonResponse(event, 404, {error: 'Access password not found.'});
      store.accessPasswords = (store.accessPasswords || []).filter((p) => p.id !== id);
      appendAudit(store, {
        action: 'PASSWORD_DELETED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'PASSWORD',
        targetId: id,
        summary: `Deleted User Panel password "${target.label}".`,
        ip,
      });
      await writeStore(store);
      return jsonResponse(event, 200, {deleted: true});
    }

    // --- USER MANAGEMENT ---
    if (method === 'GET' && route === '/admin/users') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});

      const q = String(event.queryStringParameters?.q || '').trim().toLowerCase();
      const statusFilter = String(event.queryStringParameters?.status || '').trim().toUpperCase();
      const keysById = new Map(store.keys.map((k) => [k.id, k]));
      const pwdsById = new Map((store.accessPasswords || []).map((p) => [p.id, p]));

      const signalCounts = new Map();
      for (const sig of store.signals || []) {
        const owner = sig.userId || sig.email;
        if (owner) signalCounts.set(owner, (signalCounts.get(owner) || 0) + 1);
      }

      let mapped = (store.users || []).map((u) => {
        const computedStatus = computeUserStatus(u);
        let keyStatus = 'NONE';
        let keyPrefix = null;
        let keyExpiresAt = u.accessExpiresAt;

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
            (u.name || '').toLowerCase().includes(q) ||
            u.id.toLowerCase().includes(q),
        );
      }
      if (statusFilter && statusFilter !== 'ALL') {
        mapped = mapped.filter((u) => u.computedStatus === statusFilter);
      }

      return jsonResponse(event, 200, {users: mapped, serverTime: new Date().toISOString()});
    }

    const singleUserMatch = route.match(/^\/admin\/users\/([^/]+)$/);
    if (singleUserMatch && method === 'GET') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const id = decodeURIComponent(singleUserMatch[1]);
      const user = (store.users || []).find((u) => u.id === id);
      if (!user) return jsonResponse(event, 404, {error: 'User account not found.'});
      const signalCount = (store.signals || []).filter((s) => s.userId === user.id || s.email === user.email).length;
      return jsonResponse(event, 200, {
        user: {
          ...user,
          computedStatus: computeUserStatus(user),
          remainingDays: computeRemainingDays(user.accessExpiresAt),
          signalCount,
        },
      });
    }

    if (singleUserMatch && method === 'PATCH') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      const id = decodeURIComponent(singleUserMatch[1]);
      const idx = (store.users || []).findIndex((u) => u.id === id || u.email.toLowerCase() === id.toLowerCase());
      if (idx === -1) return jsonResponse(event, 404, {error: 'User account not found.'});

      const nextStatusRaw = typeof body.status === 'string' ? body.status.trim().toUpperCase() : undefined;
      if (nextStatusRaw && !['ACTIVE', 'INACTIVE', 'REVOKED'].includes(nextStatusRaw)) {
        return jsonResponse(event, 400, {error: 'Invalid account status. Use ACTIVE, INACTIVE, or REVOKED.'});
      }

      const assignKeyId = body.assignKeyId !== undefined
        ? (typeof body.assignKeyId === 'string' ? body.assignKeyId.trim() || null : null)
        : undefined;
      let assignedKeyRecord = null;
      if (assignKeyId) {
        assignedKeyRecord = store.keys.find((k) => k.id === assignKeyId);
        if (!assignedKeyRecord) return jsonResponse(event, 404, {error: 'Selected access key not found.'});
      }

      const u = store.users[idx];
      let nextExpiresAt = u.accessExpiresAt;
      const customExpiresAt = typeof body.customExpiresAt === 'string' ? body.customExpiresAt.trim() : undefined;
      const expiresInDays = body.expiresInDays;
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

      const updated = {
        ...u,
        status: nextStatusRaw || u.status,
        assignedKeyId: nextKeyId,
        assignedKeyLabel: nextKeyLabel,
        accessExpiresAt: nextExpiresAt,
      };
      store.users[idx] = updated;

      if (assignedKeyRecord) {
        store.keys = store.keys.map((k) =>
          k.id === assignedKeyRecord.id
            ? {...k, boundEmail: updated.email, assignedUserId: updated.id}
            : k,
        );
      }

      appendAudit(store, {
        action: updated.status === 'REVOKED' ? 'USER_REVOKED' : updated.status === 'INACTIVE' ? 'USER_DEACTIVATED' : 'USER_UPDATED',
        actorEmail: authCheck.session.email || 'admin',
        targetType: 'USER',
        targetId: updated.id,
        summary: `Updated user ${updated.email} -> Status: ${computeUserStatus(updated)}.`,
        ip,
      });
      await writeStore(store);

      return jsonResponse(event, 200, {
        user: {
          ...updated,
          computedStatus: computeUserStatus(updated),
          remainingDays: computeRemainingDays(updated.accessExpiresAt),
        },
      });
    }

    // --- AUDIT LOGS ---
    if (method === 'GET' && route === '/admin/audit-logs') {
      const authCheck = requireAdminSession(event, store);
      if (!authCheck.ok) return jsonResponse(event, authCheck.statusCode, {error: authCheck.error});
      return jsonResponse(event, 200, {logs: (store.auditLogs || []).slice(0, 150)});
    }

    // --- MEMBER VERIFICATION COMPATIBILITY ENDPOINTS ---
    if (method === 'POST' && route === '/auth/verify-key') {
      const accessKey = typeof body.accessKey === 'string' ? body.accessKey.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const userId = typeof body.userId === 'string' && body.userId.trim()
        ? body.userId.trim()
        : crypto.createHash('sha256').update(email || 'anon').digest('hex');

      if (!accessKey || accessKey.length < 4 || !email) {
        return jsonResponse(event, 400, {error: 'Valid Google email and Access Key are required.'});
      }

      const existingUser = store.users.find((u) => u.id === userId || u.email.toLowerCase() === email);
      if (existingUser) {
        if (existingUser.status === 'REVOKED') return jsonResponse(event, 403, {error: 'Account access revoked.'});
        if (existingUser.status === 'INACTIVE') return jsonResponse(event, 403, {error: 'Account deactivated.'});
        if (isExpiredTimestamp(existingUser.accessExpiresAt)) {
          return jsonResponse(event, 403, {error: 'Account access has expired.'});
        }
      }

      const matchedKey = findMatchingAccessKey(accessKey, store);
      if (matchedKey) {
        if (matchedKey.revoked || !matchedKey.active) return jsonResponse(event, 403, {error: 'Access Key disabled or revoked.'});
        if (isExpiredTimestamp(matchedKey.expiresAt)) return jsonResponse(event, 403, {error: 'Access Key expired.'});
        if (matchedKey.boundEmail && matchedKey.boundEmail.toLowerCase() !== email) {
          return jsonResponse(event, 403, {error: 'Access Key bound to another Google account.'});
        }

        const nowIso = new Date().toISOString();
        matchedKey.boundEmail = matchedKey.boundEmail || email;
        matchedKey.assignedUserId = matchedKey.assignedUserId || (existingUser?.id || userId);
        matchedKey.lastUsedAt = nowIso;

        const uid = existingUser?.id || userId;
        const expiresAt = matchedKey.expiresAt || existingUser?.accessExpiresAt || null;
        if (existingUser) {
          existingUser.assignedKeyId = matchedKey.id;
          existingUser.assignedKeyLabel = matchedKey.label;
          existingUser.accessExpiresAt = expiresAt;
          existingUser.lastLoginAt = nowIso;
          existingUser.lastActiveAt = nowIso;
        } else {
          store.users.unshift({
            id: uid,
            email,
            name: email.split('@')[0],
            picture: '',
            status: 'ACTIVE',
            assignedKeyId: matchedKey.id,
            assignedKeyLabel: matchedKey.label,
            accessExpiresAt: expiresAt,
            registeredAt: nowIso,
            lastLoginAt: nowIso,
            lastActiveAt: nowIso,
          });
        }
        await writeStore(store);

        const token = signSessionToken(
          {role: 'member', keyId: matchedKey.id, userId: uid, email, label: matchedKey.label, expiresAt},
          store,
          MEMBER_SESSION_TTL_SEC,
        );
        return jsonResponse(event, 200, {
          token,
          session: {role: 'member', keyId: matchedKey.id, userId: uid, email, label: matchedKey.label, expiresAt},
        });
      }

      const matchedPwd = findMatchingAccessPassword(accessKey, store);
      if (matchedPwd) {
        if (matchedPwd.revoked || !matchedPwd.active) return jsonResponse(event, 403, {error: 'Access Password revoked or disabled.'});
        if (isExpiredTimestamp(matchedPwd.expiresAt)) return jsonResponse(event, 403, {error: 'Access Password expired.'});

        const nowIso = new Date().toISOString();
        matchedPwd.lastUsedAt = nowIso;
        matchedPwd.usageCount = (matchedPwd.usageCount || 0) + 1;
        const uid = existingUser?.id || userId;
        const keyRef = `${PASSWORD_KEY_PREFIX}${matchedPwd.id}`;
        const expiresAt = matchedPwd.expiresAt || existingUser?.accessExpiresAt || null;

        if (existingUser) {
          existingUser.assignedKeyId = keyRef;
          existingUser.assignedKeyLabel = matchedPwd.label;
          existingUser.accessExpiresAt = expiresAt;
          existingUser.lastLoginAt = nowIso;
          existingUser.lastActiveAt = nowIso;
        } else {
          store.users.unshift({
            id: uid,
            email,
            name: email.split('@')[0],
            picture: '',
            status: 'ACTIVE',
            assignedKeyId: keyRef,
            assignedKeyLabel: matchedPwd.label,
            accessExpiresAt: expiresAt,
            registeredAt: nowIso,
            lastLoginAt: nowIso,
            lastActiveAt: nowIso,
          });
        }
        await writeStore(store);

        const token = signSessionToken(
          {role: 'member', keyId: keyRef, userId: uid, email, label: matchedPwd.label, expiresAt},
          store,
          MEMBER_SESSION_TTL_SEC,
        );
        return jsonResponse(event, 200, {
          token,
          session: {role: 'member', keyId: keyRef, userId: uid, email, label: matchedPwd.label, expiresAt},
        });
      }

      const candidates = getConfiguredEnvAccessCandidates(store);
      if (candidates.some((c) => timingSafeEqualString(accessKey, c))) {
        const uid = existingUser?.id || userId;
        const token = signSessionToken(
          {role: 'member', keyId: ENV_ACCESS_KEY_ID, userId: uid, email, label: 'Authorized Member', expiresAt: null},
          store,
          MEMBER_SESSION_TTL_SEC,
        );
        return jsonResponse(event, 200, {
          token,
          session: {role: 'member', keyId: ENV_ACCESS_KEY_ID, userId: uid, email, label: 'Authorized Member', expiresAt: null},
        });
      }

      return jsonResponse(event, 401, {error: 'Invalid Access Key or Password.'});
    }

    return jsonResponse(event, 404, {error: `Unknown API route: ${method} ${route}`});
  } catch (err) {
    console.error('[RA-DRACO-ADMIN Netlify API Error]', err);
    return jsonResponse(event, 500, {
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
}
