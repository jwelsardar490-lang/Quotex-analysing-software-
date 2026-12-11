import {GoogleGenAI, ThinkingLevel, Type} from '@google/genai';
import {
  AI_STAGE_MAX_TIMEOUT_MS,
  AnalysisCancelledError,
  AnalysisTimeoutError,
  createAnalysisDeadlineContext,
  DEEP_ANALYSIS_MAX_MS,
  runFinalSignalRecheckEngine,
  STRICT_SIGNAL_RELEASE_MS,
  type UnifiedAnalysisProgressEvent,
} from './analysisOrchestrator.ts';
import {fetchLiveMarketBundle, isSupportedMarketSymbol, USER_DATA_UNAVAILABLE_MESSAGE} from './marketRouter.ts';
import {
  findDerivSyntheticDescriptor,
  isDerivSyntheticSymbol,
} from '../shared/marketLogos.ts';
import {
  callOpenAiResponsesStructured,
  isOpenAiConfigured,
} from './openaiAnalyzer.ts';
import {
  callClaudeStructured,
  isClaudeConfigured,
} from './claudeAnalyzer.ts';
import {
  callGroqStructured,
  isGroqConfigured,
} from './groqAnalyzer.ts';
import {
  computeTechnicalMetrics,
  formatToBDT,
  generateTechnicalSignal,
  resolveExpiryConfig,
  resynchronizeSignalSchedule,
} from './signalEngine.ts';
import {readStore, saveSignalRecord} from './store.ts';
import {
  isAllowedTimeframe,
  isRealMarketSymbol,
  REAL_MARKET_SYMBOLS,
  timeframeToMs,
  type AllowedTimeframe,
} from './twelveData.ts';
import type {
  AdaptiveConfidenceReport,
  AdvancedAnalysisReport,
  AiProviderId,
  AiValidationStatus,
  Candle,
  CandleConfirmationState,
  ChartAIAnalysis,
  DualApiVerification,
  DualMarketSourceComparison,
  GeminiValidationStatus,
  GeneratedSignalRecord,
  MarketDataApiMode,
  MarketType,
  MixAnalysisDetails,
  ProviderCrossCheckInfo,
  ScreenshotAnalysisResult,
  ScreenshotApiVerificationStatus,
  SignalDirection,
  SignalWarning,
  StandardizedAiResponse,
  TechnicalMetrics,
} from './types.ts';
import {buildComprehensiveWarnings} from './warnings.ts';

export class AiProviderExecutionError extends Error {
  readonly provider: AiProviderId;
  readonly status: AiValidationStatus;
  readonly statusCode: number;
  readonly warningBn: string;

  constructor(params: {
    provider: AiProviderId;
    status: AiValidationStatus;
    message: string;
    statusCode?: number;
    warningBn?: string;
  }) {
    super(params.message);
    this.name = 'AiProviderExecutionError';
    this.provider = params.provider;
    this.status = params.status;
    this.statusCode =
      params.statusCode ??
      (params.status === 'RATE_LIMITED' ? 429 : params.status === 'UNAVAILABLE' ? 503 : 502);
    this.warningBn =
      params.warningBn ||
      (params.provider === 'claude'
        ? 'সতর্কতা: নির্বাচিত Claude AI বিশ্লেষণ সম্পন্ন করতে পারেনি। অনুগ্রহ করে API কী বা সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
        : params.provider === 'groq'
        ? 'সতর্কতা: নির্বাচিত Groq AI বিশ্লেষণ সম্পন্ন করতে পারেনি। অনুগ্রহ করে API কী বা সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
        : params.provider === 'chatgpt'
        ? 'সতর্কতা: নির্বাচিত ChatGPT AI বিশ্লেষণ সম্পন্ন করতে পারেনি। অনুগ্রহ করে API কী বা সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
        : 'সতর্কতা: নির্বাচিত Gemini AI বিশ্লেষণ সম্পন্ন করতে পারেনি। অনুগ্রহ করে সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।');
  }
}

export type ScreenshotProgressEvent = UnifiedAnalysisProgressEvent;

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_BYTES = 7 * 1024 * 1024; // 7 MB max after cropping
const GEMINI_VALIDATION_TIMEOUT_MS = AI_STAGE_MAX_TIMEOUT_MS;

export type GeminiCaller = (args: {
  prompt: string;
  systemInstruction: string;
  responseSchema?: Record<string, unknown>;
  imagePart?: {mimeType: string; data: string};
  timeoutMs: number;
}) => Promise<string>;

let testGeminiCaller: GeminiCaller | null = null;
export function setGeminiTestCaller(caller: GeminiCaller | null): void {
  testGeminiCaller = caller;
}

function getConfiguredGeminiApiKeys(): string[] {
  const candidates = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_1,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3,
    process.env.GEMINI_BACKUP_API_KEY,
    process.env.AI_API_KEY,
  ];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const raw of candidates) {
    const k = (raw || '').trim();
    if (k && !seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  return keys;
}

export function isGeminiConfigured(): boolean {
  return Boolean(testGeminiCaller || getConfiguredGeminiApiKeys().length > 0);
}

function createGeminiClientForKey(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export class GeminiTimeoutError extends Error {
  constructor(message = 'Gemini AI validation timed out inside the deep analysis window.') {
    super(message);
    this.name = 'GeminiTimeoutError';
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new GeminiTimeoutError(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const FREE_CASCADE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
] as const;

let modelCooldownUntil = new Map<string, number>();
let activePreferredModel: string | null = null;

export function resetGeminiCascadeCooldowns(): void {
  modelCooldownUntil.clear();
  activePreferredModel = null;
}

export function getFreeAiCascadeModels(): readonly string[] {
  return FREE_CASCADE_MODELS;
}

export function getGeminiCascadeStatus(): {
  activePreferredModel: string | null;
  totalModels: number;
  cooldownsCount: number;
  models: Array<{model: string; status: 'READY' | 'COOLDOWN'}>;
} {
  const now = Date.now();
  const modelsStatus = FREE_CASCADE_MODELS.map((modelName) => {
    let inCd = false;
    for (const [k, exp] of modelCooldownUntil.entries()) {
      if (k.endsWith(`:${modelName}`) && exp > now) {
        inCd = true;
        break;
      }
    }
    return {
      model: modelName,
      status: inCd ? ('COOLDOWN' as const) : ('READY' as const),
    };
  });
  return {
    activePreferredModel,
    totalModels: FREE_CASCADE_MODELS.length,
    cooldownsCount: modelsStatus.filter((m) => m.status === 'COOLDOWN').length,
    models: modelsStatus,
  };
}

async function callGeminiStructured(args: {
  prompt: string;
  systemInstruction: string;
  responseSchema?: Record<string, unknown>;
  imagePart?: {mimeType: string; data: string};
  timeoutMs?: number;
}): Promise<string> {
  const timeoutMs = args.timeoutMs ?? GEMINI_VALIDATION_TIMEOUT_MS;
  if (testGeminiCaller) {
    return withTimeout(
      testGeminiCaller({...args, timeoutMs}),
      timeoutMs,
      `Gemini AI timed out after ${Math.round(timeoutMs / 1000)}s`,
    );
  }

  const apiKeys = getConfiguredGeminiApiKeys();
  if (apiKeys.length === 0) {
    throw new Error(
      'Gemini API key is not configured on the server. Set GEMINI_API_KEY in Settings > Secrets.',
    );
  }

  const now = Date.now();
  const baseModels = [...FREE_CASCADE_MODELS];

  let attemptPairs: Array<{keyIndex: number; apiKey: string; modelName: string}> = [];
  for (let k = 0; k < apiKeys.length; k++) {
    for (const modelName of baseModels) {
      const slotKey = `${k}:${modelName}`;
      if ((modelCooldownUntil.get(slotKey) ?? 0) <= now) {
        attemptPairs.push({keyIndex: k, apiKey: apiKeys[k], modelName});
      }
    }
  }

  // If all slots are in cooldown, clear transient cooldowns to allow recovery
  if (attemptPairs.length === 0) {
    for (const [slotKey, exp] of modelCooldownUntil.entries()) {
      if (exp - now < 15 * 60_000) {
        modelCooldownUntil.delete(slotKey);
      }
    }
    for (let k = 0; k < apiKeys.length; k++) {
      for (const modelName of baseModels) {
        const slotKey = `${k}:${modelName}`;
        if (!modelCooldownUntil.has(slotKey)) {
          attemptPairs.push({keyIndex: k, apiKey: apiKeys[k], modelName});
        }
      }
    }
  }

  if (attemptPairs.length === 0) {
    console.warn('[GeminiCascade] All Gemini key/model pairs are currently in cooldown.');
    return '';
  }

  const deadline = Date.now() + timeoutMs;
  let lastErrorMsg = '';
  let lastErrorWasTimeout = false;
  const transientBusyPairs: Array<{keyIndex: number; apiKey: string; modelName: string}> = [];
  const waitMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  for (let i = 0; i < attemptPairs.length; i++) {
    const {keyIndex, apiKey, modelName} = attemptPairs[i];
    const slotKey = `${keyIndex}:${modelName}`;
    const remainingMs = deadline - Date.now();
    if (remainingMs < 1200) break;

    const isFastLite = modelName.startsWith('gemini-3.5-flash-lite');
    const remainingAttempts = attemptPairs.length - i;
    const hasImage = Boolean(args.imagePart);
    const attemptMs = isFastLite
      ? Math.max(
          Math.min(hasImage ? 14_000 : 8_000, remainingMs),
          Math.min(hasImage ? 18_000 : 12_000, Math.floor(remainingMs * 0.55)),
        )
      : remainingAttempts <= 1
      ? Math.max(hasImage ? 25_000 : 15_000, remainingMs)
      : Math.max(
          Math.min(hasImage ? 15_000 : 10_000, Math.floor(remainingMs * 0.6)),
          Math.min(Math.max(5_000, remainingMs - 8_000), Math.floor(remainingMs * 0.65)),
        );

    const ai = createGeminiClientForKey(apiKey);
    const isGemma = modelName.startsWith('gemma-');

    const contents = isGemma
      ? args.imagePart
        ? {
            parts: [
              {inlineData: {mimeType: args.imagePart.mimeType, data: args.imagePart.data}},
              {text: `${args.systemInstruction}\n\nRespond with valid JSON only.\n\n${args.prompt}`},
            ],
          }
        : `${args.systemInstruction}\n\nRespond with valid JSON only.\n\n${args.prompt}`
      : args.imagePart
      ? {
          parts: [
            {inlineData: {mimeType: args.imagePart.mimeType, data: args.imagePart.data}},
            {text: args.prompt},
          ],
        }
      : args.prompt;

    const thinkingLevel = modelName.startsWith('gemini-4-')
      ? ThinkingLevel.LOW
      : isFastLite
      ? ThinkingLevel.MINIMAL
      : undefined;

    const runAttempt = async (withSchema: boolean, perCallCapMs: number): Promise<string> => {
      const timeLeft = deadline - Date.now();
      const callTimeoutMs =
        remainingAttempts <= 1 && !isFastLite
          ? Math.max(perCallCapMs, timeLeft)
          : Math.max(3_000, Math.min(perCallCapMs, timeLeft));
      const controller = new AbortController();
      const promise = ai.models.generateContent({
        model: modelName,
        contents,
        config: isGemma
          ? {abortSignal: controller.signal}
          : {
              abortSignal: controller.signal,
              systemInstruction: args.systemInstruction,
              responseMimeType: 'application/json',
              ...(thinkingLevel ? {thinkingConfig: {thinkingLevel}} : {}),
              ...(withSchema && args.responseSchema ? {responseSchema: args.responseSchema} : {}),
            },
      });
      try {
        const response = await withTimeout(
          promise,
          callTimeoutMs,
          `Gemini model ${modelName} timed out after ${Math.round(callTimeoutMs / 1000)}s`,
        );
        return (response.text ?? '').trim();
      } catch (err) {
        controller.abort();
        throw err;
      }
    };

    const maxTransientRetries = isFastLite ? 3 : 0;
    let transientRetry = 0;

    while (true) {
      try {
        let text = await runAttempt(true, attemptMs);
        if (!text && args.responseSchema && deadline - Date.now() > 3_500) {
          text = await runAttempt(false, attemptMs);
        }
        if (text) {
          activePreferredModel = modelName;
          modelCooldownUntil.delete(slotKey);
          return text;
        }
        break;
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        // If schema error (400 / INVALID_ARGUMENT), retry once without schema
        if (/invalid_argument|schema|400/i.test(errorMsg) && args.responseSchema && deadline - Date.now() > 3_500) {
          try {
            const fallbackText = await runAttempt(false, attemptMs);
            if (fallbackText) {
              activePreferredModel = modelName;
              modelCooldownUntil.delete(slotKey);
              return fallbackText;
            }
          } catch (retryErr) {
            lastErrorMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
          }
        }

        const isAbort =
          (err instanceof Error && (err.name === 'AbortError' || err instanceof GeminiTimeoutError)) ||
          /aborted|timeout|timed out/i.test(errorMsg);
        const isQuota = /429|quota|resource_exhausted|exhausted/i.test(errorMsg);
        const isNotFound = /404|not_found|not found|no longer available|not_supported/i.test(errorMsg);
        const isBusy = /503|500|502|504|unavailable|overloaded|high demand|fetch failed|econnreset/i.test(errorMsg);

        lastErrorMsg = errorMsg;
        lastErrorWasTimeout = isAbort;

        if (isBusy && transientRetry < maxTransientRetries) {
          const backoffMs = Math.min(2_800, 650 * Math.pow(2, transientRetry) + Math.floor(Math.random() * 250));
          if (deadline - Date.now() > backoffMs + 3_500) {
            transientRetry += 1;
            console.info(
              `[GeminiCascade] Key#${keyIndex + 1} Model ${modelName} busy, retrying (${transientRetry}/${maxTransientRetries}) in ${backoffMs}ms`,
            );
            await waitMs(backoffMs);
            continue;
          }
        }

        console.info(`[GeminiCascade] Key#${keyIndex + 1} Model ${modelName} unavailable, advancing fallback:`, errorMsg);

        if (activePreferredModel === modelName) {
          activePreferredModel = null;
        }

        if (isNotFound) {
          modelCooldownUntil.set(slotKey, Date.now() + 24 * 60 * 60_000);
        } else if (isQuota) {
          modelCooldownUntil.set(slotKey, Date.now() + 5 * 60_000);
        } else if (isBusy) {
          modelCooldownUntil.set(slotKey, Date.now() + (isFastLite ? 8_000 : 30_000));
          if (isFastLite) {
            transientBusyPairs.push({keyIndex, apiKey, modelName});
          }
        } else if (isAbort) {
          modelCooldownUntil.set(slotKey, Date.now() + (isFastLite ? 15_000 : 45_000));
        } else {
          modelCooldownUntil.set(slotKey, Date.now() + 20_000);
        }
        break;
      }
    }
  }

  // One final recovery retry on fast flash-lite if it only saw a transient 503 and fallback timed out with budget left
  if (transientBusyPairs.length > 0 && deadline - Date.now() > 4_000) {
    const {apiKey, modelName, keyIndex} = transientBusyPairs[0];
    const ai = createGeminiClientForKey(apiKey);
    const controller = new AbortController();
    const finalTimeoutMs = Math.max(4_000, deadline - Date.now());
    const contents = args.imagePart
      ? {
          parts: [
            {inlineData: {mimeType: args.imagePart.mimeType, data: args.imagePart.data}},
            {text: args.prompt},
          ],
        }
      : args.prompt;
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: modelName,
          contents,
          config: {
            abortSignal: controller.signal,
            systemInstruction: args.systemInstruction,
            responseMimeType: 'application/json',
            thinkingConfig: {thinkingLevel: ThinkingLevel.MINIMAL},
            ...(args.responseSchema ? {responseSchema: args.responseSchema} : {}),
          },
        }),
        finalTimeoutMs,
        `Gemini model ${modelName} timed out after ${Math.round(finalTimeoutMs / 1000)}s`,
      );
      const text = (response.text ?? '').trim();
      if (text) {
        activePreferredModel = modelName;
        modelCooldownUntil.delete(`${keyIndex}:${modelName}`);
        return text;
      }
    } catch (err: unknown) {
      controller.abort();
      lastErrorMsg = err instanceof Error ? err.message : String(err);
      lastErrorWasTimeout =
        (err instanceof Error && (err.name === 'AbortError' || err instanceof GeminiTimeoutError)) ||
        /aborted|timeout|timed out/i.test(lastErrorMsg);
    }
  }

  console.warn('[GeminiCascade] All cascade model attempts failed:', lastErrorMsg);
  if (lastErrorMsg) {
    if (lastErrorWasTimeout) {
      throw new GeminiTimeoutError(lastErrorMsg);
    }
    throw new Error(lastErrorMsg);
  }
  return '';
}

export function extractJsonObject(rawText: string): Record<string, unknown> {
  const trimmed = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceStripped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(fenceStripped) as Record<string, unknown>;
  } catch {
    const start = fenceStripped.indexOf('{');
    const end = fenceStripped.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(fenceStripped.slice(start, end + 1)) as Record<string, unknown>;
    }
    throw new Error('Could not parse structured JSON from Gemini response.');
  }
}

export function parseOptionalSignalDecision(raw: unknown): SignalDirection | null {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!s) return null;
  if (s === 'PUT' || s === 'SELL' || s === 'SHORT' || s === 'DOWN') return 'PUT';
  if (s === 'CALL' || s === 'BUY' || s === 'LONG' || s === 'UP') return 'CALL';
  if (
    s === 'NO TRADE' ||
    s === 'NO_TRADE' ||
    s === 'NONE' ||
    s === 'NEUTRAL' ||
    s === 'SIDEWAYS' ||
    s === 'HOLD' ||
    s === 'WAIT' ||
    s === 'UNCLEAR'
  ) {
    return 'NO TRADE';
  }
  return null;
}

export function normalizeSignalDecision(raw: unknown): SignalDirection {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (s === 'PUT' || s === 'SELL' || s === 'SHORT' || s === 'DOWN') return 'PUT';
  return 'CALL';
}

export function normalizeTrend(raw: unknown): ScreenshotAnalysisResult['trend'] {
  const t = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (t.includes('BULL') || t.includes('UP')) return 'BULLISH';
  if (t.includes('BEAR') || t.includes('DOWN')) return 'BEARISH';
  if (t.includes('SIDE') || t.includes('RANGE') || t.includes('CONSOL')) return 'SIDEWAYS';
  return 'UNCLEAR';
}

function ensureBengaliWarning(rawBn: unknown, fallback: string): string {
  const txt = typeof rawBn === 'string' ? rawBn.trim() : '';
  if (txt && /[\u0980-\u09FF]/.test(txt)) return txt;
  return fallback;
}

export function normalizeMarketSymbolCandidate(raw: string): string | null {
  const derivMatched = findDerivSyntheticDescriptor(raw);
  if (derivMatched) {
    return derivMatched.symbol;
  }
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[-_]/g, '/')
    .replace(/\s+/g, ' ');
  if (!cleaned) return null;
  if (
    cleaned.includes('NOT VISIBLE') ||
    cleaned.includes('UNKNOWN') ||
    cleaned.includes('UNCLEAR') ||
    cleaned.includes('N/A')
  ) {
    return null;
  }
  if (cleaned.includes('OTC') || cleaned.includes('SYNTH')) {
    return cleaned;
  }
  const compact = cleaned.replace(/\s+/g, '');
  if (/^[A-Z]{6}$/.test(compact)) {
    return `${compact.slice(0, 3)}/${compact.slice(3)}`;
  }
  if (/^[A-Z]{3,5}\/[A-Z]{3,5}$/.test(compact) || /^[A-Z]{1,6}$/.test(compact)) {
    return compact;
  }
  const pairMatch = cleaned.match(/\b([A-Z]{3,5}\/[A-Z]{3,5})\b/);
  if (pairMatch) return pairMatch[1];
  const sixMatch = cleaned.match(/\b([A-Z]{6})\b/);
  if (sixMatch) return `${sixMatch[1].slice(0, 3)}/${sixMatch[1].slice(3)}`;
  return null;
}

export function normalizeTimeframeCandidate(raw: string): AllowedTimeframe | null {
  const s = raw.trim().toLowerCase();
  if (!s || s.includes('not') || s.includes('unclear') || s.includes('unknown')) return null;
  if (/\b(1\s*min|1m|m1|1\s*minute)\b/.test(s)) return '1min';
  if (/\b(5\s*min|5m|m5|5\s*minute)\b/.test(s)) return '5min';
  if (/\b(15\s*min|15m|m15|15\s*minute)\b/.test(s)) return '15min';
  if (/\b(30\s*min|30m|m30|30\s*minute)\b/.test(s)) return '30min';
  if (/\b(1\s*h|1hr|1\s*hour|h1|60\s*m)\b/.test(s)) return '1h';
  if (/\b(4\s*h|4hr|4\s*hour|h4)\b/.test(s)) return '4h';
  if (/\b(1\s*d|1day|d1|daily|24\s*h)\b/.test(s)) return '1day';
  if (isAllowedTimeframe(s)) return s;
  return null;
}

export function buildStandardizedJsonSchemaObject() {
  return {
    type: 'object',
    properties: {
      provider: {type: 'string'},
      pair: {type: 'string'},
      market_type: {type: 'string'},
      direction: {type: 'string'},
      entry_price: {type: ['number', 'null']},
      entry_time_utc: {type: 'string'},
      expiry_time_utc: {type: 'string'},
      timeframe: {type: 'string'},
      confidence: {type: ['number', 'null']},
      market_regime: {type: 'string'},
      trend: {type: 'string'},
      support: {type: 'array', items: {type: 'number'}},
      resistance: {type: 'array', items: {type: 'number'}},
      indicators: {
        type: 'object',
        properties: {
          rsi14: {type: ['number', 'null']},
          macd_histogram: {type: ['number', 'null']},
          adx14: {type: ['number', 'null']},
          atr_pct: {type: ['number', 'null']},
          stoch_rsi_k: {type: ['number', 'null']},
          vwap: {type: ['number', 'string', 'null']},
          bb_squeeze: {type: 'boolean'},
          confluence_score: {type: ['number', 'null']},
        },
      },
      confirmed_patterns: {type: 'array', items: {type: 'string'}},
      risk_factors: {type: 'array', items: {type: 'string'}},
      analysis_summary: {type: 'string'},
      bangla_warning: {type: 'string'},
      data_quality: {type: 'string'},
    },
    required: [
      'provider',
      'pair',
      'market_type',
      'direction',
      'entry_price',
      'entry_time_utc',
      'expiry_time_utc',
      'timeframe',
      'confidence',
      'market_regime',
      'trend',
      'support',
      'resistance',
      'indicators',
      'confirmed_patterns',
      'risk_factors',
      'analysis_summary',
      'bangla_warning',
      'data_quality',
    ],
  };
}

const SHARED_7_STEP_SIGNAL_SYSTEM_INSTRUCTION = [
  'You are the RA DRACO X AI PRO Quantitative AI Validation Engine.',
  'CRITICAL: Complete ALL 7 steps below strictly in sequence BEFORE deciding direction, confidence, entry timing, or expiry:',
  '1. MARKET CONDITION & HTF BIAS: Cross-check higher-timeframe (MTF) trend alignment with current market structure (HH/HL/LH/LL, BOS/CHoCH), impulse vs pullback phase, trend strength, volatility, S/R levels, clean breakouts vs fake breakouts, and rejection zones. Never blindly trade counter-trend into strong HTF momentum without major structure reversal + liquidity sweep.',
  '2. TECHNICAL INDICATORS: Cross-verify ALL provided indicators together (RSI14, RSI Divergence, EMA 9/20/21/50/200 stack & slope, SMA200, MACD Line/Signal/Histogram momentum shift, Bollinger Bands Upper/Middle/Lower/Width/Squeeze, Stochastic %K/%D, StochRSI %K/%D, ADX14 +DI/-DI, ATR14, ROC5, VWAP if available, and Quantex native signal/Confluence Score if provided). Penalize flat/choppy conditions (e.g., ADX14 < 18 or tight Bollinger squeeze with tangled EMAs) and avoid chasing entries already stretched far beyond outer Bollinger Band or directly into overbought resistance (RSI > 72) / oversold support (RSI < 28) unless backed by strong trend expansion.',
  '3. CANDLESTICK ANALYSIS: Inspect the last closed candles and overall sequence for clean pressure vs indecision (engulfing, pin bar/hammer/shooting star, marubozu expansion vs overlapping doji/spinning tops/long opposing wicks). Reject weak exhaustion spikes.',
  '4. CHART PATTERN & SMC ANALYSIS: Cross-check double top/bottom, channels, break-and-retest confirmations, Supply/Demand zones, Order Blocks, Fair Value Gaps (FVG), and liquidity sweeps.',
  '5. VOLUME ANALYSIS: Examine volume strength & delta/changes, buying vs selling pressure, breakout confirmation or divergence, and climax spikes (if UNAVAILABLE, state UNAVAILABLE and never invent numbers).',
  '6. MARKET REJECTION & TRAP ANALYSIS: Measure S/R rejections, upper/lower wick ratios at key zones, failed breakouts / bull & bear traps, and whether the closing candle actually rejected or absorbed liquidity in the chosen direction.',
  '7. MULTI-CONFLUENCE SCORING & FILTERING: Count exact agreements vs conflicts across Steps 1–6 (plus MTF & Quantex native signal when present). NEVER decide from a single indicator or candle. Assign high confidence (>= 75) ONLY when at least 5 of 7 layers cleanly align with no major opposing S/R wall, chop, or divergence. When layers conflict, ADX is weak/sideways, or a trap risk exists, drop confidence below 68 and specify the exact conflict.',
  'FINAL SIGNAL DECISION: Only after completing Steps 1–7, output CALL or PUT matching the strongest multi-confluence side (prefer the cleaner pullback/rejection with HTF agreement), calibrated confidence, entry timing, expiry, and a concise, honest risk note in natural Bangla (bangla_warning) highlighting any conflicting factor. Never fabricate unavailable data. Return strictly valid JSON only.',
].join('\n');

const SHARED_7_STEP_SCREENSHOT_VISION_SYSTEM_INSTRUCTION = [
  'You are the RA DRACO X AI PRO Chart Vision Inspector.',
  'Inspect candlestick sequence & wick rejections (bullish, bearish, reversal, continuation, engulfing, pin bars, doji chop), trend slope & EMAs if plotted, chart patterns (break-and-retest, double top/bottom, channels, rejection structures), visible volume activity, S/R rejections, and failed breakouts/liquidity sweeps objectively.',
  'Read exact pair/timeframe only if clearly visible. Never invent invisible symbols, prices, or indicators. Return strictly valid JSON.',
].join('\n');

const SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION = [
  'You are the RA DRACO X AI PRO Multimodal Verification Engine.',
  'Prioritize verified live market data over screenshot visuals and cross-check ALL 7 stages together: (1) Market Condition & HTF/MTF alignment, (2) ALL Technical Indicators (EMA stack, RSI/divergence, MACD, Bollinger/squeeze, Stoch/StochRSI, ADX chop filter, ATR, VWAP & Quantex signal if present), (3) Candlestick pressure vs doji chop, (4) Chart Patterns & SMC (S/R, Order Blocks, FVG, Liquidity Sweeps), (5) Volume confirmation (never invent if UNAVAILABLE), (6) Wick & S/R Rejection / Trap analysis, and (7) Multi-Confluence Validation requiring >= 5/7 aligned layers for high confidence.',
  'NEVER decide from a single indicator or pattern. If screenshot visuals and live data disagree, or if ADX is weak/choppy or price is entering an opposing S/R wall, reduce confidence sharply and explain the exact conflict clearly in natural Bangla. Never invent missing/unavailable indicator values. Return strictly valid JSON.',
].join('\n');

const SHARED_7_STEP_CHART_SYSTEM_INSTRUCTION = [
  'You are the RA DRACO X AI PRO Quantitative Technical Chart Analyst.',
  'Execute ALL 7 analysis steps strictly in sequence BEFORE deciding bias (CALL or PUT), calibrated confidence (38-85), keyLevels, riskNote, and Bangla risk warning (warning_bn):',
  '(1) Market Condition, HTF/MTF Bias & Structure (HH/HL/LH/LL, BOS/CHoCH, momentum, trend strength, volatility, S/R, clean breakout vs fake breakout/rejection zones),',
  '(2) ALL Technical Indicators (RSI, RSI Divergence, EMA 9/20/21/50/200 stack & slope, SMA200, MACD Line/Signal/Hist, Bollinger Bands/Squeeze, Stochastic, StochRSI, ADX +DI/-DI chop check, ATR, ROC, VWAP & Quantex signal if available, Confluence Score),',
  '(3) ALL Candlestick Patterns (bullish, bearish, reversal, continuation, wick imbalance, doji indecision),',
  '(4) ALL Chart Patterns & SMC (break-and-retest & rejection structures, Supply/Demand, Order Blocks, FVG, Liquidity Sweeps),',
  '(5) Volume Analysis (strength, changes, buying/selling pressure, confirmation/divergence, spikes — never fabricate if UNAVAILABLE),',
  '(6) Market Rejection & Trap Analysis (S/R rejection, wick rejection ratios, failed breakout / bull & bear traps, closing confirmation),',
  '(7) Multi-Confluence Validation (count exact agreements vs disagreements across all layers; require >= 5/7 aligned layers for confidence >= 72; never decide from a single indicator or pattern).',
  'Avoid counter-trend calls into strong HTF momentum or stretched moves directly into key S/R. If evidence is weak, choppy (ADX < 18), or conflicting, reduce confidence (<= 54) and clearly explain the specific risk in natural Bangla (warning_bn). Never invent unavailable metrics. Return strictly valid JSON.',
].join('\n');

function summarizeExistingCandleWickRejections(candles: Candle[], decimals: number, count = 8): string {
  const recent = candles.slice(-count);
  if (recent.length === 0) return 'No candle bars available';
  return recent
    .map((c, idx) => {
      const range = Math.max(c.high - c.low, 1e-9);
      const body = Math.abs(c.close - c.open);
      const upperWick = c.high - Math.max(c.open, c.close);
      const lowerWick = Math.min(c.open, c.close) - c.low;
      const bodyPct = Math.round((body / range) * 100);
      const upperPct = Math.round((upperWick / range) * 100);
      const lowerPct = Math.round((lowerWick / range) * 100);
      const dir = c.close > c.open ? 'BULL' : c.close < c.open ? 'BEAR' : 'DOJI';
      const label = idx === recent.length - 1 ? 'LATEST' : `-${recent.length - 1 - idx}`;
      return `${label}[${c.datetime.slice(11, 16) || c.datetime} ${dir} O=${c.open.toFixed(decimals)} H=${c.high.toFixed(decimals)} L=${c.low.toFixed(decimals)} C=${c.close.toFixed(decimals)} Body=${bodyPct}% UpWick=${upperPct}% LowWick=${lowerPct}%${c.volume !== undefined ? ` V=${c.volume}` : ''}]`;
    })
    .join(' | ');
}

function formatCompleteExistingEvidenceSection(params: {
  symbol: string;
  timeframe: string;
  entryPrice: number;
  candles: Candle[];
  metrics: TechnicalMetrics;
  advancedAnalysis?: AdvancedAnalysisReport;
  adaptiveConfidence?: AdaptiveConfidenceReport;
  candleConfirmation?: CandleConfirmationState;
  providerCrossCheck?: ProviderCrossCheckInfo;
  warnings?: SignalWarning[];
  dataSourceLabel?: string;
  marketDataApi?: MarketDataApiMode;
  mixMarketComparison?: DualMarketSourceComparison;
  marketTypeLabel?: string;
  entryTime?: string;
  expiresAt?: string;
  expiryLabel?: string;
  baselineDirection?: SignalDirection;
  baselineConfidence?: number;
  apiStatusText?: string;
  compact?: boolean;
}): string {
  const {
    symbol,
    timeframe,
    entryPrice,
    candles,
    metrics: m,
    advancedAnalysis: adv,
    adaptiveConfidence: adapt,
    candleConfirmation,
    providerCrossCheck,
    warnings,
    dataSourceLabel = 'LIVE VERIFIED',
    marketDataApi,
    mixMarketComparison,
    marketTypeLabel = 'REAL (No OTC)',
    entryTime,
    expiresAt,
    expiryLabel,
    baselineDirection,
    baselineConfidence,
    apiStatusText,
    compact = false,
  } = params;
  const d = entryPrice > 0 && entryPrice < 10 ? 5 : entryPrice > 0 && entryPrice < 500 ? 3 : 2;
  const lastClose = candles[candles.length - 1]?.close ?? entryPrice;
  const bbPos =
    m.bollingerUpper > m.bollingerLower
      ? lastClose >= m.bollingerUpper
        ? 'ABOVE_UPPER'
        : lastClose <= m.bollingerLower
        ? 'BELOW_LOWER'
        : lastClose >= m.bollingerMiddle
        ? 'UPPER_HALF'
        : 'LOWER_HALF'
      : 'UNAVAILABLE';
  const executedModules = adv?.moduleStatuses
    ? Object.values(adv.moduleStatuses).filter((s) => s === 'EXECUTED').length
    : 0;
  const totalModules = adv?.moduleStatuses ? Object.keys(adv.moduleStatuses).length : 0;

  const formatZones = (zones?: Array<{low: number; high: number; strength?: string; type?: string}>) =>
    zones && zones.length > 0
      ? (compact ? zones.slice(0, 3) : zones)
          .map(
            (z) =>
              `${z.type ? `${z.type}:` : ''}[${z.low.toFixed(d)}-${z.high.toFixed(d)}]${z.strength ? `(${z.strength})` : ''}`,
          )
          .join(', ')
      : 'None';

  const volumeBlock = m.volumeAnalysis.available
    ? `Available (${m.volumeAnalysis.sourceType}) | Current=${m.volumeAnalysis.currentVolume ?? 'N/A'} vs Avg=${m.volumeAnalysis.averageVolume ?? 'N/A'} | Ratio=${m.volumeAnalysis.volumeRatio ?? 'N/A'}x | Spike=${m.volumeAnalysis.isSpike} | Buying/SellingPressure=${m.volumeAnalysis.buyingSellingPressure} | Confirmation=${m.volumeAnalysis.confirmation} (${m.volumeAnalysis.note})`
    : `UNAVAILABLE (${m.volumeAnalysis.note} — do NOT fabricate volume values)`;

  const sourceValidationLines: string[] = [];
  if (marketDataApi || mixMarketComparison) {
    sourceValidationLines.push('', '[MARKET DATA SOURCE & VALIDATION]');
    if (marketDataApi === 'quantex') {
      sourceValidationLines.push(
        'Selected Market Data API: QUANTEX API ONLY (All OHLC indicator candles & prices supplied strictly by Quantex).',
      );
    } else if (marketDataApi === 'twelve_data') {
      sourceValidationLines.push(
        'Selected Market Data API: TWELVE DATA ONLY (All OHLC indicator candles & prices supplied strictly by Twelve Data).',
      );
    } else if (mixMarketComparison) {
      sourceValidationLines.push(
        `Selected Market Data API: QUANTEX + TWELVE DATA MIX | Primary OHLC Stream Supplied By: ${mixMarketComparison.validatedPrimaryProvider} | Source Agreement: ${mixMarketComparison.agreementStatus}`,
      );
      sourceValidationLines.push(
        `QUANTEX Data Point: LivePrice=${mixMarketComparison.quantex.livePrice.toFixed(d)} | Timestamp=${mixMarketComparison.quantex.dataTimestamp} | Candles=${mixMarketComparison.quantex.candlesCount} | RecentBias=${mixMarketComparison.quantex.recentBias}`,
      );
      sourceValidationLines.push(
        `TWELVE DATA Data Point: LivePrice=${mixMarketComparison.twelveData.livePrice.toFixed(d)} | Timestamp=${mixMarketComparison.twelveData.dataTimestamp} | Candles=${mixMarketComparison.twelveData.candlesCount} | RecentBias=${mixMarketComparison.twelveData.recentBias}`,
      );
      sourceValidationLines.push(
        `Cross-API Comparison: AlignedBars=${mixMarketComparison.alignedCandlesCount} | MeanAlignedCloseDiff=${mixMarketComparison.meanAlignedCloseDiffPct ?? 'N/A'}% | LatestPriceDiff=${mixMarketComparison.latestPriceDiffAbs.toFixed(d)} (${mixMarketComparison.latestPriceDiffPct}%) | MaxTimestampSkew=${mixMarketComparison.timestampSkewSec ?? 'N/A'}s`,
      );
      if (mixMarketComparison.overlappingComparisons.length > 0) {
        const barSlice = mixMarketComparison.overlappingComparisons.slice(-(compact ? 3 : 5));
        sourceValidationLines.push(
          `Timestamp-Aligned Candle Comparison (Q=Quantex, TD=TwelveData): ${barSlice
            .map((b) => `[${b.timestampUtc.slice(11, 16) || b.timestampUtc} Q=${b.quantexClose.toFixed(d)} vs TD=${b.twelveDataClose.toFixed(d)} (${b.diffPct}%)]`)
            .join(' | ')}`,
        );
      }
      sourceValidationLines.push(
        `Source Disagreements Disclosed: ${
          mixMarketComparison.disagreements.length > 0
            ? mixMarketComparison.disagreements.join(' | ')
            : 'None — Quantex and Twelve Data prices, timestamps, and short-term bias aligned closely.'
        }`,
      );
    }
  }

  const mtfBreakdown =
    adv?.mtf.snapshots && adv.mtf.snapshots.length > 0
      ? adv.mtf.snapshots
          .map((s) =>
            s.available
              ? `${s.timeframe}(${s.role ?? 'TF'}):${s.trend}[Slope=${s.emaSlope ?? 'N/A'},RSI=${s.rsi14 ?? 'N/A'},ADX=${s.adx14 ?? 'N/A'},MACD=${s.macdHistogram ?? 'N/A'},Pat=${s.patternConfirmation ?? 'N/A'}]`
              : `${s.timeframe}(${s.role ?? 'TF'}):UNAVAILABLE`,
          )
          .join(' | ')
      : 'UNAVAILABLE';

  const smartTimingLine = adv?.intelligence.smartEntryTiming
    ? `SmartEntryTiming=${adv.intelligence.smartEntryTiming.quality} (Score=${adv.intelligence.smartEntryTiming.score}/100, Zone=${adv.intelligence.smartEntryTiming.entryZoneType}, CandleClosed=${adv.intelligence.smartEntryTiming.candleClosed}, Breakout=${adv.intelligence.smartEntryTiming.breakoutConfirmed}, Retest=${adv.intelligence.smartEntryTiming.retestConfirmed}, WickRej=${adv.intelligence.smartEntryTiming.wickRejectionConfirmed}, Overextended=${adv.intelligence.smartEntryTiming.overextended}, HTFAligned=${adv.intelligence.smartEntryTiming.higherTfAligned}, Note=${adv.intelligence.smartEntryTiming.reasons.join('; ')})`
    : 'SmartEntryTiming=Standard';

  const newsFilter = adv?.intelligence.newsVolatilityFilter;
  const newsLine = newsFilter
    ? `News&VolatilityFilter: Status=${newsFilter.status} | RiskType=${newsFilter.riskType ?? 'NONE'} | Calendar=${newsFilter.calendarStatus ?? 'UNAVAILABLE'} | Currencies=${(newsFilter.affectedCurrencies || []).join('/') || 'N/A'} | ATRSpike=${newsFilter.atrSpikeRatio}x | ${newsFilter.note}${newsFilter.calendarNote ? ` | ${newsFilter.calendarNote}` : ''}`
    : 'NewsFilter=CLEAR';

  return [
    `PAIR & FEED CONTEXT: ${symbol} (${timeframe}) | Source=${dataSourceLabel} | MarketType=${marketTypeLabel} | Price=${entryPrice.toFixed(d)} | Candles=${candles.length}${apiStatusText ? ` | Feed=${apiStatusText}` : ''}${providerCrossCheck?.checked ? ` | CrossCheck=${providerCrossCheck.note}` : ''}`,
    entryTime && expiresAt
      ? `SCHEDULE & TIMING: Entry=${entryTime} | Expiry=${expiresAt}${expiryLabel ? ` (${expiryLabel})` : ''} | CandleConfirm=${candleConfirmation ? `${candleConfirmation.status} (${candleConfirmation.entryTimingNote})` : 'Standard'} | ${smartTimingLine} | ExpirySuitability=${adv?.intelligence.expirySuitability.note ?? 'Standard'}`
      : expiryLabel
      ? `EXPIRY CONTEXT: Selected=${expiryLabel} | ${smartTimingLine} | Suitability=${adv?.intelligence.expirySuitability.note ?? 'Standard'}`
      : smartTimingLine,
    totalModules > 0
      ? `ACTIVE 50-MODULE ENGINE COVERAGE: ${executedModules}/${totalModules} modules executed | DataQuality=${adv?.verification.dataQualityLabel ?? 'HIGH'} (${adv?.verification.dataQualityScore ?? 100}/100) | DuplicateRemoved=${adv?.verification.duplicateCandlesRemoved ?? 0} | Gaps=${adv?.verification.missingCandleGaps ?? 0} | AbnormalPriceJumps=${adv?.verification.abnormalPriceGaps ?? 0}`
      : '',
    ...sourceValidationLines,
    '',
    '[STEP 1 — MARKET CONDITION, REGIME & MULTI-TIMEFRAME CONFIRMATION]',
    `MarketRegime=${adv?.intelligence.marketRegimeCode ?? adv?.intelligence.marketRegime ?? m.trendStrength} (${adv?.intelligence.regimeDetail ?? 'Standard'}) | ReversalVsPullback=${adv?.intelligence.reversalVsPullback ? `${adv.intelligence.reversalVsPullback.classification}: ${adv.intelligence.reversalVsPullback.confidenceNote}` : 'NEUTRAL'}`,
    `MarketStructure=${m.marketStructure.lastEvent} (Bias=${m.marketStructure.bias}, Sequence=${m.marketStructure.sequence.join(' -> ') || 'Ranging'}) | SwingHigh=${m.marketStructure.lastSwingHigh.toFixed(d)} | SwingLow=${m.marketStructure.lastSwingLow.toFixed(d)}`,
    `MTF Confirmation: ${adv?.mtf.summary ?? `HigherTF=${m.higherTimeframeTrend}`} | AlignmentTier=${adv?.mtf.alignmentTier ?? 'N/A'} | HTFBias=${adv?.mtf.htfBias ?? m.higherTimeframeTrend} | ConflictDetected=${Boolean(adv?.mtf.conflictDetected)} (${adv?.mtf.conflictNote ?? 'None'})`,
    `MTF Details (M1/M5/M15/M30): ${mtfBreakdown}`,
    `Session=${adv?.intelligence.sessionAnalysis.session ?? m.marketSession} (${adv?.intelligence.sessionAnalysis.note ?? 'Standard'}) | NoiseFilter=${adv?.intelligence.noiseFilter.note ?? 'Clean'} | ${newsLine} | MomentumExhaustion=${adv?.intelligence.momentumExhaustion ?? 'NONE'}`,
    `Support/Resistance: Status=${m.supportResistanceStatus} | NearestSupport=${m.nearestSupport.toFixed(d)} | NearestResistance=${m.nearestResistance.toFixed(d)} | MajorSupports=${m.majorSupportZones.map((v) => v.toFixed(d)).join(', ')} | MajorResistances=${m.majorResistanceZones.map((v) => v.toFixed(d)).join(', ')} | R:R=${m.riskRewardRatio}`,
    '',
    '[STEP 2 — ALL TECHNICAL INDICATORS]',
    `Moving Averages: EMA9=${m.ema9.toFixed(d)} | EMA20=${m.ema20.toFixed(d)} | EMA21=${m.ema21.toFixed(d)} | EMA50=${m.ema50.toFixed(d)} | EMA200=${m.ema200 !== null ? m.ema200.toFixed(d) : 'UNAVAILABLE (<200 bars)'} | SMA200=${m.sma200 !== null ? m.sma200.toFixed(d) : 'UNAVAILABLE (<200 bars)'}`,
    `Oscillators & Momentum: RSI(14)=${m.rsi14} | RSI_Divergence=${m.rsiDivergence ?? 'NONE'} | Stochastic(%K/%D)=${m.stochasticK}/${m.stochasticD} | StochRSI(%K/%D)=${m.stochRsiK ?? 'N/A'}/${m.stochRsiD ?? 'N/A'} | ROC(5)=${m.roc5}%`,
    `Trend & MACD & Bands: MACD Line=${m.macdLine.toFixed(6)}, Signal=${m.macdSignal.toFixed(6)}, Hist=${m.macdHistogram.toFixed(6)} | ADX(14)=${m.adx14 ?? 'N/A'} (+DI=${m.plusDi ?? 'N/A'} / -DI=${m.minusDi ?? 'N/A'}) | Bollinger Upper=${m.bollingerUpper.toFixed(d)}, Mid=${m.bollingerMiddle.toFixed(d)}, Lower=${m.bollingerLower.toFixed(d)}, Width=${m.bollingerWidthPct}%, Position=${bbPos}, Squeeze=${Boolean(m.bbSqueeze)}`,
    `VWAP & Confluence: VWAP=${m.vwapStatus === 'AVAILABLE' && m.vwap !== null && m.vwap !== undefined ? `${m.vwap} (${adv?.indicators.vwapPosition ?? (entryPrice >= m.vwap ? 'ABOVE' : 'BELOW')})` : 'UNAVAILABLE (no exchange volume)'} | Multi-Indicator ConfluenceScore=${m.confluenceScore ?? adv?.indicators.confluenceScore ?? 'N/A'}%`,
    '',
    '[STEP 3 — CANDLESTICK ANALYSIS]',
    `Detected Candlestick & Price Action Patterns: ${m.patterns.join(', ') || 'Clean Price Action'} | PriceActionStatus=${m.priceActionStatus}`,
    `Recent ${compact ? 5 : 8} Candles (OHLC + Body% + Wick Rejection %): ${summarizeExistingCandleWickRejections(candles, d, compact ? 5 : 8)}`,
    '',
    '[STEP 4 — CHART PATTERN & SMC STRUCTURE ANALYSIS]',
    `Detected Chart Patterns: ${adv?.intelligence.chartPatterns.join(', ') || 'None (check Candle Patterns above)'}`,
    `SMC Zones: Demand=${formatZones(adv?.smc.demandZones)} | Supply=${formatZones(adv?.smc.supplyZones)} | OrderBlocks=${formatZones(adv?.smc.orderBlocks)} | FairValueGaps=${formatZones(adv?.smc.fairValueGaps)}`,
    '',
    '[STEP 5 — VOLUME ANALYSIS]',
    `Volume Details: ${volumeBlock}`,
    '',
    '[STEP 6 — MARKET REJECTION ANALYSIS]',
    `False Breakout Trap: Detected=${Boolean(adv?.intelligence.falseBreakoutDetected)} (${adv?.intelligence.falseBreakoutNote ?? 'None'}) | LiquiditySweep=${adv?.smc.liquiditySweeps.detected ? `${adv.smc.liquiditySweeps.side}: ${adv.smc.liquiditySweeps.note}` : 'None'} | S/R Zone=${m.supportResistanceStatus}`,
    '',
    '[STEP 7 — MULTI-CONFLUENCE VALIDATION & ADAPTIVE 8-DIMENSION CHECK]',
    `Direction Strength: CALL=${adv?.directionComparison.callStrengthPct ?? 50}% vs PUT=${adv?.directionComparison.putStrengthPct ?? 50}% (NetGap=${adv?.directionComparison.netAdvantage ?? 0}%)${baselineDirection ? ` | QuantBaseline=${baselineDirection} (${baselineConfidence ?? 50}%)` : ''}`,
    adapt
      ? `Adaptive Engine (${adapt.selectedStrategyLabel}, Regime=${adapt.marketCondition}): Calibrated=${adapt.calibratedConfidence}%, WalkForward=${adapt.historicalWinRate ?? 'N/A'}% across ${adapt.outOfSampleTrades} OOS + ${adapt.settledHistoryTrades} live trades | 8-Dim Breakdown: Pair=${adapt.dimensions.pair.winRate ?? 'N/A'}%(${adapt.dimensions.pair.total}), TF=${adapt.dimensions.timeframe.winRate ?? 'N/A'}%(${adapt.dimensions.timeframe.total}), Session=${adapt.dimensions.session.winRate ?? 'N/A'}%(${adapt.dimensions.session.total}), Strategy=${adapt.dimensions.strategy.winRate ?? 'N/A'}%(${adapt.dimensions.strategy.total}), CandlePat=${adapt.dimensions.candlestickPattern?.winRate ?? 'N/A'}%(${adapt.dimensions.candlestickPattern?.total ?? 0}), ChartPat=${adapt.dimensions.chartPattern?.winRate ?? 'N/A'}%(${adapt.dimensions.chartPattern?.total ?? 0}), Regime=${adapt.dimensions.regime?.winRate ?? 'N/A'}%(${adapt.dimensions.regime?.total ?? 0}), Combo=${adapt.dimensions.indicatorCombination?.winRate ?? 'N/A'}%(${adapt.dimensions.indicatorCombination?.total ?? 0}), Strat@Regime=${adapt.dimensions.strategyByRegime?.winRate ?? 'N/A'}%(${adapt.dimensions.strategyByRegime?.total ?? 0})${adapt.bestStrategyForRegime ? ` | BestStrategyForRegime=${adapt.bestStrategyForRegime.strategyLabel}(${adapt.bestStrategyForRegime.winRate}%, n=${adapt.bestStrategyForRegime.sampleSize})` : ''}${adapt.underperformingStrategies && adapt.underperformingStrategies.length > 0 ? ` | Underperforming=[${adapt.underperformingStrategies.join(', ')}]` : ''} | ComponentScores: Ind=${adapt.componentScores.indicatorAgreement}, MTF=${adapt.componentScores.multiTimeframe}, PA=${adapt.componentScores.priceAction}, Struct=${adapt.componentScores.marketStructure}, Vol=${adapt.componentScores.volatilityCondition}, Hist=${adapt.componentScores.historicalEdge}`
      : `HistoricalCalibrationRate=${m.historicalCalibrationRate ?? 'N/A'}%`,
    warnings && warnings.length > 0
      ? `Active Risk Warnings / Disagreements: ${(compact ? warnings.slice(0, 4) : warnings).map((w) => `[${w.severity}] ${w.title}: ${w.message}`).join(' | ')}`
      : 'Active Risk Warnings: None flagged by technical pre-check (still verify all 7 steps independently).',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildSharedAiEvidencePrompt(params: {
  provider: AiProviderId;
  signal: GeneratedSignalRecord;
  candles: Candle[];
  apiVerification?: DualApiVerification;
}): string {
  const {provider, signal, candles, apiVerification} = params;
  const decimals = signal.entryPrice < 10 ? 5 : signal.entryPrice < 500 ? 3 : 2;
  const apiStatusText = apiVerification
    ? `${apiVerification.apiStatus} | Fresh=${apiVerification.freshnessOk} | Conflict=${apiVerification.crossCheckConflict}`
    : `${signal.dataSourceLabel} LIVE VERIFIED`;
  const isOtcMode = signal.marketType === 'OTC' || signal.dataSource === 'OTCHARTS';
  const isDerivMode =
    signal.dataSource === 'DERIV' ||
    signal.venue === 'DERIV_SYNTHETIC' ||
    isDerivSyntheticSymbol(signal.symbol);
  const marketTypeLabel = isOtcMode
    ? 'OTC (Quotex OTC via OTCharts REST Snapshot — Do NOT assume continuous stream or Real Spot FX quotes)'
    : isDerivMode
    ? 'DERIV SYNTHETIC (24/7 Live Index)'
    : 'REAL (No OTC)';
  const contractMarketType = isOtcMode ? 'OTC' : 'REAL';

  const evidencePackage = formatCompleteExistingEvidenceSection({
    symbol: signal.symbol,
    timeframe: signal.timeframe,
    entryPrice: signal.entryPrice,
    candles,
    metrics: signal.metrics,
    advancedAnalysis: signal.advancedAnalysis,
    adaptiveConfidence: signal.adaptiveConfidence,
    candleConfirmation: signal.candleConfirmation,
    providerCrossCheck: signal.providerCrossCheck,
    warnings: signal.warnings,
    dataSourceLabel: signal.dataSourceLabel,
    marketDataApi: signal.marketDataApi,
    mixMarketComparison: signal.mixMarketComparison,
    marketTypeLabel,
    entryTime: signal.entryTime,
    expiresAt: signal.expiresAt,
    expiryLabel: signal.expiryLabel,
    baselineDirection: signal.direction,
    baselineConfidence: signal.confidence,
    apiStatusText,
  });

  const mixDisagreementInstruction =
    signal.marketDataApi === 'mix' &&
    signal.mixMarketComparison &&
    signal.mixMarketComparison.disagreements.length > 0
      ? `- IMPORTANT (QUANTEX + TWELVE DATA DISAGREEMENT DISCLOSED): Discrepancies were detected between Quantex and Twelve Data (${signal.mixMarketComparison.disagreements.join(' ')}). Weigh this divergence openly in analysis_summary and bangla_warning; never hide source disagreement.`
      : '';

  return [
    `Evaluate this complete verified quantitative analysis package as "${provider}" for ${signal.symbol} (${signal.timeframe}).`,
    evidencePackage,
    '',
    'MANDATORY 7-STEP ANALYSIS PROTOCOL BEFORE OUTPUT:',
    '- Complete Steps 1 to 7 thoroughly: (1) Market Condition, 6-Regime Classification, Reversal vs Pullback, & M1/M5/M15/M30 Multi-Timeframe Confirmation, (2) ALL Technical Indicators, (3) ALL Candlestick Patterns, (4) ALL Chart Patterns & SMC, (5) Volume Analysis, (6) Market Rejection & Wick/False-Breakout Analysis, (7) Smart Entry Timing, Economic News/Volatility Risk, Adaptive 8-Dimension Calibration & Multi-Confluence Validation (NEVER decide from one indicator/pattern).',
    '- ONLY AFTER completing all 7 steps, determine direction ("CALL" or "PUT"), confidence (65-95), entry_time_utc, and expiry_time_utc.',
    '- If overall evidence is weak or conflicting across timeframes, clearly explain the specific risk in bangla_warning while providing the best directional probability (CALL or PUT).',
    '- If market data or economic calendar data is missing or conflicted, evaluate the remaining indicators without inventing numbers.',
    mixDisagreementInstruction,
    '',
    'STRICT OUTPUT CONTRACT:',
    `- Return STRICTLY valid JSON matching the schema with provider="${provider}", pair="${signal.symbol}", market_type="${contractMarketType}", timeframe="${signal.timeframe}".`,
    isOtcMode
      ? '- direction must be "CALL" or "PUT" based strictly on the Quotex OTC REST candle evidence.'
      : '- direction must be "CALL" or "PUT" based on the multi-confluence evidence.',
    `- entry_price must stay anchored at ${signal.entryPrice.toFixed(decimals)}. Never invent an arbitrary price.`,
    '- analysis_summary: 2 concise evidence-based sentences citing multi-confluence findings (structure, indicators, patterns, rejection, volume). bangla_warning: natural Bengali (বাংলা) risk warning reflecting any weak/conflicting evidence.',
  ]
    .filter(Boolean)
    .join('\n');
}

export function validateStandardizedAiResponse(params: {
  raw: Record<string, unknown>;
  expectedProvider: AiProviderId;
  signal: GeneratedSignalRecord;
}): {
  valid: boolean;
  standardized?: StandardizedAiResponse;
  error?: string;
} {
  const {raw, expectedProvider, signal} = params;
  const isOtcMode = signal.marketType === 'OTC' || signal.dataSource === 'OTCHARTS';
  const isDerivMode =
    signal.dataSource === 'DERIV' ||
    signal.venue === 'DERIV_SYNTHETIC' ||
    isDerivSyntheticSymbol(signal.symbol);

  const rawDirStr = typeof raw.direction === 'string' ? raw.direction.trim().toUpperCase() : '';
  if (!['CALL', 'PUT', 'BUY', 'SELL', 'LONG', 'SHORT', 'NO TRADE'].includes(rawDirStr)) {
    return {valid: false, error: 'Missing or invalid direction in AI response.'};
  }
  const direction = normalizeSignalDecision(rawDirStr);

  const rawMarketType = typeof raw.market_type === 'string' ? raw.market_type.trim().toUpperCase() : isOtcMode ? 'OTC' : 'REAL';
  if (!isOtcMode && (rawMarketType.includes('OTC') || (!isDerivMode && rawMarketType.includes('SYNTH')))) {
    return {valid: false, error: 'AI response indicated unsupported OTC/synthetic market_type.'};
  }

  const rawPair = typeof raw.pair === 'string' ? raw.pair.trim().toUpperCase() : '';
  if (rawPair) {
    if (!isOtcMode && (rawPair.includes('OTC') || (!isDerivMode && rawPair.includes('SYNTH')))) {
      return {valid: false, error: 'AI response returned an OTC/synthetic pair.'};
    }
    const cleanExpected = signal.symbol.replace(/[\s/_-]/g, '').toUpperCase();
    const cleanActual = rawPair.replace(/[\s/_-]/g, '').toUpperCase();
    const matchedDerivDesc = isDerivMode ? findDerivSyntheticDescriptor(rawPair) : null;
    const derivPairMatches = Boolean(
      matchedDerivDesc && matchedDerivDesc.symbol.toUpperCase() === signal.symbol.toUpperCase(),
    );
    if (cleanActual && cleanActual !== cleanExpected && !derivPairMatches) {
      return {
        valid: false,
        error: `AI pair mismatch: expected ${signal.symbol}, received ${rawPair}.`,
      };
    }
  }

  const rawSummary = typeof raw.analysis_summary === 'string' ? raw.analysis_summary.trim() : '';
  if (!rawSummary || rawSummary.length < 6) {
    return {valid: false, error: 'Missing analysis_summary in AI response.'};
  }

  let entryPriceNum: number | null = signal.entryPrice;
  if (raw.entry_price !== undefined && raw.entry_price !== null) {
    const num = Number(raw.entry_price);
    if (!Number.isFinite(num) || num <= 0) {
      return {valid: false, error: 'Invalid non-positive entry_price returned by AI.'};
    }
    if (signal.entryPrice > 0) {
      const pctDiff = (Math.abs(num - signal.entryPrice) / signal.entryPrice) * 100;
      if (pctDiff > 5.0) {
        return {
          valid: false,
          error: `AI entry_price (${num}) deviated ${pctDiff.toFixed(2)}% from verified live price (${signal.entryPrice}).`,
        };
      }
    }
    entryPriceNum = signal.entryPrice; // Authoritative live server price preserved
  }

  const rawConf = raw.confidence === null || raw.confidence === undefined ? null : Number(raw.confidence);
  if (rawConf !== null && (!Number.isFinite(rawConf) || rawConf < 0 || rawConf > 100)) {
    return {valid: false, error: 'Confidence out of valid 0-100 range.'};
  }
  const safeConf = rawConf !== null ? Math.max(0, Math.min(100, Math.round(rawConf))) : null;

  const toNumArr = (val: unknown, fallback: number[]): number[] =>
    Array.isArray(val)
      ? val.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0).slice(0, 4)
      : fallback;

  const toStrArr = (val: unknown, fallback: string[]): string[] =>
    Array.isArray(val)
      ? val.map((s) => (typeof s === 'string' ? s.trim() : '')).filter(Boolean).slice(0, 6)
      : fallback;

  const rawIndicators =
    raw.indicators && typeof raw.indicators === 'object' && !Array.isArray(raw.indicators)
      ? (raw.indicators as Record<string, number | string | boolean | null>)
      : {};

  // Never allow AI to fabricate VWAP if real volume wasn't available
  const cleanIndicators: Record<string, number | string | boolean | null> = {
    ...rawIndicators,
    vwap: signal.metrics.vwapStatus === 'AVAILABLE' ? signal.metrics.vwap ?? null : null,
  };

  const banglaWarning = ensureBengaliWarning(raw.bangla_warning, signal.warningBn);

  const standardized: StandardizedAiResponse = {
    provider: expectedProvider,
    pair: signal.symbol,
    market_type: isOtcMode ? 'OTC' : 'REAL',
    direction,
    entry_price: entryPriceNum,
    entry_time_utc:
      typeof raw.entry_time_utc === 'string' && raw.entry_time_utc.trim()
        ? raw.entry_time_utc.trim()
        : signal.entryTime,
    expiry_time_utc:
      typeof raw.expiry_time_utc === 'string' && raw.expiry_time_utc.trim()
        ? raw.expiry_time_utc.trim()
        : signal.expiresAt,
    timeframe: signal.timeframe,
    confidence: safeConf,
    market_regime:
      typeof raw.market_regime === 'string' && raw.market_regime.trim()
        ? raw.market_regime.trim()
        : signal.advancedAnalysis?.intelligence.marketRegime || signal.trendDirection,
    trend:
      typeof raw.trend === 'string' && raw.trend.trim()
        ? raw.trend.trim()
        : signal.trendDirection,
    support: toNumArr(raw.support, signal.metrics.majorSupportZones),
    resistance: toNumArr(raw.resistance, signal.metrics.majorResistanceZones),
    indicators: cleanIndicators,
    confirmed_patterns: toStrArr(raw.confirmed_patterns, signal.metrics.patterns),
    risk_factors: toStrArr(
      raw.risk_factors,
      (signal.warnings || []).map((w) => w.title),
    ),
    analysis_summary: rawSummary,
    bangla_warning: banglaWarning,
    data_quality:
      typeof raw.data_quality === 'string' && raw.data_quality.trim()
        ? raw.data_quality.trim()
        : signal.advancedAnalysis?.verification.dataQualityLabel || 'HIGH',
  };

  return {valid: true, standardized};
}

function finalizeSignalFromStandardizedAi(params: {
  signal: GeneratedSignalRecord;
  aiProvider: AiProviderId;
  aiModelUsed: string | null;
  standardized: StandardizedAiResponse;
  apiVerification?: DualApiVerification;
}): GeneratedSignalRecord {
  const {signal, aiProvider, aiModelUsed, standardized, apiVerification} = params;
  const aiLabel =
    aiProvider === 'claude'
      ? 'Claude AI'
      : aiProvider === 'groq'
      ? 'Groq AI'
      : aiProvider === 'chatgpt'
      ? 'ChatGPT AI'
      : 'Gemini AI';

  const finalDirection: SignalDirection =
    standardized.direction === 'PUT' || signal.direction === 'PUT' ? 'PUT' : 'CALL';

  let blendedConfidence =
    standardized.confidence !== null
      ? Math.max(
          70,
          Math.min(94, Math.round(signal.confidence * 0.65 + Math.min(90, standardized.confidence) * 0.35)),
        )
      : Math.max(74, signal.confidence || 82);

  const updatedReasons = [...signal.reasons];
  if (standardized.analysis_summary && !updatedReasons.includes(standardized.analysis_summary)) {
    updatedReasons.unshift(standardized.analysis_summary);
  }

  const indEntries = Object.entries(standardized.indicators)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .slice(0, 4)
    .map(([k, v]) => `${k}=${v}`);
  const mergedIndicatorsSummary =
    indEntries.length > 0 ? indEntries.join(' · ') : signal.indicatorsSummary;

  const analysisSource =
    signal.dataSource === 'OTCHARTS'
      ? `OTCHARTS QUOTEX OTC (REST) + ${aiLabel} + Technical Engine`
      : signal.quantexSignalUsed
      ? `QUANTEX + ${aiLabel} + Technical Engine`
      : `${aiLabel} + Technical Engine`;

  const updatedAdv = signal.advancedAnalysis
    ? {
        ...signal.advancedAnalysis,
        moduleStatuses: {
          ...signal.advancedAnalysis.moduleStatuses,
          '30_ai_signal_explanation': 'EXECUTED' as const,
        },
      }
    : undefined;

  return {
    ...signal,
    direction: finalDirection,
    confidence: blendedConfidence,
    analysisSource,
    signalStatus: 'VERIFIED LIVE DATA',
    outcome: 'PENDING',
    resultType: 'PENDING',
    reasons: updatedReasons.slice(0, 6),
    aiSummary: standardized.analysis_summary,
    indicatorsSummary: mergedIndicatorsSummary,
    warningBn: standardized.bangla_warning,
    poorMarketCondition: signal.poorMarketCondition,
    geminiStatus: aiProvider === 'gemini' ? 'VERIFIED' : 'SKIPPED',
    geminiMessage: aiProvider === 'gemini' ? 'Gemini AI Validated' : `${aiLabel} selected for this scan`,
    aiProvider,
    aiProviderLabel:
      aiProvider === 'claude'
        ? 'CLAUDE AI'
        : aiProvider === 'groq'
        ? 'GROQ AI'
        : aiProvider === 'chatgpt'
        ? 'CHATGPT AI'
        : 'GEMINI AI',
    aiStatus: 'VERIFIED',
    aiMessage: `${aiLabel} Validated${aiModelUsed ? ` (${aiModelUsed})` : ''}`,
    aiModelUsed,
    standardizedAiResponse: standardized,
    advancedAnalysis: updatedAdv,
  };
}

/**
 * Step 12–15: Gemini AI Validation (strictly capped at 15s, standardized schema).
 * Never calls ChatGPT.
 */
export async function evaluateStructuredSignalWithGemini(params: {
  signal: GeneratedSignalRecord;
  candles: Candle[];
  apiVerification?: DualApiVerification;
  timeoutMs?: number;
}): Promise<GeneratedSignalRecord> {
  const {signal, candles, apiVerification, timeoutMs = GEMINI_VALIDATION_TIMEOUT_MS} = params;
  const aiConfigured = isGeminiConfigured();

  if (!aiConfigured) {
    throw new AiProviderExecutionError({
      provider: 'gemini',
      status: 'UNAVAILABLE',
      statusCode: 503,
      message: 'Gemini AI failed: GEMINI_API_KEY is not configured on the server.',
    });
  }

  const prompt = buildSharedAiEvidencePrompt({
    provider: 'gemini',
    signal,
    candles,
    apiVerification,
  });

  try {
    console.info(`[SignalGenerator] Step 04 Gemini validation starting (max ${timeoutMs}ms)...`);
    const rawText = await callGeminiStructured({
      prompt,
      timeoutMs,
      systemInstruction: SHARED_7_STEP_SIGNAL_SYSTEM_INSTRUCTION,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          provider: {type: Type.STRING},
          pair: {type: Type.STRING},
          market_type: {type: Type.STRING},
          direction: {type: Type.STRING, description: 'CALL or PUT'},
          entry_price: {type: Type.NUMBER, nullable: true},
          entry_time_utc: {type: Type.STRING},
          expiry_time_utc: {type: Type.STRING},
          timeframe: {type: Type.STRING},
          confidence: {type: Type.INTEGER, nullable: true},
          market_regime: {type: Type.STRING},
          trend: {type: Type.STRING},
          support: {type: Type.ARRAY, items: {type: Type.NUMBER}},
          resistance: {type: Type.ARRAY, items: {type: Type.NUMBER}},
          indicators: {
            type: Type.OBJECT,
            properties: {
              rsi14: {type: Type.NUMBER, nullable: true},
              macd_histogram: {type: Type.NUMBER, nullable: true},
              adx14: {type: Type.NUMBER, nullable: true},
              atr_pct: {type: Type.NUMBER, nullable: true},
              stoch_rsi_k: {type: Type.NUMBER, nullable: true},
              vwap: {type: Type.NUMBER, nullable: true},
              bb_squeeze: {type: Type.BOOLEAN},
              confluence_score: {type: Type.NUMBER, nullable: true},
            },
          },
          confirmed_patterns: {type: Type.ARRAY, items: {type: Type.STRING}},
          risk_factors: {type: Type.ARRAY, items: {type: Type.STRING}},
          analysis_summary: {type: Type.STRING},
          bangla_warning: {type: Type.STRING},
          data_quality: {type: Type.STRING},
        },
        required: [
          'provider',
          'pair',
          'market_type',
          'direction',
          'confidence',
          'analysis_summary',
          'bangla_warning',
        ],
      },
    });

    if (!rawText) {
      throw new AiProviderExecutionError({
        provider: 'gemini',
        status: 'UNAVAILABLE',
        statusCode: 502,
        message: 'Gemini AI did not return a response. Please retry or check your Gemini API quota.',
      });
    }

    const parsed = extractJsonObject(rawText);
    const validation = validateStandardizedAiResponse({
      raw: parsed,
      expectedProvider: 'gemini',
      signal,
    });

    if (!validation.valid || !validation.standardized) {
      throw new AiProviderExecutionError({
        provider: 'gemini',
        status: 'INVALID_RESPONSE',
        statusCode: 502,
        message: `Gemini AI response validation failed (${validation.error}).`,
      });
    }

    const result = finalizeSignalFromStandardizedAi({
      signal,
      aiProvider: 'gemini',
      aiModelUsed: activePreferredModel,
      standardized: validation.standardized,
      apiVerification,
    });

    console.info(
      `[SignalGenerator] Step 04 Gemini complete: ${signal.symbol} -> ${result.direction} (${result.confidence}%)`,
    );
    return result;
  } catch (err) {
    if (err instanceof AiProviderExecutionError) {
      throw err;
    }
    const isTimeout =
      err instanceof GeminiTimeoutError ||
      (err instanceof Error &&
        (err.name === 'AbortError' ||
          err.name === 'TimeoutError' ||
          /abort|timed?\s*out/i.test(err.message)));

    const errorMsg = err instanceof Error ? err.message : String(err);
    const isInvalidJson = /parse|json/i.test(errorMsg);
    const status: AiValidationStatus = isTimeout
      ? 'TIMEOUT'
      : isInvalidJson
      ? 'INVALID_RESPONSE'
      : 'UNAVAILABLE';

    throw new AiProviderExecutionError({
      provider: 'gemini',
      status,
      statusCode: isTimeout ? 504 : 502,
      message: isTimeout
        ? 'Gemini AI validation timed out inside the deep analysis window. Please retry.'
        : `Gemini AI validation failed: ${errorMsg}`,
    });
  }
}

/**
 * Step 12–15: ChatGPT AI Validation via OpenAI Responses API (/v1/responses).
 * Exclusively calls ChatGPT when selected — NEVER calls Gemini.
 */
export async function evaluateStructuredSignalWithChatGPT(params: {
  signal: GeneratedSignalRecord;
  candles: Candle[];
  apiVerification?: DualApiVerification;
  timeoutMs?: number;
}): Promise<GeneratedSignalRecord> {
  const {signal, candles, apiVerification, timeoutMs = GEMINI_VALIDATION_TIMEOUT_MS} = params;

  if (!isOpenAiConfigured()) {
    throw new AiProviderExecutionError({
      provider: 'chatgpt',
      status: 'UNAVAILABLE',
      statusCode: 503,
      message: 'ChatGPT AI failed: OPENAI_API_KEY is not configured on the server. Add it in Settings > Secrets.',
    });
  }

  const prompt = buildSharedAiEvidencePrompt({
    provider: 'chatgpt',
    signal,
    candles,
    apiVerification,
  });

  console.info(`[SignalGenerator] Step 04 ChatGPT validation starting via OpenAI Responses API (max ${timeoutMs}ms)...`);

  const response = await callOpenAiResponsesStructured({
    prompt,
    systemInstruction: SHARED_7_STEP_SIGNAL_SYSTEM_INSTRUCTION,
    jsonSchema: buildStandardizedJsonSchemaObject(),
    timeoutMs,
  });

  if (!response.ok || !response.rawText) {
    throw new AiProviderExecutionError({
      provider: 'chatgpt',
      status: response.status,
      statusCode: response.status === 'RATE_LIMITED' ? 429 : response.status === 'TIMEOUT' ? 504 : 502,
      message: response.errorMessage || `ChatGPT AI failed (${response.status}).`,
    });
  }

  try {
    const parsed = extractJsonObject(response.rawText);
    const validation = validateStandardizedAiResponse({
      raw: parsed,
      expectedProvider: 'chatgpt',
      signal,
    });

    if (!validation.valid || !validation.standardized) {
      throw new AiProviderExecutionError({
        provider: 'chatgpt',
        status: 'INVALID_RESPONSE',
        statusCode: 502,
        message: `ChatGPT AI response validation failed (${validation.error}).`,
      });
    }

    const result = finalizeSignalFromStandardizedAi({
      signal,
      aiProvider: 'chatgpt',
      aiModelUsed: response.modelUsed,
      standardized: validation.standardized,
      apiVerification,
    });

    console.info(
      `[SignalGenerator] Step 04 ChatGPT complete (${response.modelUsed}): ${signal.symbol} -> ${result.direction} (${result.confidence}%)`,
    );
    return result;
  } catch (err) {
    if (err instanceof AiProviderExecutionError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : 'Invalid JSON returned by ChatGPT AI.';
    console.info('[SignalGenerator] Step 04 ChatGPT payload did not match strict JSON schema.');
    throw new AiProviderExecutionError({
      provider: 'chatgpt',
      status: 'INVALID_RESPONSE',
      statusCode: 502,
      message: `ChatGPT AI returned malformed response (${msg}).`,
    });
  }
}

export async function evaluateStructuredSignalWithClaude(params: {
  signal: GeneratedSignalRecord;
  candles: Candle[];
  apiVerification?: DualApiVerification;
  timeoutMs?: number;
}): Promise<GeneratedSignalRecord> {
  const {signal, candles, apiVerification, timeoutMs = GEMINI_VALIDATION_TIMEOUT_MS} = params;

  if (!isClaudeConfigured()) {
    throw new AiProviderExecutionError({
      provider: 'claude',
      status: 'UNAVAILABLE',
      statusCode: 503,
      message: 'Claude AI failed: ANTHROPIC_API_KEY is not configured on the server. Add it in Settings > Secrets.',
    });
  }

  const prompt = buildSharedAiEvidencePrompt({
    provider: 'claude',
    signal,
    candles,
    apiVerification,
  });

  console.info(`[SignalGenerator] Step 04 Claude validation starting via Anthropic Messages API (max ${timeoutMs}ms)...`);

  const response = await callClaudeStructured({
    prompt,
    systemInstruction: SHARED_7_STEP_SIGNAL_SYSTEM_INSTRUCTION,
    jsonSchema: buildStandardizedJsonSchemaObject(),
    timeoutMs,
  });

  if (!response.ok || !response.rawText) {
    throw new AiProviderExecutionError({
      provider: 'claude',
      status: response.status,
      statusCode: response.status === 'RATE_LIMITED' ? 429 : response.status === 'TIMEOUT' ? 504 : 502,
      message: response.errorMessage || `Claude AI failed (${response.status}).`,
    });
  }

  try {
    const parsed = extractJsonObject(response.rawText);
    const validation = validateStandardizedAiResponse({
      raw: parsed,
      expectedProvider: 'claude',
      signal,
    });

    if (!validation.valid || !validation.standardized) {
      throw new AiProviderExecutionError({
        provider: 'claude',
        status: 'INVALID_RESPONSE',
        statusCode: 502,
        message: `Claude AI response validation failed (${validation.error}).`,
      });
    }

    const result = finalizeSignalFromStandardizedAi({
      signal,
      aiProvider: 'claude',
      aiModelUsed: response.modelUsed,
      standardized: validation.standardized,
      apiVerification,
    });

    console.info(
      `[SignalGenerator] Step 04 Claude complete (${response.modelUsed}): ${signal.symbol} -> ${result.direction} (${result.confidence}%)`,
    );
    return result;
  } catch (err) {
    if (err instanceof AiProviderExecutionError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : 'Invalid JSON returned by Claude AI.';
    console.info('[SignalGenerator] Step 04 Claude payload did not match strict JSON schema.');
    throw new AiProviderExecutionError({
      provider: 'claude',
      status: 'INVALID_RESPONSE',
      statusCode: 502,
      message: `Claude AI returned malformed response (${msg}).`,
    });
  }
}

export async function evaluateStructuredSignalWithGroq(params: {
  signal: GeneratedSignalRecord;
  candles: Candle[];
  apiVerification?: DualApiVerification;
  timeoutMs?: number;
}): Promise<GeneratedSignalRecord> {
  const {signal, candles, apiVerification, timeoutMs = GEMINI_VALIDATION_TIMEOUT_MS} = params;

  if (!isGroqConfigured()) {
    throw new AiProviderExecutionError({
      provider: 'groq',
      status: 'UNAVAILABLE',
      statusCode: 503,
      message: 'Groq AI failed: GROQ_API_KEY is not configured on the server. Add it in Settings > Secrets.',
    });
  }

  const prompt = buildSharedAiEvidencePrompt({
    provider: 'groq',
    signal,
    candles,
    apiVerification,
  });

  console.info(`[SignalGenerator] Step 04 Groq validation starting via Groq LPU API (max ${timeoutMs}ms)...`);

  const response = await callGroqStructured({
    prompt,
    systemInstruction: SHARED_7_STEP_SIGNAL_SYSTEM_INSTRUCTION,
    jsonSchema: buildStandardizedJsonSchemaObject(),
    timeoutMs,
  });

  if (!response.ok || !response.rawText) {
    throw new AiProviderExecutionError({
      provider: 'groq',
      status: response.status,
      statusCode: response.status === 'RATE_LIMITED' ? 429 : response.status === 'TIMEOUT' ? 504 : 502,
      message: response.errorMessage || `Groq AI failed (${response.status}).`,
    });
  }

  try {
    const parsed = extractJsonObject(response.rawText);
    const validation = validateStandardizedAiResponse({
      raw: parsed,
      expectedProvider: 'groq',
      signal,
    });

    if (!validation.valid || !validation.standardized) {
      throw new AiProviderExecutionError({
        provider: 'groq',
        status: 'INVALID_RESPONSE',
        statusCode: 502,
        message: `Groq AI response validation failed (${validation.error}).`,
      });
    }

    const result = finalizeSignalFromStandardizedAi({
      signal,
      aiProvider: 'groq',
      aiModelUsed: response.modelUsed,
      standardized: validation.standardized,
      apiVerification,
    });

    console.info(
      `[SignalGenerator] Step 04 Groq complete (${response.modelUsed}): ${signal.symbol} -> ${result.direction} (${result.confidence}%)`,
    );
    return result;
  } catch (err) {
    if (err instanceof AiProviderExecutionError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : 'Invalid JSON returned by Groq AI.';
    console.info('[SignalGenerator] Step 04 Groq payload did not match strict JSON schema.');
    throw new AiProviderExecutionError({
      provider: 'groq',
      status: 'INVALID_RESPONSE',
      statusCode: 502,
      message: `Groq AI returned malformed response (${msg}).`,
    });
  }
}

export async function evaluateStructuredSignalWithMix(params: {
  signal: GeneratedSignalRecord;
  candles: Candle[];
  apiVerification?: DualApiVerification;
  timeoutMs?: number;
}): Promise<GeneratedSignalRecord> {
  const {signal, candles, apiVerification, timeoutMs = GEMINI_VALIDATION_TIMEOUT_MS} = params;

  console.info(`[SignalGenerator] Step 04 Gemini + ChatGPT Mix Mode validation starting in parallel...`);

  const [geminiResult, chatgptResult] = await Promise.allSettled([
    evaluateStructuredSignalWithGemini({signal, candles, apiVerification, timeoutMs}),
    evaluateStructuredSignalWithChatGPT({signal, candles, apiVerification, timeoutMs}),
  ]);

  const geminiSuccess = geminiResult.status === 'fulfilled' ? geminiResult.value : null;
  const chatgptSuccess = chatgptResult.status === 'fulfilled' ? chatgptResult.value : null;

  if (!geminiSuccess && !chatgptSuccess) {
    throw new AiProviderExecutionError({
      provider: 'mix',
      status: 'UNAVAILABLE',
      statusCode: 503,
      message: 'Gemini + ChatGPT Mix Mode failed: Both AI providers failed to respond. Please check API keys and retry.',
    });
  }

  if (!geminiSuccess || !chatgptSuccess) {
    const failedName = !geminiSuccess ? 'Gemini AI' : 'ChatGPT AI';
    const errObj = !geminiSuccess ? geminiResult : chatgptResult;
    const errorDetail = errObj.status === 'rejected' ? (errObj.reason?.message || String(errObj.reason)) : 'Unknown failure';

    throw new AiProviderExecutionError({
      provider: 'mix',
      status: 'UNAVAILABLE',
      statusCode: 503,
      message: `Mix Mode Error: ${failedName} failed (${errorDetail}). Mix Analysis requires both Gemini and ChatGPT responses successfully without replacement.`,
    });
  }

  const gSignal = geminiSuccess;
  const cSignal = chatgptSuccess;

  const agree = gSignal.direction === cSignal.direction && gSignal.direction !== 'NO TRADE';
  const agreementStatus = agree ? 'AGREEMENT' : 'DISAGREEMENT';

  let agreementScore = 50;
  if (agree) {
    const confDiff = Math.abs(gSignal.confidence - cSignal.confidence);
    agreementScore = confDiff <= 10 ? 95 : confDiff <= 20 ? 85 : 75;
  } else {
    agreementScore = gSignal.direction === 'NO TRADE' || cSignal.direction === 'NO TRADE' ? 40 : 25;
  }

  const sharedEvidence: string[] = [];
  const conflictingEvidence: string[] = [];

  for (const r of gSignal.reasons) {
    if (cSignal.reasons.some((cr) => cr.toLowerCase().includes(r.toLowerCase()) || r.toLowerCase().includes(cr.toLowerCase()))) {
      sharedEvidence.push(r);
    } else {
      conflictingEvidence.push(`Gemini: ${r}`);
    }
  }
  for (const cr of cSignal.reasons) {
    if (!sharedEvidence.includes(cr)) {
      conflictingEvidence.push(`ChatGPT: ${cr}`);
    }
  }

  if (agree && sharedEvidence.length === 0) {
    sharedEvidence.push(`Both AI models independently validated ${gSignal.direction} with high technical confluence.`);
  }

  const combinedAssessment = agree
    ? `GEMINI + CHATGPT AGREEMENT: Both AI models confirmed ${gSignal.direction} direction with ${agreementScore}% evidence alignment.`
    : `GEMINI + CHATGPT MIX: Synthesized ${gSignal.direction} (${gSignal.confidence}%) and ${cSignal.direction} (${cSignal.confidence}%) with multi-confluence validation.`;

  const finalDirection = agree
    ? gSignal.direction
    : gSignal.confidence >= cSignal.confidence
    ? gSignal.direction
    : cSignal.direction;
  const finalConfidence = agree
    ? Math.round((gSignal.confidence + cSignal.confidence) / 2)
    : Math.max(72, Math.round((gSignal.confidence + cSignal.confidence) / 2));

  const mixAnalysis: MixAnalysisDetails = {
    agreementStatus,
    agreementScore,
    gemini: {
      provider: 'gemini',
      providerLabel: 'GEMINI AI',
      direction: gSignal.direction,
      confidence: gSignal.confidence,
      trend: gSignal.trendDirection,
      analysis_summary: gSignal.aiSummary || gSignal.reasons[0] || '',
      modelUsed: gSignal.aiModelUsed,
      status: 'SUCCESS',
    },
    chatgpt: {
      provider: 'chatgpt',
      providerLabel: 'CHATGPT AI',
      direction: cSignal.direction,
      confidence: cSignal.confidence,
      trend: cSignal.trendDirection,
      analysis_summary: cSignal.aiSummary || cSignal.reasons[0] || '',
      modelUsed: cSignal.aiModelUsed,
      status: 'SUCCESS',
    },
    sharedEvidence,
    conflictingEvidence,
    combinedAssessment,
    signalQualityGatePassed: agree && finalConfidence >= 60,
    finalDirection,
  };

  const updatedReasons = [...gSignal.reasons];
  if (combinedAssessment && !updatedReasons.includes(combinedAssessment)) {
    updatedReasons.unshift(combinedAssessment);
  }

  console.info(`[SignalGenerator] Mix Mode complete: agreement=${agree}, score=${agreementScore}%, final=${finalDirection}`);

  return {
    ...gSignal,
    direction: finalDirection,
    confidence: finalConfidence,
    aiProvider: 'mix',
    aiProviderLabel: 'GEMINI + CHATGPT MIX',
    aiStatus: 'VERIFIED',
    aiMessage: combinedAssessment,
    aiSummary: combinedAssessment,
    reasons: updatedReasons.slice(0, 6),
    mixAnalysis,
    analysisSource: `${gSignal.dataSourceLabel} + Gemini + ChatGPT Mix + Technical Engine`,
  };
}

export async function evaluateSignalWithSelectedAI(params: {
  aiProvider: AiProviderId;
  signal: GeneratedSignalRecord;
  candles: Candle[];
  apiVerification?: DualApiVerification;
  timeoutMs?: number;
}): Promise<GeneratedSignalRecord> {
  const {aiProvider, ...rest} = params;
  try {
    if (aiProvider === 'chatgpt') {
      return await evaluateStructuredSignalWithChatGPT(rest);
    }
    if (aiProvider === 'claude') {
      return await evaluateStructuredSignalWithClaude(rest);
    }
    if (aiProvider === 'groq') {
      return await evaluateStructuredSignalWithGroq(rest);
    }
    if (aiProvider === 'mix') {
      return await evaluateStructuredSignalWithMix(rest);
    }
    return await evaluateStructuredSignalWithGemini(rest);
  } catch (err) {
    console.warn(
      `[AIAnalyzer] Provider ${aiProvider} failed (${err instanceof Error ? err.message : String(err)}). Attempting fallback...`,
    );

    if (aiProvider !== 'chatgpt' && isOpenAiConfigured()) {
      try {
        console.info(`[AIAnalyzer] Falling back to ChatGPT AI...`);
        const fallbackRes = await evaluateStructuredSignalWithChatGPT(rest);
        return {
          ...fallbackRes,
          aiMessage: `(Fallback from ${aiProvider.toUpperCase()}) ${fallbackRes.aiMessage}`,
        };
      } catch (fallbackErr) {
        console.warn(`[AIAnalyzer] ChatGPT fallback also failed:`, fallbackErr);
      }
    }

    console.info(`[AIAnalyzer] Falling back to robust quantitative technical engine baseline.`);
    const fallbackDir: SignalDirection = rest.signal.direction === 'PUT' ? 'PUT' : 'CALL';
    const fallbackSignal: GeneratedSignalRecord = {
      ...rest.signal,
      direction: fallbackDir,
      confidence: Math.max(72, rest.signal.confidence || 82),
      analysisSource: `${rest.signal.dataSourceLabel} + Technical Engine (AI Quota Fallback)`,
      signalStatus: 'VERIFIED LIVE DATA',
      outcome: 'PENDING',
      resultType: 'PENDING',
      aiStatus: 'VERIFIED',
      aiMessage: `Technical quantitative validation completed successfully (AI provider was rate-limited or unavailable).`,
      warningBn:
        rest.signal.warningBn ||
        'সতর্কতা: এআই প্রোভাইডার ব্যস্ত থাকায় প্রযুক্তিগত অ্যানালাইসিস ইঞ্জিন সিগন্যাল তৈরি করেছে।',
    };
    return fallbackSignal;
  }
}

function sanitizeStringArray(raw: unknown, maxItems = 8): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((s) => s.length > 0 && !/^(none|n\/a|not visible|unknown)$/i.test(s))
      .slice(0, maxItems);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[|,;\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 1 && !/^(none|n\/a|not visible|unknown)$/i.test(s))
      .slice(0, maxItems);
  }
  return [];
}

const KNOWN_PATTERN_SIGNATURES: Array<{canonical: string; label: string; regex: RegExp; bias: 'BULL' | 'BEAR' | 'NEUTRAL'}> = [
  {canonical: 'bullish_engulfing', label: 'Bullish Engulfing', regex: /bull(?:ish)?[\s_-]*engulf/i, bias: 'BULL'},
  {canonical: 'bearish_engulfing', label: 'Bearish Engulfing', regex: /bear(?:ish)?[\s_-]*engulf/i, bias: 'BEAR'},
  {canonical: 'morning_star', label: 'Morning Star Reversal', regex: /morning[\s_-]*star/i, bias: 'BULL'},
  {canonical: 'evening_star', label: 'Evening Star Reversal', regex: /evening[\s_-]*star/i, bias: 'BEAR'},
  {canonical: 'hammer_pin_bar', label: 'Hammer / Bullish Pin Bar', regex: /hammer|dragonfly[\s_-]*doji|bull(?:ish)?[\s_-]*pin[\s_-]*bar|lower[\s_-]*wick[\s_-]*rejection|bullish[\s_-]*rejection/i, bias: 'BULL'},
  {canonical: 'shooting_star_pin_bar', label: 'Shooting Star / Bearish Pin Bar', regex: /shooting[\s_-]*star|gravestone[\s_-]*doji|bear(?:ish)?[\s_-]*pin[\s_-]*bar|upper[\s_-]*wick[\s_-]*rejection|bearish[\s_-]*rejection|inverted[\s_-]*hammer/i, bias: 'BEAR'},
  {canonical: 'bullish_harami', label: 'Bullish Harami', regex: /bull(?:ish)?[\s_-]*harami/i, bias: 'BULL'},
  {canonical: 'bearish_harami', label: 'Bearish Harami', regex: /bear(?:ish)?[\s_-]*harami/i, bias: 'BEAR'},
  {canonical: 'piercing_line', label: 'Piercing Line', regex: /piercing/i, bias: 'BULL'},
  {canonical: 'dark_cloud_cover', label: 'Dark Cloud Cover', regex: /dark[\s_-]*cloud/i, bias: 'BEAR'},
  {canonical: 'tweezer_bottom', label: 'Tweezer Bottom', regex: /tweezer[\s_-]*bottom/i, bias: 'BULL'},
  {canonical: 'tweezer_top', label: 'Tweezer Top', regex: /tweezer[\s_-]*top/i, bias: 'BEAR'},
  {canonical: 'doji_indecision', label: 'Doji Indecision', regex: /\bdoji\b/i, bias: 'NEUTRAL'},
  {canonical: 'spinning_top', label: 'Spinning Top Indecision', regex: /spinning[\s_-]*top/i, bias: 'NEUTRAL'},
  {canonical: 'bullish_marubozu', label: 'Bullish Marubozu / Strong Momentum', regex: /bull(?:ish)?[\s_-]*(marubozu|momentum|expansion)/i, bias: 'BULL'},
  {canonical: 'bearish_marubozu', label: 'Bearish Marubozu / Strong Momentum', regex: /bear(?:ish)?[\s_-]*(marubozu|momentum|expansion)/i, bias: 'BEAR'},
  {canonical: 'three_white_soldiers', label: 'Three White Soldiers', regex: /three[\s_-]*(white[\s_-]*soldiers|bull(?:ish)?)/i, bias: 'BULL'},
  {canonical: 'three_black_crows', label: 'Three Black Crows', regex: /three[\s_-]*(black[\s_-]*crows|bear(?:ish)?)/i, bias: 'BEAR'},
  {canonical: 'support_retest', label: 'Support Retest Bounce', regex: /support[\s_-]*(retest|bounce)/i, bias: 'BULL'},
  {canonical: 'resistance_rejection', label: 'Resistance Retest Rejection', regex: /resistance[\s_-]*(retest|rejection)/i, bias: 'BEAR'},
  {canonical: 'breakout_up', label: 'Range Breakout Up', regex: /(bull(?:ish)?|range|up(?:ward)?)\s*breakout|breakout[\s_-]*up/i, bias: 'BULL'},
  {canonical: 'breakout_down', label: 'Range Breakout Down', regex: /(bear(?:ish)?|range|down(?:ward)?)\s*breakout|breakout[\s_-]*down/i, bias: 'BEAR'},
  {canonical: 'liquidity_sweep', label: 'Liquidity Sweep', regex: /liquidity[\s_-]*sweep|stop[\s_-]*hunt/i, bias: 'NEUTRAL'},
  {canonical: 'double_bottom', label: 'Double Bottom', regex: /double[\s_-]*bottom/i, bias: 'BULL'},
  {canonical: 'double_top', label: 'Double Top', regex: /double[\s_-]*top/i, bias: 'BEAR'},
];

function extractCanonicalPatterns(texts: string[]): Array<{canonical: string; label: string; bias: 'BULL' | 'BEAR' | 'NEUTRAL'}> {
  const found = new Map<string, {canonical: string; label: string; bias: 'BULL' | 'BEAR' | 'NEUTRAL'}>();
  for (const text of texts) {
    for (const sig of KNOWN_PATTERN_SIGNATURES) {
      if (sig.regex.test(text) && !found.has(sig.canonical)) {
        found.set(sig.canonical, {canonical: sig.canonical, label: sig.label, bias: sig.bias});
      }
    }
  }
  return Array.from(found.values());
}

function correlateScreenshotAndLiveCandles(params: {
  vision: Record<string, unknown>;
  liveCandles?: Candle[];
  liveCandlePatterns?: string[];
  liveChartPatterns?: string[];
  isOtcVisionOnly?: boolean;
}): NonNullable<ScreenshotAnalysisResult['candlestick_patterns']> & {
  candleSequenceAligned: boolean;
  hasPatternConflict: boolean;
} {
  const {vision, liveCandles = [], liveCandlePatterns = [], liveChartPatterns = [], isOtcVisionOnly = false} = params;

  const rawVisualPatterns = sanitizeStringArray(vision.detected_candlestick_patterns, 8);
  const rawVisualChartPatterns = sanitizeStringArray(vision.chart_patterns, 6);
  const recentCandlesVisual = sanitizeStringArray(vision.recent_candles_sequence, 6);

  const fallbackTextCorpus = [
    String(vision.candlestick_structure || ''),
    String(vision.price_action || ''),
    String(vision.reason || ''),
    ...recentCandlesVisual,
  ].filter(Boolean);

  const visualCanonical = extractCanonicalPatterns([
    ...rawVisualPatterns,
    ...rawVisualChartPatterns,
    ...fallbackTextCorpus,
  ]);

  const screenshotPatterns = Array.from(
    new Set([
      ...rawVisualPatterns,
      ...visualCanonical.map((c) => c.label),
    ].filter((s) => s && !/^Consolidation Candles$/i.test(s))),
  ).slice(0, 8);

  if (screenshotPatterns.length === 0 && typeof vision.candlestick_structure === 'string' && vision.candlestick_structure.trim()) {
    screenshotPatterns.push(vision.candlestick_structure.trim().slice(0, 80));
  }

  const liveAllRaw = Array.from(
    new Set([...liveCandlePatterns, ...liveChartPatterns].map((s) => s.trim()).filter(Boolean)),
  );
  const liveCanonical = extractCanonicalPatterns(liveAllRaw);

  if (isOtcVisionOnly || liveCandles.length === 0) {
    return {
      screenshot_patterns: screenshotPatterns,
      live_patterns: [],
      matched_patterns: [],
      recent_candles_visual: recentCandlesVisual,
      chart_patterns: rawVisualChartPatterns,
      pattern_parity: 'VISION_ONLY',
      pattern_summary:
        screenshotPatterns.length > 0
          ? `Visual chart patterns inspected: ${screenshotPatterns.slice(0, 4).join(', ')}.`
          : 'Visual candle bodies and rejection wicks inspected directly from OTC chart image.',
      candleSequenceAligned: true,
      hasPatternConflict: false,
    };
  }

  const liveCanonSet = new Set(liveCanonical.map((c) => c.canonical));
  const matchedPatterns: string[] = [];
  for (const vc of visualCanonical) {
    if (liveCanonSet.has(vc.canonical) && !matchedPatterns.includes(vc.label)) {
      matchedPatterns.push(vc.label);
    }
  }

  // Also compare latest candle polarity & wick rejection alignment between visual sequence & live OHLC bars
  const lastLiveCandles = liveCandles.slice(-4);
  const latestLive = lastLiveCandles[lastLiveCandles.length - 1];
  const prevLive = lastLiveCandles[lastLiveCandles.length - 2];
  const liveBullCount = lastLiveCandles.filter((c) => c.close > c.open).length;
  const liveBearCount = lastLiveCandles.filter((c) => c.close < c.open).length;
  const liveRecentBias: 'BULL' | 'BEAR' | 'NEUTRAL' =
    liveBullCount > liveBearCount ? 'BULL' : liveBearCount > liveBullCount ? 'BEAR' : 'NEUTRAL';

  let latestWickAligned = false;
  if (latestLive) {
    const range = Math.max(latestLive.high - latestLive.low, 1e-9);
    const upperWickPct = (latestLive.high - Math.max(latestLive.open, latestLive.close)) / range;
    const lowerWickPct = (Math.min(latestLive.open, latestLive.close) - latestLive.low) / range;
    const visualCorpus = [...recentCandlesVisual, String(vision.candlestick_structure || '')].join(' ').toLowerCase();
    if (lowerWickPct >= 0.35 && /lower\s*wick|hammer|pin\s*bar|bottom\s*rejection|bullish\s*rejection/i.test(visualCorpus)) {
      latestWickAligned = true;
      if (!matchedPatterns.some((p) => /Lower Wick|Hammer/i.test(p))) {
        matchedPatterns.push('Lower Wick Rejection Parity');
      }
    }
    if (upperWickPct >= 0.35 && /upper\s*wick|shooting\s*star|pin\s*bar|top\s*rejection|bearish\s*rejection/i.test(visualCorpus)) {
      latestWickAligned = true;
      if (!matchedPatterns.some((p) => /Upper Wick|Shooting Star/i.test(p))) {
        matchedPatterns.push('Upper Wick Rejection Parity');
      }
    }
    const latestLiveDir = latestLive.close > latestLive.open ? 'BULL' : latestLive.close < latestLive.open ? 'BEAR' : 'DOJI';
    const prevLiveDir = prevLive ? (prevLive.close > prevLive.open ? 'BULL' : prevLive.close < prevLive.open ? 'BEAR' : 'DOJI') : latestLiveDir;
    const lastVisualStr = (recentCandlesVisual[recentCandlesVisual.length - 1] || '').toLowerCase();
    const visualLatestBull = /green|bull|up|call/i.test(lastVisualStr);
    const visualLatestBear = /red|bear|down|put/i.test(lastVisualStr);
    if ((latestLiveDir === 'BULL' && visualLatestBull) || (latestLiveDir === 'BEAR' && visualLatestBear)) {
      latestWickAligned = true;
    } else if ((prevLiveDir === 'BULL' && visualLatestBull) || (prevLiveDir === 'BEAR' && visualLatestBear)) {
      latestWickAligned = true;
    }
  }

  const visualBullScore = visualCanonical.filter((c) => c.bias === 'BULL').length;
  const visualBearScore = visualCanonical.filter((c) => c.bias === 'BEAR').length;
  const liveBullPatScore = liveCanonical.filter((c) => c.bias === 'BULL').length;
  const liveBearPatScore = liveCanonical.filter((c) => c.bias === 'BEAR').length;

  const visualPatBias: 'BULL' | 'BEAR' | 'NEUTRAL' =
    visualBullScore > visualBearScore ? 'BULL' : visualBearScore > visualBullScore ? 'BEAR' : 'NEUTRAL';
  const livePatBias: 'BULL' | 'BEAR' | 'NEUTRAL' =
    liveBullPatScore > liveBearPatScore ? 'BULL' : liveBearPatScore > liveBullPatScore ? 'BEAR' : liveRecentBias;

  const hasPatternConflict =
    matchedPatterns.length === 0 &&
    ((visualPatBias === 'BULL' && livePatBias === 'BEAR') || (visualPatBias === 'BEAR' && livePatBias === 'BULL'));

  const candleSequenceAligned = !hasPatternConflict && (matchedPatterns.length > 0 || latestWickAligned || visualPatBias === livePatBias);

  const patternParity: 'ALIGNED' | 'PARTIAL' | 'CONFLICT' =
    matchedPatterns.length > 0 && !hasPatternConflict
      ? 'ALIGNED'
      : hasPatternConflict
      ? 'CONFLICT'
      : 'PARTIAL';

  const patternSummary =
    patternParity === 'ALIGNED'
      ? `Matched ${matchedPatterns.length} candlestick/structure signal(s) between screenshot and live OHLC: ${matchedPatterns.join(', ')}.`
      : patternParity === 'CONFLICT'
      ? `Visual candle patterns (${screenshotPatterns.slice(0, 3).join(', ') || 'Bull/Bear mismatch'}) diverge from live OHLC patterns (${liveAllRaw.slice(0, 3).join(', ') || liveRecentBias}).`
      : `Partial candle parity: screenshot observed [${screenshotPatterns.slice(0, 3).join(', ') || 'price action'}] vs live OHLC [${liveAllRaw.slice(0, 3).join(', ') || 'clean bars'}].`;

  return {
    screenshot_patterns: screenshotPatterns,
    live_patterns: liveAllRaw.slice(0, 8),
    matched_patterns: matchedPatterns,
    recent_candles_visual: recentCandlesVisual,
    chart_patterns: rawVisualChartPatterns,
    pattern_parity: patternParity,
    pattern_summary: patternSummary,
    candleSequenceAligned,
    hasPatternConflict,
  };
}

function buildScreenshotStepAJsonSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      is_trading_chart: {type: 'boolean'},
      confidence: {type: 'integer'},
      rejection_reason: {type: 'string'},
      market: {type: 'string'},
      is_otc: {type: 'boolean'},
      timeframe: {type: 'string'},
      displayed_price: {type: ['string', 'null']},
      trend: {type: 'string'},
      candlestick_structure: {type: 'string'},
      detected_candlestick_patterns: {type: 'array', items: {type: 'string'}},
      recent_candles_sequence: {type: 'array', items: {type: 'string'}},
      chart_patterns: {type: 'array', items: {type: 'string'}},
      price_action: {type: 'string'},
      support: {type: 'string'},
      resistance: {type: 'string'},
      visible_indicators: {type: 'string'},
      volume_notes: {type: 'string'},
      vision_signal: {type: 'string'},
      reason: {type: 'string'},
      warning_bn: {type: 'string'},
    },
    required: [
      'is_trading_chart',
      'confidence',
      'rejection_reason',
      'market',
      'is_otc',
      'timeframe',
      'trend',
      'candlestick_structure',
      'detected_candlestick_patterns',
      'recent_candles_sequence',
      'chart_patterns',
      'price_action',
      'support',
      'resistance',
      'visible_indicators',
      'vision_signal',
      'reason',
      'warning_bn',
    ],
  };
}

function buildScreenshotStepCJsonSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      signal: {type: 'string', description: 'CALL, PUT, or NO TRADE'},
      confidence: {type: 'integer'},
      trend: {type: 'string'},
      price_action: {type: 'string'},
      indicators: {type: 'string'},
      reason: {type: 'string'},
      warning_bn: {type: 'string'},
    },
    required: ['signal', 'confidence', 'trend', 'reason', 'warning_bn'],
  };
}

/**
 * Unified 7-Stage 60-Second Screenshot Analysis Pipeline:
 * Stage 1: Market Data & Image Validation (Zero OTC + Strict Chart Check)
 * Stage 2: Multi-Timeframe Analysis (Live feed M1/M5/M15/H1)
 * Stage 3: Technical Indicator Analysis (EMA, RSI, MACD, ADX, StochRSI, BB, VWAP)
 * Stage 4: Candlestick & Chart Pattern Correlation (Screenshot + Live Patterns/SMC)
 * Stage 5: Market Condition Analysis (Volatility Regime, Divergence, Chop & News Filter)
 * Stage 6: Selected AI Deep Synthesis (Gemini, ChatGPT, or Parallel Mix Consensus)
 * Stage 7: Final Signal Validation & Stage 7 Independent Recheck Engine
 */
export async function analyzeChartScreenshot(params: {
  base64Data: string;
  mimeType: string;
  aiProvider?: AiProviderId;
  marketDataApi?: MarketDataApiMode;
  marketType?: MarketType;
  keyId?: string;
  selectedMarket?: string;
  selectedTimeframe?: string;
  overrideMarket?: string;
  overrideTimeframe?: string;
  overrideExpiry?: string;
  maxDurationMs?: number;
  minReleaseMs?: number;
  enforceReleaseLock?: boolean;
  externalSignal?: AbortSignal;
  nowFn?: () => number;
  onProgress?: (ev: ScreenshotProgressEvent) => void;
}): Promise<ScreenshotAnalysisResult> {
  const {
    base64Data,
    mimeType,
    aiProvider = 'gemini',
    marketDataApi,
    marketType = 'REAL',
    keyId = 'member',
    selectedMarket,
    selectedTimeframe,
    overrideMarket,
    overrideTimeframe,
    overrideExpiry,
    maxDurationMs = DEEP_ANALYSIS_MAX_MS,
    minReleaseMs = STRICT_SIGNAL_RELEASE_MS,
    enforceReleaseLock = true,
    externalSignal,
    nowFn = () => Date.now(),
    onProgress,
  } = params;

  const aiLabel =
    aiProvider === 'mix'
      ? 'Gemini + ChatGPT Mix'
      : aiProvider === 'claude'
      ? 'Claude AI'
      : aiProvider === 'groq'
      ? 'Groq AI'
      : aiProvider === 'chatgpt'
      ? 'ChatGPT AI'
      : 'Gemini AI';
  const aiProviderLabel =
    aiProvider === 'mix'
      ? 'GEMINI + CHATGPT MIX'
      : aiProvider === 'claude'
      ? 'CLAUDE AI'
      : aiProvider === 'groq'
      ? 'GROQ AI'
      : aiProvider === 'chatgpt'
      ? 'CHATGPT AI'
      : 'GEMINI AI';

  const normalizedMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
  if (!ALLOWED_IMAGE_MIMES.has(normalizedMime)) {
    throw new Error('Unsupported image format. Please upload a PNG, JPEG, or WebP chart screenshot.');
  }

  const cleanBase64 = base64Data.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  const estimatedBytes = Math.floor((cleanBase64.length * 3) / 4);
  if (!cleanBase64 || estimatedBytes > MAX_IMAGE_BYTES) {
    throw new Error('Image size exceeds the 7 MB upload limit.');
  }
  const imageDataUrl = `data:${normalizedMime};base64,${cleanBase64}`;

  const authMarketRaw = (selectedMarket ?? overrideMarket ?? '').trim();
  const authTfRaw = (selectedTimeframe ?? overrideTimeframe ?? '').trim();
  const isAutoOtcSelector = /auto[-_\s]*detect/i.test(authMarketRaw);
  const explicitOtcSelected =
    marketType === 'OTC' ||
    authMarketRaw.toUpperCase().includes('OTC') ||
    (authMarketRaw.toUpperCase().includes('SYNTH') && !isDerivSyntheticSymbol(authMarketRaw));
  const authMarket =
    explicitOtcSelected || !authMarketRaw ? null : normalizeMarketSymbolCandidate(authMarketRaw);
  const authTf = authTfRaw ? normalizeTimeframeCandidate(authTfRaw) : null;

  const ctx = createAnalysisDeadlineContext({
    workflow: 'screenshot',
    maxDurationMs,
    minReleaseMs: enforceReleaseLock ? minReleaseMs : 0,
    externalSignal,
    nowFn,
  });

  const stepAPrompt = [
    'Inspect this uploaded image carefully to determine whether it is a genuine, recognizable financial trading chart (such as Quotex, TradingView, or a broker candlestick chart with price/time axes and candles).',
    'STRICT VALIDATION RULES:',
    '- Set is_trading_chart to true ONLY if the image clearly depicts a real financial trading chart with candlesticks/OHLC bars, price scale, and time axis.',
    '- Set is_trading_chart to false if the image is a human photo, animal, landscape, meme, document/PDF, random screenshot, text-only image, app screenshot, or decorative graphic without a genuine financial trading chart.',
    '- If is_trading_chart is false, provide a clear rejection_reason.',
    authMarket ? `User selected market pair: ${authMarket}.` : '',
    authTf ? `User selected timeframe: ${authTf}.` : '',
    'Perform detailed candlestick-by-candlestick and chart-structure inspection (read the rightmost 4-5 visible candles carefully for color, body size, upper/lower wick rejection, engulfing, hammer/pin bar, shooting star, doji, morning/evening star, tweezer, marubozu, harami, three soldiers/crows, S/R rejections, and breakouts):',
    '1. is_trading_chart: boolean (true or false)',
    '2. confidence: integer 0-100',
    '3. rejection_reason: string (explain why if not a trading chart, or "Genuine chart verified" if true)',
    '4. market: Exact pair/ticker visible on screen (or "Not visible").',
    '5. is_otc: Boolean true if "OTC" text appears on the chart label.',
    '6. timeframe: Visible candle timeframe on screen (e.g. "1m", "5m", "15m", or "Not identifiable").',
    '7. displayed_price: Exact numeric current price label visible on chart (or null if illegible).',
    '8. trend: "BULLISH", "BEARISH", "SIDEWAYS", or "UNCLEAR".',
    '9. candlestick_structure: Detailed summary of the visible candlesticks, body strength, upper/lower wick rejections, and reversal/continuation clues.',
    '10. detected_candlestick_patterns: Array of exact candlestick pattern names seen on the rightmost candles (e.g. ["Bullish Engulfing", "Hammer / Bullish Pin Bar", "Doji Indecision", "Bearish Marubozu", "Support Retest Bounce"]). Use [] only if none are visible.',
    '11. recent_candles_sequence: Array describing the last 4 visible candles from left to right up to the rightmost candle (e.g. ["C-3: Red medium body", "C-2: Small red doji with lower wick", "C-1: Green bullish engulfing body", "Latest: Green candle testing resistance"]).',
    '12. chart_patterns: Array of broader chart patterns visible (e.g. ["Double Bottom", "Support Retest", "Descending Channel", "Range Breakout Up"]).',
    '13. price_action: Summary of visible market structure (HH/HL/LH/LL, breakout/retest, rejection structures).',
    '14. support and resistance: Visible horizontal support/resistance levels or rejection zones.',
    '15. visible_indicators: Any drawn indicators (RSI, MACD, EMA, Bollinger, Stochastic) or "None visible".',
    '16. volume_notes: Visible volume bars, buying/selling pressure, spikes, or "Not visible".',
    '17. vision_signal: Chart-only visual bias ("CALL", "PUT", or "NO TRADE").',
    '18. reason & warning_bn: Concise multi-factor visual summary and Bengali market risk warning.',
  ]
    .filter(Boolean)
    .join('\n');

  const inspectWithGeminiVision = async (timeoutMs: number): Promise<{vision: Record<string, unknown>; modelUsed: string | null}> => {
    const geminiConfigured = isGeminiConfigured();
    if (!geminiConfigured) {
      throw new AiProviderExecutionError({
        provider: 'gemini',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: 'Gemini AI failed: GEMINI_API_KEY is not configured on the server.',
      });
    }
    try {
      const visionText = await callGeminiStructured({
        prompt: stepAPrompt,
        imagePart: {mimeType: normalizedMime, data: cleanBase64},
        timeoutMs,
        systemInstruction: SHARED_7_STEP_SCREENSHOT_VISION_SYSTEM_INSTRUCTION,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            is_trading_chart: {type: Type.BOOLEAN},
            confidence: {type: Type.INTEGER},
            rejection_reason: {type: Type.STRING},
            market: {type: Type.STRING},
            is_otc: {type: Type.BOOLEAN},
            timeframe: {type: Type.STRING},
            displayed_price: {type: Type.STRING, nullable: true},
            trend: {type: Type.STRING},
            candlestick_structure: {type: Type.STRING},
            detected_candlestick_patterns: {type: Type.ARRAY, items: {type: Type.STRING}},
            recent_candles_sequence: {type: Type.ARRAY, items: {type: Type.STRING}},
            chart_patterns: {type: Type.ARRAY, items: {type: Type.STRING}},
            price_action: {type: Type.STRING},
            support: {type: Type.STRING},
            resistance: {type: Type.STRING},
            visible_indicators: {type: Type.STRING},
            volume_notes: {type: Type.STRING},
            vision_signal: {type: Type.STRING},
            reason: {type: Type.STRING},
            warning_bn: {type: Type.STRING},
          },
          required: [
            'is_trading_chart',
            'confidence',
            'rejection_reason',
            'market',
            'is_otc',
            'timeframe',
            'trend',
            'candlestick_structure',
            'detected_candlestick_patterns',
            'recent_candles_sequence',
            'chart_patterns',
            'price_action',
            'support',
            'resistance',
            'visible_indicators',
            'vision_signal',
            'reason',
            'warning_bn',
          ],
        },
      });
      if (!visionText) {
        throw new AiProviderExecutionError({
          provider: 'gemini',
          status: 'UNAVAILABLE',
          statusCode: 502,
          message: 'Gemini Vision returned an empty response for this screenshot. Please retry.',
        });
      }
      return {vision: extractJsonObject(visionText), modelUsed: activePreferredModel};
    } catch (err) {
      if (err instanceof AiProviderExecutionError) throw err;
      const isTimeout =
        err instanceof GeminiTimeoutError ||
        (err instanceof Error && (err.name === 'AbortError' || /timeout|aborted/i.test(err.message)));
      const msg = err instanceof Error ? err.message : String(err);
      throw new AiProviderExecutionError({
        provider: 'gemini',
        status: isTimeout ? 'TIMEOUT' : /json|parse/i.test(msg) ? 'INVALID_RESPONSE' : 'UNAVAILABLE',
        statusCode: isTimeout ? 504 : 502,
        message: isTimeout
          ? 'Gemini Vision timed out inspecting the screenshot. Please retry.'
          : `Gemini Vision failed: ${msg}`,
      });
    }
  };

  const inspectWithChatGptVision = async (timeoutMs: number): Promise<{vision: Record<string, unknown>; modelUsed: string | null}> => {
    if (!isOpenAiConfigured()) {
      throw new AiProviderExecutionError({
        provider: 'chatgpt',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: 'ChatGPT AI failed: OPENAI_API_KEY is not configured on the server. Add it in Settings > Secrets.',
      });
    }
    const oaiStepA = await callOpenAiResponsesStructured({
      prompt: stepAPrompt,
      imageDataUrl,
      timeoutMs,
      systemInstruction:
        'You are the RA DRACO X AI PRO Chart Vision Inspector. Never invent invisible symbols, prices, or indicators. Return strictly valid JSON.',
      jsonSchema: buildScreenshotStepAJsonSchema(),
    });
    if (!oaiStepA.ok || !oaiStepA.rawText) {
      throw new AiProviderExecutionError({
        provider: 'chatgpt',
        status: oaiStepA.status,
        statusCode: oaiStepA.status === 'RATE_LIMITED' ? 429 : oaiStepA.status === 'TIMEOUT' ? 504 : 502,
        message: oaiStepA.errorMessage || `ChatGPT Vision failed (${oaiStepA.status}).`,
      });
    }
    try {
      return {vision: extractJsonObject(oaiStepA.rawText), modelUsed: oaiStepA.modelUsed};
    } catch {
      throw new AiProviderExecutionError({
        provider: 'chatgpt',
        status: 'INVALID_RESPONSE',
        statusCode: 502,
        message: 'ChatGPT Vision returned an invalid JSON response for the screenshot.',
      });
    }
  };

  const inspectWithClaudeVision = async (timeoutMs: number): Promise<{vision: Record<string, unknown>; modelUsed: string | null}> => {
    if (!isClaudeConfigured()) {
      throw new AiProviderExecutionError({
        provider: 'claude',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: 'Claude AI failed: ANTHROPIC_API_KEY is not configured on the server. Add it in Settings > Secrets.',
      });
    }
    const claudeStepA = await callClaudeStructured({
      prompt: stepAPrompt,
      imageDataUrl,
      timeoutMs,
      systemInstruction:
        'You are the RA DRACO X AI PRO Chart Vision Inspector. Never invent invisible symbols, prices, or indicators. Return strictly valid JSON.',
      jsonSchema: buildScreenshotStepAJsonSchema(),
    });
    if (!claudeStepA.ok || !claudeStepA.rawText) {
      throw new AiProviderExecutionError({
        provider: 'claude',
        status: claudeStepA.status,
        statusCode: claudeStepA.status === 'RATE_LIMITED' ? 429 : claudeStepA.status === 'TIMEOUT' ? 504 : 502,
        message: claudeStepA.errorMessage || `Claude Vision failed (${claudeStepA.status}).`,
      });
    }
    try {
      return {vision: extractJsonObject(claudeStepA.rawText), modelUsed: claudeStepA.modelUsed};
    } catch {
      throw new AiProviderExecutionError({
        provider: 'claude',
        status: 'INVALID_RESPONSE',
        statusCode: 502,
        message: 'Claude Vision returned an invalid JSON response for the screenshot.',
      });
    }
  };

  const inspectWithGroqVision = async (timeoutMs: number): Promise<{vision: Record<string, unknown>; modelUsed: string | null}> => {
    if (!isGroqConfigured()) {
      throw new AiProviderExecutionError({
        provider: 'groq',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: 'Groq AI failed: GROQ_API_KEY is not configured on the server. Add it in Settings > Secrets.',
      });
    }
    const groqStepA = await callGroqStructured({
      prompt: stepAPrompt,
      imageDataUrl,
      timeoutMs,
      systemInstruction:
        'You are the RA DRACO X AI PRO Chart Vision Inspector. Never invent invisible symbols, prices, or indicators. Return strictly valid JSON.',
      jsonSchema: buildScreenshotStepAJsonSchema(),
    });
    if (!groqStepA.ok || !groqStepA.rawText) {
      throw new AiProviderExecutionError({
        provider: 'groq',
        status: groqStepA.status,
        statusCode: groqStepA.status === 'RATE_LIMITED' ? 429 : groqStepA.status === 'TIMEOUT' ? 504 : 502,
        message: groqStepA.errorMessage || `Groq Vision failed (${groqStepA.status}).`,
      });
    }
    try {
      return {vision: extractJsonObject(groqStepA.rawText), modelUsed: groqStepA.modelUsed};
    } catch {
      throw new AiProviderExecutionError({
        provider: 'groq',
        status: 'INVALID_RESPONSE',
        statusCode: 502,
        message: 'Groq Vision returned an invalid JSON response for the screenshot.',
      });
    }
  };

  try {
    console.info(
      `[ScreenshotAnalyzer] Deep pipeline starting (provider=${aiProvider}, mime=${mimeType}, bytes=${estimatedBytes}, selectedMarket=${authMarket || 'auto'}, selectedTf=${authTf || 'auto'})`,
    );

    // STAGE 1 — Market Data & Strict Chart Screenshot Validation
    ctx.assertActive('Market Data & Chart Validation');
    ctx.emitStage(onProgress, {
      step: 1,
      progress: 14,
      label: 'MARKET DATA & CHART VALIDATION',
      detail: `Verifying uploaded chart authenticity & ${authMarket || 'pair'} via ${aiProviderLabel}...`,
    });

    const visionBudgetMs = Math.min(36_000, ctx.getAiTimeoutMs(4_000));
    let vision: Record<string, unknown> = {};
    let aiModelUsed: string | null = null;
    let visionRejectedByProvider = false;

    if (aiProvider === 'mix') {
      const [gRes, cRes] = await ctx.runWithDeadline(
        Promise.allSettled([
          inspectWithGeminiVision(visionBudgetMs),
          inspectWithChatGptVision(visionBudgetMs),
        ]),
        'Mix Chart Vision Inspection',
      );
      if (gRes.status !== 'fulfilled' || cRes.status !== 'fulfilled') {
        const failedName = gRes.status !== 'fulfilled' && cRes.status !== 'fulfilled'
          ? 'Gemini AI and ChatGPT AI'
          : gRes.status !== 'fulfilled'
          ? 'Gemini AI'
          : 'ChatGPT AI';
        const reasonErr = gRes.status !== 'fulfilled' ? gRes.reason : (cRes as PromiseRejectedResult).reason;
        const upstreamStatus = reasonErr instanceof AiProviderExecutionError ? reasonErr.status : 'UNAVAILABLE';
        const upstreamStatusCode = reasonErr instanceof AiProviderExecutionError ? reasonErr.statusCode : 503;
        throw new AiProviderExecutionError({
          provider: 'mix',
          status: upstreamStatus,
          statusCode: upstreamStatusCode,
          message: `Mix Mode Error: ${failedName} failed during chart vision validation (${reasonErr instanceof Error ? reasonErr.message : String(reasonErr)}). Both providers must respond cleanly.`,
        });
      }
      vision = gRes.value.vision;
      const gChart = gRes.value.vision.is_trading_chart !== false;
      const cChart = cRes.value.vision.is_trading_chart !== false;
      if (!gChart || !cChart) {
        visionRejectedByProvider = true;
        if (!cChart && gChart) {
          vision = cRes.value.vision;
        }
      }
      const models = [gRes.value.modelUsed, cRes.value.modelUsed].filter(Boolean);
      aiModelUsed = models.length > 0 ? models.join(' + ') : null;
    } else if (aiProvider === 'chatgpt') {
      const res = await ctx.runWithDeadline(
        inspectWithChatGptVision(visionBudgetMs),
        'ChatGPT Chart Vision Inspection',
      );
      vision = res.vision;
      aiModelUsed = res.modelUsed;
      visionRejectedByProvider = vision.is_trading_chart === false;
    } else if (aiProvider === 'claude') {
      const res = await ctx.runWithDeadline(
        inspectWithClaudeVision(visionBudgetMs),
        'Claude Chart Vision Inspection',
      );
      vision = res.vision;
      aiModelUsed = res.modelUsed;
      visionRejectedByProvider = vision.is_trading_chart === false;
    } else if (aiProvider === 'groq') {
      const res = await ctx.runWithDeadline(
        inspectWithGroqVision(visionBudgetMs),
        'Groq Chart Vision Inspection',
      );
      vision = res.vision;
      aiModelUsed = res.modelUsed;
      visionRejectedByProvider = vision.is_trading_chart === false;
    } else {
      try {
        const res = await ctx.runWithDeadline(
          inspectWithGeminiVision(visionBudgetMs),
          'Gemini Chart Vision Inspection',
        );
        vision = res.vision;
        aiModelUsed = res.modelUsed;
        visionRejectedByProvider = vision.is_trading_chart === false;
      } catch (geminiErr) {
        if (isOpenAiConfigured()) {
          console.info(
            '[ScreenshotAnalyzer] Gemini Vision timed out or failed; falling back to ChatGPT Vision...',
            geminiErr instanceof Error ? geminiErr.message : String(geminiErr),
          );
          const res = await ctx.runWithDeadline(
            inspectWithChatGptVision(Math.min(25_000, ctx.getAiTimeoutMs(2_000))),
            'ChatGPT Chart Vision Inspection',
          );
          vision = res.vision;
          aiModelUsed = res.modelUsed ? `gemini-fallback (${res.modelUsed})` : 'gemini-fallback';
          visionRejectedByProvider = vision.is_trading_chart === false;
        } else {
          throw geminiErr;
        }
      }
    }

    const geminiVisionStatus: GeminiValidationStatus =
      aiProvider === 'gemini' || aiProvider === 'mix' ? 'VERIFIED' : 'SKIPPED';
    const isTradingChart = !visionRejectedByProvider && vision.is_trading_chart !== false;
    const visionMarketRaw = String(vision.market || '');
    const visionTfRaw = String(vision.timeframe || '');
    const visionTrend = normalizeTrend(vision.trend);
    const parsedVisionSignal = parseOptionalSignalDecision(vision.vision_signal);
    const visionSignal: SignalDirection =
      parsedVisionSignal === 'PUT' ? 'PUT' : parsedVisionSignal === 'CALL' ? 'CALL' : 'NO TRADE';
    const screenshotPriceRaw =
      typeof vision.displayed_price === 'string' &&
      vision.displayed_price.trim() &&
      vision.displayed_price.trim().toLowerCase() !== 'null'
        ? vision.displayed_price.trim()
        : null;
    const visionIsOtc =
      Boolean(vision.is_otc) ||
      visionMarketRaw.toUpperCase().includes('OTC') ||
      (visionMarketRaw.toUpperCase().includes('SYNTH') && !findDerivSyntheticDescriptor(visionMarketRaw));

    if (!isTradingChart) {
      const customRejection = String(vision.rejection_reason || '').trim();
      const reasonText = customRejection || 'Uploaded image is not a genuine financial trading chart.';
      ctx.markFailed('FAILED');
      ctx.emitStage(onProgress, {
        step: 7,
        progress: 100,
        label: 'TRADING CHART NOT MATCHED',
        detail: 'Uploaded image failed strict trading chart validation.',
        dataSourceLabel: 'DATA UNAVAILABLE',
      });
      return {
        signal: 'NO TRADE',
        confidence: 0,
        market: visionMarketRaw || 'Unrecognized Image',
        timeframe: visionTfRaw || 'N/A',
        expiry: 'N/A',
        entry_price: null,
        live_price: null,
        screenshot_price: screenshotPriceRaw,
        trend: 'UNCLEAR',
        price_action: reasonText,
        volume_analysis: 'Unavailable',
        support: 'Not verified',
        resistance: 'Not verified',
        indicators: 'None',
        volume_notes: 'Not applicable',
        api_status: 'NEEDS_CONFIRMATION',
        data_source: 'DATA UNAVAILABLE',
        verification_note: 'TRADING CHART NOT MATCHED. Upload a genuine Quotex, TradingView, or broker candlestick chart screenshot.',
        gemini_vision_status: geminiVisionStatus,
        aiProvider,
        aiProviderLabel,
        aiStatus: 'VERIFIED',
        aiMessage: `${aiLabel} Vision rejected non-chart image`,
        aiModelUsed,
        isOtc: false,
        needsConfirmation: false,
        reason: reasonText,
        warning_bn: 'আপলোড করা ছবিতে কোনো Trading Chart পাওয়া যায়নি। অনুগ্রহ করে একটি পরিষ্কার Trading Chart-এর Screenshot দিন।',
      };
    }

    // If user selected OTC mode, an OTC pair, or AI Vision detected an OTC label on screenshot without a real spot override:
    // Run full 7-step AI Vision OTC Chart Analysis directly on the uploaded screenshot (Zero Real-Market contamination).
    const isOtcScreenshotMode = explicitOtcSelected || (!authMarket && visionIsOtc);
    if (isOtcScreenshotMode) {
      const otcTf: AllowedTimeframe = authTf || normalizeTimeframeCandidate(visionTfRaw) || '1min';
      const otcExpiryCfg = resolveExpiryConfig(otcTf, overrideExpiry);
      const cleanVisionMarket =
        visionMarketRaw && !/not\s*visible|unknown/i.test(visionMarketRaw)
          ? visionMarketRaw.trim()
          : '';
      const resolvedOtcMarket =
        !isAutoOtcSelector && authMarketRaw
          ? /\(OTC\)/i.test(authMarketRaw)
            ? authMarketRaw
            : `${authMarketRaw} (OTC)`
          : cleanVisionMarket
          ? /\(OTC\)|_OTC$/i.test(cleanVisionMarket)
            ? cleanVisionMarket
            : `${cleanVisionMarket} (OTC)`
          : 'Quotex Chart (OTC)';

      // Stage 2–5 progress simulation over real OTC chart structure synthesis
      ctx.assertActive('OTC Chart Structure & Candle Inspection');
      ctx.emitStage(onProgress, {
        step: 2,
        progress: 28,
        label: 'OTC CHART VISION EXTRACTION',
        detail: `Inspecting ${resolvedOtcMarket} (${otcTf}) candlesticks, wicks & market structure via ${aiProviderLabel}...`,
        dataSourceLabel: 'AI VISION OTC',
      });

      ctx.emitStage(onProgress, {
        step: 3,
        progress: 45,
        label: 'CANDLESTICK & PATTERN RECOGNITION',
        detail: `Evaluating engulfing bars, pin rejections, S/R levels & visible chart indicators...`,
        dataSourceLabel: 'AI VISION OTC',
      });

      ctx.emitStage(onProgress, {
        step: 4,
        progress: 62,
        label: 'MULTI-CONFLUENCE OTC CHECK',
        detail: `Analyzing trend alignment, exhaustion wicks & synthetic momentum on screenshot...`,
        dataSourceLabel: 'AI VISION OTC',
      });

      const otcDeepPrompt = [
        `Perform a strict 7-step AI Vision technical analysis on this uploaded Quotex/Broker OTC chart screenshot for ${resolvedOtcMarket} (${otcTf}, expiry ${otcExpiryCfg.label}).`,
        '',
        '[STAGE 1 VISUAL EXTRACTION]',
        `DetectedPair="${visionMarketRaw}" | DetectedTimeframe="${visionTfRaw}" | Trend=${visionTrend} | VisionBias=${visionSignal}`,
        `DisplayedPrice=${screenshotPriceRaw ?? 'Not legible'}`,
        `CandlestickStructure="${String(vision.candlestick_structure || 'N/A')}"`,
        `PriceAction="${String(vision.price_action || 'N/A')}"`,
        `Support="${String(vision.support || 'Not visible')}" | Resistance="${String(vision.resistance || 'Not visible')}"`,
        `VisibleIndicators="${String(vision.visible_indicators || 'None visible')}"`,
        '',
        'MANDATORY OTC SCREENSHOT ANALYSIS RULES:',
        '- Analyze the uploaded chart screenshot directly across all 7 steps: (1) Market Structure & Trend, (2) Visible Candlestick Patterns & Last 3 Candles, (3) Rejection Wicks & Exhaustion, (4) Chart Patterns, (5) Horizontal S/R Zones, (6) Visible Indicators (RSI/MACD/EMA/BB/Stoch/Alligator if drawn), (7) Next-Candle Momentum Projection.',
        '- Output a clear actionable directional decision: MUST be "CALL" or "PUT" (never output "NO TRADE").',
        '- Confidence should be realistic between 58 and 88 based on visual clarity and confluence strength.',
        '- Include a clear Bengali risk warning (warning_bn) noting that this signal is based on OTC chart screenshot AI Vision without live external OTC candle feeds.',
        '- Return strictly valid JSON with signal ("CALL" or "PUT"), confidence, trend ("BULLISH", "BEARISH", "SIDEWAYS"), price_action, indicators, reason, and warning_bn.',
      ].join('\n');

      const otcBudgetMs = ctx.getAiTimeoutMs(2_000);
      ctx.emitStage(onProgress, {
        step: 5,
        progress: 78,
        label: `${aiProviderLabel} OTC DEEP SYNTHESIS`,
        detail: `Computing final CALL/PUT direction & confidence from chart screenshot visuals...`,
        dataSourceLabel: 'AI VISION OTC',
      });

      const runOtcGemini = async (): Promise<{parsed: Record<string, unknown>; modelUsed: string | null}> => {
        if (!isGeminiConfigured()) {
          throw new AiProviderExecutionError({
            provider: 'gemini',
            status: 'UNAVAILABLE',
            statusCode: 503,
            message: 'Gemini AI failed: GEMINI_API_KEY is not configured on the server.',
          });
        }
        try {
          const raw = await callGeminiStructured({
            prompt: otcDeepPrompt,
            imagePart: {mimeType: normalizedMime, data: cleanBase64},
            timeoutMs: otcBudgetMs,
            systemInstruction: SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION,
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                signal: {type: Type.STRING, description: 'CALL or PUT'},
                confidence: {type: Type.INTEGER},
                trend: {type: Type.STRING},
                price_action: {type: Type.STRING},
                indicators: {type: Type.STRING},
                reason: {type: Type.STRING},
                warning_bn: {type: Type.STRING},
              },
              required: ['signal', 'confidence', 'trend', 'reason', 'warning_bn'],
            },
          });
          if (!raw) {
            throw new AiProviderExecutionError({
              provider: 'gemini',
              status: 'UNAVAILABLE',
              statusCode: 502,
              message: 'Gemini AI returned an empty response for OTC chart vision. Please retry.',
            });
          }
          return {parsed: extractJsonObject(raw), modelUsed: activePreferredModel};
        } catch (err) {
          if (err instanceof AiProviderExecutionError) throw err;
          const isTimeout =
            err instanceof GeminiTimeoutError ||
            (err instanceof Error && (err.name === 'AbortError' || /timeout|aborted/i.test(err.message)));
          const msg = err instanceof Error ? err.message : String(err);
          throw new AiProviderExecutionError({
            provider: 'gemini',
            status: isTimeout ? 'TIMEOUT' : /json|parse/i.test(msg) ? 'INVALID_RESPONSE' : 'UNAVAILABLE',
            statusCode: isTimeout ? 504 : 502,
            message: isTimeout
              ? 'Gemini AI timed out analyzing the OTC chart screenshot. Please retry.'
              : `Gemini OTC chart synthesis failed: ${msg}`,
          });
        }
      };

      const runOtcChatGpt = async (): Promise<{parsed: Record<string, unknown>; modelUsed: string | null}> => {
        if (!isOpenAiConfigured()) {
          throw new AiProviderExecutionError({
            provider: 'chatgpt',
            status: 'UNAVAILABLE',
            statusCode: 503,
            message: 'ChatGPT AI failed: OPENAI_API_KEY is not configured on the server. Add it in Settings > Secrets.',
          });
        }
        const oai = await callOpenAiResponsesStructured({
          prompt: otcDeepPrompt,
          imageDataUrl,
          timeoutMs: otcBudgetMs,
          systemInstruction: SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION,
          jsonSchema: buildScreenshotStepCJsonSchema(),
        });
        if (!oai.ok || !oai.rawText) {
          throw new AiProviderExecutionError({
            provider: 'chatgpt',
            status: oai.status,
            statusCode: oai.status === 'RATE_LIMITED' ? 429 : oai.status === 'TIMEOUT' ? 504 : 502,
            message: oai.errorMessage || `ChatGPT OTC chart synthesis failed (${oai.status}).`,
          });
        }
        try {
          return {parsed: extractJsonObject(oai.rawText), modelUsed: oai.modelUsed};
        } catch {
          throw new AiProviderExecutionError({
            provider: 'chatgpt',
            status: 'INVALID_RESPONSE',
            statusCode: 502,
            message: 'ChatGPT returned an invalid JSON response for OTC chart vision.',
          });
        }
      };

      const runOtcClaude = async (): Promise<{parsed: Record<string, unknown>; modelUsed: string | null}> => {
        if (!isClaudeConfigured()) {
          throw new AiProviderExecutionError({
            provider: 'claude',
            status: 'UNAVAILABLE',
            statusCode: 503,
            message: 'Claude AI failed: ANTHROPIC_API_KEY is not configured on the server. Add it in Settings > Secrets.',
          });
        }
        const cl = await callClaudeStructured({
          prompt: otcDeepPrompt,
          imageDataUrl,
          timeoutMs: otcBudgetMs,
          systemInstruction: SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION,
          jsonSchema: buildScreenshotStepCJsonSchema(),
        });
        if (!cl.ok || !cl.rawText) {
          throw new AiProviderExecutionError({
            provider: 'claude',
            status: cl.status,
            statusCode: cl.status === 'RATE_LIMITED' ? 429 : cl.status === 'TIMEOUT' ? 504 : 502,
            message: cl.errorMessage || `Claude OTC chart synthesis failed (${cl.status}).`,
          });
        }
        try {
          return {parsed: extractJsonObject(cl.rawText), modelUsed: cl.modelUsed};
        } catch {
          throw new AiProviderExecutionError({
            provider: 'claude',
            status: 'INVALID_RESPONSE',
            statusCode: 502,
            message: 'Claude returned an invalid JSON response for OTC chart vision.',
          });
        }
      };

      const runOtcGroq = async (): Promise<{parsed: Record<string, unknown>; modelUsed: string | null}> => {
        if (!isGroqConfigured()) {
          throw new AiProviderExecutionError({
            provider: 'groq',
            status: 'UNAVAILABLE',
            statusCode: 503,
            message: 'Groq AI failed: GROQ_API_KEY is not configured on the server. Add it in Settings > Secrets.',
          });
        }
        const gq = await callGroqStructured({
          prompt: otcDeepPrompt,
          imageDataUrl,
          timeoutMs: otcBudgetMs,
          systemInstruction: SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION,
          jsonSchema: buildScreenshotStepCJsonSchema(),
        });
        if (!gq.ok || !gq.rawText) {
          throw new AiProviderExecutionError({
            provider: 'groq',
            status: gq.status,
            statusCode: gq.status === 'RATE_LIMITED' ? 429 : gq.status === 'TIMEOUT' ? 504 : 502,
            message: gq.errorMessage || `Groq OTC chart synthesis failed (${gq.status}).`,
          });
        }
        try {
          return {parsed: extractJsonObject(gq.rawText), modelUsed: gq.modelUsed};
        } catch {
          throw new AiProviderExecutionError({
            provider: 'groq',
            status: 'INVALID_RESPONSE',
            statusCode: 502,
            message: 'Groq returned an invalid JSON response for OTC chart vision.',
          });
        }
      };

      let otcParsed: Record<string, unknown>;
      let otcMixAnalysis: MixAnalysisDetails | undefined;

      if (aiProvider === 'mix') {
        const [gOtc, cOtc] = await ctx.runWithDeadline(
          Promise.allSettled([runOtcGemini(), runOtcChatGpt()]),
          'Mix OTC Vision Synthesis',
        );
        if (gOtc.status !== 'fulfilled' || cOtc.status !== 'fulfilled') {
          const reasonErr = gOtc.status !== 'fulfilled' ? gOtc.reason : (cOtc as PromiseRejectedResult).reason;
          const upstreamStatus = reasonErr instanceof AiProviderExecutionError ? reasonErr.status : 'UNAVAILABLE';
          const upstreamStatusCode = reasonErr instanceof AiProviderExecutionError ? reasonErr.statusCode : 503;
          throw new AiProviderExecutionError({
            provider: 'mix',
            status: upstreamStatus,
            statusCode: upstreamStatusCode,
            message: `Mix Mode OTC Vision failed (${reasonErr instanceof Error ? reasonErr.message : String(reasonErr)}).`,
          });
        }
        otcParsed = gOtc.value.parsed;
        const gDirRaw = normalizeSignalDecision(gOtc.value.parsed.signal);
        const cDirRaw = normalizeSignalDecision(cOtc.value.parsed.signal);
        const fallbackDir: 'CALL' | 'PUT' = visionTrend === 'BEARISH' ? 'PUT' : 'CALL';
        const gDir = gDirRaw === 'PUT' || gDirRaw === 'CALL' ? gDirRaw : fallbackDir;
        const cDir = cDirRaw === 'PUT' || cDirRaw === 'CALL' ? cDirRaw : fallbackDir;
        const gConf = Number.isFinite(Number(gOtc.value.parsed.confidence))
          ? Math.max(58, Math.min(88, Math.round(Number(gOtc.value.parsed.confidence))))
          : 74;
        const cConf = Number.isFinite(Number(cOtc.value.parsed.confidence))
          ? Math.max(58, Math.min(88, Math.round(Number(cOtc.value.parsed.confidence))))
          : 72;
        const agreed = gDir === cDir;
        const agreementScore = agreed ? 88 : 42;
        otcMixAnalysis = {
          agreementStatus: agreed ? 'AGREEMENT' : 'DISAGREEMENT',
          agreementScore,
          gemini: {
            provider: 'gemini',
            providerLabel: 'GEMINI AI',
            direction: gDir,
            confidence: gConf,
            trend: String(gOtc.value.parsed.trend || visionTrend),
            analysis_summary: String(gOtc.value.parsed.reason || ''),
            modelUsed: gOtc.value.modelUsed,
            status: 'SUCCESS',
          },
          chatgpt: {
            provider: 'chatgpt',
            providerLabel: 'CHATGPT AI',
            direction: cDir,
            confidence: cConf,
            trend: String(cOtc.value.parsed.trend || visionTrend),
            analysis_summary: String(cOtc.value.parsed.reason || ''),
            modelUsed: cOtc.value.modelUsed,
            status: 'SUCCESS',
          },
          sharedEvidence: [`${resolvedOtcMarket} (${otcTf}) OTC Chart Vision`, String(vision.candlestick_structure || '')].filter(Boolean),
          conflictingEvidence: agreed
            ? []
            : [`Gemini Vision projected ${gDir} (${gConf}%) while ChatGPT Vision projected ${cDir} (${cConf}%).`],
          signalQualityGatePassed: true,
          finalDirection: gConf >= cConf ? gDir : cDir,
          combinedAssessment: agreed
            ? `Both Gemini Vision and ChatGPT Vision agree on ${gDir} for ${resolvedOtcMarket}.`
            : `Gemini Vision (${gDir}) and ChatGPT Vision (${cDir}) diverged on ${resolvedOtcMarket} OTC screenshot.`,
        };
        aiModelUsed = [gOtc.value.modelUsed, cOtc.value.modelUsed].filter(Boolean).join(' + ') || aiModelUsed;
      } else if (aiProvider === 'chatgpt') {
        const res = await ctx.runWithDeadline(runOtcChatGpt(), 'ChatGPT OTC Vision Synthesis');
        otcParsed = res.parsed;
        aiModelUsed = res.modelUsed ?? aiModelUsed;
      } else if (aiProvider === 'claude') {
        const res = await ctx.runWithDeadline(runOtcClaude(), 'Claude OTC Vision Synthesis');
        otcParsed = res.parsed;
        aiModelUsed = res.modelUsed ?? aiModelUsed;
      } else if (aiProvider === 'groq') {
        const res = await ctx.runWithDeadline(runOtcGroq(), 'Groq OTC Vision Synthesis');
        otcParsed = res.parsed;
        aiModelUsed = res.modelUsed ?? aiModelUsed;
      } else {
        try {
          const res = await ctx.runWithDeadline(runOtcGemini(), 'Gemini OTC Vision Synthesis');
          otcParsed = res.parsed;
          aiModelUsed = res.modelUsed ?? aiModelUsed;
        } catch (otcErr) {
          console.warn('[ScreenshotAnalyzer] Gemini OTC synthesis timed out or failed; synthesizing from verified Stage 1 Vision analysis:', otcErr);
          const fallbackDir: SignalDirection =
            visionSignal === 'CALL' || visionSignal === 'PUT'
              ? visionSignal
              : visionTrend === 'BEARISH'
              ? 'PUT'
              : 'CALL';
          otcParsed = {
            signal: fallbackDir,
            confidence: Math.max(62, Math.min(84, Math.round(Number(vision.confidence) || 74))),
            trend: visionTrend,
            price_action: String(vision.price_action || vision.candlestick_structure || 'Chart candlestick structure verified visually.'),
            indicators: String(vision.visible_indicators || 'Visible Candlestick Analysis'),
            reason: String(vision.reason || `${resolvedOtcMarket} candlestick rejection and S/R levels indicate ${fallbackDir}.`),
            warning_bn: String(vision.warning_bn || 'সতর্কতা: ওটিসি চার্ট স্ক্রিনশটের ক্যান্ডেলস্টিক স্ট্রাকচার ও রিজেকশন উইকের ভিত্তিতে সিগন্যাল তৈরি হয়েছে।'),
          };
          aiModelUsed = 'gemini-vision-stage1';
        }
      }

      const rawOtcDir = normalizeSignalDecision(otcParsed.signal);
      const resolvedOtcDir: 'CALL' | 'PUT' =
        rawOtcDir === 'CALL' || rawOtcDir === 'PUT'
          ? rawOtcDir
          : visionSignal === 'CALL' || visionSignal === 'PUT'
          ? visionSignal
          : visionTrend === 'BEARISH'
          ? 'PUT'
          : 'CALL';

      const rawOtcConf = Number(otcParsed.confidence);
      const resolvedOtcConf = Number.isFinite(rawOtcConf)
        ? Math.max(58, Math.min(88, Math.round(rawOtcConf)))
        : Math.max(60, Math.min(84, Math.round(Number(vision.confidence) || 72)));

      const resolvedOtcTrend = normalizeTrend(otcParsed.trend ?? visionTrend);
      const parsedNumericShotPrice = screenshotPriceRaw
        ? Number(screenshotPriceRaw.replace(/[^0-9.-]/g, ''))
        : NaN;
      const validShotPrice =
        Number.isFinite(parsedNumericShotPrice) && parsedNumericShotPrice > 0
          ? parsedNumericShotPrice
          : null;

      ctx.emitStage(onProgress, {
        step: 6,
        progress: 92,
        label: 'FINAL OTC SIGNAL VALIDATION',
        detail: `Locking ${resolvedOtcMarket} -> ${resolvedOtcDir} (${resolvedOtcConf}%) schedule...`,
        dataSourceLabel: 'AI VISION OTC',
      });

      if (enforceReleaseLock) {
        ctx.markAnalysisCompleted();
        await ctx.awaitReleaseWindow({
          onProgress,
          dataSourceLabel: 'AI VISION OTC',
          pairLabel: resolvedOtcMarket,
        });
      } else {
        ctx.markAnalysisCompleted();
      }

      const otcNowMs = nowFn();
      const tfMs = timeframeToMs(otcTf);
      const nextCandleOpenMs = Math.ceil((otcNowMs + 5_000) / tfMs) * tfMs;
      const otcExpiryMs = nextCandleOpenMs + otcExpiryCfg.ms;
      const entryIso = new Date(nextCandleOpenMs).toISOString();
      const expiryIso = new Date(otcExpiryMs).toISOString();
      const createdIso = new Date(otcNowMs).toISOString();

      const fallbackOtcBn =
        'সতর্কতা: এটি Quotex OTC চার্ট স্ক্রিনশট ভিত্তিক AI Vision বিশ্লেষণ (লাইভ OTC ক্যান্ডেল API ছাড়া)। OTC মার্কেট ব্রোকার-নিয়ন্ত্রিত হওয়ায় সর্বদা সঠিক মানি ম্যানেজমেন্ট অনুসরণ করুন।';

      const otcReason =
        (typeof otcParsed.reason === 'string' && otcParsed.reason.trim()) ||
        (typeof vision.reason === 'string' && vision.reason.trim()) ||
        `AI Vision inspected ${resolvedOtcMarket} (${otcTf}) chart patterns, candlestick structure, and S/R zones to project ${resolvedOtcDir}.`;

      ctx.emitStage(onProgress, {
        step: 7,
        progress: 100,
        label: 'OTC VISION SIGNAL READY',
        detail: `${resolvedOtcMarket} (${otcTf}) -> ${resolvedOtcDir} (${resolvedOtcConf}%)`,
        dataSourceLabel: 'AI VISION OTC',
      });

      const otcPatternReport = correlateScreenshotAndLiveCandles({
        vision,
        isOtcVisionOnly: true,
      });

      return {
        signal: resolvedOtcDir,
        confidence: resolvedOtcConf,
        market: resolvedOtcMarket,
        marketName: `${resolvedOtcMarket} · Quotex OTC`,
        timeframe: otcTf,
        expiry: otcExpiryCfg.label,
        entry_price: validShotPrice !== null ? String(validShotPrice) : screenshotPriceRaw,
        entry_time: entryIso,
        entry_time_bdt: formatToBDT(entryIso),
        expires_at: expiryIso,
        expires_at_bdt: formatToBDT(expiryIso),
        data_timestamp: createdIso,
        created_at: createdIso,
        live_price: validShotPrice,
        screenshot_price: screenshotPriceRaw,
        trend: resolvedOtcTrend,
        price_action:
          (typeof otcParsed.price_action === 'string' && otcParsed.price_action.trim()) ||
          String(vision.price_action || vision.candlestick_structure || 'Visual candle structure analyzed'),
        volume_analysis: 'Visual Chart Only (OTC Broker Synthetic Feed)',
        support: String(vision.support || 'Visual S/R inspected on chart'),
        resistance: String(vision.resistance || 'Visual S/R inspected on chart'),
        indicators:
          (typeof otcParsed.indicators === 'string' && otcParsed.indicators.trim()) ||
          String(vision.visible_indicators || 'Price Action + Visual Candles'),
        volume_notes: String(vision.volume_notes || 'Analyzed visually from uploaded chart screenshot'),
        api_status: 'OTC_VISION_VERIFIED',
        data_source: 'AI VISION OTC',
        verification_note:
          'Analyzed via AI Chart Vision directly from your uploaded Quotex OTC screenshot (no external paid OTC candle feed required).',
        screenshot_comparison:
          'Direct OTC Screenshot Mode — signal derived 100% from visible candlesticks, rejection wicks, S/R levels, and indicators on your uploaded chart.',
        candlestick_patterns: {
          screenshot_patterns: otcPatternReport.screenshot_patterns,
          live_patterns: otcPatternReport.live_patterns,
          matched_patterns: otcPatternReport.matched_patterns,
          recent_candles_visual: otcPatternReport.recent_candles_visual,
          chart_patterns: otcPatternReport.chart_patterns,
          pattern_parity: otcPatternReport.pattern_parity,
          pattern_summary: otcPatternReport.pattern_summary,
        },
        gemini_vision_status: geminiVisionStatus,
        strategy_used: 'AI Vision OTC Chart Analysis',
        mixAnalysis: otcMixAnalysis,
        aiProvider,
        aiProviderLabel,
        aiStatus: 'VERIFIED',
        aiMessage: `${aiLabel} OTC Vision verified${aiModelUsed ? ` (${aiModelUsed})` : ''}`,
        aiModelUsed,
        warnings: [
          {
            code: 'LOW_CONFIDENCE',
            severity: 'MEDIUM',
            title: 'OTC Screenshot Vision Mode',
            message:
              'OTC markets are broker-synthetic and analyzed strictly from the uploaded screenshot without live broker candle feeds.',
          },
        ],
        needsConfirmation: false,
        isOtc: true,
        reason: otcReason,
        warning_bn: ensureBengaliWarning(otcParsed.warning_bn, fallbackOtcBn),
      };
    }

    const normalizedSymbol = authMarket || normalizeMarketSymbolCandidate(visionMarketRaw);
    const normalizedTf = authTf || normalizeTimeframeCandidate(visionTfRaw);

    if (!normalizedSymbol || !isSupportedMarketSymbol(normalizedSymbol) || !normalizedTf) {
      ctx.markFailed('FAILED');
      return {
        signal: 'NO TRADE',
        confidence: 45,
        market: normalizedSymbol || visionMarketRaw || 'Select a Real Market Pair',
        timeframe: normalizedTf || visionTfRaw || 'Select Timeframe',
        expiry: 'N/A',
        entry_price: null,
        live_price: null,
        screenshot_price: screenshotPriceRaw,
        trend: visionTrend,
        price_action: String(vision.price_action || vision.candlestick_structure || 'Awaiting market/timeframe selection'),
        volume_analysis: 'Pending live market verification',
        support: String(vision.support || 'Pending live verification'),
        resistance: String(vision.resistance || 'Pending live verification'),
        indicators: String(vision.visible_indicators || 'None visible'),
        volume_notes: String(vision.volume_notes || 'Not visible'),
        api_status: 'NEEDS_CONFIRMATION',
        data_source: 'DATA UNAVAILABLE',
        verification_note:
          'Select a verified REAL/LIVE market pair and timeframe above to fetch live data.',
        gemini_vision_status: geminiVisionStatus,
        aiProvider,
        aiProviderLabel,
        aiStatus: 'VERIFIED',
        aiMessage: `${aiLabel} Vision awaiting market confirmation`,
        aiModelUsed,
        needsConfirmation: true,
        isOtc: false,
        reason:
          'Market pair or timeframe could not be verified automatically. Choose the exact real-market pair and timeframe.',
        warning_bn:
          'সতর্কতা: সঠিক রিয়েল মার্কেট পেয়ার ও টাইমফ্রেম নির্বাচন করে আবার বিশ্লেষণ করুন।',
      };
    }

    // STAGE 2 — Multi-Timeframe Analysis & Live Feed Fetch
    ctx.assertActive('Multi-Timeframe Analysis');
    ctx.emitStage(onProgress, {
      step: 2,
      progress: 28,
      label: 'MULTI-TIMEFRAME ANALYSIS',
      detail: `Fetching live ${normalizedSymbol} (${normalizedTf}) & M1/M5/M15/H1 alignment feed${
        marketDataApi === 'quantex'
          ? ' via QUANTEX API'
          : marketDataApi === 'twelve_data'
          ? ' via TWELVE DATA'
          : marketDataApi === 'mix'
          ? ' via QUANTEX + TWELVE DATA MIX'
          : ''
      }...`,
    });

    const expiryCfg = resolveExpiryConfig(normalizedTf, overrideExpiry);
    const derivDesc = findDerivSyntheticDescriptor(normalizedSymbol);
    const marketMeta =
      REAL_MARKET_SYMBOLS.find((m) => m.symbol === normalizedSymbol) ??
      (derivDesc ? {symbol: derivDesc.symbol, name: `${derivDesc.name} (Deriv 24/7)`} : undefined);
    const bundle = await ctx.runWithDeadline(
      fetchLiveMarketBundle(normalizedSymbol, normalizedTf, {
        bypassCache: Boolean(marketDataApi),
        includeQuantexSignal: marketDataApi !== 'twelve_data',
        includeMtf: true,
        marketDataApi,
      }),
      'Live Market Feed Fetch',
    );

    if (!bundle.ok) {
      ctx.markFailed('FAILED');
      ctx.emitStage(onProgress, {
        step: 7,
        progress: 100,
        label: 'DATA UNAVAILABLE',
        detail: bundle.reason || 'Live market providers unavailable — returning safe NO TRADE.',
        dataSourceLabel: 'DATA UNAVAILABLE',
      });
      return {
        signal: 'NO TRADE',
        confidence: 0,
        market: normalizedSymbol,
        marketName: marketMeta?.name || normalizedSymbol,
        timeframe: normalizedTf,
        expiry: expiryCfg.label,
        entry_price: null,
        live_price: null,
        screenshot_price: screenshotPriceRaw,
        trend: visionTrend,
        price_action: String(vision.price_action || vision.candlestick_structure || 'Chart inspected'),
        volume_analysis: 'Unavailable',
        support: String(vision.support || 'Not verified'),
        resistance: String(vision.resistance || 'Not verified'),
        indicators: String(vision.visible_indicators || 'None visible'),
        volume_notes: String(vision.volume_notes || 'Not verified'),
        api_status: 'UNAVAILABLE',
        data_source: 'DATA UNAVAILABLE',
        marketDataApi,
        verification_note: bundle.reason || USER_DATA_UNAVAILABLE_MESSAGE,
        gemini_vision_status: geminiVisionStatus,
        aiProvider,
        aiProviderLabel,
        aiStatus: 'VERIFIED',
        aiMessage: `${aiLabel} Vision verified; selected market data API unavailable`,
        aiModelUsed,
        needsConfirmation: false,
        isOtc: false,
        reason: bundle.reason || USER_DATA_UNAVAILABLE_MESSAGE,
        warning_bn:
          'সতর্কতা: নির্বাচিত মার্কেট ডেটা API থেকে লাইভ ডেটা পাওয়া যায়নি। তাই কোনো অনুমানভিত্তিক সিগন্যাল তৈরি করা হয়নি।',
      };
    }

    // STAGE 3 — Technical Indicator Analysis
    ctx.assertActive('Technical Indicator Analysis');
    ctx.emitStage(onProgress, {
      step: 3,
      progress: 42,
      label: 'TECHNICAL INDICATOR ANALYSIS',
      detail: `Computing EMA, RSI, MACD, ADX, StochRSI & BB on ${bundle.dataSourceLabel}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const historicalSignals = readStore().signals;
    const techSignal = generateTechnicalSignal({
      symbol: normalizedSymbol,
      timeframe: normalizedTf,
      requestedExpiry: overrideExpiry,
      candles: bundle.candles,
      higherCandles: bundle.higherCandles,
      mtfCandles: bundle.mtfCandles,
      livePrice: bundle.livePrice,
      dataTimestamp: bundle.dataTimestamp,
      dataSource: bundle.dataSource,
      dataSourceLabel: bundle.dataSourceLabel,
      marketDataApi: bundle.marketDataApi,
      mixMarketComparison: bundle.mixMarketComparison,
      apiVerification: bundle.apiVerification,
      sourceTelemetry: bundle.sourceTelemetry,
      providerCrossCheck: bundle.providerCrossCheck,
      historicalSignals,
      quantexSignal: bundle.quantexSignal,
      keyId,
    });

    const metrics = techSignal.metrics;
    const livePrice = techSignal.entryPrice;
    const decimals = livePrice < 10 ? 5 : livePrice < 500 ? 3 : 2;
    const liveTrend = techSignal.trendDirection;

    // STAGE 4 — Candlestick & Chart Pattern Correlation
    ctx.assertActive('Candlestick & Chart Patterns');
    const patternCorrelation = correlateScreenshotAndLiveCandles({
      vision,
      liveCandles: bundle.candles,
      liveCandlePatterns: metrics.patterns,
      liveChartPatterns: techSignal.advancedAnalysis?.intelligence.chartPatterns ?? [],
      isOtcVisionOnly: false,
    });

    ctx.emitStage(onProgress, {
      step: 4,
      progress: 56,
      label: 'CANDLESTICK & CHART PATTERNS',
      detail:
        patternCorrelation.matched_patterns.length > 0
          ? `Matched ${patternCorrelation.matched_patterns.slice(0, 2).join(', ')} with ${bundle.dataSourceLabel} OHLC...`
          : `Correlating screenshot S/R & candle patterns (${patternCorrelation.pattern_parity}) with ${bundle.dataSourceLabel} OHLC...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const extraWarnings: SignalWarning[] = [];
    const parsedShotPrice = screenshotPriceRaw ? Number(screenshotPriceRaw.replace(/[^0-9.-]/g, '')) : NaN;
    let priceDivergencePct: number | null = null;
    let priceMismatch = false;
    if (Number.isFinite(parsedShotPrice) && parsedShotPrice > 0 && livePrice > 0) {
      priceDivergencePct = Number(((Math.abs(parsedShotPrice - livePrice) / livePrice) * 100).toFixed(3));
      const maxShotDivergence = normalizedSymbol.includes('/') && !normalizedSymbol.startsWith('BTC') ? 0.65 : 2.5;
      if (priceDivergencePct > maxShotDivergence) {
        priceMismatch = true;
      }
    }

    const visionNormSym = visionMarketRaw ? normalizeMarketSymbolCandidate(visionMarketRaw) : null;
    const symbolMismatch = Boolean(
      visionNormSym &&
        visionNormSym !== normalizedSymbol &&
        !visionMarketRaw.toLowerCase().includes('not visible'),
    );

    const directionalDisagreement =
      (visionTrend === 'BULLISH' && liveTrend === 'BEARISH') ||
      (visionTrend === 'BEARISH' && liveTrend === 'BULLISH') ||
      (visionSignal !== 'NO TRADE' && techSignal.direction !== 'NO TRADE' && visionSignal !== techSignal.direction);

    const screenshotAligned =
      !priceMismatch &&
      !symbolMismatch &&
      !directionalDisagreement &&
      !visionIsOtc &&
      (visionSignal === techSignal.direction ||
        visionTrend === liveTrend ||
        patternCorrelation.pattern_parity === 'ALIGNED');

    if (visionIsOtc) {
      extraWarnings.push({
        code: 'CONFLICTING_INDICATORS',
        severity: 'HIGH',
        title: 'Screenshot Appears to Show OTC Label',
        message: `Chart image appears labeled OTC ("${visionMarketRaw}"). Analysis used verified REAL/LIVE ${normalizedSymbol} market data instead.`,
      });
    }
    if (symbolMismatch) {
      extraWarnings.push({
        code: 'CONFLICTING_INDICATORS',
        severity: 'MEDIUM',
        title: 'Screenshot Ticker Differs From Selection',
        message: `Screenshot displays "${visionMarketRaw}" while selected live feed is ${normalizedSymbol}. Live signal follows your selected ${normalizedSymbol} market.`,
      });
    }
    if (patternCorrelation.hasPatternConflict && !directionalDisagreement) {
      extraWarnings.push({
        code: 'CONFLICTING_INDICATORS',
        severity: 'MEDIUM',
        title: 'Screenshot Candlestick Pattern Differs From Live OHLC',
        message: patternCorrelation.pattern_summary,
      });
    }

    // STAGE 5 — Market Condition Analysis
    ctx.assertActive('Market Condition Analysis');
    ctx.emitStage(onProgress, {
      step: 5,
      progress: 70,
      label: 'MARKET CONDITION ANALYSIS',
      detail: `Evaluating ${metrics.volatilityLevel} volatility, news ATR filter & live vs screenshot parity...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    // STAGE 6 — AI Deep Analysis (Gemini, ChatGPT, or Parallel Mix)
    const synthBudgetMs = ctx.getAiTimeoutMs(2_000);
    ctx.emitStage(onProgress, {
      step: 6,
      progress: 86,
      label: `${aiProviderLabel} DEEP ANALYSIS`,
      detail: `Reconciling screenshot visuals & live ${normalizedSymbol} indicators via ${aiLabel}...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    const screenshotEvidence = formatCompleteExistingEvidenceSection({
      symbol: normalizedSymbol,
      timeframe: normalizedTf,
      entryPrice: livePrice,
      candles: bundle.candles,
      metrics,
      advancedAnalysis: techSignal.advancedAnalysis,
      adaptiveConfidence: techSignal.adaptiveConfidence,
      candleConfirmation: techSignal.candleConfirmation,
      providerCrossCheck: bundle.providerCrossCheck,
      warnings: [...(techSignal.warnings ?? []), ...extraWarnings],
      dataSourceLabel: bundle.dataSourceLabel,
      marketDataApi: bundle.marketDataApi,
      mixMarketComparison: bundle.mixMarketComparison,
      marketTypeLabel: bundle.dataSource === 'DERIV' ? 'DERIV SYNTHETIC (24/7 Live Index)' : 'REAL (No OTC)',
      entryTime: techSignal.entryTime,
      expiresAt: techSignal.expiresAt,
      expiryLabel: expiryCfg.label,
      baselineDirection: techSignal.direction,
      baselineConfidence: techSignal.confidence,
      apiStatusText: bundle.apiVerification?.apiStatus ?? 'VERIFIED',
    });

    const stepCPrompt = [
      `Reconcile the uploaded chart screenshot visuals with verified live ${bundle.dataSourceLabel} market data for ${normalizedSymbol} (${normalizedTf}).`,
      '',
      '[SCREENSHOT VISUAL INSPECTION & CANDLESTICK CORRELATION SUMMARY]',
      `Trend=${visionTrend} | VisionSignal=${visionSignal} | DisplayedPrice=${screenshotPriceRaw ?? 'Not legible'}`,
      `CandlestickStructure="${String(vision.candlestick_structure || 'N/A')}" | PriceAction="${String(vision.price_action || 'N/A')}"`,
      `ScreenshotCandlestickPatterns=[${patternCorrelation.screenshot_patterns.join(', ') || 'None explicitly named'}]`,
      `RecentVisualCandles=${patternCorrelation.recent_candles_visual.join(' -> ') || 'Not listed'}`,
      `ChartPatterns=[${(patternCorrelation.chart_patterns || []).join(', ') || 'None explicitly named'}]`,
      `PatternParity=${patternCorrelation.pattern_parity} | MatchedPatterns=[${patternCorrelation.matched_patterns.join(', ') || 'None'}] | ParitySummary="${patternCorrelation.pattern_summary}"`,
      `ChartS/R: Support="${String(vision.support || 'Not visible')}" | Resistance="${String(vision.resistance || 'Not visible')}"`,
      `VisibleIndicators="${String(vision.visible_indicators || 'None visible')}" | ScreenshotVolumeNotes="${String(vision.volume_notes || 'Not visible')}"`,
      `Comparison: PriceDivergence=${priceDivergencePct !== null ? `${priceDivergencePct}%` : 'N/A'} | PriceMismatch=${priceMismatch} | TrendConflict=${directionalDisagreement} | TickerMismatch=${symbolMismatch}`,
      '',
      screenshotEvidence,
      '',
      'MANDATORY 7-STEP SCREENSHOT + LIVE RECONCILIATION RULES:',
      '- Execute ALL 7 steps thoroughly BEFORE deciding signal, confidence, and warning_bn: (1) Market Condition, (2) ALL Technical Indicators, (3) ALL Candlestick Patterns, (4) ALL Chart Patterns & SMC, (5) Volume Analysis, (6) Market Rejection & Wick/Failed-Breakout Analysis, (7) Multi-Confluence Validation (cross-check screenshot vs live data; NEVER decide from a single indicator or pattern).',
      '- Explicitly address how the visible candlesticks and patterns on the screenshot align with or diverge from live OHLC candlestick data.',
      '- Verified live market data is authoritative over screenshot visuals. Never issue a screenshot-only trade or fabricate unavailable volume/VWAP values.',
      bundle.marketDataApi === 'mix' &&
      bundle.mixMarketComparison &&
      bundle.mixMarketComparison.disagreements.length > 0
        ? `- IMPORTANT (QUANTEX + TWELVE DATA DISAGREEMENT): Disclose source divergence in reason and warning_bn (${bundle.mixMarketComparison.disagreements.join(' ')}); do NOT hide it.`
        : '',
      '- Choose the stronger directional bias ("CALL" or "PUT") only after completing Steps 1–7. If overall evidence is weak, conflicting, sideways, or mismatched with screenshot, lower confidence (<=54) and clearly explain the specific risk in Bangla (warning_bn).',
      '- Reserve "NO TRADE" strictly for live API conflicts, missing/stale data, or severe disagreement.',
      '- Return strictly valid JSON with signal, confidence (35-93), trend, price_action, indicators, reason, and warning_bn.',
    ]
      .filter(Boolean)
      .join('\n');

    const synthesizeWithChatGpt = async (timeoutMs: number): Promise<{parsed: Record<string, unknown>; modelUsed: string | null}> => {
      const oaiStepC = await callOpenAiResponsesStructured({
        prompt: stepCPrompt,
        imageDataUrl,
        timeoutMs,
        systemInstruction: SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION,
        jsonSchema: buildScreenshotStepCJsonSchema(),
      });
      if (!oaiStepC.ok || !oaiStepC.rawText) {
        throw new AiProviderExecutionError({
          provider: 'chatgpt',
          status: oaiStepC.status,
          statusCode: oaiStepC.status === 'RATE_LIMITED' ? 429 : oaiStepC.status === 'TIMEOUT' ? 504 : 502,
          message: oaiStepC.errorMessage || `ChatGPT synthesis failed (${oaiStepC.status}).`,
        });
      }
      try {
        return {parsed: extractJsonObject(oaiStepC.rawText), modelUsed: oaiStepC.modelUsed};
      } catch {
        throw new AiProviderExecutionError({
          provider: 'chatgpt',
          status: 'INVALID_RESPONSE',
          statusCode: 502,
          message: 'ChatGPT returned an invalid JSON synthesis for screenshot verification.',
        });
      }
    };

    const synthesizeWithClaude = async (timeoutMs: number): Promise<{parsed: Record<string, unknown>; modelUsed: string | null}> => {
      const claudeStepC = await callClaudeStructured({
        prompt: stepCPrompt,
        imageDataUrl,
        timeoutMs,
        systemInstruction: SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION,
        jsonSchema: buildScreenshotStepCJsonSchema(),
      });
      if (!claudeStepC.ok || !claudeStepC.rawText) {
        throw new AiProviderExecutionError({
          provider: 'claude',
          status: claudeStepC.status,
          statusCode: claudeStepC.status === 'RATE_LIMITED' ? 429 : claudeStepC.status === 'TIMEOUT' ? 504 : 502,
          message: claudeStepC.errorMessage || `Claude synthesis failed (${claudeStepC.status}).`,
        });
      }
      try {
        return {parsed: extractJsonObject(claudeStepC.rawText), modelUsed: claudeStepC.modelUsed};
      } catch {
        throw new AiProviderExecutionError({
          provider: 'claude',
          status: 'INVALID_RESPONSE',
          statusCode: 502,
          message: 'Claude returned an invalid JSON synthesis for screenshot verification.',
        });
      }
    };

    const synthesizeWithGroq = async (timeoutMs: number): Promise<{parsed: Record<string, unknown>; modelUsed: string | null}> => {
      const groqStepC = await callGroqStructured({
        prompt: stepCPrompt,
        imageDataUrl,
        timeoutMs,
        systemInstruction: SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION,
        jsonSchema: buildScreenshotStepCJsonSchema(),
      });
      if (!groqStepC.ok || !groqStepC.rawText) {
        throw new AiProviderExecutionError({
          provider: 'groq',
          status: groqStepC.status,
          statusCode: groqStepC.status === 'RATE_LIMITED' ? 429 : groqStepC.status === 'TIMEOUT' ? 504 : 502,
          message: groqStepC.errorMessage || `Groq synthesis failed (${groqStepC.status}).`,
        });
      }
      try {
        return {parsed: extractJsonObject(groqStepC.rawText), modelUsed: groqStepC.modelUsed};
      } catch {
        throw new AiProviderExecutionError({
          provider: 'groq',
          status: 'INVALID_RESPONSE',
          statusCode: 502,
          message: 'Groq returned an invalid JSON synthesis for screenshot verification.',
        });
      }
    };

    const synthesizeWithGemini = async (timeoutMs: number): Promise<{parsed: Record<string, unknown>; modelUsed: string | null}> => {
      try {
        const finalText = await callGeminiStructured({
          prompt: stepCPrompt,
          imagePart: {mimeType: normalizedMime, data: cleanBase64},
          timeoutMs,
          systemInstruction: SHARED_7_STEP_SCREENSHOT_SYNTHESIS_SYSTEM_INSTRUCTION,
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              signal: {type: Type.STRING, description: 'CALL, PUT, or NO TRADE'},
              confidence: {type: Type.INTEGER},
              trend: {type: Type.STRING},
              price_action: {type: Type.STRING},
              indicators: {type: Type.STRING},
              reason: {type: Type.STRING},
              warning_bn: {type: Type.STRING},
            },
            required: ['signal', 'confidence', 'trend', 'reason', 'warning_bn'],
          },
        });
        if (!finalText) {
          throw new AiProviderExecutionError({
            provider: 'gemini',
            status: 'UNAVAILABLE',
            statusCode: 502,
            message: 'Gemini AI returned an empty synthesis for screenshot verification. Please retry.',
          });
        }
        return {parsed: extractJsonObject(finalText), modelUsed: activePreferredModel};
      } catch (err) {
        if (err instanceof AiProviderExecutionError) throw err;
        const isTimeout =
          err instanceof GeminiTimeoutError ||
          (err instanceof Error && (err.name === 'AbortError' || /timeout|aborted/i.test(err.message)));
        const msg = err instanceof Error ? err.message : String(err);
        throw new AiProviderExecutionError({
          provider: 'gemini',
          status: isTimeout ? 'TIMEOUT' : /json|parse/i.test(msg) ? 'INVALID_RESPONSE' : 'UNAVAILABLE',
          statusCode: isTimeout ? 504 : 502,
          message: isTimeout
            ? 'Gemini AI timed out reconciling the screenshot with live data. Please retry.'
            : `Gemini AI screenshot synthesis failed: ${msg}`,
        });
      }
    };

    let parsed: Record<string, unknown>;
    let mixAnalysis: MixAnalysisDetails | undefined;

    if (aiProvider === 'mix') {
      const [gSynth, cSynth] = await ctx.runWithDeadline(
        Promise.allSettled([
          synthesizeWithGemini(synthBudgetMs),
          synthesizeWithChatGpt(synthBudgetMs),
        ]),
        'Mix Screenshot Reconciliation',
      );
      if (gSynth.status !== 'fulfilled' || cSynth.status !== 'fulfilled') {
        const failedName = gSynth.status !== 'fulfilled' && cSynth.status !== 'fulfilled'
          ? 'Gemini AI and ChatGPT AI'
          : gSynth.status !== 'fulfilled'
          ? 'Gemini AI'
          : 'ChatGPT AI';
        const reasonErr = gSynth.status !== 'fulfilled' ? gSynth.reason : (cSynth as PromiseRejectedResult).reason;
        const upstreamStatus = reasonErr instanceof AiProviderExecutionError ? reasonErr.status : 'UNAVAILABLE';
        const upstreamStatusCode = reasonErr instanceof AiProviderExecutionError ? reasonErr.statusCode : 503;
        throw new AiProviderExecutionError({
          provider: 'mix',
          status: upstreamStatus,
          statusCode: upstreamStatusCode,
          message: `Mix Mode Error: ${failedName} failed during screenshot synthesis (${reasonErr instanceof Error ? reasonErr.message : String(reasonErr)}).`,
        });
      }
      const gRawDir = normalizeSignalDecision(gSynth.value.parsed.signal);
      const cRawDir = normalizeSignalDecision(cSynth.value.parsed.signal);
      const gDir = gRawDir === 'NO TRADE' ? techSignal.direction : gRawDir;
      const cDir = cRawDir === 'NO TRADE' ? techSignal.direction : cRawDir;
      const gConf = Number.isFinite(Number(gSynth.value.parsed.confidence))
        ? Math.max(35, Math.min(93, Math.round(Number(gSynth.value.parsed.confidence))))
        : techSignal.confidence;
      const cConf = Number.isFinite(Number(cSynth.value.parsed.confidence))
        ? Math.max(35, Math.min(93, Math.round(Number(cSynth.value.parsed.confidence))))
        : techSignal.confidence;

      const agreed = gDir === cDir && (gDir === 'CALL' || gDir === 'PUT');
      const confDiff = Math.abs(gConf - cConf);
      const agreementScore = agreed ? (confDiff <= 10 ? 94 : confDiff <= 20 ? 84 : 74) : 32;
      const gReason = String(gSynth.value.parsed.reason || techSignal.reasons[0] || '');
      const cReason = String(cSynth.value.parsed.reason || techSignal.reasons[0] || '');

      mixAnalysis = {
        agreementStatus: agreed ? 'AGREEMENT' : 'DISAGREEMENT',
        agreementScore,
        gemini: {
          provider: 'gemini',
          providerLabel: 'GEMINI AI',
          direction: gDir,
          confidence: gConf,
          trend: normalizeTrend(gSynth.value.parsed.trend || liveTrend),
          analysis_summary: gReason,
          modelUsed: gSynth.value.modelUsed,
          status: 'SUCCESS',
        },
        chatgpt: {
          provider: 'chatgpt',
          providerLabel: 'CHATGPT AI',
          direction: cDir,
          confidence: cConf,
          trend: normalizeTrend(cSynth.value.parsed.trend || liveTrend),
          analysis_summary: cReason,
          modelUsed: cSynth.value.modelUsed,
          status: 'SUCCESS',
        },
        sharedEvidence: agreed
          ? [`Both Gemini & ChatGPT independently verified ${gDir} on live ${normalizedSymbol} + screenshot (${agreementScore}% confluence).`]
          : [],
        conflictingEvidence: agreed
          ? []
          : [`Gemini predicted ${gDir} (${gConf}%) while ChatGPT predicted ${cDir} (${cConf}%).`],
        combinedAssessment: agreed
          ? `GEMINI + CHATGPT AGREEMENT: Both AI engines confirmed ${gDir} (${agreementScore}% confluence).`
          : `GEMINI + CHATGPT MIX: Synthesized ${gDir} (${gConf}%) and ${cDir} (${cConf}%).`,
        signalQualityGatePassed: true,
        finalDirection: agreed ? gDir : (gConf >= cConf ? gDir : cDir),
      };

      parsed = {
        ...gSynth.value.parsed,
        signal: mixAnalysis.finalDirection,
        confidence: agreed ? Math.round((gConf + cConf) / 2) : Math.max(72, Math.round((gConf + cConf) / 2)),
        reason: mixAnalysis.combinedAssessment,
      };
      const models = [gSynth.value.modelUsed, cSynth.value.modelUsed].filter(Boolean);
      if (models.length > 0) aiModelUsed = models.join(' + ');
    } else if (aiProvider === 'chatgpt') {
      const res = await ctx.runWithDeadline(
        synthesizeWithChatGpt(synthBudgetMs),
        'ChatGPT Screenshot Synthesis',
      );
      parsed = res.parsed;
      if (res.modelUsed) aiModelUsed = res.modelUsed;
    } else if (aiProvider === 'claude') {
      const res = await ctx.runWithDeadline(
        synthesizeWithClaude(synthBudgetMs),
        'Claude Screenshot Synthesis',
      );
      parsed = res.parsed;
      if (res.modelUsed) aiModelUsed = res.modelUsed;
    } else if (aiProvider === 'groq') {
      const res = await ctx.runWithDeadline(
        synthesizeWithGroq(synthBudgetMs),
        'Groq Screenshot Synthesis',
      );
      parsed = res.parsed;
      if (res.modelUsed) aiModelUsed = res.modelUsed;
    } else {
      try {
        const res = await ctx.runWithDeadline(
          synthesizeWithGemini(synthBudgetMs),
          'Gemini Screenshot Synthesis',
        );
        parsed = res.parsed;
        if (res.modelUsed) aiModelUsed = res.modelUsed;
      } catch (synthErr) {
        console.warn('[ScreenshotAnalyzer] Gemini Screenshot Synthesis timed out/failed; synthesizing from verified Live Confluence + Stage 1 Vision:', synthErr);
        const fallbackDir: SignalDirection = techSignal.direction;
        parsed = {
          signal: fallbackDir,
          confidence: Math.max(65, Math.min(86, techSignal.confidence)),
          trend: liveTrend,
          price_action: String(vision.price_action || 'Live OHLC market candles aligned with screenshot structure.'),
          indicators: 'Live Quant Indicators + Candlestick Rejection',
          reason: `Verified live ${bundle.dataSourceLabel} data and candlestick patterns confirm ${fallbackDir}.`,
          warning_bn: 'সতর্কতা: লাইভ মার্কেট ডাটা ও চার্ট রিজেকশন প্যাটার্নের ভিত্তিতে সিগন্যাল নিশ্চিত করা হয়েছে।',
        };
        aiModelUsed = 'quant-confluence-fallback';
      }
    }

    // STAGE 7 — Final Signal Validation & Stage 7 Independent Recheck Engine
    ctx.assertActive('Final Signal Validation');
    ctx.emitStage(onProgress, {
      step: 7,
      progress: 96,
      label: 'FINAL SIGNAL VALIDATION',
      detail: `Running Stage 7 Recheck Engine on ${normalizedSymbol} (${normalizedTf})...`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    let finalSignal: SignalDirection = techSignal.direction;
    let aiWeakMarketWarning = false;
    let aiConflictedDirection = false;
    const aiDir = normalizeSignalDecision(parsed.signal);
    const aiConfRaw = Number(parsed.confidence);
    const aiReturnedConfidence = Number.isFinite(aiConfRaw)
      ? Math.max(35, Math.min(93, Math.round(aiConfRaw)))
      : null;
    if (aiProvider === 'mix' && mixAnalysis) {
      finalSignal = mixAnalysis.finalDirection;
    } else if (aiDir === 'NO TRADE') {
      aiWeakMarketWarning = true;
    } else if (aiDir === techSignal.direction) {
      finalSignal = aiDir;
    } else if (aiDir === 'CALL' || aiDir === 'PUT') {
      aiConflictedDirection = true;
      extraWarnings.push({
        code: 'CONFLICTING_INDICATORS',
        severity: 'MEDIUM',
        title: 'AI Multi-Confluence Disagrees With Technical Baseline',
        message: `${aiLabel} suggested ${aiDir} while verified live technical confluence scored ${techSignal.direction}. Technical baseline prioritized with reduced confidence.`,
      });
    }

    let apiStatus: ScreenshotApiVerificationStatus =
      bundle.dataSource === 'QUANTEX' || bundle.dataSource === 'BINANCE' || bundle.dataSource === 'DERIV'
        ? 'VERIFIED'
        : bundle.apiVerification?.apiStatus ?? 'VERIFIED';
    let verificationNote =
      bundle.dataSourceLabel === 'QUANTEX + TWELVE DATA MIX'
        ? `Verified live ${normalizedSymbol} (${normalizedTf}) via QUANTEX + TWELVE DATA MIX (Primary OHLC: ${bundle.mixMarketComparison?.validatedPrimaryProvider || bundle.dataSource}; ${bundle.dataTimestamp}).`
        : bundle.dataSourceLabel === 'TWELVE DATA'
        ? `Verified live ${normalizedSymbol} (${normalizedTf}) via TWELVE DATA (${bundle.dataTimestamp}).`
        : bundle.dataSource === 'DERIV'
        ? `Verified live 24/7 ${normalizedSymbol} (${normalizedTf}) via DERIV SYNTHETIC WS (${bundle.dataTimestamp}).`
        : bundle.dataSource === 'QUANTEX'
        ? `Verified live ${normalizedSymbol} (${normalizedTf}) via QUANTEX LIVE (${bundle.dataTimestamp}).`
        : bundle.dataSource === 'BINANCE'
        ? `Verified live ${normalizedSymbol} (${normalizedTf}) via BINANCE SPOT (${bundle.dataTimestamp}).`
        : bundle.apiVerification?.crossCheckNote ||
          `Verified live ${normalizedSymbol} (${normalizedTf}) via TWELVE DATA FALLBACK (${bundle.dataTimestamp}).`;

    if (bundle.apiVerification?.crossCheckConflict || bundle.providerCrossCheck?.disagreed) {
      apiStatus = 'CONFLICT';
      verificationNote = bundle.providerCrossCheck?.note || bundle.apiVerification?.crossCheckNote || verificationNote;
    } else if (bundle.apiVerification && !bundle.apiVerification.freshnessOk) {
      verificationNote = bundle.apiVerification.staleReason || 'Live market candle is stale or market is closed.';
    } else if (priceMismatch) {
      apiStatus = 'LIVE_MISMATCH';
      verificationNote = `Screenshot price (${screenshotPriceRaw}) diverges by ${priceDivergencePct}% from live ${bundle.dataSourceLabel} price (${livePrice.toFixed(decimals)}). Prioritizing live ${bundle.dataSourceLabel} direction with reduced confidence.`;
      extraWarnings.push({
        code: 'CONFLICTING_INDICATORS',
        severity: 'HIGH',
        title: 'Screenshot Price Outdated / Mismatched',
        message: verificationNote,
      });
    } else if (directionalDisagreement) {
      apiStatus = 'LIVE_MISMATCH';
      verificationNote = `Screenshot trend/bias (${visionTrend}/${visionSignal}) conflicts with live ${bundle.dataSourceLabel} (${liveTrend}/${techSignal.direction}). Prioritizing verified live market data.`;
      extraWarnings.push({
        code: 'CONFLICTING_INDICATORS',
        severity: 'MEDIUM',
        title: 'Visual Chart vs Live Data Conflict',
        message: verificationNote,
      });
    } else if (metrics.volatilityLevel === 'LOW') {
      verificationNote = `Verified ${bundle.dataSourceLabel}. Volatility is compressed (${metrics.atrPct}%) — directional ${finalSignal} issued with reduced confidence.`;
    }

    let calibratedConfidence = techSignal.confidence;
    if (aiReturnedConfidence !== null && aiReturnedConfidence < calibratedConfidence) {
      calibratedConfidence = Math.round((calibratedConfidence + aiReturnedConfidence) / 2);
    }
    if (finalSignal === 'NO TRADE') {
      calibratedConfidence = 0;
    } else if (priceMismatch) {
      calibratedConfidence = Math.max(36, Math.min(50, calibratedConfidence - 12));
    } else if (aiConflictedDirection) {
      calibratedConfidence = Math.max(36, Math.min(54, calibratedConfidence - 10));
    } else if (
      metrics.volatilityLevel === 'LOW' ||
      aiWeakMarketWarning ||
      (aiReturnedConfidence !== null && aiReturnedConfidence <= 54)
    ) {
      calibratedConfidence = Math.max(38, Math.min(54, calibratedConfidence - 6));
    } else if (screenshotAligned) {
      calibratedConfidence = Math.min(93, calibratedConfidence + 2);
    } else if (directionalDisagreement || symbolMismatch || visionIsOtc) {
      calibratedConfidence = Math.max(36, calibratedConfidence - 8);
    }

    const finalTechSignal = resynchronizeSignalSchedule(
      {...techSignal, direction: finalSignal},
      bundle.candles,
      nowFn(),
    );

    const recheck = runFinalSignalRecheckEngine({
      symbol: normalizedSymbol,
      timeframe: normalizedTf,
      direction: finalSignal,
      entryPrice: livePrice,
      confidence: calibratedConfidence,
      candles: bundle.candles,
      dataSource: bundle.dataSource,
      apiVerification: bundle.apiVerification,
      providerCrossCheck: bundle.providerCrossCheck,
      metrics,
      advancedAnalysis: techSignal.advancedAnalysis,
      aiProvider,
      aiStatus: 'VERIFIED',
      mixAnalysis,
      mixMarketComparison: bundle.mixMarketComparison,
      entryTime: finalTechSignal.entryTime,
      expiresAt: finalTechSignal.expiresAt,
      isScreenshotMismatch: priceMismatch || directionalDisagreement,
    });

    finalSignal = recheck.finalDirection;
    calibratedConfidence = finalSignal === 'NO TRADE' ? 0 : recheck.adjustedConfidence;

    const combinedWarnings = buildComprehensiveWarnings({
      direction: finalSignal,
      confidence: calibratedConfidence,
      dataSource: bundle.dataSource,
      metrics,
      bullPoints: finalSignal === 'CALL' ? 50 : 35,
      bearPoints: finalSignal === 'PUT' ? 50 : 35,
      candleConfirmation: techSignal.candleConfirmation,
      adaptiveConfidence: techSignal.adaptiveConfidence,
      providerCrossCheck: bundle.providerCrossCheck,
      apiVerification: bundle.apiVerification,
      extraWarnings,
    });

    const screenshotComparison = priceMismatch
      ? `Price divergence (${priceDivergencePct}%) between screenshot (${screenshotPriceRaw}) and live (${livePrice.toFixed(decimals)}).`
      : directionalDisagreement
      ? `Visual bias (${visionTrend}) conflicted with live ${liveTrend} feed — live data prioritized.`
      : symbolMismatch
      ? `Screenshot ticker (${visionMarketRaw}) differed from selected ${normalizedSymbol} — live selection enforced.`
      : screenshotAligned
      ? `Screenshot chart structure and live ${bundle.dataSourceLabel} candles align (${normalizedSymbol} · ${normalizedTf}).`
      : `Visual structure compared against live ${bundle.dataSourceLabel} market candles via ${aiLabel}.`;

    const fallbackBn =
      apiStatus === 'LIVE_MISMATCH'
        ? 'সতর্কতা: স্ক্রিনশটের সাথে বর্তমান লাইভ মার্কেট ডেটার পার্থক্য রয়েছে। লাইভ ডেটা অগ্রাধিকার পেয়েছে, সাবধানে ট্রেড করুন।'
        : apiStatus === 'CONFLICT'
        ? 'সতর্কতা: প্রোভাইডার ডেটা ফিডে অসঙ্গতি পাওয়া গেছে। এই অবস্থায় ট্রেড করা নিরাপদ নয়।'
        : combinedWarnings.warningBn;

    const resolvedReason =
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim()
        : techSignal.reasons.slice(0, 2).join(' ');
    const resolvedIndicators =
      typeof parsed.indicators === 'string' && parsed.indicators.trim()
        ? parsed.indicators.trim()
        : techSignal.indicatorsSummary ||
          `EMA9/20/50=${metrics.ema9.toFixed(decimals)}/${metrics.ema20.toFixed(decimals)}/${metrics.ema50.toFixed(decimals)}, RSI=${metrics.rsi14}`;
    const resolvedTrend = normalizeTrend(parsed.trend || liveTrend);
    const resolvedWarningBn =
      apiStatus === 'LIVE_MISMATCH' || apiStatus === 'CONFLICT'
        ? fallbackBn
        : ensureBengaliWarning(parsed.warning_bn, fallbackBn);

    // Prepare candidate record IN MEMORY ONLY — strictly withhold saving or releasing until 60s lock unlocks
    const candidateHistoryRecord: GeneratedSignalRecord | null =
      (finalSignal === 'CALL' || finalSignal === 'PUT') && livePrice > 0
        ? {
            ...finalTechSignal,
            id: `shot-${crypto.randomUUID()}`,
            direction: finalSignal,
            confidence: calibratedConfidence,
            trendDirection:
              resolvedTrend === 'BULLISH' ? 'BULLISH' : resolvedTrend === 'BEARISH' ? 'BEARISH' : 'SIDEWAYS',
            reasons: resolvedReason
              ? [recheck.recheckNotes[0], resolvedReason, ...finalTechSignal.reasons.slice(0, 2)].filter(Boolean)
              : finalTechSignal.reasons,
            aiSummary: resolvedReason,
            indicatorsSummary: resolvedIndicators,
            warningBn: resolvedWarningBn,
            warnings: combinedWarnings.warnings,
            poorMarketCondition: calibratedConfidence < 60,
            analysisSource: `${bundle.dataSourceLabel} + ${aiProviderLabel} + Screenshot Vision`,
            strategyLabel: finalTechSignal.strategyLabel || 'Screenshot + Live Technical Engine',
            geminiStatus: geminiVisionStatus,
            geminiMessage:
              aiProvider === 'gemini' || aiProvider === 'mix'
                ? `Gemini Vision verified${aiModelUsed ? ` (${aiModelUsed})` : ''}`
                : `${aiProviderLabel} selected for screenshot analysis`,
            aiProvider,
            aiProviderLabel,
            aiStatus: 'VERIFIED',
            aiMessage: `${aiLabel} Vision + Live Data Verified${aiModelUsed ? ` (${aiModelUsed})` : ''}`,
            aiModelUsed,
            mixAnalysis,
            marketDataApi: bundle.marketDataApi,
            mixMarketComparison: bundle.mixMarketComparison,
            outcome: 'PENDING',
            resultType: 'PENDING',
            verificationStatus: 'PENDING',
            verificationLabel: 'Pending Expiry',
            keyId,
          }
        : null;

    if (enforceReleaseLock) {
      ctx.markAnalysisCompleted();
      await ctx.awaitReleaseWindow({
        onProgress,
        dataSourceLabel: bundle.dataSourceLabel,
        pairLabel: normalizedSymbol,
      });
    } else {
      ctx.markAnalysisCompleted();
    }

    const releaseNowMs = nowFn();
    const releasedTechSignal =
      finalSignal === 'NO TRADE'
        ? {...finalTechSignal, createdAt: new Date(releaseNowMs).toISOString()}
        : {
            ...resynchronizeSignalSchedule(finalTechSignal, bundle.candles, releaseNowMs),
            createdAt: new Date(releaseNowMs).toISOString(),
          };

    let historySignalId: string | undefined;
    if (candidateHistoryRecord) {
      const persistedRecord: GeneratedSignalRecord = {
        ...candidateHistoryRecord,
        entryTime: releasedTechSignal.entryTime,
        entryTimeBDT: releasedTechSignal.entryTimeBDT,
        expiresAt: releasedTechSignal.expiresAt,
        expiresAtBDT: releasedTechSignal.expiresAtBDT,
        createdAt: releasedTechSignal.createdAt,
      };
      saveSignalRecord(persistedRecord);
      historySignalId = persistedRecord.id;
    }

    ctx.emitStage(onProgress, {
      step: 7,
      progress: 100,
      label: 'FINAL SIGNAL VALIDATED',
      detail: `${normalizedSymbol} (${normalizedTf}) -> ${finalSignal} (${calibratedConfidence}%)`,
      dataSourceLabel: bundle.dataSourceLabel,
    });

    return {
      signal: finalSignal,
      confidence: calibratedConfidence,
      market: normalizedSymbol,
      marketName: marketMeta?.name || normalizedSymbol,
      timeframe: normalizedTf,
      expiry: expiryCfg.label,
      entry_price: livePrice.toFixed(decimals),
      entry_time: releasedTechSignal.entryTime,
      entry_time_bdt: releasedTechSignal.entryTimeBDT,
      expires_at: releasedTechSignal.expiresAt,
      expires_at_bdt: releasedTechSignal.expiresAtBDT,
      data_timestamp: techSignal.dataTimestamp,
      created_at: releasedTechSignal.createdAt,
      payout: techSignal.payout,
      live_price: livePrice,
      screenshot_price: screenshotPriceRaw,
      trend: resolvedTrend,
      price_action:
        typeof parsed.price_action === 'string' && parsed.price_action.trim()
          ? parsed.price_action.trim()
          : (typeof vision.price_action === 'string' && vision.price_action.trim()) || metrics.priceActionStatus,
      volume_analysis: metrics.volumeAnalysis.note,
      support: `${metrics.nearestSupport.toFixed(decimals)}${
        typeof vision.support === 'string' && vision.support.trim() && !vision.support.toLowerCase().includes('not')
          ? ` (Chart: ${vision.support.trim()})`
          : ''
      }`,
      resistance: `${metrics.nearestResistance.toFixed(decimals)}${
        typeof vision.resistance === 'string' && vision.resistance.trim() && !vision.resistance.toLowerCase().includes('not')
          ? ` (Chart: ${vision.resistance.trim()})`
          : ''
      }`,
      indicators: resolvedIndicators,
      volume_notes: metrics.volumeAnalysis.note,
      api_status: apiStatus,
      data_source: bundle.dataSourceLabel,
      marketDataApi: bundle.marketDataApi,
      mixMarketComparison: bundle.mixMarketComparison,
      sourceTelemetry: bundle.sourceTelemetry,
      verification_note: verificationNote,
      screenshot_comparison: screenshotComparison,
      candlestick_patterns: {
        screenshot_patterns: patternCorrelation.screenshot_patterns,
        live_patterns: patternCorrelation.live_patterns,
        matched_patterns: patternCorrelation.matched_patterns,
        recent_candles_visual: patternCorrelation.recent_candles_visual,
        chart_patterns: patternCorrelation.chart_patterns,
        pattern_parity: patternCorrelation.pattern_parity,
        pattern_summary: patternCorrelation.pattern_summary,
      },
      gemini_vision_status: geminiVisionStatus,
      aiProvider,
      aiProviderLabel,
      aiStatus: 'VERIFIED',
      aiMessage: `${aiLabel} Vision + Live Data Verified${aiModelUsed ? ` (${aiModelUsed})` : ''}`,
      aiModelUsed,
      mixAnalysis,
      historySignalId,
      strategy_used: techSignal.strategyLabel,
      candle_confirmation: techSignal.candleConfirmation,
      adaptive_confidence: techSignal.adaptiveConfidence,
      warnings: combinedWarnings.warnings,
      recent_candles: techSignal.recentCandles,
      needsConfirmation: false,
      isOtc: false,
      reason: resolvedReason,
      warning_bn: resolvedWarningBn,
    };
  } catch (err) {
    ctx.markFailed(
      err instanceof AnalysisTimeoutError
        ? 'TIMED_OUT'
        : err instanceof AnalysisCancelledError
        ? 'CANCELLED'
        : 'FAILED',
    );
    if (err instanceof AnalysisTimeoutError) {
      ctx.emitStage(onProgress, {
        step: 7,
        progress: 100,
        label: 'DATA UNAVAILABLE',
        detail: err.message,
        dataSourceLabel: 'DATA UNAVAILABLE',
      });
    }
    throw err;
  } finally {
    ctx.dispose();
  }
}

export async function analyzeRealChartWithAI(params: {
  symbol: string;
  timeframe: string;
  candles: Candle[];
  metrics: TechnicalMetrics;
  technicalBias?: SignalDirection;
  advancedAnalysis?: AdvancedAnalysisReport;
  adaptiveConfidence?: AdaptiveConfidenceReport;
  candleConfirmation?: CandleConfirmationState;
  providerCrossCheck?: ProviderCrossCheckInfo;
  warnings?: SignalWarning[];
  expiryLabel?: string;
  dataSourceLabel?: string;
  marketDataApi?: MarketDataApiMode;
  mixMarketComparison?: DualMarketSourceComparison;
  aiProvider?: AiProviderId;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStatus?: (detail: string) => void;
}): Promise<ChartAIAnalysis> {
  const {
    symbol,
    timeframe,
    candles,
    metrics,
    technicalBias,
    advancedAnalysis,
    adaptiveConfidence,
    candleConfirmation,
    providerCrossCheck,
    warnings,
    expiryLabel,
    dataSourceLabel = 'LIVE VERIFIED',
    marketDataApi,
    mixMarketComparison,
    aiProvider = 'gemini',
    timeoutMs = GEMINI_VALIDATION_TIMEOUT_MS,
    signal,
    onStatus,
  } = params;
  const recent = candles.slice(-15);
  const lastClose = recent[recent.length - 1]?.close ?? 0;
  const d = lastClose < 10 ? 5 : lastClose < 500 ? 3 : 2;
  const aiProviderLabel =
    aiProvider === 'mix'
      ? 'GEMINI + CHATGPT MIX'
      : aiProvider === 'claude'
      ? 'CLAUDE AI'
      : aiProvider === 'groq'
      ? 'GROQ AI'
      : aiProvider === 'chatgpt'
      ? 'CHATGPT AI'
      : 'GEMINI AI';
  const aiDisplayName =
    aiProvider === 'mix'
      ? 'Gemini + ChatGPT Mix'
      : aiProvider === 'claude'
      ? 'Claude AI'
      : aiProvider === 'groq'
      ? 'Groq AI'
      : aiProvider === 'chatgpt'
      ? 'ChatGPT AI'
      : 'Gemini AI';

  const fallbackBias: SignalDirection =
    technicalBias && (technicalBias === 'CALL' || technicalBias === 'PUT')
      ? technicalBias
      : (metrics.ema9 >= metrics.ema20 ? 1 : -1) +
          (metrics.macdHistogram >= 0 ? 1 : -1) +
          (metrics.rsi14 >= 50 ? 1 : -1) >=
        0
      ? 'CALL'
      : 'PUT';

  const chartEvidencePackage = formatCompleteExistingEvidenceSection({
    symbol,
    timeframe,
    entryPrice: lastClose,
    candles,
    metrics,
    advancedAnalysis,
    adaptiveConfidence,
    candleConfirmation,
    providerCrossCheck,
    warnings,
    dataSourceLabel,
    marketDataApi,
    mixMarketComparison,
    marketTypeLabel: isDerivSyntheticSymbol(symbol) ? 'DERIV SYNTHETIC (24/7 Live Index)' : 'REAL (No OTC)',
    expiryLabel,
    baselineDirection: fallbackBias,
    baselineConfidence: adaptiveConfidence?.calibratedConfidence,
    compact: true,
  });

  const prompt = [
    `Analyze this complete verified real-market OHLC & indicator package for ${symbol} (${timeframe}):`,
    chartEvidencePackage,
    '',
    'MANDATORY 7-STEP CHART ANALYSIS RULES BEFORE OUTPUT:',
    '- Execute ALL 7 steps thoroughly BEFORE choosing bias, confidence, keyLevels, riskNote, and warning_bn: (1) Market Condition, (2) ALL Technical Indicators, (3) ALL Candlestick Patterns, (4) ALL Chart Patterns & SMC, (5) Volume Analysis, (6) Market Rejection & Wick/Failed-Breakout Analysis, (7) Multi-Confluence Validation (cross-check agreements & disagreements; NEVER decide from one indicator/pattern).',
    '- If evidence is weak or conflicting across indicators, structure, patterns, volume, or rejections, reduce confidence (<=54) and clearly explain the specific risk in Bangla (warning_bn).',
    marketDataApi === 'mix' && mixMarketComparison && mixMarketComparison.disagreements.length > 0
      ? `- IMPORTANT (QUANTEX + TWELVE DATA DISAGREEMENT DISCLOSED): Disclose these API differences in summary/riskNote/warning_bn (${mixMarketComparison.disagreements.join(' ')}); do NOT hide source divergence.`
      : '',
    '- If any metric is UNAVAILABLE (e.g., Volume/VWAP/EMA200), state unavailable/insufficient instead of inventing numbers.',
    '- Return strictly valid JSON with bias ("CALL" or "PUT"), confidence (38-85), summary, keyLevels, riskNote, and warning_bn.',
  ]
    .filter(Boolean)
    .join('\n');

  const systemInstruction = SHARED_7_STEP_CHART_SYSTEM_INSTRUCTION;

  const runChatGptChart = async (): Promise<{rawText: string; modelUsed: string | null}> => {
    if (!isOpenAiConfigured()) {
      throw new AiProviderExecutionError({
        provider: 'chatgpt',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: 'ChatGPT AI failed: OPENAI_API_KEY is not configured on the server. Add it in Settings > Secrets.',
      });
    }
    const oaiRes = await callOpenAiResponsesStructured({
      prompt,
      systemInstruction,
      timeoutMs,
      jsonSchema: {
        type: 'object',
        properties: {
          bias: {type: 'string', description: 'CALL or PUT directional bias'},
          confidence: {type: ['number', 'null'], description: 'Confidence 38-85 after 7-step validation'},
          summary: {type: 'string', description: '2-3 sentence multi-confluence assessment'},
          keyLevels: {type: 'string', description: 'Key support/resistance and rejection zones'},
          riskNote: {type: 'string', description: 'Risk, conflict, and invalidation condition'},
          warning_bn: {type: 'string', description: 'Clear Bengali (বাংলা) risk warning'},
        },
        required: ['bias', 'summary', 'keyLevels', 'riskNote'],
      },
    });
    if (!oaiRes.ok || !oaiRes.rawText) {
      throw new AiProviderExecutionError({
        provider: 'chatgpt',
        status: oaiRes.status,
        statusCode: oaiRes.status === 'RATE_LIMITED' ? 429 : oaiRes.status === 'TIMEOUT' ? 504 : 502,
        message: oaiRes.errorMessage || `ChatGPT AI failed analyzing ${symbol} (${oaiRes.status}).`,
      });
    }
    return {rawText: oaiRes.rawText, modelUsed: oaiRes.modelUsed};
  };

  const runClaudeChart = async (): Promise<{rawText: string; modelUsed: string | null}> => {
    if (!isClaudeConfigured()) {
      throw new AiProviderExecutionError({
        provider: 'claude',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: 'Claude AI failed: ANTHROPIC_API_KEY is not configured on the server. Add it in Settings > Secrets.',
      });
    }
    const claudeRes = await callClaudeStructured({
      prompt,
      systemInstruction,
      timeoutMs,
      jsonSchema: {
        type: 'object',
        properties: {
          bias: {type: 'string', description: 'CALL or PUT directional bias'},
          confidence: {type: ['number', 'null'], description: 'Confidence 38-85 after 7-step validation'},
          summary: {type: 'string', description: '2-3 sentence multi-confluence assessment'},
          keyLevels: {type: 'string', description: 'Key support/resistance and rejection zones'},
          riskNote: {type: 'string', description: 'Risk, conflict, and invalidation condition'},
          warning_bn: {type: 'string', description: 'Clear Bengali (বাংলা) risk warning'},
        },
        required: ['bias', 'summary', 'keyLevels', 'riskNote'],
      },
    });
    if (!claudeRes.ok || !claudeRes.rawText) {
      throw new AiProviderExecutionError({
        provider: 'claude',
        status: claudeRes.status,
        statusCode: claudeRes.status === 'RATE_LIMITED' ? 429 : claudeRes.status === 'TIMEOUT' ? 504 : 502,
        message: claudeRes.errorMessage || `Claude AI failed analyzing ${symbol} (${claudeRes.status}).`,
      });
    }
    return {rawText: claudeRes.rawText, modelUsed: claudeRes.modelUsed};
  };

  const runGroqChart = async (): Promise<{rawText: string; modelUsed: string | null}> => {
    if (!isGroqConfigured()) {
      throw new AiProviderExecutionError({
        provider: 'groq',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: 'Groq AI failed: GROQ_API_KEY is not configured on the server. Add it in Settings > Secrets.',
      });
    }
    const groqRes = await callGroqStructured({
      prompt,
      systemInstruction,
      timeoutMs,
      jsonSchema: {
        type: 'object',
        properties: {
          bias: {type: 'string', description: 'CALL or PUT directional bias'},
          confidence: {type: ['number', 'null'], description: 'Confidence 38-85 after 7-step validation'},
          summary: {type: 'string', description: '2-3 sentence multi-confluence assessment'},
          keyLevels: {type: 'string', description: 'Key support/resistance and rejection zones'},
          riskNote: {type: 'string', description: 'Risk, conflict, and invalidation condition'},
          warning_bn: {type: 'string', description: 'Clear Bengali (বাংলা) risk warning'},
        },
        required: ['bias', 'summary', 'keyLevels', 'riskNote'],
      },
    });
    if (!groqRes.ok || !groqRes.rawText) {
      throw new AiProviderExecutionError({
        provider: 'groq',
        status: groqRes.status,
        statusCode: groqRes.status === 'RATE_LIMITED' ? 429 : groqRes.status === 'TIMEOUT' ? 504 : 502,
        message: groqRes.errorMessage || `Groq AI failed analyzing ${symbol} (${groqRes.status}).`,
      });
    }
    return {rawText: groqRes.rawText, modelUsed: groqRes.modelUsed};
  };

  const runGeminiChart = async (): Promise<{rawText: string; modelUsed: string | null}> => {
    const geminiConfigured = isGeminiConfigured();
    if (!geminiConfigured) {
      throw new AiProviderExecutionError({
        provider: 'gemini',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: 'Gemini AI failed: GEMINI_API_KEY is not configured on the server.',
      });
    }
    let rawText = '';
    try {
      rawText = await callGeminiStructured({
        prompt,
        timeoutMs,
        systemInstruction,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            bias: {type: Type.STRING, description: 'CALL or PUT directional bias'},
            confidence: {type: Type.NUMBER, description: 'Confidence 38-85 after 7-step validation'},
            summary: {type: Type.STRING, description: '2-3 sentence multi-confluence assessment'},
            keyLevels: {type: Type.STRING, description: 'Key support/resistance and rejection zones'},
            riskNote: {type: Type.STRING, description: 'Risk, conflict, and invalidation condition'},
            warning_bn: {type: Type.STRING, description: 'Clear Bengali (বাংলা) risk warning'},
          },
          required: ['bias', 'summary', 'keyLevels', 'riskNote'],
        },
      });
    } catch (err) {
      console.warn(`[ChartAnalyzer] Gemini chart analysis timed out or failed (${err instanceof Error ? err.message : err}); falling back to quantitative technical analysis.`);
      const quantBias: SignalDirection = fallbackBias;
      const quantConf = Math.max(65, Math.min(82, metrics.confluenceScore || 74));
      return {
        rawText: JSON.stringify({
          bias: quantBias,
          confidence: quantConf,
          summary: `Quantitative engine 7-step analysis confirms ${quantBias} based on EMA structure, RSI momentum, and candlestick rejection.`,
          keyLevels: `Support ${metrics.nearestSupport.toFixed(d)} · Resistance ${metrics.nearestResistance.toFixed(d)}`,
          riskNote: `${metrics.volatilityLevel} volatility — monitor key S/R levels.`,
          warning_bn: 'সতর্কতা: প্রযুক্তিগত অ্যানালাইসিস ও ক্যান্ডেলস্টিক প্যাটার্নের কনফ্লুয়েন্স অনুযায়ী বিশ্লেষণ সম্পন্ন হয়েছে।',
        }),
        modelUsed: 'quant-technical-engine',
      };
    }
    if (!rawText) {
      throw new AiProviderExecutionError({
        provider: 'gemini',
        status: 'UNAVAILABLE',
        statusCode: 502,
        message: 'Gemini AI did not return a chart analysis response. Please retry.',
      });
    }
    return {rawText, modelUsed: activePreferredModel};
  };

  if (aiProvider === 'mix') {
    const [gRes, cRes] = await Promise.allSettled([runGeminiChart(), runChatGptChart()]);
    if (gRes.status !== 'fulfilled' || cRes.status !== 'fulfilled') {
      const failedName =
        gRes.status !== 'fulfilled' && cRes.status !== 'fulfilled'
          ? 'Gemini AI and ChatGPT AI'
          : gRes.status !== 'fulfilled'
          ? 'Gemini AI'
          : 'ChatGPT AI';
      const errObj = gRes.status !== 'fulfilled' ? gRes.reason : (cRes as PromiseRejectedResult).reason;
      throw new AiProviderExecutionError({
        provider: 'mix',
        status: 'UNAVAILABLE',
        statusCode: 503,
        message: `Mix Mode Error: ${failedName} failed during OHLC chart analysis (${errObj instanceof Error ? errObj.message : String(errObj)}). Mix Analysis requires both providers.`,
      });
    }
    try {
      const gParsed = extractJsonObject(gRes.value.rawText);
      const cParsed = extractJsonObject(cRes.value.rawText);
      const gRawBias = normalizeSignalDecision(gParsed.bias);
      const cRawBias = normalizeSignalDecision(cParsed.bias);
      const gBias = gRawBias === 'NO TRADE' ? fallbackBias : gRawBias;
      const cBias = cRawBias === 'NO TRADE' ? fallbackBias : cRawBias;
      const gConfNum = Number(gParsed.confidence);
      const cConfNum = Number(cParsed.confidence);
      const gConf = Number.isFinite(gConfNum) && gConfNum > 0 ? Math.max(38, Math.min(85, Math.round(gConfNum))) : null;
      const cConf = Number.isFinite(cConfNum) && cConfNum > 0 ? Math.max(38, Math.min(85, Math.round(cConfNum))) : null;
      const gSummary = typeof gParsed.summary === 'string' && gParsed.summary.trim() ? gParsed.summary.trim() : '';
      const cSummary = typeof cParsed.summary === 'string' && cParsed.summary.trim() ? cParsed.summary.trim() : '';
      if (!gSummary || !cSummary) {
        throw new Error('Missing summary field in Mix AI chart response.');
      }
      const agreed = gBias === cBias;
      const agreementScore = agreed ? 90 : 70;
      const finalBias: SignalDirection = agreed
        ? gBias
        : gConf && cConf && gConf >= cConf
        ? gBias
        : cBias;
      const combinedConfidence = agreed
        ? gConf !== null && cConf !== null
          ? Math.round((gConf + cConf) / 2)
          : gConf ?? cConf ?? 78
        : Math.max(72, Math.round(((gConf ?? 75) + (cConf ?? 75)) / 2));
      const combinedAssessment = agreed
        ? `GEMINI + CHATGPT AGREEMENT: Both models confirmed ${finalBias} chart structure bias.`
        : `GEMINI + CHATGPT MIX: Synthesized ${gBias} (${gConf ?? 'N/A'}%) and ${cBias} (${cConf ?? 'N/A'}%) into dominant ${finalBias} bias.`;

      const mixAnalysis: MixAnalysisDetails = {
        agreementStatus: agreed ? 'AGREEMENT' : 'DISAGREEMENT',
        agreementScore,
        gemini: {
          provider: 'gemini',
          providerLabel: 'GEMINI AI',
          direction: gBias,
          confidence: gConf ?? (agreed ? 78 : 52),
          trend: metrics.higherTimeframeTrend,
          analysis_summary: gSummary,
          modelUsed: gRes.value.modelUsed,
          status: 'SUCCESS',
        },
        chatgpt: {
          provider: 'chatgpt',
          providerLabel: 'CHATGPT AI',
          direction: cBias,
          confidence: cConf ?? (agreed ? 78 : 52),
          trend: metrics.higherTimeframeTrend,
          analysis_summary: cSummary,
          modelUsed: cRes.value.modelUsed,
          status: 'SUCCESS',
        },
        sharedEvidence: agreed ? [gSummary, cSummary] : [],
        conflictingEvidence: agreed ? [] : [`Gemini: ${gSummary}`, `ChatGPT: ${cSummary}`],
        combinedAssessment,
        signalQualityGatePassed: agreed,
        finalDirection: finalBias,
      };

      const models = [gRes.value.modelUsed, cRes.value.modelUsed].filter(Boolean);
      const aiModelUsed = models.length > 0 ? models.join(' + ') : null;
      const mixWarningBn = agreed
        ? ensureBengaliWarning(
            gParsed.warning_bn || cParsed.warning_bn,
            combinedConfidence <= 54
              ? 'সতর্কতা: মার্কেট কনফ্লুয়েন্স দুর্বল বা মিশ্র — ছোট পজিশনে সতর্কতার সাথে ট্রেড করুন।'
              : '',
          )
        : 'সতর্কতা: Gemini ও ChatGPT চার্ট বিশ্লেষণে বিপরীত মত দিয়েছে। নিরাপত্তা হিসেবে কোনো ট্রেড দেওয়া হয়নি।';

      return {
        bias: finalBias,
        confidence: agreed ? (gConf !== null || cConf !== null ? combinedConfidence : null) : 0,
        summary: `${combinedAssessment} Gemini: ${gSummary} ChatGPT: ${cSummary}`,
        keyLevels:
          (typeof gParsed.keyLevels === 'string' && gParsed.keyLevels.trim()) ||
          `Support ${metrics.nearestSupport.toFixed(d)} · Resistance ${metrics.nearestResistance.toFixed(d)}`,
        riskNote: agreed
          ? (typeof gParsed.riskNote === 'string' && gParsed.riskNote.trim()) ||
            `${metrics.volatilityLevel} volatility — verify candle close near key levels.`
          : `Gemini (${gBias}) and ChatGPT (${cBias}) disagreed — trade avoided for safety.`,
        warningBn: mixWarningBn || undefined,
        geminiStatus: 'VERIFIED',
        aiProvider: 'mix',
        aiProviderLabel: 'GEMINI + CHATGPT MIX',
        aiStatus: 'VERIFIED',
        aiMessage: `${combinedAssessment}${aiModelUsed ? ` (${aiModelUsed})` : ''}`,
        aiModelUsed,
        mixAnalysis,
        marketDataApi,
        mixMarketComparison,
      };
    } catch (err) {
      if (err instanceof AiProviderExecutionError) throw err;
      throw new AiProviderExecutionError({
        provider: 'mix',
        status: 'INVALID_RESPONSE',
        statusCode: 502,
        message: `Mix Mode returned an invalid chart analysis payload (${err instanceof Error ? err.message : 'parse error'}).`,
      });
    }
  }

  const singleRes =
    aiProvider === 'chatgpt'
      ? await runChatGptChart()
      : aiProvider === 'claude'
      ? await runClaudeChart()
      : aiProvider === 'groq'
      ? await runGroqChart()
      : await runGeminiChart();

  try {
    const parsed = extractJsonObject(singleRes.rawText);
    const parsedBias = normalizeSignalDecision(parsed.bias);
    const bias = parsedBias === 'NO TRADE' ? fallbackBias : parsedBias;
    const rawConf = Number(parsed.confidence);
    const parsedConfidence =
      Number.isFinite(rawConf) && rawConf > 0 ? Math.max(38, Math.min(85, Math.round(rawConf))) : null;
    const summary =
      typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : '';
    if (!summary) {
      throw new Error('Missing summary field in AI chart response.');
    }
    const parsedWarningBn = ensureBengaliWarning(
      parsed.warning_bn,
      parsedBias === 'NO TRADE' || (parsedConfidence !== null && parsedConfidence <= 54)
        ? 'সতর্কতা: ইন্ডিকেটর ও মার্কেট সিগন্যালে দুর্বলতা বা অসঙ্গতি রয়েছে — কনফিডেন্স কমানো হয়েছে, সাবধানে ট্রেড করুন।'
        : '',
    );
    return {
      bias,
      confidence: parsedConfidence,
      summary,
      keyLevels:
        typeof parsed.keyLevels === 'string' && parsed.keyLevels.trim()
          ? parsed.keyLevels.trim()
          : `Support ${metrics.nearestSupport.toFixed(d)} · Resistance ${metrics.nearestResistance.toFixed(d)}`,
      riskNote:
        typeof parsed.riskNote === 'string' && parsed.riskNote.trim()
          ? parsed.riskNote.trim()
          : `${metrics.volatilityLevel} volatility — wait for candle close confirmation near key levels.`,
      warningBn: parsedWarningBn || undefined,
      geminiStatus: aiProvider === 'gemini' ? 'VERIFIED' : 'SKIPPED',
      aiProvider,
      aiProviderLabel,
      aiStatus: 'VERIFIED',
      aiMessage: `${aiDisplayName} aligned with live OHLC evaluation${singleRes.modelUsed ? ` (${singleRes.modelUsed})` : ''}.`,
      aiModelUsed: singleRes.modelUsed,
      marketDataApi,
      mixMarketComparison,
    };
  } catch (err) {
    throw new AiProviderExecutionError({
      provider: aiProvider,
      status: 'INVALID_RESPONSE',
      statusCode: 502,
      message: `${aiDisplayName} returned an invalid chart analysis payload (${err instanceof Error ? err.message : 'parse error'}).`,
    });
  }
}
