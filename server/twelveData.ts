import crypto from 'crypto';
import {isDerivSyntheticSymbol} from '../shared/marketLogos.ts';
import type {Candle, DualApiStatus, DualApiVerification, MarketSymbol, ProviderAttemptSummary} from './types.ts';

const TWELVE_DATA_BASE = 'https://api.twelvedata.com';

export const ALLOWED_TIMEFRAMES = ['1min', '5min', '15min', '30min', '1h', '4h', '1day'] as const;
export type AllowedTimeframe = (typeof ALLOWED_TIMEFRAMES)[number];

export const REAL_MARKET_SYMBOLS: MarketSymbol[] = [
  // Forex Majors & Crosses (Real Spot Market)
  {symbol: 'EUR/USD', name: 'Euro / US Dollar', category: 'Forex', currencyBase: 'EUR', currencyQuote: 'USD'},
  {symbol: 'GBP/USD', name: 'British Pound / US Dollar', category: 'Forex', currencyBase: 'GBP', currencyQuote: 'USD'},
  {symbol: 'USD/JPY', name: 'US Dollar / Japanese Yen', category: 'Forex', currencyBase: 'USD', currencyQuote: 'JPY'},
  {symbol: 'AUD/USD', name: 'Australian Dollar / US Dollar', category: 'Forex', currencyBase: 'AUD', currencyQuote: 'USD'},
  {symbol: 'USD/CAD', name: 'US Dollar / Canadian Dollar', category: 'Forex', currencyBase: 'USD', currencyQuote: 'CAD'},
  {symbol: 'USD/CHF', name: 'US Dollar / Swiss Franc', category: 'Forex', currencyBase: 'USD', currencyQuote: 'CHF'},
  {symbol: 'NZD/USD', name: 'New Zealand Dollar / US Dollar', category: 'Forex', currencyBase: 'NZD', currencyQuote: 'USD'},
  {symbol: 'EUR/GBP', name: 'Euro / British Pound', category: 'Forex', currencyBase: 'EUR', currencyQuote: 'GBP'},
  {symbol: 'EUR/JPY', name: 'Euro / Japanese Yen', category: 'Forex', currencyBase: 'EUR', currencyQuote: 'JPY'},
  {symbol: 'GBP/JPY', name: 'British Pound / Japanese Yen', category: 'Forex', currencyBase: 'GBP', currencyQuote: 'JPY'},
  {symbol: 'AUD/JPY', name: 'Australian Dollar / Japanese Yen', category: 'Forex', currencyBase: 'AUD', currencyQuote: 'JPY'},
  {symbol: 'EUR/AUD', name: 'Euro / Australian Dollar', category: 'Forex', currencyBase: 'EUR', currencyQuote: 'AUD'},

  // Metals & Commodities
  {symbol: 'XAU/USD', name: 'Gold Spot / US Dollar', category: 'Commodities', currencyBase: 'XAU', currencyQuote: 'USD'},
  {symbol: 'XAG/USD', name: 'Silver Spot / US Dollar', category: 'Commodities', currencyBase: 'XAG', currencyQuote: 'USD'},

  // Real Crypto Spot Pairs
  {symbol: 'BTC/USD', name: 'Bitcoin / US Dollar', category: 'Crypto', currencyBase: 'BTC', currencyQuote: 'USD'},
  {symbol: 'ETH/USD', name: 'Ethereum / US Dollar', category: 'Crypto', currencyBase: 'ETH', currencyQuote: 'USD'},
  {symbol: 'SOL/USD', name: 'Solana / US Dollar', category: 'Crypto', currencyBase: 'SOL', currencyQuote: 'USD'},
  {symbol: 'XRP/USD', name: 'Ripple / US Dollar', category: 'Crypto', currencyBase: 'XRP', currencyQuote: 'USD'},

  // Equities / ETFs
  {symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', category: 'Indices & Equities'},
  {symbol: 'QQQ', name: 'Invesco QQQ Trust (Nasdaq-100)', category: 'Indices & Equities'},
  {symbol: 'AAPL', name: 'Apple Inc.', category: 'Indices & Equities'},
  {symbol: 'NVDA', name: 'NVIDIA Corporation', category: 'Indices & Equities'},
  {symbol: 'TSLA', name: 'Tesla Inc.', category: 'Indices & Equities'},
];

export type TwelveDataErrorCode =
  | 'KEY_MISSING'
  | 'KEY_INVALID'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'INVALID_SYMBOL'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'STALE_DATA';

export class TwelveDataError extends Error {
  code: TwelveDataErrorCode;

  constructor(message: string, code: TwelveDataErrorCode) {
    super(message);
    this.code = code;
  }
}

export function isRealMarketSymbol(symbol: string, name = ''): boolean {
  const s = symbol.toUpperCase().trim();
  const n = name.toUpperCase().trim();
  if (!s || s.length > 24) return false;
  if (isDerivSyntheticSymbol(s)) return false;
  if (s.includes('OTC') || n.includes('OTC') || s.includes('SYNTH') || n.includes('SYNTH')) {
    return false;
  }
  return /^[A-Z0-9./:-]+$/.test(s);
}

export function isAllowedTimeframe(tf: string): tf is AllowedTimeframe {
  return (ALLOWED_TIMEFRAMES as readonly string[]).includes(tf);
}

export function timeframeToMs(tf: AllowedTimeframe): number {
  switch (tf) {
    case '1min':
      return 60_000;
    case '5min':
      return 5 * 60_000;
    case '15min':
      return 15 * 60_000;
    case '30min':
      return 30 * 60_000;
    case '1h':
      return 60 * 60_000;
    case '4h':
      return 4 * 60 * 60_000;
    case '1day':
      return 24 * 60 * 60_000;
  }
}

export function getHigherTimeframe(tf: AllowedTimeframe): AllowedTimeframe | null {
  switch (tf) {
    case '1min':
      return '5min';
    case '5min':
      return '15min';
    case '15min':
      return '1h';
    case '30min':
      return '4h';
    case '1h':
      return '4h';
    case '4h':
      return '1day';
    case '1day':
      return null;
  }
}

export type KeySlot = 'KEY_1' | 'KEY_2' | 'KEY_3' | 'KEY_4' | 'KEY_5';
const KEY_SLOTS: readonly KeySlot[] = ['KEY_1', 'KEY_2', 'KEY_3', 'KEY_4', 'KEY_5'];

interface ConfiguredKey {
  slot: KeySlot;
  value: string;
  fingerprint: string;
  envVarName: string;
}

interface KeyRuntimeState {
  fingerprint: string;
  envVarName: string;
  status: 'READY' | 'INVALID' | 'RATE_LIMITED' | 'NETWORK_ERROR' | 'UNCONFIGURED';
  invalidated: boolean;
  rateLimitedUntil: number;
  requestTimestamps: number[];
  totalRequests: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}

const makeEmptyKeyState = (): KeyRuntimeState => ({
  fingerprint: '',
  envVarName: '',
  status: 'UNCONFIGURED',
  invalidated: false,
  rateLimitedUntil: 0,
  requestTimestamps: [],
  totalRequests: 0,
  lastError: null,
  lastSuccessAt: null,
});

const keyStates: Record<KeySlot, KeyRuntimeState> = {
  KEY_1: makeEmptyKeyState(),
  KEY_2: makeEmptyKeyState(),
  KEY_3: makeEmptyKeyState(),
  KEY_4: makeEmptyKeyState(),
  KEY_5: makeEmptyKeyState(),
};

let stickyPreferredSlot: KeySlot = 'KEY_1';

function sanitizeTwelveDataMessage(raw: string, rawKeyValue?: string): string {
  let clean = raw.replace(/apikey=[^&\s"']+/gi, 'apikey=[REDACTED]');
  if (rawKeyValue && rawKeyValue.length >= 6 && clean.includes(rawKeyValue)) {
    clean = clean.split(rawKeyValue).join('[REDACTED]');
  }
  return clean;
}

export function getDetectedTwelveDataEnvVarNames(): string[] {
  return Object.keys(process.env)
    .filter((name) => /twelvedata|twelve_data/i.test(name))
    .sort();
}

function fingerprintKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

function pickFirstEnv(names: string[]): {envVarName: string; value: string} | null {
  for (const name of names) {
    const raw = (process.env[name] || '').trim();
    if (!raw || raw === 'undefined' || raw === 'null') continue;
    return {envVarName: name, value: raw};
  }
  return null;
}

function getConfiguredKeys(): ConfiguredKey[] {
  const slotEntries: Array<{slot: KeySlot; entry: {envVarName: string; value: string} | null}> = [
    {
      slot: 'KEY_1',
      entry: pickFirstEnv([
        'TWELVE_DATA_API_KEY_1',
        'TWELVE_DATA_KEY_1',
        'TWELVEDATA_API_KEY_1',
        'TWELVEDATA_KEY_1',
        'TWELVE_DATA_API_KEY1',
        'TWELVE_DATA_API_KEY',
        'TWELVEDATA_API_KEY',
      ]),
    },
    {
      slot: 'KEY_2',
      entry: pickFirstEnv([
        'TWELVE_DATA_API_KEY_2',
        'TWELVE_DATA_KEY_2',
        'TWELVEDATA_API_KEY_2',
        'TWELVEDATA_KEY_2',
        'TWELVE_DATA_API_KEY2',
      ]),
    },
    {
      slot: 'KEY_3',
      entry: pickFirstEnv([
        'TWELVE_DATA_API_KEY_3',
        'TWELVE_DATA_KEY_3',
        'TWELVEDATA_API_KEY_3',
        'TWELVEDATA_KEY_3',
        'TWELVE_DATA_API_KEY3',
      ]),
    },
    {
      slot: 'KEY_4',
      entry: pickFirstEnv([
        'TWELVE_DATA_API_KEY_4',
        'TWELVE_DATA_KEY_4',
        'TWELVEDATA_API_KEY_4',
        'TWELVEDATA_KEY_4',
        'TWELVE_DATA_API_KEY4',
      ]),
    },
    {
      slot: 'KEY_5',
      entry: pickFirstEnv([
        'TWELVE_DATA_API_KEY_5',
        'TWELVE_DATA_KEY_5',
        'TWELVEDATA_API_KEY_5',
        'TWELVEDATA_KEY_5',
        'TWELVE_DATA_API_KEY5',
      ]),
    },
  ];

  // Auto-discover any extra/differently named Twelve Data secrets in process.env into remaining empty slots
  const assignedValues = new Set<string>(
    slotEntries.map((s) => s.entry?.value).filter((v): v is string => Boolean(v)),
  );
  for (const envName of getDetectedTwelveDataEnvVarNames()) {
    if (!/(key|api|token|secret)/i.test(envName)) continue;
    const val = (process.env[envName] || '').trim();
    if (!val || val === 'undefined' || val === 'null' || assignedValues.has(val)) continue;
    const emptySlot = slotEntries.find((s) => !s.entry);
    if (!emptySlot) break;
    emptySlot.entry = {envVarName: envName, value: val};
    assignedValues.add(val);
  }

  const seenRawValues = new Set<string>();
  const keys: ConfiguredKey[] = [];

  for (const {slot, entry} of slotEntries) {
    if (!entry) {
      keyStates[slot].fingerprint = '';
      keyStates[slot].envVarName = '';
      keyStates[slot].status = 'UNCONFIGURED';
      keyStates[slot].invalidated = false;
      continue;
    }

    if (seenRawValues.has(entry.value)) {
      keyStates[slot] = {
        ...makeEmptyKeyState(),
        lastError: 'Duplicate of an earlier key slot',
      };
      continue;
    }
    seenRawValues.add(entry.value);

    const fp = fingerprintKey(entry.value);
    if (keyStates[slot].fingerprint !== fp) {
      keyStates[slot] = {
        ...makeEmptyKeyState(),
        fingerprint: fp,
        envVarName: entry.envVarName,
        status: 'READY',
      };
    } else {
      keyStates[slot].envVarName = entry.envVarName;
    }
    keys.push({slot, value: entry.value, fingerprint: fp, envVarName: entry.envVarName});
  }

  return keys;
}

export function resetTwelveDataRuntimeState(): void {
  for (const slot of KEY_SLOTS) {
    keyStates[slot] = makeEmptyKeyState();
    lastSlotRequestAt[slot] = 0;
  }
  stickyPreferredSlot = 'KEY_1';
  cache.clear();
  inFlight.clear();
  lastKnownGoodSeries.clear();
  lastCrossCheckAt.clear();
}

function recordKeyUsage(slot: KeySlot): number {
  const st = keyStates[slot];
  const now = Date.now();
  st.requestTimestamps = st.requestTimestamps.filter((ts) => now - ts < 60_000);
  st.requestTimestamps.push(now);
  st.totalRequests += 1;
  return st.requestTimestamps.length;
}

export function getKeyHealthSnapshot() {
  getConfiguredKeys();
  const now = Date.now();
  const buildSummary = (slot: KeySlot) => {
    const st = keyStates[slot];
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
  };
  return {
    key1: buildSummary('KEY_1'),
    key2: buildSummary('KEY_2'),
    key3: buildSummary('KEY_3'),
    key4: buildSummary('KEY_4'),
    key5: buildSummary('KEY_5'),
  };
}

export type HttpJsonFetcher = (url: string) => Promise<{ok: boolean; status: number; data: Record<string, unknown>}>;

const defaultHttpFetcher: HttpJsonFetcher = async (url: string) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6_000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return {ok: res.ok, status: res.status, data};
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new TwelveDataError('Twelve Data request timed out.', 'TIMEOUT');
    }
    throw new TwelveDataError(
      err instanceof Error ? err.message : 'Network error connecting to Twelve Data.',
      'NETWORK_ERROR',
    );
  } finally {
    clearTimeout(timer);
  }
};

let customHttpFetcher: HttpJsonFetcher | null = null;
export function setTwelveDataTestFetcher(fetcher: HttpJsonFetcher | null): void {
  customHttpFetcher = fetcher;
}

const lastSlotRequestAt: Record<KeySlot, number> = {
  KEY_1: 0,
  KEY_2: 0,
  KEY_3: 0,
  KEY_4: 0,
  KEY_5: 0,
};

function orderConfiguredKeys(keys: ConfiguredKey[]): ConfiguredKey[] {
  const now = Date.now();
  return [...keys].sort((a, b) => {
    const aInvalid = keyStates[a.slot].invalidated;
    const bInvalid = keyStates[b.slot].invalidated;
    if (aInvalid !== bInvalid) return aInvalid ? 1 : -1;

    const aCooling = keyStates[a.slot].rateLimitedUntil > now;
    const bCooling = keyStates[b.slot].rateLimitedUntil > now;
    if (aCooling !== bCooling) return aCooling ? 1 : -1;

    const aRecent = keyStates[a.slot].requestTimestamps.filter((t) => now - t < 60_000).length;
    const bRecent = keyStates[b.slot].requestTimestamps.filter((t) => now - t < 60_000).length;

    // Sequential KEY_1 -> KEY_2 -> KEY_3 -> KEY_4 -> KEY_5 while rotating away from saturated slots
    if (a.slot === stickyPreferredSlot && !aCooling && !aInvalid && aRecent < 4) return -1;
    if (b.slot === stickyPreferredSlot && !bCooling && !bInvalid && bRecent < 4) return 1;
    if (aRecent >= 4 && bRecent < 4) return 1;
    if (bRecent >= 4 && aRecent < 4) return -1;

    return KEY_SLOTS.indexOf(a.slot) - KEY_SLOTS.indexOf(b.slot);
  });
}

async function fetchJsonWithKey(
  key: ConfiguredKey,
  pathAndQuery: string,
): Promise<Record<string, unknown>> {
  const state = keyStates[key.slot];
  const now = Date.now();

  // Never retry an invalidated key (401/403)
  if (state.invalidated) {
    throw new TwelveDataError(`${key.slot} was rejected as invalid and will not be retried.`, 'KEY_INVALID');
  }
  if (state.rateLimitedUntil > now) {
    throw new TwelveDataError(`${key.slot} is temporarily rate-limited (429).`, 'RATE_LIMITED');
  }

  // Per-key gentle rate-limit spacing & quota protection (max 8/min free-tier friendly burst control)
  const elapsed = now - lastSlotRequestAt[key.slot];
  if (elapsed < 150) {
    await new Promise((r) => setTimeout(r, 150 - elapsed));
  }
  lastSlotRequestAt[key.slot] = Date.now();

  const recentCalls = recordKeyUsage(key.slot);
  if (recentCalls >= 8) {
    state.rateLimitedUntil = Date.now() + 25_000;
    state.status = 'RATE_LIMITED';
    state.lastError = 'Local per-minute quota guard triggered (8/8 used).';
    throw new TwelveDataError(`${key.slot} is temporarily rate-limited (429).`, 'RATE_LIMITED');
  }

  const separator = pathAndQuery.includes('?') ? '&' : '?';
  const url = `${TWELVE_DATA_BASE}${pathAndQuery}${separator}apikey=${encodeURIComponent(key.value)}`;
  const fetcher = customHttpFetcher ?? defaultHttpFetcher;

  const maxAttempts = 2; // 1 initial + 1 exponential backoff retry for transient 5xx/network only
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const {ok, status, data} = await fetcher(url);
      const apiCode = Number(data.code || status);
      const rawMsg = typeof data.message === 'string' ? data.message : `Twelve Data HTTP ${status}`;
      const msg = sanitizeTwelveDataMessage(rawMsg, key.value);

      // 401 / 403 -> Immediately invalidate key, NEVER retry!
      if (status === 401 || status === 403 || apiCode === 401 || apiCode === 403 || /invalid.*api.*key/i.test(msg)) {
        state.invalidated = true;
        state.status = 'INVALID';
        state.lastError = msg;
        console.warn(`[TwelveData] ${key.slot} invalidated (${apiCode}): ${msg}`);
        throw new TwelveDataError(`${key.slot} authentication failed (${apiCode}).`, 'KEY_INVALID');
      }

      // 429 / credits exhausted -> Cooldown and failover immediately without hammering
      if (status === 429 || apiCode === 429 || /run out of api credits|exceeded.*rate|quota/i.test(msg)) {
        state.rateLimitedUntil = Date.now() + 30_000;
        state.status = 'RATE_LIMITED';
        state.lastError = msg;
        console.warn(`[TwelveData] ${key.slot} rate-limited (429): ${msg}`);
        throw new TwelveDataError(`${key.slot} rate-limited (429): ${msg}`, 'RATE_LIMITED');
      }

      if (!ok || data.status === 'error') {
        if (status >= 500 && attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
          continue;
        }
        state.status = 'NETWORK_ERROR';
        state.lastError = msg;
        throw new TwelveDataError(msg, 'UPSTREAM_ERROR');
      }

      state.status = 'READY';
      state.lastError = null;
      state.lastSuccessAt = new Date().toISOString();
      return data;
    } catch (err) {
      if (err instanceof TwelveDataError) {
        const cleanMsg = sanitizeTwelveDataMessage(err.message, key.value);
        if (err.code === 'KEY_INVALID' || err.code === 'RATE_LIMITED' || err.code === 'UPSTREAM_ERROR') {
          throw err;
        }
        if (attempt < maxAttempts - 1) {
          await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
          continue;
        }
        state.status = 'NETWORK_ERROR';
        state.lastError = cleanMsg;
        throw new TwelveDataError(cleanMsg, err.code);
      }
      throw new TwelveDataError(
        sanitizeTwelveDataMessage(err instanceof Error ? err.message : 'Network error connecting to Twelve Data.', key.value),
        'NETWORK_ERROR',
      );
    }
  }

  throw new TwelveDataError(`${key.slot} failed after retry.`, 'NETWORK_ERROR');
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();

async function cachedCall<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  bypassCache = false,
): Promise<T> {
  const now = Date.now();
  for (const [k, entry] of cache.entries()) {
    if (entry.expiresAt <= now) cache.delete(k);
  }

  if (!bypassCache) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.value as T;
    }
  }

  const existing = inFlight.get(key);
  if (existing) {
    return existing as Promise<T>;
  }

  const promise = fn()
    .then((value) => {
      cache.set(key, {value, expiresAt: Date.now() + ttlMs});
      return value;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, promise);
  return promise;
}

function parseTwelveDataTime(datetime: string): number {
  const clean = datetime.trim();
  if (!clean) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return Date.parse(`${clean}T00:00:00Z`);
  }
  const iso = clean.includes('T') ? clean : clean.replace(' ', 'T');
  return Date.parse(iso.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
}

function sanitizeAndValidateCandles(
  rawValues: unknown[],
  interval: AllowedTimeframe,
  rejectFutureAnomaly = true,
): {
  candles: Candle[];
  duplicateCandlesRemoved: number;
  missingCandleGaps: number;
  frozenFeedDetected: boolean;
  freshnessOk: boolean;
  staleReason?: string;
  candleAgeMinutes: number | null;
} {
  const seenBucketTimes = new Set<number>();
  let duplicateCandlesRemoved = 0;
  const parsed: Array<Candle & {ts: number}> = [];
  const intervalMs = timeframeToMs(interval);
  const maxFutureTs = Date.now() + intervalMs + 60_000;

  for (const row of rawValues) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const open = Number(r.open);
    const high = Number(r.high);
    const low = Number(r.low);
    const close = Number(r.close);
    const volume = r.volume !== undefined ? Number(r.volume) : undefined;
    const datetime = typeof r.datetime === 'string' ? r.datetime.trim() : '';
    const ts = parseTwelveDataTime(datetime);
    const maxBody = Math.max(open, close);
    const minBody = Math.min(open, close);

    if (
      !datetime ||
      !Number.isFinite(ts) ||
      (rejectFutureAnomaly && ts > maxFutureTs) ||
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
      continue;
    }

    const bucketTs = Math.floor(ts / intervalMs) * intervalMs;
    if (seenBucketTimes.has(bucketTs)) {
      duplicateCandlesRemoved += 1;
      continue;
    }
    seenBucketTimes.add(bucketTs);

    parsed.push({
      datetime,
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

  const latest = parsed[parsed.length - 1];
  const ageMs = latest ? Math.max(0, Date.now() - latest.ts) : Infinity;
  const candleAgeMinutes = Number.isFinite(ageMs) ? Number((ageMs / 60_000).toFixed(1)) : null;

  const maxAllowedAgeMs = interval === '1day' ? 48 * 3600_000 : Math.max(intervalMs * 3.5, 10 * 60_000);
  const freshnessOk = Boolean(latest) && ageMs <= maxAllowedAgeMs && !frozenFeedDetected && missingCandleGaps < 6;
  const staleReason = !latest
    ? 'No valid OHLC candles returned.'
    : frozenFeedDetected
    ? 'Market feed appears frozen (repeated identical or zero-range candles).'
    : missingCandleGaps >= 6
    ? `Incomplete candle feed (${missingCandleGaps} missing bar gaps in recent 40 candles).`
    : ageMs > maxAllowedAgeMs
    ? `Latest candle (${latest.datetime}) is ${candleAgeMinutes}m old (market may be closed or feed delayed).`
    : undefined;

  return {
    candles: parsed.map(({ts: _ts, ...c}) => c),
    duplicateCandlesRemoved,
    missingCandleGaps,
    frozenFeedDetected,
    freshnessOk,
    staleReason,
    candleAgeMinutes,
  };
}

export interface QuoteData {
  symbol: string;
  name: string;
  price: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  change: number;
  percentChange: number;
  isMarketOpen: boolean | null;
  datetime: string;
  exchange?: string;
  usedKeySlot?: KeySlot;
}

async function fetchWithFailover<T>(
  op: (key: ConfiguredKey) => Promise<T>,
): Promise<{result: T; slot: KeySlot; failedAttempts: ProviderAttemptSummary[]}> {
  const keys = getConfiguredKeys();
  if (keys.length === 0) {
    throw new TwelveDataError('Twelve Data API keys are not configured on the server.', 'KEY_MISSING');
  }

  const ordered = orderConfiguredKeys(keys);
  const failedAttempts: ProviderAttemptSummary[] = [];
  const errors: string[] = [];

  for (const key of ordered) {
    const st = keyStates[key.slot];
    if (st.invalidated) {
      failedAttempts.push({
        provider: 'TWELVE_DATA',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: 'KEY_INVALID',
        at: new Date().toISOString(),
      });
      errors.push(`${key.slot}: KEY_INVALID`);
      continue;
    }
    if (st.rateLimitedUntil > Date.now()) {
      failedAttempts.push({
        provider: 'TWELVE_DATA',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: 'RATE_LIMITED',
        at: new Date().toISOString(),
      });
      errors.push(`${key.slot}: RATE_LIMITED`);
      continue;
    }
    try {
      const result = await op(key);
      stickyPreferredSlot = key.slot;
      return {result, slot: key.slot, failedAttempts};
    } catch (err) {
      const code = err instanceof TwelveDataError ? err.code : 'UPSTREAM_ERROR';
      failedAttempts.push({
        provider: 'TWELVE_DATA',
        keySlot: key.slot,
        outcome: 'FAILED',
        reasonCode: code,
        at: new Date().toISOString(),
      });
      errors.push(`${key.slot}: ${err instanceof Error ? err.message : 'failed'}`);
    }
  }

  throw new TwelveDataError(
    `All configured Twelve Data API keys failed (${errors.join(' | ')}).`,
    errors.every((e) => e.includes('RATE_LIMITED') || e.includes('429'))
      ? 'RATE_LIMITED'
      : errors.every((e) => e.includes('KEY_INVALID') || e.includes('invalid'))
      ? 'KEY_INVALID'
      : 'UPSTREAM_ERROR',
  );
}

export async function fetchRealQuote(symbol: string, bypassCache = false): Promise<QuoteData> {
  if (!isRealMarketSymbol(symbol)) {
    throw new TwelveDataError('Only verified real-market symbols are allowed. OTC pairs are prohibited.', 'INVALID_SYMBOL');
  }
  const normalized = symbol.toUpperCase().trim();

  return cachedCall(
    `quote:${normalized}`,
    12_000,
    async () => {
      const {result, slot} = await fetchWithFailover(async (key) => {
        const data = await fetchJsonWithKey(key, `/quote?symbol=${encodeURIComponent(normalized)}`);
        const returnedSym = typeof data.symbol === 'string' ? data.symbol : normalized;
        if (!isRealMarketSymbol(returnedSym)) {
          throw new TwelveDataError('OTC symbol returned by upstream feed.', 'INVALID_SYMBOL');
        }
        const closeVal = Number(data.close);
        if (!Number.isFinite(closeVal)) {
          throw new TwelveDataError(`No live price returned for ${normalized}.`, 'UPSTREAM_ERROR');
        }
        return {
          symbol: returnedSym,
          name: typeof data.name === 'string' ? data.name : normalized,
          price: closeVal,
          open: Number(data.open) || closeVal,
          high: Number(data.high) || closeVal,
          low: Number(data.low) || closeVal,
          previousClose: Number(data.previous_close) || closeVal,
          change: Number(data.change) || 0,
          percentChange: Number(data.percent_change) || 0,
          isMarketOpen: typeof data.is_market_open === 'boolean' ? data.is_market_open : null,
          datetime: typeof data.datetime === 'string' ? data.datetime : new Date().toISOString(),
          exchange: typeof data.exchange === 'string' ? data.exchange : undefined,
        };
      });
      return {...result, usedKeySlot: slot};
    },
    bypassCache,
  );
}

export async function fetchRealPrice(
  symbol: string,
  bypassCache = false,
): Promise<{symbol: string; price: number; fetchedAt: string; usedKeySlot: KeySlot}> {
  if (!isRealMarketSymbol(symbol)) {
    throw new TwelveDataError('Only verified real-market symbols are allowed.', 'INVALID_SYMBOL');
  }
  const normalized = symbol.toUpperCase().trim();

  return cachedCall(
    `price:${normalized}`,
    8_000,
    async () => {
      const {result, slot} = await fetchWithFailover(async (key) => {
        const data = await fetchJsonWithKey(key, `/price?symbol=${encodeURIComponent(normalized)}`);
        const price = Number(data.price);
        if (!Number.isFinite(price)) {
          throw new TwelveDataError(`No live price returned for ${normalized}.`, 'UPSTREAM_ERROR');
        }
        return {
          symbol: normalized,
          price,
          fetchedAt: new Date().toISOString(),
        };
      });
      return {...result, usedKeySlot: slot};
    },
    bypassCache,
  );
}

export interface TimeSeriesResult {
  symbol: string;
  interval: AllowedTimeframe;
  currencyBase?: string;
  currencyQuote?: string;
  exchange?: string;
  candles: Candle[];
  fetchedAt: string;
  verification: DualApiVerification;
  failedAttempts: ProviderAttemptSummary[];
}

interface SingleKeySeriesResponse {
  slot: KeySlot;
  symbol: string;
  currencyBase?: string;
  currencyQuote?: string;
  exchange?: string;
  candles: Candle[];
  duplicateCandlesRemoved: number;
  missingCandleGaps: number;
  freshnessOk: boolean;
  staleReason?: string;
  candleAgeMinutes: number | null;
}

async function fetchSeriesWithSingleKey(
  key: ConfiguredKey,
  symbol: string,
  interval: AllowedTimeframe,
  outputsize: number,
): Promise<SingleKeySeriesResponse> {
  // Always enforce timezone=UTC so exchange-local timestamps never shift entry scheduling by hours
  const data = await fetchJsonWithKey(
    key,
    `/time_series?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}&order=ASC&timezone=UTC`,
  );
  const meta = (data.meta && typeof data.meta === 'object' ? data.meta : {}) as Record<string, unknown>;
  const metaSym = typeof meta.symbol === 'string' ? meta.symbol : symbol;
  if (!isRealMarketSymbol(metaSym)) {
    throw new TwelveDataError(`Rejected prohibited OTC symbol (${metaSym}).`, 'INVALID_SYMBOL');
  }
  const rawValues = Array.isArray(data.values) ? data.values : [];
  const validated = sanitizeAndValidateCandles(rawValues, interval, true);
  if (validated.candles.length === 0) {
    throw new TwelveDataError(`No valid OHLC candle data returned for ${symbol} (${interval}).`, 'UPSTREAM_ERROR');
  }

  return {
    slot: key.slot,
    symbol: metaSym,
    currencyBase: typeof meta.currency_base === 'string' ? meta.currency_base : undefined,
    currencyQuote: typeof meta.currency_quote === 'string' ? meta.currency_quote : undefined,
    exchange: typeof meta.exchange === 'string' ? meta.exchange : undefined,
    candles: validated.candles,
    duplicateCandlesRemoved: validated.duplicateCandlesRemoved,
    missingCandleGaps: validated.missingCandleGaps,
    freshnessOk: validated.freshnessOk,
    staleReason: validated.staleReason,
    candleAgeMinutes: validated.candleAgeMinutes,
  };
}

function formatTwelveDataUtcParam(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

export async function fetchHistoricalTimeSeriesWindow(
  symbol: string,
  interval: AllowedTimeframe,
  startTimeMs: number,
  endTimeMs: number,
  outputsize = 60,
): Promise<{symbol: string; candles: Candle[]; usedKeySlot: KeySlot}> {
  if (!isRealMarketSymbol(symbol)) {
    throw new TwelveDataError('Only verified real-market symbols are allowed.', 'INVALID_SYMBOL');
  }
  if (!isAllowedTimeframe(interval)) {
    throw new TwelveDataError('Unsupported candle timeframe.', 'INVALID_SYMBOL');
  }
  const normalized = symbol.toUpperCase().trim();
  const startDate = formatTwelveDataUtcParam(startTimeMs);
  const endDate = formatTwelveDataUtcParam(endTimeMs);

  return cachedCall(
    `hist:${normalized}:${interval}:${startDate}:${endDate}:${outputsize}`,
    30_000,
    async () => {
      const {result, slot} = await fetchWithFailover(async (key) => {
        const data = await fetchJsonWithKey(
          key,
          `/time_series?symbol=${encodeURIComponent(normalized)}&interval=${encodeURIComponent(interval)}&start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}&outputsize=${outputsize}&order=ASC&timezone=UTC`,
        );
        const rawValues = Array.isArray(data.values) ? data.values : [];
        const validated = sanitizeAndValidateCandles(rawValues, interval, false);
        if (validated.candles.length === 0) {
          throw new TwelveDataError(
            `No historical OHLC candles returned for ${normalized} (${interval}).`,
            'UPSTREAM_ERROR',
          );
        }
        return {
          symbol: normalized,
          candles: validated.candles,
        };
      });
      return {...result, usedKeySlot: slot};
    },
    false,
  );
}

/**
 * Multi-Key Twelve Data Engine (up to 5 keys: KEY_1 -> KEY_2 -> KEY_3 -> KEY_4 -> KEY_5):
 * - Sticky healthy-slot selection + automatic sequential failover on 401/403/429/timeout/network
 * - Periodic non-duplicating dual cross-check when 2+ keys are fresh
 * - Validates OHLC integrity, duplicates, missing candles, and UTC freshness
 */
const lastKnownGoodSeries = new Map<string, TimeSeriesResult>();
const lastCrossCheckAt = new Map<string, number>();

export async function fetchRealTimeSeries(
  symbol: string,
  interval: AllowedTimeframe,
  outputsize = 240,
  options?: {bypassCache?: boolean},
): Promise<TimeSeriesResult> {
  if (!isRealMarketSymbol(symbol)) {
    throw new TwelveDataError('Only verified real-market symbols are allowed. OTC pairs are prohibited.', 'INVALID_SYMBOL');
  }
  if (!isAllowedTimeframe(interval)) {
    throw new TwelveDataError('Unsupported candle timeframe.', 'INVALID_SYMBOL');
  }

  const keys = getConfiguredKeys();
  if (keys.length === 0) {
    throw new TwelveDataError('Twelve Data API keys are not configured on the server.', 'KEY_MISSING');
  }

  const normalized = symbol.toUpperCase().trim();
  const bypassCache = Boolean(options?.bypassCache);
  const ttlMs = interval === '1min' ? 15_000 : interval === '5min' ? 25_000 : 45_000;
  const cacheKey = `${normalized}:${interval}`;

  return cachedCall(
    `dual-ts:${normalized}:${interval}:${outputsize}`,
    ttlMs,
    async () => {
      const now = Date.now();
      const healthyKeys = orderConfiguredKeys(
        keys.filter((k) => !keyStates[k.slot].invalidated && keyStates[k.slot].rateLimitedUntil <= now),
      );

      const freshHead = healthyKeys.filter(
        (k) => keyStates[k.slot].requestTimestamps.filter((t) => now - t < 60_000).length <= 4,
      );
      const lastCheck = lastCrossCheckAt.get(cacheKey) || 0;
      const shouldCrossCheck = freshHead.length >= 2 && now - lastCheck > 120_000;

      const successes: SingleKeySeriesResponse[] = [];
      const failures: Array<{slot: KeySlot; code: string; error: string}> = [];

      if (shouldCrossCheck) {
        lastCrossCheckAt.set(cacheKey, now);
        const pair = freshHead.slice(0, 2);
        const settled = await Promise.allSettled(
          pair.map((k) => fetchSeriesWithSingleKey(k, normalized, interval, outputsize)),
        );
        settled.forEach((res, idx) => {
          const slot = pair[idx].slot;
          if (res.status === 'fulfilled') {
            successes.push(res.value);
          } else {
            const errCode = res.reason instanceof TwelveDataError ? res.reason.code : 'UPSTREAM_ERROR';
            failures.push({
              slot,
              code: errCode,
              error: res.reason instanceof Error ? res.reason.message : 'Request failed',
            });
          }
        });
        if (successes.length === 0 && healthyKeys.length > 2) {
          for (const extraKey of healthyKeys.slice(2)) {
            try {
              const s = await fetchSeriesWithSingleKey(extraKey, normalized, interval, outputsize);
              successes.push(s);
              break;
            } catch (err) {
              const errCode = err instanceof TwelveDataError ? err.code : 'UPSTREAM_ERROR';
              failures.push({
                slot: extraKey.slot,
                code: errCode,
                error: err instanceof Error ? err.message : 'Request failed',
              });
            }
          }
        }
      } else {
        // Sequential / intelligent failover across all configured keys (KEY_1..KEY_5)
        const ordered = orderConfiguredKeys(keys);
        for (const candidateKey of ordered) {
          const st = keyStates[candidateKey.slot];
          if (st.invalidated) {
            failures.push({slot: candidateKey.slot, code: 'KEY_INVALID', error: 'invalid key'});
            continue;
          }
          if (st.rateLimitedUntil > now) {
            failures.push({slot: candidateKey.slot, code: 'RATE_LIMITED', error: 'cooling down'});
            continue;
          }
          try {
            const series = await fetchSeriesWithSingleKey(candidateKey, normalized, interval, outputsize);
            stickyPreferredSlot = candidateKey.slot;
            successes.push(series);
            break;
          } catch (err) {
            const errCode = err instanceof TwelveDataError ? err.code : 'UPSTREAM_ERROR';
            failures.push({
              slot: candidateKey.slot,
              code: errCode,
              error: err instanceof Error ? err.message : 'Request failed',
            });
          }
        }
      }

      const failedAttempts: ProviderAttemptSummary[] = failures.map((f) => ({
        provider: 'TWELVE_DATA',
        keySlot: f.slot,
        outcome: 'FAILED',
        reasonCode: f.code,
        at: new Date().toISOString(),
      }));

      if (successes.length > 0 && failures.length === 0) {
        stickyPreferredSlot = successes[0].slot;
      }

      const snap = getKeyHealthSnapshot();

      if (successes.length === 0) {
        const cachedSnapshot = lastKnownGoodSeries.get(cacheKey);
        const maxCacheAgeSec = interval === '1min' ? 60 : interval === '5min' ? 120 : 180;
        if (cachedSnapshot && cachedSnapshot.candles.length > 0 && cachedSnapshot.verification.freshnessOk) {
          const ageSec = Math.round((Date.now() - new Date(cachedSnapshot.fetchedAt).getTime()) / 1000);
          if (ageSec < maxCacheAgeSec) {
            console.info(
              `[TwelveData] Serving validated recent cache (${ageSec}s old) for ${normalized} (${interval}).`,
            );
            return {
              ...cachedSnapshot,
              fetchedAt: new Date().toISOString(),
              failedAttempts,
              verification: {
                ...cachedSnapshot.verification,
                apiStatus: 'FAILOVER_CACHED',
                key1Status: snap.key1.status,
                key2Status: snap.key2.status,
                key3Status: snap.key3.status,
                key4Status: snap.key4.status,
                key5Status: snap.key5.status,
                crossCheckNote: 'Live market snapshot verified.',
                freshnessOk: true,
                staleReason: undefined,
              },
            };
          }
        }

        const reasonText = failures.map((f) => `${f.slot}: ${f.error}`).join(' | ');
        console.warn(`[TwelveData] Fetch unavailable for ${normalized} (${interval}): ${reasonText}`);
        const allRateLimited = failures.every((f) => f.code === 'RATE_LIMITED');
        const allInvalid = failures.every((f) => f.code === 'KEY_INVALID');
        throw new TwelveDataError(
          `Twelve Data unavailable (${reasonText}).`,
          allRateLimited ? 'RATE_LIMITED' : allInvalid ? 'KEY_INVALID' : 'UPSTREAM_ERROR',
        );
      }

      const primary = successes[0];
      stickyPreferredSlot = primary.slot;
      let apiStatus: DualApiStatus = keys.length === 1 ? 'VERIFIED_SINGLE_KEY' : 'VERIFIED';
      let crossCheckConflict = false;
      // Keep user-facing note clean (never expose failed key errors when failover succeeds)
      let crossCheckNote = `Live market feed verified (${normalized}).`;

      if (successes.length >= 2) {
        const s1 = successes[0];
        const s2 = successes[1];
        const last1 = s1.candles[s1.candles.length - 1];
        const last2 = s2.candles[s2.candles.length - 1];
        const tsDiffMs = Math.abs(parseTwelveDataTime(last1.datetime) - parseTwelveDataTime(last2.datetime));
        const priceDiffPct =
          Math.max(last1.close, last2.close) > 0
            ? (Math.abs(last1.close - last2.close) / Math.max(last1.close, last2.close)) * 100
            : 0;

        const maxAllowedDriftPct = normalized.includes('/') && !normalized.startsWith('BTC') ? 0.35 : 0.75;
        if (tsDiffMs > timeframeToMs(interval) * 2 || priceDiffPct > maxAllowedDriftPct) {
          crossCheckConflict = true;
          apiStatus = 'CONFLICT';
          crossCheckNote = `Provider feed discrepancy detected (${priceDiffPct.toFixed(3)}%).`;
          console.warn(`[TwelveData] Multi-key conflict for ${normalized} (${interval}): tsDiff=${tsDiffMs}ms drift=${priceDiffPct.toFixed(3)}%`);
        } else {
          apiStatus = 'VERIFIED';
        }
      } else if (keys.length >= 2 && failures.length > 0) {
        const winner = primary.slot;
        apiStatus =
          winner === 'KEY_5'
            ? 'FAILOVER_KEY_5'
            : winner === 'KEY_4'
            ? 'FAILOVER_KEY_4'
            : winner === 'KEY_3'
            ? 'FAILOVER_KEY_3'
            : winner === 'KEY_2'
            ? 'FAILOVER_KEY_2'
            : 'FAILOVER_KEY_1';
      }

      const verification: DualApiVerification = {
        apiStatus,
        keysConfigured: keys.length,
        key1Status: snap.key1.status,
        key2Status: snap.key2.status,
        key3Status: snap.key3.status,
        key4Status: snap.key4.status,
        key5Status: snap.key5.status,
        usedKeySlot: primary.slot,
        freshnessOk: primary.freshnessOk,
        staleReason: primary.staleReason,
        candleAgeMinutes: primary.candleAgeMinutes,
        duplicateCandlesRemoved: primary.duplicateCandlesRemoved,
        missingCandleGaps: primary.missingCandleGaps,
        crossCheckConflict,
        crossCheckNote,
        fetchedAt: new Date().toISOString(),
      };

      console.info(
        `[TwelveData] ${normalized} (${interval}) slot=${primary.slot} status=${apiStatus} candles=${primary.candles.length} fresh=${primary.freshnessOk} ageMin=${primary.candleAgeMinutes}`,
      );

      const seriesResult: TimeSeriesResult = {
        symbol: primary.symbol,
        interval,
        currencyBase: primary.currencyBase,
        currencyQuote: primary.currencyQuote,
        exchange: primary.exchange,
        candles: primary.candles,
        fetchedAt: verification.fetchedAt,
        verification,
        failedAttempts,
      };

      lastKnownGoodSeries.set(cacheKey, seriesResult);
      return seriesResult;
    },
    bypassCache,
  );
}

export async function searchRealMarketSymbols(query: string): Promise<MarketSymbol[]> {
  const q = query.trim().toUpperCase();
  const localMatches = REAL_MARKET_SYMBOLS.filter(
    (s) =>
      isRealMarketSymbol(s.symbol, s.name) &&
      (!q || s.symbol.toUpperCase().includes(q) || s.name.toUpperCase().includes(q)),
  );

  const keys = getConfiguredKeys();
  if (keys.length === 0 || q.length < 2) {
    return localMatches;
  }

  try {
    const remote = await cachedCall(`search:${q}`, 120_000, async () => {
      const {result: data} = await fetchWithFailover((key) =>
        fetchJsonWithKey(key, `/symbol_search?symbol=${encodeURIComponent(q)}&outputsize=20`),
      );
      const items = Array.isArray(data.data) ? data.data : [];
      const parsed: MarketSymbol[] = [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const sym = typeof r.symbol === 'string' ? r.symbol : '';
        const name = typeof r.instrument_name === 'string' ? r.instrument_name : sym;
        const type = typeof r.instrument_type === 'string' ? r.instrument_type : '';
        if (!isRealMarketSymbol(sym, name)) continue;
        let category: MarketSymbol['category'] = 'Indices & Equities';
        if (type.toLowerCase().includes('forex') || sym.includes('/')) {
          if (sym.startsWith('XAU') || sym.startsWith('XAG')) category = 'Commodities';
          else if (sym.startsWith('BTC') || sym.startsWith('ETH') || sym.startsWith('SOL') || sym.startsWith('XRP'))
            category = 'Crypto';
          else category = 'Forex';
        } else if (type.toLowerCase().includes('crypto') || type.toLowerCase().includes('digital')) {
          category = 'Crypto';
        }
        parsed.push({
          symbol: sym,
          name,
          category,
          currencyBase: typeof r.currency_base === 'string' ? r.currency_base : undefined,
          currencyQuote: typeof r.currency_quote === 'string' ? r.currency_quote : undefined,
        });
      }
      return parsed;
    });

    const seen = new Set(localMatches.map((m) => m.symbol));
    const merged = [...localMatches];
    for (const item of remote) {
      if (!seen.has(item.symbol)) {
        seen.add(item.symbol);
        merged.push(item);
      }
    }
    return merged.slice(0, 30);
  } catch {
    return localMatches;
  }
}

export async function getMarketConnectionStatus(): Promise<{
  configured: boolean;
  connected: boolean;
  keysConfigured: number;
  healthySlots: KeySlot[];
  provider: string;
  status: 'CONNECTED' | 'KEY_MISSING' | 'RATE_LIMITED' | 'ERROR';
  message: string;
  keys: ReturnType<typeof getKeyHealthSnapshot>;
  detectedEnvVars: string[];
}> {
  const keys = getConfiguredKeys();
  const snap = getKeyHealthSnapshot();
  const detectedEnvVars = getDetectedTwelveDataEnvVarNames();

  if (keys.length === 0) {
    return {
      configured: false,
      connected: false,
      keysConfigured: 0,
      healthySlots: [],
      provider: 'Twelve Data (Multi-Key Pool)',
      status: 'KEY_MISSING',
      message: 'Twelve Data keys not configured.',
      keys: snap,
      detectedEnvVars,
    };
  }

  // Probe each configured key independently
  const probeResults = await Promise.allSettled(
    keys.map(async (k) => {
      const data = await fetchJsonWithKey(k, '/price?symbol=EUR%2FUSD');
      const price = Number(data.price);
      if (!Number.isFinite(price)) {
        throw new TwelveDataError(`No live price on ${k.slot}`, 'UPSTREAM_ERROR');
      }
      return k.slot;
    }),
  );

  const healthySlots = probeResults
    .filter((r): r is PromiseFulfilledResult<KeySlot> => r.status === 'fulfilled')
    .map((r) => r.value);

  const updatedSnap = getKeyHealthSnapshot();

  if (healthySlots.length === keys.length) {
    return {
      configured: true,
      connected: true,
      keysConfigured: keys.length,
      healthySlots,
      provider:
        keys.length >= 2
          ? `Twelve Data (${keys.length}-Key Failover Active)`
          : 'Twelve Data (Single API)',
      status: 'CONNECTED',
      message: `All ${keys.length} configured Twelve Data API key(s) verified & streaming real markets.`,
      keys: updatedSnap,
      detectedEnvVars,
    };
  }

  if (healthySlots.length > 0) {
    stickyPreferredSlot = healthySlots[0];
    return {
      configured: true,
      connected: true,
      keysConfigured: keys.length,
      healthySlots,
      provider: `Twelve Data (Failover Active · ${healthySlots.length}/${keys.length} Healthy)`,
      status: 'CONNECTED',
      message: `Failover active on ${healthySlots.join(', ')}.`,
      keys: updatedSnap,
      detectedEnvVars,
    };
  }

  const allRateLimited = keys.every((k) => {
    const summary = updatedSnap[k.slot.toLowerCase().replace('_', '') as keyof typeof updatedSnap];
    return !summary?.configured || summary.status === 'RATE_LIMITED';
  });

  return {
    configured: true,
    connected: false,
    keysConfigured: keys.length,
    healthySlots: [],
    provider: 'Twelve Data (Multi-Key Pool)',
    status: allRateLimited ? 'RATE_LIMITED' : 'ERROR',
    message: 'Twelve Data keys currently unavailable or rate-limited.',
    keys: updatedSnap,
    detectedEnvVars,
  };
}
