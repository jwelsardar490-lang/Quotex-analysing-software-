import {AsyncLocalStorage} from 'node:async_hooks';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AccessKeyRecord,
  AdminAuditLogRecord,
  GeneratedSignalRecord,
  StoreData,
  UserAccessPasswordRecord,
  UserAccountRecord,
} from './types.ts';

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), 'server', 'data');
const DEFAULT_STORE_PATH = path.resolve(DEFAULT_DATA_DIR, 'store.json');

export interface RequestUserContext {
  userId?: string;
  email?: string;
  keyId?: string;
}

export const requestUserContextStorage = new AsyncLocalStorage<RequestUserContext>();

function resolveStorePaths(): {dataDir: string; storePath: string} {
  const override = (process.env.RA_STORE_PATH || '').trim();
  if (!override) {
    return {dataDir: DEFAULT_DATA_DIR, storePath: DEFAULT_STORE_PATH};
  }
  const resolved = path.resolve(override);
  return {
    dataDir: path.dirname(resolved),
    storePath: resolved,
  };
}

// Verify default path stays strictly inside DEFAULT_DATA_DIR
if (!DEFAULT_STORE_PATH.startsWith(DEFAULT_DATA_DIR + path.sep)) {
  throw new Error('Invalid store path configuration.');
}

const DEFAULT_STORE: StoreData = {
  adminEmail: null,
  adminSecretHash: null,
  adminSecretSalt: null,
  adminLastLoginAt: null,
  adminPasswordUpdatedAt: null,
  revokedAdminTokensBeforeMs: null,
  revokedAdminJtis: [],
  allowDefaultDemoKeys: true,
  keys: [],
  accessPasswords: [],
  users: [],
  auditLogs: [],
  signals: [],
  memberIdentities: [],
  experiencePreferences: {},
  clientReviews: [],
};

function ensureDataDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, {recursive: true});
  }
}

function isSettledSignalRecord(s: GeneratedSignalRecord): boolean {
  if (s.resultType && s.resultType !== 'PENDING') return true;
  if (s.outcome && s.outcome !== 'PENDING') return true;
  return false;
}

function deduplicateSignals(list: GeneratedSignalRecord[]): GeneratedSignalRecord[] {
  const byId = new Map<string, GeneratedSignalRecord>();
  const orderedIds: string[] = [];

  for (const item of list) {
    if (!item || typeof item.id !== 'string' || !item.id) continue;
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, item);
      orderedIds.push(item.id);
    } else if (!isSettledSignalRecord(prev) && isSettledSignalRecord(item)) {
      byId.set(item.id, item);
    }
  }

  return orderedIds.map((id) => byId.get(id)!);
}

export function readStore(): StoreData {
  const {dataDir, storePath} = resolveStorePaths();
  ensureDataDir(dataDir);
  if (!fs.existsSync(storePath)) {
    writeStore(DEFAULT_STORE);
    return structuredClone(DEFAULT_STORE);
  }
  try {
    const raw = fs.readFileSync(storePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    return {
      adminEmail: typeof parsed.adminEmail === 'string' ? parsed.adminEmail : null,
      adminSecretHash: typeof parsed.adminSecretHash === 'string' ? parsed.adminSecretHash : null,
      adminSecretSalt: typeof parsed.adminSecretSalt === 'string' ? parsed.adminSecretSalt : null,
      adminLastLoginAt: typeof parsed.adminLastLoginAt === 'string' ? parsed.adminLastLoginAt : null,
      adminPasswordUpdatedAt:
        typeof parsed.adminPasswordUpdatedAt === 'string' ? parsed.adminPasswordUpdatedAt : null,
      revokedAdminTokensBeforeMs:
        typeof parsed.revokedAdminTokensBeforeMs === 'number' ? parsed.revokedAdminTokensBeforeMs : null,
      revokedAdminJtis: Array.isArray(parsed.revokedAdminJtis) ? parsed.revokedAdminJtis : [],
      allowDefaultDemoKeys:
        typeof parsed.allowDefaultDemoKeys === 'boolean' ? parsed.allowDefaultDemoKeys : true,
      keys: Array.isArray(parsed.keys) ? parsed.keys : [],
      accessPasswords: Array.isArray(parsed.accessPasswords) ? parsed.accessPasswords : [],
      users: Array.isArray(parsed.users) ? parsed.users : [],
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      signals: Array.isArray(parsed.signals) ? deduplicateSignals(parsed.signals) : [],
      memberIdentities: Array.isArray(parsed.memberIdentities) ? parsed.memberIdentities : [],
      experiencePreferences:
        parsed.experiencePreferences &&
        typeof parsed.experiencePreferences === 'object' &&
        !Array.isArray(parsed.experiencePreferences)
          ? parsed.experiencePreferences
          : {},
      clientReviews: Array.isArray(parsed.clientReviews) ? parsed.clientReviews : [],
    };
  } catch {
    return structuredClone(DEFAULT_STORE);
  }
}

export function writeStore(data: StoreData): void {
  const {dataDir, storePath} = resolveStorePaths();
  ensureDataDir(dataDir);
  const nonce = `${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tempPath = path.resolve(dataDir, `store.${process.pid}.${nonce}.tmp`);
  if (!tempPath.startsWith(dataDir + path.sep)) {
    throw new Error('Invalid temp store path.');
  }
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tempPath, storePath);
}

export function saveKeyRecord(record: AccessKeyRecord): void {
  const store = readStore();
  store.keys.unshift(record);
  writeStore(store);
}

export function updateKeyRecord(
  id: string,
  updater: (k: AccessKeyRecord) => AccessKeyRecord,
): AccessKeyRecord | null {
  const store = readStore();
  const idx = store.keys.findIndex((k) => k.id === id);
  if (idx === -1) return null;
  store.keys[idx] = updater(store.keys[idx]);
  writeStore(store);
  return store.keys[idx];
}

export function deleteKeyRecord(id: string): boolean {
  const store = readStore();
  const prevLen = store.keys.length;
  store.keys = store.keys.filter((k) => k.id !== id);
  if (store.keys.length === prevLen) return false;
  if (store.users) {
    store.users = store.users.map((u) =>
      u.assignedKeyId === id ? {...u, assignedKeyId: null, assignedKeyLabel: null} : u,
    );
  }
  writeStore(store);
  return true;
}

export function saveAccessPasswordRecord(record: UserAccessPasswordRecord): void {
  const store = readStore();
  const list = store.accessPasswords || [];
  list.unshift(record);
  store.accessPasswords = list;
  writeStore(store);
}

export function updateAccessPasswordRecord(
  id: string,
  updater: (p: UserAccessPasswordRecord) => UserAccessPasswordRecord,
): UserAccessPasswordRecord | null {
  const store = readStore();
  const list = store.accessPasswords || [];
  const idx = list.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  list[idx] = updater(list[idx]);
  store.accessPasswords = list;
  writeStore(store);
  return list[idx];
}

export function deleteAccessPasswordRecord(id: string): boolean {
  const store = readStore();
  const list = store.accessPasswords || [];
  const next = list.filter((p) => p.id !== id);
  if (next.length === list.length) return false;
  store.accessPasswords = next;
  writeStore(store);
  return true;
}

export function upsertUserAccount(params: {
  id: string;
  email: string;
  name?: string;
  picture?: string;
  assignedKeyId?: string | null;
  assignedKeyLabel?: string | null;
  accessExpiresAt?: string | null;
  touchLogin?: boolean;
}): UserAccountRecord {
  const store = readStore();
  const users = store.users || [];
  const cleanEmail = params.email.trim().toLowerCase();
  const nowIso = new Date().toISOString();

  const idx = users.findIndex((u) => u.id === params.id || u.email.toLowerCase() === cleanEmail);
  if (idx !== -1) {
    const prev = users[idx];
    const updated: UserAccountRecord = {
      ...prev,
      id: params.id || prev.id,
      email: cleanEmail,
      name: prev.profileCustomized ? prev.name : params.name?.trim() || prev.name,
      picture: prev.profileCustomized
        ? prev.picture
        : params.picture !== undefined && params.picture !== ''
          ? params.picture
          : prev.picture,
      assignedKeyId: params.assignedKeyId !== undefined ? params.assignedKeyId : prev.assignedKeyId,
      assignedKeyLabel:
        params.assignedKeyLabel !== undefined ? params.assignedKeyLabel : prev.assignedKeyLabel,
      accessExpiresAt:
        params.accessExpiresAt !== undefined ? params.accessExpiresAt : prev.accessExpiresAt,
      lastLoginAt: params.touchLogin ? nowIso : prev.lastLoginAt,
      lastActiveAt: nowIso,
    };
    users[idx] = updated;
    store.users = users;
    writeStore(store);
    return updated;
  }

  const created: UserAccountRecord = {
    id: params.id || crypto.createHash('sha256').update(cleanEmail).digest('hex'),
    email: cleanEmail,
    name: params.name?.trim() || cleanEmail.split('@')[0],
    picture: params.picture || '',
    status: 'ACTIVE',
    assignedKeyId: params.assignedKeyId ?? null,
    assignedKeyLabel: params.assignedKeyLabel ?? null,
    accessExpiresAt: params.accessExpiresAt ?? null,
    registeredAt: nowIso,
    lastLoginAt: params.touchLogin ? nowIso : null,
    lastActiveAt: nowIso,
  };
  users.unshift(created);
  store.users = users;
  writeStore(store);
  return created;
}

export function updateUserAccount(
  userIdOrEmail: string,
  updater: (u: UserAccountRecord) => UserAccountRecord,
): UserAccountRecord | null {
  const store = readStore();
  const users = store.users || [];
  const lower = userIdOrEmail.trim().toLowerCase();
  const idx = users.findIndex((u) => u.id === userIdOrEmail || u.email.toLowerCase() === lower);
  if (idx === -1) return null;
  users[idx] = updater(users[idx]);
  store.users = users;
  writeStore(store);
  return users[idx];
}

export function appendAuditLog(entry: Omit<AdminAuditLogRecord, 'id' | 'createdAt'>): AdminAuditLogRecord {
  const store = readStore();
  const logs = store.auditLogs || [];
  const record: AdminAuditLogRecord = {
    id: crypto.randomUUID(),
    action: entry.action,
    actorId: entry.actorId ?? 'admin-owner',
    actorEmail: entry.actorEmail,
    targetType: entry.targetType,
    targetId: entry.targetId ?? null,
    summary: entry.summary,
    status: entry.status ?? 'SUCCESS',
    createdAt: new Date().toISOString(),
    ip: entry.ip ?? null,
  };
  logs.unshift(record);
  if (logs.length > 500) {
    store.auditLogs = logs.slice(0, 500);
  } else {
    store.auditLogs = logs;
  }
  writeStore(store);
  return record;
}

export function saveSignalRecord(signal: GeneratedSignalRecord): void {
  const ctx = requestUserContextStorage.getStore();
  const enrichedSignal: GeneratedSignalRecord = {
    ...signal,
    userId: signal.userId || ctx?.userId,
    email: signal.email || ctx?.email,
    keyId: signal.keyId || ctx?.keyId || 'member',
  };

  const store = readStore();
  const existingIdx = store.signals.findIndex((s) => s.id === enrichedSignal.id);
  if (existingIdx !== -1) {
    const existing = store.signals[existingIdx];
    // Never overwrite an already settled outcome with a PENDING or less complete snapshot
    if (isSettledSignalRecord(existing) && !isSettledSignalRecord(enrichedSignal)) {
      return;
    }
    store.signals[existingIdx] = enrichedSignal;
  } else {
    store.signals.unshift(enrichedSignal);
  }
  // Keep latest 250 persistent signals without erasing settled outcomes
  if (store.signals.length > 250) {
    store.signals = store.signals.slice(0, 250);
  }
  writeStore(store);
}

export function updateSignalRecord(
  id: string,
  updater: (s: GeneratedSignalRecord) => GeneratedSignalRecord,
): GeneratedSignalRecord | null {
  const store = readStore();
  const idx = store.signals.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  store.signals[idx] = updater(store.signals[idx]);
  writeStore(store);
  return store.signals[idx];
}

export function deleteSignalRecord(id: string, clientUserId?: string, clientEmail?: string): boolean {
  const store = readStore();
  const target = store.signals.find((s) => s.id === id);
  if (!target) return false;
  if (clientUserId || clientEmail) {
    const matchesUser =
      (clientUserId && target.userId === clientUserId) ||
      (clientEmail && target.email === clientEmail);
    if (!matchesUser) {
      return false;
    }
  }
  const prevLen = store.signals.length;
  store.signals = store.signals.filter((s) => s.id !== id);
  if (store.signals.length === prevLen) return false;
  writeStore(store);
  return true;
}

export function clearAllSignals(clientUserId?: string, clientEmail?: string): number {
  const store = readStore();
  const prevLen = store.signals.length;
  if (clientUserId || clientEmail) {
    store.signals = store.signals.filter((s) => {
      const matchesUser =
        (clientUserId && s.userId === clientUserId) ||
        (clientEmail && s.email === clientEmail);
      return !matchesUser;
    });
  } else {
    store.signals = [];
  }
  const removed = prevLen - store.signals.length;
  writeStore(store);
  return removed;
}
