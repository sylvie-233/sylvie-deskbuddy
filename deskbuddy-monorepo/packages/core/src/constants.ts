import type {
  AffinityLevel,
  AppSettings,
  BondTuning,
  ModelConfig,
  MoodEvent,
  MoodLabel,
  MoodTuning,
  PerformanceBeat,
  PerformanceEvent,
  PerformanceTuning,
  PerformanceTuningFile,
  PerformanceTuningOverride,
  PersonalitySettings,
  PetAction,
  PetDisplaySettings,
  PetEmotion,
  PetState,
  PrivacySettings,
  SpeechAsrProvider,
  SpeechSettings,
  SpeechTtsProvider,
} from '@deskbuddy/types';

/** 演出/配置类 JSON 文件的当前格式版本 */
export const CONFIG_FORMAT_VERSION = '1.0.0';

/** 全局默认阈值（技术规范 5.7） */
export const LIMITS = {
  fileSearchLimit: 20,
  memoryInjectCount: 5,
  memoryInjectChars: 800,
  historyKeepCount: 20,
  maxRequestChars: 20000,
  memoryMaxEntries: 200,
  documentMaxChars: 20000,
  traceReadLimit: 2000,
} as const;

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  provider: 'openai-compatible',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  temperature: 0.7,
  maxOutputTokens: 2048,
};

export const DEFAULT_PET_DISPLAY: PetDisplaySettings = {
  alwaysOnTop: true,
  scale: 1,
  opacity: 1,
  idleLowFrequencyMs: 30000,
  bubblesEnabled: true,
  bubbleOpacity: 0.92,
  shortcut: 'CommandOrControl+Shift+Space',
  autoLaunch: false,
};

export const DEFAULT_PERSONALITY: PersonalitySettings = {
  name: 'Sylvie',
  persona: '温柔、活泼、略带一点小傲娇的桌面伙伴',
  greeting: '你好呀，我是 Sylvie～',
};

export const DEFAULT_PRIVACY: PrivacySettings = {
  privacyMode: false,
  uploadDocumentConfirmed: false,
  logSavingEnabled: true,
};

/** 语音识别提供方合法取值（openai-compatible 为预留值，保留以兼容旧设置） */
export const SPEECH_ASR_PROVIDERS: readonly SpeechAsrProvider[] = [
  'web-speech',
  'deepseek',
  'openai-compatible',
  'mock',
];

/** 语音合成提供方合法取值 */
export const SPEECH_TTS_PROVIDERS: readonly SpeechTtsProvider[] = ['web-speech', 'deepseek'];

/** 默认全局语音输入快捷键（Windows 无法全局注册裸 Alt，采用 Alt+V 切换录音） */
export const DEFAULT_VOICE_SHORTCUT = 'Alt+V';

export const DEFAULT_SPEECH: SpeechSettings = {
  asrEnabled: true,
  ttsEnabled: false,
  rate: 1,
  pitch: 1,
  volume: 0.9,
  voice: '',
  asrProvider: 'web-speech',
  ttsProvider: 'web-speech',
  ttsVoiceId: 'stella',
  ttsFilterMarkdown: true,
  speechBaseUrl: '',
  speakChatReplies: true,
  idleChatterEnabled: true,
  voiceShortcut: DEFAULT_VOICE_SHORTCUT,
};

/** 创建一份全新的默认设置（深拷贝，避免共享可变引用） */
export function createDefaultAppSettings(): AppSettings {
  return {
    model: { ...DEFAULT_MODEL_CONFIG },
    speech: { ...DEFAULT_SPEECH },
    personality: { ...DEFAULT_PERSONALITY },
    privacy: { ...DEFAULT_PRIVACY },
    authorizedDirs: [],
    pet: { ...DEFAULT_PET_DISPLAY },
    performance: {},
    plugins: {},
    pluginSettings: {},
  };
}

export const MOOD_LABELS: readonly MoodLabel[] = [
  'neutral',
  'calm',
  'happy',
  'excited',
  'confused',
  'surprised',
  'shy',
  'annoyed',
  'sad',
];

export const MOOD_EVENTS: readonly MoodEvent[] = [
  'success',
  'praise',
  'failure',
  'blocked',
  'interrupted',
  'idle',
  'chat',
  'confirm',
  'progress',
];

export const PERFORMANCE_EVENTS: readonly PerformanceEvent[] = [
  'receive',
  'thinking',
  'search',
  'success',
  'error',
  'waiting',
  'idle',
  'speaking',
];

export const PET_STATES: readonly PetState[] = [
  'idle',
  'listening',
  'thinking',
  'searching',
  'success',
  'error',
  'waiting_confirm',
  'speaking',
];

export const PET_EMOTIONS: readonly PetEmotion[] = [
  'neutral',
  'calm',
  'happy',
  'excited',
  'thinking',
  'focused',
  'confused',
  'surprised',
  'shy',
  'annoyed',
  'sad',
];

export const PET_ACTIONS: readonly PetAction[] = [
  'idle',
  'blink',
  'nod',
  'wave',
  'point',
  'search',
  'celebrate',
  'wait_confirm',
  'dance',
  'jump',
  'spin',
  'heart',
  'sleep',
  'stretch',
  'bow',
  'sing',
  'clap',
  'think',
  'shy',
  'angry',
  'cry',
  'eat',
  'salute',
  'sneeze',
  'pose',
  'backflip',
];

export const AFFINITY_ORDER: readonly AffinityLevel[] = ['stranger', 'familiar', 'trusted', 'close'];

/** 各心情事件对心情强度的默认倍率 */
export const MOOD_EVENT_STRENGTH: Record<MoodEvent, number> = {
  success: 1.2,
  praise: 1.5,
  failure: 1,
  blocked: 0.9,
  interrupted: 1.1,
  idle: 0.6,
  chat: 0.5,
  confirm: 0.4,
  progress: 0.4,
};

/** 外在状态优先级：数值越大越优先 */
export const PET_STATE_PRIORITY: Record<PetState, number> = {
  idle: 0,
  listening: 30,
  thinking: 50,
  searching: 55,
  speaking: 60,
  success: 70,
  error: 90,
  waiting_confirm: 95,
};

/** 演出事件优先级：数值越大越优先 */
export const PERFORMANCE_EVENT_PRIORITY: Record<PerformanceEvent, number> = {
  idle: 0,
  receive: 60,
  thinking: 50,
  search: 55,
  speaking: 58,
  success: 75,
  error: 100,
  waiting: 90,
};

/** 素材缺失回退链：指定心情资源 → neutral → 基础 idle */
export const ASSET_FALLBACK_CHAIN: readonly string[] = [
  '{kind}:{mood}:{name}',
  '{kind}:neutral:{name}',
  '{kind}:idle',
];

export const DEFAULT_FALLBACK_LINE = '嗯…我在这里陪着你。';

/**
 * 各演出事件的默认节拍。
 * 契约里的 PerformanceBeat 为 { lineDelayMs, actionStartMs, effectStartMs, holdMs }，
 * 全部为有限非负毫秒，且停留时长不超过单段最大时长。
 */
export const DEFAULT_BEATS: Record<PerformanceEvent, PerformanceBeat> = {
  receive: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 120, holdMs: 1200 },
  thinking: { lineDelayMs: 250, actionStartMs: 0, effectStartMs: 500, holdMs: 1600 },
  search: { lineDelayMs: 250, actionStartMs: 0, effectStartMs: 500, holdMs: 1600 },
  speaking: { lineDelayMs: 0, actionStartMs: 80, effectStartMs: 150, holdMs: 1400 },
  success: { lineDelayMs: 0, actionStartMs: 160, effectStartMs: 0, holdMs: 1500 },
  error: { lineDelayMs: 100, actionStartMs: 0, effectStartMs: 160, holdMs: 1800 },
  waiting: { lineDelayMs: 100, actionStartMs: 180, effectStartMs: 300, holdMs: 3000 },
  idle: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 2000 },
};

export const DEFAULT_MOOD_TUNING: MoodTuning = {
  step: 0.15,
  inertia: 0.6,
  decayPerMinute: 0.2,
  baselineIntensity: 0.3,
};

export const DEFAULT_BOND_TUNING: BondTuning = {
  interactionGain: 2,
  thresholds: { familiar: 26, trusted: 51, close: 76 },
  promoteCooldownMs: 24 * 60 * 60 * 1000,
};

export const DEFAULT_FAILURE_ESCALATION: [MoodLabel, MoodLabel, MoodLabel] = ['confused', 'sad', 'annoyed'];

export const DEFAULT_PERFORMANCE_TUNING: PerformanceTuning = {
  mood: { ...DEFAULT_MOOD_TUNING },
  bond: { ...DEFAULT_BOND_TUNING, thresholds: { ...DEFAULT_BOND_TUNING.thresholds } },
  candidateCooldownWindow: 3,
  cooldownWeightFactor: 0.3,
  maxSegmentDurationMs: 6000,
  progressIntervalMs: 8000,
  idleLowFrequencyAfterMs: 30000,
  failureEscalation: [...DEFAULT_FAILURE_ESCALATION] as [MoodLabel, MoodLabel, MoodLabel],
  defaultBeats: cloneDefaultBeats(),
  assetFallbackChain: [...ASSET_FALLBACK_CHAIN],
  fallbackLine: DEFAULT_FALLBACK_LINE,
  bubbleDurationMs: 4000,
};

const BEAT_MIN_MS = 0;
const BEAT_MAX_MS = 600000;
const SEGMENT_MIN_MS = 1;
const SEGMENT_MAX_MS = 600000;

function cloneDefaultBeats(): Record<PerformanceEvent, PerformanceBeat> {
  const result = {} as Record<PerformanceEvent, PerformanceBeat>;
  for (const event of PERFORMANCE_EVENTS) {
    result[event] = { ...DEFAULT_BEATS[event] };
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value: unknown, min: number, max: number, fallback?: number): number | undefined {
  if (!isFiniteNumber(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, value));
}

function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

const MOOD_LABEL_SET: ReadonlySet<string> = new Set<string>(MOOD_LABELS);
const PERFORMANCE_EVENT_SET: ReadonlySet<string> = new Set<string>(PERFORMANCE_EVENTS);

function isMoodLabelValue(value: unknown): value is MoodLabel {
  return typeof value === 'string' && MOOD_LABEL_SET.has(value);
}

function isPerformanceEventValue(value: unknown): value is PerformanceEvent {
  return typeof value === 'string' && PERFORMANCE_EVENT_SET.has(value);
}

function isOrderedThresholds(thresholds: BondTuning['thresholds']): boolean {
  const { familiar, trusted, close } = thresholds;
  return familiar < trusted && trusted < close;
}

function isBeatFieldKey(key: string): key is keyof PerformanceBeat {
  return key === 'lineDelayMs' || key === 'actionStartMs' || key === 'effectStartMs' || key === 'holdMs';
}

function applyMoodOverride(target: MoodTuning, raw: unknown): void {
  if (!isRecord(raw)) return;
  const step = clampNumber(raw.step, 0, 1);
  if (step !== undefined) target.step = step;
  const inertia = clampNumber(raw.inertia, 0, 1);
  if (inertia !== undefined) target.inertia = inertia;
  const decay = clampNumber(raw.decayPerMinute, 0, 5);
  if (decay !== undefined) target.decayPerMinute = decay;
  const baselineIntensity = clampNumber(raw.baselineIntensity, 0, 1);
  if (baselineIntensity !== undefined) target.baselineIntensity = baselineIntensity;
}

function applyBondOverride(target: BondTuning, raw: unknown): void {
  if (!isRecord(raw)) return;
  const gain = clampNumber(raw.interactionGain, 0, 50);
  if (gain !== undefined && gain > 0) target.interactionGain = gain;
  const cooldown = clampNumber(raw.promoteCooldownMs, 0, Number.MAX_SAFE_INTEGER);
  if (cooldown !== undefined) target.promoteCooldownMs = cooldown;
  if (isRecord(raw.thresholds)) {
    const familiar = clampNumber(raw.thresholds.familiar, 0, 100);
    const trusted = clampNumber(raw.thresholds.trusted, 0, 100);
    const close = clampNumber(raw.thresholds.close, 0, 100);
    if (familiar !== undefined && trusted !== undefined && close !== undefined) {
      const candidate = { familiar, trusted, close };
      if (isOrderedThresholds(candidate)) {
        target.thresholds = candidate;
      }
    }
  }
}

function applyBeatsOverride(
  target: Record<PerformanceEvent, PerformanceBeat>,
  raw: unknown,
): void {
  if (!isRecord(raw)) return;
  for (const [eventKey, beatValue] of Object.entries(raw)) {
    if (!isPerformanceEventValue(eventKey) || !isRecord(beatValue)) continue;
    const beat = target[eventKey];
    for (const [field, rawValue] of Object.entries(beatValue)) {
      if (!isBeatFieldKey(field)) continue;
      const ms = clampNumber(rawValue, BEAT_MIN_MS, BEAT_MAX_MS);
      if (ms !== undefined) {
        beat[field] = ms;
      }
    }
  }
}

/**
 * 将任意数量的调优覆盖（含 PerformanceTuningFile）深合并到默认值上。
 * 数值会被钳制到合法范围，非法枚举/结构会被忽略，绝不抛出异常。
 */
export function mergePerformanceTuning(
  ...overrides: Array<PerformanceTuningOverride | PerformanceTuningFile | Partial<PerformanceTuning> | undefined | null>
): PerformanceTuning {
  const result: PerformanceTuning = {
    mood: { ...DEFAULT_PERFORMANCE_TUNING.mood },
    bond: {
      ...DEFAULT_PERFORMANCE_TUNING.bond,
      thresholds: { ...DEFAULT_PERFORMANCE_TUNING.bond.thresholds },
    },
    candidateCooldownWindow: DEFAULT_PERFORMANCE_TUNING.candidateCooldownWindow,
    cooldownWeightFactor: DEFAULT_PERFORMANCE_TUNING.cooldownWeightFactor,
    maxSegmentDurationMs: DEFAULT_PERFORMANCE_TUNING.maxSegmentDurationMs,
    progressIntervalMs: DEFAULT_PERFORMANCE_TUNING.progressIntervalMs,
    idleLowFrequencyAfterMs: DEFAULT_PERFORMANCE_TUNING.idleLowFrequencyAfterMs,
    failureEscalation: [...DEFAULT_PERFORMANCE_TUNING.failureEscalation] as [MoodLabel, MoodLabel, MoodLabel],
    defaultBeats: cloneDefaultBeats(),
    assetFallbackChain: [...DEFAULT_PERFORMANCE_TUNING.assetFallbackChain],
    fallbackLine: DEFAULT_PERFORMANCE_TUNING.fallbackLine,
    bubbleDurationMs: DEFAULT_PERFORMANCE_TUNING.bubbleDurationMs,
  };

  for (const rawOverride of overrides) {
    if (!isRecord(rawOverride)) continue;
    // 兼容 PerformanceTuningFile：{ formatVersion, tuning }
    const nestedTuning = (rawOverride as { tuning?: unknown }).tuning;
    const override: Record<string, unknown> = isRecord(nestedTuning) ? nestedTuning : rawOverride;

    applyMoodOverride(result.mood, override.mood);
    applyBondOverride(result.bond, override.bond);

    const cooldownWindow = clampNumber(override.candidateCooldownWindow, 0, 200);
    if (cooldownWindow !== undefined) {
      result.candidateCooldownWindow = Math.floor(cooldownWindow);
    }
    const cooldownFactor = clampNumber(override.cooldownWeightFactor, 0, 1);
    if (cooldownFactor !== undefined) {
      result.cooldownWeightFactor = cooldownFactor;
    }
    const maxSegment = clampNumber(override.maxSegmentDurationMs, SEGMENT_MIN_MS, SEGMENT_MAX_MS);
    if (maxSegment !== undefined) {
      result.maxSegmentDurationMs = maxSegment;
    }
    const progressInterval = clampNumber(override.progressIntervalMs, SEGMENT_MIN_MS, SEGMENT_MAX_MS);
    if (progressInterval !== undefined) {
      result.progressIntervalMs = progressInterval;
    }
    const idleLowFrequency = clampNumber(override.idleLowFrequencyAfterMs, 1000, SEGMENT_MAX_MS);
    if (idleLowFrequency !== undefined) {
      result.idleLowFrequencyAfterMs = idleLowFrequency;
    }
    const bubbleDuration = clampNumber(override.bubbleDurationMs, SEGMENT_MIN_MS, SEGMENT_MAX_MS);
    if (bubbleDuration !== undefined) {
      result.bubbleDurationMs = bubbleDuration;
    }

    if (
      Array.isArray(override.failureEscalation) &&
      override.failureEscalation.length === 3 &&
      override.failureEscalation.every(isMoodLabelValue)
    ) {
      const [first, second, third] = override.failureEscalation as [MoodLabel, MoodLabel, MoodLabel];
      result.failureEscalation = [first, second, third];
    }

    applyBeatsOverride(result.defaultBeats, override.defaultBeats);

    if (Array.isArray(override.assetFallbackChain)) {
      const chain = (override.assetFallbackChain as unknown[])
        .filter((item): item is string => typeof item === 'string')
        .map((item: string) => item.trim())
        .filter((item: string) => item.length > 0);
      if (chain.length > 0) {
        result.assetFallbackChain = chain;
      }
    }

    if (typeof override.fallbackLine === 'string' && override.fallbackLine.trim().length > 0) {
      result.fallbackLine = override.fallbackLine.trim();
    }
  }

  return result;
}

export { isOneOf as isOneOfLiteral };
