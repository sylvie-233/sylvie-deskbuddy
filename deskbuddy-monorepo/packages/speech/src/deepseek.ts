import type { AppError, DeepSeekTtsVoiceId } from '@deskbuddy/types';
import { createAppError } from './errors';

/** DeepSeek 语音接口默认 Base URL（/v1/tools/tts 与 /v1/tools/asr 由 buildDeepSeekToolsUrl 拼接） */
export const DEEPSEEK_SPEECH_DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
export const DEEPSEEK_TTS_MAX_CHARS = 10000;
export const DEEPSEEK_TTS_MAX_REQUEST_BYTES = 64 * 1024;
export const DEEPSEEK_ASR_MAX_BYTES = 8 * 1024 * 1024;
export const DEEPSEEK_ASR_MAX_DURATION_MS = 120 * 1000;
export const DEEPSEEK_TTS_DEFAULT_VOICE: DeepSeekTtsVoiceId = 'stella';
export const DEEPSEEK_TTS_DEFAULT_TIMEOUT_MS = 60 * 1000;
export const DEEPSEEK_ASR_DEFAULT_TIMEOUT_MS = 120 * 1000;

export type DeepSeekSpeechTool = 'tts' | 'asr';

export interface DeepSeekSpeechClientOptions {
  /** DeepSeek API Key（复用模型设置中的密钥，由主进程保管） */
  apiKey: string;
  /** 语音服务 Base URL；缺省使用 DEEPSEEK_SPEECH_DEFAULT_BASE_URL */
  baseUrl?: string;
  /** 测试可注入 fetch 实现 */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** 请求超时（毫秒），默认 TTS 60 秒 / ASR 120 秒 */
  timeoutMs?: number;
}

export interface DeepSeekSynthesizeOptions extends DeepSeekSpeechClientOptions {
  voiceId?: DeepSeekTtsVoiceId;
  filterMarkdown?: boolean;
}

export interface DeepSeekSynthesizeResult {
  audio: Uint8Array;
  mimeType: string;
}

export interface DeepSeekAudioPayload {
  data: Uint8Array;
  mimeType?: string;
  fileName?: string;
}

export interface DeepSeekTranscribeResult {
  text: string;
  durationMs?: number;
  requestId?: string;
}

/** 归一化 DeepSeek TTS 音色，非法值回退 stella */
export function normalizeDeepSeekTtsVoice(value: unknown): DeepSeekTtsVoiceId {
  return typeof value === 'string' && value.trim().toLowerCase() === 'tide' ? 'tide' : 'stella';
}

/**
 * 拼接 DeepSeek 工具接口地址：
 * - 空值 → https://api.deepseek.com/v1/tools/{tool}
 * - 结尾为 /v1 → 追加 /tools/{tool}
 * - 结尾为 /tools → 追加 /{tool}
 * - 结尾已是 /tools/{tool} → 原样返回
 * - 其它（例如 https://api.deepseek.com）→ 追加 /v1/tools/{tool}
 */
export function buildDeepSeekToolsUrl(baseUrl: string | undefined, tool: DeepSeekSpeechTool): string {
  const trimmed = (baseUrl ?? '').trim().replace(/\/+$/, '');
  const base = trimmed.length > 0 ? trimmed : DEEPSEEK_SPEECH_DEFAULT_BASE_URL;
  const lower = base.toLowerCase();
  if (lower.endsWith(`/tools/${tool}`)) return base;
  const stripped = base.replace(/\/tools\/(?:tts|asr)$/i, '');
  if (/\/tools$/i.test(stripped)) return `${stripped}/${tool}`;
  if (/\/v1$/i.test(stripped)) return `${stripped}/tools/${tool}`;
  return `${stripped}/v1/tools/${tool}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAppErrorLike(value: unknown): value is AppError {
  if (!isRecord(value)) return false;
  return (
    typeof value.code === 'string' &&
    typeof value.message === 'string' &&
    typeof value.retriable === 'boolean'
  );
}

function shorten(text: string, maxLength = 240): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength)}…`;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  if (typeof error === 'string' && error.trim().length > 0) return error.trim();
  if (isRecord(error) && typeof error.message === 'string' && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return '';
}

/** 从 DeepSeek 错误响应体中提取可读信息（兼容 { error: { message } } 与纯文本） */
export function extractDeepSeekErrorDetail(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return '（无响应内容）';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      const nested = parsed.error;
      if (isRecord(nested) && typeof nested.message === 'string' && nested.message.trim()) {
        return shorten(nested.message);
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return shorten(parsed.message);
      }
    }
  } catch {
    // 非 JSON，按纯文本处理
  }
  return shorten(trimmed);
}

/** 将 DeepSeek 语音接口 HTTP 错误映射为统一 AppError */
export function classifyDeepSeekSpeechHttpError(
  status: number,
  bodyText: string,
): AppError {
  const detail = extractDeepSeekErrorDetail(bodyText);
  if (status === 401 || status === 403) {
    return createAppError(
      'AUTH_INVALID_KEY',
      `DeepSeek API Key 无效或无访问权限（HTTP ${status}）：${detail}`,
      false,
    );
  }
  if (status === 402) {
    return createAppError('AUTH_QUOTA', `DeepSeek 账户额度不足（HTTP ${status}）：${detail}`, false);
  }
  if (status === 429) {
    return createAppError(
      'AUTH_RATE_LIMIT',
      `DeepSeek 语音服务请求过于频繁（HTTP 429），请稍后重试：${detail}`,
      true,
    );
  }
  if (status === 413) {
    return createAppError('INTERNAL_ERROR', `音频文件超过 DeepSeek ASR 8 MiB 上限（HTTP 413）：${detail}`, false);
  }
  if (status === 400) {
    return createAppError('INTERNAL_ERROR', `DeepSeek 语音请求被拒绝（HTTP 400）：${detail}`, false);
  }
  if (status === 404) {
    return createAppError(
      'INTERNAL_ERROR',
      `DeepSeek 语音接口不存在（HTTP 404），请检查语音服务地址：${detail}`,
      false,
    );
  }
  if (status === 408 || status >= 500) {
    return createAppError(
      'AUTH_NETWORK',
      `DeepSeek 语音服务暂不可用（HTTP ${status}），请稍后重试：${detail}`,
      true,
    );
  }
  return createAppError('INTERNAL_ERROR', `DeepSeek 语音服务返回错误（HTTP ${status}）：${detail}`, false);
}

function resolveApiKey(apiKey: string): string {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmed) {
    throw createAppError('AUTH_INVALID_KEY', '尚未配置 DeepSeek API Key，请先在设置中填写', false);
  }
  return trimmed;
}

/**
 * 发起 DeepSeek 语音请求并处理超时、取消、网络错误与 HTTP 错误；
 * parseSuccess 内读取响应体时的中断同样映射为可重试的网络错误。
 */
async function executeDeepSeekRequest<T>(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  options: DeepSeekSpeechClientOptions,
  defaultTimeoutMs: number,
  parseSuccess: (response: Response) => Promise<T>,
): Promise<T> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw createAppError('INTERNAL_ERROR', '当前环境不支持网络请求', false);
  }
  const controller = new AbortController();
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : defaultTimeoutMs;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const external = options.signal;
  const onExternalAbort = (): void => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timeoutSeconds = Math.max(1, Math.round(timeoutMs / 1000));
  try {
    let response: Response;
    try {
      response = await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (isAppErrorLike(error)) throw error;
      if (timedOut) {
        throw createAppError('AUTH_NETWORK', `DeepSeek 语音服务请求超时（${timeoutSeconds} 秒），请稍后重试`, true);
      }
      if (external?.aborted) {
        throw createAppError('CHAT_CANCELLED', '语音请求已取消', false);
      }
      const detail = errorText(error);
      throw createAppError(
        'AUTH_NETWORK',
        `无法连接 DeepSeek 语音服务${detail ? `：${detail}` : ''}，请检查网络或语音服务地址`,
        true,
      );
    }

    if (!response.ok) {
      let bodyText = '';
      try {
        bodyText = await response.text();
      } catch {
        bodyText = '';
      }
      throw classifyDeepSeekSpeechHttpError(response.status, bodyText);
    }

    try {
      return await parseSuccess(response);
    } catch (error) {
      if (isAppErrorLike(error)) throw error;
      if (timedOut) {
        throw createAppError('AUTH_NETWORK', `DeepSeek 语音服务响应超时（${timeoutSeconds} 秒），请重试`, true);
      }
      if (external?.aborted) {
        throw createAppError('CHAT_CANCELLED', '语音请求已取消', false);
      }
      const detail = errorText(error);
      throw createAppError(
        'AUTH_NETWORK',
        `DeepSeek 语音服务响应中断${detail ? `：${detail}` : ''}，请重试`,
        true,
      );
    }
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', onExternalAbort);
  }
}

function isWavBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44) return false;
  return (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  );
}

/**
 * 调用 DeepSeek TTS：POST /v1/tools/tts（整段文本，返回 WAV 音频）。
 * 不在此处播放音频，只负责请求、校验与错误归一化。
 */
export async function synthesizeDeepSeekSpeech(
  text: string,
  options: DeepSeekSynthesizeOptions,
): Promise<DeepSeekSynthesizeResult> {
  const apiKey = resolveApiKey(options.apiKey);
  const normalized = typeof text === 'string' ? text.trim() : '';
  if (normalized.length === 0) {
    throw createAppError('INTERNAL_ERROR', '要朗读的文本不能为空', false);
  }
  if (normalized.length > DEEPSEEK_TTS_MAX_CHARS) {
    throw createAppError(
      'INTERNAL_ERROR',
      `朗读文本过长（${normalized.length} 字符），DeepSeek TTS 单次最多 ${DEEPSEEK_TTS_MAX_CHARS} 字符`,
      false,
    );
  }
  const body = JSON.stringify({
    text: normalized,
    voice_id: normalizeDeepSeekTtsVoice(options.voiceId),
    format: 'wav',
    filter_markdown: options.filterMarkdown !== false,
  });
  if (new TextEncoder().encode(body).byteLength > DEEPSEEK_TTS_MAX_REQUEST_BYTES) {
    throw createAppError(
      'INTERNAL_ERROR',
      '朗读文本过长（请求体超过 DeepSeek TTS 64 KiB 上限），请缩短文本后重试',
      false,
    );
  }
  const url = buildDeepSeekToolsUrl(options.baseUrl, 'tts');
  return executeDeepSeekRequest(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'audio/wav',
      },
      body,
    },
    options,
    DEEPSEEK_TTS_DEFAULT_TIMEOUT_MS,
    async (response) => {
      const buffer = await response.arrayBuffer();
      const audio = new Uint8Array(buffer);
      if (audio.byteLength === 0) {
        throw createAppError('AUTH_NETWORK', 'DeepSeek 语音合成未返回音频，请重试', true);
      }
      if (!isWavBytes(audio)) {
        const preview = new TextDecoder().decode(audio.subarray(0, 240));
        throw createAppError(
          'INTERNAL_ERROR',
          `DeepSeek 语音合成返回了无效音频：${shorten(preview) || '非 WAV 数据'}`,
          false,
        );
      }
      const contentType = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      return {
        audio,
        mimeType: contentType.startsWith('audio/') ? contentType : 'audio/wav',
      };
    },
  );
}

/**
 * 调用 DeepSeek ASR：POST /v1/tools/asr（multipart/form-data，字段 file）。
 * 支持 16 位 PCM WAV 或 Ogg Opus，最大 8 MiB、最长 120 秒；整段上传后返回完整文本。
 */
export async function transcribeDeepSeekSpeech(
  audio: DeepSeekAudioPayload,
  options: DeepSeekSpeechClientOptions,
): Promise<DeepSeekTranscribeResult> {
  const apiKey = resolveApiKey(options.apiKey);
  if (!audio || !(audio.data instanceof Uint8Array) || audio.data.byteLength === 0) {
    throw createAppError('INTERNAL_ERROR', '没有可识别的音频数据', false);
  }
  if (audio.data.byteLength > DEEPSEEK_ASR_MAX_BYTES) {
    throw createAppError(
      'INTERNAL_ERROR',
      `音频文件超过 DeepSeek ASR 8 MiB 上限（当前 ${(audio.data.byteLength / (1024 * 1024)).toFixed(2)} MiB）`,
      false,
    );
  }
  const mimeType =
    typeof audio.mimeType === 'string' && audio.mimeType.trim().length > 0
      ? audio.mimeType.trim()
      : 'audio/wav';
  const isOgg = mimeType.toLowerCase().includes('ogg');
  const fileName =
    typeof audio.fileName === 'string' && audio.fileName.trim().length > 0
      ? audio.fileName.trim()
      : isOgg
        ? 'speech.ogg'
        : 'speech.wav';
  const form = new FormData();
  form.append('file', new Blob([audio.data as BlobPart], { type: mimeType }), fileName);
  const url = buildDeepSeekToolsUrl(options.baseUrl, 'asr');
  return executeDeepSeekRequest(
    url,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      body: form,
    },
    options,
    DEEPSEEK_ASR_DEFAULT_TIMEOUT_MS,
    async (response) => {
      const rawText = await response.text();
      let parsed: unknown;
      try {
        parsed = rawText.trim().length > 0 ? (JSON.parse(rawText) as unknown) : null;
      } catch {
        throw createAppError(
          'INTERNAL_ERROR',
          `DeepSeek 语音识别返回了无效响应：${shorten(rawText) || '（空响应）'}`,
          false,
        );
      }
      if (!isRecord(parsed) || typeof parsed.text !== 'string') {
        throw createAppError('INTERNAL_ERROR', 'DeepSeek 语音识别响应缺少文本字段', false);
      }
      const result: DeepSeekTranscribeResult = { text: parsed.text.trim() };
      if (typeof parsed.duration_ms === 'number' && Number.isFinite(parsed.duration_ms)) {
        result.durationMs = Math.max(0, Math.round(parsed.duration_ms));
      }
      if (typeof parsed.request_id === 'string' && parsed.request_id.trim().length > 0) {
        result.requestId = parsed.request_id.trim();
      }
      return result;
    },
  );
}
