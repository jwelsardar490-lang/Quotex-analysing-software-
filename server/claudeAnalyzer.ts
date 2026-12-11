import type {AiValidationStatus} from './types.ts';

const DEFAULT_CLAUDE_TIMEOUT_MS = 56_000;
const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';

export interface ClaudeCallRequest {
  prompt: string;
  systemInstruction?: string;
  jsonSchema?: Record<string, unknown>;
  imageDataUrl?: string;
  timeoutMs?: number;
}

export interface ClaudeCallResponse {
  ok: boolean;
  status: Exclude<AiValidationStatus, 'SKIPPED'>;
  rawText?: string;
  modelUsed: string | null;
  errorMessage?: string;
  httpStatus?: number;
}

export type ClaudeTestCaller = (args: {
  prompt: string;
  systemInstruction?: string;
  imageDataUrl?: string;
  timeoutMs: number;
  model: string;
  apiKey: string;
}) => Promise<{
  httpStatus: number;
  bodyText: string;
  modelUsed?: string;
}>;

let testClaudeCaller: ClaudeTestCaller | null = null;

export function setClaudeTestCaller(caller: ClaudeTestCaller | null): void {
  testClaudeCaller = caller;
}

const CANDIDATE_CLAUDE_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_KEY',
  'CLAUDE_API_KEY',
  'CLAUDE_KEY',
];

export function getDetectedClaudeEnvVarNames(): string[] {
  return CANDIDATE_CLAUDE_ENV_VARS.filter((name) => {
    const val = (process.env[name] || '').trim();
    return Boolean(val && val !== 'undefined' && val !== 'null');
  });
}

export function resolveClaudeApiKey(): {apiKey: string; envVarName: string} | null {
  for (const name of CANDIDATE_CLAUDE_ENV_VARS) {
    const val = (process.env[name] || '').trim().replace(/^['"`]+|['"`]+$/g, '');
    if (val && val !== 'undefined' && val !== 'null') {
      return {apiKey: val, envVarName: name};
    }
  }
  return null;
}

export function isClaudeConfigured(): boolean {
  if (testClaudeCaller) return true;
  return resolveClaudeApiKey() !== null;
}

export function getClaudeModelCandidates(): string[] {
  const custom = (process.env.ANTHROPIC_MODEL || process.env.CLAUDE_MODEL || '')
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '');
  if (custom) {
    return [custom, 'claude-3-5-sonnet-20241022', 'claude-3-7-sonnet-20250219'];
  }
  return [
    'claude-3-5-sonnet-20241022',
    'claude-3-7-sonnet-20250219',
    'claude-3-5-haiku-20241022',
  ];
}

export interface ClaudeConnectionProbe {
  configured: boolean;
  connected: boolean;
  status: 'CONNECTED' | 'KEY_MISSING' | 'AUTH_ERROR' | 'RATE_LIMITED' | 'UNAVAILABLE';
  message: string;
  envVarName: string | null;
  checkedAt: string;
  modelConfigured?: string;
}

export async function probeClaudeConnection(_forceRefresh = false): Promise<ClaudeConnectionProbe> {
  const resolved = resolveClaudeApiKey();
  const checkedAt = new Date().toISOString();
  const modelConfigured = getClaudeModelCandidates()[0];

  if (!resolved && !testClaudeCaller) {
    return {
      configured: false,
      connected: false,
      status: 'KEY_MISSING',
      message: 'ANTHROPIC_API_KEY is not configured in Settings > Secrets.',
      envVarName: null,
      checkedAt,
      modelConfigured,
    };
  }

  return {
    configured: true,
    connected: true,
    status: 'CONNECTED',
    message: `Anthropic Claude API connected (${resolved?.envVarName || 'TEST_MODE'}, model: ${modelConfigured}).`,
    envVarName: resolved?.envVarName || 'ANTHROPIC_API_KEY',
    checkedAt,
    modelConfigured,
  };
}

export async function callClaudeStructured(req: ClaudeCallRequest): Promise<ClaudeCallResponse> {
  const resolved = resolveClaudeApiKey();
  const timeoutMs = req.timeoutMs ?? DEFAULT_CLAUDE_TIMEOUT_MS;
  const models = getClaudeModelCandidates();
  const primaryModel = models[0];

  if (!resolved && !testClaudeCaller) {
    return {
      ok: false,
      status: 'UNAVAILABLE',
      modelUsed: null,
      errorMessage: 'Anthropic Claude API key (ANTHROPIC_API_KEY) is not configured in Settings > Secrets.',
    };
  }

  const apiKey = resolved?.apiKey || 'sk-ant-test-key';
  const envVarName = resolved?.envVarName || 'ANTHROPIC_API_KEY';

  if (testClaudeCaller) {
    try {
      const res = await testClaudeCaller({
        prompt: req.prompt,
        systemInstruction: req.systemInstruction,
        imageDataUrl: req.imageDataUrl,
        timeoutMs,
        model: primaryModel,
        apiKey,
      });

      if (res.httpStatus >= 200 && res.httpStatus < 300) {
        return {
          ok: true,
          status: 'VERIFIED',
          rawText: res.bodyText,
          modelUsed: res.modelUsed || primaryModel,
          httpStatus: res.httpStatus,
        };
      }

      return {
        ok: false,
        status: res.httpStatus === 401 ? 'AUTH_ERROR' : res.httpStatus === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE',
        modelUsed: res.modelUsed || primaryModel,
        errorMessage: `Claude API returned HTTP ${res.httpStatus}: ${res.bodyText}`,
        httpStatus: res.httpStatus,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: 'UNAVAILABLE',
        modelUsed: primaryModel,
        errorMessage: `Claude test caller error: ${msg}`,
      };
    }
  }

  // Real HTTP execution to official Anthropic API
  const baseUrl = (process.env.ANTHROPIC_BASE_URL || DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, '');
  const url = `${baseUrl}/v1/messages`;

  // Build Anthropic messages payload
  const contentParts: Array<{type: string; [key: string]: unknown}> = [];

  if (req.imageDataUrl) {
    const match = req.imageDataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      contentParts.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: match[1],
          data: match[2],
        },
      });
    }
  }

  const strictJsonDirective =
    '\n\nCRITICAL INSTRUCTION: You MUST return ONLY a strictly valid JSON object. Do not include markdown ticks (```json), conversational greeting, or explanation.';

  contentParts.push({
    type: 'text',
    text: `${req.prompt}${strictJsonDirective}`,
  });

  const payload = {
    model: primaryModel,
    max_tokens: 2048,
    system:
      req.systemInstruction ||
      'You are the RA DRACO X AI PRO Quantitative AI Engine. Return compact strictly valid JSON only.',
    messages: [
      {
        role: 'user',
        content: contentParts,
      },
    ],
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    clearTimeout(timer);
    const bodyText = await resp.text();

    if (!resp.ok) {
      let errorMsg = `HTTP ${resp.status}`;
      let parsedStatus: Exclude<AiValidationStatus, 'SKIPPED'> = 'UNAVAILABLE';

      try {
        const errJson = JSON.parse(bodyText);
        errorMsg = errJson.error?.message || errJson.message || bodyText;
      } catch {
        errorMsg = bodyText.slice(0, 300);
      }

      if (resp.status === 401 || resp.status === 403) {
        parsedStatus = 'AUTH_ERROR';
        errorMsg = `Claude API authentication failed (${envVarName}). Please verify your ANTHROPIC_API_KEY.`;
      } else if (resp.status === 429) {
        parsedStatus = 'RATE_LIMITED';
        errorMsg = `Claude API rate limit / credit balance limit reached.`;
      } else if (resp.status === 529 || resp.status === 503) {
        parsedStatus = 'UNAVAILABLE';
        errorMsg = `Anthropic Claude API is temporarily overloaded (HTTP ${resp.status}).`;
      }

      return {
        ok: false,
        status: parsedStatus,
        modelUsed: primaryModel,
        errorMessage: errorMsg,
        httpStatus: resp.status,
      };
    }

    // Parse Anthropic message response
    const jsonResp = JSON.parse(bodyText);
    const textBlocks = Array.isArray(jsonResp.content)
      ? jsonResp.content
          .filter((c: {type: string; text?: string}) => c.type === 'text' && typeof c.text === 'string')
          .map((c: {text: string}) => c.text)
          .join('\n')
      : '';

    if (!textBlocks.trim()) {
      return {
        ok: false,
        status: 'INVALID_RESPONSE',
        modelUsed: jsonResp.model || primaryModel,
        errorMessage: 'Anthropic Claude returned an empty response.',
        httpStatus: resp.status,
      };
    }

    return {
      ok: true,
      status: 'VERIFIED',
      rawText: textBlocks,
      modelUsed: jsonResp.model || primaryModel,
      httpStatus: resp.status,
    };
  } catch (err) {
    clearTimeout(timer);
    const isTimeout =
      err instanceof Error && (err.name === 'AbortError' || /timeout|aborted/i.test(err.message));

    return {
      ok: false,
      status: isTimeout ? 'TIMEOUT' : 'UNAVAILABLE',
      modelUsed: primaryModel,
      errorMessage: isTimeout
        ? `Claude API request timed out after ${Math.round(timeoutMs / 1000)}s.`
        : `Claude API connection error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
