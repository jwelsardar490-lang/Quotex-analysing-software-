import type {GeneratedSignal} from '../types/trading';
import {formatToBDT, humanizeTimeframe} from './timeFormat';

/**
 * Robust cross-browser clipboard copy function with Android Chrome fallback.
 * Uses navigator.clipboard when available & secure, falls back to document.execCommand('copy').
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for Android Chrome, WebViews, or non-focused windows
    }
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-999999px';
    textarea.style.top = '-999999px';
    textarea.style.opacity = '0';
    textarea.setAttribute('readonly', '');
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const successful = document.execCommand('copy');
    textarea.remove();
    return successful;
  } catch {
    return false;
  }
}

/**
 * Builds the exact copy signal text as requested for RA DRACO X AI PRO.
 *
 * Example:
 * RA DRACO X AI PRO
 *
 * Market: BTC/USD
 * Direction: CALL
 * Entry Price: 59840.72
 * Entry Time: 08:35:00 PM (BDT)
 * Timeframe: 5 Minutes
 * Expiry Time: 08:40:00 PM (BDT)
 * Confidence: 78%
 * Provider: BINANCE SPOT
 */
export function buildSignalCopyText(signal: GeneratedSignal): string {
  const decimals = signal.entryPrice < 10 ? 5 : signal.entryPrice < 500 ? 3 : 2;
  const isOtcSignal =
    signal.marketType === 'OTC' ||
    signal.venue === 'QUOTEX_OTC' ||
    signal.symbol.toUpperCase().includes('OTC');
  const entryPriceStr =
    signal.entryPrice > 0
      ? signal.entryPrice.toFixed(decimals)
      : isOtcSignal
      ? 'Visual Chart Entry'
      : 'Market Live';
  const entryTimeStr = formatToBDT(signal.entryTime);
  const expiryTimeStr = formatToBDT(signal.expiresAt);
  const timeframeStr = humanizeTimeframe(signal.timeframe);
  const providerStr =
    signal.verificationProviderLabel || signal.dataSourceLabel || (isOtcSignal ? 'AI VISION OTC' : 'QUANTEX LIVE');
  const cleanSymbol = isOtcSignal
    ? (/\(OTC\)/i.test(signal.symbol) ? signal.symbol.trim() : `${signal.symbol.trim()} (OTC)`)
    : signal.symbol
        .replace(/\s*\(OTC\)\s*/gi, '')
        .replace(/[_-]OTC$/i, '')
        .replace(/\s+OTC$/i, '')
        .trim();

  return `RA DRACO X AI PRO

Market: ${isOtcSignal ? cleanSymbol : `${cleanSymbol} (Real Market)`}
Direction: ${signal.direction}
Entry Price: ${entryPriceStr}
Entry Time: ${entryTimeStr}
Timeframe: ${timeframeStr}
Expiry Time: ${expiryTimeStr}
Confidence: ${signal.confidence}%
Provider: ${providerStr}`;
}
