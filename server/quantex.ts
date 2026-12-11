import crypto from 'crypto';
import WebSocket from 'ws';
import {
  isAllowedTimeframe,
  isRealMarketSymbol,
  timeframeToMs,
  type AllowedTimeframe,
} from './twelveData.ts';
import {getMarketLogoMeta, resolveLiveMarketOpenStatus} from '../shared/marketLogos.ts';
import type {Candle, MarketSymbol, ProviderAttemptSummary, SignalDirection} from './types.ts';

const QUANTEX_BASE = 'https://api.quantexbot.pro';
const QUANTEX_TIMEOUT_MS = 12_000;
const TICK_FRESHNESS_MAX_AGE_MS = 120_000;
const KEY_INVALIDATION_RETRY_MS = 5 * 60_000;

export type QuantexKeySlot = 'KEY_1' | 'KEY_2' | 'KEY_3' | 'KEY_4' | 'KEY_5';
const QUANTEX_SLOTS: readonly QuantexKeySlot[] = ['KEY_1', 'KEY_2', 'KEY_3', 'KEY_4', 'KEY_5'];

export type QuantexErrorCode =
  | 'KEY_MISSING'
  | 'KEY_INVALID'
  | 'RATE_LIMITED'
  | 'PLAN_UNSUPPORTED'
  | 'UNAVAILABLE'
  | 'INVALID_SYMBOL'
  | 'STALE_DATA'
  | 'TIMEOUT'
  | 'NETWORK_ERROR';

export class QuantexError extends Error {
  code: QuantexErrorCode;

  constructor(message: string, code: QuantexErrorCode) {
    super(message);
    this.code = code;
  }
}

export type QuantexHttpFetcher = (
  url: string,
  init: {method: string; headers: Record<string, string>; body?: string},
) => Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
  headers?: {get(name: string): string | null} | Record<string, string | undefined>;
}>;

const defaultQuantexFetcher: QuantexHttpFetcher = async (url, init) => {
  const maxAttempts = init.method.toUpperCase() === 'GET' ? 2 : 1;
  let lastError: QuantexError | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), QUANTEX_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return {ok: res.ok, status: res.status, data, headers: res.headers};
    } catch (err) {
      lastError =
        err instanceof Error && err.name === 'AbortError'
          ? new QuantexError('QUANTEX request timed out.', 'TIMEOUT')
          : new QuantexError(
              err instanceof Error ? err.message : 'QUANTEX network error.',
              'NETWORK_ERROR',
            );
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new QuantexError('QUANTEX network error.', 'NETWORK_ERROR');
};

let customQuantexFetcher: QuantexHttpFetcher | null = null;
export function setQuantexTestFetcher(fetcher: QuantexHttpFetcher | null): void {
  customQuantexFetcher = fetcher;
  livePairsCache = null;
  candleSeriesCache.clear();
  restTicksMemo.clear();
  wsLiveTickCache.clear();
  publicStatusCache = null;
  tickWsDisabledUntil = 0;
  closeTickWebSocket();
  for (const slot of QUANTEX_SLOTS) {
    keyStates[slot] = makeEmptyQuantexKeyState();
  }
}

interface QuantexConfiguredKey {
  slot: QuantexKeySlot;
  value: string;
  fingerprint: string;
  envVarName: string;
}

interface QuantexKeyRuntimeState {
  fingerprint: string;
  envVarName: string;
  invalidated: boolean;
  invalidatedAt: number;
  rateLimitedUntil: number;
  status: 'UNCONFIGURED' | 'READY' | 'INVALID' | 'RATE_LIMITED' | 'UNAVAILABLE';
  unsupportedScopes: Set<string>;
  requestTimestamps: number[];
  totalRequests: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}

const makeEmptyQuantexKeyState = (): QuantexKeyRuntimeState => ({
  fingerprint: '',
  envVarName: '',
  invalidated: false,
  invalidatedAt: 0,
  rateLimitedUntil: 0,
  status: 'UNCONFIGURED',
  unsupportedScopes: new Set(),
  requestTimestamps: [],
  totalRequests: 0,
  lastError: null,
  lastSuccessAt: null,
});

const keyStates: Record<QuantexKeySlot, QuantexKeyRuntimeState> = {
  KEY_1: makeEmptyQuantexKeyState(),
  KEY_2: makeEmptyQuantexKeyState(),
  KEY_3: makeEmptyQuantexKeyState(),
  KEY_4: makeEmptyQuantexKeyState(),
  KEY_5: makeEmptyQuantexKeyState(),
};

export interface QuantexRunningM1Candle {
  epoch: number;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  secondsLeft?: number;
}

export interface QuantexLiveTickSnapshot {
  symbol: string; // e.g. EURUSD
  price: number;
  bid?: number | null;
  ask?: number | null;
  time: string;
  epochMs: number;
  fresh: boolean;
  available: boolean;
  candle?: QuantexRunningM1Candle | null;
  receivedAtMs: number;
  source: 'WS' | 'REST';
}

export interface QuantexPublicStatusInfo {
  reachable: boolean;
  status: string;
  marketDataStatus: string;
  apiOperational: boolean;
  serverTime?: string;
  checkedAt: string;
  error?: string;
}

let livePairsCache: {pairs: MarketSymbol[]; expiresAt: number; usedKeySlot: QuantexKeySlot} | null = null;
const candleSeriesCache = new Map<
  string,
  {
    rawCandles: unknown[];
    candles: Candle[];
    payout?: number;
    duplicateCandlesRemoved: number;
    missingCandleGaps: number;
    corruptedCandlesRejected: number;
    frozenFeedDetected: boolean;
    usedKeySlot: QuantexKeySlot;
    expiresAt: number;
  }
>();
const restTicksMemo = new Map<string, {snapshot: QuantexLiveTickSnapshot; expiresAt: number}>();
const wsLiveTickCache = new Map<string, QuantexLiveTickSnapshot>();
let publicStatusCache: {info: QuantexPublicStatusInfo; expiresAt: number} | null = null;

// Live WebSocket stream state (`GET /v1/stream/ticks/socket` -> `wss://live.quantexbot.pro/v1/ticks?ticket=...`)
let tickWs: WebSocket | null = null;
let tickWsPairsKey = '';
let tickWsConnecting: Promise<void> | null = null;
let tickWsDisabledUntil = 0;
let tickWsSessionEndsAt = 0;
let tickWsKeepaliveTimer: ReturnType<typeof setInterval> | null = null;
const wsSubscribedPairs = new Set<string>([
  'EURUSD',
  'GBPUSD',
  'USDJPY',
  'XAUUSD',
  'BTCUSD',
  'ETHUSD',
  'AUDUSD',
  'USDCHF',
]);

function closeTickWebSocket(): void {
  if (tickWsKeepaliveTimer) {
    clearInterval(tickWsKeepaliveTimer);
    tickWsKeepaliveTimer = null;
  }
  if (tickWs) {
    try {
      tickWs.removeAllListeners();
      if (tickWs.readyState === WebSocket.OPEN || tickWs.readyState === WebSocket.CONNECTING) {
        tickWs.terminate();
      }
    } catch {
      // ignore socket cleanup errors
    }
    tickWs = null;
  }
  tickWsConnecting = null;
  tickWsPairsKey = '';
  tickWsSessionEndsAt = 0;
}

function sanitizeQuantexText(raw: string, keys: QuantexConfiguredKey[] = []): string {
  let out = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/api_key=[^&\s"']+/gi, 'api_key=[REDACTED]')
    .replace(/ticket=[^&\s"']+/gi, 'ticket=[REDACTED]');
  for (const k of keys) {
    if (k.value && k.value.length >= 6 && out.includes(k.value)) {
      out = out.split(k.value).join('[REDACTED]');
    }
  }
  return out;
}

function fingerprintKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

function hasQuantexTokenPrefix(raw: string): boolean {
  return splitMultiKeyValue(raw).some((token) => /^qx_(?:live|test)_[A-Za-z0-9_-]{8,}$/i.test(token));
}

const SYSTEM_ENV_SKIP = /^(npm_|NODE|PATH|HOME|PWD|SHLVL|TERM|LANG|LC_|HOSTNAME|PORT|USER|SHELL|LOGNAME|TMPDIR|XDG_|K_|CLOUD_RUN|GOOGLE_CLOUD_PROJECT|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|SSL_CERT_FILE|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE|CSP_HEADER_VALUE|_)/i;

/**
 * Inspects process.env safely (names only — never values) for any Quantex API key secrets.
 * Matches standard Quantex/Quotex key names as well as any custom secret holding an official `qx_live_` / `qx_test_` token.
 */
export function getDetectedQuantexEnvVarNames(): string[] {
  return Object.keys(process.env)
    .filter((name) => {
      if (SYSTEM_ENV_SKIP.test(name)) return false;
      if (/(url|base|timeout|enabled|host|port)/i.test(name)) return false;
      const val = (process.env[name] || '').trim();
      if (!val || val === 'undefined' || val === 'null') return false;
      if (/quantex|quentex|quotex|qantex|quantax|quatex|quantix|^qx_/i.test(name)) return true;
      return hasQuantexTokenPrefix(val);
    })
    .sort();
}

function splitMultiKeyValue(raw: string): string[] {
  return raw
    .split(/[\r\n,;]+/)
    .map((s) =>
      s
        .trim()
        .replace(/^['"`]+|['"`]+$/g, '')
        .replace(/^Bearer\s+/i, '')
        .trim(),
    )
    .filter((s) => s.length >= 6 && s !== 'undefined' && s !== 'null');
}

const QUANTEX_PRIORITY_ENV_NAMES: readonly string[] = [
  'NEW_QUANTEX_API_KEY',
  'QUANTEX_NEW_API_KEY',
  'QUANTEX_API_KEY_1',
  'QUANTEX_KEY_1',
  'QUANTEX_API_KEY1',
  'QUANTEX_KEY1',
  'QUANTEX_API_KEY',
  'QUANTEX_KEY',
  'QUENTEX_API_KEY',
  'QX_API_KEY_1',
  'QX_API_KEY',
  'QUOTEX_API_KEY',
  'QUANTEX_API_KEY_2',
  'QUANTEX_KEY_2',
  'QUANTEX_API_KEY2',
  'QUANTEX_KEY2',
  'QUENTEX_API_KEY_2',
  'QUANTEX_SECONDARY_API_KEY',
  'QUANTEX_SECOND_API_KEY',
  'QUANTEX_BACKUP_API_KEY',
  'QX_API_KEY_2',
  'QUANTEX_API_KEY_3',
  'QUANTEX_KEY_3',
  'QX_API_KEY_3',
  'QUANTEX_API_KEY_4',
  'QUANTEX_KEY_4',
  'QUANTEX_API_KEY_5',
  'QUANTEX_KEY_5',
];

function getConfiguredQuantexKeys(): QuantexConfiguredKey[] {
  const candidates: Array<{slot: QuantexKeySlot; entry: {envVarName: string; value: string} | null}> =
    QUANTEX_SLOTS.map((slot) => ({slot, entry: null}));

  const assignedValues = new Set<string>();
  const addFromEnv = (envName: string) => {
    const raw = (process.env[envName] || '').trim();
    if (!raw || raw === 'undefined' || raw === 'null') return;
    const values = splitMultiKeyValue(raw);
    values.forEach((val, idx) => {
      if (assignedValues.has(val)) return;
      const emptySlot = candidates.find((c) => !c.entry);
      if (!emptySlot) return;
      emptySlot.entry = {
        envVarName: idx === 0 ? envName : `${envName}#${idx + 1}`,
        value: val,
      };
      assignedValues.add(val);
    });
  };

  for (const envName of QUANTEX_PRIORITY_ENV_NAMES) {
    addFromEnv(envName);
  }
  for (const envName of getDetectedQuantexEnvVarNames()) {
    addFromEnv(envName);
  }

  const seenValues = new Set<string>();
  const configured: QuantexConfiguredKey[] = [];

  for (const {slot, entry} of candidates) {
    if (!entry) {
      keyStates[slot] = makeEmptyQuantexKeyState();
      continue;
    }
    if (seenValues.has(entry.value)) {
      keyStates[slot] = {
        ...makeEmptyQuantexKeyState(),
        lastError: 'Duplicate of KEY_1',
      };
      continue;
    }
    seenValues.add(entry.value);

    const fp = fingerprintKey(entry.value);
    if (keyStates[slot].fingerprint !== fp) {
      keyStates[slot] = {
        ...makeEmptyQuantexKeyState(),
        fingerprint: fp,
        envVarName: entry.envVarName,
        status: 'READY',
      };
    } else {
      keyStates[slot].envVarName = entry.envVarName;
    }

    configured.push({
      slot,
      value: entry.value,
      fingerprint: fp,
      envVarName: entry.envVarName,
    });
  }

  return configured;
}

export function resetQuantexRuntimeState(): void {
  for (const slot of QUANTEX_SLOTS) {
    keyStates[slot] = makeEmptyQuantexKeyState();
  }
  livePairsCache = null;
  candleSeriesCache.clear();
  restTicksMemo.clear();
  wsLiveTickCache.clear();
  publicStatusCache = null;
  tickWsDisabledUntil = 0;
  closeTickWebSocket();
}

function recordQuantexKeyUsage(slot: QuantexKeySlot): void {
  const st = keyStates[slot];
  const now = Date.now();
  st.requestTimestamps = st.requestTimestamps.filter((ts) => now - ts < 60_000);
  st.requestTimestamps.push(now);
  st.totalRequests += 1;
}

function buildQuantexSlotHealth(slot: QuantexKeySlot) {
  const st = keyStates[slot];
  const now = Date.now();
  const recent = st.requestTimestamps.filter((ts) => now - ts < 60_000).length;
  return {
    configured: Boolean(st.fingerprint),
    status: !st.fingerprint
      ? 'UNCONFIGURED'
      : st.invalidated
      ? 'INVALID_KEY'
      : st.rateLimitedUntil > now
      ? 'RATE_LIMITED'
      : st.status,
    requestsLastMinute: recent,
    totalRequests: st.totalRequests,
    lastError: st.lastError,
  };
}

export function getQuantexStatusSummary() {
  const keys = getConfiguredQuantexKeys();
  const now = Date.now();
  const key1 = buildQuantexSlotHealth('KEY_1');
  const key2 = buildQuantexSlotHealth('KEY_2');

  const anyHealthy = keys.some((k) => {
    const st = keyStates[k.slot];
    return !st.invalidated && st.rateLimitedUntil <= now && st.status !== 'UNAVAILABLE';
  });

  const allRateLimited =
    keys.length > 0 &&
    keys.every((k) => keyStates[k.slot].rateLimitedUntil > now);
  const allInvalid =
    keys.length > 0 &&
    keys.every((k) => keyStates[k.slot].invalidated);

  return {
    configured: keys.length > 0,
    keysConfigured: keys.length,
    connected: keys.length > 0 && anyHealthy,
    status:
      keys.length === 0
        ? 'KEY_MISSING'
        : allInvalid
        ? 'INVALID_KEY'
        : allRateLimited
        ? 'RATE_LIMITED'
        : anyHealthy
        ? 'READY'
        : 'UNAVAILABLE',
    lastError:
      keys.length === 0
        ? 'QUANTEX API key not configured (set QUANTEX_API_KEY or QX_API_KEY in Secrets).'
        : keys.map((k) => keyStates[k.slot].lastError).find(Boolean) ?? null,
    key1,
    key2,
    detectedEnvVars: getDetectedQuantexEnvVarNames(),
  };
}

export function toQuantexPairSymbol(standardSymbol: string): string | null {
  const clean = standardSymbol.trim().toUpperCase();
  if (!isRealMarketSymbol(clean)) return null;
  if (clean.includes('OTC') || clean.includes('SYNTH')) return null;
  const stripped = clean.replace(/\//g, '').replace(/\s+/g, '');
  if (!/^[A-Z0-9]{4,12}$/.test(stripped)) return null;
  return stripped;
}

export function toQuantexTimeframe(tf: AllowedTimeframe): string | null {
  switch (tf) {
    case '1min':
      return 'M1';
    case '5min':
      return 'M5';
    case '15min':
      return 'M15';
    case '30min':
      return 'M30';
    case '1h':
      return 'H1';
    case '4h':
      return 'H4';
    case '1day':
      return null; // Quantex /v1/candles covers M1..H4
  }
}

export function isQuantexLivePairObject(item: Record<string, unknown>): boolean {
  const sym = typeof item.symbol === 'string' ? item.symbol.trim() : '';
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  const market = typeof item.market === 'string' ? item.market.trim().toLowerCase() : '';
  if (!sym) return false;
  if (market !== 'live') return false;
  if (sym.toLowerCase().includes('otc') || name.toLowerCase().includes('otc')) return false;
  if (sym.toLowerCase().includes('synth') || name.toLowerCase().includes('synth')) return false;
  return true;
}

function readHeaderValue(
  headers: {get(name: string): string | null} | Record<string, string | undefined> | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  if (typeof (headers as {get?: unknown}).get === 'function') {
    return (headers as {get(n: string): string | null}).get(name);
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, string | undefined>)) {
    if (k.toLowerCase() === lower && typeof v === 'string') return v;
  }
  return null;
}

function parseRetryAfterMs(
  headers: {get(name: string): string | null} | Record<string, string | undefined> | undefined,
  fallbackSec = 30,
): number {
  const raw = readHeaderValue(headers, 'retry-after');
  if (raw) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      return Math.min(300_000, Math.max(2_000, Math.round(num * 1000)));
    }
    const dateMs = Date.parse(raw);
    if (Number.isFinite(dateMs) && dateMs > Date.now()) {
      return Math.min(300_000, Math.max(2_000, dateMs - Date.now()));
    }
  }
  return fallbackSec * 1000;
}

function unwrapQuantexData(data: Record<string, unknown>): Record<string, unknown> {
  if (data.data !== undefined && data.data !== null && typeof data.data === 'object') {
    return data.data as Record<string, unknown>;
  }
  return data;
}

async function quantexSingleKeyRequest(
  key: QuantexConfiguredKey,
  pathAndQuery: string,
  options: {method?: 'GET' | 'POST'; body?: Record<string, unknown>; scopeKey?: string; optional?: boolean} = {},
): Promise<Record<string, unknown>> {
  const st = keyStates[key.slot];
  if (st.invalidated && Date.now() - st.invalidatedAt < KEY_INVALIDATION_RETRY_MS) {
    throw new QuantexError(`QUANTEX ${key.slot} key invalidated.`, 'KEY_INVALID');
  }
  if (st.invalidated) {
    st.invalidated = false;
    st.invalidatedAt = 0;
  }
  if (st.rateLimitedUntil > Date.now()) {
    throw new QuantexError(`QUANTEX ${key.slot} rate-limit cooldown active.`, 'RATE_LIMITED');
  }
  if (options.scopeKey && st.unsupportedScopes.has(options.scopeKey)) {
    throw new QuantexError(`QUANTEX ${key.slot} scope ${options.scopeKey} unsupported.`, 'PLAN_UNSUPPORTED');
  }

  recordQuantexKeyUsage(key.slot);

  const fetcher = customQuantexFetcher ?? defaultQuantexFetcher;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key.value}`,
    Accept: 'application/json',
  };
  let bodyStr: string | undefined;
  if (options.body) {
    headers['Content-Type'] = 'application/json';
    bodyStr = JSON.stringify(options.body);
  }

  let response: {
    ok: boolean;
    status: number;
    data: Record<string, unknown>;
    headers?: {get(name: string): string | null} | Record<string, string | undefined>;
  };
  try {
    response = await fetcher(`${QUANTEX_BASE}${pathAndQuery}`, {
      method: options.method || 'GET',
      headers,
      body: bodyStr,
    });
  } catch (err) {
    const qErr =
      err instanceof QuantexError
        ? err
        : new QuantexError(
            sanitizeQuantexText(err instanceof Error ? err.message : 'QUANTEX network error.', [key]),
            'NETWORK_ERROR',
          );
    if (!options.optional) {
      st.status = 'UNAVAILABLE';
      st.lastError = sanitizeQuantexText(qErr.message, [key]);
    }
    throw qErr;
  }

  const {ok, status, data} = response;
  if (!ok || status >= 400 || data.ok === false) {
    const errObj =
      data.error && typeof data.error === 'object' ? (data.error as Record<string, unknown>) : {};
    const apiErrCode = typeof errObj.code === 'string' ? errObj.code.trim().toLowerCase() : '';
    const rawMsg =
      typeof errObj.message === 'string' && errObj.message.trim()
        ? errObj.message.trim()
        : typeof data.message === 'string' && data.message.trim()
        ? data.message.trim()
        : `QUANTEX HTTP ${status}`;
    const cleanMsg = sanitizeQuantexText(rawMsg, [key]);

    // Authentication / permanently disabled key codes per docs/quantex_api.md
    if (
      status === 401 ||
      apiErrCode === 'unauthenticated' ||
      apiErrCode === 'invalid_api_key' ||
      apiErrCode === 'key_invalid' ||
      apiErrCode === 'key_revoked' ||
      apiErrCode === 'key_expired' ||
      apiErrCode === 'account_suspended'
    ) {
      st.invalidated = true;
      st.invalidatedAt = Date.now();
      st.status = 'INVALID';
      st.lastError = cleanMsg;
      throw new QuantexError(`QUANTEX ${key.slot} authentication failed (${apiErrCode || status}): ${cleanMsg}`, 'KEY_INVALID');
    }

    if (apiErrCode === 'ip_not_allowed') {
      st.status = 'UNAVAILABLE';
      st.lastError = cleanMsg;
      throw new QuantexError(`QUANTEX ${key.slot} blocked by IP allowlist: ${cleanMsg}`, 'KEY_INVALID');
    }

    // Plan / scope / broker restrictions
    if (
      status === 403 ||
      apiErrCode === 'insufficient_scope' ||
      apiErrCode === 'plan_upgrade_required' ||
      apiErrCode === 'broker_not_in_plan' ||
      apiErrCode === 'history_limit'
    ) {
      if (options.scopeKey && apiErrCode !== 'broker_not_in_plan') {
        st.unsupportedScopes.add(options.scopeKey);
      }
      if (!options.optional) {
        st.lastError = cleanMsg;
      }
      throw new QuantexError(`QUANTEX ${key.slot} plan/scope restriction (${apiErrCode || status}): ${cleanMsg}`, 'PLAN_UNSUPPORTED');
    }

    // Rate limit / quota exhaustion
    if (
      status === 429 ||
      apiErrCode === 'rate_limited' ||
      apiErrCode === 'quota_exceeded' ||
      apiErrCode === 'daily_quota_exceeded' ||
      apiErrCode === 'too_many_jobs' ||
      apiErrCode === 'too_many_streams'
    ) {
      const defaultCooldownSec =
        apiErrCode === 'quota_exceeded' || apiErrCode === 'daily_quota_exceeded' ? 300 : 30;
      st.rateLimitedUntil = Date.now() + parseRetryAfterMs(response.headers, defaultCooldownSec);
      st.status = 'RATE_LIMITED';
      st.lastError = cleanMsg;
      throw new QuantexError(`QUANTEX ${key.slot} rate-limited (${apiErrCode || 429}): ${cleanMsg}`, 'RATE_LIMITED');
    }

    // Market / symbol level conditions (key remains READY)
    if (apiErrCode === 'market_closed') {
      throw new QuantexError(cleanMsg || 'QUANTEX market is currently closed.', 'STALE_DATA');
    }
    if (apiErrCode === 'ticks_not_supported') {
      if (options.scopeKey === 'ticks') {
        st.unsupportedScopes.add('ticks');
      }
      throw new QuantexError(cleanMsg || 'Live ticks not supported on this broker/plan.', 'PLAN_UNSUPPORTED');
    }
    if (status === 404 || status === 422 || apiErrCode === 'pair_not_found' || apiErrCode === 'validation_failed') {
      throw new QuantexError(cleanMsg || 'Pair not supported on QUANTEX.', 'INVALID_SYMBOL');
    }

    // Upstream 5xx / service busy
    if (!options.optional) {
      st.status = 'UNAVAILABLE';
      st.lastError = cleanMsg;
    }
    throw new QuantexError(`QUANTEX ${key.slot} unavailable (${apiErrCode || status}): ${cleanMsg}`, 'UNAVAILABLE');
  }

  st.invalidated = false;
  st.invalidatedAt = 0;
  st.status = 'READY';
  st.lastError = null;
  st.lastSuccessAt = new Date().toISOString();
  return unwrapQuantexData(data);
}

/**
 * Executes a QUANTEX request across Key 1 -> Key 2 automatically.
 * Always prioritizes KEY_1 when healthy, failing over cleanly to KEY_2 on key/quota/network errors.
 */
async function quantexRequestWithFailover(
  pathAndQuery: string,
  options: {method?: 'GET' | 'POST'; body?: Record<string, unknown>; scopeKey?: string; optional?: boolean} = {},
): Promise<{data: Record<string, unknown>; usedKeySlot: QuantexKeySlot; failedAttempts: ProviderAttemptSummary[]}> {
  const keys = getConfiguredQuantexKeys();
  if (keys.length === 0) {
    throw new QuantexError('QUANTEX API key not configured.', 'KEY_MISSING');
  }

  // Strictly KEY_1 -> KEY_2 priority order
  const ordered = [...keys].sort(
    (a, b) => QUANTEX_SLOTS.indexOf(a.slot) - QUANTEX_SLOTS.indexOf(b.slot),
  );
  const failedAttempts: ProviderAttemptSummary[] = [];
  let lastErr: QuantexError | null = null;

  for (const key of ordered) {
    const st = keyStates[key.slot];
    if (st.invalidated && Date.now() - st.invalidatedAt < KEY_INVALIDATION_RETRY_MS) {
      failedAttempts.push({
        provider: 'QUANTEX',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: 'KEY_INVALID',
        at: new Date().toISOString(),
      });
      continue;
    }
    if (st.rateLimitedUntil > Date.now()) {
      failedAttempts.push({
        provider: 'QUANTEX',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: 'RATE_LIMITED',
        at: new Date().toISOString(),
      });
      continue;
    }
    if (options.scopeKey && st.unsupportedScopes.has(options.scopeKey)) {
      failedAttempts.push({
        provider: 'QUANTEX',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: 'PLAN_UNSUPPORTED',
        at: new Date().toISOString(),
      });
      continue;
    }

    try {
      const data = await quantexSingleKeyRequest(key, pathAndQuery, options);
      if (failedAttempts.length > 0) {
        console.info(`[Quantex] Failover succeeded via ${key.slot} after ${failedAttempts.length} failed slot(s).`);
      }
      return {data, usedKeySlot: key.slot, failedAttempts};
    } catch (err) {
      const qErr =
        err instanceof QuantexError
          ? err
          : new QuantexError(err instanceof Error ? err.message : 'QUANTEX error', 'UNAVAILABLE');
      lastErr = qErr;
      failedAttempts.push({
        provider: 'QUANTEX',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: qErr.code,
        at: new Date().toISOString(),
      });
      if (qErr.code === 'INVALID_SYMBOL' || qErr.code === 'STALE_DATA') {
        break;
      }
      if (qErr.code === 'PLAN_UNSUPPORTED') {
        console.info(`[Quantex] ${key.slot} plan scope unsupported (${qErr.code}); checking backup slot.`);
      } else {
        console.info(`[Quantex] ${key.slot} unavailable (${qErr.code}); evaluating backup slot.`);
      }
    }
  }

  if (lastErr) throw lastErr;
  throw new QuantexError('All configured QUANTEX API keys are cooling down or invalid.', 'UNAVAILABLE');
}

/**
 * Checks public `GET /v1/status` (requires NO API key per QUANTEX docs).
 */
export async function fetchQuantexPublicStatus(forceRefresh = false): Promise<QuantexPublicStatusInfo> {
  if (!forceRefresh && publicStatusCache && publicStatusCache.expiresAt > Date.now()) {
    return publicStatusCache.info;
  }
  const checkedAt = new Date().toISOString();
  const fetcher = customQuantexFetcher ?? defaultQuantexFetcher;
  try {
    const res = await fetcher(`${QUANTEX_BASE}/v1/status`, {
      method: 'GET',
      headers: {Accept: 'application/json'},
    });
    const body = unwrapQuantexData(res.data || {});
    const components =
      body.components && typeof body.components === 'object'
        ? (body.components as Record<string, unknown>)
        : {};
    const overallStatus = typeof body.status === 'string' ? body.status : res.ok ? 'operational' : 'unavailable';
    const marketDataStatus =
      typeof components.market_data === 'string' ? components.market_data : overallStatus;
    const apiComp = typeof components.api === 'string' ? components.api : overallStatus;
    const info: QuantexPublicStatusInfo = {
      reachable: res.ok && res.data?.ok !== false,
      status: overallStatus,
      marketDataStatus,
      apiOperational: res.ok && apiComp === 'operational' && marketDataStatus === 'operational',
      serverTime: typeof body.server_time === 'string' ? body.server_time : undefined,
      checkedAt,
    };
    publicStatusCache = {info, expiresAt: Date.now() + 25_000};
    return info;
  } catch (err) {
    const info: QuantexPublicStatusInfo = {
      reachable: false,
      status: 'unreachable',
      marketDataStatus: 'unknown',
      apiOperational: false,
      checkedAt,
      error: err instanceof Error ? err.message : 'Unable to reach Quantex status endpoint.',
    };
    publicStatusCache = {info, expiresAt: Date.now() + 10_000};
    return info;
  }
}

function normalizeQuantexTickObject(
  raw: Record<string, unknown>,
  source: 'WS' | 'REST',
): QuantexLiveTickSnapshot | null {
  const symbol =
    typeof raw.symbol === 'string' && raw.symbol.trim()
      ? raw.symbol.trim().toUpperCase()
      : typeof raw.pair === 'string' && raw.pair.trim()
      ? raw.pair.trim().toUpperCase()
      : '';
  const price = Number(raw.price);
  if (!symbol || !Number.isFinite(price) || price <= 0) return null;

  const epochMsRaw = Number(raw.epoch_ms);
  const timeStr =
    typeof raw.time === 'string' && raw.time.trim()
      ? raw.time.trim()
      : Number.isFinite(epochMsRaw) && epochMsRaw > 0
      ? new Date(epochMsRaw).toISOString()
      : new Date().toISOString();
  const parsedMs = Number.isFinite(epochMsRaw) && epochMsRaw > 0 ? epochMsRaw : parseUtcIsoMs(timeStr);
  const epochMs = Number.isFinite(parsedMs) && parsedMs > 0 ? parsedMs : Date.now();

  const bidNum = raw.bid !== null && raw.bid !== undefined ? Number(raw.bid) : NaN;
  const askNum = raw.ask !== null && raw.ask !== undefined ? Number(raw.ask) : NaN;

  let runningCandle: QuantexRunningM1Candle | null = null;
  if (raw.candle && typeof raw.candle === 'object') {
    const c = raw.candle as Record<string, unknown>;
    const open = Number(c.open);
    const high = Number(c.high);
    const low = Number(c.low);
    const close = Number(c.close);
    const epoch = Number(c.epoch);
    const cTime =
      typeof c.time === 'string' && c.time.trim()
        ? c.time.trim()
        : Number.isFinite(epoch) && epoch > 0
        ? new Date(epoch * 1000).toISOString()
        : '';
    if (
      cTime &&
      Number.isFinite(open) &&
      Number.isFinite(high) &&
      Number.isFinite(low) &&
      Number.isFinite(close) &&
      open > 0 &&
      close > 0 &&
      high >= low
    ) {
      runningCandle = {
        epoch: Number.isFinite(epoch) && epoch > 0 ? epoch : Math.floor(parseUtcIsoMs(cTime) / 1000),
        time: normalizeIsoUtc(cTime),
        open,
        high: Math.max(high, open, close, price),
        low: Math.min(low, open, close, price),
        close: price,
        secondsLeft: typeof c.seconds_left === 'number' ? c.seconds_left : undefined,
      };
    }
  }

  return {
    symbol,
    price,
    bid: Number.isFinite(bidNum) ? bidNum : null,
    ask: Number.isFinite(askNum) ? askNum : null,
    time: normalizeIsoUtc(timeStr),
    epochMs,
    fresh: raw.fresh !== false && Date.now() - epochMs <= TICK_FRESHNESS_MAX_AGE_MS,
    available: raw.available !== false,
    candle: runningCandle,
    receivedAtMs: Date.now(),
    source,
  };
}

function getFreshCachedTick(qPair: string): QuantexLiveTickSnapshot | null {
  const upper = qPair.toUpperCase();
  const wsSnap = wsLiveTickCache.get(upper);
  if (
    wsSnap &&
    wsSnap.available &&
    wsSnap.fresh &&
    Date.now() - wsSnap.receivedAtMs <= 45_000 &&
    Date.now() - wsSnap.epochMs <= TICK_FRESHNESS_MAX_AGE_MS
  ) {
    return wsSnap;
  }
  const restSnap = restTicksMemo.get(upper);
  if (
    restSnap &&
    restSnap.expiresAt > Date.now() &&
    restSnap.snapshot.available &&
    restSnap.snapshot.fresh
  ) {
    return restSnap.snapshot;
  }
  return null;
}

/**
 * Maintains a real-time WebSocket stream (`wss://live.quantexbot.pro/v1/ticks?ticket=...`)
 * when a valid Business / Full Market Data key is active. Safe no-op in test/mocked environments.
 */
async function ensureQuantexTickStream(pairsToTrack: string[]): Promise<void> {
  // Do not open real sockets during isolated unit tests using a custom HTTP fetcher
  if (customQuantexFetcher) return;
  if (tickWsDisabledUntil > Date.now()) return;

  const keys = getConfiguredQuantexKeys().filter((k) => {
    const st = keyStates[k.slot];
    return !st.invalidated && st.rateLimitedUntil <= Date.now() && !st.unsupportedScopes.has('ticks');
  });
  if (keys.length === 0) return;

  let pairsChanged = false;
  for (const p of pairsToTrack) {
    const clean = p.trim().toUpperCase();
    if (!clean || clean.includes('OTC')) continue;
    if (!wsSubscribedPairs.has(clean)) {
      if (wsSubscribedPairs.size >= 20) {
        const oldest = wsSubscribedPairs.values().next().value;
        if (oldest) wsSubscribedPairs.delete(oldest);
      }
      wsSubscribedPairs.add(clean);
      pairsChanged = true;
    }
  }

  const desiredPairs = Array.from(wsSubscribedPairs).slice(0, 20).sort();
  if (desiredPairs.length === 0) return;
  const desiredKey = desiredPairs.join(',');

  const sessionStillFresh = tickWsSessionEndsAt === 0 || tickWsSessionEndsAt - Date.now() > 60_000;
  if (
    tickWs &&
    tickWs.readyState === WebSocket.OPEN &&
    tickWsPairsKey === desiredKey &&
    sessionStillFresh &&
    !pairsChanged
  ) {
    return;
  }
  if (tickWsConnecting && tickWsPairsKey === desiredKey && !pairsChanged) {
    return tickWsConnecting;
  }

  closeTickWebSocket();
  tickWsPairsKey = desiredKey;

  tickWsConnecting = (async () => {
    try {
      const {data} = await quantexRequestWithFailover(
        `/v1/stream/ticks/socket?broker=quotex&pairs=${encodeURIComponent(desiredKey)}`,
        {scopeKey: 'ticks', optional: true},
      );
      const wsUrl = typeof data.url === 'string' ? data.url : '';
      if (!wsUrl.startsWith('wss://') && !wsUrl.startsWith('ws://')) {
        tickWsDisabledUntil = Date.now() + 60_000;
        return;
      }

      if (typeof data.session_ends_at === 'string') {
        const endMs = Date.parse(data.session_ends_at);
        if (Number.isFinite(endMs)) tickWsSessionEndsAt = endMs;
      }
      if (Array.isArray(data.ticks)) {
        for (const t of data.ticks) {
          if (!t || typeof t !== 'object') continue;
          const snap = normalizeQuantexTickObject(t as Record<string, unknown>, 'WS');
          if (snap) wsLiveTickCache.set(snap.symbol, snap);
        }
      }

      await new Promise<void>((resolve) => {
        let settled = false;
        const ws = new WebSocket(wsUrl, {handshakeTimeout: 6_500});
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }, 4_500);

        ws.on('open', () => {
          clearTimeout(timer);
          tickWs = ws;
          if (tickWsKeepaliveTimer) clearInterval(tickWsKeepaliveTimer);
          tickWsKeepaliveTimer = setInterval(() => {
            if (tickWs && tickWs.readyState === WebSocket.OPEN) {
              try {
                tickWs.ping();
              } catch {
                // ignore ping errors
              }
            }
          }, 25_000);
          tickWsKeepaliveTimer.unref?.();
          if (!settled) {
            settled = true;
            resolve();
          }
        });

        ws.on('message', (raw) => {
          try {
            const text = typeof raw === 'string' ? raw : raw.toString('utf8');
            const msg = JSON.parse(text) as Record<string, unknown>;
            if (msg.type === 'tick') {
              const snap = normalizeQuantexTickObject(msg, 'WS');
              if (snap) {
                wsLiveTickCache.set(snap.symbol, snap);
              }
            } else if (msg.type === 'reconnect') {
              closeTickWebSocket();
            }
          } catch {
            // ignore malformed tick frames
          }
        });

        ws.on('close', (code) => {
          clearTimeout(timer);
          if (code === 4029) {
            tickWsDisabledUntil = Date.now() + 60_000;
          } else if (code !== 4000) {
            tickWsDisabledUntil = Date.now() + 10_000;
          }
          closeTickWebSocket();
          if (!settled) {
            settled = true;
            resolve();
          }
        });

        ws.on('error', () => {
          clearTimeout(timer);
          tickWsDisabledUntil = Date.now() + 20_000;
          closeTickWebSocket();
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });
    } catch (err) {
      if (err instanceof QuantexError && (err.code === 'PLAN_UNSUPPORTED' || err.code === 'KEY_INVALID')) {
        tickWsDisabledUntil = Date.now() + 5 * 60_000;
      } else {
        tickWsDisabledUntil = Date.now() + 30_000;
      }
    } finally {
      tickWsConnecting = null;
    }
  })();

  return tickWsConnecting;
}

/**
 * Step 01: Fetch verified Quotex LIVE real-market pairs only (never OTC).
 */
export async function fetchQuantexLivePairs(openOnly = false): Promise<MarketSymbol[]> {
  if (livePairsCache && livePairsCache.expiresAt > Date.now()) {
    return livePairsCache.pairs;
  }

  const {data: raw, usedKeySlot} = await quantexRequestWithFailover(
    `/v1/pairs?broker=quotex&market=live&open=${openOnly ? 'true' : 'false'}`,
    {scopeKey: 'markets'},
  );
  const items = Array.isArray(raw) ? raw : Array.isArray(raw.pairs) ? raw.pairs : [];
  const livePairs: MarketSymbol[] = [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (!isQuantexLivePairObject(obj)) continue;

    const qSym = String(obj.symbol).trim().toUpperCase();
    const displayName = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : qSym;
    const formattedSymbol =
      displayName.includes('/') && !displayName.includes('(')
        ? displayName.toUpperCase()
        : qSym.length === 6
        ? `${qSym.slice(0, 3)}/${qSym.slice(3)}`
        : qSym;

    if (!isRealMarketSymbol(formattedSymbol, displayName)) continue;

    const catRaw = typeof obj.category === 'string' ? obj.category.toLowerCase() : '';
    let category: MarketSymbol['category'] = 'Forex';
    if (catRaw.includes('crypto') || formattedSymbol.startsWith('BTC') || formattedSymbol.startsWith('ETH')) {
      category = 'Crypto';
    } else if (catRaw.includes('commod') || formattedSymbol.startsWith('XAU') || formattedSymbol.startsWith('XAG')) {
      category = 'Commodities';
    } else if (catRaw.includes('stock') || catRaw.includes('index') || !formattedSymbol.includes('/')) {
      category = 'Indices & Equities';
    }

    const openNow = resolveLiveMarketOpenStatus(
      formattedSymbol,
      typeof obj.open === 'boolean' ? obj.open : undefined,
    );
    livePairs.push({
      symbol: formattedSymbol,
      name: displayName,
      category,
      logoId: getMarketLogoMeta(formattedSymbol).logoId,
      source: 'QUANTEX_LIVE',
      payout: typeof obj.payout === 'number' ? obj.payout : undefined,
      openNow,
    });
  }

  if (livePairs.length > 0) {
    livePairsCache = {pairs: livePairs, expiresAt: Date.now() + 120_000, usedKeySlot};
  }
  return livePairs;
}

export interface QuantexCandleFetchResult {
  symbol: string;
  quantexPair: string;
  candles: Candle[];
  livePrice: number;
  dataTimestamp: string;
  payout?: number;
  usedKeySlot: QuantexKeySlot;
  failedAttempts: ProviderAttemptSummary[];
  duplicateCandlesRemoved: number;
  missingCandleGaps: number;
  corruptedCandlesRejected: number;
  frozenFeedDetected: boolean;
}

function parseUtcIsoMs(raw: string): number {
  const clean = (raw || '').trim();
  if (!clean) return NaN;
  const iso = clean.includes('T') ? clean : clean.replace(' ', 'T');
  return Date.parse(iso.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
}

function normalizeIsoUtc(raw: string): string {
  const ms = parseUtcIsoMs(raw);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  return raw.trim();
}

function validateAndSanitizeQuantexCandles(
  rawCandles: unknown[],
  interval: AllowedTimeframe,
): {
  candles: Candle[];
  duplicateCandlesRemoved: number;
  missingCandleGaps: number;
  corruptedCandlesRejected: number;
  frozenFeedDetected: boolean;
} {
  const intervalMs = timeframeToMs(interval);
  const maxFutureTs = Date.now() + intervalMs + 60_000;
  const seenTs = new Set<number>();
  let duplicateCandlesRemoved = 0;
  let corruptedCandlesRejected = 0;
  const parsed: Array<Candle & {ts: number}> = [];

  for (const row of rawCandles) {
    if (!row || typeof row !== 'object') {
      corruptedCandlesRejected += 1;
      continue;
    }
    const c = row as Record<string, unknown>;
    const rawTime = typeof c.time === 'string' ? c.time.trim() : '';
    const epochSec = Number(c.epoch);
    const time =
      rawTime
        ? normalizeIsoUtc(rawTime)
        : Number.isFinite(epochSec) && epochSec > 0
        ? new Date(epochSec * 1000).toISOString()
        : '';
    const open = Number(c.open);
    const high = Number(c.high);
    const low = Number(c.low);
    const close = Number(c.close);
    const volume = c.volume !== undefined ? Number(c.volume) : undefined;
    const ts = Number.isFinite(epochSec) && epochSec > 0 ? epochSec * 1000 : parseUtcIsoMs(time);

    const maxBody = Math.max(open, close);
    const minBody = Math.min(open, close);
    if (
      !time ||
      !Number.isFinite(ts) ||
      ts > maxFutureTs ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      open <= 0 ||
      close <= 0 ||
      high <= 0 ||
      low <= 0 ||
      high < low ||
      high < maxBody * (1 - 1e-6) ||
      low > minBody * (1 + 1e-6)
    ) {
      corruptedCandlesRejected += 1;
      continue;
    }

    const bucketTs = Math.floor(ts / intervalMs) * intervalMs;
    if (seenTs.has(bucketTs)) {
      duplicateCandlesRemoved += 1;
      continue;
    }
    seenTs.add(bucketTs);

    parsed.push({
      datetime: time,
      open,
      high: Math.max(high, maxBody),
      low: Math.min(low, minBody),
      close,
      volume: Number.isFinite(volume) && volume! >= 0 ? volume : undefined,
      ts,
    });
  }

  parsed.sort((a, b) => a.ts - b.ts);

  let missingCandleGaps = 0;
  const recentForGapCheck = parsed.slice(-40);
  for (let i = 1; i < recentForGapCheck.length; i++) {
    const diff = recentForGapCheck[i].ts - recentForGapCheck[i - 1].ts;
    if (diff > intervalMs * 2.2 && diff < (interval === '1day' ? 96 * 3600_000 : 12 * 3600_000)) {
      missingCandleGaps += 1;
    }
  }

  const last10 = parsed.slice(-10);
  const zeroRangeBars = last10.filter((c) => c.high - c.low <= Math.max(c.close * 1e-8, 1e-12)).length;
  const distinctCloses = new Set(last10.map((c) => c.close)).size;
  const frozenFeedDetected = last10.length >= 10 && (zeroRangeBars >= 6 || distinctCloses <= 2);

  return {
    candles: parsed.map(({ts: _ts, ...candle}) => candle),
    duplicateCandlesRemoved,
    missingCandleGaps,
    corruptedCandlesRejected,
    frozenFeedDetected,
  };
}

/**
 * Merges a live Quantex tick (plus its running M1 candle if available) onto closed `/v1/candles`
 * per official QUANTEX docs ("Build a live chart that matches the broker").
 */
function mergeLiveTickIntoCandles(
  closedCandles: Candle[],
  interval: AllowedTimeframe,
  tick: QuantexLiveTickSnapshot,
): {candles: Candle[]; livePrice: number; dataTimestamp: string} {
  if (closedCandles.length === 0) {
    return {candles: closedCandles, livePrice: tick.price, dataTimestamp: tick.time};
  }

  const out = closedCandles.map((c) => ({...c}));
  const latest = out[out.length - 1];
  const intervalMs = timeframeToMs(interval);
  const latestBucketMs = Math.floor(parseUtcIsoMs(latest.datetime) / intervalMs) * intervalMs;
  const tickCandleMs =
    tick.candle && Number.isFinite(tick.candle.epoch) && tick.candle.epoch > 0
      ? tick.candle.epoch * 1000
      : tick.epochMs;
  const targetBucketMs = Math.floor(tickCandleMs / intervalMs) * intervalMs;

  if (Number.isFinite(targetBucketMs) && Number.isFinite(latestBucketMs)) {
    if (targetBucketMs === latestBucketMs) {
      latest.high = Math.max(latest.high, tick.price, tick.candle?.high ?? tick.price);
      latest.low = Math.min(latest.low, tick.price, tick.candle?.low ?? tick.price);
      latest.close = tick.price;
    } else if (targetBucketMs > latestBucketMs) {
      if (interval === '1min' && tick.candle && tick.candle.epoch * 1000 === targetBucketMs) {
        out.push({
          datetime: new Date(targetBucketMs).toISOString(),
          open: tick.candle.open,
          high: Math.max(tick.candle.high, tick.price),
          low: Math.min(tick.candle.low, tick.price),
          close: tick.price,
        });
      } else {
        const runningOpen = latest.close;
        const tickHigh =
          tick.candle && Math.floor(tick.candle.epoch * 1000 / intervalMs) * intervalMs === targetBucketMs
            ? Math.max(runningOpen, tick.candle.high, tick.price)
            : Math.max(runningOpen, tick.price);
        const tickLow =
          tick.candle && Math.floor(tick.candle.epoch * 1000 / intervalMs) * intervalMs === targetBucketMs
            ? Math.min(runningOpen, tick.candle.low, tick.price)
            : Math.min(runningOpen, tick.price);
        out.push({
          datetime: new Date(targetBucketMs).toISOString(),
          open: runningOpen,
          high: tickHigh,
          low: tickLow,
          close: tick.price,
        });
      }
    }
  }

  return {
    candles: out,
    livePrice: tick.price,
    dataTimestamp: tick.time,
  };
}

export async function fetchQuantexLiveCandles(
  standardSymbol: string,
  interval: AllowedTimeframe,
  limit = 240,
  options: {bypassCache?: boolean} = {},
): Promise<QuantexCandleFetchResult> {
  if (!isRealMarketSymbol(standardSymbol) || !isAllowedTimeframe(interval)) {
    throw new QuantexError('Only real-market symbols and supported timeframes are allowed.', 'INVALID_SYMBOL');
  }
  const qPair = toQuantexPairSymbol(standardSymbol);
  const qTf = toQuantexTimeframe(interval);
  if (!qPair || !qTf) {
    throw new QuantexError(`Pair/timeframe unavailable on QUANTEX (${standardSymbol} ${interval}).`, 'INVALID_SYMBOL');
  }

  const keys = getConfiguredQuantexKeys();
  if (keys.length === 0) {
    throw new QuantexError('QUANTEX API key not configured.', 'KEY_MISSING');
  }
  const ordered = [...keys].sort(
    (a, b) => QUANTEX_SLOTS.indexOf(a.slot) - QUANTEX_SLOTS.indexOf(b.slot),
  );

  // Kick off/keep alive real-time WS tick stream in background when supported
  void ensureQuantexTickStream([qPair]);

  const cacheKey = `${qPair}:${qTf}:${limit}`;
  const cachedBase = !options.bypassCache ? candleSeriesCache.get(cacheKey) : undefined;
  if (cachedBase && cachedBase.expiresAt > Date.now()) {
    const cachedKeyObj = ordered.find((k) => k.slot === cachedBase.usedKeySlot) || ordered[0];
    const wsTick = getFreshCachedTick(qPair);
    let finalCandles = cachedBase.candles;
    let livePrice = cachedBase.candles[cachedBase.candles.length - 1]?.close ?? 0;
    let dataTimestamp = cachedBase.candles[cachedBase.candles.length - 1]?.datetime ?? new Date().toISOString();

    if (wsTick) {
      const merged = mergeLiveTickIntoCandles(cachedBase.candles, interval, wsTick);
      finalCandles = merged.candles;
      livePrice = merged.livePrice;
      dataTimestamp = merged.dataTimestamp;
    } else if (cachedKeyObj && !keyStates[cachedKeyObj.slot].unsupportedScopes.has('ticks')) {
      try {
        const tickData = await quantexSingleKeyRequest(
          cachedKeyObj,
          `/v1/ticks?broker=quotex&pairs=${encodeURIComponent(qPair)}`,
          {scopeKey: 'ticks', optional: true},
        );
        const ticks = Array.isArray(tickData.ticks) ? tickData.ticks : [];
        const match = ticks.find((t): t is Record<string, unknown> => {
          if (!t || typeof t !== 'object') return false;
          const rec = t as Record<string, unknown>;
          const sym = String(rec.symbol || rec.pair || '').trim().toUpperCase();
          return sym === qPair;
        });
        const snap = match ? normalizeQuantexTickObject(match, 'REST') : null;
        if (snap && snap.available && snap.fresh) {
          restTicksMemo.set(qPair, {snapshot: snap, expiresAt: Date.now() + 2_000});
          const merged = mergeLiveTickIntoCandles(cachedBase.candles, interval, snap);
          finalCandles = merged.candles;
          livePrice = merged.livePrice;
          dataTimestamp = merged.dataTimestamp;
        }
      } catch {
        // Optional tick upgrade failed cleanly
      }
    }

    return {
      symbol: standardSymbol.toUpperCase(),
      quantexPair: qPair,
      candles: finalCandles,
      livePrice,
      dataTimestamp,
      payout: cachedBase.payout,
      usedKeySlot: cachedBase.usedKeySlot,
      failedAttempts: [],
      duplicateCandlesRemoved: cachedBase.duplicateCandlesRemoved,
      missingCandleGaps: cachedBase.missingCandleGaps,
      corruptedCandlesRejected: cachedBase.corruptedCandlesRejected,
      frozenFeedDetected: cachedBase.frozenFeedDetected,
    };
  }

  const failedAttempts: ProviderAttemptSummary[] = [];
  let lastErr: QuantexError | null = null;

  for (const key of ordered) {
    const st = keyStates[key.slot];
    if (st.invalidated && Date.now() - st.invalidatedAt < KEY_INVALIDATION_RETRY_MS) {
      failedAttempts.push({
        provider: 'QUANTEX',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: 'KEY_INVALID',
        at: new Date().toISOString(),
      });
      continue;
    }
    if (st.rateLimitedUntil > Date.now()) {
      failedAttempts.push({
        provider: 'QUANTEX',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: 'RATE_LIMITED',
        at: new Date().toISOString(),
      });
      continue;
    }
    if (st.unsupportedScopes.has('candles')) {
      failedAttempts.push({
        provider: 'QUANTEX',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: 'PLAN_UNSUPPORTED',
        at: new Date().toISOString(),
      });
      continue;
    }

    try {
      const data = await quantexSingleKeyRequest(
        key,
        `/v1/candles?broker=quotex&pair=${encodeURIComponent(qPair)}&tf=${encodeURIComponent(qTf)}&limit=${limit}`,
        {scopeKey: 'candles'},
      );

      const returnedSymbol = typeof data.symbol === 'string' ? data.symbol : qPair;
      if (returnedSymbol.toLowerCase().includes('otc')) {
        throw new QuantexError('Rejected OTC data returned by upstream feed.', 'INVALID_SYMBOL');
      }

      const rawCandles = Array.isArray(data.candles) ? data.candles : [];
      const validated = validateAndSanitizeQuantexCandles(rawCandles, interval);
      const {candles, duplicateCandlesRemoved, missingCandleGaps, corruptedCandlesRejected, frozenFeedDetected} =
        validated;

      if (candles.length < 30) {
        throw new QuantexError(
          `Insufficient valid QUANTEX candles (${candles.length}, rejected=${corruptedCandlesRejected}) for ${qPair}.`,
          'UNAVAILABLE',
        );
      }

      if (frozenFeedDetected) {
        throw new QuantexError(
          `QUANTEX candle feed for ${qPair} (${qTf}) appears frozen (repeated identical or zero-range bars).`,
          'STALE_DATA',
        );
      }

      if (missingCandleGaps >= 6) {
        throw new QuantexError(
          `QUANTEX candle feed for ${qPair} (${qTf}) is incomplete (${missingCandleGaps} missing interval gaps in recent bars).`,
          'UNAVAILABLE',
        );
      }

      const latestCandle = candles[candles.length - 1];
      const latestTs = parseUtcIsoMs(latestCandle.datetime);
      const intervalMs = timeframeToMs(interval);
      const ageMs = Number.isFinite(latestTs) ? Math.max(0, Date.now() - latestTs) : Infinity;

      // Remember QUANTEX /v1/candles only emits *closed* candles (so M5 at :23 has newest candle :15, age 8m)
      let liveTick: QuantexLiveTickSnapshot | null = getFreshCachedTick(qPair);
      if (!liveTick && !st.unsupportedScopes.has('ticks')) {
        try {
          const tickData = await quantexSingleKeyRequest(
            key,
            `/v1/ticks?broker=quotex&pairs=${encodeURIComponent(qPair)}`,
            {scopeKey: 'ticks', optional: true},
          );
          const ticks = Array.isArray(tickData.ticks) ? tickData.ticks : [];
          const match = ticks.find((t): t is Record<string, unknown> => {
            if (!t || typeof t !== 'object') return false;
            const rec = t as Record<string, unknown>;
            const sym = String(rec.symbol || rec.pair || '').trim().toUpperCase();
            return sym === qPair;
          });
          const snap = match ? normalizeQuantexTickObject(match, 'REST') : null;
          if (snap && snap.available && snap.fresh) {
            restTicksMemo.set(qPair, {snapshot: snap, expiresAt: Date.now() + 2_000});
            liveTick = snap;
          }
        } catch {
          // Tick scope optional on Candle Basic / Pro plans; candle close remains valid if candle is fresh
        }
      }

      const tickMatchesPriceRange =
        liveTick !== null &&
        latestCandle.close > 0 &&
        Math.abs(liveTick.price - latestCandle.close) / latestCandle.close <= 0.05;
      const maxAllowedCandleAgeMs = tickMatchesPriceRange
        ? Math.max(intervalMs * 6, 15 * 60_000)
        : Math.max(intervalMs * 3.5, 10 * 60_000);

      if (!Number.isFinite(latestTs) || ageMs > maxAllowedCandleAgeMs) {
        throw new QuantexError(`QUANTEX candles for ${qPair} are stale or market is closed.`, 'STALE_DATA');
      }

      const lastRow = rawCandles[rawCandles.length - 1] as Record<string, unknown> | undefined;
      const payout = lastRow && typeof lastRow.payout === 'number' ? lastRow.payout : undefined;

      // Cache closed candles for brief reuse while live ticks overlay on top
      const ttlMs = interval === '1min' ? 12_000 : interval === '5min' ? 20_000 : 30_000;
      candleSeriesCache.set(cacheKey, {
        rawCandles,
        candles,
        payout,
        duplicateCandlesRemoved,
        missingCandleGaps,
        corruptedCandlesRejected,
        frozenFeedDetected,
        usedKeySlot: key.slot,
        expiresAt: Date.now() + ttlMs,
      });

      let finalCandles = candles;
      let livePrice = latestCandle.close;
      let dataTimestamp = latestCandle.datetime;

      if (liveTick && tickMatchesPriceRange) {
        const merged = mergeLiveTickIntoCandles(candles, interval, liveTick);
        finalCandles = merged.candles;
        livePrice = merged.livePrice;
        dataTimestamp = merged.dataTimestamp;
      }

      console.info(
        `[Quantex] ${qPair} (${qTf}) slot=${key.slot} LIVE candles=${finalCandles.length} dupRemoved=${duplicateCandlesRemoved} gaps=${missingCandleGaps} livePrice=${livePrice} ts=${dataTimestamp}`,
      );

      return {
        symbol: standardSymbol.toUpperCase(),
        quantexPair: qPair,
        candles: finalCandles,
        livePrice,
        dataTimestamp,
        payout,
        usedKeySlot: key.slot,
        failedAttempts,
        duplicateCandlesRemoved,
        missingCandleGaps,
        corruptedCandlesRejected,
        frozenFeedDetected,
      };
    } catch (err) {
      const qErr =
        err instanceof QuantexError
          ? err
          : new QuantexError(err instanceof Error ? err.message : 'QUANTEX error', 'UNAVAILABLE');
      lastErr = qErr;
      failedAttempts.push({
        provider: 'QUANTEX',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: qErr.code,
        at: new Date().toISOString(),
      });
      if (qErr.code === 'PLAN_UNSUPPORTED') {
        console.info(`[Quantex] Candle scope unsupported on ${key.slot} (${qErr.code}); checking backup slot.`);
      } else if (qErr.code === 'STALE_DATA' || qErr.code === 'INVALID_SYMBOL') {
        console.info(`[Quantex] ${qPair} feed stale or market closed (${qErr.code}); routing to fallback provider.`);
        break;
      } else {
        console.info(`[Quantex] Candle slot ${key.slot} unavailable (${qErr.code}); checking backup slot.`);
      }
    }
  }

  throw lastErr ?? new QuantexError('QUANTEX candle feed unavailable across configured keys.', 'UNAVAILABLE');
}

export async function fetchQuantexLiveQuotes(standardSymbols: string[]): Promise<
  Array<{
    symbol: string;
    price: number;
    open: number;
    high: number;
    low: number;
    datetime: string;
  }>
> {
  const mapped = standardSymbols
    .map((s) => ({standard: s.toUpperCase().trim(), q: toQuantexPairSymbol(s)}))
    .filter((x): x is {standard: string; q: string} => Boolean(x.q));
  if (mapped.length === 0) return [];

  const qPairs = mapped.map((m) => m.q);
  void ensureQuantexTickStream(qPairs);

  const results: Array<{
    symbol: string;
    price: number;
    open: number;
    high: number;
    low: number;
    datetime: string;
  }> = [];
  const missingForRest: Array<{standard: string; q: string}> = [];

  for (const m of mapped) {
    const cached = getFreshCachedTick(m.q);
    if (cached) {
      results.push({
        symbol: m.standard,
        price: cached.price,
        open: cached.candle?.open || cached.price,
        high: cached.candle?.high || cached.price,
        low: cached.candle?.low || cached.price,
        datetime: cached.time,
      });
    } else {
      missingForRest.push(m);
    }
  }

  if (missingForRest.length === 0) {
    return results;
  }

  const fetchCandleQuoteFallbacks = async (targets: Array<{standard: string; q: string}>) => {
    const settled = await Promise.allSettled(
      targets.slice(0, 6).map(async (m) => {
        const {data} = await quantexRequestWithFailover(
          `/v1/candles?broker=quotex&pair=${encodeURIComponent(m.q)}&tf=M1&limit=5`,
          {scopeKey: 'candles'},
        );
        const rawCandles = Array.isArray(data.candles) ? data.candles : [];
        if (rawCandles.length === 0) return null;
        const last = rawCandles[rawCandles.length - 1] as Record<string, unknown>;
        const first = rawCandles[0] as Record<string, unknown>;
        const close = Number(last.close);
        const open = Number(first.open) || Number(last.open) || close;
        const high = Math.max(...rawCandles.map((c) => Number((c as Record<string, unknown>).high) || close));
        const low = Math.min(...rawCandles.map((c) => Number((c as Record<string, unknown>).low) || close));
        const lastEpoch = Number(last.epoch);
        const time =
          typeof last.time === 'string' && last.time.trim()
            ? normalizeIsoUtc(last.time)
            : Number.isFinite(lastEpoch) && lastEpoch > 0
            ? new Date(lastEpoch * 1000).toISOString()
            : new Date().toISOString();
        const ts = parseUtcIsoMs(time);
        if (!Number.isFinite(close) || close <= 0 || !Number.isFinite(ts) || Date.now() - ts > 15 * 60_000) {
          return null;
        }
        return {
          symbol: m.standard,
          price: close,
          open,
          high,
          low,
          datetime: time,
        };
      }),
    );
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value) {
        results.push(r.value);
      }
    }
  };

  try {
    const {data: tickData} = await quantexRequestWithFailover(
      `/v1/ticks?broker=quotex&pairs=${encodeURIComponent(missingForRest.map((m) => m.q).join(','))}`,
      {scopeKey: 'ticks', optional: true},
    );
    const ticks = Array.isArray(tickData.ticks) ? tickData.ticks : [];
    const stillMissing: Array<{standard: string; q: string}> = [];

    for (const m of missingForRest) {
      const row = ticks.find((t): t is Record<string, unknown> => {
        if (!t || typeof t !== 'object') return false;
        const rec = t as Record<string, unknown>;
        const sym = String(rec.symbol || rec.pair || '').trim().toUpperCase();
        return sym === m.q;
      });
      if (!row) {
        stillMissing.push(m);
        continue;
      }
      const snap = normalizeQuantexTickObject(row, 'REST');
      if (!snap || !snap.available) {
        stillMissing.push(m);
        continue;
      }
      restTicksMemo.set(m.q, {snapshot: snap, expiresAt: Date.now() + 2_000});
      results.push({
        symbol: m.standard,
        price: snap.price,
        open: snap.candle?.open || snap.price,
        high: snap.candle?.high || snap.price,
        low: snap.candle?.low || snap.price,
        datetime: snap.time,
      });
    }
    if (stillMissing.length > 0) {
      await fetchCandleQuoteFallbacks(stillMissing);
    }
    return results;
  } catch (err) {
    // Candle Basic / Candle Data API / Pro plans do not include `/v1/ticks` (`PLAN_UNSUPPORTED`),
    // and `/v1/ticks` may transiently time out under load — fall back to latest M1 candles cleanly.
    if (
      err instanceof QuantexError &&
      (err.code === 'PLAN_UNSUPPORTED' || err.code === 'TIMEOUT' || err.code === 'UNAVAILABLE')
    ) {
      await fetchCandleQuoteFallbacks(missingForRest);
      return results;
    }
    throw err;
  }
}

/**
 * Optional QUANTEX signal endpoint (manual mode, LIVE market strictly verified).
 * Returns null cleanly if plan doesn't include signals:read or market returns no_signal.
 */
export async function fetchQuantexNativeSignal(
  standardSymbol: string,
  interval: AllowedTimeframe,
): Promise<{
  signalId?: string;
  direction: SignalDirection;
  confidence: number;
  entryAt?: string;
  expiryAt?: string;
  strategy?: string;
  payout?: number;
} | null> {
  const qPair = toQuantexPairSymbol(standardSymbol);
  const qTf = toQuantexTimeframe(interval);
  if (!qPair || !qTf) return null;

  const signalTf = qTf === 'M1' || qTf === 'M5' || qTf === 'M15' ? qTf : 'M5';

  try {
    const {data} = await quantexRequestWithFailover('/v1/signals', {
      method: 'POST',
      scopeKey: 'signals',
      body: {
        broker: 'quotex',
        mode: 'manual',
        pair: qPair,
        timeframe: signalTf,
        strategy: 'hybrid',
        mtg: 0,
      },
    });

    const marketType = typeof data.market === 'string' ? data.market.toLowerCase() : '';
    const returnedPair = typeof data.pair === 'string' ? data.pair.toLowerCase() : '';
    if (marketType === 'otc' || returnedPair.includes('otc')) {
      console.warn('[Quantex] Signal response was OTC — strictly rejected.');
      return null;
    }

    const dirRaw = typeof data.direction === 'string' ? data.direction.toUpperCase() : '';
    if (data.status === 'no_signal' || (dirRaw !== 'CALL' && dirRaw !== 'PUT')) {
      return null;
    }

    const rawId =
      typeof data.signal_id === 'string'
        ? data.signal_id
        : typeof data.id === 'string'
        ? data.id
        : typeof data.id === 'number'
        ? String(data.id)
        : undefined;

    const conf = Number(data.confidence);
    return {
      signalId: rawId,
      direction: dirRaw as 'CALL' | 'PUT',
      confidence: Number.isFinite(conf) ? Math.max(45, Math.min(83, Math.round(conf))) : 68,
      entryAt: typeof data.entry_at === 'string' ? data.entry_at : undefined,
      expiryAt: typeof data.expiry_at === 'string' ? data.expiry_at : undefined,
      strategy: typeof data.strategy === 'string' ? data.strategy : 'hybrid',
      payout: typeof data.payout === 'number' ? data.payout : undefined,
    };
  } catch (err) {
    console.info(
      '[Quantex] Native signal endpoint skipped/unavailable, continuing with technical engine:',
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

export interface QuantexHistoryEntry {
  signalId?: string;
  pair: string;
  outcome: 'DIRECT_WIN' | 'MTG_WIN' | 'LOSS' | 'PENDING';
  closePrice?: number;
  mtgPrice?: number;
  verifiedAt?: string;
}

/**
 * Fetches settled signal outcomes from QUANTEX /v1/history (LIVE market only).
 */
export async function fetchQuantexSignalHistory(limit = 40): Promise<QuantexHistoryEntry[]> {
  if (!getQuantexStatusSummary().configured) return [];
  try {
    const {data} = await quantexRequestWithFailover(`/v1/history?broker=quotex&market=live&limit=${limit}`, {
      scopeKey: 'history',
    });
    const rows = Array.isArray(data)
      ? data
      : Array.isArray(data.history)
      ? data.history
      : Array.isArray(data.signals)
      ? data.signals
      : [];

    const parsed: QuantexHistoryEntry[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const pairRaw = String(r.pair || r.symbol || '').toUpperCase();
      if (!pairRaw || pairRaw.includes('OTC')) continue;

      const resultRaw = String(r.result || r.outcome || r.status || '').toUpperCase();
      const mtgStep = Number(r.mtg_step ?? r.mtg ?? 0);
      let outcome: QuantexHistoryEntry['outcome'] = 'PENDING';
      if (resultRaw.includes('MTG') && resultRaw.includes('WIN')) {
        outcome = 'MTG_WIN';
      } else if (resultRaw === 'WIN' || resultRaw === 'DIRECT_WIN') {
        outcome = mtgStep >= 1 ? 'MTG_WIN' : 'DIRECT_WIN';
      } else if (resultRaw === 'LOSS' || resultRaw === 'LOSE') {
        outcome = 'LOSS';
      }

      const signalId =
        typeof r.signal_id === 'string'
          ? r.signal_id
          : typeof r.id === 'string'
          ? r.id
          : typeof r.id === 'number'
          ? String(r.id)
          : undefined;
      const closePrice = Number(r.close_price ?? r.exit_price ?? r.verified_price);
      const mtgPrice = Number(r.mtg_price);

      parsed.push({
        signalId,
        pair: pairRaw,
        outcome,
        closePrice: Number.isFinite(closePrice) ? closePrice : undefined,
        mtgPrice: Number.isFinite(mtgPrice) ? mtgPrice : undefined,
        verifiedAt: typeof r.settled_at === 'string' ? r.settled_at : typeof r.updated_at === 'string' ? r.updated_at : undefined,
      });
    }
    return parsed;
  } catch {
    return [];
  }
}

/**
 * Probes all configured QUANTEX keys independently (plus public `/v1/status`) for live status inspection
 * without exposing raw secrets or generating fake data.
 */
export async function probeQuantexKeys(): Promise<{
  configured: boolean;
  connected: boolean;
  keysConfigured: number;
  healthySlots: QuantexKeySlot[];
  livePairsCount?: number;
  key1: ReturnType<typeof buildQuantexSlotHealth>;
  key2: ReturnType<typeof buildQuantexSlotHealth>;
  detectedEnvVars: string[];
  serverStatus?: QuantexPublicStatusInfo;
}> {
  const keys = getConfiguredQuantexKeys();
  const serverStatusPromise = fetchQuantexPublicStatus(false);

  if (keys.length === 0) {
    const serverStatus = await serverStatusPromise;
    return {
      configured: false,
      connected: false,
      keysConfigured: 0,
      healthySlots: [],
      key1: buildQuantexSlotHealth('KEY_1'),
      key2: buildQuantexSlotHealth('KEY_2'),
      detectedEnvVars: getDetectedQuantexEnvVarNames(),
      serverStatus,
    };
  }

  const [results, serverStatus] = await Promise.all([
    Promise.allSettled(
      keys.map(async (k) => {
        try {
          const raw = await quantexSingleKeyRequest(k, '/v1/pairs?broker=quotex&market=live&open=false', {
            scopeKey: 'markets',
          });
          const items = Array.isArray(raw) ? raw : Array.isArray(raw.pairs) ? raw.pairs : [];
          return {slot: k.slot, count: items.length};
        } catch (err) {
          // Support candle-only and signal-only Quantex API keys that omit optional scopes
          if (err instanceof QuantexError && err.code === 'PLAN_UNSUPPORTED') {
            try {
              await quantexSingleKeyRequest(k, '/v1/candles?broker=quotex&pair=BTCUSD&tf=M1&limit=2', {
                scopeKey: 'candles',
              });
              return {slot: k.slot, count: 0};
            } catch (candleErr) {
              if (candleErr instanceof QuantexError && candleErr.code === 'PLAN_UNSUPPORTED') {
                await quantexSingleKeyRequest(k, '/v1/account', {optional: true});
                return {slot: k.slot, count: 0};
              }
              throw candleErr;
            }
          }
          throw err;
        }
      }),
    ),
    serverStatusPromise,
  ]);

  const healthySlots: QuantexKeySlot[] = [];
  let livePairsCount: number | undefined;
  for (const r of results) {
    if (r.status === 'fulfilled') {
      healthySlots.push(r.value.slot);
      if (livePairsCount === undefined || r.value.count > livePairsCount) {
        livePairsCount = r.value.count;
      }
    }
  }

  return {
    configured: true,
    connected: healthySlots.length > 0,
    keysConfigured: keys.length,
    healthySlots,
    livePairsCount,
    key1: buildQuantexSlotHealth('KEY_1'),
    key2: buildQuantexSlotHealth('KEY_2'),
    detectedEnvVars: getDetectedQuantexEnvVarNames(),
    serverStatus,
  };
}
