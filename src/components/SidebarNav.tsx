import React, {useEffect, useRef, useState} from 'react';
import {
  CandlestickChart,
  Cpu,
  CreditCard,
  Image as ImageIcon,
  LayoutGrid,
  LogOut,
  PanelLeftClose,
  Pencil,
  Radio,
  ScanLine,
  Shield,
  ShieldCheck,
  Star,
  Target,
  Wrench,
  X,
} from 'lucide-react';
import {soundEngine} from '../utils/soundEngine';
import {getInitials} from './ProfileModal';

export type NavTab =
  | 'dashboard'
  | 'live'
  | 'strike'
  | 'tools'
  | 'analyzer'
  | 'digital-id'
  | 'system-init'
  | 'client-reviews';

interface SidebarNavProps {
  activeTab: NavTab;
  isAdminActive: boolean;
  mobileOpen: boolean;
  desktopOpen: boolean;
  generatorOpen: boolean;
  screenshotOpen: boolean;
  accuracyOpen: boolean;
  profileOpen?: boolean;
  userLabel: string;
  userSubLabel?: string;
  userAvatar?: string;
  onCloseMobile: () => void;
  onToggleDesktop: () => void;
  onSelectTab: (tab: NavTab) => void;
  onOpenGenerator: () => void;
  onOpenScreenshotAnalysis: () => void;
  onOpenAccuracyAudit: () => void;
  onOpenManagement: () => void;
  onOpenAdminPanel: () => void;
  onOpenProfile: () => void;
  onLogout: () => void;
}

interface SidebarItemConfig {
  id: string;
  label: string;
  Icon: React.ElementType;
  active: boolean;
  accent?: 'admin';
  onClick: () => void;
}

interface MenuToggleButtonProps {
  isOpen: boolean;
  onClick: () => void;
  controlsId?: string;
}

export const SidebarMenuToggle: React.FC<MenuToggleButtonProps> = ({
  isOpen,
  onClick,
  controlsId = 'ra-primary-sidebar',
}) => {
  return (
    <button
      type="button"
      aria-label={isOpen ? 'Close navigation menu' : 'Open navigation menu'}
      aria-expanded={isOpen}
      aria-controls={controlsId}
      onClick={(e) => {
        e.stopPropagation();
        soundEngine.play(isOpen ? 'popupClose' : 'click');
        onClick();
      }}
      className="ra-menu-toggle relative w-11 h-11 sm:w-10 sm:h-10 rounded-xl bg-white/[0.04] hover:bg-red-500/12 border border-white/10 hover:border-red-500/45 flex items-center justify-center text-zinc-100 cursor-pointer shrink-0 transition-colors duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/70"
    >
      <span className="sr-only">{isOpen ? 'Close menu' : 'Open menu'}</span>
      <span aria-hidden="true" className="relative w-[18px] h-[14px] flex flex-col justify-between">
        <span
          className={`ra-menu-bar block h-[1.75px] w-full rounded-full bg-current origin-center ${
            isOpen ? 'translate-y-[6.1px] rotate-45 text-red-400' : ''
          }`}
        />
        <span
          className={`ra-menu-bar block h-[1.75px] w-3.5 rounded-full bg-current origin-center ${
            isOpen ? 'opacity-0 scale-x-0' : 'opacity-90'
          }`}
        />
        <span
          className={`ra-menu-bar block h-[1.75px] w-full rounded-full bg-current origin-center ${
            isOpen ? '-translate-y-[6.1px] -rotate-45 text-red-400' : ''
          }`}
        />
      </span>
    </button>
  );
};

const LOGO_SRC = '/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg';

export const SidebarNav: React.FC<SidebarNavProps> = React.memo(({
  activeTab,
  isAdminActive,
  mobileOpen,
  desktopOpen,
  generatorOpen,
  screenshotOpen,
  accuracyOpen,
  profileOpen = false,
  userLabel,
  userSubLabel,
  userAvatar,
  onCloseMobile,
  onToggleDesktop,
  onSelectTab,
  onOpenGenerator,
  onOpenScreenshotAnalysis,
  onOpenAccuracyAudit,
  onOpenManagement,
  onOpenAdminPanel,
  onOpenProfile,
  onLogout,
}) => {
  const [logoFailed, setLogoFailed] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [openCycle, setOpenCycle] = useState(0);
  const lastTapMsRef = useRef(0);
  const sidebarRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setAvatarFailed(false);
  }, [userAvatar]);

  // Increment stagger animation cycle when opening mobile drawer or expanding desktop sidebar
  useEffect(() => {
    if (mobileOpen || desktopOpen) {
      setOpenCycle((c) => c + 1);
    }
  }, [mobileOpen, desktopOpen]);

  // Lock background page scroll reliably while the mobile drawer is open
  useEffect(() => {
    if (!mobileOpen) return;
    if (typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches) {
      return;
    }

    const scrollY = window.scrollY;
    const html = document.documentElement;
    const body = document.body;

    const prevHtmlOverflow = html.style.overflow;
    const prevHtmlOverscroll = html.style.overscrollBehavior;
    const prevBodyOverflow = body.style.overflow;
    const prevBodyPosition = body.style.position;
    const prevBodyTop = body.style.top;
    const prevBodyLeft = body.style.left;
    const prevBodyRight = body.style.right;
    const prevBodyWidth = body.style.width;

    html.style.overflow = 'hidden';
    html.style.overscrollBehavior = 'contain';
    body.style.overflow = 'hidden';
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';

    return () => {
      html.style.overflow = prevHtmlOverflow;
      html.style.overscrollBehavior = prevHtmlOverscroll;
      body.style.overflow = prevBodyOverflow;
      body.style.position = prevBodyPosition;
      body.style.top = prevBodyTop;
      body.style.left = prevBodyLeft;
      body.style.right = prevBodyRight;
      body.style.width = prevBodyWidth;
      window.scrollTo({top: scrollY, behavior: 'instant' as ScrollBehavior});
    };
  }, [mobileOpen]);

  // Close drawer on Escape (mobile overlay & expanded desktop sidebar)
  useEffect(() => {
    if (!mobileOpen && !desktopOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches) {
        if (desktopOpen) {
          soundEngine.play('popupClose');
          onToggleDesktop();
        }
      } else if (mobileOpen) {
        soundEngine.play('popupClose');
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, desktopOpen, onCloseMobile, onToggleDesktop]);

  // Guard against accidental double-taps on touchscreens
  const runNavAction = (action: () => void, sound: 'click' | 'popupOpen' = 'click') => {
    const now = Date.now();
    if (now - lastTapMsRef.current < 160) return;
    lastTapMsRef.current = now;
    soundEngine.play(sound);
    action();
    onCloseMobile();
  };

  const hasModalActive = generatorOpen || screenshotOpen || accuracyOpen || profileOpen;
  const showUserAvatar = Boolean(userAvatar) && !avatarFailed;

  const primaryItems: SidebarItemConfig[] = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      Icon: LayoutGrid,
      active: activeTab === 'dashboard' && !hasModalActive,
      onClick: () => runNavAction(() => onSelectTab('dashboard')),
    },
    {
      id: 'live',
      label: 'Live Markets',
      Icon: Radio,
      active: activeTab === 'live' && !hasModalActive,
      onClick: () => runNavAction(() => onSelectTab('live')),
    },
    {
      id: 'analyzer',
      label: 'Chart Analyzer',
      Icon: CandlestickChart,
      active: activeTab === 'analyzer' && !hasModalActive,
      onClick: () => runNavAction(() => onSelectTab('analyzer')),
    },
    {
      id: 'strike',
      label: 'Signal History',
      Icon: Target,
      active: activeTab === 'strike' && !hasModalActive,
      onClick: () => runNavAction(() => onSelectTab('strike')),
    },
  ];

  const analysisItems: SidebarItemConfig[] = [
    {
      id: 'screenshot',
      label: 'Screenshot Analysis',
      Icon: ImageIcon,
      active: screenshotOpen,
      onClick: () => runNavAction(onOpenScreenshotAnalysis, 'popupOpen'),
    },
    {
      id: 'accuracy',
      label: 'Accuracy Audit',
      Icon: ShieldCheck,
      active: accuracyOpen,
      onClick: () => runNavAction(onOpenAccuracyAudit, 'click'),
    },
  ];

  const toolsTabActive = activeTab === 'tools' && !hasModalActive;

  const managementItems: SidebarItemConfig[] = [
    {
      id: 'tools',
      label: 'Tools',
      Icon: Wrench,
      active: toolsTabActive && !isAdminActive,
      onClick: () => runNavAction(onOpenManagement),
    },
    {
      id: 'admin',
      label: 'RA DRACO ADMIN',
      Icon: Shield,
      active: toolsTabActive && isAdminActive,
      accent: 'admin',
      onClick: () => runNavAction(onOpenAdminPanel, 'popupOpen'),
    },
  ];

  const experienceItems: SidebarItemConfig[] = [
    {
      id: 'digital-id',
      label: 'DRACO DIGITAL ID',
      Icon: CreditCard,
      active: activeTab === 'digital-id' && !hasModalActive,
      onClick: () => runNavAction(() => onSelectTab('digital-id')),
    },
    {
      id: 'system-init',
      label: 'SYSTEM INITIALIZATION',
      Icon: Cpu,
      active: activeTab === 'system-init' && !hasModalActive,
      onClick: () => runNavAction(() => onSelectTab('system-init')),
    },
  ];

  const communityItems: SidebarItemConfig[] = [
    {
      id: 'client-reviews',
      label: 'DRACO CLIENT REVIEWS',
      Icon: Star,
      active: activeTab === 'client-reviews' && !hasModalActive,
      onClick: () => runNavAction(() => onSelectTab('client-reviews')),
    },
  ];

  const showLabelsClass = desktopOpen ? 'flex' : 'flex lg:hidden';
  const showBlockLabelClass = desktopOpen ? 'block' : 'block lg:hidden';

  const renderNavButton = (item: SidebarItemConfig, staggerIdx: number) => {
    const Icon = item.Icon;
    return (
      <button
        key={`${item.id}-${mobileOpen ? openCycle : 'd'}`}
        type="button"
        title={!desktopOpen ? item.label : undefined}
        aria-current={item.active ? 'page' : undefined}
        onClick={item.onClick}
        style={mobileOpen ? {animationDelay: `${staggerIdx * 24}ms`} : undefined}
        className={`ra-sidebar-item group w-full min-h-[38px] sm:min-h-[42px] rounded-xl flex items-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/70 ${
          desktopOpen ? 'px-2.5 gap-2.5 sm:gap-3 justify-start' : 'px-2.5 gap-2.5 sm:gap-3 justify-start lg:px-0 lg:justify-center'
        } ${mobileOpen ? 'ra-sidebar-stagger' : ''} ${
          item.active ? 'ra-sidebar-item-active' : 'ra-sidebar-item-idle'
        }`}
      >
        <span
          aria-hidden="true"
          className={`ra-nav-icon-wrap relative z-[1] w-7 h-7 sm:w-[30px] sm:h-[30px] rounded-lg flex items-center justify-center shrink-0 ${
            item.active ? 'ra-nav-icon-wrap-active' : ''
          }`}
        >
          <Icon
            className={`w-[15px] h-[15px] sm:w-[16px] sm:h-[16px] transition-all duration-150 ${
              item.active
                ? 'text-red-300 drop-shadow-[0_0_8px_rgba(248,113,113,0.85)]'
                : item.accent === 'admin'
                  ? 'text-red-400/95 drop-shadow-[0_0_6px_rgba(239,68,68,0.45)] group-hover:text-red-300 group-hover:drop-shadow-[0_0_8px_rgba(239,68,68,0.75)]'
                  : 'text-zinc-300/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)] group-hover:text-red-300 group-hover:drop-shadow-[0_0_7px_rgba(239,68,68,0.65)]'
            }`}
          />
        </span>
        <span
          className={`relative z-[1] text-[13px] sm:text-[13.5px] leading-tight whitespace-nowrap truncate ${showBlockLabelClass} ${
            item.active
              ? 'ra-nav-text-3d-active font-bold tracking-[0.03em]'
              : item.accent === 'admin'
                ? 'ra-nav-text-3d font-bold tracking-[0.03em]'
                : 'ra-nav-text-3d font-semibold tracking-[0.022em]'
          }`}
        >
          {item.label}
        </span>
      </button>
    );
  };

  return (
    <>
      {/* Mobile Backdrop Overlay */}
      <div
        aria-hidden="true"
        onClick={(e) => {
          e.stopPropagation();
          soundEngine.play('popupClose');
          onCloseMobile();
        }}
        className={`ra-sidebar-overlay fixed inset-0 z-[55] bg-black/72 backdrop-blur-[3px] lg:hidden ${
          mobileOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* Collapsible Futuristic Left Sidebar (Mobile Drawer + Desktop Expandable Rail) */}
      <aside
        id="ra-primary-sidebar"
        ref={sidebarRef}
        aria-label="Primary Navigation"
        onClick={(e) => e.stopPropagation()}
        className={`ra-sidebar-shell fixed top-0 bottom-0 left-0 h-[100dvh] max-h-[100dvh] z-[60] flex flex-col w-[min(82vw,296px)] bg-gradient-to-b from-[#160409]/96 via-[#0d0205]/98 to-[#090103]/99 backdrop-blur-2xl border-r border-red-500/24 shadow-[12px_0_42px_rgba(0,0,0,0.78),0_0_28px_rgba(220,38,38,0.1)] ${
          mobileOpen ? 'translate-x-0 pointer-events-auto' : '-translate-x-full pointer-events-none'
        } lg:translate-x-0 lg:pointer-events-auto ${desktopOpen ? 'lg:w-[268px]' : 'lg:w-[72px]'}`}
      >
        {/* Subtle Top Crimson Hairline Accent */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-500/55 to-transparent"
        />

        {/* Brand Header */}
        <div
          className={`h-12 sm:h-14 shrink-0 flex items-center border-b border-white/[0.07] ${
            desktopOpen ? 'px-3 justify-between gap-2' : 'px-3 justify-between gap-2 lg:px-0 lg:justify-center'
          }`}
        >
          <button
            type="button"
            title={!desktopOpen ? 'RA DRACO X AI PRO' : undefined}
            onClick={() => runNavAction(() => onSelectTab('dashboard'))}
            className={`flex items-center gap-2.5 min-w-0 cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/70 ${
              desktopOpen ? '' : 'lg:justify-center'
            }`}
          >
            {logoFailed ? (
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-red-600/35 to-black border border-red-500/45 flex items-center justify-center font-display text-sm font-extrabold text-red-200 shrink-0">
                RA
              </div>
            ) : (
              <img
                src={LOGO_SRC}
                alt="RA DRACO X AI PRO"
                referrerPolicy="no-referrer"
                onError={() => setLogoFailed(true)}
                className="w-9 h-9 rounded-xl object-contain bg-[#060608] border border-red-500/45 shadow-[0_0_14px_rgba(220,38,38,0.22)] shrink-0"
              />
            )}
            <div className={`min-w-0 text-left ${showBlockLabelClass}`}>
              <span className="ra-nav-brand-3d font-display text-[17.5px] font-extrabold tracking-[0.09em] text-white leading-none block whitespace-nowrap truncate">
                RA DRACO <span className="text-red-500 drop-shadow-[0_0_8px_rgba(239,68,68,0.55)]">X AI</span>
              </span>
              <span className="text-[10.5px] font-medium tracking-[0.06em] text-zinc-400/90 leading-none block mt-1 whitespace-nowrap truncate">
                Trading Terminal
              </span>
            </div>
          </button>

          {/* Mobile Close Button */}
          <button
            type="button"
            aria-label="Close navigation sidebar"
            onClick={() => {
              soundEngine.play('popupClose');
              onCloseMobile();
            }}
            className="lg:hidden w-10 h-10 rounded-xl bg-white/[0.04] hover:bg-red-500/15 border border-white/10 hover:border-red-500/40 flex items-center justify-center text-zinc-300 hover:text-white shrink-0 cursor-pointer transition-colors duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/70"
          >
            <X className="w-4 h-4" />
          </button>

          {/* Desktop Collapse Button (shown when expanded) */}
          {desktopOpen && (
            <button
              type="button"
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              onClick={() => {
                soundEngine.play('popupClose');
                onToggleDesktop();
              }}
              className="hidden lg:flex w-8 h-8 rounded-lg bg-white/[0.03] hover:bg-red-500/15 border border-white/[0.08] hover:border-red-500/40 items-center justify-center text-zinc-400 hover:text-white shrink-0 cursor-pointer transition-colors duration-150 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/70"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Scrollable Navigation Body */}
        <nav className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2.5 sm:px-3 py-2 sm:py-3 space-y-2.5 sm:space-y-3.5">
          {/* Primary Action: Generate Signal */}
          <div>
            <button
              type="button"
              title={!desktopOpen ? 'Generate Signal' : undefined}
              onClick={() => runNavAction(onOpenGenerator, 'popupOpen')}
              className={`ra-sidebar-cta group w-full min-h-[40px] sm:min-h-[43px] rounded-xl flex items-center font-bold text-[13px] sm:text-[13.5px] tracking-[0.03em] text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 ${
                desktopOpen ? 'px-3.5 gap-2.5 justify-center' : 'px-3.5 gap-2.5 justify-center lg:px-0'
              }`}
            >
              <ScanLine className="w-[17px] h-[17px] shrink-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.55)] transition-transform duration-150 group-hover:scale-110" />
              <span
                className={`whitespace-nowrap truncate drop-shadow-[0_1px_2px_rgba(40,4,8,0.85)] ${showBlockLabelClass}`}
              >
                Generate Signal
              </span>
            </button>
          </div>

          {/* Core Workspace Group */}
          <div className="space-y-1">
            <div className={`items-center gap-2 px-2 pb-0.5 ${showLabelsClass}`}>
              <p className="ra-nav-section-label text-[10px] font-bold uppercase tracking-[0.16em] shrink-0">
                Workspace
              </p>
              <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-red-500/30 via-white/[0.08] to-transparent" />
            </div>
            {primaryItems.map((item, idx) => renderNavButton(item, idx))}
          </div>

          {/* Subtle Divider (collapsed rail only) */}
          <div aria-hidden="true" className={`h-px bg-white/[0.07] mx-1 ${desktopOpen ? 'hidden' : 'hidden lg:block'}`} />

          {/* Analysis Group */}
          <div className="space-y-1">
            <div className={`items-center gap-2 px-2 pb-0.5 ${showLabelsClass}`}>
              <p className="ra-nav-section-label text-[10px] font-bold uppercase tracking-[0.16em] shrink-0">
                Analysis
              </p>
              <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-red-500/30 via-white/[0.08] to-transparent" />
            </div>
            {analysisItems.map((item, idx) => renderNavButton(item, primaryItems.length + idx))}
          </div>

          {/* Subtle Divider (collapsed rail only) */}
          <div aria-hidden="true" className={`h-px bg-white/[0.07] mx-1 ${desktopOpen ? 'hidden' : 'hidden lg:block'}`} />

          {/* Management Group (Tools + RA DRACO ADMIN protected by server-side Admin login) */}
          <div className="space-y-1">
            <div className={`items-center gap-2 px-2 pb-0.5 ${showLabelsClass}`}>
              <p className="ra-nav-section-label text-[10px] font-bold uppercase tracking-[0.16em] shrink-0">
                Management
              </p>
              <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-red-500/30 via-white/[0.08] to-transparent" />
            </div>
            {managementItems.map((item, idx) =>
              renderNavButton(item, primaryItems.length + analysisItems.length + idx),
            )}
          </div>

          {/* Subtle Divider (collapsed rail only) */}
          <div aria-hidden="true" className={`h-px bg-white/[0.07] mx-1 ${desktopOpen ? 'hidden' : 'hidden lg:block'}`} />

          {/* DRACO EXPERIENCE Group */}
          <div className="space-y-1">
            <div className={`items-center gap-2 px-2 pb-0.5 ${showLabelsClass}`}>
              <p className="ra-nav-section-label text-[10px] font-bold uppercase tracking-[0.16em] shrink-0">
                DRACO EXPERIENCE
              </p>
              <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-red-500/30 via-white/[0.08] to-transparent" />
            </div>
            {experienceItems.map((item, idx) =>
              renderNavButton(
                item,
                primaryItems.length + analysisItems.length + managementItems.length + idx,
              ),
            )}
          </div>

          {/* Subtle Divider (collapsed rail only) */}
          <div aria-hidden="true" className={`h-px bg-white/[0.07] mx-1 ${desktopOpen ? 'hidden' : 'hidden lg:block'}`} />

          {/* COMMUNITY Group */}
          <div className="space-y-1">
            <div className={`items-center gap-2 px-2 pb-0.5 ${showLabelsClass}`}>
              <p className="ra-nav-section-label text-[10px] font-bold uppercase tracking-[0.16em] shrink-0">
                COMMUNITY
              </p>
              <span aria-hidden="true" className="h-px flex-1 bg-gradient-to-r from-red-500/30 via-white/[0.08] to-transparent" />
            </div>
            {communityItems.map((item, idx) =>
              renderNavButton(
                item,
                primaryItems.length + analysisItems.length + managementItems.length + experienceItems.length + idx,
              ),
            )}
          </div>
        </nav>

        {/* Account Profile Card & Footer */}
        <div className="shrink-0 border-t border-white/[0.07] px-2.5 py-2 sm:p-2.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] space-y-1.5">
          <button
            type="button"
            title={!desktopOpen ? `${userLabel} · Edit Profile` : 'Edit Profile'}
            aria-label="Open profile settings"
            onClick={() => runNavAction(onOpenProfile, 'popupOpen')}
            className={`ra-sidebar-item group w-full rounded-xl flex items-center cursor-pointer !border-white/[0.08] hover:!border-red-500/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/70 ${
              desktopOpen
                ? 'px-2 py-1.5 gap-2.5 justify-start'
                : 'px-2 py-1.5 gap-2.5 justify-start lg:px-0 lg:py-1.5 lg:justify-center'
            } ${profileOpen ? 'ra-sidebar-item-active' : 'ra-sidebar-item-idle'}`}
          >
            <span className="relative z-[1] w-8 h-8 sm:w-9 sm:h-9 rounded-full p-[1.5px] bg-gradient-to-br from-red-400/90 via-red-600/80 to-red-950 shadow-[0_0_12px_rgba(239,68,68,0.32)] group-hover:shadow-[0_0_16px_rgba(239,68,68,0.55)] transition-shadow shrink-0">
              <span className="w-full h-full rounded-full overflow-hidden bg-gradient-to-b from-[#23070f] to-[#0b0204] flex items-center justify-center">
                {showUserAvatar ? (
                  <img
                    src={userAvatar}
                    alt={userLabel}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="ra-nav-text-3d-active font-display text-xs font-extrabold tracking-wider select-none">
                    {getInitials(userLabel)}
                  </span>
                )}
              </span>
            </span>

            <span className={`relative z-[1] min-w-0 flex-1 text-left ${showBlockLabelClass}`}>
              <span className="ra-nav-text-3d text-[12.5px] sm:text-[13px] font-semibold tracking-[0.02em] block truncate leading-tight">
                {userLabel}
              </span>
              <span className="text-[10px] text-zinc-400/90 block truncate leading-tight mt-0.5">
                {userSubLabel || 'Edit profile'}
              </span>
            </span>

            <span
              aria-hidden="true"
              className={`relative z-[1] w-6 h-6 rounded-md bg-white/[0.04] group-hover:bg-red-500/20 border border-white/[0.08] group-hover:border-red-500/40 items-center justify-center text-zinc-400 group-hover:text-red-200 transition-colors shrink-0 ${showLabelsClass}`}
            >
              <Pencil className="w-3 h-3" />
            </span>
          </button>

          <button
            type="button"
            title={!desktopOpen ? 'Lock Terminal' : undefined}
            onClick={() => runNavAction(onLogout)}
            className={`ra-sidebar-item ra-sidebar-item-idle group w-full min-h-[36px] sm:min-h-[40px] rounded-xl flex items-center cursor-pointer !border-white/[0.08] hover:!border-red-500/38 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/70 ${
              desktopOpen ? 'px-2.5 gap-2.5 justify-start' : 'px-2.5 gap-2.5 justify-start lg:px-0 lg:justify-center'
            }`}
          >
            <span
              aria-hidden="true"
              className="ra-nav-icon-wrap relative z-[1] w-6 h-6 sm:w-7 sm:h-7 rounded-lg flex items-center justify-center shrink-0"
            >
              <LogOut className="w-3.5 h-3.5 text-zinc-300/85 group-hover:text-red-300 transition-colors" />
            </span>
            <span
              className={`ra-nav-text-3d-sub relative z-[1] text-[12.5px] sm:text-[13px] font-semibold tracking-[0.022em] whitespace-nowrap truncate ${showBlockLabelClass}`}
            >
              Lock Terminal
            </span>
          </button>
        </div>
      </aside>
    </>
  );
});
