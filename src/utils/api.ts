export class ApiRequestError extends Error {
  status: number;
  warningBn?: string;
  code?: string;

  constructor(message: string, status: number, warningBn?: string, code?: string) {
    super(message);
    this.status = status;
    this.warningBn = warningBn;
    this.code = code;
  }
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    token?: string | null;
    headers?: Record<string, string>;
    body?: unknown;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 75_000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, {once: true});
    }
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
    if (timedOut && err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiRequestError(
        'Market request timed out. Please retry shortly.',
        408,
        'সতর্কতা: সার্ভার থেকে সময়মতো উত্তর পাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
        'TIMEOUT',
      );
    }
    throw err;
  }
  clearTimeout(timer);
  options.signal?.removeEventListener('abort', onExternalAbort);

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => ({error: 'Invalid JSON response from server.'}))
    : {error: await res.text().catch(() => '')};

  if (!res.ok) {
    const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    const message = typeof obj.error === 'string' ? obj.error : `Request failed (${res.status})`;
    const warningBn = typeof obj.warningBn === 'string' ? obj.warningBn : undefined;
    const code = typeof obj.code === 'string' ? obj.code : undefined;
    throw new ApiRequestError(message, res.status, warningBn, code);
  }

  return data as T;
}

export interface DeleteSignalResponse<T = unknown, S = unknown> {
  success: boolean;
  deletedId: string;
  signals: T[];
  stats: S;
}

export interface ClearAllSignalsResponse<T = unknown, S = unknown> {
  success: boolean;
  message: string;
  signals: T[];
  stats: S;
}

export async function deleteSignalHistoryItem<T = unknown, S = unknown>(
  id: string,
  token: string,
): Promise<DeleteSignalResponse<T, S>> {
  return apiRequest<DeleteSignalResponse<T, S>>(`/api/signals/history/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    token,
  });
}

export async function clearAllSignalHistory<T = unknown, S = unknown>(
  token: string,
): Promise<ClearAllSignalsResponse<T, S>> {
  return apiRequest<ClearAllSignalsResponse<T, S>>('/api/signals/history', {
    method: 'DELETE',
    token,
  });
}

export async function fetchAccuracyReport<T = unknown>(token: string): Promise<{success: boolean; report: T}> {
  return apiRequest<{success: boolean; report: T}>('/api/accuracy/report', {
    method: 'GET',
    token,
  });
}

export async function runHistoricalBacktest<T = unknown>(
  params: {symbol: string; timeframe: string; strategyFilter?: string},
  token: string,
): Promise<{success: boolean; result: T}> {
  return apiRequest<{success: boolean; result: T}>('/api/accuracy/backtest', {
    method: 'POST',
    token,
    body: params,
  });
}

export async function rollbackStrategyConfig<T = unknown>(
  version: string,
  token: string,
): Promise<{success: boolean; activeConfig: T; message: string}> {
  return apiRequest<{success: boolean; activeConfig: T; message: string}>('/api/accuracy/strategy/rollback', {
    method: 'POST',
    token,
    body: {version},
  });
}

export async function applyStrategyConfig<T = unknown>(
  config: unknown,
  token: string,
): Promise<{success: boolean; activeConfig: T; message: string}> {
  return apiRequest<{success: boolean; activeConfig: T; message: string}>('/api/accuracy/strategy/apply', {
    method: 'POST',
    token,
    body: {config},
  });
}

export function syncServerTimerWindow(
  ev: {startedAt?: number; deadlineAt?: number; remainingMs?: number},
  currentStartedAt: number | null,
  currentDeadlineAt: number | null,
  now = Date.now(),
): {startedAt: number | null; deadlineAt: number | null} {
  const durationMs =
    typeof ev.deadlineAt === 'number' && typeof ev.startedAt === 'number' && ev.deadlineAt > ev.startedAt
      ? ev.deadlineAt - ev.startedAt
      : 60_000;

  if (typeof ev.remainingMs === 'number' && Number.isFinite(ev.remainingMs)) {
    const clampedRemaining = Math.max(0, ev.remainingMs);
    const syncedDeadline = now + clampedRemaining;
    const syncedStart = syncedDeadline - durationMs;
    if (currentDeadlineAt === null || Math.abs(syncedDeadline - currentDeadlineAt) > 900) {
      return {startedAt: syncedStart, deadlineAt: syncedDeadline};
    }
    return {startedAt: currentStartedAt ?? syncedStart, deadlineAt: currentDeadlineAt};
  }

  return {
    startedAt: typeof ev.startedAt === 'number' ? ev.startedAt : currentStartedAt,
    deadlineAt: typeof ev.deadlineAt === 'number' ? ev.deadlineAt : currentDeadlineAt,
  };
}


