import {lazy, type ComponentType, type LazyExoticComponent} from 'react';

const RELOAD_GUARD_KEY = 'ra_chunk_reload_at';

function isDynamicImportFailure(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /dynamically imported module|failed to fetch|importing a module script failed|loading chunk/i.test(msg);
}

/**
 * Wraps React.lazy with automatic short-backoff retry on transient module fetch failures.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{default: T}>,
  retries = 2,
): LazyExoticComponent<T> {
  return lazy(async () => {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await importer();
      } catch (err) {
        lastErr = err;
        if (!isDynamicImportFailure(err) || attempt === retries) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    }

    if (typeof window !== 'undefined' && isDynamicImportFailure(lastErr)) {
      try {
        const lastReload = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || '0');
        if (!Number.isFinite(lastReload) || Date.now() - lastReload > 15_000) {
          sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
          window.location.reload();
        }
      } catch {
        // Ignore storage restrictions and let ErrorBoundary handle display
      }
    }

    throw lastErr;
  });
}
