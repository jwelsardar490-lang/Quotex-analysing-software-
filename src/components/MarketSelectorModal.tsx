import React, {useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {Check, Search, ShieldCheck, X} from 'lucide-react';
import {resolveLiveMarketOpenStatus} from '../../shared/marketLogos';
import type {MarketSymbol} from '../types/trading';
import {apiRequest} from '../utils/api';
import {soundEngine} from '../utils/soundEngine';
import {MarketLogo} from './MarketLogo';

interface MarketSelectorModalProps {
  open: boolean;
  token: string;
  selectedSymbol: string;
  onSelect: (symbol: MarketSymbol) => void;
  onClose: () => void;
}

const CATEGORIES = ['All', 'Forex', 'Crypto', 'Commodities', 'Indices & Equities', 'Synthetic (24/7)'] as const;

export const MarketSelectorModal: React.FC<MarketSelectorModalProps> = ({
  open,
  token,
  selectedSymbol,
  onSelect,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>('All');
  const [symbols, setSymbols] = useState<MarketSymbol[]>([]);
  const [loading, setLoading] = useState(false);
  const lastFetchedQueryRef = useRef<string | null>(null);
  const loadedCountRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    if (lastFetchedQueryRef.current === query && loadedCountRef.current > 0) {
      return;
    }
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await apiRequest<{symbols: MarketSymbol[]}>(
          `/api/market/symbols?q=${encodeURIComponent(query)}`,
          {token, signal: controller.signal},
        );
        if (active) {
          const clean = res.symbols.filter(
            (s) =>
              !s.symbol.toUpperCase().includes('OTC') &&
              !s.name.toUpperCase().includes('OTC'),
          );
          setSymbols(clean);
          lastFetchedQueryRef.current = query;
          loadedCountRef.current = clean.length;
        }
      } catch {
        // Ignore abort and transient query errors cleanly
      } finally {
        if (active) setLoading(false);
      }
    }, 180);

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, token]);

  const filtered = useMemo(
    () => symbols.filter((s) => category === 'All' || s.category === category),
    [symbols, category],
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{opacity: 0}}
          animate={{opacity: 1}}
          exit={{opacity: 0}}
          transition={{duration: 0.18}}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-md p-0 sm:p-4"
        >
          <motion.div
            initial={{opacity: 0, scale: 0.96, y: 20}}
            animate={{opacity: 1, scale: 1, y: 0}}
            exit={{opacity: 0, scale: 0.96, y: 20}}
            transition={{duration: 0.2, ease: [0.16, 1, 0.3, 1]}}
            className="ra-glass w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl p-5 max-h-[85dvh] flex flex-col"
          >
            <div className="flex items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="font-display text-2xl font-bold tracking-wide text-white">
                  SELECT REAL MARKET PAIR
                </h2>
                <p className="text-xs text-zinc-400 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span>QUANTEX · Binance Spot · Deriv Synthetic (24/7) · Twelve Data</span>
                </p>
              </div>
              <button
                type="button"
                aria-label="Close market selector"
                onClick={() => {
                  soundEngine.play('popupClose');
                  onClose();
                }}
                className="w-11 h-11 rounded-full bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-300 cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Search Bar */}
            <div className="relative mb-3">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search pair (e.g. EUR/USD, BTC/USD, R_100, BOOM1000)"
                className="w-full h-11 pl-10 pr-4 rounded-xl bg-black/60 border border-red-500/25 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500"
              />
            </div>

            {/* Category Filter Tabs */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-2 mb-3 no-scrollbar">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    soundEngine.play('click');
                    setCategory(cat);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 min-h-[36px] transition-colors cursor-pointer ${
                    category === cat
                      ? 'bg-red-600 text-white shadow-[0_0_14px_rgba(220,38,38,0.45)]'
                      : 'bg-white/5 text-zinc-400 hover:text-white'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* Symbol List */}
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {loading && filtered.length === 0 ? (
                <div className="py-10 text-center text-sm text-zinc-400">
                  Searching real market symbols...
                </div>
              ) : filtered.length === 0 ? (
                <div className="py-10 text-center text-sm text-zinc-400">
                  No matching real-market instruments found.
                </div>
              ) : (
                filtered.map((item) => {
                  const isSelected = item.symbol === selectedSymbol;
                  const isOpen = resolveLiveMarketOpenStatus(item.symbol, item.openNow ?? undefined);
                  return (
                    <button
                      key={item.symbol}
                      type="button"
                      onClick={() => {
                        soundEngine.play('click');
                        onSelect(item);
                        onClose();
                      }}
                      className={`w-full flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl text-left transition-all min-h-[56px] cursor-pointer ${
                        isSelected
                          ? 'bg-red-600/20 border border-red-500/60 shadow-[0_0_18px_rgba(220,38,38,0.2)]'
                          : 'bg-white/[0.03] hover:bg-white/[0.07] border border-white/5'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <MarketLogo symbol={item.symbol} size="md" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono-tabular text-sm font-bold text-white truncate">
                              {item.symbol}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 text-[10px] font-mono-tabular font-semibold ${
                                isOpen ? 'text-emerald-400' : 'text-zinc-500'
                              }`}
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  isOpen ? 'bg-emerald-400' : 'bg-zinc-600'
                                }`}
                              />
                              {isOpen ? (item.source === 'DERIV' ? '24/7 LIVE' : 'LIVE') : 'CLOSED'}
                            </span>
                          </div>
                          <div className="text-xs text-zinc-400 truncate">
                            {item.name} · {item.category}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {typeof item.payout === 'number' && item.payout > 0 && (
                          <span className="font-mono-tabular text-[11px] font-semibold text-amber-300">
                            {item.payout}%
                          </span>
                        )}
                        {isSelected && (
                          <div className="w-7 h-7 rounded-full bg-red-600 flex items-center justify-center shrink-0">
                            <Check className="w-4 h-4 text-white" />
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
