import React, {Suspense, useCallback, useEffect, useRef, useState} from 'react';
import {Volume2, VolumeX, WifiOff} from 'lucide-react';
import {AccessGate} from './components/AccessGate';
import {AnalyzerChoiceModal} from './components/AnalyzerChoiceModal';
import {CandlestickBackground} from './components/CandlestickBackground';
import {DashboardView} from './components/DashboardView';
import {MarketSelectorModal} from './components/MarketSelectorModal';
import {ProfileModal, type UserProfileData} from './components/ProfileModal';
import {PWAInstallButton} from './components/PWAInstallButton';
import {SidebarMenuToggle, SidebarNav, type NavTab} from './components/SidebarNav';
import {DracoPortalOverlay, type PortalTransitionRequest} from './components/DracoPortalOverlay';
import {EntryWelcomeScreen} from './components/EntryWelcomeScreen';
import {TouchFeedbackLayer} from './components/TouchFeedbackLayer';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import type {
  GeneratedSignal,
  MarketConnectionStatus,
  MarketSymbol,
  SignalHistoryStats,
  Timeframe,
  UserSession,
} from './types/trading';
import {apiRequest} from './utils/api';
import {lazyWithRetry} from './utils/lazyWithRetry';
import {soundEngine} from './utils/soundEngine';
import {logoutGoogle} from './utils/googleAuth';
import {
  DEFAULT_EXPERIENCE_PREFERENCES,
  type ExperiencePreferences,
} from '../shared/experienceTypes';

// Lazy-load heavier analysis views & modals with automatic retry on transient chunk load failures
const RealChartAnalyzerView = lazyWithRetry(() =>
  import('./components/RealChartAnalyzerView').then((m) => ({default: m.RealChartAnalyzerView})),
);
const LiveMarketView = lazyWithRetry(() =>
  import('./components/LiveMarketView').then((m) => ({default: m.LiveMarketView})),
);
const StrikeHistoryView = lazyWithRetry(() =>
  import('./components/StrikeHistoryView').then((m) => ({default: m.StrikeHistoryView})),
);
const ToolsView = lazyWithRetry(() =>
  import('./components/ToolsView').then((m) => ({default: m.ToolsView})),
);
const SignalGeneratorModal = lazyWithRetry(() =>
  import('./components/SignalGeneratorModal').then((m) => ({default: m.SignalGeneratorModal})),
);
const ScreenshotAnalyzerModal = lazyWithRetry(() =>
  import('./components/ScreenshotAnalyzerModal').then((m) => ({default: m.ScreenshotAnalyzerModal})),
);
const AccuracyAnalyticsModal = lazyWithRetry(() =>
  import('./components/AccuracyAnalyticsModal').then((m) => ({default: m.AccuracyAnalyticsModal})),
);
const DracoDigitalIdView = lazyWithRetry(() =>
  import('./components/DracoDigitalIdView').then((m) => ({default: m.DracoDigitalIdView})),
);
const SystemInitView = lazyWithRetry(() =>
  import('./components/SystemInitView').then((m) => ({default: m.SystemInitView})),
);
const DracoClientReviewsView = lazyWithRetry(() =>
  import('./components/DracoClientReviewsView').then((m) => ({default: m.DracoClientReviewsView})),
);
const PublicMemberVerifyView = lazyWithRetry(() =>
  import('./components/PublicMemberVerifyView').then((m) => ({default: m.PublicMemberVerifyView})),
);
const SystemInitOverlay = lazyWithRetry(() =>
  import('./components/SystemInitOverlay').then((m) => ({default: m.SystemInitOverlay})),
);

const TAB_PATH_MAP: Partial<Record<NavTab, string>> = {
  'digital-id': '/digital-id',
  'system-init': '/system-initialization',
  'client-reviews': '/client-reviews',
};

type OverlayRouteKey = 'modal:generator' | 'modal:screenshot' | 'modal:accuracy' | 'modal:profile';
type PortalRouteKey = NavTab | 'tools:admin' | OverlayRouteKey;

function preloadRouteChunk(routeKey: PortalRouteKey): Promise<void> {
  let loader: Promise<unknown> | null = null;
  switch (routeKey) {
    case 'live':
      loader = import('./components/LiveMarketView');
      break;
    case 'analyzer':
      loader = import('./components/RealChartAnalyzerView');
      break;
    case 'strike':
      loader = import('./components/StrikeHistoryView');
      break;
    case 'tools':
    case 'tools:admin':
      loader = import('./components/ToolsView');
      break;
    case 'digital-id':
      loader = import('./components/DracoDigitalIdView');
      break;
    case 'system-init':
      loader = import('./components/SystemInitView');
      break;
    case 'client-reviews':
      loader = import('./components/DracoClientReviewsView');
      break;
    case 'modal:generator':
      loader = import('./components/SignalGeneratorModal');
      break;
    case 'modal:screenshot':
      loader = import('./components/ScreenshotAnalyzerModal');
      break;
    case 'modal:accuracy':
      loader = import('./components/AccuracyAnalyticsModal');
      break;
    default:
      return Promise.resolve();
  }
  return loader.then(
    () => undefined,
    () => undefined,
  );
}

const VALID_TABS = new Set<NavTab>([
  'dashboard',
  'live',
  'strike',
  'tools',
  'analyzer',
  'digital-id',
  'system-init',
  'client-reviews',
]);

function readVerifyTokenFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('verify')?.trim();
    if (q) return q;
    const match = window.location.pathname.match(/^\/verify\/([a-f0-9]{16,128})$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function readTabFromPathname(): NavTab | null {
  if (typeof window === 'undefined') return null;
  const p = window.location.pathname.replace(/\/+$/, '') || '/';
  for (const [tab, routePath] of Object.entries(TAB_PATH_MAP)) {
    if (routePath === p) return tab as NavTab;
  }
  return null;
}

const DEFAULT_SYMBOL: MarketSymbol = {
  symbol: 'EUR/USD',
  name: 'Euro / US Dollar',
  category: 'Forex',
};

const DEFAULT_WATCHLIST = [
  'EUR/USD',
  'GBP/USD',
  'USD/JPY',
  'XAU/USD',
  'BTC/USD',
  'ETH/USD',
  'R_100',
  'BOOM1000',
];

function isRealSignalRecord(sig: GeneratedSignal): boolean {
  const sym = (sig.symbol || '').toUpperCase();
  return (
    sig.marketType !== 'OTC' &&
    sig.venue !== 'QUOTEX_OTC' &&
    sig.dataSource !== 'OTCHARTS' &&
    !sym.includes('OTC')
  );
}

function filterRealSignalsOnly(list: GeneratedSignal[]): GeneratedSignal[] {
  return list.filter(isRealSignalRecord);
}

export default function App() {
  const isOnline = useOnlineStatus();

  // Session state with safe browser-session persistence across page refreshes
  const [token, setToken] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem('ra_session_token') || localStorage.getItem('ra_session_token') || null;
    } catch {
      return null;
    }
  });
  const [session, setSession] = useState<UserSession | null>(() => {
    try {
      const raw = sessionStorage.getItem('ra_session_data') || localStorage.getItem('ra_session_data');
      return raw ? (JSON.parse(raw) as UserSession) : null;
    } catch {
      return null;
    }
  });
  const [bootLoading, setBootLoading] = useState(true);
  const [bootRevealActive, setBootRevealActive] = useState(false);

  // Navigation & Modals
  const [publicVerifyToken, setPublicVerifyToken] = useState<string | null>(() => readVerifyTokenFromUrl());
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    const fromPath = readTabFromPathname();
    if (fromPath) return fromPath;
    try {
      const saved = sessionStorage.getItem('ra_active_tab') as NavTab | null;
      if (saved && VALID_TABS.has(saved)) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'dashboard';
  });
  const [experiencePrefs, setExperiencePrefs] = useState<ExperiencePreferences>(DEFAULT_EXPERIENCE_PREFERENCES);
  const [experiencePrefsSaving, setExperiencePrefsSaving] = useState(false);
  const [startupOverlayOpen, setStartupOverlayOpen] = useState(false);
  const [portalRequest, setPortalRequest] = useState<PortalTransitionRequest | null>(null);
  const [osReducedMotion, setOsReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const startupCheckedRef = useRef(false);
  const portalStageClipRef = useRef<HTMLDivElement | null>(null);
  const portalStageTransformRef = useRef<HTMLDivElement | null>(null);
  const portalModalClipRef = useRef<HTMLDivElement | null>(null);
  const portalModalTransformRef = useRef<HTMLDivElement | null>(null);
  const portalDestinationReadyRef = useRef(true);
  const portalLoadSeqRef = useRef(0);
  const portalActiveIdRef = useRef<number | null>(null);
  const portalSeqRef = useRef(0);
  const portalCommittedRef = useRef(true);
  const portalPendingKeyRef = useRef<PortalRouteKey | null>(null);
  const portalPendingCommitRef = useRef<(() => void) | null>(null);
  const portalLastTriggerMsRef = useRef(0);
  const activeRouteKeyRef = useRef<PortalRouteKey>('dashboard');
  const isPopStateNavRef = useRef(false);
  const historyInitializedRef = useRef(false);
  const launchPortalRef = useRef<((routeKey: PortalRouteKey, commitFn: () => void) => void) | null>(null);
  const [sidebarMobileOpen, setSidebarMobileOpen] = useState(false);
  const [sidebarDesktopOpen, setSidebarDesktopOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ra_sidebar_desktop_open') === '1';
    } catch {
      return false;
    }
  });
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(min-width: 1024px)').matches;
  });
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [analyzerChoiceOpen, setAnalyzerChoiceOpen] = useState(false);
  const [screenshotOpen, setScreenshotOpen] = useState(false);
  const [pairSelectorOpen, setPairSelectorOpen] = useState(false);
  const [adminRequested, setAdminRequested] = useState(false);
  const [isAdminViewOpen, setIsAdminViewOpen] = useState(false);
  const [toolsResetNonce, setToolsResetNonce] = useState(0);
  const [accuracyModalOpen, setAccuracyModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [fullScreenAnalysisActive, setFullScreenAnalysisActive] = useState(false);

  // User Trading Preferences & Profile Cache
  const [memberName, setMemberName] = useState<string>(() => {
    try {
      return localStorage.getItem('ra_member_name') || '';
    } catch {
      return '';
    }
  });
  const [memberAvatar, setMemberAvatar] = useState<string>(() => {
    try {
      return localStorage.getItem('ra_member_avatar') || '';
    } catch {
      return '';
    }
  });
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('ra_watchlist');
      if (saved) {
        const parsed = JSON.parse(saved) as string[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter((s) => !s.toUpperCase().includes('OTC'));
        }
      }
    } catch {
      // ignore
    }
    return DEFAULT_WATCHLIST;
  });
  const [defaultTimeframe, setDefaultTimeframe] = useState<Timeframe>('5min');
  const [showOverlays, setShowOverlays] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => soundEngine.isEnabled());
  const [soundVolume, setSoundVolume] = useState<number>(() => soundEngine.getVolume());

  // Market & Signal State
  const [selectedSymbol, setSelectedSymbol] = useState<MarketSymbol>(DEFAULT_SYMBOL);
  const [marketStatus, setMarketStatus] = useState<MarketConnectionStatus | null>(null);
  const [signals, setSignals] = useState<GeneratedSignal[]>([]);
  const [signalStats, setSignalStats] = useState<SignalHistoryStats | null>(null);

  useEffect(() => {
    soundEngine.setEnabled(soundEnabled);
  }, [soundEnabled]);

  useEffect(() => {
    soundEngine.setVolume(soundVolume);
  }, [soundVolume]);

  useEffect(() => {
    const unlockOnce = () => {
      soundEngine.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce, {once: true, passive: true});
    window.addEventListener('keydown', unlockOnce, {once: true, passive: true});
    return () => {
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
  }, []);

  useEffect(() => {
    try {
      if (memberName) localStorage.setItem('ra_member_name', memberName);
    } catch {
      // ignore
    }
  }, [memberName]);

  useEffect(() => {
    try {
      if (memberAvatar) {
        localStorage.setItem('ra_member_avatar', memberAvatar);
      } else {
        localStorage.removeItem('ra_member_avatar');
      }
    } catch {
      // ignore storage quota errors
    }
  }, [memberAvatar]);

  // Hydrate authenticated user profile (name + avatar) from backend store
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    apiRequest<{profile: UserProfileData}>('/api/profile', {token})
      .then((res) => {
        if (cancelled || !res.profile) return;
        if (typeof res.profile.name === 'string' && res.profile.name.trim()) {
          setMemberName(res.profile.name.trim());
        }
        if (typeof res.profile.picture === 'string') {
          setMemberAvatar(res.profile.picture);
        }
      })
      .catch(() => {
        // Keep cached values smoothly if temporarily offline
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    try {
      localStorage.setItem('ra_watchlist', JSON.stringify(watchlist));
    } catch {
      // ignore
    }
  }, [watchlist]);

  // Hydrate per-account DRACO Experience preferences from backend
  useEffect(() => {
    if (!token) {
      setExperiencePrefs(DEFAULT_EXPERIENCE_PREFERENCES);
      startupCheckedRef.current = false;
      return;
    }
    let cancelled = false;
    apiRequest<{preferences: ExperiencePreferences}>('/api/experience/preferences', {token})
      .then((res) => {
        if (cancelled || !res.preferences) return;
        const prefs = res.preferences;
        setExperiencePrefs(prefs);

        if (!startupCheckedRef.current) {
          startupCheckedRef.current = true;
          let alreadyShown = false;
          try {
            alreadyShown = sessionStorage.getItem('ra_startup_init_shown') === '1';
          } catch {
            // ignore
          }
          if (prefs.startupEnabled && !alreadyShown) {
            try {
              sessionStorage.setItem('ra_startup_init_shown', '1');
            } catch {
              // ignore
            }
            setStartupOverlayOpen(true);
          }
        }
      })
      .catch(() => {
        // Keep defaults smoothly if temporarily offline
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleUpdateExperiencePrefs = useCallback(
    (patch: Partial<ExperiencePreferences>) => {
      if (!token) return;
      let previous: ExperiencePreferences = DEFAULT_EXPERIENCE_PREFERENCES;
      setExperiencePrefs((curr) => {
        previous = curr;
        return {...curr, ...patch};
      });
      setExperiencePrefsSaving(true);
      void apiRequest<{preferences: ExperiencePreferences}>('/api/experience/preferences', {
        method: 'PATCH',
        token,
        body: patch,
      })
        .then((res) => {
          if (res.preferences) {
            setExperiencePrefs(res.preferences);
          }
        })
        .catch(() => {
          setExperiencePrefs(previous);
        })
        .finally(() => {
          setExperiencePrefsSaving(false);
        });
    },
    [token],
  );

  // Respect OS prefers-reduced-motion dynamically
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setOsReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Listen to browser back/forward navigation and play the central 3D portal transition
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = (event: PopStateEvent) => {
      const nextVerify = readVerifyTokenFromUrl();
      setPublicVerifyToken(nextVerify);
      if (nextVerify) return;

      const state = (event.state ?? null) as {
        tab?: NavTab;
        isAdmin?: boolean;
        overlay?: OverlayRouteKey | null;
      } | null;

      const nextTab: NavTab =
        state?.tab && VALID_TABS.has(state.tab)
          ? state.tab
          : readTabFromPathname() || 'dashboard';
      const nextIsAdmin = Boolean(nextTab === 'tools' && state?.isAdmin);
      const nextOverlay: OverlayRouteKey | null = state?.overlay ?? null;
      const targetKey: PortalRouteKey = nextOverlay ?? (nextIsAdmin ? 'tools:admin' : nextTab);

      const applyState = () => {
        isPopStateNavRef.current = true;
        setAnalyzerChoiceOpen(false);
        setPairSelectorOpen(false);
        setGeneratorOpen(nextOverlay === 'modal:generator');
        setScreenshotOpen(nextOverlay === 'modal:screenshot');
        setAccuracyModalOpen(nextOverlay === 'modal:accuracy');
        setProfileModalOpen(nextOverlay === 'modal:profile');
        setAdminRequested(nextIsAdmin);
        setIsAdminViewOpen(nextIsAdmin);
        setActiveTab(nextTab);
      };

      if (launchPortalRef.current) {
        launchPortalRef.current(targetKey, applyState);
      } else {
        applyState();
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem('ra_active_tab', activeTab);
    } catch {
      // ignore
    }
    if (typeof window === 'undefined' || publicVerifyToken || window.location.pathname.endsWith('.html')) {
      return;
    }
    const overlay: OverlayRouteKey | null = generatorOpen
      ? 'modal:generator'
      : screenshotOpen
        ? 'modal:screenshot'
        : accuracyModalOpen
          ? 'modal:accuracy'
          : profileModalOpen
            ? 'modal:profile'
            : null;
    const isAdmin = activeTab === 'tools' && isAdminViewOpen;
    const targetPath = TAB_PATH_MAP[activeTab] || '/';
    const nextHistoryState = {tab: activeTab, isAdmin, overlay};

    try {
      if (!historyInitializedRef.current || isPopStateNavRef.current) {
        historyInitializedRef.current = true;
        isPopStateNavRef.current = false;
        window.history.replaceState(nextHistoryState, '', targetPath);
      } else {
        const curr = window.history.state as {
          tab?: NavTab;
          isAdmin?: boolean;
          overlay?: OverlayRouteKey | null;
        } | null;
        if (
          curr?.tab !== nextHistoryState.tab ||
          Boolean(curr?.isAdmin) !== nextHistoryState.isAdmin ||
          (curr?.overlay ?? null) !== nextHistoryState.overlay ||
          window.location.pathname !== targetPath
        ) {
          window.history.pushState(nextHistoryState, '', targetPath);
        }
      }
    } catch {
      // ignore sandbox history errors
    }
  }, [activeTab, isAdminViewOpen, generatorOpen, screenshotOpen, accuracyModalOpen, profileModalOpen, publicVerifyToken]);

  useEffect(() => {
    try {
      localStorage.setItem('ra_sidebar_desktop_open', sidebarDesktopOpen ? '1' : '0');
    } catch {
      // ignore
    }
  }, [sidebarDesktopOpen]);

  // Keep mobile/desktop sidebar state clean across viewport resizes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsDesktopViewport(e.matches);
      if (e.matches) {
        setSidebarMobileOpen(false);
      }
    };
    setIsDesktopViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Ensure mobile drawer closes when entering full-screen AI analysis
  useEffect(() => {
    if (fullScreenAnalysisActive) {
      setSidebarMobileOpen(false);
    }
  }, [fullScreenAnalysisActive]);

  // 1-Second Full-Screen Entry Welcome Screen on initial page open / reload only
  useEffect(() => {
    const finishTimer = window.setTimeout(() => {
      setBootLoading(false);
      setBootRevealActive(true);
    }, 1000);
    const revealTimer = window.setTimeout(() => {
      setBootRevealActive(false);
    }, 1280);
    return () => {
      window.clearTimeout(finishTimer);
      window.clearTimeout(revealTimer);
    };
  }, []);

  const refreshMarketAndSignals = useCallback(async (authToken: string) => {
    try {
      const [statusRes, histRes] = await Promise.all([
        apiRequest<MarketConnectionStatus>('/api/market/status', {token: authToken}),
        apiRequest<{signals: GeneratedSignal[]; stats?: SignalHistoryStats}>('/api/signals/history', {token: authToken}),
      ]);
      setMarketStatus(statusRes);
      setSignals(filterRealSignalsOnly(histRes.signals));
      if (histRes.stats) setSignalStats(histRes.stats);
    } catch {
      // Handled gracefully in individual views
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    void refreshMarketAndSignals(token);
    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void apiRequest<MarketConnectionStatus>('/api/market/status', {token})
        .then((statusRes) => setMarketStatus(statusRes))
        .catch(() => {
          // Handled gracefully in individual views
        });
    }, 45_000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [token, refreshMarketAndSignals]);

  const refreshSignalsHistory = useCallback(async () => {
    if (!token) return;
    const hist = await apiRequest<{signals: GeneratedSignal[]; stats?: SignalHistoryStats}>(
      '/api/signals/history',
      {token},
    );
    setSignals(filterRealSignalsOnly(hist.signals));
    if (hist.stats) setSignalStats(hist.stats);
  }, [token]);

  const handleSignalCreated = useCallback(
    (newSig: GeneratedSignal) => {
      if (isRealSignalRecord(newSig)) {
        setSignals((prev) => [newSig, ...prev.filter((s) => s.id !== newSig.id)]);
      }
      void refreshSignalsHistory().catch(() => {});
    },
    [refreshSignalsHistory],
  );

  const handleAddWatchlistSymbol = useCallback((sym: MarketSymbol) => {
    setWatchlist((prev) => (prev.includes(sym.symbol) ? prev : [sym.symbol, ...prev].slice(0, 12)));
  }, []);

  const handleRemoveWatchlistSymbol = useCallback((sym: string) => {
    setWatchlist((prev) => prev.filter((item) => item !== sym));
  }, []);

  const handleCloseMobileSidebar = useCallback(() => setSidebarMobileOpen(false), []);
  const handleToggleDesktopSidebar = useCallback(() => setSidebarDesktopOpen((v) => !v), []);
  const handleOpenAnalyzerChoice = useCallback(() => setAnalyzerChoiceOpen(true), []);
  const handleOpenPairSelector = useCallback(() => setPairSelectorOpen(true), []);
  const handleToggleOverlays = useCallback(() => setShowOverlays((v) => !v), []);
  const handleClearAdminRequest = useCallback(() => setAdminRequested(false), []);

  const handleToggleSound = useCallback(() => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundEngine.setEnabled(next);
    if (next) {
      soundEngine.unlock();
      soundEngine.play('click');
    }
  }, [soundEnabled]);

  const handleChangeSoundVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setSoundVolume(clamped);
    soundEngine.setVolume(clamped);
  }, []);

  const handleToggleSidebar = useCallback(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches) {
      setSidebarDesktopOpen((v) => !v);
    } else {
      setSidebarMobileOpen((v) => !v);
    }
  }, []);

  const currentBaseRouteKey: NavTab | 'tools:admin' =
    activeTab === 'tools' && isAdminViewOpen ? 'tools:admin' : activeTab;
  const activeRouteKey: PortalRouteKey = generatorOpen
    ? 'modal:generator'
    : screenshotOpen
      ? 'modal:screenshot'
      : accuracyModalOpen
        ? 'modal:accuracy'
        : profileModalOpen
          ? 'modal:profile'
          : currentBaseRouteKey;
  activeRouteKeyRef.current = activeRouteKey;

  const commitPendingPortal = useCallback(() => {
    if (portalCommittedRef.current) return;
    portalCommittedRef.current = true;
    const commitFn = portalPendingCommitRef.current;
    portalPendingCommitRef.current = null;
    portalPendingKeyRef.current = null;
    if (commitFn) {
      commitFn();
    }
    if (typeof window !== 'undefined') {
      try {
        window.scrollTo({top: 0, behavior: 'instant' as ScrollBehavior});
      } catch {
        window.scrollTo(0, 0);
      }
    }
  }, []);

  const handlePortalComplete = useCallback((completedId: number) => {
    if (portalActiveIdRef.current !== completedId) return;
    portalActiveIdRef.current = null;
    portalPendingKeyRef.current = null;
    portalPendingCommitRef.current = null;
    setPortalRequest(null);
  }, []);

  const launchPortalTransition = useCallback(
    (routeKey: PortalRouteKey, commitFn: () => void) => {
      const now = Date.now();
      setAnalyzerChoiceOpen(false);
      setPairSelectorOpen(false);

      // Ignore duplicate clicks targeting the already-visible route or modal
      if (portalActiveIdRef.current === null && activeRouteKeyRef.current === routeKey) {
        return;
      }

      if (osReducedMotion) {
        portalActiveIdRef.current = null;
        portalCommittedRef.current = true;
        portalPendingKeyRef.current = null;
        portalPendingCommitRef.current = null;
        portalDestinationReadyRef.current = true;
        setPortalRequest(null);
        void preloadRouteChunk(routeKey).finally(() => {
          commitFn();
        });
        return;
      }

      const loadSeq = ++portalLoadSeqRef.current;
      portalDestinationReadyRef.current = false;
      void preloadRouteChunk(routeKey).finally(() => {
        if (portalLoadSeqRef.current === loadSeq) {
          portalDestinationReadyRef.current = true;
        }
      });

      // Guard mid-flight clicks against double-click flicker or route conflicts
      if (portalActiveIdRef.current !== null) {
        if (portalPendingKeyRef.current === routeKey) {
          return;
        }
        if (!portalCommittedRef.current) {
          // Outgoing screen is still diving into the portal — retarget cleanly with zero restart glitch
          portalPendingKeyRef.current = routeKey;
          portalPendingCommitRef.current = commitFn;
          return;
        }
        if (now - portalLastTriggerMsRef.current < 160) {
          commitFn();
          return;
        }
      }

      portalLastTriggerMsRef.current = now;
      const nextId = ++portalSeqRef.current;
      portalActiveIdRef.current = nextId;
      portalCommittedRef.current = false;
      portalPendingKeyRef.current = routeKey;
      portalPendingCommitRef.current = commitFn;
      setPortalRequest({id: nextId});
    },
    [osReducedMotion],
  );
  launchPortalRef.current = launchPortalTransition;

  const closeOverlayStates = () => {
    setGeneratorOpen(false);
    setScreenshotOpen(false);
    setAccuracyModalOpen(false);
    setProfileModalOpen(false);
  };

  const handleNavigateTab = useCallback(
    (tab: NavTab) => {
      launchPortalTransition(tab, () => {
        closeOverlayStates();
        if (tab !== 'tools') {
          setAdminRequested(false);
          setIsAdminViewOpen(false);
        }
        setActiveTab(tab);
      });
    },
    [launchPortalTransition],
  );

  const handleOpenManagement = useCallback(() => {
    launchPortalTransition('tools', () => {
      closeOverlayStates();
      setAdminRequested(false);
      setIsAdminViewOpen(false);
      setToolsResetNonce((n) => n + 1);
      setActiveTab('tools');
    });
  }, [launchPortalTransition]);

  const handleOpenAdminPanel = useCallback(() => {
    launchPortalTransition('tools:admin', () => {
      closeOverlayStates();
      setAdminRequested(true);
      setIsAdminViewOpen(true);
      setActiveTab('tools');
    });
  }, [launchPortalTransition]);

  const handleOpenGenerator = useCallback(() => {
    launchPortalTransition('modal:generator', () => {
      setScreenshotOpen(false);
      setAccuracyModalOpen(false);
      setProfileModalOpen(false);
      setGeneratorOpen(true);
    });
  }, [launchPortalTransition]);

  const handleOpenScreenshotAnalysis = useCallback(() => {
    launchPortalTransition('modal:screenshot', () => {
      setGeneratorOpen(false);
      setAccuracyModalOpen(false);
      setProfileModalOpen(false);
      setScreenshotOpen(true);
    });
  }, [launchPortalTransition]);

  const handleOpenAccuracyAudit = useCallback(() => {
    launchPortalTransition('modal:accuracy', () => {
      setGeneratorOpen(false);
      setScreenshotOpen(false);
      setProfileModalOpen(false);
      setAccuracyModalOpen(true);
    });
  }, [launchPortalTransition]);

  const handleOpenProfile = useCallback(() => {
    launchPortalTransition('modal:profile', () => {
      setGeneratorOpen(false);
      setScreenshotOpen(false);
      setAccuracyModalOpen(false);
      setProfileModalOpen(true);
    });
  }, [launchPortalTransition]);

  const handleCloseActiveOverlay = useCallback(() => {
    launchPortalTransition(currentBaseRouteKey, () => {
      closeOverlayStates();
    });
  }, [launchPortalTransition, currentBaseRouteKey]);

  const handleInspectSymbol = useCallback(
    (sym: MarketSymbol) => {
      launchPortalTransition('analyzer', () => {
        closeOverlayStates();
        setAdminRequested(false);
        setIsAdminViewOpen(false);
        setSelectedSymbol(sym);
        setActiveTab('analyzer');
      });
    },
    [launchPortalTransition],
  );

  const handleOpenStrikeTab = useCallback(() => handleNavigateTab('strike'), [handleNavigateTab]);
  const handleBackToDashboard = useCallback(() => handleNavigateTab('dashboard'), [handleNavigateTab]);

  const handleLogout = useCallback(() => {
    setSidebarMobileOpen(false);
    setProfileModalOpen(false);
    setAdminRequested(false);
    setIsAdminViewOpen(false);
    setToken(null);
    setSession(null);
    setMemberAvatar('');
    try {
      sessionStorage.removeItem('ra_session_token');
      sessionStorage.removeItem('ra_session_data');
      sessionStorage.removeItem('ra_active_tab');
      localStorage.removeItem('ra_session_token');
      localStorage.removeItem('ra_session_data');
      localStorage.removeItem('ra_member_avatar');
    } catch {
      // ignore
    }
    setStartupOverlayOpen(false);
    portalActiveIdRef.current = null;
    portalCommittedRef.current = true;
    portalPendingKeyRef.current = null;
    portalPendingCommitRef.current = null;
    setPortalRequest(null);
    startupCheckedRef.current = false;
    try {
      sessionStorage.removeItem('ra_startup_init_shown');
    } catch {
      // ignore
    }
    void logoutGoogle();
    setActiveTab('dashboard');
  }, []);

  const handleOpenPublicVerify = useCallback((verifyToken: string) => {
    setPublicVerifyToken(verifyToken);
    if (typeof window !== 'undefined') {
      try {
        window.history.pushState(null, '', `/?verify=${encodeURIComponent(verifyToken)}`);
      } catch {
        // ignore
      }
    }
  }, []);

  const handleExitPublicVerify = useCallback(() => {
    setPublicVerifyToken(null);
    if (typeof window !== 'undefined') {
      try {
        window.history.replaceState(null, '', TAB_PATH_MAP[activeTab] || '/');
      } catch {
        // ignore
      }
    }
  }, [activeTab]);

  // 1-Second Full-Screen Entry Welcome Screen (all navigation, menus, and content unmounted)
  if (bootLoading) {
    return <EntryWelcomeScreen />;
  }

  // Public QR Member Verification Screen (accessible unauthenticated)
  if (publicVerifyToken) {
    return (
      <div className={bootRevealActive ? 'ra-app-reveal' : undefined}>
        <Suspense
          fallback={
            <div className="min-h-dvh bg-[#130305] flex items-center justify-center text-sm text-zinc-400">
              Loading verification page...
            </div>
          }
        >
          <PublicMemberVerifyView verifyToken={publicVerifyToken} onExit={handleExitPublicVerify} />
        </Suspense>
      </div>
    );
  }

  // Offline Fallback Screen when unauthenticated or trying to load live terminal offline
  if (!isOnline && !token) {
    return (
      <div className={`min-h-dvh bg-[#130305] flex flex-col items-center justify-center p-6 text-center space-y-4 ${bootRevealActive ? 'ra-app-reveal' : ''}`}>
        <img
          src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
          alt="RA DRACO X AI PRO"
          className="w-24 h-24 rounded-3xl object-contain bg-[#060608] border border-red-500/40"
        />
        <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center">
          <WifiOff className="w-6 h-6 text-amber-400" />
        </div>
        <h1 className="font-display text-3xl font-bold text-white">INTERNET CONNECTION REQUIRED</h1>
        <p className="text-sm text-zinc-400 max-w-xs">
          RA DRACO X AI PRO requires an active connection for access verification, live Twelve Data markets, and AI chart analysis.
        </p>
      </div>
    );
  }

  // Access Key Verification Gate
  if (!token || !session) {
    return (
      <div className={bootRevealActive ? 'ra-app-reveal' : undefined}>
        <TouchFeedbackLayer />
        <AccessGate
          onVerified={(verifiedToken, verifiedSession) => {
            setToken(verifiedToken);
            setSession(verifiedSession);
            try {
              sessionStorage.setItem('ra_session_token', verifiedToken);
              sessionStorage.setItem('ra_session_data', JSON.stringify(verifiedSession));
              localStorage.setItem('ra_session_token', verifiedToken);
              localStorage.setItem('ra_session_data', JSON.stringify(verifiedSession));
            } catch {
              // ignore
            }
          }}
        />
      </div>
    );
  }

  const sidebarToggleIsOpen = isDesktopViewport ? sidebarDesktopOpen : sidebarMobileOpen;
  const userDisplayLabel = memberName.trim() || session.label || 'Verified Member';
  const userSubLabel = session.email || (session.expiresAt ? `Valid until ${new Date(session.expiresAt).toLocaleDateString()}` : 'VIP Terminal Access');

  const effectiveReducedMotion = experiencePrefs.reducedMotion || osReducedMotion;

  const backgroundPaused =
    fullScreenAnalysisActive ||
    generatorOpen ||
    screenshotOpen ||
    accuracyModalOpen ||
    startupOverlayOpen ||
    portalRequest !== null;

  return (
    <div className={`min-h-dvh bg-[#130305] text-zinc-100 relative overflow-x-clip pb-10 ${bootRevealActive ? 'ra-app-reveal' : ''}`}>
      <TouchFeedbackLayer />
      {/* Rich Crimson & Burgundy Ambient Lighting */}
      <div
        className="pointer-events-none fixed inset-0 z-0"
        style={{
          background:
            'radial-gradient(circle at 50% 0%, rgba(185, 28, 28, 0.24) 0%, rgba(127, 29, 29, 0.12) 38%, rgba(12, 2, 4, 0.55) 78%)',
        }}
      />
      <CandlestickBackground paused={backgroundPaused} />

      {/* Collapsible Futuristic Left Sidebar Navigation */}
      {!fullScreenAnalysisActive && (
        <SidebarNav
          activeTab={activeTab}
          isAdminActive={isAdminViewOpen}
          mobileOpen={sidebarMobileOpen}
          desktopOpen={sidebarDesktopOpen}
          generatorOpen={generatorOpen}
          screenshotOpen={screenshotOpen}
          accuracyOpen={accuracyModalOpen}
          profileOpen={profileModalOpen}
          userLabel={userDisplayLabel}
          userSubLabel={userSubLabel}
          userAvatar={memberAvatar}
          onCloseMobile={handleCloseMobileSidebar}
          onToggleDesktop={handleToggleDesktopSidebar}
          onSelectTab={handleNavigateTab}
          onOpenGenerator={handleOpenGenerator}
          onOpenScreenshotAnalysis={handleOpenScreenshotAnalysis}
          onOpenAccuracyAudit={handleOpenAccuracyAudit}
          onOpenManagement={handleOpenManagement}
          onOpenAdminPanel={handleOpenAdminPanel}
          onOpenProfile={handleOpenProfile}
          onLogout={handleLogout}
        />
      )}

      {/* Workspace Content Column (shifts smoothly on desktop when sidebar expands/collapses) */}
      <div
        className={`ra-sidebar-content-shift min-h-dvh flex flex-col ${
          fullScreenAnalysisActive ? '' : sidebarDesktopOpen ? 'lg:pl-[268px]' : 'lg:pl-[72px]'
        }`}
      >
        <div ref={portalStageClipRef} className="flex-1 flex flex-col">
        <div ref={portalStageTransformRef} className="flex-1 flex flex-col">
        {/* Compact Sticky Top App Bar with Animated Sidebar Toggle */}
        {!fullScreenAnalysisActive && (
          <header className="sticky top-0 z-30 h-14 bg-[#130305]/90 backdrop-blur-xl border-b border-red-500/22 px-3 sm:px-5">
            <div className="mx-auto max-w-6xl h-full flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                <SidebarMenuToggle isOpen={sidebarToggleIsOpen} onClick={handleToggleSidebar} />
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.play('click');
                    setSidebarMobileOpen(false);
                    handleNavigateTab('dashboard');
                  }}
                  className="flex items-center gap-2 min-w-0 cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/70"
                >
                  <img
                    src="/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg"
                    alt="RA DRACO X AI PRO Logo"
                    referrerPolicy="no-referrer"
                    className="w-8 h-8 rounded-lg object-contain bg-[#060608] border border-red-500/45 shrink-0"
                  />
                  <span className="font-display text-base sm:text-lg font-extrabold tracking-wider text-white whitespace-nowrap truncate">
                    RA DRACO X AI PRO
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  aria-label={soundEnabled ? 'Mute sound effects' : 'Enable sound effects'}
                  onClick={handleToggleSound}
                  className="w-10 h-10 sm:w-9 sm:h-9 rounded-xl bg-white/[0.04] hover:bg-white/10 border border-white/10 flex items-center justify-center text-zinc-300 cursor-pointer transition-colors duration-150 active:scale-95"
                >
                  {soundEnabled ? (
                    <Volume2 className="w-4 h-4 text-red-400" />
                  ) : (
                    <VolumeX className="w-4 h-4 text-zinc-500" />
                  )}
                </button>
                <PWAInstallButton floatingTopRight />
              </div>
            </div>
          </header>
        )}

        {/* Active Offline Warning Banner */}
        {!isOnline && !fullScreenAnalysisActive && (
          <div className="sticky top-14 z-30 bg-amber-950/95 border-b border-amber-500/40 px-4 py-2 text-center text-xs text-amber-200 flex items-center justify-center gap-2">
            <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Offline — Live signals &amp; AI analysis require an active internet connection.</span>
          </div>
        )}

        {/* Main Content Container */}
        <main className="relative z-10 w-full flex-1 mx-auto max-w-6xl px-3.5 sm:px-6 pt-4 overflow-x-clip">
            {activeTab === 'dashboard' && (
              <DashboardView
                session={session}
                memberName={memberName}
                selectedSymbol={selectedSymbol}
                marketStatus={marketStatus}
                recentSignals={signals}
                signalStats={signalStats}
                onOpenGenerator={handleOpenGenerator}
                onOpenAnalyzerChoice={handleOpenAnalyzerChoice}
                onOpenScreenshotAnalyzer={handleOpenScreenshotAnalysis}
                onOpenPairSelector={handleOpenPairSelector}
                onOpenStrikeHistory={handleOpenStrikeTab}
              />
            )}

            <Suspense
              fallback={
                <div className="ra-glass rounded-3xl p-10 text-center text-sm text-zinc-400">
                  Loading terminal module...
                </div>
              }
            >
              {activeTab === 'live' && (
                <LiveMarketView
                  token={token}
                  watchlist={watchlist}
                  onInspectSymbol={handleInspectSymbol}
                />
              )}

              {activeTab === 'analyzer' && (
                <RealChartAnalyzerView
                  token={token}
                  selectedSymbol={selectedSymbol}
                  defaultTimeframe={defaultTimeframe}
                  marketStatus={marketStatus}
                  showOverlays={showOverlays}
                  onSelectSymbol={setSelectedSymbol}
                  onFullscreenActiveChange={setFullScreenAnalysisActive}
                  onSignalCreated={handleSignalCreated}
                  onBack={handleBackToDashboard}
                />
              )}

              {activeTab === 'strike' && (
                <StrikeHistoryView
                  token={token}
                  signals={signals}
                  stats={signalStats}
                  memberName={memberName}
                  sessionLabel={session.label}
                  onRefreshHistory={refreshSignalsHistory}
                  onBatchSettled={({signals: nextSignals, stats: nextStats}) => {
                    setSignals(filterRealSignalsOnly(nextSignals));
                    setSignalStats(nextStats);
                  }}
                  onSignalUpdated={(updated, nextStats) => {
                    if (isRealSignalRecord(updated)) {
                      setSignals((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
                    }
                    if (nextStats) setSignalStats(nextStats);
                  }}
                  onSignalDeleted={(deletedId, nextStats, nextSignals) => {
                    if (nextSignals) {
                      setSignals(filterRealSignalsOnly(nextSignals));
                    } else {
                      setSignals((prev) => prev.filter((s) => s.id !== deletedId));
                    }
                    if (nextStats) setSignalStats(nextStats);
                  }}
                  onSignalsCleared={(nextStats) => {
                    setSignals([]);
                    if (nextStats) setSignalStats(nextStats);
                  }}
                  onOpenAccuracyAudit={handleOpenAccuracyAudit}
                />
              )}

              {activeTab === 'tools' && (
                <ToolsView
                  token={token}
                  session={session}
                  memberName={memberName}
                  onChangeMemberName={setMemberName}
                  watchlist={watchlist}
                  onAddWatchlistSymbol={handleAddWatchlistSymbol}
                  onRemoveWatchlistSymbol={handleRemoveWatchlistSymbol}
                  defaultTimeframe={defaultTimeframe}
                  onChangeDefaultTimeframe={setDefaultTimeframe}
                  showOverlays={showOverlays}
                  onToggleOverlays={handleToggleOverlays}
                  soundEnabled={soundEnabled}
                  soundVolume={soundVolume}
                  onToggleSound={handleToggleSound}
                  onChangeSoundVolume={handleChangeSoundVolume}
                  onOpenStrike={handleOpenStrikeTab}
                  adminRequested={adminRequested}
                  toolsResetNonce={toolsResetNonce}
                  onClearAdminRequest={handleClearAdminRequest}
                  onAdminOpenChange={setIsAdminViewOpen}
                  onLogout={handleLogout}
                />
              )}

              {activeTab === 'digital-id' && (
                <DracoDigitalIdView
                  token={token}
                  reducedMotion={effectiveReducedMotion}
                  onPreviewVerification={handleOpenPublicVerify}
                />
              )}

              {activeTab === 'system-init' && (
                <SystemInitView
                  token={token}
                  preferences={experiencePrefs}
                  saving={experiencePrefsSaving}
                  onUpdatePreferences={handleUpdateExperiencePrefs}
                  onPreviewStartup={() => setStartupOverlayOpen(true)}
                />
              )}

              {activeTab === 'client-reviews' && (
                <DracoClientReviewsView
                  token={token}
                  userDisplayName={userDisplayLabel}
                  userAvatar={memberAvatar}
                />
              )}
            </Suspense>
        </main>
        </div>
        </div>
      </div>

      {/* Popups & Modals */}
      <MarketSelectorModal
        open={pairSelectorOpen}
        token={token}
        selectedSymbol={selectedSymbol.symbol}
        onSelect={setSelectedSymbol}
        onClose={() => setPairSelectorOpen(false)}
      />

      <AnalyzerChoiceModal
        open={analyzerChoiceOpen}
        onClose={() => setAnalyzerChoiceOpen(false)}
        onOpenRealAnalyzer={() => handleNavigateTab('analyzer')}
      />

      {/* Synchronized Full-Viewport Overlay Stage (travels through the same 3D portal at z-52) */}
      <div
        ref={portalModalClipRef}
        className={
          generatorOpen || screenshotOpen || accuracyModalOpen || profileModalOpen
            ? `fixed inset-0 ${
                fullScreenAnalysisActive ? 'z-[80]' : profileModalOpen ? 'z-[110]' : 'z-50'
              }`
            : 'fixed inset-0 pointer-events-none invisible'
        }
      >
        <div ref={portalModalTransformRef} className="w-full h-full">
          <ProfileModal
            open={profileModalOpen}
            token={token}
            initialName={userDisplayLabel}
            initialPicture={memberAvatar}
            email={session.email}
            accessLabel={session.label}
            expiresAt={session.expiresAt}
            useBodyPortal={false}
            onSaved={({name, picture}) => {
              setMemberName(name);
              setMemberAvatar(picture);
            }}
            onClose={handleCloseActiveOverlay}
          />

          <Suspense fallback={null}>
            {generatorOpen && (
              <SignalGeneratorModal
                open={generatorOpen}
                token={token}
                selectedSymbol={selectedSymbol}
                defaultTimeframe={defaultTimeframe}
                marketStatus={marketStatus}
                onSelectSymbol={setSelectedSymbol}
                onFullscreenActiveChange={setFullScreenAnalysisActive}
                onSignalCreated={handleSignalCreated}
                onClose={handleCloseActiveOverlay}
              />
            )}

            {screenshotOpen && (
              <ScreenshotAnalyzerModal
                open={screenshotOpen}
                token={token}
                marketStatus={marketStatus}
                onSignalCreated={handleSignalCreated}
                onFullscreenActiveChange={setFullScreenAnalysisActive}
                onClose={handleCloseActiveOverlay}
              />
            )}

            {accuracyModalOpen && token && (
              <AccuracyAnalyticsModal
                open={accuracyModalOpen}
                token={token}
                onClose={handleCloseActiveOverlay}
              />
            )}
          </Suspense>
        </div>
      </div>

      <Suspense fallback={null}>
        {startupOverlayOpen && token && (
          <SystemInitOverlay
            open={startupOverlayOpen}
            token={token}
            mode={experiencePrefs.startupMode}
            reducedMotion={effectiveReducedMotion}
            onComplete={() => setStartupOverlayOpen(false)}
          />
        )}
      </Suspense>

      <DracoPortalOverlay
        request={portalRequest}
        stageClipRef={portalStageClipRef}
        stageTransformRef={portalStageTransformRef}
        modalClipRef={portalModalClipRef}
        modalTransformRef={portalModalTransformRef}
        destinationReadyRef={portalDestinationReadyRef}
        onCommitDestination={commitPendingPortal}
        onComplete={handlePortalComplete}
      />
    </div>
  );
}
