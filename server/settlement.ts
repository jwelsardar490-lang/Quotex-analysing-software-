import {getMarketLogoMeta} from '../shared/marketLogos.ts';
import {
  fetchHistoricalCandlesForOutcome,
  providerBadgeFromSource,
  type HistoricalOutcomeLookupResponse,
} from './marketRouter.ts';
import {fetchQuantexSignalHistory, type QuantexHistoryEntry} from './quantex.ts';
import {readStore, updateSignalRecord} from './store.ts';
import {isAllowedTimeframe, timeframeToMs, type AllowedTimeframe} from './twelveData.ts';
import {formatToBDT} from './signalEngine.ts';
import type {
  Candle,
  DataSourceBadge,
  DataSourceProvider,
  GeneratedSignalRecord,
  SignalOutcome,
  SignalResultType,
  SignalVerificationStatus,
} from './types.ts';

export interface SignalHistoryStats {
  totalSignals: number;
  directWins: number;
  mtgWins: number;
  totalWins: number;
  losses: number;
  drawsCount: number;
  pendingCount: number;
  unverifiedCount: number;
  noDataCount: number;
  settledCount: number;
  winRate: number | null;
}

export function resolveSignalResultType(signal: GeneratedSignalRecord): SignalResultType {
  if (signal.direction === 'NO TRADE' || !Number.isFinite(signal.entryPrice) || signal.entryPrice <= 0) {
    return 'NO_DATA';
  }
  if (
    signal.resultType === 'DIRECT_WIN' ||
    signal.resultType === 'MTG_WIN' ||
    signal.resultType === 'LOSS' ||
    signal.resultType === 'DRAW' ||
    signal.resultType === 'UNVERIFIED'
  ) {
    return signal.resultType;
  }
  if (signal.outcome === 'WIN') return 'DIRECT_WIN';
  if (signal.outcome === 'LOSS') return 'LOSS';
  if (signal.outcome === 'DRAW' || signal.outcome === 'NEUTRAL') return 'DRAW';
  if (signal.outcome === 'UNVERIFIED') return 'UNVERIFIED';
  return 'PENDING';
}

export function isSignalSettled(signal: GeneratedSignalRecord): boolean {
  const rt = resolveSignalResultType(signal);
  return rt !== 'PENDING';
}

export function normalizeSignalRecordForDisplay(signal: GeneratedSignalRecord): GeneratedSignalRecord {
  const resultType = resolveSignalResultType(signal);
  const outcome: SignalOutcome =
    resultType === 'DIRECT_WIN' || resultType === 'MTG_WIN'
      ? 'WIN'
      : resultType === 'LOSS'
      ? 'LOSS'
      : resultType === 'DRAW'
      ? 'DRAW'
      : resultType === 'UNVERIFIED'
      ? 'UNVERIFIED'
      : resultType === 'NO_DATA'
      ? 'NO DATA'
      : 'PENDING';

  const verificationStatus: SignalVerificationStatus =
    resultType === 'DIRECT_WIN' || resultType === 'MTG_WIN' || resultType === 'LOSS' || resultType === 'DRAW'
      ? 'PROVIDER_VERIFIED'
      : resultType === 'UNVERIFIED'
      ? 'UNVERIFIED'
      : resultType === 'NO_DATA'
      ? 'NO_DATA'
      : 'PENDING';

  const rawLabel = (signal.verificationLabel || '').trim();
  const staleDataUnavailLabel =
    resultType !== 'NO_DATA' && /^data unavailable$/i.test(rawLabel);
  const stalePendingLabel =
    verificationStatus !== 'PENDING' && /^pending expiry$/i.test(rawLabel);
  const verificationLabel =
    (!staleDataUnavailLabel && !stalePendingLabel && rawLabel) ||
    (verificationStatus === 'PROVIDER_VERIFIED'
      ? 'PROVIDER-BASED VERIFICATION'
      : verificationStatus === 'UNVERIFIED'
      ? 'UNVERIFIED (NO EXPIRY PRICE)'
      : verificationStatus === 'NO_DATA'
      ? 'DATA UNAVAILABLE'
      : 'PENDING EXPIRY');

  const normalizedSignalStatus =
    (signal.direction === 'CALL' || signal.direction === 'PUT') &&
    Number.isFinite(signal.entryPrice) &&
    signal.entryPrice > 0 &&
    signal.signalStatus === 'NO SETUP CONFIRMED'
      ? 'VERIFIED LIVE DATA'
      : signal.signalStatus;

  const shortProvider =
    signal.dataSource === 'QUANTEX'
      ? 'QUANTEX'
      : signal.dataSource === 'BINANCE'
      ? 'Binance Spot'
      : signal.dataSource === 'TWELVE_DATA'
      ? 'Twelve Data'
      : signal.dataSource === 'DERIV'
      ? 'Deriv Synthetic'
      : signal.dataSource === 'OTCHARTS'
      ? 'OTCharts Quotex OTC'
      : null;

  const inferredMarketType =
    signal.marketType ??
    (signal.dataSource === 'OTCHARTS' || signal.venue === 'QUOTEX_OTC' ? 'OTC' : 'REAL');
  const inferredVenue =
    signal.venue ??
    (inferredMarketType === 'OTC'
      ? 'QUOTEX_OTC'
      : signal.dataSource === 'DERIV'
      ? 'DERIV_SYNTHETIC'
      : 'REAL_MARKET');

  const analysisSource =
    signal.analysisSource ||
    (signal.dataSource === 'UNAVAILABLE' || !shortProvider
      ? 'No Live Data'
      : signal.geminiStatus === 'VERIFIED'
      ? `${shortProvider} + Gemini AI + Technical Engine`
      : `${shortProvider} + Technical Engine`);

  const entryTime =
    signal.entryTime ||
    signal.candleConfirmation?.candleOpenAt ||
    signal.createdAt;

  const entryMs = Date.parse(entryTime);
  const expiresMs = Date.parse(signal.expiresAt);
  const createdMs = Date.parse(signal.createdAt);
  const baseStartMs = Number.isFinite(entryMs) ? entryMs : createdMs;

  const expiryMs =
    signal.expiryDurationMs ??
    (Number.isFinite(expiresMs) && Number.isFinite(baseStartMs)
      ? Math.max(0, expiresMs - baseStartMs)
      : undefined);

  const exitPrice = signal.exitPrice ?? signal.verifiedPrice;
  const exitTimestamp = signal.exitTimestamp ?? signal.verifiedAt;
  const verificationProvider: DataSourceProvider | undefined =
    signal.verificationProvider ?? (exitPrice !== undefined ? signal.dataSource : undefined);
  const verificationProviderLabel: DataSourceBadge | undefined =
    signal.verificationProviderLabel ??
    (verificationProvider ? providerBadgeFromSource(verificationProvider) : undefined);

  const entryTimeBDT = signal.entryTimeBDT || formatToBDT(entryTime);
  const expiresAtBDT = signal.expiresAtBDT || formatToBDT(signal.expiresAt);

  return {
    ...signal,
    marketLogoId: signal.marketLogoId || getMarketLogoMeta(signal.symbol).logoId,
    marketType: inferredMarketType,
    venue: inferredVenue,
    entryTime,
    entryTimeBDT,
    expiresAtBDT,
    analysisSource,
    strategyLabel: signal.strategyLabel || signal.adaptiveConfidence?.selectedStrategyLabel,
    confirmationTimestamp: signal.confirmationTimestamp ?? signal.candleConfirmation?.confirmedAt ?? null,
    expiryDurationMs: expiryMs,
    exitPrice,
    exitTimestamp,
    verificationProvider,
    verificationProviderLabel,
    verificationStatus,
    verificationLabel,
    signalStatus: normalizedSignalStatus,
    outcome,
    resultType,
  };
}

export function computeSignalHistoryStats(signals: GeneratedSignalRecord[]): SignalHistoryStats {
  let directWins = 0;
  let mtgWins = 0;
  let losses = 0;
  let drawsCount = 0;
  let pendingCount = 0;
  let unverifiedCount = 0;
  let noDataCount = 0;

  for (const raw of signals) {
    const rt = resolveSignalResultType(raw);
    if (rt === 'DIRECT_WIN') directWins += 1;
    else if (rt === 'MTG_WIN') mtgWins += 1;
    else if (rt === 'LOSS') losses += 1;
    else if (rt === 'DRAW') drawsCount += 1;
    else if (rt === 'UNVERIFIED') unverifiedCount += 1;
    else if (rt === 'NO_DATA') noDataCount += 1;
    else pendingCount += 1;
  }

  const totalWins = directWins + mtgWins;
  // Verified Win Rate excludes PENDING, UNVERIFIED, NO_DATA, and equal-price DRAWs
  const settledCount = totalWins + losses;
  const winRate = settledCount > 0 ? Number(((totalWins / settledCount) * 100).toFixed(1)) : null;

  return {
    totalSignals: signals.length,
    directWins,
    mtgWins,
    totalWins,
    losses,
    drawsCount,
    pendingCount,
    unverifiedCount,
    noDataCount,
    settledCount,
    winRate,
  };
}

function parseCandleTimestampMs(datetime: string): number {
  const clean = datetime.trim();
  if (!clean) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return Date.parse(`${clean}T00:00:00Z`);
  }
  const iso = clean.includes('T') ? clean : clean.replace(' ', 'T');
  return Date.parse(iso.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
}

export function evaluateDirectionComparison(
  direction: 'CALL' | 'PUT',
  entryPrice: number,
  exitPrice: number,
): 'WIN' | 'LOSS' | 'DRAW' {
  if (direction === 'CALL') {
    if (exitPrice > entryPrice) return 'WIN';
    if (exitPrice < entryPrice) return 'LOSS';
    return 'DRAW';
  }
  if (exitPrice < entryPrice) return 'WIN';
  if (exitPrice > entryPrice) return 'LOSS';
  return 'DRAW';
}

/**
 * Evaluates an expired signal strictly against genuine historical OHLC candles at its exact expiry timestamp.
 * Uses CALL: exit > entry -> WIN, exit < entry -> LOSS, == -> DRAW
 *      PUT:  exit < entry -> WIN, exit > entry -> LOSS, == -> DRAW
 * Never uses candles that closed prior to expiry (-5s skew tolerance max) and never uses unclosed future candles.
 */
export function evaluateCandleSettlement(
  signal: GeneratedSignalRecord,
  candles: Candle[],
  candleIntervalMs: number,
  nowMs: number,
): {
  outcome: 'WIN' | 'LOSS' | 'DRAW';
  resultType: SignalResultType;
  exitPrice: number;
  exitTimestamp: string;
} | null {
  if (signal.direction !== 'CALL' && signal.direction !== 'PUT') return null;
  if (!Number.isFinite(signal.entryPrice) || signal.entryPrice <= 0) return null;

  const expiresMs = Date.parse(signal.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs < expiresMs) return null;

  const withTs = candles
    .map((c) => ({...c, ts: parseCandleTimestampMs(c.datetime)}))
    .filter((c) => Number.isFinite(c.ts))
    .sort((a, b) => a.ts - b.ts);

  if (withTs.length === 0) return null;

  // 1. Exact candle whose [open, close] window covers expiresMs: (openTs < expiresMs <= openTs + intervalMs)
  let expiryIdx = withTs.findIndex((c) => c.ts < expiresMs && expiresMs <= c.ts + candleIntervalMs);

  // 2. Boundary fallback when expiresMs equals exact open of a subsequent candle (prior candle closed at expiresMs)
  if (expiryIdx === -1) {
    const boundaryIdx = withTs.findIndex((c) => Math.abs(c.ts - expiresMs) <= 2_500);
    if (
      boundaryIdx > 0 &&
      Math.abs(withTs[boundaryIdx - 1].ts + candleIntervalMs - expiresMs) <= 5_000
    ) {
      expiryIdx = boundaryIdx - 1;
    } else if (boundaryIdx !== -1 && nowMs >= withTs[boundaryIdx].ts) {
      // Exact opening price at expiresMs (candle has already opened at expiresMs)
      const boundaryCandle = withTs[boundaryIdx];
      const evalBoundary = evaluateDirectionComparison(
        signal.direction,
        signal.entryPrice,
        boundaryCandle.open,
      );
      return {
        outcome: evalBoundary,
        resultType: evalBoundary === 'WIN' ? 'DIRECT_WIN' : evalBoundary === 'LOSS' ? 'LOSS' : 'DRAW',
        exitPrice: boundaryCandle.open,
        exitTimestamp: new Date(boundaryCandle.ts).toISOString(),
      };
    }
  }

  // 3. Tight near-expiry closed candle fallback: NEVER pick a bar that closed >5s BEFORE expiresMs
  if (expiryIdx === -1) {
    let bestIdx = -1;
    let bestDiff = Infinity;
    const maxForwardLagMs = Math.min(candleIntervalMs, 60_000);
    for (let i = 0; i < withTs.length; i++) {
      const closeTs = withTs[i].ts + candleIntervalMs;
      if (closeTs < expiresMs - 5_000) continue;
      if (closeTs > expiresMs + maxForwardLagMs) continue;
      const diff = Math.abs(closeTs - expiresMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    expiryIdx = bestIdx;
  }

  if (expiryIdx === -1) return null;

  const expiryCandle = withTs[expiryIdx];
  const expiryCandleCloseTs = expiryCandle.ts + candleIntervalMs;
  const expiryCandleClosed = nowMs >= expiryCandleCloseTs || expiryIdx < withTs.length - 1;
  if (!expiryCandleClosed) return null;

  const exitPrice = expiryCandle.close;
  const directOutcome = evaluateDirectionComparison(signal.direction, signal.entryPrice, exitPrice);

  if (directOutcome === 'WIN') {
    return {
      outcome: 'WIN',
      resultType: 'DIRECT_WIN',
      exitPrice,
      exitTimestamp: new Date(expiryCandleCloseTs).toISOString(),
    };
  }

  // Check Martingale step 1 (MTG 1) on the immediate subsequent candle
  const mtgIdx = expiryIdx + 1;
  if (mtgIdx < withTs.length) {
    const mtgCandle = withTs[mtgIdx];
    const mtgCandleCloseTs = mtgCandle.ts + candleIntervalMs;
    const mtgCandleClosed = nowMs >= mtgCandleCloseTs || mtgIdx < withTs.length - 1;
    if (mtgCandleClosed) {
      // In binary options Martingale 1: entry on next bar in original direction
      const mtgWon =
        signal.direction === 'CALL'
          ? mtgCandle.close > mtgCandle.open || mtgCandle.close > signal.entryPrice
          : mtgCandle.close < mtgCandle.open || mtgCandle.close < signal.entryPrice;

      if (mtgWon) {
        return {
          outcome: 'WIN',
          resultType: 'MTG_WIN',
          exitPrice: mtgCandle.close,
          exitTimestamp: new Date(mtgCandleCloseTs).toISOString(),
        };
      } else {
        return {
          outcome: 'LOSS',
          resultType: 'LOSS',
          exitPrice: mtgCandle.close,
          exitTimestamp: new Date(mtgCandleCloseTs).toISOString(),
        };
      }
    }
  }

  if (directOutcome === 'DRAW') {
    return {
      outcome: 'DRAW',
      resultType: 'DRAW',
      exitPrice,
      exitTimestamp: new Date(expiryCandleCloseTs).toISOString(),
    };
  }

  // If MTG interval has not elapsed yet, keep pending until MTG bar closes
  const mtgExpiryMs = expiresMs + candleIntervalMs;
  if (nowMs < mtgExpiryMs) {
    return null;
  }

  return {
    outcome: 'LOSS',
    resultType: 'LOSS',
    exitPrice,
    exitTimestamp: new Date(expiryCandleCloseTs).toISOString(),
  };
}

// Single-flight concurrency guards to eliminate duplicate verification writes
const activeSignalVerifications = new Map<
  string,
  Promise<{settled: boolean; signal: GeneratedSignalRecord; error?: string}>
>();
let activeBatchSweep: Promise<{
  settledCount: number;
  signals: GeneratedSignalRecord[];
  stats: SignalHistoryStats;
}> | null = null;

export type HistoricalCandleFetcher = (params: {
  symbol: string;
  timeframe: AllowedTimeframe;
  originalProvider: DataSourceProvider;
  expiresMs: number;
}) => Promise<HistoricalOutcomeLookupResponse>;

export async function settleExpiredSignal(
  rawSignal: GeneratedSignalRecord,
  options: {
    quantexHistory?: QuantexHistoryEntry[];
    markUnverifiedIfUnavailable?: boolean;
    allowRetryUnverified?: boolean;
    nowMs?: number;
    candleFetcher?: HistoricalCandleFetcher;
  } = {},
): Promise<{
  settled: boolean;
  signal: GeneratedSignalRecord;
  error?: string;
}> {
  const signal = normalizeSignalRecordForDisplay(rawSignal);
  const nowMs = options.nowMs ?? Date.now();
  const canRetryThis = (rec: GeneratedSignalRecord): boolean => {
    const rt = resolveSignalResultType(rec);
    return rt === 'PENDING' || (Boolean(options.allowRetryUnverified) && rt === 'UNVERIFIED');
  };

  // Never alter non-trade records or already-settled outcomes
  if (signal.direction === 'NO TRADE' || signal.entryPrice <= 0) {
    return {settled: false, signal};
  }
  if (!canRetryThis(signal)) {
    return {settled: false, signal};
  }

  const expiresMs = Date.parse(signal.expiresAt);
  if (!Number.isFinite(expiresMs) || nowMs < expiresMs) {
    return {settled: false, signal};
  }

  const existingJob = activeSignalVerifications.get(signal.id);
  if (existingJob) {
    return existingJob;
  }

  const fetchCandles = options.candleFetcher ?? fetchHistoricalCandlesForOutcome;

  const job = (async (): Promise<{settled: boolean; signal: GeneratedSignalRecord; error?: string}> => {
    const checkedAtIso = new Date(nowMs).toISOString();

    // 1. Check QUANTEX /v1/history authoritative outcome only when signal originated from QUANTEX with quantexSignalId
    if (signal.dataSource === 'QUANTEX' && signal.quantexSignalId && options.quantexHistory?.length) {
      const match = options.quantexHistory.find(
        (h) => h.signalId && h.signalId === signal.quantexSignalId && h.outcome !== 'PENDING',
      );
      if (match) {
        const finalOutcome: SignalOutcome = match.outcome === 'LOSS' ? 'LOSS' : 'WIN';
        const finalRt: SignalResultType =
          match.outcome === 'LOSS' ? 'LOSS' : match.outcome === 'MTG_WIN' ? 'MTG_WIN' : 'DIRECT_WIN';
        const exitPrice = match.closePrice ?? match.mtgPrice;
        const exitTs = match.verifiedAt || checkedAtIso;

        const updated = updateSignalRecord(signal.id, (prev) => {
          if (!canRetryThis(prev)) return prev;
          return normalizeSignalRecordForDisplay({
            ...prev,
            outcome: finalOutcome,
            resultType: finalRt,
            exitPrice,
            exitTimestamp: exitTs,
            verifiedPrice: exitPrice ?? prev.verifiedPrice,
            mtgPrice: match.mtgPrice ?? prev.mtgPrice,
            verifiedAt: exitTs,
            outcomeCheckedAt: checkedAtIso,
            verificationAttempts: (prev.verificationAttempts ?? 0) + 1,
            verificationProvider: 'QUANTEX',
            verificationProviderLabel: 'QUANTEX LIVE',
            verificationStatus: 'PROVIDER_VERIFIED',
            verificationLabel: 'PROVIDER-BASED VERIFICATION',
            lastVerificationError: undefined,
            providerMismatch: false,
            settlementMethod: 'QUANTEX_CHECKER',
          });
        });
        return {settled: true, signal: updated ?? signal};
      }
    }

    // 2. Fetch real historical OHLC candles around the exact expiry timestamp strictly from the signal's original provider
    const tf: AllowedTimeframe = isAllowedTimeframe(signal.timeframe) ? signal.timeframe : '5min';
    const tfMs = timeframeToMs(tf);
    let transientFailure = false;
    let failureReason: string | undefined;

    try {
      const lookupResp = await fetchCandles({
        symbol: signal.otcSymbol || signal.symbol,
        timeframe: tf,
        originalProvider: signal.marketType === 'OTC' ? 'OTCHARTS' : signal.dataSource,
        expiresMs,
      });

      transientFailure = lookupResp.transientError;
      failureReason = lookupResp.errorMessage;
      const lookup = lookupResp.result;

      if (lookup && lookup.candles.length > 0) {
        const evaluated = evaluateCandleSettlement(signal, lookup.candles, lookup.intervalMs, nowMs);
        if (evaluated) {
          const method =
            lookup.provider === 'BINANCE'
              ? 'BINANCE_KLINES'
              : lookup.provider === 'QUANTEX'
              ? 'QUANTEX_CANDLES'
              : lookup.provider === 'DERIV'
              ? 'DERIV_CANDLES'
              : lookup.provider === 'OTCHARTS'
              ? 'OTCHARTS_REST_CANDLES'
              : 'TWELVE_DATA_CANDLES';

          const updated = updateSignalRecord(signal.id, (prev) => {
            if (!canRetryThis(prev)) return prev;
            return normalizeSignalRecordForDisplay({
              ...prev,
              outcome: evaluated.outcome,
              resultType: evaluated.resultType,
              exitPrice: evaluated.exitPrice,
              exitTimestamp: evaluated.exitTimestamp,
              verifiedPrice: evaluated.exitPrice,
              verifiedAt: evaluated.exitTimestamp,
              outcomeCheckedAt: checkedAtIso,
              verificationAttempts: (prev.verificationAttempts ?? 0) + 1,
              verificationProvider: lookup.provider,
              verificationProviderLabel: lookup.providerLabel,
              verificationStatus: 'PROVIDER_VERIFIED',
              verificationLabel: 'PROVIDER-BASED VERIFICATION',
              lastVerificationError: undefined,
              providerMismatch: lookup.providerMismatch,
              providerMismatchNote: lookup.providerMismatchNote,
              settlementMethod: method,
            });
          });
          return {settled: true, signal: updated ?? signal};
        }
      }
    } catch (err) {
      transientFailure = true;
      failureReason = err instanceof Error ? err.message : 'Historical provider network failure';
    }

    // 3. Respect waiting briefly if expiry candle just closed or transient network failure occurred (never falsely mark WIN/LOSS)
    const elapsedPastExpiryMs = nowMs - expiresMs;
    const prevAttempts = signal.verificationAttempts ?? 0;
    const nextAttempts = prevAttempts + 1;

    const graceExpired = transientFailure
      ? elapsedPastExpiryMs > Math.max(15 * 60_000, tfMs * 3) && nextAttempts >= 5
      : Boolean(options.markUnverifiedIfUnavailable && elapsedPastExpiryMs > 90_000) ||
        elapsedPastExpiryMs > Math.max(8 * 60_000, tfMs * 2) ||
        (elapsedPastExpiryMs > 3 * 60_000 && nextAttempts >= 4);

    if (graceExpired) {
      const updated = updateSignalRecord(signal.id, (prev) => {
        if (!canRetryThis(prev)) return prev;
        return normalizeSignalRecordForDisplay({
          ...prev,
          outcome: 'UNVERIFIED',
          resultType: 'UNVERIFIED',
          verificationStatus: 'UNVERIFIED',
          verificationLabel: 'UNVERIFIED (NO EXPIRY PRICE)',
          lastVerificationError:
            failureReason || 'Verified expiry candle price unavailable from original provider.',
          outcomeCheckedAt: checkedAtIso,
          verifiedAt: checkedAtIso,
          verificationAttempts: nextAttempts,
          settlementMethod: 'UNAVAILABLE',
        });
      });
      return {settled: true, signal: updated ?? signal};
    }

    const pendingErr =
      failureReason ||
      (elapsedPastExpiryMs < 75_000
        ? 'Waiting for the expiry candle to close cleanly before verifying final exit price.'
        : 'Historical expiry data temporarily unavailable; automatic re-check scheduled.');

    const tracked = updateSignalRecord(signal.id, (prev) => {
      if (!canRetryThis(prev)) return prev;
      return normalizeSignalRecordForDisplay({
        ...prev,
        outcomeCheckedAt: checkedAtIso,
        verificationAttempts: nextAttempts,
        lastVerificationError: pendingErr,
      });
    });

    return {
      settled: false,
      signal: tracked ?? signal,
      error: pendingErr,
    };
  })().finally(() => {
    activeSignalVerifications.delete(signal.id);
  });

  activeSignalVerifications.set(signal.id, job);
  return job;
}

export async function settleExpiredPendingSignals(
  options: {
    maxCheck?: number;
    budgetMs?: number;
    allowRetryUnverified?: boolean;
    candleFetcher?: HistoricalCandleFetcher;
    nowMs?: number;
  } = {},
): Promise<{
  settledCount: number;
  signals: GeneratedSignalRecord[];
  stats: SignalHistoryStats;
}> {
  if (activeBatchSweep && !options.candleFetcher && options.nowMs === undefined && !options.allowRetryUnverified) {
    return activeBatchSweep;
  }

  const run = (async () => {
    const maxCheck = options.maxCheck ?? 8;
    const budgetMs = options.budgetMs ?? 6000;
    const allowRetryUnverified = Boolean(options.allowRetryUnverified);
    const retryWindowMs = 24 * 60 * 60_000;
    const started = Date.now();

    const store = readStore();
    const nowMs = options.nowMs ?? Date.now();
    const candidates = store.signals
      .filter((s) => {
        const rt = resolveSignalResultType(s);
        const expMs = Date.parse(s.expiresAt);
        if (!Number.isFinite(expMs) || nowMs < expMs) return false;
        if (rt === 'PENDING') return true;
        if (allowRetryUnverified && rt === 'UNVERIFIED' && nowMs - expMs <= retryWindowMs) {
          return true;
        }
        return false;
      })
      // Check never-checked and least-recently checked expired signals first (PENDING before UNVERIFIED retries)
      .sort((a, b) => {
        const aPending = resolveSignalResultType(a) === 'PENDING' ? 0 : 1;
        const bPending = resolveSignalResultType(b) === 'PENDING' ? 0 : 1;
        if (aPending !== bPending) return aPending - bPending;
        const aChecked = a.outcomeCheckedAt ? Date.parse(a.outcomeCheckedAt) : 0;
        const bChecked = b.outcomeCheckedAt ? Date.parse(b.outcomeCheckedAt) : 0;
        return (Number.isFinite(aChecked) ? aChecked : 0) - (Number.isFinite(bChecked) ? bChecked : 0);
      });

    let settledCount = 0;
    if (candidates.length > 0 && maxCheck > 0) {
      let quantexHistory: QuantexHistoryEntry[] = [];
      if (candidates.some((c) => c.dataSource === 'QUANTEX' && Boolean(c.quantexSignalId))) {
        let histTimer: ReturnType<typeof setTimeout> | null = null;
        quantexHistory = await Promise.race([
          fetchQuantexSignalHistory(40).catch(() => [] as QuantexHistoryEntry[]),
          new Promise<QuantexHistoryEntry[]>((resolve) => {
            histTimer = setTimeout(() => resolve([]), 2_200);
          }),
        ]).finally(() => {
          if (histTimer) clearTimeout(histTimer);
        });
      }

      const batchList = candidates.slice(0, maxCheck);
      const concurrency = 3;
      for (let i = 0; i < batchList.length; i += concurrency) {
        if (Date.now() - started >= budgetMs) break;
        const slice = batchList.slice(i, i + concurrency);
        const results = await Promise.allSettled(
          slice.map((candidate) =>
            settleExpiredSignal(candidate, {
              quantexHistory,
              markUnverifiedIfUnavailable: false,
              allowRetryUnverified,
              nowMs: options.nowMs ?? Date.now(),
              candleFetcher: options.candleFetcher,
            }),
          ),
        );
        results.forEach((r, idx) => {
          if (r.status === 'fulfilled') {
            if (r.value.settled) settledCount += 1;
          } else {
            console.warn(
              `[OutcomeTracker] Failed candidate ${slice[idx]?.id} check:`,
              r.reason instanceof Error ? r.reason.message : r.reason,
            );
          }
        });
      }
    }

    const latestStore = readStore();
    const allNormalized = latestStore.signals.map(normalizeSignalRecordForDisplay);
    const stats = computeSignalHistoryStats(allNormalized);

    return {
      settledCount,
      signals: allNormalized,
      stats,
    };
  })().finally(() => {
    if (activeBatchSweep === run) {
      activeBatchSweep = null;
    }
  });

  if (!options.candleFetcher && options.nowMs === undefined && !options.allowRetryUnverified) {
    activeBatchSweep = run;
  }
  return run;
}
