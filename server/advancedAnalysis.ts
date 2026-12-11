import {
  getTimeframeMs,
  parseCandleUtcMs,
  partitionCandlesByClose,
} from './candleConfirmation.ts';
import type {AllowedTimeframe} from './twelveData.ts';
import type {
  AdaptiveConfidenceReport,
  AdvancedAnalysisReport,
  Candle,
  DualApiVerification,
  EconomicNewsFilterReport,
  GeneratedSignalRecord,
  MarketConditionRegime,
  MarketRegime6,
  MtfTargetTimeframe,
  MultiTimeframeSnapshot,
  SignalDirection,
  SmartEntryTimingReport,
  TechnicalMetrics,
  TradingSessionName,
} from './types.ts';

export function emaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export function smaLast(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

export function computeRsiSeries(closes: number[], period = 14): number[] {
  const out = new Array<number>(closes.length).fill(50);
  if (closes.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gainSum += d;
    else lossSum -= d;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function computeRsi14(closes: number[]): number {
  if (closes.length < 15) return 50;
  const series = computeRsiSeries(closes, 14);
  return Number((series[series.length - 1] ?? 50).toFixed(2));
}

export function computeWilderAtrSeries(candles: Candle[], period = 14): number[] {
  const out = new Array<number>(candles.length).fill(0);
  if (candles.length < 2) return out;
  const trs: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    trs.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
  }
  const initLen = Math.min(period, trs.length - 1);
  if (initLen <= 0) return out;
  let atr = trs.slice(1, initLen + 1).reduce((a, b) => a + b, 0) / initLen;
  for (let i = 1; i <= initLen; i++) {
    out[i] = atr;
  }
  for (let i = initLen + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    out[i] = atr;
  }
  return out;
}

export function computeAtr14(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const series = computeWilderAtrSeries(candles, period);
  return series[series.length - 1] ?? 0;
}

export function computeMacd(closes: number[]): {line: number; signal: number; histogram: number; prevHistogram: number} {
  if (closes.length < 26) {
    return {line: 0, signal: 0, histogram: 0, prevHistogram: 0};
  }
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const macdLine = ema12.map((v, idx) => v - ema26[idx]);
  const signalSeries = emaSeries(macdLine, 9);
  const lastIdx = macdLine.length - 1;
  const prevIdx = Math.max(0, lastIdx - 1);
  return {
    line: macdLine[lastIdx],
    signal: signalSeries[lastIdx],
    histogram: macdLine[lastIdx] - signalSeries[lastIdx],
    prevHistogram: macdLine[prevIdx] - signalSeries[prevIdx],
  };
}

export function computeBollingerBands(closes: number[], period = 20, mult = 2) {
  const slice = closes.slice(-Math.min(period, closes.length));
  const mean = slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
  const variance = slice.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(1, slice.length);
  const std = Math.sqrt(variance);
  const upper = mean + mult * std;
  const lower = mean - mult * std;
  const widthPct = mean > 0 ? ((upper - lower) / mean) * 100 : 0;
  return {upper, middle: mean, lower, widthPct: Number(widthPct.toFixed(3))};
}

export function computeStochastic(candles: Candle[], kPeriod = 14, smooth = 3): {k: number; d: number} {
  if (candles.length < kPeriod + smooth) return {k: 50, d: 50};
  const kValues: number[] = [];
  for (let i = kPeriod - 1; i < candles.length; i++) {
    const window = candles.slice(i - kPeriod + 1, i + 1);
    const highest = Math.max(...window.map((c) => c.high));
    const lowest = Math.min(...window.map((c) => c.low));
    const close = candles[i].close;
    const rawK = highest === lowest ? 50 : ((close - lowest) / (highest - lowest)) * 100;
    kValues.push(rawK);
  }
  const smoothedK: number[] = [];
  for (let i = smooth - 1; i < kValues.length; i++) {
    const avg = kValues.slice(i - smooth + 1, i + 1).reduce((a, b) => a + b, 0) / smooth;
    smoothedK.push(avg);
  }
  const latestK = smoothedK[smoothedK.length - 1] ?? 50;
  const dSlice = smoothedK.slice(-smooth);
  const latestD = dSlice.reduce((a, b) => a + b, 0) / Math.max(1, dSlice.length);
  return {k: Number(latestK.toFixed(2)), d: Number(latestD.toFixed(2))};
}

export function computeChopIndex(candles: Candle[], period = 14): number {
  if (candles.length < period + 2) return 50;
  const chopWin = candles.slice(-(period + 1));
  let trSum = 0;
  for (let i = 1; i < chopWin.length; i++) {
    const c = chopWin[i];
    const p = chopWin[i - 1];
    trSum += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  const maxH = Math.max(...chopWin.slice(1).map((c) => c.high));
  const minL = Math.min(...chopWin.slice(1).map((c) => c.low));
  const span = Math.max(maxH - minL, 1e-9);
  const ratio = trSum / span;
  if (ratio <= 0) return 50;
  return Number(Math.max(0, Math.min(100, (100 * Math.log10(ratio)) / Math.log10(period))).toFixed(1));
}

/**
 * 14. ADX(14), +DI(14), -DI(14) using Wilder's smoothing.
 */
export function computeAdx14(candles: Candle[], period = 14): {
  adx: number;
  plusDi: number;
  minusDi: number;
} {
  if (candles.length < period + 2) {
    return {adx: 0, plusDi: 0, minusDi: 0};
  }

  const trList: number[] = [];
  const plusDmList: number[] = [];
  const minusDmList: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close),
    );
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;

    trList.push(tr);
    plusDmList.push(plusDm);
    minusDmList.push(minusDm);
  }

  let smoothTr = trList.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothPlus = plusDmList.slice(0, period).reduce((a, b) => a + b, 0);
  let smoothMinus = minusDmList.slice(0, period).reduce((a, b) => a + b, 0);

  const dxSeries: number[] = [];
  let lastPlusDi = smoothTr > 0 ? (smoothPlus / smoothTr) * 100 : 0;
  let lastMinusDi = smoothTr > 0 ? (smoothMinus / smoothTr) * 100 : 0;
  if (lastPlusDi + lastMinusDi > 0) {
    dxSeries.push((Math.abs(lastPlusDi - lastMinusDi) / (lastPlusDi + lastMinusDi)) * 100);
  }

  for (let i = period; i < trList.length; i++) {
    smoothTr = smoothTr - smoothTr / period + trList[i];
    smoothPlus = smoothPlus - smoothPlus / period + plusDmList[i];
    smoothMinus = smoothMinus - smoothMinus / period + minusDmList[i];

    const plusDi = smoothTr > 0 ? (smoothPlus / smoothTr) * 100 : 0;
    const minusDi = smoothTr > 0 ? (smoothMinus / smoothTr) * 100 : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
    dxSeries.push(dx);
    lastPlusDi = plusDi;
    lastMinusDi = minusDi;
  }

  if (dxSeries.length === 0) {
    return {adx: 0, plusDi: Number(lastPlusDi.toFixed(2)), minusDi: Number(lastMinusDi.toFixed(2))};
  }

  const initWindow = Math.min(period, dxSeries.length);
  let adx = dxSeries.slice(0, initWindow).reduce((a, b) => a + b, 0) / initWindow;
  for (let i = initWindow; i < dxSeries.length; i++) {
    adx = (adx * (period - 1) + dxSeries[i]) / period;
  }

  return {
    adx: Number(Math.max(0, Math.min(100, adx)).toFixed(2)),
    plusDi: Number(lastPlusDi.toFixed(2)),
    minusDi: Number(lastMinusDi.toFixed(2)),
  };
}

/**
 * 17. Stochastic RSI (14, 14, 3, 3)
 */
export function computeStochRsi(
  closes: number[],
  period = 14,
  smoothK = 3,
  smoothD = 3,
): {k: number; d: number} {
  if (closes.length < period * 2 + smoothK + smoothD) {
    return {k: 50, d: 50};
  }
  const rsiSeries = computeRsiSeries(closes, period);
  const rawStoch: number[] = [];
  for (let i = period * 2 - 1; i < rsiSeries.length; i++) {
    const win = rsiSeries.slice(i - period + 1, i + 1);
    const minR = Math.min(...win);
    const maxR = Math.max(...win);
    rawStoch.push(maxR === minR ? 50 : ((rsiSeries[i] - minR) / (maxR - minR)) * 100);
  }
  const kSeries: number[] = [];
  for (let i = smoothK - 1; i < rawStoch.length; i++) {
    kSeries.push(rawStoch.slice(i - smoothK + 1, i + 1).reduce((a, b) => a + b, 0) / smoothK);
  }
  const latestK = kSeries[kSeries.length - 1] ?? 50;
  const dSlice = kSeries.slice(-smoothD);
  const latestD =
    dSlice.length > 0 ? dSlice.reduce((a, b) => a + b, 0) / dSlice.length : latestK;

  return {
    k: Number(Math.max(0, Math.min(100, latestK)).toFixed(2)),
    d: Number(Math.max(0, Math.min(100, latestD)).toFixed(2)),
  };
}

/**
 * 11. RSI Divergence Detection (Bullish / Bearish / None)
 */
export function detectRsiDivergence(candles: Candle[]): 'BULLISH' | 'BEARISH' | 'NONE' {
  if (candles.length < 36) return 'NONE';
  const window = candles.slice(-45);
  const closes = window.map((c) => c.close);
  const rsi = computeRsiSeries(closes, 14);

  const swingLows: Array<{idx: number; price: number; rsi: number}> = [];
  const swingHighs: Array<{idx: number; price: number; rsi: number}> = [];

  for (let i = 16; i < window.length - 2; i++) {
    if (window[i].low <= window[i - 1].low && window[i].low <= window[i + 1].low && window[i].low <= window[i - 2].low) {
      swingLows.push({idx: i, price: window[i].low, rsi: rsi[i]});
    }
    if (window[i].high >= window[i - 1].high && window[i].high >= window[i + 1].high && window[i].high >= window[i - 2].high) {
      swingHighs.push({idx: i, price: window[i].high, rsi: rsi[i]});
    }
  }

  if (swingLows.length >= 2) {
    const prev = swingLows[swingLows.length - 2];
    const curr = swingLows[swingLows.length - 1];
    if (curr.idx - prev.idx >= 3 && curr.price < prev.price && curr.rsi > prev.rsi + 2.5) {
      return 'BULLISH';
    }
  }
  if (swingHighs.length >= 2) {
    const prev = swingHighs[swingHighs.length - 2];
    const curr = swingHighs[swingHighs.length - 1];
    if (curr.idx - prev.idx >= 3 && curr.price > prev.price && curr.rsi < prev.rsi - 2.5) {
      return 'BEARISH';
    }
  }
  return 'NONE';
}

/**
 * 16. Bollinger Bands Squeeze Detection
 */
export function detectBollingerSqueeze(closes: number[], period = 20): boolean {
  if (closes.length < period + 15) return false;
  const widths: number[] = [];
  for (let i = period; i <= closes.length; i++) {
    const win = closes.slice(i - period, i);
    const mean = win.reduce((a, b) => a + b, 0) / win.length;
    if (mean <= 0) continue;
    const variance = win.reduce((acc, v) => acc + (v - mean) ** 2, 0) / win.length;
    const std = Math.sqrt(variance);
    widths.push(((4 * std) / mean) * 100);
  }
  if (widths.length < 10) return false;
  const currentWidth = widths[widths.length - 1];
  const sorted = [...widths.slice(-25)].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return median > 0 && currentWidth <= median * 0.72;
}

/**
 * 18. VWAP Analysis — STRICTLY computed only when volume is genuinely available;
 * returns null / UNAVAILABLE when feed supplies no volume. Never invents synthetic volume.
 */
export function computeRealVwap(
  candles: Candle[],
  volumeAvailable: boolean,
): {vwap: number | null; status: 'AVAILABLE' | 'UNAVAILABLE'; position: 'ABOVE' | 'BELOW' | 'UNAVAILABLE'} {
  if (!volumeAvailable) {
    return {vwap: null, status: 'UNAVAILABLE', position: 'UNAVAILABLE'};
  }
  const sessionBars = candles.slice(-40);
  let cumPV = 0;
  let cumV = 0;
  for (const c of sessionBars) {
    if (typeof c.volume !== 'number' || !Number.isFinite(c.volume) || c.volume <= 0) continue;
    const typical = (c.high + c.low + c.close) / 3;
    cumPV += typical * c.volume;
    cumV += c.volume;
  }
  if (cumV <= 0) {
    return {vwap: null, status: 'UNAVAILABLE', position: 'UNAVAILABLE'};
  }
  const vwap = cumPV / cumV;
  const lastClose = candles[candles.length - 1]?.close ?? vwap;
  return {
    vwap: Number(vwap.toFixed(6)),
    status: 'AVAILABLE',
    position: lastClose >= vwap ? 'ABOVE' : 'BELOW',
  };
}

/**
 * 5, 6, 7, 8: Smart Money Concepts — Supply/Demand Zones, Order Blocks, FVG, Liquidity Sweeps
 */
export function detectSmartMoneyConcepts(candles: Candle[], atr14: number) {
  const window = candles.slice(-50);
  const supplyZones: Array<{low: number; high: number; strength: string}> = [];
  const demandZones: Array<{low: number; high: number; strength: string}> = [];
  const orderBlocks: Array<{type: 'BULLISH' | 'BEARISH'; low: number; high: number}> = [];
  const fairValueGaps: Array<{type: 'BULLISH' | 'BEARISH'; low: number; high: number}> = [];

  const minDisplacement = Math.max(atr14 * 0.9, 1e-7);

  for (let i = 2; i < window.length - 1; i++) {
    const prev = window[i - 1];
    const cur = window[i];
    const next = window[i + 1];

    // Fair Value Gap (3-candle imbalance: prev -> cur -> next)
    if (prev.high < next.low && next.low - prev.high > atr14 * 0.12) {
      fairValueGaps.push({type: 'BULLISH', low: prev.high, high: next.low});
    } else if (prev.low > next.high && prev.low - next.high > atr14 * 0.12) {
      fairValueGaps.push({type: 'BEARISH', low: next.high, high: prev.low});
    }

    // Order Blocks & Supply/Demand Origin Zones
    const nextBody = Math.abs(next.close - next.open);
    if (cur.close < cur.open && next.close > next.open && nextBody >= minDisplacement && next.close > cur.high) {
      orderBlocks.push({type: 'BULLISH', low: cur.low, high: cur.high});
      demandZones.push({
        low: cur.low,
        high: Math.max(cur.open, cur.close),
        strength: nextBody >= minDisplacement * 1.4 ? 'STRONG' : 'MODERATE',
      });
    } else if (cur.close > cur.open && next.close < next.open && nextBody >= minDisplacement && next.close < cur.low) {
      orderBlocks.push({type: 'BEARISH', low: cur.low, high: cur.high});
      supplyZones.push({
        low: Math.min(cur.open, cur.close),
        high: cur.high,
        strength: nextBody >= minDisplacement * 1.4 ? 'STRONG' : 'MODERATE',
      });
    }
  }

  // Liquidity Sweep detection on latest closed/active bars
  let liquiditySweeps: {detected: boolean; side: 'BUY_SIDE' | 'SELL_SIDE' | 'NONE'; note: string} = {
    detected: false,
    side: 'NONE',
    note: 'No recent stop-run sweep detected',
  };

  if (window.length >= 22) {
    const prior = window.slice(-22, -2);
    const priorHigh = Math.max(...prior.map((c) => c.high));
    const priorLow = Math.min(...prior.map((c) => c.low));
    const latest = window[window.length - 1];
    const prevBar = window[window.length - 2];

    for (const bar of [prevBar, latest]) {
      if (bar.low < priorLow && bar.close > priorLow) {
        liquiditySweeps = {
          detected: true,
          side: 'SELL_SIDE',
          note: `Sell-side liquidity sweep below ${priorLow.toFixed(5)} with rejection reclaim`,
        };
      } else if (bar.high > priorHigh && bar.close < priorHigh) {
        liquiditySweeps = {
          detected: true,
          side: 'BUY_SIDE',
          note: `Buy-side liquidity sweep above ${priorHigh.toFixed(5)} with rejection`,
        };
      }
    }
  }

  return {
    supplyZones: supplyZones.slice(-3),
    demandZones: demandZones.slice(-3),
    orderBlocks: orderBlocks.slice(-4),
    fairValueGaps: fairValueGaps.slice(-4),
    liquiditySweeps,
  };
}

export function detectFalseBreakoutTrap(candles: Candle[]): {
  detected: boolean;
  side: 'BULL_TRAP' | 'BEAR_TRAP' | 'NONE';
  note: string;
} {
  if (candles.length < 15) {
    return {detected: false, side: 'NONE', note: 'No immediate false breakout trap detected'};
  }
  const refBars = candles.slice(-18, -2);
  const refHigh = Math.max(...refBars.map((c) => c.high));
  const refLow = Math.min(...refBars.map((c) => c.low));
  const prev = candles[candles.length - 2];
  const latest = candles[candles.length - 1];
  const barRange = Math.max(latest.high - latest.low, 1e-9);
  const upperWick = latest.high - Math.max(latest.open, latest.close);
  const lowerWick = Math.min(latest.open, latest.close) - latest.low;

  if (latest.high > refHigh && latest.close < refHigh && upperWick / barRange >= 0.36) {
    return {
      detected: true,
      side: 'BULL_TRAP',
      note: 'Bull trap / failed upside breakout wick above swing high',
    };
  }
  if (prev.close > refHigh && latest.close < refHigh) {
    return {
      detected: true,
      side: 'BULL_TRAP',
      note: '2-bar bull trap / failed upside breakout closing back below resistance',
    };
  }
  if (latest.low < refLow && latest.close > refLow && lowerWick / barRange >= 0.36) {
    return {
      detected: true,
      side: 'BEAR_TRAP',
      note: 'Bear trap / failed downside breakdown wick below swing low',
    };
  }
  if (prev.close < refLow && latest.close > refLow) {
    return {
      detected: true,
      side: 'BEAR_TRAP',
      note: '2-bar bear trap / failed downside breakdown reclaiming support',
    };
  }
  return {detected: false, side: 'NONE', note: 'No immediate false breakout trap detected'};
}

export interface ScheduledEconomicEventInput {
  title: string;
  currency: string;
  impact: 'HIGH' | 'MEDIUM';
  scheduledTimeUtc: string;
}

const MONITORED_EVENT_CATEGORIES = [
  'NFP',
  'CPI',
  'Inflation Reports',
  'Interest Rate Decisions',
  'Central Bank Announcements',
  'Employment Reports',
];

export function extractAffectedCurrencies(symbol: string): string[] {
  const cleaned = symbol.toUpperCase().replace(/[^A-Z/]/g, '');
  if (cleaned.includes('/')) {
    return Array.from(
      new Set(
        cleaned
          .split('/')
          .map((s) => s.trim())
          .filter((s) => s.length >= 2 && s.length <= 5),
      ),
    );
  }
  if (/^[A-Z]{6}$/.test(cleaned)) {
    return [cleaned.slice(0, 3), cleaned.slice(3, 6)];
  }
  if (cleaned.startsWith('XAU') || cleaned.startsWith('XAG')) {
    return [cleaned.slice(0, 3), 'USD'];
  }
  return cleaned ? [cleaned, 'USD'] : ['USD'];
}

function readOptionalEnvEconomicEvents(): ScheduledEconomicEventInput[] | null {
  const raw = (process.env.ECONOMIC_CALENDAR_JSON || '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (ev): ev is ScheduledEconomicEventInput =>
        Boolean(ev) &&
        typeof ev.title === 'string' &&
        typeof ev.currency === 'string' &&
        (ev.impact === 'HIGH' || ev.impact === 'MEDIUM') &&
        typeof ev.scheduledTimeUtc === 'string' &&
        Number.isFinite(Date.parse(ev.scheduledTimeUtc)),
    );
    return valid;
  } catch {
    return null;
  }
}

/**
 * 5. Economic News & Event Filter:
 * - Maps currency exposure (e.g., EUR/USD -> EUR, USD) and monitors NFP, CPI, Inflation, Rates, Central Banks, Employment.
 * - Never fabricates event names or publication times when no verified calendar source is connected.
 * - Explicitly distinguishes SCHEDULED_EVENT_RISK vs UNEXPECTED_VOLATILITY_SPIKE.
 */
export function evaluateEconomicNewsRisk(params: {
  symbol: string;
  atrSpikeRatio: number;
  volatilityLevel: TechnicalMetrics['volatilityLevel'];
  nowMs?: number;
  calendarEvents?: ScheduledEconomicEventInput[] | null;
}): EconomicNewsFilterReport {
  const {symbol, atrSpikeRatio, volatilityLevel, nowMs = Date.now()} = params;
  const affectedCurrencies = extractAffectedCurrencies(symbol);
  const suppliedEvents =
    params.calendarEvents !== undefined ? params.calendarEvents : readOptionalEnvEconomicEvents();
  const hasCalendarFeed = Array.isArray(suppliedEvents);

  const nearbyEvents = hasCalendarFeed
    ? suppliedEvents
        .filter((ev) => affectedCurrencies.includes(ev.currency.toUpperCase()))
        .map((ev) => {
          const evMs = Date.parse(ev.scheduledTimeUtc);
          const minutesAway = Math.round((evMs - nowMs) / 60_000);
          return {
            title: ev.title,
            currency: ev.currency.toUpperCase(),
            impact: ev.impact,
            scheduledTimeUtc: new Date(evMs).toISOString(),
            minutesAway,
          };
        })
        .filter((ev) => Math.abs(ev.minutesAway) <= 45)
        .sort((a, b) => Math.abs(a.minutesAway) - Math.abs(b.minutesAway))
    : [];

  const unexpectedSpike = atrSpikeRatio >= 2.25 || volatilityLevel === 'EXTREME';
  const hasScheduledHighImpact = nearbyEvents.some((ev) => ev.impact === 'HIGH' || Math.abs(ev.minutesAway) <= 20);
  const status: EconomicNewsFilterReport['status'] =
    hasScheduledHighImpact || unexpectedSpike ? 'SPIKE_DETECTED' : 'CLEAR';

  const riskType: NonNullable<EconomicNewsFilterReport['riskType']> = hasScheduledHighImpact
    ? 'SCHEDULED_EVENT_RISK'
    : unexpectedSpike
    ? 'UNEXPECTED_VOLATILITY_SPIKE'
    : 'NONE';

  const calendarStatus: NonNullable<EconomicNewsFilterReport['calendarStatus']> = hasCalendarFeed
    ? 'AVAILABLE'
    : 'UNAVAILABLE';
  const calendarNote = hasCalendarFeed
    ? nearbyEvents.length > 0
      ? `${nearbyEvents.length} scheduled economic event(s) near window for ${affectedCurrencies.join('/')}.`
      : `Connected calendar clear within +/-45m for ${affectedCurrencies.join('/')}.`
    : `External economic calendar feed UNAVAILABLE for ${affectedCurrencies.join('/')} (${MONITORED_EVENT_CATEGORIES.join(', ')} monitored via volatility shock only; event times not fabricated).`;

  const note =
    riskType === 'SCHEDULED_EVENT_RISK'
      ? `Scheduled high-impact release near window (${nearbyEvents[0].title} [${nearbyEvents[0].currency}] in ${nearbyEvents[0].minutesAway}m) & impulse ${atrSpikeRatio}x ATR14`
      : riskType === 'UNEXPECTED_VOLATILITY_SPIKE'
      ? `Unexpected market volatility spike (${atrSpikeRatio}x ATR14, ${volatilityLevel}) detected — ${hasCalendarFeed ? 'no nearby scheduled release' : 'calendar unavailable'}`
      : `Normal price impulse (${atrSpikeRatio}x ATR14) — ${hasCalendarFeed ? 'scheduled calendar clear' : 'no abnormal volatility shock; live calendar feed unavailable'}`;

  return {
    status,
    atrSpikeRatio,
    note,
    calendarStatus,
    riskType,
    affectedCurrencies,
    monitoredEventCategories: [...MONITORED_EVENT_CATEGORIES],
    ...(nearbyEvents.length > 0 ? {scheduledEvents: nearbyEvents.slice(0, 4)} : {}),
    calendarNote,
  };
}

/**
 * 2. Market Regime Detection Engine (6 explicit regimes + Reversal vs Pullback distinction).
 */
export function detectMarketRegime6(params: {
  candles: Candle[];
  metrics: TechnicalMetrics;
  adx14: number;
  plusDi: number;
  minusDi: number;
  chopIndex: number;
  atrSpikeRatio: number;
  falseBreakoutDetected: boolean;
  momentumExhaustion: 'BULLISH_EXHAUSTION' | 'BEARISH_EXHAUSTION' | 'NONE';
  mtf?: AdvancedAnalysisReport['mtf'];
}): {
  marketRegimeCode: MarketRegime6;
  marketConditionRegime: MarketConditionRegime;
  marketRegimeLabel: string;
  regimeDetail: string;
  reversalVsPullback: {
    classification: 'ACTUAL_REVERSAL' | 'TEMPORARY_PULLBACK' | 'NEUTRAL';
    confidenceNote: string;
  };
} {
  const {
    candles,
    metrics,
    adx14,
    plusDi,
    minusDi,
    chopIndex,
    atrSpikeRatio,
    falseBreakoutDetected,
    momentumExhaustion,
    mtf,
  } = params;

  const closes = candles.map((c) => c.close);
  const ema20Arr = emaSeries(closes, 20);
  const emaSlopeDelta =
    ema20Arr.length >= 5 && ema20Arr[ema20Arr.length - 5] > 0
      ? ((ema20Arr[ema20Arr.length - 1] - ema20Arr[ema20Arr.length - 5]) /
          ema20Arr[ema20Arr.length - 5]) *
        100
      : 0;
  const lastClose = closes[closes.length - 1] ?? 0;
  const atrSafe = Math.max(metrics.atr14, lastClose * 0.0002, 1e-9);
  const distToSupport = Math.abs(lastClose - metrics.nearestSupport);
  const distToResistance = Math.abs(metrics.nearestResistance - lastClose);
  const nearKeySR = distToSupport <= atrSafe * 0.85 || distToResistance <= atrSafe * 0.85;

  const lastBar = candles[candles.length - 1];
  const barRange = lastBar ? Math.max(lastBar.high - lastBar.low, 1e-9) : 1;
  const upperWickRatio = lastBar ? (lastBar.high - Math.max(lastBar.open, lastBar.close)) / barRange : 0;
  const lowerWickRatio = lastBar ? (Math.min(lastBar.open, lastBar.close) - lastBar.low) / barRange : 0;
  const hasReversalCandle =
    lowerWickRatio >= 0.45 ||
    upperWickRatio >= 0.45 ||
    metrics.patterns.some((p) =>
      /Engulfing|Star|Pin Bar|Hammer|Shooting Star|Tweezer|Liquidity Sweep|Rejection/i.test(p),
    );
  const hasChoch = metrics.marketStructure.lastEvent.includes('CHOCH');
  const hasDivergence = (metrics.rsiDivergence ?? 'NONE') !== 'NONE';

  // Distinguish Actual Reversal vs Temporary Pullback
  const htfBias =
    mtf?.htfBias && mtf.htfBias !== 'UNAVAILABLE'
      ? mtf.htfBias
      : metrics.higherTimeframeTrend !== 'UNAVAILABLE'
      ? metrics.higherTimeframeTrend
      : 'NEUTRAL';
  const ltfBull = metrics.ema9 > metrics.ema20 && lastClose > metrics.ema9;
  const ltfBear = metrics.ema9 < metrics.ema20 && lastClose < metrics.ema9;

  let reversalClassification: 'ACTUAL_REVERSAL' | 'TEMPORARY_PULLBACK' | 'NEUTRAL' = 'NEUTRAL';
  let reversalNote = 'No active reversal-vs-pullback conflict detected.';

  const reversalEvidenceCount =
    (hasChoch ? 1 : 0) +
    (hasDivergence ? 1 : 0) +
    (nearKeySR && hasReversalCandle ? 1 : 0) +
    (momentumExhaustion !== 'NONE' ? 1 : 0) +
    (falseBreakoutDetected ? 1 : 0);

  if (reversalEvidenceCount >= 2 && (hasChoch || hasDivergence || (nearKeySR && hasReversalCandle))) {
    reversalClassification = 'ACTUAL_REVERSAL';
    reversalNote = `Actual reversal pressure active (${[
      hasChoch ? metrics.marketStructure.lastEvent : '',
      hasDivergence ? `${metrics.rsiDivergence} RSI divergence` : '',
      nearKeySR && hasReversalCandle ? 'key S/R rejection' : '',
      momentumExhaustion !== 'NONE' ? momentumExhaustion : '',
      falseBreakoutDetected ? 'false breakout trap' : '',
    ]
      .filter(Boolean)
      .join(', ')}).`;
  } else if (
    (htfBias === 'BULLISH' && (ltfBear || metrics.rsi14 < 48) && !hasChoch && distToSupport <= atrSafe * 1.4) ||
    (htfBias === 'BEARISH' && (ltfBull || metrics.rsi14 > 52) && !hasChoch && distToResistance <= atrSafe * 1.4)
  ) {
    reversalClassification = 'TEMPORARY_PULLBACK';
    reversalNote = `Short-term counter-move against ${htfBias} HTF bias lacks CHoCH/divergence confirmation — resembles a temporary pullback.`;
  }

  // Classify strictly into one of the 6 regimes
  let marketRegimeCode: MarketRegime6;
  let marketConditionRegime: MarketConditionRegime;
  let regimeDetail: string;

  if (metrics.volatilityLevel === 'EXTREME' || atrSpikeRatio >= 2.2) {
    marketRegimeCode = 'HIGH VOLATILITY';
    marketConditionRegime = 'HIGH_VOLATILITY';
    regimeDetail = `Extreme range expansion (ATR%=${metrics.atrPct}%, spike=${atrSpikeRatio}x, BBWidth=${metrics.bollingerWidthPct}%) — wait for closed breakout/rejection confirmation.`;
  } else if (
    chopIndex >= 62.2 ||
    (falseBreakoutDetected && adx14 < 21) ||
    (adx14 < 18 && metrics.marketStructure.bias === 'RANGING' && Math.abs(emaSlopeDelta) < 0.03)
  ) {
    marketRegimeCode = 'CHOPPY MARKET';
    marketConditionRegime = 'CHOPPY';
    regimeDetail = `Choppy whipsaw price action (Chop=${chopIndex}, ADX=${adx14}, FalseBreakout=${falseBreakoutDetected}) — avoid forced directional trades.`;
  } else if (metrics.volatilityLevel === 'LOW' || (Boolean(metrics.bbSqueeze) && adx14 < 19)) {
    marketRegimeCode = 'LOW VOLATILITY';
    marketConditionRegime = 'LOW_VOLATILITY';
    regimeDetail = `Compressed low-volatility range (ATR%=${metrics.atrPct}%, BBSqueeze=${Boolean(metrics.bbSqueeze)}, ADX=${adx14}) — breakout follow-through is unreliable without expansion.`;
  } else if (reversalClassification === 'ACTUAL_REVERSAL') {
    marketRegimeCode = 'REVERSAL ZONE';
    marketConditionRegime = 'REVERSAL_ZONE';
    regimeDetail = `Price testing exhaustion/reversal zone (${reversalNote}) — prioritize S/R rejection & CHoCH over blind trend chasing.`;
  } else if (
    adx14 >= 22 &&
    Math.abs(plusDi - minusDi) >= 4 &&
    chopIndex < 58 &&
    metrics.marketStructure.bias !== 'RANGING' &&
    ((metrics.ema9 > metrics.ema20 && metrics.ema20 >= metrics.ema50 * 0.999) ||
      (metrics.ema9 < metrics.ema20 && metrics.ema20 <= metrics.ema50 * 1.001))
  ) {
    marketRegimeCode = 'TRENDING MARKET';
    marketConditionRegime = 'TRENDING_NORMAL';
    regimeDetail = `Directional trend (${metrics.marketStructure.bias}, ADX=${adx14}, +DI/-DI=${plusDi}/${minusDi}, EMA20 slope=${emaSlopeDelta.toFixed(3)}%).`;
  } else if (
    metrics.marketStructure.bias === 'RANGING' ||
    adx14 < 22 ||
    metrics.trendStrength === 'WEAK'
  ) {
    marketRegimeCode = 'SIDEWAYS MARKET';
    marketConditionRegime = 'RANGING';
    regimeDetail = `Rotational sideways range between ${metrics.nearestSupport.toFixed(5)} and ${metrics.nearestResistance.toFixed(5)} (ADX=${adx14}, Chop=${chopIndex}) — favor boundary rejections over mid-range breakouts.`;
  } else {
    marketRegimeCode = 'TRENDING MARKET';
    marketConditionRegime = 'TRENDING_NORMAL';
    regimeDetail = `Moderate directional flow (${metrics.marketStructure.bias}, ADX=${adx14}, Chop=${chopIndex}).`;
  }

  return {
    marketRegimeCode,
    marketConditionRegime,
    marketRegimeLabel: marketRegimeCode,
    regimeDetail,
    reversalVsPullback: {
      classification: reversalClassification,
      confidenceNote: reversalNote,
    },
  };
}

/**
 * 3. Smart Entry Timing Engine (10-point validation on closed candles & real live price).
 */
export function evaluateSmartEntryTiming(params: {
  candles: Candle[];
  closedCandles: Candle[];
  direction: SignalDirection;
  entryPrice: number;
  metrics: TechnicalMetrics;
  smc: ReturnType<typeof detectSmartMoneyConcepts>;
  mtf: AdvancedAnalysisReport['mtf'];
  regimeCode: MarketRegime6;
  timeframe: AllowedTimeframe;
  requestedExpiryLabel: string;
  candleClosed: boolean;
  falseBreakoutDetected: boolean;
}): SmartEntryTimingReport {
  const {
    closedCandles,
    direction,
    entryPrice,
    metrics,
    smc,
    mtf,
    regimeCode,
    timeframe,
    requestedExpiryLabel,
    candleClosed,
    falseBreakoutDetected,
  } = params;

  const reasons: string[] = [];
  const hasValidLivePrice = Number.isFinite(entryPrice) && entryPrice > 0;
  if (!hasValidLivePrice || closedCandles.length < 10) {
    return {
      quality: 'REJECTED',
      score: 0,
      candleClosed: false,
      entryZoneType: 'UNAVAILABLE',
      breakoutConfirmed: false,
      retestConfirmed: false,
      wickRejectionConfirmed: false,
      momentumVolumeConfirmed: false,
      overextended: false,
      higherTfAligned: false,
      timeframeSuitable: false,
      reasons: ['Exact live price or closed candle history unavailable — entry rejected.'],
    };
  }

  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles[closedCandles.length - 2];
  const atr = Math.max(metrics.atr14, entryPrice * 0.0002, 1e-9);
  const range = Math.max(last.high - last.low, 1e-9);
  const upperWickRatio = (last.high - Math.max(last.open, last.close)) / range;
  const lowerWickRatio = (Math.min(last.open, last.close) - last.low) / range;

  // Step 1: Identify clear entry zone (S/R, OB, FVG, or EMA9/20 pullback)
  const nearSupport = Math.abs(entryPrice - metrics.nearestSupport) <= atr * 0.75;
  const nearResistance = Math.abs(metrics.nearestResistance - entryPrice) <= atr * 0.75;
  const inDemand = smc.demandZones.some((z) => entryPrice >= z.low - atr * 0.3 && entryPrice <= z.high + atr * 0.3);
  const inSupply = smc.supplyZones.some((z) => entryPrice >= z.low - atr * 0.3 && entryPrice <= z.high + atr * 0.3);
  const inOb = smc.orderBlocks.some((ob) => entryPrice >= ob.low - atr * 0.3 && entryPrice <= ob.high + atr * 0.3);
  const inFvg = smc.fairValueGaps.some((f) => entryPrice >= f.low - atr * 0.25 && entryPrice <= f.high + atr * 0.25);
  const nearEmaPullback = Math.abs(entryPrice - metrics.ema9) <= atr * 0.7 || Math.abs(entryPrice - metrics.ema20) <= atr * 0.8;

  let entryZoneType = 'MID_RANGE';
  if (nearSupport || inDemand) entryZoneType = 'SUPPORT_DEMAND_ZONE';
  else if (nearResistance || inSupply) entryZoneType = 'RESISTANCE_SUPPLY_ZONE';
  else if (inOb || inFvg) entryZoneType = 'SMC_OB_FVG_ZONE';
  else if (nearEmaPullback) entryZoneType = 'DYNAMIC_EMA_PULLBACK';

  // Step 4: Distinguish genuine breakout vs retest vs wick rejection
  const recentHigh20 = Math.max(...closedCandles.slice(-21, -1).map((c) => c.high));
  const recentLow20 = Math.min(...closedCandles.slice(-21, -1).map((c) => c.low));
  const breakoutConfirmed =
    !falseBreakoutDetected &&
    ((direction === 'CALL' && last.close > recentHigh20 && last.close > last.open && upperWickRatio < 0.34) ||
      (direction === 'PUT' && last.close < recentLow20 && last.close < last.open && lowerWickRatio < 0.34));
  const retestConfirmed =
    (direction === 'CALL' && (nearSupport || inDemand || (prev.close > recentHigh20 && last.low <= recentHigh20 + atr * 0.35 && last.close > last.open))) ||
    (direction === 'PUT' && (nearResistance || inSupply || (prev.close < recentLow20 && last.high >= recentLow20 - atr * 0.35 && last.close < last.open)));
  const wickRejectionConfirmed =
    (direction === 'CALL' && lowerWickRatio >= 0.38 && last.close >= last.open) ||
    (direction === 'PUT' && upperWickRatio >= 0.38 && last.close <= last.open);

  if (breakoutConfirmed) {
    entryZoneType = 'CONFIRMED_BREAKOUT';
    reasons.push('Closed breakout bar cleared prior range with clean body follow-through.');
  } else if (retestConfirmed) {
    reasons.push(`Retest structure holding near ${entryZoneType}.`);
  } else if (wickRejectionConfirmed) {
    reasons.push('Strong wick rejection confirms buying/selling response.');
  }

  // Step 5: Volume & momentum confirmation
  const momentumMatches =
    (direction === 'CALL' && (metrics.momentumState === 'BULLISH' || metrics.macdHistogram > 0)) ||
    (direction === 'PUT' && (metrics.momentumState === 'BEARISH' || metrics.macdHistogram < 0));
  const volumeMatches =
    !metrics.volumeAnalysis.available ||
    metrics.volumeAnalysis.confirmation === 'CONFIRMED' ||
    (direction === 'CALL' && metrics.volumeAnalysis.buyingSellingPressure === 'BUY_DOMINANT') ||
    (direction === 'PUT' && metrics.volumeAnalysis.buyingSellingPressure === 'SELL_DOMINANT');
  const momentumVolumeConfirmed = momentumMatches && volumeMatches;

  // Step 6: Avoid entering when already overextended
  const distFromEma20 = Math.abs(entryPrice - metrics.ema20);
  const stretchedFromEma = distFromEma20 > atr * 1.85;
  const barExpansion = range > atr * 2.2;
  const overextended =
    (direction === 'CALL' && ((stretchedFromEma && metrics.rsi14 >= 69) || (barExpansion && metrics.rsi14 >= 72))) ||
    (direction === 'PUT' && ((stretchedFromEma && metrics.rsi14 <= 31) || (barExpansion && metrics.rsi14 <= 28)));
  if (overextended) {
    reasons.push('Price is already overextended away from EMA20 with stretched RSI — late entry risk.');
  }

  // Step 7: MTF alignment check
  const htfTarget = direction === 'CALL' ? 'BULLISH' : direction === 'PUT' ? 'BEARISH' : 'NEUTRAL';
  const higherTfAligned =
    mtf.htfBias === undefined ||
    mtf.htfBias === 'UNAVAILABLE' ||
    mtf.htfBias === 'NEUTRAL' ||
    mtf.htfBias === htfTarget;
  if (!higherTfAligned) {
    reasons.push(`Entry opposes higher-timeframe M15/M30 bias (${mtf.htfBias}).`);
  }

  // Step 9: Timeframe & expiry suitability check
  const suitableByTf: Record<AllowedTimeframe, string[]> = {
    '1min': ['1 MIN', '3 MIN', '5 MIN'],
    '5min': ['5 MIN', '10 MIN', '15 MIN'],
    '15min': ['15 MIN', '30 MIN'],
    '30min': ['30 MIN', '1 HOUR'],
    '1h': ['1 HOUR', '2 HOURS'],
    '4h': ['4 HOURS', '8 HOURS'],
    '1day': ['1 DAY'],
  };
  const timeframeSuitable = (suitableByTf[timeframe] || ['3 MIN', '5 MIN']).includes(requestedExpiryLabel);

  if (direction === 'NO TRADE') {
    return {
      quality: 'REJECTED',
      score: 0,
      candleClosed,
      entryZoneType,
      breakoutConfirmed: false,
      retestConfirmed: false,
      wickRejectionConfirmed: false,
      momentumVolumeConfirmed: false,
      overextended,
      higherTfAligned: false,
      timeframeSuitable,
      reasons: reasons.length > 0 ? reasons : ['No qualifying directional setup to time entry.'],
    };
  }

  let score = 45;
  if (candleClosed) score += 12;
  else reasons.push('Latest candle not yet fully closed.');
  if (entryZoneType !== 'MID_RANGE') score += 12;
  else reasons.push('Mid-range entry lacks clear S/R, OB, or EMA pullback anchor.');
  if (breakoutConfirmed || retestConfirmed || wickRejectionConfirmed) score += 12;
  if (momentumVolumeConfirmed) score += 10;
  else reasons.push('Momentum/volume confirmation is weak.');
  if (higherTfAligned) score += 9;
  if (timeframeSuitable) score += 5;
  if (overextended) score -= 24;
  if (falseBreakoutDetected) score -= 22;
  if (regimeCode === 'CHOPPY MARKET') score -= 18;

  score = Math.max(0, Math.min(100, score));

  const quality: SmartEntryTimingReport['quality'] =
    overextended || (entryZoneType === 'MID_RANGE' && !momentumVolumeConfirmed && !breakoutConfirmed)
      ? score < 46
        ? 'REJECTED'
        : 'LATE_OR_EXTENDED'
      : score >= 70 && candleClosed
      ? 'OPTIMAL'
      : score >= 52
      ? 'ACCEPTABLE'
      : 'REJECTED';

  if (reasons.length === 0) {
    reasons.push(`Closed-candle timing verified at ${entryZoneType} (${regimeCode}).`);
  }

  return {
    quality,
    score,
    candleClosed,
    entryZoneType,
    breakoutConfirmed,
    retestConfirmed,
    wickRejectionConfirmed,
    momentumVolumeConfirmed,
    overextended,
    higherTfAligned,
    timeframeSuitable,
    reasons: reasons.slice(0, 5),
  };
}

/**
 * 22, 25, 26, 27, 47: Chart Pattern Recognition, 6-Regime Detection, False Breakout, Momentum Exhaustion, News/Volatility & Chop Filter
 */
export function detectIntelligenceDiagnostics(params: {
  symbol?: string;
  candles: Candle[];
  metrics: TechnicalMetrics;
  adx14: number;
  stochRsiK: number;
  candlesCount: number;
  session: TradingSessionName;
  timeframe: AllowedTimeframe;
  requestedExpiryLabel: string;
  mtf?: AdvancedAnalysisReport['mtf'];
  nowMs?: number;
}) {
  const {
    symbol = '',
    candles,
    metrics,
    adx14,
    stochRsiK,
    session,
    timeframe,
    requestedExpiryLabel,
    mtf,
    nowMs = Date.now(),
  } = params;
  const window = candles.slice(-30);

  // Chart Pattern Recognition (beyond single candle)
  const chartPatterns: string[] = [...metrics.patterns];
  if (window.length >= 21) {
    const t1 = window.slice(0, 7);
    const t2 = window.slice(7, 14);
    const t3 = window.slice(14, 21);
    const h1 = Math.max(...t1.map((c) => c.high));
    const h2 = Math.max(...t2.map((c) => c.high));
    const h3 = Math.max(...t3.map((c) => c.high));
    const l1 = Math.min(...t1.map((c) => c.low));
    const l2 = Math.min(...t2.map((c) => c.low));
    const l3 = Math.min(...t3.map((c) => c.low));
    const tol = Math.max(metrics.atr14 * 0.45, 1e-6);
    const latestClose = window[window.length - 1].close;

    if (Math.abs(h1 - h2) <= tol && Math.abs(h2 - h3) <= tol && latestClose < (h2 + l3) / 2) {
      chartPatterns.push('Triple Top Reversal');
    } else if (Math.abs(l1 - l2) <= tol && Math.abs(l2 - l3) <= tol && latestClose > (h2 + l3) / 2) {
      chartPatterns.push('Triple Bottom Reversal');
    } else if (Math.abs(h2 - h3) <= tol && latestClose < (h2 + l3) / 2) {
      chartPatterns.push('Double Top Structure');
    } else if (Math.abs(l2 - l3) <= tol && latestClose > (h2 + l3) / 2) {
      chartPatterns.push('Double Bottom Structure');
    } else if (Math.abs(h2 - h3) <= tol && l3 > l2 + tol * 0.4) {
      chartPatterns.push('Ascending Triangle');
    } else if (Math.abs(l2 - l3) <= tol && h3 < h2 - tol * 0.4) {
      chartPatterns.push('Descending Triangle');
    } else if (h3 < h2 && l3 > l2 && h3 - l3 < (h2 - l2) * 0.78) {
      chartPatterns.push('Symmetrical Triangle Compression');
    } else if (h3 > h2 && l3 > l2 && h3 - l3 < (h2 - l2) * 0.8) {
      chartPatterns.push('Rising Wedge');
    } else if (h3 < h2 && l3 < l2 && h3 - l3 < (h2 - l2) * 0.8) {
      chartPatterns.push('Falling Wedge');
    } else if (h3 > h1 && l3 > l1) {
      chartPatterns.push('Ascending Channel');
    } else if (h3 < h1 && l3 < l1) {
      chartPatterns.push('Descending Channel');
    }
  }

  // Flag consolidation detection after strong 5-bar pole
  if (candles.length >= 12) {
    const poleBars = candles.slice(-11, -5);
    const flagBars = candles.slice(-5);
    const poleMove = poleBars[poleBars.length - 1].close - poleBars[0].open;
    const flagMove = flagBars[flagBars.length - 1].close - flagBars[0].open;
    const atrRef = Math.max(metrics.atr14, 1e-9);
    if (poleMove > atrRef * 2.2 && flagMove <= 0 && Math.abs(flagMove) < poleMove * 0.5) {
      chartPatterns.push('Bull Flag Consolidation');
    } else if (poleMove < -atrRef * 2.2 && flagMove >= 0 && Math.abs(flagMove) < Math.abs(poleMove) * 0.5) {
      chartPatterns.push('Bear Flag Consolidation');
    }
  }

  // 25. False Breakout Detection (1-bar & 2-bar trap aware)
  const trap = detectFalseBreakoutTrap(candles);
  const falseBreakoutDetected = trap.detected;
  const falseBreakoutNote = trap.note;

  // 26. Momentum Exhaustion Detection
  let momentumExhaustion: 'BULLISH_EXHAUSTION' | 'BEARISH_EXHAUSTION' | 'NONE' = 'NONE';
  if (metrics.rsi14 >= 72 && stochRsiK >= 82 && candles.length >= 4) {
    const cPrev = candles[candles.length - 2];
    const cLast = candles[candles.length - 1];
    if (Math.abs(cLast.close - cLast.open) < Math.abs(cPrev.close - cPrev.open) * 0.75 || cLast.close < cLast.open) {
      momentumExhaustion = 'BULLISH_EXHAUSTION';
    }
  } else if (metrics.rsi14 <= 28 && stochRsiK <= 18 && candles.length >= 4) {
    const cPrev = candles[candles.length - 2];
    const cLast = candles[candles.length - 1];
    if (Math.abs(cLast.close - cLast.open) < Math.abs(cPrev.close - cPrev.open) * 0.75 || cLast.close > cLast.open) {
      momentumExhaustion = 'BEARISH_EXHAUSTION';
    }
  }

  // 27. Honest Economic News & Unexpected Volatility Filter
  const latestBar = candles[candles.length - 1];
  const latestRange = latestBar ? latestBar.high - latestBar.low : 0;
  const atrSpikeRatio = metrics.atr14 > 0 ? Number((latestRange / metrics.atr14).toFixed(2)) : 1;
  const newsVolatilityFilter = evaluateEconomicNewsRisk({
    symbol,
    atrSpikeRatio,
    volatilityLevel: metrics.volatilityLevel,
    nowMs,
  });

  // 28. Session Analysis
  const liquidityQuality: 'HIGH' | 'MODERATE' | 'LOW' =
    session === 'LONDON' || session === 'NEW_YORK' ? 'HIGH' : 'MODERATE';
  const sessionNote =
    session === 'LONDON'
      ? 'London Session — strong European institutional liquidity'
      : session === 'NEW_YORK'
      ? 'New York Session — peak USD & equity cross liquidity'
      : 'Asian Session — lower FX breakouts; prioritize S/R discipline';

  // 47. Choppiness Index (14-bar) Market Noise Filter
  const chopIndex = computeChopIndex(candles, 14);
  const isNoisy = chopIndex >= 61.8 || (adx14 > 0 && adx14 < 17 && metrics.volatilityLevel === 'LOW');
  const noiseNote = isNoisy
    ? `Choppy/noisy conditions (Choppiness ${chopIndex}, ADX ${adx14}) — false signal risk elevated`
    : `Clean directional flow (Choppiness ${chopIndex}, ADX ${adx14})`;

  // 21. 6-Regime Detection Engine
  const regime = detectMarketRegime6({
    candles,
    metrics,
    adx14,
    plusDi: metrics.plusDi ?? 20,
    minusDi: metrics.minusDi ?? 20,
    chopIndex,
    atrSpikeRatio,
    falseBreakoutDetected,
    momentumExhaustion,
    mtf,
  });

  // 45. Expiry Suitability Analysis
  const recommendedByTf: Record<AllowedTimeframe, string[]> = {
    '1min': ['1 MIN', '3 MIN', '5 MIN'],
    '5min': ['5 MIN', '10 MIN', '15 MIN'],
    '15min': ['15 MIN', '30 MIN'],
    '30min': ['30 MIN', '1 HOUR'],
    '1h': ['1 HOUR', '2 HOURS'],
    '4h': ['4 HOURS', '8 HOURS'],
    '1day': ['1 DAY'],
  };
  const suitableList = recommendedByTf[timeframe] || ['3 MIN', '5 MIN'];
  const aligned = suitableList.includes(requestedExpiryLabel);

  return {
    marketRegime: regime.marketRegimeLabel,
    marketRegimeCode: regime.marketRegimeCode,
    marketConditionRegime: regime.marketConditionRegime,
    regimeDetail: regime.regimeDetail,
    reversalVsPullback: regime.reversalVsPullback,
    chartPatterns: Array.from(new Set(chartPatterns)).slice(0, 6),
    falseBreakoutDetected,
    falseBreakoutNote,
    momentumExhaustion,
    newsVolatilityFilter,
    sessionAnalysis: {
      session,
      liquidityQuality,
      note: sessionNote,
    },
    noiseFilter: {
      isNoisy,
      chopIndex,
      note: noiseNote,
    },
    expirySuitability: {
      recommendedExpiry: suitableList[Math.min(1, suitableList.length - 1)] || suitableList[0],
      aligned,
      note: aligned
        ? `${requestedExpiryLabel} expiry fits ${timeframe} candle horizon`
        : `${requestedExpiryLabel} diverges from standard ${timeframe} multi-bar horizon (${suitableList.join('/')})`,
    },
  };
}

function validateChronologicalFreshSeries(
  candles: Candle[],
  tf: MtfTargetTimeframe,
  nowMs: number,
): {chronologicalValid: boolean; freshnessOk: boolean} {
  if (candles.length === 0) return {chronologicalValid: false, freshnessOk: false};
  let chronologicalValid = true;
  let prevTs = -Infinity;
  for (const c of candles) {
    const ts = parseCandleUtcMs(c.datetime);
    if (!Number.isFinite(ts) || ts <= prevTs) {
      chronologicalValid = false;
      break;
    }
    prevTs = ts;
  }
  const latestTs = parseCandleUtcMs(candles[candles.length - 1].datetime);
  const tfMs = getTimeframeMs(tf);
  const maxAgeMs = Math.max(tfMs * 4, 15 * 60_000);
  const freshnessOk =
    Number.isFinite(latestTs) &&
    latestTs <= nowMs + tfMs + 60_000 &&
    nowMs - latestTs <= maxAgeMs;
  return {chronologicalValid, freshnessOk};
}

function detectClosedCandlePatternLabel(candles: Candle[]): string {
  if (candles.length < 3) return 'None';
  const prev = candles[candles.length - 2];
  const last = candles[candles.length - 1];
  const range = Math.max(last.high - last.low, 1e-9);
  const body = Math.abs(last.close - last.open);
  const upperWick = last.high - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  if (prev.close < prev.open && last.close > last.open && last.close >= prev.open && last.open <= prev.close) {
    return 'Bullish Engulfing';
  }
  if (prev.close > prev.open && last.close < last.open && last.open >= prev.close && last.close <= prev.open) {
    return 'Bearish Engulfing';
  }
  if (lowerWick / range >= 0.5) return 'Bullish Pin Rejection';
  if (upperWick / range >= 0.5) return 'Bearish Pin Rejection';
  if (body / range >= 0.68) return last.close > last.open ? 'Bullish Expansion' : 'Bearish Expansion';
  return last.close > last.open ? 'Bullish Close' : last.close < last.open ? 'Bearish Close' : 'Doji';
}

/**
 * 1, 41. Multi-Timeframe Confirmation Engine across M1, M5, M15, M30 (plus H1 when supplied),
 * evaluating closed candles, EMA alignment/slope, RSI, MACD, ADX, S/R, and candle confirmation.
 */
export function buildMultiTimeframeReport(params: {
  primaryTimeframe: AllowedTimeframe;
  primaryCandles: Candle[];
  higherCandles?: Candle[] | null;
  mtfCandles?: Partial<Record<MtfTargetTimeframe, Candle[] | null>>;
  direction: SignalDirection;
  nowMs?: number;
}): AdvancedAnalysisReport['mtf'] {
  const {primaryTimeframe, primaryCandles, higherCandles, mtfCandles = {}, direction, nowMs = Date.now()} = params;
  const targets: MtfTargetTimeframe[] = ['1min', '5min', '15min', '30min'];
  if (mtfCandles['1h'] || primaryTimeframe === '1h') {
    targets.push('1h');
  }

  const roleByTf: Record<MtfTargetTimeframe, MultiTimeframeSnapshot['role']> = {
    '1min': 'ENTRY_TIMING',
    '5min': 'SHORT_TERM_TREND',
    '15min': 'MAIN_TREND',
    '30min': 'MAJOR_ZONES',
    '1h': 'MAJOR_ZONES',
  };

  const inferHigherTf = (tf: AllowedTimeframe): MtfTargetTimeframe | null => {
    if (tf === '1min') return '5min';
    if (tf === '5min') return '15min';
    if (tf === '15min') return '30min';
    if (tf === '30min') return '1h';
    return null;
  };
  const htfSlot = inferHigherTf(primaryTimeframe);

  const snapshots: MultiTimeframeSnapshot[] = targets.map((tf) => {
    const rawSeries =
      mtfCandles[tf] ??
      (tf === primaryTimeframe ? primaryCandles : tf === htfSlot ? higherCandles ?? null : null);

    if (!rawSeries || rawSeries.length < 22) {
      return {
        timeframe: tf,
        role: roleByTf[tf],
        available: false,
        trend: 'UNAVAILABLE',
        momentumBias: 'UNAVAILABLE',
        emaAlignment: 'UNAVAILABLE',
        emaSlope: 'UNAVAILABLE',
        rsi14: null,
        macdHistogram: null,
        adx14: null,
        support: null,
        resistance: null,
        patternConfirmation: 'UNAVAILABLE',
        candlesCount: rawSeries?.length ?? 0,
        closedCandlesCount: 0,
        chronologicalValid: false,
        freshnessOk: false,
      };
    }

    const {chronologicalValid, freshnessOk} = validateChronologicalFreshSeries(rawSeries, tf, nowMs);
    const part = partitionCandlesByClose(rawSeries, tf, nowMs);
    const series = part.closedCandles.length >= 22 ? part.closedCandles : rawSeries;

    if (!chronologicalValid || series.length < 22) {
      return {
        timeframe: tf,
        role: roleByTf[tf],
        available: false,
        trend: 'UNAVAILABLE',
        momentumBias: 'UNAVAILABLE',
        emaAlignment: 'UNAVAILABLE',
        emaSlope: 'UNAVAILABLE',
        rsi14: null,
        macdHistogram: null,
        adx14: null,
        support: null,
        resistance: null,
        patternConfirmation: 'INVALID_SEQUENCE',
        candlesCount: rawSeries.length,
        closedCandlesCount: part.closedCandles.length,
        chronologicalValid,
        freshnessOk,
      };
    }

    const closes = series.map((c) => c.close);
    const ema9 = emaSeries(closes, 9);
    const ema21 = emaSeries(closes, 21);
    const ema50 = emaSeries(closes, 50);
    const e9 = ema9[ema9.length - 1];
    const e21 = ema21[ema21.length - 1];
    const e50 = ema50[ema50.length - 1];
    const prevE21 = ema21[Math.max(0, ema21.length - 5)];
    const slopePct = prevE21 > 0 ? ((e21 - prevE21) / prevE21) * 100 : 0;
    const emaSlope: MultiTimeframeSnapshot['emaSlope'] =
      slopePct > 0.01 ? 'RISING' : slopePct < -0.01 ? 'FALLING' : 'FLAT';

    const lastClose = closes[closes.length - 1];
    const rsiArr = computeRsiSeries(closes, 14);
    const rsi = Number((rsiArr[rsiArr.length - 1] ?? 50).toFixed(1));
    const macd = computeMacd(closes);
    const adx = computeAdx14(series, 14).adx;

    const srWin = series.slice(-25);
    const support = Number(Math.min(...srWin.map((c) => c.low)).toFixed(6));
    const resistance = Number(Math.max(...srWin.map((c) => c.high)).toFixed(6));
    const patternConfirmation = detectClosedCandlePatternLabel(series);

    let trend: MultiTimeframeSnapshot['trend'] = 'NEUTRAL';
    if (e9 > e21 && lastClose >= e21 && (e21 >= e50 * 0.999 || emaSlope === 'RISING')) trend = 'BULLISH';
    else if (e9 < e21 && lastClose <= e21 && (e21 <= e50 * 1.001 || emaSlope === 'FALLING')) trend = 'BEARISH';

    const momentumBias: MultiTimeframeSnapshot['momentumBias'] =
      rsi >= 52 && macd.histogram >= 0
        ? 'BULLISH'
        : rsi <= 48 && macd.histogram <= 0
        ? 'BEARISH'
        : 'NEUTRAL';

    const emaAlignment =
      e9 > e21 && e21 > e50
        ? 'EMA9 > EMA21 > EMA50'
        : e9 < e21 && e21 < e50
        ? 'EMA9 < EMA21 < EMA50'
        : e9 > e21
        ? 'EMA9 > EMA21'
        : e9 < e21
        ? 'EMA9 < EMA21'
        : 'FLAT';

    return {
      timeframe: tf,
      role: roleByTf[tf],
      available: true,
      trend,
      momentumBias,
      emaAlignment,
      emaSlope,
      rsi14: rsi,
      macdHistogram: Number(macd.histogram.toFixed(6)),
      adx14: adx,
      support,
      resistance,
      patternConfirmation,
      candlesCount: rawSeries.length,
      closedCandlesCount: series.length,
      chronologicalValid,
      freshnessOk,
    };
  });

  const weights: Record<MtfTargetTimeframe, number> = {
    '1min': 0.85,
    '5min': 1.1,
    '15min': 1.4,
    '30min': 1.5,
    '1h': 1.55,
  };

  const available = snapshots.filter((s) => s.available);
  let bullWeight = 0;
  let bearWeight = 0;
  let totalWeight = 0;

  for (const s of available) {
    const w = weights[s.timeframe] ?? 1;
    totalWeight += w;
    if (s.trend === 'BULLISH') bullWeight += w;
    else if (s.trend === 'BEARISH') bearWeight += w;
    else if (s.momentumBias === 'BULLISH') bullWeight += w * 0.4;
    else if (s.momentumBias === 'BEARISH') bearWeight += w * 0.4;
  }

  const bullCount = available.filter((s) => s.trend === 'BULLISH').length;
  const bearCount = available.filter((s) => s.trend === 'BEARISH').length;

  const m15 = snapshots.find((s) => s.timeframe === '15min' && s.available);
  const m30 = snapshots.find((s) => s.timeframe === '30min' && s.available);
  const htfList = [m15, m30].filter((x): x is MultiTimeframeSnapshot => Boolean(x));
  const htfBull = htfList.filter((x) => x.trend === 'BULLISH').length;
  const htfBear = htfList.filter((x) => x.trend === 'BEARISH').length;
  const htfBias: AdvancedAnalysisReport['mtf']['htfBias'] =
    htfList.length === 0
      ? 'UNAVAILABLE'
      : htfBull > 0 && htfBear === 0
      ? 'BULLISH'
      : htfBear > 0 && htfBull === 0
      ? 'BEARISH'
      : 'NEUTRAL';

  const targetBias =
    direction === 'CALL'
      ? 'BULLISH'
      : direction === 'PUT'
      ? 'BEARISH'
      : bullWeight >= bearWeight
      ? 'BULLISH'
      : 'BEARISH';
  const alignedCount = available.filter((s) => s.trend === targetBias).length;
  const alignedWeight = targetBias === 'BULLISH' ? bullWeight : bearWeight;
  const alignmentScore = totalWeight > 0 ? Math.round((alignedWeight / totalWeight) * 100) : 0;

  const dominantBias: AdvancedAnalysisReport['mtf']['dominantBias'] =
    available.length === 0
      ? 'UNAVAILABLE'
      : bullWeight > bearWeight * 1.15
      ? 'BULLISH'
      : bearWeight > bullWeight * 1.15
      ? 'BEARISH'
      : 'MIXED';

  const m1 = snapshots.find((s) => s.timeframe === '1min' && s.available);
  const m5 = snapshots.find((s) => s.timeframe === '5min' && s.available);
  const htfInternalConflict = Boolean(
    m15 &&
      m30 &&
      ((m15.trend === 'BULLISH' && m30.trend === 'BEARISH') ||
        (m15.trend === 'BEARISH' && m30.trend === 'BULLISH')),
  );
  const ltfOpposesHtf =
    (htfBias === 'BULLISH' && (m1?.trend === 'BEARISH' || m5?.trend === 'BEARISH')) ||
    (htfBias === 'BEARISH' && (m1?.trend === 'BULLISH' || m5?.trend === 'BULLISH'));
  const signalOpposesHtf =
    (direction === 'CALL' && htfBias === 'BEARISH') ||
    (direction === 'PUT' && htfBias === 'BULLISH');

  const conflictDetected =
    available.length >= 2 && (signalOpposesHtf || htfInternalConflict || (dominantBias === 'MIXED' && ltfOpposesHtf));

  const alignmentTier: AdvancedAnalysisReport['mtf']['alignmentTier'] =
    available.length === 0
      ? 'UNAVAILABLE'
      : !conflictDetected && alignmentScore >= 72 && htfBias === targetBias
      ? 'STRONG'
      : conflictDetected
      ? 'CONFLICT'
      : 'PARTIAL';

  const confidenceAdjustment =
    alignmentTier === 'STRONG'
      ? 6
      : alignmentTier === 'CONFLICT'
      ? signalOpposesHtf
        ? -12
        : -7
      : 0;

  const conflictNote =
    alignmentTier === 'STRONG'
      ? `Strong multi-timeframe confluence across M1/M5/M15/M30 (${alignedCount}/${available.length} ${targetBias}, HTF=${htfBias}).`
      : signalOpposesHtf
      ? `Signal (${direction}) conflicts directly with higher-timeframe M15/M30 ${htfBias} structure.`
      : htfInternalConflict
      ? `Higher timeframes disagree (M15=${m15?.trend} vs M30=${m30?.trend}).`
      : ltfOpposesHtf
      ? `Lower timeframe pullback against M15/M30 (${htfBias}) bias — await structure alignment.`
      : `Partial timeframe alignment (${alignedCount}/${available.length} aligned ${targetBias}, HTF=${htfBias}).`;

  const summary =
    available.length > 0
      ? `${alignmentTier} MTF (${alignmentScore}% weighted, HTF=${htfBias}): ${snapshots
          .map((s) => `${s.timeframe}:${s.available ? s.trend : 'N/A'}`)
          .join(' | ')}`
      : 'MTF snapshots unavailable';

  return {
    snapshots,
    alignedCount,
    availableCount: available.length,
    alignmentScore,
    dominantBias,
    htfBias,
    alignmentTier,
    conflictDetected,
    conflictNote,
    confidenceAdjustment,
    summary,
  };
}

/**
 * 34, 35, 36, 38, 39: Data Quality Verification + Real Store Strategy-wise Win/Loss Stats & False Signal Tracking
 */
export function buildVerificationAndStats(params: {
  candles: Candle[];
  livePrice: number;
  isPotentiallyStale: boolean;
  apiVerification?: DualApiVerification;
  adaptiveConfidence?: AdaptiveConfidenceReport;
  historicalSignals: GeneratedSignalRecord[];
}): AdvancedAnalysisReport['verification'] {
  const {candles, livePrice, isPotentiallyStale, apiVerification, adaptiveConfidence, historicalSignals} = params;

  const validOhlc = candles.every(
    (c) =>
      Number.isFinite(c.open) &&
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      c.high >= c.low &&
      c.close > 0,
  );
  const liveCandleValid = validOhlc && Number.isFinite(livePrice) && livePrice > 0;
  const dupRemoved = apiVerification?.duplicateCandlesRemoved ?? 0;
  const gaps = apiVerification?.missingCandleGaps ?? 0;
  const abnormalGaps = apiVerification?.abnormalPriceGaps ?? 0;

  let qualityScore = 100;
  if (candles.length < 60) qualityScore -= 20;
  else if (candles.length < 150) qualityScore -= 8;
  if (!liveCandleValid) qualityScore -= 35;
  if (isPotentiallyStale) qualityScore -= 35;
  if (gaps > 2) qualityScore -= Math.min(20, gaps * 4);
  if (abnormalGaps > 0) qualityScore -= Math.min(18, abnormalGaps * 5);
  if (apiVerification?.crossCheckConflict) qualityScore -= 30;
  qualityScore = Math.max(0, Math.min(100, qualityScore));

  const dataQualityLabel: AdvancedAnalysisReport['verification']['dataQualityLabel'] =
    candles.length === 0 || !liveCandleValid
      ? 'UNAVAILABLE'
      : qualityScore >= 82
      ? 'HIGH'
      : qualityScore >= 58
      ? 'MODERATE'
      : 'DEGRADED';

  // Aggregate real settled strategy stats + false signals from persisted store.json
  const byStrategy = new Map<string, {wins: number; losses: number; draws: number}>();
  let totalSettled = 0;
  let falseSignalsCount = 0;

  for (const s of historicalSignals) {
    if (s.direction !== 'CALL' && s.direction !== 'PUT') continue;
    const rt = s.resultType;
    const isWin = rt === 'DIRECT_WIN' || rt === 'MTG_WIN' || (!rt && s.outcome === 'WIN');
    const isLoss = rt === 'LOSS' || (!rt && s.outcome === 'LOSS');
    const isDraw = rt === 'DRAW' || s.outcome === 'DRAW' || s.outcome === 'NEUTRAL';
    if (!isWin && !isLoss && !isDraw) continue;

    const label = s.strategyLabel || s.strategyUsed || 'Technical Engine';
    const cur = byStrategy.get(label) || {wins: 0, losses: 0, draws: 0};
    if (isWin) cur.wins += 1;
    else if (isLoss) {
      cur.losses += 1;
      falseSignalsCount += 1;
    } else if (isDraw) {
      cur.draws += 1;
    }
    byStrategy.set(label, cur);
    if (isWin || isLoss) totalSettled += 1;
  }

  const strategyStats = Array.from(byStrategy.entries()).map(([strategy, counts]) => {
    const dec = counts.wins + counts.losses;
    return {
      strategy,
      wins: counts.wins,
      losses: counts.losses,
      draws: counts.draws,
      winRate: dec > 0 ? Number(((counts.wins / dec) * 100).toFixed(1)) : null,
    };
  });

  return {
    dataQualityScore: qualityScore,
    dataQualityLabel,
    candlesCount: candles.length,
    duplicateCandlesRemoved: dupRemoved,
    missingCandleGaps: gaps,
    abnormalPriceGaps: abnormalGaps,
    liveCandleValid,
    staleDataDetected: isPotentiallyStale,
    walkForwardWinRate: adaptiveConfidence?.historicalWinRate ?? null,
    outOfSampleTrades: adaptiveConfidence?.outOfSampleTrades ?? 0,
    historicalDisclaimer: 'Past walk-forward or historical win rate never guarantees future outcomes.',
    strategyStats,
    falseSignalsCount,
    falseSignalsRate: totalSettled > 0 ? Number(((falseSignalsCount / totalSettled) * 100).toFixed(1)) : null,
  };
}

export function buildAll50ModuleStatusMap(params: {
  vwapAvailable: boolean;
  volumeAvailable: boolean;
  mtfAvailableCount: number;
  aiEvaluated: boolean;
  backtestTrades: number;
}): Record<string, 'EXECUTED' | 'UNAVAILABLE'> {
  const {vwapAvailable, volumeAvailable, mtfAvailableCount, aiEvaluated, backtestTrades} = params;
  return {
    '01_multi_timeframe_analysis': mtfAvailableCount > 0 ? 'EXECUTED' : 'UNAVAILABLE',
    '02_market_structure_hh_hl_lh_ll': 'EXECUTED',
    '03_bos_choch_detection': 'EXECUTED',
    '04_support_resistance_zones': 'EXECUTED',
    '05_supply_demand_zones': 'EXECUTED',
    '06_order_block_detection': 'EXECUTED',
    '07_liquidity_sweep_detection': 'EXECUTED',
    '08_fair_value_gap_detection': 'EXECUTED',
    '09_candlestick_pattern_recognition': 'EXECUTED',
    '10_trend_strength_analysis': 'EXECUTED',
    '11_rsi_divergence': 'EXECUTED',
    '12_macd_momentum_confirmation': 'EXECUTED',
    '13_ema_9_21_50_200': 'EXECUTED',
    '14_adx_trend_strength': 'EXECUTED',
    '15_atr_volatility_filter': 'EXECUTED',
    '16_bollinger_bands_squeeze': 'EXECUTED',
    '17_stochastic_rsi': 'EXECUTED',
    '18_vwap_analysis': vwapAvailable ? 'EXECUTED' : 'UNAVAILABLE',
    '19_volume_confirmation': volumeAvailable ? 'EXECUTED' : 'UNAVAILABLE',
    '20_multi_indicator_confluence': 'EXECUTED',
    '21_market_regime_detection': 'EXECUTED',
    '22_ai_chart_pattern_recognition': 'EXECUTED',
    '23_multi_factor_signal_scoring': 'EXECUTED',
    '24_adaptive_confidence_calibration': 'EXECUTED',
    '25_false_breakout_detection': 'EXECUTED',
    '26_momentum_exhaustion_detection': 'EXECUTED',
    '27_economic_news_impact_filter': 'EXECUTED',
    '28_session_analysis': 'EXECUTED',
    '29_volatility_analysis': 'EXECUTED',
    '30_ai_signal_explanation': aiEvaluated ? 'EXECUTED' : 'UNAVAILABLE',
    '31_historical_backtesting': backtestTrades > 0 ? 'EXECUTED' : 'UNAVAILABLE',
    '32_walk_forward_testing': backtestTrades > 0 ? 'EXECUTED' : 'UNAVAILABLE',
    '33_out_of_sample_testing': backtestTrades > 0 ? 'EXECUTED' : 'UNAVAILABLE',
    '34_provider_data_quality_checker': 'EXECUTED',
    '35_live_candle_validation': 'EXECUTED',
    '36_stale_data_detection': 'EXECUTED',
    '37_confidence_calibration': 'EXECUTED',
    '38_strategy_win_loss_stats': 'EXECUTED',
    '39_false_signal_tracking': 'EXECUTED',
    '40_performance_dashboard': 'EXECUTED',
    '41_multi_timeframe_confirmation': mtfAvailableCount > 0 ? 'EXECUTED' : 'UNAVAILABLE',
    '42_call_put_strength_comparison': 'EXECUTED',
    '43_entry_price_validation': 'EXECUTED',
    '44_exact_entry_candle_detection': 'EXECUTED',
    '45_expiry_time_analysis': 'EXECUTED',
    '46_risk_reward_analysis': 'EXECUTED',
    '47_market_noise_filter': 'EXECUTED',
    '48_duplicate_signal_prevention': 'EXECUTED',
    '49_signal_expiry_countdown': 'EXECUTED',
    '50_bangla_weak_market_warning': 'EXECUTED',
  };
}
