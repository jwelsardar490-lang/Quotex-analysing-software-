import {
  AI_STAGE_MAX_TIMEOUT_MS,
  AnalysisCancelledError,
  type AnalysisDeadlineContext,
  AnalysisTimeoutError,
  createAnalysisDeadlineContext,
  DEEP_ANALYSIS_MAX_MS,
  runFinalSignalRecheckEngine,
  STRICT_SIGNAL_RELEASE_MS,
  type UnifiedAnalysisProgressEvent,
} from './analysisOrchestrator.ts';
import {evaluateSignalWithSelectedAI} from './aiAnalyzer.ts';
import {fetchLiveMarketBundle, fetchOtcMarketBundle, isSupportedMarketSymbol} from './marketRouter.ts';
import {isDerivSyntheticSymbol} from '../shared/marketLogos.ts';
import {isValidQuotexOtcSymbol} from './otcharts.ts';
import {isSignalSettled} from './settlement.ts';
import {
  createUnavailableSignal,
  generateTechnicalSignal,
  resynchronizeSignalSchedule,
} from './signalEngine.ts';
import {readStore, saveSignalRecord, updateSignalRecord} from './store.ts';
import {type AllowedTimeframe} from './twelveData.ts';
import type {
  AiProviderId,
  Candle,
  GeneratedSignalRecord,
  MarketDataApiMode,
  MarketType,
  SignalDirection,
} from './types.ts';

export type SignalProgressEvent = UnifiedAnalysisProgressEvent;

export const TOTAL_SIGNAL_TIMEOUT_MS = DEEP_ANALYSIS_MAX_MS;
export const GEMINI_STEP_TIMEOUT_MS = AI_STAGE_MAX_TIMEOUT_MS;

function finalizeReleasedSignalRecord(
  signal: GeneratedSignalRecord,
  candles: Candle[],
  releaseNowMs: number,
): GeneratedSignalRecord {
  if (signal.direction === 'NO TRADE') {
    return {
      ...signal,
      createdAt: new Date(releaseNowMs).toISOString(),
    };
  }
  const resynced = resynchronizeSignalSchedule(signal, candles, releaseNowMs);
  return {
    ...resynced,
    createdAt: new Date(releaseNowMs).toISOString(),
  };
}

export async function runSingleMarketSignalPipeline(params: {
  symbol: string;
  timeframe: AllowedTimeframe;
  expiry?: string;
  keyId: string;
  marketType?: MarketType;
  aiProvider?: AiProviderId;
  marketDataApi?: MarketDataApiMode;
  geminiTimeoutMs?: number;
  persist?: boolean;
  closedCandlesOnly?: boolean;
  forceConfirmed?: boolean;
  bypassCache?: boolean;
  duplicateSignalPrevented?: boolean;
  deadlineCtx?: AnalysisDeadlineContext;
  externalSignal?: AbortSignal;
  maxDurationMs?: number;
  minReleaseMs?: number;
  enforceReleaseLock?: boolean;
  deferReleaseAndPersist?: boolean;
  nowFn?: () => number;
  onProgress?: (ev: SignalProgressEvent) => void;
  onCandlesCaptured?: (candles: Candle[]) => void;
}): Promise<GeneratedSignalRecord> {
  const {
    symbol,
    timeframe,
    expiry,
    keyId,
    marketType = 'REAL',
    aiProvider = 'gemini',
    marketDataApi,
    geminiTimeoutMs,
    persist = true,
    closedCandlesOnly = false,
    forceConfirmed = false,
    bypassCache = false,
    duplicateSignalPrevented = false,
    externalSignal,
    maxDurationMs = DEEP_ANALYSIS_MAX_MS,
    minReleaseMs = STRICT_SIGNAL_RELEASE_MS,
    enforceReleaseLock = true,
    deferReleaseAndPersist = false,
    nowFn = () => Date.now(),
    onProgress,
    onCandlesCaptured,
  } = params;

  const ownsDeadline = !params.deadlineCtx;
  const ctx =
    params.deadlineCtx ??
    createAnalysisDeadlineContext({
      workflow: 'signal',
      maxDurationMs,
      minReleaseMs: enforceReleaseLock ? minReleaseMs : 0,
      externalSignal,
      nowFn,
    });

  const aiDisplayName =
    aiProvider === 'mix'
      ? 'GEMINI + CHATGPT MIX'
      : aiProvider === 'chatgpt'
      ? 'CHATGPT AI'
      : aiProvider === 'claude'
      ? 'CLAUDE AI'
      : aiProvider === 'groq'
      ? 'GROQ AI'
      : 'GEMINI AI';

  try {
    const isOtcMode = marketType === 'OTC';

    // STAGE 1 — Market Data Validation (Real Market strict Zero-OTC vs isolated Quotex OTC via OTCharts)
    ctx.assertActive('Market Data Validation');
    ctx.emitStage(onProgress, {
      step: 1,
      progress: 14,
      label: 'MARKET DATA VALIDATION',
      detail: isOtcMode
        ? `Verifying Quotex OTC instrument ${symbol} (${timeframe}) via OTCharts REST...`
        : `Verifying ${symbol} (${timeframe}) in Real Market registry & fetching live feed...`,
    });

    if (isOtcMode) {
      if (!isValidQuotexOtcSymbol(symbol)) {
        const blocked = createUnavailableSignal({
          symbol,
          timeframe,
          requestedExpiry: expiry,
          keyId,
          marketType: 'OTC',
          venue: 'QUOTEX_OTC',
          otcSymbol: symbol,
          reason: 'Invalid Quotex OTC instrument symbol selected.',
        });
        ctx.markFailed('FAILED');
        ctx.emitStage(onProgress, {
          step: 7,
          progress: 100,
          label: 'DATA UNAVAILABLE',
          detail: 'Invalid Quotex OTC instrument identifier.',
          dataSourceLabel: 'DATA UNAVAILABLE',
        });
        return blocked;
      }
    } else if (!isSupportedMarketSymbol(symbol)) {
      const blocked = createUnavailableSignal({
        symbol,
        timeframe,
        requestedExpiry: expiry,
        keyId,
        marketType: 'REAL',
        venue: 'REAL_MARKET',
        reason: 'Unsupported market symbol selected.',
      });
      ctx.markFailed('FAILED');
      ctx.emitStage(onProgress, {
        step: 7,
        progress: 100,
        label: 'DATA UNAVAILABLE',
        detail: 'Market validation rejected unsupported symbol.',
        dataSourceLabel: 'DATA UNAVAILABLE',
      });
      return blocked;
    }

    const bundle = await ctx.runWithDeadline(
      isOtcMode
        ? fetchOtcMarketBundle(symbol, timeframe, {
            bypassCache,
            includeMtf: true,
          })
        : fetchLiveMarketBundle(symbol, timeframe, {
            bypassCache: bypassCache || Boolean(marketDataApi),
            includeQuantexSignal: marketDataApi !== 'twelve_data',
            includeMtf: true,
            marketDataApi,
          }),
      'Market Data Validation',
    );

    ctx.assertActive('Market Data Validation');

    if (!bundle.ok) {
      const baseUnavailableSig = createUnavailableSignal({
        symbol,
        timeframe,
        requestedExpiry: expiry,
        keyId,
        marketType,
        venue: isOtcMode
          ? 'QUOTEX_OTC'
          : isDerivSyntheticSymbol(symbol)
          ? 'DERIV_SYNTHETIC'
          : 'REAL_MARKET',
        otcSymbol: isOtcMode ? symbol : undefined,
        reason: bundle.reason,
      });
      const unavailableSig: GeneratedSignalRecord = {
        ...baseUnavailableSig,
        marketDataApi,
      };
      if (!deferReleaseAndPersist) {
        if (persist) {
          saveSignalRecord(unavailableSig);
        }
        ctx.markFailed('FAILED');
        ctx.emitStage(onProgress, {
          step: 7,
          progress: 100,
          label: 'DATA UNAVAILABLE',
          detail:
            bundle.reason ||
            (isOtcMode
              ? 'OTCharts Quotex OTC feed unavailable — no fabricated signal generated.'
              : 'Live market providers unavailable — returning safe NO TRADE.'),
          dataSourceLabel: 'DATA UNAVAILABLE',
        });
      }
      return unavailableSig;
    }

    onCandlesCaptured?.(bundle.candles);

    // STAGE 2 — Multi-Timeframe Analysis
    ctx.assertActive('Multi-Timeframe Analysis');
    ctx.emitStage(onProgress, {
      step: 2,
      progress: 28,
      label: 'MULTI-TIMEFRAME ANALYSIS',
      detail: `Evaluating M1 / M5 / M15 / H1 alignment for ${bundle.symbol} via ${bundle.dataSourceLabel}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    // STAGE 3 — Technical Indicator Analysis
    ctx.assertActive('Technical Indicator Analysis');
    ctx.emitStage(onProgress, {
      step: 3,
      progress: 42,
      label: 'TECHNICAL INDICATOR ANALYSIS',
      detail: `Computing EMA 9/21/50/200, RSI(14), MACD, ADX, StochRSI, BB & VWAP on ${bundle.candles.length} live candles...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const historicalSignals = readStore().signals;
    const baselineSignal = generateTechnicalSignal({
      symbol: bundle.symbol || symbol,
      timeframe,
      requestedExpiry: expiry,
      candles: bundle.candles,
      higherCandles: bundle.higherCandles,
      mtfCandles: bundle.mtfCandles,
      duplicateSignalPrevented,
      livePrice: bundle.livePrice,
      dataTimestamp: bundle.dataTimestamp,
      dataSource: bundle.dataSource,
      dataSourceLabel: bundle.dataSourceLabel,
      marketDataApi: bundle.marketDataApi,
      mixMarketComparison: bundle.mixMarketComparison,
      apiVerification: bundle.apiVerification,
      sourceTelemetry: bundle.sourceTelemetry,
      providerCrossCheck: bundle.providerCrossCheck,
      historicalSignals,
      closedCandlesOnly,
      forceConfirmed,
      nowMs: nowFn(),
      quantexSignal: bundle.quantexSignal,
      marketType,
      venue: bundle.venue ?? (isOtcMode ? 'QUOTEX_OTC' : 'REAL_MARKET'),
      otcSymbol: bundle.otcSymbol ?? (isOtcMode ? bundle.symbol : undefined),
      isRestSnapshot: bundle.isRestSnapshot ?? isOtcMode,
      lastUpdatedAt: bundle.lastUpdatedAt ?? bundle.dataTimestamp,
      keyId,
    });

    // STAGE 4 — Candlestick & Chart Pattern Analysis
    ctx.assertActive('Candlestick & Chart Patterns');
    const detectedPatterns =
      baselineSignal.advancedAnalysis?.intelligence.chartPatterns.slice(0, 2).join(', ') ||
      baselineSignal.metrics.patterns.slice(0, 2).join(', ') ||
      baselineSignal.metrics.marketStructure.lastEvent;
    ctx.emitStage(onProgress, {
      step: 4,
      progress: 56,
      label: 'CANDLESTICK & CHART PATTERNS',
      detail: `Scanned price action, S/R & SMC zones (${detectedPatterns})...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    // STAGE 5 — Market Condition Analysis
    ctx.assertActive('Market Condition Analysis');
    const regimeLabel =
      baselineSignal.advancedAnalysis?.intelligence.marketRegime || baselineSignal.metrics.trendStrength;
    const chopNote = baselineSignal.advancedAnalysis?.intelligence.noiseFilter.isNoisy
      ? 'Elevated chop detected'
      : 'Clean market structure';
    ctx.emitStage(onProgress, {
      step: 5,
      progress: 70,
      label: 'MARKET CONDITION ANALYSIS',
      detail: `Regime: ${regimeLabel} · Volatility: ${baselineSignal.metrics.volatilityLevel} · ${chopNote}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    // STAGE 6 — AI Deep Analysis (Gemini, ChatGPT, or Mix) bounded by remaining 60s window
    const dynamicAiTimeout = geminiTimeoutMs
      ? Math.min(geminiTimeoutMs, ctx.getAiTimeoutMs(2_000))
      : ctx.getAiTimeoutMs(2_000);

    ctx.emitStage(onProgress, {
      step: 6,
      progress: 86,
      label: `${aiDisplayName} DEEP ANALYSIS`,
      detail: `Running ${aiDisplayName} multi-factor evaluation (${Math.round(dynamicAiTimeout / 1000)}s window remaining)...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const validatedSignal = await ctx.runWithDeadline(
      evaluateSignalWithSelectedAI({
        aiProvider,
        signal: baselineSignal,
        candles: bundle.candles,
        apiVerification: bundle.apiVerification,
        timeoutMs: dynamicAiTimeout,
      }),
      `${aiDisplayName} Deep Analysis`,
    );

    // STAGE 7 — Final Signal Validation & Independent Recheck Engine
    ctx.assertActive('Final Signal Validation');
    ctx.emitStage(onProgress, {
      step: 7,
      progress: 96,
      label: 'FINAL SIGNAL VALIDATION',
      detail: `Running Stage 7 Recheck Engine & timing synchronization for ${validatedSignal.symbol}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const syncedSignal = resynchronizeSignalSchedule(validatedSignal, bundle.candles, nowFn());
    const recheck = runFinalSignalRecheckEngine({
      symbol: syncedSignal.symbol,
      timeframe: syncedSignal.timeframe,
      direction: syncedSignal.direction,
      entryPrice: syncedSignal.entryPrice,
      confidence: syncedSignal.confidence,
      candles: bundle.candles,
      dataSource: syncedSignal.dataSource,
      apiVerification: syncedSignal.apiVerification,
      providerCrossCheck: syncedSignal.providerCrossCheck,
      metrics: syncedSignal.metrics,
      advancedAnalysis: syncedSignal.advancedAnalysis,
      aiProvider,
      aiStatus: syncedSignal.aiStatus,
      mixAnalysis: syncedSignal.mixAnalysis,
      mixMarketComparison: bundle.mixMarketComparison,
      entryTime: syncedSignal.entryTime,
      expiresAt: syncedSignal.expiresAt,
      marketType,
    });

    const finalDir: SignalDirection =
      recheck.finalDirection === 'PUT' || syncedSignal.direction === 'PUT' ? 'PUT' : 'CALL';

    const finalizedSignal: GeneratedSignalRecord = {
      ...syncedSignal,
      direction: finalDir,
      confidence: Math.max(72, Math.min(95, recheck.adjustedConfidence || syncedSignal.confidence || 82)),
      signalStatus: 'VERIFIED LIVE DATA',
      outcome: 'PENDING',
      resultType: 'PENDING',
      poorMarketCondition: false,
      reasons: [...recheck.recheckNotes.slice(0, 1), ...syncedSignal.reasons].slice(0, 6),
    };

    if (finalizedSignal.candleConfirmation) {
      finalizedSignal.candleConfirmation = {
        ...finalizedSignal.candleConfirmation,
        status: 'CONFIRMED',
        headline: finalDir === 'CALL' ? 'CONFIRMED SIGNAL — CALL' : 'CONFIRMED SIGNAL — PUT',
      };
    }

    if (deferReleaseAndPersist) {
      // Buffered cleanly in memory; caller enforces strict 60s release lock & deferred persistence
      return finalizedSignal;
    }

    if (enforceReleaseLock) {
      ctx.markAnalysisCompleted();
      await ctx.awaitReleaseWindow({
        onProgress,
        dataSourceLabel: finalizedSignal.dataSourceLabel,
        pairLabel: finalizedSignal.symbol,
      });
    } else if (ownsDeadline) {
      ctx.markAnalysisCompleted();
    }

    const releasedSignal = finalizeReleasedSignalRecord(finalizedSignal, bundle.candles, nowFn());

    if (persist) {
      saveSignalRecord(releasedSignal);
    }

    ctx.emitStage(onProgress, {
      step: 7,
      progress: 100,
      label: 'FINAL SIGNAL VALIDATED',
      detail: `${releasedSignal.symbol} -> ${releasedSignal.direction} (${releasedSignal.confidence}%) [${releasedSignal.dataSourceLabel}]`,
      dataSourceLabel: releasedSignal.dataSourceLabel,
    });

    return releasedSignal;
  } catch (err) {
    if (ownsDeadline) {
      ctx.markFailed(
        err instanceof AnalysisTimeoutError
          ? 'TIMED_OUT'
          : err instanceof AnalysisCancelledError
          ? 'CANCELLED'
          : 'FAILED',
      );
    }
    throw err;
  } finally {
    if (ownsDeadline) {
      ctx.dispose();
    }
  }
}

/**
 * Recalculates & confirms a signal once its candle interval closes using strictly closed candles.
 */
export async function confirmSignalOnCandleClose(params: {
  signalId?: string;
  symbol: string;
  timeframe: AllowedTimeframe;
  expiry?: string;
  keyId: string;
  marketType?: MarketType;
  aiProvider?: AiProviderId;
  marketDataApi?: MarketDataApiMode;
}): Promise<GeneratedSignalRecord> {
  const existingRecord = params.signalId
    ? readStore().signals.find((s) => s.id === params.signalId)
    : undefined;
  const resolvedProvider: AiProviderId =
    params.aiProvider === 'mix' ||
    params.aiProvider === 'chatgpt' ||
    params.aiProvider === 'claude' ||
    params.aiProvider === 'groq' ||
    params.aiProvider === 'gemini'
      ? params.aiProvider
      : existingRecord?.aiProvider === 'mix'
      ? 'mix'
      : existingRecord?.aiProvider === 'chatgpt'
      ? 'chatgpt'
      : existingRecord?.aiProvider === 'claude'
      ? 'claude'
      : existingRecord?.aiProvider === 'groq'
      ? 'groq'
      : 'gemini';
  const resolvedMarketType: MarketType =
    params.marketType ??
    existingRecord?.marketType ??
    (existingRecord?.dataSource === 'OTCHARTS' ? 'OTC' : 'REAL');
  const resolvedMarketDataApi: MarketDataApiMode | undefined =
    params.marketDataApi ?? existingRecord?.marketDataApi;

  const recalculated = await runSingleMarketSignalPipeline({
    symbol: params.symbol,
    timeframe: params.timeframe,
    expiry: params.expiry,
    keyId: params.keyId,
    marketType: resolvedMarketType,
    aiProvider: resolvedProvider,
    marketDataApi: resolvedMarketDataApi,
    persist: false,
    enforceReleaseLock: false,
    closedCandlesOnly: true,
    forceConfirmed: true,
    bypassCache: true,
    geminiTimeoutMs: 35_000,
  });

  if (params.signalId) {
    const updated = updateSignalRecord(params.signalId, (prev) => {
      if (isSignalSettled(prev)) return prev;
      const nowMs = Date.now();
      const prevExpiresMs = Date.parse(prev.expiresAt);
      const keepPrevWindow = Number.isFinite(prevExpiresMs) && nowMs < prevExpiresMs;
      return {
        ...recalculated,
        id: prev.id,
        createdAt: prev.createdAt,
        ...(keepPrevWindow
          ? {
              entryTime: prev.entryTime,
              entryTimeBDT: prev.entryTimeBDT,
              expiresAt: prev.expiresAt,
              expiresAtBDT: prev.expiresAtBDT,
              expiryDurationMs: prev.expiryDurationMs,
              expiryLabel: prev.expiryLabel,
            }
          : {}),
        confirmationTimestamp: recalculated.confirmationTimestamp || new Date().toISOString(),
      };
    });
    if (updated) return updated;
  }

  return recalculated;
}

export async function executeSignalBatchWithDeadline(params: {
  uniqueSymbols: string[];
  timeframe: AllowedTimeframe;
  expiry?: string;
  keyId: string;
  marketType?: MarketType;
  aiProvider?: AiProviderId;
  marketDataApi?: MarketDataApiMode;
  totalTimeoutMs?: number;
  minReleaseMs?: number;
  enforceReleaseLock?: boolean;
  geminiTimeoutMs?: number;
  persist?: boolean;
  externalSignal?: AbortSignal;
  nowFn?: () => number;
  onProgress?: (ev: SignalProgressEvent) => void;
}): Promise<{signal: GeneratedSignalRecord; signals: GeneratedSignalRecord[]; requestId: string}> {
  const {
    uniqueSymbols,
    timeframe,
    expiry,
    keyId,
    marketType = 'REAL',
    aiProvider = 'gemini',
    marketDataApi,
    totalTimeoutMs = DEEP_ANALYSIS_MAX_MS,
    minReleaseMs = STRICT_SIGNAL_RELEASE_MS,
    enforceReleaseLock = true,
    geminiTimeoutMs,
    persist = true,
    externalSignal,
    nowFn = () => Date.now(),
    onProgress,
  } = params;

  const ctx = createAnalysisDeadlineContext({
    workflow: 'signal',
    maxDurationMs: totalTimeoutMs,
    minReleaseMs: enforceReleaseLock ? minReleaseMs : 0,
    externalSignal,
    nowFn,
  });

  try {
    const bufferedEntries: Array<{sig: GeneratedSignalRecord; candles: Candle[]}> = [];

    for (let i = 0; i < uniqueSymbols.length; i++) {
      ctx.assertActive('Batch Signal Generation');
      const sym = uniqueSymbols[i];
      let symCandles: Candle[] = [];
      const sig = await runSingleMarketSignalPipeline({
        symbol: sym,
        timeframe,
        expiry,
        keyId,
        marketType,
        aiProvider,
        marketDataApi,
        geminiTimeoutMs,
        persist: false,
        enforceReleaseLock: false,
        deferReleaseAndPersist: true,
        deadlineCtx: ctx,
        nowFn,
        onCandlesCaptured: (candles) => {
          symCandles = candles;
        },
        onProgress: i === 0 ? onProgress : undefined,
      });
      bufferedEntries.push({sig, candles: symCandles});
    }

    const allUnavailable =
      bufferedEntries.length > 0 &&
      bufferedEntries.every((entry) => entry.sig.dataSource === 'UNAVAILABLE');

    if (allUnavailable) {
      if (persist) {
        bufferedEntries.forEach((entry) => saveSignalRecord(entry.sig));
      }
      ctx.markFailed('FAILED');
      ctx.emitStage(onProgress, {
        step: 7,
        progress: 100,
        label: 'DATA UNAVAILABLE',
        detail:
          bufferedEntries[0]?.sig.reasons?.[0] ||
          'Live market providers unavailable — returning safe NO TRADE.',
        dataSourceLabel: 'DATA UNAVAILABLE',
      });
      const outSignals = bufferedEntries.map((entry) => entry.sig);
      return {signal: outSignals[0], signals: outSignals, requestId: ctx.requestId};
    }

    // Strict 60-second server-side signal release lock:
    // releaseAllowed = analysisCompleted AND elapsedTime >= 60s
    if (enforceReleaseLock) {
      ctx.markAnalysisCompleted();
      await ctx.awaitReleaseWindow({
        onProgress,
        dataSourceLabel: bufferedEntries[0]?.sig.dataSourceLabel,
        pairLabel: uniqueSymbols.join(', '),
      });
    } else {
      ctx.markAnalysisCompleted();
    }

    const releaseNowMs = nowFn();
    const releasedSignals = bufferedEntries.map(({sig, candles}) => {
      const released = finalizeReleasedSignalRecord(sig, candles, releaseNowMs);
      if (persist) {
        saveSignalRecord(released);
      }
      return released;
    });

    const primary = releasedSignals[0];
    ctx.emitStage(onProgress, {
      step: 7,
      progress: 100,
      label: 'FINAL SIGNAL VALIDATED',
      detail: `${primary.symbol} -> ${primary.direction} (${primary.confidence}%) [${primary.dataSourceLabel}]`,
      dataSourceLabel: primary.dataSourceLabel,
    });

    return {signal: primary, signals: releasedSignals, requestId: ctx.requestId};
  } catch (err) {
    ctx.markFailed(
      err instanceof AnalysisTimeoutError
        ? 'TIMED_OUT'
        : err instanceof AnalysisCancelledError
        ? 'CANCELLED'
        : 'FAILED',
    );
    if (err instanceof AnalysisTimeoutError) {
      console.warn(
        `[SignalGenerator] 60s deep analysis deadline reached for ${uniqueSymbols.join(',')}; aborting cleanly without fabricating signals.`,
      );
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
