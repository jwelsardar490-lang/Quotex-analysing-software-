import React from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Camera,
  ChevronRight,
  Cpu,
  Crosshair,
  MinusCircle,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  GeneratedSignal,
  MarketConnectionStatus,
  MarketSymbol,
  SignalHistoryStats,
  UserSession,
} from '../types/trading';
import {soundEngine} from '../utils/soundEngine';
import {formatToBDT} from '../utils/timeFormat';
import {MarketLogo} from './MarketLogo';
import {TelegramBannerButton} from './TelegramBannerButton';

interface DashboardViewProps {
  session: UserSession;
  memberName: string;
  selectedSymbol: MarketSymbol;
  marketStatus: MarketConnectionStatus | null;
  recentSignals: GeneratedSignal[];
  signalStats: SignalHistoryStats | null;
  onOpenGenerator: () => void;
  onOpenAnalyzerChoice: () => void;
  onOpenScreenshotAnalyzer: () => void;
  onOpenPairSelector: () => void;
  onOpenStrikeHistory: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = React.memo(({
  session,
  selectedSymbol,
  marketStatus,
  recentSignals,
  signalStats,
  onOpenGenerator,
  onOpenAnalyzerChoice,
  onOpenScreenshotAnalyzer,
  onOpenPairSelector,
  onOpenStrikeHistory,
}) => {
  const isEngineReady = Boolean(marketStatus?.connected);

  return (
    <div className="space-y-4">
      {/* 4. Prominent Telegram Community Button at top of Dashboard */}
      <TelegramBannerButton />

      {/* 1 & 2. Official RA Logo + Welcome Hero */}
      <section className="ra-glass ra-card-interactive rounded-3xl p-5 sm:p-6 relative overflow-hidden">
        <div
          className="pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 w-72 h-72 rounded-full blur-3xl opacity-30"
          style={{background: 'radial-gradient(circle, #dc2626 0%, transparent 70%)'}}
        />

        <div className="relative z-10 flex flex-col items-center text-center gap-3.5">
          <img
            src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
            alt="RA DRACO X AI PRO Official Logo"
            className="w-24 h-24 sm:w-28 sm:h-28 rounded-2xl object-contain bg-[#060608] border border-red-500/45 shadow-[0_0_28px_rgba(220,38,38,0.35)] shrink-0"
          />
          <div className="w-full min-w-0 flex flex-col items-center">
            <h1
              className="font-display font-extrabold tracking-wide text-white leading-[1.04] text-center text-balance break-words max-w-full px-1"
              style={{fontSize: 'clamp(1.65rem, 5.6vw, 3.05rem)'}}
            >
              RA DRACO <span className="text-red-500">X AI PRO</span>
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400 mt-2 max-w-lg text-center">
              Your real-market AI engine, signal scanner, and chart tools — all in one place.
            </p>
          </div>
        </div>

        {/* 3 & 5. Member Access Status + AI Trading Engine Status */}
        <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-5 pt-4 border-t border-white/10">
          <div className="ra-card-interactive rounded-2xl bg-black/55 border border-emerald-500/30 px-4 py-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <span className="text-[11px] text-zinc-400 block">Member Access</span>
                <span className="text-xs font-mono-tabular font-bold text-emerald-300 truncate block">
                  ACTIVE · {session.expiresAt ? `VALID UNTIL ${new Date(session.expiresAt).toLocaleDateString()}` : 'VIP ACCESS'}
                </span>
              </div>
            </div>
          </div>

          <div
            className={`ra-card-interactive rounded-2xl bg-black/55 border px-4 py-3 flex items-center justify-between gap-2 ${
              isEngineReady ? 'border-red-500/35' : 'border-amber-500/35'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Cpu className={`w-5 h-5 shrink-0 ${isEngineReady ? 'text-red-400' : 'text-amber-400'}`} />
              <div className="min-w-0">
                <span className="text-[11px] text-zinc-400 block">AI Trading Engine</span>
                <span
                  className={`text-xs font-mono-tabular font-bold truncate block ${
                    isEngineReady ? 'text-white' : 'text-amber-300'
                  }`}
                >
                  {marketStatus
                    ? marketStatus.status === 'CONNECTED'
                      ? (marketStatus.primarySource || marketStatus.provider).toUpperCase()
                      : marketStatus.status === 'KEY_MISSING'
                      ? 'API KEY REQUIRED'
                      : marketStatus.status
                    : 'CHECKING FEED...'}
                </span>
                {(marketStatus?.quantex || marketStatus?.binance || marketStatus?.deriv || marketStatus?.keys) && (
                  <span className="text-[10px] font-mono-tabular text-zinc-400 block truncate">
                    {marketStatus?.quantex
                      ? marketStatus.quantex.connected
                        ? 'QX:LIVE'
                        : !marketStatus.quantex.configured
                        ? 'QX:NO KEY'
                        : marketStatus.quantex.status === 'RATE_LIMITED'
                        ? 'QX:429'
                        : marketStatus.quantex.status === 'INVALID_KEY'
                        ? 'QX:BAD KEY'
                        : `QX:${marketStatus.quantex.status}`
                      : 'QX:CHECKING'}
                    {marketStatus?.binance
                      ? ` · BN:${marketStatus.binance.connected ? 'SPOT' : marketStatus.binance.status}`
                      : ''}
                    {marketStatus?.deriv
                      ? ` · DX:${marketStatus.deriv.connected ? '24/7' : 'OFF'}`
                      : ''}
                    {marketStatus?.keys
                      ? ` · TD1:${marketStatus.keys.key1.status} · TD2:${marketStatus.keys.key2.status}${
                          marketStatus.keys.key3?.configured ? ` · TD3:${marketStatus.keys.key3.status}` : ''
                        }${
                          marketStatus.keys.key4?.configured ? ` · TD4:${marketStatus.keys.key4.status}` : ''
                        }`
                      : ''}
                  </span>
                )}
              </div>
            </div>
            {isEngineReady ? (
              <Wifi className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
            )}
          </div>
        </div>
      </section>

      {/* Main Action Grid (2-col on Desktop, compact stack on Android) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 6. Real Market Signal Generator Card */}
        <section className="ra-glass ra-card-interactive rounded-3xl p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-2xl font-bold tracking-wide text-white">
                REAL MARKET SIGNAL GENERATOR
              </h2>
              <span className="text-[11px] font-mono-tabular text-zinc-400">Spot Only</span>
            </div>

            {/* Active Pair Selector Trigger */}
            <button
              type="button"
              onClick={() => {
                soundEngine.play('popupOpen');
                onOpenPairSelector();
              }}
              className="w-full h-13 px-4 rounded-2xl bg-black/60 hover:bg-black/80 border border-red-500/30 flex items-center justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <MarketLogo symbol={selectedSymbol.symbol} size="md" />
                <div className="text-left min-w-0">
                  <span className="text-[10px] uppercase tracking-wider text-zinc-400 block">
                    Selected Real Pair
                  </span>
                  <span className="font-mono-tabular text-sm font-bold text-white truncate block">
                    {selectedSymbol.symbol} · {selectedSymbol.category}
                  </span>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-red-400 shrink-0" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => {
                soundEngine.play('popupOpen');
                onOpenGenerator();
              }}
              className="ra-btn-3d-red h-12 rounded-xl font-display text-lg font-bold tracking-wider text-white flex items-center justify-center gap-2 cursor-pointer"
            >
              <Crosshair className="w-4 h-4" />
              <span>GENERATE SIGNAL</span>
            </button>

            <button
              type="button"
              onClick={() => {
                soundEngine.play('popupOpen');
                onOpenAnalyzerChoice();
              }}
              className="ra-btn-3d-dark h-12 rounded-xl font-display text-lg font-bold tracking-wider text-white flex items-center justify-center gap-2 cursor-pointer"
            >
              <Activity className="w-4 h-4 text-red-400" />
              <span>CHART ANALYZER</span>
            </button>
          </div>
        </section>

        {/* 7. AI Screenshot Analysis Card */}
        <section className="ra-glass ra-card-interactive rounded-3xl p-5 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-2xl font-bold tracking-wide text-white">
                AI SCREENSHOT ANALYSIS
              </h2>
              <span className="text-[11px] font-mono-tabular text-zinc-400">Vision AI</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              soundEngine.play('popupOpen');
              onOpenScreenshotAnalyzer();
            }}
            className="ra-btn-3d-red w-full h-12 rounded-xl font-display text-lg font-bold tracking-wider text-white flex items-center justify-center gap-2 cursor-pointer"
          >
            <Camera className="w-4 h-4" />
            <span>OPEN SCREENSHOT ANALYZER</span>
          </button>
        </section>
      </div>

      {/* 8. Recent Signal History */}
      <section className="ra-glass rounded-3xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-3">
            <h2 className="font-display text-2xl font-bold tracking-wide text-white">
              RECENT SIGNAL HISTORY
            </h2>
            {signalStats && signalStats.settledCount > 0 && (
              <span className="font-mono-tabular text-xs font-bold text-emerald-400">
                {signalStats.winRate?.toFixed(1)}% Win Rate ({signalStats.totalWins}/{signalStats.settledCount})
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              soundEngine.play('click');
              onOpenStrikeHistory();
            }}
            className="text-xs font-semibold text-red-400 hover:text-red-300 inline-flex items-center gap-1 min-h-[36px] cursor-pointer"
          >
            <span>Full History</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {recentSignals.length === 0 ? (
          <div className="rounded-2xl bg-black/45 border border-white/5 p-5 text-center text-xs text-zinc-400">
            No real-market signals generated yet. Tap the glowing center button to run your first scan.
          </div>
        ) : (
          <div className="space-y-2">
            {recentSignals.slice(0, 4).map((sig) => {
              const decimals = sig.entryPrice < 10 ? 5 : sig.entryPrice < 500 ? 3 : 2;
              const exitPrice = sig.exitPrice ?? sig.verifiedPrice;
              const hasValidEntry = (sig.direction === 'CALL' || sig.direction === 'PUT') && sig.entryPrice > 0;
              const isMtgWin = sig.resultType === 'MTG_WIN';
              const isDraw = sig.resultType === 'DRAW' || sig.outcome === 'DRAW' || sig.outcome === 'NEUTRAL';
              const isUnverified = sig.resultType === 'UNVERIFIED' || sig.outcome === 'UNVERIFIED';
              const isNoData = !hasValidEntry && (sig.outcome === 'NO DATA' || sig.resultType === 'NO_DATA');
              const resultLabel = isMtgWin
                ? 'MTG WIN'
                : sig.outcome === 'WIN'
                ? 'WIN'
                : sig.outcome === 'LOSS'
                ? 'LOSS'
                : isDraw
                ? 'DRAW'
                : isUnverified
                ? 'UNVERIFIED'
                : isNoData
                ? 'NO DATA'
                : 'PENDING';

              return (
                <div
                  key={sig.id}
                  className="ra-card-interactive rounded-2xl bg-black/50 border border-white/10 px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <MarketLogo symbol={sig.symbol} size="sm" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono-tabular text-xs font-bold text-white truncate">
                          {sig.symbol}
                        </span>
                        <span
                          className={`inline-flex items-center gap-0.5 text-[10px] font-bold ${
                            sig.direction === 'PUT' ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        >
                          {sig.direction === 'PUT' ? (
                            <ArrowDownRight className="w-3 h-3" />
                          ) : (
                            <ArrowUpRight className="w-3 h-3" />
                          )}
                          {sig.direction === 'PUT' ? 'PUT' : 'CALL'}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono-tabular text-zinc-400 block truncate">
                        {sig.timeframe} · {sig.expiryLabel} · {sig.entryTimeBDT || formatToBDT(sig.entryTime || sig.createdAt)} · {sig.verificationProviderLabel || sig.dataSourceLabel}
                      </span>
                    </div>
                  </div>

                  <div className="text-right font-mono-tabular shrink-0">
                    <span className="text-xs font-semibold text-white block">
                      {sig.entryPrice > 0
                        ? `${sig.entryPrice.toFixed(decimals)}${
                            exitPrice !== undefined ? ` → ${exitPrice.toFixed(decimals)}` : ''
                          }`
                        : '—'}
                    </span>
                    <span
                      className={`text-[10px] font-bold ${
                        sig.outcome === 'WIN'
                          ? 'text-emerald-400'
                          : sig.outcome === 'LOSS'
                          ? 'text-red-400'
                          : sig.outcome === 'PENDING'
                          ? 'text-amber-300'
                          : isDraw
                          ? 'text-slate-300'
                          : 'text-zinc-400'
                      }`}
                    >
                      {resultLabel}
                      {sig.confidence > 0 ? ` · ${sig.confidence}%` : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
});
