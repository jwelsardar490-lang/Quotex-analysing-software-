/**
 * Time and Timezone Formatting Utilities for RA Trading Community
 * Guarantees standard display in Bangladesh Standard Time (Asia/Dhaka, UTC+6)
 */

export function formatToBDT(isoString: string | number | Date | null | undefined): string {
  if (!isoString) return '—';
  const date = typeof isoString === 'number' || typeof isoString === 'string' ? new Date(isoString) : isoString;
  if (isNaN(date.getTime())) return '—';

  const timeStr = date.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

  return `${timeStr} (BDT)`;
}

export function formatDateTimeBDT(isoString: string | number | Date | null | undefined): string {
  if (!isoString) return '—';
  const date = typeof isoString === 'number' || typeof isoString === 'string' ? new Date(isoString) : isoString;
  if (isNaN(date.getTime())) return '—';

  const dateStr = date.toLocaleDateString('en-US', {
    timeZone: 'Asia/Dhaka',
    month: 'short',
    day: 'numeric',
  });

  const timeStr = date.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });

  return `${dateStr}, ${timeStr} (BDT)`;
}

export function humanizeTimeframe(timeframe: string): string {
  switch (timeframe) {
    case '1min':
      return '1 Minute';
    case '5min':
      return '5 Minutes';
    case '15min':
      return '15 Minutes';
    case '30min':
      return '30 Minutes';
    case '1h':
      return '1 Hour';
    case '4h':
      return '4 Hours';
    case '1day':
      return '1 Day';
    default:
      return timeframe;
  }
}

/**
 * Formats seconds into HH:MM:SS or MM:SS countdown
 * e.g. 25 -> "00:00:25"
 */
export function formatCountdownTimer(totalSeconds: number): string {
  const safeSec = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSec / 3600);
  const minutes = Math.floor((safeSec % 3600) / 60);
  const seconds = safeSec % 60;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatTime24BDT(isoString: string | number | Date | null | undefined): string {
  if (!isoString) return '—';
  const date = typeof isoString === 'number' || typeof isoString === 'string' ? new Date(isoString) : isoString;
  if (isNaN(date.getTime())) return '—';

  return date.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatDateSlashBDT(isoString: string | number | Date | null | undefined): string {
  if (!isoString) return '';
  const date = typeof isoString === 'number' || typeof isoString === 'string' ? new Date(isoString) : isoString;
  if (isNaN(date.getTime())) return '';

  return date.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function getRelativeDayLabelBDT(isoString: string | number | Date | null | undefined): string {
  if (!isoString) return '—';
  const target = formatDateSlashBDT(isoString);
  if (!target) return '—';
  const today = formatDateSlashBDT(Date.now());
  if (target === today) return 'Today';
  const yesterday = formatDateSlashBDT(Date.now() - 86_400_000);
  if (target === yesterday) return 'Yesterday';
  return target;
}

