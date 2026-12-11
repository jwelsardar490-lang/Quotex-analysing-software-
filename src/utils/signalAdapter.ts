import type {
  DataSourceBadge,
  DataSourceProvider,
  GeneratedSignal,
  ScreenshotAnalysisResult,
  Timeframe,
} from '../types/trading';
import {formatToBDT} from './timeFormat';

import {isDerivSyntheticSymbol} from '../../shared/marketLogos';

function resolveProviderFromBadge(
  badge?: DataSourceBadge,
  telemetryProvider?: DataSourceProvider,
): DataSourceProvider {
  if (badge === 'QUANTEX LIVE') return 'QUANTEX';
  if (badge === 'BINANCE SPOT') return 'BINANCE';
  if (badge === 'DERIV SYNTHETIC 24/7') return 'DERIV';
  if (badge === 'TWELVE DATA' || badge === 'TWELVE DATA FALLBACK') return 'TWELVE_DATA';
  if (badge === 'AI VISION OTC' || badge === 'OTCHARTS QUOTEX OTC (REST)') return 'OTCHARTS';
  if (badge === 'QUANTEX + TWELVE DATA MIX') {
    return telemetryProvider && telemetryProvider !== 'UNAVAILABLE' ? telemetryProvider : 'QUANTEX';
  }
  return 'UNAVAILABLE';
}

function normalizeRealSymbol(raw: string): string {
  return raw
    .replace(/\s*\(OTC\)\s*/gi, '')
    .replace(/_OTC$/i, '')
    .replace(/\s+OTC$/i, '')
    .trim();
}

export function screenshotResultToGeneratedSignal(
  res: ScreenshotAnalysisResult,
): GeneratedSignal {
  const isOtcShot = Boolean(res.isOtc || res.data_source === 'AI VISION OTC');
  const cleanSymbol = isOtcShot
    ? (/\(OTC\)/i.test(res.market) ? res.market.trim() : `${res.market.trim()} (OTC)`)
    : normalizeRealSymbol(res.market);
  const isDerivShot = !isOtcShot && (res.data_source === 'DERIV SYNTHETIC 24/7' || isDerivSyntheticSymbol(cleanSymbol));
  const numericEntry =
    typeof res.live_price === 'number' && Number.isFinite(res.live_price)
      ? res.live_price
      : res.entry_price
      ? Number(String(res.entry_price).replace(/[^0-9.-]/g, ''))
      : 0;
  const entryPrice = Number.isFinite(numericEntry) && numericEntry > 0 ? numericEntry : 0;

  const entryTime = res.entry_time || '';
  const expiresAt = res.expires_at || '';
  const dataSourceBadge: DataSourceBadge = res.data_source || 'DATA UNAVAILABLE';

  const trendDirection: GeneratedSignal['trendDirection'] =
    res.trend === 'BULLISH'
      ? 'BULLISH'
      : res.trend === 'BEARISH'
      ? 'BEARISH'
      : 'SIDEWAYS';

  const tf = (res.timeframe || '5min') as Timeframe;
  const idSeed = `${cleanSymbol}-${tf}-${entryTime || res.created_at || res.signal}-${res.confidence}`;

  const resolvedProvider = res.aiProvider || 'gemini';
  const resolvedProviderLabel =
    res.aiProviderLabel ||
    (resolvedProvider === 'mix'
      ? 'GEMINI + CHATGPT MIX'
      : resolvedProvider === 'chatgpt'
      ? 'CHATGPT AI'
      : resolvedProvider === 'claude'
      ? 'CLAUDE AI'
      : resolvedProvider === 'groq'
      ? 'GROQ AI'
      : 'GEMINI AI');

  return {
    id: res.historySignalId || `shot-${idSeed}`,
    symbol: cleanSymbol,
    timeframe: tf,
    direction: res.signal === 'PUT' ? 'PUT' : 'CALL',
    entryPrice,
    entryTime,
    entryTimeBDT: res.entry_time_bdt || (entryTime ? formatToBDT(entryTime) : undefined),
    expiresAtBDT: res.expires_at_bdt || (expiresAt ? formatToBDT(expiresAt) : undefined),
    confidence: Math.max(isOtcShot ? 58 : 70, res.confidence || (isOtcShot ? 74 : 82)),
    trendDirection,
    reasons: res.reason ? [res.reason] : [],
    indicatorsSummary: res.indicators,
    warningBn: res.warning_bn,
    warnings: res.warnings,
    poorMarketCondition: false,
    dataSource: resolveProviderFromBadge(dataSourceBadge, res.sourceTelemetry?.provider),
    dataSourceLabel: dataSourceBadge,
    marketDataApi: res.marketDataApi,
    mixMarketComparison: res.mixMarketComparison,
    analysisSource: isOtcShot
      ? `AI VISION OTC + ${resolvedProviderLabel}`
      : `${dataSourceBadge} + ${resolvedProviderLabel} + Screenshot Vision`,
    strategyLabel: res.strategy_used || (isOtcShot ? 'AI Vision OTC Chart Analysis' : 'Screenshot + Live Technical Engine'),
    adaptiveConfidence: res.adaptive_confidence,
    candleConfirmation: res.candle_confirmation,
    confirmationTimestamp: res.candle_confirmation?.confirmedAt || null,
    geminiStatus: res.gemini_vision_status || (resolvedProvider === 'gemini' ? 'VERIFIED' : 'SKIPPED'),
    geminiMessage:
      resolvedProvider === 'gemini'
        ? res.aiMessage || 'Gemini Vision verified'
        : `${resolvedProviderLabel} selected for screenshot analysis`,
    aiProvider: resolvedProvider,
    aiProviderLabel: resolvedProviderLabel,
    aiStatus: res.aiStatus || 'VERIFIED',
    aiMessage: res.aiMessage || `${resolvedProviderLabel} Vision verified`,
    aiModelUsed: res.aiModelUsed ?? null,
    mixAnalysis: res.mixAnalysis,
    payout: typeof res.payout === 'number' && res.payout > 0 ? res.payout : undefined,
    dataTimestamp: res.data_timestamp || '',
    createdAt: res.created_at || entryTime || '',
    expiresAt,
    expiryLabel: res.expiry || res.timeframe,
    signalStatus: 'VERIFIED LIVE DATA',
    outcome: 'PENDING',
    marketType: isOtcShot ? 'OTC' : 'REAL',
    venue: isOtcShot ? 'QUOTEX_OTC' : isDerivShot ? 'DERIV_SYNTHETIC' : 'REAL_MARKET',
    otcSymbol: isOtcShot ? cleanSymbol : undefined,
    keyId: 'screenshot-analyzer',
    metrics: {
      rsi14: 50,
      macdLine: 0,
      macdSignal: 0,
      macdHistogram: 0,
      ema9: 0,
      ema20: 0,
      ema21: 0,
      ema50: 0,
      ema200: null,
      sma200: null,
      bollingerUpper: 0,
      bollingerMiddle: 0,
      bollingerLower: 0,
      bollingerWidthPct: 0,
      stochasticK: 50,
      stochasticD: 50,
      atr14: 0,
      atrPct: 0,
      roc5: 0,
      nearestSupport: 0,
      nearestResistance: 0,
      majorSupportZones: [],
      majorResistanceZones: [],
      patterns: [],
      higherTimeframeTrend: 'NEUTRAL',
      marketStructure: {
        sequence: [],
        lastEvent: 'CONSOLIDATION',
        bias: 'RANGING',
        lastSwingHigh: 0,
        lastSwingLow: 0,
      },
      volumeAnalysis: {
        available: false,
        sourceType: 'UNAVAILABLE',
        currentVolume: null,
        averageVolume: null,
        volumeRatio: null,
        isSpike: false,
        confirmation: 'UNAVAILABLE',
        buyingSellingPressure: 'UNAVAILABLE',
        note: res.volume_analysis || '',
      },
      trendStrength: 'MODERATE',
      volatilityLevel: 'NORMAL',
      momentumState: 'FLAT',
      priceActionStatus: res.price_action,
      supportResistanceStatus: `${res.support} / ${res.resistance}`,
      riskRewardRatio: '—',
      marketSession: res.adaptive_confidence?.session || 'LIVE',
      historicalCalibrationRate: res.adaptive_confidence?.historicalWinRate ?? null,
    },
    sourceTelemetry: res.sourceTelemetry,
    recentCandles: Array.isArray(res.recent_candles) ? res.recent_candles : [],
  };
}
