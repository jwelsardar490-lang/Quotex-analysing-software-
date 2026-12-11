import React, {useCallback, useEffect, useRef, useState} from 'react';
import {AlertTriangle, ArrowUpRight, RefreshCw, Search, TrendingDown, TrendingUp} from 'lucide-react';
import type {MarketQuote, MarketSymbol} from '../types/trading';
import {soundEngine} from '../utils/soundEngine';
import {isDerivSyntheticSymbol} from '../../shared/marketLogos';
import {MarketLogo} from './MarketLogo';

interface LiveMarketViewProps {
  token: string;
  watchlist: string[];
  onInspectSymbol: (sym: MarketSymbol) => void;
}

export const LiveMarketView: React.FC<LiveMarketViewProps> = ({
  token,
  watchlist,
  onInspectSymbol,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'FOREX' | 'CRYPTO' | 'METALS' | 'SYNTHETIC'>('ALL');
  const [quotes, setQuotes] = useState<Array<{symbol: string; quote: MarketQuote | null; error?: string}>>([]);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadQuotes = useCallback(
    async (options?: {silent?: boolean}) => {
      const silent = Boolean(options?.silent);
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const synthDefaults = ['R_100', '1HZ100V', 'BOOM1000', 'CRASH1000', 'JD100', 'stpRNG'];
        const list =
          categoryFilter === 'SYNTHETIC'
            ? synthDefaults
            : watchlist.length > 0
            ? watchlist.slice(0, 8)
            : ['EUR/USD', 'GBP/USD', 'USD/JPY', 'XAU/USD', 'BTC/USD', 'ETH/USD', 'R_100', 'BOOM1000'];
        const res = await fetch(`/api/market/quotes?symbols=${encodeURIComponent(list.join(','))}`, {
          headers: {Authorization: `Bearer ${token}`},
          signal: controller.signal,
        });
        const data = (await res.json().catch(() => ({}))) as {
          quotes?: Array<{symbol: string; quote: MarketQuote | null; error?: string}>;
          providerError?: string | null;
          fetchedAt?: string;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || `Unable to fetch live market quotes (${res.status})`);
        }
        setQuotes(Array.isArray(data.quotes) ? data.quotes : []);
        setProviderError(data.providerError ?? null);
        setFetchedAt(data.fetchedAt ?? new Date().toISOString());
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!silent) {
          setProviderError(err instanceof Error ? err.message : 'Unable to fetch live market quotes.');
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [categoryFilter, token, watchlist],
  );

  useEffect(() => {
    void loadQuotes();
    const intervalId = window.setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void loadQuotes({silent: true});
      }
    }, 8_000);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void loadQuotes({silent: true});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      abortRef.current?.abort();
    };
  }, [loadQuotes]);

  const filtered = quotes.filter((item) => {
    const sym = item.symbol.toUpperCase();
    if (sym.includes('OTC')) return false;
    if (search && !sym.includes(search.toUpperCase())) return false;
    if (categoryFilter === 'SYNTHETIC') return isDerivSyntheticSymbol(item.symbol);
    if (categoryFilter === 'CRYPTO') return sym.includes('BTC') || sym.includes('ETH') || sym.includes('SOL') || sym.includes('XRP');
    if (categoryFilter === 'METALS') return sym.includes('XAU') || sym.includes('XAG');
    if (categoryFilter === 'FOREX') {
      return (
        sym.includes('/') &&
        !sym.includes('BTC') &&
        !sym.includes('ETH') &&
        !sym.includes('SOL') &&
        !sym.includes('XRP') &&
        !sym.includes('XAU') &&
        !sym.includes('XAG')
      );
    }
    return true;
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-wide text-white leading-none">
            LIVE REAL &amp; 24/7 MARKETS
          </h1>
          <p className="text-xs text-zinc-400 mt-1">
            {fetchedAt
              ? `QUANTEX · Binance Spot · Deriv Synthetic (24/7) · LIVE 5s · Updated ${new Date(fetchedAt).toLocaleTimeString()}`
              : 'QUANTEX LIVE, Binance Spot, Deriv Synthetic (24/7) & Twelve Data Quotes'}
          </p>
        </div>
        <button
          type="button"
          aria-label="Refresh live quotes"
          onClick={() => {
            soundEngine.play('click');
            void loadQuotes();
          }}
          className="w-11 h-11 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-200 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin text-red-400' : ''}`} />
        </button>
      </div>

      {/* Search & Category Tabs */}
      <div className="ra-glass-subtle rounded-2xl p-3 space-y-2.5">
        <div className="relative">
          <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter watchlist symbols..."
            className="w-full h-10 pl-10 pr-3 rounded-xl bg-black/60 border border-white/10 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500"
          />
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {(['ALL', 'FOREX', 'CRYPTO', 'METALS', 'SYNTHETIC'] as const).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => {
                soundEngine.play('click');
                setCategoryFilter(cat);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 min-h-[34px] cursor-pointer ${
                categoryFilter === cat
                  ? 'bg-red-600 text-white'
                  : 'bg-white/5 text-zinc-400 hover:text-white'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {providerError && (
        <div className="ra-glass rounded-2xl p-4 flex items-start gap-3 border-red-500/40">
          <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          <div className="text-xs text-zinc-200 space-y-1">
            <p className="font-semibold text-red-300">Market Feed Connection Notice</p>
            <p className="text-zinc-300 leading-relaxed">{providerError}</p>
          </div>
        </div>
      )}

      {/* Real-Market Pair Rows */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {loading && quotes.length === 0 ? (
          <div className="col-span-full ra-glass-subtle rounded-2xl p-8 text-center text-sm text-zinc-400">
            Fetching live real-market quotes...
          </div>
        ) : (
          filtered.map((item) => {
            const q = item.quote;
            const decimals = q ? (q.price < 10 ? 5 : q.price < 500 ? 3 : 2) : 5;
            const isUp = q ? q.percentChange >= 0 : true;
            return (
              <button
                key={item.symbol}
                type="button"
                onClick={() => {
                  soundEngine.play('click');
                  onInspectSymbol({
                    symbol: item.symbol,
                    name: q?.name || item.symbol,
                    category: isDerivSyntheticSymbol(item.symbol)
                      ? 'Synthetic (24/7)'
                      : item.symbol.includes('BTC') || item.symbol.includes('ETH')
                      ? 'Crypto'
                      : item.symbol.includes('XAU')
                      ? 'Commodities'
                      : 'Forex',
                  });
                }}
                className="ra-glass rounded-2xl p-4 flex items-center justify-between gap-3 text-left hover:border-red-500/55 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <MarketLogo symbol={item.symbol} size="md" />
                  <div className="min-w-0">
                    <div className="font-mono-tabular text-sm font-bold text-white flex items-center gap-1.5">
                      <span>{item.symbol}</span>
                      <ArrowUpRight className="w-3.5 h-3.5 text-zinc-500" />
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {q ? `${q.name}${q.sourceBadge ? ` · ${q.sourceBadge}` : ''}` : item.error || 'Awaiting live feed'}
                    </div>
                  </div>
                </div>

                {q ? (
                  <div className="text-right font-mono-tabular shrink-0">
                    <div className="text-sm font-bold text-white">{q.price.toFixed(decimals)}</div>
                    <div
                      className={`text-xs flex items-center justify-end gap-1 ${
                        isUp ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {isUp ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                      <span>
                        {isUp ? '+' : ''}
                        {q.percentChange.toFixed(2)}%
                      </span>
                    </div>
                  </div>
                ) : (
                  <span className="text-[11px] font-mono-tabular text-zinc-500 shrink-0">Unavailable</span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
