import WebSocket from 'ws';
import {
  DERIV_SYNTHETIC_DESCRIPTORS,
  findDerivSyntheticDescriptor,
  getMarketLogoMeta,
  isDerivSyntheticSymbol,
  normalizeDerivSymbol,
} from '../shared/marketLogos.ts';
import type {AllowedTimeframe} from './twelveData.ts';
import type {Candle, MarketSymbol} from './types.ts';

const DERIV_PUBLIC_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';
const WS_CONNECT_TIMEOUT_MS = 8_000;
const WS_RPC_TIMEOUT_MS = 9_500;
const WS_KEEPALIVE_MS = 25_000;

export {isDerivSyntheticSymbol, normalizeDerivSymbol};

export class DerivWsError extends Error {
  code: 'TIMEOUT' | 'UPSTREAM_ERROR' | 'INVALID_SYMBOL' | 'NETWORK_ERROR' | 'NO_DATA';

  constructor(
    message: string,
    code: 'TIMEOUT' | 'UPSTREAM_ERROR' | 'INVALID_SYMBOL' | 'NETWORK_ERROR' | 'NO_DATA',
  ) {
    super(message);
    this.code = code;
  }
}

export interface DerivCandleBatch {
  symbol: string;
  apiSymbol: string;
  name: string;
  candles: Candle[];
  livePrice: number;
  dataTimestamp: string;
}

export interface DerivQuoteResult {
  symbol: string;
  apiSymbol: string;
  name: string;
  price: number;
  open: number;
  high: number;
  low: number;
  previousClose: number;
  change: number;
  changePct: number;
  timestamp: string;
}

export interface DerivConnectionStatus {
  configured: boolean;
  connected: boolean;
  endpoint: string;
  activeSymbolsCount: number;
  latencyMs: number | null;
  checkedAt: string;
  error?: string;
}

interface PendingRpc {
  resolve: (data: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let wsInstance: WebSocket | null = null;
let wsConnectPromise: Promise<WebSocket> | null = null;
let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
let nextReqId = 1;
const pendingRpcs = new Map<number, PendingRpc>();

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const candlesCache = new Map<string, CacheEntry<DerivCandleBatch>>();
const quoteCache = new Map<string, CacheEntry<DerivQuoteResult>>();
let activeSymbolsCache: CacheEntry<Set<string>> | null = null;
let statusCache: {value: DerivConnectionStatus; expiresAt: number} | null = null;

function timeframeToDerivGranularity(tf: AllowedTimeframe): number {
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

function rejectAllPending(reason: string): void {
  for (const [reqId, pending] of pendingRpcs.entries()) {
    clearTimeout(pending.timer);
    pending.reject(new DerivWsError(reason, 'NETWORK_ERROR'));
    pendingRpcs.delete(reqId);
  }
}

function cleanupSocket(): void {
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
  if (wsInstance) {
    try {
      wsInstance.removeAllListeners();
      if (wsInstance.readyState === WebSocket.OPEN || wsInstance.readyState === WebSocket.CONNECTING) {
        wsInstance.terminate();
      }
    } catch {
      // ignore close errors
    }
    wsInstance = null;
  }
  wsConnectPromise = null;
}

async function getOrOpenDerivSocket(): Promise<WebSocket> {
  if (wsInstance && wsInstance.readyState === WebSocket.OPEN) {
    return wsInstance;
  }
  if (wsConnectPromise) {
    return wsConnectPromise;
  }

  wsConnectPromise = new Promise<WebSocket>((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(DERIV_PUBLIC_WS_URL, {
      handshakeTimeout: WS_CONNECT_TIMEOUT_MS,
      headers: {
        'User-Agent': 'QuantexTerminal/1.0',
      },
    });

    const connectTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanupSocket();
        reject(new DerivWsError('Deriv public WebSocket handshake timed out.', 'TIMEOUT'));
      }
    }, WS_CONNECT_TIMEOUT_MS);

    ws.on('open', () => {
      clearTimeout(connectTimer);
      if (settled) return;
      settled = true;
      wsInstance = ws;
      wsConnectPromise = null;

      if (keepaliveTimer) clearInterval(keepaliveTimer);
      keepaliveTimer = setInterval(() => {
        if (wsInstance && wsInstance.readyState === WebSocket.OPEN) {
          try {
            wsInstance.send(JSON.stringify({ping: 1}));
          } catch {
            // ignore ping failure; close event handles reset
          }
        }
      }, WS_KEEPALIVE_MS);
      keepaliveTimer.unref?.();

      resolve(ws);
    });

    ws.on('message', (raw) => {
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        const payload = JSON.parse(text) as Record<string, unknown>;
        const reqId = Number(payload.req_id);
        if (!Number.isFinite(reqId)) return;
        const pending = pendingRpcs.get(reqId);
        if (!pending) return;

        clearTimeout(pending.timer);
        pendingRpcs.delete(reqId);

        if (payload.error && typeof payload.error === 'object') {
          const errObj = payload.error as {message?: string; code?: string};
          const msg = errObj.message || 'Deriv API returned an error.';
          const codeStr = String(errObj.code || '').toLowerCase();
          pending.reject(
            new DerivWsError(
              msg,
              codeStr.includes('symbol') || codeStr.includes('invalid') ? 'INVALID_SYMBOL' : 'UPSTREAM_ERROR',
            ),
          );
          return;
        }

        pending.resolve(payload);
      } catch {
        // Ignore malformed non-RPC frames
      }
    });

    ws.on('error', (err) => {
      clearTimeout(connectTimer);
      const message = err instanceof Error ? err.message : 'Deriv WebSocket connection error';
      if (!settled) {
        settled = true;
        cleanupSocket();
        reject(new DerivWsError(message, 'NETWORK_ERROR'));
      } else {
        cleanupSocket();
        rejectAllPending(message);
      }
    });

    ws.on('close', () => {
      clearTimeout(connectTimer);
      if (!settled) {
        settled = true;
        cleanupSocket();
        reject(new DerivWsError('Deriv WebSocket closed during handshake.', 'NETWORK_ERROR'));
      } else {
        cleanupSocket();
        rejectAllPending('Deriv WebSocket connection closed.');
      }
    });
  });

  return wsConnectPromise;
}

async function sendDerivRpc(
  payload: Record<string, unknown>,
  timeoutMs = WS_RPC_TIMEOUT_MS,
  retried = false,
): Promise<Record<string, unknown>> {
  const ws = await getOrOpenDerivSocket();
  const reqId = nextReqId++;
  if (nextReqId > 1_000_000_000) nextReqId = 1;

  try {
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpcs.delete(reqId);
        reject(new DerivWsError(`Deriv WebSocket RPC timed out after ${timeoutMs}ms.`, 'TIMEOUT'));
      }, timeoutMs);

      pendingRpcs.set(reqId, {resolve, reject, timer});

      try {
        ws.send(JSON.stringify({...payload, req_id: reqId}));
      } catch (err) {
        clearTimeout(timer);
        pendingRpcs.delete(reqId);
        reject(
          new DerivWsError(
            err instanceof Error ? err.message : 'Failed to send Deriv WebSocket frame.',
            'NETWORK_ERROR',
          ),
        );
      }
    });
  } catch (err) {
    if (!retried && err instanceof DerivWsError && err.code === 'NETWORK_ERROR') {
      cleanupSocket();
      return sendDerivRpc(payload, timeoutMs, true);
    }
    throw err;
  }
}

function parseDerivCandlesPayload(payload: Record<string, unknown>): Candle[] {
  const rawList = Array.isArray(payload.candles) ? payload.candles : [];
  const dedup = new Map<number, Candle>();

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const epochSec = Number(row.epoch);
    const open = Number(row.open);
    const high = Number(row.high);
    const low = Number(row.low);
    const close = Number(row.close);
    if (
      !Number.isFinite(epochSec) ||
      epochSec <= 0 ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0 ||
      high < low
    ) {
      continue;
    }

    const ms = Math.round(epochSec * 1000);
    dedup.set(ms, {
      datetime: new Date(ms).toISOString(),
      open,
      high,
      low,
      close,
    });
  }

  return Array.from(dedup.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, candle]) => candle);
}

export function getDerivSyntheticCatalog(): MarketSymbol[] {
  return DERIV_SYNTHETIC_DESCRIPTORS.map((desc) => ({
    symbol: desc.symbol,
    name: `${desc.name} (Deriv 24/7)`,
    category: 'Synthetic (24/7)',
    logoId: getMarketLogoMeta(desc.symbol).logoId,
    currencyBase: desc.shortCode,
    currencyQuote: 'IDX',
    source: 'DERIV',
    marketType: 'REAL',
    venue: 'DERIV_SYNTHETIC',
    isOtc: false,
    openNow: true,
  }));
}

export async function fetchDerivActiveSymbols(bypassCache = false): Promise<Set<string>> {
  if (!bypassCache && activeSymbolsCache && activeSymbolsCache.expiresAt > Date.now()) {
    return activeSymbolsCache.value;
  }

  const res = await sendDerivRpc({active_symbols: 'brief'});
  const rows = Array.isArray(res.active_symbols) ? res.active_symbols : [];
  const syms = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const sym = String(obj.underlying_symbol || obj.symbol || '').trim();
    if (sym) syms.add(sym);
  }

  if (syms.size > 0) {
    activeSymbolsCache = {
      value: syms,
      expiresAt: Date.now() + 300_000,
    };
  }
  return syms;
}

export async function fetchDerivCandles(
  rawSymbol: string,
  timeframe: AllowedTimeframe,
  count = 160,
  options: {bypassCache?: boolean} = {},
): Promise<DerivCandleBatch> {
  const desc = findDerivSyntheticDescriptor(rawSymbol);
  if (!desc) {
    throw new DerivWsError(`Unsupported Deriv Synthetic symbol: ${rawSymbol}`, 'INVALID_SYMBOL');
  }

  const normalizedCount = Math.max(20, Math.min(500, Math.round(count)));
  const cacheKey = `${desc.apiSymbol}:${timeframe}:${normalizedCount}`;
  if (!options.bypassCache) {
    const cached = candlesCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const granularity = timeframeToDerivGranularity(timeframe);
  const payload = await sendDerivRpc({
    ticks_history: desc.apiSymbol,
    adjust_start_time: 1,
    count: normalizedCount,
    end: 'latest',
    style: 'candles',
    granularity,
  });

  const candles = parseDerivCandlesPayload(payload);
  if (candles.length === 0) {
    throw new DerivWsError(`Deriv returned zero live candles for ${desc.symbol} (${timeframe}).`, 'NO_DATA');
  }

  const latest = candles[candles.length - 1];
  const result: DerivCandleBatch = {
    symbol: desc.symbol,
    apiSymbol: desc.apiSymbol,
    name: desc.name,
    candles,
    livePrice: latest.close,
    dataTimestamp: latest.datetime,
  };

  candlesCache.set(cacheKey, {
    value: result,
    expiresAt: Date.now() + 8_000,
  });

  quoteCache.set(desc.apiSymbol, {
    value: {
      symbol: desc.symbol,
      apiSymbol: desc.apiSymbol,
      name: desc.name,
      price: latest.close,
      open: latest.open,
      high: latest.high,
      low: latest.low,
      previousClose: candles.length >= 2 ? candles[candles.length - 2].close : latest.open,
      change: Number((latest.close - (candles.length >= 2 ? candles[candles.length - 2].close : latest.open)).toFixed(6)),
      changePct:
        (candles.length >= 2 ? candles[candles.length - 2].close : latest.open) > 0
          ? Number(
              (
                ((latest.close - (candles.length >= 2 ? candles[candles.length - 2].close : latest.open)) /
                  (candles.length >= 2 ? candles[candles.length - 2].close : latest.open)) *
                100
              ).toFixed(4),
            )
          : 0,
      timestamp: latest.datetime,
    },
    expiresAt: Date.now() + 3_000,
  });

  return result;
}

export async function fetchDerivHistoricalWindow(
  rawSymbol: string,
  timeframe: AllowedTimeframe,
  startMs: number,
  endMs: number,
): Promise<Candle[]> {
  const desc = findDerivSyntheticDescriptor(rawSymbol);
  if (!desc) {
    throw new DerivWsError(`Unsupported Deriv Synthetic symbol: ${rawSymbol}`, 'INVALID_SYMBOL');
  }

  const granularity = timeframeToDerivGranularity(timeframe);
  const startSec = Math.max(0, Math.floor(startMs / 1000) - granularity * 3);
  const endSec = Math.min(Math.floor(Date.now() / 1000), Math.ceil(endMs / 1000) + granularity * 3);

  const payload = await sendDerivRpc({
    ticks_history: desc.apiSymbol,
    adjust_start_time: 1,
    start: startSec,
    end: Math.max(startSec + granularity, endSec),
    style: 'candles',
    granularity,
    count: 120,
  });

  return parseDerivCandlesPayload(payload);
}

export async function fetchDerivQuote(rawSymbol: string): Promise<DerivQuoteResult> {
  const desc = findDerivSyntheticDescriptor(rawSymbol);
  if (!desc) {
    throw new DerivWsError(`Unsupported Deriv Synthetic symbol: ${rawSymbol}`, 'INVALID_SYMBOL');
  }

  const cached = quoteCache.get(desc.apiSymbol);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const batch = await fetchDerivCandles(desc.symbol, '1min', 24, {bypassCache: true});
  const candles = batch.candles;
  const latest = candles[candles.length - 1];
  const prevClose = candles.length >= 2 ? candles[candles.length - 2].close : latest.open;
  const change = prevClose > 0 ? Number((latest.close - prevClose).toFixed(6)) : 0;
  const changePct = prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(4)) : 0;

  const quote: DerivQuoteResult = {
    symbol: desc.symbol,
    apiSymbol: desc.apiSymbol,
    name: desc.name,
    price: latest.close,
    open: latest.open,
    high: latest.high,
    low: latest.low,
    previousClose: prevClose,
    change,
    changePct,
    timestamp: latest.datetime,
  };

  quoteCache.set(desc.apiSymbol, {
    value: quote,
    expiresAt: Date.now() + 3_000,
  });

  return quote;
}

export async function getDerivConnectionStatus(forceProbe = false): Promise<DerivConnectionStatus> {
  if (!forceProbe && statusCache && statusCache.expiresAt > Date.now()) {
    return statusCache.value;
  }

  const checkedAt = new Date().toISOString();
  const started = Date.now();
  try {
    const syms = await fetchDerivActiveSymbols(forceProbe);
    const latencyMs = Date.now() - started;
    const status: DerivConnectionStatus = {
      configured: true,
      connected: syms.size > 0,
      endpoint: DERIV_PUBLIC_WS_URL,
      activeSymbolsCount: syms.size,
      latencyMs,
      checkedAt,
      ...(syms.size === 0 ? {error: 'Deriv returned empty active_symbols list.'} : {}),
    };
    statusCache = {
      value: status,
      expiresAt: Date.now() + 20_000,
    };
    return status;
  } catch (err) {
    const latencyMs = Date.now() - started;
    const status: DerivConnectionStatus = {
      configured: true,
      connected: false,
      endpoint: DERIV_PUBLIC_WS_URL,
      activeSymbolsCount: 0,
      latencyMs,
      checkedAt,
      error: err instanceof Error ? err.message : 'Deriv WebSocket probe failed.',
    };
    statusCache = {
      value: status,
      expiresAt: Date.now() + 8_000,
    };
    return status;
  }
}
