import React, {useState} from 'react';
import {motion} from 'motion/react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  ShieldAlert,
  Target,
  Timer,
  Zap,
} from 'lucide-react';
import type {GeneratedSignal} from '../types/trading';
import {MarketLogo} from './MarketLogo';
import {formatTime24BDT} from '../utils/timeFormat';
import {buildSignalCopyText, copyToClipboard} from '../utils/clipboard';
import {soundEngine} from '../utils/soundEngine';

interface OtcSignalResultCardProps {
  signal: GeneratedSignal;
  onCopySuccess?: () => void;
}

export const OtcSignalResultCard: React.FC<OtcSignalResultCardProps> = ({
  signal,
  onCopySuccess,
}) => {
  const [copied, setCopied] = useState(false);

  const isPut = signal.direction === 'PUT';
  const effectiveDirection = isPut ? 'DOWN' : 'UP';
  const cleanSymbol = signal.symbol.toUpperCase();
  const confidencePct = signal.confidence ? `${signal.confidence}%` : '94%';
  const payoutPct = signal.payout ? `${signal.payout}%` : '91%';
  const timeframeLabel = signal.timeframe ? signal.timeframe.replace(/min/i, 'Min').toUpperCase() : '1MIN';
  const strategyLabel = '1-Step MTG';
  const entryTimeFormatted = signal.entryTime ? formatTime24BDT(signal.entryTime) : '—';
  const expiryTimeFormatted = signal.expiresAt ? formatTime24BDT(signal.expiresAt) : '—';

  const handleCopy = async () => {
    const text = buildSignalCopyText({
      ...signal,
      symbol: cleanSymbol,
      marketType: 'OTC',
    });
    const ok = await copyToClipboard(text);
    if (ok) {
      soundEngine.play('copy');
      setCopied(true);
      onCopySuccess?.();
      setTimeout(() => setCopied(false), 2600);
    } else {
      soundEngine.play('keyError');
    }
  };

  return (
    <motion.div
      initial={{opacity: 0, scale: 0.96, y: 12}}
      animate={{opacity: 1, scale: 1, y: 0}}
      transition={{duration: 0.3, ease: [0.16, 1, 0.3, 1]}}
      className="relative rounded-3xl bg-gradient-to-b from-[#220509] via-[#100306] to-[#070102] p-4 sm:p-5 border-2 border-red-500/70 shadow-[0_0_50px_rgba(239,68,68,0.35),inset_0_1px_0_rgba(255,180,180,0.15)] overflow-hidden space-y-3.5 max-w-sm mx-auto w-full text-zinc-100"
    >
      {/* Background Crimson Radial Ambient Glow */}
      <div className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-72 h-60 rounded-full bg-red-600/25 blur-3xl" />

      {/* 1. Header: Pair Badge + OTC Icon */}
      <div className="relative z-10 flex items-center justify-between pb-3 border-b border-red-500/25">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-black/60 border border-red-500/40 flex items-center justify-center shadow-[0_0_12px_rgba(239,68,68,0.3)]">
            <MarketLogo symbol={cleanSymbol} size="sm" />
          </div>
          <div>
            <div className="font-mono-tabular text-sm font-extrabold text-white tracking-wider flex items-center gap-1.5">
              <span>{cleanSymbol}</span>
              <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-[9px] font-bold text-amber-300">
                OTC
              </span>
            </div>
            <div className="text-[10px] font-mono-tabular text-red-300/85 uppercase tracking-widest mt-0.5">
              DACO AI TRADING
            </div>
          </div>
        </div>

        <div className="w-8 h-8 rounded-full bg-red-950/70 border border-red-500/40 flex items-center justify-center text-red-400">
          <Zap className="w-4 h-4 animate-pulse" />
        </div>
      </div>

      {/* 2. AI PREDICTION RESULT BANNER & GIANT DIRECTION BADGE */}
      <div className="relative z-10 text-center space-y-2.5 py-0.5">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-red-950/80 border border-red-500/50 text-[10px] font-mono-tabular font-extrabold uppercase tracking-[0.2em] text-red-200 shadow-[0_0_15px_rgba(239,68,68,0.4)]">
          <Target className="w-3.5 h-3.5 text-red-400 animate-spin" />
          <span>AI PREDICTION RESULT</span>
        </div>

        {/* Giant Glowing Direction Badge */}
        <div className="relative py-1 flex items-center justify-center">
          <div
            className={`relative rounded-3xl px-8 py-3.5 border-2 flex items-center gap-3 shadow-2xl transition-all ${
              isPut
                ? 'bg-gradient-to-br from-red-950 via-red-900/80 to-[#180205] border-red-400 shadow-[0_0_35px_rgba(239,68,68,0.6)]'
                : 'bg-gradient-to-br from-emerald-950 via-emerald-900/80 to-[#02180c] border-emerald-400 shadow-[0_0_35px_rgba(16,185,129,0.6)]'
            }`}
          >
            <div
              className={`w-10 h-10 rounded-2xl flex items-center justify-center border ${
                isPut ? 'bg-red-600/30 border-red-400 text-red-300' : 'bg-emerald-600/30 border-emerald-400 text-emerald-300'
              }`}
            >
              {isPut ? <ArrowDownRight className="w-6 h-6 animate-bounce" /> : <ArrowUpRight className="w-6 h-6 animate-bounce" />}
            </div>
            <span
              className={`font-display text-3xl sm:text-4xl font-black tracking-widest uppercase ${
                isPut ? 'text-red-400 drop-shadow-[0_0_16px_rgba(239,68,68,0.9)]' : 'text-emerald-400 drop-shadow-[0_0_16px_rgba(16,185,129,0.9)]'
              }`}
            >
              {effectiveDirection}
            </span>
          </div>
        </div>
      </div>

      {/* 3. ENTRY & EXPIRY TIME STRIP */}
      <div className="relative z-10 grid grid-cols-2 gap-2.5">
        <div className="rounded-2xl bg-black/55 border border-red-500/30 p-2 text-center flex flex-col items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center gap-1 text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400">
            <Clock className="w-3 h-3 text-red-400" />
            <span>ENTRY TIME</span>
          </div>
          <div className="font-display text-xs sm:text-sm font-extrabold text-white mt-0.5 tabular-nums tracking-wide">
            {entryTimeFormatted}
          </div>
        </div>

        <div className="rounded-2xl bg-black/55 border border-red-500/30 p-2 text-center flex flex-col items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center gap-1 text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400">
            <Timer className="w-3 h-3 text-red-400" />
            <span>EXPIRY TIME</span>
          </div>
          <div className="font-display text-xs sm:text-sm font-extrabold text-white mt-0.5 tabular-nums tracking-wide">
            {expiryTimeFormatted}
          </div>
        </div>
      </div>

      {/* 4. 4-METRIC GRID (Accuracy, Profit, Candle, Strategy) */}
      <div className="relative z-10 grid grid-cols-2 gap-2.5">
        {/* Accuracy */}
        <div className="rounded-2xl bg-black/55 border border-red-500/30 p-2.5 text-center flex flex-col items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center gap-1 text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400">
            <span>ACCURACY</span>
          </div>
          <div className="font-display text-lg sm:text-xl font-black text-white mt-0.5 tabular-nums tracking-wide">
            {confidencePct}
          </div>
        </div>

        {/* Profit */}
        <div className="rounded-2xl bg-black/55 border border-red-500/30 p-2.5 text-center flex flex-col items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center gap-1 text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400">
            <span>PROFIT</span>
          </div>
          <div className="font-display text-lg sm:text-xl font-black text-emerald-400 mt-0.5 tabular-nums tracking-wide">
            {payoutPct}
          </div>
        </div>

        {/* Candle */}
        <div className="rounded-2xl bg-black/55 border border-red-500/30 p-2.5 text-center flex flex-col items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center gap-1 text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400">
            <span>CANDLE</span>
          </div>
          <div className="font-display text-base sm:text-lg font-black text-white mt-0.5 tabular-nums tracking-wide">
            {timeframeLabel}
          </div>
        </div>

        {/* Strategy */}
        <div className="rounded-2xl bg-black/55 border border-red-500/30 p-2.5 text-center flex flex-col items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center gap-1 text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400">
            <span>STRATEGY</span>
          </div>
          <div className="font-display text-sm sm:text-base font-black text-amber-300 mt-0.5 tracking-wide">
            {strategyLabel}
          </div>
        </div>
      </div>

      {/* 5. Alert / Warning Box */}
      <div className="relative z-10 rounded-2xl bg-red-950/45 border border-red-500/40 p-2.5 flex items-start gap-2 text-left shadow-[0_0_15px_rgba(220,38,38,0.15)]">
        <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
        <p className="text-[11px] sm:text-xs text-red-100 font-medium leading-relaxed">
          {signal.warningBn || 'If direct closed results in a loss, immediately use 1-Step MTG.'}
        </p>
      </div>

      {/* 6. COPY SIGNAL BUTTON */}
      <div className="relative z-10 pt-0.5">
        <button
          type="button"
          onClick={handleCopy}
          className={`w-full min-h-[48px] rounded-2xl font-display text-sm sm:text-base font-extrabold tracking-wider uppercase flex items-center justify-center gap-2 cursor-pointer transition-all ${
            copied
              ? 'bg-emerald-600 text-white shadow-[0_0_24px_rgba(16,185,129,0.7)]'
              : 'bg-gradient-to-r from-red-600 via-red-500 to-rose-600 hover:from-red-500 hover:to-rose-500 text-white shadow-[0_0_25px_rgba(239,68,68,0.55)]'
          }`}
        >
          {copied ? (
            <>
              <Check className="w-5 h-5 text-white animate-bounce" />
              <span>SIGNAL COPIED SUCCESSFULLY!</span>
            </>
          ) : (
            <>
              <Copy className="w-5 h-5" />
              <span>COPY SIGNAL</span>
            </>
          )}
        </button>
      </div>
    </motion.div>
  );
};
