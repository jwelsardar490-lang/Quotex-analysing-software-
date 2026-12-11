import {
  computeAdx14,
  computeChopIndex,
  computeRsiSeries,
  computeWilderAtrSeries,
  emaSeries,
} from './advancedAnalysis.ts';
import {parseCandleUtcMs} from './candleConfirmation.ts';
import type {AllowedTimeframe} from './twelveData.ts';
import type {
  AdaptiveConfidenceReport,
  AdaptiveDimensionStat,
  AdvancedAnalysisReport,
  Candle,
  DualMarketSourceComparison,
  EconomicNewsFilterReport,
  GeneratedSignalRecord,
  MarketConditionRegime,
  SignalDirection,
  SmartEntryTimingReport,
  StrategyId,
  TechnicalMetrics,
  TradingSessionName,
} from './types.ts';

export const MIN_HISTORICAL_SAMPLE_SIZE = 12;

export const STRATEGY_LABELS: Record<StrategyId, string> = {
  TREND_RIBBON: 'EMA Ribbon Trend',
  STRUCTURE_BREAKOUT: 'BOS / CHoCH Structure Breakout',
  MOMENTUM_CROSSOVER: 'RSI + MACD Momentum',
  SR_REVERSION: 'S/R Mean Reversion',
  NO_SETUP: 'No Confirmed Strategy',
};

export function classifyUtcTradingSession(utcMs: number): TradingSessionName {
  const hour = Number.isFinite(utcMs) ? new Date(utcMs).getUTCHours() : new Date().getUTCHours();
  if (hour >= 7 && hour < 13) return 'LONDON';
  if (hour >= 13 && hour < 22) return 'NEW_YORK';
  return 'ASIAN';
}

export function classifyMarketConditionRegime(metrics: {
  trendStrength: TechnicalMetrics['trendStrength'];
  volatilityLevel: TechnicalMetrics['volatilityLevel'];
  marketStructureBias: TechnicalMetrics['marketStructure']['bias'];
  adx14?: number;
  rsiDivergence?: TechnicalMetrics['rsiDivergence'];
  marketStructureEvent?: TechnicalMetrics['marketStructure']['lastEvent'];
}): MarketConditionRegime {
  if (metrics.volatilityLevel === 'LOW') return 'LOW_VOLATILITY';
  if (metrics.volatilityLevel === 'EXTREME' || metrics.volatilityLevel === 'HIGH') {
    return 'HIGH_VOLATILITY';
  }
  if (
    (metrics.rsiDivergence && metrics.rsiDivergence !== 'NONE') ||
    (metrics.marketStructureEvent && metrics.marketStructureEvent.includes('CHOCH'))
  ) {
    return 'REVERSAL_ZONE';
  }
  if ((metrics.adx14 ?? 20) < 17 && metrics.marketStructureBias === 'RANGING') {
    return 'CHOPPY';
  }
  if (metrics.trendStrength === 'WEAK' || metrics.marketStructureBias === 'RANGING') {
    return 'RANGING';
  }
  return 'TRENDING_NORMAL';
}

export function classifyIndicatorCombination(params: {
  strategy: StrategyId;
  metrics?: TechnicalMetrics;
}): string {
  const {strategy, metrics} = params;
  if (!metrics) {
    if (strategy === 'TREND_RIBBON') return 'EMA+ADX_TREND';
    if (strategy === 'STRUCTURE_BREAKOUT') return 'BOS_CHoCH+PA';
    if (strategy === 'SR_REVERSION') return 'SR_REJECTION+RSI';
    if (strategy === 'MOMENTUM_CROSSOVER') return 'RSI+MACD_CROSS';
    return 'NONE';
  }
  const hasDiv = (metrics.rsiDivergence ?? 'NONE') !== 'NONE';
  const strongAdx = (metrics.adx14 ?? 0) >= 22;
  if (strategy === 'TREND_RIBBON') {
    return strongAdx ? 'EMA_RIBBON+ADX+MACD' : 'EMA_RIBBON+RSI';
  }
  if (strategy === 'STRUCTURE_BREAKOUT') {
    return hasDiv ? 'CHoCH+RSI_DIV' : 'BOS_BREAKOUT+EMA';
  }
  if (strategy === 'SR_REVERSION') {
    return metrics.bbSqueeze ? 'BB_BANDS+SR_REJECTION' : 'SR_REJECTION+RSI';
  }
  if (strategy === 'MOMENTUM_CROSSOVER') {
    return 'RSI+MACD+EMA_MOMENTUM';
  }
  return 'MIXED';
}

export function normalizePatternCategory(patterns: string[]): string {
  if (!patterns || patterns.length === 0) return 'Standard Price Action';
  const joined = patterns.join(' | ');
  if (/Engulfing/i.test(joined)) return 'Engulfing Reversal';
  if (/Pin Bar|Hammer|Shooting Star|Doji Rejection/i.test(joined)) return 'Pin / Rejection Wick';
  if (/Morning Star|Evening Star|Piercing|Dark Cloud|Tweezer/i.test(joined)) return 'Multi-Bar Reversal';
  if (/Liquidity Sweep/i.test(joined)) return 'Liquidity Sweep';
  if (/Breakout/i.test(joined)) return 'Range Breakout';
  if (/Retest|Bounce|Rejection/i.test(joined)) return 'S/R Retest';
  if (/Marubozu|Expansion|Soldiers|Crows|Momentum/i.test(joined)) return 'Momentum Expansion';
  return patterns[0];
}

export function normalizeChartPatternCategory(patterns: string[]): string {
  if (!patterns || patterns.length === 0) return 'No Macro Chart Pattern';
  const joined = patterns.join(' | ');
  if (/Double Top|Double Bottom|Triple Top|Triple Bottom/i.test(joined)) return 'Double/Triple Reversal';
  if (/Triangle|Wedge/i.test(joined)) return 'Triangle / Wedge Compression';
  if (/Flag/i.test(joined)) return 'Flag Continuation';
  if (/Channel/i.test(joined)) return 'Trend Channel';
  return 'Candlestick / S/R Structure';
}

export function selectActiveStrategy(
  metrics: TechnicalMetrics,
  direction: SignalDirection,
): StrategyId {
  if (direction === 'NO TRADE') return 'NO_SETUP';
  const lastEvent = metrics.marketStructure.lastEvent;
  if (
    lastEvent === 'BOS BULLISH' ||
    lastEvent === 'BOS BEARISH' ||
    lastEvent === 'CHOCH BULLISH' ||
    lastEvent === 'CHOCH BEARISH'
  ) {
    if (metrics.trendStrength === 'STRONG') {
      return 'TREND_RIBBON';
    }
    return 'STRUCTURE_BREAKOUT';
  }
  if (
    metrics.patterns.some(
      (p) =>
        p.includes('Support Retest') ||
        p.includes('Resistance Retest') ||
        p.includes('Pin Bar') ||
        p.includes('Liquidity Sweep') ||
        p.includes('Hammer') ||
        p.includes('Shooting Star') ||
        p.includes('Tweezer') ||
        p.includes('Morning Star') ||
        p.includes('Evening Star'),
    ) ||
    metrics.rsi14 < 34 ||
    metrics.rsi14 > 66
  ) {
    return 'SR_REVERSION';
  }
  if (metrics.trendStrength === 'STRONG') return 'TREND_RIBBON';
  return 'MOMENTUM_CROSSOVER';
}

export interface BacktestTrade {
  barIdx: number;
  strategy: StrategyId;
  side: 'CALL' | 'PUT';
  session: TradingSessionName;
  condition: MarketConditionRegime;
  candlestickPattern: string;
  chartPattern: string;
  indicatorCombination: string;
  win: boolean;
}

function classifyCandleBarPattern(c: Candle, prev: Candle): string {
  const range = Math.max(c.high - c.low, 1e-9);
  const body = Math.abs(c.close - c.open);
  const upperWick = c.high - Math.max(c.open, c.close);
  const lowerWick = Math.min(c.open, c.close) - c.low;
  if (prev.close < prev.open && c.close > c.open && c.close >= prev.open && c.open <= prev.close) {
    return 'Engulfing Reversal';
  }
  if (prev.close > prev.open && c.close < c.open && c.open >= prev.close && c.close <= prev.open) {
    return 'Engulfing Reversal';
  }
  if (upperWick / range >= 0.45 || lowerWick / range >= 0.45) {
    return 'Pin / Rejection Wick';
  }
  if (body / range >= 0.65) {
    return 'Momentum Expansion';
  }
  return 'Standard Price Action';
}

/**
 * Runs a strictly causal, walk-forward backtest on CLOSED historical candles only.
 * Enforces:
 * 1. Causal indicators only (`[0..i]`) at bar `i`.
 * 2. Per-strategy cooldown (`horizon` bars) to prevent correlated overlapping trades.
 * 3. Chronological in-sample vs out-of-sample split separated by an explicit embargo gap
 *    (`horizon` bars) so zero in-sample future candles leak into out-of-sample stats.
 */
export function runOutOfSampleCandleBacktest(params: {
  closedCandles: Candle[];
  timeframe: AllowedTimeframe;
}): {
  outOfSampleTrades: Array<Omit<BacktestTrade, 'barIdx'>>;
  inSampleTrades: Array<Omit<BacktestTrade, 'barIdx'>>;
  inSampleCount: number;
} {
  const {closedCandles, timeframe} = params;
  const horizon = timeframe === '1min' ? 3 : 2;
  if (closedCandles.length < 60 + horizon) {
    return {outOfSampleTrades: [], inSampleTrades: [], inSampleCount: 0};
  }

  const closes = closedCandles.map((c) => c.close);
  const ema9 = emaSeries(closes, 9);
  const ema21 = emaSeries(closes, 21);
  const ema50 = emaSeries(closes, 50);
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const macdSig = emaSeries(macdLine, 9);
  const rsi = computeRsiSeries(closes, 14);
  const atrSeries = computeWilderAtrSeries(closedCandles, 14);

  const rawTrades: BacktestTrade[] = [];
  const lastFiredByStrategy: Record<StrategyId, number> = {
    TREND_RIBBON: -999,
    STRUCTURE_BREAKOUT: -999,
    MOMENTUM_CROSSOVER: -999,
    SR_REVERSION: -999,
    NO_SETUP: -999,
  };

  for (let i = 40; i < closedCandles.length - horizon; i++) {
    const c = closedCandles[i];
    const prev = closedCandles[i - 1];
    const spreadPct = c.close > 0 ? (Math.abs(ema9[i] - ema21[i]) / c.close) * 100 : 0;
    const atrVal = atrSeries[i] || 0;
    const localAtrPct = c.close > 0 ? (atrVal / c.close) * 100 : 0.05;

    // Causal noise/trend metrics strictly on [0..i]
    const chopSlice = closedCandles.slice(Math.max(0, i - 15), i + 1);
    const chop = computeChopIndex(chopSlice, 14);
    const adxSlice = closedCandles.slice(Math.max(0, i - 35), i + 1);
    const adxInfo = computeAdx14(adxSlice, 14);

    // Look back only over closed window [i-20 .. i-1] for S/R swing range
    let swingHigh = closedCandles[i - 1].high;
    let swingLow = closedCandles[i - 1].low;
    for (let k = Math.max(0, i - 20); k < i; k++) {
      if (closedCandles[k].high > swingHigh) swingHigh = closedCandles[k].high;
      if (closedCandles[k].low < swingLow) swingLow = closedCandles[k].low;
    }

    const condition: MarketConditionRegime =
      localAtrPct <= 0.015
        ? 'LOW_VOLATILITY'
        : localAtrPct >= 0.16
        ? 'HIGH_VOLATILITY'
        : chop >= 62.2 || (adxInfo.adx < 17 && spreadPct < 0.03)
        ? 'CHOPPY'
        : (rsi[i] >= 70 || rsi[i] <= 30) && (c.high >= swingHigh || c.low <= swingLow)
        ? 'REVERSAL_ZONE'
        : spreadPct < 0.03 || adxInfo.adx < 20
        ? 'RANGING'
        : 'TRENDING_NORMAL';

    const session = classifyUtcTradingSession(parseCandleUtcMs(c.datetime));
    const hist = macdLine[i] - macdSig[i];
    const prevHist = macdLine[i - 1] - macdSig[i - 1];

    const futureClose = closedCandles[i + horizon].close;
    if (futureClose === c.close) continue;
    const bullOutcome = futureClose > c.close;
    const bearOutcome = futureClose < c.close;

    const rangeC = Math.max(c.high - c.low, 1e-9);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const upperWick = c.high - Math.max(c.open, c.close);
    const notHeavyChop = chop < 62.5 || adxInfo.adx >= 19;
    const candlePattern = classifyCandleBarPattern(c, prev);
    const chartPattern =
      c.close > swingHigh || c.close < swingLow
        ? 'Range Breakout Structure'
        : condition === 'RANGING'
        ? 'Triangle / Wedge Compression'
        : 'Trend Channel';

    // Strategy 1: TREND_RIBBON (with ADX & non-overextended RSI filter)
    if (i - lastFiredByStrategy.TREND_RIBBON >= horizon && notHeavyChop && adxInfo.adx >= 17) {
      if (
        ema9[i] > ema21[i] &&
        ema21[i] > ema50[i] &&
        c.close > ema9[i] &&
        c.close > c.open &&
        rsi[i] >= 50 &&
        rsi[i] <= 71 &&
        upperWick / rangeC < 0.4
      ) {
        rawTrades.push({
          barIdx: i,
          strategy: 'TREND_RIBBON',
          side: 'CALL',
          session,
          condition,
          candlestickPattern: candlePattern,
          chartPattern,
          indicatorCombination: adxInfo.adx >= 22 ? 'EMA_RIBBON+ADX+MACD' : 'EMA_RIBBON+RSI',
          win: bullOutcome,
        });
        lastFiredByStrategy.TREND_RIBBON = i;
      } else if (
        ema9[i] < ema21[i] &&
        ema21[i] < ema50[i] &&
        c.close < ema9[i] &&
        c.close < c.open &&
        rsi[i] <= 50 &&
        rsi[i] >= 29 &&
        lowerWick / rangeC < 0.4
      ) {
        rawTrades.push({
          barIdx: i,
          strategy: 'TREND_RIBBON',
          side: 'PUT',
          session,
          condition,
          candlestickPattern: candlePattern,
          chartPattern,
          indicatorCombination: adxInfo.adx >= 22 ? 'EMA_RIBBON+ADX+MACD' : 'EMA_RIBBON+RSI',
          win: bearOutcome,
        });
        lastFiredByStrategy.TREND_RIBBON = i;
      }
    }

    // Strategy 2: STRUCTURE_BREAKOUT (skip traps & overextended exhaustion)
    if (i - lastFiredByStrategy.STRUCTURE_BREAKOUT >= horizon && chop < 63) {
      if (
        c.close > swingHigh &&
        prev.close <= swingHigh &&
        c.close > c.open &&
        upperWick / rangeC < 0.35 &&
        rsi[i] >= 50 &&
        rsi[i] <= 72
      ) {
        rawTrades.push({
          barIdx: i,
          strategy: 'STRUCTURE_BREAKOUT',
          side: 'CALL',
          session,
          condition,
          candlestickPattern: 'Range Breakout',
          chartPattern: 'Range Breakout Structure',
          indicatorCombination: 'BOS_BREAKOUT+EMA',
          win: bullOutcome,
        });
        lastFiredByStrategy.STRUCTURE_BREAKOUT = i;
      } else if (
        c.close < swingLow &&
        prev.close >= swingLow &&
        c.close < c.open &&
        lowerWick / rangeC < 0.35 &&
        rsi[i] <= 50 &&
        rsi[i] >= 28
      ) {
        rawTrades.push({
          barIdx: i,
          strategy: 'STRUCTURE_BREAKOUT',
          side: 'PUT',
          session,
          condition,
          candlestickPattern: 'Range Breakout',
          chartPattern: 'Range Breakout Structure',
          indicatorCombination: 'BOS_BREAKOUT+EMA',
          win: bearOutcome,
        });
        lastFiredByStrategy.STRUCTURE_BREAKOUT = i;
      }
    }

    // Strategy 3: MOMENTUM_CROSSOVER (MACD cross confirmed with EMA & non-extreme RSI)
    if (i - lastFiredByStrategy.MOMENTUM_CROSSOVER >= horizon && notHeavyChop) {
      if (hist > 0 && prevHist <= 0 && ema9[i] >= ema21[i] && rsi[i] >= 48 && rsi[i] <= 68 && upperWick / rangeC < 0.38) {
        rawTrades.push({
          barIdx: i,
          strategy: 'MOMENTUM_CROSSOVER',
          side: 'CALL',
          session,
          condition,
          candlestickPattern: candlePattern,
          chartPattern,
          indicatorCombination: 'RSI+MACD+EMA_MOMENTUM',
          win: bullOutcome,
        });
        lastFiredByStrategy.MOMENTUM_CROSSOVER = i;
      } else if (hist < 0 && prevHist >= 0 && ema9[i] <= ema21[i] && rsi[i] >= 32 && rsi[i] <= 52 && lowerWick / rangeC < 0.38) {
        rawTrades.push({
          barIdx: i,
          strategy: 'MOMENTUM_CROSSOVER',
          side: 'PUT',
          session,
          condition,
          candlestickPattern: candlePattern,
          chartPattern,
          indicatorCombination: 'RSI+MACD+EMA_MOMENTUM',
          win: bearOutcome,
        });
        lastFiredByStrategy.MOMENTUM_CROSSOVER = i;
      }
    }

    // Strategy 4: SR_REVERSION (rejection wick or oversold/overbought reclaim near S/R)
    if (i - lastFiredByStrategy.SR_REVERSION >= horizon) {
      const nearLow = atrVal > 0 ? c.low - swingLow <= atrVal * 0.75 : true;
      const nearHigh = atrVal > 0 ? swingHigh - c.high <= atrVal * 0.75 : true;
      if ((rsi[i] <= 34 || lowerWick > rangeC * 0.48) && nearLow && c.close > c.open && rsi[i] < 48) {
        rawTrades.push({
          barIdx: i,
          strategy: 'SR_REVERSION',
          side: 'CALL',
          session,
          condition,
          candlestickPattern: lowerWick > rangeC * 0.48 ? 'Pin / Rejection Wick' : candlePattern,
          chartPattern: 'Double/Triple Reversal',
          indicatorCombination: 'SR_REJECTION+RSI',
          win: bullOutcome,
        });
        lastFiredByStrategy.SR_REVERSION = i;
      } else if ((rsi[i] >= 66 || upperWick > rangeC * 0.48) && nearHigh && c.close < c.open && rsi[i] > 52) {
        rawTrades.push({
          barIdx: i,
          strategy: 'SR_REVERSION',
          side: 'PUT',
          session,
          condition,
          candlestickPattern: upperWick > rangeC * 0.48 ? 'Pin / Rejection Wick' : candlePattern,
          chartPattern: 'Double/Triple Reversal',
          indicatorCombination: 'SR_REJECTION+RSI',
          win: bearOutcome,
        });
        lastFiredByStrategy.SR_REVERSION = i;
      }
    }
  }

  if (rawTrades.length === 0) {
    return {outOfSampleTrades: [], inSampleTrades: [], inSampleCount: 0};
  }

  // Chronological bar split with explicit embargo gap of `horizon` bars so no label overlaps split
  const minBar = 40;
  const maxBar = closedCandles.length - horizon - 1;
  const splitBar = Math.floor(minBar + (maxBar - minBar) * 0.45);

  const inSample = rawTrades.filter((t) => t.barIdx + horizon < splitBar);
  const outOfSample = rawTrades.filter((t) => t.barIdx >= splitBar);

  return {
    outOfSampleTrades: outOfSample.map(({barIdx: _barIdx, ...t}) => t),
    inSampleTrades: inSample.map(({barIdx: _barIdx, ...t}) => t),
    inSampleCount: inSample.length,
  };
}

function summarizeStat(label: string, items: Array<{win: boolean}>): AdaptiveDimensionStat {
  const total = items.length;
  if (total === 0) {
    return {label, wins: 0, total: 0, winRate: null};
  }
  const wins = items.filter((i) => i.win).length;
  return {
    label,
    wins,
    total,
    winRate: Number(((wins / total) * 100).toFixed(1)),
  };
}

function settledSignalToRecord(sig: GeneratedSignalRecord): {
  symbol: string;
  timeframe: string;
  strategy: StrategyId;
  side: 'CALL' | 'PUT';
  session: TradingSessionName;
  condition: MarketConditionRegime;
  candlestickPattern: string;
  chartPattern: string;
  indicatorCombination: string;
  win: boolean;
} | null {
  if (sig.direction !== 'CALL' && sig.direction !== 'PUT') return null;
  const rt = sig.resultType;
  const isWin = rt === 'DIRECT_WIN' || rt === 'MTG_WIN' || (!rt && sig.outcome === 'WIN');
  const isLoss = rt === 'LOSS' || (!rt && sig.outcome === 'LOSS');
  if (!isWin && !isLoss) return null; // Never include PENDING or NO_DATA!

  const createdMs = Date.parse(sig.createdAt);
  const session = sig.adaptiveConfidence?.session ?? classifyUtcTradingSession(createdMs);
  const strategy = sig.strategyUsed || 'MOMENTUM_CROSSOVER';
  const condition =
    sig.adaptiveConfidence?.marketCondition ??
    classifyMarketConditionRegime({
      trendStrength: sig.metrics?.trendStrength ?? 'MODERATE',
      volatilityLevel: sig.metrics?.volatilityLevel ?? 'NORMAL',
      marketStructureBias: sig.metrics?.marketStructure?.bias ?? 'RANGING',
      adx14: sig.metrics?.adx14,
      rsiDivergence: sig.metrics?.rsiDivergence,
      marketStructureEvent: sig.metrics?.marketStructure?.lastEvent,
    });

  return {
    symbol: sig.symbol.toUpperCase(),
    timeframe: sig.timeframe,
    strategy,
    side: sig.direction,
    session,
    condition,
    candlestickPattern:
      sig.adaptiveConfidence?.dimensions?.candlestickPattern?.label ||
      normalizePatternCategory(sig.metrics?.patterns || []),
    chartPattern:
      sig.adaptiveConfidence?.dimensions?.chartPattern?.label ||
      normalizeChartPatternCategory(sig.advancedAnalysis?.intelligence?.chartPatterns || []),
    indicatorCombination:
      sig.adaptiveConfidence?.dimensions?.indicatorCombination?.label ||
      classifyIndicatorCombination({strategy, metrics: sig.metrics}),
    win: isWin,
  };
}

export function evaluateAdaptiveConfidence(params: {
  symbol: string;
  timeframe: AllowedTimeframe;
  direction: SignalDirection;
  closedCandles: Candle[];
  metrics: TechnicalMetrics;
  bullPoints: number;
  bearPoints: number;
  priceActionScore: number;
  historicalSignals?: GeneratedSignalRecord[];
  minSampleRequired?: number;
  nowMs?: number;
  mtfReport?: AdvancedAnalysisReport['mtf'];
  marketConditionOverride?: MarketConditionRegime;
  chartPatterns?: string[];
  smartEntryTiming?: SmartEntryTimingReport;
  newsFilter?: EconomicNewsFilterReport;
  mixMarketComparison?: DualMarketSourceComparison;
}): AdaptiveConfidenceReport {
  const {
    symbol,
    timeframe,
    direction,
    closedCandles,
    metrics,
    bullPoints,
    bearPoints,
    priceActionScore,
    historicalSignals = [],
    minSampleRequired = MIN_HISTORICAL_SAMPLE_SIZE,
    nowMs = Date.now(),
    mtfReport,
    marketConditionOverride,
    chartPatterns = [],
    smartEntryTiming,
    newsFilter,
    mixMarketComparison,
  } = params;

  const session = classifyUtcTradingSession(nowMs);
  const condition =
    marketConditionOverride ??
    classifyMarketConditionRegime({
      trendStrength: metrics.trendStrength,
      volatilityLevel: metrics.volatilityLevel,
      marketStructureBias: metrics.marketStructure.bias,
      adx14: metrics.adx14,
      rsiDivergence: metrics.rsiDivergence,
      marketStructureEvent: metrics.marketStructure.lastEvent,
    });
  const selectedStrategy = selectActiveStrategy(metrics, direction);
  const selectedStrategyLabel = STRATEGY_LABELS[selectedStrategy];
  const directionSide: AdaptiveConfidenceReport['directionSide'] =
    direction === 'CALL' ? 'CALL' : direction === 'PUT' ? 'PUT' : 'NEUTRAL';
  const activeCandlePattern = normalizePatternCategory(metrics.patterns);
  const activeChartPattern = normalizeChartPatternCategory(chartPatterns);
  const activeIndicatorCombo = classifyIndicatorCombination({strategy: selectedStrategy, metrics});

  // 1. Compute objective component scores (0 - 100)
  const netEdge = Math.abs(bullPoints - bearPoints);
  const indicatorAgreement = Math.max(25, Math.min(92, Math.round(44 + netEdge * 1.3)));

  let multiTimeframe = 50;
  if (mtfReport && mtfReport.availableCount > 0) {
    multiTimeframe =
      mtfReport.alignmentTier === 'STRONG'
        ? Math.max(78, Math.min(92, mtfReport.alignmentScore))
        : mtfReport.alignmentTier === 'CONFLICT'
        ? Math.min(35, Math.max(20, mtfReport.alignmentScore))
        : Math.max(45, Math.min(72, mtfReport.alignmentScore));
  } else {
    const mtfAligned =
      (direction === 'CALL' && metrics.higherTimeframeTrend === 'BULLISH') ||
      (direction === 'PUT' && metrics.higherTimeframeTrend === 'BEARISH');
    const mtfConflict =
      (direction === 'CALL' && metrics.higherTimeframeTrend === 'BEARISH') ||
      (direction === 'PUT' && metrics.higherTimeframeTrend === 'BULLISH');
    multiTimeframe =
      metrics.higherTimeframeTrend === 'UNAVAILABLE' ? 50 : mtfAligned ? 82 : mtfConflict ? 30 : 52;
  }

  const priceAction = Math.max(30, Math.min(90, Math.round(46 + priceActionScore * 1.6)));

  const structAligned =
    (direction === 'CALL' && metrics.marketStructure.bias === 'BULLISH') ||
    (direction === 'PUT' && metrics.marketStructure.bias === 'BEARISH');
  const marketStructure =
    metrics.marketStructure.bias === 'RANGING' ? 42 : structAligned ? 80 : 36;

  const volatilityCondition =
    condition === 'CHOPPY'
      ? 28
      : metrics.volatilityLevel === 'NORMAL'
      ? 78
      : metrics.volatilityLevel === 'HIGH'
      ? 60
      : metrics.volatilityLevel === 'LOW'
      ? 32
      : 38;

  const structuralScore = Math.max(
    36,
    Math.min(
      84,
      Math.round(
        indicatorAgreement * 0.34 +
          multiTimeframe * 0.18 +
          priceAction * 0.18 +
          marketStructure * 0.18 +
          volatilityCondition * 0.12,
      ),
    ),
  );
  // Map structural score to realistic prior probability [0.45, 0.75]
  const structuralProb = 0.45 + ((structuralScore - 36) / 48) * 0.30;
  const baselineConfidence = Math.round(structuralProb * 100);

  // 2. Out-of-sample walk-forward historical backtesting on closed candles
  const {outOfSampleTrades} = runOutOfSampleCandleBacktest({
    closedCandles,
    timeframe,
  });

  // 3. Verified settled outcomes from store.json (never pending / no-data)
  const settledRecords = historicalSignals
    .map(settledSignalToRecord)
    .filter((r): r is NonNullable<typeof r> => r !== null);
  const pairSettled = settledRecords.filter((r) => r.symbol === symbol.toUpperCase());
  const pairTfSettled = pairSettled.filter((r) => r.timeframe === timeframe);

  // Primary empirical dataset: matching (pair, timeframe) out-of-sample + settled records
  const pairTfSamples = [
    ...outOfSampleTrades.map((t) => ({
      strategy: t.strategy,
      side: t.side,
      session: t.session,
      condition: t.condition,
      candlestickPattern: t.candlestickPattern,
      chartPattern: t.chartPattern,
      indicatorCombination: t.indicatorCombination,
      timeframe,
      win: t.win,
      source: 'oos' as const,
    })),
    ...pairTfSettled.map((r) => ({
      strategy: r.strategy,
      side: r.side,
      session: r.session,
      condition: r.condition,
      candlestickPattern: r.candlestickPattern,
      chartPattern: r.chartPattern,
      indicatorCombination: r.indicatorCombination,
      timeframe: r.timeframe,
      win: r.win,
      source: 'live' as const,
    })),
  ];

  // Other-timeframe live settled records for this pair serve only as secondary pair fallback
  const combinedSamples = [
    ...pairTfSamples,
    ...pairSettled
      .filter((r) => r.timeframe !== timeframe)
      .map((r) => ({
        strategy: r.strategy,
        side: r.side,
        session: r.session,
        condition: r.condition,
        candlestickPattern: r.candlestickPattern,
        chartPattern: r.chartPattern,
        indicatorCombination: r.indicatorCombination,
        timeframe: r.timeframe,
        win: r.win,
        source: 'live' as const,
      })),
  ];

  const primaryPool = pairTfSamples.length >= minSampleRequired ? pairTfSamples : combinedSamples;

  const strategyTfSamples =
    selectedStrategy === 'NO_SETUP'
      ? pairTfSamples
      : pairTfSamples.filter((s) => s.strategy === selectedStrategy);
  const strategySamples =
    strategyTfSamples.length >= 4
      ? strategyTfSamples
      : selectedStrategy === 'NO_SETUP'
      ? combinedSamples
      : combinedSamples.filter((s) => s.strategy === selectedStrategy);

  const sessionSamples = pairTfSamples.filter((s) => s.session === session);
  const tfSamples = pairTfSamples;
  const conditionSamples = pairTfSamples.filter((s) => s.condition === condition);
  const sideSamples =
    directionSide === 'NEUTRAL' ? pairTfSamples : pairTfSamples.filter((s) => s.side === directionSide);
  const candlePatternSamples = primaryPool.filter((s) => s.candlestickPattern === activeCandlePattern);
  const chartPatternSamples = primaryPool.filter((s) => s.chartPattern === activeChartPattern);
  const indicatorComboSamples = primaryPool.filter((s) => s.indicatorCombination === activeIndicatorCombo);
  const strategyRegimeSamples =
    selectedStrategy === 'NO_SETUP'
      ? conditionSamples
      : primaryPool.filter((s) => s.strategy === selectedStrategy && s.condition === condition);

  const contextualSamples =
    directionSide !== 'NEUTRAL'
      ? pairTfSamples.filter(
          (s) =>
            (s.strategy === selectedStrategy && s.side === directionSide) ||
            (s.session === session && s.side === directionSide),
        )
      : pairTfSamples;

  // Identify underperforming strategies & best strategy for active regime
  const underperformingStrategies: string[] = [];
  let bestStrategyForRegime: AdaptiveConfidenceReport['bestStrategyForRegime'];
  const strategyCandidates: StrategyId[] = [
    'TREND_RIBBON',
    'STRUCTURE_BREAKOUT',
    'MOMENTUM_CROSSOVER',
    'SR_REVERSION',
  ];
  let bestWr = -1;
  let bestLabel = STRATEGY_LABELS[selectedStrategy];
  let bestSampleSize = 0;

  for (const stratId of strategyCandidates) {
    const sAll = primaryPool.filter((x) => x.strategy === stratId);
    if (sAll.length >= 6) {
      const wr = (sAll.filter((x) => x.win).length / sAll.length) * 100;
      if (wr < 48) {
        underperformingStrategies.push(`${STRATEGY_LABELS[stratId]} (${wr.toFixed(1)}% over ${sAll.length})`);
      }
    }
    const sReg = primaryPool.filter((x) => x.strategy === stratId && x.condition === condition);
    if (sReg.length >= 4) {
      const wrReg = (sReg.filter((x) => x.win).length / sReg.length) * 100;
      if (wrReg > bestWr) {
        bestWr = wrReg;
        bestLabel = STRATEGY_LABELS[stratId];
        bestSampleSize = sReg.length;
      }
    }
  }
  if (bestWr >= 0 && bestSampleSize >= 4) {
    bestStrategyForRegime = {
      strategyLabel: bestLabel,
      winRate: Number(bestWr.toFixed(1)),
      sampleSize: bestSampleSize,
    };
  }

  const sampleCount = pairTfSamples.length > 0 ? pairTfSamples.length : combinedSamples.length;
  const insufficientSample = sampleCount < minSampleRequired || direction === 'NO TRADE';
  const learned = !insufficientSample;

  let historicalWinRate: number | null = null;
  let historicalEdge = 50;
  let adjustmentDelta = 0;
  let calibratedProb = 0.5 + (structuralProb - 0.5) * 0.5;

  if (primaryPool.length > 0) {
    const rawWins = primaryPool.filter((s) => s.win).length;
    historicalWinRate = Number(((rawWins / primaryPool.length) * 100).toFixed(1));
  }

  if (learned && primaryPool.length > 0) {
    // Empirical Bayesian smoothing centered around neutral 50% (weight=8) so small samples don't overfit
    const bayes = (arr: Array<{win: boolean}>, prior = 0.5, weight = 8) => {
      const w = arr.filter((x) => x.win).length;
      return (w + prior * weight) / (arr.length + weight);
    };

    const tfOverallRate = bayes(primaryPool, 0.5, 8);
    const stratRate = strategySamples.length >= 4 ? bayes(strategySamples, tfOverallRate, 6) : tfOverallRate;
    const sessRate = sessionSamples.length >= 4 ? bayes(sessionSamples, tfOverallRate, 6) : tfOverallRate;
    const sideRate = sideSamples.length >= 4 ? bayes(sideSamples, tfOverallRate, 6) : tfOverallRate;
    const regStratRate =
      strategyRegimeSamples.length >= 4 ? bayes(strategyRegimeSamples, stratRate, 5) : stratRate;
    const comboRate =
      indicatorComboSamples.length >= 4 ? bayes(indicatorComboSamples, stratRate, 5) : stratRate;
    const ctxRate = contextualSamples.length >= 4 ? bayes(contextualSamples, stratRate, 5) : stratRate;

    const empiricalProb =
      stratRate * 0.30 +
      regStratRate * 0.16 +
      comboRate * 0.12 +
      ctxRate * 0.16 +
      tfOverallRate * 0.10 +
      sideRate * 0.08 +
      sessRate * 0.08;

    historicalEdge = Math.round(empiricalProb * 100);
    // Anchor calibrated confidence directly to empirical out-of-sample + settled win rate (68%) + structural quality (32%)
    calibratedProb = empiricalProb * 0.68 + structuralProb * 0.32;

    // Hard empirical ceiling if specific strategy win rate is poor (< 48% on >= 6 samples)
    if (strategySamples.length >= 6) {
      const rawStratWr = strategySamples.filter((s) => s.win).length / strategySamples.length;
      if (rawStratWr < 0.48) {
        calibratedProb = Math.min(calibratedProb, 0.52);
      }
    }
    if (strategyRegimeSamples.length >= 6) {
      const regWr = strategyRegimeSamples.filter((s) => s.win).length / strategyRegimeSamples.length;
      if (regWr < 0.45) {
        calibratedProb = Math.min(calibratedProb, 0.50);
      }
    }
    adjustmentDelta = Math.round(calibratedProb * 100) - baselineConfidence;
  }

  let rawCalibrated =
    direction === 'NO TRADE'
      ? 0
      : Math.max(38, Math.min(86, Math.round(calibratedProb * 100)));

  if (direction !== 'NO TRADE') {
    if (typeof mtfReport?.confidenceAdjustment === 'number') {
      rawCalibrated += mtfReport.confidenceAdjustment;
    }
    if (smartEntryTiming) {
      if (smartEntryTiming.quality === 'OPTIMAL') rawCalibrated += 3;
      else if (smartEntryTiming.quality === 'LATE_OR_EXTENDED') rawCalibrated -= 8;
      else if (smartEntryTiming.quality === 'REJECTED') rawCalibrated -= 14;
    }
    if (newsFilter?.status === 'SPIKE_DETECTED') {
      rawCalibrated = Math.min(rawCalibrated - 8, 60);
    }
    if (mixMarketComparison?.agreementStatus === 'MINOR_DISAGREEMENT') {
      rawCalibrated -= 4;
    } else if (mixMarketComparison?.agreementStatus === 'MODERATE_DISAGREEMENT') {
      rawCalibrated = Math.min(rawCalibrated - 9, 64);
    }
    if (condition === 'CHOPPY') {
      rawCalibrated = Math.min(rawCalibrated, 56);
    }
    rawCalibrated = Math.max(36, Math.min(88, Math.round(rawCalibrated)));
    adjustmentDelta = rawCalibrated - baselineConfidence;
  }

  const explanation =
    direction === 'NO TRADE'
      ? 'No qualifying setup confirmed; stand aside without forcing a trade.'
      : insufficientSample
      ? `Limited historical evidence (${sampleCount}/${minSampleRequired} out-of-sample trades for ${symbol} ${timeframe}). Confidence kept conservative near neutral prior.`
      : `Calibrated across ${outOfSampleTrades.length} embargo-separated OOS trades + ${pairTfSettled.length} verified live outcomes across 8 dimensions (${symbol} ${timeframe}, ${selectedStrategyLabel}, ${condition}, win rate ${historicalWinRate}%).`;

  return {
    learned,
    insufficientSample,
    minSampleRequired,
    sampleCount,
    outOfSampleTrades: outOfSampleTrades.length,
    settledHistoryTrades: pairSettled.length,
    selectedStrategy,
    selectedStrategyLabel,
    session,
    marketCondition: condition,
    directionSide,
    historicalWinRate,
    calibratedConfidence: rawCalibrated,
    baselineConfidence,
    adjustmentDelta,
    componentScores: {
      indicatorAgreement,
      multiTimeframe,
      priceAction,
      marketStructure,
      volatilityCondition,
      historicalEdge,
    },
    dimensions: {
      pair: summarizeStat(symbol, primaryPool),
      session: summarizeStat(session, sessionSamples),
      strategy: summarizeStat(selectedStrategyLabel, strategySamples),
      timeframe: summarizeStat(timeframe, tfSamples),
      condition: summarizeStat(condition, conditionSamples),
      direction: summarizeStat(directionSide, sideSamples),
      candlestickPattern: summarizeStat(activeCandlePattern, candlePatternSamples),
      chartPattern: summarizeStat(activeChartPattern, chartPatternSamples),
      regime: summarizeStat(condition, conditionSamples),
      indicatorCombination: summarizeStat(activeIndicatorCombo, indicatorComboSamples),
      strategyByRegime: summarizeStat(`${selectedStrategyLabel} @ ${condition}`, strategyRegimeSamples),
    },
    ...(underperformingStrategies.length > 0 ? {underperformingStrategies} : {}),
    ...(bestStrategyForRegime ? {bestStrategyForRegime} : {}),
    explanation,
  };
}

