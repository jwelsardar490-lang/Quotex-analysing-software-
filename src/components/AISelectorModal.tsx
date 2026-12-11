import React, {useEffect, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {AlertTriangle, ArrowRight, CheckCircle2, Sparkles, X, Zap} from 'lucide-react';
import type {AiProviderId, MarketConnectionStatus} from '../types/trading';
import {soundEngine} from '../utils/soundEngine';

interface AISelectorModalProps {
  open: boolean;
  symbol: string;
  timeframe: string;
  contextLabel?: string;
  token?: string;
  openaiConfigured?: boolean;
  openaiStatus?: MarketConnectionStatus['openai'];
  onContinue: (provider: AiProviderId) => void;
  onClose: () => void;
}

const GeminiLogo: React.FC<{active: boolean}> = ({active}) => (
  <div
    className={`w-11 h-11 rounded-2xl flex items-center justify-center border transition-all ${
      active
        ? 'bg-gradient-to-br from-sky-500/25 via-indigo-500/20 to-red-500/25 border-red-400/70 shadow-[0_0_20px_rgba(239,68,68,0.35)]'
        : 'bg-white/[0.05] border-white/15'
    }`}
  >
    <svg viewBox="0 0 32 32" className="w-6 h-6" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="raGeminiGrad" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#60A5FA" />
          <stop offset="50%" stopColor="#A78BFA" />
          <stop offset="100%" stopColor="#FB7185" />
        </linearGradient>
      </defs>
      <path
        d="M16 3C16.7 10.2 21.8 15.3 29 16C21.8 16.7 16.7 21.8 16 29C15.3 21.8 10.2 16.7 3 16C10.2 15.3 15.3 10.2 16 3Z"
        fill="url(#raGeminiGrad)"
      />
    </svg>
  </div>
);

const ChatGptLogo: React.FC<{active: boolean}> = ({active}) => (
  <div
    className={`w-11 h-11 rounded-2xl flex items-center justify-center border transition-all ${
      active
        ? 'bg-gradient-to-br from-emerald-500/25 via-teal-500/20 to-red-500/25 border-red-400/70 shadow-[0_0_20px_rgba(239,68,68,0.35)]'
        : 'bg-white/[0.05] border-white/15'
    }`}
  >
    <svg viewBox="0 0 24 24" className="w-5 h-5 text-emerald-300" fill="none" aria-hidden="true">
      <path
        d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z"
        fill="currentColor"
      />
    </svg>
  </div>
);




const MixLogo: React.FC<{active: boolean}> = ({active}) => (
  <div
    className={`w-11 h-11 rounded-2xl flex items-center justify-center border transition-all ${
      active
        ? 'bg-gradient-to-br from-red-600/35 via-rose-600/30 to-amber-500/35 border-red-400 shadow-[0_0_24px_rgba(239,68,68,0.5)]'
        : 'bg-red-950/40 border-red-500/30'
    }`}
  >
    <Zap className={`w-6 h-6 ${active ? 'text-red-300 animate-pulse' : 'text-red-400'}`} />
  </div>
);

export const AISelectorModal: React.FC<AISelectorModalProps> = ({
  open,
  symbol,
  timeframe,
  contextLabel = '50-MODULE QUANT',
  token,
  openaiConfigured,
  openaiStatus,
  onContinue,
  onClose,
}) => {
  // Strictly null every time the popup opens so no choice is remembered or preselected
  const [selectedAi, setSelectedAi] = useState<AiProviderId | null>(null);
  const [liveOpenaiStatus, setLiveOpenaiStatus] = useState<MarketConnectionStatus['openai'] | undefined>(
    openaiStatus,
  );
  const [liveGeminiStatus, setLiveGeminiStatus] = useState<{
    configured: boolean;
    connected: boolean;
    status: string;
  } | null>(null);

  useEffect(() => {
    setLiveOpenaiStatus(openaiStatus);
  }, [openaiStatus]);

  useEffect(() => {
    if (!open) return;
    setSelectedAi(null);
    if (!token) return;
    let cancelled = false;
    const controller = new AbortController();
    fetch('/api/ai/status?refresh=1', {
      headers: {Authorization: `Bearer ${token}`},
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            gemini?: {configured: boolean; connected: boolean; status: string};
            openai?: MarketConnectionStatus['openai'];
          } | null,
        ) => {
          if (cancelled || !data) return;
          if (data.openai) setLiveOpenaiStatus(data.openai);
          if (data.gemini) setLiveGeminiStatus(data.gemini);
        },
      )
      .catch(() => {
        // Non-blocking background connectivity check
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, token]);

  const effectiveOpenai = liveOpenaiStatus ?? openaiStatus;
  const effectiveOpenaiConfigured = effectiveOpenai?.configured ?? openaiConfigured;
  const openaiUnavailable = Boolean(
    effectiveOpenai ? !effectiveOpenai.connected : effectiveOpenaiConfigured === false,
  );
  const geminiUnavailable = Boolean(liveGeminiStatus && !liveGeminiStatus.connected);
  const openaiIssueBadge = !effectiveOpenai
    ? effectiveOpenaiConfigured === false
      ? 'NO KEY'
      : 'OPENAI'
    : effectiveOpenai.connected
    ? 'OPENAI READY'
    : effectiveOpenai.status === 'KEY_MISSING'
    ? 'NO KEY'
    : effectiveOpenai.status === 'AUTH_ERROR'
    ? 'AUTH ERROR'
    : effectiveOpenai.status === 'RATE_LIMITED'
    ? 'RATE LIMITED'
    : 'UNAVAILABLE';
  const showOpenaiWarning = Boolean(
    openaiUnavailable && (selectedAi === 'chatgpt' || selectedAi === 'mix'),
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{opacity: 0}}
          animate={{opacity: 1}}
          exit={{opacity: 0}}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/84 backdrop-blur-md p-3.5 sm:p-5 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ai-selector-title"
        >
          <motion.div
            initial={{opacity: 0, scale: 0.94, y: 16}}
            animate={{opacity: 1, scale: 1, y: 0}}
            exit={{opacity: 0, scale: 0.94, y: 16}}
            transition={{duration: 0.22, ease: [0.16, 1, 0.3, 1]}}
            className="ra-glass w-full max-w-2xl rounded-3xl p-5 sm:p-6 relative overflow-hidden space-y-4 my-auto max-h-[92vh] overflow-y-auto"
          >
            {/* Distinct red neon ambient glow */}
            <div className="pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 w-80 h-44 rounded-full bg-red-600/25 blur-3xl" />

            {/* Header */}
            <div className="relative z-10 flex items-start justify-between gap-3">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[10px] font-mono-tabular uppercase tracking-widest text-red-400">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {symbol} · {timeframe} · {contextLabel}
                  </span>
                </div>
                <h3
                  id="ai-selector-title"
                  className="font-display text-2xl sm:text-3xl font-extrabold tracking-wide text-white leading-tight mt-0.5"
                >
                  SELECT AI ENGINE
                </h3>
                <p className="text-xs text-zinc-300 mt-1">
                  Choose which AI engine performs this live market analysis before signal reveal.
                </p>
              </div>
              <button
                type="button"
                aria-label="Cancel AI selection"
                onClick={() => {
                  soundEngine.play('popupClose');
                  onClose();
                }}
                className="w-9 h-9 rounded-full bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Four AI Option Cards Grid */}
            <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* GEMINI AI CARD */}
              <button
                type="button"
                aria-pressed={selectedAi === 'gemini'}
                onClick={() => {
                  soundEngine.play('click');
                  setSelectedAi('gemini');
                }}
                className={`ra-card-interactive text-left rounded-2xl p-3.5 border transition-all cursor-pointer relative overflow-hidden flex flex-col justify-between ${
                  selectedAi === 'gemini'
                    ? 'bg-gradient-to-b from-red-950/75 via-[#2e0610]/85 to-[#180309]/95 border-red-400 shadow-[0_0_26px_rgba(255,30,65,0.34)]'
                    : 'bg-black/45 hover:bg-red-950/30 border-red-500/25'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <GeminiLogo active={selectedAi === 'gemini'} />
                  {selectedAi === 'gemini' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-red-600/30 border border-red-400/60 text-[9px] font-mono-tabular font-bold text-red-200">
                      <CheckCircle2 className="w-3 h-3 text-red-300" />
                      SELECTED
                    </span>
                  ) : (
                    <span
                      className={`text-[9px] font-mono-tabular uppercase tracking-wider ${
                        geminiUnavailable
                          ? 'text-amber-400 font-semibold'
                          : liveGeminiStatus?.connected
                          ? 'text-emerald-400 font-semibold'
                          : 'text-zinc-500'
                      }`}
                    >
                      {geminiUnavailable ? 'NO KEY' : liveGeminiStatus?.connected ? 'GOOGLE · AUTO FAILOVER (9 MODELS)' : 'GOOGLE · READY'}
                    </span>
                  )}
                </div>

                <div className="mt-3 space-y-1">
                  <div className="font-display text-base font-bold tracking-wider text-white">
                    GEMINI AI
                  </div>
                  <p className="text-[10px] text-zinc-300 leading-relaxed">
                    Multimodal SMC &amp; timeframe verification via Gemini SDK.
                  </p>
                </div>
              </button>

              {/* CHATGPT AI CARD */}
              <button
                type="button"
                aria-pressed={selectedAi === 'chatgpt'}
                onClick={() => {
                  soundEngine.play('click');
                  setSelectedAi('chatgpt');
                }}
                className={`ra-card-interactive text-left rounded-2xl p-3.5 border transition-all cursor-pointer relative overflow-hidden flex flex-col justify-between ${
                  selectedAi === 'chatgpt'
                    ? 'bg-gradient-to-b from-red-950/75 via-[#2e0610]/85 to-[#180309]/95 border-red-400 shadow-[0_0_26px_rgba(255,30,65,0.34)]'
                    : openaiUnavailable
                    ? 'bg-black/45 hover:bg-amber-950/20 border-amber-500/25'
                    : 'bg-black/45 hover:bg-red-950/30 border-red-500/25'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <ChatGptLogo active={selectedAi === 'chatgpt'} />
                  {selectedAi === 'chatgpt' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-red-600/30 border border-red-400/60 text-[9px] font-mono-tabular font-bold text-red-200">
                      <CheckCircle2 className="w-3 h-3 text-red-300" />
                      SELECTED
                    </span>
                  ) : (
                    <span
                      className={`text-[9px] font-mono-tabular uppercase tracking-wider ${
                        openaiUnavailable
                          ? 'text-amber-400 font-semibold'
                          : effectiveOpenai?.connected
                          ? 'text-emerald-400 font-semibold'
                          : 'text-zinc-500'
                      }`}
                    >
                      {openaiIssueBadge}
                    </span>
                  )}
                </div>

                <div className="mt-3 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-display text-base font-bold tracking-wider text-white">
                      CHATGPT AI
                    </span>
                  </div>
                  <p className="text-[10px] text-zinc-300 leading-relaxed">
                    OpenAI Responses reasoning across 50 quant checks.
                  </p>
                </div>
              </button>

              {/* GEMINI + CHATGPT MIX CARD (Distinct Premium Red Neon Highlight) */}
              <button
                type="button"
                aria-pressed={selectedAi === 'mix'}
                onClick={() => {
                  soundEngine.play('click');
                  setSelectedAi('mix');
                }}
                className={`ra-card-interactive text-left rounded-2xl p-3.5 border transition-all cursor-pointer relative overflow-hidden flex flex-col justify-between ${
                  selectedAi === 'mix'
                    ? 'bg-gradient-to-b from-red-900/90 via-[#3d0714]/95 to-black border-red-400 shadow-[0_0_32px_rgba(255,30,65,0.55),inset_0_1px_0_rgba(255,255,255,0.25)] ring-2 ring-red-500/50'
                    : 'bg-gradient-to-b from-red-950/50 via-black to-black hover:from-red-950/75 border-red-500/60 shadow-[0_0_18px_rgba(239,68,68,0.2)]'
                }`}
              >
                <div className="absolute top-0 right-0 px-2 py-0.5 bg-red-600 text-white font-mono-tabular text-[8px] font-extrabold tracking-widest uppercase rounded-bl-xl shadow-[0_0_10px_rgba(239,68,68,0.8)]">
                  DUAL AI
                </div>

                <div className="flex items-start justify-between gap-2">
                  <MixLogo active={selectedAi === 'mix'} />
                  {selectedAi === 'mix' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-red-600/40 border border-red-400/70 text-[9px] font-mono-tabular font-bold text-white shadow-[0_0_12px_rgba(255,30,65,0.6)]">
                      <CheckCircle2 className="w-3 h-3 text-red-200" />
                      SELECTED
                    </span>
                  ) : (
                    <span className="text-[9px] font-mono-tabular uppercase tracking-wider text-red-400 font-bold">
                      MIX MODE
                    </span>
                  )}
                </div>

                <div className="mt-3 space-y-1">
                  <div className="font-display text-base font-bold tracking-wider text-white flex items-center gap-1.5">
                    <span>GEMINI + CHATGPT MIX</span>
                  </div>
                  <p className="text-[10px] text-red-200/90 leading-relaxed font-medium">
                    Parallel dual-AI execution comparing Gemini &amp; ChatGPT evidence in real time.
                  </p>
                </div>
              </button>
            </div>

            {showOpenaiWarning && (
              <div className="relative z-10 rounded-2xl bg-amber-950/35 border border-amber-500/40 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-amber-100">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="font-semibold block text-[11px] text-amber-200">
                      ChatGPT API ({openaiIssueBadge})
                    </span>
                    <span className="text-[11px] text-amber-100/90 leading-snug block">
                      {effectiveOpenai?.message ||
                        'OpenAI key is missing, rate-limited, or invalid in Settings > Secrets.'}
                    </span>
                  </div>
                </div>
                {!geminiUnavailable && (
                  <button
                    type="button"
                    onClick={() => {
                      soundEngine.play('click');
                      setSelectedAi('gemini');
                    }}
                    className="shrink-0 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-[11px] font-mono-tabular font-bold text-amber-200 cursor-pointer"
                  >
                    Use Gemini AI
                  </button>
                )}
              </div>
            )}

            {/* Footer Action */}
            <div className="relative z-10 pt-1 space-y-2">
              <button
                type="button"
                disabled={!selectedAi}
                onClick={() => {
                  if (!selectedAi) return;
                  soundEngine.play('click');
                  onContinue(selectedAi);
                }}
                className={`w-full h-12 rounded-2xl font-display text-lg font-bold tracking-wider text-white flex items-center justify-center gap-2 transition-all ${
                  selectedAi
                    ? 'ra-btn-3d-red cursor-pointer shadow-[0_0_24px_rgba(239,68,68,0.4)]'
                    : 'bg-white/[0.06] border border-white/10 text-zinc-500 cursor-not-allowed'
                }`}
              >
                <span>CONTINUE ANALYSIS</span>
                <ArrowRight className="w-5 h-5" />
              </button>
              <p className="text-center text-[10px] font-mono-tabular text-zinc-400">
                {selectedAi
                  ? `Ready: ${
                      selectedAi === 'gemini'
                        ? 'GEMINI AI'
                        : selectedAi === 'chatgpt'
                        ? 'CHATGPT AI'
                        : 'GEMINI + CHATGPT MIX'
                    } will execute`
                  : 'Select an AI engine option above to proceed'}
              </p>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
