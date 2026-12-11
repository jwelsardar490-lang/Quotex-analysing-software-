import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  Clock,
  Cpu,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type {
  AiProviderId,
  Candle,
  ChartAIAnalysis,
  DataSourceBadge,
  GeneratedSignal,
  MarketConnectionStatus,
  MarketDataApiMode,
  MarketQuote,
  MarketSymbol,
  TechnicalMetrics,
  Timeframe,
} from '../types/trading';
import {ApiRequestError, syncServerTimerWindow} from '../utils/api';
import {soundEngine} from '../utils/soundEngine';
import {isDerivSyntheticSymbol} from '../../shared/marketLogos';
import {AISelectorModal} from './AISelectorModal';
import {CandlestickChart} from './CandlestickChart';
import {FullScreenAnalysisExperience, type FullScreenPhase} from './FullScreenAnalysisExperience';
import {MarketDataApiSelectorModal} from './MarketDataApiSelectorModal';
import {MarketLogo} from './MarketLogo';
import {MarketSelectorModal} from './MarketSelectorModal';

interface RealChartAnalyzerViewProps {
  token: string;
  selectedSymbol: MarketSymbol;
  defaultTimeframe: Timeframe;
  marketStatus?: MarketConnectionStatus | null;
  showOverlays: boolean;
  onSelectSymbol: (sym: MarketSymbol) => void;
  onSignalCreated?: (signal: GeneratedSignal) => void;
  onFullscreenActiveChange?: (active: boolean) => void;
  onBack: () => void;
}

const TIMEFRAMES: Timeframe[] = ['1min', '5min', '15min', '30min', '1h', '4h', '1day'];
const EXPIRY_CHOICES = [
  {id: '1m', label: '1m'},
  {id: '3m', label: '3m'},
  {id: '5m', label: '5m'},
  {id: '10m', label: '10m'},
  {id: '15m', label: '15m'},
  {id: '30m', label: '30m'},
  {id: '1h', label: '1h'},
];

export const RealChartAnalyzerView: React.FC<RealChartAnalyzerViewProps> = ({
  token,
  selectedSymbol,
  defaultTimeframe,
  marketStatus,
  showOverlays,
  onSelectSymbol,
  onSignalCreated,
  onFullscreenActiveChange,
  onBack,
}) => {
  const [timeframe, setTimeframe] = useState<Timeframe>(defaultTimeframe);
  const [expiryChoice, setExpiryChoice] = useState<string>('1m');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [quote, setQuote] = useState<MarketQuote | null>(null);
  const [metrics, setMetrics] = useState<TechnicalMetrics | null>(null);
  const [dataSourceLabel, setDataSourceLabel] = useState<DataSourceBadge | null>(null);
  const [loading, setLoading] = useState(true);
  const [liveRefreshing, setLiveRefreshing] = useState(false);
  const [liveUpdatedAt, setLiveUpdatedAt] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [aiSelectorOpen, setAiSelectorOpen] = useState(false);
  const [pendingAiProvider, setPendingAiProvider] = useState<AiProviderId | null>(null);
  const [dataApiSelectorOpen, setDataApiSelectorOpen] = useState(false);

  const [aiLoading, setAiLoading] = useState(false);
  const [fullScreenPhase, setFullScreenPhase] = useState<FullScreenPhase>('idle');
  const [chartSignal, setChartSignal] = useState<GeneratedSignal | null>(null);
  const [aiAnalysis, setAiAnalysis] = useState<ChartAIAnalysis | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiErrorWarningBn, setAiErrorWarningBn] = useState<string | null>(null);

  useEffect(() => {
    onFullscreenActiveChange?.(fullScreenPhase !== 'idle');
    return () => {
      onFullscreenActiveChange?.(false);
    };
  }, [fullScreenPhase, onFullscreenActiveChange]);

  const candlesAbortRef = useRef<AbortController | null>(null);
  const liveAbortRef = useRef<AbortController | null>(null);
  const liveInFlightRef = useRef(false);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const analyzeInFlightRef = useRef(false);
  const candleSeqRef = useRef(0);

  const loadCandles = useCallback(
    async (forceFresh = false) => {
      candlesAbortRef.current?.abort();
      liveAbortRef.current?.abort();
      liveAbortRef.current = null;
      liveInFlightRef.current = false;
      setLiveRefreshing(false);

      const controller = new AbortController();
      candlesAbortRef.current = controller;

      analyzeAbortRef.current?.abort();
      analyzeAbortRef.current = null;
      analyzeInFlightRef.current = false;

      const seq = ++candleSeqRef.current;
      setLoading(true);
      setErrorMsg(null);
      setLiveUpdatedAt(null);
      setChartSignal(null);
      setAiAnalysis(null);
      setAiError(null);
      setAiErrorWarningBn(null);
      setAiLoading(false);
      setAiSelectorOpen(false);
      setDataApiSelectorOpen(false);
      setPendingAiProvider(null);
      setFullScreenPhase('idle');

      const timer = setTimeout(() => controller.abort(), 25_000);
      try {
        const res = await fetch(
          `/api/market/candles?symbol=${encodeURIComponent(selectedSymbol.symbol)}&interval=${encodeURIComponent(
            timeframe,
          )}${forceFresh ? '&live=1' : ''}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
            signal: controller.signal,
          },
        );
        const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) {
          throw new ApiRequestError(
            typeof payload.error === 'string' ? payload.error : `Unable to load OHLC data (${res.status}).`,
            res.status,
            typeof payload.warningBn === 'string' ? payload.warningBn : undefined,
          );
        }

        if (seq !== candleSeqRef.current) return;
        setCandles(Array.isArray(payload.candles) ? (payload.candles as Candle[]) : []);
        setQuote((payload.quote as MarketQuote | null) ?? null);
        setMetrics((payload.metrics as TechnicalMetrics | null) ?? null);
        setDataSourceLabel((payload.dataSourceLabel as DataSourceBadge | undefined) ?? null);
        setLiveUpdatedAt(
          typeof payload.fetchedAt === 'string' ? payload.fetchedAt : new Date().toISOString(),
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (seq === candleSeqRef.current) {
            setErrorMsg('Live feed request timed out. Please retry shortly.');
          }
          return;
        }
        if (seq !== candleSeqRef.current) return;
        setCandles([]);
        setQuote(null);
        setMetrics(null);
        setDataSourceLabel(null);
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load real market OHLC data.');
      } finally {
        clearTimeout(timer);
        if (seq === candleSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [selectedSymbol.symbol, timeframe, token],
  );

  const refreshLiveCandlesTick = useCallback(async () => {
    if (
      liveInFlightRef.current ||
      loading ||
      aiLoading ||
      fullScreenPhase !== 'idle' ||
      selectorOpen ||
      aiSelectorOpen ||
      dataApiSelectorOpen ||
      (typeof document !== 'undefined' && document.hidden)
    ) {
      return;
    }

    liveInFlightRef.current = true;
    setLiveRefreshing(true);
    liveAbortRef.current?.abort();
    const controller = new AbortController();
    liveAbortRef.current = controller;
    const seq = candleSeqRef.current;
    const timer = setTimeout(() => controller.abort(), 12_000);

    try {
      const res = await fetch(
        `/api/market/candles?symbol=${encodeURIComponent(selectedSymbol.symbol)}&interval=${encodeURIComponent(
          timeframe,
        )}&live=1`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
          signal: controller.signal,
        },
      );
      if (!res.ok) return;
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (seq !== candleSeqRef.current) return;
      const nextCandles = Array.isArray(payload.candles) ? (payload.candles as Candle[]) : [];
      if (nextCandles.length > 0) {
        setCandles(nextCandles);
        setErrorMsg(null);
      }
      if (payload.quote) {
        setQuote(payload.quote as MarketQuote);
      }
      if (payload.metrics) {
        setMetrics(payload.metrics as TechnicalMetrics);
      }
      if (typeof payload.dataSourceLabel === 'string') {
        setDataSourceLabel(payload.dataSourceLabel as DataSourceBadge);
      }
      setLiveUpdatedAt(
        typeof payload.fetchedAt === 'string' ? payload.fetchedAt : new Date().toISOString(),
      );
    } catch {
      // Preserve last valid candles/quote during transient background poll interruptions
    } finally {
      clearTimeout(timer);
      if (liveAbortRef.current === controller) {
        liveAbortRef.current = null;
      }
      liveInFlightRef.current = false;
      setLiveRefreshing(false);
    }
  }, [
    aiLoading,
    aiSelectorOpen,
    dataApiSelectorOpen,
    fullScreenPhase,
    loading,
    selectedSymbol.symbol,
    selectorOpen,
    timeframe,
    token,
  ]);

  useEffect(() => {
    void loadCandles();
    return () => {
      candlesAbortRef.current?.abort();
      liveAbortRef.current?.abort();
      analyzeAbortRef.current?.abort();
    };
  }, [loadCandles]);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      void refreshLiveCandlesTick();
    }, 8_000);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void refreshLiveCandlesTick();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshLiveCandlesTick]);

  const [chartStepIdx, setChartStepIdx] = useState(0);
  const [chartProgressVal, setChartProgressVal] = useState(8);
  const [analysisStartedAt, setAnalysisStartedAt] = useState<number | null>(null);
  const [analysisDeadlineAt, setAnalysisDeadlineAt] = useState<number | null>(null);
  const [chartStepLabel, setChartStepLabel] = useState('MARKET DATA VALIDATION');
  const [chartStepDetail, setChartStepDetail] = useState('Connecting to verified live market feed...');

  const handleAnalyzeSignal = async (
    aiProvider: AiProviderId,
    marketDataApi: MarketDataApiMode,
  ) => {
    if (analyzeInFlightRef.current || candles.length === 0) return;
    analyzeInFlightRef.current = true;
    const providerTitle =
      aiProvider === 'mix'
        ? 'GEMINI + CHATGPT MIX'
        : aiProvider === 'chatgpt'
        ? 'CHATGPT AI'
        : aiProvider === 'claude'
        ? 'CLAUDE AI'
        : aiProvider === 'groq'
        ? 'GROQ AI'
        : 'GEMINI AI';
    const dataApiLabel =
      marketDataApi === 'quantex'
        ? 'QUANTEX API'
        : marketDataApi === 'twelve_data'
        ? 'TWELVE DATA'
        : 'QUANTEX + TWELVE DATA MIX';

    analyzeAbortRef.current?.abort();
    const controller = new AbortController();
    analyzeAbortRef.current = controller;
    const timer = setTimeout(() => controller.abort(), 85_000);

    soundEngine.play('analysisStart');
    setAiLoading(true);
    const runStart = Date.now();
    let syncedStartedAt: number | null = runStart;
    let syncedDeadlineAt: number | null = runStart + 60_000;
    setAnalysisStartedAt(syncedStartedAt);
    setAnalysisDeadlineAt(syncedDeadlineAt);
    setFullScreenPhase('scanning');
    setAiError(null);
    setAiErrorWarningBn(null);
    setChartSignal(null);
    setAiAnalysis(null);
    setChartStepIdx(0);
    setChartProgressVal(8);
    setChartStepLabel('MARKET DATA VALIDATION');
    setChartStepDetail(`Validating ${dataApiLabel} (${providerTitle}) for ${selectedSymbol.symbol}...`);

    try {
      const res = await fetch('/api/market/analyze-chart-stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          symbol: selectedSymbol.symbol,
          interval: timeframe,
          expiry: expiryChoice,
          aiProvider,
          marketDataApi,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errPayload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        throw new ApiRequestError(
          typeof errPayload.error === 'string' ? errPayload.error : `Chart signal analysis failed (${res.status})`,
          res.status,
          typeof errPayload.warningBn === 'string' ? errPayload.warningBn : undefined,
        );
      }

      let finalPayload: Record<string, unknown> | null = null;
      let streamErrorMsg: string | null = null;
      let streamErrorWarningBn: string | undefined;
      let receivedStreamEvents = false;

      if (res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const {done, value} = await reader.read();
          if (value) {
            buffer += decoder.decode(value, {stream: !done});
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              try {
                const ev = JSON.parse(trimmed) as Record<string, unknown>;
                receivedStreamEvents = true;
                if (ev.type === 'progress') {
                  if (typeof ev.step === 'number') setChartStepIdx(Math.max(0, Math.min(6, ev.step - 1)));
                  if (typeof ev.progress === 'number') setChartProgressVal(ev.progress);
                  if (typeof ev.label === 'string') setChartStepLabel(ev.label);
                  if (typeof ev.detail === 'string') setChartStepDetail(ev.detail);
                  const nextWindow = syncServerTimerWindow(
                    {
                      startedAt: typeof ev.startedAt === 'number' ? ev.startedAt : undefined,
                      deadlineAt: typeof ev.deadlineAt === 'number' ? ev.deadlineAt : undefined,
                      remainingMs: typeof ev.remainingMs === 'number' ? ev.remainingMs : undefined,
                    },
                    syncedStartedAt,
                    syncedDeadlineAt,
                  );
                  syncedStartedAt = nextWindow.startedAt;
                  syncedDeadlineAt = nextWindow.deadlineAt;
                  if (nextWindow.startedAt !== null) setAnalysisStartedAt(nextWindow.startedAt);
                  if (nextWindow.deadlineAt !== null) setAnalysisDeadlineAt(nextWindow.deadlineAt);
                  if (typeof ev.dataSourceLabel === 'string') {
                    setDataSourceLabel(ev.dataSourceLabel as DataSourceBadge);
                  }
                } else if (ev.type === 'result') {
                  finalPayload = ev;
                } else if (ev.type === 'error') {
                  streamErrorMsg =
                    typeof ev.error === 'string' ? ev.error : 'Chart signal analysis failed.';
                  if (typeof ev.warningBn === 'string') streamErrorWarningBn = ev.warningBn;
                }
              } catch {
                // Ignore partial JSON chunk until complete
              }
            }
          }
          if (done) {
            const tail = buffer.trim();
            if (tail) {
              try {
                const ev = JSON.parse(tail) as Record<string, unknown>;
                receivedStreamEvents = true;
                if (ev.type === 'progress') {
                  if (typeof ev.step === 'number') setChartStepIdx(Math.max(0, Math.min(6, ev.step - 1)));
                  if (typeof ev.progress === 'number') setChartProgressVal(ev.progress);
                  if (typeof ev.label === 'string') setChartStepLabel(ev.label);
                  if (typeof ev.detail === 'string') setChartStepDetail(ev.detail);
                  const nextWindow = syncServerTimerWindow(
                    {
                      startedAt: typeof ev.startedAt === 'number' ? ev.startedAt : undefined,
                      deadlineAt: typeof ev.deadlineAt === 'number' ? ev.deadlineAt : undefined,
                      remainingMs: typeof ev.remainingMs === 'number' ? ev.remainingMs : undefined,
                    },
                    syncedStartedAt,
                    syncedDeadlineAt,
                  );
                  syncedStartedAt = nextWindow.startedAt;
                  syncedDeadlineAt = nextWindow.deadlineAt;
                  if (nextWindow.startedAt !== null) setAnalysisStartedAt(nextWindow.startedAt);
                  if (nextWindow.deadlineAt !== null) setAnalysisDeadlineAt(nextWindow.deadlineAt);
                } else if (ev.type === 'result') {
                  finalPayload = ev;
                } else if (ev.type === 'error') {
                  streamErrorMsg =
                    typeof ev.error === 'string' ? ev.error : 'Chart signal analysis failed.';
                  if (typeof ev.warningBn === 'string') streamErrorWarningBn = ev.warningBn;
                }
              } catch {
                // Ignore partial tail
              }
            }
            break;
          }
        }
      }

      if (streamErrorMsg) {
        throw new ApiRequestError(streamErrorMsg, 502, streamErrorWarningBn);
      }

      if (!finalPayload) {
        // Avoid duplicate 60s API calls if the streaming pipeline had already started and closed unexpectedly
        if (receivedStreamEvents) {
          throw new ApiRequestError(
            'Analysis stream interrupted before final confirmation. Please press Retry Analysis.',
            504,
            'সতর্কতা: বিশ্লেষণের স্ট্রিম মাঝপথে বিচ্ছিন্ন হয়েছে। অনুগ্রহ করে Retry চাপুন।',
          );
        }
        const fallbackRes = await fetch('/api/market/analyze-chart', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            symbol: selectedSymbol.symbol,
            interval: timeframe,
            expiry: expiryChoice,
            aiProvider,
            marketDataApi,
          }),
          signal: controller.signal,
        });
        const fbJson = (await fallbackRes.json().catch(() => ({}))) as Record<string, unknown>;
        if (!fallbackRes.ok) {
          throw new ApiRequestError(
            typeof fbJson.error === 'string'
              ? fbJson.error
              : `Chart signal analysis failed (${fallbackRes.status})`,
            fallbackRes.status,
            typeof fbJson.warningBn === 'string' ? fbJson.warningBn : undefined,
          );
        }
        finalPayload = fbJson;
      }

      setChartStepIdx(6);
      setChartProgressVal(100);
      setChartStepLabel('FINAL SIGNAL VALIDATION');
      setChartStepDetail('Real market OHLC and technical synthesis complete.');

      const nextAnalysis = finalPayload.analysis as ChartAIAnalysis | undefined;
      const nextSignal = finalPayload.signal as GeneratedSignal | undefined;
      const nextMetrics = finalPayload.metrics as TechnicalMetrics | undefined;
      const nextCandles = Array.isArray(finalPayload.candles)
        ? (finalPayload.candles as Candle[])
        : nextSignal?.recentCandles;

      if (!nextAnalysis || !nextSignal) {
        throw new Error('Chart analysis returned an incomplete payload.');
      }

      if (nextCandles && nextCandles.length > 0) {
        setCandles(nextCandles);
        setQuote((prev) =>
          prev
            ? {
                ...prev,
                price: nextSignal.entryPrice > 0 ? nextSignal.entryPrice : prev.price,
                datetime: nextSignal.dataTimestamp || prev.datetime,
                sourceBadge: nextSignal.dataSourceLabel,
              }
            : prev,
        );
      }
      if (nextMetrics) setMetrics(nextMetrics);
      if (typeof finalPayload.dataSourceLabel === 'string') {
        setDataSourceLabel(finalPayload.dataSourceLabel as DataSourceBadge);
      }
      setAiAnalysis(nextAnalysis);
      setChartSignal(nextSignal);
      if ((nextSignal.direction === 'CALL' || nextSignal.direction === 'PUT') && nextSignal.entryPrice > 0) {
        onSignalCreated?.(nextSignal);
      }
      soundEngine.play('scanComplete');
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setFullScreenPhase('result');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (analyzeInFlightRef.current) {
          setAiError('Chart signal analysis timed out before completing the 60-second window. Please retry.');
          setAiErrorWarningBn(
            'সতর্কতা: ৬০ সেকেন্ডের মধ্যে চার্ট বিশ্লেষণ সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
          );
          setAnalysisStartedAt(null);
          setAnalysisDeadlineAt(null);
          setFullScreenPhase('error');
        }
        return;
      }
      soundEngine.play('keyError');
      if (err instanceof ApiRequestError) {
        setAiError(err.message);
        setAiErrorWarningBn(err.warningBn || null);
      } else {
        setAiError(err instanceof Error ? err.message : 'Chart signal analysis failed.');
        setAiErrorWarningBn(null);
      }
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setFullScreenPhase('error');
    } finally {
      clearTimeout(timer);
      analyzeAbortRef.current = null;
      analyzeInFlightRef.current = false;
      setAiLoading(false);
    }
  };

  const handleCloseFullScreen = useCallback(() => {
    analyzeInFlightRef.current = false;
    analyzeAbortRef.current?.abort();
    analyzeAbortRef.current = null;
    setAiLoading(false);
    setAnalysisStartedAt(null);
    setAnalysisDeadlineAt(null);
    setFullScreenPhase('idle');
  }, []);

  const latestClose = quote?.price ?? candles[candles.length - 1]?.close;
  const decimals = latestClose !== undefined ? (latestClose < 10 ? 5 : latestClose < 500 ? 3 : 2) : 5;

  return (
    <div className="space-y-4">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            soundEngine.play('click');
            onBack();
          }}
          className="h-10 px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Dashboard</span>
        </button>
        <span className="font-display text-base sm:text-lg font-bold tracking-wider text-white truncate text-center">
          REAL CHART ANALYZER
        </span>
        <button
          type="button"
          aria-label="Refresh real market chart"
          onClick={() => {
            soundEngine.play('click');
            void loadCandles(true);
          }}
          className="w-10 h-10 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-200 shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading || liveRefreshing ? 'animate-spin text-red-400' : ''}`} />
        </button>
      </div>

      {/* Pair Selector + Live Price Header */}
      <div className="ra-glass rounded-3xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <button
            type="button"
            onClick={() => {
              soundEngine.play('popupOpen');
              setSelectorOpen(true);
            }}
            className="h-11 px-3.5 rounded-xl bg-black/60 hover:bg-black/80 border border-red-500/35 flex items-center gap-2.5 cursor-pointer"
          >
            <MarketLogo symbol={selectedSymbol.symbol} size="sm" />
            <span className="font-mono-tabular text-sm font-bold text-white">{selectedSymbol.symbol}</span>
            <ChevronDown className="w-4 h-4 text-red-400" />
          </button>

          <div className="text-right font-mono-tabular">
            {latestClose !== undefined ? (
              <>
                <div className="text-xl font-bold text-white leading-none">
                  {latestClose.toFixed(decimals)}
                </div>
                <div className="text-[11px] mt-1 flex items-center justify-end gap-1.5 flex-wrap">
                  {quote && (
                    <span className={quote.percentChange >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                      {quote.percentChange >= 0 ? '+' : ''}
                      {quote.percentChange.toFixed(2)}%
                    </span>
                  )}
                  {dataSourceLabel && (
                    <span
                      className={`font-semibold ${
                        dataSourceLabel === 'QUANTEX LIVE'
                          ? 'text-emerald-400'
                          : dataSourceLabel === 'BINANCE SPOT'
                          ? 'text-sky-400'
                          : dataSourceLabel === 'DERIV SYNTHETIC 24/7'
                          ? 'text-cyan-300'
                          : dataSourceLabel === 'TWELVE DATA' ||
                            dataSourceLabel === 'TWELVE DATA FALLBACK'
                          ? 'text-amber-300'
                          : dataSourceLabel === 'QUANTEX + TWELVE DATA MIX'
                          ? 'text-rose-300'
                          : 'text-red-400'
                      }`}
                    >
                      {dataSourceLabel}
                    </span>
                  )}
                  {liveUpdatedAt && (
                    <span className="text-zinc-400">
                      · LIVE {new Date(liveUpdatedAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>
              </>
            ) : (
              <span className="text-xs text-zinc-400">Awaiting Live Feed</span>
            )}
          </div>
        </div>

        {/* Timeframe Selector */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => {
                soundEngine.play('click');
                setTimeframe(tf);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono-tabular font-semibold whitespace-nowrap shrink-0 min-h-[36px] cursor-pointer ${
                timeframe === tf
                  ? 'bg-red-600 text-white shadow-[0_0_14px_rgba(220,38,38,0.45)]'
                  : 'bg-white/5 text-zinc-400 hover:text-white'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        {/* Independent Trade Expiry Selector */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          <span className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 shrink-0 pr-1">
            Expiry
          </span>
          {EXPIRY_CHOICES.map((exp) => (
            <button
              key={exp.id}
              type="button"
              onClick={() => {
                soundEngine.play('click');
                setExpiryChoice(exp.id);
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-mono-tabular font-semibold whitespace-nowrap shrink-0 min-h-[32px] cursor-pointer ${
                expiryChoice === exp.id
                  ? 'bg-red-600/90 text-white border border-red-400/60 shadow-[0_0_12px_rgba(220,38,38,0.4)]'
                  : 'bg-white/[0.04] text-zinc-400 hover:text-white border border-white/10'
              }`}
            >
              {exp.label}
            </button>
          ))}
        </div>

        {/* Interactive Candlestick Viewport */}
        {loading ? (
          <div className="h-[290px] rounded-2xl bg-black/60 border border-white/5 flex flex-col items-center justify-center gap-2">
            <span className="w-7 h-7 border-2 border-red-500/30 border-t-red-500 rounded-full animate-spin" />
            <span className="text-xs text-zinc-400">Loading real OHLC candles...</span>
          </div>
        ) : errorMsg ? (
          <div className="h-[240px] rounded-2xl bg-red-950/25 border border-red-500/30 p-5 flex flex-col items-center justify-center text-center gap-3">
            <AlertTriangle className="w-7 h-7 text-red-400" />
            <p className="text-sm text-zinc-200 max-w-sm">{errorMsg}</p>
            <button
              type="button"
              onClick={() => void loadCandles()}
              className="ra-btn-3d-red px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer"
            >
              Retry Connection
            </button>
          </div>
        ) : (
          <CandlestickChart
            candles={candles}
            symbol={selectedSymbol.symbol}
            height={290}
            metrics={metrics}
            showOverlays={showOverlays}
            interactive
          />
        )}
      </div>

      {/* Live Technical Metrics Strip */}
      {metrics && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="ra-glass-subtle rounded-2xl p-3">
            <span className="text-[11px] text-zinc-400 block">Structure / Higher TF</span>
            <span className="font-mono-tabular text-xs font-bold text-white block truncate">
              {metrics.marketStructure.lastEvent}
            </span>
            <span className="font-mono-tabular text-[10px] text-zinc-400">
              HTF: {metrics.higherTimeframeTrend}
            </span>
          </div>
          <div className="ra-glass-subtle rounded-2xl p-3">
            <span className="text-[11px] text-zinc-400 block">RSI (14) / Stoch</span>
            <span
              className={`font-mono-tabular text-sm font-bold block ${
                metrics.rsi14 > 70 ? 'text-red-400' : metrics.rsi14 < 30 ? 'text-emerald-400' : 'text-white'
              }`}
            >
              {metrics.rsi14} · {metrics.stochasticK}
            </span>
            <span className="font-mono-tabular text-[10px] text-zinc-400">
              MACD: {metrics.macdHistogram >= 0 ? '+' : ''}
              {metrics.macdHistogram.toFixed(5)}
            </span>
          </div>
          <div className="ra-glass-subtle rounded-2xl p-3">
            <span className="text-[11px] text-zinc-400 block">EMA 9/21/50/200</span>
            <span className="font-mono-tabular text-xs font-semibold text-white block truncate">
              {metrics.ema9 > metrics.ema21 ? 'Bullish' : 'Bearish'} ({metrics.trendStrength})
            </span>
            <span className="font-mono-tabular text-[10px] text-zinc-400 block truncate">
              9:{metrics.ema9.toFixed(decimals)} · 21:{metrics.ema21.toFixed(decimals)}
              {metrics.ema200 !== null ? ` · 200:${metrics.ema200.toFixed(decimals)}` : ''}
            </span>
          </div>
          <div className="ra-glass-subtle rounded-2xl p-3">
            <span className="text-[11px] text-zinc-400 block">Pattern / Vol</span>
            <span className="font-mono-tabular text-xs font-semibold text-zinc-200 block truncate">
              {metrics.patterns[0] || 'Price Action Clean'}
            </span>
            <span className="font-mono-tabular text-[10px] text-zinc-400">
              {metrics.volumeAnalysis.available
                ? `${metrics.volumeAnalysis.confirmation} (${metrics.volumeAnalysis.volumeRatio}x)`
                : 'Spot OHLC Feed'}
            </span>
          </div>
          <div className="ra-glass-subtle rounded-2xl p-3">
            <span className="text-[11px] text-zinc-400 block">Support</span>
            <span className="font-mono-tabular text-sm font-semibold text-emerald-400">
              {metrics.nearestSupport.toFixed(decimals)}
            </span>
          </div>
          <div className="ra-glass-subtle rounded-2xl p-3">
            <span className="text-[11px] text-zinc-400 block">Resistance</span>
            <span className="font-mono-tabular text-sm font-semibold text-red-400">
              {metrics.nearestResistance.toFixed(decimals)}
            </span>
          </div>
        </div>
      )}

      {/* Analyze Signal Trigger (launches true full-screen experience) */}
      {candles.length > 0 && (
        <div className="ra-glass rounded-3xl p-4 space-y-2.5">
          <button
            type="button"
            disabled={aiLoading || loading}
            onClick={() => {
              soundEngine.play('popupOpen');
              setAiSelectorOpen(true);
            }}
            className="ra-btn-3d-red w-full h-12 rounded-xl font-display text-lg font-bold tracking-wider text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {aiLoading ? (
              <>
                <Cpu className="w-4 h-4 animate-spin" />
                <span>ANALYZING CHART SIGNAL...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>ANALYZE SIGNAL</span>
              </>
            )}
          </button>
          <p className="text-[11px] text-zinc-400 text-center">
            Select Gemini, ChatGPT, or Mix Consensus to launch full-screen 60-second deep OHLC chart analysis.
          </p>
        </div>
      )}

      {/* True Full-Screen Animation & Full-Screen Signal Result */}
      <FullScreenAnalysisExperience
        open={fullScreenPhase !== 'idle'}
        phase={fullScreenPhase === 'idle' ? 'scanning' : fullScreenPhase}
        symbol={selectedSymbol.symbol}
        timeframe={timeframe}
        progress={chartProgressVal}
        stepLabel={chartStepLabel}
        stepDetail={chartStepDetail}
        liveFeedBadge={dataSourceLabel}
        currentStepIndex={chartStepIdx}
        totalSteps={7}
        startedAt={analysisStartedAt}
        deadlineAt={analysisDeadlineAt}
        maxDurationSec={60}
        candles={candles}
        signal={
          chartSignal
            ? {
                ...chartSignal,
                recentCandles:
                  chartSignal.recentCandles && chartSignal.recentCandles.length > 0
                    ? chartSignal.recentCandles
                    : candles.slice(-28),
              }
            : null
        }
        errorMessage={aiError}
        errorWarningBn={aiErrorWarningBn}
        backLabel="Chart Analyzer"
        onRetry={() => {
          if (aiLoading || analyzeInFlightRef.current) return;
          analyzeAbortRef.current?.abort();
          analyzeAbortRef.current = null;
          setAiError(null);
          setAiErrorWarningBn(null);
          setAnalysisStartedAt(null);
          setAnalysisDeadlineAt(null);
          setFullScreenPhase('idle');
          setAiSelectorOpen(true);
        }}
        onClose={handleCloseFullScreen}
        extraContent={
          chartSignal && aiAnalysis ? (
            <div className="space-y-3">
              {/* Candle Close Confirmation */}
              {chartSignal.candleConfirmation && (
                <div
                  className={`rounded-2xl p-3 border flex items-center justify-between gap-2.5 text-xs ${
                    chartSignal.candleConfirmation.status === 'CONFIRMED'
                      ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-100'
                      : chartSignal.candleConfirmation.status === 'POTENTIAL'
                      ? 'bg-amber-950/35 border-amber-500/40 text-amber-100'
                      : 'bg-zinc-900/60 border-white/10 text-zinc-300'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-mono-tabular text-[11px] font-bold block">
                      {chartSignal.candleConfirmation.headline}
                    </span>
                    <span className="text-[11px] opacity-90">{chartSignal.candleConfirmation.entryTimingNote}</span>
                  </div>
                  {chartSignal.candleConfirmation.status === 'POTENTIAL' && (
                    <span className="font-mono-tabular font-bold text-amber-300 shrink-0 inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      {chartSignal.candleConfirmation.remainingSeconds}s
                    </span>
                  )}
                </div>
              )}

              {/* AI Technical Assessment + Key Levels */}
              <div className="rounded-2xl bg-black/55 border border-white/10 p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400 uppercase tracking-wider font-semibold">
                    AI &amp; Technical Chart Breakdown
                  </span>
                  <span className="font-mono-tabular text-[11px] text-emerald-300">
                    {aiAnalysis.aiProviderLabel || chartSignal.aiProviderLabel || 'AI Verified'}
                    {aiAnalysis.aiModelUsed ? ` · ${aiAnalysis.aiModelUsed}` : ''}
                  </span>
                </div>
                <p className="text-zinc-200 leading-relaxed">{aiAnalysis.summary}</p>
                {chartSignal.adaptiveConfidence && (
                  <p className="text-[11px] text-zinc-400 leading-relaxed">
                    {chartSignal.adaptiveConfidence.explanation}
                  </p>
                )}
                <div className="pt-2 border-t border-white/10 space-y-1">
                  <p className="text-zinc-300">
                    <strong className="text-zinc-400">Key Levels:</strong> {aiAnalysis.keyLevels}
                  </p>
                  <p className="text-amber-200/90">
                    <strong className="text-amber-400">Risk Note:</strong> {aiAnalysis.riskNote}
                  </p>
                </div>
              </div>

              {/* MIX Cross-Source Validation Summary (when QUANTEX + TWELVE DATA MIX was selected) */}
              {chartSignal.mixMarketComparison && (
                <div className="rounded-2xl bg-black/55 border border-red-500/30 p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono-tabular uppercase tracking-wider text-red-400 font-semibold">
                      QUANTEX + TWELVE DATA MIX VALIDATION
                    </span>
                    <span className="font-mono-tabular text-[11px] font-bold text-zinc-200">
                      {chartSignal.mixMarketComparison.agreementStatus.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono-tabular text-[11px]">
                    <div className="rounded-xl bg-white/[0.03] border border-white/10 p-2">
                      <span className="text-zinc-400 block">QUANTEX</span>
                      <strong className="text-white">
                        {chartSignal.mixMarketComparison.quantex.livePrice.toFixed(decimals)} ·{' '}
                        {chartSignal.mixMarketComparison.quantex.recentBias}
                      </strong>
                    </div>
                    <div className="rounded-xl bg-white/[0.03] border border-white/10 p-2">
                      <span className="text-zinc-400 block">TWELVE DATA</span>
                      <strong className="text-white">
                        {chartSignal.mixMarketComparison.twelveData.livePrice.toFixed(decimals)} ·{' '}
                        {chartSignal.mixMarketComparison.twelveData.recentBias}
                      </strong>
                    </div>
                  </div>
                  {chartSignal.mixMarketComparison.disagreements.length > 0 && (
                    <p className="text-[11px] text-amber-200/95 leading-relaxed">
                      {chartSignal.mixMarketComparison.disagreements.join(' ')}
                    </p>
                  )}
                </div>
              )}

              {/* Warning Banner */}
              <div className="rounded-2xl bg-red-950/35 border border-red-500/40 p-3.5 flex items-start gap-2.5 text-xs text-red-100 leading-relaxed">
                <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{chartSignal.warningBn}</span>
              </div>
            </div>
          ) : null
        }
      />

      <AISelectorModal
        open={aiSelectorOpen}
        symbol={selectedSymbol.symbol}
        timeframe={timeframe}
        contextLabel="CHART ANALYZER"
        token={token}
        openaiConfigured={marketStatus?.openaiConfigured}
        openaiStatus={marketStatus?.openai}
        onContinue={(chosenAi) => {
          setAiSelectorOpen(false);
          if (isDerivSyntheticSymbol(selectedSymbol.symbol)) {
            setPendingAiProvider(null);
            void handleAnalyzeSignal(chosenAi, 'quantex');
            return;
          }
          setPendingAiProvider(chosenAi);
          setDataApiSelectorOpen(true);
        }}
        onClose={() => setAiSelectorOpen(false)}
      />

      <MarketDataApiSelectorModal
        open={dataApiSelectorOpen}
        symbol={selectedSymbol.symbol}
        timeframe={timeframe}
        selectedAiProvider={pendingAiProvider}
        contextLabel="CHART ANALYZER"
        onBack={() => {
          setDataApiSelectorOpen(false);
          setAiSelectorOpen(true);
        }}
        onContinue={(chosenDataApi) => {
          const chosenAi = pendingAiProvider;
          setDataApiSelectorOpen(false);
          setPendingAiProvider(null);
          if (chosenAi) {
            void handleAnalyzeSignal(chosenAi, chosenDataApi);
          }
        }}
        onClose={() => {
          setDataApiSelectorOpen(false);
          setPendingAiProvider(null);
        }}
      />

      <MarketSelectorModal
        open={selectorOpen}
        token={token}
        selectedSymbol={selectedSymbol.symbol}
        onSelect={onSelectSymbol}
        onClose={() => setSelectorOpen(false)}
      />
    </div>
  );
};
