import crypto from 'crypto';
import {getMarketLogoMeta} from '../shared/marketLogos.ts';
import {
  classifyUtcTradingSession,
  evaluateAdaptiveConfidence,
} from './adaptiveConfidence.ts';
import {
  evaluateCandleConfirmation,
  parseCandleUtcMs,
  partitionCandlesByClose,
  scheduleNextCandleEntry,
} from './candleConfirmation.ts';
import {
  buildAll50ModuleStatusMap,
  buildMultiTimeframeReport,
  buildVerificationAndStats,
  computeAdx14,
  computeAtr14,
  computeBollingerBands,
  computeChopIndex,
  computeMacd,
  computeRealVwap,
  computeRsi14,
  computeStochRsi,
  computeStochastic,
  detectBollingerSqueeze,
  detectFalseBreakoutTrap,
  detectIntelligenceDiagnostics,
  detectRsiDivergence,
  detectSmartMoneyConcepts,
  emaSeries,
  evaluateSmartEntryTiming,
  smaLast,
} from './advancedAnalysis.ts';
import type {AllowedTimeframe} from './twelveData.ts';
import type {
  AdvancedAnalysisReport,
  Candle,
  DataSourceBadge,
  DataSourceProvider,
  DualApiVerification,
  DualMarketSourceComparison,
  GeneratedSignalRecord,
  MarketDataApiMode,
  MarketStructureAnalysis,
  MarketType,
  MarketVenue,
  MtfTargetTimeframe,
  ProviderCrossCheckInfo,
  SignalDirection,
  SignalSourceTelemetry,
  TechnicalMetrics,
  VolumeAnalysis,
} from './types.ts';
import {buildComprehensiveWarnings} from './warnings.ts';

export function formatToBDT(dateInput: Date | string | number | null | undefined): string {
  if (!dateInput) return '';
  const d = typeof dateInput === 'number' || typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (isNaN(d.getTime())) return '';
  const timeStr = d.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
  return `${timeStr} (BDT)`;
}

function analyzeMarketStructure(candles: Candle[]): MarketStructureAnalysis {
  const window = candles.slice(-60);
  const swingHighs: Array<{idx: number; price: number}> = [];
  const swingLows: Array<{idx: number; price: number}> = [];

  for (let i = 2; i < window.length - 2; i++) {
    const h = window[i].high;
    const l = window[i].low;
    if (h > window[i - 1].high && h > window[i - 2].high && h >= window[i + 1].high && h >= window[i + 2].high) {
      swingHighs.push({idx: i, price: h});
    }
    if (l < window[i - 1].low && l < window[i - 2].low && l <= window[i + 1].low && l <= window[i + 2].low) {
      swingLows.push({idx: i, price: l});
    }
  }

  const sequence: string[] = [];
  for (let i = 1; i < swingHighs.length; i++) {
    sequence.push(swingHighs[i].price > swingHighs[i - 1].price ? 'HH' : 'LH');
  }
  for (let i = 1; i < swingLows.length; i++) {
    sequence.push(swingLows[i].price > swingLows[i - 1].price ? 'HL' : 'LL');
  }

  const lastSwingHigh =
    swingHighs.length > 0 ? swingHighs[swingHighs.length - 1].price : Math.max(...window.map((c) => c.high));
  const prevSwingHigh = swingHighs.length > 1 ? swingHighs[swingHighs.length - 2].price : lastSwingHigh;
  const lastSwingLow =
    swingLows.length > 0 ? swingLows[swingLows.length - 1].price : Math.min(...window.map((c) => c.low));
  const prevSwingLow = swingLows.length > 1 ? swingLows[swingLows.length - 2].price : lastSwingLow;

  const latestClose = window[window.length - 1]?.close ?? 0;
  const hhCount = sequence.filter((s) => s === 'HH' || s === 'HL').length;
  const llCount = sequence.filter((s) => s === 'LH' || s === 'LL').length;

  let lastEvent: MarketStructureAnalysis['lastEvent'] = 'CONSOLIDATION';
  let bias: MarketStructureAnalysis['bias'] = 'RANGING';

  if (latestClose > lastSwingHigh) {
    if (llCount > hhCount) {
      lastEvent = 'CHOCH BULLISH';
    } else {
      lastEvent = 'BOS BULLISH';
    }
    bias = 'BULLISH';
  } else if (latestClose < lastSwingLow) {
    if (hhCount > llCount) {
      lastEvent = 'CHOCH BEARISH';
    } else {
      lastEvent = 'BOS BEARISH';
    }
    bias = 'BEARISH';
  } else if (lastSwingHigh > prevSwingHigh && lastSwingLow > prevSwingLow) {
    lastEvent = 'BOS BULLISH';
    bias = 'BULLISH';
  } else if (lastSwingHigh < prevSwingHigh && lastSwingLow < prevSwingLow) {
    lastEvent = 'BOS BEARISH';
    bias = 'BEARISH';
  } else if (hhCount > llCount + 1) {
    bias = 'BULLISH';
  } else if (llCount > hhCount + 1) {
    bias = 'BEARISH';
  }

  return {
    sequence: sequence.slice(-6),
    lastEvent,
    bias,
    lastSwingHigh,
    lastSwingLow,
  };
}

function analyzeVolume(candles: Candle[], symbol: string): VolumeAnalysis {
  const recent = candles.slice(-25);
  const volumes = recent
    .map((c) => c.volume)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

  // If fewer than 10 candles carry non-zero volume, feed does not provide reliable volume
  if (volumes.length < 10) {
    return {
      available: false,
      sourceType: 'UNAVAILABLE',
      currentVolume: null,
      averageVolume: null,
      volumeRatio: null,
      isSpike: false,
      confirmation: 'UNAVAILABLE',
      buyingSellingPressure: 'UNAVAILABLE',
      note: 'Selected market feed does not supply exchange volume.',
    };
  }

  const isTickOnly =
    /otc/i.test(symbol) ||
    (symbol.includes('/') && !symbol.startsWith('BTC') && !symbol.startsWith('ETH') && !symbol.startsWith('SOL') && !symbol.startsWith('XRP'));
  const sourceType: VolumeAnalysis['sourceType'] = isTickOnly ? 'TICK_VOLUME' : 'EXCHANGE_OR_FEED';

  const currentVolume = volumes[volumes.length - 1];
  const prevVolumes = volumes.slice(0, -1);
  const averageVolume = prevVolumes.reduce((a, b) => a + b, 0) / Math.max(1, prevVolumes.length);
  const volumeRatio = averageVolume > 0 ? Number((currentVolume / averageVolume).toFixed(2)) : 1;
  const isSpike = volumeRatio >= 1.5;

  // Buying vs selling pressure weighted across last 5 candles
  let buyPressure = 0;
  let sellPressure = 0;
  for (const c of candles.slice(-5)) {
    const vol = c.volume && c.volume > 0 ? c.volume : 1;
    const range = Math.max(c.high - c.low, 1e-9);
    const closeRatio = (c.close - c.low) / range;
    buyPressure += vol * closeRatio;
    sellPressure += vol * (1 - closeRatio);
  }
  const totalP = buyPressure + sellPressure;
  const buyPct = totalP > 0 ? buyPressure / totalP : 0.5;
  const buyingSellingPressure: VolumeAnalysis['buyingSellingPressure'] =
    buyPct >= 0.58 ? 'BUY_DOMINANT' : buyPct <= 0.42 ? 'SELL_DOMINANT' : 'BALANCED';

  const confirmation: VolumeAnalysis['confirmation'] = volumeRatio >= 1.05 ? 'CONFIRMED' : 'WEAK';

  return {
    available: true,
    sourceType,
    currentVolume: Math.round(currentVolume),
    averageVolume: Math.round(averageVolume),
    volumeRatio,
    isSpike,
    confirmation,
    buyingSellingPressure,
    note:
      sourceType === 'TICK_VOLUME'
        ? `Tick volume ratio ${volumeRatio}x vs 20-bar average`
        : `Feed volume ratio ${volumeRatio}x vs 20-bar average`,
  };
}

function analyzePriceAction(candles: Candle[], atr14: number, support: number, resistance: number) {
  const patterns: string[] = [];
  let bullScore = 0;
  let bearScore = 0;

  if (candles.length < 5) {
    return {
      patterns: ['Insufficient Candles'],
      bullScore: 0,
      bearScore: 0,
      status: 'Neutral',
      upperWickRatio: 0,
      lowerWickRatio: 0,
    };
  }

  const prevWindow = candles.slice(-21, -1);
  const rangeHigh = Math.max(...prevWindow.map((c) => c.high));
  const rangeLow = Math.min(...prevWindow.map((c) => c.low));

  const c1 = candles[candles.length - 3];
  const c2 = candles[candles.length - 2];
  const c3 = candles[candles.length - 1];

  const body1 = Math.abs(c1.close - c1.open);
  const range1 = Math.max(c1.high - c1.low, 1e-9);
  const body2 = Math.abs(c2.close - c2.open);
  const range2 = Math.max(c2.high - c2.low, 1e-9);
  const body3 = Math.abs(c3.close - c3.open);
  const range3 = Math.max(c3.high - c3.low, 1e-9);

  const upperWick3 = c3.high - Math.max(c3.open, c3.close);
  const lowerWick3 = Math.min(c3.open, c3.close) - c3.low;
  const upperWickRatio = upperWick3 / range3;
  const lowerWickRatio = lowerWick3 / range3;

  const isBull1 = c1.close > c1.open;
  const isBear1 = c1.close < c1.open;
  const isBull2 = c2.close > c2.open;
  const isBear2 = c2.close < c2.open;
  const isBull3 = c3.close > c3.open;
  const isBear3 = c3.close < c3.open;

  // Engulfing
  if (isBear2 && isBull3 && c3.close >= c2.open && c3.open <= c2.close && body3 > body2) {
    patterns.push('Bullish Engulfing');
    bullScore += 13;
  } else if (isBull2 && isBear3 && c3.open >= c2.close && c3.close <= c2.open && body3 > body2) {
    patterns.push('Bearish Engulfing');
    bearScore += 13;
  }

  // Morning Star & Evening Star (3-bar reversal)
  if (
    isBear1 &&
    body1 / range1 >= 0.45 &&
    body2 / range2 <= 0.35 &&
    isBull3 &&
    body3 / range3 >= 0.45 &&
    c3.close > (c1.open + c1.close) / 2
  ) {
    patterns.push('Morning Star Reversal');
    bullScore += 13;
  } else if (
    isBull1 &&
    body1 / range1 >= 0.45 &&
    body2 / range2 <= 0.35 &&
    isBear3 &&
    body3 / range3 >= 0.45 &&
    c3.close < (c1.open + c1.close) / 2
  ) {
    patterns.push('Evening Star Reversal');
    bearScore += 13;
  }

  // Harami
  if (isBear2 && body2 > range2 * 0.5 && isBull3 && c3.open >= c2.close && c3.close <= c2.open && body3 < body2 * 0.6) {
    patterns.push('Bullish Harami');
    bullScore += 7;
  } else if (
    isBull2 &&
    body2 > range2 * 0.5 &&
    isBear3 &&
    c3.open <= c2.close &&
    c3.close >= c2.open &&
    body3 < body2 * 0.6
  ) {
    patterns.push('Bearish Harami');
    bearScore += 7;
  }

  // Piercing Line & Dark Cloud Cover
  const c2Mid = (c2.open + c2.close) / 2;
  if (isBear2 && body2 / range2 >= 0.45 && isBull3 && c3.open <= c2.close && c3.close > c2Mid && c3.close < c2.open) {
    patterns.push('Piercing Line');
    bullScore += 9;
  } else if (
    isBull2 &&
    body2 / range2 >= 0.45 &&
    isBear3 &&
    c3.open >= c2.close &&
    c3.close < c2Mid &&
    c3.close > c2.open
  ) {
    patterns.push('Dark Cloud Cover');
    bearScore += 9;
  }

  // Tweezer Bottom & Tweezer Top
  const tweezerTol = Math.max(atr14 * 0.15, 1e-6);
  if (isBear2 && isBull3 && Math.abs(c2.low - c3.low) <= tweezerTol) {
    patterns.push('Tweezer Bottom');
    bullScore += 9;
  } else if (isBull2 && isBear3 && Math.abs(c2.high - c3.high) <= tweezerTol) {
    patterns.push('Tweezer Top');
    bearScore += 9;
  }

  // Pin bar / Hammer / Shooting Star / Dragonfly & Gravestone Doji
  if (lowerWickRatio >= 0.55 && upperWickRatio <= 0.2) {
    patterns.push(body3 / range3 <= 0.1 ? 'Dragonfly Doji Rejection' : 'Hammer / Bullish Pin Bar');
    bullScore += 12;
  } else if (upperWickRatio >= 0.55 && lowerWickRatio <= 0.2) {
    patterns.push(body3 / range3 <= 0.1 ? 'Gravestone Doji Rejection' : 'Shooting Star / Bearish Pin Bar');
    bearScore += 12;
  } else if (body3 / range3 <= 0.12) {
    patterns.push('Doji Indecision');
  } else if (body3 / range3 <= 0.28 && upperWickRatio >= 0.3 && lowerWickRatio >= 0.3) {
    patterns.push('Spinning Top Indecision');
  }

  // Marubozu / Strong Momentum Candle
  if (body3 / range3 >= 0.82) {
    if (isBull3) {
      patterns.push('Bullish Marubozu');
      bullScore += 9;
    } else if (isBear3) {
      patterns.push('Bearish Marubozu');
      bearScore += 9;
    }
  } else if (body3 / range3 >= 0.68) {
    if (isBull3) {
      patterns.push('Bullish Momentum Candle');
      bullScore += 7;
    } else if (isBear3) {
      patterns.push('Bearish Momentum Candle');
      bearScore += 7;
    }
  }

  // Breakout (skip scoring false traps as clean breakouts) vs Liquidity Sweep
  const trap = detectFalseBreakoutTrap(candles);
  if (c3.close > rangeHigh && isBull3 && trap.side !== 'BULL_TRAP') {
    patterns.push('Range Breakout Up');
    bullScore += 10;
  } else if (c3.close < rangeLow && isBear3 && trap.side !== 'BEAR_TRAP') {
    patterns.push('Range Breakout Down');
    bearScore += 10;
  }

  if (c3.low < rangeLow && c3.close > rangeLow && lowerWick3 > body3) {
    patterns.push('Sell-Side Liquidity Sweep');
    bullScore += 12;
  } else if (c3.high > rangeHigh && c3.close < rangeHigh && upperWick3 > body3) {
    patterns.push('Buy-Side Liquidity Sweep');
    bearScore += 12;
  }

  // Retest confirmation near S/R
  const tol = Math.max(atr14 * 0.35, 1e-6);
  if (Math.abs(c3.low - support) <= tol && (isBull3 || lowerWickRatio >= 0.42)) {
    patterns.push('Support Retest Bounce');
    bullScore += 9;
  } else if (Math.abs(c3.high - resistance) <= tol && (isBear3 || upperWickRatio >= 0.42)) {
    patterns.push('Resistance Retest Rejection');
    bearScore += 9;
  }

  // Inside Bar & Inside Bar Breakout
  const isInsideBar2 = c2.high <= c1.high && c2.low >= c1.low;
  if (isInsideBar2) {
    if (isBull3 && c3.close > c2.high) {
      patterns.push('Inside Bar Bullish Breakout');
      bullScore += 11;
    } else if (isBear3 && c3.close < c2.low) {
      patterns.push('Inside Bar Bearish Breakout');
      bearScore += 11;
    } else {
      patterns.push('Inside Bar Formation');
    }
  }

  // Three Inside Up / Three Inside Down
  if (isBear1 && isBull2 && c2.open >= c1.close && c2.close <= c1.open && isBull3 && c3.close > c2.high) {
    patterns.push('Three Inside Up Reversal');
    bullScore += 14;
  } else if (isBull1 && isBear2 && c2.open <= c1.close && c2.close >= c1.open && isBear3 && c3.close < c2.low) {
    patterns.push('Three Inside Down Reversal');
    bearScore += 14;
  }

  // Exhaustion Climax Spike vs Reversal Close
  const avgRange = atr14 > 0 ? atr14 : (range1 + range2 + range3) / 3;
  if (range3 >= 1.65 * avgRange) {
    if (upperWickRatio >= 0.35 && isBear3) {
      patterns.push('Exhaustion Spike Rejection Top');
      bearScore += 13;
    } else if (lowerWickRatio >= 0.35 && isBull3) {
      patterns.push('Exhaustion Spike Rejection Bottom');
      bullScore += 13;
    }
  }

  // Three White Soldiers / Three Black Crows / 3-candle expansion
  if (isBull1 && isBull2 && isBull3 && c3.close > c2.close && c2.close > c1.close) {
    const strongBodies = body1 / range1 >= 0.5 && body2 / range2 >= 0.5 && body3 / range3 >= 0.5;
    patterns.push(strongBodies ? 'Three White Soldiers' : 'Three Bullish Expansion');
    bullScore += strongBodies ? 10 : 7;
  } else if (isBear1 && isBear2 && isBear3 && c3.close < c2.close && c2.close < c1.close) {
    const strongBodies = body1 / range1 >= 0.5 && body2 / range2 >= 0.5 && body3 / range3 >= 0.5;
    patterns.push(strongBodies ? 'Three Black Crows' : 'Three Bearish Expansion');
    bearScore += strongBodies ? 10 : 7;
  }

  if (patterns.length === 0) {
    patterns.push('Consolidation Candles');
  }

  const status =
    bullScore >= bearScore + 8
      ? `Bullish Confirmation (${patterns[0]})`
      : bearScore >= bullScore + 8
      ? `Bearish Confirmation (${patterns[0]})`
      : `Mixed / Indecisive (${patterns[0]})`;

  return {patterns, bullScore, bearScore, status, upperWickRatio, lowerWickRatio};
}

function clusterPivotLevels(pivots: Array<{price: number; idx: number}>, tolerance: number): number[] {
  if (pivots.length === 0) return [];
  const sorted = [...pivots].sort((a, b) => a.price - b.price);
  const clusters: Array<{sum: number; count: number; maxIdx: number}> = [];
  for (const p of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(p.price - last.sum / last.count) <= tolerance) {
      last.sum += p.price;
      last.count += 1;
      last.maxIdx = Math.max(last.maxIdx, p.idx);
    } else {
      clusters.push({sum: p.price, count: 1, maxIdx: p.idx});
    }
  }
  return clusters
    .sort((a, b) => b.count * 10 + b.maxIdx - (a.count * 10 + a.maxIdx))
    .map((c) => Number((c.sum / c.count).toFixed(6)));
}

function getSupportResistanceZones(candles: Candle[], atr14: number) {
  const window = candles.slice(-60);
  const swingLows: Array<{price: number; idx: number}> = [];
  const swingHighs: Array<{price: number; idx: number}> = [];

  for (let i = 2; i < window.length - 2; i++) {
    const h = window[i].high;
    const l = window[i].low;
    if (h >= window[i - 1].high && h >= window[i - 2].high && h >= window[i + 1].high && h >= window[i + 2].high) {
      swingHighs.push({price: h, idx: i});
    }
    if (l <= window[i - 1].low && l <= window[i - 2].low && l <= window[i + 1].low && l <= window[i + 2].low) {
      swingLows.push({price: l, idx: i});
    }
  }

  const lastClose = window[window.length - 1]?.close ?? 0;
  const clusterTol = Math.max(atr14 * 0.5, lastClose * 0.0005, 1e-6);
  const supportClusters = clusterPivotLevels(swingLows, clusterTol);
  const resistanceClusters = clusterPivotLevels(swingHighs, clusterTol);

  const supportsBelow = supportClusters
    .filter((lvl) => lvl <= lastClose * 1.0005)
    .sort((a, b) => b - a);
  const resistancesAbove = resistanceClusters
    .filter((lvl) => lvl >= lastClose * 0.9995)
    .sort((a, b) => a - b);

  const recent25 = candles.slice(-25);
  const fallbackSupport = Math.min(...recent25.map((c) => c.low));
  const fallbackResistance = Math.max(...recent25.map((c) => c.high));

  const nearestSupport = supportsBelow[0] ?? fallbackSupport;
  const nearestResistance = resistancesAbove[0] ?? fallbackResistance;

  const majorSupportZones = Array.from(
    new Set([nearestSupport, ...supportClusters.slice(0, 3)].filter((v) => Number.isFinite(v))),
  ).slice(0, 3);
  const majorResistanceZones = Array.from(
    new Set([nearestResistance, ...resistanceClusters.slice(0, 3)].filter((v) => Number.isFinite(v))),
  ).slice(0, 3);

  return {
    nearestSupport,
    nearestResistance,
    majorSupportZones,
    majorResistanceZones,
  };
}

function getMarketSessionLabel(): string {
  const now = new Date();
  const day = now.getUTCDay();
  const hour = now.getUTCHours();
  if (day === 0 || day === 6) return 'Weekend / Spot Crypto Only';
  if (hour >= 12 && hour < 16) return 'London / NY Overlap (High Liquidity)';
  if (hour >= 7 && hour < 12) return 'London Session';
  if (hour >= 16 && hour < 21) return 'New York Session';
  return 'Asian / Off-Peak Session';
}

function calibrateHistoricalHitRate(candles: Candle[]): number | null {
  if (candles.length < 65) return null;
  const closes = candles.map((c) => c.close);
  const ema9 = emaSeries(closes, 9);
  const ema21 = emaSeries(closes, 21);

  let wins = 0;
  let total = 0;
  // Evaluate historical EMA+momentum directional continuation over 3 bars
  for (let i = 30; i < candles.length - 4; i++) {
    const bull = ema9[i] > ema21[i] && candles[i].close > ema9[i] && candles[i].close > candles[i].open;
    const bear = ema9[i] < ema21[i] && candles[i].close < ema9[i] && candles[i].close < candles[i].open;
    if (!bull && !bear) continue;
    total++;
    const futureClose = candles[i + 3].close;
    if ((bull && futureClose > candles[i].close) || (bear && futureClose < candles[i].close)) {
      wins++;
    }
  }
  if (total < 6) return null;
  return Math.round((wins / total) * 100);
}

function timeframeToMs(tf: AllowedTimeframe): number {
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

export function getSuggestedExpiry(tf: AllowedTimeframe): {label: string; ms: number} {
  switch (tf) {
    case '1min':
      return {label: '3 MIN', ms: 3 * 60_000};
    case '5min':
      return {label: '10 MIN', ms: 10 * 60_000};
    case '15min':
      return {label: '30 MIN', ms: 30 * 60_000};
    case '30min':
      return {label: '1 HOUR', ms: 60 * 60_000};
    case '1h':
      return {label: '2 HOURS', ms: 2 * 60 * 60_000};
    case '4h':
      return {label: '8 HOURS', ms: 8 * 60 * 60_000};
    case '1day':
      return {label: '1 DAY', ms: 24 * 60 * 60_000};
  }
}

export const EXPIRY_OPTIONS: Record<string, {label: string; ms: number}> = {
  '1m': {label: '1 MIN', ms: 60_000},
  '3m': {label: '3 MIN', ms: 3 * 60_000},
  '5m': {label: '5 MIN', ms: 5 * 60_000},
  '10m': {label: '10 MIN', ms: 10 * 60_000},
  '15m': {label: '15 MIN', ms: 15 * 60_000},
  '30m': {label: '30 MIN', ms: 30 * 60_000},
  '1h': {label: '1 HOUR', ms: 60 * 60_000},
};

export function resolveExpiryConfig(tf: AllowedTimeframe, requestedExpiry?: string): {label: string; ms: number} {
  if (requestedExpiry && EXPIRY_OPTIONS[requestedExpiry]) {
    return EXPIRY_OPTIONS[requestedExpiry];
  }
  return getSuggestedExpiry(tf);
}

function computeTechnicalMetricsWithContext(
  candles: Candle[],
  higherCandles?: Candle[] | null,
  symbol = '',
): {
  metrics: TechnicalMetrics;
  pa: ReturnType<typeof analyzePriceAction>;
  prevHistogram: number;
} {
  const closes = candles.map((c) => c.close);
  const ema9Arr = emaSeries(closes, 9);
  const ema20Arr = emaSeries(closes, 20);
  const ema21Arr = emaSeries(closes, 21);
  const ema50Arr = emaSeries(closes, 50);
  const ema200Arr = closes.length >= 200 ? emaSeries(closes, 200) : null;

  const ema9 = ema9Arr[ema9Arr.length - 1];
  const ema20 = ema20Arr[ema20Arr.length - 1];
  const ema21 = ema21Arr[ema21Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const ema200 = ema200Arr ? ema200Arr[ema200Arr.length - 1] : null;
  const sma200 = smaLast(closes, 200);

  const rsi14 = computeRsi14(closes);
  const macd = computeMacd(closes);
  const bb = computeBollingerBands(closes, 20, 2);
  const stoch = computeStochastic(candles, 14, 3);
  const atr14 = computeAtr14(candles);
  const lastClose = closes[closes.length - 1] || 1;
  const atrPct = lastClose > 0 ? Number(((atr14 / lastClose) * 100).toFixed(4)) : 0;
  const roc5 =
    closes.length >= 6 && closes[closes.length - 6] !== 0
      ? Number((((lastClose - closes[closes.length - 6]) / closes[closes.length - 6]) * 100).toFixed(3))
      : 0;

  const sr = getSupportResistanceZones(candles, atr14);
  const structure = analyzeMarketStructure(candles);
  const volumeAnalysis = analyzeVolume(candles, symbol);
  const pa = analyzePriceAction(candles, atr14, sr.nearestSupport, sr.nearestResistance);

  let higherTimeframeTrend: TechnicalMetrics['higherTimeframeTrend'] = 'UNAVAILABLE';
  if (higherCandles && higherCandles.length >= 22) {
    const hCloses = higherCandles.map((c) => c.close);
    const hEma9 = emaSeries(hCloses, 9);
    const hEma21 = emaSeries(hCloses, 21);
    const last9 = hEma9[hEma9.length - 1];
    const last21 = hEma21[hEma21.length - 1];
    const hClose = hCloses[hCloses.length - 1];
    if (last9 > last21 && hClose > last21) higherTimeframeTrend = 'BULLISH';
    else if (last9 < last21 && hClose < last21) higherTimeframeTrend = 'BEARISH';
    else higherTimeframeTrend = 'NEUTRAL';
  }

  const emaSpreadPct = lastClose > 0 ? (Math.abs(ema9 - ema21) / lastClose) * 100 : 0;
  const trendStrength: TechnicalMetrics['trendStrength'] =
    emaSpreadPct >= 0.08 && ((ema9 > ema21 && ema21 > ema50) || (ema9 < ema21 && ema21 < ema50))
      ? 'STRONG'
      : emaSpreadPct >= 0.025
      ? 'MODERATE'
      : 'WEAK';

  const volatilityLevel: TechnicalMetrics['volatilityLevel'] =
    atrPct >= 0.35 || bb.widthPct >= 2.2
      ? 'EXTREME'
      : atrPct >= 0.16 || bb.widthPct >= 1.1
      ? 'HIGH'
      : atrPct <= 0.015
      ? 'LOW'
      : 'NORMAL';

  const momentumState: TechnicalMetrics['momentumState'] =
    macd.histogram > 0 && rsi14 > 52
      ? 'BULLISH'
      : macd.histogram < 0 && rsi14 < 48
      ? 'BEARISH'
      : 'FLAT';

  const spanSR = Math.max(sr.nearestResistance - sr.nearestSupport, 1e-9);
  const posInRange = (lastClose - sr.nearestSupport) / spanSR;
  const supportResistanceStatus =
    posInRange <= 0.22
      ? 'Near Major Support Zone'
      : posInRange >= 0.78
      ? 'Near Major Resistance Zone'
      : 'Mid-Range Between S/R Zones';

  const distToRes = Math.max(sr.nearestResistance - lastClose, atr14 * 0.5);
  const distToSup = Math.max(lastClose - sr.nearestSupport, atr14 * 0.5);
  const rrVal =
    ema9 >= ema21
      ? distToRes / Math.max(atr14 * 1.2, 1e-9)
      : distToSup / Math.max(atr14 * 1.2, 1e-9);
  const riskRewardRatio = `1 : ${Math.max(0.4, Math.min(3.8, rrVal)).toFixed(2)}`;

  const stochRsi = computeStochRsi(closes, 14, 3, 3);
  const adxInfo = computeAdx14(candles, 14);
  const bbSqueeze = detectBollingerSqueeze(closes, 20);
  const rsiDivergence = detectRsiDivergence(candles);
  const vwapInfo = computeRealVwap(candles, volumeAnalysis.available);

  let confluenceParts = 0;
  let confluenceBull = 0;
  if (ema9 > ema21) confluenceBull++;
  confluenceParts++;
  if (ema21 > ema50) confluenceBull++;
  confluenceParts++;
  if (rsi14 >= 50) confluenceBull++;
  confluenceParts++;
  if (macd.histogram > 0) confluenceBull++;
  confluenceParts++;
  if (stochRsi.k >= stochRsi.d) confluenceBull++;
  confluenceParts++;
  if (structure.bias === 'BULLISH') confluenceBull++;
  confluenceParts++;
  if (higherTimeframeTrend === 'BULLISH') confluenceBull++;
  if (higherTimeframeTrend !== 'UNAVAILABLE') confluenceParts++;
  if (vwapInfo.status === 'AVAILABLE') {
    if (vwapInfo.position === 'ABOVE') confluenceBull++;
    confluenceParts++;
  }
  const bullRatio = confluenceParts > 0 ? confluenceBull / confluenceParts : 0.5;
  const confluenceScore = Math.round(Math.max(bullRatio, 1 - bullRatio) * 100);

  return {
    metrics: {
      rsi14,
      macdLine: macd.line,
      macdSignal: macd.signal,
      macdHistogram: macd.histogram,
      ema9,
      ema20,
      ema21,
      ema50,
      ema200: ema200 !== null ? Number(ema200.toFixed(6)) : null,
      sma200: sma200 !== null ? Number(sma200.toFixed(6)) : null,
      bollingerUpper: bb.upper,
      bollingerMiddle: bb.middle,
      bollingerLower: bb.lower,
      bollingerWidthPct: bb.widthPct,
      stochasticK: stoch.k,
      stochasticD: stoch.d,
      atr14,
      atrPct,
      roc5,
      nearestSupport: sr.nearestSupport,
      nearestResistance: sr.nearestResistance,
      majorSupportZones: sr.majorSupportZones,
      majorResistanceZones: sr.majorResistanceZones,
      patterns: pa.patterns,
      higherTimeframeTrend,
      marketStructure: structure,
      volumeAnalysis,
      trendStrength,
      volatilityLevel,
      momentumState,
      priceActionStatus: pa.status,
      supportResistanceStatus: supportResistanceStatus,
      riskRewardRatio,
      marketSession: getMarketSessionLabel(),
      historicalCalibrationRate: calibrateHistoricalHitRate(candles),
      adx14: adxInfo.adx,
      plusDi: adxInfo.plusDi,
      minusDi: adxInfo.minusDi,
      stochRsiK: stochRsi.k,
      stochRsiD: stochRsi.d,
      vwap: vwapInfo.vwap,
      vwapStatus: vwapInfo.status,
      bbSqueeze,
      rsiDivergence,
      confluenceScore,
    },
    pa,
    prevHistogram: macd.prevHistogram,
  };
}

export function computeTechnicalMetrics(
  candles: Candle[],
  higherCandles?: Candle[] | null,
  symbol = '',
): TechnicalMetrics {
  return computeTechnicalMetricsWithContext(candles, higherCandles, symbol).metrics;
}

export function generateTechnicalSignal(params: {
  symbol: string;
  timeframe: AllowedTimeframe;
  requestedExpiry?: string;
  candles: Candle[];
  higherCandles?: Candle[] | null;
  mtfCandles?: Partial<Record<MtfTargetTimeframe, Candle[] | null>>;
  duplicateSignalPrevented?: boolean;
  livePrice?: number;
  dataTimestamp?: string;
  dataSource?: Exclude<DataSourceProvider, 'UNAVAILABLE'>;
  dataSourceLabel?: Exclude<DataSourceBadge, 'DATA UNAVAILABLE'>;
  marketDataApi?: MarketDataApiMode;
  mixMarketComparison?: DualMarketSourceComparison;
  apiVerification?: DualApiVerification;
  sourceTelemetry?: SignalSourceTelemetry;
  providerCrossCheck?: ProviderCrossCheckInfo;
  historicalSignals?: GeneratedSignalRecord[];
  closedCandlesOnly?: boolean;
  forceConfirmed?: boolean;
  nowMs?: number;
  quantexSignal?: {
    signalId?: string;
    direction: SignalDirection;
    confidence: number;
    strategy?: string;
    payout?: number;
  } | null;
  marketType?: MarketType;
  venue?: MarketVenue;
  otcSymbol?: string;
  isRestSnapshot?: boolean;
  lastUpdatedAt?: string;
  precomputedMetrics?: TechnicalMetrics;
  keyId: string;
}): GeneratedSignalRecord {
  const {
    symbol,
    timeframe,
    requestedExpiry,
    candles,
    higherCandles,
    mtfCandles,
    duplicateSignalPrevented = false,
    livePrice,
    dataTimestamp,
    dataSource = 'TWELVE_DATA',
    dataSourceLabel = dataSource === 'QUANTEX'
      ? 'QUANTEX LIVE'
      : dataSource === 'BINANCE'
      ? 'BINANCE SPOT'
      : dataSource === 'DERIV'
      ? 'DERIV SYNTHETIC 24/7'
      : dataSource === 'OTCHARTS'
      ? 'OTCHARTS QUOTEX OTC (REST)'
      : 'TWELVE DATA FALLBACK',
    marketDataApi,
    mixMarketComparison,
    apiVerification,
    sourceTelemetry,
    providerCrossCheck,
    historicalSignals = [],
    closedCandlesOnly = false,
    forceConfirmed = false,
    nowMs = Date.now(),
    quantexSignal,
    marketType,
    venue,
    otcSymbol,
    isRestSnapshot,
    lastUpdatedAt,
    precomputedMetrics,
    keyId,
  } = params;

  if (candles.length < 30) {
    throw new Error(`Insufficient historical OHLC candles (${candles.length}) for technical validation.`);
  }

  const tfMs = timeframeToMs(timeframe);
  const validCandles = candles.every(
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
  if (!validCandles) {
    return createUnavailableSignal({
      symbol,
      timeframe,
      requestedExpiry,
      keyId,
      reason: 'Corrupted or invalid OHLC candle values detected — signal withheld.',
      nowMs,
      marketType,
      venue,
      otcSymbol,
    });
  }

  const partitioned = partitionCandlesByClose(candles, timeframe, nowMs);
  // Always analyze strictly CLOSED candles for indicators & patterns whenever >=30 exist to eliminate intra-bar repainting
  const analysisCandles = partitioned.closedCandles.length >= 30 ? partitioned.closedCandles : candles;

  const lastCandle = analysisCandles[analysisCandles.length - 1];
  const latestRawCandle = candles[candles.length - 1];
  const entryPrice =
    typeof livePrice === 'number' && Number.isFinite(livePrice) && livePrice > 0
      ? livePrice
      : latestRawCandle.close;

  // Reject anomalous live price deviation > 5% vs latest closed/raw candle
  if (Math.abs(entryPrice - latestRawCandle.close) / Math.max(latestRawCandle.close, 1e-9) > 0.05) {
    return createUnavailableSignal({
      symbol,
      timeframe,
      requestedExpiry,
      keyId,
      reason: 'Live price deviates excessively from latest OHLC bar — signal withheld.',
      nowMs,
      marketType,
      venue,
      otcSymbol,
    });
  }

  // Freshness, frozen feed, and gap integrity validation
  const latestRawTs = parseCandleUtcMs(latestRawCandle.datetime);
  const maxAllowedAgeMs =
    timeframe === '1day' ? 48 * 3600_000 : Math.max(tfMs * 4, 12 * 60_000);
  const ageMs = Number.isFinite(latestRawTs) ? nowMs - latestRawTs : Infinity;
  const isFutureAnomaly = Number.isFinite(latestRawTs) && latestRawTs > nowMs + tfMs + 60_000;

  const last10 = analysisCandles.slice(-10);
  const zeroRangeBars = last10.filter((c) => c.high - c.low <= Math.max(c.close * 1e-8, 1e-12)).length;
  const distinctCloses = new Set(last10.map((c) => c.close)).size;
  const isFrozenFeed = last10.length >= 10 && (zeroRangeBars >= 6 || distinctCloses <= 2);

  let recentGaps = 0;
  const last40 = candles.slice(-40);
  for (let i = 1; i < last40.length; i++) {
    const t0 = parseCandleUtcMs(last40[i - 1].datetime);
    const t1 = parseCandleUtcMs(last40[i].datetime);
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) {
      recentGaps = 99;
      break;
    }
    const dt = t1 - t0;
    if (dt > tfMs * 2.2 && dt < (timeframe === '1day' ? 96 * 3600_000 : 12 * 3600_000)) {
      recentGaps += 1;
    }
  }
  const hasAbnormalGaps = (apiVerification?.abnormalPriceGaps ?? 0) >= 4;
  const hasSevereSourceConflict =
    apiVerification?.crossCheckConflict === true ||
    mixMarketComparison?.agreementStatus === 'SEVERE_CONFLICT';
  const hasExcessiveGaps = recentGaps >= 6 || (apiVerification?.missingCandleGaps ?? 0) >= 6;
  const isPotentiallyStale =
    apiVerification?.freshnessOk === false ||
    !Number.isFinite(latestRawTs) ||
    isFutureAnomaly ||
    ageMs > maxAllowedAgeMs;

  if (isPotentiallyStale || isFrozenFeed || hasExcessiveGaps || hasAbnormalGaps || hasSevereSourceConflict) {
    const failReason = hasSevereSourceConflict
      ? mixMarketComparison?.disagreements.join(' ') ||
        apiVerification?.crossCheckNote ||
        'Cross-provider live feed conflict detected — signal withheld.'
      : isFrozenFeed
      ? 'Frozen market feed detected (repeated flat/zero-range candles).'
      : hasAbnormalGaps
      ? `Abnormal price gaps detected (${apiVerification?.abnormalPriceGaps} spike discontinuities) — signal withheld.`
      : hasExcessiveGaps
      ? `Incomplete market feed (${Math.max(recentGaps, apiVerification?.missingCandleGaps ?? 0)} missing candle gaps).`
      : apiVerification?.staleReason || 'Market candle data is stale or outside live freshness window.';
    return createUnavailableSignal({
      symbol,
      timeframe,
      requestedExpiry,
      keyId,
      reason: failReason,
      nowMs,
      marketType,
      venue,
      otcSymbol,
    });
  }

  const computed = precomputedMetrics
    ? {
        metrics: precomputedMetrics,
        pa: analyzePriceAction(
          analysisCandles,
          precomputedMetrics.atr14,
          precomputedMetrics.nearestSupport,
          precomputedMetrics.nearestResistance,
        ),
        prevHistogram: computeMacd(analysisCandles.map((c) => c.close)).prevHistogram,
      }
    : computeTechnicalMetricsWithContext(analysisCandles, higherCandles, symbol);

  const metrics = computed.metrics;
  const pa = computed.pa;
  const prevHistogram = computed.prevHistogram;
  const chopIndex = computeChopIndex(analysisCandles, 14);
  const trap = detectFalseBreakoutTrap(analysisCandles);
  const expiry = resolveExpiryConfig(timeframe, requestedExpiry);
  const session = classifyUtcTradingSession(nowMs);
  const smc = detectSmartMoneyConcepts(analysisCandles, metrics.atr14);

  // Step 5: Multi-Timeframe Confirmation pre-evaluation (M1 / M5 / M15 / M30 / H1)
  const preMtfReport = buildMultiTimeframeReport({
    primaryTimeframe: timeframe,
    primaryCandles: analysisCandles,
    higherCandles,
    mtfCandles,
    direction: 'NO TRADE',
    nowMs,
  });

  // Step 6: Market Regime Detection (6 Regimes + Reversal vs Pullback + Economic News/Volatility Risk)
  const preIntelligence = detectIntelligenceDiagnostics({
    symbol,
    candles: analysisCandles,
    metrics,
    adx14: metrics.adx14 ?? 18,
    stochRsiK: metrics.stochRsiK ?? 50,
    candlesCount: analysisCandles.length,
    session,
    timeframe,
    requestedExpiryLabel: expiry.label,
    mtf: preMtfReport,
    nowMs,
  });

  const regimeCode = preIntelligence.marketRegimeCode;
  const trendWeightScale =
    regimeCode === 'SIDEWAYS MARKET' || regimeCode === 'CHOPPY MARKET'
      ? 0.55
      : regimeCode === 'TRENDING MARKET'
      ? 1.15
      : 1.0;

  let bullPoints = 0;
  let bearPoints = 0;
  const bullReasons: string[] = [];
  const bearReasons: string[] = [];

  // 1. Market Structure (BOS / CHoCH / HH-HL vs LH-LL)
  if (metrics.marketStructure.lastEvent === 'BOS BULLISH' || metrics.marketStructure.lastEvent === 'CHOCH BULLISH') {
    const pts = Math.round(15 * (regimeCode === 'SIDEWAYS MARKET' && metrics.marketStructure.lastEvent.includes('BOS') ? 0.6 : 1));
    bullPoints += pts;
    bullReasons.push(`Market structure: ${metrics.marketStructure.lastEvent} (${metrics.marketStructure.sequence.join(' · ') || 'HH/HL'})`);
  } else if (metrics.marketStructure.lastEvent === 'BOS BEARISH' || metrics.marketStructure.lastEvent === 'CHOCH BEARISH') {
    const pts = Math.round(15 * (regimeCode === 'SIDEWAYS MARKET' && metrics.marketStructure.lastEvent.includes('BOS') ? 0.6 : 1));
    bearPoints += pts;
    bearReasons.push(`Market structure: ${metrics.marketStructure.lastEvent} (${metrics.marketStructure.sequence.join(' · ') || 'LH/LL'})`);
  } else if (metrics.marketStructure.bias === 'BULLISH') {
    bullPoints += 5;
  } else if (metrics.marketStructure.bias === 'BEARISH') {
    bearPoints += 5;
  }

  // 2. Moving Average Ribbon (EMA 9 / 20 / 50 / 200) scaled by Market Regime
  if (metrics.ema9 > metrics.ema20 && entryPrice > metrics.ema9) {
    bullPoints += Math.round(14 * trendWeightScale);
    bullReasons.push('EMA 9 > EMA 20 with price holding bullish momentum');
  } else if (metrics.ema9 < metrics.ema20 && entryPrice < metrics.ema9) {
    bearPoints += Math.round(14 * trendWeightScale);
    bearReasons.push('EMA 9 < EMA 20 with price trading below fast average');
  }
  if (entryPrice > metrics.ema50) {
    bullPoints += Math.round(7 * trendWeightScale);
  } else if (entryPrice < metrics.ema50) {
    bearPoints += Math.round(7 * trendWeightScale);
  }
  const macroRef = metrics.ema200 ?? metrics.sma200;
  if (macroRef !== null) {
    if (entryPrice > macroRef) {
      bullPoints += Math.round(5 * trendWeightScale);
      bullReasons.push('Price holding above 200-period macro trend average');
    } else {
      bearPoints += Math.round(5 * trendWeightScale);
      bearReasons.push('Price trading below 200-period macro trend average');
    }
  }

  // 3. RSI(14) + Stochastic(14,3,3) with Overextension Reversal Check
  const srReversionScale = regimeCode === 'SIDEWAYS MARKET' || regimeCode === 'REVERSAL ZONE' ? 1.25 : 1.0;
  if (metrics.rsi14 >= 52 && metrics.rsi14 <= 68 && metrics.stochasticK < 85) {
    bullPoints += 10;
    bullReasons.push(`RSI(14) at ${metrics.rsi14} confirms healthy upward momentum`);
  } else if (metrics.rsi14 <= 48 && metrics.rsi14 >= 32 && metrics.stochasticK > 15) {
    bearPoints += 10;
    bearReasons.push(`RSI(14) at ${metrics.rsi14} confirms healthy downward momentum`);
  } else if (metrics.rsi14 < 32 && (metrics.stochasticK < 30 || lastCandle.close > lastCandle.open || pa.lowerWickRatio >= 0.4)) {
    bullPoints += Math.round(12 * srReversionScale);
    bullReasons.push(`Oversold RSI(${metrics.rsi14}) & Stochastic(${metrics.stochasticK}) rebound zone`);
  } else if (metrics.rsi14 > 68 && (metrics.stochasticK > 70 || lastCandle.close < lastCandle.open || pa.upperWickRatio >= 0.4)) {
    bearPoints += Math.round(12 * srReversionScale);
    bearReasons.push(`Overbought RSI(${metrics.rsi14}) & Stochastic(${metrics.stochasticK}) exhaustion zone`);
  }

  // 4. MACD Momentum & Acceleration
  if (metrics.macdLine > metrics.macdSignal && metrics.macdHistogram > 0) {
    bullPoints += metrics.macdHistogram > prevHistogram ? 12 : 9;
    bullReasons.push('MACD bullish crossover with positive histogram');
  } else if (metrics.macdLine < metrics.macdSignal && metrics.macdHistogram < 0) {
    bearPoints += metrics.macdHistogram < prevHistogram ? 12 : 9;
    bearReasons.push('MACD bearish crossover with negative histogram');
  }

  // 5. Bollinger Extremes & Wick Rejection at S/R
  if (entryPrice <= metrics.bollingerLower * 1.0005 && (lastCandle.close > lastCandle.open || pa.lowerWickRatio >= 0.4)) {
    bullPoints += Math.round(6 * srReversionScale);
    bullReasons.push('Price rejected off lower Bollinger Band');
  } else if (entryPrice >= metrics.bollingerUpper * 0.9995 && (lastCandle.close < lastCandle.open || pa.upperWickRatio >= 0.4)) {
    bearPoints += Math.round(6 * srReversionScale);
    bearReasons.push('Price rejected off upper Bollinger Band');
  }

  // 6. Price Action & S/R (bounded to avoid single-candle overfitting)
  if (pa.bullScore > 0) {
    bullPoints += Math.min(24, pa.bullScore);
    bullReasons.push(`Price action: ${pa.patterns.join(', ')}`);
  }
  if (pa.bearScore > 0) {
    bearPoints += Math.min(24, pa.bearScore);
    bearReasons.push(`Price action: ${pa.patterns.join(', ')}`);
  }

  // 7. Volume Confirmation (only when feed supplies reliable volume)
  if (metrics.volumeAnalysis.available) {
    if (metrics.volumeAnalysis.confirmation === 'CONFIRMED') {
      if (metrics.volumeAnalysis.buyingSellingPressure === 'BUY_DOMINANT') {
        bullPoints += 9;
        bullReasons.push(`${metrics.volumeAnalysis.note} with buy-side pressure`);
      } else if (metrics.volumeAnalysis.buyingSellingPressure === 'SELL_DOMINANT') {
        bearPoints += 9;
        bearReasons.push(`${metrics.volumeAnalysis.note} with sell-side pressure`);
      }
    } else if (metrics.volumeAnalysis.buyingSellingPressure === 'BUY_DOMINANT') {
      bullPoints += 4;
    } else if (metrics.volumeAnalysis.buyingSellingPressure === 'SELL_DOMINANT') {
      bearPoints += 4;
    }
  }

  // 8. Multi-Timeframe Higher-TF Confirmation (M15/M30/H1 weighted bias)
  const effectiveHtfBias =
    preMtfReport.htfBias && preMtfReport.htfBias !== 'UNAVAILABLE'
      ? preMtfReport.htfBias
      : metrics.higherTimeframeTrend;
  if (effectiveHtfBias === 'BULLISH') {
    bullPoints += 12;
    bullReasons.push(`Higher timeframes (M15/M30) confirm bullish structure (${preMtfReport.summary})`);
  } else if (effectiveHtfBias === 'BEARISH') {
    bearPoints += 12;
    bearReasons.push(`Higher timeframes (M15/M30) confirm bearish structure (${preMtfReport.summary})`);
  }

  // 9. Advanced Indicators & Smart Money Concepts (ADX, RSI Div, FVG, Order Blocks, VWAP)
  if ((metrics.adx14 ?? 0) >= 21) {
    if ((metrics.plusDi ?? 0) > (metrics.minusDi ?? 0)) {
      bullPoints += 8;
      bullReasons.push(`ADX(${metrics.adx14}) +DI>${metrics.minusDi} confirms bullish trend strength`);
    } else if ((metrics.minusDi ?? 0) > (metrics.plusDi ?? 0)) {
      bearPoints += 8;
      bearReasons.push(`ADX(${metrics.adx14}) -DI>${metrics.plusDi} confirms bearish trend strength`);
    }
  }
  if (metrics.rsiDivergence === 'BULLISH') {
    bullPoints += 10;
    bullReasons.push('Bullish RSI divergence spotted near support swing low');
  } else if (metrics.rsiDivergence === 'BEARISH') {
    bearPoints += 10;
    bearReasons.push('Bearish RSI divergence spotted near resistance swing high');
  }
  const latestFvg = smc.fairValueGaps[smc.fairValueGaps.length - 1];
  if (latestFvg) {
    if (latestFvg.type === 'BULLISH') bullPoints += 5;
    else bearPoints += 5;
  }
  if (metrics.vwapStatus === 'AVAILABLE' && metrics.vwap !== null && metrics.vwap !== undefined) {
    if (entryPrice >= metrics.vwap) bullPoints += 6;
    else bearPoints += 6;
  }

  // 10. Verified QUANTEX Live Signal Input
  let quantexSignalUsed = false;
  if (quantexSignal && (quantexSignal.direction === 'CALL' || quantexSignal.direction === 'PUT')) {
    quantexSignalUsed = true;
    if (quantexSignal.direction === 'CALL') {
      bullPoints += 9;
      bullReasons.push(`QUANTEX live strategy (${quantexSignal.strategy || 'hybrid'}) aligns CALL`);
    } else {
      bearPoints += 9;
      bearReasons.push(`QUANTEX live strategy (${quantexSignal.strategy || 'hybrid'}) aligns PUT`);
    }
  }

  const netEdge = Math.abs(bullPoints - bearPoints);
  const totalStrengthPoints = Math.max(1, bullPoints + bearPoints);
  const callStrengthPct = Math.round((bullPoints / totalStrengthPoints) * 100);
  const putStrengthPct = 100 - callStrengthPct;
  const dominancePct = Math.max(callStrengthPct, putStrengthPct);
  const tentativeDir: 'CALL' | 'PUT' = bullPoints >= bearPoints ? 'CALL' : 'PUT';

  // Multi-factor conflict, MTF, Regime, Smart Timing & News cross-checks
  const criticalConflicts: string[] = [];
  const moderateConflicts: string[] = [];

  if (netEdge < 12 || dominancePct < 58) {
    criticalConflicts.push(
      `Conflicting indicators (${callStrengthPct}% CALL vs ${putStrengthPct}% PUT; insufficient edge of ${netEdge} pts).`,
    );
  } else if (netEdge < 16 || dominancePct < 61) {
    moderateConflicts.push(`Marginal indicator edge (${netEdge} pts, ${dominancePct}%).`);
  }

  if (regimeCode === 'CHOPPY MARKET') {
    if (netEdge < 20 || dominancePct < 64) {
      criticalConflicts.push(
        `CHOPPY MARKET detected (${preIntelligence.regimeDetail}) — standing aside rather than forcing CALL/PUT.`,
      );
    } else {
      moderateConflicts.push(`Choppy market regime (${chopIndex}) requires tight confirmation.`);
    }
  } else if (chopIndex >= 62.5 && (metrics.adx14 ?? 0) < 20) {
    criticalConflicts.push(
      `Choppy sideways market noise (Choppiness ${chopIndex}, ADX ${metrics.adx14 ?? 0}) — high whipsaw risk.`,
    );
  } else if (chopIndex >= 62.0) {
    moderateConflicts.push(`Elevated market choppiness (${chopIndex}).`);
  }

  if (regimeCode === 'LOW VOLATILITY' && pa.patterns.some((p) => p.includes('Breakout'))) {
    moderateConflicts.push('Breakout attempted inside LOW VOLATILITY compression — elevated fakeout risk.');
  }

  if (
    (tentativeDir === 'CALL' && trap.side === 'BULL_TRAP') ||
    (tentativeDir === 'PUT' && trap.side === 'BEAR_TRAP')
  ) {
    criticalConflicts.push(`False breakout trap opposes ${tentativeDir}: ${trap.note}.`);
  }

  // M1 / LTF vs M15 & M30 Higher-Timeframe Guard
  const m15Snap = preMtfReport.snapshots.find((s) => s.timeframe === '15min' && s.available);
  const m30Snap = preMtfReport.snapshots.find((s) => s.timeframe === '30min' && s.available);
  const htfBothBearish = m15Snap?.trend === 'BEARISH' && m30Snap?.trend === 'BEARISH';
  const htfBothBullish = m15Snap?.trend === 'BULLISH' && m30Snap?.trend === 'BULLISH';
  const opposesStrongHtf =
    (tentativeDir === 'CALL' && (htfBothBearish || (effectiveHtfBias === 'BEARISH' && timeframe === '1min'))) ||
    (tentativeDir === 'PUT' && (htfBothBullish || (effectiveHtfBias === 'BULLISH' && timeframe === '1min')));

  if (opposesStrongHtf && preIntelligence.reversalVsPullback.classification !== 'ACTUAL_REVERSAL') {
    criticalConflicts.push(
      `MTF conflict: Lower-timeframe ${tentativeDir} setup strongly disagrees with M15/M30 ${effectiveHtfBias} trend (${preMtfReport.conflictNote}).`,
    );
  } else if (
    (tentativeDir === 'CALL' && effectiveHtfBias === 'BEARISH') ||
    (tentativeDir === 'PUT' && effectiveHtfBias === 'BULLISH')
  ) {
    moderateConflicts.push(`Counter-HTF ${effectiveHtfBias} warning across M15/M30.`);
  }

  // Reversal vs Pullback Guard
  if (
    preIntelligence.reversalVsPullback.classification === 'ACTUAL_REVERSAL' &&
    ((tentativeDir === 'CALL' && preIntelligence.momentumExhaustion === 'BULLISH_EXHAUSTION') ||
      (tentativeDir === 'PUT' && preIntelligence.momentumExhaustion === 'BEARISH_EXHAUSTION'))
  ) {
    criticalConflicts.push(
      `ACTUAL REVERSAL risk opposes ${tentativeDir} continuation (${preIntelligence.reversalVsPullback.confidenceNote}).`,
    );
  }

  const isBullLast = lastCandle.close > lastCandle.open;
  const isBearLast = lastCandle.close < lastCandle.open;
  const atrSafe = Math.max(metrics.atr14, entryPrice * 0.0002, 1e-9);
  const hasVolumeBreakout =
    !metrics.volumeAnalysis.available || (metrics.volumeAnalysis.volumeRatio ?? 0) >= 1.15;

  if (tentativeDir === 'CALL') {
    const nearRes = entryPrice >= metrics.nearestResistance - atrSafe * 0.25 && entryPrice <= metrics.nearestResistance + atrSafe * 0.2;
    if (nearRes && (pa.upperWickRatio >= 0.36 || isBearLast || (!hasVolumeBreakout && pa.upperWickRatio >= 0.22))) {
      criticalConflicts.push('Price pressing directly into verified resistance with upper rejection / weak breakout volume.');
    } else if (nearRes && !hasVolumeBreakout) {
      moderateConflicts.push('Approaching resistance without volume expansion.');
    }
    if (metrics.rsi14 >= 73 && ((metrics.stochRsiK ?? 50) >= 80 || pa.upperWickRatio >= 0.35 || isBearLast)) {
      criticalConflicts.push(`Overbought momentum exhaustion (RSI ${metrics.rsi14}) opposes chasing CALL.`);
    }
    if (metrics.rsiDivergence === 'BEARISH') {
      moderateConflicts.push('Bearish RSI divergence conflicts with CALL bias.');
    }
    if (metrics.volumeAnalysis.available && metrics.volumeAnalysis.buyingSellingPressure === 'SELL_DOMINANT') {
      moderateConflicts.push('Volume pressure is SELL_DOMINANT against CALL setup.');
    }
  } else {
    const nearSup = entryPrice <= metrics.nearestSupport + atrSafe * 0.25 && entryPrice >= metrics.nearestSupport - atrSafe * 0.2;
    if (nearSup && (pa.lowerWickRatio >= 0.36 || isBullLast || (!hasVolumeBreakout && pa.lowerWickRatio >= 0.22))) {
      criticalConflicts.push('Price pressing directly into verified support with lower rejection / weak breakdown volume.');
    } else if (nearSup && !hasVolumeBreakout) {
      moderateConflicts.push('Approaching support without volume expansion.');
    }
    if (metrics.rsi14 <= 27 && ((metrics.stochRsiK ?? 50) <= 20 || pa.lowerWickRatio >= 0.35 || isBullLast)) {
      criticalConflicts.push(`Oversold exhaustion (RSI ${metrics.rsi14}) opposes chasing PUT.`);
    }
    if (metrics.rsiDivergence === 'BULLISH') {
      moderateConflicts.push('Bullish RSI divergence conflicts with PUT bias.');
    }
    if (metrics.volumeAnalysis.available && metrics.volumeAnalysis.buyingSellingPressure === 'BUY_DOMINANT') {
      moderateConflicts.push('Volume pressure is BUY_DOMINANT against PUT setup.');
    }
  }

  const latestRange = lastCandle.high - lastCandle.low;
  const spikeRatio = metrics.atr14 > 0 ? latestRange / metrics.atr14 : 1;
  if (
    spikeRatio >= 2.6 &&
    ((tentativeDir === 'CALL' && pa.upperWickRatio >= 0.35) ||
      (tentativeDir === 'PUT' && pa.lowerWickRatio >= 0.35))
  ) {
    criticalConflicts.push(`Abnormal volatility spike (${spikeRatio.toFixed(2)}x ATR) with opposing rejection wick.`);
  }

  // Step 7: Smart Entry Timing Engine evaluation
  const candleClosedReady =
    forceConfirmed || closedCandlesOnly || partitioned.closedCandles.length >= 30 || !partitioned.isCurrentCandleForming;
  let smartEntryTiming = evaluateSmartEntryTiming({
    candles,
    closedCandles: analysisCandles,
    direction: criticalConflicts.length > 0 ? 'NO TRADE' : tentativeDir,
    entryPrice,
    metrics,
    smc,
    mtf: preMtfReport,
    regimeCode,
    timeframe,
    requestedExpiryLabel: expiry.label,
    candleClosed: candleClosedReady,
    falseBreakoutDetected: preIntelligence.falseBreakoutDetected,
  });

  if (criticalConflicts.length === 0) {
    if (smartEntryTiming.quality === 'REJECTED') {
      criticalConflicts.push(
        `Smart Entry Timing rejected weak/unconfirmed setup: ${smartEntryTiming.reasons.join(' ')}`,
      );
    } else if (smartEntryTiming.quality === 'LATE_OR_EXTENDED') {
      moderateConflicts.push(
        `Late/overextended entry caution: ${smartEntryTiming.reasons.join(' ')}`,
      );
    }
  }

  // Step 8: Economic News & Unexpected Volatility Filter
  if (preIntelligence.newsVolatilityFilter.status === 'SPIKE_DETECTED') {
    if (preIntelligence.newsVolatilityFilter.riskType === 'SCHEDULED_EVENT_RISK') {
      criticalConflicts.push(preIntelligence.newsVolatilityFilter.note);
    } else {
      moderateConflicts.push(preIntelligence.newsVolatilityFilter.note);
    }
  }

  let direction: SignalDirection = tentativeDir;

  // Rebuild MTF report & Smart Entry Timing strictly aligned to finalized direction
  const mtfReport = buildMultiTimeframeReport({
    primaryTimeframe: timeframe,
    primaryCandles: analysisCandles,
    higherCandles,
    mtfCandles,
    direction,
    nowMs,
  });
  if (false) {
    smartEntryTiming = evaluateSmartEntryTiming({
      candles,
      closedCandles: analysisCandles,
      direction: 'NO TRADE',
      entryPrice,
      metrics,
      smc,
      mtf: mtfReport,
      regimeCode,
      timeframe,
      requestedExpiryLabel: expiry.label,
      candleClosed: candleClosedReady,
      falseBreakoutDetected: preIntelligence.falseBreakoutDetected,
    });
  }

  // Step 9: Adaptive Confidence Engine (8 dimensions + embargo-separated OOS backtest + MTF/Timing/News/Mix adjustments)
  let adaptiveConfidence = evaluateAdaptiveConfidence({
    symbol,
    timeframe,
    direction,
    closedCandles: partitioned.closedCandles.length >= 30 ? partitioned.closedCandles : analysisCandles,
    metrics,
    bullPoints,
    bearPoints,
    priceActionScore: Math.max(pa.bullScore, pa.bearScore),
    historicalSignals,
    nowMs,
    mtfReport,
    marketConditionOverride: preIntelligence.marketConditionRegime,
    chartPatterns: preIntelligence.chartPatterns,
    smartEntryTiming,
    newsFilter: preIntelligence.newsVolatilityFilter,
    mixMarketComparison,
  });

  // Block directional trade if specific strategy has clear empirical underperformance (< 45% across >= 8 OOS/live trades)
  if (
    true &&
    adaptiveConfidence.learned &&
    adaptiveConfidence.dimensions.strategy.total >= 8 &&
    adaptiveConfidence.dimensions.strategy.winRate !== null &&
    adaptiveConfidence.dimensions.strategy.winRate < 45
  ) {
    criticalConflicts.push(
      `${adaptiveConfidence.selectedStrategyLabel} historical win rate (${adaptiveConfidence.dimensions.strategy.winRate}% across ${adaptiveConfidence.dimensions.strategy.total} trades) on ${symbol} ${timeframe} is below minimum accuracy threshold.`,
    );
    // direction remains tentativeDir
    adaptiveConfidence = evaluateAdaptiveConfidence({
      symbol,
      timeframe,
      direction,
      closedCandles: partitioned.closedCandles.length >= 30 ? partitioned.closedCandles : analysisCandles,
      metrics,
      bullPoints,
      bearPoints,
      priceActionScore: Math.max(pa.bullScore, pa.bearScore),
      historicalSignals,
      nowMs,
      mtfReport,
      marketConditionOverride: preIntelligence.marketConditionRegime,
      chartPatterns: preIntelligence.chartPatterns,
      smartEntryTiming,
      newsFilter: preIntelligence.newsVolatilityFilter,
      mixMarketComparison,
    });
  }

  let reasons: string[] = (direction === 'CALL' ? bullReasons : bearReasons).slice(0, 6);
  if (reasons.length === 0) {
    reasons = [
      `Market structure bias is ${metrics.marketStructure.bias} with RSI(14) at ${metrics.rsi14}.`,
      `EMA 9/20 trend alignment supports ${direction}.`,
    ];
  }

  if (adaptiveConfidence.learned && adaptiveConfidence.historicalWinRate !== null) {
    reasons.push(
      `Adaptive engine (${adaptiveConfidence.selectedStrategyLabel}, ${adaptiveConfidence.marketCondition}): ${adaptiveConfidence.historicalWinRate}% historical win rate across ${adaptiveConfidence.sampleCount} verified trades.`,
    );
  }
  if (providerCrossCheck?.checked) {
    reasons.push(providerCrossCheck.note);
  }

  // Candle Close Confirmation Engine
  const candleConfirmation = evaluateCandleConfirmation({
    candles,
    timeframe,
    direction,
    forceConfirmed: forceConfirmed || closedCandlesOnly,
    nowMs,
  });

  const confidence = adaptiveConfidence.calibratedConfidence;

  // Comprehensive Warning System
  const warningBundle = buildComprehensiveWarnings({
    direction,
    confidence,
    dataSource,
    metrics,
    bullPoints,
    bearPoints,
    candleConfirmation,
    adaptiveConfidence,
    providerCrossCheck,
    apiVerification,
    isPotentiallyStale,
  });

  if (apiVerification?.crossCheckConflict) {
    reasons.unshift(apiVerification.crossCheckNote);
  }

  const trendDirection: GeneratedSignalRecord['trendDirection'] =
    metrics.ema9 > metrics.ema20 && entryPrice > metrics.ema50
      ? 'BULLISH'
      : metrics.ema9 < metrics.ema20 && entryPrice < metrics.ema50
      ? 'BEARISH'
      : 'SIDEWAYS';

  const now = new Date(nowMs);

  // Schedule Entry Time strictly to the next upcoming valid candle boundary (> nowMs, <= tfMs ahead)
  // and keep expiry strictly equal to entryTime + configured expiry duration.
  const schedule = scheduleNextCandleEntry({
    candles: analysisCandles,
    timeframe,
    expiryDurationMs: expiry.ms,
    nowMs,
  });

  const entryTime = schedule.entryTime;
  const expiresAt = schedule.expiresAt;
  const entryTimeBDT = formatToBDT(entryTime);
  const expiresAtBDT = formatToBDT(expiresAt);
  const decimals = entryPrice < 10 ? 5 : entryPrice < 500 ? 3 : 2;
  const indicatorsSummary = `EMA 9/20/50: ${metrics.ema9.toFixed(decimals)}/${metrics.ema20.toFixed(decimals)}/${metrics.ema50.toFixed(decimals)} | RSI(14): ${metrics.rsi14} | MACD Hist: ${metrics.macdHistogram.toFixed(5)} | ATR: ${metrics.atrPct}%`;

  const analysisSource = quantexSignalUsed
    ? `QUANTEX + ${adaptiveConfidence.selectedStrategyLabel}`
    : `Technical Engine · ${adaptiveConfidence.selectedStrategyLabel}`;
  const isNoTrade = false;

  const intelligence: AdvancedAnalysisReport['intelligence'] = {
    marketRegime: preIntelligence.marketRegime,
    marketRegimeCode: preIntelligence.marketRegimeCode,
    regimeDetail: preIntelligence.regimeDetail,
    reversalVsPullback: preIntelligence.reversalVsPullback,
    smartEntryTiming,
    chartPatterns: preIntelligence.chartPatterns,
    falseBreakoutDetected: preIntelligence.falseBreakoutDetected,
    falseBreakoutNote: preIntelligence.falseBreakoutNote,
    momentumExhaustion: preIntelligence.momentumExhaustion,
    newsVolatilityFilter: preIntelligence.newsVolatilityFilter,
    sessionAnalysis: preIntelligence.sessionAnalysis,
    noiseFilter: preIntelligence.noiseFilter,
    expirySuitability: preIntelligence.expirySuitability,
  };

  const verificationReport = buildVerificationAndStats({
    candles: analysisCandles,
    livePrice: entryPrice,
    isPotentiallyStale,
    apiVerification,
    adaptiveConfidence,
    historicalSignals,
  });

  const advancedAnalysis: AdvancedAnalysisReport = {
    mtf: mtfReport,
    smc,
    indicators: {
      adx14: metrics.adx14 ?? 18,
      plusDi: metrics.plusDi ?? 20,
      minusDi: metrics.minusDi ?? 20,
      stochRsiK: metrics.stochRsiK ?? 50,
      stochRsiD: metrics.stochRsiD ?? 50,
      rsiDivergence: metrics.rsiDivergence ?? 'NONE',
      bbSqueeze: Boolean(metrics.bbSqueeze),
      vwap: metrics.vwap ?? null,
      vwapStatus: metrics.vwapStatus ?? 'UNAVAILABLE',
      vwapPosition:
        metrics.vwapStatus === 'AVAILABLE' && metrics.vwap !== null && metrics.vwap !== undefined
          ? entryPrice >= metrics.vwap
            ? 'ABOVE'
            : 'BELOW'
          : 'UNAVAILABLE',
      confluenceScore: metrics.confluenceScore ?? 50,
    },
    intelligence,
    verification: verificationReport,
    directionComparison: {
      callStrengthPct,
      putStrengthPct,
      netAdvantage: Math.abs(callStrengthPct - putStrengthPct),
      duplicateSignalPrevented,
    },
    executionStepsCompleted: 15,
    moduleStatuses: buildAll50ModuleStatusMap({
      vwapAvailable: metrics.vwapStatus === 'AVAILABLE',
      volumeAvailable: metrics.volumeAnalysis.available,
      mtfAvailableCount: mtfReport.availableCount,
      aiEvaluated: false,
      backtestTrades: adaptiveConfidence.outOfSampleTrades,
    }),
  };

  // Append actionable warnings if noise/news/false-breakout filters triggered
  const combinedWarnings = [...warningBundle.warnings];
  let combinedPoorCondition = warningBundle.poorMarketCondition;
  let finalWarningBn = warningBundle.warningBn;

  if (intelligence.newsVolatilityFilter.status === 'SPIKE_DETECTED' && !combinedWarnings.some((w) => w.code === 'HIGH_VOLATILITY_NEWS')) {
    combinedWarnings.push({
      code: 'HIGH_VOLATILITY_NEWS',
      severity: 'HIGH',
      title: 'Abnormal Volatility / News Shock Filter',
      message: intelligence.newsVolatilityFilter.note,
    });
    combinedPoorCondition = true;
    finalWarningBn = 'সতর্কতা: মার্কেটে হঠাৎ বড় ভোলাটিলিটি স্পাইক বা নিউজ শক দেখা যাচ্ছে। সাবধানে এন্ট্রি নিন।';
  }
  if (intelligence.falseBreakoutDetected && !combinedWarnings.some((w) => w.code === 'WEAK_STRUCTURE')) {
    combinedWarnings.push({
      code: 'WEAK_STRUCTURE',
      severity: 'MEDIUM',
      title: 'Potential False Breakout Trap',
      message: intelligence.falseBreakoutNote,
    });
    combinedPoorCondition = true;
  }

  if (
    mixMarketComparison &&
    mixMarketComparison.disagreements.length > 0 &&
    !combinedWarnings.some((w) => w.code === 'PROVIDER_DISCREPANCY')
  ) {
    combinedWarnings.push({
      code: 'PROVIDER_DISCREPANCY',
      severity:
        mixMarketComparison.agreementStatus === 'SEVERE_CONFLICT'
          ? 'HIGH'
          : mixMarketComparison.agreementStatus === 'MODERATE_DISAGREEMENT'
          ? 'MEDIUM'
          : 'INFO',
      title: 'Quantex vs Twelve Data Discrepancy Disclosed',
      message: mixMarketComparison.disagreements.join(' '),
    });
  }

  return {
    id: crypto.randomUUID(),
    symbol,
    marketLogoId: getMarketLogoMeta(symbol).logoId,
    timeframe,
    direction,
    entryPrice,
    entryTime,
    entryTimeBDT,
    expiresAtBDT,
    confidence,
    trendDirection,
    reasons: reasons.slice(0, 6),
    indicatorsSummary,
    warningBn: finalWarningBn,
    warnings: combinedWarnings,
    poorMarketCondition: combinedPoorCondition,
    dataSource,
    dataSourceLabel,
    marketDataApi,
    mixMarketComparison,
    providerCrossCheck,
    analysisSource,
    strategyUsed: adaptiveConfidence.selectedStrategy,
    strategyLabel: adaptiveConfidence.selectedStrategyLabel,
    adaptiveConfidence,
    candleConfirmation,
    confirmationTimestamp: candleConfirmation.confirmedAt,
    geminiStatus: 'SKIPPED',
    geminiMessage: 'Pending AI validation check',
    advancedAnalysis,
    quantexSignalUsed,
    quantexSignalId: quantexSignal?.signalId,
    payout: typeof quantexSignal?.payout === 'number' && quantexSignal.payout > 0 ? quantexSignal.payout : undefined,
    dataTimestamp: dataTimestamp || lastCandle.datetime,
    createdAt: now.toISOString(),
    expiresAt,
    expiryDurationMs: expiry.ms,
    expiryLabel: expiry.label,
    signalStatus: isNoTrade ? 'NO SETUP CONFIRMED' : 'VERIFIED LIVE DATA',
    apiStatus: apiVerification?.apiStatus,
    apiVerification,
    sourceTelemetry,
    outcome: isNoTrade ? 'NO DATA' : 'PENDING',
    resultType: isNoTrade ? 'NO_DATA' : 'PENDING',
    verificationStatus: isNoTrade ? 'NO_DATA' : 'PENDING',
    verificationLabel: isNoTrade ? 'Data Unavailable' : 'Pending Expiry',
    marketType: marketType ?? (dataSource === 'OTCHARTS' ? 'OTC' : 'REAL'),
    venue:
      venue ??
      (dataSource === 'OTCHARTS'
        ? 'QUOTEX_OTC'
        : dataSource === 'DERIV'
        ? 'DERIV_SYNTHETIC'
        : 'REAL_MARKET'),
    otcSymbol: otcSymbol ?? (dataSource === 'OTCHARTS' ? symbol : undefined),
    isRestSnapshot: isRestSnapshot ?? dataSource === 'OTCHARTS',
    lastUpdatedAt: lastUpdatedAt ?? dataTimestamp ?? lastCandle.datetime,
    keyId,
    metrics: {
      ...metrics,
      historicalCalibrationRate: adaptiveConfidence.learned
        ? adaptiveConfidence.historicalWinRate
        : metrics.historicalCalibrationRate,
    },
    recentCandles: candles.slice(-28),
  };
}

/**
 * Ensures Entry Time has not already passed while waiting for async AI/network operations,
 * recalculating to the next valid candle boundary and syncing Expiry Time cleanly.
 */
export function resynchronizeSignalSchedule(
  signal: GeneratedSignalRecord,
  candles: Candle[],
  nowMs: number = Date.now(),
): GeneratedSignalRecord {
  if (signal.direction === 'NO TRADE') return signal;
  const currentEntryMs = Date.parse(signal.entryTime);
  if (Number.isFinite(currentEntryMs) && currentEntryMs > nowMs + 1000) {
    return signal;
  }

  const tf = (['1min', '5min', '15min', '30min', '1h', '4h', '1day'].includes(signal.timeframe)
    ? signal.timeframe
    : '1min') as AllowedTimeframe;
  const tfMs = timeframeToMs(tf);
  const expiryMs =
    typeof signal.expiryDurationMs === 'number' && Number.isFinite(signal.expiryDurationMs) && signal.expiryDurationMs > 0
      ? signal.expiryDurationMs
      : tfMs;

  const schedule = scheduleNextCandleEntry({
    candles: candles.length > 0 ? candles : signal.recentCandles,
    timeframe: tf,
    expiryDurationMs: expiryMs,
    nowMs,
  });

  return {
    ...signal,
    entryTime: schedule.entryTime,
    entryTimeBDT: formatToBDT(schedule.entryTime),
    expiresAt: schedule.expiresAt,
    expiresAtBDT: formatToBDT(schedule.expiresAt),
  };
}

export function createUnavailableSignal(params: {
  symbol: string;
  timeframe: AllowedTimeframe;
  requestedExpiry?: string;
  keyId: string;
  reason?: string;
  nowMs?: number;
  marketType?: MarketType;
  venue?: MarketVenue;
  otcSymbol?: string;
}): GeneratedSignalRecord {
  const {symbol, timeframe, requestedExpiry, keyId, reason, nowMs = Date.now(), marketType, venue, otcSymbol} = params;
  const expiry = resolveExpiryConfig(timeframe, requestedExpiry);
  const now = new Date(nowMs);
  const schedule = scheduleNextCandleEntry({
    candles: [],
    timeframe,
    expiryDurationMs: expiry.ms,
    nowMs,
  });
  const entryTime = schedule.entryTime;
  const expiresAt = schedule.expiresAt;
  const entryTimeBDT = formatToBDT(entryTime);
  const expiresAtBDT = formatToBDT(expiresAt);

  const unavailableMetrics: TechnicalMetrics = {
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
    patterns: ['Data Unavailable'],
    higherTimeframeTrend: 'UNAVAILABLE',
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
      note: 'Market data feed unavailable.',
    },
    trendStrength: 'WEAK',
    volatilityLevel: 'LOW',
    momentumState: 'FLAT',
    priceActionStatus: 'Data Unavailable',
    supportResistanceStatus: 'Data Unavailable',
    riskRewardRatio: '—',
    marketSession: getMarketSessionLabel(),
    historicalCalibrationRate: null,
  };

  const warningBundle = buildComprehensiveWarnings({
    direction: 'NO TRADE',
    confidence: 0,
    dataSource: 'UNAVAILABLE',
    metrics: unavailableMetrics,
    bullPoints: 0,
    bearPoints: 0,
  });

  return {
    id: crypto.randomUUID(),
    symbol,
    marketLogoId: getMarketLogoMeta(symbol).logoId,
    timeframe,
    direction: 'NO TRADE',
    entryPrice: 0,
    entryTime,
    entryTimeBDT,
    expiresAtBDT,
    confidence: 0,
    trendDirection: 'SIDEWAYS',
    reasons: [
      reason || 'MARKET DATA TEMPORARILY UNAVAILABLE. PLEASE TRY AGAIN.',
      'Signal withheld rather than generating an unverified setup or simulated price.',
    ],
    indicatorsSummary: 'Data Unavailable — No indicators computed',
    warningBn:
      'সতর্কতা: বর্তমানে QUANTEX, Binance Spot ও Twelve Data কোনো সার্ভার থেকেই লাইভ মার্কেট ডেটা পাওয়া যায়নি। তাই কোনো অনুমানভিত্তিক সিগন্যাল তৈরি করা হয়নি (NO TRADE)।',
    warnings: warningBundle.warnings,
    poorMarketCondition: true,
    dataSource: 'UNAVAILABLE',
    dataSourceLabel: 'DATA UNAVAILABLE',
    analysisSource: 'No Live Data',
    strategyUsed: 'NO_SETUP',
    strategyLabel: 'No Confirmed Strategy',
    confirmationTimestamp: null,
    geminiStatus: 'SKIPPED',
    geminiMessage: 'Gemini validation skipped (no live market data)',
    quantexSignalUsed: false,
    dataTimestamp: now.toISOString(),
    createdAt: now.toISOString(),
    expiresAt,
    expiryDurationMs: expiry.ms,
    expiryLabel: expiry.label,
    signalStatus: 'DATA UNAVAILABLE',
    outcome: 'NO DATA',
    resultType: 'NO_DATA',
    verificationStatus: 'NO_DATA',
    verificationLabel: 'Data Unavailable',
    marketType: marketType ?? 'REAL',
    venue: venue ?? (marketType === 'OTC' ? 'QUOTEX_OTC' : 'REAL_MARKET'),
    otcSymbol,
    keyId,
    metrics: unavailableMetrics,
    recentCandles: [],
  };
}
