import React, {useEffect, useRef} from 'react';

interface DecorCandle {
  id: number;
  open: number;
  close: number;
  high: number;
  low: number;
  phase: number;
  shimmerSpeed: number;
  bullish: boolean;
}

const STEP_PX_MOBILE = 24;
const STEP_PX_DESKTOP = 28;
const CANDLE_WIDTH_RATIO = 0.46;
const DRIFT_SPEED_PX_PER_SEC = 18;

function createNextCandle(prevClose: number, id: number, trendBias: number): DecorCandle {
  // Mean-reverting + wave momentum so decorative price action looks like a real terminal
  const meanPull = (0.5 - prevClose) * 0.16;
  const wave = Math.sin(id * 0.42) * 0.032 + Math.cos(id * 0.19) * 0.022;
  const impulse = (Math.random() - 0.48 + trendBias * 0.12) * 0.115;
  const delta = meanPull + wave + impulse;

  const open = prevClose;
  const rawClose = open + delta;
  const close = Math.max(0.14, Math.min(0.86, rawClose));
  const top = Math.max(open, close);
  const bottom = Math.min(open, close);
  const bodySpan = Math.abs(close - open);

  const upperWick = 0.014 + Math.random() * (0.045 + bodySpan * 0.35);
  const lowerWick = 0.014 + Math.random() * (0.045 + bodySpan * 0.35);

  return {
    id,
    open,
    close,
    high: Math.min(0.95, top + upperWick),
    low: Math.max(0.05, bottom - lowerWick),
    phase: Math.random() * Math.PI * 2,
    shimmerSpeed: 1.1 + Math.random() * 0.9,
    bullish: close >= open,
  };
}

interface CandlestickBackgroundProps {
  paused?: boolean;
}

export const CandlestickBackground: React.FC<CandlestickBackgroundProps> = React.memo(({paused = false}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const controlRef = useRef<{sync: () => void} | null>(null);

  useEffect(() => {
    controlRef.current?.sync();
  }, [paused]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', {alpha: true});
    if (!ctx) return;

    let rafId: number | null = null;
    let width = window.innerWidth || 360;
    let height = window.innerHeight || 640;
    let stepPx = width < 640 ? STEP_PX_MOBILE : STEP_PX_DESKTOP;
    let isMobile = width < 640;
    let dpr = isMobile ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
    let minFrameIntervalMs = isMobile ? 66 : 40;

    // Seed initial candles spanning slightly beyond both horizontal edges
    const candles: DecorCandle[] = [];
    let nextId = 1;
    let lastClose = 0.48;
    let trendBias = 0.15;

    const ensureCandlePool = () => {
      const needed = Math.ceil(width / stepPx) + 5;
      while (candles.length < needed) {
        if (nextId % 9 === 0) {
          trendBias = Math.random() > 0.5 ? 0.25 : -0.25;
        }
        const c = createNextCandle(lastClose, nextId++, trendBias);
        lastClose = c.close;
        candles.push(c);
      }
    };

    const resizeCanvas = () => {
      width = Math.max(280, window.innerWidth || document.documentElement.clientWidth || 360);
      height = Math.max(320, window.innerHeight || document.documentElement.clientHeight || 640);
      isMobile = width < 640;
      stepPx = isMobile ? STEP_PX_MOBILE : STEP_PX_DESKTOP;
      dpr = isMobile ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
      minFrameIntervalMs = isMobile ? 66 : 40;

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ensureCandlePool();
    };

    resizeCanvas();

    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let prefersReducedMotion = reducedMotionQuery.matches;
    let scrollOffsetPx = 0;
    let lastFrameMs = performance.now();
    let elapsedSec = 0;
    let smoothMin = 0.12;
    let smoothMax = 0.88;

    const drawScene = (nowSec: number, animateLiveCandle: boolean) => {
      ctx.clearRect(0, 0, width, height);

      // Keep top header / logo zone airy & clear, and reserve bottom nav edge cleanly
      const topPad = isMobile ? 64 : 72;
      const bottomPad = isMobile ? 76 : 64;
      const plotHeight = Math.max(160, height - topPad - bottomPad);

      // Subtle financial terminal grid lines (batched into 2 stroke calls)
      ctx.save();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 50, 80, 0.045)';
      const hLines = isMobile ? 5 : 6;
      ctx.beginPath();
      for (let i = 1; i <= hLines; i++) {
        const y = Math.round(topPad + (plotHeight * i) / (hLines + 1)) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();

      const vSpacing = stepPx * 4;
      const vShift = scrollOffsetPx % vSpacing;
      ctx.strokeStyle = 'rgba(255, 50, 80, 0.032)';
      ctx.beginPath();
      for (let x = -vShift; x < width; x += vSpacing) {
        const crispX = Math.round(x) + 0.5;
        ctx.moveTo(crispX, topPad);
        ctx.lineTo(crispX, topPad + plotHeight);
      }
      ctx.stroke();
      ctx.restore();

      // Compute gentle auto-fit vertical range across visible candles
      let minVal = 1;
      let maxVal = 0;
      for (let i = 0; i < candles.length; i++) {
        if (candles[i].low < minVal) minVal = candles[i].low;
        if (candles[i].high > maxVal) maxVal = candles[i].high;
      }
      const span = Math.max(0.28, maxVal - minVal);
      const targetMin = minVal - span * 0.12;
      const targetMax = maxVal + span * 0.12;
      smoothMin += (targetMin - smoothMin) * 0.04;
      smoothMax += (targetMax - smoothMax) * 0.04;
      const range = Math.max(0.3, smoothMax - smoothMin);

      const toY = (val: number) => topPad + plotHeight * (1 - (val - smoothMin) / range);

      const candleWidth = Math.max(6, Math.round(stepPx * CANDLE_WIDTH_RATIO));
      const baseX = -scrollOffsetPx;
      const linePoints: Array<{x: number; y: number; alpha: number}> = [];

      // Draw candlesticks
      for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const cx = baseX + i * stepPx + stepPx * 0.5;
        if (cx < -stepPx || cx > width + stepPx) continue;

        // Smooth edge feathering on left & right viewport edges so candles enter/exit gradually
        const edgeFadeLeft = Math.min(1, Math.max(0, (cx + stepPx * 0.4) / (width * 0.14)));
        const edgeFadeRight = Math.min(1, Math.max(0, (width - cx + stepPx * 0.4) / (width * 0.14)));
        const edgeAlpha = Math.min(edgeFadeLeft, edgeFadeRight);
        if (edgeAlpha <= 0.01) continue;

        // Subtle live breathing on candle close & glow
        const breathe = animateLiveCandle
          ? Math.sin(nowSec * c.shimmerSpeed + c.phase) * 0.012
          : 0;
        const isLeading = i >= candles.length - 2;
        const liveClose = isLeading
          ? Math.max(c.low + 0.005, Math.min(c.high - 0.005, c.close + breathe * 1.4))
          : c.close + breathe * 0.35;

        const openY = toY(c.open);
        const closeY = toY(liveClose);
        const highY = toY(c.high);
        const lowY = toY(c.low);

        const bodyTop = Math.min(openY, closeY);
        const bodyHeight = Math.max(3, Math.abs(closeY - openY));
        const bodyX = Math.round(cx - candleWidth * 0.5);
        const wickX = Math.round(cx) + 0.5;

        const pulse = animateLiveCandle
          ? 0.85 + 0.15 * Math.sin(nowSec * c.shimmerSpeed + c.phase)
          : 0.92;
        const alpha = edgeAlpha * pulse;
        const bullish = liveClose >= c.open;

        linePoints.push({x: cx, y: (openY + closeY) * 0.5, alpha});

        // Subtle neon aura (lightweight layered shapes — ultra-fast on Android GPU)
        ctx.strokeStyle = bullish
          ? `rgba(16, 185, 129, ${(0.085 * alpha).toFixed(3)})`
          : `rgba(255, 38, 72, ${(0.1 * alpha).toFixed(3)})`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(wickX, highY);
        ctx.lineTo(wickX, lowY);
        ctx.stroke();

        ctx.fillStyle = bullish
          ? `rgba(16, 185, 129, ${(0.08 * alpha).toFixed(3)})`
          : `rgba(255, 32, 68, ${(0.095 * alpha).toFixed(3)})`;
        ctx.fillRect(bodyX - 2, bodyTop - 2, candleWidth + 4, bodyHeight + 4);

        // Crisp 1px vertical wick
        ctx.strokeStyle = bullish
          ? `rgba(52, 211, 153, ${(0.34 * alpha).toFixed(3)})`
          : `rgba(255, 78, 102, ${(0.38 * alpha).toFixed(3)})`;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(wickX, highY);
        ctx.lineTo(wickX, bodyTop);
        ctx.moveTo(wickX, bodyTop + bodyHeight);
        ctx.lineTo(wickX, lowY);
        ctx.stroke();

        // Semi-transparent candle body + thin illuminated border
        ctx.fillStyle = bullish
          ? `rgba(16, 185, 129, ${(0.18 * alpha).toFixed(3)})`
          : `rgba(239, 45, 72, ${(0.22 * alpha).toFixed(3)})`;
        ctx.fillRect(bodyX, bodyTop, candleWidth, bodyHeight);

        ctx.strokeStyle = bullish
          ? `rgba(110, 231, 183, ${(0.32 * alpha).toFixed(3)})`
          : `rgba(255, 105, 125, ${(0.36 * alpha).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.strokeRect(bodyX + 0.5, bodyTop + 0.5, Math.max(1, candleWidth - 1), Math.max(1, bodyHeight - 1));
      }

      // Faint crimson price-trend curve threading through candles
      if (linePoints.length > 2) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 70, 96, 0.13)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(linePoints[0].x, linePoints[0].y);
        for (let i = 1; i < linePoints.length - 1; i++) {
          const xc = (linePoints[i].x + linePoints[i + 1].x) * 0.5;
          const yc = (linePoints[i].y + linePoints[i + 1].y) * 0.5;
          ctx.quadraticCurveTo(linePoints[i].x, linePoints[i].y, xc, yc);
        }
        const lastPt = linePoints[linePoints.length - 1];
        ctx.lineTo(lastPt.x, lastPt.y);
        ctx.stroke();
        ctx.restore();
      }
    };

    const tick = (nowMs: number) => {
      if (prefersReducedMotion || pausedRef.current || document.visibilityState === 'hidden') {
        rafId = null;
        return;
      }
      const deltaMs = nowMs - lastFrameMs;
      if (deltaMs < minFrameIntervalMs) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      const dtSec = Math.min(0.08, Math.max(0, deltaMs / 1000));
      lastFrameMs = nowMs;
      elapsedSec += dtSec;

      scrollOffsetPx += DRIFT_SPEED_PX_PER_SEC * dtSec;
      while (scrollOffsetPx >= stepPx) {
        scrollOffsetPx -= stepPx;
        candles.shift();
        if (nextId % 9 === 0) {
          trendBias = Math.random() > 0.5 ? 0.28 : -0.28;
        }
        const nextC = createNextCandle(lastClose, nextId++, trendBias);
        lastClose = nextC.close;
        candles.push(nextC);
      }

      drawScene(elapsedSec, true);
      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (prefersReducedMotion) {
        drawScene(0, false);
        return;
      }
      if (pausedRef.current || document.visibilityState === 'hidden' || rafId !== null) return;
      lastFrameMs = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    controlRef.current = {
      sync: () => {
        if (pausedRef.current || document.visibilityState === 'hidden') {
          stopLoop();
        } else {
          startLoop();
        }
      },
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopLoop();
      } else {
        startLoop();
      }
    };

    const onMotionPrefChange = (e: MediaQueryListEvent) => {
      prefersReducedMotion = e.matches;
      stopLoop();
      if (prefersReducedMotion) {
        drawScene(0, false);
      } else {
        startLoop();
      }
    };

    let resizeTimer: number | null = null;
    const onResize = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeCanvas();
        if (prefersReducedMotion || document.visibilityState === 'hidden') {
          drawScene(elapsedSec, false);
        }
      }, 120);
    };

    let scrollResumeTimer: number | null = null;
    const onScroll = () => {
      stopLoop();
      if (scrollResumeTimer !== null) window.clearTimeout(scrollResumeTimer);
      scrollResumeTimer = window.setTimeout(() => {
        scrollResumeTimer = null;
        startLoop();
      }, 180);
    };

    window.addEventListener('resize', onResize, {passive: true});
    window.addEventListener('scroll', onScroll, {passive: true});
    document.addEventListener('visibilitychange', onVisibilityChange);
    reducedMotionQuery.addEventListener?.('change', onMotionPrefChange);

    // Draw initial frame immediately and begin smooth animation
    drawScene(0, !prefersReducedMotion);
    startLoop();

    return () => {
      controlRef.current = null;
      stopLoop();
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      if (scrollResumeTimer !== null) window.clearTimeout(scrollResumeTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      reducedMotionQuery.removeEventListener?.('change', onMotionPrefChange);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[1] overflow-hidden select-none"
      style={{
        maskImage:
          'linear-gradient(180deg, rgba(0,0,0,0.22) 0%, rgba(0,0,0,0.88) 12%, rgba(0,0,0,0.92) 86%, rgba(0,0,0,0.35) 100%)',
        WebkitMaskImage:
          'linear-gradient(180deg, rgba(0,0,0,0.22) 0%, rgba(0,0,0,0.88) 12%, rgba(0,0,0,0.92) 86%, rgba(0,0,0,0.35) 100%)',
      }}
    >
      <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />
    </div>
  );
});
