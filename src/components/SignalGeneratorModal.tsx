import React, {useEffect, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Crosshair,
  Layers,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import type {
  AiProviderId,
  GeneratedSignal,
  MarketConnectionStatus,
  MarketDataApiMode,
  MarketSymbol,
  Timeframe,
} from '../types/trading';
import {apiRequest, ApiRequestError, syncServerTimerWindow} from '../utils/api';
import {soundEngine} from '../utils/soundEngine';
import {isDerivSyntheticSymbol} from '../../shared/marketLogos';
import {AISelectorModal} from './AISelectorModal';
import {CandlestickChart} from './CandlestickChart';
import {CinematicSignalCard} from './CinematicSignalCard';
import {FullScreenAnalysisExperience, type FullScreenPhase} from './FullScreenAnalysisExperience';
import {MarketDataApiSelectorModal} from './MarketDataApiSelectorModal';
import {MarketLogo} from './MarketLogo';
import {MarketSelectorModal} from './MarketSelectorModal';

interface SignalGeneratorModalProps {
  open: boolean;
  token: string;
  selectedSymbol: MarketSymbol;
  defaultTimeframe: Timeframe;
  marketStatus?: MarketConnectionStatus | null;
  onSelectSymbol: (sym: MarketSymbol) => void;
  onSignalCreated: (signal: GeneratedSignal) => void;
  onFullscreenActiveChange?: (active: boolean) => void;
  onClose: () => void;
}

type ScanStage =
  | 'READY'
  | 'STEP1'
  | 'STEP2'
  | 'STEP3'
  | 'STEP4'
  | 'STEP5'
  | 'STEP6'
  | 'STEP7'
  | 'RESULT'
  | 'ERROR';

interface StreamProgressPayload {
  type: 'progress';
  step: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  totalSteps?: number;
  progress: number;
  stage: 'STEP1' | 'STEP2' | 'STEP3' | 'STEP4' | 'STEP5' | 'STEP6' | 'STEP7';
  label: string;
  detail: string;
  dataSourceLabel?: string;
  startedAt?: number;
  deadlineAt?: number;
  remainingMs?: number;
  releaseLocked?: boolean;
}

interface StreamResultPayload {
  type: 'result';
  signal: GeneratedSignal;
  signals: GeneratedSignal[];
}

interface StreamErrorPayload {
  type: 'error';
  error: string;
  warningBn?: string;
}

const TIMEFRAMES: Timeframe[] = ['1min', '5min', '15min', '30min', '1h', '4h'];
const EXPIRY_CHOICES = [
  {id: '1m', label: '1m'},
  {id: '3m', label: '3m'},
  {id: '5m', label: '5m'},
  {id: '10m', label: '10m'},
  {id: '15m', label: '15m'},
  {id: '30m', label: '30m'},
  {id: '1h', label: '1h'},
];
const QUICK_BATCH_PAIRS = ['EUR/USD', 'GBP/USD', 'USD/JPY', 'XAU/USD', 'BTC/USD', 'ETH/USD'];

export const SignalGeneratorModal: React.FC<SignalGeneratorModalProps> = ({
  open,
  token,
  selectedSymbol,
  defaultTimeframe,
  marketStatus,
  onSelectSymbol,
  onSignalCreated,
  onFullscreenActiveChange,
  onClose,
}) => {
  const [stage, setStage] = useState<ScanStage>('READY');
  const [timeframe, setTimeframe] = useState<Timeframe>(defaultTimeframe);
  const [expiryChoice, setExpiryChoice] = useState<string>('3m');
  const [multiMarketMode, setMultiMarketMode] = useState(false);
  const [extraPairs, setExtraPairs] = useState<string[]>([]);

  const [fullScreenPhase, setFullScreenPhase] = useState<FullScreenPhase>('idle');
  const [progress, setProgress] = useState(0);
  const [analysisStartedAt, setAnalysisStartedAt] = useState<number | null>(null);
  const [analysisDeadlineAt, setAnalysisDeadlineAt] = useState<number | null>(null);
  const [stepLabel, setStepLabel] = useState('MARKET DATA VALIDATION');
  const [stepDetail, setStepDetail] = useState('Validating live market feed & real-market pair eligibility...');
  const [liveFeedBadge, setLiveFeedBadge] = useState<string | null>(null);
  const [signals, setSignals] = useState<GeneratedSignal[]>([]);
  const [activeResultIdx, setActiveResultIdx] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorWarningBn, setErrorWarningBn] = useState<string | null>(null);
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [aiSelectorOpen, setAiSelectorOpen] = useState(false);
  const [pendingAiProvider, setPendingAiProvider] = useState<AiProviderId | null>(null);
  const [dataApiSelectorOpen, setDataApiSelectorOpen] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  const cancelledRef = useRef(false);
  const runningRef = useRef(false);
  const confirmingRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const selectedDataApiRef = useRef<MarketDataApiMode | null>(null);

  useEffect(() => {
    onFullscreenActiveChange?.(open && fullScreenPhase !== 'idle');
    return () => {
      onFullscreenActiveChange?.(false);
    };
  }, [open, fullScreenPhase, onFullscreenActiveChange]);

  useEffect(() => {
    if (open) {
      setStage('READY');
      setTimeframe(defaultTimeframe);
      setProgress(0);
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setStepLabel('MARKET DATA VALIDATION');
      setStepDetail('Validating live market feed & real-market pair eligibility...');
      setLiveFeedBadge(null);
      setSignals([]);
      setActiveResultIdx(0);
      setErrorMessage(null);
      setErrorWarningBn(null);
      setDetailsExpanded(false);
      setAiSelectorOpen(false);
      setDataApiSelectorOpen(false);
      setPendingAiProvider(null);
      selectedDataApiRef.current = null;
      setFullScreenPhase('idle');
      cancelledRef.current = false;
      runningRef.current = false;
    } else {
      cancelledRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      runningRef.current = false;
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setAiSelectorOpen(false);
      setDataApiSelectorOpen(false);
      setPendingAiProvider(null);
      selectedDataApiRef.current = null;
      setFullScreenPhase('idle');
    }
    return () => {
      cancelledRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, [open, defaultTimeframe]);

  const toggleExtraPair = (sym: string) => {
    if (sym === selectedSymbol.symbol) return;
    soundEngine.play('click');
    setExtraPairs((prev) =>
      prev.includes(sym) ? prev.filter((p) => p !== sym) : prev.length < 3 ? [...prev, sym] : prev,
    );
  };

  const runSignalSequence = async (
    aiProvider: AiProviderId,
    marketDataApi: MarketDataApiMode,
  ) => {
    if (runningRef.current) return;
    runningRef.current = true;
    selectedDataApiRef.current = marketDataApi;
    soundEngine.play('analysisStart');
    cancelledRef.current = false;
    setErrorMessage(null);
    setErrorWarningBn(null);
    setLiveFeedBadge(null);
    setSignals([]);
    setActiveResultIdx(0);
    setDetailsExpanded(false);
    const runStart = Date.now();
    let syncedStartedAt: number | null = runStart;
    let syncedDeadlineAt: number | null = runStart + 60_000;
    setAnalysisStartedAt(syncedStartedAt);
    setAnalysisDeadlineAt(syncedDeadlineAt);
    setFullScreenPhase('scanning');

    const syncProgressTiming = (ev: StreamProgressPayload) => {
      if (cancelledRef.current) return;
      setStage(ev.stage);
      setProgress(ev.progress);
      setStepLabel(ev.label);
      setStepDetail(ev.detail);
      if (ev.dataSourceLabel) setLiveFeedBadge(ev.dataSourceLabel);
      const nextWindow = syncServerTimerWindow(ev, syncedStartedAt, syncedDeadlineAt);
      syncedStartedAt = nextWindow.startedAt;
      syncedDeadlineAt = nextWindow.deadlineAt;
      if (nextWindow.startedAt !== null) setAnalysisStartedAt(nextWindow.startedAt);
      if (nextWindow.deadlineAt !== null) setAnalysisDeadlineAt(nextWindow.deadlineAt);
    };

    const activePairSymbol = selectedSymbol.symbol;
    if (!activePairSymbol) {
      runningRef.current = false;
      setErrorMessage('Please select a verified Real Market pair first.');
      setFullScreenPhase('error');
      return;
    }

    const targetSymbols = multiMarketMode
      ? Array.from(new Set([activePairSymbol, ...extraPairs])).slice(0, 4)
      : [activePairSymbol];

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
    setStage('STEP1');
    setProgress(8);
    setStepLabel('MARKET DATA VALIDATION');
    setStepDetail(`Checking ${activePairSymbol} (${dataApiLabel} · ${providerTitle})...`);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const totalTimeoutMs = 75_000;
    const clientTimer = setTimeout(() => controller.abort(), totalTimeoutMs);

    try {
      const response = await fetch('/api/signals/generate-stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          symbol: activePairSymbol,
          symbols: targetSymbols,
          marketType: 'REAL',
          timeframe,
          expiry: expiryChoice,
          aiProvider,
          marketDataApi,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const contentType = response.headers.get('content-type') || '';
        const errPayload = contentType.includes('application/json')
          ? ((await response.json().catch(() => ({}))) as Record<string, unknown>)
          : {error: await response.text().catch(() => '')};
        throw new ApiRequestError(
          typeof errPayload.error === 'string' ? errPayload.error : `Market scan failed (${response.status})`,
          response.status,
          typeof errPayload.warningBn === 'string' ? errPayload.warningBn : undefined,
        );
      }

      let finalPayload: StreamResultPayload | null = null;
      let streamError: StreamErrorPayload | null = null;
      let receivedStreamEvents = false;

      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const {done, value} = await reader.read();
          if (cancelledRef.current) {
            await reader.cancel().catch(() => {});
            break;
          }
          if (value) {
            buffer += decoder.decode(value, {stream: !done});
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              try {
                const parsed = JSON.parse(trimmed) as
                  | StreamProgressPayload
                  | StreamResultPayload
                  | StreamErrorPayload;
                receivedStreamEvents = true;
                if (parsed.type === 'progress') {
                  syncProgressTiming(parsed);
                } else if (parsed.type === 'result') {
                  finalPayload = parsed;
                } else if (parsed.type === 'error') {
                  streamError = parsed;
                }
              } catch {
                // Ignore partial JSON chunk
              }
            }
          }
          if (done) {
            const tail = buffer.trim();
            if (tail) {
              try {
                const parsed = JSON.parse(tail) as
                  | StreamProgressPayload
                  | StreamResultPayload
                  | StreamErrorPayload;
                receivedStreamEvents = true;
                if (parsed.type === 'progress') syncProgressTiming(parsed);
                else if (parsed.type === 'result') finalPayload = parsed;
                else if (parsed.type === 'error') streamError = parsed;
              } catch {
                // Ignore incomplete tail
              }
            }
            break;
          }
        }
      }

      if (streamError) {
        throw new ApiRequestError(streamError.error, 502, streamError.warningBn);
      }

      if (!finalPayload && !cancelledRef.current) {
        if (receivedStreamEvents) {
          throw new ApiRequestError(
            'Analysis stream interrupted before final confirmation. Please press Retry Analysis.',
            504,
            'সতর্কতা: বিশ্লেষণের স্ট্রিম মাঝপথে বিচ্ছিন্ন হয়েছে। অনুগ্রহ করে Retry চাপুন।',
          );
        }
        const jsonRes = await apiRequest<{signal: GeneratedSignal; signals?: GeneratedSignal[]}>(
          '/api/signals/generate',
          {
            method: 'POST',
            token,
            timeoutMs: totalTimeoutMs,
            body: {
              symbol: activePairSymbol,
              symbols: targetSymbols,
              marketType: 'REAL',
              timeframe,
              expiry: expiryChoice,
              aiProvider,
              marketDataApi,
            },
          },
        );
        finalPayload = {
          type: 'result',
          signal: jsonRes.signal,
          signals: jsonRes.signals || [jsonRes.signal],
        };
      }

      if (cancelledRef.current) return;

      const list =
        finalPayload && Array.isArray(finalPayload.signals) && finalPayload.signals.length > 0
          ? finalPayload.signals
          : finalPayload?.signal
          ? [finalPayload.signal]
          : [];

      if (list.length === 0 || !list[0]?.direction) {
        throw new Error('Market analysis returned without a complete signal card. Please retry.');
      }

      if (list.every((s) => s.dataSource === 'UNAVAILABLE')) {
        throw new ApiRequestError(
          list[0]?.reasons?.[0] ||
            `Selected ${dataApiLabel} returned unavailable or invalid market data.`,
          503,
          list[0]?.warningBn,
        );
      }

      setProgress(100);
      setStage('STEP7');
      soundEngine.play('scanComplete');
      setSignals(list);
      setActiveResultIdx(0);
      list.forEach((sig) => {
        onSignalCreated(sig);
      });
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setFullScreenPhase('result');
    } catch (err) {
      if (cancelledRef.current) return;
      soundEngine.play('keyError');
      if (err instanceof DOMException && err.name === 'AbortError') {
        setErrorMessage('Market scan timed out before completing the 60-second analysis window. Please try again.');
        setErrorWarningBn(
          'সতর্কতা: ৬০ সেকেন্ডের মধ্যে মার্কেট ডেটা ও বিশ্লেষণ সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
        );
      } else if (err instanceof ApiRequestError) {
        setErrorMessage(err.message);
        setErrorWarningBn(
          err.warningBn ||
            'সতর্কতা: লাইভ মার্কেট ডেটা যাচাই করা সম্ভব হয়নি। তাই কোনো অনুমানভিত্তিক সিগন্যাল দেওয়া হয়নি।',
        );
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Unable to complete real-market analysis.');
        setErrorWarningBn(
          'সতর্কতা: লাইভ মার্কেট বিশ্লেষণে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।',
        );
      }
      setAnalysisStartedAt(null);
      setAnalysisDeadlineAt(null);
      setFullScreenPhase('error');
    } finally {
      clearTimeout(clientTimer);
      abortControllerRef.current = null;
      runningRef.current = false;
    }
  };

  const signal = signals[activeResultIdx] || null;

  const confirmSignalClose = async (target: GeneratedSignal) => {
    if (confirmingRef.current || cancelledRef.current) return;
    confirmingRef.current = true;
    try {
      const res = await apiRequest<{signal: GeneratedSignal}>('/api/signals/confirm-close', {
        method: 'POST',
        token,
        body: {
          signalId: target.id,
          symbol: target.symbol,
          marketType: 'REAL',
          timeframe: target.timeframe,
          expiry: expiryChoice,
          aiProvider: target.aiProvider || undefined,
          marketDataApi: target.marketDataApi || selectedDataApiRef.current || undefined,
        },
      });
      if (!cancelledRef.current && res.signal) {
        soundEngine.playSignalResult(res.signal.direction, `${res.signal.id}-confirmed`);
        setSignals((prev) => prev.map((s) => (s.id === target.id ? res.signal : s)));
        onSignalCreated(res.signal);
      }
    } catch {
      // Keep current signal cleanly if network hiccups
    } finally {
      confirmingRef.current = false;
    }
  };

  useEffect(() => {
    if (fullScreenPhase !== 'result' || !signal?.candleConfirmation) {
      return;
    }
    const cc = signal.candleConfirmation;
    if (cc.status !== 'POTENTIAL') {
      return;
    }
    const closeMs = Date.parse(cc.candleCloseAt);
    if (!Number.isFinite(closeMs)) return;
    let timer: number | null = null;
    const update = () => {
      const rem = Math.max(0, Math.ceil((closeMs - Date.now()) / 1000));
      if (rem === 0 && !confirmingRef.current) {
        if (timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
        void confirmSignalClose(signal);
      }
    };
    update();
    if (Date.now() < closeMs) {
      timer = window.setInterval(update, 1000);
    }
    return () => {
      if (timer !== null) window.clearInterval(timer);
    };
  }, [fullScreenPhase, signal?.id, signal?.candleConfirmation?.status, signal?.candleConfirmation?.candleCloseAt]);

  return (
    <>
      <AnimatePresence>
        {open && fullScreenPhase === 'idle' && (
          <motion.div
            initial={{opacity: 0}}
            animate={{opacity: 1}}
            exit={{opacity: 0}}
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d0205]/64 backdrop-blur-sm p-3 sm:p-5"
          >
            <motion.div
              initial={{opacity: 0, scale: 0.94, y: 18}}
              animate={{opacity: 1, scale: 1, y: 0}}
              exit={{opacity: 0, scale: 0.94, y: 18}}
              transition={{duration: 0.22, ease: [0.16, 1, 0.3, 1]}}
              className="ra-glass w-full max-w-md rounded-3xl p-5 sm:p-6 max-h-[92dvh] overflow-y-auto relative"
            >
              {/* Top Bar */}
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <span className="text-[11px] font-mono-tabular uppercase tracking-widest text-red-400">
                    QUANTEX · BINANCE SPOT · TWELVE DATA · MULTI AI
                  </span>
                  <h2 className="font-display text-2xl font-bold tracking-wide text-white leading-none">
                    FUTURE SIGNAL GENERATOR
                  </h2>
                </div>
                <button
                  type="button"
                  aria-label="Close signal generator"
                  onClick={() => {
                    cancelledRef.current = true;
                    abortControllerRef.current?.abort();
                    soundEngine.play('popupClose');
                    onClose();
                  }}
                  className="w-10 h-10 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* READY STATE */}
              <div className="space-y-4">
                <div className="rounded-2xl bg-black/55 border border-red-500/25 p-4 space-y-3.5">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>Real-Market Pair</span>
                    <span className="text-emerald-400 font-medium">Spot Feed Only · Real Market</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      soundEngine.play('popupOpen');
                      setSelectorOpen(true);
                    }}
                    className="w-full h-13 px-4 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-red-500/35 flex items-center justify-between gap-3 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <MarketLogo symbol={selectedSymbol.symbol} size="md" />
                      <div className="min-w-0">
                        <span className="font-mono-tabular text-base font-bold text-white block leading-tight truncate">
                          {selectedSymbol.symbol}
                        </span>
                        <span className="text-[11px] text-zinc-400 truncate block">
                          {selectedSymbol.name}
                        </span>
                      </div>
                    </div>
                    <ChevronDown className="w-4 h-4 text-red-400 shrink-0" />
                  </button>

                  <div>
                    <span className="block text-xs text-zinc-400 mb-2">Candle Timeframe</span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {TIMEFRAMES.map((tf) => (
                        <button
                          key={tf}
                          type="button"
                          onClick={() => {
                            soundEngine.play('click');
                            setTimeframe(tf);
                          }}
                          className={`h-9 rounded-xl text-xs font-mono-tabular font-semibold transition-all cursor-pointer ${
                            timeframe === tf
                              ? 'bg-red-600 text-white shadow-[0_0_16px_rgba(220,38,38,0.45)]'
                              : 'bg-white/5 text-zinc-300 hover:bg-white/10'
                          }`}
                        >
                          {tf}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <span className="block text-xs text-zinc-400 mb-2">Trade Expiry Horizon</span>
                    <div className="flex flex-wrap gap-1.5">
                      {EXPIRY_CHOICES.map((exp) => (
                        <button
                          key={exp.id}
                          type="button"
                          onClick={() => {
                            soundEngine.play('click');
                            setExpiryChoice(exp.id);
                          }}
                          className={`px-2.5 h-8 rounded-lg text-[11px] font-mono-tabular font-semibold transition-all cursor-pointer ${
                            expiryChoice === exp.id
                              ? 'bg-red-600/90 text-white border border-red-400/60'
                              : 'bg-white/5 text-zinc-300 hover:bg-white/10 border border-white/5'
                          }`}
                        >
                          {exp.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Optional Separate Multi-Market Toggle */}
                  <div className="pt-2 border-t border-white/10">
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.play('click');
                        setMultiMarketMode((v) => !v);
                      }}
                      className="w-full flex items-center justify-between text-xs text-zinc-300 cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-red-400" />
                        <span>Multi-Market Separate Scan (up to 4)</span>
                      </span>
                      <span
                        className={`font-mono-tabular text-[11px] font-bold ${
                          multiMarketMode ? 'text-emerald-400' : 'text-zinc-500'
                        }`}
                      >
                        {multiMarketMode ? 'ON' : 'OFF'}
                      </span>
                    </button>

                    {multiMarketMode && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {QUICK_BATCH_PAIRS.filter((p) => p !== selectedSymbol.symbol).map((pair) => {
                          const active = extraPairs.includes(pair);
                          return (
                            <button
                              key={pair}
                              type="button"
                              onClick={() => toggleExtraPair(pair)}
                              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                                active
                                  ? 'bg-red-600/30 border border-red-500 text-white'
                                  : 'bg-white/5 border border-white/10 text-zinc-400 hover:text-white'
                              }`}
                            >
                              <MarketLogo symbol={pair} size="xs" />
                              <span>{active ? `✓ ${pair}` : pair}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                <p className="text-xs text-zinc-400 leading-relaxed px-1">
                  Uses QUANTEX LIVE, Binance Spot, Twelve Data, or Deriv Synthetic (24/7 WS), executes all 50 quantitative modules across MTF (M1–H1), Smart Money Concepts, ADX &amp; Market Structure, then validates exclusively through your selected Gemini, ChatGPT, or Mix AI engine within a 60-second deep analysis window.
                </p>

                <button
                  type="button"
                  onClick={() => {
                    soundEngine.play('popupOpen');
                    setAiSelectorOpen(true);
                  }}
                  className="ra-btn-3d-red w-full h-13 rounded-2xl font-display text-xl font-bold tracking-wider text-white flex items-center justify-center gap-2.5 cursor-pointer"
                >
                  <Crosshair className="w-5 h-5" />
                  <span>GENERATE SIGNAL</span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* True Full-Screen Animation & Full-Screen Signal Result Experience */}
      <FullScreenAnalysisExperience
        open={open && fullScreenPhase !== 'idle'}
        phase={fullScreenPhase === 'idle' ? 'scanning' : fullScreenPhase}
        symbol={selectedSymbol.symbol}
        timeframe={timeframe}
        progress={progress}
        stepLabel={stepLabel}
        stepDetail={stepDetail}
        liveFeedBadge={liveFeedBadge}
        currentStepIndex={
          stage === 'STEP1'
            ? 0
            : stage === 'STEP2'
            ? 1
            : stage === 'STEP3'
            ? 2
            : stage === 'STEP4'
            ? 3
            : stage === 'STEP5'
            ? 4
            : stage === 'STEP6'
            ? 5
            : 6
        }
        totalSteps={7}
        startedAt={analysisStartedAt}
        deadlineAt={analysisDeadlineAt}
        maxDurationSec={60}
        candles={signal?.recentCandles}
        signal={signal}
        errorMessage={errorMessage}
        errorWarningBn={errorWarningBn}
        backLabel="Future Signal Generator"
        onRetry={() => {
          setErrorMessage(null);
          setErrorWarningBn(null);
          setAnalysisStartedAt(null);
          setAnalysisDeadlineAt(null);
          setFullScreenPhase('idle');
          setAiSelectorOpen(true);
        }}
        onClose={() => {
          cancelledRef.current = true;
          abortControllerRef.current?.abort();
          setAnalysisStartedAt(null);
          setAnalysisDeadlineAt(null);
          setFullScreenPhase('idle');
          setStage('READY');
        }}
        extraContent={
          signal && (
            <div className="space-y-4">
              {/* Multi-Market Switcher Tabs if batch > 1 */}
              {signals.length > 1 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                  {signals.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        soundEngine.play('click');
                        setActiveResultIdx(idx);
                      }}
                      className={`px-3.5 py-2 rounded-xl text-xs font-mono-tabular font-bold whitespace-nowrap shrink-0 inline-flex items-center gap-2 cursor-pointer transition-all ${
                        idx === activeResultIdx
                          ? 'bg-red-600 text-white shadow-[0_0_16px_rgba(220,38,38,0.5)] border border-red-400/60'
                          : 'bg-white/5 text-zinc-300 hover:bg-white/10 border border-white/5'
                      }`}
                    >
                      <MarketLogo symbol={s.symbol} size="xs" />
                      <span>{s.symbol} · {s.direction}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Non-fatal AI status notice when selected AI engine failed auth/rate-limit/unavailable */}
              {signal.aiStatus && signal.aiStatus !== 'VERIFIED' && signal.aiStatus !== 'SKIPPED' && signal.aiMessage && (
                <div className="rounded-2xl bg-amber-950/35 border border-amber-500/40 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-100">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <span className="font-mono-tabular font-bold uppercase tracking-wider text-[10px] text-amber-300 block">
                      {signal.aiProviderLabel || 'AI ENGINE'} · {signal.aiStatus}
                    </span>
                    <span className="leading-relaxed text-zinc-200">{signal.aiMessage}</span>
                  </div>
                </div>
              )}

              {/* Technical Analysis Panel */}
              <div className="ra-glass rounded-2xl p-4 space-y-2.5 text-xs">
                <div className="flex items-center justify-between text-[11px] font-mono-tabular uppercase tracking-wider text-red-400 pb-2 border-b border-white/10">
                  <span>Technical Confluence Panel</span>
                  <span>
                    {signal.aiProviderLabel || 'GEMINI AI'} · {signal.metrics.trendStrength} Trend
                  </span>
                </div>

                {/* CALL vs PUT Strength Comparison */}
                {signal.advancedAnalysis?.directionComparison && (
                  <div className="rounded-xl bg-black/55 border border-white/5 p-2.5 space-y-1.5 font-mono-tabular">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-emerald-300 font-bold">
                        CALL {signal.advancedAnalysis.directionComparison.callStrengthPct}%
                      </span>
                      <span className="text-zinc-400 uppercase tracking-wider text-[10px]">
                        Confluence {signal.advancedAnalysis.indicators.confluenceScore}/100
                      </span>
                      <span className="text-red-300 font-bold">
                        PUT {signal.advancedAnalysis.directionComparison.putStrengthPct}%
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-zinc-900 overflow-hidden flex border border-white/10">
                      <div
                        className="h-full bg-emerald-500 transition-all"
                        style={{
                          width: `${signal.advancedAnalysis.directionComparison.callStrengthPct}%`,
                        }}
                      />
                      <div
                        className="h-full bg-red-500 transition-all"
                        style={{
                          width: `${signal.advancedAnalysis.directionComparison.putStrengthPct}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Multi-Timeframe Alignment Strip (M1, M5, M15, H1) */}
                {signal.advancedAnalysis?.mtf?.snapshots && (
                  <div className="grid grid-cols-4 gap-1.5 font-mono-tabular text-[10px]">
                    {signal.advancedAnalysis.mtf.snapshots.map((snap) => {
                      const label =
                        snap.timeframe === '1min'
                          ? 'M1'
                          : snap.timeframe === '5min'
                          ? 'M5'
                          : snap.timeframe === '15min'
                          ? 'M15'
                          : 'H1';
                      return (
                        <div
                          key={snap.timeframe}
                          className="rounded-lg bg-black/55 border border-white/5 px-2 py-1.5 text-center"
                        >
                          <span className="text-zinc-400 block">{label}</span>
                          <strong
                            className={
                              snap.trend === 'BULLISH'
                                ? 'text-emerald-400'
                                : snap.trend === 'BEARISH'
                                ? 'text-red-400'
                                : snap.trend === 'NEUTRAL'
                                ? 'text-amber-300'
                                : 'text-zinc-500'
                            }
                          >
                            {snap.trend === 'UNAVAILABLE' ? 'N/A' : snap.trend}
                          </strong>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="rounded-xl bg-black/50 border border-white/5 p-2.5 flex items-center justify-between">
                    <span className="text-zinc-400 flex items-center gap-1.5">
                      {signal.trendDirection === 'BULLISH' ? (
                        <TrendingUp className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <TrendingDown className="w-4 h-4 text-red-400" />
                      )}
                      Trend Direction
                    </span>
                    <span className="font-mono-tabular font-bold text-white">
                      {signal.trendDirection}
                    </span>
                  </div>

                  <div className="rounded-xl bg-black/50 border border-white/5 p-2.5 flex items-center justify-between">
                    <span className="text-zinc-400">Key Indicators</span>
                    <span className="font-mono-tabular text-zinc-200 text-right truncate max-w-[55%]">
                      {signal.indicatorsSummary || `RSI ${signal.metrics.rsi14}`}
                    </span>
                  </div>

                  <div className="rounded-xl bg-black/50 border border-white/5 p-2.5 flex items-center justify-between">
                    <span className="text-zinc-400">Volume Status</span>
                    <span
                      className={`font-mono-tabular font-bold ${
                        signal.metrics.volumeAnalysis.confirmation === 'CONFIRMED'
                          ? 'text-emerald-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {signal.metrics.volumeAnalysis.available
                        ? `${signal.metrics.volumeAnalysis.confirmation} (${signal.metrics.volumeAnalysis.volumeRatio}x)`
                        : 'Spot Feed (No Vol)'}
                    </span>
                  </div>

                  <div className="rounded-xl bg-black/50 border border-white/5 p-2.5 flex items-center justify-between">
                    <span className="text-zinc-400">Price Action</span>
                    <span className="text-zinc-200 text-right truncate max-w-[55%] font-medium">
                      {signal.metrics.priceActionStatus}
                    </span>
                  </div>

                  <div className="rounded-xl bg-black/50 border border-white/5 p-2.5 flex items-center justify-between">
                    <span className="text-zinc-400">S/R Zone</span>
                    <span className="text-zinc-200 text-right truncate max-w-[55%] font-medium">
                      {signal.metrics.supportResistanceStatus}
                    </span>
                  </div>

                  <div className="rounded-xl bg-black/50 border border-white/5 p-2.5 flex items-center justify-between">
                    <span className="text-zinc-400 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-zinc-400" />
                      Candle Timestamp
                    </span>
                    <span className="font-mono-tabular text-zinc-200">
                      {signal.dataTimestamp.slice(5, 16)}
                    </span>
                  </div>
                </div>
              </div>

              {/* MIX Cross-Source Validation Summary (when QUANTEX + TWELVE DATA MIX was selected) */}
              {signal.mixMarketComparison && (
                <div className="ra-glass rounded-2xl p-4 space-y-2 text-xs border border-red-500/30">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular uppercase tracking-wider">
                    <span className="text-red-400 font-semibold">QUANTEX + TWELVE DATA MIX</span>
                    <span className="text-zinc-200 font-bold">
                      {signal.mixMarketComparison.agreementStatus.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono-tabular text-[11px]">
                    <div className="rounded-xl bg-black/50 border border-white/10 p-2.5">
                      <span className="text-zinc-400 block">QUANTEX</span>
                      <strong className="text-white">
                        {signal.mixMarketComparison.quantex.livePrice} ·{' '}
                        {signal.mixMarketComparison.quantex.recentBias}
                      </strong>
                    </div>
                    <div className="rounded-xl bg-black/50 border border-white/10 p-2.5">
                      <span className="text-zinc-400 block">TWELVE DATA</span>
                      <strong className="text-white">
                        {signal.mixMarketComparison.twelveData.livePrice} ·{' '}
                        {signal.mixMarketComparison.twelveData.recentBias}
                      </strong>
                    </div>
                  </div>
                  {signal.mixMarketComparison.disagreements.length > 0 && (
                    <p className="text-[11px] text-amber-200/95 leading-relaxed">
                      {signal.mixMarketComparison.disagreements.join(' ')}
                    </p>
                  )}
                </div>
              )}

              {/* Technical Evidence & Reasons */}
              {signal.reasons.length > 0 && (
                <div className="ra-glass rounded-2xl p-4 space-y-2.5">
                  <span className="text-[11px] font-mono-tabular uppercase tracking-wider text-red-400 block font-semibold">
                    Technical Evidence &amp; Reasons
                  </span>
                  <div className="space-y-2">
                    {signal.reasons.slice(0, 4).map((r, i) => (
                      <div
                        key={i}
                        className="rounded-xl bg-black/60 border border-white/10 p-3 flex items-start gap-2.5 text-xs text-zinc-200"
                      >
                        <span className="w-5 h-5 rounded-lg bg-red-600/20 border border-red-500/40 flex items-center justify-center text-red-400 font-bold shrink-0 mt-0.5">
                          ✓
                        </span>
                        <span className="leading-relaxed">{r}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Adaptive Confidence Engine Context */}
              {signal.adaptiveConfidence && (
                <div className="ra-glass rounded-2xl p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between text-[11px] font-mono-tabular uppercase tracking-wider text-red-400 pb-1.5 border-b border-white/10">
                    <span>Adaptive Confidence Engine</span>
                    <span>{signal.adaptiveConfidence.session} SESSION</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 font-mono-tabular text-[11px]">
                    <div className="rounded-xl bg-black/50 border border-white/5 p-2.5">
                      <span className="text-zinc-400 block">Active Strategy</span>
                      <strong className="text-white">{signal.adaptiveConfidence.selectedStrategyLabel}</strong>
                    </div>
                    <div className="rounded-xl bg-black/50 border border-white/5 p-2.5">
                      <span className="text-zinc-400 block">Out-of-Sample History</span>
                      <strong
                        className={
                          signal.adaptiveConfidence.insufficientSample ? 'text-amber-300' : 'text-emerald-300'
                        }
                      >
                        {signal.adaptiveConfidence.historicalWinRate !== null
                          ? `${signal.adaptiveConfidence.historicalWinRate}% (${signal.adaptiveConfidence.sampleCount} trades)`
                          : `0/${signal.adaptiveConfidence.minSampleRequired} samples`}
                      </strong>
                    </div>
                  </div>
                  <p className="text-[11px] text-zinc-300 leading-relaxed">
                    {signal.adaptiveConfidence.explanation}
                  </p>
                </div>
              )}

              {/* Market Condition Advisory + Warnings */}
              <div
                className={`rounded-2xl p-4 border flex items-start gap-3 text-xs leading-relaxed ${
                  signal.poorMarketCondition
                    ? 'bg-gradient-to-r from-red-950/60 to-black border-red-500/50 text-red-100 shadow-[0_0_20px_rgba(239,68,68,0.15)]'
                    : 'bg-gradient-to-r from-amber-950/50 to-black border-amber-500/40 text-amber-100'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 border ${
                    signal.poorMarketCondition
                      ? 'bg-red-600/30 border-red-500/50 text-red-300'
                      : 'bg-amber-500/30 border-amber-500/50 text-amber-300'
                  }`}
                >
                  <ShieldAlert className="w-4 h-4" />
                </div>
                <div>
                  <span className="font-bold block mb-0.5">Market Condition Advisory</span>
                  <span className="font-medium text-zinc-200">{signal.warningBn}</span>
                </div>
              </div>

              {signal.warnings && signal.warnings.length > 0 && (
                <div className="space-y-1.5">
                  {signal.warnings.map((w, idx) => (
                    <div
                      key={`${w.code}-${idx}`}
                      className={`rounded-xl px-3.5 py-2.5 border text-xs flex items-start gap-2.5 ${
                        w.severity === 'HIGH'
                          ? 'bg-red-950/35 border-red-500/40 text-red-100'
                          : w.severity === 'MEDIUM'
                          ? 'bg-amber-950/30 border-amber-500/35 text-amber-100'
                          : 'bg-white/[0.04] border-white/10 text-zinc-300'
                      }`}
                    >
                      <AlertTriangle
                        className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                          w.severity === 'HIGH'
                            ? 'text-red-400'
                            : w.severity === 'MEDIUM'
                            ? 'text-amber-400'
                            : 'text-zinc-400'
                        }`}
                      />
                      <div>
                        <strong className="block text-[11px]">{w.title}</strong>
                        <span className="text-[11px] opacity-90">{w.message}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Professional API Diagnostics & System Status */}
              <div className="ra-glass rounded-2xl p-4 space-y-3">
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.play('click');
                    setDetailsExpanded((v) => !v);
                  }}
                  className="w-full flex items-center justify-between text-xs font-semibold text-zinc-200 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2">
                    <Cpu className="w-4 h-4 text-red-400" />
                    <span>Professional API Diagnostics &amp; System Status</span>
                  </span>
                  {detailsExpanded ? (
                    <ChevronUp className="w-4 h-4 text-red-400" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-red-400" />
                  )}
                </button>

                {detailsExpanded && (
                  <div className="space-y-3 pt-2 border-t border-white/15 text-xs">
                    {signal.aiSummary && (
                      <div className="rounded-xl bg-red-950/25 border border-red-500/30 p-3 text-zinc-200 leading-relaxed">
                        <span className="text-[10px] font-mono-tabular uppercase tracking-wider text-red-400 block mb-1">
                          {signal.aiProviderLabel || 'Gemini AI'} Technical Synthesis
                          {signal.aiModelUsed ? ` · ${signal.aiModelUsed}` : ''}
                        </span>
                        {signal.aiSummary}
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono-tabular text-[11px] bg-black/60 rounded-xl p-3 border border-white/10">
                      <div>Active Provider: <strong className="text-white">{signal.dataSourceLabel}</strong></div>
                      <div>Selected AI: <strong className="text-white">{signal.aiProviderLabel || 'GEMINI AI'}</strong></div>
                      <div>
                        AI Validation:{' '}
                        <strong
                          className={
                            (signal.aiStatus || signal.geminiStatus) === 'VERIFIED'
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                          }
                        >
                          {signal.aiMessage || signal.geminiMessage}
                        </strong>
                      </div>
                      <div>
                        Candle Status:{' '}
                        <strong className="text-white">
                          {signal.isRestSnapshot
                            ? `REST Snapshot (${signal.timeframe})`
                            : `Fresh (${signal.timeframe})`}
                        </strong>
                      </div>
                      <div>Market Structure: <strong className="text-white">{signal.metrics.marketStructure.lastEvent}</strong></div>
                      <div>Volatility: <strong className="text-white">{signal.metrics.volatilityLevel} ({signal.metrics.atrPct}%)</strong></div>
                    </div>

                    {signal.advancedAnalysis && (
                      <div className="space-y-2.5 rounded-xl bg-black/55 border border-red-500/20 p-3 font-mono-tabular text-[11px]">
                        <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-red-400 border-b border-white/10 pb-1.5">
                          <span>50-Module Quant Engine ({Object.keys(signal.advancedAnalysis.moduleStatuses).length} Checks)</span>
                          <span className="text-emerald-300">
                            Data Quality {signal.advancedAnalysis.verification.dataQualityScore}/100 ({signal.advancedAnalysis.verification.dataQualityLabel})
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-zinc-300">
                          <div>ADX(14): <strong className="text-white">{signal.advancedAnalysis.indicators.adx14}</strong> (+DI {signal.advancedAnalysis.indicators.plusDi} / -DI {signal.advancedAnalysis.indicators.minusDi})</div>
                          <div>StochRSI: <strong className="text-white">K {signal.advancedAnalysis.indicators.stochRsiK} / D {signal.advancedAnalysis.indicators.stochRsiD}</strong></div>
                          <div>RSI Divergence: <strong className="text-white">{signal.advancedAnalysis.indicators.rsiDivergence}</strong> · BB Squeeze: <strong className="text-white">{signal.advancedAnalysis.indicators.bbSqueeze ? 'ACTIVE' : 'NO'}</strong></div>
                          <div>VWAP: <strong className="text-white">{signal.advancedAnalysis.indicators.vwap !== null ? `${signal.advancedAnalysis.indicators.vwap} (${signal.advancedAnalysis.indicators.vwapPosition})` : 'UNAVAILABLE (No Feed Vol)'}</strong></div>
                          <div>Order Blocks / FVG: <strong className="text-white">{signal.advancedAnalysis.smc.orderBlocks.length} OB · {signal.advancedAnalysis.smc.fairValueGaps.length} FVG</strong></div>
                          <div>Liquidity Sweep: <strong className="text-white">{signal.advancedAnalysis.smc.liquiditySweeps.detected ? signal.advancedAnalysis.smc.liquiditySweeps.side : 'NONE'}</strong></div>
                          <div>Session Liquidity: <strong className="text-white">{signal.advancedAnalysis.intelligence.sessionAnalysis.session} ({signal.advancedAnalysis.intelligence.sessionAnalysis.liquidityQuality})</strong></div>
                          <div>Noise / Chop Index: <strong className="text-white">{signal.advancedAnalysis.intelligence.noiseFilter.chopIndex} ({signal.advancedAnalysis.intelligence.noiseFilter.isNoisy ? 'CHOPPY' : 'CLEAN'})</strong></div>
                          <div>News ATR Filter: <strong className="text-white">{signal.advancedAnalysis.intelligence.newsVolatilityFilter.status} ({signal.advancedAnalysis.intelligence.newsVolatilityFilter.atrSpikeRatio}x)</strong></div>
                          <div>Expiry Suitability: <strong className="text-white">{signal.advancedAnalysis.intelligence.expirySuitability.recommendedExpiry} ({signal.advancedAnalysis.intelligence.expirySuitability.aligned ? 'ALIGNED' : 'CHECK'})</strong></div>
                        </div>

                        {signal.advancedAnalysis.verification.strategyStats.length > 0 && (
                          <div className="pt-1.5 border-t border-white/10 space-y-1">
                            <span className="text-[10px] text-zinc-400 uppercase block">
                              Real Settled Strategy Stats (False Signals: {signal.advancedAnalysis.verification.falseSignalsCount})
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {signal.advancedAnalysis.verification.strategyStats.map((st) => (
                                <span
                                  key={st.strategy}
                                  className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[10px] text-zinc-200"
                                >
                                  {st.strategy}: {st.wins}W/{st.losses}L{st.winRate !== null ? ` (${st.winRate}%)` : ''}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        <p className="text-[10px] text-zinc-400 leading-relaxed pt-1 border-t border-white/10">
                          {signal.advancedAnalysis.verification.historicalDisclaimer}
                        </p>
                      </div>
                    )}

                    {signal.recentCandles.length > 0 && (
                      <div className="pt-1">
                        <CandlestickChart
                          candles={signal.recentCandles}
                          symbol={signal.symbol}
                          height={160}
                          entryPrice={signal.entryPrice}
                          showOverlays={false}
                          interactive={false}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="grid grid-cols-2 gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.play('click');
                    setFullScreenPhase('idle');
                    setStage('READY');
                  }}
                  className="ra-btn-3d-dark h-13 rounded-2xl font-display text-base font-bold tracking-wider text-white flex items-center justify-center gap-2 cursor-pointer shadow-lg"
                >
                  <Crosshair className="w-4 h-4 text-red-400" />
                  <span>NEW SCAN</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.play('popupClose');
                    setFullScreenPhase('idle');
                    onClose();
                  }}
                  className="ra-btn-3d-red h-13 rounded-2xl font-display text-base font-bold tracking-wider text-white flex items-center justify-center gap-2 cursor-pointer shadow-lg"
                >
                  <Check className="w-4 h-4" />
                  <span>DONE</span>
                </button>
              </div>
            </div>
          )
        }
      />

      <AISelectorModal
        open={open && aiSelectorOpen}
        symbol={selectedSymbol.symbol}
        timeframe={timeframe}
        token={token}
        openaiConfigured={marketStatus?.openaiConfigured}
        openaiStatus={marketStatus?.openai}
        onClose={() => setAiSelectorOpen(false)}
        onContinue={(chosenAi) => {
          setAiSelectorOpen(false);
          if (!multiMarketMode && isDerivSyntheticSymbol(selectedSymbol.symbol)) {
            setPendingAiProvider(null);
            void runSignalSequence(chosenAi, 'quantex');
            return;
          }
          setPendingAiProvider(chosenAi);
          setDataApiSelectorOpen(true);
        }}
      />

      <MarketDataApiSelectorModal
        open={open && dataApiSelectorOpen}
        symbol={selectedSymbol.symbol}
        timeframe={timeframe}
        selectedAiProvider={pendingAiProvider}
        contextLabel="SIGNAL GENERATOR"
        onBack={() => {
          setDataApiSelectorOpen(false);
          setAiSelectorOpen(true);
        }}
        onContinue={(chosenDataApi) => {
          const chosenAi = pendingAiProvider;
          setDataApiSelectorOpen(false);
          setPendingAiProvider(null);
          if (chosenAi) {
            void runSignalSequence(chosenAi, chosenDataApi);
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
        onSelect={(sym) => {
          onSelectSymbol(sym);
        }}
        onClose={() => setSelectorOpen(false)}
      />
    </>
  );
};
