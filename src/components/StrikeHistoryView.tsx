import React, {useEffect, useMemo, useState} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  ImageDown,
  MinusCircle,
  RefreshCw,
  Repeat,
  ShieldCheck,
  ShieldX,
  Sigma,
  Trash2,
  Trophy,
  X,
  XCircle,
} from 'lucide-react';
import type {GeneratedSignal, SignalHistoryStats, SignalResultType} from '../types/trading';
import {apiRequest, clearAllSignalHistory, deleteSignalHistoryItem} from '../utils/api';
import {soundEngine} from '../utils/soundEngine';
import {
  formatDateSlashBDT,
  formatDateTimeBDT,
  formatTime24BDT,
  formatToBDT,
  getRelativeDayLabelBDT,
} from '../utils/timeFormat';
import {MarketLogo} from './MarketLogo';

interface StrikeHistoryViewProps {
  token: string;
  signals: GeneratedSignal[];
  stats: SignalHistoryStats | null;
  memberName?: string;
  sessionLabel?: string;
  onRefreshHistory: () => Promise<void>;
  onBatchSettled: (payload: {signals: GeneratedSignal[]; stats: SignalHistoryStats}) => void;
  onSignalUpdated: (updated: GeneratedSignal, stats?: SignalHistoryStats) => void;
  onSignalDeleted?: (deletedId: string, nextStats?: SignalHistoryStats, nextSignals?: GeneratedSignal[]) => void;
  onSignalsCleared?: (nextStats?: SignalHistoryStats) => void;
  onOpenAccuracyAudit?: () => void;
}

type HistoryFilter = 'ALL' | 'WIN' | 'LOSS' | 'DRAW' | 'PENDING' | 'UNVERIFIED';

function isLegacyOtcRecord(sig: GeneratedSignal): boolean {
  const sym = (sig.symbol || '').toUpperCase();
  return (
    sig.marketType === 'OTC' ||
    sig.venue === 'QUOTEX_OTC' ||
    sig.dataSource === 'OTCHARTS' ||
    sym.includes('OTC')
  );
}

function sanitizeRealPair(symbol: string): string {
  return symbol
    .replace(/\s*\(OTC\)\s*/gi, '')
    .replace(/[_-]OTC$/i, '')
    .replace(/\s+OTC$/i, '')
    .trim();
}

function getEffectiveResultType(sig: GeneratedSignal): SignalResultType {
  if (sig.direction === 'NO TRADE' || !Number.isFinite(sig.entryPrice) || sig.entryPrice <= 0) {
    return 'NO_DATA';
  }
  if (
    sig.resultType === 'DIRECT_WIN' ||
    sig.resultType === 'MTG_WIN' ||
    sig.resultType === 'LOSS' ||
    sig.resultType === 'DRAW' ||
    sig.resultType === 'UNVERIFIED'
  ) {
    return sig.resultType;
  }
  if (sig.outcome === 'WIN') return 'DIRECT_WIN';
  if (sig.outcome === 'LOSS') return 'LOSS';
  if (sig.outcome === 'DRAW' || sig.outcome === 'NEUTRAL') return 'DRAW';
  if (sig.outcome === 'UNVERIFIED') return 'UNVERIFIED';
  return 'PENDING';
}

function computeClientStatsFallback(signals: GeneratedSignal[]): SignalHistoryStats {
  let directWins = 0;
  let mtgWins = 0;
  let losses = 0;
  let drawsCount = 0;
  let pendingCount = 0;
  let unverifiedCount = 0;
  let noDataCount = 0;

  for (const s of signals) {
    const rt = getEffectiveResultType(s);
    if (rt === 'DIRECT_WIN') directWins += 1;
    else if (rt === 'MTG_WIN') mtgWins += 1;
    else if (rt === 'LOSS') losses += 1;
    else if (rt === 'DRAW') drawsCount += 1;
    else if (rt === 'UNVERIFIED') unverifiedCount += 1;
    else if (rt === 'NO_DATA') noDataCount += 1;
    else pendingCount += 1;
  }

  const totalWins = directWins + mtgWins;
  const settledCount = totalWins + losses;
  return {
    totalSignals: signals.length,
    directWins,
    mtgWins,
    totalWins,
    losses,
    drawsCount,
    pendingCount,
    unverifiedCount,
    noDataCount,
    settledCount,
    winRate: settledCount > 0 ? Number(((totalWins / settledCount) * 100).toFixed(1)) : null,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export const StrikeHistoryView: React.FC<StrikeHistoryViewProps> = ({
  token,
  signals,
  stats,
  memberName,
  sessionLabel,
  onRefreshHistory,
  onBatchSettled,
  onSignalUpdated,
  onSignalDeleted,
  onSignalsCleared,
  onOpenAccuracyAudit,
}) => {
  const [filter, setFilter] = useState<HistoryFilter>('ALL');
  const [selectedDate, setSelectedDate] = useState<string>('ALL');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [submittingOutcomeId, setSubmittingOutcomeId] = useState<string | null>(null);
  const [settlingAll, setSettlingAll] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [savingImage, setSavingImage] = useState(false);
  const [pendingDeleteSignal, setPendingDeleteSignal] = useState<GeneratedSignal | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showClearAllModal, setShowClearAllModal] = useState(false);
  const [isClearingAll, setIsClearingAll] = useState(false);
  const [actionSuccessMessage, setActionSuccessMessage] = useState<string | null>(null);

  const realSignals = useMemo(
    () => signals.filter((s) => !isLegacyOtcRecord(s)),
    [signals],
  );

  const availableDates = useMemo(() => {
    const todaySlash = formatDateSlashBDT(Date.now());
    const set = new Set<string>();
    if (todaySlash) set.add(todaySlash);
    for (const s of realSignals) {
      const d = formatDateSlashBDT(s.entryTime || s.createdAt);
      if (d) set.add(d);
    }
    return Array.from(set);
  }, [realSignals]);

  const dateFilteredSignals = useMemo(() => {
    if (selectedDate === 'ALL') return realSignals;
    return realSignals.filter((s) => formatDateSlashBDT(s.entryTime || s.createdAt) === selectedDate);
  }, [realSignals, selectedDate]);

  const summary = useMemo(() => {
    const hadFilteredOtc = realSignals.length !== signals.length;
    if (selectedDate === 'ALL' && !hadFilteredOtc && stats) {
      return stats;
    }
    return computeClientStatsFallback(dateFilteredSignals);
  }, [selectedDate, realSignals.length, signals.length, stats, dateFilteredSignals]);

  const expiredPendingCount = useMemo(
    () =>
      realSignals.filter(
        (s) => getEffectiveResultType(s) === 'PENDING' && Date.now() >= new Date(s.expiresAt).getTime(),
      ).length,
    [realSignals],
  );

  useEffect(() => {
    if (!actionSuccessMessage) return;
    const timer = setTimeout(() => {
      setActionSuccessMessage(null);
    }, 4500);
    return () => clearTimeout(timer);
  }, [actionSuccessMessage]);

  const hasAnyPending = useMemo(
    () =>
      summary.pendingCount > 0 ||
      realSignals.some((s) => getEffectiveResultType(s) === 'PENDING'),
    [summary.pendingCount, realSignals],
  );

  // Immediately sync & trigger server-side expiry verification whenever History opens
  useEffect(() => {
    void Promise.resolve(onRefreshHistory()).catch(() => {});
  }, [onRefreshHistory]);

  // Automatic client-side refresh every 10s (and on tab focus) while any PENDING signal exists so WIN/LOSS updates appear live
  useEffect(() => {
    if (!hasAnyPending) return;
    let inFlight = false;
    const triggerRefresh = () => {
      if (inFlight || (typeof document !== 'undefined' && document.hidden)) return;
      inFlight = true;
      void Promise.resolve(onRefreshHistory())
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };
    const timer = window.setInterval(triggerRefresh, 10_000);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        triggerRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [hasAnyPending, onRefreshHistory]);

  const filteredSignals = useMemo(() => {
    return dateFilteredSignals.filter((s) => {
      const rt = getEffectiveResultType(s);
      if (filter === 'WIN') return rt === 'DIRECT_WIN' || rt === 'MTG_WIN';
      if (filter === 'LOSS') return rt === 'LOSS';
      if (filter === 'DRAW') return rt === 'DRAW';
      if (filter === 'PENDING') return rt === 'PENDING';
      if (filter === 'UNVERIFIED') return rt === 'UNVERIFIED' || rt === 'NO_DATA';
      return true;
    });
  }, [dateFilteredSignals, filter]);

  const traderDisplayName = memberName?.trim() || sessionLabel?.trim() || 'Verified Trader';

  const handleConfirmDeleteSingle = async () => {
    if (!pendingDeleteSignal) return;
    setIsDeleting(true);
    setVerifyError(null);
    const targetId = pendingDeleteSignal.id;
    try {
      const res = await deleteSignalHistoryItem<GeneratedSignal, SignalHistoryStats>(targetId, token);
      soundEngine.play('click');
      setPendingDeleteSignal(null);
      setActionSuccessMessage('Signal record deleted successfully.');
      onSignalDeleted?.(targetId, res.stats, res.signals);
    } catch (err) {
      soundEngine.play('keyError');
      setVerifyError(err instanceof Error ? err.message : 'Unable to delete signal record.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleConfirmClearAll = async () => {
    setIsClearingAll(true);
    setVerifyError(null);
    try {
      const res = await clearAllSignalHistory<GeneratedSignal, SignalHistoryStats>(token);
      soundEngine.play('scanComplete');
      setShowClearAllModal(false);
      setActionSuccessMessage(res.message || 'All History Cleared Successfully!');
      onSignalsCleared?.(res.stats);
    } catch (err) {
      soundEngine.play('keyError');
      setVerifyError(err instanceof Error ? err.message : 'Unable to clear signal history.');
    } finally {
      setIsClearingAll(false);
    }
  };

  const handleManualOutcome = async (
    sig: GeneratedSignal,
    outcome: 'WIN' | 'LOSS' | 'DRAW',
    resultType?: 'DIRECT_WIN' | 'MTG_WIN' | 'LOSS' | 'DRAW',
  ) => {
    soundEngine.play('click');
    setSubmittingOutcomeId(sig.id);
    setVerifyError(null);
    try {
      const res = await apiRequest<{signal: GeneratedSignal; stats?: SignalHistoryStats; duplicatePrevented?: boolean}>(
        `/api/signals/${sig.id}/result`,
        {
          method: 'POST',
          token,
          body: {
            outcome,
            resultType: resultType || (outcome === 'WIN' ? 'DIRECT_WIN' : outcome === 'LOSS' ? 'LOSS' : 'DRAW'),
          },
        },
      );
      soundEngine.play('scanComplete');
      const label = outcome === 'WIN' ? (resultType === 'MTG_WIN' ? 'MTG 1 WIN' : 'DIRECT WIN') : outcome;
      setActionSuccessMessage(`Signal for ${sig.symbol} marked as ${label}.`);
      onSignalUpdated(res.signal, res.stats);
    } catch (err) {
      soundEngine.play('keyError');
      setVerifyError(err instanceof Error ? err.message : 'Unable to record signal outcome.');
    } finally {
      setSubmittingOutcomeId(null);
    }
  };

  const handleVerify = async (sig: GeneratedSignal) => {
    soundEngine.play('click');
    setVerifyingId(sig.id);
    setVerifyError(null);
    try {
      const res = await apiRequest<{signal: GeneratedSignal; stats?: SignalHistoryStats; notice?: string; settled?: boolean}>(
        `/api/signals/${sig.id}/verify`,
        {
          method: 'POST',
          token,
        },
      );
      soundEngine.play('scanComplete');
      if (res.notice && !res.settled) {
        setActionSuccessMessage(res.notice);
      } else {
        setActionSuccessMessage(`Automatic verification completed for ${sig.symbol}.`);
      }
      onSignalUpdated(res.signal, res.stats);
    } catch (err) {
      soundEngine.play('keyError');
      setVerifyError(err instanceof Error ? err.message : 'Unable to verify signal outcome.');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleSettleExpired = async () => {
    soundEngine.play('click');
    setSettlingAll(true);
    setVerifyError(null);
    try {
      const res = await apiRequest<{
        settledCount: number;
        signals: GeneratedSignal[];
        stats: SignalHistoryStats;
      }>('/api/signals/settle', {
        method: 'POST',
        token,
      });
      soundEngine.play('scanComplete');
      onBatchSettled({signals: res.signals, stats: res.stats});
    } catch (err) {
      soundEngine.play('keyError');
      setVerifyError(err instanceof Error ? err.message : 'Unable to settle expired signals.');
    } finally {
      setSettlingAll(false);
    }
  };

  const handleSaveSnapshot = async () => {
    if (savingImage) return;
    soundEngine.play('click');
    setSavingImage(true);
    try {
      const rows = filteredSignals.slice(0, 8);
      const width = 900;
      const height = 560 + rows.length * 76;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setSavingImage(false);
        return;
      }

      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, '#2a060c');
      bgGrad.addColorStop(0.35, '#120407');
      bgGrad.addColorStop(1, '#070305');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Header branding
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 34px sans-serif';
      ctx.fillText('DRACO AI', 48, 72);

      ctx.fillStyle = '#ef4444';
      ctx.font = 'bold 28px sans-serif';
      ctx.fillText('Live Signal', 48, 128);
      ctx.fillStyle = '#ffffff';
      ctx.fillText('History', 206, 128);

      ctx.fillStyle = '#d4d4d8';
      ctx.font = '18px sans-serif';
      ctx.fillText(`Trader: ${traderDisplayName}  ·  ${selectedDate === 'ALL' ? 'All Dates' : selectedDate}`, 48, 164);

      // Win rate circle
      const cx = 148;
      const cy = 284;
      const radius = 84;
      ctx.lineWidth = 14;
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();

      const pct = summary.winRate !== null ? Math.max(0, Math.min(100, summary.winRate)) : 0;
      ctx.strokeStyle = pct >= 50 ? '#10f08b' : pct >= 35 ? '#f59e0b' : '#ef4444';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * pct) / 100);
      ctx.stroke();

      ctx.fillStyle = pct >= 50 ? '#10f08b' : '#ffffff';
      ctx.font = 'bold 38px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(summary.winRate !== null ? `${Math.round(summary.winRate)}%` : '—', cx, cy + 8);
      ctx.fillStyle = '#a1a1aa';
      ctx.font = '13px sans-serif';
      ctx.fillText('WIN RATE', cx, cy + 34);
      ctx.textAlign = 'left';

      // KPI Summary right side
      const kpis = [
        {label: 'Total signals', val: String(summary.totalSignals), color: '#ffffff'},
        {label: 'Direct wins', val: String(summary.directWins), color: '#10f08b'},
        {label: 'MTG wins', val: String(summary.mtgWins), color: '#38bdf8'},
        {label: 'Losses', val: String(summary.losses), color: '#f87171'},
      ];
      kpis.forEach((k, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const kx = 290 + col * 285;
        const ky = 205 + row * 94;
        ctx.fillStyle = 'rgba(255,255,255,0.04)';
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 1.5;
        drawRoundedRect(ctx, kx, ky, 268, 78, 16);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = k.color;
        ctx.font = 'bold 30px sans-serif';
        ctx.fillText(k.val, kx + 22, ky + 38);
        ctx.fillStyle = '#a1a1aa';
        ctx.font = '15px sans-serif';
        ctx.fillText(k.label, kx + 22, ky + 62);
      });

      // Rows
      let ry = 438;
      ctx.fillStyle = '#a1a1aa';
      ctx.font = '15px sans-serif';
      ctx.fillText('Time', 58, ry);
      ctx.fillText('Market', 210, ry);
      ctx.fillText('Direction', 510, ry);
      ctx.fillText('Result', 720, ry);
      ry += 22;

      rows.forEach((s) => {
        const rt = getEffectiveResultType(s);
        const resLabel =
          rt === 'DIRECT_WIN'
            ? 'Direct win'
            : rt === 'MTG_WIN'
            ? 'MTG 1 win'
            : rt === 'LOSS'
            ? 'Loss'
            : rt === 'DRAW'
            ? 'Draw'
            : rt === 'PENDING'
            ? 'Pending'
            : 'Unverified';
        ctx.fillStyle = 'rgba(255,255,255,0.035)';
        ctx.strokeStyle = 'rgba(239,68,68,0.22)';
        drawRoundedRect(ctx, 48, ry, width - 96, 62, 14);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 20px sans-serif';
        ctx.fillText(formatTime24BDT(s.entryTime || s.createdAt), 66, ry + 30);
        ctx.fillStyle = '#a1a1aa';
        ctx.font = '13px sans-serif';
        ctx.fillText(getRelativeDayLabelBDT(s.entryTime || s.createdAt), 66, ry + 49);

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 19px sans-serif';
        ctx.fillText(sanitizeRealPair(s.symbol), 210, ry + 38);

        ctx.fillStyle = s.direction === 'CALL' ? '#34d399' : s.direction === 'PUT' ? '#f87171' : '#d4d4d8';
        ctx.font = 'bold 18px sans-serif';
        ctx.fillText(s.direction, 510, ry + 38);

        ctx.fillStyle =
          rt === 'DIRECT_WIN'
            ? '#10f08b'
            : rt === 'MTG_WIN'
            ? '#38bdf8'
            : rt === 'LOSS'
            ? '#f87171'
            : '#d4d4d8';
        ctx.font = 'bold 16px sans-serif';
        ctx.fillText(resLabel, 720, ry + 38);
        ry += 76;
      });

      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.download = `draco-signal-history-${selectedDate === 'ALL' ? 'all' : selectedDate.replace(/\//g, '-')}.png`;
      link.href = dataUrl;
      link.click();
      setActionSuccessMessage('Signal history report saved as PNG.');
    } catch {
      setVerifyError('Unable to export PNG snapshot.');
    } finally {
      setSavingImage(false);
    }
  };

  const totalForRatio = Math.max(1, summary.totalSignals);
  const directBarPct = Math.min(100, Math.round((summary.directWins / totalForRatio) * 100));
  const mtgBarPct = Math.min(100, Math.round((summary.mtgWins / totalForRatio) * 100));
  const lossBarPct = Math.min(100, Math.round((summary.losses / totalForRatio) * 100));
  const totalBarPct = summary.totalSignals > 0 ? 100 : 0;

  const ringRadius = 56;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const winRatePct = summary.winRate !== null ? Math.max(0, Math.min(100, summary.winRate)) : 0;
  const ringDashOffset = ringCircumference * (1 - winRatePct / 100);
  const ringColor =
    summary.winRate === null
      ? '#52525b'
      : summary.winRate >= 55
      ? '#10f08b'
      : summary.winRate >= 40
      ? '#f59e0b'
      : '#ef4444';

  return (
    <div className="space-y-4">
      {/* HERO CONTAINER: Branding, Date Dropdown + Save, Miles Morales Artwork, Win Rate Ring */}
      <section className="relative rounded-3xl bg-gradient-to-b from-[#2b070e] via-[#150408] to-[#0a0305] border border-red-500/35 p-4 sm:p-5 overflow-hidden shadow-[0_0_40px_rgba(220,38,38,0.2),inset_0_1px_0_rgba(255,255,255,0.08)]">
        {/* Top-Right Blended Spider-Man (Miles Morales) Artwork */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-3 -right-4 w-[58%] max-w-[260px] h-[255px] sm:h-[285px] overflow-hidden z-0 select-none"
        >
          <img
            src="/assets/spider-history.png"
            alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover object-top opacity-90"
            style={{
              maskImage:
                'radial-gradient(ellipse 74% 72% at 62% 44%, rgba(0,0,0,0.95) 38%, rgba(0,0,0,0.4) 70%, transparent 96%)',
              WebkitMaskImage:
                'radial-gradient(ellipse 74% 72% at 62% 44%, rgba(0,0,0,0.95) 38%, rgba(0,0,0,0.4) 70%, transparent 96%)',
            }}
          />
        </div>

        {/* Row 1: Logo + DRACO AI | Date Dropdown & Save Button */}
        <div className="relative z-20 flex items-start justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full p-0.5 bg-gradient-to-br from-red-500/80 via-rose-500/40 to-black border border-red-400/50 shadow-[0_0_22px_rgba(220,38,38,0.45)] shrink-0 overflow-hidden">
              <img
                src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
                alt="DRACO AI"
                className="w-full h-full rounded-full object-cover bg-black"
              />
            </div>
            <div className="min-w-0">
              <span className="font-display text-xl sm:text-2xl font-black tracking-wider text-white drop-shadow-[0_2px_10px_rgba(255,255,255,0.2)] block leading-none">
                DRACO Ai
              </span>
              <span className="text-[10px] font-mono-tabular uppercase tracking-[0.2em] text-red-300/75 block mt-1">
                REAL MARKET TERMINAL
              </span>
            </div>
          </div>

          <div className="flex flex-col items-end gap-2 shrink-0">
            <div className="relative">
              <select
                aria-label="Filter signal history by date"
                value={selectedDate}
                onChange={(e) => {
                  soundEngine.play('click');
                  setSelectedDate(e.target.value);
                }}
                className="appearance-none min-h-[38px] pl-3.5 pr-8 py-1.5 rounded-full bg-[#19080c]/90 hover:bg-[#240b11] border border-red-500/45 text-xs font-mono-tabular font-semibold text-white cursor-pointer shadow-[0_0_16px_rgba(220,38,38,0.2)] focus:outline-none focus:border-red-400"
              >
                <option value="ALL" className="bg-[#120407] text-white">
                  All Dates
                </option>
                {availableDates.map((d) => (
                  <option key={d} value={d} className="bg-[#120407] text-white">
                    {d}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none w-3.5 h-3.5 text-zinc-300 absolute right-2.5 top-1/2 -translate-y-1/2" />
            </div>

            <button
              type="button"
              disabled={savingImage}
              onClick={() => void handleSaveSnapshot()}
              className="min-h-[36px] px-3.5 py-1.5 rounded-full bg-[#19080c]/90 hover:bg-[#2a0c13] border border-red-500/40 text-xs font-semibold text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer shadow-[0_0_14px_rgba(220,38,38,0.18)] disabled:opacity-60 transition-colors"
            >
              <ImageDown className="w-3.5 h-3.5 text-red-300" />
              <span>{savingImage ? 'Saving...' : 'Save'}</span>
            </button>
          </div>
        </div>

        {/* Row 2: Live Signal History Title + Trader Name */}
        <div className="relative z-10 mt-5">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-wide leading-tight">
            <span className="text-red-500">Live Signal </span>
            <span className="text-white">History</span>
          </h1>
          <div className="flex items-center gap-2 mt-1">
            <span className="w-2 h-2 rounded-full bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.9)] shrink-0" />
            <span className="text-xs font-medium text-zinc-300 truncate">{traderDisplayName}</span>
          </div>
        </div>

        {/* Row 3: Large Circular Animated Win Rate Ring + Signals/Wins Vertical Counters */}
        <div className="relative z-10 mt-5 flex items-center gap-5 sm:gap-7">
          <div className="relative w-32 h-32 sm:w-36 sm:h-36 shrink-0 flex items-center justify-center">
            <svg viewBox="0 0 132 132" className="w-full h-full -rotate-90" aria-hidden="true">
              <circle
                cx="66"
                cy="66"
                r={ringRadius}
                fill="rgba(8, 3, 5, 0.72)"
                stroke="rgba(255, 255, 255, 0.08)"
                strokeWidth="10"
              />
              <circle
                cx="66"
                cy="66"
                r={ringRadius}
                fill="none"
                stroke={ringColor}
                strokeWidth="10"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringDashOffset}
                style={{
                  transition: 'stroke-dashoffset 650ms cubic-bezier(0.16, 1, 0.3, 1), stroke 300ms ease',
                  filter:
                    summary.winRate !== null && summary.winRate >= 55
                      ? 'drop-shadow(0 0 10px rgba(16, 240, 139, 0.55))'
                      : 'drop-shadow(0 0 8px rgba(239, 68, 68, 0.45))',
                }}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
              <span
                className="font-mono-tabular text-2xl sm:text-3xl font-extrabold leading-none tracking-tight"
                style={{color: summary.winRate === null ? '#e4e4e7' : ringColor}}
              >
                {summary.winRate !== null
                  ? `${Number.isInteger(summary.winRate) ? summary.winRate : summary.winRate.toFixed(1)}%`
                  : '—'}
              </span>
              <span className="text-[10px] font-mono-tabular tracking-[0.2em] uppercase text-zinc-400 mt-1.5">
                WIN RATE
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-3.5 font-mono-tabular">
            <div className="flex items-center gap-3 pl-3 border-l-2 border-zinc-600/80">
              <div>
                <div className="text-xl sm:text-2xl font-extrabold text-white leading-none">
                  {summary.totalSignals}
                </div>
                <div className="text-xs text-zinc-400 mt-1">Signals</div>
              </div>
            </div>
            <div className="flex items-center gap-3 pl-3 border-l-2 border-emerald-400">
              <div>
                <div className="text-xl sm:text-2xl font-extrabold text-emerald-400 leading-none">
                  {summary.totalWins}
                </div>
                <div className="text-xs text-zinc-400 mt-1">Wins</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2-COLUMN STATISTICS CARDS (Total signals, Direct wins, MTG wins, Losses) */}
      <section className="grid grid-cols-2 gap-2.5 sm:gap-3">
        {/* Card 1: Total signals */}
        <div className="rounded-2xl bg-[#11080a]/95 border border-white/12 p-3.5 space-y-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/8 border border-white/12 flex items-center justify-center shrink-0 text-zinc-200">
              <Sigma className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <span className="font-mono-tabular text-2xl font-extrabold text-white leading-none block">
                {summary.totalSignals}
              </span>
              <span className="text-xs text-zinc-400 mt-1 block truncate">Total signals</span>
            </div>
          </div>
          <div className="h-1 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-white transition-all duration-500"
              style={{width: `${totalBarPct}%`}}
            />
          </div>
        </div>

        {/* Card 2: Direct wins */}
        <div className="rounded-2xl bg-[#0b1310]/95 border border-emerald-500/25 p-3.5 space-y-3 shadow-[inset_0_1px_0_rgba(16,185,129,0.08)]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0 text-emerald-400">
              <Trophy className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <span className="font-mono-tabular text-2xl font-extrabold text-emerald-400 leading-none block">
                {summary.directWins}
              </span>
              <span className="text-xs text-zinc-400 mt-1 block truncate">Direct wins</span>
            </div>
          </div>
          <div className="h-1 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-400 transition-all duration-500"
              style={{width: `${directBarPct}%`}}
            />
          </div>
        </div>

        {/* Card 3: MTG wins */}
        <div className="rounded-2xl bg-[#0a1019]/95 border border-sky-500/25 p-3.5 space-y-3 shadow-[inset_0_1px_0_rgba(56,189,248,0.08)]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/35 flex items-center justify-center shrink-0 text-sky-400">
              <Repeat className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <span className="font-mono-tabular text-2xl font-extrabold text-sky-400 leading-none block">
                {summary.mtgWins}
              </span>
              <span className="text-xs text-zinc-400 mt-1 block truncate">MTG wins</span>
            </div>
          </div>
          <div className="h-1 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-sky-400 transition-all duration-500"
              style={{width: `${mtgBarPct}%`}}
            />
          </div>
        </div>

        {/* Card 4: Losses */}
        <div className="rounded-2xl bg-[#16080b]/95 border border-red-500/25 p-3.5 space-y-3 shadow-[inset_0_1px_0_rgba(239,68,68,0.08)]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/35 flex items-center justify-center shrink-0 text-red-400">
              <ShieldX className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <span className="font-mono-tabular text-2xl font-extrabold text-red-400 leading-none block">
                {summary.losses}
              </span>
              <span className="text-xs text-zinc-400 mt-1 block truncate">Losses</span>
            </div>
          </div>
          <div className="h-1 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full bg-red-500 transition-all duration-500"
              style={{width: `${lossBarPct}%`}}
            />
          </div>
        </div>
      </section>

      {/* COMPACT TOOLBAR: Outcome Filters + Audit / Verify / Clear All / Refresh */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {(['ALL', 'WIN', 'LOSS', 'DRAW', 'PENDING', 'UNVERIFIED'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  soundEngine.play('click');
                  setFilter(tab);
                }}
                className={`px-3 py-2 rounded-xl text-[11px] font-mono-tabular font-semibold whitespace-nowrap shrink-0 min-h-[38px] transition-colors cursor-pointer ${
                  filter === tab
                    ? 'bg-red-600 text-white shadow-[0_0_14px_rgba(220,38,38,0.45)]'
                    : 'bg-white/5 text-zinc-400 hover:text-white border border-white/10'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {onOpenAccuracyAudit && (
              <button
                type="button"
                onClick={() => {
                  soundEngine.play('click');
                  onOpenAccuracyAudit();
                }}
                className="min-h-[38px] px-3 rounded-xl bg-red-950/50 hover:border-red-500/60 border border-red-500/35 text-[11px] font-semibold text-red-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-red-400" />
                <span>Audit</span>
              </button>
            )}

            {expiredPendingCount > 0 && (
              <button
                type="button"
                disabled={settlingAll}
                onClick={() => void handleSettleExpired()}
                className="min-h-[38px] px-3 rounded-xl bg-red-600/20 hover:bg-red-600/35 border border-red-500/45 text-[11px] font-semibold text-red-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <ShieldCheck className={`w-3.5 h-3.5 text-red-400 ${settlingAll ? 'animate-pulse' : ''}`} />
                <span>{settlingAll ? 'Checking...' : `Verify (${expiredPendingCount})`}</span>
              </button>
            )}

            {realSignals.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  soundEngine.play('warning');
                  setShowClearAllModal(true);
                }}
                className="min-h-[38px] px-3 rounded-xl bg-red-950/40 hover:bg-red-900/60 border border-red-500/35 text-[11px] font-semibold text-red-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 text-red-400" />
                <span>Clear</span>
              </button>
            )}

            <button
              type="button"
              aria-label="Refresh signal history"
              onClick={async () => {
                soundEngine.play('click');
                setRefreshing(true);
                await onRefreshHistory();
                setRefreshing(false);
              }}
              className="w-[38px] h-[38px] rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-200 cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-red-400' : ''}`} />
            </button>
          </div>
        </div>
      </div>

      {/* Success Notification Banner */}
      {actionSuccessMessage && (
        <div className="rounded-2xl bg-emerald-500/15 border border-emerald-500/40 p-3.5 text-xs text-emerald-200 flex items-center justify-between gap-3 shadow-[0_0_20px_rgba(16,185,129,0.25)] animate-in fade-in duration-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="font-semibold tracking-wide">{actionSuccessMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionSuccessMessage(null)}
            className="text-emerald-400 hover:text-white p-1 rounded-lg cursor-pointer"
            aria-label="Dismiss notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {verifyError && (
        <div className="rounded-2xl bg-red-500/15 border border-red-500/40 p-3.5 text-xs text-red-200">
          {verifyError}
        </div>
      )}

      {/* SIGNAL HISTORY TABLE LIST (Time | Market | Direction | Result) */}
      <div className="space-y-2.5">
        {filteredSignals.length > 0 && (
          <div className="grid grid-cols-12 items-center px-3.5 pt-1 text-[11px] font-medium text-zinc-500">
            <span className="col-span-2">Time</span>
            <span className="col-span-5 pl-1">Market</span>
            <span className="col-span-2 text-center">Direction</span>
            <span className="col-span-3 text-right">Result</span>
          </div>
        )}

        {filteredSignals.length === 0 ? (
          <div className="ra-glass-subtle rounded-3xl p-8 text-center text-sm text-zinc-400">
            {realSignals.length === 0
              ? 'No signals recorded yet. Tap the center Scan button to analyze a live real-market pair.'
              : `No signals match the selected filters.`}
          </div>
        ) : (
          filteredSignals.map((sig) => {
            const cleanSymbol = sanitizeRealPair(sig.symbol);
            const refPrice = sig.entryPrice > 0 ? sig.entryPrice : sig.exitPrice ?? sig.verifiedPrice ?? 0;
            const decimals = refPrice > 0 ? (refPrice < 10 ? 5 : refPrice < 500 ? 3 : 2) : 5;
            const expMs = Date.parse(sig.expiresAt);
            const expiryPassed = Number.isFinite(expMs) && Date.now() >= expMs;
            const rt = getEffectiveResultType(sig);
            const isExpanded = expandedId === sig.id;
            const entryIso = sig.entryTime || sig.createdAt;
            const entryClock24 = formatTime24BDT(entryIso);
            const entryDayLabel = getRelativeDayLabelBDT(entryIso);
            const expiryTimeStr = sig.expiresAtBDT || formatToBDT(sig.expiresAt);
            const displayedExitPrice = sig.exitPrice ?? sig.verifiedPrice;
            const actualProvider = sig.verificationProviderLabel || sig.dataSourceLabel || 'REAL MARKET';
            const aiSource =
              sig.aiProviderLabel ||
              sig.analysisSource ||
              (sig.geminiStatus === 'VERIFIED' ? 'Gemini AI' : 'Technical Engine');

            return (
              <article
                key={sig.id}
                className="rounded-2xl bg-[#110709]/92 border border-red-500/22 hover:border-red-500/45 transition-colors overflow-hidden shadow-[0_6px_18px_rgba(0,0,0,0.35)]"
              >
                {/* Compact Row Matching Screenshot */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    soundEngine.play('click');
                    setExpandedId((prev) => (prev === sig.id ? null : sig.id));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setExpandedId((prev) => (prev === sig.id ? null : sig.id));
                    }
                  }}
                  className="grid grid-cols-12 items-center gap-1.5 px-3.5 py-3 cursor-pointer min-h-[60px]"
                >
                  {/* Time */}
                  <div className="col-span-2 min-w-0">
                    <span className="font-mono-tabular text-sm font-bold text-white block leading-tight">
                      {entryClock24}
                    </span>
                    <span className="text-[10px] text-zinc-400 block truncate mt-0.5">{entryDayLabel}</span>
                  </div>

                  {/* Market */}
                  <div className="col-span-5 flex items-center gap-2 min-w-0 pl-1">
                    <MarketLogo symbol={cleanSymbol} size="sm" />
                    <span className="font-mono-tabular text-xs sm:text-sm font-bold text-white truncate">
                      {cleanSymbol}
                    </span>
                  </div>

                  {/* Direction */}
                  <div className="col-span-2 flex items-center justify-center">
                    <span
                      className={`inline-flex items-center gap-0.5 font-mono-tabular text-[11px] font-extrabold tracking-wide ${
                        sig.direction === 'PUT' ? 'text-red-400' : 'text-emerald-400'
                      }`}
                    >
                      {sig.direction === 'PUT' ? (
                        <ArrowDownRight className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{sig.direction === 'PUT' ? 'PUT' : 'CALL'}</span>
                    </span>
                  </div>

                  {/* Result Pill */}
                  <div className="col-span-3 flex items-center justify-end gap-1">
                    {rt === 'DIRECT_WIN' && (
                      <span className="px-2.5 py-1 rounded-full bg-emerald-950/70 border border-emerald-500/55 text-[11px] font-semibold text-emerald-300 whitespace-nowrap">
                        Direct win
                      </span>
                    )}
                    {rt === 'MTG_WIN' && (
                      <span className="px-2.5 py-1 rounded-full bg-blue-950/75 border border-sky-400/55 text-[11px] font-semibold text-sky-300 whitespace-nowrap">
                        MTG 1 win
                      </span>
                    )}
                    {rt === 'LOSS' && (
                      <span className="px-2.5 py-1 rounded-full bg-red-950/75 border border-red-500/55 text-[11px] font-semibold text-red-300 whitespace-nowrap">
                        Loss
                      </span>
                    )}
                    {rt === 'DRAW' && (
                      <span className="px-2.5 py-1 rounded-full bg-slate-900/80 border border-slate-400/40 text-[11px] font-semibold text-slate-300 whitespace-nowrap">
                        Draw
                      </span>
                    )}
                    {rt === 'PENDING' && (
                      <span className="px-2.5 py-1 rounded-full bg-amber-950/70 border border-amber-500/45 text-[11px] font-semibold text-amber-300 whitespace-nowrap">
                        Pending
                      </span>
                    )}
                    {(rt === 'UNVERIFIED' || rt === 'NO_DATA') && (
                      <span className="px-2.5 py-1 rounded-full bg-zinc-900 border border-zinc-600/45 text-[11px] font-semibold text-zinc-400 whitespace-nowrap">
                        {rt === 'NO_DATA' ? 'No data' : 'Unverified'}
                      </span>
                    )}
                    {isExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5 text-zinc-500 shrink-0 hidden sm:block" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-zinc-500 shrink-0 hidden sm:block" />
                    )}
                  </div>
                </div>

                {/* Expandable Details Drawer (Preserves Full Verification, Prices, AI Engine, Verify & Delete) */}
                {isExpanded && (
                  <div className="px-3.5 pb-3.5 pt-2.5 border-t border-white/10 bg-black/35 space-y-2.5 text-[11px] font-mono-tabular">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-zinc-400">
                      <div>
                        <span className="text-zinc-500">Timeframe / Conf: </span>
                        <span className="text-zinc-200 font-semibold">
                          {sig.timeframe} · {sig.expiryLabel}
                          {sig.confidence > 0 ? ` · ${sig.confidence}%` : ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500">Expiry (BDT): </span>
                        <span className="text-zinc-200">{expiryTimeStr}</span>
                      </div>
                      <div className="flex items-center gap-1.5 sm:justify-end truncate">
                        <Cpu className="w-3 h-3 text-red-400 shrink-0" />
                        <span className="text-zinc-200 truncate">{aiSource}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap text-zinc-300">
                        <span className="text-emerald-400 font-semibold">{actualProvider}</span>
                        {sig.entryPrice > 0 && (
                          <span>
                            · Entry <strong className="text-white">{sig.entryPrice.toFixed(decimals)}</strong>
                            {displayedExitPrice !== undefined ? (
                              <>
                                {' → Exit '}
                                <strong
                                  className={
                                    rt === 'DIRECT_WIN' || rt === 'MTG_WIN'
                                      ? 'text-emerald-400'
                                      : rt === 'LOSS'
                                      ? 'text-red-400'
                                      : 'text-zinc-200'
                                  }
                                >
                                  {displayedExitPrice.toFixed(decimals)}
                                </strong>
                              </>
                            ) : null}
                          </span>
                        )}
                        {(rt === 'PENDING' || rt === 'UNVERIFIED') && sig.lastVerificationError && (
                          <span className="text-[10px] text-zinc-500 truncate max-w-xs">
                            · {sig.lastVerificationError}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                        {/* Auto Verify Button against live broker candles */}
                        {(rt === 'PENDING' || rt === 'UNVERIFIED') && (
                          <button
                            type="button"
                            disabled={verifyingId === sig.id || !expiryPassed}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleVerify(sig);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                              expiryPassed
                                ? 'bg-red-600/25 hover:bg-red-600/40 text-red-200 border border-red-500/40'
                                : 'bg-white/5 text-zinc-500 cursor-not-allowed border border-white/5'
                            }`}
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>
                              {verifyingId === sig.id
                                ? 'Checking...'
                                : expiryPassed
                                ? 'Auto Verify'
                                : `Exp ${formatTime24BDT(sig.expiresAt)}`}
                            </span>
                          </button>
                        )}

                        {/* WIN Button (Direct Win) */}
                        <button
                          type="button"
                          disabled={submittingOutcomeId === sig.id || !expiryPassed}
                          title={expiryPassed ? 'Mark as Direct WIN' : 'Cannot mark outcome before expiry'}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleManualOutcome(sig, 'WIN', 'DIRECT_WIN');
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                            !expiryPassed
                              ? 'bg-emerald-950/20 text-emerald-600/40 border border-emerald-900/30 cursor-not-allowed'
                              : rt === 'DIRECT_WIN'
                              ? 'bg-emerald-600/35 text-emerald-200 border border-emerald-400 shadow-[0_0_12px_rgba(16,185,129,0.4)]'
                              : 'bg-emerald-950/60 hover:bg-emerald-900/80 text-emerald-300 border border-emerald-500/50'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                          <span>{submittingOutcomeId === sig.id ? 'Saving...' : 'WIN'}</span>
                        </button>

                        {/* MTG 1 WIN Button */}
                        <button
                          type="button"
                          disabled={submittingOutcomeId === sig.id || !expiryPassed}
                          title={expiryPassed ? 'Mark as MTG 1 WIN' : 'Cannot mark outcome before expiry'}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleManualOutcome(sig, 'WIN', 'MTG_WIN');
                          }}
                          className={`px-2 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                            !expiryPassed
                              ? 'bg-sky-950/20 text-sky-600/40 border border-sky-900/30 cursor-not-allowed'
                              : rt === 'MTG_WIN'
                              ? 'bg-sky-600/35 text-sky-200 border border-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.4)]'
                              : 'bg-sky-950/60 hover:bg-sky-900/80 text-sky-300 border border-sky-500/40'
                          }`}
                        >
                          <span>MTG 1</span>
                        </button>

                        {/* LOSS Button */}
                        <button
                          type="button"
                          disabled={submittingOutcomeId === sig.id || !expiryPassed}
                          title={expiryPassed ? 'Mark as LOSS' : 'Cannot mark outcome before expiry'}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleManualOutcome(sig, 'LOSS', 'LOSS');
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                            !expiryPassed
                              ? 'bg-red-950/20 text-red-600/40 border border-red-900/30 cursor-not-allowed'
                              : rt === 'LOSS'
                              ? 'bg-red-600/35 text-red-200 border border-red-400 shadow-[0_0_12px_rgba(239,68,68,0.4)]'
                              : 'bg-red-950/60 hover:bg-red-900/80 text-red-300 border border-red-500/50'
                          }`}
                        >
                          <XCircle className="w-3.5 h-3.5 text-red-400" />
                          <span>LOSS</span>
                        </button>

                        {/* Delete Button */}
                        <button
                          type="button"
                          title="Delete signal record"
                          aria-label={`Delete record for ${cleanSymbol}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            soundEngine.play('click');
                            setPendingDeleteSignal(sig);
                          }}
                          className="px-2 py-1.5 rounded-lg bg-white/5 hover:bg-red-600/25 hover:text-red-300 text-zinc-400 border border-white/10 hover:border-red-500/40 inline-flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">Delete</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Individual Delete Confirmation Dialog */}
      {pendingDeleteSignal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div
            className="ra-glass border border-red-500/40 rounded-3xl p-5 sm:p-6 max-w-md w-full shadow-[0_0_40px_rgba(220,38,38,0.35)] relative overflow-hidden space-y-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-record-title"
          >
            <div
              className="pointer-events-none absolute -top-12 -right-12 w-40 h-40 rounded-full blur-3xl opacity-25"
              style={{background: 'radial-gradient(circle, #dc2626 0%, transparent 70%)'}}
            />

            <div className="flex items-start gap-3.5 relative z-10">
              <div className="w-11 h-11 rounded-2xl bg-red-600/20 border border-red-500/45 flex items-center justify-center shrink-0 shadow-[0_0_15px_rgba(220,38,38,0.35)]">
                <Trash2 className="w-5 h-5 text-red-400" />
              </div>
              <div className="min-w-0">
                <h3 id="delete-record-title" className="font-display text-lg font-bold tracking-wide text-white">
                  Delete Signal Record
                </h3>
                <p className="text-xs text-zinc-300 mt-1">
                  Permanently delete this signal record from your history?
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-black/55 border border-white/10 p-3.5 space-y-2.5 text-xs relative z-10">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <MarketLogo symbol={sanitizeRealPair(pendingDeleteSignal.symbol)} size="sm" />
                  <span className="font-mono-tabular font-bold text-white">
                    {sanitizeRealPair(pendingDeleteSignal.symbol)}
                  </span>
                  <span
                    className={`font-display text-[11px] font-extrabold px-1.5 py-0.5 rounded ${
                      pendingDeleteSignal.direction === 'CALL'
                        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/35'
                        : pendingDeleteSignal.direction === 'PUT'
                        ? 'bg-red-500/15 text-red-400 border border-red-500/35'
                        : 'bg-zinc-500/15 text-zinc-300 border border-zinc-500/35'
                    }`}
                  >
                    {pendingDeleteSignal.direction}
                  </span>
                </div>
                <span className="font-mono-tabular text-zinc-400 text-[11px]">
                  {pendingDeleteSignal.timeframe} · {pendingDeleteSignal.expiryLabel}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/10 text-[11px] font-mono-tabular">
                <div>
                  <span className="text-zinc-500 block">Entry Price</span>
                  <span className="text-zinc-200 font-semibold">
                    {pendingDeleteSignal.entryPrice > 0 ? pendingDeleteSignal.entryPrice.toFixed(4) : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Entry Time (BDT)</span>
                  <span className="text-zinc-200">
                    {formatDateTimeBDT(pendingDeleteSignal.entryTime || pendingDeleteSignal.createdAt)}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Result</span>
                  <span className="text-white font-semibold">
                    {getEffectiveResultType(pendingDeleteSignal)}
                  </span>
                </div>
                <div>
                  <span className="text-zinc-500 block">Provider</span>
                  <span className="text-zinc-300">
                    {pendingDeleteSignal.dataSourceLabel || 'LIVE'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1 relative z-10">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => {
                  soundEngine.play('click');
                  setPendingDeleteSignal(null);
                }}
                className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 border border-white/10 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleConfirmDeleteSingle()}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-500 hover:to-rose-600 text-white text-xs font-bold tracking-wide shadow-[0_0_18px_rgba(220,38,38,0.45)] cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {isDeleting ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Record</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clear All Confirmation Popup */}
      {showClearAllModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div
            className="ra-glass border border-red-500/40 rounded-3xl p-5 sm:p-6 max-w-md w-full shadow-[0_0_40px_rgba(220,38,38,0.35)] relative overflow-hidden space-y-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="clear-all-title"
          >
            <div
              className="pointer-events-none absolute -top-12 -right-12 w-40 h-40 rounded-full blur-3xl opacity-25"
              style={{background: 'radial-gradient(circle, #dc2626 0%, transparent 70%)'}}
            />

            <div className="flex items-start gap-3.5 relative z-10">
              <div className="w-11 h-11 rounded-2xl bg-red-600/20 border border-red-500/45 flex items-center justify-center shrink-0 shadow-[0_0_15px_rgba(220,38,38,0.35)]">
                <AlertTriangle className="w-5 h-5 text-red-400" />
              </div>
              <div className="min-w-0">
                <h3 id="clear-all-title" className="font-display text-lg font-bold tracking-wide text-white">
                  Clear All Signal History
                </h3>
                <p className="text-xs text-zinc-200 mt-1 font-semibold leading-relaxed">
                  Are you sure you want to permanently delete all signal history?
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-black/55 border border-white/10 p-3.5 space-y-2 text-xs text-zinc-300 relative z-10">
              <div className="flex items-center justify-between">
                <span>Records to permanently delete:</span>
                <span className="font-mono-tabular font-bold text-white">{realSignals.length} signals</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Performance stats:</span>
                <span className="font-mono-tabular font-semibold text-amber-300">Will be reset</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1 relative z-10">
              <button
                type="button"
                disabled={isClearingAll}
                onClick={() => {
                  soundEngine.play('click');
                  setShowClearAllModal(false);
                }}
                className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 border border-white/10 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isClearingAll}
                onClick={() => void handleConfirmClearAll()}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-500 hover:to-rose-600 text-white text-xs font-bold tracking-wide shadow-[0_0_18px_rgba(220,38,38,0.45)] cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {isClearingAll ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Clearing...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Clear All</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
