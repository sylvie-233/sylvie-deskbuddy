import type { AppError, ErrorCode } from '@deskbuddy/types';

interface ErrorCodeDefault {
  readonly message: string;
  readonly retriable: boolean;
}

const ERROR_CODE_DEFAULTS: Record<ErrorCode, ErrorCodeDefault> = {
  AUTH_INVALID_KEY: { message: 'API Key 无效或未配置', retriable: false },
  AUTH_NETWORK: { message: '网络连接失败，请检查网络后重试', retriable: true },
  AUTH_RATE_LIMIT: { message: '请求过于频繁，请稍后重试', retriable: true },
  AUTH_QUOTA: { message: '额度不足', retriable: false },
  PERMISSION_DENIED: { message: '权限不足', retriable: false },
  PLUGIN_DISABLED: { message: '插件已禁用', retriable: false },
  PLUGIN_PARAM_INVALID: { message: '工具入参校验失败', retriable: false },
  PLUGIN_FAILED: { message: '插件执行异常', retriable: true },
  DOC_UNSUPPORTED: { message: '不支持的文档类型', retriable: false },
  DOC_PARSE_FAILED: { message: '文档解析失败', retriable: true },
  MEMORY_NOT_FOUND: { message: '记忆条目不存在', retriable: false },
  INTERNAL_ERROR: { message: '语音服务发生内部错误', retriable: true },
  CHAT_CANCELLED: { message: '操作已取消', retriable: true },
};

const APP_ERROR_CODES: ReadonlySet<string> = new Set(Object.keys(ERROR_CODE_DEFAULTS));

interface RecognitionErrorMapping {
  readonly code: ErrorCode;
  readonly message: string;
  readonly retriable: boolean;
}

/** Web Speech API SpeechRecognitionErrorCode → 统一错误语义 */
const RECOGNITION_ERROR_MAP: Readonly<Record<string, RecognitionErrorMapping>> = {
  'not-allowed': {
    code: 'PERMISSION_DENIED',
    message: '麦克风权限被拒绝，请在系统设置中允许访问',
    retriable: false,
  },
  'service-not-allowed': {
    code: 'PERMISSION_DENIED',
    message: '系统未允许使用语音识别服务',
    retriable: false,
  },
  'no-speech': {
    code: 'INTERNAL_ERROR',
    message: '未检测到语音，请重试',
    retriable: true,
  },
  aborted: {
    code: 'CHAT_CANCELLED',
    message: '语音识别已取消',
    retriable: true,
  },
  network: {
    code: 'AUTH_NETWORK',
    message: '语音识别网络异常，请检查网络后重试',
    retriable: true,
  },
  'audio-capture': {
    code: 'INTERNAL_ERROR',
    message: '未检测到可用的麦克风设备',
    retriable: true,
  },
  'language-not-supported': {
    code: 'INTERNAL_ERROR',
    message: '当前语言暂不支持语音识别',
    retriable: false,
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function isErrorCode(value: string): value is ErrorCode {
  return APP_ERROR_CODES.has(value);
}

/** 构造统一 AppError；message 为空时使用错误码默认文案 */
export function createAppError(code: ErrorCode, message?: string, retriable?: boolean): AppError {
  const fallback = ERROR_CODE_DEFAULTS[code];
  const text = message?.trim();
  return {
    code,
    message: text && text.length > 0 ? text : fallback.message,
    retriable: retriable ?? fallback.retriable,
  };
}

function mapRecognitionErrorCode(raw: string): AppError | null {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  const mapped = RECOGNITION_ERROR_MAP[normalized];
  if (!mapped) return null;
  return createAppError(mapped.code, mapped.message, mapped.retriable);
}

function mapStringError(raw: string): AppError {
  const trimmed = raw.trim();
  if (!trimmed) return createAppError('INTERNAL_ERROR', '语音服务发生未知错误', true);
  const mapped = mapRecognitionErrorCode(trimmed);
  if (mapped) return mapped;
  if (isErrorCode(trimmed)) return createAppError(trimmed);
  return createAppError('INTERNAL_ERROR', trimmed, true);
}

/**
 * 将任意来源的错误映射为统一 AppError。
 *
 * 支持：
 * - 已是 AppError（或带合法 code 的对象）
 * - Error 实例（含可选 code）
 * - SpeechRecognitionErrorEvent 风格对象 `{ error: 'not-allowed', message? }`
 * - Web Speech 识别错误码字符串（'not-allowed' / 'no-speech' / 'network' ...）
 * - 统一错误码字符串（'AUTH_NETWORK' ...）
 * - 其余字符串或未知值 → INTERNAL_ERROR，可重试
 */
export function mapSpeechError(error: unknown): AppError {
  if (typeof error === 'string') {
    return mapStringError(error);
  }
  if (isRecord(error)) {
    const code = readString(error, 'code');
    const message = readString(error, 'message');
    const retriable = typeof error.retriable === 'boolean' ? error.retriable : undefined;

    if (code && isErrorCode(code)) {
      return createAppError(code, message, retriable);
    }

    const speechCode = readString(error, 'error');
    if (speechCode) {
      const mapped = mapRecognitionErrorCode(speechCode);
      if (mapped) return mapped;
      const trimmedCode = speechCode.trim();
      return createAppError(
        'INTERNAL_ERROR',
        message?.trim() || (trimmedCode ? `语音识别失败（${trimmedCode}）` : '语音识别失败'),
        true,
      );
    }

    if (code) {
      const trimmedCode = code.trim();
      return createAppError(
        'INTERNAL_ERROR',
        message?.trim() || `语音服务异常（${trimmedCode}）`,
        true,
      );
    }

    if (message && message.trim().length > 0) {
      return createAppError('INTERNAL_ERROR', message, true);
    }
  }
  return createAppError('INTERNAL_ERROR', '语音服务发生未知错误', true);
}
