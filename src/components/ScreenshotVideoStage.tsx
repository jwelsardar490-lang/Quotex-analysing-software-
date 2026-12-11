import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Play} from 'lucide-react';
import {
  getNextPlaylistIndex,
  readStoredPlaylistIndex,
  SCREENSHOT_VIDEO_PLAYLIST,
  writeStoredPlaylistIndex,
  type ScreenshotVideoItem,
} from '../constants/screenshotVideoPlaylist';

export type VideoPlaybackStatus =
  | 'idle'
  | 'playing'
  | 'transitioning'
  | 'paused-autoplay'
  | 'error'
  | 'all-failed';

export type VideoLoadingStatus = 'idle' | 'loading' | 'ready' | 'stalled' | 'error';

export interface ScreenshotVideoPlaybackState {
  currentIndex: number;
  totalCount: number;
  currentSource: string | null;
  playbackStatus: VideoPlaybackStatus;
  loadingStatus: VideoLoadingStatus;
  errorMessage: string | null;
  failedIndices: number[];
  completedCycles: number;
}

interface ScreenshotVideoStageProps {
  active: boolean;
  prefersReducedMotion: boolean;
  playlist?: readonly ScreenshotVideoItem[];
  renderFallback: () => React.ReactNode;
}

// Opening duration for the original Future Signal candlestick animation before the first video clip
const INTRO_CANDLESTICK_MS = 3400;
// Each video animation plays a crisp ~3.4s highlight so users see all clips smoothly during a single scan
const CLIP_HIGHLIGHT_MS = 3400;
// Pre-buffer the immediate next clip on the standby slot once the current clip has played briefly
const PRELOAD_NEXT_DELAY_MS = 1100;
// Subtle red-neon crossfade & sweep transition duration (smooth, lightweight, never sluggish)
const TRANSITION_DURATION_MS = 440;
// Skip potential black lead-in frame at t=0 on longer exported clips
const LEAD_IN_OFFSET_SEC = 0.25;
// Safety timeout strictly when waiting for a clip that fails to buffer/start
const LOAD_STALL_TIMEOUT_MS = 8000;
// Minimum active display before advancing the persisted resume cursor on unmount (guards StrictMode)
const MIN_SEEN_MS_FOR_RESUME_ADVANCE = 700;

type SlotId = 0 | 1;

function configureMobileVideo(video: HTMLVideoElement): void {
  video.defaultMuted = true;
  video.muted = true;
  video.playsInline = true;
  video.loop = false;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', 'true');
  video.setAttribute('muted', '');
}

function releaseVideoSlot(video: HTMLVideoElement | null): void {
  if (!video) return;
  try {
    video.pause();
    video.removeAttribute('src');
    video.load();
  } catch {
    // Ignore teardown edge cases
  }
}

function seekPastLeadIn(video: HTMLVideoElement): void {
  try {
    if (
      Number.isFinite(video.duration) &&
      video.duration > LEAD_IN_OFFSET_SEC + 1.5 &&
      video.currentTime < LEAD_IN_OFFSET_SEC
    ) {
      video.currentTime = LEAD_IN_OFFSET_SEC;
    }
  } catch {
    // Ignore seek errors on streams that are not seekable yet
  }
}

export const ScreenshotVideoStage: React.FC<ScreenshotVideoStageProps> = ({
  active,
  prefersReducedMotion,
  playlist = SCREENSHOT_VIDEO_PLAYLIST,
  renderFallback,
}) => {
  const totalCount = playlist.length;
  const slotARef = useRef<HTMLVideoElement | null>(null);
  const slotBRef = useRef<HTMLVideoElement | null>(null);

  const [showingIntro, setShowingIntro] = useState<boolean>(true);
  const [exitingIntro, setExitingIntro] = useState<boolean>(false);
  const [activeSlot, setActiveSlot] = useState<SlotId>(0);
  const [exitingSlot, setExitingSlot] = useState<SlotId | null>(null);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [transitionSweepKey, setTransitionSweepKey] = useState<number>(0);

  const [state, setState] = useState<ScreenshotVideoPlaybackState>(() => {
    const initialIndex = readStoredPlaylistIndex(totalCount);
    return {
      currentIndex: initialIndex,
      totalCount,
      currentSource: playlist[initialIndex]?.src ?? null,
      playbackStatus: totalCount > 0 ? 'idle' : 'all-failed',
      loadingStatus: totalCount > 0 ? 'loading' : 'error',
      errorMessage: totalCount > 0 ? null : 'No animation video sources registered.',
      failedIndices: [],
      completedCycles: 0,
    };
  });

  // Synchronous refs keep playback progression glitch-free with zero stale closures
  const showingIntroRef = useRef<boolean>(true);
  const activeSlotRef = useRef<SlotId>(0);
  const currentIndexRef = useRef<number>(state.currentIndex);
  const preloadedSlotRef = useRef<{slot: SlotId; index: number; src: string} | null>(null);
  const activeRef = useRef<boolean>(active);
  const reducedMotionRef = useRef<boolean>(prefersReducedMotion);
  const playlistRef = useRef<readonly ScreenshotVideoItem[]>(playlist);
  const playTokenRef = useRef<number>(0);
  const handledTokenRef = useRef<number>(0);
  const failedThisCycleRef = useRef<Set<number>>(new Set());
  const playedSuccessInCycleRef = useRef<boolean>(false);
  const hasPlayedCurrentRef = useRef<boolean>(false);
  const currentStartedAtRef = useRef<number>(0);

  const clipTimerRef = useRef<number | null>(null);
  const preloadTimerRef = useRef<number | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const loadWatchdogTimerRef = useRef<number | null>(null);
  const advanceRef = useRef<(reason: 'highlight' | 'ended' | 'error', errorDetail?: string, expectedToken?: number) => void>(
    () => {},
  );

  activeRef.current = active;
  reducedMotionRef.current = prefersReducedMotion;
  playlistRef.current = playlist;

  const getSlotEl = useCallback((slot: SlotId): HTMLVideoElement | null => {
    return slot === 0 ? slotARef.current : slotBRef.current;
  }, []);

  const clearClipAndPreloadTimers = useCallback(() => {
    if (clipTimerRef.current !== null) {
      window.clearTimeout(clipTimerRef.current);
      clipTimerRef.current = null;
    }
    if (preloadTimerRef.current !== null) {
      window.clearTimeout(preloadTimerRef.current);
      preloadTimerRef.current = null;
    }
  }, []);

  const clearLoadWatchdog = useCallback(() => {
    if (loadWatchdogTimerRef.current !== null) {
      window.clearTimeout(loadWatchdogTimerRef.current);
      loadWatchdogTimerRef.current = null;
    }
  }, []);

  const clearAllTimers = useCallback(() => {
    clearClipAndPreloadTimers();
    clearLoadWatchdog();
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
  }, [clearClipAndPreloadTimers, clearLoadWatchdog]);

  const syncFailedSnapshot = useCallback((): number[] => {
    return Array.from(failedThisCycleRef.current).sort((a, b) => a - b);
  }, []);

  // Quietly stage a specific upcoming clip on a hidden standby video slot
  const preloadIndexInSlot = useCallback(
    (index: number, targetSlot: SlotId, forToken: number) => {
      if (!activeRef.current || forToken !== playTokenRef.current) return;
      const list = playlistRef.current;
      const nextItem = list[index];
      if (!nextItem?.src) return;

      const standbyVideo = getSlotEl(targetSlot);
      if (!standbyVideo) return;

      if (
        preloadedSlotRef.current &&
        preloadedSlotRef.current.slot === targetSlot &&
        preloadedSlotRef.current.src === nextItem.src
      ) {
        return;
      }

      configureMobileVideo(standbyVideo);
      standbyVideo.preload = 'auto';
      standbyVideo.src = nextItem.src;
      try {
        standbyVideo.load();
        preloadedSlotRef.current = {slot: targetSlot, index, src: nextItem.src};
      } catch {
        preloadedSlotRef.current = null;
      }
    },
    [getSlotEl],
  );

  // Quietly stage only the single immediate next clip on the hidden slot right before switching
  const preloadNextInStandby = useCallback(
    (forToken: number) => {
      if (!activeRef.current || forToken !== playTokenRef.current) return;
      const list = playlistRef.current;
      if (list.length <= 1) return;

      const step = getNextPlaylistIndex(currentIndexRef.current, list.length, failedThisCycleRef.current);
      if (step.allFailed || step.nextIndex === currentIndexRef.current) return;

      const standbySlot: SlotId = activeSlotRef.current === 0 ? 1 : 0;
      preloadIndexInSlot(step.nextIndex, standbySlot, forToken);
    },
    [preloadIndexInSlot],
  );

  // Schedule the smooth ~3.4s showcase cut ONLY once active video frames have actually begun playing
  const armClipShowcaseTimers = useCallback(
    (token: number) => {
      clearClipAndPreloadTimers();
      const list = playlistRef.current;
      if (list.length <= 1 || !activeRef.current || token !== playTokenRef.current) return;

      preloadTimerRef.current = window.setTimeout(() => {
        preloadTimerRef.current = null;
        preloadNextInStandby(token);
      }, PRELOAD_NEXT_DELAY_MS);

      clipTimerRef.current = window.setTimeout(() => {
        clipTimerRef.current = null;
        advanceRef.current('highlight', undefined, token);
      }, CLIP_HIGHLIGHT_MS);
    },
    [clearClipAndPreloadTimers, preloadNextInStandby],
  );

  const playIndexInSlot = useCallback(
    (index: number, targetSlot: SlotId, withTransition: boolean) => {
      const list = playlistRef.current;
      const incoming = getSlotEl(targetSlot);
      const outgoingSlot: SlotId = targetSlot === 0 ? 1 : 0;
      const outgoing = getSlotEl(outgoingSlot);
      if (!activeRef.current || !incoming || list.length === 0) return;

      clearClipAndPreloadTimers();
      clearLoadWatchdog();
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }

      const token = ++playTokenRef.current;
      currentIndexRef.current = index;
      hasPlayedCurrentRef.current = false;
      currentStartedAtRef.current = 0;

      const item = list[index];
      if (!item || !item.src || !item.src.trim()) {
        advanceRef.current('error', `Missing video source at index ${index}.`, token);
        return;
      }

      writeStoredPlaylistIndex(index, list.length);
      configureMobileVideo(incoming);
      incoming.preload = 'auto';

      const alreadyStaged =
        preloadedSlotRef.current !== null &&
        preloadedSlotRef.current.slot === targetSlot &&
        preloadedSlotRef.current.src === item.src &&
        incoming.getAttribute('src') === item.src;

      preloadedSlotRef.current = null;

      if (!alreadyStaged) {
        try {
          incoming.src = item.src;
          incoming.load();
        } catch {
          advanceRef.current('error', `Failed to initialize ${item.label}.`, token);
          return;
        }
      } else {
        seekPastLeadIn(incoming);
      }

      const revealIncoming = () => {
        if (token !== playTokenRef.current || !activeRef.current) return;

        const wasShowingIntro = showingIntroRef.current;
        showingIntroRef.current = false;
        setShowingIntro(false);
        activeSlotRef.current = targetSlot;
        setActiveSlot(targetSlot);

        if (withTransition && !reducedMotionRef.current) {
          setExitingIntro(wasShowingIntro);
          setExitingSlot(wasShowingIntro ? null : outgoingSlot);
          setTransitionSweepKey((k) => k + 1);
          setIsTransitioning(true);
          transitionTimerRef.current = window.setTimeout(() => {
            transitionTimerRef.current = null;
            if (!activeRef.current) return;
            setExitingIntro(false);
            setExitingSlot(null);
            setIsTransitioning(false);
            // Release outgoing hardware decoder right after fade completes
            if (!wasShowingIntro && activeSlotRef.current === targetSlot && preloadedSlotRef.current?.slot !== outgoingSlot) {
              releaseVideoSlot(outgoing);
            }
          }, TRANSITION_DURATION_MS);
        } else {
          setExitingIntro(false);
          setExitingSlot(null);
          setIsTransitioning(false);
          if (!wasShowingIntro && outgoing && outgoing !== incoming) {
            releaseVideoSlot(outgoing);
          }
        }
      };

      setState((prev) => ({
        ...prev,
        currentIndex: index,
        totalCount: list.length,
        currentSource: item.src,
        playbackStatus: withTransition ? 'transitioning' : 'idle',
        loadingStatus: incoming.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ? 'ready' : 'loading',
        errorMessage: null,
        failedIndices: syncFailedSnapshot(),
      }));

      // Guard against dead/stalled network fetches while never cutting healthy playback
      loadWatchdogTimerRef.current = window.setTimeout(() => {
        if (token !== playTokenRef.current || !activeRef.current) return;
        if (incoming.paused || incoming.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
          advanceRef.current('error', `Timed out loading ${item.label}.`, token);
        }
      }, LOAD_STALL_TIMEOUT_MS);

      const startPlayback = () => {
        if (token !== playTokenRef.current || !activeRef.current) return;
        seekPastLeadIn(incoming);
        const playPromise = incoming.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise
            .then(() => {
              if (token !== playTokenRef.current || !activeRef.current) return;
              clearLoadWatchdog();
              revealIncoming();
              armClipShowcaseTimers(token);
            })
            .catch((err: unknown) => {
              if (token !== playTokenRef.current || !activeRef.current) return;
              const errName = err instanceof DOMException ? err.name : '';
              if (errName === 'AbortError') return;
              clearLoadWatchdog();
              if (errName === 'NotAllowedError') {
                showingIntroRef.current = false;
                setShowingIntro(false);
                setExitingIntro(false);
                setExitingSlot(null);
                setIsTransitioning(false);
                activeSlotRef.current = targetSlot;
                setActiveSlot(targetSlot);
                setState((prev) => ({
                  ...prev,
                  playbackStatus: 'paused-autoplay',
                  loadingStatus: 'ready',
                  errorMessage: 'Tap to start animation playback.',
                }));
                return;
              }
              const detail = err instanceof Error ? err.message : `Playback error on ${item.label}.`;
              advanceRef.current('error', detail, token);
            });
        } else {
          clearLoadWatchdog();
          revealIncoming();
          armClipShowcaseTimers(token);
        }
      };

      startPlayback();
    },
    [armClipShowcaseTimers, clearClipAndPreloadTimers, clearLoadWatchdog, getSlotEl, syncFailedSnapshot],
  );

  const advanceToNext = useCallback(
    (reason: 'highlight' | 'ended' | 'error', errorDetail?: string, expectedToken?: number) => {
      const list = playlistRef.current;
      if (!activeRef.current || list.length === 0) return;

      const activeToken = playTokenRef.current;
      if (typeof expectedToken === 'number' && expectedToken !== activeToken) return;
      if (activeToken === 0 || handledTokenRef.current === activeToken) return;
      handledTokenRef.current = activeToken;

      clearClipAndPreloadTimers();
      clearLoadWatchdog();

      const outgoingIndex = currentIndexRef.current;
      if (reason === 'error') {
        failedThisCycleRef.current.add(outgoingIndex);
      }

      const step = getNextPlaylistIndex(outgoingIndex, list.length, failedThisCycleRef.current);

      if (step.allFailed) {
        clearAllTimers();
        releaseVideoSlot(slotARef.current);
        releaseVideoSlot(slotBRef.current);
        setExitingSlot(null);
        setIsTransitioning(false);
        setState((prev) => ({
          ...prev,
          playbackStatus: 'all-failed',
          loadingStatus: 'error',
          errorMessage: errorDetail || 'Unable to load Screenshot Analysis animation videos.',
          failedIndices: syncFailedSnapshot(),
        }));
        return;
      }

      if (step.wrapped && playedSuccessInCycleRef.current) {
        failedThisCycleRef.current.clear();
        playedSuccessInCycleRef.current = false;
      }

      setState((prev) => ({
        ...prev,
        playbackStatus: reason === 'error' ? 'error' : 'transitioning',
        loadingStatus: reason === 'error' ? 'error' : prev.loadingStatus,
        errorMessage: reason === 'error' ? errorDetail || 'Video failed to load.' : null,
        failedIndices: syncFailedSnapshot(),
        completedCycles: step.wrapped ? prev.completedCycles + 1 : prev.completedCycles,
      }));

      const nextSlot: SlotId = activeSlotRef.current === 0 ? 1 : 0;

      // After completing a full cycle of all video highlights, glide briefly through the original candlestick animation
      if (step.wrapped && reason !== 'error') {
        const outgoingSlot = activeSlotRef.current;
        const outgoingVideo = getSlotEl(outgoingSlot);
        const introToken = ++playTokenRef.current;
        showingIntroRef.current = true;
        setShowingIntro(true);
        setExitingIntro(false);
        hasPlayedCurrentRef.current = false;

        if (!reducedMotionRef.current) {
          setExitingSlot(outgoingSlot);
          setTransitionSweepKey((k) => k + 1);
          setIsTransitioning(true);
          transitionTimerRef.current = window.setTimeout(() => {
            transitionTimerRef.current = null;
            if (!activeRef.current) return;
            setExitingSlot(null);
            setIsTransitioning(false);
            if (showingIntroRef.current && preloadedSlotRef.current?.slot !== outgoingSlot) {
              releaseVideoSlot(outgoingVideo);
            }
          }, TRANSITION_DURATION_MS);
        } else {
          setExitingSlot(null);
          setIsTransitioning(false);
          releaseVideoSlot(outgoingVideo);
        }

        preloadTimerRef.current = window.setTimeout(() => {
          preloadTimerRef.current = null;
          preloadIndexInSlot(step.nextIndex, nextSlot, introToken);
        }, PRELOAD_NEXT_DELAY_MS);

        clipTimerRef.current = window.setTimeout(() => {
          clipTimerRef.current = null;
          if (!activeRef.current || playTokenRef.current !== introToken) return;
          playIndexInSlot(step.nextIndex, nextSlot, true);
        }, INTRO_CANDLESTICK_MS);
        return;
      }

      playIndexInSlot(step.nextIndex, nextSlot, true);
    },
    [clearAllTimers, clearClipAndPreloadTimers, clearLoadWatchdog, getSlotEl, playIndexInSlot, preloadIndexInSlot, syncFailedSnapshot],
  );

  advanceRef.current = advanceToNext;

  // Bind lifecycle listeners cleanly to both persistent video slots once while active
  useEffect(() => {
    if (!active) return;

    const bindSlot = (slot: SlotId, video: HTMLVideoElement | null) => {
      if (!video) return () => {};

      const isCurrentSlot = () => !showingIntroRef.current && activeSlotRef.current === slot;

      const handleLoadedMetadata = () => {
        seekPastLeadIn(video);
      };

      const handlePlaying = () => {
        if (!isCurrentSlot() || handledTokenRef.current === playTokenRef.current) return;
        clearLoadWatchdog();
        failedThisCycleRef.current.delete(currentIndexRef.current);
        playedSuccessInCycleRef.current = true;
        if (!hasPlayedCurrentRef.current) {
          hasPlayedCurrentRef.current = true;
          currentStartedAtRef.current = Date.now();
        }
        if (clipTimerRef.current === null && playlistRef.current.length > 1) {
          armClipShowcaseTimers(playTokenRef.current);
        }
        setState((prev) => ({
          ...prev,
          playbackStatus: 'playing',
          loadingStatus: 'ready',
          errorMessage: null,
          failedIndices: syncFailedSnapshot(),
        }));
      };

      const handleEnded = () => {
        if (!isCurrentSlot()) return;
        advanceRef.current('ended', undefined, playTokenRef.current);
      };

      const handleError = () => {
        if (!activeRef.current || !video.getAttribute('src')) return;
        // If the hidden standby slot failed preloading, just clear cache so active slot proceeds smoothly
        if (!isCurrentSlot()) {
          if (preloadedSlotRef.current?.slot === slot) {
            preloadedSlotRef.current = null;
          }
          return;
        }
        const idx = currentIndexRef.current;
        const item = playlistRef.current[idx];
        advanceRef.current('error', `${item?.label ?? `Video ${idx + 1}`} failed to load.`, playTokenRef.current);
      };

      video.addEventListener('loadedmetadata', handleLoadedMetadata);
      video.addEventListener('playing', handlePlaying);
      video.addEventListener('ended', handleEnded);
      video.addEventListener('error', handleError);

      return () => {
        video.removeEventListener('loadedmetadata', handleLoadedMetadata);
        video.removeEventListener('playing', handlePlaying);
        video.removeEventListener('ended', handleEnded);
        video.removeEventListener('error', handleError);
      };
    };

    const unbindA = bindSlot(0, slotARef.current);
    const unbindB = bindSlot(1, slotBRef.current);

    return () => {
      unbindA();
      unbindB();
    };
  }, [active, armClipShowcaseTimers, clearLoadWatchdog, syncFailedSnapshot]);

  // Start with the original Future Signal candlestick animation, pre-buffering the next video clip seamlessly
  useEffect(() => {
    if (!active) {
      clearAllTimers();
      playTokenRef.current += 1;
      handledTokenRef.current = playTokenRef.current;
      preloadedSlotRef.current = null;
      showingIntroRef.current = true;
      setShowingIntro(true);
      setExitingIntro(false);
      setExitingSlot(null);
      setIsTransitioning(false);
      releaseVideoSlot(slotARef.current);
      releaseVideoSlot(slotBRef.current);
      return;
    }

    const list = playlistRef.current;
    if (list.length === 0) {
      showingIntroRef.current = true;
      setShowingIntro(true);
      return;
    }

    failedThisCycleRef.current.clear();
    playedSuccessInCycleRef.current = false;
    preloadedSlotRef.current = null;
    hasPlayedCurrentRef.current = false;
    showingIntroRef.current = true;
    activeSlotRef.current = 0;
    setShowingIntro(true);
    setExitingIntro(false);
    setActiveSlot(0);
    setExitingSlot(null);
    setIsTransitioning(false);

    const startIndex = readStoredPlaylistIndex(list.length);
    const introToken = ++playTokenRef.current;

    preloadTimerRef.current = window.setTimeout(() => {
      preloadTimerRef.current = null;
      preloadIndexInSlot(startIndex, 0, introToken);
    }, PRELOAD_NEXT_DELAY_MS);

    clipTimerRef.current = window.setTimeout(() => {
      clipTimerRef.current = null;
      if (!activeRef.current || playTokenRef.current !== introToken) return;
      playIndexInSlot(startIndex, 0, true);
    }, INTRO_CANDLESTICK_MS);

    return () => {
      if (
        hasPlayedCurrentRef.current &&
        Date.now() - currentStartedAtRef.current >= MIN_SEEN_MS_FOR_RESUME_ADVANCE
      ) {
        const nextIdx = (currentIndexRef.current + 1) % list.length;
        writeStoredPlaylistIndex(nextIdx, list.length);
      }
      clearAllTimers();
      playTokenRef.current += 1;
      handledTokenRef.current = playTokenRef.current;
      preloadedSlotRef.current = null;
      releaseVideoSlot(slotARef.current);
      releaseVideoSlot(slotBRef.current);
    };
  }, [active, totalCount, clearAllTimers, playIndexInSlot, preloadIndexInSlot]);

  const handleManualResume = useCallback(() => {
    const video = getSlotEl(activeSlotRef.current);
    if (!video || !activeRef.current) return;
    const token = playTokenRef.current;
    configureMobileVideo(video);
    const playPromise = video.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => {
          if (token !== playTokenRef.current || !activeRef.current) return;
          armClipShowcaseTimers(token);
        })
        .catch((err: unknown) => {
          if (token !== playTokenRef.current) return;
          const errName = err instanceof DOMException ? err.name : '';
          if (errName !== 'AbortError' && errName !== 'NotAllowedError') {
            advanceRef.current('error', 'Manual playback failed.', token);
          }
        });
    }
  }, [armClipShowcaseTimers, getSlotEl]);

  if (state.playbackStatus === 'all-failed') {
    return <>{renderFallback()}</>;
  }

  const getSlotClass = (slot: SlotId): string => {
    if (!showingIntro && slot === activeSlot) {
      return isTransitioning && !prefersReducedMotion
        ? 'z-[2] ra-video-slot-enter'
        : 'z-[2] opacity-100 scale-100';
    }
    if (slot === exitingSlot && isTransitioning && !prefersReducedMotion) {
      return 'z-[1] ra-video-slot-exit';
    }
    return 'z-0 opacity-0 pointer-events-none';
  };

  const renderIntroLayer = showingIntro || (exitingIntro && isTransitioning && !prefersReducedMotion);
  const introLayerClass = showingIntro
    ? isTransitioning && !prefersReducedMotion
      ? 'z-[2] ra-video-slot-enter'
      : 'z-[2] opacity-100 scale-100'
    : 'z-[1] ra-video-slot-exit pointer-events-none';

  return (
    <div className="absolute inset-0 z-10 overflow-hidden bg-[#0a0305] flex items-center justify-center">
      {/* Subtle dark crimson ambient surface prevents any harsh flash before the first frame */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 ra-video-stage-backdrop" />

      {/* Original Future Signal Candlestick Animation (plays first, then smoothly transitions to video clips) */}
      {renderIntroLayer && (
        <div className={`absolute inset-0 px-3.5 sm:px-5 py-3 overflow-hidden ra-video-stage-media ${introLayerClass}`}>
          {renderFallback()}
        </div>
      )}

      <video
        ref={slotARef}
        autoPlay
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        controlsList="nodownload noplaybackrate noremoteplayback"
        className={`absolute inset-0 w-full h-full object-cover ra-video-stage-media ${getSlotClass(0)}`}
      />

      <video
        ref={slotBRef}
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        controlsList="nodownload noplaybackrate noremoteplayback"
        className={`absolute inset-0 w-full h-full object-cover ra-video-stage-media ${getSlotClass(1)}`}
      />

      {/* Cinematic Red Neon Light Sweep, Soft Glow & Thin Laser Flare Between Clips */}
      {!prefersReducedMotion && isTransitioning && (
        <div
          key={transitionSweepKey}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[3] overflow-hidden"
        >
          <div className="absolute inset-0 ra-video-transition-glow" />
          <div className="absolute inset-y-0 -left-1/2 w-3/4 ra-video-transition-sweep" />
          <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-[2px] ra-video-transition-flare" />
        </div>
      )}

      {/* Shown only if the browser strictly blocks muted autoplay */}
      {state.playbackStatus === 'paused-autoplay' && (
        <button
          type="button"
          onClick={handleManualResume}
          aria-label="Play scanning animation"
          className="absolute z-[4] min-h-[44px] px-4 py-2 rounded-full bg-[#0e0306]/82 hover:bg-red-950/88 border border-red-500/60 text-xs font-mono-tabular font-bold tracking-wider uppercase text-white inline-flex items-center gap-2 shadow-[0_0_24px_rgba(239,68,68,0.45)] backdrop-blur-md cursor-pointer active:scale-95 transition-transform"
        >
          <Play className="w-3.5 h-3.5 text-red-400 fill-red-400" />
          <span>Play Animation</span>
        </button>
      )}
    </div>
  );
};
