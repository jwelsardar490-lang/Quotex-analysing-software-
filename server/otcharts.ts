import {getMarketLogoMeta} from '../shared/marketLogos.ts';
import {isAllowedTimeframe, type AllowedTimeframe} from './twelveData.ts';
import type {Candle, MarketSymbol} from './types.ts';

export const OTCHARTS_BASE_URL = 'https://otcharts.com';
export const QUOTEX_OTC_VENUE = 'quotex' as const;

export type OtchartsErrorCode =
  | 'KEY_MISSING'
  | 'AUTH_ERROR'
  | 'PLAN_PAUSED_OR_UPGRADE_REQUIRED'
  | 'FORBIDDEN_PLAN'
  | 'RATE_LIMITED'
  | 'INVALID_INSTRUMENT'
  | 'CLOSED_INSTRUMENT'
  | 'INSUFFICIENT_HISTORY'
  | 'STALE_DATA'
  | 'INVALID_RESPONSE'
  | 'UPSTREAM_UNAVAILABLE'
  | 'TIMEOUT';

export class OtchartsError extends Error {
  code: OtchartsErrorCode;
  statusCode: number;
  venue: string;
  retryAfterSec?: number;

  constructor(params: {
    message: string;
    code: OtchartsErrorCode;
    statusCode: number;
    retryAfterSec?: number;
  }) {
    super(params.message);
    this.name = 'OtchartsError';
    this.code = params.code;
    this.statusCode = params.statusCode;
    this.venue = QUOTEX_OTC_VENUE;
    this.retryAfterSec = params.retryAfterSec;
  }
}

export type OtchartsHttpFetcher = (
  url: string,
  init: {method?: string; headers: Record<string, string>; signal?: AbortSignal},
) => Promise<{
  ok: boolean;
  status: number;
  headers?: {get(name: string): string | null};
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

let testOtchartsFetcher: OtchartsHttpFetcher | null = null;

export function setOtchartsTestFetcher(fetcher: OtchartsHttpFetcher | null): void {
  testOtchartsFetcher = fetcher;
}

export function getDetectedOtchartsEnvVarNames(): string[] {
  return Object.keys(process.env)
    .filter((name) => /^OTCHARTS/i.test(name) && /(key|token|secret)/i.test(name))
    .filter((name) => {
      const val = (process.env[name] || '').trim();
      return Boolean(val && val !== 'undefined' && val !== 'null');
    })
    .sort();
}

export function getOtchartsApiKey(): string {
  const raw = (process.env.OTCHARTS_API_KEY || '').trim();
  if (!raw || raw === 'undefined' || raw === 'null') return '';
  return raw;
}

export function isOtchartsConfigured(): boolean {
  return Boolean(getOtchartsApiKey() || testOtchartsFetcher);
}

/**
 * Validates that a symbol is strictly a clean, safe OTC instrument ID (never a Real Market spot FX label
 * and never containing path traversal, whitespace, or URL control chars). Preserves exact API casing such as EURUSD_otc.
 */
export function isValidQuotexOtcSymbol(symbol: string): boolean {
  const clean = (symbol || '').trim();
  if (!clean || clean.length < 3 || clean.length > 36) return false;
  if (/[/?\\&\s"'`;]/.test(clean) || clean.includes('..')) return false;
  if (!/^[A-Za-z0-9#._:-]+$/.test(clean)) return false;
  // Require OTC marker or Quotex OTC style suffix so real spot pairs cannot silently slip into OTC mode
  return /otc/i.test(clean);
}

export function timeframeToOtchartsSeconds(tf: AllowedTimeframe): number {
  switch (tf) {
    case '1min':
      return 60;
    case '5min':
      return 300;
    case '15min':
      return 900;
    case '30min':
      return 1800;
    case '1h':
      return 3600;
    case '4h':
      return 14400;
    case '1day':
      return 86400;
  }
}

export function assertQuotexVenueOnly(venue: string): void {
  if (venue !== QUOTEX_OTC_VENUE) {
    throw new OtchartsError({
      message: `Prohibited OTCharts venue "${venue}". Quotex OTC must strictly use venue=${QUOTEX_OTC_VENUE}.`,
      code: 'FORBIDDEN_PLAN',
      statusCode: 400,
    });
  }
}

function sanitizeUpstreamMessage(raw: string, apiKey: string): string {
  let clean = (raw || '').trim();
  if (apiKey && apiKey.length >= 6 && clean.includes(apiKey)) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  return clean.slice(0, 320);
}

export interface OtchartsSymbolListResult {
  venue: 'quotex';
  count: number;
  symbols: MarketSymbol[];
  fetchedAt: string;
  cached: boolean;
}

export interface OtchartsCandleFetchResult {
  venue: 'quotex';
  symbol: string;
  timeframe: AllowedTimeframe;
  intervalSec: number;
  candles: Candle[];
  livePrice: number;
  dataTimestamp: string;
  lastUpdatedAt: string;
  isRestSnapshot: true;
  openNow: boolean | null;
  duplicateCandlesRemoved: number;
  missingCandleGaps: number;
  gapRuns: number;
  candleAgeMinutes: number;
  freshnessOk: boolean;
  staleReason?: string;
  cached: boolean;
}

export interface OtchartsConnectionSummary {
  configured: boolean;
  connected: boolean;
  venue: 'quotex';
  status:
    | 'CONNECTED'
    | 'KEY_MISSING'
    | 'AUTH_ERROR'
    | 'PLAN_PAUSED'
    | 'FORBIDDEN_PLAN'
    | 'RATE_LIMITED'
    | 'UNAVAILABLE';
  message: string;
  symbolsCount?: number;
  planName?: string | null;
  requestsRemaining?: number | null;
  requestsPer?: string | null;
  checkedAt?: string;
}

const SYMBOLS_CACHE_TTL_MS = 10 * 60_000;
let symbolsCache: {data: OtchartsSymbolListResult; expiresAt: number} | null = null;

interface CandleCacheEntry {
  data: OtchartsCandleFetchResult;
  expiresAt: number;
}
const candlesCache = new Map<string, CandleCacheEntry>();
let lastUsageProbe: {summary: OtchartsConnectionSummary; expiresAt: number} | null = null;

export function resetOtchartsState(): void {
  symbolsCache = null;
  candlesCache.clear();
  lastUsageProbe = null;
  testOtchartsFetcher = null;
}

async function performOtchartsGet(pathWithQuery: string, timeoutMs = 12_000): Promise<unknown> {
  const apiKey = getOtchartsApiKey();
  if (!apiKey && !testOtchartsFetcher) {
    throw new OtchartsError({
      message:
        'OTCHARTS_API_KEY is not configured on the server. Add your OTCharts key in Settings > Secrets to access Quotex OTC markets.',
      code: 'KEY_MISSING',
      statusCode: 503,
    });
  }

  const effectiveUrl = `${OTCHARTS_BASE_URL}${pathWithQuery}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const fetcher: OtchartsHttpFetcher =
    testOtchartsFetcher ??
    (async (url, init) => {
      const resp = await fetch(url, init);
      return resp;
    });

  try {
    const resp = await fetcher(effectiveUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey || 'test-key-placeholder'}`,
        Accept: 'application/json',
        'User-Agent': 'RA-DRACO-X-AI-PRO/1.0',
      },
      signal: controller.signal,
    });

    const retryAfterHeader = resp.headers?.get('retry-after');
    const retryAfterSec = retryAfterHeader && Number.isFinite(Number(retryAfterHeader))
      ? Number(retryAfterHeader)
      : undefined;

    let bodyJson: Record<string, unknown> | null = null;
    let bodyText = '';
    try {
      const parsed = await resp.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        bodyJson = parsed as Record<string, unknown>;
      }
    } catch {
      bodyText = await resp.text().catch(() => '');
    }

    const upstreamErr =
      bodyJson && typeof bodyJson.error === 'string'
        ? sanitizeUpstreamMessage(bodyJson.error, apiKey)
        : sanitizeUpstreamMessage(bodyText, apiKey);

    if (!resp.ok) {
      if (resp.status === 401) {
        throw new OtchartsError({
          message:
            upstreamErr || 'OTCharts API rejected the key (401). Please check or rotate OTCHARTS_API_KEY.',
          code: 'AUTH_ERROR',
          statusCode: 401,
        });
      }
      if (resp.status === 402) {
        throw new OtchartsError({
          message:
            upstreamErr ||
            'OTCharts Free tier is currently paused or plan upgrade is required (402). Paid OTCharts API plans remain active.',
          code: 'PLAN_PAUSED_OR_UPGRADE_REQUIRED',
          statusCode: 402,
        });
      }
      if (resp.status === 403) {
        throw new OtchartsError({
          message:
            upstreamErr ||
            'Your OTCharts plan does not open the requested Quotex OTC instrument or book (403).',
          code: 'FORBIDDEN_PLAN',
          statusCode: 403,
        });
      }
      if (resp.status === 429) {
        throw new OtchartsError({
          message:
            upstreamErr ||
            'OTCharts API quota or rate limit exceeded (429). Please retry after quota reset or upgrade plan.',
          code: 'RATE_LIMITED',
          statusCode: 429,
          retryAfterSec,
        });
      }
      if (resp.status === 400 || resp.status === 404 || resp.status === 422) {
        throw new OtchartsError({
          message:
            upstreamErr || `Requested Quotex OTC instrument or timeframe is unavailable (${resp.status}).`,
          code: 'INVALID_INSTRUMENT',
          statusCode: resp.status,
        });
      }
      throw new OtchartsError({
        message:
          upstreamErr || `OTCharts Quotex service is temporarily unavailable (HTTP ${resp.status}).`,
        code: 'UPSTREAM_UNAVAILABLE',
        statusCode: resp.status >= 500 ? resp.status : 502,
      });
    }

    if (!bodyJson) {
      throw new OtchartsError({
        message: 'OTCharts returned a non-JSON response payload.',
        code: 'INVALID_RESPONSE',
        statusCode: 502,
      });
    }

    return bodyJson;
  } catch (err) {
    if (err instanceof OtchartsError) throw err;
    if (err instanceof Error && (err.name === 'AbortError' || /abort|timed?\s*out/i.test(err.message))) {
      throw new OtchartsError({
        message: 'OTCharts Quotex request timed out before completing.',
        code: 'TIMEOUT',
        statusCode: 504,
      });
    }
    throw new OtchartsError({
      message: err instanceof Error ? sanitizeUpstreamMessage(err.message, apiKey) : 'Unable to reach OTCharts API.',
      code: 'UPSTREAM_UNAVAILABLE',
      statusCode: 503,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchQuotexOtcSymbols(options: {
  bypassCache?: boolean;
  query?: string;
} = {}): Promise<OtchartsSymbolListResult> {
  assertQuotexVenueOnly(QUOTEX_OTC_VENUE);
  const now = Date.now();

  if (!options.bypassCache && symbolsCache && now < symbolsCache.expiresAt) {
    return filterOtcSymbolList(symbolsCache.data, options.query, true);
  }

  const payload = (await performOtchartsGet(`/v1/symbols?venue=${QUOTEX_OTC_VENUE}`, 10_000)) as Record<
    string,
    unknown
  >;

  const returnedVenue = typeof payload.venue === 'string' ? payload.venue.trim().toLowerCase() : QUOTEX_OTC_VENUE;
  if (returnedVenue !== QUOTEX_OTC_VENUE) {
    throw new OtchartsError({
      message: `OTCharts returned unexpected venue "${returnedVenue}" instead of "${QUOTEX_OTC_VENUE}".`,
      code: 'INVALID_RESPONSE',
      statusCode: 502,
    });
  }

  const rawSymbols = Array.isArray(payload.symbols) ? payload.symbols : [];
  if (rawSymbols.length === 0) {
    throw new OtchartsError({
      message: 'OTCharts Quotex catalogue returned zero instruments.',
      code: 'INVALID_RESPONSE',
      statusCode: 502,
    });
  }

  const parsed: MarketSymbol[] = [];
  const seen = new Set<string>();

  for (const item of rawSymbols) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const symbolStr = typeof row.symbol === 'string' ? row.symbol.trim() : '';
    if (!symbolStr || seen.has(symbolStr)) continue;
    seen.add(symbolStr);

    const displayName =
      typeof row.name === 'string' && row.name.trim() ? row.name.trim() : `${symbolStr} (Quotex OTC)`;
    const openNow = typeof row.open === 'boolean' ? row.open : null;
    const payout =
      typeof row.payout === 'number' && Number.isFinite(row.payout) && row.payout > 0
        ? row.payout
        : null;
    const isOtc = typeof row.isOtc === 'boolean' ? row.isOtc : true;

    const logoMeta = getMarketLogoMeta(symbolStr);
    const category: MarketSymbol['category'] =
      logoMeta.kind === 'crypto'
        ? 'Crypto'
        : logoMeta.kind === 'commodity'
        ? 'Commodities'
        : logoMeta.kind === 'forex'
        ? 'Forex'
        : 'Indices & Equities';

    parsed.push({
      symbol: symbolStr,
      name: displayName,
      category,
      logoId: logoMeta.logoId,
      currencyBase: logoMeta.base,
      currencyQuote: logoMeta.quote,
      source: 'OTCHARTS',
      marketType: 'OTC',
      venue: 'QUOTEX_OTC',
      isOtc,
      payout,
      openNow,
    });
  }

  // Sort open instruments first, then alphabetically cleanly without modifying symbol strings
  parsed.sort((a, b) => {
    const aOpen = a.openNow === false ? 1 : 0;
    const bOpen = b.openNow === false ? 1 : 0;
    if (aOpen !== bOpen) return aOpen - bOpen;
    return a.symbol.localeCompare(b.symbol);
  });

  const result: OtchartsSymbolListResult = {
    venue: 'quotex',
    count: parsed.length,
    symbols: parsed,
    fetchedAt: new Date(now).toISOString(),
    cached: false,
  };

  symbolsCache = {
    data: result,
    expiresAt: now + SYMBOLS_CACHE_TTL_MS,
  };

  return filterOtcSymbolList(result, options.query, false);
}

function filterOtcSymbolList(
  list: OtchartsSymbolListResult,
  query = '',
  cached = false,
): OtchartsSymbolListResult {
  const q = query.trim().toLowerCase();
  const symbols = q
    ? list.symbols.filter(
        (item) => item.symbol.toLowerCase().includes(q) || item.name.toLowerCase().includes(q),
      )
    : list.symbols;
  return {
    ...list,
    cached,
    count: symbols.length,
    symbols,
  };
}

/**
 * Resolves exact catalogue casing (e.g., matching cached EURUSD_otc if request normalized case),
 * without inventing or mutating real symbols.
 */
export function resolveCanonicalOtcSymbol(inputSymbol: string): string {
  const trimmed = (inputSymbol || '').trim();
  if (!trimmed) return trimmed;
  if (symbolsCache) {
    const exact = symbolsCache.data.symbols.find((s) => s.symbol === trimmed);
    if (exact) return exact.symbol;
    const caseInsensitive = symbolsCache.data.symbols.find(
      (s) => s.symbol.toLowerCase() === trimmed.toLowerCase(),
    );
    if (caseInsensitive) return caseInsensitive.symbol;
  }
  return trimmed;
}

export async function fetchQuotexOtcCandles(
  rawSymbol: string,
  timeframe: AllowedTimeframe,
  options: {
    limit?: number;
    bypassCache?: boolean;
    requireFresh?: boolean;
    allowClosed?: boolean;
    minCandles?: number;
    nowMs?: number;
  } = {},
): Promise<OtchartsCandleFetchResult> {
  assertQuotexVenueOnly(QUOTEX_OTC_VENUE);

  if (!isAllowedTimeframe(timeframe)) {
    throw new OtchartsError({
      message: `Unsupported timeframe "${timeframe}" for Quotex OTC candles.`,
      code: 'INVALID_INSTRUMENT',
      statusCode: 400,
    });
  }

  const canonicalSymbol = resolveCanonicalOtcSymbol(rawSymbol);
  if (!isValidQuotexOtcSymbol(canonicalSymbol)) {
    throw new OtchartsError({
      message: `Invalid Quotex OTC symbol "${rawSymbol}". Select a valid instrument from the Quotex OTC catalogue.`,
      code: 'INVALID_INSTRUMENT',
      statusCode: 400,
    });
  }

  const tfSec = timeframeToOtchartsSeconds(timeframe);
  const limit = Math.max(30, Math.min(500, Math.round(options.limit ?? 300)));
  const cacheKey = `${canonicalSymbol}|${tfSec}|${limit}`;
  const nowMs = options.nowMs ?? Date.now();
  const allowClosed = Boolean(options.allowClosed);
  const requireFresh = options.requireFresh ?? true;
  const minCandles = options.minCandles ?? 25;

  const catalogEntry =
    symbolsCache && nowMs < symbolsCache.expiresAt
      ? symbolsCache.data.symbols.find(
          (s) => s.symbol.toLowerCase() === canonicalSymbol.toLowerCase(),
        )
      : undefined;

  if (!allowClosed && catalogEntry?.openNow === false) {
    throw new OtchartsError({
      message: `Quotex has currently closed ${canonicalSymbol} for OTC trading. Select an open Quotex OTC instrument.`,
      code: 'CLOSED_INSTRUMENT',
      statusCode: 422,
    });
  }

  const cachedEntry = candlesCache.get(cacheKey);
  if (!options.bypassCache && cachedEntry && nowMs < cachedEntry.expiresAt) {
    if (!allowClosed && cachedEntry.data.openNow === false) {
      throw new OtchartsError({
        message: `Quotex has currently closed ${canonicalSymbol} for OTC trading. Select an open Quotex OTC instrument.`,
        code: 'CLOSED_INSTRUMENT',
        statusCode: 422,
      });
    }
    return {
      ...cachedEntry.data,
      cached: true,
    };
  }

  const query = `/v1/candles?venue=${QUOTEX_OTC_VENUE}&symbol=${encodeURIComponent(canonicalSymbol)}&tf=${tfSec}&limit=${limit}`;
  const payload = (await performOtchartsGet(query, 15_000)) as Record<string, unknown>;

  const returnedSymbol = typeof payload.symbol === 'string' ? payload.symbol.trim() : '';
  if (returnedSymbol && returnedSymbol.toLowerCase() !== canonicalSymbol.toLowerCase()) {
    throw new OtchartsError({
      message: `OTCharts symbol mismatch: requested ${canonicalSymbol}, received ${returnedSymbol}.`,
      code: 'INVALID_RESPONSE',
      statusCode: 502,
    });
  }

  if (typeof payload.interval === 'string' && payload.interval.trim()) {
    const expectedInterval = `${tfSec}s`;
    if (payload.interval.trim().toLowerCase() !== expectedInterval) {
      throw new OtchartsError({
        message: `OTCharts interval mismatch: expected ${expectedInterval}, received ${payload.interval}.`,
        code: 'INVALID_RESPONSE',
        statusCode: 502,
      });
    }
  }

  const openNow =
    typeof payload.open === 'boolean'
      ? payload.open
      : catalogEntry?.openNow ?? null;
  if (!allowClosed && openNow === false) {
    throw new OtchartsError({
      message: `Quotex has currently closed ${canonicalSymbol} for OTC trading. Select an open Quotex OTC instrument.`,
      code: 'CLOSED_INSTRUMENT',
      statusCode: 422,
    });
  }

  const rawCandles = Array.isArray(payload.candles) ? payload.candles : [];
  if (rawCandles.length === 0) {
    throw new OtchartsError({
      message: `OTCharts returned zero candles for ${canonicalSymbol} (${timeframe}).`,
      code: 'INSUFFICIENT_HISTORY',
      statusCode: 502,
    });
  }

  // Validate OHLC integrity and timestamps strictly (Quotex timestamps are true Unix epoch UTC seconds)
  const parsedRows: Array<{tsSec: number; candle: Candle}> = [];
  for (const raw of rawCandles) {
    if (!raw || typeof raw !== 'object') continue;
    const bar = raw as Record<string, unknown>;
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const timeRaw = Number(bar.time);
    const volRaw = bar.volume !== undefined && bar.volume !== null ? Number(bar.volume) : undefined;

    if (
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0
    ) {
      continue;
    }

    if (high < Math.max(open, close) - 1e-12 || low > Math.min(open, close) + 1e-12 || high < low) {
      continue;
    }

    if (!Number.isFinite(timeRaw) || timeRaw <= 1_000_000_000) {
      continue;
    }

    // Support either Unix seconds or milliseconds safely if upstream ever switches units
    const tsSec = timeRaw > 10_000_000_000 ? Math.floor(timeRaw / 1000) : Math.floor(timeRaw);

    parsedRows.push({
      tsSec,
      candle: {
        datetime: new Date(tsSec * 1000).toISOString(),
        open,
        high,
        low,
        close,
        ...(volRaw !== undefined && Number.isFinite(volRaw) && volRaw >= 0 ? {volume: volRaw} : {}),
      },
    });
  }

  parsedRows.sort((a, b) => a.tsSec - b.tsSec);

  const deduped: Candle[] = [];
  const dedupedTs: number[] = [];
  let duplicateCandlesRemoved = 0;

  for (const row of parsedRows) {
    const prevTs = dedupedTs[dedupedTs.length - 1];
    if (prevTs !== undefined && prevTs === row.tsSec) {
      deduped[deduped.length - 1] = row.candle; // Keep latest bar on same bucket
      duplicateCandlesRemoved += 1;
    } else {
      dedupedTs.push(row.tsSec);
      deduped.push(row.candle);
    }
  }

  if (deduped.length < minCandles) {
    throw new OtchartsError({
      message: `Insufficient valid Quotex OTC candle history for ${canonicalSymbol} (${deduped.length}/${minCandles} bars).`,
      code: 'INSUFFICIENT_HISTORY',
      statusCode: 502,
    });
  }

  // Detect missing candle gaps both from OTCharts metadata & timestamp spacing
  let computedMissingBars = 0;
  for (let i = 1; i < dedupedTs.length; i++) {
    const diff = dedupedTs[i] - dedupedTs[i - 1];
    if (diff > tfSec * 1.5) {
      computedMissingBars += Math.max(1, Math.round(diff / tfSec) - 1);
    }
  }

  const upstreamGaps =
    payload.gaps && typeof payload.gaps === 'object'
      ? (payload.gaps as Record<string, unknown>)
      : null;
  const upstreamRuns =
    upstreamGaps && typeof upstreamGaps.runs === 'number' && Number.isFinite(upstreamGaps.runs)
      ? upstreamGaps.runs
      : 0;
  const upstreamMissing =
    upstreamGaps && typeof upstreamGaps.missingBars === 'number' && Number.isFinite(upstreamGaps.missingBars)
      ? upstreamGaps.missingBars
      : 0;
  const missingCandleGaps = Math.max(computedMissingBars, upstreamMissing);

  const lastCandle = deduped[deduped.length - 1];
  const lastCandleOpenMs = dedupedTs[dedupedTs.length - 1] * 1000;
  const ageMs = Math.max(0, nowMs - (lastCandleOpenMs + tfSec * 1000));
  const candleAgeMinutes = Number((ageMs / 60_000).toFixed(1));
  const staleLimitMs = Math.max(tfSec * 1000 * 6, 30 * 60_000);
  const freshnessOk = ageMs <= staleLimitMs;
  const staleReason = !freshnessOk
    ? `Latest Quotex OTC candle is ${candleAgeMinutes}m old (exceeds ${Math.round(staleLimitMs / 60_000)}m threshold).`
    : undefined;

  if (requireFresh && !freshnessOk) {
    throw new OtchartsError({
      message: staleReason || 'Quotex OTC candle feed is stale or paused.',
      code: 'STALE_DATA',
      statusCode: 502,
    });
  }

  const lastUpdatedAt = new Date(nowMs).toISOString();
  const cacheTtlMs = Math.min(45_000, Math.max(15_000, Math.floor((tfSec * 1000) / 2)));

  const result: OtchartsCandleFetchResult = {
    venue: QUOTEX_OTC_VENUE,
    symbol: returnedSymbol || canonicalSymbol,
    timeframe,
    intervalSec: tfSec,
    candles: deduped,
    livePrice: lastCandle.close,
    dataTimestamp: lastCandle.datetime,
    lastUpdatedAt,
    isRestSnapshot: true,
    openNow,
    duplicateCandlesRemoved,
    missingCandleGaps,
    gapRuns: upstreamRuns,
    candleAgeMinutes,
    freshnessOk,
    staleReason,
    cached: false,
  };

  candlesCache.set(cacheKey, {
    data: result,
    expiresAt: nowMs + cacheTtlMs,
  });

  return result;
}

/**
 * Checks OTCharts configuration & optional lightweight /v1/usage health (free endpoint, never counts against quota).
 */
export async function getOtchartsConnectionStatus(probeRemote = false): Promise<OtchartsConnectionSummary> {
  const configured = isOtchartsConfigured();
  if (!configured) {
    return {
      configured: false,
      connected: false,
      venue: QUOTEX_OTC_VENUE,
      status: 'KEY_MISSING',
      message: 'OTCHARTS_API_KEY is not configured in Settings > Secrets.',
    };
  }

  if (!probeRemote) {
    return {
      configured: true,
      connected: true,
      venue: QUOTEX_OTC_VENUE,
      status: 'CONNECTED',
      message: 'OTCHARTS_API_KEY configured for Quotex OTC REST snapshots (venue=quotex).',
      symbolsCount: symbolsCache?.data.count,
    };
  }

  const now = Date.now();
  if (lastUsageProbe && now < lastUsageProbe.expiresAt) {
    return lastUsageProbe.summary;
  }

  try {
    const usage = (await performOtchartsGet('/v1/usage', 4_500)) as Record<string, unknown>;
    const reqInfo =
      usage.requests && typeof usage.requests === 'object'
        ? (usage.requests as Record<string, unknown>)
        : null;
    const summary: OtchartsConnectionSummary = {
      configured: true,
      connected: true,
      venue: QUOTEX_OTC_VENUE,
      status: 'CONNECTED',
      planName: typeof usage.planName === 'string' ? usage.planName : null,
      requestsRemaining:
        reqInfo && typeof reqInfo.remaining === 'number' ? reqInfo.remaining : null,
      requestsPer: reqInfo && typeof reqInfo.per === 'string' ? reqInfo.per : null,
      symbolsCount: symbolsCache?.data.count,
      message: `OTCharts connected${typeof usage.planName === 'string' ? ` (${usage.planName})` : ''} for Quotex OTC.`,
      checkedAt: new Date(now).toISOString(),
    };
    lastUsageProbe = {summary, expiresAt: now + 60_000};
    return summary;
  } catch (err) {
    const status: OtchartsConnectionSummary['status'] =
      err instanceof OtchartsError
        ? err.code === 'AUTH_ERROR'
          ? 'AUTH_ERROR'
          : err.code === 'PLAN_PAUSED_OR_UPGRADE_REQUIRED'
          ? 'PLAN_PAUSED'
          : err.code === 'FORBIDDEN_PLAN'
          ? 'FORBIDDEN_PLAN'
          : err.code === 'RATE_LIMITED'
          ? 'RATE_LIMITED'
          : 'UNAVAILABLE'
        : 'UNAVAILABLE';
    const summary: OtchartsConnectionSummary = {
      configured: true,
      connected: false,
      venue: QUOTEX_OTC_VENUE,
      status,
      message: err instanceof Error ? err.message : 'OTCharts status check failed.',
      checkedAt: new Date(now).toISOString(),
    };
    lastUsageProbe = {summary, expiresAt: now + 30_000};
    return summary;
  }
}
