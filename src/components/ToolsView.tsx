import React, {Suspense, useEffect, useState} from 'react';
import {
  Activity,
  ChevronRight,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  Shield,
  Sliders,
  User,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {MarketSymbol, Timeframe, UserSession} from '../types/trading';
import {soundEngine} from '../utils/soundEngine';
import {apiRequest} from '../utils/api';
import {lazyWithRetry} from '../utils/lazyWithRetry';
import {MarketLogo} from './MarketLogo';
import {MarketSelectorModal} from './MarketSelectorModal';
import {PWAInstallButton} from './PWAInstallButton';

const AdminConsoleView = lazyWithRetry(() =>
  import('./AdminConsoleView').then((m) => ({default: m.AdminConsoleView})),
);

interface ToolsViewProps {
  token: string;
  session: UserSession;
  memberName: string;
  onChangeMemberName: (name: string) => void;
  watchlist: string[];
  onAddWatchlistSymbol: (symbol: MarketSymbol) => void;
  onRemoveWatchlistSymbol: (symbol: string) => void;
  defaultTimeframe: Timeframe;
  onChangeDefaultTimeframe: (tf: Timeframe) => void;
  showOverlays: boolean;
  onToggleOverlays: () => void;
  soundEnabled: boolean;
  soundVolume: number;
  onToggleSound: () => void;
  onChangeSoundVolume: (volume: number) => void;
  onOpenStrike: () => void;
  onLogout: () => void;
  canAccessAdmin?: boolean;
  adminRequested?: boolean;
  toolsResetNonce?: number;
  onClearAdminRequest?: () => void;
  onAdminOpenChange?: (open: boolean) => void;
}

const TIMEFRAMES: Timeframe[] = ['1min', '5min', '15min', '30min', '1h', '4h', '1day'];

export const ToolsView: React.FC<ToolsViewProps> = ({
  token,
  session,
  memberName,
  onChangeMemberName,
  watchlist,
  onAddWatchlistSymbol,
  onRemoveWatchlistSymbol,
  defaultTimeframe,
  onChangeDefaultTimeframe,
  showOverlays,
  onToggleOverlays,
  soundEnabled,
  soundVolume,
  onToggleSound,
  onChangeSoundVolume,
  onOpenStrike,
  onLogout,
  canAccessAdmin = true,
  adminRequested = false,
  toolsResetNonce = 0,
  onClearAdminRequest,
  onAdminOpenChange,
}) => {
  const [adminOpen, setAdminOpen] = useState(canAccessAdmin && adminRequested);

  useEffect(() => {
    if (!canAccessAdmin && adminOpen) {
      setAdminOpen(false);
    }
  }, [canAccessAdmin, adminOpen]);

  useEffect(() => {
    if (adminRequested) {
      if (canAccessAdmin) {
        setAdminOpen(true);
      }
      onClearAdminRequest?.();
    }
  }, [adminRequested, canAccessAdmin, onClearAdminRequest]);

  useEffect(() => {
    if (toolsResetNonce > 0) {
      setAdminOpen(false);
    }
  }, [toolsResetNonce]);

  useEffect(() => {
    onAdminOpenChange?.(canAccessAdmin && adminOpen);
  }, [adminOpen, canAccessAdmin, onAdminOpenChange]);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    soundEngine.play('click');
    setPasswordError(null);
    setPasswordSuccess(null);

    if (!currentPassword || !newPassword || !confirmPassword) {
      setPasswordError('All password fields are required.');
      soundEngine.play('keyError');
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError('New password must be at least 6 characters long.');
      soundEngine.play('keyError');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New password and confirm password do not match.');
      soundEngine.play('keyError');
      return;
    }

    setPasswordLoading(true);
    try {
      const res = await apiRequest<{success: boolean; message: string}>('/api/auth/change-password', {
        method: 'POST',
        token,
        body: {currentPassword, newPassword, confirmPassword},
      });
      soundEngine.play('keySuccess');
      setPasswordSuccess(res.message || 'Password updated successfully!');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      soundEngine.play('keyError');
      setPasswordError(err instanceof Error ? err.message : 'Password update failed.');
    } finally {
      setPasswordLoading(false);
    }
  };
  const [selectorOpen, setSelectorOpen] = useState(false);

  if (adminOpen && canAccessAdmin) {
    return (
      <Suspense
        fallback={
          <div className="ra-glass rounded-3xl p-8 text-center text-xs text-zinc-400">
            Loading RA DRACO ADMIN console...
          </div>
        }
      >
        <AdminConsoleView memberToken={token} onClose={() => setAdminOpen(false)} />
      </Suspense>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-3xl font-bold tracking-wide text-white leading-none">
          TRADING TOOLS
        </h1>
        <p className="text-xs text-zinc-400 mt-1">
          Watchlist, chart indicators, profile, license &amp; admin console
        </p>
      </div>

      {/* Tools -> RA DRACO ADMIN Entry Card (Authorized Admins Only) */}
      {canAccessAdmin && (
      <button
        type="button"
        onClick={() => {
          soundEngine.play('popupOpen');
          setAdminOpen(true);
        }}
        className="w-full ra-glass ra-card-interactive rounded-3xl p-4 flex items-center justify-between gap-3 border border-red-500/45 hover:border-red-400/80 text-left cursor-pointer group"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="relative shrink-0">
            <img
              src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
              alt="RA DRACO ADMIN"
              className="w-12 h-12 rounded-2xl object-contain bg-[#060608] border border-red-500/50 shadow-[0_0_16px_rgba(220,38,38,0.35)]"
            />
            <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-red-600 border border-red-200/70 flex items-center justify-center">
              <Shield className="w-3 h-3 text-white" />
            </span>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-display text-xl font-extrabold tracking-wide text-white leading-none group-hover:text-red-200 transition-colors">
                RA DRACO ADMIN
              </h2>
              <span className="text-[10px] font-mono-tabular uppercase tracking-wider px-2 py-0.5 rounded-md bg-red-500/15 border border-red-500/40 text-red-200">
                Admin Auth Required
              </span>
            </div>
            <p className="text-xs text-zinc-400 mt-1 truncate">
              Manage access keys, user accounts, passwords, expirations &amp; security audit logs
            </p>
          </div>
        </div>
        <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/40 flex items-center justify-center text-red-300 shrink-0 group-hover:translate-x-0.5 transition-transform">
          <ChevronRight className="w-5 h-5" />
        </div>
      </button>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Market Watchlist */}
        <div className="ra-glass rounded-3xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-red-400" />
              <h2 className="text-sm font-bold text-white">Market Watchlist</h2>
            </div>
            <button
              type="button"
              onClick={() => {
                soundEngine.play('popupOpen');
                setSelectorOpen(true);
              }}
              className="px-3 py-1.5 rounded-lg bg-red-600/20 hover:bg-red-600/35 border border-red-500/40 text-xs font-semibold text-red-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Pair</span>
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {watchlist.map((sym) => (
              <div
                key={sym}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-black/55 border border-white/10 text-xs font-mono-tabular text-zinc-200"
              >
                <MarketLogo symbol={sym} size="xs" />
                <span>{sym}</span>
                {watchlist.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove ${sym} from watchlist`}
                    onClick={() => {
                      soundEngine.play('click');
                      onRemoveWatchlistSymbol(sym);
                    }}
                    className="text-zinc-500 hover:text-red-400 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Timeframe & Technical Indicators */}
        <div className="ra-glass rounded-3xl p-4 space-y-4">
          <div>
            <div className="flex items-center gap-2 mb-2.5">
              <Clock className="w-4 h-4 text-red-400" />
              <h2 className="text-sm font-bold text-white">Default Timeframe</h2>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => {
                    soundEngine.play('click');
                    onChangeDefaultTimeframe(tf);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono-tabular font-semibold cursor-pointer ${
                    defaultTimeframe === tf
                      ? 'bg-red-600 text-white'
                      : 'bg-white/5 text-zinc-400 hover:text-white'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-white/10 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-red-400" />
              <div>
                <span className="text-sm font-semibold text-white block">Technical Overlays</span>
                <span className="text-[11px] text-zinc-400">EMA 9/21 &amp; Support/Resistance lines</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                soundEngine.play('click');
                onToggleOverlays();
              }}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                showOverlays
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-white/5 text-zinc-400 border border-white/10'
              }`}
            >
              {showOverlays ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>

        {/* Member Profile & Signal History Shortcut */}
        <div className="ra-glass rounded-3xl p-4 space-y-4">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <User className="w-4 h-4 text-red-400" />
              <h2 className="text-sm font-bold text-white">Trader Profile</h2>
            </div>
            <input
              type="text"
              maxLength={32}
              value={memberName}
              onChange={(e) => onChangeMemberName(e.target.value)}
              placeholder="Display Name"
              className="w-full h-10 px-3.5 rounded-xl bg-black/60 border border-white/10 text-sm text-white focus:outline-none focus:border-red-500"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              soundEngine.play('click');
              onOpenStrike();
            }}
            className="w-full h-11 px-3.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 flex items-center justify-between text-sm text-zinc-200 cursor-pointer"
          >
            <span>Open Signal History (Strike)</span>
            <ChevronRight className="w-4 h-4 text-zinc-400" />
          </button>

          {/* Change Password Form */}
          <form onSubmit={handleChangePassword} className="space-y-3 pt-2 border-t border-white/10">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-bold text-white uppercase tracking-wider">
                <Lock className="w-3.5 h-3.5 text-red-400" />
                <span>Change Password</span>
              </div>
              <button
                type="button"
                onClick={() => setShowPasswords(!showPasswords)}
                className="text-[11px] text-zinc-400 hover:text-white flex items-center gap-1 cursor-pointer"
              >
                {showPasswords ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{showPasswords ? 'Hide' : 'Show'}</span>
              </button>
            </div>

            {passwordError && (
              <div className="rounded-xl bg-red-950/40 border border-red-500/40 p-2.5 text-xs text-red-200">
                {passwordError}
              </div>
            )}
            {passwordSuccess && (
              <div className="rounded-xl bg-emerald-950/40 border border-emerald-500/40 p-2.5 text-xs text-emerald-200">
                {passwordSuccess}
              </div>
            )}

            <div className="space-y-2">
              <input
                type={showPasswords ? 'text' : 'password'}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Current Password / Access Key"
                className="w-full h-10 px-3.5 rounded-xl bg-black/60 border border-white/10 text-xs text-white focus:outline-none focus:border-red-500"
              />
              <input
                type={showPasswords ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New Password (min 6 chars)"
                className="w-full h-10 px-3.5 rounded-xl bg-black/60 border border-white/10 text-xs text-white focus:outline-none focus:border-red-500"
              />
              <input
                type={showPasswords ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm New Password"
                className="w-full h-10 px-3.5 rounded-xl bg-black/60 border border-white/10 text-xs text-white focus:outline-none focus:border-red-500"
              />
            </div>

            <button
              type="submit"
              disabled={passwordLoading}
              className="ra-btn-3d-red w-full h-10 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50"
            >
              {passwordLoading ? 'Updating Password...' : 'Save New Password'}
            </button>
          </form>
        </div>

        {/* License Info & App Settings */}
        <div className="ra-glass rounded-3xl p-4 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-red-400" />
              <h2 className="text-sm font-bold text-white">License Information</h2>
            </div>
            <span className="text-xs font-mono-tabular font-semibold text-emerald-400">ACTIVE</span>
          </div>

          <div className="rounded-xl bg-black/50 border border-white/10 p-3 text-xs space-y-1 font-mono-tabular">
            <div className="flex justify-between">
              <span className="text-zinc-400">Membership</span>
              <span className="text-white">Verified Member</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">Access Tier</span>
              <span className="text-zinc-300">VIP Terminal Access</span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-400">Expiry</span>
              <span className="text-zinc-300">
                {session.expiresAt ? new Date(session.expiresAt).toLocaleDateString() : 'Unlimited'}
              </span>
            </div>
          </div>

          {/* Sound ON/OFF & Volume Control */}
          <div className="space-y-2.5 pt-1">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm text-zinc-200">
                {soundEnabled ? <Volume2 className="w-4 h-4 text-red-400" /> : <VolumeX className="w-4 h-4 text-zinc-500" />}
                <span>Terminal Sound Effects</span>
              </div>
              <button
                type="button"
                onClick={onToggleSound}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                  soundEnabled
                    ? 'bg-red-600 text-white'
                    : 'bg-white/5 text-zinc-400 border border-white/10'
                }`}
              >
                {soundEnabled ? 'SOUND ON' : 'SOUND OFF'}
              </button>
            </div>

            <div className="rounded-xl bg-black/45 border border-white/10 px-3 py-2 flex items-center gap-3">
              <span className="text-[11px] font-mono-tabular text-zinc-400 shrink-0">VOLUME</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                aria-label="Sound effects volume"
                disabled={!soundEnabled}
                value={Math.round(soundVolume * 100)}
                onChange={(e) => onChangeSoundVolume(Number(e.target.value) / 100)}
                onPointerUp={() => {
                  if (soundEnabled) soundEngine.play('click');
                }}
                className="w-full accent-red-500 cursor-pointer disabled:opacity-40"
              />
              <span className="text-[11px] font-mono-tabular font-bold text-zinc-200 w-9 text-right shrink-0">
                {Math.round(soundVolume * 100)}%
              </span>
            </div>
          </div>

          <PWAInstallButton />

          <button
            type="button"
            onClick={() => {
              soundEngine.play('click');
              onLogout();
            }}
            className="w-full h-10 rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-xs font-semibold text-red-300 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Lock Terminal</span>
          </button>
        </div>
      </div>

      <MarketSelectorModal
        open={selectorOpen}
        token={token}
        selectedSymbol=""
        onSelect={onAddWatchlistSymbol}
        onClose={() => setSelectorOpen(false)}
      />
    </div>
  );
};
