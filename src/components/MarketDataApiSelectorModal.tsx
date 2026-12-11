import React, {useEffect, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  GitCompareArrows,
  Layers,
  X,
} from 'lucide-react';
import type {AiProviderId, MarketDataApiMode} from '../types/trading';
import {soundEngine} from '../utils/soundEngine';

interface MarketDataApiSelectorModalProps {
  open: boolean;
  symbol: string;
  timeframe: string;
  selectedAiProvider: AiProviderId | null;
  contextLabel?: string;
  onBack: () => void;
  onContinue: (apiMode: MarketDataApiMode) => void;
  onClose: () => void;
}

function formatAiProviderBadge(provider: AiProviderId | null): string {
  if (provider === 'mix') return 'GEMINI + CHATGPT MIX';
  if (provider === 'chatgpt') return 'CHATGPT AI';
  if (provider === 'claude') return 'CLAUDE AI';
  if (provider === 'groq') return 'GROQ AI';
  return 'GEMINI AI';
}

export const MarketDataApiSelectorModal: React.FC<MarketDataApiSelectorModalProps> = ({
  open,
  symbol,
  timeframe,
  selectedAiProvider,
  contextLabel = 'MARKET DATA SOURCE',
  onBack,
  onContinue,
  onClose,
}) => {
  const [selectedApi, setSelectedApi] = useState<MarketDataApiMode | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedApi(null);
    }
  }, [open]);

  const aiLabel = formatAiProviderBadge(selectedAiProvider);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{opacity: 0}}
          animate={{opacity: 1}}
          exit={{opacity: 0}}
          className="fixed inset-0 z-[65] flex items-center justify-center bg-black/84 backdrop-blur-md p-3.5 sm:p-5 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="market-api-selector-title"
        >
          <motion.div
            initial={{opacity: 0, scale: 0.94, y: 16}}
            animate={{opacity: 1, scale: 1, y: 0}}
            exit={{opacity: 0, scale: 0.94, y: 16}}
            transition={{duration: 0.22, ease: [0.16, 1, 0.3, 1]}}
            className="ra-glass w-full max-w-2xl rounded-3xl p-4 sm:p-6 relative overflow-hidden space-y-4 my-auto max-h-[92dvh] overflow-y-auto"
          >
            {/* Red neon ambient glow */}
            <div className="pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 w-80 h-44 rounded-full bg-red-600/25 blur-3xl" />

            {/* Header */}
            <div className="relative z-10 flex items-start justify-between gap-2.5">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1.5 flex-wrap text-[10px] font-mono-tabular uppercase tracking-widest text-red-400">
                  <Database className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    STEP 2 · {symbol} · {timeframe} · {aiLabel} · {contextLabel}
                  </span>
                </div>
                <h3
                  id="market-api-selector-title"
                  className="font-display text-2xl sm:text-3xl font-extrabold tracking-wide text-white leading-tight mt-0.5"
                >
                  SELECT MARKET DATA API
                </h3>
                <p className="text-xs text-zinc-300 mt-1">
                  Choose which verified market data API supplies candlesticks, indicators, and patterns for{' '}
                  <strong className="text-white">{aiLabel}</strong>.
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-label="Back to AI model selection"
                  onClick={() => {
                    soundEngine.play('click');
                    onBack();
                  }}
                  className="h-9 px-2.5 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-200 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5 text-red-400" />
                  <span className="hidden sm:inline">Back</span>
                </button>
                <button
                  type="button"
                  aria-label="Cancel Market Data API selection"
                  onClick={() => {
                    soundEngine.play('popupClose');
                    onClose();
                  }}
                  className="w-9 h-9 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Three Selectable Market Data API Cards */}
            <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* 1. QUANTEX API */}
              <button
                type="button"
                aria-pressed={selectedApi === 'quantex'}
                onClick={() => {
                  soundEngine.play('click');
                  setSelectedApi('quantex');
                }}
                className={`ra-card-interactive min-h-[124px] text-left rounded-2xl p-3.5 sm:p-4 border transition-all cursor-pointer relative overflow-hidden flex flex-col justify-between ${
                  selectedApi === 'quantex'
                    ? 'bg-gradient-to-b from-red-950/75 via-[#2e0610]/85 to-[#180309]/95 border-red-400 shadow-[0_0_26px_rgba(255,30,65,0.34)] ring-1 ring-red-400/50'
                    : 'bg-black/45 hover:bg-red-950/30 border-red-500/25'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className={`w-11 h-11 rounded-2xl flex items-center justify-center border transition-all ${
                      selectedApi === 'quantex'
                        ? 'bg-gradient-to-br from-emerald-500/25 via-red-500/20 to-rose-600/25 border-red-400/70 shadow-[0_0_20px_rgba(239,68,68,0.35)]'
                        : 'bg-white/[0.05] border-white/15'
                    }`}
                  >
                    <Activity
                      className={`w-5 h-5 ${
                        selectedApi === 'quantex' ? 'text-emerald-300' : 'text-emerald-400/80'
                      }`}
                    />
                  </div>
                  {selectedApi === 'quantex' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-red-600/30 border border-red-400/60 text-[9px] font-mono-tabular font-bold text-red-200">
                      <CheckCircle2 className="w-3 h-3 text-red-300" />
                      SELECTED
                    </span>
                  ) : (
                    <span className="text-[9px] font-mono-tabular uppercase tracking-wider text-zinc-500">
                      PRIMARY FEED
                    </span>
                  )}
                </div>

                <div className="mt-3 space-y-1">
                  <div className="font-display text-base font-bold tracking-wider text-white">
                    QUANTEX API
                  </div>
                  <p className="text-[11px] text-zinc-300 leading-relaxed">
                    Fetch real-time market candles and quotes strictly from the existing Quantex API integration.
                  </p>
                </div>
              </button>

              {/* 2. TWELVE DATA */}
              <button
                type="button"
                aria-pressed={selectedApi === 'twelve_data'}
                onClick={() => {
                  soundEngine.play('click');
                  setSelectedApi('twelve_data');
                }}
                className={`ra-card-interactive min-h-[124px] text-left rounded-2xl p-3.5 sm:p-4 border transition-all cursor-pointer relative overflow-hidden flex flex-col justify-between ${
                  selectedApi === 'twelve_data'
                    ? 'bg-gradient-to-b from-red-950/75 via-[#2e0610]/85 to-[#180309]/95 border-red-400 shadow-[0_0_26px_rgba(255,30,65,0.34)] ring-1 ring-red-400/50'
                    : 'bg-black/45 hover:bg-red-950/30 border-red-500/25'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className={`w-11 h-11 rounded-2xl flex items-center justify-center border transition-all ${
                      selectedApi === 'twelve_data'
                        ? 'bg-gradient-to-br from-amber-500/25 via-red-500/20 to-rose-600/25 border-red-400/70 shadow-[0_0_20px_rgba(239,68,68,0.35)]'
                        : 'bg-white/[0.05] border-white/15'
                    }`}
                  >
                    <Layers
                      className={`w-5 h-5 ${
                        selectedApi === 'twelve_data' ? 'text-amber-300' : 'text-amber-400/80'
                      }`}
                    />
                  </div>
                  {selectedApi === 'twelve_data' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-red-600/30 border border-red-400/60 text-[9px] font-mono-tabular font-bold text-red-200">
                      <CheckCircle2 className="w-3 h-3 text-red-300" />
                      SELECTED
                    </span>
                  ) : (
                    <span className="text-[9px] font-mono-tabular uppercase tracking-wider text-zinc-500">
                      OHLC SERIES
                    </span>
                  )}
                </div>

                <div className="mt-3 space-y-1">
                  <div className="font-display text-base font-bold tracking-wider text-white">
                    TWELVE DATA
                  </div>
                  <p className="text-[11px] text-zinc-300 leading-relaxed">
                    Fetch real-time market candles and quotes strictly from the existing Twelve Data API integration.
                  </p>
                </div>
              </button>

              {/* 3. QUANTEX + TWELVE DATA MIX */}
              <button
                type="button"
                aria-pressed={selectedApi === 'mix'}
                onClick={() => {
                  soundEngine.play('click');
                  setSelectedApi('mix');
                }}
                className={`sm:col-span-2 ra-card-interactive min-h-[126px] text-left rounded-2xl p-3.5 sm:p-4 border transition-all cursor-pointer relative overflow-hidden flex flex-col justify-between ${
                  selectedApi === 'mix'
                    ? 'bg-gradient-to-b from-red-900/90 via-[#3d0714]/95 to-black border-red-400 shadow-[0_0_32px_rgba(255,30,65,0.55),inset_0_1px_0_rgba(255,255,255,0.25)] ring-2 ring-red-500/50'
                    : 'bg-gradient-to-b from-red-950/50 via-black to-black hover:from-red-950/75 border-red-500/60 shadow-[0_0_18px_rgba(239,68,68,0.2)]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className={`w-11 h-11 rounded-2xl flex items-center justify-center border transition-all ${
                      selectedApi === 'mix'
                        ? 'bg-gradient-to-br from-red-600/35 via-rose-600/30 to-amber-500/35 border-red-400 shadow-[0_0_24px_rgba(239,68,68,0.5)]'
                        : 'bg-red-950/40 border-red-500/30'
                    }`}
                  >
                    <GitCompareArrows
                      className={`w-5 h-5 ${selectedApi === 'mix' ? 'text-red-200' : 'text-red-400'}`}
                    />
                  </div>
                  {selectedApi === 'mix' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-red-600/40 border border-red-400/70 text-[9px] font-mono-tabular font-bold text-white shadow-[0_0_12px_rgba(255,30,65,0.6)]">
                      <CheckCircle2 className="w-3 h-3 text-red-200" />
                      SELECTED
                    </span>
                  ) : (
                    <span className="text-[9px] font-mono-tabular uppercase tracking-wider text-red-400 font-bold">
                      DUAL VALIDATION
                    </span>
                  )}
                </div>

                <div className="mt-3 space-y-1">
                  <div className="font-display text-base font-bold tracking-wider text-white">
                    QUANTEX + TWELVE DATA MIX
                  </div>
                  <p className="text-[11px] text-red-100/90 leading-relaxed">
                    Fetches {symbol} ({timeframe}) from both Quantex and Twelve Data, compares timestamps and prices without blending mismatched candles, identifies each API&apos;s data point, and discloses any disagreement to {aiLabel}.
                  </p>
                </div>
              </button>
            </div>

            {/* Footer Action */}
            <div className="relative z-10 pt-1 space-y-2">
              <button
                type="button"
                disabled={!selectedApi}
                onClick={() => {
                  if (!selectedApi) return;
                  soundEngine.play('click');
                  onContinue(selectedApi);
                }}
                className={`w-full min-h-[48px] h-12 rounded-2xl font-display text-lg font-bold tracking-wider text-white flex items-center justify-center gap-2 transition-all ${
                  selectedApi
                    ? 'ra-btn-3d-red cursor-pointer shadow-[0_0_24px_rgba(239,68,68,0.4)]'
                    : 'bg-white/[0.06] border border-white/10 text-zinc-500 cursor-not-allowed'
                }`}
              >
                <span>GENERATE ANALYSIS</span>
                <ArrowRight className="w-5 h-5" />
              </button>
              <p className="text-center text-[10px] font-mono-tabular text-zinc-400">
                {selectedApi
                  ? `Ready: ${
                      selectedApi === 'quantex'
                        ? 'QUANTEX API ONLY'
                        : selectedApi === 'twelve_data'
                        ? 'TWELVE DATA ONLY'
                        : 'QUANTEX + TWELVE DATA MIX'
                    } → ${aiLabel}`
                  : 'Select a Market Data API above to continue'}
              </p>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
