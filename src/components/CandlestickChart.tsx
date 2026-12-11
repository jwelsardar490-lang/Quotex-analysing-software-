import React, {useEffect, useMemo, useRef, useState} from 'react';
import {RotateCcw, ZoomIn, ZoomOut} from 'lucide-react';
import type {Candle, TechnicalMetrics} from '../types/trading';
import {soundEngine} from '../utils/soundEngine';

interface CandlestickChartProps {
  candles: Candle[];
  symbol: string;
  height?: number;
  entryPrice?: number;
  metrics?: TechnicalMetrics | null;
  showOverlays?: boolean;
  interactive?: boolean;
  compact?: boolean;
}

function emaValues(closes: number[], period: number): number[] {
  if (closes.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [closes[0]];
  for (let i = 1; i < closes.length; i++) {
    out.push(closes[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

export const CandlestickChart: React.FC<CandlestickChartProps> = ({
  candles,
  symbol,
  height = 280,
  entryPrice,
  metrics,
  showOverlays = true,
  interactive = true,
  compact = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [visibleCount, setVisibleCount] = useState<number>(() => Math.min(48, Math.max(16, candles.length)));
  const [panOffset, setPanOffset] = useState<number>(0); // 0 = pinned to newest candle
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const dragState = useRef<{active: boolean; startX: number; startOffset: number}>({
    active: false,
    startX: 0,
    startOffset: 0,
  });

  useEffect(() => {
    setVisibleCount((prev) => Math.min(candles.length || 30, Math.max(14, prev)));
    setPanOffset(0);
    setHoverIdx(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  useEffect(() => {
    if (candles.length <= 0) return;
    setVisibleCount((prev) => Math.min(candles.length, Math.max(14, prev)));
    setPanOffset((prev) => Math.min(Math.max(0, candles.length - 12), Math.max(0, prev)));
  }, [candles.length]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setContainerWidth(el.clientWidth);
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          setContainerWidth(Math.round(entry.contentRect.width));
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    }
    const onResize = () => setContainerWidth(el.clientWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !interactive) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? 6 : -6;
      setVisibleCount((prev) => Math.max(12, Math.min(candles.length, prev + delta)));
    };
    el.addEventListener('wheel', onWheel, {passive: false});
    return () => el.removeEventListener('wheel', onWheel);
  }, [interactive, candles.length]);

  const ema9 = useMemo(() => emaValues(candles.map((c) => c.close), 9), [candles]);
  const ema21 = useMemo(() => emaValues(candles.map((c) => c.close), 21), [candles]);

  const maxOffset = Math.max(0, candles.length - visibleCount);
  const clampedOffset = Math.min(maxOffset, Math.max(0, panOffset));
  const endIndex = candles.length - clampedOffset;
  const startIndex = Math.max(0, endIndex - visibleCount);
  const slice = candles.slice(startIndex, endIndex);

  const inspectedCandle =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < slice.length
      ? slice[hoverIdx]
      : slice[slice.length - 1] || null;

  const decimals = useMemo(() => {
    const sample = inspectedCandle?.close || 1;
    if (sample < 10) return 5;
    if (sample < 500) return 3;
    return 2;
  }, [inspectedCandle]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || slice.length === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = container.clientWidth;
    if (width <= 0) return;

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const padTop = 18;
    const padBottom = 26;
    const padLeft = 8;
    const padRight = 64;
    const plotW = Math.max(40, width - padLeft - padRight);
    const plotH = Math.max(40, height - padTop - padBottom);

    let minPrice = Infinity;
    let maxPrice = -Infinity;
    for (const c of slice) {
      if (c.low < minPrice) minPrice = c.low;
      if (c.high > maxPrice) maxPrice = c.high;
    }
    if (entryPrice !== undefined && Number.isFinite(entryPrice)) {
      minPrice = Math.min(minPrice, entryPrice);
      maxPrice = Math.max(maxPrice, entryPrice);
    }
    if (showOverlays && metrics) {
      if (metrics.nearestSupport >= minPrice * 0.992) minPrice = Math.min(minPrice, metrics.nearestSupport);
      if (metrics.nearestResistance <= maxPrice * 1.008) maxPrice = Math.max(maxPrice, metrics.nearestResistance);
    }

    const span = Math.max(maxPrice - minPrice, 1e-6);
    const paddedMin = minPrice - span * 0.08;
    const paddedMax = maxPrice + span * 0.08;
    const totalSpan = paddedMax - paddedMin;

    const priceToY = (p: number) => padTop + ((paddedMax - p) / totalSpan) * plotH;

    // Subtle dark crimson grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(161, 161, 170, 0.85)';

    for (let i = 0; i <= 4; i++) {
      const y = padTop + (plotH * i) / 4;
      const pVal = paddedMax - (totalSpan * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.fillText(pVal.toFixed(decimals), padLeft + plotW + 6, y + 3);
    }

    // Support & Resistance overlays
    if (showOverlays && metrics) {
      const drawLevel = (val: number, color: string, label: string) => {
        if (val < paddedMin || val > paddedMax) return;
        const y = priceToY(val);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = color;
        ctx.fillText(label, padLeft + 4, y - 3);
      };
      drawLevel(metrics.nearestResistance, 'rgba(248, 113, 113, 0.55)', 'RES');
      drawLevel(metrics.nearestSupport, 'rgba(52, 211, 153, 0.55)', 'SUP');
    }

    // Candlesticks
    const step = plotW / slice.length;
    const bodyW = Math.max(2.5, Math.min(12, step * 0.64));

    slice.forEach((c, idx) => {
      const x = padLeft + idx * step + step / 2;
      const yHigh = priceToY(c.high);
      const yLow = priceToY(c.low);
      const yOpen = priceToY(c.open);
      const yClose = priceToY(c.close);
      const isBull = c.close >= c.open;

      const color = isBull ? '#10b981' : '#ef4444';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(x, yHigh);
      ctx.lineTo(x, yLow);
      ctx.stroke();

      const rectTop = Math.min(yOpen, yClose);
      const rectH = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(x - bodyW / 2, rectTop, bodyW, rectH);
    });

    // EMA 9 and EMA 21 lines
    if (showOverlays && candles.length >= 21) {
      const drawLine = (arr: number[], color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        slice.forEach((_, idx) => {
          const globalIdx = startIndex + idx;
          const x = padLeft + idx * step + step / 2;
          const y = priceToY(arr[globalIdx]);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      };
      drawLine(ema9, 'rgba(250, 204, 21, 0.85)'); // Gold EMA 9
      drawLine(ema21, 'rgba(56, 189, 248, 0.78)'); // Sky EMA 21
    }

    // Entry / Current Price line
    const highlightPrice = entryPrice ?? slice[slice.length - 1]?.close;
    if (highlightPrice !== undefined && Number.isFinite(highlightPrice)) {
      const y = priceToY(highlightPrice);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = entryPrice !== undefined ? 'rgba(250, 204, 21, 0.9)' : 'rgba(239, 68, 68, 0.8)';
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = entryPrice !== undefined ? '#eab308' : '#dc2626';
      ctx.fillRect(padLeft + plotW + 2, y - 8, 60, 16);
      ctx.fillStyle = '#09090b';
      ctx.font = 'bold 10px "JetBrains Mono", monospace';
      ctx.fillText(highlightPrice.toFixed(decimals), padLeft + plotW + 5, y + 3);
    }

    // Crosshair for hovered/touched candle
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < slice.length) {
      const c = slice[hoverIdx];
      const x = padLeft + hoverIdx * step + step / 2;
      const y = priceToY(c.close);
      ctx.save();
      ctx.setLineDash([2, 2]);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.restore();
    }

    // Bottom X timestamps (3 labels)
    ctx.fillStyle = 'rgba(161, 161, 170, 0.75)';
    ctx.font = '10px "JetBrains Mono", monospace';
    const labelIndexes = [0, Math.floor(slice.length / 2), slice.length - 1];
    for (const i of labelIndexes) {
      const c = slice[i];
      if (!c) continue;
      const x = padLeft + i * step;
      const shortTime = c.datetime.length > 11 ? c.datetime.slice(11, 16) : c.datetime;
      ctx.fillText(shortTime, Math.min(padLeft + plotW - 32, Math.max(padLeft, x - 12)), height - 8);
    }
  }, [slice, candles.length, height, containerWidth, entryPrice, metrics, showOverlays, hoverIdx, decimals, ema9, ema21, startIndex]);

  const handleZoom = (delta: number) => {
    soundEngine.play('click');
    setVisibleCount((prev) => Math.max(12, Math.min(candles.length, prev + delta)));
  };

  const handleResetView = () => {
    soundEngine.play('click');
    setVisibleCount(Math.min(48, Math.max(16, candles.length)));
    setPanOffset(0);
    setHoverIdx(null);
  };

  const updateHoverFromClientX = (clientX: number) => {
    const container = containerRef.current;
    if (!container || slice.length === 0) return;
    const rect = container.getBoundingClientRect();
    const relX = clientX - rect.left - 8;
    const plotW = Math.max(40, rect.width - 72);
    const idx = Math.floor((relX / plotW) * slice.length);
    if (idx >= 0 && idx < slice.length) {
      setHoverIdx(idx);
    }
  };

  return (
    <div className="w-full select-none">
      {/* Compact OHLC Readout & Zoom Controls */}
      {!compact && (
        <div className="flex items-center justify-between gap-2 mb-2 px-1 flex-wrap">
        {inspectedCandle ? (
          <div className="flex items-center gap-2.5 text-[11px] font-mono-tabular text-zinc-400">
            <span className="text-zinc-300 font-semibold">{inspectedCandle.datetime.slice(5, 16)}</span>
            <span>O {inspectedCandle.open.toFixed(decimals)}</span>
            <span className="text-emerald-400">H {inspectedCandle.high.toFixed(decimals)}</span>
            <span className="text-red-400">L {inspectedCandle.low.toFixed(decimals)}</span>
            <span className="text-white font-semibold">C {inspectedCandle.close.toFixed(decimals)}</span>
          </div>
        ) : (
          <span className="text-xs text-zinc-500">No OHLC candles loaded</span>
        )}

        {interactive && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Zoom in chart"
              onClick={() => handleZoom(-10)}
              className="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="Zoom out chart"
              onClick={() => handleZoom(10)}
              className="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="Reset chart view"
              onClick={handleResetView}
              className="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        </div>
      )}

      {/* Canvas Viewport */}
      <div
        ref={containerRef}
        className="relative w-full rounded-2xl bg-[#07070a] border border-red-500/20 overflow-hidden touch-pan-y"
        style={{height}}
        onPointerDown={(e) => {
          if (!interactive) return;
          dragState.current = {active: true, startX: e.clientX, startOffset: panOffset};
          updateHoverFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!interactive) return;
          updateHoverFromClientX(e.clientX);
          if (dragState.current.active) {
            const dx = e.clientX - dragState.current.startX;
            const candleShift = Math.round(dx / 10);
            const nextOffset = Math.min(maxOffset, Math.max(0, dragState.current.startOffset + candleShift));
            setPanOffset(nextOffset);
          }
        }}
        onPointerUp={() => {
          dragState.current.active = false;
        }}
        onPointerLeave={() => {
          dragState.current.active = false;
          setHoverIdx(null);
        }}
      >
        <canvas ref={canvasRef} className="block w-full h-full" />
        {showOverlays && (
          <div className="absolute left-2.5 top-2 flex items-center gap-3 text-[10px] font-mono-tabular pointer-events-none">
            <span className="text-amber-400">EMA 9</span>
            <span className="text-sky-400">EMA 21</span>
          </div>
        )}
      </div>
    </div>
  );
};
