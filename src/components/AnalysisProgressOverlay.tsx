import React, {useEffect, useMemo, useRef, useState} from 'react';
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {ScanLine} from 'lucide-react';
import type {Candle, MarketType} from '../types/trading';
import {soundEngine} from '../utils/soundEngine';
import {MarketLogo} from './MarketLogo';

interface AnalysisProgressOverlayProps {
  symbol: string;
  marketType?: MarketType;
  timeframe: string;
  progress: number;
  stepLabel: string;
  stepDetail: string;
  liveFeedBadge?: string | null;
  currentStepIndex: number; // 0 to 6
  totalSteps?: number;
  startedAt?: number | null;
  deadlineAt?: number | null;
  maxDurationSec?: number;
  candles?: Candle[];
}

interface NormalizedCandleBar {
  wickTopPct: number;
  wickHeightPct: number;
  bodyTopPct: number;
  bodyHeightPct: number;
  bull: boolean;
}

const FALLBACK_CHART_BARS: NormalizedCandleBar[] = [
  {wickTopPct: 58, wickHeightPct: 24, bodyTopPct: 63, bodyHeightPct: 12, bull: true},
  {wickTopPct: 48, wickHeightPct: 26, bodyTopPct: 54, bodyHeightPct: 13, bull: true},
  {wickTopPct: 42, wickHeightPct: 24, bodyTopPct: 47, bodyHeightPct: 11, bull: false},
  {wickTopPct: 33, wickHeightPct: 27, bodyTopPct: 39, bodyHeightPct: 13, bull: true},
  {wickTopPct: 25, wickHeightPct: 25, bodyTopPct: 31, bodyHeightPct: 12, bull: true},
  {wickTopPct: 18, wickHeightPct: 24, bodyTopPct: 23, bodyHeightPct: 11, bull: true},
  {wickTopPct: 23, wickHeightPct: 26, bodyTopPct: 29, bodyHeightPct: 14, bull: false},
  {wickTopPct: 34, wickHeightPct: 28, bodyTopPct: 40, bodyHeightPct: 15, bull: false},
  {wickTopPct: 41, wickHeightPct: 25, bodyTopPct: 47, bodyHeightPct: 12, bull: true},
  {wickTopPct: 32, wickHeightPct: 26, bodyTopPct: 38, bodyHeightPct: 13, bull: true},
  {wickTopPct: 26, wickHeightPct: 25, bodyTopPct: 32, bodyHeightPct: 12, bull: false},
  {wickTopPct: 36, wickHeightPct: 27, bodyTopPct: 43, bodyHeightPct: 13, bull: false},
  {wickTopPct: 28, wickHeightPct: 26, bodyTopPct: 34, bodyHeightPct: 14, bull: true},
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
    return FALLBACK_CHART_BARS;
  }
  const slice = candles.slice(-13);
  let minLow = Infinity;
  let maxHigh = -Infinity;
  for (const c of slice) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
  }
  const span = Math.max(maxHigh - minLow, 1e-9);
  const padTop = 14;
  const plotHeight = 72; // 14%..86% inside chart box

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

export const AnalysisProgressOverlay: React.FC<AnalysisProgressOverlayProps> = ({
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
}) => {
  const prefersReducedMotion = useReducedMotion();
  const prevStepRef = useRef<number>(currentStepIndex);
  const anchorStartRef = useRef<number>(Date.now());
  const targetProgress = Math.max(0, Math.min(100, Math.round(progress)));
  const [displayPct, setDisplayPct] = useState<number>(targetProgress);
  const [countdownState, setCountdownState] = useState<{seconds: number; fraction: number}>({
    seconds: maxDurationSec,
    fraction: 1,
  });

  // Synchronize smooth 60-to-1 countdown with request start/deadline timestamps
  useEffect(() => {
    const durationMs =
      typeof deadlineAt === 'number' && typeof startedAt === 'number' && deadlineAt > startedAt
        ? deadlineAt - startedAt
        : maxDurationSec * 1000;
    const effectiveDeadline =
      typeof deadlineAt === 'number'
        ? deadlineAt
        : (typeof startedAt === 'number' ? startedAt : anchorStartRef.current) + durationMs;

    const updateClock = () => {
      const remainingMs = Math.max(0, effectiveDeadline - Date.now());
      const seconds =
        remainingMs > 0 ? Math.max(1, Math.min(maxDurationSec, Math.ceil(remainingMs / 1000))) : 0;
      const rawFraction = Math.max(0, Math.min(1, remainingMs / Math.max(1, durationMs)));
      const fraction = Math.round(rawFraction * 200) / 200;
      setCountdownState((prev) =>
        prev.seconds === seconds && prev.fraction === fraction ? prev : {seconds, fraction},
      );
    };

    updateClock();
    if (targetProgress >= 100) return;

    const timer = window.setInterval(updateClock, 250);
    return () => window.clearInterval(timer);
  }, [deadlineAt, maxDurationSec, startedAt, targetProgress]);

  // Smoothly count numeric readout up toward the actual backend step progress (never exceeds targetProgress)
  useEffect(() => {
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
  }, [targetProgress]);

  // Synchronized soft digital analysis cue on real stage transitions only
  useEffect(() => {
    if (currentStepIndex > prevStepRef.current) {
      soundEngine.play('candleTick');
    }
    prevStepRef.current = currentStepIndex;
  }, [currentStepIndex]);

  const isOtc = marketType === 'OTC' || (liveFeedBadge || '').toUpperCase().includes('OTCHARTS');
  const cleanSymbol = useMemo(
    () => (isOtc ? symbol.trim() : sanitizeRealPair(symbol)),
    [symbol, isOtc],
  );
  const chartBars = useMemo(() => buildNormalizedBars(candles), [candles]);
  const safeStep = Math.max(0, Math.min(totalSteps - 1, currentStepIndex));
  const cleanTitle = useMemo(
    () => stepLabel.replace(/^STEP\s*\d+\s*[·:-]?\s*/i, '').trim() || stepLabel,
    [stepLabel],
  );
  const ringRadius = 19;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - countdownState.fraction);

  return (
    <div className="py-1">
      <div className="relative rounded-3xl bg-gradient-to-b from-[#1a070b] via-[#0c0507] to-[#070305] border border-red-500/45 p-4 sm:p-5 space-y-3.5 shadow-[0_0_40px_rgba(220,38,38,0.24),inset_0_1px_0_rgba(255,190,190,0.08)] overflow-hidden">
        {/* Subtle Top Crimson Rim Highlight */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-400/75 to-transparent"
        />

        {/* 1. Header: Market Pair + Bold Tabular Percentage (White digits + Red %) */}
        <div className="relative z-10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <MarketLogo symbol={cleanSymbol} size="sm" />
            <div className="min-w-0">
              <span className="font-mono-tabular text-sm sm:text-base font-extrabold text-white tracking-wide block truncate">
                {cleanSymbol}
              </span>
              <span className="font-mono-tabular text-[10px] text-zinc-400 uppercase tracking-wider block truncate">
                {timeframe}
                {liveFeedBadge ? ` · ${liveFeedBadge}` : ''}
              </span>
            </div>
          </div>

          <div className="font-display text-3xl sm:text-4xl font-black tracking-tight leading-none shrink-0 tabular-nums">
            <span className="text-white">{displayPct}</span>
            <span className="text-red-500 drop-shadow-[0_0_10px_rgba(239,68,68,0.8)]">%</span>
          </div>
        </div>

        {/* 2. Reference-Style Compact Candlestick Scanning Viewport + Moving Red Crosshair */}
        <div className="relative z-10 h-44 sm:h-48 rounded-2xl bg-[#0b0406] border border-red-500/25 overflow-hidden px-3 py-2">
          {/* Deep Red Radial Ambient Backdrop */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(circle at 52% 62%, rgba(185, 28, 28, 0.28) 0%, rgba(127, 29, 29, 0.08) 54%, transparent 80%)',
            }}
          />

          {/* Subtle Technical Horizontal Grid Lines */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex flex-col justify-between py-6 opacity-35">
            <div className="border-t border-dashed border-white/10 w-full" />
            <div className="border-t border-dashed border-white/10 w-full" />
            <div className="border-t border-dashed border-white/10 w-full" />
          </div>

          {/* Candlesticks with Red & White/Bright Green Wicks */}
          <div
            className="relative z-10 h-full w-full grid gap-1.5 sm:gap-2 items-stretch pr-6"
            style={{gridTemplateColumns: `repeat(${chartBars.length}, minmax(0, 1fr))`}}
          >
            {chartBars.map((bar, idx) => {
              const isLatest = idx === chartBars.length - 1;
              return (
                <div key={idx} className="relative h-full w-full flex justify-center">
                  {/* Vertical Wick */}
                  <div
                    className={`absolute w-[1.5px] rounded-full ${
                      bar.bull ? 'bg-zinc-200/85' : 'bg-red-500/90'
                    }`}
                    style={{
                      top: `${bar.wickTopPct}%`,
                      height: `${bar.wickHeightPct}%`,
                    }}
                  />
                  {/* Candle Body */}
                  <motion.div
                    animate={
                      isLatest
                        ? {opacity: [0.85, 1, 0.85], scaleY: [0.96, 1.04, 0.96]}
                        : {opacity: [0.88, 1, 0.88]}
                    }
                    transition={{
                      duration: 1.4,
                      repeat: Infinity,
                      delay: idx * 0.07,
                      ease: 'easeInOut',
                    }}
                    className={`absolute w-[7px] sm:w-[9px] rounded-[2px] ${
                      bar.bull
                        ? 'bg-gradient-to-b from-white via-zinc-100 to-emerald-200 shadow-[0_0_8px_rgba(255,255,255,0.22)]'
                        : 'bg-gradient-to-b from-red-400 via-red-500 to-red-700 shadow-[0_0_10px_rgba(239,68,68,0.45)]'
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

          {/* Top-Right Non-Blocking Stack: LIVE Badge + Compact 60s Circular Timer HUD */}
          <div className="pointer-events-none absolute right-2 top-2 z-20 flex flex-col items-end gap-1">
            <div className="px-1.5 py-0.5 rounded bg-red-600 text-[9px] font-mono-tabular font-extrabold tracking-wider text-white shadow-[0_0_12px_rgba(239,68,68,0.85)]">
              LIVE
            </div>

            <div
              className={`rounded-2xl bg-[#070204]/58 backdrop-blur-sm border border-red-500/40 px-2 py-1.5 flex flex-col items-center gap-0.5 shadow-[0_0_18px_rgba(220,38,38,0.26)] ${
                prefersReducedMotion ? '' : 'ra-nav-neon-pulse'
              }`}
            >
              <div className="relative w-10 h-10 flex items-center justify-center">
                <svg
                  viewBox="0 0 50 50"
                  className={`absolute inset-0 w-full h-full ${prefersReducedMotion ? '' : 'animate-ra-spin'}`}
                  aria-hidden="true"
                >
                  <circle
                    cx="25"
                    cy="25"
                    r="23.5"
                    fill="none"
                    stroke="rgba(239, 68, 68, 0.34)"
                    strokeWidth="1"
                    strokeDasharray="3 4"
                  />
                </svg>
                <svg viewBox="0 0 50 50" className="relative w-full h-full -rotate-90" aria-hidden="true">
                  <defs>
                    <linearGradient id="overlayCountdownGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#fecaca" />
                      <stop offset="50%" stopColor="#ef4444" />
                      <stop offset="100%" stopColor="#991b1b" />
                    </linearGradient>
                  </defs>
                  <circle
                    cx="25"
                    cy="25"
                    r={ringRadius}
                    fill="rgba(8, 2, 4, 0.62)"
                    stroke="rgba(255, 255, 255, 0.1)"
                    strokeWidth="3.5"
                  />
                  <circle
                    cx="25"
                    cy="25"
                    r={ringRadius}
                    fill="none"
                    stroke="url(#overlayCountdownGrad)"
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
                <div className="absolute inset-0 flex items-center justify-center font-display text-sm font-black leading-none tabular-nums text-white overflow-hidden">
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={countdownState.seconds}
                      initial={prefersReducedMotion ? false : {opacity: 0.35, y: -3}}
                      animate={{opacity: 1, y: 0}}
                      exit={prefersReducedMotion ? undefined : {opacity: 0, y: 3}}
                      transition={{duration: 0.16, ease: 'easeOut'}}
                      className="inline-flex items-baseline"
                    >
                      <span>{countdownState.seconds}</span>
                      <span className="text-[9px] text-red-400 ml-0.5">s</span>
                    </motion.span>
                  </AnimatePresence>
                </div>
              </div>
              <span className="font-mono-tabular text-[7.5px] font-bold tracking-[0.12em] text-red-200/90 uppercase leading-none whitespace-nowrap">
                DEEP ANALYSIS
              </span>
            </div>
          </div>

          {/* Animated Moving Red Scanning Crosshair Reticle */}
          <motion.div
            aria-hidden="true"
            initial={{left: '58%', top: '54%'}}
            animate={
              prefersReducedMotion
                ? {left: '58%', top: '54%'}
                : {
                    left: ['58%', '76%', '44%', '24%', '66%', '58%'],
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
            {/* Full-span Faint Red Laser Hairlines */}
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-px bg-gradient-to-r from-transparent via-red-500/30 to-transparent" />
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-px h-[260px] bg-gradient-to-b from-transparent via-red-500/30 to-transparent" />

            {/* Neon Circular Crosshair Target */}
            <div className="relative w-10 h-10 flex items-center justify-center">
              <div className="absolute inset-0 rounded-full border-2 border-red-500 shadow-[0_0_16px_rgba(239,68,68,0.85),inset_0_0_10px_rgba(239,68,68,0.35)]" />
              <div className="w-5 h-5 rounded-full border border-red-300/80" />
              <div className="absolute w-1.5 h-1.5 rounded-full bg-red-400 shadow-[0_0_8px_#fff]" />
              {/* 4 Outer Crosshair Ticks */}
              <span className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-[2px] h-2.5 bg-red-400 rounded-full" />
              <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-[2px] h-2.5 bg-red-400 rounded-full" />
              <span className="absolute -left-1.5 top-1/2 -translate-y-1/2 h-[2px] w-2.5 bg-red-400 rounded-full" />
              <span className="absolute -right-1.5 top-1/2 -translate-y-1/2 h-[2px] w-2.5 bg-red-400 rounded-full" />
            </div>
          </motion.div>
        </div>

        {/* 3. Numbered Stage Counter & DEEP ANALYSIS Status Row */}
        <div className="relative z-10 flex items-center justify-between px-0.5 text-[11px] font-mono-tabular">
          <span className="font-bold tracking-wider text-zinc-200">
            STAGE {String(safeStep + 1).padStart(2, '0')} / {String(totalSteps).padStart(2, '0')}
          </span>
          <span className="font-bold tracking-[0.18em] text-red-300 uppercase">
            DEEP AI ANALYSIS · {countdownState.seconds}S
          </span>
        </div>

        {/* 4. Sequential Stage Readout Pill Box */}
        <div className="relative z-10 rounded-2xl bg-[#13060a]/95 border border-red-500/40 px-3.5 py-2.5 flex items-center gap-3 shadow-[inset_0_1px_0_rgba(255,180,180,0.08)]">
          <div className="w-9 h-9 rounded-xl bg-red-950/80 border border-red-500/45 flex items-center justify-center shrink-0 text-red-400 shadow-[0_0_14px_rgba(239,68,68,0.3)]">
            <ScanLine className="w-4 h-4 animate-pulse" />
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
                <p className="font-mono-tabular text-xs sm:text-[13px] font-extrabold tracking-wider text-white uppercase truncate">
                  {cleanTitle}
                </p>
                <p className="text-[11px] text-zinc-400 truncate mt-0.5">{stepDetail}</p>
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        {/* 5. 7 Glowing Red Progress Segments */}
        <div
          className="relative z-10 grid gap-1.5 pt-0.5"
          style={{gridTemplateColumns: `repeat(${totalSteps}, minmax(0, 1fr))`}}
        >
          {Array.from({length: totalSteps}).map((_, idx) => {
            const completed = idx < safeStep || targetProgress >= 100;
            const active = idx === safeStep && targetProgress < 100;
            return (
              <div
                key={idx}
                className="h-1.5 rounded-full bg-white/10 overflow-hidden border border-white/5"
              >
                {completed ? (
                  <div className="h-full w-full rounded-full bg-gradient-to-r from-red-600 via-red-400 to-rose-200 shadow-[0_0_12px_rgba(239,68,68,0.85)]" />
                ) : active ? (
                  <motion.div
                    initial={{width: '25%', opacity: 0.75}}
                    animate={
                      prefersReducedMotion
                        ? {width: '65%', opacity: 0.95}
                        : {width: ['35%', '92%', '55%'], opacity: [0.8, 1, 0.85]}
                    }
                    transition={{duration: 1.2, repeat: Infinity, ease: 'easeInOut'}}
                    className="h-full rounded-full bg-gradient-to-r from-red-600 via-red-400 to-rose-200 shadow-[0_0_12px_rgba(239,68,68,0.85)]"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
