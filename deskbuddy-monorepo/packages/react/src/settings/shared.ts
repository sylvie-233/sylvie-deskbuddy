import type {
  AffinityLevel,
  AppSettingsWithoutSecrets,
  MemoryCategory,
  MemoryEntry,
  ModelConfig,
  PetDisplaySettings,
  PluginPermission,
  SaveSettingsRequest,
  SettingsSnapshot,
  SpeechSettings,
  PersonalitySettings,
  PrivacySettings,
} from '@deskbuddy/types';
import {
  DEFAULT_MODEL_CONFIG,
  DEFAULT_PERSONALITY,
  DEFAULT_PET_DISPLAY,
  DEFAULT_PRIVACY,
  DEFAULT_SPEECH,
} from '@deskbuddy/core';

/** 不含密钥的模型配置（渲染进程可见） */
export type ModelConfigWithoutKey = Omit<ModelConfig, 'apiKey'>;

/** 设置页分区标签 */
export type SettingsTab =
  | 'general'
  | 'model'
  | 'speech'
  | 'personality'
  | 'character'
  | 'privacy'
  | 'dirs'
  | 'plugins'
  | 'schedule'
  | 'mcp'
  | 'memory';

/** 闲置降频阈值范围（毫秒） */
export const IDLE_LOW_FREQUENCY_MIN_MS = 5000;
export const IDLE_LOW_FREQUENCY_MAX_MS = 600000;

/** 语音能力可用性（由宿主探测后传入） */
export interface SpeechAvailability {
  /** Web Speech 系统语音识别是否可用 */
  asr: boolean;
  /** Web Speech 系统语音合成是否可用 */
  tts: boolean;
  /** DeepSeek 云端语音环境是否可用（麦克风/音频播放与主进程桥） */
  deepseek?: {
    asr: boolean;
    tts: boolean;
  };
}

/** 插件权限码中文说明 */
export const PLUGIN_PERMISSION_LABELS: Record<PluginPermission, string> = {
  'fs:read': '读取授权文件',
  'fs:write': '写入本地数据',
  'fs:open-external': '调用系统打开',
  'llm:summarize': '调用模型摘要',
  'speech:access': '语音能力',
  'pet:expression': '角色表现建议',
  'network:custom': '自定义网络',
};

export function pluginPermissionLabel(permission: PluginPermission): string {
  return (PLUGIN_PERMISSION_LABELS as Record<string, string>)[permission] ?? permission;
}

/** 关系阶段中文标签 */
export const BOND_LEVEL_LABELS: Record<AffinityLevel, string> = {
  stranger: '陌生',
  familiar: '熟悉',
  trusted: '信赖',
  close: '亲近',
};

export function bondLevelLabel(level: AffinityLevel): string {
  return (BOND_LEVEL_LABELS as Record<string, string>)[level] ?? '陌生';
}

export function cx(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

export const DEFAULT_MODEL_WITHOUT_KEY: ModelConfigWithoutKey = {
  provider: DEFAULT_MODEL_CONFIG.provider,
  baseUrl: DEFAULT_MODEL_CONFIG.baseUrl,
  model: DEFAULT_MODEL_CONFIG.model,
  temperature: DEFAULT_MODEL_CONFIG.temperature,
  maxOutputTokens: DEFAULT_MODEL_CONFIG.maxOutputTokens,
};

/** 从外部输入解析数值并钳制到区间内 */
export function clampNumber(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** 解析逗号（中英文）分隔的标签，去空白并去重 */
export function splitTags(raw: string): string[] {
  if (typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[,，]/)) {
    const tag = part.trim();
    if (tag.length === 0 || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
  }
  return result;
}

export function joinTags(tags: string[] | undefined): string {
  return Array.isArray(tags) ? tags.join(', ') : '';
}

export { mergeAuthorizedDirs } from '@deskbuddy/core';

/** 规范化角色显示设置：补齐默认值并钳制数值范围，不修改入参 */
export function normalizePetDisplay(
  raw: Partial<PetDisplaySettings> | undefined | null,
): PetDisplaySettings {
  const source: Partial<PetDisplaySettings> = raw && typeof raw === 'object' ? raw : {};
  const finiteOr = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return {
    alwaysOnTop:
      typeof source.alwaysOnTop === 'boolean'
        ? source.alwaysOnTop
        : DEFAULT_PET_DISPLAY.alwaysOnTop,
    scale: Math.min(2, Math.max(0.5, finiteOr(source.scale, DEFAULT_PET_DISPLAY.scale))),
    opacity: Math.min(1, Math.max(0.2, finiteOr(source.opacity, DEFAULT_PET_DISPLAY.opacity))),
    idleLowFrequencyMs: Math.round(
      Math.min(
        IDLE_LOW_FREQUENCY_MAX_MS,
        Math.max(
          IDLE_LOW_FREQUENCY_MIN_MS,
          finiteOr(source.idleLowFrequencyMs, DEFAULT_PET_DISPLAY.idleLowFrequencyMs),
        ),
      ),
    ),
    bubblesEnabled:
      typeof source.bubblesEnabled === 'boolean'
        ? source.bubblesEnabled
        : DEFAULT_PET_DISPLAY.bubblesEnabled,
    bubbleOpacity: Math.min(
      1,
      Math.max(0, finiteOr(source.bubbleOpacity, DEFAULT_PET_DISPLAY.bubbleOpacity)),
    ),
    shortcut:
      typeof source.shortcut === 'string'
        ? source.shortcut
        : (DEFAULT_PET_DISPLAY.shortcut ?? ''),
    autoLaunch:
      typeof source.autoLaunch === 'boolean' ? source.autoLaunch : DEFAULT_PET_DISPLAY.autoLaunch === true,
  };
}

/** 合并角色显示设置补丁（自动补齐默认值并钳制范围） */
export function mergePetDisplay(
  current: Partial<PetDisplaySettings> | undefined | null,
  patch: Partial<PetDisplaySettings>,
): PetDisplaySettings {
  return normalizePetDisplay({ ...normalizePetDisplay(current), ...patch });
}

/** 规范化隐私设置：缺省日志保存开关视为开启 */
export function normalizePrivacySettings(
  raw: Partial<PrivacySettings> | undefined | null,
): PrivacySettings {
  const source: Partial<PrivacySettings> = raw && typeof raw === 'object' ? raw : {};
  return {
    privacyMode:
      typeof source.privacyMode === 'boolean' ? source.privacyMode : DEFAULT_PRIVACY.privacyMode,
    uploadDocumentConfirmed:
      typeof source.uploadDocumentConfirmed === 'boolean'
        ? source.uploadDocumentConfirmed
        : DEFAULT_PRIVACY.uploadDocumentConfirmed,
    logSavingEnabled:
      typeof source.logSavingEnabled === 'boolean'
        ? source.logSavingEnabled
        : DEFAULT_PRIVACY.logSavingEnabled !== false,
  };
}

/** 合并隐私设置补丁 */
export function mergePrivacySettings(
  current: Partial<PrivacySettings> | undefined | null,
  patch: Partial<PrivacySettings>,
): PrivacySettings {
  return normalizePrivacySettings({ ...normalizePrivacySettings(current), ...patch });
}

/**
 * 组装保存请求：规范化 pet / privacy（确保新增字段随草稿提交），
 * 保留 apiKey 留空保持与 clearApiKey 清除语义。
 */
export function buildSaveSettingsRequest(
  draft: AppSettingsWithoutSecrets,
  apiKeyInput: string,
  clearApiKey: boolean,
): SaveSettingsRequest {
  const trimmedKey = typeof apiKeyInput === 'string' ? apiKeyInput.trim() : '';
  return {
    settings: {
      ...draft,
      privacy: normalizePrivacySettings(draft.privacy),
      pet: normalizePetDisplay(draft.pet),
    },
    apiKey: trimmedKey.length > 0 ? trimmedKey : undefined,
    clearApiKey,
  };
}

/** 规范化单条记忆（设置页防御处理，避免缺失字段导致崩溃） */
export function normalizeMemoryEntry(raw: MemoryEntry, index: number): MemoryEntry {
  const category: MemoryCategory =
    raw.category === 'personality'
      ? 'personality'
      : raw.category === 'preference'
        ? 'preference'
        : 'fact';
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((tag): tag is string => typeof tag === 'string' && tag.length > 0)
    : [];
  return {
    id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : `memory-${index}`,
    category,
    content: typeof raw.content === 'string' ? raw.content : '',
    tags,
    sourceSessionId: typeof raw.sourceSessionId === 'string' ? raw.sourceSessionId : undefined,
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : NaN,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : NaN,
    writable: raw.writable === true,
  };
}

/** 构造设置页草稿：补齐缺失字段与默认值，不修改入参 */
export function buildSettingsDraft(
  snapshot: SettingsSnapshot | null | undefined,
): AppSettingsWithoutSecrets {
  const rawSettings = snapshot && typeof snapshot === 'object' ? snapshot.settings : undefined;
  const s: Partial<AppSettingsWithoutSecrets> =
    rawSettings && typeof rawSettings === 'object' ? rawSettings : {};

  const rawModel = s.model && typeof s.model === 'object' ? s.model : {};
  const model: ModelConfigWithoutKey = { ...DEFAULT_MODEL_WITHOUT_KEY, ...rawModel };
  if (typeof model.provider !== 'string' || model.provider.length === 0) {
    model.provider = DEFAULT_MODEL_CONFIG.provider;
  }
  if (typeof model.baseUrl !== 'string') model.baseUrl = DEFAULT_MODEL_CONFIG.baseUrl;
  if (typeof model.model !== 'string') model.model = DEFAULT_MODEL_CONFIG.model;
  if (typeof model.temperature !== 'number' || !Number.isFinite(model.temperature)) {
    model.temperature = DEFAULT_MODEL_CONFIG.temperature;
  }
  if (typeof model.maxOutputTokens !== 'number' || !Number.isFinite(model.maxOutputTokens)) {
    model.maxOutputTokens = DEFAULT_MODEL_CONFIG.maxOutputTokens;
  }

  const speech: SpeechSettings = {
    ...DEFAULT_SPEECH,
    ...(s.speech && typeof s.speech === 'object' ? s.speech : {}),
  };
  const personality: PersonalitySettings = {
    ...DEFAULT_PERSONALITY,
    ...(s.personality && typeof s.personality === 'object' ? s.personality : {}),
  };
  const privacy: PrivacySettings = normalizePrivacySettings(s.privacy);
  const pet: PetDisplaySettings = normalizePetDisplay(s.pet);
  const authorizedDirs = Array.isArray(s.authorizedDirs)
    ? s.authorizedDirs.filter((dir): dir is string => typeof dir === 'string')
    : [];

  return {
    ...s,
    model,
    speech,
    personality,
    privacy,
    pet,
    authorizedDirs,
  } as AppSettingsWithoutSecrets;
}
