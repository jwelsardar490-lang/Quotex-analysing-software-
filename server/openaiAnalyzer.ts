import crypto from 'crypto';
import type {AiValidationStatus} from './types.ts';

const DEFAULT_OPENAI_TIMEOUT_MS = 56_000;
const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const QUOTA_EXHAUSTED_COOLDOWN_MS = 10 * 60_000;
const TRANSIENT_UNAVAILABLE_COOLDOWN_MS = 20_000;
const MIN_RETRY_AFTER_MS = 5_000;
const MAX_RETRY_AFTER_MS = 15 * 60_000;

export type OpenAiKeySlot = 'KEY_1' | 'KEY_2' | 'KEY_3' | 'KEY_4' | 'KEY_5';
const OPENAI_SLOTS: readonly OpenAiKeySlot[] = ['KEY_1', 'KEY_2', 'KEY_3', 'KEY_4', 'KEY_5'];

export interface OpenAiCallRequest {
  prompt: string;
  systemInstruction: string;
  jsonSchema: Record<string, unknown>;
  imageDataUrl?: string;
  timeoutMs?: number;
}

export interface OpenAiCallResponse {
  ok: boolean;
  status: Exclude<AiValidationStatus, 'SKIPPED'>;
  rawText?: string;
  modelUsed: string | null;
  keySlotUsed?: OpenAiKeySlot | null;
  errorMessage?: string;
}

export interface OpenAiKeySlotHealth {
  slot: OpenAiKeySlot;
  configured: boolean;
  envVarName: string | null;
  status: 'UNCONFIGURED' | 'READY' | 'AUTH_ERROR' | 'RATE_LIMITED' | 'UNAVAILABLE';
  cooldownRemainingSec: number;
  totalRequests: number;
  lastSuccessAt: string | null;
  lastError: string | null;
}

export interface OpenAiConnectionProbe {
  configured: boolean;
  connected: boolean;
  status: 'CONNECTED' | 'KEY_MISSING' | 'AUTH_ERROR' | 'RATE_LIMITED' | 'UNAVAILABLE';
  message: string;
  envVarName: string | null;
  checkedAt: string;
  keysConfigured: number;
  activeKeySlot: OpenAiKeySlot | null;
  key1: OpenAiKeySlotHealth;
  key2: OpenAiKeySlotHealth;
}

export type OpenAiDiagnosticStatus =
  | 'SECRET_MISSING'
  | 'AUTHENTICATION_FAILED'
  | 'MODEL_NOT_AVAILABLE'
  | 'API_ACCESS_OR_BILLING_ERROR'
  | 'CONNECTION_FAILED'
  | 'CONNECTION_SUCCESS';

export interface OpenAiKeyDiagnosticResult {
  slot: OpenAiKeySlot;
  configured: boolean;
  envVarName: string | null;
  status: OpenAiDiagnosticStatus;
  testedModel: string | null;
  httpStatus: number | null;
  errorCode: string | null;
  message: string;
}

export interface OpenAiDiagnosticReport {
  status: OpenAiDiagnosticStatus;
  detectedSecretNames: string[];
  keysConfigured: number;
  activeSlot: OpenAiKeySlot | null;
  failoverReady: boolean;
  key1: OpenAiKeyDiagnosticResult;
  key2: OpenAiKeyDiagnosticResult;
  testedSecretName: string | null;
  testedModel: string | null;
  httpStatus: number | null;
  errorCode: string | null;
  message: string;
  checkedAt: string;
}

export type OpenAiTestCaller = (
  args: OpenAiCallRequest & {
    models: string[];
    slot: OpenAiKeySlot;
    envVarName: string;
  },
) => Promise<{
  httpStatus: number;
  bodyText: string;
  modelUsed?: string;
  headers?: Record<string, string | undefined>;
}>;

let testOpenAiCaller: OpenAiTestCaller | null = null;

export function setOpenAiTestCaller(caller: OpenAiTestCaller | null): void {
  testOpenAiCaller = caller;
}

const SLOT_1_ENV_VAR_CANDIDATES = [
  'OPENAI_KEY',
  'OPENAI_API_KEY',
  'OPENAI_API_KEY_1',
  'OPENAI_KEY_1',
  'OPENAI_API_KEY1',
  'OPENAI_KEY1',
  'OPENAI_PRIMARY_API_KEY',
  'OPEN_AI_API_KEY',
  'OPENAI_SECRET_KEY',
  'CHATGPT_API_KEY',
  'CHATGPT_KEY',
  'OPENAI_API',
  'OPENAI_TOKEN',
] as const;

const SLOT_2_ENV_VAR_CANDIDATES = [
  'OPENAI_API_KEY_2',
  'OPENAI_KEY_2',
  'OPENAI_API_KEY2',
  'OPENAI_KEY2',
  'OPENAI_SECOND_API_KEY',
  'OPENAI_SECONDARY_API_KEY',
  'OPENAI_BACKUP_API_KEY',
  'OPENAI_FALLBACK_API_KEY',
  'CHATGPT_API_KEY_2',
  'CHATGPT_KEY_2',
] as const;

const NON_KEY_OPENAI_CONFIG_VARS = new Set([
  'OPENAI_MODEL',
  'OPENAI_BASE_URL',
  'OPENAI_API_BASE',
  'OPENAI_ORG_ID',
  'OPENAI_ORGANIZATION',
  'OPENAI_PROJECT_ID',
  'OPENAI_PROJECT',
]);

interface ConfiguredOpenAiSlot {
  slot: OpenAiKeySlot;
  apiKey: string;
  envVarName: string;
  fingerprint: string;
}

interface OpenAiKeyRuntimeState {
  fingerprint: string;
  envVarName: string;
  invalidated: boolean;
  rateLimitedUntil: number;
  unavailableUntil: number;
  status: OpenAiKeySlotHealth['status'];
  totalRequests: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}

const makeEmptyKeyState = (): OpenAiKeyRuntimeState => ({
  fingerprint: '',
  envVarName: '',
  invalidated: false,
  rateLimitedUntil: 0,
  unavailableUntil: 0,
  status: 'UNCONFIGURED',
  totalRequests: 0,
  lastError: null,
  lastSuccessAt: null,
});

const keyStates: Record<OpenAiKeySlot, OpenAiKeyRuntimeState> = {
  KEY_1: makeEmptyKeyState(),
  KEY_2: makeEmptyKeyState(),
  KEY_3: makeEmptyKeyState(),
  KEY_4: makeEmptyKeyState(),
  KEY_5: makeEmptyKeyState(),
};

let cachedProbe: {
  keyFingerprint: string;
  checkedAtMs: number;
  value: OpenAiConnectionProbe;
} | null = null;
const PROBE_CACHE_TTL_MS = 45_000;

export function resetOpenAiRuntimeState(): void {
  for (const slot of OPENAI_SLOTS) {
    keyStates[slot] = makeEmptyKeyState();
  }
  cachedProbe = null;
}

function fingerprintKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
}

function sanitizeRawOpenAiKey(raw: string): string {
  let clean = raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!clean || clean === 'undefined' || clean === 'null') return '';
  clean = clean.replace(/^['"`“”‘’]+|['"`“”‘’]+$/g, '').trim();
  clean = clean
    .replace(
      /^(?:OPENAI_API_KEY_1|OPENAI_API_KEY_2|OPENAI_API_KEY|CHATGPT_API_KEY_2|CHATGPT_API_KEY|OPENAI_KEY_1|OPENAI_KEY_2|OPENAI_KEY|OPEN_AI_API_KEY|OPENAI_SECRET_KEY|OPENAI_SECOND_API_KEY|OPENAI_SECONDARY_API_KEY|OPENAI_BACKUP_API_KEY)\s*=\s*/i,
      '',
    )
    .trim();
  clean = clean.replace(/^Authorization\s*:\s*/i, '').trim();
  clean = clean.replace(/^Bearer\s+/i, '').trim();
  clean = clean.replace(/^['"`“”‘’]+|['"`“”‘’]+$/g, '').trim();
  clean = clean.replace(/\s+#.*$/, '').trim();
  clean = clean.replace(/\s+/g, '');
  if (!clean || clean === 'undefined' || clean === 'null' || clean.length < 12) return '';
  if (/^(your_|replace_|enter_|placeholder|sk-x{4,}$|sk-your)/i.test(clean)) return '';
  return clean;
}

function extractSanitizedKeysFromEnvValue(raw: string): string[] {
  const parts = raw.split(/[\r\n,]+/);
  const keys: string[] = [];
  for (const part of parts) {
    const cleaned = sanitizeRawOpenAiKey(part);
    if (cleaned && !keys.includes(cleaned)) {
      keys.push(cleaned);
    }
  }
  return keys;
}

function diagnoseNonOpenAiKeyFormat(apiKey: string, envVarName = 'OPENAI_API_KEY'): string | null {
  if (/^AIza[0-9A-Za-z_-]{10,}$/.test(apiKey)) {
    return `${envVarName} contains a Google/Gemini key (AIza...), not an OpenAI secret key (sk-...). Update ${envVarName} in Settings > Secrets.`;
  }
  if (/^sk-or-/i.test(apiKey)) {
    return `${envVarName} contains an OpenRouter key (sk-or-...), not a direct OpenAI API key (sk-...). Update ${envVarName} in Settings > Secrets.`;
  }
  if (/(\*{3,}|\.{3}|•{2,})/.test(apiKey)) {
    return `${envVarName} appears masked (contains * or •). Paste the full secret key from platform.openai.com/api-keys in Settings > Secrets.`;
  }
  if (!/^sk-/i.test(apiKey)) {
    return `${envVarName} format is invalid (expected an OpenAI key starting with sk-). Update ${envVarName} in Settings > Secrets.`;
  }
  return null;
}

function pickFirstSlotCandidate(names: readonly string[]): {envVarName: string; keys: string[]} | null {
  for (const name of names) {
    const raw = process.env[name];
    if (!raw || !raw.trim()) continue;
    const keys = extractSanitizedKeysFromEnvValue(raw);
    if (keys.length > 0) {
      return {envVarName: name, keys};
    }
  }
  return null;
}

export function getDetectedOpenAiKeyEnvNames(): string[] {
  return Object.keys(process.env)
    .filter(
      (name) =>
        /(OPENAI|OPEN_AI|CHATGPT)/i.test(name) &&
        /(key|api|token|secret)/i.test(name) &&
        !NON_KEY_OPENAI_CONFIG_VARS.has(name.toUpperCase()),
    )
    .filter((name) => Boolean((process.env[name] || '').trim()))
    .sort();
}

function syncOpenAiKeySlots(): ConfiguredOpenAiSlot[] {
  const slot1Pick = pickFirstSlotCandidate(SLOT_1_ENV_VAR_CANDIDATES);
  const slot2Pick = pickFirstSlotCandidate(SLOT_2_ENV_VAR_CANDIDATES);

  const assignments: Record<OpenAiKeySlot, {envVarName: string; apiKey: string} | null> = {
    KEY_1: slot1Pick ? {envVarName: slot1Pick.envVarName, apiKey: slot1Pick.keys[0]} : null,
    KEY_2: null,
    KEY_3: null,
    KEY_4: null,
    KEY_5: null,
  };

  const assignedKeys = new Set<string>(
    assignments.KEY_1 ? [assignments.KEY_1.apiKey] : [],
  );

  if (slot2Pick && !assignedKeys.has(slot2Pick.keys[0])) {
    assignments.KEY_2 = {envVarName: slot2Pick.envVarName, apiKey: slot2Pick.keys[0]};
    assignedKeys.add(slot2Pick.keys[0]);
  } else if (slot1Pick && slot1Pick.keys.length > 1 && !assignedKeys.has(slot1Pick.keys[1])) {
    assignments.KEY_2 = {envVarName: `${slot1Pick.envVarName}#2`, apiKey: slot1Pick.keys[1]};
    assignedKeys.add(slot1Pick.keys[1]);
  }

  const pushNextAvailable = (envVarName: string, keyVal: string) => {
    if (assignedKeys.has(keyVal)) return;
    for (const slot of OPENAI_SLOTS) {
      if (!assignments[slot]) {
        assignments[slot] = {envVarName, apiKey: keyVal};
        assignedKeys.add(keyVal);
        return;
      }
    }
  };

  for (const name of [...SLOT_1_ENV_VAR_CANDIDATES, ...SLOT_2_ENV_VAR_CANDIDATES]) {
    const raw = process.env[name];
    if (!raw || !raw.trim()) continue;
    for (const keyVal of extractSanitizedKeysFromEnvValue(raw)) {
      pushNextAvailable(name, keyVal);
    }
  }

  const detectedVars = getDetectedOpenAiKeyEnvNames();
  for (const envName of detectedVars) {
    const raw = process.env[envName];
    if (!raw) continue;
    for (const keyVal of extractSanitizedKeysFromEnvValue(raw)) {
      pushNextAvailable(envName, keyVal);
    }
  }

  const seenValues = new Set<string>();
  const configuredSlots: ConfiguredOpenAiSlot[] = [];

  for (const slot of OPENAI_SLOTS) {
    const entry = assignments[slot];
    if (!entry) {
      keyStates[slot] = makeEmptyKeyState();
      continue;
    }

    if (seenValues.has(entry.apiKey)) {
      keyStates[slot] = {
        ...makeEmptyKeyState(),
        envVarName: entry.envVarName,
        lastError: `Duplicate key value ignored (${entry.envVarName} matches Key 1).`,
      };
      continue;
    }
    seenValues.add(entry.apiKey);

    const fp = fingerprintKey(entry.apiKey);
    if (keyStates[slot].fingerprint !== fp) {
      keyStates[slot] = {
        ...makeEmptyKeyState(),
        fingerprint: fp,
        envVarName: entry.envVarName,
        status: 'READY',
      };
      cachedProbe = null;
    } else {
      keyStates[slot].envVarName = entry.envVarName;
    }

    configuredSlots.push({
      slot,
      apiKey: entry.apiKey,
      envVarName: entry.envVarName,
      fingerprint: fp,
    });
  }

  return configuredSlots;
}

export function resolveOpenAiKeyCandidates(): Array<{
  slot: OpenAiKeySlot;
  apiKey: string;
  envVarName: string;
}> {
  return syncOpenAiKeySlots().map(({slot, apiKey, envVarName}) => ({slot, apiKey, envVarName}));
}

export function resolveOpenAiApiKey(): {
  slot: OpenAiKeySlot | null;
  apiKey: string;
  envVarName: string | null;
} {
  const first = resolveOpenAiKeyCandidates()[0];
  return first ? first : {slot: null, apiKey: '', envVarName: null};
}

function buildSlotHealth(slot: OpenAiKeySlot, now = Date.now()): OpenAiKeySlotHealth {
  const st = keyStates[slot];
  if (!st.fingerprint) {
    return {
      slot,
      configured: false,
      envVarName: st.envVarName || null,
      status: 'UNCONFIGURED',
      cooldownRemainingSec: 0,
      totalRequests: st.totalRequests,
      lastSuccessAt: st.lastSuccessAt,
      lastError: st.lastError,
    };
  }

  if (st.invalidated) {
    return {
      slot,
      configured: true,
      envVarName: st.envVarName,
      status: 'AUTH_ERROR',
      cooldownRemainingSec: 0,
      totalRequests: st.totalRequests,
      lastSuccessAt: st.lastSuccessAt,
      lastError: st.lastError,
    };
  }

  if (st.rateLimitedUntil > now) {
    return {
      slot,
      configured: true,
      envVarName: st.envVarName,
      status: 'RATE_LIMITED',
      cooldownRemainingSec: Math.max(1, Math.ceil((st.rateLimitedUntil - now) / 1000)),
      totalRequests: st.totalRequests,
      lastSuccessAt: st.lastSuccessAt,
      lastError: st.lastError,
    };
  }

  if (st.unavailableUntil > now) {
    return {
      slot,
      configured: true,
      envVarName: st.envVarName,
      status: 'UNAVAILABLE',
      cooldownRemainingSec: Math.max(1, Math.ceil((st.unavailableUntil - now) / 1000)),
      totalRequests: st.totalRequests,
      lastSuccessAt: st.lastSuccessAt,
      lastError: st.lastError,
    };
  }

  return {
    slot,
    configured: true,
    envVarName: st.envVarName,
    status: 'READY',
    cooldownRemainingSec: 0,
    totalRequests: st.totalRequests,
    lastSuccessAt: st.lastSuccessAt,
    lastError: st.lastError,
  };
}

function resolveOpenAiBaseUrl(): string {
  const raw = (process.env.OPENAI_BASE_URL || '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/\/+$/, '');
  if (!raw) return DEFAULT_OPENAI_BASE_URL;
  return raw.endsWith('/v1') ? raw : `${raw}/v1`;
}

function buildOpenAiHeaders(apiKey: string, includeContentType = true): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
  };
  if (includeContentType) {
    headers['Content-Type'] = 'application/json';
  }
  const orgId = (process.env.OPENAI_ORG_ID || process.env.OPENAI_ORGANIZATION || '').trim();
  const projectId = (process.env.OPENAI_PROJECT_ID || process.env.OPENAI_PROJECT || '').trim();
  if (orgId) headers['OpenAI-Organization'] = orgId;
  if (projectId) headers['OpenAI-Project'] = projectId;
  return headers;
}

export function isOpenAiConfigured(): boolean {
  return Boolean(testOpenAiCaller || resolveOpenAiKeyCandidates().length > 0);
}

export function getOpenAiModelCandidates(): string[] {
  const configured = (process.env.OPENAI_MODEL || '').trim().replace(/^['"`]+|['"`]+$/g, '');
  const baseList = [
    ...(configured ? [configured] : []),
    'gpt-4.1-mini',
    'gpt-4o-mini',
    'gpt-5-mini',
    'gpt-4o',
  ];
  return Array.from(new Set(baseList));
}

function redactSecretFragments(raw: string, activeKeys: string[] = []): string {
  let out = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=*-]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-[A-Za-z0-9_*•.-]{6,}/gi, 'sk-[REDACTED]');
  for (const k of activeKeys) {
    if (k && k.length >= 6 && out.includes(k)) {
      out = out.split(k).join('[REDACTED]');
    }
  }
  return out.slice(0, 260);
}

function parseOpenAiErrorBody(bodyText: string, apiKey?: string): {code: string; message: string} {
  const keys = apiKey ? [apiKey] : [];
  try {
    const parsed = JSON.parse(bodyText) as {error?: {code?: string; message?: string; type?: string}};
    const code = String(parsed?.error?.code || parsed?.error?.type || '').trim();
    const message = redactSecretFragments(String(parsed?.error?.message || ''), keys);
    return {code, message};
  } catch {
    return {code: '', message: redactSecretFragments(bodyText.trim(), keys)};
  }
}

function getHeaderCaseInsensitive(
  headers: Headers | Record<string, string | undefined> | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name);
  }
  const lower = name.toLowerCase();
  const record = headers as Record<string, string | undefined>;
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower && typeof v === 'string') {
      return v;
    }
  }
  return null;
}

function parseDurationTokenToMs(raw: string): number | null {
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (/^\d+(\.\d+)?$/.test(clean)) {
    const sec = Number(clean);
    return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : null;
  }
  let totalMs = 0;
  let matched = false;
  const regex = /(\d+(?:\.\d+)?)\s*(ms|s|m|h)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(clean)) !== null) {
    matched = true;
    const val = Number(m[1]);
    if (!Number.isFinite(val)) continue;
    if (m[2] === 'ms') totalMs += val;
    else if (m[2] === 's') totalMs += val * 1000;
    else if (m[2] === 'm') totalMs += val * 60_000;
    else if (m[2] === 'h') totalMs += val * 3_600_000;
  }
  if (matched && totalMs > 0) return Math.round(totalMs);
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    return delta > 0 ? delta : MIN_RETRY_AFTER_MS;
  }
  return null;
}

export function parseRetryAfterMs(
  headers: Headers | Record<string, string | undefined> | undefined,
  errorMessage = '',
  isQuotaError = false,
): number {
  const retryAfterRaw = getHeaderCaseInsensitive(headers, 'retry-after');
  if (retryAfterRaw) {
    const parsed = parseDurationTokenToMs(retryAfterRaw);
    if (parsed !== null) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, parsed));
    }
  }

  const resetReq =
    getHeaderCaseInsensitive(headers, 'x-ratelimit-reset-requests') ||
    getHeaderCaseInsensitive(headers, 'x-ratelimit-reset-tokens');
  if (resetReq) {
    const parsed = parseDurationTokenToMs(resetReq);
    if (parsed !== null) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, parsed));
    }
  }

  const bodyMatch = errorMessage.match(/try again in\s+(\d+(?:\.\d+)?\s*(?:ms|s|m))/i);
  if (bodyMatch?.[1]) {
    const parsed = parseDurationTokenToMs(bodyMatch[1]);
    if (parsed !== null) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, parsed));
    }
  }

  return isQuotaError ? QUOTA_EXHAUSTED_COOLDOWN_MS : DEFAULT_RATE_LIMIT_COOLDOWN_MS;
}

function markKeyReady(slot: OpenAiKeySlot): void {
  const st = keyStates[slot];
  st.invalidated = false;
  st.rateLimitedUntil = 0;
  st.unavailableUntil = 0;
  st.status = 'READY';
  st.lastError = null;
  st.lastSuccessAt = new Date().toISOString();
  cachedProbe = null;
}

function markKeyInvalidated(slot: OpenAiKeySlot, reason: string): void {
  const st = keyStates[slot];
  st.invalidated = true;
  st.status = 'AUTH_ERROR';
  st.lastError = reason;
  cachedProbe = null;
}

function markKeyRateLimited(slot: OpenAiKeySlot, cooldownMs: number, reason: string): void {
  const st = keyStates[slot];
  st.rateLimitedUntil = Date.now() + cooldownMs;
  st.status = 'RATE_LIMITED';
  st.lastError = reason;
  cachedProbe = null;
}

function markKeyTemporarilyUnavailable(slot: OpenAiKeySlot, reason: string, cooldownMs = TRANSIENT_UNAVAILABLE_COOLDOWN_MS): void {
  const st = keyStates[slot];
  st.unavailableUntil = Date.now() + cooldownMs;
  st.status = 'UNAVAILABLE';
  st.lastError = reason;
}

export function extractOpenAiResponseText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const obj = payload as Record<string, unknown>;

  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }

  if (Array.isArray(obj.output)) {
    const chunks: string[] = [];
    for (const item of obj.output) {
      if (!item || typeof item !== 'object') continue;
      const content = (item as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        for (const c of content) {
          if (!c || typeof c !== 'object') continue;
          const part = c as Record<string, unknown>;
          if (typeof part.text === 'string' && part.text.trim()) {
            chunks.push(part.text.trim());
          }
        }
      }
    }
    if (chunks.length > 0) return chunks.join('\n');
  }

  if (Array.isArray(obj.choices) && obj.choices[0] && typeof obj.choices[0] === 'object') {
    const msg = (obj.choices[0] as Record<string, unknown>).message as Record<string, unknown> | undefined;
    if (msg && typeof msg.content === 'string' && msg.content.trim()) {
      return msg.content.trim();
    }
  }

  return '';
}

export async function probeOpenAiConnection(forceRefresh = false): Promise<OpenAiConnectionProbe> {
  const slots = syncOpenAiKeySlots();
  const checkedAt = new Date().toISOString();
  const now = Date.now();

  if (slots.length === 0) {
    return {
      configured: false,
      connected: false,
      status: 'KEY_MISSING',
      message: 'No OpenAI API key is configured in Settings > Secrets.',
      envVarName: null,
      checkedAt,
      keysConfigured: 0,
      activeKeySlot: null,
      key1: buildSlotHealth('KEY_1', now),
      key2: buildSlotHealth('KEY_2', now),
    };
  }

  const fingerprint = slots.map((c) => `${c.slot}:${c.envVarName}:${c.fingerprint}`).join('|');
  if (
    !forceRefresh &&
    cachedProbe &&
    cachedProbe.keyFingerprint === fingerprint &&
    Date.now() - cachedProbe.checkedAtMs < PROBE_CACHE_TTL_MS
  ) {
    return cachedProbe.value;
  }

  const slotErrors: Array<{slot: OpenAiKeySlot; status: OpenAiConnectionProbe['status']; message: string}> = [];

  for (const {slot, apiKey, envVarName} of slots) {
    const st = keyStates[slot];
    const currentNow = Date.now();

    if (st.invalidated && !forceRefresh) {
      slotErrors.push({
        slot,
        status: 'AUTH_ERROR',
        message: st.lastError || `${slot} (${envVarName}) previously failed authentication.`,
      });
      continue;
    }

    if (st.rateLimitedUntil > currentNow) {
      const rem = Math.max(1, Math.ceil((st.rateLimitedUntil - currentNow) / 1000));
      slotErrors.push({
        slot,
        status: 'RATE_LIMITED',
        message: `${slot} (${envVarName}) rate-limited (retry in ${rem}s).`,
      });
      continue;
    }

    const formatIssue = diagnoseNonOpenAiKeyFormat(apiKey, envVarName);
    if (formatIssue) {
      markKeyInvalidated(slot, formatIssue);
      slotErrors.push({slot, status: 'AUTH_ERROR', message: formatIssue});
      continue;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_500);
    try {
      const response = await fetch(`${resolveOpenAiBaseUrl()}/models`, {
        method: 'GET',
        headers: buildOpenAiHeaders(apiKey, false),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (response.ok) {
        markKeyReady(slot);
        const isBackup = slot !== 'KEY_1' && slots.some((s) => s.slot === 'KEY_1');
        const result: OpenAiConnectionProbe = {
          configured: true,
          connected: true,
          status: 'CONNECTED',
          message: isBackup
            ? `ChatGPT connected via failover ${slot} (${envVarName}).`
            : `ChatGPT (OpenAI API) connected via ${slot} (${envVarName}).`,
          envVarName,
          checkedAt: new Date().toISOString(),
          keysConfigured: slots.length,
          activeKeySlot: slot,
          key1: buildSlotHealth('KEY_1'),
          key2: buildSlotHealth('KEY_2'),
        };
        cachedProbe = {keyFingerprint: fingerprint, checkedAtMs: Date.now(), value: result};
        return result;
      }

      const errBody = await response.text().catch(() => '');
      const parsed = parseOpenAiErrorBody(errBody, apiKey);
      const detail = `${parsed.code} ${parsed.message}`.toLowerCase();

      if (response.status === 401 || (response.status === 403 && !/model_not_found/i.test(detail))) {
        const reasonTag = parsed.code || `HTTP ${response.status}`;
        const msg = `OpenAI rejected ${slot} (${envVarName}: ${reasonTag}).`;
        markKeyInvalidated(slot, msg);
        slotErrors.push({slot, status: 'AUTH_ERROR', message: msg});
        continue;
      }

      if (response.status === 429 || /insufficient_quota|exceeded your current quota|billing/i.test(detail)) {
        const isQuota = /insufficient_quota|exceeded your current quota|billing/i.test(detail);
        const cooldownMs = parseRetryAfterMs(response.headers, parsed.message, isQuota);
        const msg = isQuota
          ? `${slot} (${envVarName}) quota/billing exhausted.`
          : `${slot} (${envVarName}) rate-limited (retry in ${Math.ceil(cooldownMs / 1000)}s).`;
        markKeyRateLimited(slot, cooldownMs, msg);
        slotErrors.push({slot, status: 'RATE_LIMITED', message: msg});
        continue;
      }

      const msg = `${slot} (${envVarName}) returned HTTP ${response.status}.`;
      markKeyTemporarilyUnavailable(slot, msg);
      slotErrors.push({slot, status: 'UNAVAILABLE', message: msg});
    } catch (err) {
      clearTimeout(timer);
      const msg = err instanceof Error ? err.message : 'Unable to reach OpenAI API.';
      markKeyTemporarilyUnavailable(slot, msg);
      slotErrors.push({slot, status: 'UNAVAILABLE', message: `${slot} unreachable: ${msg}`});
    }
  }

  const allAuthError = slotErrors.length > 0 && slotErrors.every((e) => e.status === 'AUTH_ERROR');
  const anyRateLimited = slotErrors.some((e) => e.status === 'RATE_LIMITED');
  const combinedStatus: OpenAiConnectionProbe['status'] = allAuthError
    ? 'AUTH_ERROR'
    : anyRateLimited
    ? 'RATE_LIMITED'
    : 'UNAVAILABLE';

  const summaryMessage =
    slots.length > 1
      ? `${slots.length === 2 ? 'Both' : `All ${slots.length}`} OpenAI keys unavailable: ${slotErrors.map((e) => e.message).join(' | ')}`
      : slotErrors[0]?.message || 'OpenAI API key check failed.';

  const finalProbe: OpenAiConnectionProbe = {
    configured: true,
    connected: false,
    status: combinedStatus,
    message: summaryMessage,
    envVarName: slots[0]?.envVarName ?? null,
    checkedAt: new Date().toISOString(),
    keysConfigured: slots.length,
    activeKeySlot: null,
    key1: buildSlotHealth('KEY_1'),
    key2: buildSlotHealth('KEY_2'),
  };
  cachedProbe = {keyFingerprint: fingerprint, checkedAtMs: Date.now(), value: finalProbe};
  return finalProbe;
}

async function runDiagnosticForSingleSlot(params: {
  slot: OpenAiKeySlot;
  configuredEntry?: ConfiguredOpenAiSlot;
  models: string[];
  baseUrl: string;
}): Promise<OpenAiKeyDiagnosticResult> {
  const {slot, configuredEntry, models, baseUrl} = params;

  if (!configuredEntry) {
    return {
      slot,
      configured: false,
      envVarName: keyStates[slot].envVarName || null,
      status: 'SECRET_MISSING',
      testedModel: null,
      httpStatus: null,
      errorCode: null,
      message: keyStates[slot].lastError || `${slot} is not configured in Settings > Secrets.`,
    };
  }

  const {apiKey, envVarName} = configuredEntry;
  const formatIssue = diagnoseNonOpenAiKeyFormat(apiKey, envVarName);
  if (formatIssue) {
    markKeyInvalidated(slot, formatIssue);
    return {
      slot,
      configured: true,
      envVarName,
      status: 'AUTHENTICATION_FAILED',
      testedModel: null,
      httpStatus: null,
      errorCode: 'invalid_key_format',
      message: formatIssue,
    };
  }

  let lastResult: OpenAiKeyDiagnosticResult | null = null;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      keyStates[slot].totalRequests += 1;
      const response = await fetch(`${baseUrl}/responses`, {
        method: 'POST',
        headers: buildOpenAiHeaders(apiKey, true),
        body: JSON.stringify({
          model,
          input: 'Reply with OK',
          max_output_tokens: 16,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const bodyText = await response.text().catch(() => '');
      if (response.ok) {
        markKeyReady(slot);
        return {
          slot,
          configured: true,
          envVarName,
          status: 'CONNECTION_SUCCESS',
          testedModel: model,
          httpStatus: response.status,
          errorCode: null,
          message: `${slot} (${envVarName}) authenticated via OpenAI Responses API (${model}).`,
        };
      }

      const parsed = parseOpenAiErrorBody(bodyText, apiKey);
      const detail = `${parsed.code} ${parsed.message}`.toLowerCase();

      if (response.status === 401 || /invalid_api_key|incorrect api key/i.test(detail)) {
        const msg = `OpenAI rejected ${slot} (${envVarName}: ${parsed.code || 'HTTP 401'}). ${parsed.message || 'Check Settings > Secrets.'}`;
        markKeyInvalidated(slot, msg);
        return {
          slot,
          configured: true,
          envVarName,
          status: 'AUTHENTICATION_FAILED',
          testedModel: model,
          httpStatus: response.status,
          errorCode: parsed.code || 'invalid_api_key',
          message: msg,
        };
      }

      if (response.status === 429 || /insufficient_quota|exceeded your current quota|billing/i.test(detail)) {
        const isQuota = /insufficient_quota|exceeded your current quota|billing/i.test(detail);
        const cooldownMs = parseRetryAfterMs(response.headers, parsed.message, isQuota);
        const msg = parsed.message || `${slot} (${envVarName}) quota or rate limit exceeded.`;
        if (!isQuota && i < models.length - 1) {
          lastResult = {
            slot,
            configured: true,
            envVarName,
            status: 'API_ACCESS_OR_BILLING_ERROR',
            testedModel: model,
            httpStatus: response.status,
            errorCode: parsed.code || `http_${response.status}`,
            message: msg,
          };
          continue;
        }
        markKeyRateLimited(slot, cooldownMs, msg);
        return {
          slot,
          configured: true,
          envVarName,
          status: 'API_ACCESS_OR_BILLING_ERROR',
          testedModel: model,
          httpStatus: response.status,
          errorCode: parsed.code || `http_${response.status}`,
          message: msg,
        };
      }

      if (
        response.status === 404 ||
        (response.status === 403 && /model_not_found|does not have access to model|model.*not.*available/i.test(detail)) ||
        /model_not_found|does not exist|invalid.*model|unsupported.*model/i.test(detail)
      ) {
        lastResult = {
          slot,
          configured: true,
          envVarName,
          status: 'MODEL_NOT_AVAILABLE',
          testedModel: model,
          httpStatus: response.status,
          errorCode: parsed.code || 'model_not_found',
          message: parsed.message || `Model ${model} is unavailable for ${slot} (${envVarName}).`,
        };
        continue;
      }

      if (response.status === 403) {
        const msg = parsed.message || `OpenAI API access denied (HTTP 403) for ${slot} (${envVarName}).`;
        markKeyInvalidated(slot, msg);
        return {
          slot,
          configured: true,
          envVarName,
          status: 'API_ACCESS_OR_BILLING_ERROR',
          testedModel: model,
          httpStatus: response.status,
          errorCode: parsed.code || 'forbidden',
          message: msg,
        };
      }

      const msg = parsed.message || `OpenAI API returned HTTP ${response.status} for ${slot}.`;
      markKeyTemporarilyUnavailable(slot, msg);
      lastResult = {
        slot,
        configured: true,
        envVarName,
        status: 'CONNECTION_FAILED',
        testedModel: model,
        httpStatus: response.status,
        errorCode: parsed.code || `http_${response.status}`,
        message: msg,
      };
    } catch (err) {
      clearTimeout(timer);
      const msg = err instanceof Error ? err.message : 'Unable to reach OpenAI Responses API.';
      markKeyTemporarilyUnavailable(slot, msg);
      lastResult = {
        slot,
        configured: true,
        envVarName,
        status: 'CONNECTION_FAILED',
        testedModel: model,
        httpStatus: null,
        errorCode: err instanceof Error ? err.name : 'network_error',
        message: msg,
      };
    }
  }

  return (
    lastResult ?? {
      slot,
      configured: true,
      envVarName,
      status: 'CONNECTION_FAILED',
      testedModel: null,
      httpStatus: null,
      errorCode: 'unknown',
      message: `${slot} diagnostic did not complete.`,
    }
  );
}

export async function runOpenAiConnectionDiagnostic(): Promise<OpenAiDiagnosticReport> {
  const detectedSecretNames = getDetectedOpenAiKeyEnvNames();
  const slots = syncOpenAiKeySlots();
  const models = getOpenAiModelCandidates();
  const baseUrl = resolveOpenAiBaseUrl();
  const checkedAt = new Date().toISOString();

  const key1Entry = slots.find((s) => s.slot === 'KEY_1');
  const key2Entry = slots.find((s) => s.slot === 'KEY_2');

  const slotResults = await Promise.all(
    slots.map((entry) =>
      runDiagnosticForSingleSlot({
        slot: entry.slot,
        configuredEntry: entry,
        models,
        baseUrl,
      }),
    ),
  );

  const key1Result =
    slotResults.find((r) => r.slot === 'KEY_1') ??
    (await runDiagnosticForSingleSlot({slot: 'KEY_1', configuredEntry: undefined, models, baseUrl}));
  const key2Result =
    slotResults.find((r) => r.slot === 'KEY_2') ??
    (await runDiagnosticForSingleSlot({slot: 'KEY_2', configuredEntry: undefined, models, baseUrl}));

  if (slots.length === 0) {
    return {
      status: 'SECRET_MISSING',
      detectedSecretNames,
      keysConfigured: 0,
      activeSlot: null,
      failoverReady: false,
      key1: key1Result,
      key2: key2Result,
      testedSecretName: null,
      testedModel: null,
      httpStatus: null,
      errorCode: null,
      message:
        detectedSecretNames.length > 0
          ? `Detected secret variable(s) [${detectedSecretNames.join(', ')}] but value is empty or placeholder.`
          : 'No OpenAI API key Secret is configured in Settings > Secrets.',
      checkedAt,
    };
  }

  const winning =
    slotResults.find((r) => r.status === 'CONNECTION_SUCCESS') ??
    (key1Entry ? key1Result : slotResults[0] ?? key2Result);

  const overallStatus = winning.status;
  const passingCount = slotResults.filter((r) => r.status === 'CONNECTION_SUCCESS').length;
  const failoverReady = passingCount >= 2;

  let summaryMessage = winning.message;
  if (winning.status === 'CONNECTION_SUCCESS' && winning.slot !== 'KEY_1') {
    summaryMessage = `Failover ${winning.slot} (${winning.envVarName}) succeeded on ${winning.testedModel}.`;
  } else if (failoverReady) {
    summaryMessage = `${passingCount} OpenAI keys passed (primary ${winning.envVarName} on ${winning.testedModel}).`;
  } else if (slots.length > 1 && winning.status !== 'CONNECTION_SUCCESS') {
    summaryMessage = `All ${slots.length} OpenAI keys failed — ${slotResults.map((r) => `${r.slot} (${r.status})`).join(', ')}.`;
  }

  return {
    status: overallStatus,
    detectedSecretNames,
    keysConfigured: slots.length,
    activeSlot: winning.status === 'CONNECTION_SUCCESS' ? winning.slot : null,
    failoverReady,
    key1: key1Result,
    key2: key2Result,
    testedSecretName: winning.envVarName,
    testedModel: winning.testedModel,
    httpStatus: winning.httpStatus,
    errorCode: winning.errorCode,
    message: summaryMessage,
    checkedAt: new Date().toISOString(),
  };
}

async function callOpenAiChatCompletionsFallback(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  req: OpenAiCallRequest;
  remainingMs: number;
}): Promise<Response> {
  const {baseUrl, apiKey, model, req, remainingMs} = params;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remainingMs);
  try {
    const userContent = req.imageDataUrl
      ? [
          {type: 'text', text: req.prompt},
          {type: 'image_url', image_url: {url: req.imageDataUrl}},
        ]
      : req.prompt;

    return await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: buildOpenAiHeaders(apiKey, true),
      body: JSON.stringify({
        model,
        messages: [
          {role: 'system', content: `${req.systemInstruction}\nReturn strictly valid JSON only.`},
          {role: 'user', content: userContent},
        ],
        response_format: {type: 'json_object'},
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

interface SlotHttpResponse {
  status: number;
  ok: boolean;
  headers: Headers | Record<string, string | undefined> | undefined;
  bodyText: string;
  modelUsed?: string;
}

async function executeSingleModelCall(params: {
  slot: OpenAiKeySlot;
  envVarName: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  req: OpenAiCallRequest;
  models: string[];
  attemptTimeoutMs: number;
}): Promise<SlotHttpResponse> {
  const {slot, envVarName, apiKey, baseUrl, model, req, models, attemptTimeoutMs} = params;

  if (testOpenAiCaller) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        testOpenAiCaller({...req, models, slot, envVarName}),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error('ChatGPT API request timed out');
            err.name = 'AbortError';
            reject(err);
          }, attemptTimeoutMs);
        }),
      ]);
      return {
        status: res.httpStatus,
        ok: res.httpStatus >= 200 && res.httpStatus < 300,
        headers: res.headers,
        bodyText: res.bodyText,
        modelUsed: res.modelUsed ?? model,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
  try {
    const userContent = req.imageDataUrl
      ? [
          {type: 'input_text', text: req.prompt},
          {type: 'input_image', image_url: req.imageDataUrl},
        ]
      : req.prompt;

    let response = await fetch(`${baseUrl}/responses`, {
      method: 'POST',
      headers: buildOpenAiHeaders(apiKey, true),
      body: JSON.stringify({
        model,
        input: [
          {role: 'system', content: req.systemInstruction},
          {role: 'user', content: userContent},
        ],
        text: {
          format: {
            type: 'json_schema',
            name: 'ra_trading_standardized_signal',
            strict: false,
            schema: req.jsonSchema,
          },
        },
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if ((response.status === 404 || response.status === 400) && attemptTimeoutMs > 1_500) {
      response = await callOpenAiChatCompletionsFallback({
        baseUrl,
        apiKey,
        model,
        req,
        remainingMs: attemptTimeoutMs,
      });
    }

    const bodyText = await response.text().catch(() => '');
    return {
      status: response.status,
      ok: response.ok,
      headers: response.headers,
      bodyText,
      modelUsed: model,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function callOpenAiResponsesStructured(
  req: OpenAiCallRequest,
): Promise<OpenAiCallResponse> {
  let slots = syncOpenAiKeySlots();
  const timeoutMs = req.timeoutMs ?? DEFAULT_OPENAI_TIMEOUT_MS;
  const models = getOpenAiModelCandidates();
  const baseUrl = resolveOpenAiBaseUrl();

  if (slots.length === 0) {
    if (testOpenAiCaller) {
      slots = [
        {
          slot: 'KEY_1',
          apiKey: 'sk-test-slot-1',
          envVarName: 'OPENAI_API_KEY',
          fingerprint: fingerprintKey('sk-test-slot-1'),
        },
      ];
    } else {
      return {
        ok: false,
        status: 'UNAVAILABLE',
        modelUsed: null,
        keySlotUsed: null,
        errorMessage: 'OpenAI API key (OPENAI_API_KEY) is not configured in Settings > Secrets.',
      };
    }
  }

  const deadline = Date.now() + timeoutMs;
  const slotFailures: Array<{
    slot: OpenAiKeySlot;
    envVarName: string;
    status: Exclude<AiValidationStatus, 'SKIPPED' | 'VERIFIED'>;
    message: string;
  }> = [];

  for (let slotIdx = 0; slotIdx < slots.length; slotIdx++) {
    const {slot, apiKey, envVarName} = slots[slotIdx];
    const st = keyStates[slot];
    const now = Date.now();

    if (st.invalidated) {
      slotFailures.push({
        slot,
        envVarName,
        status: 'AUTH_ERROR',
        message: st.lastError || `${slot} (${envVarName}) disabled due to invalid authentication.`,
      });
      continue;
    }

    if (st.rateLimitedUntil > now) {
      const remSec = Math.max(1, Math.ceil((st.rateLimitedUntil - now) / 1000));
      slotFailures.push({
        slot,
        envVarName,
        status: 'RATE_LIMITED',
        message: `${slot} (${envVarName}) rate-limited (retry in ${remSec}s).`,
      });
      continue;
    }

    if (st.unavailableUntil > now) {
      const remSec = Math.max(1, Math.ceil((st.unavailableUntil - now) / 1000));
      slotFailures.push({
        slot,
        envVarName,
        status: 'UNAVAILABLE',
        message: `${slot} (${envVarName}) temporarily cooling down (${remSec}s remaining).`,
      });
      continue;
    }

    if (!testOpenAiCaller) {
      const formatIssue = diagnoseNonOpenAiKeyFormat(apiKey, envVarName);
      if (formatIssue) {
        markKeyInvalidated(slot, formatIssue);
        slotFailures.push({
          slot,
          envVarName,
          status: 'AUTH_ERROR',
          message: formatIssue,
        });
        continue;
      }
    }

    const hasRemainingHealthyBackup = slots.slice(slotIdx + 1).some((b) => {
      const bs = keyStates[b.slot];
      return !bs.invalidated && bs.rateLimitedUntil <= now && bs.unavailableUntil <= now;
    });

    const totalRemainingMs = deadline - Date.now();
    if (totalRemainingMs < 1_000) {
      slotFailures.push({
        slot,
        envVarName,
        status: 'TIMEOUT',
        message: `${slot} (${envVarName}) skipped due to exhausted request timeout budget.`,
      });
      break;
    }

    const slotDeadline = hasRemainingHealthyBackup
      ? Date.now() + Math.max(2_500, Math.round(totalRemainingMs * 0.6))
      : deadline;

    let slotFailedWithAuthOrRateOrNet = false;
    let sawModelNotFound = false;

    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      const modelRemainingMs = slotDeadline - Date.now();
      if (modelRemainingMs < 1_000) {
        const msg = `${slot} (${envVarName}) timed out awaiting OpenAI response.`;
        markKeyTemporarilyUnavailable(slot, msg);
        slotFailures.push({slot, envVarName, status: 'TIMEOUT', message: msg});
        slotFailedWithAuthOrRateOrNet = true;
        break;
      }

      try {
        keyStates[slot].totalRequests += 1;
        const res = await executeSingleModelCall({
          slot,
          envVarName,
          apiKey,
          baseUrl,
          model,
          req,
          models,
          attemptTimeoutMs: modelRemainingMs,
        });

        const parsedErr = res.ok ? {code: '', message: ''} : parseOpenAiErrorBody(res.bodyText, apiKey);
        const detail = `${parsedErr.code} ${parsedErr.message}`.toLowerCase();

        if (res.status === 401 || res.status === 403) {
          if (
            res.status === 403 &&
            i < models.length - 1 &&
            /does not have access to model|model_not_found|model.*not.*available/i.test(detail)
          ) {
            sawModelNotFound = true;
            continue;
          }

          if (/insufficient_quota|exceeded your current quota|billing/i.test(detail)) {
            const cooldownMs = parseRetryAfterMs(res.headers, parsedErr.message, true);
            const msg = `${slot} (${envVarName}) quota/billing limit reached.`;
            markKeyRateLimited(slot, cooldownMs, msg);
            slotFailures.push({slot, envVarName, status: 'RATE_LIMITED', message: msg});
            slotFailedWithAuthOrRateOrNet = true;
            break;
          }

          const reasonTag = parsedErr.code || `HTTP ${res.status}`;
          const msg = `${slot} (${envVarName}) authentication failed (${reasonTag}).`;
          markKeyInvalidated(slot, msg);
          slotFailures.push({slot, envVarName, status: 'AUTH_ERROR', message: msg});
          slotFailedWithAuthOrRateOrNet = true;
          break;
        }

        if (res.status === 429) {
          const isQuota = /insufficient_quota|exceeded your current quota|billing/i.test(detail);
          const cooldownMs = parseRetryAfterMs(res.headers, parsedErr.message, isQuota);
          const remSec = Math.ceil(cooldownMs / 1000);
          const msg = isQuota
            ? `${slot} (${envVarName}) quota exhausted.`
            : `${slot} (${envVarName}) rate-limited (Retry-After ${remSec}s).`;
          if (!isQuota && i < models.length - 1) {
            continue;
          }
          markKeyRateLimited(slot, cooldownMs, msg);
          slotFailures.push({slot, envVarName, status: 'RATE_LIMITED', message: msg});
          slotFailedWithAuthOrRateOrNet = true;
          break;
        }

        if (res.status === 404) {
          sawModelNotFound = true;
          continue;
        }

        if (!res.ok) {
          if (/model_not_found|does not exist|not found|invalid.*model|unsupported.*model/i.test(res.bodyText)) {
            sawModelNotFound = true;
            continue;
          }
          if (/insufficient_quota|exceeded your current quota|billing_hard_limit|billing/i.test(detail)) {
            const cooldownMs = parseRetryAfterMs(res.headers, parsedErr.message, true);
            const msg = `${slot} (${envVarName}) quota/billing limit reached.`;
            markKeyRateLimited(slot, cooldownMs, msg);
            slotFailures.push({slot, envVarName, status: 'RATE_LIMITED', message: msg});
            slotFailedWithAuthOrRateOrNet = true;
            break;
          }
          if (/invalid_api_key|incorrect_api_key|account_deactivated|invalid_request_error.*key/i.test(detail)) {
            const reasonTag = parsedErr.code || `HTTP ${res.status}`;
            const msg = `${slot} (${envVarName}) authentication failed (${reasonTag}).`;
            markKeyInvalidated(slot, msg);
            slotFailures.push({slot, envVarName, status: 'AUTH_ERROR', message: msg});
            slotFailedWithAuthOrRateOrNet = true;
            break;
          }
          const msg = `${slot} (${envVarName}) returned temporary HTTP ${res.status}.`;
          markKeyTemporarilyUnavailable(slot, msg);
          slotFailures.push({slot, envVarName, status: 'UNAVAILABLE', message: msg});
          slotFailedWithAuthOrRateOrNet = true;
          break;
        }

        const jsonPayload = JSON.parse(res.bodyText) as unknown;
        const rawText = extractOpenAiResponseText(jsonPayload);
        if (!rawText) {
          return {
            ok: false,
            status: 'INVALID_RESPONSE',
            modelUsed: res.modelUsed ?? model,
            keySlotUsed: slot,
            errorMessage: `ChatGPT API (${slot}) returned empty output text.`,
          };
        }

        markKeyReady(slot);
        return {
          ok: true,
          status: 'VERIFIED',
          rawText,
          modelUsed: res.modelUsed ?? model,
          keySlotUsed: slot,
        };
      } catch (err) {
        const isTimeout =
          err instanceof Error &&
          (err.name === 'AbortError' || /abort|timed?\s*out/i.test(err.message));
        if (isTimeout) {
          const msg = `${slot} (${envVarName}) request timed out.`;
          markKeyTemporarilyUnavailable(slot, msg);
          slotFailures.push({slot, envVarName, status: 'TIMEOUT', message: msg});
          slotFailedWithAuthOrRateOrNet = true;
          break;
        }
        if (i === models.length - 1 || !sawModelNotFound) {
          const safeErr = redactSecretFragments(
            err instanceof Error ? err.message : 'Network error',
            [apiKey],
          );
          const msg = `${slot} (${envVarName}) network/availability error (${safeErr}).`;
          markKeyTemporarilyUnavailable(slot, msg);
          slotFailures.push({slot, envVarName, status: 'UNAVAILABLE', message: msg});
          slotFailedWithAuthOrRateOrNet = true;
          break;
        }
      }
    }

    if (!slotFailedWithAuthOrRateOrNet && sawModelNotFound) {
      slotFailures.push({
        slot,
        envVarName,
        status: 'MODEL_UNAVAILABLE',
        message: `${slot} (${envVarName}) has no available configured model.`,
      });
    }
  }

  const primaryStatus = slotFailures[slotFailures.length - 1]?.status ?? 'UNAVAILABLE';
  const allAuth = slotFailures.length > 0 && slotFailures.every((f) => f.status === 'AUTH_ERROR');
  const allRate = slotFailures.length > 0 && slotFailures.every((f) => f.status === 'RATE_LIMITED');
  const allTimeout = slotFailures.length > 0 && slotFailures.every((f) => f.status === 'TIMEOUT');
  const finalStatus: Exclude<AiValidationStatus, 'SKIPPED' | 'VERIFIED'> = allAuth
    ? 'AUTH_ERROR'
    : allRate
    ? 'RATE_LIMITED'
    : allTimeout
    ? 'TIMEOUT'
    : primaryStatus;

  const userFriendlyMessage =
    slots.length > 1
      ? `${slots.length === 2 ? 'Both' : `All ${slots.length}`} OpenAI API keys could not complete analysis (${slotFailures
          .map((f) => `${f.slot}: ${f.status}`)
          .join(', ')}). Check Settings > Secrets or retry with Gemini AI.`
      : slotFailures[0]?.status === 'AUTH_ERROR'
      ? `OpenAI API authentication failed (${slotFailures[0].envVarName}). Update the key in Settings > Secrets or retry and choose Gemini AI.`
      : slotFailures[0]?.status === 'RATE_LIMITED'
      ? `${slotFailures[0].message} Wait briefly, add a second OpenAI key in Settings > Secrets, or choose Gemini AI.`
      : `${slotFailures[0]?.message || 'ChatGPT AI temporarily unavailable.'} Retry or choose Gemini AI.`;

  return {
    ok: false,
    status: finalStatus,
    modelUsed: null,
    keySlotUsed: null,
    errorMessage: userFriendlyMessage,
  };
}
