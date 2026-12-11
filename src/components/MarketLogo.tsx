import React, {useId} from 'react';
import {getMarketLogoMeta} from '../../shared/marketLogos';

export interface MarketLogoProps {
  symbol: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_DIMENSIONS = {
  xs: {single: 18, pairW: 26, pairH: 18, singleText: 'text-[8px]'},
  sm: {single: 24, pairW: 34, pairH: 22, singleText: 'text-[9px]'},
  md: {single: 32, pairW: 44, pairH: 28, singleText: 'text-[10px]'},
  lg: {single: 40, pairW: 54, pairH: 34, singleText: 'text-xs'},
} as const;

const CurrencyFlagSvg: React.FC<{code: string; sizePx: number; ringClass?: string}> = ({
  code,
  sizePx,
  ringClass = 'border-[#0b0b10]',
}) => {
  const uid = useId().replace(/:/g, '');
  const c = code.toUpperCase();

  const renderFlagInner = () => {
    switch (c) {
      case 'EUR':
        return (
          <>
            <rect width="32" height="32" fill="#003399" />
            {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((deg) => {
              const rad = (deg * Math.PI) / 180;
              const cx = 16 + Math.cos(rad) * 9.5;
              const cy = 16 + Math.sin(rad) * 9.5;
              return <circle key={deg} cx={cx} cy={cy} r="1.25" fill="#FFCC00" />;
            })}
          </>
        );
      case 'USD':
        return (
          <>
            <rect width="32" height="32" fill="#FFFFFF" />
            {[0, 4.9, 9.8, 14.7, 19.6, 24.5, 29.4].map((y) => (
              <rect key={y} y={y} width="32" height="2.45" fill="#B22234" />
            ))}
            <rect width="16" height="17" fill="#0A3161" />
            {[4, 8, 12].map((x) =>
              [3.5, 8.5, 13.5].map((y) => (
                <circle key={`${x}-${y}`} cx={x} cy={y} r="0.95" fill="#FFFFFF" />
              )),
            )}
          </>
        );
      case 'GBP':
        return (
          <>
            <rect width="32" height="32" fill="#012169" />
            <path d="M0,0 L32,32 M32,0 L0,32" stroke="#FFFFFF" strokeWidth="5.2" />
            <path d="M0,0 L32,32 M32,0 L0,32" stroke="#C8102E" strokeWidth="2.4" />
            <path d="M16,0 V32 M0,16 H32" stroke="#FFFFFF" strokeWidth="7.5" />
            <path d="M16,0 V32 M0,16 H32" stroke="#C8102E" strokeWidth="4.2" />
          </>
        );
      case 'JPY':
        return (
          <>
            <rect width="32" height="32" fill="#FFFFFF" />
            <circle cx="16" cy="16" r="8.2" fill="#BC002D" />
          </>
        );
      case 'CHF':
        return (
          <>
            <rect width="32" height="32" fill="#D52B1E" />
            <rect x="13" y="6.5" width="6" height="19" rx="0.8" fill="#FFFFFF" />
            <rect x="6.5" y="13" width="19" height="6" rx="0.8" fill="#FFFFFF" />
          </>
        );
      case 'AUD':
        return (
          <>
            <rect width="32" height="32" fill="#00008B" />
            <rect width="16" height="15" fill="#012169" />
            <path d="M0,0 L16,15 M16,0 L0,15" stroke="#FFFFFF" strokeWidth="2.4" />
            <path d="M0,0 L16,15 M16,0 L0,15" stroke="#C8102E" strokeWidth="1.2" />
            <path d="M8,0 V15 M0,7.5 H16" stroke="#FFFFFF" strokeWidth="3.6" />
            <path d="M8,0 V15 M0,7.5 H16" stroke="#C8102E" strokeWidth="2" />
            <circle cx="8" cy="23.5" r="2.1" fill="#FFFFFF" />
            <circle cx="24" cy="9" r="1.4" fill="#FFFFFF" />
            <circle cx="21" cy="16" r="1.4" fill="#FFFFFF" />
            <circle cx="26.5" cy="17.5" r="1.3" fill="#FFFFFF" />
            <circle cx="23.5" cy="24" r="1.5" fill="#FFFFFF" />
          </>
        );
      case 'NZD':
        return (
          <>
            <rect width="32" height="32" fill="#00247D" />
            <rect width="16" height="15" fill="#012169" />
            <path d="M0,0 L16,15 M16,0 L0,15" stroke="#FFFFFF" strokeWidth="2.4" />
            <path d="M0,0 L16,15 M16,0 L0,15" stroke="#C8102E" strokeWidth="1.2" />
            <path d="M8,0 V15 M0,7.5 H16" stroke="#FFFFFF" strokeWidth="3.6" />
            <path d="M8,0 V15 M0,7.5 H16" stroke="#C8102E" strokeWidth="2" />
            <circle cx="23.5" cy="8.5" r="1.8" fill="#FFFFFF" />
            <circle cx="23.5" cy="8.5" r="1.1" fill="#CC142B" />
            <circle cx="20" cy="16.5" r="1.7" fill="#FFFFFF" />
            <circle cx="20" cy="16.5" r="1.05" fill="#CC142B" />
            <circle cx="26.5" cy="16" r="1.7" fill="#FFFFFF" />
            <circle cx="26.5" cy="16" r="1.05" fill="#CC142B" />
            <circle cx="23.5" cy="24.5" r="1.8" fill="#FFFFFF" />
            <circle cx="23.5" cy="24.5" r="1.1" fill="#CC142B" />
          </>
        );
      case 'CAD':
        return (
          <>
            <rect width="32" height="32" fill="#FFFFFF" />
            <rect width="8" height="32" fill="#D80621" />
            <rect x="24" width="8" height="32" fill="#D80621" />
            <path
              d="M16,7 L17.8,11.8 L21.4,10.8 L19.8,14.8 L22.4,16.5 L19.5,18.2 L20,20.2 L16.8,19.4 L16.8,24.5 H15.2 V19.4 L12,20.2 L12.5,18.2 L9.6,16.5 L12.2,14.8 L10.6,10.8 L14.2,11.8 Z"
              fill="#D80621"
            />
          </>
        );
      case 'SGD':
        return (
          <>
            <rect width="32" height="16" fill="#EF3340" />
            <rect y="16" width="32" height="16" fill="#FFFFFF" />
            <circle cx="10" cy="8" r="4.5" fill="#FFFFFF" />
            <circle cx="11.6" cy="8" r="3.6" fill="#EF3340" />
            <circle cx="14" cy="6" r="0.9" fill="#FFFFFF" />
            <circle cx="15.5" cy="8.5" r="0.9" fill="#FFFFFF" />
            <circle cx="13.2" cy="10.5" r="0.9" fill="#FFFFFF" />
          </>
        );
      case 'CNY':
      case 'CNH':
        return (
          <>
            <rect width="32" height="32" fill="#DE2910" />
            <circle cx="9.5" cy="10.5" r="3.2" fill="#FFDE00" />
            <circle cx="15.5" cy="7.5" r="1.1" fill="#FFDE00" />
            <circle cx="17.5" cy="10.5" r="1.1" fill="#FFDE00" />
            <circle cx="16.5" cy="14" r="1.1" fill="#FFDE00" />
            <circle cx="13.5" cy="15.8" r="1.1" fill="#FFDE00" />
          </>
        );
      case 'INR':
        return (
          <>
            <rect width="32" height="10.7" fill="#FF9933" />
            <rect y="10.7" width="32" height="10.6" fill="#FFFFFF" />
            <rect y="21.3" width="32" height="10.7" fill="#138808" />
            <circle cx="16" cy="16" r="3.6" fill="none" stroke="#000080" strokeWidth="1.2" />
            <circle cx="16" cy="16" r="1.2" fill="#000080" />
          </>
        );
      case 'HKD':
        return (
          <>
            <rect width="32" height="32" fill="#DE2910" />
            <circle cx="16" cy="16" r="6" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeDasharray="3 2" />
            <circle cx="16" cy="16" r="2.2" fill="#FFFFFF" />
          </>
        );
      case 'TRY':
        return (
          <>
            <rect width="32" height="32" fill="#E30A17" />
            <circle cx="13.5" cy="16" r="6.5" fill="#FFFFFF" />
            <circle cx="15.4" cy="16" r="5.2" fill="#E30A17" />
            <circle cx="21.5" cy="16" r="2.1" fill="#FFFFFF" />
          </>
        );
      case 'MXN':
        return (
          <>
            <rect width="10.7" height="32" fill="#006847" />
            <rect x="10.7" width="10.6" height="32" fill="#FFFFFF" />
            <rect x="21.3" width="10.7" height="32" fill="#CE1126" />
            <circle cx="16" cy="16" r="2.8" fill="#8B5A2B" />
          </>
        );
      case 'ZAR':
        return (
          <>
            <rect width="32" height="16" fill="#E03C31" />
            <rect y="16" width="32" height="16" fill="#001489" />
            <path d="M0,3 L14,16 L0,29 Z" fill="#000000" stroke="#FFB81C" strokeWidth="2" />
            <path d="M0,0 L15,15 H32 V17 H15 L0,32" fill="none" stroke="#007749" strokeWidth="5.5" />
          </>
        );
      case 'NOK':
        return (
          <>
            <rect width="32" height="32" fill="#BA0C2F" />
            <path d="M12,0 V32 M0,16 H32" stroke="#FFFFFF" strokeWidth="7" />
            <path d="M12,0 V32 M0,16 H32" stroke="#00205B" strokeWidth="3.8" />
          </>
        );
      case 'SEK':
        return (
          <>
            <rect width="32" height="32" fill="#006AA7" />
            <path d="M12,0 V32 M0,16 H32" stroke="#FECC02" strokeWidth="5.5" />
          </>
        );
      case 'BRL':
        return (
          <>
            <rect width="32" height="32" fill="#009C3B" />
            <polygon points="16,4 28,16 16,28 4,16" fill="#FFDF00" />
            <circle cx="16" cy="16" r="5" fill="#002776" />
            <path d="M11.5,15.5 Q16,13.5 20.5,16.5" stroke="#FFFFFF" strokeWidth="1.2" fill="none" />
          </>
        );
      case 'PLN':
        return (
          <>
            <rect width="32" height="16" fill="#FFFFFF" />
            <rect y="16" width="32" height="16" fill="#DC143C" />
          </>
        );
      case 'KRW':
        return (
          <>
            <rect width="32" height="32" fill="#FFFFFF" />
            <circle cx="16" cy="16" r="6.5" fill="#CD2E3A" />
            <path d="M9.5,16 A6.5,6.5 0 0,0 22.5,16 A3.25,3.25 0 0,1 16,16 A3.25,3.25 0 0,0 9.5,16 Z" fill="#0047A0" />
          </>
        );
      default:
        return (
          <>
            <rect width="32" height="32" fill="#18181B" />
            <text
              x="16"
              y="19.5"
              textAnchor="middle"
              fill="#F4F4F5"
              fontSize="10"
              fontWeight="700"
              fontFamily="monospace"
            >
              {c.slice(0, 3)}
            </text>
          </>
        );
    }
  };

  return (
    <span
      className={`inline-block rounded-full overflow-hidden border ${ringClass} shadow-sm shrink-0`}
      style={{width: sizePx, height: sizePx}}
    >
      <svg viewBox="0 0 32 32" className="w-full h-full block" aria-hidden="true">
        <defs>
          <clipPath id={`clip-${uid}`}>
            <circle cx="16" cy="16" r="16" />
          </clipPath>
        </defs>
        <g clipPath={`url(#clip-${uid})`}>{renderFlagInner()}</g>
      </svg>
    </span>
  );
};

const CryptoBadgeSvg: React.FC<{code: string; sizePx: number}> = ({code, sizePx}) => {
  const c = code.toUpperCase();
  const uid = useId().replace(/:/g, '');

  const palette: Record<string, {bg: string; fg: string}> = {
    BTC: {bg: '#F7931A', fg: '#FFFFFF'},
    ETH: {bg: '#627EEA', fg: '#FFFFFF'},
    SOL: {bg: '#141726', fg: '#14F195'},
    XRP: {bg: '#111827', fg: '#38BDF8'},
    BNB: {bg: '#F3BA2F', fg: '#111827'},
    DOGE: {bg: '#C2A633', fg: '#FFFFFF'},
    ADA: {bg: '#0033AD', fg: '#FFFFFF'},
    LTC: {bg: '#345D9D', fg: '#FFFFFF'},
    AVAX: {bg: '#E84142', fg: '#FFFFFF'},
    TRX: {bg: '#EF0027', fg: '#FFFFFF'},
    TON: {bg: '#0098EA', fg: '#FFFFFF'},
    LINK: {bg: '#2A5ADA', fg: '#FFFFFF'},
  };

  const theme = palette[c] || {bg: '#27272A', fg: '#F4F4F5'};

  return (
    <span
      className="inline-block rounded-full overflow-hidden border border-white/20 shadow-sm shrink-0"
      style={{width: sizePx, height: sizePx}}
    >
      <svg viewBox="0 0 32 32" className="w-full h-full block" aria-hidden="true">
        <defs>
          <linearGradient id={`sol-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#9945FF" />
            <stop offset="100%" stopColor="#14F195" />
          </linearGradient>
        </defs>
        <circle cx="16" cy="16" r="16" fill={theme.bg} />
        {c === 'BTC' && (
          <path
            d="M17.2,7 V9.5 M14.2,7 V9.5 M17.2,22.5 V25 M14.2,22.5 V25 M11.5,10 H18 C20.2,10 21.5,11.2 21.5,12.9 C21.5,14.2 20.6,15.1 19.3,15.5 C21,15.9 22.1,17.1 22.1,18.8 C22.1,20.9 20.5,22.2 18,22.2 H11.5 Z M14,12.3 V14.7 H17.4 C18.5,14.7 19.2,14.2 19.2,13.5 C19.2,12.7 18.5,12.3 17.4,12.3 Z M14,16.8 V19.9 H17.9 C19.2,19.9 19.9,19.3 19.9,18.3 C19.9,17.3 19.2,16.8 17.9,16.8 Z"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {c === 'ETH' && (
          <g fill="#FFFFFF">
            <polygon points="16,5.5 9.5,16.2 16,19.8 22.5,16.2" opacity="0.95" />
            <polygon points="16,26.5 9.5,17.8 16,21.4 22.5,17.8" opacity="0.82" />
          </g>
        )}
        {c === 'SOL' && (
          <g fill={`url(#sol-${uid})`}>
            <polygon points="9,10 23,10 21,13 7,13" />
            <polygon points="7,14.8 21,14.8 23,17.8 9,17.8" />
            <polygon points="9,19.6 23,19.6 21,22.6 7,22.6" />
          </g>
        )}
        {c === 'XRP' && (
          <path
            d="M9.5,9.5 C12.5,13 13.5,14 16,14 C18.5,14 19.5,13 22.5,9.5 M9.5,22.5 C12.5,19 13.5,18 16,18 C18.5,18 19.5,19 22.5,22.5"
            fill="none"
            stroke="#38BDF8"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        )}
        {c !== 'BTC' && c !== 'ETH' && c !== 'SOL' && c !== 'XRP' && (
          <text
            x="16"
            y="19.8"
            textAnchor="middle"
            fill={theme.fg}
            fontSize={c.length > 3 ? '8.5' : '10.5'}
            fontWeight="800"
            fontFamily="monospace"
          >
            {c.slice(0, 4)}
          </text>
        )}
      </svg>
    </span>
  );
};

const CommodityBadgeSvg: React.FC<{code: string; sizePx: number}> = ({code, sizePx}) => {
  const c = code.toUpperCase();
  const isGold = c === 'XAU';
  const isSilver = c === 'XAG';
  const isOil = c === 'WTI' || c === 'BRENT' || c === 'USOIL' || c === 'UKOIL';
  const uid = useId().replace(/:/g, '');

  return (
    <span
      className="inline-block rounded-full overflow-hidden border border-white/25 shadow-sm shrink-0"
      style={{width: sizePx, height: sizePx}}
    >
      <svg viewBox="0 0 32 32" className="w-full h-full block" aria-hidden="true">
        <defs>
          <radialGradient id={`cmd-${uid}`} cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor={isGold ? '#FEF08A' : isSilver ? '#F4F4F5' : '#3F3F46'} />
            <stop offset="55%" stopColor={isGold ? '#EAB308' : isSilver ? '#A1A1AA' : '#18181B'} />
            <stop offset="100%" stopColor={isGold ? '#854D0E' : isSilver ? '#52525B' : '#09090B'} />
          </radialGradient>
        </defs>
        <circle cx="16" cy="16" r="16" fill={`url(#cmd-${uid})`} />
        {isOil ? (
          <path
            d="M16,7.5 C16,7.5 10.5,14.5 10.5,18.5 C10.5,21.7 13,24.2 16,24.2 C19,24.2 21.5,21.7 21.5,18.5 C21.5,14.5 16,7.5 16,7.5 Z"
            fill="#F59E0B"
          />
        ) : (
          <>
            <polygon
              points="10,20 12.5,12 19.5,12 22,20"
              fill={isGold ? '#713F12' : '#27272A'}
              opacity="0.28"
            />
            <polygon
              points="10.5,19.5 13,12.5 19,12.5 21.5,19.5"
              fill="none"
              stroke={isGold ? '#422006' : '#18181B'}
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <text
              x="16"
              y="18.2"
              textAnchor="middle"
              fill={isGold ? '#422006' : '#18181B'}
              fontSize="7.2"
              fontWeight="800"
              fontFamily="monospace"
            >
              {isGold ? 'Au' : isSilver ? 'Ag' : c.slice(0, 3)}
            </text>
          </>
        )}
      </svg>
    </span>
  );
};

export const MarketLogo: React.FC<MarketLogoProps> = React.memo(({symbol, size = 'md', className = ''}) => {
  const meta = getMarketLogoMeta(symbol);
  const dims = SIZE_DIMENSIONS[size];

  // Forex dual overlapping country flags (e.g., EUR/USD, GBP/USD, USD/JPY, AUD/USD, EUR/GBP)
  if (meta.kind === 'forex' && meta.quote) {
    const flagPx = dims.pairH;
    const overlapOffset = Math.round(flagPx * 0.56);
    const totalW = flagPx + overlapOffset;

    return (
      <span
        className={`relative inline-flex items-center shrink-0 ${className}`}
        style={{width: totalW, height: flagPx}}
        aria-label={`${meta.displaySymbol} flag icon`}
      >
        <span className="relative z-10 inline-flex">
          <CurrencyFlagSvg code={meta.base} sizePx={flagPx} ringClass="border-[#09090d] border-[1.5px]" />
        </span>
        <span
          className="absolute z-0 inline-flex"
          style={{left: overlapOffset}}
        >
          <CurrencyFlagSvg code={meta.quote} sizePx={flagPx} ringClass="border-[#09090d] border-[1.5px]" />
        </span>
      </span>
    );
  }

  // Crypto assets (with subtle quote badge if non-xs & paired with fiat)
  if (meta.kind === 'crypto') {
    const showCornerQuote = Boolean(meta.quote && (size === 'md' || size === 'lg'));
    const cornerSize = Math.round(dims.single * 0.48);

    return (
      <span
        className={`relative inline-flex items-center justify-center shrink-0 ${className}`}
        style={{width: showCornerQuote ? dims.single + Math.round(cornerSize * 0.35) : dims.single, height: dims.single}}
        aria-label={`${meta.displaySymbol} crypto icon`}
      >
        <CryptoBadgeSvg code={meta.base} sizePx={dims.single} />
        {showCornerQuote && meta.quote && (
          <span className="absolute -bottom-0.5 right-0 z-10 inline-flex">
            <CurrencyFlagSvg code={meta.quote} sizePx={cornerSize} ringClass="border-[#09090d] border" />
          </span>
        )}
      </span>
    );
  }

  // Commodities (Gold XAU, Silver XAG, Oil)
  if (meta.kind === 'commodity') {
    const showCornerQuote = Boolean(meta.quote && (size === 'md' || size === 'lg'));
    const cornerSize = Math.round(dims.single * 0.48);

    return (
      <span
        className={`relative inline-flex items-center justify-center shrink-0 ${className}`}
        style={{width: showCornerQuote ? dims.single + Math.round(cornerSize * 0.35) : dims.single, height: dims.single}}
        aria-label={`${meta.displaySymbol} commodity icon`}
      >
        <CommodityBadgeSvg code={meta.base} sizePx={dims.single} />
        {showCornerQuote && meta.quote && (
          <span className="absolute -bottom-0.5 right-0 z-10 inline-flex">
            <CurrencyFlagSvg code={meta.quote} sizePx={cornerSize} ringClass="border-[#09090d] border" />
          </span>
        )}
      </span>
    );
  }

  // Deriv 24/7 Synthetic Indices (Volatility, 1s, Jump, Boom/Crash, Step)
  if (meta.kind === 'synthetic') {
    const label = meta.base || meta.displaySymbol.slice(0, 4);
    const isSpike = meta.quote === 'BOOM' || meta.quote === 'CRASH';
    const ringStyle = isSpike
      ? 'from-rose-600/35 via-zinc-900 to-cyan-950/60 border-rose-400/50 text-rose-100'
      : 'from-cyan-500/30 via-zinc-900 to-black border-cyan-400/50 text-cyan-200';
    return (
      <span
        className={`relative inline-flex items-center justify-center rounded-xl bg-gradient-to-br border font-mono-tabular font-bold shrink-0 ${ringStyle} ${dims.singleText} ${className}`}
        style={{width: dims.single, height: dims.single}}
        aria-label={`${meta.displaySymbol} synthetic index icon`}
      >
        {label.slice(0, 5)}
      </span>
    );
  }

  // Equities / Indices / Generic Fallback Shield
  return (
    <span
      className={`inline-flex items-center justify-center rounded-xl bg-gradient-to-br from-red-600/30 via-zinc-900 to-black border border-red-500/35 font-mono-tabular font-bold text-zinc-100 shrink-0 ${dims.singleText} ${className}`}
      style={{width: dims.single, height: dims.single}}
      aria-label={`${meta.displaySymbol} icon`}
    >
      {meta.base.slice(0, 4)}
    </span>
  );
});
