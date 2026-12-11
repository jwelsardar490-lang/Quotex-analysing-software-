import React, {useCallback, useEffect, useState} from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  ExperiencePreferences,
  StartupSequenceMode,
  SystemCheckState,
  SystemInitStatusResponse,
} from '../../shared/experienceTypes';
import {apiRequest} from '../utils/api';

interface SystemInitViewProps {
  token: string;
  preferences: ExperiencePreferences;
  saving: boolean;
  onUpdatePreferences: (patch: Partial<ExperiencePreferences>) => void;
  onPreviewStartup: () => void;
}

function pillClass(state: SystemCheckState): string {
  if (state === 'ONLINE') return 'bg-emerald-500/14 border-emerald-400/45 text-emerald-300';
  if (state === 'OFFLINE') return 'bg-red-500/18 border-red-400/50 text-red-300';
  return 'bg-amber-500/14 border-amber-400/45 text-amber-200';
}

function statusIcon(state: SystemCheckState) {
  if (state === 'ONLINE') return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
  if (state === 'OFFLINE') return <XCircle className="w-4 h-4 text-red-400 shrink-0" />;
  return <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />;
}

export const SystemInitView: React.FC<SystemInitViewProps> = ({
  token,
  preferences,
  saving,
  onUpdatePreferences,
  onPreviewStartup,
}) => {
  const [report, setReport] = useState<SystemInitStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const runLiveCheck = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<SystemInitStatusResponse>('/api/system/init-status', {
        token,
        timeoutMs: 12_000,
      });
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach backend diagnostic endpoint.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void runLiveCheck();
  }, [runLiveCheck]);

  return (
    <section className="space-y-5 pb-8">
      <div className="ra-glass rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-red-600/20 border border-red-500/45 flex items-center justify-center text-red-300 shadow-[0_0_20px_rgba(239,68,68,0.28)] shrink-0">
            <Cpu className="w-5 h-5" />
          </div>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-red-400">
              DRACO EXPERIENCE
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-wide text-white mt-0.5">
              SYSTEM INITIALIZATION
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400 mt-1">
              Optional startup sequence backed strictly by live backend, session security, AI provider, and market feed health checks — no artificial delays or fabricated statuses.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-center shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => void runLiveCheck()}
            className="ra-btn-3d-dark px-3.5 py-2.5 rounded-xl text-xs font-semibold text-zinc-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-red-400 ${loading ? 'animate-spin' : ''}`} />
            Re-run Check
          </button>
          <button
            type="button"
            onClick={onPreviewStartup}
            className="ra-btn-3d-red px-4 py-2.5 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            Preview Startup
          </button>
        </div>
      </div>

      {/* Preferences Bar */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="ra-glass-subtle rounded-3xl p-5 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.15em] text-zinc-300">
              Run On Session Start
            </p>
            <p className="text-[11px] text-zinc-400 mt-1">
              Runs once when opening an authenticated session — never between sidebar tabs.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => onUpdatePreferences({startupEnabled: !preferences.startupEnabled})}
            className={`px-4 py-2 rounded-xl text-xs font-bold border cursor-pointer shrink-0 ${
              preferences.startupEnabled
                ? 'bg-emerald-500/16 border-emerald-400/50 text-emerald-200'
                : 'bg-white/[0.04] border-white/12 text-zinc-400 hover:border-red-500/35'
            }`}
          >
            {preferences.startupEnabled ? 'ENABLED' : 'DISABLED'}
          </button>
        </div>

        <div className="ra-glass-subtle rounded-3xl p-5 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.15em] text-zinc-300">
              Startup Display Mode
            </p>
            <p className="text-[11px] text-zinc-400 mt-1">
              Choose full 4-phase diagnostic readout or compact minimal bar.
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {(['minimal', 'full'] as StartupSequenceMode[]).map((m) => (
              <button
                key={m}
                type="button"
                disabled={saving}
                onClick={() => onUpdatePreferences({startupMode: m})}
                className={`px-3 py-2 rounded-xl text-xs font-bold capitalize border cursor-pointer ${
                  preferences.startupMode === m
                    ? 'bg-red-500/20 border-red-400/55 text-white'
                    : 'bg-white/[0.03] border-white/10 text-zinc-400 hover:border-red-500/35'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Truthful Live Diagnostic Cards */}
      {loading && !report ? (
        <div className="ra-glass rounded-3xl p-10 text-center text-sm text-zinc-400">
          Running live backend and AI availability checks...
        </div>
      ) : error ? (
        <div className="ra-glass rounded-3xl p-6 border border-red-500/45 flex items-start gap-3 text-red-200">
          <XCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          <div className="text-xs sm:text-sm space-y-1">
            <p className="font-bold text-white">Backend Check Failed</p>
            <p>{error}</p>
          </div>
        </div>
      ) : report ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="ra-glass-subtle rounded-3xl p-5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-zinc-300">
                  <Server className="w-4 h-4 text-red-400" />
                  Phase 01 · Draco Core
                </span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono-tabular font-bold border ${pillClass(report.backend.status)}`}>
                  {report.backend.status}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-zinc-200">{report.backend.detail}</p>
              <p className="text-[11px] font-mono-tabular text-zinc-400">
                Response time: {report.latencyMs}ms · Checked {new Date(report.checkedAt).toLocaleTimeString()}
              </p>
            </div>

            <div className="ra-glass-subtle rounded-3xl p-5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-zinc-300">
                  <ShieldCheck className="w-4 h-4 text-red-400" />
                  Phase 02 · Security Check
                </span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono-tabular font-bold border ${pillClass(report.security.status)}`}>
                  {report.security.accountStatus}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-zinc-200">{report.security.detail}</p>
              <p className="text-[11px] font-mono-tabular text-zinc-400">
                Tier: {report.security.membershipLevel}
              </p>
            </div>

            <div className="ra-glass-subtle rounded-3xl p-5 space-y-3 md:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-zinc-300">
                  <Cpu className="w-4 h-4 text-red-400" />
                  Phase 03 · AI System Status
                </span>
                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono-tabular font-bold border ${pillClass(report.ai.status)}`}>
                  {report.ai.status}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-zinc-300">{report.ai.detail}</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {report.ai.providers.map((p) => {
                  const st: SystemCheckState = !p.configured
                    ? 'UNCONFIGURED'
                    : p.available
                      ? 'ONLINE'
                      : 'DEGRADED';
                  return (
                    <div key={p.id} className="rounded-2xl bg-white/[0.03] border border-white/10 p-3 space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-bold text-white">{p.label}</span>
                        {statusIcon(st)}
                      </div>
                      <p className="text-[10px] font-mono-tabular text-zinc-400 truncate">{p.status}</p>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="ra-glass-subtle rounded-3xl p-5 space-y-2 md:col-span-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-zinc-300">
                  <Activity className="w-4 h-4 text-red-400" />
                  Phase 04 · Market Feed &amp; Overall Readiness
                </div>
                <p className="text-xs sm:text-sm text-zinc-200">{report.market.detail}</p>
                <p className="text-[11px] text-zinc-400">{report.overall.summary}</p>
              </div>
              <span className={`self-start sm:self-center px-3 py-1 rounded-full text-xs font-mono-tabular font-bold border shrink-0 ${pillClass(report.overall.status)}`}>
                {report.overall.status}
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
};
