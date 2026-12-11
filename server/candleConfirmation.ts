import type {AllowedTimeframe} from './twelveData.ts';
import type {Candle, CandleConfirmationState, SignalDirection} from './types.ts';

export function parseCandleUtcMs(datetime: string): number {
  const clean = datetime.trim();
  if (!clean) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return Date.parse(`${clean}T00:00:00Z`);
  }
  const iso = clean.includes('T') ? clean : clean.replace(' ', 'T');
  return Date.parse(iso.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
}

export function getTimeframeMs(tf: AllowedTimeframe): number {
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

/**
 * Separates closed historical candles from a currently forming candle (if any)
 * strictly using `nowMs` so downstream indicators & backtests have zero look-ahead bias.
 */
export function partitionCandlesByClose(
  candles: Candle[],
  timeframe: AllowedTimeframe,
  nowMs: number = Date.now(),
): {
  closedCandles: Candle[];
  formingCandle: Candle | null;
  latestCandleOpenMs: number;
  latestCandleCloseMs: number;
  isCurrentCandleForming: boolean;
} {
  const tfMs = getTimeframeMs(timeframe);
  if (candles.length === 0) {
    const alignedOpen = Math.floor(nowMs / tfMs) * tfMs;
    return {
      closedCandles: [],
      formingCandle: null,
      latestCandleOpenMs: alignedOpen,
      latestCandleCloseMs: alignedOpen + tfMs,
      isCurrentCandleForming: true,
    };
  }

  const withTs = candles
    .map((c) => ({candle: c, openMs: parseCandleUtcMs(c.datetime)}))
    .filter((x) => Number.isFinite(x.openMs))
    .sort((a, b) => a.openMs - b.openMs);

  if (withTs.length === 0) {
    const alignedOpen = Math.floor(nowMs / tfMs) * tfMs;
    return {
      closedCandles: candles,
      formingCandle: null,
      latestCandleOpenMs: alignedOpen,
      latestCandleCloseMs: alignedOpen + tfMs,
      isCurrentCandleForming: false,
    };
  }

  const latest = withTs[withTs.length - 1];
  const latestCloseMs = latest.openMs + tfMs;
  const isCurrentCandleForming = nowMs >= latest.openMs && nowMs < latestCloseMs;

  if (isCurrentCandleForming && withTs.length > 30) {
    return {
      closedCandles: withTs.slice(0, -1).map((x) => x.candle),
      formingCandle: latest.candle,
      latestCandleOpenMs: latest.openMs,
      latestCandleCloseMs: latestCloseMs,
      isCurrentCandleForming: true,
    };
  }

  return {
    closedCandles: withTs.map((x) => x.candle),
    formingCandle: null,
    latestCandleOpenMs: latest.openMs,
    latestCandleCloseMs: latestCloseMs,
    isCurrentCandleForming,
  };
}

/**
 * Evaluates candle-close confirmation status, live countdown, entry timing validity,
 * and standard confirmation headline.
 */
export function evaluateCandleConfirmation(params: {
  candles: Candle[];
  timeframe: AllowedTimeframe;
  direction: SignalDirection;
  forceConfirmed?: boolean;
  nowMs?: number;
}): CandleConfirmationState {
  const {candles, timeframe, direction, forceConfirmed = false, nowMs = Date.now()} = params;
  const tfMs = getTimeframeMs(timeframe);
  const partitioned = partitionCandlesByClose(candles, timeframe, nowMs);

  const openMs = partitioned.latestCandleOpenMs;
  const closeMs = partitioned.latestCandleCloseMs;
  const remainingMs = Math.max(0, closeMs - nowMs);
  const remainingSeconds = forceConfirmed ? 0 : Math.ceil(remainingMs / 1000);
  const elapsedPct = forceConfirmed
    ? 100
    : Math.max(0, Math.min(100, Math.round(((nowMs - openMs) / Math.max(tfMs, 1)) * 100)));

  const isForming = forceConfirmed ? false : partitioned.isCurrentCandleForming;

  if (direction === 'NO TRADE') {
    return {
      status: 'UNCONFIRMED',
      headline: 'NO TRADE — WAIT FOR VALID SETUP',
      isCandleForming: isForming,
      candleOpenAt: new Date(openMs).toISOString(),
      candleCloseAt: new Date(closeMs).toISOString(),
      confirmedAt: null,
      remainingSeconds,
      elapsedPct,
      entryTimingValid: false,
      entryTimingNote: 'No confirmed directional setup; stand aside.',
    };
  }

  if (isForming) {
    return {
      status: 'POTENTIAL',
      headline: 'POTENTIAL SIGNAL — WAITING FOR CANDLE CLOSE',
      isCandleForming: true,
      candleOpenAt: new Date(openMs).toISOString(),
      candleCloseAt: new Date(closeMs).toISOString(),
      confirmedAt: null,
      remainingSeconds,
      elapsedPct,
      entryTimingValid: false,
      entryTimingNote: `Active ${timeframe} candle still forming (${remainingSeconds}s remaining). Wait for candle close confirmation before entry.`,
    };
  }

  const confirmedTimestamp = new Date(Math.min(nowMs, closeMs)).toISOString();
  const timeSinceCloseSec = Math.max(0, Math.round((nowMs - closeMs) / 1000));
  // Valid entry window immediately after candle close (up to 45% of one candle interval or 90s min)
  const validWindowSec = Math.max(90, Math.round((tfMs / 1000) * 0.45));
  const entryTimingValid = timeSinceCloseSec <= validWindowSec;

  return {
    status: 'CONFIRMED',
    headline: direction === 'CALL' ? 'CONFIRMED SIGNAL — CALL' : 'CONFIRMED SIGNAL — PUT',
    isCandleForming: false,
    candleOpenAt: new Date(openMs).toISOString(),
    candleCloseAt: new Date(closeMs).toISOString(),
    confirmedAt: confirmedTimestamp,
    remainingSeconds: 0,
    elapsedPct: 100,
    entryTimingValid,
    entryTimingNote: entryTimingValid
      ? `Confirmed on closed ${timeframe} candle. Optimal entry window active.`
      : `Closed candle confirmed ${Math.round(timeSinceCloseSec / 60)}m ago — verify current candle open price before entering.`,
  };
}

/**
 * Computes the phase modulo [0, tfMs) for candle openings from verified market candles,
 * normalizing away sub-minute jitter for minute/hour timeframes and falling back to 0 (UTC-aligned)
 * if no sane recent candle timestamp exists.
 */
export function computeCandleAnchorMod(
  candles: Candle[],
  timeframe: AllowedTimeframe,
  nowMs: number = Date.now(),
): number {
  const tfMs = getTimeframeMs(timeframe);
  if (tfMs === 60_000) {
    // M1 candles strictly align on exact :00 second boundaries
    return 0;
  }

  const parsed = candles
    .map((c) => parseCandleUtcMs(c.datetime))
    .filter((ts) => Number.isFinite(ts) && ts <= nowMs + tfMs + 60_000 && ts >= nowMs - 14 * 24 * 60 * 60_000)
    .sort((a, b) => a - b);

  if (parsed.length === 0) {
    return 0;
  }

  const latestOpenMs = parsed[parsed.length - 1];
  const roundedMinuteOpenMs = Math.round(latestOpenMs / 60_000) * 60_000;
  return ((roundedMinuteOpenMs % tfMs) + tfMs) % tfMs;
}

/**
 * Schedules the next valid upcoming candle boundary strictly after `nowMs` (`0 < entryTimeMs - nowMs <= tfMs`),
 * and calculates `expiresAtMs = entryTimeMs + expiryDurationMs` separately from timeframe.
 */
export function scheduleNextCandleEntry(params: {
  candles: Candle[];
  timeframe: AllowedTimeframe;
  expiryDurationMs: number;
  nowMs?: number;
}): {
  entryTimeMs: number;
  expiresAtMs: number;
  entryTime: string;
  expiresAt: string;
  anchorModMs: number;
} {
  const {candles, timeframe, expiryDurationMs, nowMs = Date.now()} = params;
  const tfMs = getTimeframeMs(timeframe);
  const anchorModMs = computeCandleAnchorMod(candles, timeframe, nowMs);

  const steps = Math.floor((nowMs - anchorModMs) / tfMs) + 1;
  let entryTimeMs = anchorModMs + steps * tfMs;

  while (entryTimeMs <= nowMs) {
    entryTimeMs += tfMs;
  }
  while (entryTimeMs - nowMs > tfMs) {
    entryTimeMs -= tfMs;
  }

  const safeExpiryMs = Number.isFinite(expiryDurationMs) && expiryDurationMs > 0 ? expiryDurationMs : tfMs;
  const expiresAtMs = entryTimeMs + safeExpiryMs;

  return {
    entryTimeMs,
    expiresAtMs,
    entryTime: new Date(entryTimeMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    anchorModMs,
  };
}
