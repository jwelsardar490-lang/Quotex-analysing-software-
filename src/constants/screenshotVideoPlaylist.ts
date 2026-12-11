export interface ScreenshotVideoItem {
  readonly id: string;
  readonly order: number;
  readonly label: string;
  readonly src: string;
  readonly expectedDurationSec: number;
}

export const SCREENSHOT_VIDEO_STORAGE_KEY = 'ra_screenshot_analysis_video_index';

/**
 * Centralized sequential playlist for the Screenshot Analysis full-screen scanner stage.
 *
 * All 8 distinct animation video assets currently present under /public/assets/aistudio/
 * are registered here in order (preserving the original 5 followed by the 3 previously
 * unregistered animation clips).
 *
 * Intentionally excluded non-animation .mp4 files in /public/assets/aistudio/:
 * - video_20261203_143426_edit_6b5fe129.mp4 (Android browser/Telegram screen recording mockup)
 * - Screenrecording_20261210_223650_18e95b98.mp4 (Android Auth login bug-report screen recording)
 *
 * Note: To expand to 10 clips once animation Videos 09 and 10 are uploaded to
 * /public/assets/aistudio/, append them below — wrap-around progression adapts automatically.
 */
export const SCREENSHOT_VIDEO_PLAYLIST: readonly ScreenshotVideoItem[] = Object.freeze([
  {
    id: 'video-01',
    order: 1,
    label: 'Video 01',
    src: '/assets/aistudio/snaptik_7434529028784033042_v3_9e8f35ff.mp4',
    expectedDurationSec: 6,
  },
  {
    id: 'video-02',
    order: 2,
    label: 'Video 02',
    src: '/assets/aistudio/snaptik_7237018554715884806_v3_4c092b48.mp4',
    expectedDurationSec: 6,
  },
  {
    id: 'video-03',
    order: 3,
    label: 'Video 03',
    src: '/assets/aistudio/snaptik_7412085027208449286_v3_b86ebed0.mp4',
    expectedDurationSec: 6,
  },
  {
    id: 'video-04',
    order: 4,
    label: 'Video 04',
    src: '/assets/aistudio/snaptik_7305000381753462017_v3_78846091.mp4',
    expectedDurationSec: 6,
  },
  {
    id: 'video-05',
    order: 5,
    label: 'Video 05',
    src: '/assets/aistudio/snaptik_7398390489310874897_v3_fd33c590.mp4',
    expectedDurationSec: 6,
  },
  {
    id: 'video-06',
    order: 6,
    label: 'Video 06',
    src: '/assets/aistudio/snaptik_7307864968349666562_v3_9e0de4ae.mp4',
    expectedDurationSec: 6,
  },
  {
    id: 'video-07',
    order: 7,
    label: 'Video 07',
    src: '/assets/aistudio/snaptik_7366639943428410625_v3_417ccf85.mp4',
    expectedDurationSec: 6,
  },
  {
    id: 'video-08',
    order: 8,
    label: 'Video 08',
    src: '/assets/aistudio/snaptik_7477466252521262391_v3_76bd7149.mp4',
    expectedDurationSec: 6,
  },
]);

export interface NextPlaylistStep {
  nextIndex: number;
  wrapped: boolean;
  allFailed: boolean;
}

/**
 * Computes the next sequential index in [0, total - 1], wrapping cleanly back to 0
 * after the final item. Items in `failedIndices` are skipped for the current pass
 * without mutating the underlying playlist; if every entry has failed, returns
 * `allFailed: true` so the caller stops instead of entering an infinite loop.
 */
export function getNextPlaylistIndex(
  currentIndex: number,
  total: number,
  failedIndices?: ReadonlySet<number>,
): NextPlaylistStep {
  if (total <= 0) {
    return {nextIndex: 0, wrapped: false, allFailed: true};
  }

  const normalizedCurrent = ((Math.floor(currentIndex) % total) + total) % total;

  for (let offset = 1; offset <= total; offset += 1) {
    const candidate = (normalizedCurrent + offset) % total;
    const wrapped = normalizedCurrent + offset >= total;
    if (!failedIndices || !failedIndices.has(candidate)) {
      return {nextIndex: candidate, wrapped, allFailed: false};
    }
  }

  return {nextIndex: 0, wrapped: true, allFailed: true};
}

export function readStoredPlaylistIndex(total: number): number {
  if (total <= 0 || typeof window === 'undefined') return 0;
  try {
    const raw = window.sessionStorage.getItem(SCREENSHOT_VIDEO_STORAGE_KEY);
    if (raw === null) return 0;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return parsed % total;
  } catch {
    return 0;
  }
}

export function writeStoredPlaylistIndex(index: number, total: number): void {
  if (total <= 0 || typeof window === 'undefined') return;
  try {
    const normalized = ((Math.floor(index) % total) + total) % total;
    window.sessionStorage.setItem(SCREENSHOT_VIDEO_STORAGE_KEY, String(normalized));
  } catch {
    // Ignore restricted storage environments (e.g. private browsing quotas)
  }
}
