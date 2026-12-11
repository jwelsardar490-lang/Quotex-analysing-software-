import React, {useEffect, useMemo, useState} from 'react';
import {motion} from 'motion/react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Hourglass,
  MinusCircle,
  Scan,
  ShieldAlert,
  Target,
  Timer,
} from 'lucide-react';
import type {GeneratedSignal} from '../types/trading';
import {MarketLogo} from './MarketLogo';
import {CandlestickChart} from './CandlestickChart';
import {formatCountdownTimer, formatTime24BDT} from '../utils/timeFormat';
import {buildSignalCopyText, copyToClipboard} from '../utils/clipboard';
import {soundEngine} from '../utils/soundEngine';
import {OtcSignalResultCard} from './OtcSignalResultCard';

interface CinematicSignalCardProps {
  signal: GeneratedSignal;
  onCopySuccess?: () => void;
  variant?: 'card' | 'fullscreen';
}

function shortTimeframeLabel(tf: string): string {
  switch (tf) {
    case '1min':
      return 'M1';
    case '5min':
      return 'M5';
    case '15min':
      return 'M15';
    case '30min':
      return 'M30';
    case '1h':
      return 'H1';
    case '4h':
      return 'H4';
    case '1day':
      return 'D1';
    default:
      return tf.toUpperCase();
  }
}

function pillTimeframeLabel(tf: string): string {
  switch (tf) {
    case '1min':
      return '1 min';
    case '5min':
      return '5 min';
    case '15min':
      return '15 min';
    case '30min':
      return '30 min';
    case '1h':
      return '1 hr';
    case '4h':
      return '4 hr';
    case '1day':
      return '1 day';
    default:
      return tf;
  }
}

function sanitizeRealMarketName(symbol: string): string {
  return symbol
    .replace(/\s*\(OTC\)\s*/gi, '')
    .replace(/[_-]OTC$/i, '')
    .replace(/\s+OTC$/i, '')
    .trim();
}

export const CinematicSignalCard: React.FC<CinematicSignalCardProps> = ({
  signal,
  onCopySuccess,
  variant = 'card',
}) => {
  const isFullScreen = variant === 'fullscreen';
  const [copied, setCopied] = useState(false);
  const [chartInteractive, setChartInteractive] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const isOtcSignal =
    signal.marketType === 'OTC' ||
    signal.venue === 'QUOTEX_OTC' ||
    signal.dataSourceLabel === 'AI VISION OTC';

  const cleanSymbol = useMemo(
    () => (isOtcSignal ? signal.symbol : sanitizeRealMarketName(signal.symbol)),
    [isOtcSignal, signal.symbol],
  );
  const decimals = signal.entryPrice < 10 ? 5 : signal.entryPrice < 500 ? 3 : 2;
  const isPut = signal.direction === 'PUT';
  const isCall = !isPut;
  const effectiveDirection = isPut ? 'PUT' : 'CALL';

  const entryMs = signal.entryTime ? new Date(signal.entryTime).getTime() : NaN;
  const expiryMs = signal.expiresAt ? new Date(signal.expiresAt).getTime() : NaN;
  const mtgMs = useMemo(() => {
    if (!Number.isFinite(entryMs) || !Number.isFinite(expiryMs)) return NaN;
    const step = Math.max(60_000, expiryMs - entryMs);
    return expiryMs + step;
  }, [entryMs, expiryMs]);

  // Live 1-second synchronized countdown (automatically stops once expired and skips hidden tabs)
  useEffect(() => {
    if (isOtcSignal) return;
    const now = Date.now();
    setNowMs(now);
    if (!Number.isFinite(expiryMs) || now > expiryMs + 1000) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const tickNow = Date.now();
      setNowMs(tickNow);
      if (tickNow > expiryMs + 1000) {
        window.clearInterval(id);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [isOtcSignal, signal.entryTime, signal.expiresAt, expiryMs]);

  // Unique synchronized market sound upon reveal (deduplicated per signal ID)
  useEffect(() => {
    if (isOtcSignal) return;
    const revealKey = `${signal.id}-${signal.direction}-${signal.entryTime}`;
    const timer = window.setTimeout(() => {
      soundEngine.playSignalResult(signal.direction, revealKey);
    }, 110);
    return () => window.clearTimeout(timer);
  }, [isOtcSignal, signal.id, signal.direction, signal.entryTime]);

  const countdownState = useMemo(() => {
    if (!Number.isFinite(entryMs) || !Number.isFinite(expiryMs)) {
      return {
        status: 'UNAVAILABLE' as const,
        label: signal.direction === 'NO TRADE' ? 'No Active Setup' : 'Live Schedule Pending',
      };
    }

    if (entryMs > nowMs) {
      const secs = Math.max(0, Math.ceil((entryMs - nowMs) / 1000));
      const formatted = formatCountdownTimer(secs);
      const compactTime = secs < 3600 ? formatted.slice(3).replace(/^0/, '') : formatted;
      return {
        status: 'WAITING_ENTRY' as const,
        label: `Entry in ${compactTime}`,
      };
    }

    if (expiryMs > nowMs) {
      const secs = Math.max(0, Math.ceil((expiryMs - nowMs) / 1000));
      const formatted = formatCountdownTimer(secs);
      const compactTime = secs < 3600 ? formatted.slice(3).replace(/^0/, '') : formatted;
      return {
        status: 'ACTIVE' as const,
        label: `Live Entry Active · ${compactTime}`,
      };
    }

    return {
      status: 'EXPIRED' as const,
      label: 'EXPIRED',
    };
  }, [entryMs, expiryMs, nowMs, signal.direction]);

  if (isOtcSignal) {
    return <OtcSignalResultCard signal={signal} onCopySuccess={onCopySuccess} />;
  }

  const entryClock24 = signal.entryTime ? formatTime24BDT(signal.entryTime) : '—';
  const expiryClock24 = signal.expiresAt ? formatTime24BDT(signal.expiresAt) : '—';
  const mtgClock24 = Number.isFinite(mtgMs) ? formatTime24BDT(mtgMs) : '—';

  const rawProvider =
    signal.verificationProviderLabel || signal.dataSourceLabel || 'LIVE REAL MARKET';
  const providerDisplay =
    !isOtcSignal && rawProvider.toUpperCase().includes('OTC')
      ? 'LIVE REAL MARKET'
      : rawProvider;
  const hasRealPayout = typeof signal.payout === 'number' && signal.payout > 0;

  const handleCopy = async () => {
    const text = buildSignalCopyText({
      ...signal,
      symbol: cleanSymbol,
      marketType: isOtcSignal ? 'OTC' : 'REAL',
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
      initial={{opacity: 0, scale: isFullScreen ? 0.985 : 0.96, y: isFullScreen ? 10 : 12}}
      animate={{opacity: 1, scale: 1, y: 0}}
      transition={{duration: 0.34, ease: [0.16, 1, 0.3, 1]}}
      className="relative rounded-3xl bg-gradient-to-b from-[#2b070d] via-[#120407] to-[#080305] p-4 sm:p-5 border border-red-500/55 shadow-[0_0_46px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.08)] overflow-hidden space-y-3.5"
    >
      {/* Subtle Ambient Crimson Spotlight */}
      <div className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-80 h-64 rounded-full bg-red-600/20 blur-3xl" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-400/75 to-transparent" />

      {/* 1. HEADER: Market Pair + Flags/Logo + LIVE SIGNAL + Direction Badge */}
      <div className="relative z-10 flex items-center justify-between gap-2 pb-2.5 border-b border-red-500/20">
        <div className="flex items-center gap-3 min-w-0">
          <div className="shrink-0">
            <MarketLogo symbol={cleanSymbol} size="md" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono-tabular text-base sm:text-lg font-extrabold text-white tracking-wide truncate">
                {cleanSymbol}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[10px] font-mono-tabular tracking-[0.22em] uppercase text-zinc-300 mt-0.5 flex-wrap">
              <span className="text-red-400/90 font-semibold">LIVE SIGNAL</span>
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse shrink-0 shadow-[0_0_8px_rgba(239,68,68,0.9)]" />
              {signal.aiProviderLabel && (
                <>
                  <span className="text-zinc-500">·</span>
                  <span className="text-red-200 font-semibold tracking-wider truncate">
                    {signal.aiProviderLabel}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Right Top Direction Pill */}
        <div
          className={`shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border text-xs font-mono-tabular font-bold tracking-wider ${
            isCall
              ? 'bg-emerald-950/65 border-emerald-500/60 text-emerald-300 shadow-[0_0_18px_rgba(16,185,129,0.28)]'
              : 'bg-red-950/75 border-red-500/65 text-red-300 shadow-[0_0_18px_rgba(239,68,68,0.3)]'
          }`}
        >
          {isCall ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
          <span>{effectiveDirection}</span>
        </div>
      </div>

      {/* 2. CENTERED SPIDER-MAN + DRACO SAYS + HUGE METALLIC DIRECTION */}
      <div className="relative z-10 text-center pt-1 pb-2 space-y-2 overflow-hidden">
        {/* Blended Spider-Man Hero Artwork */}
        <div className="pointer-events-none mx-auto relative flex items-center justify-center w-52 sm:w-60 h-28 sm:h-32 select-none">
          <img
            src="/assets/spider-signal.png"
            alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-contain drop-shadow-[0_12px_22px_rgba(0,0,0,0.75)]"
            style={{
              maskImage:
                'radial-gradient(ellipse 49% 47% at 50% 48%, #000 58%, rgba(0,0,0,0.6) 76%, transparent 96%)',
              WebkitMaskImage:
                'radial-gradient(ellipse 49% 47% at 50% 48%, #000 58%, rgba(0,0,0,0.6) 76%, transparent 96%)',
            }}
          />
        </div>

        {/* DRACO SAYS Divider */}
        <div className="flex items-center justify-center gap-3 text-[11px] font-mono-tabular tracking-[0.28em] text-zinc-300 uppercase">
          <span className="h-px w-10 bg-gradient-to-r from-transparent via-red-500/60 to-red-400/70" />
          <span>DRACO SAYS</span>
          <span className="h-px w-10 bg-gradient-to-l from-transparent via-red-500/60 to-red-400/70" />
        </div>

        {/* Massive Metallic CALL / PUT Heading */}
        <motion.div
          initial={{scale: 0.85, opacity: 0}}
          animate={{scale: 1, opacity: 1}}
          transition={{duration: 0.36, delay: 0.06, ease: [0.16, 1, 0.3, 1]}}
          className="flex items-center justify-center py-0.5"
        >
          <span
            className={`font-display ${
              isFullScreen ? 'text-6xl sm:text-7xl' : 'text-5xl sm:text-6xl'
            } font-black tracking-wider leading-none ${
              isCall
                ? 'bg-gradient-to-b from-white via-emerald-200 to-emerald-400 bg-clip-text text-transparent drop-shadow-[0_0_24px_rgba(16,185,129,0.45)]'
                : 'bg-gradient-to-b from-white via-rose-200 to-red-500 bg-clip-text text-transparent drop-shadow-[0_0_26px_rgba(239,68,68,0.55)]'
            }`}
          >
            {effectiveDirection}
          </span>
        </motion.div>

        {/* TRADE UP / TRADE DOWN Sub-Pill */}
        <div>
          <span
            className={`inline-flex items-center gap-2 px-5 py-1.5 rounded-full border text-[11px] font-mono-tabular font-bold tracking-[0.22em] uppercase shadow-[0_0_18px_rgba(220,38,38,0.18)] ${
              isCall
                ? 'bg-emerald-950/65 border-emerald-500/50 text-emerald-200'
                : 'bg-[#2a090e]/85 border-red-500/45 text-red-200'
            }`}
          >
            {isCall ? (
              <>
                <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400" />
                <span>TRADE UP</span>
              </>
            ) : (
              <>
                <ArrowDownRight className="w-3.5 h-3.5 text-red-400" />
                <span>TRADE DOWN</span>
              </>
            )}
          </span>
        </div>
      </div>

      {/* 3. LIVE ENTRY COUNTDOWN STRIP */}
      <motion.div
        initial={{opacity: 0, y: 6}}
        animate={{opacity: 1, y: 0}}
        transition={{duration: 0.28, delay: 0.12}}
        className={`relative z-10 rounded-2xl px-4 py-3 border flex items-center justify-between gap-2 text-xs font-mono-tabular ${
          countdownState.status === 'EXPIRED'
            ? 'bg-zinc-900/90 border-zinc-700/70 text-zinc-300'
            : 'bg-[#1a070b]/92 border-red-500/35 text-white'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-3 h-3 rounded-full shrink-0 flex items-center justify-center ${
              countdownState.status === 'ACTIVE' ? 'bg-emerald-500/30' : 'bg-red-500/30'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                countdownState.status === 'WAITING_ENTRY'
                  ? 'bg-red-500 animate-pulse'
                  : countdownState.status === 'ACTIVE'
                  ? 'bg-emerald-400 animate-pulse'
                  : 'bg-zinc-400'
              }`}
            />
          </span>
          <span
            className={`font-bold text-sm truncate ${
              countdownState.status === 'EXPIRED'
                ? 'text-red-400 tracking-wider'
                : countdownState.status === 'ACTIVE'
                ? 'text-emerald-300'
                : 'text-white'
            }`}
          >
            {countdownState.label}
          </span>
        </div>

        <div className="flex items-center gap-1.5 text-zinc-300 shrink-0 font-mono-tabular text-sm">
          <Hourglass className="w-3.5 h-3.5 text-zinc-400" />
          <span className="font-semibold">{entryClock24}</span>
        </div>
      </motion.div>

      {/* 4. ENTRY / 1 MIN / EXPIRY / MTG · 2x HORIZONTAL TIMELINE CARD */}
      <motion.div
        initial={{opacity: 0, y: 6}}
        animate={{opacity: 1, y: 0}}
        transition={{duration: 0.28, delay: 0.16}}
        className="relative z-10 rounded-2xl bg-[#110609]/95 border border-red-500/30 p-4 space-y-2.5 font-mono-tabular"
      >
        <div className="grid grid-cols-3 items-center text-[10px] sm:text-[11px] uppercase tracking-wider text-zinc-400">
          <span className="flex items-center gap-1 justify-start">
            <Clock className="w-3.5 h-3.5 text-amber-400/90" />
            <span>ENTRY</span>
          </span>
          <span className="flex items-center gap-1 justify-center">
            <Timer className="w-3.5 h-3.5 text-red-400" />
            <span>EXPIRY</span>
          </span>
          <span className="flex items-center gap-1 justify-end text-zinc-300">
            {isCall ? (
              <ArrowUpRight className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <ArrowDownRight className="w-3.5 h-3.5 text-zinc-400" />
            )}
            <span>MTG · 2x</span>
          </span>
        </div>

        {/* Horizontal Node Track with Hollow Red Rings + Timeframe Pill */}
        <div className="flex items-center gap-1.5 py-0.5">
          <span className="w-3 h-3 rounded-full border-2 border-red-500 bg-[#110609] shrink-0 shadow-[0_0_8px_rgba(239,68,68,0.85)]" />
          <div className="flex-1 h-px bg-gradient-to-r from-red-500/70 to-white/25" />
          <span className="px-3 py-0.5 rounded-full bg-[#1d0a0f] border border-red-500/45 text-[11px] font-bold text-white shrink-0">
            {pillTimeframeLabel(signal.timeframe)}
          </span>
          <div className="flex-1 h-px bg-white/20" />
          <span className="w-3 h-3 rounded-full border-2 border-red-500 bg-[#110609] shrink-0 shadow-[0_0_8px_rgba(239,68,68,0.85)]" />
          <div className="flex-[1.3] h-px bg-gradient-to-r from-white/20 to-red-500/60" />
          <span className="w-3 h-3 rounded-full border-2 border-red-500 bg-[#110609] shrink-0 shadow-[0_0_8px_rgba(239,68,68,0.85)]" />
        </div>

        {/* 24h BDT Timestamps Row */}
        <div className="grid grid-cols-3 items-center text-sm sm:text-base font-bold text-white">
          <span className="text-left truncate">{entryClock24}</span>
          <span className="text-center truncate">{expiryClock24}</span>
          <span className="text-right truncate">{mtgClock24}</span>
        </div>
      </motion.div>

      {/* DUAL-AI MIX CONSENSUS BREAKDOWN (WHEN MIX MODE USED) */}
      {signal.aiProvider === 'mix' && signal.mixAnalysis && (
        <motion.div
          initial={{opacity: 0, y: 6}}
          animate={{opacity: 1, y: 0}}
          transition={{duration: 0.3, delay: 0.18}}
          className="relative z-10 rounded-2xl bg-gradient-to-b from-red-950/40 via-[#10060a]/90 to-black border border-red-500/40 p-4 space-y-3 font-mono-tabular"
        >
          <div className="flex items-center justify-between gap-2 border-b border-red-500/20 pb-2">
            <div className="flex items-center gap-2">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  signal.mixAnalysis.agreementStatus === 'AGREEMENT'
                    ? 'bg-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.8)]'
                    : 'bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.8)]'
                }`}
              />
              <span className="text-xs font-bold text-white tracking-wider">
                {signal.mixAnalysis.agreementStatus === 'AGREEMENT'
                  ? 'GEMINI + CHATGPT AGREEMENT'
                  : 'GEMINI vs CHATGPT DISAGREEMENT'}
              </span>
            </div>
            <span className="px-2 py-0.5 rounded-md bg-red-600/30 border border-red-400/50 text-[10px] font-bold text-red-200">
              Agreement: {signal.mixAnalysis.agreementScore}%
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            <div className="p-2.5 rounded-xl bg-black/60 border border-white/10 space-y-1">
              <div className="flex items-center justify-between text-[10px] text-zinc-400 font-bold">
                <span>GEMINI AI</span>
                <span className={signal.mixAnalysis.gemini.direction === 'CALL' ? 'text-emerald-400' : 'text-red-400'}>
                  {signal.mixAnalysis.gemini.direction} ({signal.mixAnalysis.gemini.confidence}%)
                </span>
              </div>
              <p className="text-[11px] text-zinc-300 line-clamp-2">{signal.mixAnalysis.gemini.analysis_summary}</p>
            </div>

            <div className="p-2.5 rounded-xl bg-black/60 border border-white/10 space-y-1">
              <div className="flex items-center justify-between text-[10px] text-zinc-400 font-bold">
                <span>CHATGPT AI</span>
                <span className={signal.mixAnalysis.chatgpt.direction === 'CALL' ? 'text-emerald-400' : 'text-red-400'}>
                  {signal.mixAnalysis.chatgpt.direction} ({signal.mixAnalysis.chatgpt.confidence}%)
                </span>
              </div>
              <p className="text-[11px] text-zinc-300 line-clamp-2">{signal.mixAnalysis.chatgpt.analysis_summary}</p>
            </div>
          </div>

          <p className="text-[11px] text-red-200/90 bg-red-950/20 p-2.5 rounded-xl border border-red-500/20 leading-relaxed">
            {signal.mixAnalysis.combinedAssessment}
          </p>
        </motion.div>
      )}

      {/* 5. CONFIDENCE SCORE CARD */}
      <motion.div
        initial={{opacity: 0, y: 6}}
        animate={{opacity: 1, y: 0}}
        transition={{duration: 0.28, delay: 0.2}}
        className="relative z-10 rounded-2xl bg-[#13080b]/95 border border-white/10 p-4 flex items-center justify-between gap-4 font-mono-tabular"
      >
        <div className="shrink-0">
          <div className="flex items-center gap-1.5 text-[10px] tracking-[0.2em] uppercase text-zinc-400">
            <Target className="w-3.5 h-3.5 text-red-500" />
            <span>CONFIDENCE SCORE</span>
          </div>
          <div
            className={`text-2xl sm:text-3xl font-extrabold leading-tight mt-1 ${
              isCall ? 'text-emerald-400' : 'text-red-400'
            }`}
          >
            {signal.confidence}%
          </div>
        </div>

        <div className="flex-1 max-w-[56%]">
          <div className="h-2 rounded-full bg-zinc-900 overflow-hidden border border-white/10">
            <motion.div
              initial={{width: 0}}
              animate={{width: `${Math.max(0, Math.min(100, signal.confidence))}%`}}
              transition={{duration: 0.75, ease: 'easeOut'}}
              className={`h-full rounded-full ${
                isCall
                  ? 'bg-gradient-to-r from-red-500 via-amber-400 to-emerald-400 shadow-[0_0_12px_rgba(16,185,129,0.5)]'
                  : 'bg-gradient-to-r from-rose-700 via-red-500 to-rose-400 shadow-[0_0_12px_rgba(239,68,68,0.65)]'
              }`}
            />
          </div>
        </div>
      </motion.div>

      {/* 6. M1 PRICE CONTEXT CHART CARD + PAYOUT + INTERACTIVE FOCUS TOGGLE */}
      <motion.div
        initial={{opacity: 0, y: 6}}
        animate={{opacity: 1, y: 0}}
        transition={{duration: 0.3, delay: 0.24}}
        className="relative z-10 rounded-2xl bg-[#0e0709]/95 border border-white/10 p-3.5 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2 text-xs font-mono-tabular">
          <span className="inline-flex items-center gap-1.5 text-zinc-200 font-semibold">
            <Activity className="w-3.5 h-3.5 text-red-400" />
            <span>{shortTimeframeLabel(signal.timeframe)} price context</span>
          </span>

          <div className="flex items-center gap-2 shrink-0">
            {hasRealPayout ? (
              <span className="text-zinc-300 font-semibold text-[11px] tracking-wider">
                {signal.payout}% PAYOUT
              </span>
            ) : (
              <span className="text-[11px] font-semibold text-zinc-400">
                {signal.expiryLabel} Expiry
              </span>
            )}

            <button
              type="button"
              title={chartInteractive ? 'Disable interactive chart controls' : 'Enable chart zoom and pan'}
              aria-label="Toggle interactive chart mode"
              aria-pressed={chartInteractive}
              onClick={() => {
                soundEngine.play('click');
                setChartInteractive((v) => !v);
              }}
              className={`w-8 h-8 rounded-full border flex items-center justify-center transition-colors cursor-pointer ${
                chartInteractive
                  ? 'bg-red-600/30 border-red-400/70 text-red-200 shadow-[0_0_12px_rgba(239,68,68,0.45)]'
                  : 'bg-white/5 hover:bg-white/10 border-white/15 text-zinc-300'
              }`}
            >
              <Scan className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {signal.recentCandles && signal.recentCandles.length > 0 ? (
          <CandlestickChart
            candles={signal.recentCandles}
            symbol={cleanSymbol}
            height={isFullScreen ? 196 : 172}
            entryPrice={signal.entryPrice > 0 ? signal.entryPrice : undefined}
            showOverlays={false}
            interactive={chartInteractive}
            compact
          />
        ) : (
          <div className="h-[132px] rounded-xl bg-[#060609] border border-white/10 flex flex-col items-center justify-center text-center px-4 text-xs text-zinc-500">
            <ShieldAlert className="w-5 h-5 text-red-400/70 mb-1.5" />
            <span>
              {isOtcSignal
                ? 'Analyzed directly from uploaded Quotex OTC chart screenshot (AI Vision).'
                : 'Live OHLC candlestick feed unavailable for chart snapshot.'}
            </span>
          </div>
        )}
      </motion.div>

      {/* 7. VERIFIED ENTRY PRICE & DATA PROVIDER */}
      <div className="relative z-10 grid grid-cols-2 gap-2.5 text-xs font-mono-tabular">
        <div className="rounded-2xl bg-black/55 border border-white/10 p-3">
          <span className="text-zinc-400 block text-[10px] tracking-wider">ENTRY PRICE</span>
          <span className="text-white font-bold text-sm mt-0.5 block">
            {signal.entryPrice > 0
              ? signal.entryPrice.toFixed(decimals)
              : isOtcSignal
              ? 'Chart Visual'
              : '—'}
          </span>
        </div>
        <div className="rounded-2xl bg-black/55 border border-white/10 p-3">
          <span className="text-zinc-400 block text-[10px] tracking-wider">DATA PROVIDER</span>
          <span
            className={`font-bold truncate block mt-0.5 ${
              providerDisplay === 'QUANTEX LIVE'
                ? 'text-emerald-400'
                : providerDisplay === 'BINANCE SPOT'
                ? 'text-sky-400'
                : providerDisplay === 'DERIV SYNTHETIC 24/7'
                ? 'text-cyan-300'
                : providerDisplay === 'TWELVE DATA' ||
                  providerDisplay === 'TWELVE DATA FALLBACK' ||
                  providerDisplay === 'AI VISION OTC'
                ? 'text-amber-300'
                : providerDisplay === 'QUANTEX + TWELVE DATA MIX'
                ? 'text-rose-300'
                : 'text-red-400'
            }`}
          >
            {providerDisplay}
          </span>
        </div>
      </div>

      {/* 8. UNIFIED COPY SIGNAL RED-NEON BUTTON */}
      <div className="relative z-10 pt-0.5">
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={`ra-btn-3d-red w-full min-h-[48px] h-12 rounded-2xl font-display text-base font-bold tracking-wider text-white flex items-center justify-center gap-2 cursor-pointer transition-transform ${
            copied ? 'ring-2 ring-emerald-400/70 scale-[1.01]' : ''
          }`}
        >
          {copied ? (
            <>
              <Check className="w-4 h-4 text-emerald-300 scale-110" />
              <span>Signal Copied Successfully!</span>
            </>
          ) : (
            <>
              <Copy className="w-4 h-4" />
              <span>COPY SIGNAL</span>
            </>
          )}
        </button>
      </div>
    </motion.div>
  );
};
