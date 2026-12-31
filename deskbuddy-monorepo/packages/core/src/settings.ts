import type {
  AppSettings,
  AppSettingsWithoutSecrets,
  ModelConfig,
  PerformanceTuningOverride,
  PersonalitySettings,
  PetDisplaySettings,
  PluginRuntimeSettings,
  PrivacySettings,
  SpeechSettings,
} from '@deskbuddy/types';
import {
  createDefaultAppSettings,
  DEFAULT_PET_DISPLAY,
  DEFAULT_VOICE_SHORTCUT,
  SPEECH_ASR_PROVIDERS,
  SPEECH_TTS_PROVIDERS,
} from './constants';
import { cleanStringList, isFiniteNumber, isPlainObject, isRecord } from './guards';

const DEEPSEEK_TTS_VOICES = ['stella', 'tide'] as const;

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (!isFiniteNumber(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (!isFiniteNumber(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function pickString(value: unknown, fallback: string, allowEmpty = false): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) return fallback;
  return trimmed;
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function normalizeModel(raw: unknown, defaults: ModelConfig): ModelConfig {
  if (!isRecord(raw)) return { ...defaults };
  return {
    // 目前仅支持 openai-compatible，未知 provider 一律回退默认值
    provider: raw.provider === 'openai-compatible' ? 'openai-compatible' : defaults.provider,
    baseUrl: pickString(raw.baseUrl, defaults.baseUrl),
    // 导入设置时保留原始 apiKey（桌面端写入前会自行剥离/加密）
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : defaults.apiKey,
    model: pickString(raw.model, defaults.model),
    temperature: clampNumber(raw.temperature, 0, 2, defaults.temperature),
    maxOutputTokens: clampInt(raw.maxOutputTokens, 1, 32768, defaults.maxOutputTokens),
  };
}

function normalizeSpeech(raw: unknown, defaults: SpeechSettings): SpeechSettings {
  if (!isRecord(raw)) return { ...defaults };
  const speech: SpeechSettings = {
    asrEnabled: pickBoolean(raw.asrEnabled, defaults.asrEnabled),
    ttsEnabled: pickBoolean(raw.ttsEnabled, defaults.ttsEnabled),
    rate: clampNumber(raw.rate, 0.5, 2, defaults.rate ?? 1),
    pitch: clampNumber(raw.pitch, 0, 2, defaults.pitch ?? 1),
    volume: clampNumber(raw.volume, 0, 1, defaults.volume ?? 0.9),
    voice: pickString(raw.voice, defaults.voice ?? '', true),
    asrProvider: pickEnum(raw.asrProvider, SPEECH_ASR_PROVIDERS, defaults.asrProvider ?? 'web-speech'),
    ttsProvider: pickEnum(raw.ttsProvider, SPEECH_TTS_PROVIDERS, defaults.ttsProvider ?? 'web-speech'),
    ttsVoiceId: pickEnum(raw.ttsVoiceId, DEEPSEEK_TTS_VOICES, defaults.ttsVoiceId ?? 'stella'),
    ttsFilterMarkdown: pickBoolean(raw.ttsFilterMarkdown, defaults.ttsFilterMarkdown !== false),
    speechBaseUrl: pickString(raw.speechBaseUrl, defaults.speechBaseUrl ?? '', true),
    speakChatReplies: pickBoolean(raw.speakChatReplies, defaults.speakChatReplies !== false),
    idleChatterEnabled: pickBoolean(raw.idleChatterEnabled, defaults.idleChatterEnabled !== false),
    // 显式留空表示禁用全局语音快捷键，不回落默认值
    voiceShortcut: pickString(
      raw.voiceShortcut,
      defaults.voiceShortcut ?? DEFAULT_VOICE_SHORTCUT,
      true,
    ),
  };
  return speech;
}

function normalizePersonality(raw: unknown, defaults: PersonalitySettings): PersonalitySettings {
  if (!isRecord(raw)) return { ...defaults };
  return {
    name: pickString(raw.name, defaults.name),
    persona: pickString(raw.persona, defaults.persona, true),
    greeting: pickString(raw.greeting, defaults.greeting, true),
  };
}

function normalizePrivacy(raw: unknown, defaults: PrivacySettings): PrivacySettings {
  if (!isRecord(raw)) return { ...defaults };
  return {
    privacyMode: pickBoolean(raw.privacyMode, defaults.privacyMode),
    uploadDocumentConfirmed: pickBoolean(raw.uploadDocumentConfirmed, defaults.uploadDocumentConfirmed),
    logSavingEnabled: pickBoolean(raw.logSavingEnabled, defaults.logSavingEnabled !== false),
  };
}

function normalizePetDisplay(raw: unknown, defaults: PetDisplaySettings): PetDisplaySettings {
  if (!isRecord(raw)) return { ...defaults };
  const idle = isFiniteNumber(raw.idleLowFrequencyMs) ? Math.max(1000, raw.idleLowFrequencyMs) : defaults.idleLowFrequencyMs;
  const shortcut = typeof raw.shortcut === 'string' && raw.shortcut.trim().length > 0 ? raw.shortcut.trim() : defaults.shortcut;
  return {
    alwaysOnTop: pickBoolean(raw.alwaysOnTop, defaults.alwaysOnTop),
    scale: clampNumber(raw.scale, 0.5, 2, defaults.scale),
    opacity: clampNumber(raw.opacity, 0.2, 1, defaults.opacity),
    idleLowFrequencyMs: idle,
    bubblesEnabled: pickBoolean(raw.bubblesEnabled, defaults.bubblesEnabled),
    bubbleOpacity: clampNumber(raw.bubbleOpacity, 0, 1, defaults.bubbleOpacity),
    shortcut,
    autoLaunch: pickBoolean(raw.autoLaunch, defaults.autoLaunch ?? false),
  };
}

function normalizePlugins(raw: unknown): Record<string, PluginRuntimeSettings> {
  const result: Record<string, PluginRuntimeSettings> = {};
  if (!isRecord(raw)) return result;
  for (const [key, value] of Object.entries(raw)) {
    const id = key.trim();
    if (id.length === 0) continue;
    if (typeof value === 'boolean') {
      result[id] = { enabled: value };
    } else if (isRecord(value) && typeof value.enabled === 'boolean') {
      result[id] = { enabled: value.enabled };
    }
  }
  return result;
}

function sanitizePlainValue(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const arr: unknown[] = [];
    for (const item of value) {
      const cleaned = sanitizePlainValue(item);
      if (cleaned !== undefined) arr.push(cleaned);
    }
    return arr;
  }
  if (isPlainObject(value)) {
    const obj: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const cleaned = sanitizePlainValue(item);
      if (cleaned !== undefined) obj[key] = cleaned;
    }
    return obj;
  }
  return undefined;
}

function normalizePerformance(raw: unknown): PerformanceTuningOverride {
  if (!isPlainObject(raw)) return {};
  const cleaned = sanitizePlainValue(raw);
  return isRecord(cleaned) ? (cleaned as PerformanceTuningOverride) : {};
}

function normalizePluginSettings(raw: unknown): Record<string, Record<string, unknown>> {
  const result: Record<string, Record<string, unknown>> = {};
  if (!isRecord(raw)) return result;
  for (const [key, value] of Object.entries(raw)) {
    const id = key.trim();
    if (id.length === 0 || !isPlainObject(value)) continue;
    const cleaned = sanitizePlainValue(value);
    if (isRecord(cleaned)) result[id] = cleaned;
  }
  return result;
}

/**
 * 将未知来源的设置对象规范化为完整 AppSettings：
 * - 逐字段类型校验与数值钳制，非法值回退默认；
 * - 字符串去首尾空白；枚举仅接受合法取值；
 * - 绝不抛出异常。
 */
export function normalizeAppSettings(raw: unknown): AppSettings {
  const defaults = createDefaultAppSettings();
  const source = isRecord(raw) ? raw : {};
  try {
    return {
      model: normalizeModel(source.model, defaults.model),
      speech: normalizeSpeech(source.speech, defaults.speech),
      personality: normalizePersonality(source.personality, defaults.personality),
      privacy: normalizePrivacy(source.privacy, defaults.privacy),
      authorizedDirs: cleanStringList(source.authorizedDirs),
      pet: normalizePetDisplay(source.pet, defaults.pet ?? DEFAULT_PET_DISPLAY),
      performance: normalizePerformance(source.performance),
      plugins: normalizePlugins(source.plugins),
      pluginSettings: normalizePluginSettings(source.pluginSettings),
    };
  } catch {
    return defaults;
  }
}

/** 深拷贝设置对象（优先 structuredClone，不可用时退回 JSON 序列化） */
export function cloneAppSettings(settings: AppSettings): AppSettings {
  try {
    if (typeof globalThis.structuredClone === 'function') {
      return globalThis.structuredClone(settings);
    }
  } catch {
    // 继续尝试 JSON 克隆
  }
  try {
    return JSON.parse(JSON.stringify(settings)) as AppSettings;
  } catch {
    return normalizeAppSettings(settings);
  }
}

/** 生成不含密钥的渲染进程设置视图（剥离 model.apiKey） */
export function toPublicSettings(settings: AppSettings): AppSettingsWithoutSecrets {
  const cloned = cloneAppSettings(settings);
  const publicModel: Omit<ModelConfig, 'apiKey'> = {
    provider: cloned.model.provider,
    baseUrl: cloned.model.baseUrl,
    model: cloned.model.model,
    temperature: cloned.model.temperature,
    maxOutputTokens: cloned.model.maxOutputTokens,
  };
  const result: AppSettingsWithoutSecrets = {
    ...cloned,
    model: publicModel,
  };
  return result;
}
