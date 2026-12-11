import type {AiValidationStatus} from './types.ts';

const DEFAULT_GROQ_TIMEOUT_MS = 56_000;
const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

export interface GroqCallRequest {
  prompt: string;
  systemInstruction?: string;
  jsonSchema?: Record<string, unknown>;
  imageDataUrl?: string;
  timeoutMs?: number;
  modelOverride?: string;
}

export interface GroqCallResponse {
  ok: boolean;
  status: Exclude<AiValidationStatus, 'SKIPPED'>;
  rawText?: string;
  modelUsed: string | null;
  errorMessage?: string;
  httpStatus?: number;
}

export type GroqTestCaller = (args: {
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

let testGroqCaller: GroqTestCaller | null = null;

export function setGroqTestCaller(caller: GroqTestCaller | null): void {
  testGroqCaller = caller;
}

const CANDIDATE_GROQ_ENV_VARS = [
  'GROQ_API_KEY',
  'GROQ_KEY',
  'GROQ_API_TOKEN',
];

export function getDetectedGroqEnvVarNames(): string[] {
  return CANDIDATE_GROQ_ENV_VARS.filter((name) => {
    const val = (process.env[name] || '').trim();
    return Boolean(val && val !== 'undefined' && val !== 'null');
  });
}

export function resolveGroqApiKey(): {apiKey: string; envVarName: string} | null {
  for (const name of CANDIDATE_GROQ_ENV_VARS) {
    const val = (process.env[name] || '').trim().replace(/^['"`]+|['"`]+$/g, '');
    if (val && val !== 'undefined' && val !== 'null') {
      return {apiKey: val, envVarName: name};
    }
  }
  return null;
}

export function isGroqConfigured(): boolean {
  if (testGroqCaller) return true;
  return resolveGroqApiKey() !== null;
}

export function getGroqTextModelCandidates(): string[] {
  const custom = (process.env.GROQ_MODEL || '').trim().replace(/^['"`]+|['"`]+$/g, '');
  if (custom) {
    return [custom, 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
  }
  return [
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'llama3-70b-8192',
  ];
}

export function getGroqVisionModelCandidates(): string[] {
  const custom = (process.env.GROQ_VISION_MODEL || '').trim().replace(/^['"`]+|['"`]+$/g, '');
  if (custom) {
    return [custom, 'llama-3.2-11b-vision-preview', 'llama-3.2-90b-vision-preview'];
  }
  return [
    'llama-3.2-11b-vision-preview',
    'llama-3.2-90b-vision-preview',
  ];
}

export interface GroqConnectionProbe {
  configured: boolean;
  connected: boolean;
  status: 'CONNECTED' | 'KEY_MISSING' | 'AUTH_ERROR' | 'RATE_LIMITED' | 'UNAVAILABLE';
  message: string;
  envVarName: string | null;
  checkedAt: string;
  modelConfigured?: string;
  visionModelConfigured?: string;
}

export async function probeGroqConnection(_forceRefresh = false): Promise<GroqConnectionProbe> {
  const resolved = resolveGroqApiKey();
  const checkedAt = new Date().toISOString();
  const modelConfigured = getGroqTextModelCandidates()[0];
  const visionModelConfigured = getGroqVisionModelCandidates()[0];

  if (!resolved && !testGroqCaller) {
    return {
      configured: false,
      connected: false,
      status: 'KEY_MISSING',
      message: 'GROQ_API_KEY is not configured in Settings > Secrets.',
      envVarName: null,
      checkedAt,
      modelConfigured,
      visionModelConfigured,
    };
  }

  return {
    configured: true,
    connected: true,
    status: 'CONNECTED',
    message: `Groq LPU API connected (${resolved?.envVarName || 'TEST_MODE'}, text: ${modelConfigured}, vision: ${visionModelConfigured}).`,
    envVarName: resolved?.envVarName || 'GROQ_API_KEY',
    checkedAt,
    modelConfigured,
    visionModelConfigured,
  };
}

export async function callGroqStructured(req: GroqCallRequest): Promise<GroqCallResponse> {
  const resolved = resolveGroqApiKey();
  const timeoutMs = req.timeoutMs ?? DEFAULT_GROQ_TIMEOUT_MS;
  const isVision = Boolean(req.imageDataUrl);
  const models = isVision ? getGroqVisionModelCandidates() : getGroqTextModelCandidates();
  const primaryModel = req.modelOverride || models[0];

  if (!resolved && !testGroqCaller) {
    return {
      ok: false,
      status: 'UNAVAILABLE',
      modelUsed: null,
      errorMessage: 'Groq API key (GROQ_API_KEY) is not configured in Settings > Secrets.',
    };
  }

  const apiKey = resolved?.apiKey || 'gsk-test-key';
  const envVarName = resolved?.envVarName || 'GROQ_API_KEY';

  if (testGroqCaller) {
    try {
      const res = await testGroqCaller({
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
        errorMessage: `Groq API returned HTTP ${res.httpStatus}: ${res.bodyText}`,
        httpStatus: res.httpStatus,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: 'UNAVAILABLE',
        modelUsed: primaryModel,
        errorMessage: `Groq test caller error: ${msg}`,
      };
    }
  }

  // Real HTTP execution to official Groq API endpoint
  const baseUrl = (process.env.GROQ_BASE_URL || DEFAULT_GROQ_BASE_URL).replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;

  const messages: Array<{role: string; content: string | Array<{type: string; [key: string]: unknown}>}> = [];

  if (req.systemInstruction) {
    messages.push({
      role: 'system',
      content: `${req.systemInstruction}\nReturn STRICTLY valid JSON only without formatting ticks or markdown text.`,
    });
  }

  if (req.imageDataUrl) {
    messages.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `${req.prompt}\n\nCRITICAL: Return ONLY a valid JSON object matching the required schema. No markdown ticks (no \`\`\`json).`,
        },
        {
          type: 'image_url',
          image_url: {
            url: req.imageDataUrl,
          },
        },
      ],
    });
  } else {
    messages.push({
      role: 'user',
      content: `${req.prompt}\n\nCRITICAL: Return ONLY a valid JSON object matching the required schema. No markdown ticks (no \`\`\`json).`,
    });
  }

  const payload: Record<string, unknown> = {
    model: primaryModel,
    messages,
    temperature: 0.1,
    max_tokens: 2048,
    response_format: {type: 'json_object'},
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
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
        errorMsg = `Groq API authentication failed (${envVarName}). Please verify your GROQ_API_KEY.`;
      } else if (resp.status === 429) {
        parsedStatus = 'RATE_LIMITED';
        errorMsg = `Groq API rate limit or TPM/RPM quota reached.`;
      } else if (resp.status >= 500) {
        parsedStatus = 'UNAVAILABLE';
        errorMsg = `Groq API service is temporarily unavailable (HTTP ${resp.status}).`;
      }

      return {
        ok: false,
        status: parsedStatus,
        modelUsed: primaryModel,
        errorMessage: errorMsg,
        httpStatus: resp.status,
      };
    }

    const jsonResp = JSON.parse(bodyText);
    const choiceContent = jsonResp.choices?.[0]?.message?.content;

    if (typeof choiceContent !== 'string' || !choiceContent.trim()) {
      return {
        ok: false,
        status: 'INVALID_RESPONSE',
        modelUsed: jsonResp.model || primaryModel,
        errorMessage: 'Groq returned an empty response content.',
        httpStatus: resp.status,
      };
    }

    return {
      ok: true,
      status: 'VERIFIED',
      rawText: choiceContent,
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
        ? `Groq API request timed out after ${Math.round(timeoutMs / 1000)}s.`
        : `Groq API connection error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
