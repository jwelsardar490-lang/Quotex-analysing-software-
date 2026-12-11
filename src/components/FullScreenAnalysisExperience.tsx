import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {AlertTriangle, ArrowLeft, RefreshCw, ScanLine, ShieldAlert, X} from 'lucide-react';
import type {Candle, GeneratedSignal, MarketType} from '../types/trading';
import {soundEngine} from '../utils/soundEngine';
import {CinematicSignalCard} from './CinematicSignalCard';
import {MarketLogo} from './MarketLogo';
import {ScreenshotVideoStage} from './ScreenshotVideoStage';

export type FullScreenPhase = 'idle' | 'scanning' | 'result' | 'error';

interface FullScreenAnalysisExperienceProps {
  open: boolean;
  phase: Exclude<FullScreenPhase, 'idle'>;
  symbol: string;
  marketType?: MarketType;
  timeframe: string;
  progress: number;
  stepLabel: string;
  stepDetail: string;
  liveFeedBadge?: string | null;
  currentStepIndex: number;
  totalSteps?: number;
  startedAt?: number | null;
  deadlineAt?: number | null;
  maxDurationSec?: number;
  candles?: Candle[];
  signal?: GeneratedSignal | null;
  errorMessage?: string | null;
  errorWarningBn?: string | null;
  extraContent?: React.ReactNode;
  backLabel?: string;
  onRetry?: () => void;
  isScreenshotAnalysis?: boolean;
  onClose: () => void;
}

interface NormalizedCandleBar {
  wickTopPct: number;
  wickHeightPct: number;
  bodyTopPct: number;
  bodyHeightPct: number;
  bull: boolean;
}

const FALLBACK_FULLSCREEN_BARS: NormalizedCandleBar[] = [
  {wickTopPct: 58, wickHeightPct: 24, bodyTopPct: 63, bodyHeightPct: 12, bull: true},
  {wickTopPct: 49, wickHeightPct: 25, bodyTopPct: 55, bodyHeightPct: 12, bull: true},
  {wickTopPct: 42, wickHeightPct: 24, bodyTopPct: 47, bodyHeightPct: 11, bull: false},
  {wickTopPct: 34, wickHeightPct: 27, bodyTopPct: 40, bodyHeightPct: 13, bull: true},
  {wickTopPct: 26, wickHeightPct: 25, bodyTopPct: 32, bodyHeightPct: 12, bull: true},
  {wickTopPct: 19, wickHeightPct: 24, bodyTopPct: 24, bodyHeightPct: 11, bull: true},
  {wickTopPct: 24, wickHeightPct: 26, bodyTopPct: 30, bodyHeightPct: 14, bull: false},
  {wickTopPct: 34, wickHeightPct: 28, bodyTopPct: 40, bodyHeightPct: 15, bull: false},
  {wickTopPct: 41, wickHeightPct: 25, bodyTopPct: 47, bodyHeightPct: 12, bull: true},
  {wickTopPct: 32, wickHeightPct: 26, bodyTopPct: 38, bodyHeightPct: 13, bull: true},
  {wickTopPct: 26, wickHeightPct: 25, bodyTopPct: 32, bodyHeightPct: 12, bull: false},
  {wickTopPct: 35, wickHeightPct: 27, bodyTopPct: 42, bodyHeightPct: 13, bull: false},
  {wickTopPct: 27, wickHeightPct: 26, bodyTopPct: 33, bodyHeightPct: 14, bull: true},
  {wickTopPct: 21, wickHeightPct: 24, bodyTopPct: 27, bodyHeightPct: 12, bull: true},
];

function sanitizeRealPair(sym: string): string {
  return sym
    .replace(/\s*\(OTC\)\s*/gi, '')
    .replace(/_OTC$/i, '')
    .replace(/\s+OTC$/i, '')
    .trim();
}

function buildNormalizedBars(candles?: Candle[]): NormalizedCandleBar[] {
  if (!candles || candles.length < 8) {
    return FALLBACK_FULLSCREEN_BARS;
  }
  const slice = candles.slice(-14);
  let minLow = Infinity;
  let maxHigh = -Infinity;
  for (const c of slice) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
  }
  const span = Math.max(maxHigh - minLow, 1e-9);
  const padTop = 13;
  const plotHeight = 74;

  const toTopPct = (price: number) => padTop + ((maxHigh - price) / span) * plotHeight;

  return slice.map((c) => {
    const wickTopPct = toTopPct(c.high);
    const wickBottomPct = toTopPct(c.low);
    const openY = toTopPct(c.open);
    const closeY = toTopPct(c.close);
    const bodyTopPct = Math.min(openY, closeY);
    const bodyHeightPct = Math.max(3.2, Math.abs(closeY - openY));
    return {
      wickTopPct,
      wickHeightPct: Math.max(6, wickBottomPct - wickTopPct),
      bodyTopPct,
      bodyHeightPct,
      bull: c.close >= c.open,
    };
  });
}

export const FullScreenAnalysisExperience: React.FC<FullScreenAnalysisExperienceProps> = ({
  open,
  phase,
  symbol,
  marketType,
  timeframe,
  progress,
  stepLabel,
  stepDetail,
  liveFeedBadge,
  currentStepIndex,
  totalSteps = 7,
  startedAt,
  deadlineAt,
  maxDurationSec = 60,
  candles,
  signal,
  errorMessage,
  errorWarningBn,
  extraContent,
  backLabel = 'Back',
  onRetry,
  isScreenshotAnalysis,
  onClose,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const prevStepRef = useRef<number>(currentStepIndex);
  const scanAnchorRef = useRef<number | null>(null);
  const targetProgress = Math.max(0, Math.min(100, Math.round(progress)));
  const [displayPct, setDisplayPct] = useState<number>(targetProgress);
  const [countdownState, setCountdownState] = useState<{seconds: number; fraction: number}>({
    seconds: maxDurationSec,
    fraction: 1,
  });

  const showAnim = Boolean(isScreenshotAnalysis);

  // Synchronized 60-to-1 circular countdown driven strictly by run start & deadline timestamps
  useEffect(() => {
    if (!open || phase !== 'scanning') {
      scanAnchorRef.current = null;
      return;
    }
    if (scanAnchorRef.current === null) {
      scanAnchorRef.current = typeof startedAt === 'number' ? startedAt : Date.now();
    } else if (typeof startedAt === 'number') {
      scanAnchorRef.current = startedAt;
    }

    const durationMs =
      typeof deadlineAt === 'number' && typeof startedAt === 'number' && deadlineAt > startedAt
        ? deadlineAt - startedAt
        : maxDurationSec * 1000;
    const effectiveDeadline =
      typeof deadlineAt === 'number' ? deadlineAt : scanAnchorRef.current + durationMs;

    const tickCountdown = () => {
      const remainingMs = Math.max(0, effectiveDeadline - Date.now());
      const seconds =
        remainingMs > 0 ? Math.max(1, Math.min(maxDurationSec, Math.ceil(remainingMs / 1000))) : 0;
      const rawFraction = Math.max(0, Math.min(1, remainingMs / Math.max(1, durationMs)));
      const fraction = Math.round(rawFraction * 200) / 200;
      setCountdownState((prev) =>
        prev.seconds === seconds && prev.fraction === fraction ? prev : {seconds, fraction},
      );
    };

    tickCountdown();
    const timer = window.setInterval(tickCountdown, 250);
    return () => window.clearInterval(timer);
  }, [deadlineAt, maxDurationSec, open, phase, startedAt]);

  // Smooth numeric progression strictly bounded by real backend step progress
  useEffect(() => {
    if (!open || phase !== 'scanning') {
      setDisplayPct(targetProgress);
      return;
    }
    const stepTimer = window.setInterval(() => {
      setDisplayPct((prev) => {
        const next =
          prev < targetProgress
            ? Math.min(targetProgress, prev + Math.max(1, Math.ceil((targetProgress - prev) / 4)))
            : targetProgress;
        if (next === targetProgress) {
          window.clearInterval(stepTimer);
        }
        return next === prev ? prev : next;
      });
    }, 32);
    return () => window.clearInterval(stepTimer);
  }, [open, phase, targetProgress]);

  // Trigger synchronized stage tick sound cleanly only when advancing steps
  useEffect(() => {
    if (!open || phase !== 'scanning') {
      prevStepRef.current = currentStepIndex;
      return;
    }
    if (currentStepIndex > prevStepRef.current) {
      soundEngine.play('candleTick');
    }
    prevStepRef.current = currentStepIndex;
  }, [currentStepIndex, open, phase]);

  // Lock background page scroll cleanly while full-screen experience is open
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        soundEngine.play('popupClose');
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const cleanSymbol = useMemo(() => sanitizeRealPair(symbol), [symbol]);
  const chartBars = useMemo(() => buildNormalizedBars(candles), [candles]);
  const safeStep = Math.max(0, Math.min(totalSteps - 1, currentStepIndex));
  const cleanTitle = useMemo(
    () => stepLabel.replace(/^STEP\s*\d+\s*[·:-]?\s*/i, '').trim() || stepLabel,
    [stepLabel],
  );
  const ringRadius = 20;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - countdownState.fraction);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Full-screen signal analysis and result"
      className="fixed inset-0 z-[120] ra-fullscreen-viewport w-full bg-gradient-to-b from-[#1c060b] via-[#090305] to-[#040203] text-zinc-100 flex flex-col overflow-hidden"
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
      }}
    >
      {/* Subtle Top Red Neon Edge Accent & Atmospheric Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-400/80 to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-28 left-1/2 -translate-x-1/2 w-[30rem] h-72 rounded-full bg-red-600/20 blur-3xl"
      />

      <AnimatePresence mode="wait">
        {/* ================================================================= */}
        {/* 1. TRUE FULL-SCREEN SCANNING ANIMATION                             */}
        {/* ================================================================= */}
        {phase === 'scanning' && (
          <motion.div
            key="fullscreen-scanning"
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            exit={{opacity: 0, scale: 0.985}}
            transition={{duration: 0.24, ease: [0.16, 1, 0.3, 1]}}
            className="relative z-10 flex-1 flex flex-col justify-between w-full max-w-2xl mx-auto px-4 sm:px-6 pt-3 pb-5 overflow-hidden gap-3.5"
          >
            {/* Header Row: Market Pair + Large Percentage + Cancel Button */}
            <div className="shrink-0 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-3 min-w-0">
                <MarketLogo symbol={cleanSymbol} size="md" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono-tabular text-base sm:text-lg font-extrabold text-white tracking-wide block truncate">
                      {cleanSymbol}
                    </span>
                  </div>
                  <span className="font-mono-tabular text-[11px] text-zinc-400 uppercase tracking-wider block truncate">
                    {timeframe}
                    {liveFeedBadge ? ` · ${liveFeedBadge}` : ''}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="font-display text-4xl sm:text-5xl font-black tracking-tight leading-none tabular-nums">
                  <span className="text-white">{displayPct}</span>
                  <span className="text-red-500 drop-shadow-[0_0_12px_rgba(239,68,68,0.85)]">%</span>
                </div>

                <button
                  type="button"
                  aria-label="Cancel analysis and return"
                  onClick={() => {
                    soundEngine.play('popupClose');
                    onClose();
                  }}
                  className="w-11 h-11 rounded-full bg-red-950/55 hover:bg-red-900/70 border border-red-500/45 flex items-center justify-center text-zinc-200 cursor-pointer shrink-0 shadow-[0_0_14px_rgba(220,38,38,0.25)]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Full-Viewport Animated Candlestick Scanner Stage */}
            <div className="relative flex-1 min-h-[240px] rounded-3xl bg-[#0a0305] border border-red-500/40 overflow-hidden px-3.5 sm:px-5 py-3 shadow-[0_0_46px_rgba(220,38,38,0.22),inset_0_1px_0_rgba(255,190,190,0.08)]">
              {(() => {
                const renderCandlestickStage = () => (
                  <>
                  {/* Crimson Radial Focal Spotlight */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0"
                    style={{
                      background:
                        'radial-gradient(circle at 52% 60%, rgba(185, 28, 28, 0.34) 0%, rgba(127, 29, 29, 0.10) 56%, transparent 82%)',
                    }}
                  />

                  {/* Subtle Horizontal Technical Grid Lines */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 flex flex-col justify-between py-8 opacity-35"
                  >
                    <div className="border-t border-dashed border-white/10 w-full" />
                    <div className="border-t border-dashed border-white/10 w-full" />
                    <div className="border-t border-dashed border-white/10 w-full" />
                    <div className="border-t border-dashed border-white/10 w-full" />
                  </div>

                  {/* Animated Red & White/Green Candlesticks */}
                  <div
                    className="relative z-10 h-full w-full grid gap-1.5 sm:gap-2.5 items-stretch pr-8"
                    style={{gridTemplateColumns: `repeat(${chartBars.length}, minmax(0, 1fr))`}}
                  >
                    {chartBars.map((bar, idx) => {
                      const isLatest = idx === chartBars.length - 1;
                      return (
                        <div key={idx} className="relative h-full w-full flex justify-center">
                          {/* Thin Wick */}
                          <div
                            className={`absolute w-[1.5px] rounded-full ${
                              bar.bull ? 'bg-zinc-200/85' : 'bg-red-500/90'
                            }`}
                            style={{
                              top: `${bar.wickTopPct}%`,
                              height: `${bar.wickHeightPct}%`,
                            }}
                          />
                          {/* Glowing Candle Body */}
                          <motion.div
                            animate={
                              isLatest
                                ? {opacity: [0.85, 1, 0.85], scaleY: [0.96, 1.04, 0.96]}
                                : {opacity: [0.88, 1, 0.88]}
                            }
                            transition={{
                              duration: 1.4,
                              repeat: Infinity,
                              delay: idx * 0.06,
                              ease: 'easeInOut',
                            }}
                            className={`absolute w-[8px] sm:w-[11px] rounded-[2px] ${
                              bar.bull
                                ? 'bg-gradient-to-b from-white via-zinc-100 to-emerald-200 shadow-[0_0_10px_rgba(255,255,255,0.24)]'
                                : 'bg-gradient-to-b from-red-400 via-red-500 to-red-700 shadow-[0_0_12px_rgba(239,68,68,0.5)]'
                            }`}
                            style={{
                              top: `${bar.bodyTopPct}%`,
                              height: `${bar.bodyHeightPct}%`,
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>
                  </>
                );

                return showAnim ? (
                  <ScreenshotVideoStage
                    active={open && phase === 'scanning'}
                    prefersReducedMotion={Boolean(prefersReducedMotion)}
                    renderFallback={renderCandlestickStage}
                  />
                ) : (
                  renderCandlestickStage()
                );
              })()}

              {/* Top-Right Non-Blocking Stack: LIVE Badge + Compact 60s Circular Timer HUD */}
              <div className="pointer-events-none absolute right-2.5 top-2.5 sm:right-3 sm:top-3 z-20 flex flex-col items-end gap-1.5">
                <div className="px-2 py-0.5 rounded bg-red-600 text-[9px] sm:text-[10px] font-mono-tabular font-extrabold tracking-wider text-white shadow-[0_0_12px_rgba(239,68,68,0.85)]">
                  LIVE
                </div>

                {/* Compact Glassmorphic Red Neon Timer HUD */}
                <div
                  className={`rounded-2xl bg-[#070204]/58 backdrop-blur-sm border border-red-500/40 px-2.5 py-2 flex flex-col items-center gap-1 shadow-[0_0_20px_rgba(220,38,38,0.26),inset_0_1px_0_rgba(255,190,190,0.08)] ${
                    prefersReducedMotion ? '' : 'ra-nav-neon-pulse'
                  }`}
                >
                  <div className="relative w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center">
                    {/* Subtle rotating dashed outer halo */}
                    <svg
                      viewBox="0 0 52 52"
                      className={`absolute inset-0 w-full h-full ${prefersReducedMotion ? '' : 'animate-ra-spin'}`}
                      aria-hidden="true"
                    >
                      <circle
                        cx="26"
                        cy="26"
                        r="24.5"
                        fill="none"
                        stroke="rgba(239, 68, 68, 0.34)"
                        strokeWidth="1"
                        strokeDasharray="3 4"
                      />
                    </svg>

                    {/* Primary 60-to-1 progress ring */}
                    <svg viewBox="0 0 52 52" className="relative w-full h-full -rotate-90" aria-hidden="true">
                      <defs>
                        <linearGradient id="dracoCountdownGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                          <stop offset="0%" stopColor="#fecaca" />
                          <stop offset="50%" stopColor="#ef4444" />
                          <stop offset="100%" stopColor="#991b1b" />
                        </linearGradient>
                      </defs>
                      <circle
                        cx="26"
                        cy="26"
                        r={ringRadius}
                        fill="rgba(8, 2, 4, 0.62)"
                        stroke="rgba(255, 255, 255, 0.1)"
                        strokeWidth="3.5"
                      />
                      <circle
                        cx="26"
                        cy="26"
                        r={ringRadius}
                        fill="none"
                        stroke="url(#dracoCountdownGrad)"
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        strokeDasharray={ringCircumference}
                        strokeDashoffset={ringDashOffset}
                        style={{
                          transition: prefersReducedMotion ? 'none' : 'stroke-dashoffset 140ms linear',
                          filter: 'drop-shadow(0 0 5px rgba(239, 68, 68, 0.9))',
                        }}
                      />
                    </svg>

                    {/* Prominent Countdown Number Inside Ring */}
                    <div
                      className="absolute inset-0 flex items-center justify-center font-display text-base sm:text-lg font-black leading-none tabular-nums text-white overflow-hidden"
                      aria-live="polite"
                      aria-label={`${countdownState.seconds} seconds remaining`}
                    >
                      <AnimatePresence mode="popLayout" initial={false}>
                        <motion.span
                          key={countdownState.seconds}
                          initial={prefersReducedMotion ? false : {opacity: 0.35, y: -4}}
                          animate={{opacity: 1, y: 0}}
                          exit={prefersReducedMotion ? undefined : {opacity: 0, y: 4}}
                          transition={{duration: 0.16, ease: 'easeOut'}}
                          className="inline-flex items-baseline"
                        >
                          <span>{countdownState.seconds}</span>
                          <span className="text-[10px] text-red-400 ml-0.5">s</span>
                        </motion.span>
                      </AnimatePresence>
                    </div>
                  </div>

                  <span className="font-mono-tabular text-[8px] font-bold tracking-[0.14em] text-red-200/90 uppercase leading-none whitespace-nowrap">
                    DEEP ANALYSIS
                  </span>
                </div>
              </div>

              {/* Smooth Continuously Moving Red Neon Circular Scanning Crosshair */}
              <motion.div
                aria-hidden="true"
                initial={{left: '58%', top: '54%'}}
                animate={
                  prefersReducedMotion
                    ? {left: '58%', top: '54%'}
                    : {
                        left: ['58%', '76%', '42%', '24%', '66%', '58%'],
                        top: ['54%', '36%', '48%', '56%', '34%', '54%'],
                      }
                }
                transition={{
                  duration: 4.4,
                  repeat: Infinity,
                  ease: 'easeInOut',
                }}
                className="pointer-events-none absolute z-[15] -translate-x-1/2 -translate-y-1/2"
              >
                {/* Full-Span Red Laser Hairlines */}
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[900px] h-px bg-gradient-to-r from-transparent via-red-500/35 to-transparent" />
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-px h-[620px] bg-gradient-to-b from-transparent via-red-500/35 to-transparent" />

                {/* Circular Reticle */}
                <div className="relative w-12 h-12 sm:w-14 sm:h-14 flex items-center justify-center">
                  <div className="absolute inset-0 rounded-full border-2 border-red-500 shadow-[0_0_20px_rgba(239,68,68,0.9),inset_0_0_12px_rgba(239,68,68,0.4)]" />
                  <div className="w-6 h-6 rounded-full border border-red-300/85" />
                  <div className="absolute w-1.5 h-1.5 rounded-full bg-red-400 shadow-[0_0_10px_#fff]" />
                  <span className="absolute -top-2 left-1/2 -translate-x-1/2 w-[2px] h-3 bg-red-400 rounded-full" />
                  <span className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-[2px] h-3 bg-red-400 rounded-full" />
                  <span className="absolute -left-2 top-1/2 -translate-y-1/2 h-[2px] w-3 bg-red-400 rounded-full" />
                  <span className="absolute -right-2 top-1/2 -translate-y-1/2 h-[2px] w-3 bg-red-400 rounded-full" />
                </div>
              </motion.div>
            </div>

            {/* Bottom Stage Status & 7-Segment Neon Progress Bar */}
            <div className="shrink-0 space-y-3">
              <div className="flex items-center justify-between px-0.5 text-xs font-mono-tabular">
                <span className="font-bold tracking-wider text-zinc-200">
                  STAGE {String(safeStep + 1).padStart(2, '0')} / {String(totalSteps).padStart(2, '0')}
                </span>
                <span className="font-bold tracking-[0.2em] text-red-300 uppercase">
                  DEEP AI ANALYSIS · {countdownState.seconds}S
                </span>
              </div>

              <div className="rounded-2xl bg-[#13060a]/95 border border-red-500/45 px-4 py-3 flex items-center gap-3.5 shadow-[inset_0_1px_0_rgba(255,180,180,0.08)]">
                <div className="w-10 h-10 rounded-xl bg-red-950/85 border border-red-500/50 flex items-center justify-center shrink-0 text-red-400 shadow-[0_0_16px_rgba(239,68,68,0.35)]">
                  <ScanLine className={`w-5 h-5 ${prefersReducedMotion ? '' : 'animate-pulse'}`} />
                </div>
                <div className="min-w-0 flex-1">
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={cleanTitle}
                      initial={{opacity: 0, y: 4}}
                      animate={{opacity: 1, y: 0}}
                      exit={{opacity: 0, y: -4}}
                      transition={{duration: 0.18}}
                    >
                      <p className="font-mono-tabular text-xs sm:text-sm font-extrabold tracking-wider text-white uppercase truncate">
                        {cleanTitle}
                      </p>
                      <p className="text-[11px] sm:text-xs text-zinc-400 truncate mt-0.5">{stepDetail}</p>
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>

              <div
                className="grid gap-1.5 pt-0.5"
                style={{gridTemplateColumns: `repeat(${totalSteps}, minmax(0, 1fr))`}}
              >
                {Array.from({length: totalSteps}).map((_, idx) => {
                  const completed = idx < safeStep || targetProgress >= 100;
                  const active = idx === safeStep && targetProgress < 100;
                  return (
                    <div
                      key={idx}
                      className="h-2 rounded-full bg-white/10 overflow-hidden border border-white/5"
                    >
                      {completed ? (
                        <div className="h-full w-full rounded-full bg-gradient-to-r from-red-600 via-red-400 to-rose-200 shadow-[0_0_14px_rgba(239,68,68,0.9)]" />
                      ) : active ? (
                        <motion.div
                          initial={{width: '25%', opacity: 0.75}}
                          animate={
                            prefersReducedMotion
                              ? {width: '65%', opacity: 0.95}
                              : {width: ['35%', '92%', '55%'], opacity: [0.8, 1, 0.85]}
                          }
                          transition={{duration: 1.2, repeat: Infinity, ease: 'easeInOut'}}
                          className="h-full rounded-full bg-gradient-to-r from-red-600 via-red-400 to-rose-200 shadow-[0_0_14px_rgba(239,68,68,0.9)]"
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </motion.div>
        )}

        {/* ================================================================= */}
        {/* 2. TRUE FULL-SCREEN SIGNAL RESULT VIEW                            */}
        {/* ================================================================= */}
        {phase === 'result' && signal && (
          <motion.div
            key="fullscreen-result"
            initial={{opacity: 0, y: 12}}
            animate={{opacity: 1, y: 0}}
            exit={{opacity: 0}}
            transition={{duration: 0.28, ease: [0.16, 1, 0.3, 1]}}
            className="relative z-10 flex-1 flex flex-col w-full overflow-hidden"
          >
            {/* Full-Screen Top Navigation Bar (Clear Back & Close Controls) */}
            <div className="shrink-0 border-b border-red-500/25 bg-[#0e0407]/90 backdrop-blur-xl px-3.5 sm:px-6">
              <div className="mx-auto max-w-xl h-14 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.play('popupClose');
                    onClose();
                  }}
                  className="min-h-[44px] px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-4 h-4 text-red-400" />
                  <span>{backLabel}</span>
                </button>

                <span className="font-display text-base sm:text-lg font-extrabold tracking-widest text-white uppercase truncate text-center">
                  LIVE SIGNAL RESULT
                </span>

                <button
                  type="button"
                  aria-label="Close full-screen signal result"
                  onClick={() => {
                    soundEngine.play('popupClose');
                    onClose();
                  }}
                  className="w-11 h-11 rounded-full bg-red-950/55 hover:bg-red-900/75 border border-red-500/45 flex items-center justify-center text-zinc-200 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Full-Screen Scrollable Result Area (No small embedded outer card wrapper) */}
            <div className="flex-1 overflow-y-auto overflow-x-hidden px-3.5 sm:px-6 py-4 pb-8">
              <div className="mx-auto max-w-xl space-y-4">
                <CinematicSignalCard signal={signal} variant="fullscreen" />

                {extraContent}

                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      soundEngine.play('popupClose');
                      onClose();
                    }}
                    className="ra-btn-3d-dark w-full min-h-[48px] rounded-2xl text-xs font-bold uppercase tracking-widest text-zinc-200 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4 text-red-400" />
                    <span>Return to {backLabel}</span>
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        )}

        {/* ================================================================= */}
        {/* 3. FULL-SCREEN ERROR STATE (Clear Retry + Back)                   */}
        {/* ================================================================= */}
        {phase === 'error' && (
          <motion.div
            key="fullscreen-error"
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            exit={{opacity: 0}}
            className="relative z-10 flex-1 flex flex-col w-full overflow-hidden"
          >
            <div className="shrink-0 border-b border-red-500/25 bg-[#0e0407]/90 backdrop-blur-xl px-3.5 sm:px-6">
              <div className="mx-auto max-w-xl h-14 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.play('popupClose');
                    onClose();
                  }}
                  className="min-h-[44px] px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4 text-red-400" />
                  <span>{backLabel}</span>
                </button>
                <span className="font-display text-base font-extrabold tracking-widest text-white uppercase">
                  ANALYSIS INTERRUPTED
                </span>
                <button
                  type="button"
                  aria-label="Close error screen"
                  onClick={() => {
                    soundEngine.play('popupClose');
                    onClose();
                  }}
                  className="w-11 h-11 rounded-full bg-red-950/55 hover:bg-red-900/75 border border-red-500/45 flex items-center justify-center text-zinc-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 flex items-center justify-center p-5">
              <div className="w-full max-w-md space-y-5 text-center">
                <div className="w-16 h-16 rounded-2xl bg-red-600/20 border border-red-500/50 flex items-center justify-center mx-auto shadow-[0_0_24px_rgba(220,38,38,0.3)]">
                  <AlertTriangle className="w-8 h-8 text-red-400" />
                </div>

                <div className="space-y-2">
                  <h2 className="font-display text-2xl font-bold tracking-wide text-white uppercase">
                    SIGNAL ANALYSIS FAILED
                  </h2>
                  <p className="text-sm text-zinc-300 leading-relaxed">
                    {errorMessage || 'Unable to complete live signal analysis. Please try again.'}
                  </p>
                </div>

                {errorWarningBn && (
                  <div className="rounded-2xl bg-red-950/40 border border-red-500/40 p-3.5 text-xs text-red-100 flex items-start gap-2.5 text-left">
                    <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    <span>{errorWarningBn}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  {onRetry && (
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.play('click');
                        onRetry();
                      }}
                      className="ra-btn-3d-red min-h-[48px] rounded-2xl font-display text-base font-bold tracking-wider text-white flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" />
                      <span>RETRY ANALYSIS</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      soundEngine.play('popupClose');
                      onClose();
                    }}
                    className="ra-btn-3d-dark min-h-[48px] rounded-2xl font-display text-base font-bold tracking-wider text-zinc-200 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4 text-red-400" />
                    <span>BACK</span>
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>,
    document.body,
  );
};
