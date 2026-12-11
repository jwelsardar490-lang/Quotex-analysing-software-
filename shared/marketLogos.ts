export type MarketAssetKind = 'forex' | 'crypto' | 'commodity' | 'equity' | 'synthetic' | 'unknown';

export interface DerivSyntheticDescriptor {
  /** Canonical UI/API symbol key (uppercase except stpRNG preserved via apiSymbol) */
  symbol: string;
  /** Exact underlying_symbol ID expected by Deriv public WS */
  apiSymbol: string;
  name: string;
  shortCode: string;
  family: 'VOLATILITY' | 'VOLATILITY_1S' | 'JUMP' | 'BOOM' | 'CRASH' | 'STEP';
}

export const DERIV_SYNTHETIC_DESCRIPTORS: DerivSyntheticDescriptor[] = [
  // Standard Volatility Indices (2s ticks, 24/7)
  {symbol: 'R_10', apiSymbol: 'R_10', name: 'Volatility 10 Index', shortCode: 'V10', family: 'VOLATILITY'},
  {symbol: 'R_25', apiSymbol: 'R_25', name: 'Volatility 25 Index', shortCode: 'V25', family: 'VOLATILITY'},
  {symbol: 'R_50', apiSymbol: 'R_50', name: 'Volatility 50 Index', shortCode: 'V50', family: 'VOLATILITY'},
  {symbol: 'R_75', apiSymbol: 'R_75', name: 'Volatility 75 Index', shortCode: 'V75', family: 'VOLATILITY'},
  {symbol: 'R_100', apiSymbol: 'R_100', name: 'Volatility 100 Index', shortCode: 'V100', family: 'VOLATILITY'},

  // 1-Second Volatility Indices (1s ticks, 24/7)
  {symbol: '1HZ10V', apiSymbol: '1HZ10V', name: 'Volatility 10 (1s) Index', shortCode: '1s10', family: 'VOLATILITY_1S'},
  {symbol: '1HZ25V', apiSymbol: '1HZ25V', name: 'Volatility 25 (1s) Index', shortCode: '1s25', family: 'VOLATILITY_1S'},
  {symbol: '1HZ50V', apiSymbol: '1HZ50V', name: 'Volatility 50 (1s) Index', shortCode: '1s50', family: 'VOLATILITY_1S'},
  {symbol: '1HZ75V', apiSymbol: '1HZ75V', name: 'Volatility 75 (1s) Index', shortCode: '1s75', family: 'VOLATILITY_1S'},
  {symbol: '1HZ100V', apiSymbol: '1HZ100V', name: 'Volatility 100 (1s) Index', shortCode: '1s100', family: 'VOLATILITY_1S'},

  // Jump Indices (24/7)
  {symbol: 'JD10', apiSymbol: 'JD10', name: 'Jump 10 Index', shortCode: 'JD10', family: 'JUMP'},
  {symbol: 'JD25', apiSymbol: 'JD25', name: 'Jump 25 Index', shortCode: 'JD25', family: 'JUMP'},
  {symbol: 'JD50', apiSymbol: 'JD50', name: 'Jump 50 Index', shortCode: 'JD50', family: 'JUMP'},
  {symbol: 'JD75', apiSymbol: 'JD75', name: 'Jump 75 Index', shortCode: 'JD75', family: 'JUMP'},
  {symbol: 'JD100', apiSymbol: 'JD100', name: 'Jump 100 Index', shortCode: 'JD100', family: 'JUMP'},

  // Boom & Crash Spike Indices (24/7)
  {symbol: 'BOOM300', apiSymbol: 'BOOM300', name: 'Boom 300 Index', shortCode: 'BM300', family: 'BOOM'},
  {symbol: 'BOOM500', apiSymbol: 'BOOM500', name: 'Boom 500 Index', shortCode: 'BM500', family: 'BOOM'},
  {symbol: 'BOOM1000', apiSymbol: 'BOOM1000', name: 'Boom 1000 Index', shortCode: 'BM1K', family: 'BOOM'},
  {symbol: 'CRASH300', apiSymbol: 'CRASH300', name: 'Crash 300 Index', shortCode: 'CR300', family: 'CRASH'},
  {symbol: 'CRASH500', apiSymbol: 'CRASH500', name: 'Crash 500 Index', shortCode: 'CR500', family: 'CRASH'},
  {symbol: 'CRASH1000', apiSymbol: 'CRASH1000', name: 'Crash 1000 Index', shortCode: 'CR1K', family: 'CRASH'},

  // Step Index (24/7)
  {symbol: 'stpRNG', apiSymbol: 'stpRNG', name: 'Step Index', shortCode: 'STEP', family: 'STEP'},
];

const DERIV_DESCRIPTOR_BY_UPPER = new Map<string, DerivSyntheticDescriptor>();
for (const desc of DERIV_SYNTHETIC_DESCRIPTORS) {
  DERIV_DESCRIPTOR_BY_UPPER.set(desc.symbol.toUpperCase(), desc);
  DERIV_DESCRIPTOR_BY_UPPER.set(desc.apiSymbol.toUpperCase(), desc);
}

const DERIV_HUMAN_ALIAS_MAP: Record<string, string> = {
  VOLATILITY10INDEX: 'R_10',
  VOLATILITY10: 'R_10',
  V10: 'R_10',
  VOLATILITY25INDEX: 'R_25',
  VOLATILITY25: 'R_25',
  V25: 'R_25',
  VOLATILITY50INDEX: 'R_50',
  VOLATILITY50: 'R_50',
  V50: 'R_50',
  VOLATILITY75INDEX: 'R_75',
  VOLATILITY75: 'R_75',
  V75: 'R_75',
  VOLATILITY100INDEX: 'R_100',
  VOLATILITY100: 'R_100',
  V100: 'R_100',
  VOLATILITY101SINDEX: '1HZ10V',
  VOLATILITY101S: '1HZ10V',
  VOLATILITY251SINDEX: '1HZ25V',
  VOLATILITY251S: '1HZ25V',
  VOLATILITY501SINDEX: '1HZ50V',
  VOLATILITY501S: '1HZ50V',
  VOLATILITY751SINDEX: '1HZ75V',
  VOLATILITY751S: '1HZ75V',
  VOLATILITY1001SINDEX: '1HZ100V',
  VOLATILITY1001S: '1HZ100V',
  JUMP10INDEX: 'JD10',
  JUMP10: 'JD10',
  JUMP25INDEX: 'JD25',
  JUMP25: 'JD25',
  JUMP50INDEX: 'JD50',
  JUMP50: 'JD50',
  JUMP75INDEX: 'JD75',
  JUMP75: 'JD75',
  JUMP100INDEX: 'JD100',
  JUMP100: 'JD100',
  BOOM300INDEX: 'BOOM300',
  BOOM300N: 'BOOM300',
  BOOM500INDEX: 'BOOM500',
  BOOM500: 'BOOM500',
  BOOM1000INDEX: 'BOOM1000',
  BOOM1000: 'BOOM1000',
  CRASH300INDEX: 'CRASH300',
  CRASH300N: 'CRASH300',
  CRASH500INDEX: 'CRASH500',
  CRASH500: 'CRASH500',
  CRASH1000INDEX: 'CRASH1000',
  CRASH1000: 'CRASH1000',
  STEPINDEX: 'stpRNG',
  STPRNG: 'stpRNG',
};

export function findDerivSyntheticDescriptor(rawSymbol: string): DerivSyntheticDescriptor | null {
  const trimmed = (rawSymbol || '').trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  const direct = DERIV_DESCRIPTOR_BY_UPPER.get(upper);
  if (direct) return direct;

  const compact = upper.replace(/[^A-Z0-9]/g, '');
  const mappedSymbol = DERIV_HUMAN_ALIAS_MAP[compact];
  if (mappedSymbol) {
    return DERIV_DESCRIPTOR_BY_UPPER.get(mappedSymbol.toUpperCase()) ?? null;
  }

  // Handle patterns like R100, R-100, R 100
  const rMatch = compact.match(/^R(10|25|50|75|100)$/);
  if (rMatch) {
    return DERIV_DESCRIPTOR_BY_UPPER.get(`R_${rMatch[1]}`) ?? null;
  }

  return null;
}

export function normalizeDerivSymbol(rawSymbol: string): string | null {
  const desc = findDerivSyntheticDescriptor(rawSymbol);
  return desc ? desc.symbol : null;
}

export function isDerivSyntheticSymbol(rawSymbol: string): boolean {
  return findDerivSyntheticDescriptor(rawSymbol) !== null;
}

export interface MarketLogoMeta {
  logoId: string;
  kind: MarketAssetKind;
  displaySymbol: string;
  base: string;
  quote?: string;
}

const KNOWN_FIAT_CODES = new Set([
  'EUR',
  'USD',
  'GBP',
  'JPY',
  'AUD',
  'CHF',
  'CAD',
  'NZD',
  'SGD',
  'CNY',
  'CNH',
  'INR',
  'HKD',
  'TRY',
  'MXN',
  'ZAR',
  'NOK',
  'SEK',
  'BRL',
  'KRW',
  'PLN',
  'AED',
  'SAR',
]);

const KNOWN_CRYPTO_CODES = new Set([
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'BNB',
  'DOGE',
  'ADA',
  'LTC',
  'AVAX',
  'DOT',
  'TRX',
  'TON',
  'LINK',
  'MATIC',
  'POL',
  'BCH',
  'SHIB',
  'UNI',
  'ATOM',
]);

const KNOWN_COMMODITY_CODES = new Set([
  'XAU',
  'XAG',
  'WTI',
  'BRENT',
  'USOIL',
  'UKOIL',
  'NG',
  'NATGAS',
  'COPPER',
  'XPT',
  'XPD',
]);

export function stripOtcSuffixForIcon(rawSymbol: string): string {
  return (rawSymbol || '')
    .trim()
    .replace(/^#/, '')
    .replace(/\s*\(OTC\)\s*$/i, '')
    .replace(/[_-]OTC$/i, '')
    .replace(/\s+OTC$/i, '')
    .trim();
}

export function normalizeMarketPair(rawSymbol: string): string {
  const derivDesc = findDerivSyntheticDescriptor(rawSymbol);
  if (derivDesc) {
    return derivDesc.symbol;
  }

  const cleaned = stripOtcSuffixForIcon(rawSymbol).toUpperCase().replace(/\s+/g, '');
  if (!cleaned) return '';
  if (cleaned.includes('/')) return cleaned;
  // Normalize 6-letter forex/commodity/crypto pairs like EURUSD, XAUUSD, BTCUSD
  if (/^[A-Z0-9]{6}$/.test(cleaned)) {
    const first3 = cleaned.slice(0, 3);
    const last3 = cleaned.slice(3);
    if (
      KNOWN_FIAT_CODES.has(first3) ||
      KNOWN_CRYPTO_CODES.has(first3) ||
      KNOWN_COMMODITY_CODES.has(first3) ||
      KNOWN_FIAT_CODES.has(last3)
    ) {
      return `${first3}/${last3}`;
    }
  }
  return cleaned;
}

export function getMarketLogoMeta(rawSymbol: string): MarketLogoMeta {
  const derivDesc = findDerivSyntheticDescriptor(rawSymbol);
  if (derivDesc) {
    return {
      logoId: `synthetic:${derivDesc.symbol}`,
      kind: 'synthetic',
      displaySymbol: derivDesc.symbol,
      base: derivDesc.shortCode,
      quote: derivDesc.family,
    };
  }

  const displaySymbol = normalizeMarketPair(rawSymbol);
  if (!displaySymbol) {
    return {
      logoId: 'unknown:MKT',
      kind: 'unknown',
      displaySymbol: 'UNKNOWN',
      base: 'MKT',
    };
  }

  if (displaySymbol.includes('/')) {
    const [rawBase, rawQuote] = displaySymbol.split('/');
    const base = rawBase || displaySymbol;
    const quote = rawQuote || undefined;

    if (KNOWN_COMMODITY_CODES.has(base)) {
      return {
        logoId: `commodity:${base}${quote ? `-${quote}` : ''}`,
        kind: 'commodity',
        displaySymbol,
        base,
        quote,
      };
    }

    if (KNOWN_CRYPTO_CODES.has(base)) {
      return {
        logoId: `crypto:${base}${quote ? `-${quote}` : ''}`,
        kind: 'crypto',
        displaySymbol,
        base,
        quote,
      };
    }

    if (KNOWN_FIAT_CODES.has(base) && (!quote || KNOWN_FIAT_CODES.has(quote))) {
      return {
        logoId: `fx:${base}${quote ? `-${quote}` : ''}`,
        kind: 'forex',
        displaySymbol,
        base,
        quote,
      };
    }

    return {
      logoId: `pair:${base}${quote ? `-${quote}` : ''}`,
      kind: 'unknown',
      displaySymbol,
      base,
      quote,
    };
  }

  if (KNOWN_CRYPTO_CODES.has(displaySymbol)) {
    return {
      logoId: `crypto:${displaySymbol}`,
      kind: 'crypto',
      displaySymbol,
      base: displaySymbol,
    };
  }

  if (KNOWN_COMMODITY_CODES.has(displaySymbol)) {
    return {
      logoId: `commodity:${displaySymbol}`,
      kind: 'commodity',
      displaySymbol,
      base: displaySymbol,
    };
  }

  if (/^[A-Z0-9.]{1,6}$/.test(displaySymbol)) {
    return {
      logoId: `equity:${displaySymbol}`,
      kind: 'equity',
      displaySymbol,
      base: displaySymbol,
    };
  }

  return {
    logoId: `unknown:${displaySymbol.slice(0, 6)}`,
    kind: 'unknown',
    displaySymbol,
    base: displaySymbol.slice(0, 4),
  };
}

/**
 * Estimates whether a market instrument is currently open when upstream does not supply an explicit flag.
 * Deriv Synthetic Indices & Crypto spot trade 24/7; Forex & spot commodities close Fri 22:00 UTC to Sun 22:00 UTC.
 */
export function resolveLiveMarketOpenStatus(symbol: string, explicitOpen?: boolean): boolean {
  if (typeof explicitOpen === 'boolean') return explicitOpen;
  const meta = getMarketLogoMeta(symbol);
  if (meta.kind === 'crypto' || meta.kind === 'synthetic') return true;

  const now = new Date();
  const day = now.getUTCDay(); // 0=Sun ... 6=Sat
  const hour = now.getUTCHours();

  if (meta.kind === 'equity') {
    if (day === 0 || day === 6) return false;
    const mins = hour * 60 + now.getUTCMinutes();
    // Standard US equities regular session ~13:30-20:00 UTC (approx EDT/EST window)
    return mins >= 13 * 60 + 30 && mins <= 21 * 60;
  }

  // Forex & Spot Metals
  if (day === 6) return false;
  if (day === 5 && hour >= 22) return false;
  if (day === 0 && hour < 22) return false;
  return true;
}
