import {
  isAllowedTimeframe,
  isRealMarketSymbol,
  timeframeToMs,
  type AllowedTimeframe,
} from './twelveData.ts';
import {getMarketLogoMeta} from '../shared/marketLogos.ts';
import type {Candle, MarketSymbol} from './types.ts';

const BINANCE_HOSTS = ['https://api.binance.com', 'https://data-api.binance.vision'] as const;
const BINANCE_TIMEOUT_MS = 5_000;

export type BinanceErrorCode =
  | 'UNSUPPORTED_MARKET'
  | 'UNSUPPORTED_TIMEFRAME'
  | 'SYMBOL_INACTIVE'
  | 'RATE_LIMITED'
  | 'STALE_DATA'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'UPSTREAM_ERROR';

export class BinanceError extends Error {
  code: BinanceErrorCode;

  constructor(message: string, code: BinanceErrorCode) {
    super(message);
    this.code = code;
  }
}

export type BinanceHttpFetcher = (
  url: string,
) => Promise<{ok: boolean; status: number; data: unknown}>;

const defaultBinanceFetcher: BinanceHttpFetcher = async (url: string) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BINANCE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    return {ok: res.ok, status: res.status, data};
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new BinanceError('Binance public market request timed out.', 'TIMEOUT');
    }
    throw new BinanceError(
      err instanceof Error ? err.message : 'Network error connecting to Binance API.',
      'NETWORK_ERROR',
    );
  } finally {
    clearTimeout(timer);
  }
};

let customBinanceFetcher: BinanceHttpFetcher | null = null;
export function setBinanceTestFetcher(fetcher: BinanceHttpFetcher | null): void {
  customBinanceFetcher = fetcher;
}

/**
 * Curated map of supported cryptocurrency markets -> official Binance Spot USDT pairs.
 * Strictly crypto-only: Forex, Commodities, Equities, and OTC symbols are rejected.
 */
const BINANCE_CRYPTO_MAP: Record<string, {binanceSymbol: string; name: string}> = {
  'BTC/USD': {binanceSymbol: 'BTCUSDT', name: 'Bitcoin / US Dollar'},
  'BTC/USDT': {binanceSymbol: 'BTCUSDT', name: 'Bitcoin / TetherUS'},
  BTCUSD: {binanceSymbol: 'BTCUSDT', name: 'Bitcoin / US Dollar'},
  BTCUSDT: {binanceSymbol: 'BTCUSDT', name: 'Bitcoin / TetherUS'},
  'ETH/USD': {binanceSymbol: 'ETHUSDT', name: 'Ethereum / US Dollar'},
  'ETH/USDT': {binanceSymbol: 'ETHUSDT', name: 'Ethereum / TetherUS'},
  ETHUSD: {binanceSymbol: 'ETHUSDT', name: 'Ethereum / US Dollar'},
  ETHUSDT: {binanceSymbol: 'ETHUSDT', name: 'Ethereum / TetherUS'},
  'SOL/USD': {binanceSymbol: 'SOLUSDT', name: 'Solana / US Dollar'},
  'SOL/USDT': {binanceSymbol: 'SOLUSDT', name: 'Solana / TetherUS'},
  SOLUSD: {binanceSymbol: 'SOLUSDT', name: 'Solana / US Dollar'},
  SOLUSDT: {binanceSymbol: 'SOLUSDT', name: 'Solana / TetherUS'},
  'XRP/USD': {binanceSymbol: 'XRPUSDT', name: 'Ripple / US Dollar'},
  'XRP/USDT': {binanceSymbol: 'XRPUSDT', name: 'Ripple / TetherUS'},
  XRPUSD: {binanceSymbol: 'XRPUSDT', name: 'Ripple / US Dollar'},
  XRPUSDT: {binanceSymbol: 'XRPUSDT', name: 'Ripple / TetherUS'},
  'BNB/USD': {binanceSymbol: 'BNBUSDT', name: 'BNB / US Dollar'},
  'BNB/USDT': {binanceSymbol: 'BNBUSDT', name: 'BNB / TetherUS'},
  'ADA/USD': {binanceSymbol: 'ADAUSDT', name: 'Cardano / US Dollar'},
  'ADA/USDT': {binanceSymbol: 'ADAUSDT', name: 'Cardano / TetherUS'},
  'DOGE/USD': {binanceSymbol: 'DOGEUSDT', name: 'Dogecoin / US Dollar'},
  'DOGE/USDT': {binanceSymbol: 'DOGEUSDT', name: 'Dogecoin / TetherUS'},
  'AVAX/USD': {binanceSymbol: 'AVAXUSDT', name: 'Avalanche / US Dollar'},
  'AVAX/USDT': {binanceSymbol: 'AVAXUSDT', name: 'Avalanche / TetherUS'},
  'LINK/USD': {binanceSymbol: 'LINKUSDT', name: 'Chainlink / US Dollar'},
  'LINK/USDT': {binanceSymbol: 'LINKUSDT', name: 'Chainlink / TetherUS'},
  'LTC/USD': {binanceSymbol: 'LTCUSDT', name: 'Litecoin / US Dollar'},
  'LTC/USDT': {binanceSymbol: 'LTCUSDT', name: 'Litecoin / TetherUS'},
  'DOT/USD': {binanceSymbol: 'DOTUSDT', name: 'Polkadot / US Dollar'},
  'DOT/USDT': {binanceSymbol: 'DOTUSDT', name: 'Polkadot / TetherUS'},
};

export function isBinanceSupportedCryptoSymbol(standardSymbol: string): boolean {
  return Boolean(toBinanceSymbol(standardSymbol));
}

export function toBinanceSymbol(standardSymbol: string): string | null {
  const clean = standardSymbol.trim().toUpperCase();
  if (!isRealMarketSymbol(clean)) return null;
  if (clean.includes('OTC') || clean.includes('SYNTH')) return null;
  const direct = BINANCE_CRYPTO_MAP[clean];
  if (direct) return direct.binanceSymbol;
  return null;
}

export function toBinanceInterval(tf: AllowedTimeframe): string | null {
  switch (tf) {
    case '1min':
      return '1m';
    case '5min':
      return '5m';
    case '15min':
      return '15m';
    case '30min':
      return '30m';
    case '1h':
      return '1h';
    case '4h':
      return '4h';
    case '1day':
      return '1d';
  }
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
let preferredHostIdx = 0;
let rateLimitedUntil = 0;
let lastError: string | null = null;
let lastSuccessAt: string | null = null;
let exchangeInfoCache: {symbols: Set<string>; expiresAt: number} | null = null;

export function resetBinanceRuntimeState(): void {
  cache.clear();
  inFlight.clear();
  preferredHostIdx = 0;
  rateLimitedUntil = 0;
  lastError = null;
  lastSuccessAt = null;
  exchangeInfoCache = null;
}

async function cachedCall<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  bypassCache = false,
): Promise<T> {
  const now = Date.now();
  for (const [k, entry] of cache.entries()) {
    if (entry.expiresAt <= now) cache.delete(k);
  }
  if (!bypassCache) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.value as T;
    }
  }
  const existing = inFlight.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const p = fn()
    .then((val) => {
      cache.set(key, {value: val, expiresAt: Date.now() + ttlMs});
      return val;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, p);
  return p;
}

async function binanceGet(pathAndQuery: string): Promise<unknown> {
  if (rateLimitedUntil > Date.now()) {
    throw new BinanceError('Binance API rate-limit cooldown active.', 'RATE_LIMITED');
  }

  const fetcher = customBinanceFetcher ?? defaultBinanceFetcher;
  const hostOrder = preferredHostIdx === 0 ? [BINANCE_HOSTS[0], BINANCE_HOSTS[1]] : [BINANCE_HOSTS[1], BINANCE_HOSTS[0]];
  let lastCaught: Error | null = null;

  for (let i = 0; i < hostOrder.length; i++) {
    const host = hostOrder[i];
    const url = `${host}${pathAndQuery}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const {ok, status, data} = await fetcher(url);
        if (status === 429 || status === 418) {
          rateLimitedUntil = Date.now() + 20_000;
          lastError = `Binance rate-limited (HTTP ${status})`;
          throw new BinanceError(lastError, 'RATE_LIMITED');
        }
        // HTTP 451 (geo restriction) or 5xx on primary -> fail over immediately to mirror host
        if (status === 451 || status >= 500) {
          lastError = `Binance HTTP ${status}`;
          if (status >= 500 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 220));
            continue;
          }
          break; // try alternate official host
        }
        if (!ok || data === null) {
          const errObj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
          const msg = typeof errObj.msg === 'string' ? errObj.msg : `Binance HTTP ${status}`;
          lastError = msg;
          throw new BinanceError(msg, 'UPSTREAM_ERROR');
        }

        preferredHostIdx = host === BINANCE_HOSTS[0] ? 0 : 1;
        lastError = null;
        lastSuccessAt = new Date().toISOString();
        return data;
      } catch (err) {
        if (err instanceof BinanceError) {
          if (err.code === 'RATE_LIMITED' || err.code === 'UPSTREAM_ERROR') {
            throw err;
          }
          lastCaught = err;
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 220));
            continue;
          }
          break;
        }
        lastCaught = err instanceof Error ? err : new Error('Binance fetch error');
        break;
      }
    }
  }

  lastError = lastCaught?.message || 'Binance Spot API unreachable.';
  if (lastCaught instanceof BinanceError) throw lastCaught;
  throw new BinanceError(lastError, 'NETWORK_ERROR');
}

/**
 * Validates active SPOT symbols against official GET /api/v3/exchangeInfo?permissions=SPOT.
 */
export async function fetchBinanceExchangeSymbols(bypassCache = false): Promise<Set<string>> {
  if (!bypassCache && exchangeInfoCache && exchangeInfoCache.expiresAt > Date.now()) {
    return exchangeInfoCache.symbols;
  }

  const data = await binanceGet('/api/v3/exchangeInfo?permissions=SPOT&showPermissionSets=false');
  const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const list = Array.isArray(obj.symbols) ? obj.symbols : [];
  const activeSet = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const sym = typeof row.symbol === 'string' ? row.symbol.trim().toUpperCase() : '';
    const status = typeof row.status === 'string' ? row.status.trim().toUpperCase() : '';
    if (!sym || status !== 'TRADING') continue;
    if (row.isSpotTradingAllowed === false) continue;
    activeSet.add(sym);
  }

  if (activeSet.size > 0) {
    exchangeInfoCache = {symbols: activeSet, expiresAt: Date.now() + 10 * 60_000};
  }
  return activeSet;
}

export async function getBinanceSupportedCryptoSymbols(): Promise<MarketSymbol[]> {
  let activeSpotSet: Set<string> | null = null;
  try {
    activeSpotSet = await fetchBinanceExchangeSymbols(false);
  } catch {
    activeSpotSet = null;
  }

  const uniqueStandard = ['BTC/USD', 'ETH/USD', 'SOL/USD', 'XRP/USD', 'BNB/USD', 'ADA/USD', 'DOGE/USD', 'AVAX/USD', 'LINK/USD', 'LTC/USD'];
  const out: MarketSymbol[] = [];
  for (const std of uniqueStandard) {
    const meta = BINANCE_CRYPTO_MAP[std];
    if (!meta) continue;
    if (activeSpotSet && !activeSpotSet.has(meta.binanceSymbol)) continue;
    out.push({
      symbol: std,
      name: meta.name,
      category: 'Crypto',
      logoId: getMarketLogoMeta(std).logoId,
      source: 'BINANCE_SPOT',
      openNow: true, // Crypto spot markets trade 24/7
    });
  }
  return out;
}

function parseKlinesRows(rawRows: unknown): Candle[] {
  if (!Array.isArray(rawRows)) return [];
  const seen = new Set<string>();
  const candles: Candle[] = [];

  for (const row of rawRows) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openTimeMs = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);

    if (
      !Number.isFinite(openTimeMs) ||
      openTimeMs <= 0 ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      open <= 0 ||
      close <= 0 ||
      high <= 0 ||
      low <= 0 ||
      high < low
    ) {
      continue;
    }

    const iso = new Date(openTimeMs).toISOString();
    if (seen.has(iso)) continue;
    seen.add(iso);

    candles.push({
      datetime: iso,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : undefined,
    });
  }

  candles.sort((a, b) => Date.parse(a.datetime) - Date.parse(b.datetime));
  return candles;
}

export async function fetchBinanceKlines(
  standardSymbol: string,
  interval: AllowedTimeframe,
  options: {limit?: number; startTimeMs?: number; endTimeMs?: number; bypassCache?: boolean; requireFresh?: boolean} = {},
): Promise<{
  symbol: string;
  binanceSymbol: string;
  candles: Candle[];
  livePrice: number;
  dataTimestamp: string;
}> {
  const bSym = toBinanceSymbol(standardSymbol);
  if (!bSym) {
    throw new BinanceError(
      `Binance supports cryptocurrency pairs only (${standardSymbol} is not a supported crypto spot pair).`,
      'UNSUPPORTED_MARKET',
    );
  }
  if (!isAllowedTimeframe(interval)) {
    throw new BinanceError(`Unsupported timeframe ${interval}.`, 'UNSUPPORTED_TIMEFRAME');
  }
  const bInterval = toBinanceInterval(interval);
  if (!bInterval) {
    throw new BinanceError(`Unsupported Binance interval ${interval}.`, 'UNSUPPORTED_TIMEFRAME');
  }

  // Validate active TRADING status via cached exchangeInfo (best-effort if network hiccups, strict if present)
  try {
    const activeSet = await fetchBinanceExchangeSymbols(false);
    if (activeSet.size > 0 && !activeSet.has(bSym)) {
      throw new BinanceError(`Binance symbol ${bSym} is not active for Spot trading.`, 'SYMBOL_INACTIVE');
    }
  } catch (err) {
    if (err instanceof BinanceError && err.code === 'SYMBOL_INACTIVE') throw err;
  }

  const limit = Math.max(1, Math.min(1000, options.limit ?? 240));
  const queryParts = [
    `symbol=${encodeURIComponent(bSym)}`,
    `interval=${encodeURIComponent(bInterval)}`,
    `limit=${limit}`,
  ];
  if (options.startTimeMs !== undefined && Number.isFinite(options.startTimeMs)) {
    queryParts.push(`startTime=${Math.floor(options.startTimeMs)}`);
  }
  if (options.endTimeMs !== undefined && Number.isFinite(options.endTimeMs)) {
    queryParts.push(`endTime=${Math.floor(options.endTimeMs)}`);
  }

  const cacheKey = `klines:${bSym}:${bInterval}:${limit}:${options.startTimeMs ?? ''}:${options.endTimeMs ?? ''}`;
  const ttlMs = interval === '1min' ? 10_000 : interval === '5min' ? 18_000 : 30_000;

  return cachedCall(
    cacheKey,
    ttlMs,
    async () => {
      const raw = await binanceGet(`/api/v3/klines?${queryParts.join('&')}`);
      const candles = parseKlinesRows(raw);
      if (candles.length === 0) {
        throw new BinanceError(`Binance returned empty OHLC klines for ${bSym}.`, 'UPSTREAM_ERROR');
      }

      const requireFresh = options.requireFresh ?? (options.startTimeMs === undefined && options.endTimeMs === undefined);
      const latest = candles[candles.length - 1];
      if (requireFresh) {
        const latestMs = Date.parse(latest.datetime);
        const ageMs = Number.isFinite(latestMs) ? Math.max(0, Date.now() - latestMs) : Infinity;
        const intervalMs = timeframeToMs(interval);
        if (!Number.isFinite(latestMs) || ageMs > Math.max(intervalMs * 3.5, 10 * 60_000)) {
          throw new BinanceError(`Binance klines for ${bSym} are stale.`, 'STALE_DATA');
        }
      }

      // Fetch exact ticker price when fetching live series so livePrice matches ticker precision
      let livePrice = latest.close;
      let dataTimestamp = latest.datetime;
      if (requireFresh) {
        try {
          const tick = await fetchBinanceLivePrice(standardSymbol, Boolean(options.bypassCache));
          livePrice = tick.price;
          dataTimestamp = tick.fetchedAt;
        } catch {
          livePrice = latest.close;
        }
      }

      console.info(
        `[Binance] ${bSym} (${bInterval}) candles=${candles.length} livePrice=${livePrice} ts=${dataTimestamp}`,
      );

      return {
        symbol: standardSymbol.toUpperCase().trim(),
        binanceSymbol: bSym,
        candles,
        livePrice,
        dataTimestamp,
      };
    },
    Boolean(options.bypassCache),
  );
}

export async function fetchBinanceLivePrice(
  standardSymbol: string,
  bypassCache = false,
): Promise<{symbol: string; binanceSymbol: string; price: number; fetchedAt: string}> {
  const bSym = toBinanceSymbol(standardSymbol);
  if (!bSym) {
    throw new BinanceError(`Unsupported crypto symbol ${standardSymbol} on Binance.`, 'UNSUPPORTED_MARKET');
  }

  return cachedCall(
    `price:${bSym}`,
    6_000,
    async () => {
      const data = await binanceGet(`/api/v3/ticker/price?symbol=${encodeURIComponent(bSym)}`);
      const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
      const returnedSym = typeof obj.symbol === 'string' ? obj.symbol.trim().toUpperCase() : '';
      const price = Number(obj.price);
      if (returnedSym !== bSym || !Number.isFinite(price) || price <= 0) {
        throw new BinanceError(`Invalid price payload from Binance for ${bSym}.`, 'UPSTREAM_ERROR');
      }
      return {
        symbol: standardSymbol.toUpperCase().trim(),
        binanceSymbol: bSym,
        price,
        fetchedAt: new Date().toISOString(),
      };
    },
    bypassCache,
  );
}

export async function fetchBinanceLiveQuotes(standardSymbols: string[]): Promise<
  Array<{
    symbol: string;
    price: number;
    open: number;
    high: number;
    low: number;
    datetime: string;
  }>
> {
  const mapped = standardSymbols
    .map((s) => ({standard: s.trim().toUpperCase(), bSym: toBinanceSymbol(s)}))
    .filter((x): x is {standard: string; bSym: string} => Boolean(x.bSym));

  if (mapped.length === 0) return [];

  const uniqueBinanceSyms = Array.from(new Set(mapped.map((m) => m.bSym)));
  const priceMap = new Map<string, number>();

  try {
    const encoded = encodeURIComponent(JSON.stringify(uniqueBinanceSyms));
    const raw = await binanceGet(`/api/v3/ticker/price?symbols=${encoded}`);
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const r = item as Record<string, unknown>;
        const sym = typeof r.symbol === 'string' ? r.symbol.toUpperCase() : '';
        const p = Number(r.price);
        if (sym && Number.isFinite(p) && p > 0) priceMap.set(sym, p);
      }
    }
  } catch {
    // Fallback to single ticker queries if batch endpoint fails
  }

  const results: Array<{
    symbol: string;
    price: number;
    open: number;
    high: number;
    low: number;
    datetime: string;
  }> = [];

  for (const m of mapped) {
    let price = priceMap.get(m.bSym);
    if (!price) {
      try {
        const single = await fetchBinanceLivePrice(m.standard, true);
        price = single.price;
      } catch {
        continue;
      }
    }
    let open = price;
    let high = price;
    let low = price;
    let datetime = new Date().toISOString();
    try {
      const recent = await cachedCall(
        `quote-kline:${m.bSym}`,
        30_000,
        async () => {
          const rows = await binanceGet(`/api/v3/klines?symbol=${encodeURIComponent(m.bSym)}&interval=1d&limit=1`);
          return parseKlinesRows(rows);
        },
        false,
      );
      if (recent[0]) {
        open = recent[0].open;
        high = recent[0].high;
        low = recent[0].low;
        datetime = new Date().toISOString();
      }
    } catch {
      // keep spot price baseline cleanly
    }

    results.push({
      symbol: m.standard,
      price,
      open,
      high,
      low,
      datetime,
    });
  }

  return results;
}

export async function getBinanceConnectionStatus(): Promise<{
  configured: boolean;
  connected: boolean;
  status: 'LIVE_READY' | 'RATE_LIMITED' | 'UNAVAILABLE';
  supportedPairsCount: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}> {
  try {
    const symbols = await fetchBinanceExchangeSymbols(false);
    const tick = await fetchBinanceLivePrice('BTC/USD', false);
    return {
      configured: true,
      connected: tick.price > 0 && symbols.size > 0,
      status: 'LIVE_READY',
      supportedPairsCount: Object.keys(BINANCE_CRYPTO_MAP).filter((k) => k.includes('/USD')).length,
      lastError: null,
      lastSuccessAt,
    };
  } catch (err) {
    const code = err instanceof BinanceError ? err.code : 'NETWORK_ERROR';
    return {
      configured: true,
      connected: false,
      status: code === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'UNAVAILABLE',
      supportedPairsCount: 0,
      lastError: err instanceof Error ? err.message : lastError || 'Binance unavailable',
      lastSuccessAt,
    };
  }
}
