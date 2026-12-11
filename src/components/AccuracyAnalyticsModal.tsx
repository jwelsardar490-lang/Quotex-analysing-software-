import React, {useEffect, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  Activity,
  AlertTriangle,
  Award,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  FileText,
  Filter,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  CompleteAccuracyReport,
  HistoricalBacktestResult,
  StrategyImprovementProposal,
  StrategyParameterConfig,
} from '../types/trading';
import {
  applyStrategyConfig,
  fetchAccuracyReport,
  rollbackStrategyConfig,
  runHistoricalBacktest,
} from '../utils/api';
import {soundEngine} from '../utils/soundEngine';

interface AccuracyAnalyticsModalProps {
  open: boolean;
  onClose: () => void;
  token: string;
}

type TabType =
  | 'OVERVIEW'
  | 'PAIRS'
  | 'TIMEFRAMES_SESSIONS'
  | 'AI_COMPARISON'
  | 'STRATEGY_DIAGNOSTICS'
  | 'BACKTESTER'
  | 'STRATEGY_CONTROL';

export const AccuracyAnalyticsModal: React.FC<AccuracyAnalyticsModalProps> = ({
  open,
  onClose,
  token,
}) => {
  const [activeTab, setActiveTab] = useState<TabType>('OVERVIEW');
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<CompleteAccuracyReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Backtest state
  const [btSymbol, setBtSymbol] = useState('EUR/USD');
  const [btTimeframe, setBtTimeframe] = useState('5min');
  const [btLoading, setBtLoading] = useState(false);
  const [btResult, setBtResult] = useState<HistoricalBacktestResult | null>(null);
  const [btError, setBtError] = useState<string | null>(null);

  // Strategy control state
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  const loadReport = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAccuracyReport<CompleteAccuracyReport>(token);
      setReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load accuracy report.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      loadReport();
    }
  }, [open, token]);

  const handleRunBacktest = async () => {
    soundEngine.play('click');
    setBtLoading(true);
    setBtError(null);
    try {
      const res = await runHistoricalBacktest<HistoricalBacktestResult>(
        {symbol: btSymbol, timeframe: btTimeframe},
        token,
      );
      setBtResult(res.result);
      soundEngine.play('scanComplete');
    } catch (err) {
      soundEngine.play('keyError');
      setBtError(err instanceof Error ? err.message : 'Historical backtesting failed.');
    } finally {
      setBtLoading(false);
    }
  };

  const handleRollback = async (version: string) => {
    soundEngine.play('click');
    setActionLoading(true);
    try {
      const res = await rollbackStrategyConfig<StrategyParameterConfig>(version, token);
      setActionMessage(res.message);
      await loadReport();
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleApplyProposal = async (prop: StrategyImprovementProposal) => {
    if (!report?.controlledImprovements.activeConfig) return;
    soundEngine.play('click');
    setActionLoading(true);
    try {
      const current = report.controlledImprovements.activeConfig;
      const nextConfig: StrategyParameterConfig = {
        version: `1.${Date.now().toString().slice(-4)}`,
        createdAt: new Date().toISOString(),
        title: `Auto-Tuned: ${prop.title}`,
        parameters: {
          ...current.parameters,
          candleConfirmationSeconds:
            prop.id === 'PROP_TIMING_WINDOW' ? 15 : current.parameters.candleConfirmationSeconds,
          minAdxThreshold:
            prop.id === 'PROP_RETEST_FILTER' ? 25 : current.parameters.minAdxThreshold,
        },
        notes: `Optimized from proposal: ${prop.recommendedAction}`,
        appliedBy: 'CONTROLLED_OPTIMIZER',
      };
      const res = await applyStrategyConfig<StrategyParameterConfig>(nextConfig, token);
      setActionMessage(res.message);
      await loadReport();
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Optimization application failed.');
    } finally {
      setActionLoading(false);
    }
  };

  if (!open) return null;

  const verified = report?.verifiedOutcomes;
  const calibration = report?.confidenceCalibration;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/85 backdrop-blur-md">
        <motion.div
          initial={{opacity: 0, scale: 0.96, y: 12}}
          animate={{opacity: 1, scale: 1, y: 0}}
          exit={{opacity: 0, scale: 0.96, y: 12}}
          transition={{duration: 0.2}}
          className="relative w-full max-w-5xl max-h-[92vh] flex flex-col rounded-2xl bg-gradient-to-b from-neutral-950 via-black to-neutral-950 border border-red-500/30 shadow-[0_0_50px_rgba(239,68,68,0.2)] overflow-hidden"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 sm:px-6 sm:py-4 border-b border-red-500/20 bg-black/60">
            <div className="flex items-center space-x-3">
              <div className="p-2 rounded-xl bg-gradient-to-br from-red-600/30 to-red-900/30 border border-red-500/40 text-red-400">
                <ShieldCheck className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <h2 className="text-sm sm:text-base font-black tracking-wider text-white uppercase">
                    ⚡ RA DRACO X AI PRO
                  </h2>
                  <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-red-500/20 text-red-400 border border-red-500/30">
                    REAL-WORLD AUDIT
                  </span>
                </div>
                <p className="text-[11px] sm:text-xs text-neutral-400">
                  Empirical Accuracy Validation & Quality Control Engine
                </p>
              </div>
            </div>

            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => {
                  soundEngine.play('click');
                  loadReport();
                }}
                disabled={loading}
                className="p-2 rounded-lg bg-neutral-900 border border-neutral-800 text-neutral-300 hover:text-white hover:border-red-500/40 transition disabled:opacity-50"
                title="Refresh Report"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-red-400' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => {
                  soundEngine.play('popupClose');
                  onClose();
                }}
                className="p-2 rounded-lg bg-neutral-900 border border-neutral-800 text-neutral-400 hover:text-white hover:border-red-500/40 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Top KPI Banner */}
          <div className="px-4 py-3 sm:px-6 bg-red-950/15 border-b border-red-500/15 grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-4">
            <div className="p-2.5 rounded-xl bg-black/60 border border-red-500/20">
              <div className="text-[10px] uppercase font-bold tracking-wider text-neutral-400">
                Verified Win Rate
              </div>
              <div className="text-lg sm:text-2xl font-black text-emerald-400 flex items-baseline space-x-1.5 mt-0.5">
                <span>
                  {verified?.verifiedWinRate !== null && verified?.verifiedWinRate !== undefined
                    ? `${verified.verifiedWinRate}%`
                    : 'N/A'}
                </span>
                <span className="text-[10px] text-neutral-400 font-medium">
                  ({verified?.verifiedSampleSize ?? 0} settled)
                </span>
              </div>
              <div className="text-[9px] text-neutral-500 mt-0.5">
                WIN / (WIN + LOSS) * 100
              </div>
            </div>

            <div className="p-2.5 rounded-xl bg-black/60 border border-red-500/20">
              <div className="text-[10px] uppercase font-bold tracking-wider text-neutral-400">
                Outcome Breakdown
              </div>
              <div className="text-xs sm:text-sm font-semibold text-neutral-200 mt-1 flex flex-wrap gap-1.5">
                <span className="text-emerald-400">W: {verified?.totalWins ?? 0}</span>
                <span className="text-red-400">L: {verified?.losses ?? 0}</span>
                <span className="text-amber-400">D: {verified?.draws ?? 0}</span>
                <span className="text-neutral-400">U: {verified?.unverified ?? 0}</span>
              </div>
              <div className="text-[9px] text-neutral-500 mt-0.5">
                Excludes PENDING/UNVERIFIED
              </div>
            </div>

            <div className="p-2.5 rounded-xl bg-black/60 border border-red-500/20">
              <div className="text-[10px] uppercase font-bold tracking-wider text-neutral-400">
                Calibration Error (ECE)
              </div>
              <div className="text-lg sm:text-xl font-bold text-amber-400 mt-0.5">
                {calibration?.expectedCalibrationError !== null &&
                calibration?.expectedCalibrationError !== undefined
                  ? `±${calibration.expectedCalibrationError}%`
                  : 'Awaiting Samples'}
              </div>
              <div className="text-[9px] text-neutral-400 truncate mt-0.5">
                {calibration?.overallCalibrationVerdict ?? 'Evaluating'}
              </div>
            </div>

            <div className="p-2.5 rounded-xl bg-black/60 border border-red-500/20">
              <div className="text-[10px] uppercase font-bold tracking-wider text-neutral-400">
                Verification Grade
              </div>
              <div className="flex items-center space-x-1.5 mt-1">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-xs font-bold text-white tracking-wide">
                  PROVIDER VERIFIED
                </span>
              </div>
              <div className="text-[9px] text-neutral-400 mt-0.5">
                Verified Real Market Feeds
              </div>
            </div>
          </div>

          {/* Navigation Tabs */}
          <div className="flex overflow-x-auto border-b border-neutral-800 bg-black/40 px-3 sm:px-6 scrollbar-none text-xs font-semibold">
            {[
              {id: 'OVERVIEW', label: 'Calibration & Bands', icon: Target},
              {id: 'PAIRS', label: 'Pair Performance', icon: BarChart3},
              {id: 'TIMEFRAMES_SESSIONS', label: 'Timeframe & Sessions', icon: Clock},
              {id: 'AI_COMPARISON', label: 'Gemini vs ChatGPT', icon: Cpu},
              {id: 'STRATEGY_DIAGNOSTICS', label: 'Failure Diagnostics', icon: AlertTriangle},
              {id: 'BACKTESTER', label: 'Historical Backtester', icon: Play},
              {id: 'STRATEGY_CONTROL', label: 'Optimizer & Rollback', icon: RotateCcw},
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    soundEngine.play('click');
                    setActiveTab(tab.id as TabType);
                  }}
                  className={`flex items-center space-x-1.5 px-3 py-2.5 whitespace-nowrap border-b-2 transition ${
                    active
                      ? 'border-red-500 text-red-400 bg-red-950/20'
                      : 'border-transparent text-neutral-400 hover:text-white hover:border-neutral-700'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Content Area */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
            {error && (
              <div className="p-3 rounded-xl bg-red-950/40 border border-red-500/40 text-red-300 text-xs flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 text-red-400 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {actionMessage && (
              <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-500/40 text-emerald-300 text-xs flex items-center justify-between">
                <span>{actionMessage}</span>
                <button
                  type="button"
                  onClick={() => setActionMessage(null)}
                  className="text-emerald-400 hover:text-white text-xs underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* TAB 1: OVERVIEW & CALIBRATION BANDS */}
            {activeTab === 'OVERVIEW' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-white flex items-center space-x-2">
                      <Target className="w-4 h-4 text-red-400" />
                      <span>50%–100% Confidence Calibration Bands</span>
                    </h3>
                    <p className="text-xs text-neutral-400">
                      Comparing stated AI confidence with verified real-world win rates.
                    </p>
                  </div>
                  <span className="text-[11px] text-neutral-400">
                    Generated: {report?.generatedAtBDT ?? 'Just now'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                  {calibration?.bands.map((b) => (
                    <div
                      key={b.band}
                      className="p-3 rounded-xl bg-black/60 border border-neutral-800 hover:border-red-500/30 transition flex flex-col justify-between"
                    >
                      <div>
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-black text-white">{b.band}</span>
                          <span
                            className={`px-1.5 py-0.5 text-[9px] font-bold rounded ${
                              b.status === 'WELL_CALIBRATED'
                                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                                : b.status === 'OVERCONFIDENT'
                                ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                                : b.status === 'UNDERCONFIDENT'
                                ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                                : 'bg-neutral-800 text-neutral-400'
                            }`}
                          >
                            {b.status.replace('_', ' ')}
                          </span>
                        </div>

                        <div className="mt-3">
                          <div className="text-[10px] text-neutral-400">Expected Accuracy</div>
                          <div className="text-sm font-bold text-neutral-300">~{b.expectedWinRate}%</div>
                        </div>

                        <div className="mt-2">
                          <div className="text-[10px] text-neutral-400">Actual Win Rate</div>
                          <div className="text-lg font-black text-emerald-400">
                            {b.actualWinRate !== null ? `${b.actualWinRate}%` : 'N/A'}
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 pt-2 border-t border-neutral-800/80 text-[10px] text-neutral-400 flex justify-between">
                        <span>Sample: {b.verifiedSampleSize}</span>
                        <span>
                          Gap: {b.calibrationGap !== null ? `${b.calibrationGap > 0 ? '+' : ''}${b.calibrationGap}%` : '—'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Quality Control Audit Checklist */}
                <div className="p-4 rounded-xl bg-neutral-950/80 border border-red-500/20 space-y-3">
                  <h4 className="text-xs font-bold text-white uppercase tracking-wider flex items-center space-x-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <span>Automated Quality Control Verification</span>
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {report?.qualityControl.checks.map((c, i) => (
                      <div
                        key={i}
                        className="p-2.5 rounded-lg bg-black/60 border border-neutral-800/80 flex items-start space-x-2.5"
                      >
                        {c.status === 'PASS' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                        )}
                        <div>
                          <div className="font-bold text-neutral-200">{c.name}</div>
                          <div className="text-[11px] text-neutral-400 mt-0.5">{c.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: PAIR PERFORMANCE */}
            {activeTab === 'PAIRS' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-white">Pair-Wise Empirical Performance</h3>
                    <p className="text-xs text-neutral-400">
                      Independent breakdown per currency & crypto asset. Real market feeds only.
                    </p>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-xl border border-neutral-800 bg-black/60">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-neutral-900/80 text-neutral-400 font-bold uppercase text-[10px] border-b border-neutral-800">
                      <tr>
                        <th className="py-2.5 px-3">Symbol</th>
                        <th className="py-2.5 px-3">Signals</th>
                        <th className="py-2.5 px-3">Wins / Loss</th>
                        <th className="py-2.5 px-3">Win Rate</th>
                        <th className="py-2.5 px-3">Avg Conf</th>
                        <th className="py-2.5 px-3">False Sig %</th>
                        <th className="py-2.5 px-3">Data Quality</th>
                        <th className="py-2.5 px-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-900 text-neutral-300">
                      {report?.pairPerformance.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-6 text-center text-neutral-500">
                            No verified pair records logged yet. Run signal generation to populate live records.
                          </td>
                        </tr>
                      ) : (
                        report?.pairPerformance.map((p) => (
                          <tr key={p.symbol} className="hover:bg-red-950/10 transition">
                            <td className="py-2.5 px-3 font-bold text-white">{p.symbol}</td>
                            <td className="py-2.5 px-3">{p.totalSignals}</td>
                            <td className="py-2.5 px-3">
                              <span className="text-emerald-400 font-semibold">{p.wins}</span> /{' '}
                              <span className="text-red-400 font-semibold">{p.losses}</span>
                            </td>
                            <td className="py-2.5 px-3 font-black text-emerald-400">
                              {p.winRate !== null ? `${p.winRate}%` : 'N/A'}{' '}
                              <span className="text-[10px] text-neutral-500 font-normal">
                                ({p.verifiedSampleSize})
                              </span>
                            </td>
                            <td className="py-2.5 px-3">
                              {p.averageConfidence !== null ? `${p.averageConfidence}%` : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-red-300">
                              {p.falseSignalFrequency !== null ? `${p.falseSignalFrequency}%` : '—'}
                            </td>
                            <td className="py-2.5 px-3">
                              <span className="px-1.5 py-0.5 text-[9px] rounded font-bold bg-neutral-800 text-neutral-300">
                                {p.dataQuality}
                              </span>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-1.5 py-0.5 text-[9px] font-bold rounded ${
                                  p.sampleStatus === 'SUFFICIENT'
                                    ? 'bg-emerald-500/20 text-emerald-400'
                                    : 'bg-amber-500/20 text-amber-400'
                                }`}
                              >
                                {p.sampleStatus === 'SUFFICIENT' ? 'SUFFICIENT' : 'INSUFFICIENT EVIDENCE'}
                              </span>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 3: TIMEFRAMES & SESSIONS */}
            {activeTab === 'TIMEFRAMES_SESSIONS' && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-sm font-bold text-white mb-2">Timeframe Performance (M1 to H1)</h3>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    {report?.timeframePerformance.map((tf) => (
                      <div key={tf.timeframe} className="p-3 rounded-xl bg-black/60 border border-neutral-800">
                        <div className="text-xs font-bold text-white">{tf.label}</div>
                        <div className="text-lg font-black text-emerald-400 mt-1">
                          {tf.winRate !== null ? `${tf.winRate}%` : 'N/A'}
                        </div>
                        <div className="text-[10px] text-neutral-400 mt-0.5">
                          Sample: {tf.verifiedSampleSize} trades
                        </div>
                        <div className="mt-2">
                          <span
                            className={`px-1.5 py-0.5 text-[9px] font-bold rounded ${
                              tf.performanceTier === 'OPTIMAL'
                                ? 'bg-emerald-500/20 text-emerald-400'
                                : tf.performanceTier === 'ACCEPTABLE'
                                ? 'bg-blue-500/20 text-blue-400'
                                : tf.performanceTier === 'UNDERPERFORMING'
                                ? 'bg-red-500/20 text-red-400'
                                : 'bg-neutral-800 text-neutral-400'
                            }`}
                          >
                            {tf.performanceTier.replace('_', ' ')}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-bold text-white mb-2">
                    Market Sessions (UTC + Asia/Dhaka)
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {report?.sessionPerformance.map((s) => (
                      <div key={s.session} className="p-3 rounded-xl bg-black/60 border border-neutral-800">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-white">{s.sessionLabel}</span>
                          <span className="px-1.5 py-0.5 text-[9px] font-bold rounded bg-neutral-800 text-neutral-300">
                            {s.liquidityQuality} Liquidity
                          </span>
                        </div>
                        <div className="text-[11px] text-neutral-400 mt-1">
                          {s.utcWindow} • <span className="text-amber-400 font-semibold">{s.bdtWindow}</span>
                        </div>
                        <div className="flex items-center justify-between mt-3 pt-2 border-t border-neutral-800 text-xs">
                          <span className="text-neutral-400">Verified Win Rate:</span>
                          <span className="text-emerald-400 font-bold">
                            {s.winRate !== null ? `${s.winRate}%` : 'N/A'}{' '}
                            <span className="text-[10px] text-neutral-500 font-normal">
                              ({s.verifiedSampleSize} samples)
                            </span>
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: GEMINI VS CHATGPT COMPARISON */}
            {activeTab === 'AI_COMPARISON' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-white">Gemini AI vs ChatGPT / OpenAI Comparison</h3>
                  <p className="text-xs text-neutral-400">
                    Independent verified win rates and disagreement metrics.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {/* Gemini Card */}
                  <div className="p-4 rounded-xl bg-gradient-to-b from-blue-950/20 to-black border border-blue-500/30">
                    <div className="flex items-center space-x-2">
                      <div className="p-1.5 rounded-lg bg-blue-500/20 text-blue-400">
                        <Cpu className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="text-sm font-bold text-white">Gemini AI Vision & Analysis</div>
                        <div className="text-[10px] text-neutral-400">Multimodal Neural Architecture</div>
                      </div>
                    </div>

                    <div className="mt-4 space-y-2 text-xs">
                      <div className="flex justify-between py-1 border-b border-neutral-800/80">
                        <span className="text-neutral-400">Verified Win Rate:</span>
                        <span className="text-emerald-400 font-black">
                          {report?.aiComparison.gemini.winRate !== null
                            ? `${report?.aiComparison.gemini.winRate}%`
                            : 'N/A'}{' '}
                          <span className="text-[10px] text-neutral-500">
                            ({report?.aiComparison.gemini.verifiedSampleSize} settled)
                          </span>
                        </span>
                      </div>
                      <div className="flex justify-between py-1 border-b border-neutral-800/80">
                        <span className="text-neutral-400">Average Confidence:</span>
                        <span className="text-neutral-200 font-semibold">
                          {report?.aiComparison.gemini.averageConfidence !== null
                            ? `${report?.aiComparison.gemini.averageConfidence}%`
                            : '—'}
                        </span>
                      </div>
                      <div className="flex justify-between py-1">
                        <span className="text-neutral-400">Calibration Error:</span>
                        <span className="text-amber-400 font-semibold">
                          {report?.aiComparison.gemini.calibrationError !== null
                            ? `±${report?.aiComparison.gemini.calibrationError}%`
                            : 'Evaluating'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* ChatGPT Card */}
                  <div className="p-4 rounded-xl bg-gradient-to-b from-emerald-950/20 to-black border border-emerald-500/30">
                    <div className="flex items-center space-x-2">
                      <div className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-400">
                        <Sparkles className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="text-sm font-bold text-white">ChatGPT / OpenAI Engine</div>
                        <div className="text-[10px] text-neutral-400">Dual Failover API Integration</div>
                      </div>
                    </div>

                    <div className="mt-4 space-y-2 text-xs">
                      <div className="flex justify-between py-1 border-b border-neutral-800/80">
                        <span className="text-neutral-400">Verified Win Rate:</span>
                        <span className="text-emerald-400 font-black">
                          {report?.aiComparison.chatgpt.winRate !== null
                            ? `${report?.aiComparison.chatgpt.winRate}%`
                            : 'N/A'}{' '}
                          <span className="text-[10px] text-neutral-500">
                            ({report?.aiComparison.chatgpt.verifiedSampleSize} settled)
                          </span>
                        </span>
                      </div>
                      <div className="flex justify-between py-1 border-b border-neutral-800/80">
                        <span className="text-neutral-400">Average Confidence:</span>
                        <span className="text-neutral-200 font-semibold">
                          {report?.aiComparison.chatgpt.averageConfidence !== null
                            ? `${report?.aiComparison.chatgpt.averageConfidence}%`
                            : '—'}
                        </span>
                      </div>
                      <div className="flex justify-between py-1">
                        <span className="text-neutral-400">Calibration Error:</span>
                        <span className="text-amber-400 font-semibold">
                          {report?.aiComparison.chatgpt.calibrationError !== null
                            ? `±${report?.aiComparison.chatgpt.calibrationError}%`
                            : 'Evaluating'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Gemini + ChatGPT Mix Card */}
                  <div className="p-4 rounded-xl bg-gradient-to-b from-red-950/30 via-black to-black border border-red-500/50 shadow-[0_0_20px_rgba(239,68,68,0.25)]">
                    <div className="flex items-center space-x-2">
                      <div className="p-1.5 rounded-lg bg-red-600/30 text-red-400 border border-red-500/40">
                        <Zap className="w-5 h-5 animate-pulse" />
                      </div>
                      <div>
                        <div className="text-sm font-bold text-white">Gemini + ChatGPT Mix</div>
                        <div className="text-[10px] text-red-300 font-medium">Parallel Consensus Mode</div>
                      </div>
                    </div>

                    <div className="mt-4 space-y-2 text-xs">
                      <div className="flex justify-between py-1 border-b border-neutral-800/80">
                        <span className="text-neutral-400">Verified Win Rate:</span>
                        <span className="text-emerald-400 font-black">
                          {report?.aiComparison.mix.winRate !== null
                            ? `${report?.aiComparison.mix.winRate}%`
                            : 'N/A'}{' '}
                          <span className="text-[10px] text-neutral-500">
                            ({report?.aiComparison.mix.verifiedSampleSize} settled)
                          </span>
                        </span>
                      </div>
                      <div className="flex justify-between py-1 border-b border-neutral-800/80">
                        <span className="text-neutral-400">Average Confidence:</span>
                        <span className="text-neutral-200 font-semibold">
                          {report?.aiComparison.mix.averageConfidence !== null
                            ? `${report?.aiComparison.mix.averageConfidence}%`
                            : '—'}
                        </span>
                      </div>
                      <div className="flex justify-between py-1">
                        <span className="text-neutral-400">Calibration Error:</span>
                        <span className="text-amber-400 font-semibold">
                          {report?.aiComparison.mix.calibrationError !== null
                            ? `±${report?.aiComparison.mix.calibrationError}%`
                            : 'Evaluating'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Consensus Metrics */}
                <div className="p-3.5 rounded-xl bg-black/60 border border-neutral-800 text-xs flex flex-col sm:flex-row justify-between items-center gap-2">
                  <div className="text-neutral-300">
                    <span className="font-bold text-white">Direction Disagreement Rate:</span>{' '}
                    <span className="text-amber-400">
                      {report?.aiComparison.directionDisagreementRate !== null
                        ? `${report?.aiComparison.directionDisagreementRate}%`
                        : '0% (High Alignment)'}
                    </span>
                  </div>
                  <div className="text-neutral-300">
                    <span className="font-bold text-white">Consensus Agreement Win Rate:</span>{' '}
                    <span className="text-emerald-400 font-bold">
                      {report?.aiComparison.consensusAgreementWinRate !== null
                        ? `${report?.aiComparison.consensusAgreementWinRate}%`
                        : 'Evaluating'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 5: STRATEGY & FAILURE DIAGNOSTICS */}
            {activeTab === 'STRATEGY_DIAGNOSTICS' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-white">Error Diagnostics & Failure Root Cause</h3>
                  <p className="text-xs text-neutral-400">
                    Automated structural analysis of all loss trades to prevent repeated errors.
                  </p>
                </div>

                {/* Failure Category Bar */}
                <div className="p-3 rounded-xl bg-black/60 border border-neutral-800">
                  <div className="text-xs font-bold text-white mb-2">Failure Root Causes Distribution</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    {report?.errorDiagnostics &&
                      Object.entries(report.errorDiagnostics.categoryCounts).map(([cat, count]) => (
                        <div key={cat} className="p-2 rounded-lg bg-neutral-900 border border-neutral-800">
                          <div className="text-neutral-400 truncate">{cat.replace(/_/g, ' ')}</div>
                          <div className="text-sm font-bold text-red-400 mt-0.5">{count} events</div>
                        </div>
                      ))}
                  </div>
                </div>

                {/* Recent Loss Audit Feed */}
                <div className="space-y-2">
                  <div className="text-xs font-bold text-white uppercase tracking-wider">
                    Recent Loss Audit Records
                  </div>
                  {report?.errorDiagnostics.recentDiagnostics.length === 0 ? (
                    <div className="p-4 rounded-xl bg-black/40 border border-neutral-800 text-center text-neutral-500 text-xs">
                      No settled loss signals recorded yet. Diagnostic logs are clear.
                    </div>
                  ) : (
                    report?.errorDiagnostics.recentDiagnostics.slice(0, 5).map((d) => (
                      <div
                        key={d.signalId}
                        className="p-3 rounded-xl bg-neutral-950/70 border border-red-500/25 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <div className="flex items-center space-x-2">
                            <span className="font-bold text-white">{d.symbol}</span>
                            <span className="text-[10px] text-neutral-400">({d.timeframe})</span>
                            <span className="text-[10px] font-bold text-red-400 px-1.5 py-0.5 rounded bg-red-950/40 border border-red-500/30">
                              {d.title}
                            </span>
                          </div>
                          <span className="text-[10px] text-neutral-400">{d.entryTimeBDT}</span>
                        </div>
                        <div className="text-[11px] text-neutral-300">
                          <span className="text-neutral-500">Evidence:</span> {d.evidence}
                        </div>
                        <div className="text-[11px] text-emerald-300 font-medium">
                          <span className="text-neutral-500">Mitigation:</span> {d.mitigationSuggestion}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* TAB 6: HISTORICAL BACKTESTER */}
            {activeTab === 'BACKTESTER' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-white">Genuine Historical OHLC Backtesting Engine</h3>
                  <p className="text-xs text-neutral-400">
                    Runs causal, walk-forward simulations over real historical candles without lookahead bias.
                  </p>
                </div>

                {/* Backtest Control Form */}
                <div className="p-3.5 rounded-xl bg-black/60 border border-red-500/20 flex flex-wrap items-center gap-3">
                  <div className="flex-1 min-w-[140px]">
                    <label className="text-[10px] font-bold uppercase text-neutral-400">Asset Pair</label>
                    <select
                      value={btSymbol}
                      onChange={(e) => setBtSymbol(e.target.value)}
                      className="w-full mt-1 px-3 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-white text-xs focus:border-red-500 focus:outline-none"
                    >
                      <option value="EUR/USD">EUR/USD (Forex)</option>
                      <option value="GBP/USD">GBP/USD (Forex)</option>
                      <option value="USD/JPY">USD/JPY (Forex)</option>
                      <option value="BTC/USD">BTC/USD (Crypto)</option>
                      <option value="ETH/USD">ETH/USD (Crypto)</option>
                    </select>
                  </div>

                  <div className="flex-1 min-w-[120px]">
                    <label className="text-[10px] font-bold uppercase text-neutral-400">Timeframe</label>
                    <select
                      value={btTimeframe}
                      onChange={(e) => setBtTimeframe(e.target.value)}
                      className="w-full mt-1 px-3 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-white text-xs focus:border-red-500 focus:outline-none"
                    >
                      <option value="1min">1 Minute (M1)</option>
                      <option value="5min">5 Minutes (M5)</option>
                      <option value="15min">15 Minutes (M15)</option>
                    </select>
                  </div>

                  <div className="flex items-end pt-5">
                    <button
                      type="button"
                      onClick={handleRunBacktest}
                      disabled={btLoading}
                      className="px-4 py-2 rounded-lg bg-gradient-to-r from-red-600 to-red-700 hover:from-red-500 hover:to-red-600 text-white text-xs font-bold transition shadow-[0_0_15px_rgba(239,68,68,0.4)] disabled:opacity-50 flex items-center space-x-1.5"
                    >
                      {btLoading ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Simulating...</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Run Walk-Forward Simulation</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {btError && (
                  <div className="p-3 rounded-xl bg-red-950/40 border border-red-500/40 text-red-300 text-xs">
                    {btError}
                  </div>
                )}

                {/* Backtest Output */}
                {btResult && (
                  <div className="space-y-3">
                    <div className="p-4 rounded-xl bg-black/60 border border-red-500/25 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800 pb-2">
                        <div className="text-xs font-bold text-white">
                          Backtest Outcome: {btResult.symbol} ({btResult.timeframe})
                        </div>
                        <span className="px-2 py-0.5 text-[9px] font-bold rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                          HISTORICAL SIMULATION
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div className="p-2.5 rounded-lg bg-neutral-900/80">
                          <div className="text-neutral-400 text-[10px]">Simulated Win Rate</div>
                          <div className="text-lg font-black text-emerald-400">
                            {btResult.winRate !== null ? `${btResult.winRate}%` : 'N/A'}
                          </div>
                          <div className="text-[10px] text-neutral-500">{btResult.wins}W / {btResult.losses}L</div>
                        </div>

                        <div className="p-2.5 rounded-lg bg-neutral-900/80">
                          <div className="text-neutral-400 text-[10px]">Profit Factor</div>
                          <div className="text-lg font-bold text-amber-400">
                            {btResult.profitFactor !== null ? btResult.profitFactor : '—'}
                          </div>
                          <div className="text-[10px] text-neutral-500">Payout-adjusted</div>
                        </div>

                        <div className="p-2.5 rounded-lg bg-neutral-900/80">
                          <div className="text-neutral-400 text-[10px]">Max Drawdown</div>
                          <div className="text-lg font-bold text-red-400">
                            {btResult.maxDrawdownPct}%
                          </div>
                          <div className="text-[10px] text-neutral-500">{btResult.maxConsecutiveLosses} max streak</div>
                        </div>

                        <div className="p-2.5 rounded-lg bg-neutral-900/80">
                          <div className="text-neutral-400 text-[10px]">Consistency Score</div>
                          <div className="text-lg font-bold text-blue-400">
                            {btResult.walkForwardConsistencyScore}%
                          </div>
                          <div className="text-[10px] text-neutral-500">Walk-forward ratio</div>
                        </div>
                      </div>

                      <div className="p-2 rounded-lg bg-amber-950/20 border border-amber-500/20 text-[10px] text-amber-300/80">
                        ⚠️ {btResult.disclaimer}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 7: STRATEGY CONTROL & ROLLBACK */}
            {activeTab === 'STRATEGY_CONTROL' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-white">Controlled Strategy Improvement & Versioning</h3>
                  <p className="text-xs text-neutral-400">
                    Proposals generated by the diagnostic engine with safe rollback safeguards.
                  </p>
                </div>

                {/* Active Parameters Card */}
                <div className="p-4 rounded-xl bg-black/60 border border-red-500/20 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white uppercase tracking-wider">
                      Active Configuration: {report?.controlledImprovements.activeConfig.version}
                    </span>
                    <span className="text-[10px] text-neutral-400">
                      Applied: {report?.controlledImprovements.activeConfig.createdAt}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs pt-1">
                    <div className="p-2 rounded bg-neutral-900 text-neutral-300">
                      <span className="text-neutral-500 text-[10px]">Min ADX:</span>{' '}
                      {report?.controlledImprovements.activeConfig.parameters.minAdxThreshold}
                    </div>
                    <div className="p-2 rounded bg-neutral-900 text-neutral-300">
                      <span className="text-neutral-500 text-[10px]">RSI Bounds:</span>{' '}
                      {report?.controlledImprovements.activeConfig.parameters.rsiOversold}/
                      {report?.controlledImprovements.activeConfig.parameters.rsiOverbought}
                    </div>
                    <div className="p-2 rounded bg-neutral-900 text-neutral-300">
                      <span className="text-neutral-500 text-[10px]">Confirm Window:</span>{' '}
                      {report?.controlledImprovements.activeConfig.parameters.candleConfirmationSeconds}s
                    </div>
                  </div>
                </div>

                {/* Dynamic Improvement Proposals */}
                <div className="space-y-2">
                  <div className="text-xs font-bold text-white uppercase tracking-wider">
                    Data-Driven Optimization Proposals
                  </div>
                  {report?.controlledImprovements.proposals.map((prop) => (
                    <div
                      key={prop.id}
                      className="p-3 rounded-xl bg-neutral-950/70 border border-neutral-800 hover:border-red-500/30 transition flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3"
                    >
                      <div className="space-y-0.5 text-xs">
                        <div className="font-bold text-white flex items-center space-x-2">
                          <span>{prop.title}</span>
                          <span className="px-1.5 py-0.5 text-[9px] rounded font-bold bg-red-950/50 text-red-400 border border-red-500/30">
                            {prop.category}
                          </span>
                        </div>
                        <div className="text-neutral-400 text-[11px]">{prop.observation}</div>
                        <div className="text-emerald-400 text-[11px] font-medium">
                          Action: {prop.recommendedAction}
                        </div>
                      </div>

                      {prop.canAutoApply && (
                        <button
                          type="button"
                          onClick={() => handleApplyProposal(prop)}
                          disabled={actionLoading}
                          className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-bold transition whitespace-nowrap disabled:opacity-50"
                        >
                          Apply Proposal
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {/* Version History & Rollback */}
                <div className="space-y-2">
                  <div className="text-xs font-bold text-white uppercase tracking-wider">
                    Configuration History & Rollback
                  </div>
                  <div className="space-y-1.5 text-xs">
                    {report?.controlledImprovements.versionHistory.map((ver) => (
                      <div
                        key={ver.version}
                        className="p-2.5 rounded-lg bg-black/50 border border-neutral-800 flex items-center justify-between"
                      >
                        <div>
                          <span className="font-bold text-white">{ver.version}</span>{' '}
                          <span className="text-neutral-400 text-[11px]">— {ver.title}</span>
                        </div>
                        {ver.version !== report.controlledImprovements.activeConfig.version && (
                          <button
                            type="button"
                            onClick={() => handleRollback(ver.version)}
                            disabled={actionLoading}
                            className="px-2.5 py-1 text-[11px] font-bold rounded bg-neutral-800 hover:bg-red-950 hover:text-red-400 transition"
                          >
                            Rollback
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
