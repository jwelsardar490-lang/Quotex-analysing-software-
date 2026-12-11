import {
  BinanceError,
  fetchBinanceKlines,
  fetchBinanceLivePrice,
  fetchBinanceLiveQuotes,
  getBinanceConnectionStatus,
  getBinanceSupportedCryptoSymbols,
  isBinanceSupportedCryptoSymbol,
} from './binance.ts';
import {
  getDetectedOpenAiKeyEnvNames,
  isOpenAiConfigured,
  probeOpenAiConnection,
} from './openaiAnalyzer.ts';
import {
  fetchQuantexLiveCandles,
  fetchQuantexLivePairs,
  fetchQuantexLiveQuotes,
  fetchQuantexNativeSignal,
  getQuantexStatusSummary,
  probeQuantexKeys,
  QuantexError,
} from './quantex.ts';
import {
  fetchQuotexOtcCandles,
  getDetectedOtchartsEnvVarNames,
  getOtchartsConnectionStatus,
  isValidQuotexOtcSymbol,
  OtchartsError,
} from './otcharts.ts';
import {
  fetchHistoricalTimeSeriesWindow,
  fetchRealPrice,
  fetchRealQuote,
  fetchRealTimeSeries,
  getHigherTimeframe,
  getKeyHealthSnapshot,
  getMarketConnectionStatus,
  isAllowedTimeframe,
  isRealMarketSymbol,
  searchRealMarketSymbols,
  timeframeToMs,
  type AllowedTimeframe,
} from './twelveData.ts';
import {
  fetchDerivCandles,
  fetchDerivHistoricalWindow,
  fetchDerivQuote,
  getDerivConnectionStatus,
  getDerivSyntheticCatalog,
} from './deriv.ts';
import {
  getMarketLogoMeta,
  isDerivSyntheticSymbol,
  normalizeDerivSymbol,
  resolveLiveMarketOpenStatus,
} from '../shared/marketLogos.ts';
import type {
  Candle,
  DataSourceBadge,
  DataSourceProvider,
  DualApiVerification,
  DualMarketSourceComparison,
  DualMarketSourcePoint,
  MarketDataApiMode,
  MarketSymbol,
  MarketType,
  MarketVenue,
  MtfTargetTimeframe,
  ProviderAttemptSummary,
  ProviderCrossCheckInfo,
  SignalDirection,
  SignalSourceTelemetry,
} from './types.ts';
import {partitionCandlesByClose} from './candleConfirmation.ts';

export const USER_DATA_UNAVAILABLE_MESSAGE =
  'MARKET DATA TEMPORARILY UNAVAILABLE. PLEASE TRY AGAIN.';

function getDetectedGeminiEnvVarNames(): string[] {
  return Object.keys(process.env)
    .filter((name) => /^(GEMINI|AI_API|GOOGLE_GENERATIVE)/i.test(name) && /(key|api|token|secret)/i.test(name))
    .sort();
}

function getDetectedOpenAiEnvVarNames(): string[] {
  return getDetectedOpenAiKeyEnvNames();
}

function computeCandleAgeMinutes(dataTimestamp: string, nowMs = Date.now()): number | null {
  const clean = dataTimestamp.trim();
  if (!clean) return null;
  const iso = clean.includes('T') ? clean : clean.replace(' ', 'T');
  const ts = Date.parse(iso.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  if (!Number.isFinite(ts)) return null;
  return Number((Math.max(0, nowMs - ts) / 60_000).toFixed(1));
}

export interface LiveMarketBundleSuccess {
  ok: true;
  symbol: string;
  timeframe: AllowedTimeframe;
  dataSource: Exclude<DataSourceProvider, 'UNAVAILABLE'>;
  dataSourceLabel: Exclude<DataSourceBadge, 'DATA UNAVAILABLE'>;
  marketDataApi?: MarketDataApiMode;
  candles: Candle[];
  higherCandles: Candle[] | null;
  mtfCandles?: Partial<Record<MtfTargetTimeframe, Candle[] | null>>;
  livePrice: number;
  dataTimestamp: string;
  lastUpdatedAt?: string;
  isRestSnapshot?: boolean;
  marketType?: MarketType;
  venue?: MarketVenue;
  otcSymbol?: string;
  usedKeySlot?: string;
  sourceTelemetry: SignalSourceTelemetry;
  apiVerification?: DualApiVerification;
  providerCrossCheck?: ProviderCrossCheckInfo;
  mixMarketComparison?: DualMarketSourceComparison;
  quantexSignal?: {
    signalId?: string;
    direction: SignalDirection;
    confidence: number;
    entryAt?: string;
    expiryAt?: string;
    strategy?: string;
    payout?: number;
  } | null;
  fallbackReason?: string;
}

export interface LiveMarketBundleUnavailable {
  ok: false;
  symbol: string;
  timeframe: AllowedTimeframe;
  dataSource: 'UNAVAILABLE';
  dataSourceLabel: 'DATA UNAVAILABLE';
  reason: string;
  statusCode?: number;
  errorCode?: string;
}

export type LiveMarketBundle = LiveMarketBundleSuccess | LiveMarketBundleUnavailable;

const lastProviderCrossCheckAt = new Map<string, number>();

export type MarketBundleTestProvider = (
  symbol: string,
  timeframe: AllowedTimeframe,
  options: {
    bypassCache?: boolean;
    includeQuantexSignal?: boolean;
    crossCheckProvider?: boolean;
    forceCrossCheck?: boolean;
    includeMtf?: boolean;
    marketDataApi?: MarketDataApiMode;
  },
) => Promise<LiveMarketBundle>;

let testMarketBundleProvider: MarketBundleTestProvider | null = null;
let testOtcMarketBundleProvider: MarketBundleTestProvider | null = null;

export function setMarketBundleTestProvider(provider: MarketBundleTestProvider | null): void {
  testMarketBundleProvider = provider;
}

export function setOtcMarketBundleTestProvider(provider: MarketBundleTestProvider | null): void {
  testOtcMarketBundleProvider = provider;
}

const liveBundleCache = new Map<string, {bundle: LiveMarketBundleSuccess; expiresAt: number}>();
const liveBundleInFlight = new Map<string, Promise<LiveMarketBundle>>();

function getBundleCacheTtlMs(timeframe: AllowedTimeframe): number {
  if (timeframe === '1min') return 12_000;
  if (timeframe === '5min') return 18_000;
  return 28_000;
}

export function resetMarketRouterState(): void {
  lastProviderCrossCheckAt.clear();
  liveBundleCache.clear();
  liveBundleInFlight.clear();
  testMarketBundleProvider = null;
  testOtcMarketBundleProvider = null;
}

export function isSupportedMarketSymbol(symbol: string, name = ''): boolean {
  return isRealMarketSymbol(symbol, name) || isDerivSyntheticSymbol(symbol);
}

export function providerBadgeFromSource(source: DataSourceProvider): DataSourceBadge {
  switch (source) {
    case 'QUANTEX':
      return 'QUANTEX LIVE';
    case 'BINANCE':
      return 'BINANCE SPOT';
    case 'TWELVE_DATA':
      return 'TWELVE DATA FALLBACK';
    case 'DERIV':
      return 'DERIV SYNTHETIC 24/7';
    case 'OTCHARTS':
      return 'OTCHARTS QUOTEX OTC (REST)';
    default:
      return 'DATA UNAVAILABLE';
  }
}

/**
 * Step 01: Resolve verified live market pairs
 * (1. QUANTEX LIVE -> 2. BINANCE SPOT crypto -> 3. TWELVE DATA real pairs -> 4. DERIV SYNTHETIC 24/7).
 * Strictly excludes Quotex OTC symbols (handled by dedicated AI Vision OTC tab).
 */
export async function resolveRealMarketSymbols(query = ''): Promise<MarketSymbol[]> {
  const q = query.trim().toUpperCase();
  let quantexLive: MarketSymbol[] = [];
  if (getQuantexStatusSummary().configured) {
    try {
      quantexLive = await fetchQuantexLivePairs(false);
    } catch {
      quantexLive = [];
    }
  }

  let binanceCrypto: MarketSymbol[] = [];
  try {
    binanceCrypto = await getBinanceSupportedCryptoSymbols();
  } catch {
    binanceCrypto = [];
  }

  const twelveSymbols = await searchRealMarketSymbols(query);
  const derivSynthetic = getDerivSyntheticCatalog();
  const seen = new Set<string>();
  const merged: MarketSymbol[] = [];

  for (const item of quantexLive) {
    if (!isRealMarketSymbol(item.symbol, item.name)) continue;
    if (q && !item.symbol.toUpperCase().includes(q) && !item.name.toUpperCase().includes(q)) continue;
    if (!seen.has(item.symbol)) {
      seen.add(item.symbol);
      merged.push({
        ...item,
        logoId: item.logoId || getMarketLogoMeta(item.symbol).logoId,
        openNow: resolveLiveMarketOpenStatus(item.symbol, item.openNow ?? undefined),
      });
    }
  }

  for (const item of binanceCrypto) {
    if (!isRealMarketSymbol(item.symbol, item.name)) continue;
    if (q && !item.symbol.toUpperCase().includes(q) && !item.name.toUpperCase().includes(q)) continue;
    if (!seen.has(item.symbol)) {
      seen.add(item.symbol);
      merged.push({
        ...item,
        logoId: item.logoId || getMarketLogoMeta(item.symbol).logoId,
        source: 'BINANCE_SPOT',
        openNow: true,
      });
    }
  }

  for (const item of twelveSymbols) {
    if (!isRealMarketSymbol(item.symbol, item.name)) continue;
    if (!seen.has(item.symbol)) {
      seen.add(item.symbol);
      merged.push({
        ...item,
        logoId: item.logoId || getMarketLogoMeta(item.symbol).logoId,
        source: 'TWELVE_DATA',
        openNow: resolveLiveMarketOpenStatus(item.symbol, item.openNow ?? undefined),
      });
    }
  }

  for (const item of derivSynthetic) {
    if (
      q &&
      !item.symbol.toUpperCase().includes(q) &&
      !item.name.toUpperCase().includes(q) &&
      !item.category.toUpperCase().includes(q)
    ) {
      continue;
    }
    if (!seen.has(item.symbol)) {
      seen.add(item.symbol);
      merged.push(item);
    }
  }

  return merged.slice(0, 80);
}

function parseUtcTimestampMs(raw: string): number {
  const clean = (raw || '').trim();
  if (!clean) return NaN;
  const iso = clean.includes('T') ? clean : clean.replace(' ', 'T');
  return Date.parse(iso.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
}

function summarizeCandlesBias(candles: Candle[]): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
  const tail = candles.slice(-3);
  if (tail.length === 0) return 'NEUTRAL';
  let net = 0;
  for (const c of tail) {
    if (c.close > c.open) net += 1;
    else if (c.close < c.open) net -= 1;
  }
  const firstOpen = tail[0].open;
  const lastClose = tail[tail.length - 1].close;
  if (net > 0 && lastClose > firstOpen) return 'BULLISH';
  if (net < 0 && lastClose < firstOpen) return 'BEARISH';
  if (lastClose > firstOpen * 1.0001) return 'BULLISH';
  if (lastClose < firstOpen * 0.9999) return 'BEARISH';
  return 'NEUTRAL';
}

function candleBarDirection(c: Candle): 'BULLISH' | 'BEARISH' | 'DOJI' {
  const diff = c.close - c.open;
  const range = Math.max(c.high - c.low, Math.abs(c.close) * 1e-6, 1e-9);
  if (Math.abs(diff) <= range * 0.05) return 'DOJI';
  return diff > 0 ? 'BULLISH' : 'BEARISH';
}

function hasValidCandlesArray(candles: Candle[]): boolean {
  if (!Array.isArray(candles) || candles.length < 30) return false;
  return candles.every(
    (c) =>
      c &&
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.open > 0 &&
      c.high > 0 &&
      c.low > 0 &&
      c.close > 0 &&
      c.high >= c.low &&
      c.high >= Math.max(c.open, c.close) * (1 - 1e-6) &&
      c.low <= Math.min(c.open, c.close) * (1 + 1e-6),
  );
}

function inspectSeriesIntegrity(
  candles: Candle[],
  interval: AllowedTimeframe,
  symbol = '',
): {
  ok: boolean;
  reason?: string;
  errorCode?: string;
  missingCandleGaps: number;
  abnormalPriceGaps: number;
  incompleteCandlesDetected: boolean;
  frozenFeedDetected: boolean;
} {
  if (!hasValidCandlesArray(candles)) {
    return {
      ok: false,
      errorCode: 'INVALID_DATA',
      reason: `Insufficient or corrupted OHLC candles (${Array.isArray(candles) ? candles.length : 0} bars).`,
      missingCandleGaps: 0,
      abnormalPriceGaps: 0,
      incompleteCandlesDetected: false,
      frozenFeedDetected: false,
    };
  }

  const intervalMs = timeframeToMs(interval);
  const recent40 = candles.slice(-40);
  const isCrypto = /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE|LTC)\b/i.test(symbol);
  const openGapLimitPct = isCrypto ? 4.5 : 1.8;
  const barJumpLimitPct = isCrypto ? 9.0 : 3.2;

  let missingCandleGaps = 0;
  let abnormalPriceGaps = 0;
  for (let i = 1; i < recent40.length; i++) {
    const prev = recent40[i - 1];
    const cur = recent40[i];
    const prevTs = parseUtcTimestampMs(prev.datetime);
    const curTs = parseUtcTimestampMs(cur.datetime);
    if (!Number.isFinite(prevTs) || !Number.isFinite(curTs) || curTs <= prevTs) {
      return {
        ok: false,
        errorCode: 'INVALID_DATA',
        reason: 'Candles contain invalid or non-monotonic timestamps.',
        missingCandleGaps,
        abnormalPriceGaps,
        incompleteCandlesDetected: false,
        frozenFeedDetected: false,
      };
    }
    const diff = curTs - prevTs;
    if (diff > intervalMs * 2.2 && diff < (interval === '1day' ? 96 * 3600_000 : 12 * 3600_000)) {
      missingCandleGaps += 1;
    }
    const openGapPct = (Math.abs(cur.open - prev.close) / Math.max(prev.close, 1e-9)) * 100;
    const barJumpPct = (Math.abs(cur.close - prev.close) / Math.max(prev.close, 1e-9)) * 100;
    if (openGapPct >= openGapLimitPct || barJumpPct >= barJumpLimitPct) {
      abnormalPriceGaps += 1;
    }
  }

  if (missingCandleGaps >= 6) {
    return {
      ok: false,
      errorCode: 'INCOMPLETE_DATA',
      reason: `Feed has ${missingCandleGaps} missing candle gaps in the last 40 ${interval} bars.`,
      missingCandleGaps,
      abnormalPriceGaps,
      incompleteCandlesDetected: false,
      frozenFeedDetected: false,
    };
  }

  const last10 = candles.slice(-10);
  const zeroRangeBars = last10.filter((c) => c.high - c.low <= Math.max(c.close * 1e-8, 1e-12)).length;
  const distinctCloses = new Set(last10.map((c) => c.close)).size;
  const frozenFeedDetected = last10.length >= 10 && (zeroRangeBars >= 6 || distinctCloses <= 2);
  if (frozenFeedDetected) {
    return {
      ok: false,
      errorCode: 'FROZEN_FEED',
      reason: 'Market candle feed appears frozen (repeated identical or zero-range bars).',
      missingCandleGaps,
      abnormalPriceGaps,
      incompleteCandlesDetected: false,
      frozenFeedDetected: true,
    };
  }

  const part = partitionCandlesByClose(candles, interval, Date.now());
  return {
    ok: true,
    missingCandleGaps,
    abnormalPriceGaps,
    incompleteCandlesDetected: part.isCurrentCandleForming,
    frozenFeedDetected: false,
  };
}

const CORE_MTF_TARGETS: readonly MtfTargetTimeframe[] = ['1min', '5min', '15min', '30min'];

async function fetchStrictQuantexBundle(
  normalizedSymbol: string,
  timeframe: AllowedTimeframe,
  options: {
    bypassCache?: boolean;
    includeQuantexSignal?: boolean;
    includeMtf?: boolean;
  },
  requestTimestamp: string,
): Promise<LiveMarketBundle> {
  const qStatus = getQuantexStatusSummary();
  if (!qStatus.configured) {
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      statusCode: 503,
      errorCode: 'KEY_MISSING',
      reason:
        'QUANTEX API is not configured on the server. Add a QUANTEX API key or select TWELVE DATA.',
    };
  }

  const failedAttempts: ProviderAttemptSummary[] = [];
  try {
    const qData = await fetchQuantexLiveCandles(normalizedSymbol, timeframe, 240, {
      bypassCache: Boolean(options.bypassCache),
    });
    failedAttempts.push(...qData.failedAttempts);

    const integrity = inspectSeriesIntegrity(qData.candles, timeframe, normalizedSymbol);
    if (!integrity.ok || !Number.isFinite(qData.livePrice) || qData.livePrice <= 0) {
      return {
        ok: false,
        symbol: normalizedSymbol,
        timeframe,
        dataSource: 'UNAVAILABLE',
        dataSourceLabel: 'DATA UNAVAILABLE',
        statusCode: 503,
        errorCode: integrity.errorCode || 'INVALID_DATA',
        reason: `QUANTEX API returned invalid or incomplete OHLC candles for ${normalizedSymbol} (${timeframe}): ${integrity.reason || 'invalid feed'}`,
      };
    }

    const higherTf = getHigherTimeframe(timeframe);
    let higherCandles: Candle[] | null = null;
    const mtfCandles: Partial<Record<MtfTargetTimeframe, Candle[] | null>> = {};
    if (CORE_MTF_TARGETS.includes(timeframe as MtfTargetTimeframe) || timeframe === '1h') {
      mtfCandles[timeframe as MtfTargetTimeframe] = qData.candles;
    }

    if (options.includeMtf) {
      const mtfTargets = CORE_MTF_TARGETS.filter((tf) => tf !== timeframe);
      await promiseWithTimeout(
        Promise.all(
          mtfTargets.map(async (tf) => {
            try {
              const res = await fetchQuantexLiveCandles(normalizedSymbol, tf, 90);
              const subInt = inspectSeriesIntegrity(res.candles, tf, normalizedSymbol);
              mtfCandles[tf] = subInt.ok ? res.candles : null;
              if (tf === higherTf && subInt.ok) higherCandles = res.candles;
            } catch {
              mtfCandles[tf] = null;
            }
          }),
        ),
        3200,
        [],
      );
    }

    if (!higherCandles && higherTf) {
      try {
        const qHigher = await fetchQuantexLiveCandles(normalizedSymbol, higherTf, 80);
        const hInt = inspectSeriesIntegrity(qHigher.candles, higherTf, normalizedSymbol);
        higherCandles = hInt.ok ? qHigher.candles : null;
        if (hInt.ok && (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h')) {
          mtfCandles[higherTf as MtfTargetTimeframe] = qHigher.candles;
        }
      } catch {
        higherCandles = null;
      }
    }

    let quantexSignal = null;
    if (options.includeQuantexSignal) {
      quantexSignal = await fetchQuantexNativeSignal(normalizedSymbol, timeframe);
    }

    const latestTs = qData.candles[qData.candles.length - 1]?.datetime || qData.dataTimestamp;
    const candleAgeMinutes = computeCandleAgeMinutes(latestTs);
    const sourceTelemetry: SignalSourceTelemetry = {
      provider: 'QUANTEX',
      usedKeySlot: qData.usedKeySlot,
      failedAttempts,
      requestTimestamp,
      dataTimestamp: qData.dataTimestamp,
      freshnessOk: true,
      candleAgeMinutes,
      symbol: normalizedSymbol,
      timeframe,
    };

    const realGaps = Math.max(qData.missingCandleGaps, integrity.missingCandleGaps);
    const apiVerification: DualApiVerification = {
      apiStatus: qStatus.keysConfigured >= 2 ? 'VERIFIED' : 'VERIFIED_SINGLE_KEY',
      keysConfigured: qStatus.keysConfigured,
      key1Status: qData.usedKeySlot === 'KEY_1' ? 'ACTIVE' : 'STANDBY',
      key2Status: qStatus.keysConfigured >= 2 ? (qData.usedKeySlot === 'KEY_2' ? 'ACTIVE' : 'STANDBY') : 'UNCONFIGURED',
      freshnessOk: true,
      candleAgeMinutes,
      duplicateCandlesRemoved: qData.duplicateCandlesRemoved,
      missingCandleGaps: realGaps,
      abnormalPriceGaps: integrity.abnormalPriceGaps,
      incompleteCandlesDetected: integrity.incompleteCandlesDetected,
      crossCheckConflict: false,
      crossCheckNote: `Verified strictly against QUANTEX API (${qData.usedKeySlot}) with ${qData.candles.length} live candles (gaps=${realGaps}, dupRemoved=${qData.duplicateCandlesRemoved}, priceJumps=${integrity.abnormalPriceGaps}).`,
      fetchedAt: requestTimestamp,
    };

    console.info(
      `[MarketRouter] Strict QUANTEX API mode served ${normalizedSymbol} (${timeframe}) via ${qData.usedKeySlot}`,
    );

    return {
      ok: true,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'QUANTEX',
      dataSourceLabel: 'QUANTEX LIVE',
      marketDataApi: 'quantex',
      candles: qData.candles,
      higherCandles,
      mtfCandles,
      livePrice: qData.livePrice,
      dataTimestamp: qData.dataTimestamp,
      usedKeySlot: qData.usedKeySlot,
      sourceTelemetry,
      apiVerification,
      quantexSignal,
    };
  } catch (err) {
    const code = err instanceof QuantexError ? err.code : 'QUANTEX_UNAVAILABLE';
    const msg = err instanceof Error ? err.message : 'QUANTEX API failed to return live market data.';
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      statusCode: 503,
      errorCode: code,
      reason: `QUANTEX API data error for ${normalizedSymbol} (${timeframe}): ${msg}`,
    };
  }
}

async function fetchStrictTwelveDataBundle(
  normalizedSymbol: string,
  timeframe: AllowedTimeframe,
  options: {
    bypassCache?: boolean;
    includeMtf?: boolean;
  },
  requestTimestamp: string,
): Promise<LiveMarketBundle> {
  const tdHealth = getKeyHealthSnapshot();
  const anyConfigured =
    tdHealth.key1.configured ||
    tdHealth.key2.configured ||
    tdHealth.key3.configured ||
    tdHealth.key4.configured ||
    tdHealth.key5.configured;
  if (!anyConfigured) {
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      statusCode: 503,
      errorCode: 'KEY_MISSING',
      reason:
        'TWELVE DATA API is not configured on the server. Add a Twelve Data API key or select QUANTEX API.',
    };
  }

  try {
    const higherTf = getHigherTimeframe(timeframe);
    const tdSeries = await fetchRealTimeSeries(normalizedSymbol, timeframe, 240, {
      bypassCache: options.bypassCache ?? false,
    });

    const tdIntegrity = inspectSeriesIntegrity(tdSeries.candles, timeframe, normalizedSymbol);
    if (!tdIntegrity.ok) {
      return {
        ok: false,
        symbol: normalizedSymbol,
        timeframe,
        dataSource: 'UNAVAILABLE',
        dataSourceLabel: 'DATA UNAVAILABLE',
        statusCode: 503,
        errorCode: tdIntegrity.errorCode || 'INVALID_DATA',
        reason: `TWELVE DATA returned invalid or incomplete OHLC candles for ${normalizedSymbol} (${timeframe}): ${tdIntegrity.reason || 'invalid feed'}`,
      };
    }

    if (!tdSeries.verification.freshnessOk) {
      return {
        ok: false,
        symbol: normalizedSymbol,
        timeframe,
        dataSource: 'UNAVAILABLE',
        dataSourceLabel: 'DATA UNAVAILABLE',
        statusCode: 503,
        errorCode: 'STALE_DATA',
        reason:
          tdSeries.verification.staleReason ||
          `TWELVE DATA feed for ${normalizedSymbol} (${timeframe}) is stale or market is closed.`,
      };
    }

    const lastCandle = tdSeries.candles[tdSeries.candles.length - 1];
    const livePrice = lastCandle ? lastCandle.close : 0;
    if (!Number.isFinite(livePrice) || livePrice <= 0) {
      return {
        ok: false,
        symbol: normalizedSymbol,
        timeframe,
        dataSource: 'UNAVAILABLE',
        dataSourceLabel: 'DATA UNAVAILABLE',
        statusCode: 503,
        errorCode: 'INVALID_DATA',
        reason: `TWELVE DATA returned an invalid closing price for ${normalizedSymbol}.`,
      };
    }

    let higherCandles: Candle[] | null = null;
    const mtfCandles: Partial<Record<MtfTargetTimeframe, Candle[] | null>> = {};
    if (CORE_MTF_TARGETS.includes(timeframe as MtfTargetTimeframe) || timeframe === '1h') {
      mtfCandles[timeframe as MtfTargetTimeframe] = tdSeries.candles;
    }

    if (options.includeMtf) {
      const mtfTargets = CORE_MTF_TARGETS.filter((tf) => tf !== timeframe);
      await promiseWithTimeout(
        Promise.all(
          mtfTargets.map(async (tf) => {
            try {
              const res = await fetchRealTimeSeries(normalizedSymbol, tf, 90, {bypassCache: false});
              const subInt = inspectSeriesIntegrity(res.candles, tf, normalizedSymbol);
              mtfCandles[tf] = subInt.ok && res.verification.freshnessOk ? res.candles : null;
              if (tf === higherTf && subInt.ok) higherCandles = res.candles;
            } catch {
              mtfCandles[tf] = null;
            }
          }),
        ),
        2800,
        [],
      );
    }

    if (!higherCandles && higherTf) {
      try {
        const tdHigherResult = await fetchRealTimeSeries(normalizedSymbol, higherTf, 80, {
          bypassCache: false,
        });
        const hInt = inspectSeriesIntegrity(tdHigherResult.candles, higherTf, normalizedSymbol);
        higherCandles = hInt.ok ? tdHigherResult.candles : null;
        if (hInt.ok && (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h')) {
          mtfCandles[higherTf as MtfTargetTimeframe] = tdHigherResult.candles;
        }
      } catch {
        higherCandles = null;
      }
    }

    const dataTimestamp = lastCandle ? lastCandle.datetime : new Date().toISOString();

    const sourceTelemetry: SignalSourceTelemetry = {
      provider: 'TWELVE_DATA',
      usedKeySlot: tdSeries.verification.usedKeySlot,
      failedAttempts: [...tdSeries.failedAttempts],
      requestTimestamp,
      dataTimestamp,
      freshnessOk: tdSeries.verification.freshnessOk,
      candleAgeMinutes: tdSeries.verification.candleAgeMinutes,
      symbol: tdSeries.symbol || normalizedSymbol,
      timeframe,
    };

    const enrichedVerification: DualApiVerification = {
      ...tdSeries.verification,
      abnormalPriceGaps: tdIntegrity.abnormalPriceGaps,
      incompleteCandlesDetected: tdIntegrity.incompleteCandlesDetected,
    };

    console.info(
      `[MarketRouter] Strict TWELVE DATA mode served ${normalizedSymbol} (${timeframe}) via ${tdSeries.verification.usedKeySlot}`,
    );

    return {
      ok: true,
      symbol: tdSeries.symbol || normalizedSymbol,
      timeframe,
      dataSource: 'TWELVE_DATA',
      dataSourceLabel: 'TWELVE DATA',
      marketDataApi: 'twelve_data',
      candles: tdSeries.candles,
      higherCandles,
      mtfCandles,
      livePrice,
      dataTimestamp,
      usedKeySlot: tdSeries.verification.usedKeySlot,
      sourceTelemetry,
      apiVerification: enrichedVerification,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'TWELVE DATA API failed to return live market data.';
    const code = (err as {code?: string})?.code || 'TWELVE_DATA_UNAVAILABLE';
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      statusCode: 503,
      errorCode: code,
      reason: `TWELVE DATA error for ${normalizedSymbol} (${timeframe}): ${msg}`,
    };
  }
}

async function fetchValidatedMixBundle(
  normalizedSymbol: string,
  timeframe: AllowedTimeframe,
  options: {
    bypassCache?: boolean;
    includeQuantexSignal?: boolean;
    includeMtf?: boolean;
  },
  requestTimestamp: string,
): Promise<LiveMarketBundle> {
  const qStatus = getQuantexStatusSummary();
  const tdHealth = getKeyHealthSnapshot();
  const tdConfigured =
    tdHealth.key1.configured ||
    tdHealth.key2.configured ||
    tdHealth.key3.configured ||
    tdHealth.key4.configured ||
    tdHealth.key5.configured;

  if (!qStatus.configured || !tdConfigured) {
    const missing: string[] = [];
    if (!qStatus.configured) missing.push('QUANTEX API');
    if (!tdConfigured) missing.push('TWELVE DATA');
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      statusCode: 503,
      errorCode: 'MIX_KEY_MISSING',
      reason: `QUANTEX + TWELVE DATA MIX requires both APIs configured. Missing: ${missing.join(' & ')}.`,
    };
  }

  // Fetch both existing APIs in parallel for the exact selected pair & timeframe
  const [qSettled, tdSettled] = await Promise.allSettled([
    fetchQuantexLiveCandles(normalizedSymbol, timeframe, 240),
    fetchRealTimeSeries(normalizedSymbol, timeframe, 240, {
      bypassCache: options.bypassCache ?? false,
    }),
  ]);

  const failures: string[] = [];
  if (qSettled.status !== 'fulfilled') {
    const reason = qSettled.reason instanceof Error ? qSettled.reason.message : 'Request failed';
    failures.push(`QUANTEX API: ${reason}`);
  } else {
    const qInt = inspectSeriesIntegrity(qSettled.value.candles, timeframe);
    if (!qInt.ok || !Number.isFinite(qSettled.value.livePrice) || qSettled.value.livePrice <= 0) {
      failures.push(`QUANTEX API invalid/incomplete data: ${qInt.reason || 'invalid OHLC/price'}`);
    }
  }

  if (tdSettled.status !== 'fulfilled') {
    const reason = tdSettled.reason instanceof Error ? tdSettled.reason.message : 'Request failed';
    failures.push(`TWELVE DATA: ${reason}`);
  } else {
    const tdInt = inspectSeriesIntegrity(tdSettled.value.candles, timeframe);
    if (!tdInt.ok) {
      failures.push(`TWELVE DATA invalid/incomplete data: ${tdInt.reason || 'invalid OHLC'}`);
    } else if (!tdSettled.value.verification.freshnessOk) {
      failures.push(
        `TWELVE DATA stale/closed: ${tdSettled.value.verification.staleReason || 'stale candle timestamp'}`,
      );
    }
  }

  if (failures.length > 0 || qSettled.status !== 'fulfilled' || tdSettled.status !== 'fulfilled') {
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      statusCode: 503,
      errorCode: 'MIX_SOURCE_UNAVAILABLE',
      reason: `QUANTEX + TWELVE DATA MIX requires validated live data from both APIs. Failed -> ${failures.join(' | ')}`,
    };
  }

  const qData = qSettled.value;
  const tdData = tdSettled.value;
  const qLatest = qData.candles[qData.candles.length - 1];
  const tdLatest = tdData.candles[tdData.candles.length - 1];
  const tdLivePrice = tdLatest.close;

  if (!Number.isFinite(tdLivePrice) || tdLivePrice <= 0) {
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      statusCode: 503,
      errorCode: 'INVALID_DATA',
      reason: `TWELVE DATA returned invalid latest price for ${normalizedSymbol} in MIX mode.`,
    };
  }

  const intervalMs = timeframeToMs(timeframe);
  const qBuckets = new Map<number, Candle>();
  for (const c of qData.candles) {
    const ms = parseUtcTimestampMs(c.datetime);
    if (Number.isFinite(ms)) {
      qBuckets.set(Math.floor(ms / intervalMs) * intervalMs, c);
    }
  }
  const tdBuckets = new Map<number, Candle>();
  for (const c of tdData.candles) {
    const ms = parseUtcTimestampMs(c.datetime);
    if (Number.isFinite(ms)) {
      tdBuckets.set(Math.floor(ms / intervalMs) * intervalMs, c);
    }
  }

  const alignedBuckets = Array.from(qBuckets.keys())
    .filter((b) => tdBuckets.has(b))
    .sort((a, b) => a - b);

  const overlappingComparisons: DualMarketSourceComparison['overlappingComparisons'] = [];
  for (const b of alignedBuckets.slice(-12)) {
    const qc = qBuckets.get(b)!;
    const tdc = tdBuckets.get(b)!;
    const maxC = Math.max(qc.close, tdc.close, 1e-9);
    const diffPct = Number(((Math.abs(qc.close - tdc.close) / maxC) * 100).toFixed(4));
    overlappingComparisons.push({
      timestampUtc: new Date(b).toISOString(),
      quantexClose: qc.close,
      twelveDataClose: tdc.close,
      diffPct,
      quantexDirection: candleBarDirection(qc),
      twelveDataDirection: candleBarDirection(tdc),
    });
  }

  const meanAlignedCloseDiffPct =
    overlappingComparisons.length > 0
      ? Number(
          (
            overlappingComparisons.reduce((sum, row) => sum + row.diffPct, 0) /
            overlappingComparisons.length
          ).toFixed(4),
        )
      : null;

  const latestPriceDiffAbs = Number(Math.abs(qData.livePrice - tdLivePrice).toFixed(6));
  const maxLive = Math.max(qData.livePrice, tdLivePrice, 1e-9);
  const latestPriceDiffPct = Number(((latestPriceDiffAbs / maxLive) * 100).toFixed(4));

  const qLatestMs = parseUtcTimestampMs(qLatest.datetime);
  const tdLatestMs = parseUtcTimestampMs(tdLatest.datetime);
  const timestampSkewSec =
    Number.isFinite(qLatestMs) && Number.isFinite(tdLatestMs)
      ? Math.round(Math.abs(qLatestMs - tdLatestMs) / 1000)
      : null;

  const qBias = summarizeCandlesBias(qData.candles);
  const tdBias = summarizeCandlesBias(tdData.candles);

  const isCrypto =
    isBinanceSupportedCryptoSymbol(normalizedSymbol) ||
    /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE|LTC)\b/.test(normalizedSymbol);
  const minorThresh = isCrypto ? 0.15 : 0.05;
  const moderateThresh = isCrypto ? 0.7 : 0.25;
  const severeThresh = isCrypto ? 1.8 : 0.65;

  const disagreements: string[] = [];
  let severityLevel = 0; // 0=ALIGNED, 1=MINOR, 2=MODERATE, 3=SEVERE

  if (latestPriceDiffPct >= severeThresh) {
    severityLevel = Math.max(severityLevel, 3);
    disagreements.push(
      `Severe live price conflict: QUANTEX=${qData.livePrice} vs TWELVE DATA=${tdLivePrice} (${latestPriceDiffPct}% spread divergence, above ${severeThresh}% safety limit).`,
    );
  } else if (latestPriceDiffPct >= moderateThresh) {
    severityLevel = Math.max(severityLevel, 2);
    disagreements.push(
      `Moderate price divergence: QUANTEX=${qData.livePrice} vs TWELVE DATA=${tdLivePrice} (${latestPriceDiffPct}% difference).`,
    );
  } else if (latestPriceDiffPct >= minorThresh) {
    severityLevel = Math.max(severityLevel, 1);
    disagreements.push(
      `Minor price spread between QUANTEX (${qData.livePrice}) and TWELVE DATA (${tdLivePrice}): ${latestPriceDiffPct}%.`,
    );
  }

  if (meanAlignedCloseDiffPct !== null && meanAlignedCloseDiffPct >= moderateThresh) {
    severityLevel = Math.max(severityLevel, meanAlignedCloseDiffPct >= severeThresh ? 3 : 2);
    disagreements.push(
      `Aligned candle closes diverge by ${meanAlignedCloseDiffPct}% mean across ${overlappingComparisons.length} matching ${timeframe} bar(s).`,
    );
  }

  if (timestampSkewSec !== null) {
    const intervalSec = Math.round(intervalMs / 1000);
    if (timestampSkewSec > intervalSec * 3.5) {
      severityLevel = Math.max(severityLevel, 3);
      disagreements.push(
        `Severe timestamp skew (${timestampSkewSec}s) between QUANTEX (${qLatest.datetime}) and TWELVE DATA (${tdLatest.datetime}).`,
      );
    } else if (timestampSkewSec > intervalSec * 1.5) {
      severityLevel = Math.max(severityLevel, 2);
      disagreements.push(
        `Candle timestamp offset of ${timestampSkewSec}s detected between QUANTEX (${qLatest.datetime}) and TWELVE DATA (${tdLatest.datetime}).`,
      );
    }
  }

  if (alignedBuckets.length < 5) {
    severityLevel = Math.max(severityLevel, 2);
    disagreements.push(
      `Only ${alignedBuckets.length} timestamp-aligned ${timeframe} candles overlap between QUANTEX and TWELVE DATA; streams were NOT stitched together.`,
    );
  }

  if ((qBias === 'BULLISH' && tdBias === 'BEARISH') || (qBias === 'BEARISH' && tdBias === 'BULLISH')) {
    severityLevel = Math.max(severityLevel, 2);
    disagreements.push(
      `Short-term 3-bar bias disagrees: QUANTEX recent momentum is ${qBias} while TWELVE DATA recent momentum is ${tdBias}.`,
    );
  } else if (overlappingComparisons.length > 0) {
    const latestRow = overlappingComparisons[overlappingComparisons.length - 1];
    if (
      latestRow.quantexDirection !== 'DOJI' &&
      latestRow.twelveDataDirection !== 'DOJI' &&
      latestRow.quantexDirection !== latestRow.twelveDataDirection
    ) {
      severityLevel = Math.max(severityLevel, 1);
      disagreements.push(
        `Latest overlapping bar (${latestRow.timestampUtc}) candle polarity differs: QUANTEX=${latestRow.quantexDirection} vs TWELVE DATA=${latestRow.twelveDataDirection}.`,
      );
    }
  }

  const agreementStatus: DualMarketSourceComparison['agreementStatus'] =
    severityLevel >= 3
      ? 'SEVERE_CONFLICT'
      : severityLevel === 2
      ? 'MODERATE_DISAGREEMENT'
      : severityLevel === 1
      ? 'MINOR_DISAGREEMENT'
      : 'ALIGNED';

  // Select the most reliable complete candle stream WITHOUT blending mismatched bars
  const qFreshnessDiffMs =
    Number.isFinite(qLatestMs) && Number.isFinite(tdLatestMs) ? qLatestMs - tdLatestMs : 0;
  const qGapPenalty = qData.missingCandleGaps > tdData.verification.missingCandleGaps ? 1 : 0;
  const tdGapPenalty = tdData.verification.missingCandleGaps > qData.missingCandleGaps ? 1 : 0;
  const preferQuantex =
    qData.candles.length >= tdData.candles.length - 10 &&
    qGapPenalty === 0 &&
    (qFreshnessDiffMs >= -intervalMs || tdGapPenalty > 0);
  const validatedPrimaryProvider: 'QUANTEX' | 'TWELVE_DATA' = preferQuantex ? 'QUANTEX' : 'TWELVE_DATA';
  const selectionReason = preferQuantex
    ? `Selected QUANTEX API (${qData.candles.length} candles, ${qData.missingCandleGaps} gaps, live price ${qData.livePrice} @ ${qData.dataTimestamp}) as intact primary stream, cross-validated against TWELVE DATA (${tdData.candles.length} candles, close ${tdLivePrice} @ ${tdLatest.datetime}) without merging bars.`
    : `Selected TWELVE DATA (${tdData.candles.length} candles, ${tdData.verification.missingCandleGaps} gaps, close ${tdLivePrice} @ ${tdLatest.datetime}) as intact primary stream, cross-validated against QUANTEX API (${qData.candles.length} candles, ${qData.missingCandleGaps} gaps) without merging bars.`;

  const primaryCandles = validatedPrimaryProvider === 'QUANTEX' ? qData.candles : tdData.candles;
  const primaryLivePrice = validatedPrimaryProvider === 'QUANTEX' ? qData.livePrice : tdLivePrice;
  const primaryTimestamp = validatedPrimaryProvider === 'QUANTEX' ? qData.dataTimestamp : tdLatest.datetime;
  const primaryKeySlot =
    validatedPrimaryProvider === 'QUANTEX' ? qData.usedKeySlot : tdData.verification.usedKeySlot;

  // Fetch higher-TF / MTF strictly from the selected validated stream (never blending feeds)
  const higherTf = getHigherTimeframe(timeframe);
  let higherCandles: Candle[] | null = null;
  const mtfCandles: Partial<Record<MtfTargetTimeframe, Candle[] | null>> = {};
  if (CORE_MTF_TARGETS.includes(timeframe as MtfTargetTimeframe) || timeframe === '1h') {
    mtfCandles[timeframe as MtfTargetTimeframe] = primaryCandles;
  }

  if (validatedPrimaryProvider === 'QUANTEX') {
    if (options.includeMtf) {
      const mtfTargets = CORE_MTF_TARGETS.filter((tf) => tf !== timeframe);
      await promiseWithTimeout(
        Promise.all(
          mtfTargets.map(async (tf) => {
            try {
              const res = await fetchQuantexLiveCandles(normalizedSymbol, tf, 90);
              const subInt = inspectSeriesIntegrity(res.candles, tf, normalizedSymbol);
              mtfCandles[tf] = subInt.ok ? res.candles : null;
              if (tf === higherTf && subInt.ok) higherCandles = res.candles;
            } catch {
              mtfCandles[tf] = null;
            }
          }),
        ),
        3200,
        [],
      );
    }
    if (!higherCandles && higherTf) {
      try {
        const qHigher = await fetchQuantexLiveCandles(normalizedSymbol, higherTf, 80);
        const hInt = inspectSeriesIntegrity(qHigher.candles, higherTf, normalizedSymbol);
        higherCandles = hInt.ok ? qHigher.candles : null;
        if (hInt.ok && (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h')) {
          mtfCandles[higherTf as MtfTargetTimeframe] = qHigher.candles;
        }
      } catch {
        higherCandles = null;
      }
    }
  } else {
    if (options.includeMtf) {
      const mtfTargets = CORE_MTF_TARGETS.filter((tf) => tf !== timeframe);
      await promiseWithTimeout(
        Promise.all(
          mtfTargets.map(async (tf) => {
            try {
              const res = await fetchRealTimeSeries(normalizedSymbol, tf, 90, {bypassCache: false});
              const subInt = inspectSeriesIntegrity(res.candles, tf, normalizedSymbol);
              mtfCandles[tf] = subInt.ok && res.verification.freshnessOk ? res.candles : null;
              if (tf === higherTf && subInt.ok) higherCandles = res.candles;
            } catch {
              mtfCandles[tf] = null;
            }
          }),
        ),
        2800,
        [],
      );
    }
    if (!higherCandles && higherTf) {
      try {
        const tdHigher = await fetchRealTimeSeries(normalizedSymbol, higherTf, 80, {bypassCache: false});
        const hInt = inspectSeriesIntegrity(tdHigher.candles, higherTf, normalizedSymbol);
        higherCandles = hInt.ok ? tdHigher.candles : null;
        if (hInt.ok && (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h')) {
          mtfCandles[higherTf as MtfTargetTimeframe] = tdHigher.candles;
        }
      } catch {
        higherCandles = null;
      }
    }
  }

  let quantexSignal = null;
  if (options.includeQuantexSignal) {
    quantexSignal = await fetchQuantexNativeSignal(normalizedSymbol, timeframe);
  }

  const qAgeMin = computeCandleAgeMinutes(qLatest.datetime);
  const tdAgeMin = tdData.verification.candleAgeMinutes ?? computeCandleAgeMinutes(tdLatest.datetime);
  const summary =
    disagreements.length > 0
      ? `QUANTEX + TWELVE DATA MIX [${agreementStatus}]: ${disagreements.join(' ')} Validated indicator stream=${validatedPrimaryProvider}.`
      : `QUANTEX + TWELVE DATA MIX [ALIGNED]: Both APIs match cleanly across ${alignedBuckets.length} aligned ${timeframe} candles (${latestPriceDiffPct}% live diff). Indicator stream=${validatedPrimaryProvider}.`;

  const mixMarketComparison: DualMarketSourceComparison = {
    mode: 'mix',
    pair: normalizedSymbol,
    timeframe,
    validatedPrimaryProvider,
    selectionReason,
    quantex: {
      provider: 'QUANTEX',
      providerLabel: 'QUANTEX API',
      livePrice: qData.livePrice,
      dataTimestamp: qData.dataTimestamp,
      candleAgeMinutes: qAgeMin,
      candlesCount: qData.candles.length,
      latestCandle: qLatest,
      recentCandles: qData.candles.slice(-5),
      recentBias: qBias,
    },
    twelveData: {
      provider: 'TWELVE_DATA',
      providerLabel: 'TWELVE DATA',
      livePrice: tdLivePrice,
      dataTimestamp: tdLatest.datetime,
      candleAgeMinutes: tdAgeMin,
      candlesCount: tdData.candles.length,
      latestCandle: tdLatest,
      recentCandles: tdData.candles.slice(-5),
      recentBias: tdBias,
    },
    alignedCandlesCount: alignedBuckets.length,
    overlappingComparisons,
    latestPriceDiffAbs,
    latestPriceDiffPct,
    meanAlignedCloseDiffPct,
    timestampSkewSec,
    agreementStatus,
    disagreements,
    summary,
  };

  const providerCrossCheck: ProviderCrossCheckInfo = {
    checked: true,
    primaryProvider: validatedPrimaryProvider,
    secondaryProvider: validatedPrimaryProvider === 'QUANTEX' ? 'TWELVE_DATA' : 'QUANTEX',
    primaryPrice: primaryLivePrice,
    secondaryPrice: validatedPrimaryProvider === 'QUANTEX' ? tdLivePrice : qData.livePrice,
    divergencePct: latestPriceDiffPct,
    disagreed: agreementStatus === 'SEVERE_CONFLICT',
    note: summary,
  };

  const failedAttempts: ProviderAttemptSummary[] = [
    ...qData.failedAttempts,
    ...tdData.failedAttempts,
  ];
  const sourceTelemetry: SignalSourceTelemetry = {
    provider: validatedPrimaryProvider,
    usedKeySlot: primaryKeySlot,
    failedAttempts,
    requestTimestamp,
    dataTimestamp: primaryTimestamp,
    freshnessOk: true,
    candleAgeMinutes: validatedPrimaryProvider === 'QUANTEX' ? qAgeMin : tdAgeMin,
    symbol: normalizedSymbol,
    timeframe,
  };

  const primaryIntegrity = inspectSeriesIntegrity(primaryCandles, timeframe, normalizedSymbol);
  const apiVerification: DualApiVerification = {
    apiStatus: agreementStatus === 'SEVERE_CONFLICT' ? 'CONFLICT' : 'VERIFIED',
    keysConfigured: qStatus.keysConfigured + (tdData.verification.keysConfigured || 1),
    usedKeySlot: tdData.verification.usedKeySlot,
    key1Status: `QUANTEX API (${qData.usedKeySlot}) · ${qData.livePrice}`,
    key2Status: `TWELVE DATA (${tdData.verification.usedKeySlot}) · ${tdLivePrice}`,
    freshnessOk: true,
    candleAgeMinutes: sourceTelemetry.candleAgeMinutes,
    duplicateCandlesRemoved:
      validatedPrimaryProvider === 'QUANTEX'
        ? qData.duplicateCandlesRemoved
        : tdData.verification.duplicateCandlesRemoved,
    missingCandleGaps:
      validatedPrimaryProvider === 'QUANTEX'
        ? qData.missingCandleGaps
        : tdData.verification.missingCandleGaps,
    abnormalPriceGaps: primaryIntegrity.abnormalPriceGaps,
    incompleteCandlesDetected: primaryIntegrity.incompleteCandlesDetected,
    crossCheckConflict: agreementStatus === 'SEVERE_CONFLICT',
    crossCheckNote: summary,
    fetchedAt: requestTimestamp,
  };

  console.info(
    `[MarketRouter] MIX mode ${normalizedSymbol} (${timeframe}): status=${agreementStatus}, primary=${validatedPrimaryProvider}, aligned=${alignedBuckets.length}, diffPct=${latestPriceDiffPct}%`,
  );

  return {
    ok: true,
    symbol: normalizedSymbol,
    timeframe,
    dataSource: validatedPrimaryProvider,
    dataSourceLabel: 'QUANTEX + TWELVE DATA MIX',
    marketDataApi: 'mix',
    candles: primaryCandles,
    higherCandles,
    mtfCandles,
    livePrice: primaryLivePrice,
    dataTimestamp: primaryTimestamp,
    usedKeySlot: primaryKeySlot,
    sourceTelemetry,
    apiVerification,
    providerCrossCheck,
    mixMarketComparison,
    quantexSignal,
  };
}

/**
 * Step 02: Smart Source Priority Fetcher (or Strict Selected Market Data API Mode)
 * - When marketDataApi='quantex': strictly fetches from QUANTEX API only.
 * - When marketDataApi='twelve_data': strictly fetches from TWELVE DATA only.
 * - When marketDataApi='mix': fetches both QUANTEX + TWELVE DATA, validates & compares without blind merging.
 * - When omitted: uses default priority routing for background/preview endpoints.
 */
async function fetchDerivSyntheticBundle(
  normalizedSymbol: string,
  timeframe: AllowedTimeframe,
  options: {
    bypassCache?: boolean;
    includeMtf?: boolean;
  },
  requestTimestamp: string,
): Promise<LiveMarketBundle> {
  try {
    const batch = await fetchDerivCandles(normalizedSymbol, timeframe, 220, {
      bypassCache: Boolean(options.bypassCache),
    });
    const integrity = inspectSeriesIntegrity(batch.candles, timeframe, batch.symbol);
    if (!integrity.ok || !Number.isFinite(batch.livePrice) || batch.livePrice <= 0) {
      return {
        ok: false,
        symbol: batch.symbol,
        timeframe,
        dataSource: 'UNAVAILABLE',
        dataSourceLabel: 'DATA UNAVAILABLE',
        statusCode: 503,
        errorCode: integrity.errorCode || 'INVALID_DATA',
        reason: `Deriv Synthetic WS returned incomplete OHLC candles for ${batch.symbol} (${timeframe}): ${integrity.reason || 'invalid feed'}`,
      };
    }

    const higherTf = getHigherTimeframe(timeframe);
    let higherCandles: Candle[] | null = null;
    const mtfCandles: Partial<Record<MtfTargetTimeframe, Candle[] | null>> = {};
    if (CORE_MTF_TARGETS.includes(timeframe as MtfTargetTimeframe) || timeframe === '1h') {
      mtfCandles[timeframe as MtfTargetTimeframe] = batch.candles;
    }

    if (options.includeMtf) {
      const mtfTargets = CORE_MTF_TARGETS.filter((tf) => tf !== timeframe);
      await promiseWithTimeout(
        Promise.all(
          mtfTargets.map(async (tf) => {
            try {
              const sub = await fetchDerivCandles(batch.symbol, tf, 90, {
                bypassCache: Boolean(options.bypassCache),
              });
              const subInt = inspectSeriesIntegrity(sub.candles, tf, batch.symbol);
              mtfCandles[tf] = subInt.ok ? sub.candles : null;
              if (tf === higherTf && subInt.ok) higherCandles = sub.candles;
            } catch {
              mtfCandles[tf] = null;
            }
          }),
        ),
        3500,
        [],
      );
    }

    if (!higherCandles && higherTf) {
      try {
        const subHigher = await fetchDerivCandles(batch.symbol, higherTf, 80, {
          bypassCache: Boolean(options.bypassCache),
        });
        const hInt = inspectSeriesIntegrity(subHigher.candles, higherTf, batch.symbol);
        higherCandles = hInt.ok ? subHigher.candles : null;
        if (hInt.ok && (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h')) {
          mtfCandles[higherTf as MtfTargetTimeframe] = subHigher.candles;
        }
      } catch {
        higherCandles = null;
      }
    }

    const candleAgeMinutes = computeCandleAgeMinutes(batch.dataTimestamp);
    const freshnessOk = candleAgeMinutes === null ? true : candleAgeMinutes <= Math.max(5, Math.round(timeframeToMs(timeframe) / 60_000) * 2 + 2);

    return {
      ok: true,
      symbol: batch.symbol,
      timeframe,
      dataSource: 'DERIV',
      dataSourceLabel: 'DERIV SYNTHETIC 24/7',
      candles: batch.candles,
      higherCandles,
      mtfCandles,
      livePrice: batch.livePrice,
      dataTimestamp: batch.dataTimestamp,
      lastUpdatedAt: batch.dataTimestamp,
      isRestSnapshot: false,
      marketType: 'REAL',
      venue: 'DERIV_SYNTHETIC',
      usedKeySlot: 'DERIV_PUBLIC_WS',
      sourceTelemetry: {
        provider: 'DERIV',
        usedKeySlot: 'DERIV_PUBLIC_WS',
        failedAttempts: [],
        requestTimestamp,
        dataTimestamp: batch.dataTimestamp,
        freshnessOk,
        candleAgeMinutes,
        symbol: batch.symbol,
        timeframe,
      },
      apiVerification: {
        apiStatus: 'VERIFIED',
        keysConfigured: 1,
        key1Status: 'READY',
        key2Status: 'UNCONFIGURED',
        freshnessOk,
        candleAgeMinutes,
        duplicateCandlesRemoved: 0,
        missingCandleGaps: integrity.missingCandleGaps,
        abnormalPriceGaps: integrity.abnormalPriceGaps,
        incompleteCandlesDetected: integrity.incompleteCandlesDetected,
        crossCheckConflict: false,
        crossCheckNote: `Verified live 24/7 OHLC candles via Deriv Public WebSocket (${batch.candles.length} bars).`,
        fetchedAt: requestTimestamp,
      },
    };
  } catch (err) {
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      statusCode: 503,
      errorCode: 'DERIV_WS_ERROR',
      reason: err instanceof Error ? err.message : 'Deriv Synthetic WebSocket feed unavailable.',
    };
  }
}

export async function fetchLiveMarketBundle(
  symbol: string,
  timeframe: AllowedTimeframe,
  options: {
    bypassCache?: boolean;
    includeQuantexSignal?: boolean;
    crossCheckProvider?: boolean;
    forceCrossCheck?: boolean;
    includeMtf?: boolean;
    marketDataApi?: MarketDataApiMode;
  } = {},
): Promise<LiveMarketBundle> {
  if (!isSupportedMarketSymbol(symbol) || !isAllowedTimeframe(timeframe)) {
    return {
      ok: false,
      symbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      reason: 'Only verified real-market or Deriv 24/7 synthetic symbols and supported timeframes are allowed.',
    };
  }

  const normalizedSymbol = normalizeDerivSymbol(symbol) || symbol.toUpperCase().trim();
  const modeKey = isDerivSyntheticSymbol(normalizedSymbol) ? 'deriv' : options.marketDataApi || 'auto';
  const cacheKey = `${normalizedSymbol}:${timeframe}:${modeKey}`;
  const canUseCache = !options.bypassCache && !options.includeQuantexSignal && !options.forceCrossCheck;
  if (canUseCache) {
    const hit = liveBundleCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      const mtfReady =
        !options.includeMtf ||
        (hit.bundle.mtfCandles && Object.keys(hit.bundle.mtfCandles).length >= 2);
      if (mtfReady) {
        return hit.bundle;
      }
    }
    const existingFlight = liveBundleInFlight.get(cacheKey);
    if (existingFlight && !options.includeMtf) {
      return existingFlight;
    }
  }

  const runFetch = async (): Promise<LiveMarketBundle> => {
  if (testMarketBundleProvider) {
    return testMarketBundleProvider(normalizedSymbol, timeframe, options);
  }
  const requestTimestamp = new Date().toISOString();

  // Route 24/7 Deriv Synthetic Indices directly to live Deriv Public WebSocket
  if (isDerivSyntheticSymbol(normalizedSymbol)) {
    return fetchDerivSyntheticBundle(normalizedSymbol, timeframe, options, requestTimestamp);
  }

  if (options.marketDataApi === 'quantex') {
    return fetchStrictQuantexBundle(normalizedSymbol, timeframe, options, requestTimestamp);
  }
  if (options.marketDataApi === 'twelve_data') {
    return fetchStrictTwelveDataBundle(normalizedSymbol, timeframe, options, requestTimestamp);
  }
  if (options.marketDataApi === 'mix') {
    return fetchValidatedMixBundle(normalizedSymbol, timeframe, options, requestTimestamp);
  }

  const failedAttempts: ProviderAttemptSummary[] = [];
  let quantexFailureReason: string | undefined;
  let binanceFailureReason: string | undefined;

  // Priority 1: Try QUANTEX LIVE first if configured (Key 1 -> Key 2 automatic failover)
  const qStatus = getQuantexStatusSummary();
  if (qStatus.configured) {
    try {
      const qData = await fetchQuantexLiveCandles(normalizedSymbol, timeframe, 240, {
        bypassCache: Boolean(options.bypassCache),
      });
      failedAttempts.push(...qData.failedAttempts);
      const qIntegrity = inspectSeriesIntegrity(qData.candles, timeframe);
      if (!qIntegrity.ok) {
        throw new QuantexError(qIntegrity.reason || 'Quantex candles failed integrity check', 'UNAVAILABLE');
      }

      const higherTf = getHigherTimeframe(timeframe);
      let higherCandles: Candle[] | null = null;
      const mtfCandles: Partial<Record<MtfTargetTimeframe, Candle[] | null>> = {};
      if (CORE_MTF_TARGETS.includes(timeframe as MtfTargetTimeframe) || timeframe === '1h') {
        mtfCandles[timeframe as MtfTargetTimeframe] = qData.candles;
      }

      if (options.includeMtf) {
        const mtfTargets = CORE_MTF_TARGETS.filter((tf) => tf !== timeframe);
        await promiseWithTimeout(
          Promise.all(
            mtfTargets.map(async (tf) => {
              try {
                const res = await fetchQuantexLiveCandles(normalizedSymbol, tf, 90);
                const subInt = inspectSeriesIntegrity(res.candles, tf, normalizedSymbol);
                mtfCandles[tf] = subInt.ok ? res.candles : null;
                if (tf === higherTf && subInt.ok) higherCandles = res.candles;
              } catch {
                mtfCandles[tf] = null;
              }
            }),
          ),
          3200,
          [],
        );
      }

      if (!higherCandles && higherTf) {
        try {
          const qHigher = await fetchQuantexLiveCandles(normalizedSymbol, higherTf, 80);
          const hInt = inspectSeriesIntegrity(qHigher.candles, higherTf, normalizedSymbol);
          higherCandles = hInt.ok ? qHigher.candles : null;
          if (hInt.ok && (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h')) {
            mtfCandles[higherTf as MtfTargetTimeframe] = qHigher.candles;
          }
        } catch {
          // Do NOT mix Binance or Twelve Data candles into Quantex feed
          higherCandles = null;
        }
      }

      let quantexSignal = null;
      if (options.includeQuantexSignal) {
        quantexSignal = await fetchQuantexNativeSignal(normalizedSymbol, timeframe);
      }

      // Optional non-mixing spot cross-comparison
      let providerCrossCheck: ProviderCrossCheckInfo | undefined;
      const shouldCheckSecondary = options.crossCheckProvider ?? true;
      const lastCheck = lastProviderCrossCheckAt.get(normalizedSymbol) || 0;

      if (shouldCheckSecondary && (options.forceCrossCheck || Date.now() - lastCheck > 90_000)) {
        if (isBinanceSupportedCryptoSymbol(normalizedSymbol)) {
          lastProviderCrossCheckAt.set(normalizedSymbol, Date.now());
          try {
            const bPrice = await fetchBinanceLivePrice(normalizedSymbol, Boolean(options.forceCrossCheck));
            const maxPrice = Math.max(qData.livePrice, bPrice.price);
            const divergencePct = maxPrice > 0 ? (Math.abs(qData.livePrice - bPrice.price) / maxPrice) * 100 : 0;
            const disagreed = divergencePct > 0.85;
            providerCrossCheck = {
              checked: true,
              primaryProvider: 'QUANTEX',
              secondaryProvider: 'BINANCE',
              primaryPrice: qData.livePrice,
              secondaryPrice: bPrice.price,
              divergencePct: Number(divergencePct.toFixed(4)),
              disagreed,
              note: disagreed
                ? `QUANTEX (${qData.livePrice}) and Binance Spot (${bPrice.price}) diverge by ${divergencePct.toFixed(3)}%. Kept QUANTEX LIVE feed separate without mixing.`
                : `QUANTEX LIVE and Binance Spot aligned within ${divergencePct.toFixed(4)}% (feeds kept strictly separate).`,
            };
          } catch {
            // Optional cross-check failed cleanly
          }
        } else {
          const tdHealth = getKeyHealthSnapshot();
          const tdHealthy =
            (tdHealth.key1.configured && tdHealth.key1.status === 'READY' && tdHealth.key1.requestsLastMinute < 5) ||
            (tdHealth.key2.configured && tdHealth.key2.status === 'READY' && tdHealth.key2.requestsLastMinute < 5) ||
            (tdHealth.key3.configured && tdHealth.key3.status === 'READY' && tdHealth.key3.requestsLastMinute < 5) ||
            (tdHealth.key4.configured && tdHealth.key4.status === 'READY' && tdHealth.key4.requestsLastMinute < 5) ||
            (tdHealth.key5.configured && tdHealth.key5.status === 'READY' && tdHealth.key5.requestsLastMinute < 5);
          if (tdHealthy) {
            lastProviderCrossCheckAt.set(normalizedSymbol, Date.now());
            try {
              const tdPrice = await fetchRealPrice(normalizedSymbol, Boolean(options.forceCrossCheck));
              const maxPrice = Math.max(qData.livePrice, tdPrice.price);
              const divergencePct = maxPrice > 0 ? (Math.abs(qData.livePrice - tdPrice.price) / maxPrice) * 100 : 0;
              const disagreed = divergencePct > 0.35;
              providerCrossCheck = {
                checked: true,
                primaryProvider: 'QUANTEX',
                secondaryProvider: 'TWELVE_DATA',
                primaryPrice: qData.livePrice,
                secondaryPrice: tdPrice.price,
                divergencePct: Number(divergencePct.toFixed(4)),
                disagreed,
                note: disagreed
                  ? `QUANTEX (${qData.livePrice}) and Twelve Data (${tdPrice.price}) diverge by ${divergencePct.toFixed(3)}%. Kept QUANTEX LIVE feed separate without mixing.`
                  : `QUANTEX LIVE and Twelve Data aligned within ${divergencePct.toFixed(4)}% (feeds kept strictly separate).`,
              };
            } catch {
              // Optional comparison failed silently; QUANTEX LIVE remains primary
            }
          }
        }
      }

      const sourceTelemetry: SignalSourceTelemetry = {
        provider: 'QUANTEX',
        usedKeySlot: qData.usedKeySlot,
        failedAttempts: [...failedAttempts],
        requestTimestamp,
        dataTimestamp: qData.dataTimestamp,
        freshnessOk: true,
        candleAgeMinutes: computeCandleAgeMinutes(qData.candles[qData.candles.length - 1]?.datetime || qData.dataTimestamp),
        symbol: normalizedSymbol,
        timeframe,
      };

      console.info(
        `[MarketRouter] Served ${normalizedSymbol} (${timeframe}) via QUANTEX[${qData.usedKeySlot}] (prior failures=${failedAttempts.length})`,
      );

      return {
        ok: true,
        symbol: normalizedSymbol,
        timeframe,
        dataSource: 'QUANTEX',
        dataSourceLabel: 'QUANTEX LIVE',
        candles: qData.candles,
        higherCandles,
        mtfCandles,
        livePrice: qData.livePrice,
        dataTimestamp: qData.dataTimestamp,
        usedKeySlot: qData.usedKeySlot,
        sourceTelemetry,
        providerCrossCheck,
        quantexSignal,
      };
    } catch (err) {
      const code = err instanceof QuantexError ? err.code : 'UNAVAILABLE';
      quantexFailureReason = err instanceof Error ? err.message : 'QUANTEX unavailable';
      failedAttempts.push({
        provider: 'QUANTEX',
        outcome: 'FAILED',
        reasonCode: code,
        at: new Date().toISOString(),
      });
      console.info(`[MarketRouter] QUANTEX fallback triggered for ${normalizedSymbol}: ${quantexFailureReason}`);
    }
  } else {
    quantexFailureReason = 'QUANTEX unconfigured';
  }

  // Priority 2 (Crypto pairs only): BINANCE SPOT Public Real-Market API
  if (isBinanceSupportedCryptoSymbol(normalizedSymbol)) {
    try {
      const bData = await fetchBinanceKlines(normalizedSymbol, timeframe, {
        limit: 240,
        bypassCache: options.bypassCache ?? false,
        requireFresh: true,
      });
      const bIntegrity = inspectSeriesIntegrity(bData.candles, timeframe);
      if (!bIntegrity.ok) {
        throw new BinanceError(
          bIntegrity.reason || 'Binance candles failed integrity check',
          bIntegrity.frozenFeedDetected ? 'STALE_DATA' : 'UPSTREAM_ERROR',
        );
      }

      const higherTf = getHigherTimeframe(timeframe);
      let higherCandles: Candle[] | null = null;
      const mtfCandles: Partial<Record<MtfTargetTimeframe, Candle[] | null>> = {};
      if (CORE_MTF_TARGETS.includes(timeframe as MtfTargetTimeframe) || timeframe === '1h') {
        mtfCandles[timeframe as MtfTargetTimeframe] = bData.candles;
      }

      if (options.includeMtf) {
        const mtfTargets = CORE_MTF_TARGETS.filter((tf) => tf !== timeframe);
        await promiseWithTimeout(
          Promise.all(
            mtfTargets.map(async (tf) => {
              try {
                const res = await fetchBinanceKlines(normalizedSymbol, tf, {
                  limit: 90,
                  bypassCache: false,
                  requireFresh: true,
                });
                const subInt = inspectSeriesIntegrity(res.candles, tf, normalizedSymbol);
                mtfCandles[tf] = subInt.ok ? res.candles : null;
                if (tf === higherTf && subInt.ok) higherCandles = res.candles;
              } catch {
                mtfCandles[tf] = null;
              }
            }),
          ),
          3200,
          [],
        );
      }

      if (!higherCandles && higherTf) {
        try {
          const bHigher = await fetchBinanceKlines(normalizedSymbol, higherTf, {
            limit: 80,
            bypassCache: false,
            requireFresh: true,
          });
          const hInt = inspectSeriesIntegrity(bHigher.candles, higherTf, normalizedSymbol);
          higherCandles = hInt.ok ? bHigher.candles : null;
          if (hInt.ok && (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h')) {
            mtfCandles[higherTf as MtfTargetTimeframe] = bHigher.candles;
          }
        } catch {
          // Strict provider isolation: never pull higher-TF candles from another provider
          higherCandles = null;
        }
      }

      const sourceTelemetry: SignalSourceTelemetry = {
        provider: 'BINANCE',
        usedKeySlot: 'PUBLIC_SPOT',
        failedAttempts: [...failedAttempts],
        requestTimestamp,
        dataTimestamp: bData.dataTimestamp,
        freshnessOk: true,
        candleAgeMinutes: computeCandleAgeMinutes(bData.candles[bData.candles.length - 1]?.datetime || bData.dataTimestamp),
        symbol: bData.symbol || normalizedSymbol,
        timeframe,
      };

      console.info(
        `[MarketRouter] Served ${normalizedSymbol} (${timeframe}) via BINANCE SPOT (prior failures=${failedAttempts.length})`,
      );

      return {
        ok: true,
        symbol: bData.symbol || normalizedSymbol,
        timeframe,
        dataSource: 'BINANCE',
        dataSourceLabel: 'BINANCE SPOT',
        candles: bData.candles,
        higherCandles,
        mtfCandles,
        livePrice: bData.livePrice,
        dataTimestamp: bData.dataTimestamp,
        usedKeySlot: 'PUBLIC_SPOT',
        sourceTelemetry,
        fallbackReason: quantexFailureReason,
      };
    } catch (err) {
      const code = err instanceof BinanceError ? err.code : 'UNAVAILABLE';
      binanceFailureReason = err instanceof Error ? err.message : 'Binance Spot unavailable';
      failedAttempts.push({
        provider: 'BINANCE',
        outcome: 'FAILED',
        reasonCode: code,
        at: new Date().toISOString(),
      });
      console.info(`[MarketRouter] BINANCE fallback triggered for ${normalizedSymbol}: ${binanceFailureReason}`);
    }
  }

  // Priority 3: Fallback to TWELVE DATA (up to 5-key failover pool)
  try {
    const higherTf = getHigherTimeframe(timeframe);
    const [tdSeries, tdHigherResult] = await Promise.all([
      fetchRealTimeSeries(normalizedSymbol, timeframe, 240, {
        bypassCache: options.bypassCache ?? false,
      }),
      higherTf
        ? fetchRealTimeSeries(normalizedSymbol, higherTf, 80, {
            bypassCache: false,
          }).catch(() => null)
        : Promise.resolve(null),
    ]);
    failedAttempts.push(...tdSeries.failedAttempts);
    const tdIntegrity = inspectSeriesIntegrity(tdSeries.candles, timeframe);
    if (!tdIntegrity.ok) {
      throw new Error(tdIntegrity.reason || 'Twelve Data candles failed integrity check');
    }
    if (!tdSeries.verification.freshnessOk) {
      throw new Error(tdSeries.verification.staleReason || 'Twelve Data candle feed is stale or market closed');
    }
    const higherCandles: Candle[] | null = tdHigherResult ? tdHigherResult.candles : null;

    const lastCandle = tdSeries.candles[tdSeries.candles.length - 1];
    const livePrice = lastCandle ? lastCandle.close : 0;
    const dataTimestamp = lastCandle ? lastCandle.datetime : new Date().toISOString();

    const sourceTelemetry: SignalSourceTelemetry = {
      provider: 'TWELVE_DATA',
      usedKeySlot: tdSeries.verification.usedKeySlot,
      failedAttempts: [...failedAttempts],
      requestTimestamp,
      dataTimestamp,
      freshnessOk: tdSeries.verification.freshnessOk,
      candleAgeMinutes: tdSeries.verification.candleAgeMinutes,
      symbol: tdSeries.symbol || normalizedSymbol,
      timeframe,
    };

    console.info(
      `[MarketRouter] Served ${normalizedSymbol} (${timeframe}) via TWELVE_DATA[${tdSeries.verification.usedKeySlot}] (prior failures=${failedAttempts.length})`,
    );

    const mtfCandles: Partial<Record<MtfTargetTimeframe, Candle[] | null>> = {};
    if (CORE_MTF_TARGETS.includes(timeframe as MtfTargetTimeframe) || timeframe === '1h') {
      mtfCandles[timeframe as MtfTargetTimeframe] = tdSeries.candles;
    }
    if (options.includeMtf) {
      const mtfTargets = CORE_MTF_TARGETS.filter((tf) => tf !== timeframe);
      await promiseWithTimeout(
        Promise.all(
          mtfTargets.map(async (tf) => {
            try {
              const res = await fetchRealTimeSeries(normalizedSymbol, tf, 90, {bypassCache: false});
              const subInt = inspectSeriesIntegrity(res.candles, tf, normalizedSymbol);
              mtfCandles[tf] = subInt.ok && res.verification.freshnessOk ? res.candles : null;
            } catch {
              mtfCandles[tf] = null;
            }
          }),
        ),
        2800,
        [],
      );
    }
    if (higherCandles && (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h')) {
      mtfCandles[higherTf as MtfTargetTimeframe] = higherCandles;
    }

    return {
      ok: true,
      symbol: tdSeries.symbol || normalizedSymbol,
      timeframe,
      dataSource: 'TWELVE_DATA',
      dataSourceLabel: 'TWELVE DATA FALLBACK',
      candles: tdSeries.candles,
      higherCandles,
      mtfCandles,
      livePrice,
      dataTimestamp,
      usedKeySlot: tdSeries.verification.usedKeySlot,
      sourceTelemetry,
      apiVerification: tdSeries.verification,
      fallbackReason: binanceFailureReason || quantexFailureReason,
    };
  } catch (err) {
    const tdReason = err instanceof Error ? err.message : 'Twelve Data unavailable';
    console.info(
      `[MarketRouter] Live feeds unavailable for ${normalizedSymbol}: Q=${quantexFailureReason} | B=${binanceFailureReason ?? 'N/A'} | TD=${tdReason}`,
    );
    return {
      ok: false,
      symbol: normalizedSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      reason: USER_DATA_UNAVAILABLE_MESSAGE,
    };
  }
  };

  const flightPromise = runFetch().then((res) => {
    if (res.ok) {
      liveBundleCache.set(cacheKey, {
        bundle: res,
        expiresAt: Date.now() + getBundleCacheTtlMs(timeframe),
      });
    }
    return res;
  }).finally(() => {
    if (liveBundleInFlight.get(cacheKey) === flightPromise) {
      liveBundleInFlight.delete(cacheKey);
    }
  });

  if (canUseCache) {
    liveBundleInFlight.set(cacheKey, flightPromise);
  }
  return flightPromise;
}

/**
 * Isolated Quotex OTC market bundle fetcher via OTCharts REST API (venue=quotex strictly).
 * Never falls back to Real Market providers (QUANTEX / Binance / Twelve Data), and never fabricates candles.
 */
export async function fetchOtcMarketBundle(
  symbol: string,
  timeframe: AllowedTimeframe,
  options: {
    bypassCache?: boolean;
    includeMtf?: boolean;
  } = {},
): Promise<LiveMarketBundle> {
  const cleanSymbol = (symbol || '').trim();
  if (!isValidQuotexOtcSymbol(cleanSymbol) || !isAllowedTimeframe(timeframe)) {
    return {
      ok: false,
      symbol: cleanSymbol,
      timeframe,
      dataSource: 'UNAVAILABLE',
      dataSourceLabel: 'DATA UNAVAILABLE',
      reason: 'Only valid Quotex OTC instruments (venue=quotex) and supported timeframes are allowed in OTC mode.',
      statusCode: 400,
      errorCode: 'INVALID_INSTRUMENT',
    };
  }

  if (testOtcMarketBundleProvider) {
    return testOtcMarketBundleProvider(cleanSymbol, timeframe, options);
  }

  const requestTimestamp = new Date().toISOString();
  const primary = await fetchQuotexOtcCandles(cleanSymbol, timeframe, {
    limit: 300,
    bypassCache: options.bypassCache ?? false,
    requireFresh: true,
    allowClosed: false,
    minCandles: 25,
  });

  const higherTf = getHigherTimeframe(timeframe);
  let higherCandles: Candle[] | null = null;
  const mtfCandles: Partial<Record<MtfTargetTimeframe, Candle[] | null>> = {};
  if (CORE_MTF_TARGETS.includes(timeframe as MtfTargetTimeframe) || timeframe === '1h') {
    mtfCandles[timeframe as MtfTargetTimeframe] = primary.candles;
  }

  // Optional conservative higher-TF confirmation (at most 1 extra REST call, never overrides primary failure)
  if (options.includeMtf !== false && higherTf && higherTf !== timeframe) {
    try {
      const higherRes = await fetchQuotexOtcCandles(primary.symbol, higherTf, {
        limit: 120,
        bypassCache: false,
        requireFresh: true,
        allowClosed: false,
        minCandles: 20,
      });
      higherCandles = higherRes.candles;
      if (CORE_MTF_TARGETS.includes(higherTf as MtfTargetTimeframe) || higherTf === '1h') {
        mtfCandles[higherTf as MtfTargetTimeframe] = higherRes.candles;
      }
    } catch {
      higherCandles = null;
    }
  }

  const apiVerification: DualApiVerification = {
    apiStatus: primary.cached ? 'FAILOVER_CACHED' : 'VERIFIED_SINGLE_KEY',
    keysConfigured: 1,
    usedKeySlot: 'KEY_1',
    key1Status: 'OTCHARTS QUOTEX OTC (REST)',
    key2Status: 'REST SNAPSHOT (NO LIVE STREAM)',
    freshnessOk: primary.freshnessOk,
    staleReason: primary.staleReason,
    candleAgeMinutes: primary.candleAgeMinutes,
    duplicateCandlesRemoved: primary.duplicateCandlesRemoved,
    missingCandleGaps: primary.missingCandleGaps,
    crossCheckConflict: false,
    crossCheckNote: `Verified strictly against OTCharts Quotex OTC REST candles (venue=quotex, no Real Market mixing).${
      primary.missingCandleGaps > 0 ? ` Detected ${primary.missingCandleGaps} missing interval bar(s).` : ''
    }`,
    fetchedAt: primary.lastUpdatedAt,
  };

  const sourceTelemetry: SignalSourceTelemetry = {
    provider: 'OTCHARTS',
    usedKeySlot: 'OTCHARTS_QUOTEX',
    failedAttempts: [],
    requestTimestamp,
    dataTimestamp: primary.dataTimestamp,
    freshnessOk: primary.freshnessOk,
    candleAgeMinutes: primary.candleAgeMinutes,
    symbol: primary.symbol,
    timeframe,
  };

  return {
    ok: true,
    symbol: primary.symbol,
    timeframe,
    dataSource: 'OTCHARTS',
    dataSourceLabel: 'OTCHARTS QUOTEX OTC (REST)',
    candles: primary.candles,
    higherCandles,
    mtfCandles,
    livePrice: primary.livePrice,
    dataTimestamp: primary.dataTimestamp,
    lastUpdatedAt: primary.lastUpdatedAt,
    isRestSnapshot: true,
    marketType: 'OTC',
    venue: 'QUOTEX_OTC',
    otcSymbol: primary.symbol,
    usedKeySlot: 'OTCHARTS_QUOTEX',
    sourceTelemetry,
    apiVerification,
  };
}

export interface HistoricalOutcomeLookupResult {
  candles: Candle[];
  intervalMs: number;
  provider: Exclude<DataSourceProvider, 'UNAVAILABLE'>;
  providerLabel: Exclude<DataSourceBadge, 'DATA UNAVAILABLE'>;
  providerMismatch: boolean;
  providerMismatchNote?: string;
}

export interface HistoricalOutcomeLookupResponse {
  result: HistoricalOutcomeLookupResult | null;
  transientError: boolean;
  errorMessage?: string;
}

/**
 * Fetches verified historical OHLC candles around an expired signal's expiry timestamp
 * strictly using the originating provider whenever known (never mixing unrelated providers
 * to produce misleading WIN/LOSS comparisons). Reports transient errors cleanly for safe retries.
 */
export async function fetchHistoricalCandlesForOutcome(params: {
  symbol: string;
  timeframe: AllowedTimeframe;
  originalProvider: DataSourceProvider;
  expiresMs: number;
}): Promise<HistoricalOutcomeLookupResponse> {
  const {symbol, timeframe, originalProvider, expiresMs} = params;
  const normalized = symbol.toUpperCase().trim();
  const isCrypto = isBinanceSupportedCryptoSymbol(normalized);
  const startTimeMs = expiresMs - Math.max(timeframeToMs(timeframe) * 3, 5 * 60_000);
  const endTimeMs = expiresMs + Math.max(timeframeToMs(timeframe) * 2, 3 * 60_000);

  let hadTransientError = false;
  let lastErrorMessage: string | undefined;

  const candlesCoverExpiryWindow = (
    candles: Candle[],
    intervalMs: number,
    targetExpiresMs: number,
  ): boolean => {
    if (!Array.isArray(candles) || candles.length === 0) return false;
    let minTs = Infinity;
    let maxCloseTs = -Infinity;
    for (const c of candles) {
      const ts = parseUtcTimestampMs(c.datetime);
      if (!Number.isFinite(ts)) continue;
      if (ts < minTs) minTs = ts;
      if (ts + intervalMs > maxCloseTs) maxCloseTs = ts + intervalMs;
    }
    if (!Number.isFinite(minTs) || !Number.isFinite(maxCloseTs)) return false;
    return minTs <= targetExpiresMs && maxCloseTs >= targetExpiresMs - 5_000;
  };

  const tryQuantex = async (): Promise<HistoricalOutcomeLookupResult | null> => {
    if (!getQuantexStatusSummary().configured) return null;
    const ageMs = Math.max(0, Date.now() - expiresMs);
    for (const checkTf of (timeframe === '1min' ? ['1min'] : ['1min', timeframe]) as AllowedTimeframe[]) {
      try {
        const tfMs = timeframeToMs(checkTf);
        const barsSinceExpiry = Math.ceil(ageMs / Math.max(60_000, tfMs));
        if (barsSinceExpiry > 1400) continue;
        const limit = Math.max(60, Math.min(1440, barsSinceExpiry + 30));
        const qData = await fetchQuantexLiveCandles(normalized, checkTf, limit, {bypassCache: true});
        if (qData.candles.length > 0 && candlesCoverExpiryWindow(qData.candles, tfMs, expiresMs)) {
          const mismatch = originalProvider !== 'QUANTEX' && originalProvider !== 'UNAVAILABLE';
          return {
            candles: qData.candles,
            intervalMs: tfMs,
            provider: 'QUANTEX',
            providerLabel: 'QUANTEX LIVE',
            providerMismatch: mismatch,
            providerMismatchNote: mismatch
              ? `Verified via QUANTEX LIVE historical buffer (originated on ${providerBadgeFromSource(originalProvider)}).`
              : undefined,
          };
        }
      } catch (err) {
        hadTransientError = true;
        lastErrorMessage = err instanceof Error ? err.message : 'QUANTEX historical fetch error';
      }
    }
    return null;
  };

  const tryBinance = async (): Promise<HistoricalOutcomeLookupResult | null> => {
    if (!isCrypto) return null;
    // Prefer 1-minute Binance Spot klines around exact expiry for minute-accurate exit prices, fallback to signal TF
    for (const checkTf of (timeframe === '1min' ? ['1min'] : ['1min', timeframe]) as AllowedTimeframe[]) {
      try {
        const tfMs = timeframeToMs(checkTf);
        const kData = await fetchBinanceKlines(normalized, checkTf, {
          limit: 60,
          startTimeMs: expiresMs - Math.max(tfMs * 4, 4 * 60_000),
          endTimeMs: expiresMs + Math.max(tfMs * 2, 3 * 60_000),
          bypassCache: true,
          requireFresh: false,
        });
        if (kData.candles.length > 0 && candlesCoverExpiryWindow(kData.candles, tfMs, expiresMs)) {
          const mismatch = originalProvider !== 'BINANCE' && originalProvider !== 'UNAVAILABLE';
          return {
            candles: kData.candles,
            intervalMs: tfMs,
            provider: 'BINANCE',
            providerLabel: 'BINANCE SPOT',
            providerMismatch: mismatch,
            providerMismatchNote: mismatch
              ? `Originating provider (${providerBadgeFromSource(originalProvider)}) lacked historical expiry coverage; verified via BINANCE SPOT klines.`
              : undefined,
          };
        }
      } catch (err) {
        hadTransientError = true;
        lastErrorMessage = err instanceof Error ? err.message : 'Binance historical fetch error';
      }
    }
    return null;
  };

  const tryTwelveData = async (): Promise<HistoricalOutcomeLookupResult | null> => {
    const tdHealth = getKeyHealthSnapshot();
    const anyConfigured =
      tdHealth.key1.configured ||
      tdHealth.key2.configured ||
      tdHealth.key3.configured ||
      tdHealth.key4.configured ||
      tdHealth.key5.configured;
    if (!anyConfigured) return null;

    // Query historical window on 1min for minute-accurate expiry exit price or signal timeframe directly
    for (const checkTf of (timeframe === '1min' ? ['1min'] : ['1min', timeframe]) as AllowedTimeframe[]) {
      try {
        const res = await fetchHistoricalTimeSeriesWindow(normalized, checkTf, startTimeMs, endTimeMs, 80);
        const checkIntervalMs = timeframeToMs(checkTf);
        if (res.candles.length > 0 && candlesCoverExpiryWindow(res.candles, checkIntervalMs, expiresMs)) {
          const mismatch = originalProvider !== 'TWELVE_DATA' && originalProvider !== 'UNAVAILABLE';
          return {
            candles: res.candles,
            intervalMs: checkIntervalMs,
            provider: 'TWELVE_DATA',
            providerLabel: 'TWELVE DATA FALLBACK',
            providerMismatch: mismatch,
            providerMismatchNote: mismatch
              ? `Originating provider (${providerBadgeFromSource(originalProvider)}) lacked historical expiry coverage; verified via TWELVE DATA historical series.`
              : undefined,
          };
        }
      } catch (err) {
        hadTransientError = true;
        lastErrorMessage = err instanceof Error ? err.message : 'Twelve Data historical window error';
      }
    }

    try {
      const latestSeries = await fetchRealTimeSeries(normalized, timeframe, 240, {bypassCache: true});
      const seriesIntervalMs = timeframeToMs(timeframe);
      if (latestSeries.candles.length > 0 && candlesCoverExpiryWindow(latestSeries.candles, seriesIntervalMs, expiresMs)) {
        const mismatch = originalProvider !== 'TWELVE_DATA' && originalProvider !== 'UNAVAILABLE';
        return {
          candles: latestSeries.candles,
          intervalMs: seriesIntervalMs,
          provider: 'TWELVE_DATA',
          providerLabel: 'TWELVE DATA FALLBACK',
          providerMismatch: mismatch,
          providerMismatchNote: mismatch
            ? `Originating provider (${providerBadgeFromSource(originalProvider)}) lacked historical expiry coverage; verified via TWELVE DATA historical series.`
            : undefined,
        };
      }
    } catch (err) {
      hadTransientError = true;
      lastErrorMessage = err instanceof Error ? err.message : 'Twelve Data latest series error';
    }

    return null;
  };

  // Strict Deriv Synthetic isolation: verify outcome strictly via Deriv public WebSocket ticks_history
  if (originalProvider === 'DERIV' || isDerivSyntheticSymbol(symbol)) {
    const derivSym = normalizeDerivSymbol(symbol) || symbol.trim();
    for (const checkTf of (timeframe === '1min' ? ['1min'] : ['1min', timeframe]) as AllowedTimeframe[]) {
      try {
        const tfMs = timeframeToMs(checkTf);
        const winStart = expiresMs - Math.max(tfMs * 4, 4 * 60_000);
        const winEnd = expiresMs + Math.max(tfMs * 2, 3 * 60_000);
        const derivCandles = await fetchDerivHistoricalWindow(derivSym, checkTf, winStart, winEnd);
        if (derivCandles.length > 0 && candlesCoverExpiryWindow(derivCandles, tfMs, expiresMs)) {
          return {
            result: {
              candles: derivCandles,
              intervalMs: tfMs,
              provider: 'DERIV',
              providerLabel: 'DERIV SYNTHETIC 24/7',
              providerMismatch: false,
            },
            transientError: false,
          };
        }
      } catch (err) {
        hadTransientError = true;
        lastErrorMessage = err instanceof Error ? err.message : 'Deriv historical fetch error';
      }
    }
    try {
      const latestBatch = await fetchDerivCandles(derivSym, timeframe, 300, {bypassCache: true});
      const seriesMs = timeframeToMs(timeframe);
      if (latestBatch.candles.length > 0 && candlesCoverExpiryWindow(latestBatch.candles, seriesMs, expiresMs)) {
        return {
          result: {
            candles: latestBatch.candles,
            intervalMs: seriesMs,
            provider: 'DERIV',
            providerLabel: 'DERIV SYNTHETIC 24/7',
            providerMismatch: false,
          },
          transientError: false,
        };
      }
    } catch (err) {
      hadTransientError = true;
      lastErrorMessage = err instanceof Error ? err.message : 'Deriv latest series fetch error';
    }
    return {
      result: null,
      transientError: hadTransientError,
      errorMessage: lastErrorMessage || 'Deriv Synthetic historical expiry candle not yet settled.',
    };
  }

  // Strict OTC isolation: NEVER verify OTC signal outcomes using Real Market prices
  if (originalProvider === 'OTCHARTS' || isValidQuotexOtcSymbol(symbol)) {
    const rawOtcSymbol = symbol.trim();
    try {
      const otcRes = await fetchQuotexOtcCandles(rawOtcSymbol, timeframe, {
        limit: 300,
        bypassCache: false,
        requireFresh: false,
        allowClosed: true,
        minCandles: 5,
      });
      return {
        result: {
          candles: otcRes.candles,
          intervalMs: timeframeToMs(timeframe),
          provider: 'OTCHARTS',
          providerLabel: 'OTCHARTS QUOTEX OTC (REST)',
          providerMismatch: false,
        },
        transientError: false,
      };
    } catch (err) {
      const msg =
        err instanceof OtchartsError
          ? err.message
          : err instanceof Error
          ? err.message
          : 'OTCharts Quotex historical lookup unavailable.';
      const isTransient = err instanceof OtchartsError && (err.statusCode >= 500 || err.statusCode === 429);
      return {
        result: null,
        transientError: isTransient,
        errorMessage: `OTC verification isolated to OTCharts (venue=quotex): ${msg}`,
      };
    }
  }

  // Strictly prioritize originating provider first; only fall back when originating provider lacks historical expiry bar coverage
  if (originalProvider === 'BINANCE') {
    const bRes = await tryBinance();
    if (bRes) return {result: bRes, transientError: false};
    const qFallback = await tryQuantex();
    if (qFallback && candlesCoverExpiryWindow(qFallback.candles, qFallback.intervalMs, expiresMs)) {
      return {result: qFallback, transientError: false};
    }
    const tdFallback = await tryTwelveData();
    if (tdFallback) return {result: tdFallback, transientError: false};
    return {result: null, transientError: hadTransientError, errorMessage: lastErrorMessage};
  }

  if (originalProvider === 'QUANTEX') {
    const qRes = await tryQuantex();
    if (qRes && candlesCoverExpiryWindow(qRes.candles, qRes.intervalMs, expiresMs)) {
      return {result: qRes, transientError: false};
    }
    const bFallback = isCrypto ? await tryBinance() : null;
    if (bFallback) return {result: bFallback, transientError: false};
    const tdFallback = await tryTwelveData();
    if (tdFallback) return {result: tdFallback, transientError: false};
    return {
      result: null,
      transientError: hadTransientError,
      errorMessage:
        lastErrorMessage ||
        'Expiry candle lies outside Quantex recent 240-bar window and historical fallback series was unavailable.',
    };
  }

  if (originalProvider === 'TWELVE_DATA') {
    const tdRes = await tryTwelveData();
    if (tdRes) return {result: tdRes, transientError: false};
    const bFallback = isCrypto ? await tryBinance() : null;
    if (bFallback) return {result: bFallback, transientError: false};
    const qFallback = await tryQuantex();
    if (qFallback && candlesCoverExpiryWindow(qFallback.candles, qFallback.intervalMs, expiresMs)) {
      return {result: qFallback, transientError: false};
    }
    return {result: null, transientError: hadTransientError, errorMessage: lastErrorMessage};
  }

  // Fallback priority order when original provider was unknown/unavailable (Real Market only)
  const qRes = await tryQuantex();
  if (qRes && candlesCoverExpiryWindow(qRes.candles, qRes.intervalMs, expiresMs)) {
    return {result: qRes, transientError: false};
  }
  const bRes = isCrypto ? await tryBinance() : null;
  if (bRes) return {result: bRes, transientError: false};
  const tdRes = await tryTwelveData();
  return {
    result: tdRes,
    transientError: tdRes ? false : hadTransientError,
    errorMessage: lastErrorMessage,
  };
}

export async function fetchSingleLivePrice(symbol: string): Promise<{
  price: number;
  fetchedAt: string;
  dataSource: Exclude<DataSourceProvider, 'UNAVAILABLE'>;
} | null> {
  if (!isSupportedMarketSymbol(symbol)) return null;

  const derivSymbol = normalizeDerivSymbol(symbol);
  if (derivSymbol) {
    try {
      const q = await fetchDerivQuote(derivSymbol);
      return {
        price: q.price,
        fetchedAt: q.timestamp,
        dataSource: 'DERIV',
      };
    } catch {
      return null;
    }
  }

  if (getQuantexStatusSummary().configured) {
    try {
      const qQuotes = await fetchQuantexLiveQuotes([symbol]);
      if (qQuotes[0]) {
        return {
          price: qQuotes[0].price,
          fetchedAt: qQuotes[0].datetime,
          dataSource: 'QUANTEX',
        };
      }
    } catch {
      // Fallback cleanly
    }
  }

  if (isBinanceSupportedCryptoSymbol(symbol)) {
    try {
      const bPrice = await fetchBinanceLivePrice(symbol, true);
      return {
        price: bPrice.price,
        fetchedAt: bPrice.fetchedAt,
        dataSource: 'BINANCE',
      };
    } catch {
      // Fallback to Twelve Data
    }
  }

  try {
    const td = await fetchRealPrice(symbol, true);
    return {
      price: td.price,
      fetchedAt: td.fetchedAt,
      dataSource: 'TWELVE_DATA',
    };
  } catch {
    return null;
  }
}

export async function fetchUnifiedLiveQuotes(symbols: string[]) {
  const clean = symbols
    .map((s) => normalizeDerivSymbol(s) || s.trim().toUpperCase())
    .filter((s) => isSupportedMarketSymbol(s))
    .slice(0, 8);

  const derivSymbols = clean.filter((s) => isDerivSyntheticSymbol(s));
  const realSymbols = clean.filter((s) => !isDerivSyntheticSymbol(s));

  const dResults = new Map<string, Awaited<ReturnType<typeof fetchDerivQuote>>>();
  if (derivSymbols.length > 0) {
    await Promise.all(
      derivSymbols.map(async (sym) => {
        try {
          const dq = await fetchDerivQuote(sym);
          dResults.set(sym, dq);
        } catch {
          // Recorded missing below
        }
      }),
    );
  }

  const qResults = new Map<
    string,
    {price: number; open: number; high: number; low: number; datetime: string}
  >();

  if (getQuantexStatusSummary().configured && realSymbols.length > 0) {
    try {
      const list = await fetchQuantexLiveQuotes(realSymbols);
      for (const item of list) {
        qResults.set(item.symbol, item);
      }
    } catch {
      // Fall back to Binance / Twelve Data per missing symbol
    }
  }

  const missingForBinance = realSymbols.filter((sym) => !qResults.has(sym) && isBinanceSupportedCryptoSymbol(sym));
  const bResults = new Map<
    string,
    {price: number; open: number; high: number; low: number; datetime: string}
  >();

  if (missingForBinance.length > 0) {
    try {
      const list = await fetchBinanceLiveQuotes(missingForBinance);
      for (const item of list) {
        bResults.set(item.symbol, item);
      }
    } catch {
      // Fall back to Twelve Data per missing symbol
    }
  }

  const out: Array<{symbol: string; quote: unknown | null; error?: string}> = [];
  let fatalCode: string | null = null;
  let fatalMessage: string | null = null;

  for (const sym of clean) {
    if (isDerivSyntheticSymbol(sym)) {
      const dMatch = dResults.get(sym);
      if (dMatch) {
        out.push({
          symbol: sym,
          quote: {
            symbol: dMatch.symbol,
            name: dMatch.name,
            price: dMatch.price,
            open: dMatch.open,
            high: dMatch.high,
            low: dMatch.low,
            previousClose: dMatch.previousClose,
            change: dMatch.change,
            percentChange: dMatch.changePct,
            isMarketOpen: true,
            datetime: dMatch.timestamp,
            exchange: 'DERIV SYNTHETIC 24/7',
            sourceBadge: 'DERIV SYNTHETIC 24/7',
          },
        });
      } else {
        fatalMessage = USER_DATA_UNAVAILABLE_MESSAGE;
        out.push({symbol: sym, quote: null, error: USER_DATA_UNAVAILABLE_MESSAGE});
      }
      continue;
    }

    const qMatch = qResults.get(sym);
    if (qMatch) {
      const change = qMatch.price - qMatch.open;
      const pct = qMatch.open > 0 ? (change / qMatch.open) * 100 : 0;
      out.push({
        symbol: sym,
        quote: {
          symbol: sym,
          name: sym,
          price: qMatch.price,
          open: qMatch.open,
          high: qMatch.high,
          low: qMatch.low,
          previousClose: qMatch.open,
          change,
          percentChange: pct,
          isMarketOpen: true,
          datetime: qMatch.datetime,
          exchange: 'QUOTEX LIVE',
          sourceBadge: 'QUANTEX LIVE',
        },
      });
      continue;
    }

    const bMatch = bResults.get(sym);
    if (bMatch) {
      const change = bMatch.price - bMatch.open;
      const pct = bMatch.open > 0 ? (change / bMatch.open) * 100 : 0;
      out.push({
        symbol: sym,
        quote: {
          symbol: sym,
          name: sym,
          price: bMatch.price,
          open: bMatch.open,
          high: bMatch.high,
          low: bMatch.low,
          previousClose: bMatch.open,
          change,
          percentChange: pct,
          isMarketOpen: true,
          datetime: bMatch.datetime,
          exchange: 'BINANCE SPOT',
          sourceBadge: 'BINANCE SPOT',
        },
      });
      continue;
    }

    try {
      const tdQuote = await fetchRealQuote(sym);
      out.push({
        symbol: sym,
        quote: {
          ...tdQuote,
          sourceBadge: 'TWELVE DATA FALLBACK',
        },
      });
    } catch (err) {
      const internalMsg = err instanceof Error ? err.message : 'Quote unavailable';
      console.warn(`[MarketRouter] Quote unavailable for ${sym}: ${internalMsg}`);
      fatalMessage = USER_DATA_UNAVAILABLE_MESSAGE;
      out.push({symbol: sym, quote: null, error: USER_DATA_UNAVAILABLE_MESSAGE});
    }
  }

  return {
    quotes: out,
    providerError: out.every((o) => !o.quote) ? fatalMessage || USER_DATA_UNAVAILABLE_MESSAGE : null,
    providerCode: fatalCode,
    fetchedAt: new Date().toISOString(),
  };
}

async function promiseWithTimeout<T>(promise: Promise<T>, ms: number, fallbackVal: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallbackVal), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function getUnifiedMarketStatus() {
  const defaultQ = {
    configured: false,
    connected: false,
    keysConfigured: 0,
    healthySlots: [] as any[],
    key1: {configured: false, status: 'UNCONFIGURED' as const, requestsLastMinute: 0},
    key2: {configured: false, status: 'UNCONFIGURED' as const, requestsLastMinute: 0},
    detectedEnvVars: [],
  };
  const defaultBinance = {
    configured: false,
    connected: false,
    status: 'KEY_MISSING' as const,
    provider: 'BINANCE SPOT' as const,
    healthySlots: [] as any[],
    keysConfigured: 0,
    keys: {key1: {configured: false, status: 'UNCONFIGURED' as const, requestsLastMinute: 0}},
    detectedEnvVars: [],
  };
  const defaultTd = {
    configured: false,
    connected: false,
    status: 'KEY_MISSING' as const,
    provider: 'TWELVE DATA' as const,
    healthySlots: [] as any[],
    keysConfigured: 0,
    keys: {
      key1: {configured: false, status: 'UNCONFIGURED' as const, requestsLastMinute: 0},
      key2: {configured: false, status: 'UNCONFIGURED' as const, requestsLastMinute: 0},
      key3: {configured: false, status: 'UNCONFIGURED' as const, requestsLastMinute: 0},
      key4: {configured: false, status: 'UNCONFIGURED' as const, requestsLastMinute: 0},
      key5: {configured: false, status: 'UNCONFIGURED' as const, requestsLastMinute: 0},
    },
    detectedEnvVars: [],
  };
  const defaultDeriv = {
    configured: true,
    connected: false,
    endpoint: 'wss://api.derivws.com/trading/v1/options/ws/public',
    activeSymbolsCount: 0,
    latencyMs: null as number | null,
    checkedAt: new Date().toISOString(),
    error: 'Deriv status check timed out.',
  };

  const defaultOpenAi = {
    configured: isOpenAiConfigured(),
    connected: false,
    status: isOpenAiConfigured() ? ('UNAVAILABLE' as const) : ('KEY_MISSING' as const),
    message: isOpenAiConfigured()
      ? 'ChatGPT API check timed out.'
      : 'OPENAI_API_KEY is not configured in Settings > Secrets.',
    envVarName: null,
    checkedAt: new Date().toISOString(),
  };
  const defaultOtcharts = {
    configured: false,
    connected: false,
    venue: 'quotex' as const,
    status: 'KEY_MISSING' as const,
    message: 'OTCHARTS status check timed out.',
  };

  const [qProbe, binanceStatus, tdStatus, openaiProbe, otchartsStatus, derivStatus] = await Promise.all([
    promiseWithTimeout(probeQuantexKeys(), 7_500, defaultQ as any),
    promiseWithTimeout(getBinanceConnectionStatus(), 4_500, defaultBinance as any),
    promiseWithTimeout(getMarketConnectionStatus(), 4_500, defaultTd as any),
    promiseWithTimeout(probeOpenAiConnection(false), 4_500, defaultOpenAi as any),
    promiseWithTimeout(getOtchartsConnectionStatus(false), 4_500, defaultOtcharts as any),
    promiseWithTimeout(getDerivConnectionStatus(false), 4_500, defaultDeriv as any),
  ]);
  const qAfter = getQuantexStatusSummary();

  const quantexConnected = qProbe.connected;
  const livePairsCount = qProbe.livePairsCount;
  const connected = quantexConnected || binanceStatus.connected || tdStatus.connected || Boolean(derivStatus?.connected);
  const primarySource: DataSourceBadge = quantexConnected
    ? 'QUANTEX LIVE'
    : tdStatus.connected
    ? 'TWELVE DATA FALLBACK'
    : binanceStatus.connected
    ? 'BINANCE SPOT'
    : derivStatus?.connected
    ? 'DERIV SYNTHETIC 24/7'
    : 'DATA UNAVAILABLE';

  const status: 'CONNECTED' | 'KEY_MISSING' | 'RATE_LIMITED' | 'ERROR' = connected
    ? 'CONNECTED'
    : !qProbe.configured && !tdStatus.configured && !binanceStatus.connected && !derivStatus?.connected
    ? 'KEY_MISSING'
    : tdStatus.status;

  const derivLabel = derivStatus?.connected ? ` + Deriv Synthetic 24/7 (${derivStatus.activeSymbolsCount} indices)` : '';

  return {
    configured: qProbe.configured || binanceStatus.configured || tdStatus.configured || Boolean(derivStatus?.configured),
    connected,
    provider: primarySource,
    primarySource,
    status,
    message: quantexConnected
      ? `QUANTEX LIVE active (${livePairsCount ?? 0} pairs, ${qProbe.healthySlots.length}/${qProbe.keysConfigured} key(s)) + Binance Spot + Twelve Data${derivLabel} ready.`
      : binanceStatus.connected && tdStatus.connected
      ? `BINANCE SPOT (Crypto) & ${tdStatus.provider}${derivLabel} active.`
      : binanceStatus.connected
      ? `BINANCE SPOT live for crypto pairs${derivLabel}.`
      : tdStatus.connected
      ? `TWELVE DATA FALLBACK active (${tdStatus.provider})${derivLabel}.`
      : derivStatus?.connected
      ? `DERIV SYNTHETIC 24/7 Public WebSocket active (${derivStatus.activeSymbolsCount} indices, latency ${derivStatus.latencyMs ?? 0}ms).`
      : USER_DATA_UNAVAILABLE_MESSAGE,
    detectedSecretNames: {
      quantex: qProbe.detectedEnvVars,
      twelveData: tdStatus.detectedEnvVars,
      gemini: getDetectedGeminiEnvVarNames(),
      openai: getDetectedOpenAiEnvVarNames(),
      otcharts: getDetectedOtchartsEnvVarNames(),
      otherCredentialEnvNames: Object.keys(process.env)
        .filter((name) => {
          if (!/(key|token|secret|api|quotex|quantex|twelve|gemini|openai|otcharts)/i.test(name)) return false;
          if (/^(npm_|ssh_|gpg_|dbus_|xdg_)/i.test(name)) return false;
          const val = (process.env[name] || '').trim();
          return Boolean(val && val !== 'undefined' && val !== 'null');
        })
        .sort(),
    },
    openaiConfigured: openaiProbe?.configured ?? isOpenAiConfigured(),
    openaiModelConfigured: (process.env.OPENAI_MODEL || '').trim().replace(/^['"`]+|['"`]+$/g, '') || undefined,
    openai: openaiProbe,
    quantex: {
      configured: qAfter.configured,
      connected: quantexConnected,
      keysConfigured: qAfter.keysConfigured,
      status: quantexConnected ? 'LIVE_READY' : qAfter.status,
      lastError: qAfter.lastError,
      livePairsCount,
      key1: qProbe.key1,
      key2: qProbe.key2,
      serverStatus: qProbe.serverStatus,
    },
    binance: binanceStatus,
    otcharts: otchartsStatus,
    deriv: derivStatus,
    keys: tdStatus.keys,
  };
}
