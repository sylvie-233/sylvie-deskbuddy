import type { PerformanceTuningOverride } from './mood';

/** 模型连接配置（API Key 不持久化为明文，仅存加密态） */
export interface ModelConfig {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxOutputTokens: number;
}

export interface SpeechSettings {
  asrEnabled: boolean;
  ttsEnabled: boolean;
  rate?: number;
  pitch?: number;
  volume?: number;
  voice?: string;
  /** 语音识别提供方：web-speech 浏览器能力 / openai-compatible 云端转写 / mock 占位 */
  asrProvider?: 'web-speech' | 'openai-compatible' | 'mock';
}

export interface PersonalitySettings {
  name: string;
  persona: string;
  greeting: string;
}

export interface PrivacySettings {
  privacyMode: boolean;
  uploadDocumentConfirmed: boolean;
  /** 是否将插件操作写入 logs/plugin-calls.jsonl（缺省视为开启） */
  logSavingEnabled?: boolean;
}

export interface PetDisplaySettings {
  alwaysOnTop: boolean;
  /** 角色显示缩放 0.5~2 */
  scale: number;
  /** 角色不透明度 0.2~1 */
  opacity: number;
  /** 闲置降频阈值（毫秒） */
  idleLowFrequencyMs: number;
  bubblesEnabled: boolean;
  /** 气泡不透明度 0~1 */
  bubbleOpacity: number;
  /** 默认快捷键唤起聊天（可配置预留） */
  shortcut?: string;
  autoLaunch?: boolean;
}

export interface PluginRuntimeSettings {
  enabled: boolean;
}

/** 应用顶层设置 */
export interface AppSettings {
  model: ModelConfig;
  speech: SpeechSettings;
  personality: PersonalitySettings;
  privacy: PrivacySettings;
  authorizedDirs: string[];
  pet?: PetDisplaySettings;
  performance?: PerformanceTuningOverride;
  /** 插件启用状态，缺省为启用 */
  plugins?: Record<string, PluginRuntimeSettings>;
  /** 插件自定义设置值，按插件 ID 分组 */
  pluginSettings?: Record<string, Record<string, unknown>>;
}

/** 不含密钥的渲染进程设置视图 */
export type AppSettingsWithoutSecrets = Omit<AppSettings, 'model'> & {
  model: Omit<ModelConfig, 'apiKey'>;
};

export interface SettingsSnapshot {
  settings: AppSettingsWithoutSecrets;
  apiKeyConfigured: boolean;
  apiKeyMasked?: string;
}

export interface SaveSettingsRequest {
  settings: AppSettingsWithoutSecrets;
  /** 新填写的 API Key；空字符串或未提供表示保持原值 */
  apiKey?: string;
  clearApiKey?: boolean;
}
