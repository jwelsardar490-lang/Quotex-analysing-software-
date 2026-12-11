import React, {useEffect, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {AlertTriangle, CheckCircle2, Cpu, Loader2, ShieldCheck, XCircle} from 'lucide-react';
import type {
  StartupSequenceMode,
  SystemCheckState,
  SystemInitStatusResponse,
} from '../../shared/experienceTypes';
import {apiRequest} from '../utils/api';

interface SystemInitOverlayProps {
  open: boolean;
  token: string;
  mode: StartupSequenceMode;
  reducedMotion: boolean;
  onComplete: (result: SystemInitStatusResponse | null) => void;
}

const LOGO_SRC = '/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg';

function stateIcon(state: SystemCheckState | 'CHECKING') {
  if (state === 'CHECKING') return <Loader2 className="w-4 h-4 text-red-400 animate-spin shrink-0" />;
  if (state === 'ONLINE') return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
  if (state === 'OFFLINE') return <XCircle className="w-4 h-4 text-red-400 shrink-0" />;
  return <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />;
}

function stateBadgeClass(state: SystemCheckState | 'CHECKING'): string {
  if (state === 'CHECKING') return 'text-red-300 border-red-500/35 bg-red-500/10';
  if (state === 'ONLINE') return 'text-emerald-300 border-emerald-400/40 bg-emerald-500/12';
  if (state === 'OFFLINE') return 'text-red-300 border-red-400/45 bg-red-500/15';
  return 'text-amber-200 border-amber-400/40 bg-amber-500/12';
}

export const SystemInitOverlay: React.FC<SystemInitOverlayProps> = ({
  open,
  token,
  mode,
  reducedMotion,
  onComplete,
}) => {
  const [status, setStatus] = useState<SystemInitStatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let autoTimer: number | null = null;
    setChecking(true);
    setError(null);
    setStatus(null);

    apiRequest<SystemInitStatusResponse>('/api/system/init-status', {
      token,
      timeoutMs: 10_000,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        setStatus(res);
        setChecking(false);
        const settleDelay = reducedMotion ? 320 : mode === 'minimal' ? 420 : 750;
        autoTimer = window.setTimeout(() => {
          onComplete(res);
        }, settleDelay);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Backend verification request failed.');
        setChecking(false);
      });

    return () => {
      controller.abort();
      if (autoTimer !== null) window.clearTimeout(autoTimer);
    };
  }, [open, token, mode, reducedMotion, onComplete]);

  const progressPct = checking ? 42 : status ? 100 : error ? 100 : 12;

  const phases: Array<{
    code: string;
    title: string;
    state: SystemCheckState | 'CHECKING';
    detail: string;
  }> = [
    {
      code: 'PHASE 01',
      title: 'DRACO CORE LOADING',
      state: checking ? 'CHECKING' : status ? status.backend.status : 'OFFLINE',
      detail: checking
        ? 'Contacting backend API server...'
        : status
          ? `${status.backend.detail} (${status.latencyMs}ms)`
          : error || 'Backend unreachable.',
    },
    {
      code: 'PHASE 02',
      title: 'SECURITY CHECK',
      state: checking ? 'CHECKING' : status ? status.security.status : 'OFFLINE',
      detail: checking
        ? 'Validating signed session token...'
        : status
          ? status.security.detail
          : 'Could not confirm session status with backend.',
    },
    {
      code: 'PHASE 03',
      title: 'AI SYSTEM STATUS',
      state: checking ? 'CHECKING' : status ? status.ai.status : 'OFFLINE',
      detail: checking
        ? 'Checking configured AI provider availability...'
        : status
          ? status.ai.detail
          : 'AI provider check could not complete.',
    },
    {
      code: 'PHASE 04',
      title: status ? (status.overall.status === 'ONLINE' ? 'SYSTEM READY' : 'READY WITH NOTICES') : error ? 'CHECK FAILED' : 'SYSTEM READY',
      state: checking ? 'CHECKING' : status ? status.overall.status : 'OFFLINE',
      detail: checking
        ? 'Awaiting real service check completion...'
        : status
          ? status.overall.summary
          : 'Verify your internet connection or continue into the terminal.',
    },
  ];

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="DRACO System Initialization"
          initial={{opacity: 0}}
          animate={{opacity: 1}}
          exit={{opacity: 0}}
          transition={{duration: reducedMotion ? 0.1 : 0.25}}
          className="ra-fullscreen-viewport fixed inset-0 z-[96] bg-[#080103]/97 backdrop-blur-2xl flex items-center justify-center p-4 sm:p-6 overflow-y-auto"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(circle at 50% 28%, rgba(220, 38, 38, 0.24) 0%, rgba(12, 2, 5, 0.92) 68%)',
            }}
          />

          <div className="relative z-10 w-full max-w-lg ra-glass rounded-3xl p-5 sm:p-7 space-y-5">
            <div className="flex flex-col items-center text-center space-y-2.5">
              <div className="relative">
                {!reducedMotion && checking && (
                  <div
                    aria-hidden="true"
                    className="animate-ra-spin absolute -inset-2 rounded-2xl border border-red-500/55 border-t-red-200"
                  />
                )}
                <img
                  src={LOGO_SRC}
                  alt="RA DRACO X AI PRO"
                  className="relative w-14 h-14 rounded-2xl object-contain bg-[#060608] border border-red-500/55 shadow-[0_0_24px_rgba(239,68,68,0.38)]"
                />
              </div>
              <div>
                <p className="text-[10px] font-mono-tabular font-bold uppercase tracking-[0.22em] text-red-400">
                  DRACO CORE DIAGNOSTIC
                </p>
                <h2 className="font-display text-2xl sm:text-3xl font-extrabold tracking-wider text-white">
                  SYSTEM INITIALIZATION
                </h2>
              </div>
            </div>

            <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
              <div
                style={{width: `${progressPct}%`}}
                className={`h-full rounded-full transition-all duration-300 ${
                  error
                    ? 'bg-red-500'
                    : status?.overall.status === 'ONLINE'
                      ? 'bg-gradient-to-r from-red-600 via-red-400 to-emerald-400'
                      : 'bg-gradient-to-r from-red-700 via-red-500 to-amber-300'
                }`}
              />
            </div>

            {mode === 'minimal' ? (
              <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {checking ? (
                    <Cpu className="w-5 h-5 text-red-400 animate-pulse shrink-0" />
                  ) : (
                    <ShieldCheck className={`w-5 h-5 shrink-0 ${error ? 'text-red-400' : 'text-emerald-400'}`} />
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-white truncate">
                      {checking
                        ? 'Verifying backend, session, and AI services...'
                        : status
                          ? status.overall.summary
                          : error || 'Startup check failed.'}
                    </p>
                    {status && (
                      <p className="text-[11px] font-mono-tabular text-zinc-400 mt-0.5">
                        Latency {status.latencyMs}ms · AI {status.ai.availableCount}/{status.ai.configuredCount} online
                      </p>
                    )}
                  </div>
                </div>
                {stateIcon(checking ? 'CHECKING' : status ? status.overall.status : 'OFFLINE')}
              </div>
            ) : (
              <div className="space-y-2.5">
                {phases.map((phase) => (
                  <div
                    key={phase.code}
                    className="rounded-2xl bg-white/[0.03] border border-white/10 px-3.5 py-3 flex items-start justify-between gap-3"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="mt-0.5">{stateIcon(phase.state)}</div>
                      <div className="min-w-0">
                        <p className="text-[10px] font-mono-tabular uppercase tracking-[0.16em] text-red-300/90">
                          {phase.code}
                        </p>
                        <p className="text-xs sm:text-sm font-bold text-white leading-snug">{phase.title}</p>
                        <p className="text-[11px] text-zinc-400 mt-0.5 leading-snug">{phase.detail}</p>
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[9.5px] font-mono-tabular font-bold border shrink-0 ${stateBadgeClass(phase.state)}`}
                    >
                      {phase.state}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => onComplete(status)}
                className="ra-btn-3d-dark px-4 py-2 rounded-xl text-xs font-bold text-zinc-100 cursor-pointer"
              >
                {checking ? 'Skip to Terminal' : 'Continue'}
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
